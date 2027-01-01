/**
 * server/httpSupport.ts — HTTP 层的**纯支撑函数**（cycle-76 外提）
 *
 * ── 为什么单独成文件 ──
 *   `http.ts` 是复杂度预算最紧的文件（守卫按「分支 + function 关键字」计数，预算 180）。
 *   本轮为「资源泄漏修复」与「统一错误体系」新加的两个函数让它到 182，
 *   按项目既有纪律（cycle-13 教训①）**外提只读纯函数**，而不是调高预算：
 *     预算的意义是「逼你拆」，调高一次就会调高第二次。
 *
 * ── 分层纪律 ──
 *   本文件只放**入参决定输出**的纯逻辑（无闭包状态、无 IO、无全局）。
 *   需要 `res` 句柄的副作用（写文件流）留在 http.ts 的薄壳；
 *   需要模块级状态的路由分发留在 http.ts。
 *
 * ⚠️ 不得在此 import `node:http` 的具体类型或任何 server 内部单例——
 *   保持可被单测直接调用（不必起 HTTP 服务）。
 */
import { readErrorCode } from '../shared/errors.js'

/**
 * 业务错误码 → HTTP 状态码。
 *
 * 映射规则（cycle-75 BL-SEC-07 引入、cycle-76 BL-ERR-01 改为读机器码）：
 *   · 路由层码 → 4xx（请求本身有问题，重试无意义）
 *   · 业务错误 → **200**（「请求成功处理、但结果是错误」，如「统一池未就绪」；
 *     改 5xx 会破坏全部既有前端断言与 smoke 契约）
 *
 * 为什么必须读码而不是字符串匹配：`/方法不允许/.test(msg)` 让**改文案就等于改行为**，
 * 且测试也被迫锚在中文串上。现在优先读 `errFields` 追加的 `code`，
 * 只有尚未迁移的旧端点才回落到文案兜底（随迁移推进可删除兜底分支）。
 */
export function statusForPayload(p: any): number {
  const msg = String((p && p.error) || '')
  if (!msg) return 200
  const code = readErrorCode(p)
  // 请求形状/参数校验错误（errFields('BAD_REQUEST') 为路由层不可重试）应映射 400；
  // 业务性不可用（如 POOL_NOT_READY）仍保持 200 业务载荷兼容。
  if (code === 'BAD_REQUEST') return 400
  if (code === 'METHOD_NOT_ALLOWED') return 405
  if (code === 'UNKNOWN_API') return 404
  if (code === 'PAYLOAD_TOO_LARGE') return 413
  if (code === 'FORBIDDEN_ORIGIN' || code === 'FORBIDDEN_HOST' || code === 'FORBIDDEN_PATH') return 403
  // 旧端点兜底（未迁移）：文案匹配，随迁移推进逐步删除
  if (/方法不允许/.test(msg)) return 405
  if (/Unknown API/.test(msg)) return 404
  return 200
}

/**
 * 解析请求 URL 的查询参数（返回 Map，重复键取最后一个 —— 与 URLSearchParams 同口径）。
 *
 * 为什么不用 `new URL(req.url, 'http://x')`：那只在要完整 URL 语义时值得，
 * 而这里只需要 path + query，且 `req.url` 可能是不带 host 的相对形式
 * （直接拼 base 会在畸形输入上抛错）。本函数对畸形输入返回空表。
 */
export function parseRequestTarget(rawUrl: any): { path: string, params: Map<string, string> } {
  const raw = String(rawUrl == null ? '/' : rawUrl)
  const qi = raw.indexOf('?')
  const path = qi >= 0 ? raw.slice(0, qi) : raw
  const params = new Map<string, string>()
  if (qi < 0) return { path, params }
  const qs = raw.slice(qi + 1)
  if (!qs) return { path, params }
  for (const pair of qs.split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    const k = eq >= 0 ? pair.slice(0, eq) : pair
    const v = eq >= 0 ? pair.slice(eq + 1) : ''
    const dec = (s: string): string => { try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s } }
    if (k) params.set(dec(k), dec(v))
  }
  return { path, params }
}
