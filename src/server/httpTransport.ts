/**
 * server/httpTransport.ts —— HTTP 传输原语（缓存策略 / 请求体 / 响应体 / 体积常量）
 *
 * ── 为什么整块独立成文件 ──
 *   这三组东西是**同一件事的三个面**：一次请求能进多大（`readBody`）、一次响应怎么发
 *   （`sendBody`）、发出去能不能被缓存（`cacheControlFor`）。它们此前散在 http.ts 的
 *   两端（读到 900 行以后才出现），改任意一个都要在 1400 行里翻两遍，而它们之间
 *   其实高度耦合——「超限回 413」既要 `KG_MAX_BODY_BYTES` 也要 `sendBody`。
 *
 * ── 为什么可以外提（无副作用）──
 *   本模块**不含模块级可变状态**：全部导出都是纯函数或不可变常量，不持有 domains、
 *   不持有缓存、不依赖装配期注入。因此不需要 `configure*`，直接 import 即可。
 *   这与 `graphSnapshot.ts`（需注入 domains/kgCache）是两类东西，不要混为一谈。
 *
 * ── 两条通道共用，禁止各自实现 ──
 *   宿主同源通道（`attachWebRoute`）与独立端口（`buildHttpServer`）必须由**同一函数**
 *   派生缓存策略与响应写出，否则「只改一处等于白改」——BL-PERF-08 的 `?_=1` 双重锁死
 *   与 BL-HOST-06 的信标被缓存都是这条纪律的反例。
 */
import { gzipSync } from 'node:zlib'
// 统一响应安全头（跨端唯一事实源；与 shared/media.ts 同源，避免两份定义）
import { KG_SECURITY_HEADERS } from '../shared/media.js'
export { KG_SECURITY_HEADERS }

/**
 * 把统一安全头写到响应上（**每条响应**，含早期 4xx/204 分支）。
 * 为什么在 handler 入口调一次而不是只依赖 sendBody：早期 403/400/204 分支走的是
 * 直接 `res.writeHead(...)`，不经过 sendBody；setHeader 会随之后的 writeHead 一并发出，
 * 所以入口一次调用即可覆盖包括媒体流在内的全部出口。对没有 setHeader 的测试替身安全跳过。
 */
export function applySecurityHeaders(res: any): void {
  try {
    if (!res || typeof res.setHeader !== 'function') return
    for (const [k, v] of Object.entries(KG_SECURITY_HEADERS)) res.setHeader(k, v)
  } catch { /* 响应已发出或替身不支持 → 不阻断 */ }
}

/**
 * gzip 压缩阈值（字节）。低于此值压缩反而增大字节量（gzip 头 18B + 膨胀），得不偿失。
 * 实测参考：`/api/papers` 692 KB → 41 KB；小响应（<1KB）压后常常更大。
 */
export const KG_GZIP_MIN_BYTES = 1024

/**
 * 缓存策略：**默认拒绝，只有显式列出的纯内容只读端点允许短暂私有缓存**。
 *
 * ── 为什么从「黑名单 no-store」反转为「白名单可缓存」──
 * BL-PERF-08 曾默认给所有 GET `private, max-age=30`，只把少量实时端点放进
 * no-store 黑名单。但仓库还有用户态（进度/错题/统计/申论历史/模考历史/工作区）、
 * 可写状态（pool/*、repos/*）以及写后必须立刻读到新值的端点：
 *   · `GET /api/progress` 在 POST 判分/写进度后可能命中 30s 旧响应；
 *   · `GET /api/wrong`、`/api/stats` 在用户答题后可能显示旧数据；
 *   · `GET /api/pool/status`、`/api/repos` 在重建/安装后可能显示旧状态。
 * 黑名单漏一个就复发，新增用户态端点也默认不安全 → 改为**默认 no-store**：
 * 未命中白名单的 GET、以及任何非 GET 方法（HEAD 的元数据也保守不缓存，
 * POST/PUT/PATCH/DELETE/OPTIONS… 等变更方法更不得缓存）一律不缓存。
 * `no-store` 也禁止浏览器把响应写入私有缓存，写后的下一次 GET 必回源。
 *
 * ── 白名单准入（精确匹配逻辑路径，以下条件须同时满足）──
 *   ① 纯内容只读：只随题库/随包静态模板变化，不读取也不修改 per-ws 用户态；
 *   ② 不承担实时状态/进度/作业查询，也不由本插件的写接口回写；
 *   ③ 即使陈旧 30s 也只影响内容新鲜度，不会把旧进度/旧状态误当成刚写入的事实；
 *   ④ 只允许同一用户的浏览器私有缓存复用（`private`，共享代理不得缓存）。
 * 当前仅真题列表/单卷详情/静态学习计划模板/申论题目列表四条。`/api/topics`、
 * `/api/methods`、`/api/tuxing/cats`、`/api/plan/schedule`、`/api/status`、
 * `/api/capabilities` 以及所有用户态/状态/作业/白盒端点均不在白名单，保持 no-store。
 * 题库摄入/重建后，白名单内容列表最多可能延迟 30s 可见——这是纯内容可接受的窗口；
 * 任何“写后应立即读到新值”的端点都不得列入。
 */
export const KG_CACHEABLE_CONTENT_PATHS: ReadonlySet<string> = Object.freeze(new Set([
  '/api/papers',
  '/api/paper',
  '/api/plan',
  '/api/essay/list',
]))

/** 仅白名单 GET 可用的私有缓存策略（用户浏览器可存，共享代理不可）。 */
export const KG_PRIVATE_CACHE_CONTROL = 'private, max-age=30'

/** 默认缓存策略：未明确放行的响应一律不保存。 */
export const KG_NO_STORE_CACHE_CONTROL = 'no-store'

/**
 * 按路径 + 方法给出 Cache-Control（**两条通道共用的唯一事实源**）。
 *
 * 为什么抽成纯函数：同源通道与独立端口各写一遍曾是「只改一处等于白改」的事故源
 * （BL-PERF-08 的 `?_=1` 双重锁死就是同族）。两侧口径必须由同一函数派生。
 *
 * 默认拒绝：仅白名单端点的 GET 返回 `private, max-age=30`；其余一律 `no-store`。
 * 非 GET（含 HEAD）即使打在白名单路径上也绝不缓存。路径只认精确匹配
 * （白名单 `/api/paper` 不隐含放行模考历史等子路径）。
 */
export function cacheControlFor(path: any, method: any): string {
  const m = String(method || 'GET').toUpperCase()
  if (m !== 'GET') return KG_NO_STORE_CACHE_CONTROL   // 非 GET（含 HEAD/写响应）保守不缓存
  // 通道传入的是归一化 pathname；这里再去掉查询/片段，便于纯函数直接接受 URL 形态
  const pathname = String(path || '').split(/[?#]/)[0] || ''
  if (!KG_CACHEABLE_CONTENT_PATHS.has(pathname)) return KG_NO_STORE_CACHE_CONTROL
  return KG_PRIVATE_CACHE_CONTROL
}

/**
 * POST 请求体上限（字节）。
 *
 * 收敛前两处 `req.on('data', c => body += c)` **无任何上限**——单个畸形/恶意请求
 * 可以把整个 JSON 读进内存直到 OOM（本项目只绑 127.0.0.1，风险面窄，但纵深不足：
 * 浏览器里任何页面都能向 localhost 发 POST，跨站写虽被 Origin 校验拦住，
 * 但**不带 Origin 头**的请求（curl/脚本/某些扩展）仍可直达）。
 *
 * 1 MB 的依据：最大的合法写体是判分（整题对象含材料，实测 < 100 KB）与
 * 补录批量（逐题 ≤ 8KB 的业务约束），1 MB 已有 10 倍余量。
 */
export const KG_MAX_BODY_BYTES = 1024 * 1024

/**
 * 读请求体（带上限）。超限时**停止累积并标记超限**，由调用方回 413。
 *
 * ── 为什么必须累积 Buffer 而不是 `body += chunk`（BL-DATA-03 · 实测）──
 * `c` 是 Buffer，`body += c` 会**逐块隐式调用 toString('utf8')**。
 * Node 的 http 分块（默认 16KB）必然切在多字节字符（汉字 3 字节）中间 →
 * 每跨块的半个字符变成 U+FFFD（替换符）。
 * 实测（120,000 个汉字 / 360,000 字节）：
 *   · 16KB 分块 → 字符数 120,021（多 21 个）+ **35 个 U+FFFD**
 *   · 8KB 分块  → 字符数 120,043（多 43 个）+ **72 个 U+FFFD**
 * 影响面：申论大作文**按字数分档评分**（`gradeEssayArticle` 的字数五档），
 * 用户提交 60,000 字会被服务端算成 60,003 字；正文里混入的替换符还会被
 * 「语言表达」维度扣分——**用户没写错任何字，分数却被自己的传输层改坏**。
 * 正解：累积 Buffer 到 end 再**一次性** `Buffer.concat().toString('utf8')`，
 * 多字节序列完整跨界（同一实测：字符数 120,000、U+FFFD 0）。
 *
 * ── 为什么不 `req.destroy()` ──
 * 宿主同源通道里 destroy 会连带断开 keep-alive 复用连接，让同页后续请求莫名失败。
 * 改为「读完丢弃 + 标记」，语义更稳。
 */
export function readBody(req: any, limit = KG_MAX_BODY_BYTES): Promise<{ body: string, tooLarge: boolean, incomplete?: boolean }> {
  return new Promise((resolvePromise) => {
    /** 按块累积原始字节；超限后停止累积（只置旗标，不再 push） */
    const chunks: Buffer[] = []
    let bytes = 0
    let tooLarge = false
    let settled = false
    const done = (result: { body: string, tooLarge: boolean, incomplete?: boolean }) => {
      if (settled) return
      settled = true
      resolvePromise(result)
    }
    req.on('data', (c: any) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
      bytes += buf.length
      // 以**字节数**判上限（字符数不是内存占用量：一个汉字 3 字节）
      if (bytes > limit) { tooLarge = true; chunks.length = 0; return }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (tooLarge) { done({ body: '', tooLarge: true }); return }
      let body = ''
      try { body = Buffer.concat(chunks).toString('utf8') } catch { body = '' }
      // 声明了 Content-Length 但正常 end 前字节不足：属于截断，不可按空体/默认 JSON 执行业务动作。
      const declared = Number(req.headers && req.headers['content-length'])
      const incomplete = !tooLarge && Number.isFinite(declared) && declared >= 0 && bytes < declared
      done({ body: incomplete ? '' : body, tooLarge: false, ...(incomplete ? { incomplete: true } : {}) })
    })
    // 断连/截断从未完成：明确标记 incomplete，调用方必须 400 且不进入 handleApi；
    // 只有完整结束（end）才允许将空串解释为兼容空对象 {}。
    req.on('aborted', () => done({ body: '', tooLarge: false, incomplete: true }))
    req.on('close', () => { if (!settled && !(req as any).complete) done({ body: '', tooLarge: false, incomplete: true }) })
    req.on('error', () => done({ body: '', tooLarge: false, incomplete: true }))
  })
}

/**
 * JSON 响应统一出口：**可选 gzip + 体积守卫**（BL-PERF-08）。
 *
 * ── 为什么需要（2026-12-20 实测）──
 * `/api/papers` 单响应 **692,246 B**、`/api/pool/health` 数十 KB、17 个只读端点合计 977 KB；
 * 全仓 grep `gzip|zlib|brotli|Content-Encoding` = **0 命中**。gzip 后 `/api/papers` → 41,576 B（6.0%），
 * 17 端点合计 → 113,602 B（**省 88.4%**）。局域网 100Mbps 下单次纯传输 55ms → 3ms。
 * 本项目零 npm 依赖，`node:zlib` 是标准库，不违背定位。
 *
 * ── 阈值与协商 ──
 * · 只压缩 **> 1KB** 的 JSON（小响应压缩反而增加字节与 CPU）；
 * · 只在客户端声明 `Accept-Encoding: gzip` 时压缩（HTTP 协商，不猜）；
 * · `Vary: Accept-Encoding` 让中间缓存按编码分键；独立端口已有 `Vary: Origin`
 *   时**合并去重**，不能覆盖来源维度；大 JSON（存在两种表示可能）即使本次明文
 *   也声明这两个维度，避免缓存把明文表示错配给 gzip 客户端。
 * · 不写 `Cache-Control`：它由通道入口按 `cacheControlFor` 设置，`writeHead`
 *   不含该字段，因此压缩/明文分支都保留入口的 no-store 或白名单策略。
 *
 * @param res       Node ServerResponse（或宿主等价对象）
 * @param status    HTTP 状态
 * @param type      Content-Type
 * @param body      已序列化的响应体（string）
 * @param req       请求对象（读 Accept-Encoding；缺省则不压缩）
 */
export function sendBody(res: any, status: any, type: any, body: any, req?: any) {
  try {
    const s = typeof body === 'string' ? body : String(body ?? '')
    const acceptsGzip = !!(req && /\bgzip\b/i.test(String((req.headers && req.headers['accept-encoding']) || '')))
    const isJson = /application\/json/i.test(String(type || ''))
    if (isJson && Buffer.byteLength(s) > KG_GZIP_MIN_BYTES) {
      // 大 JSON 可能因 Accept-Encoding 得到两种表示：明文也必须带 Vary，且保留既有 Origin
      const vary = mergeVaryHeader(currentVary(res), 'Accept-Encoding')
      if (acceptsGzip) {
        const buf = gzipSync(Buffer.from(s, 'utf-8'))
        res.writeHead(status, {
          ...KG_SECURITY_HEADERS,
          'Content-Type': type,
          'Content-Encoding': 'gzip',
          'Content-Length': buf.length,
          Vary: vary,
        })
        res.end(buf)
        return
      }
      res.writeHead(status, { ...KG_SECURITY_HEADERS, 'Content-Type': type, Vary: vary })
      res.end(s)
      return
    }
    res.writeHead(status, { ...KG_SECURITY_HEADERS, 'Content-Type': type })
    res.end(s)
  } catch {
    // 头已发出 / 压缩失败 → 受控放弃（绝不因压缩失败拖垮请求链）
    try { res.end() } catch { /* ignore */ }
  }
}

/**
 * 合并 `Vary` 字段名：保留已有值、大小写不敏感去重、保持首次出现顺序。
 *
 * 为什么不能直接写 `Vary: 'Accept-Encoding'`：Node 的 `writeHead(status, headers)`
 * 中同名头会**覆盖**此前 `setHeader` 的值。独立端口在入口已 `setHeader('Vary', 'Origin')`，
 * 压缩分支原样覆盖会丢掉来源维度，让缓存可能混用不同 Origin 的响应。
 * 导出供单测直测边界（数组/重复值/大小写）；真实写头行为另由 HTTP 行为测试覆盖。
 *
 * @param existing `res.getHeader('Vary')` 的当前值（string | string[] | undefined）
 * @param added    要并入的字段名列表（默认 `Accept-Encoding`）
 */
export function mergeVaryHeader(existing: any, added: any = 'Accept-Encoding'): string {
  const tokens: string[] = []
  const seen = new Set<string>()
  let wildcard = false
  const absorb = (raw: any) => {
    if (raw == null) return
    for (const part of Array.isArray(raw) ? raw : [raw]) {
      for (const piece of String(part).split(',')) {
        const token = piece.trim()
        if (!token) continue
        if (token === '*') { wildcard = true; continue }
        const key = token.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        tokens.push(token)
      }
    }
  }
  absorb(existing)
  absorb(added)
  if (wildcard) return '*'   // Vary: * 已覆盖全部请求维度，不再叠加具体字段
  return tokens.join(', ')
}

/** 读取响应当前已有的 Vary：优先标准 getHeader；纯对象替身/等价宿主退回读 headers。 */
function currentVary(res: any): any {
  try {
    if (res && typeof res.getHeader === 'function') return res.getHeader('Vary')
    if (res && res.headers && typeof res.headers === 'object') return res.headers.Vary ?? res.headers.vary
  } catch { /* 已发出或替身不支持 → 视为无既有 Vary */ }
  return undefined
}
