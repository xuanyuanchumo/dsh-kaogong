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
 * **实时性端点**：必须 `no-store`，不得被 30s 私有缓存覆盖（BL-HOST-06）。
 *
 * ── 为什么需要（host-audit 实测）──
 * BL-PERF-08 给 GET 加了 `private, max-age=30`（为 `/api/papers` 692 KB 省流量），
 * 但它**没有排除信标与状态类端点**。而客户端 `useChannel` 每 3s 轮询 `/api/status`
 * 判断 `app === 'dsh-kaogong'` —— 一旦命中 30s 缓存：
 *   · 服务刚崩/刚重启 → 浏览器仍返回缓存 200「就绪」，面板显示正常但后续请求全失败；
 *   · 服务刚起 → 可能读到缓存里的旧失败结果，最多 30s 白屏加载态。
 * 这两条都是「用户看到的状态与事实相反」，比省几 KB 严重得多。
 *
 * 纪律：**缓存策略必须回答「这个响应陈旧 30s 会不会误导用户」**——
 * 信标、能力矩阵、作业进度、模考历史这类「要立刻反映当前事实」的端点一律 no-store。
 */
const KG_NO_STORE_PATHS = new Set([
  '/api/status', '/api/capabilities', '/api/data-domains', '/api/pool/rebuild/status',
  '/api/repos/jobs', '/api/repos/job', '/api/lifecycle', '/api/telemetry', '/api/cache',
  '/api/paper/exam/history', '/api/workspaces',
])

/**
 * 按路径 + 方法给出 Cache-Control（**两条通道共用的唯一事实源**）。
 *
 * 为什么抽成纯函数：同源通道与独立端口各写一遍曾是「只改一处等于白改」的事故源
 * （BL-PERF-08 的 `?_=1` 双重锁死就是同族）。两侧口径必须由同一函数派生。
 */
export function cacheControlFor(path: any, method: any): string {
  const m = String(method || 'GET').toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') return 'no-store'      // 写响应绝不可缓存
  if (KG_NO_STORE_PATHS.has(String(path || ''))) return 'no-store'   // 实时性端点
  return 'private, max-age=30'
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
 * 读请求体（带上限）。超限时停止累积、读完丢弃并返回 tooLarge，由调用方回 413。
 * 未读完即断开（error/aborted/close）时 reject REQUEST_BODY_INCOMPLETE；本函数绝不把断线当空体，
 * 也不主动 destroy 连接。成功/超限/失败后都移除本函数的临时监听与未消费的块缓冲。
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
export function readBody(req: any, limit = KG_MAX_BODY_BYTES): Promise<{ body: string, tooLarge: boolean }> {
  return new Promise((resolvePromise, rejectPromise) => {
    /** 按块累积原始字节；超限后停止累积（只置旗标，不再 push） */
    const chunks: Buffer[] = []
    let bytes = 0
    let tooLarge = false
    let settled = false
    let detached = false, payloadDetached = false
    // 读体拥有的是临时监听与未完成内容的缓冲，不接管、也不主动 destroy 调用方的请求/keep-alive 连接。
    const detach = () => {
      if (detached) return
      detached = true
      payloadDetached = true
      for (const [event, fn] of listeners) {
        try { if (typeof req.removeListener === 'function') req.removeListener(event, fn) } catch { /* 保留原结果 */ }
      }
    }
    // aborted 后 Node 还可能发 error 再 close；先摘下内容监听，error 吸收器等该事件或 close 自行释下。
    const detachPayload = () => {
      if (payloadDetached) return
      payloadDetached = true
      for (const [event, fn] of listeners) {
        if (event === 'error') continue
        try { if (typeof req.removeListener === 'function') req.removeListener(event, fn) } catch { /* 保留错误吸收器 */ }
      }
    }
    const drop = () => { chunks.length = 0; bytes = 0 }
    const incomplete = (cause?: unknown) => {
      // 不把 socket 原始错误/半截内容透给业务；调用方按传输失败语义回 400。
      const e: any = new Error('请求体未完整接收')
      e.code = 'REQUEST_BODY_INCOMPLETE'
      if (cause !== undefined) e.cause = cause
      return e
    }
    const fail = (cause?: unknown) => {
      if (settled) return
      settled = true
      drop()
      detach()
      rejectPromise(incomplete(cause))
    }
    const onData = (c: any) => {
      if (settled) return
      if (tooLarge) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
      bytes += buf.length
      // 以**字节数**判上限（字符数不是内存占用量：一个汉字 3 字节）
      if (bytes > limit) { tooLarge = true; chunks.length = 0; return }
      chunks.push(buf)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      if (tooLarge) { drop(); detach(); resolvePromise({ body: '', tooLarge: true }); return }
      let body = ''
      try { body = Buffer.concat(chunks).toString('utf8') } catch { body = '' }
      drop()
      detach()
      resolvePromise({ body, tooLarge: false })
    }
    const onError = (error: unknown) => {
      if (settled) { detach(); return }
      fail(error)
    }
    const onAborted = () => {
      // 某些 Node/宿主先发 aborted 再发 error/close；记失败一次，仍保持 error 吸收器直到 close。
      if (settled) return
      settled = true
      drop()
      detachPayload()
      rejectPromise(incomplete())
    }
    const onClose = () => {
      // end 之后的正常 close 已被 settled 拦住；未读完的 close 不能当空 JSON 体继续业务。
      if (!settled) fail()
      else detach()
    }
    const listeners: Array<[string, any]> = [['data', onData], ['end', onEnd], ['error', onError], ['aborted', onAborted], ['close', onClose]]
    // socket 可能在监听之前就已不完整（例如客户端提前断开）：绑定后补做检查。
    if (req.complete === false && (req.aborted === true || req.destroyed === true || req.readableEnded === true)) {
      settled = true
      rejectPromise(incomplete())
      return
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
    req.on('close', onClose)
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
 * · `Vary: Accept-Encoding` 让中间缓存不会把两种编码混用。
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
    if (acceptsGzip && isJson && Buffer.byteLength(s) > KG_GZIP_MIN_BYTES) {
      const buf = gzipSync(Buffer.from(s, 'utf-8'))
      res.writeHead(status, {
        ...KG_SECURITY_HEADERS,
        'Content-Type': type,
        'Content-Encoding': 'gzip',
        'Content-Length': buf.length,
        Vary: 'Accept-Encoding',
      })
      res.end(buf)
      return
    }
    res.writeHead(status, { ...KG_SECURITY_HEADERS, 'Content-Type': type })
    res.end(s)
  } catch {
    // 头已发出 / 压缩失败 → 受控放弃（绝不因压缩失败拖垮请求链）
    try { res.end() } catch { /* ignore */ }
  }
}
