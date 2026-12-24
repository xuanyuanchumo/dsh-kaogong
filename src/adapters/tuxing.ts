/**
 * adapters/tuxing.ts — 图形推理专项题库（T-023 完整版）
 *
 * 数据源：gk-tuxing 静态站的 assets/data.js（window.QDATA 数组）
 * 354 题，每题：{ id, g(组), n(序号), img(图片相对路径), src(来源),
 *                cat(规律分类代码), fmt(格式), ans(答案), exp(解题思路), acc(分析), trap(陷阱) }
 *
 * 13 个规律分类：空间重构 / 位置 / 面 / 对称 / 样式 / 笔画 / 线 / 元素 / 点 / 曲直 / 角 / 特殊 / 综合
 *
 * 设计：只读；首次访问解析并缓存（data.js 是单文件 JSON，几十 KB，解析快）。
 * 图片走 /api/tuxing-img 二进制服务（基准目录 gk-tuxing/）。
 */
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs'
import { join, resolve, extname, sep } from 'node:path'
import { pipeFileToResponse, imageMime } from '../shared/media.js'

const REPO = 'gk-tuxing'
const DATA_FILE = 'assets/data.js'

/** 规律分类代码 → 中文名（顺序即展示优先级：高频在前） */
export const CAT_NAMES: Record<string, string> = {
  space: '空间重构',
  position: '位置规律',
  face: '面数量',
  symmetry: '对称性',
  style: '样式规律',
  stroke: '笔画数',
  special: '特殊规律',
  other: '综合规律',
  line: '线条规律',
  element: '元素种类',
  point: '点规律',
  quzhi: '曲直性',
  angle: '角数量',
}

export interface TuxingQuestion {
  id: string
  group: string
  no: number
  img: string
  src: string
  cat: string
  catName: string
  fmt: string
  ans: string
  exp: string
  acc: string
  trap: string
}

let cache: TuxingQuestion[] | null = null
let cacheFailed = false

/**
 * cycle-60 换根缓存失效：旧实现 cache/cacheFailed 是模块级全局，换数据根后仍命中旧根题目
 *（cycle-16 ⑬ 失效链曾漏本域）。rebuildDomains 换根时调用，下次 loadAll 按新根重解析。
 * 注意：这是「显式失效」而非跨 fiber 共享状态写业务数据，不违反 R7。
 */
export function resetTuxing(): void {
  cache = null
  cacheFailed = false
}

/** 解析 data.js 里的 QDATA 数组（失败返回空数组，不抛错） */
function loadAll(repoRoot: string): TuxingQuestion[] {
  if (cache) return cache
  if (cacheFailed) return []
  try {
    const file = join(repoRoot, REPO, DATA_FILE)
    if (!existsSync(file)) { cacheFailed = true; return [] }
    const raw = readFileSync(file, 'utf-8')
    const m = raw.match(/window\.QDATA\s*=\s*(\[[\s\S]*\])/)
    if (!m) { cacheFailed = true; return [] }
    const arr = JSON.parse(m[1]) as any[]
    cache = arr.map((q) => ({
      id: String(q.id || ''),
      group: String(q.g || ''),
      no: Number(q.n) || 0,
      img: String(q.img || ''),
      src: String(q.src || ''),
      cat: String(q.cat || 'other'),
      catName: CAT_NAMES[String(q.cat)] || '其他',
      fmt: String(q.fmt || ''),
      ans: String(q.ans || '').toUpperCase(),
      exp: String(q.exp || ''),
      acc: String(q.acc || ''),
      trap: String(q.trap || ''),
    }))
    return cache
  } catch {
    cacheFailed = true
    return []
  }
}

export function tuxingReady(repoRoot: string): boolean {
  return loadAll(repoRoot).length > 0
}

/** 分类清单（按题量降序，带中文名） */
export function tuxingCats(repoRoot: string) {
  const all = loadAll(repoRoot)
  const map = new Map<string, number>()
  for (const q of all) map.set(q.cat, (map.get(q.cat) || 0) + 1)
  return [...map.entries()]
    .map(([cat, count]) => ({ cat, name: CAT_NAMES[cat] || '其他', count }))
    .sort((a, b) => b.count - a.count)
}

/** 单页上限（服务端硬边界；对外以此常量派生 `capped`，禁止再写第二个 50） */
export const TUXING_PAGE_MAX = 50

/**
 * 按分类抽题（cat 为空则全部）；顺序稳定便于顺序刷。
 *
 * ── 截断透明（BL-API-26 · 教训㊼ 同族复发）──
 * 收敛前是 `Math.min(50, opts.limit || 10)` **静默截断**：请求 `limit=200`
 * 只拿到 50 条，而响应里 `total=354 / count=50` 两个数字并存却没有任何
 * 「被上限截了」的信号——消费方只能自己拿 total 与 count 去猜。
 *
 * 与 BL-API-08（抽题 count=999 静默截到 50）、BL-API-07（真题卷 `LIMIT 2000`
 * 且 total 不可信）是**同一族的又一次**：凡「有上限的分页」，响应必须能区分
 * 三种情形——
 *   ① 要求量超上限（capped=true）；
 *   ② 上限内取完（capped=false，`count` 就是真实返回量）；
 *   ③ 数据本身不足（capped=false 且 `offset+count >= total`）。
 *
 * 三件套口径（与 BL-API-08 逐字同源）：
 *   · `requested` = 调用方**要求**多少（未传则不出现，避免把「没提要求」读成「要 0 条」）；
 *   · `capped`    = 要求多于上限 → true（由同一常量派生，不写死比较数）；
 *   · `available` = 该筛选下的真实总量（= total，显式同义字段便于前端直读）。
 *
 * ⚠️ 向后兼容：`total/offset/count/questions` 四字段零改动（既有前端与
 * smoke 断言全部锚定它们）；新字段只做**追加**。
 */
export function tuxingQuestions(repoRoot: string, opts: { cat?: string; limit?: number; offset?: number } = {}) {
  const all = loadAll(repoRoot)
  const list = opts.cat ? all.filter((q) => q.cat === opts.cat) : all
  const offset = Math.max(0, opts.offset || 0)
  /**
   * `requested` 必须区分「没传」与「传了非法值」：
   * 没传 → 不给该字段；传了 NaN/0/负数 → 按缺省处理（非法输入不得被读成「要 0 条」）。
   */
  const rawLimit = Number(opts.limit)
  const asked: number | null = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : null
  const limit = Math.min(TUXING_PAGE_MAX, asked == null ? 10 : asked)
  const slice = list.slice(offset, offset + limit)
  const out: any = {
    total: list.length,
    offset,
    count: slice.length,
    questions: slice.map((q) => ({
      ...q,
      // cycle-21 出处标注：图形推理专项来自 gk-tuxing，src 字段即上游原始出处
      source: 'gk-tuxing',
      imgUrl: '/kaogong/api/tuxing-img?p=' + encodeURIComponent(q.img),
    })),
    /** 截断三件套（追加字段，不替换任何既有字段） */
    capped: asked != null && asked > TUXING_PAGE_MAX,
    available: list.length,
  }
  if (asked != null) out.requested = asked
  return out
}

/**
 * 单题详情。
 *
 * ⚠️ 诚实说明（BL-API-26 实测取证，2026-12-24）：本函数**并不比列表多返回任何字段**。
 * 收敛前注释写「含完整 exp/acc/trap」，但生产实测 `/api/tuxing/q?id=g1_01`
 * 与列表逐字段比对：`exp/acc/trap/fmt/group` **完全一致**（列表本就全量下发）。
 * 即 `/api/tuxing/q` 与 `/api/tuxing/list?limit=1` 在数据面上等价——它是
 * **冗余端点**，不是「详情更全」。
 *
 * 为什么保留：① 按 id 取单题是稳定公共契约（外部脚本/白盒探测/未来深链）；
 * ② 删除属破坏性变更（manifest/对账/文档三处连带），而它不做重活。
 * 但**注释必须改准**：把「含完整字段」写成事实是虚假声明，
 * 会让人误以为列表缺字段，从而写出多余的详情请求。
 *
 * 另注（实测）：`acc`/`trap` 在 gk-tuxing 上游 354 题里**100% 为空**
 * （抽样 20 题：exp 有值 20/20，trap 空 20/20，acc 空 20/20）。
 * 这不是本插件的缺陷，是上游语料从未提供这两个维度——
 * UI 必须按「可能为空」渲染，不能因为字段存在就假设有内容。
 */
export function tuxingQuestion(repoRoot: string, id: string) {
  const q = loadAll(repoRoot).find((x) => x.id === id)
  if (!q) return { error: '题目不存在: ' + id }
  return { ...q, source: 'gk-tuxing', imgUrl: '/kaogong/api/tuxing-img?p=' + encodeURIComponent(q.img) }
}

/** 图片服务：路径必须落在 gk-tuxing 内 */
export function serveTuxingImage(repoRoot: string, relPath: string, res: any): void {
  const root = resolve(repoRoot, REPO)
  const target = resolve(root, relPath)
  const prefix = root + sep
  if (!(target === root || target.startsWith(prefix))) { res.writeHead(403); res.end('forbidden'); return }
  const ext = extname(target).toLowerCase()
  const mime = imageMime(ext)
  if (!mime) { res.writeHead(415); res.end('unsupported'); return }
  let st: any = null
  try { st = existsSync(target) ? statSync(target) : null } catch { st = null }
  if (!st || !st.isFile()) { res.writeHead(404); res.end('not found'); return }
  /**
   * cycle-76 BL-RES-01：改用 shared 的 `pipeFileToResponse`（断连即停止读盘）。
   * 原实现只在读流出错时 destroy 响应，客户端中途 abort 时读流会读完整个文件。
   */
  pipeFileToResponse(() => createReadStream(target), mime, st.size, res)
}
