/**
 * server/httpMedia.ts —— 二进制媒体服务（题库配图 / 安全路径解析 / 流式写出）
 *
 * ── 为什么整块独立成文件 ──
 *   图片端点是**唯一不经过 JSON 链路**的分支：它们不进 `handleApi`、不算业务载荷、
 *   不走 `sendBody` 的 gzip 协商，而是直接写二进制流。原先它们与 JSON 路由交错在
 *   同一段装配代码里，读者很难判断「这条路径到底归哪一层管」。
 *   把「媒体」单独成文件后，路由层只剩一行分发，媒体层独立承担全部安全模型。
 *
 * ── 安全模型（与 naokuImage.safeImagePath 同族，四条判据缺一不可）──
 *   ① 占位协议只认相对路径：`^https?:` 拒绝外链（防 SSRF/信息外带）；
 *   ② `..` 段拒绝（防越级读取）；
 *   ③ `resolve(rel) === rel` 拒绝绝对路径；
 *   ④ 归一后再过 `safeImagePath`（必须仍在 xingcezhenti 内）+ 扩展名 MIME 白名单。
 *   任一不符就回 4xx，**绝不「尽力而为」地输出任意文件**。
 *
 * ── 依赖注入而不是 import ──
 *   `getRepoRoot()` 随数据根热切换换代（`rebuildDomains`），属模块级单例。
 *   直接 import http.ts 会形成循环依赖并绑死旧代闭包，故由装配点注入。
 */
import { createReadStream, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { safeImagePath, resolveNaokuImage } from '../adapters/naokuImage.js'
// 图片 MIME 白名单统一走 shared/media（四个出图端点同口径，杜绝 415 判据漂移）
import { imageMime, pipeFileToResponse } from '../shared/media.js'

/** 装配期注入的依赖（一次性配置，避免模块级 import 造成循环） */
export interface HttpMediaDeps {
  /** 当前代数据根解析器（随换根重建） */
  getRepoRoot: () => string
}

let deps: HttpMediaDeps | null = null

/** 装配点调用一次（热重载新代会用自己的 getRepoRoot 重新配置） */
export function configureHttpMedia(next: HttpMediaDeps): void {
  deps = next
}

/**
 * 把磁盘文件流式写给 HTTP 响应。
 *
 * cycle-76 BL-RES-01：实现已收敛到 `shared/media.ts` 的 `pipeFileToResponse`
 * （四个图片端点共用，见该函数注释里的实测取证：断连不停止读盘 = close 后仍读 299MB）。
 * 此处保留薄壳只为让本文件的调用点读起来自然，**不得**再写第二份 pipe 逻辑。
 */
function streamFile(target: string, mime: string, size: number, res: any) {
  return pipeFileToResponse(() => createReadStream(target), mime, size, res)
}

/**
 * xingcezhenti 题库配图（`/api/kg-img?p=<相对路径>`）。
 *
 * 练习链路（`/api/questions`）的题干图片在 parseQuestions 时被剥成中立占位
 * `kgimg://相对路径`，前端 RichText 把占位改写为 `${MOUNT_PATH}/api/kg-img?p=` 请求本端点。
 */
export function serveKgImage(params: any, res: any) {
  if (!deps) throw new Error('serveKgImage 未配置依赖（configureHttpMedia 未调用）')
  const repoRoot = deps.getRepoRoot()
  const dec = (v: any) => { try { return decodeURIComponent(v || '') } catch { return v || '' } }
  const rel = dec(params.get('p'))
  if (!rel) { try { res.writeHead(400); res.end('bad request') } catch {} ; return }
  // 占位协议：kgimg://<相对 xingcezhenti 的路径>；防御 http(s)/越级引用/绝对路径
  if (/^https?:/i.test(rel) || rel.includes('..') || resolve(rel) === rel) { try { res.writeHead(403); res.end('forbidden') } catch {} ; return }
  // cycle-22：深度题库（naoku）内联图占位引用的扩展名与磁盘不符（DB 记 .webp，磁盘 39051 个全是 .png）
  // → 先原样探测（练习链路占位路径与磁盘一致），未命中再按 basename 换扩展名兜底（与 naoku-img 端点同族语义）。
  let target = safeImagePath(repoRoot, rel)
  if (!target) {
    const alt = resolveNaokuImage(repoRoot, '/' + rel.replace(/^\/+/, ''))
    if (alt) target = safeImagePath(repoRoot, alt)
  }
  if (!target) { try { res.writeHead(404); res.end('not found') } catch {} ; return }
  const mime = imageMime(extname(target))
  if (!mime) { try { res.writeHead(415); res.end('unsupported') } catch {} ; return }
  let size = 0
  try { size = statSync(target).size } catch { try { res.writeHead(500); res.end('stat error') } catch {} ; return }
  streamFile(target, mime, size, res)
}

/**
 * 媒体端点分发表（**路由层唯一需要知道的媒体知识**）。
 *
 * 四个端点同族但**归属不同域**：paper/naoku/tuxing 三张图由各自域对象持有
 * （域内还有各自的路径白名单），只有 `kg-img` 由本层自理（题库图不属任何域）。
 * 返回 true 表示「已接管，路由层不要再走 JSON 链路」。
 *
 * 为什么用「传 domains」而不是注入 getter：本函数是**每条请求一次**的纯分发，
 * 由调用方在请求上下文里把当前代 domains 递进来即可，不需要持有可变状态。
 */
export function dispatchMediaEndpoint(relPath: string, params: any, res: any, domains: any): boolean {
  if (relPath === '/api/paper-img') { domains.paperApi.serveImage(params, res); return true }
  if (relPath === '/api/naoku-img') { domains.naokuApi.serveImage(params, res); return true }
  if (relPath === '/api/tuxing-img') { domains.tuxingApi.serveImage(params, res); return true }
  // cycle-21（issue #1）：xingcezhenti 题库图（题目图/公式图）——中立占位 kgimg:// 的服务端
  if (relPath === '/api/kg-img') { serveKgImage(params, res); return true }
  return false
}
