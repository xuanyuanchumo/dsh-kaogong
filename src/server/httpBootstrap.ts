/**
 * server/httpBootstrap.ts —— 服务引导与路由装配（信标 adopt / 端口绑定 / 两条通道）
 *
 * ── 为什么整块独立成文件 ──
 *   本模块回答的是**进程级问题**：「这个端口上是不是已经有我的实例？」「绑哪个端口？」
 *   「宿主同源通道和独立端口各自怎么接？」——它与「某个 API 返回什么」完全无关，
 *   却是 http.ts 里最长的连续代码段（装配 400+ 行）。切开后：
 *     http.ts           —— 域装配 + 域链（谁处理哪个路径）
 *     httpBootstrap.ts  —— 进程引导 + 两条传输通道（怎么把一个请求送进域链）
 *
 * ── 崩溃安全（cycle-0 事故复盘，不可回退）──
 *   · `server.listen()` 的 `EADDRINUSE` 是**异步 `'error'` 事件**，`try/catch` 捕不到
 *     → 未捕获异常会击杀宿主进程。故 `tryListen` 用 Promise 受控回传，只让
 *     EADDRINUSE 走「换下一个端口」，其它错误继续抛。
 *   · 独立端口的请求回调**整体** 包在 try 内：没有宿主 webServer 兜底，
 *     畸形请求（非法 % 转义撞 URL/decodeURIComponent）必须在本层消化成 400。
 *   · `clientError` 兜底：客户端中途断开绝不冒泡为 uncaughtException。
 *
 * ── 两条通道必须同源（BL-ERR-02 / BL-HOST-06 / BL-PERF-08 的共同教训）──
 *   缓存策略走 `cacheControlFor`、响应写出走 `sendBody`、记账走 `recordFinished`——
 *   三件事都只有一份实现。曾经的形态是「同源侧漏了错误码」，后果是**生产主通道**的
 *   `telemetry.errorCodes` 恒空，而静态守卫只 grep 了一条通道，全绿。
 *
 * ── 依赖注入而不是 import ──
 *   `domains` / `aiBridge` / `telemetry` 是随热重载换代重建的模块级单例。
 *   直接 import http.ts 会成循环依赖并在 bundle 场景绑死旧代闭包，故由装配点注入。
 */
import { createServer } from 'node:http'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { CAPABILITIES } from '../shared/manifest.js'
import { isDeclaredEndpoint, recordFinished } from './telemetry.js'
import { statusForPayload } from './httpSupport.js'
import { cacheControlFor, sendBody, readBody, KG_MAX_BODY_BYTES, KG_NO_STORE_CACHE_CONTROL, applySecurityHeaders } from './httpTransport.js'
import { poolDbPath } from '../adapters/poolDb.js'
import { errFields } from '../shared/errors.js'
import { dispatchMediaEndpoint } from './httpMedia.js'
import { prewarmPaperIndex } from '../adapters/paperData.js'
import { createHttpScope, closeNodeServer, type HttpScope } from './httpScope.js'
import { confirmQuiet } from './httpScope.js'
import { renameSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

/** 装配期注入的依赖（一次性配置，避免模块级 import 造成循环） */
export interface HttpBootstrapDeps {
  /** 当前代域对象（路由分发要 domains.paperApi 等） */
  getDomains: () => any
  /** 宿主 AI 能力桥写入口（热重载新代必须能清空，否则残留旧代闭包——R7 同族） */
  setAiBridge: (bridge: any) => void
  /** 当前代 AI 能力桥读入口（imgsearch 域装配用） */
  getAiBridge: () => any
  /** 遥测实例 */
  telemetry: any
  /** 已声明端点集合（由 CAPABILITIES 单一事实源派生） */
  declaredEndpointSet: Set<string>
  /** 数据根（信标判「同一数据根」+ runtime.json 落盘） */
  dataDir: string
  /** runtime.json 路径 */
  runtimeFile: string
  /** 应用标识（信标自证身份） */
  appName: string
  /** 进程启动时刻（ms） */
  bootTs: number | (() => number)
  /** 根路径 JSON 指引（`/` 与 `/index.html` 的响应体） */
  rootInfo: () => any
  /** 域链入口（handleApi） */
  handleApi: (p: any, params: any, post: any, method: any, wsRaw: any, port: any) => Promise<any>
  /** 生命周期日志 */
  logLifecycle: (event: any, data?: any) => void
  /** 当前代数据根解析器（预热真题卷索引用） */
  getRepoRoot: () => string
  /** 登记当前代的独立端口/同源路由，用于有界卸载而非只调用同步 close。 */
  onServer?: (server: any) => void
  onRouteDrain?: (drain: () => Promise<boolean>) => (() => void) | void
  /** 测试注入：probePort 的假 fetch / 假状态响应（缺省用全局 fetch） */
  probeFetch?: typeof fetch
  probeStatus?: any
}

let deps: HttpBootstrapDeps | null = null

/** 装配点调用一次（热重载新代会用自己的 domains/telemetry 重新配置） */
export function configureHttpBootstrap(next: HttpBootstrapDeps): void {
  deps = next
}

/** 取装配期依赖；未配置是**编程错误**（不静默降级成空服务） */
function needDeps(): HttpBootstrapDeps {
  if (!deps) throw new Error('httpBootstrap 未配置依赖（configureHttpBootstrap 未调用）')
  return deps
}

/**
 * 探测端口上是否已有**本应用且同一数据根**的实例。
 *
 * ── cycle-75 BL-HOST-03：adopt 必须校验数据根（真实事故）──
 *   原判据只有 `j.app === APP_NAME`。于是**不同数据根的两个实例会互相 adopt**：
 *   沙箱 profile（`KG_DATA_DIR=~/.dsh/kaogong-sandbox`）启动时探测到
 *   主力 profile 的实例（`~/.dsh/kaogong`）→ 判定「已有实例」→ 直接复用，
 *   结果沙箱请求全部读写**用户的真实库**。
 *
 *   症状极隐蔽：沙箱日志显示「server-adopt」一切正常，但 `/api/status.dbPath`
 *   指向的是主力数据根；在沙箱里做任何写操作都落在用户数据上。
 *   与 INCIDENTS.md 记录的历史事故「手动起测试 server 后忘记清理 → 插件装回时
 *   adopt 到旧代码实例」是同族：**adopt 的判据必须足以证明「就是我要的那个实例」**，
 *   「同一个应用名」远不够——应用名相同但数据根/版本/代码代次都可以不同。
 *
 * 判据补两维：
 *   ① `dbPath` 的父目录必须等于本进程的 `DATA_DIR`（resolve 归一后比较，防斜杠/大小写差异）；
 *   ② 版本一致（跨版本 adopt 会让「装回新版却跑旧代码」的重演）。
 *   任一不符 → 视为「不是我的实例」，继续逐端口受控绑定（不 adopt、不抢占）。
 */
export function probePort(port: any) {
  const { dataDir, appName, probeFetch, probeStatus } = needDeps()
  const fetchFn = probeFetch || fetch
  const request = probeStatus !== undefined
    ? Promise.resolve(probeStatus)
    : fetchFn(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(700) }).then(r => r.json())
  return request
    .then((j: any) => {
      if (!j || j.app !== appName) return null
      /**
       * AUDIT-04：adopt 必须**同时证明同一数据根**。
       * dbPath 缺失/为空/非字符串（库未打开、旧实现状态、伪造响应）不再是「跳过校验」，
       * 而是「证明不了 → 不 adopt」（继续逐端口受控绑定，不抢占）。
       * 对照本进程目标库路径（dataDir 下的统一库），而不是仅比父目录——防路径穿越/同目录别名。
       */
      const dbp = typeof j.dbPath === 'string' ? j.dbPath : ''
      if (!dbp) return null
      let same = false
      try {
        const localDbPath = poolDbPath(dataDir)
        same = resolve(dbp) === resolve(localDbPath) && resolve(dirname(dbp)) === resolve(dataDir)
      } catch { same = false }
      if (!same) return null
      // ② 版本一致：跨版本 adopt = 「装了新版却跑旧代码」（历史事故形态）
      if (j.version && String(j.version) !== String(CAPABILITIES.plugin.version)) return null
      return j
    })
    .catch(() => null)
}

/** 受控绑定端口：`listen` 的 EADDRINUSE 是异步 error 事件，必须用 Promise 接住 */
export function tryListen(server: any, port: any, signal?: AbortSignal) {
  return new Promise((res, rej) => {
    let settled = false
    const cleanup = () => { server.removeListener('error', onError); server.removeListener('listening', onOk); signal?.removeEventListener('abort', onAbort) }
    const onError = (e: any) => { if (settled) return; settled = true; cleanup(); rej(e) }
    const onOk = () => { if (settled) return; settled = true; cleanup(); res(port) }
    const onAbort = () => { if (settled) return; settled = true; cleanup(); rej(signal?.reason || new DOMException('server start aborted', 'AbortError')) }
    if (signal?.aborted) { onAbort(); return }
    server.once('error', onError)
    server.once('listening', onOk)
    signal?.addEventListener('abort', onAbort, { once: true })
    server.listen(port, '127.0.0.1') // 仅回环，绝不暴露局域网
  })
}

/** 写 runtime.json 信标（同应用实例发现用；失败不影响启动） */
export function writeRuntime(info: any) {
  const { dataDir, runtimeFile, appName } = needDeps()
  try {
    mkdirSync(dataDir, { recursive: true })
    // 信标是纯观测边带；临时文件独占 + rename，避免并发启动写成半截 JSON。
    const tmp = runtimeFile + '.' + process.pid + '-' + randomUUID() + '.tmp'
    try {
      const boot = needDeps().bootTs
      writeFileSync(tmp, JSON.stringify({ app: appName, ...info, startedAt: new Date(typeof boot === 'function' ? boot() : boot).toISOString(), version: CAPABILITIES.plugin.version }, null, 2), { flag: 'wx' })
      renameSync(tmp, runtimeFile)
    } catch { try { unlinkSync(tmp) } catch { /* 临时文件未创建 */ } }
  } catch {}
}

/** 只撤下本进程写下的信标；不碰别的同类实例（多 profile 共用数据根时尤其重要）。 */
function clearRuntime(info: { port?: any, pid?: any }) {
  const { runtimeFile } = needDeps()
  try {
    const cur = JSON.parse(readFileSync(runtimeFile, 'utf8'))
    if (cur && cur.app === CAPABILITIES.plugin.name && cur.pid === process.pid && cur.port === info.port) unlinkSync(runtimeFile)
  } catch { /* 已被替换/不存在 */ }
}

/**
 * 启动服务：候选区间自 preferred 派生 5 端口；先探测同应用实例（adopt），
 * 否则逐端口受控绑定。返回 {server, port, adopted}；失败走 Promise reject。
 */
export async function startServer(preferredPort = 8400, options: any = {}) {
  const { setAiBridge, logLifecycle, getRepoRoot } = needDeps()
  setAiBridge(options.aiBridge)
  const publishRuntime = options.publishRuntime !== false
  const prewarm = options.prewarm !== false
  const ports = Array.from({ length: 5 }, (_, i) => preferredPort + i)
  let candidate: any = null
  const disposed = options.signal
  const isAborted = () => Boolean(disposed?.aborted)
  // 兼容既有调用契约：probe 前取消返回结构化取消；一旦进入绑定，取消也返回受控终态，
  // 不让 Host 的 startServer(...).catch 把正常停止记成启动失败。
  if (isAborted()) return { server: null, port: 0, adopted: false, cancelled: true }
  // 取消等待中的 bind 由 tryListen 的 AbortSignal 竞争收敛；已绑定的句柄由 catch/后续 shutdown 关闭。
  try {
  for (const port of ports) {
    if (isAborted()) return { server: null, port: 0, adopted: false, cancelled: true }
    const beacon = await probePort(port)
    if (isAborted()) return { server: null, port: 0, adopted: false, cancelled: true }
    if (beacon) { logLifecycle('server-adopt', { port, pid: beacon.pid }); return { server: null, port, adopted: true } }
    // 构造器就是本模块的 buildHttpServer：startServer 与它同属「进程引导」，不需要再绕一层注入
    const server = buildHttpServer(port)
    candidate = server
    try {
      await tryListen(server, port, disposed)
      if (isAborted()) {
        candidate = null
        await closeNodeServer(server, (server as any).__kgScope, 500)
        try { server.closeAllConnections?.() } catch {}
        return { server: null, port: 0, adopted: false, cancelled: true }
      }
      candidate = null
      if (publishRuntime) writeRuntime({ port, pid: process.pid })
      logLifecycle(publishRuntime ? 'server-listen' : 'server-listen-probe', { port })
      // cycle-14 性能：启动后后台分块预热真题卷索引（快照命中即毫秒级；无快照分块构建不阻塞事件循环）。
      // smoke 传 prewarm:false 关闭——避免预热与 R-P-03 快照实验互踩（预热会把缓存热好，耗时断言失真）。
      if (prewarm) prewarmPaperIndex(getRepoRoot(), needDeps().dataDir)
      const scope = (server as any).__kgScope as HttpScope
      const owned: { shutdown: (graceMs?: number) => Promise<{ closed: boolean, timedOut: boolean, alreadyClosed?: boolean }>, retired?: boolean } = {
    shutdown: async (graceMs = 1500) => {
      if (owned.retired) {
        const closed = await confirmQuiet(server, scope, Math.min(150, graceMs))
        return { closed, timedOut: !closed, alreadyClosed: true }
      }
      const r = await closeNodeServer(server, scope, graceMs)
      owned.retired = r.closed
      if (publishRuntime && r.closed) clearRuntime({ port, pid: process.pid })
      return r
    },
  }
  // 与统一 shutdown 的协作取消保持一致：直接 close 通过旧 API 调用 startServer 时，
  // 也应走有界排空/主动释放 keepalive，不再依赖无回调的同步 close。
  const onEarlyAbort = () => { void owned.shutdown(240).catch(() => {}) }
  if (isAborted()) onEarlyAbort()
  else disposed?.addEventListener('abort', onEarlyAbort, { once: true })
  needDeps().onServer?.(owned)
  return { server, port, adopted: false, scope, shutdown: async (graceMs?: number) => {
    disposed?.removeEventListener('abort', onEarlyAbort)
    const r = await owned.shutdown(graceMs)
    return r
  } }
    } catch (e) {
      if (candidate === server) {
        candidate = null
        if (isAborted() && !server.listening) {
          // tryListen 错误/取消竞争可能先于 listen 的 listening 事件交付；补关此时排队/半绑的句柄。
          // Node close() 也安全于尚未 listen 的 server；若以后才 listening，需同样确认真正 closed才称成功。
          try { server.close() } catch { /* 仍未进入绑定 */ }
        } else {
          try { await closeNodeServer(server, (server as any).__kgScope, 80) } catch { try { server.closeAllConnections?.() } catch {} }
        }
      }
      if (isAborted()) {
        try { server.closeAllConnections?.() } catch { /* 旧 Node */ }
        return { server: null, port: 0, adopted: false, cancelled: true }
      }
      if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') continue
      throw e
    }
  }
  throw Object.assign(new Error('端口区间不可用'), { code: 'NO_PORT' })
  } finally { /* 启动处理器由返回的 shutdown 负责撤除；tryListen 每次自行摘除 abort listener。 */ }
}

/**
 * AUDIT-04：两条通道统一的严格 JSON 请求体解析（空体 → {}；仅允许普通对象）。
 * 语法错误、非对象（数组/null/原始值）、尾随垃圾都返回 null（→ HTTP 400 BAD_REQUEST）。
 */
export function parseJsonObjectBody(raw: string): Record<string, any> | null {
  let parsed: any
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed
}

/** 传输层错误体：机器码 + 可行动指引，绝不携带内部异常原文 */
function badJsonBody() {
  return JSON.stringify({
    error: '请求体不是有效 JSON',
    ...errFields('BAD_REQUEST', '请求体必须是 JSON 对象（允许空体）；检查语法与 Content-Type: application/json'),
  })
}

/** 内部异常唯一出口：server 日志保留诊断细节，客户端只拿受控 500 INTERNAL */
function internalErrorBody(channel: string, e: any) {
  console.error(`[dsh-kaogong][${channel}] 未捕获内部异常:`, e)
  return JSON.stringify({
    error: '服务内部错误（未捕获异常）',
    ...errFields('INTERNAL', '查看服务端日志定位原因；服务仍可用，可稍后重试该请求'),
  })
}

/**
 * 宿主同源路由适配器（ctx.webServer，v1.4 cycle-3）。
 *
 * 请求路径口径：`rel = pathname.slice(mountPath.length)` —— 遥测与端点对账**都**按
 * 「相对挂载点的逻辑路径」（`/api/graph`）计，与 `CAPABILITIES.endpoints` 声明一致。
 * 记 `mountPath+rel`（`/kaogong/api/graph`）曾让能力对账 100% 失配（v1.8 白盒假阳性）。
 */
export function attachWebRoute(webServer: any, mountPath = '/kaogong', options: any = {}) {
  const { setAiBridge, getDomains, telemetry, declaredEndpointSet, rootInfo, handleApi, onRouteDrain } = needDeps()
  setAiBridge(options.aiBridge)
  const scope = createHttpScope()
  const handler = (req: any, res: any) => {
      if (scope.retiring) {
        try { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '1', 'Cache-Control': 'no-store' }); res.end('{"error":"服务正在更新，请稍后刷新"}') } catch {}
        return
      }
      scope.hold(res)
      const t0 = Date.now()
      // AUDIT-02：统一安全头（nosniff / DENY / no-referrer / same-origin）——覆盖含早期 4xx/204 在内的全部出口
      applySecurityHeaders(res)
      const url = new URL(req.url, 'http://host-root')
    const rel = url.pathname.slice(mountPath.length) || '/'
    const params = url.searchParams
    const wsRaw = params.get('ws') || undefined
    const finish = (status: any, type: any, body: any) => {
      // AUDIT-04：错误响应绝不被缓存（缓存策略本身仍由 cacheControlFor 单一事实源决定）
      // AUDIT-09：HTTP 200 的业务软失败/未就绪/空降级也不得被 30 秒内容缓存复用，
      // 否则临时未就绪或空结果会粘在浏览器缓存上，重试/安装后仍读到旧失败。
      if (Number(status) >= 400 || /"(?:error"\s*:|"ready"\s*:\s*false|"fallback"\s*:\s*true)/.test(String(body || ''))) {
        res.setHeader('Cache-Control', KG_NO_STORE_CACHE_CONTROL)
      }
      sendBody(res, status, type, body, req)
      // 遥测路径口径（v1.8.0 修复）：统一记「相对挂载点的逻辑路径」（/api/graph），
      // 与 CAPABILITIES.endpoints 声明口径一致。此前记 mountPath+rel（/kaogong/api/graph）
      // → 能力对账永远匹配不上 → 全部端点被判「未声明」，白盒面板失去意义（假阳性）。
      //
      // ── BL-ERR-02：同源通道也必须记错误码（cycle-76 BL-ERR-01 的半修复态）──
      // 收敛前本行只传 5 个参数、**漏了 errorCode**；而独立端口（本文件 :1400 附近）
      // 是传的。后果不是「少一个数字」：宿主同源路由是**生产默认主通道**
      // （ctx.webServer 挂 /kaogong），独立端口只在 webServer 懒到达/挂载失败时兜底
      // → `telemetry.errorCodes` 在真实使用中**永远为空** →
      //   · /api/telemetry.errorCodes 恒 {total:0,top:[],all:{}}；
      //   · snapshot 里「可重试码 >20 次 → warn」那条告警**在主通道从未有机会触发**；
      //   · BL-ERR-01 声称补上的「业务错误对监控不可见」，实际只补在一条几乎不用的通道上。
      // 与 v1.8 遥测口径 / cycle-18 影子端点 / cycle-19 UI 壳混入对账是同一族：
      // 语义两处实现 → 改了一处 → 那条通道静默失效，而静态守卫（只 grep 一处）全绿。
      // 现在两侧统一走 `recordFinished`（唯一实现，含错误码解析）。
      recordFinished(telemetry, rel, status, body, t0, isDeclaredEndpoint(rel, declaredEndpointSet))
    }
    /**
     * BL-PERF-08：同源通道同样按方法分流缓存策略（与独立端口同口径）。
     * 收敛前无条件 `no-store` → 宿主面板每次切视图都全量重传 `/api/papers`（692 KB）。
     * 见下方独立端口分支的同款注释（两侧必须同源，否则只改一处等于白改）。
     */
    // BL-HOST-06：走共用纯函数（实时性端点 no-store，其余 GET 可缓存）——两侧同源
    res.setHeader('Cache-Control', cacheControlFor(rel, req.method))
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    // BL-UI-20：旧 SPA 已移除 → 根路径给机器可读的 JSON 指引（不是 404：服务是活的，只是没有 HTML 界面）
    if (rel === '/' || rel === '/index.html') {
      return finish(200, 'application/json; charset=utf-8', JSON.stringify(rootInfo()))
    }
    if (rel.startsWith('/api/')) {
      // 图片端点走二进制流（T-018），不进 JSON 链路
      if (dispatchMediaEndpoint(rel, params, res, getDomains(), req.method)) return
      scope.track(readBody(req).then(async ({ body, tooLarge, incomplete }) => {
        // 排空期间已读取的请求不再执行；沿用版本/缓存头与结构化错误码。
        if (scope.retiring) { finish(503, 'application/json; charset=utf-8', JSON.stringify({ error: '服务正在更新，请稍后刷新', ...errFields('SERVICE_UPDATING', '插件重载完成后重试') })); return }
        if (tooLarge) { finish(413, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体超过 ' + KG_MAX_BODY_BYTES + ' 字节上限', ...errFields('PAYLOAD_TOO_LARGE', '精简请求体后重试') })); return }
        if (incomplete) { finish(400, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体未完整接收', ...errFields('BAD_REQUEST', '客户端连接中断或请求体被截断，请重试') })); return }
        // AUDIT-04：严格 JSON 解析在 try 外——语法/非对象错误是客户端问题，不能被内部异常兜底
        const post = body ? parseJsonObjectBody(body) : {}
        if (!post) { finish(400, 'application/json; charset=utf-8', badJsonBody()); return }
        try {
          const payload = await handleApi(rel, params, post, req.method, wsRaw, 0)
          // AUDIT-04：同源通道也走 statusForPayload（405/404/413 与独立端口同口径）
          const status = statusForPayload(payload)
          finish(status, 'application/json; charset=utf-8', JSON.stringify(payload))
        } catch (e) {
          finish(500, 'application/json; charset=utf-8', internalErrorBody('same-origin', e))
        }
      }).catch(() => { if (!res.writableEnded) finish(500, 'application/json; charset=utf-8', JSON.stringify({ error: '请求已中止', ...errFields('INTERNAL', '稍后重试该请求') })) }))
      return
    }
    finish(404, 'text/plain; charset=utf-8', 'Not found')
  }
  /**
   * ── 显式声明 `auth: 'required'`（cycle-39 · 市场评审 fkysly 的技术复核）──
   *
   * 评审意见（awesome-dsh-plugin PR #23115）：本插件通过
   * `webServer.register({ kind:'prefix', path, handler })` 注册路由，
   * 未声明准入策略，因此「移除 HTTP 路由风险披露」的做法不被接受。
   *
   * ── 官方语义（dsh-plugin-dev-kb · subsystems/web-server.md L57）──
   *   「匹配后，`auth` 直接或通过同步请求选择器解析为 anonymous、**required（默认）**
   *     或 deny。deny 直接返回 403；其余触发 webserver/authorize…」
   *
   * 也就是说：在 ≥0.2.2-rc.2 的宿主上不写 auth 也等价于 required。但**这条默认值是新引入的**——
   * `extra/upgrade-guide/v0.2.2-rc.2/connection-page-peer` 原文：
   *   「WebServer 注册新增 `auth: 'anonymous' | 'required' | 'deny'`…默认 required。
   *     **此前公开的 handler、resource、回退与 upgrade 需要显式声明匿名**」
   * 反向读这半句 = 在 0.2.2-rc.2 之前，未声明 auth 的路由是**公开（匿名）**的。
   *
   * 所以真实的兼容矩阵是：
   *   宿主 0.2.0-rc.2 ~ 0.2.2-rc.1 → 未声明 auth = 公开 → 任何人可调（披露属实）
   *   宿主 ≥0.2.2-rc.2            → 未声明 auth = required → 已受保护
   *
   * ── 修法（两条同时做，缺一不可）──
   *   ① 显式 `auth: 'required'`：让意图与宿主版本无关（旧宿主忽略未知键，不破坏；
   *      新宿主拿到的就是 required，而不是依赖某个版本的默认值）；
   *   ② `engines.dsh` 下界抬到 `>=0.2.3-alpha.1`：**不再声称支持「路由默认公开」的那几个版本**
   *      ——声明支持的版本必须与代码实际安全性一致，否则声明本身就是误导。
   *      上界保持开放（不写 `<0.4.0-0`，教训：未验证≠不兼容）。
   *
   * 注意 `connection.requestRejection` / `connection.admit` **不能**作为落点：
   * 官方 upgrade-guide（v0.2.2-rc.2）明确它们已被移除
   * （「Connection 移除 … `requestRejection`、`ConnectionRequestRejection`、
   *   `ConnectionAdmission` 与 `admitConnection`」），替代方案就是 `auth`。
   */
  let unregister: any
  try { unregister = webServer.register({ kind: 'prefix', path: mountPath, handler, auth: 'required' }) } catch (e) {
    scope.retiring = true
    throw e
  }
  const unmount = () => {
    scope.retiring = true
    try { if (typeof unregister === 'function') unregister() } catch { /* 宿主已注销 */ }
  }
  ;(unmount as any).drain = (graceMs = 1500): Promise<boolean> => {
    scope.retiring = true
    // 已经在途的处理器允许自然完成；超过预算的响应收窄后强制断开。
    return scope.drain(graceMs).then((ok) => { if (!ok) scope.destroyRemaining(); return ok })
  }
  const releaseOwnership = onRouteDrain?.(() => (unmount as any).drain(220))
  const release = () => { try { releaseOwnership?.() } catch { /* 已换代 */ }; unmount() }
  return Object.assign(release, { drain: (graceMs = 1500): Promise<boolean> => (unmount as any).drain(graceMs) })
}

/**
 * 独立端口服务（宿主的 webServer 懒到达 / 挂载失败时的兜底通道）。
 *
 * 与同源通道**共用** `cacheControlFor` / `sendBody` / `recordFinished` / `handleApi`，
 * 差异只有两处且都是有意的：① 多一层 Host/Origin 加固（独立端口暴露面更大）；
 * ② 业务载荷要经 `statusForPayload` 映射状态码（同源通道固定 200，由宿主自己处理）。
 */
export function buildHttpServer(port: any) {
  const { getDomains, telemetry, declaredEndpointSet, rootInfo, handleApi } = needDeps()
  const server = createServer((req, res) => {
    // 兼容性防线（R8）：畸形请求（非法 % 转义撞 URL/decodeURIComponent 等）必须
    // 在本回调内消化为 400 —— 独立端口没有宿主 webServer 的兜底，
    // 未捕获异常会直接击杀宿主进程（cycle-0 同族）。
    try {
      const scope = (server as any).__kgScope as HttpScope | undefined
      if (scope?.retiring) { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '1', 'Cache-Control': 'no-store' }); res.end('{"error":"服务正在更新，请稍后刷新"}'); return }
      scope?.hold(res)
      const t0 = Date.now()
      // AUDIT-02：独立端口同样在入口写统一安全头（与同源通道共用 applySecurityHeaders）
      applySecurityHeaders(res)
      // applySecurityHeaders 含 DENY/nosniff/no-referrer，先于任何早期出口。
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)
      // 独立端口也接受带挂载前缀（/kaogong/...）的路径：同源改写的图片 URL 在两种通道下通用
      const rawPath = url.pathname
      const path = rawPath.startsWith('/kaogong/') ? rawPath.slice('/kaogong'.length) : rawPath
      const params = url.searchParams
      const wsRaw = params.get('ws') || undefined

      /**
       * ── CORS 加固（cycle-68 · 市场评审指出的真实安全缺陷）──
       *
       * 原实现无条件 `Access-Control-Allow-Origin: *`，配合「只绑 127.0.0.1」看似安全，
       * 实际**本机任何网页**（用户浏览的任意站点）都能用 `fetch('http://127.0.0.1:8400/api/…')`
       * 读到本地库数据、甚至 POST /api/check 写进度 —— 上游 awesome-dsh-plugin 的条目里
       * 维护者就明确写了这一点（"Its HTTP routes have no DSH access check, so a web page
       * open in your browser could call them."）。
       *
       * 正解 = **回环来源才放行**（与「只绑 127.0.0.1」口径一致）：
       *   · 同源请求（浏览器导航/同源 fetch）不带 Origin 或带本机回环 Origin → 放行
       *   · 跨站 web 页面（Origin 是 https://evil.com）→ 不返回 CORS 头 → 浏览器读不到响应
       * 注意：CORS 只防「读响应」，防不住「写副作用」（POST 仍会到达服务端）。
       * 故同时对**变更类方法**做 Origin 校验：非法来源直接 403，不执行任何写操作。
       */
      const origin = String(req.headers.origin || '')
      /**
       * BL-SEC-04（sec-audit 实测）：**Origin 只放行本服务自己的端口**。
       *
       * 收敛前正则是 `…(:\d+)?$`——**任意 localhost 端口都放行**。
       * 实测：`Origin: http://localhost:3000` 的 GET 会被回显 ACAO（可读响应），
       * POST 也能写成功。这意味着用户本机**跑着任何别的 web 服务**（开发服务器、
       * 笔记本/编辑器内置预览、恶意 npm postinstall 起的服务）都能读写本插件的全部数据。
       * 现在：只认 `127.0.0.1:<本端口>` / `localhost:<本端口>` / `[::1]:<本端口>`，
       * 以及不带端口的形态（同源导航在 80/443 之外的等价表达，浏览器极少这样发）。
       */
      const selfPort = String(port || '')
      const loopbackRe = new RegExp('^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\])(?::' + selfPort + ')?$')
      const originOk = !origin || loopbackRe.test(origin)
      /**
       * BL-SEC-04：**Host 白名单**（防 DNS rebinding）。
       *
       * Origin 能挡「跨站页面发请求」，但挡不住 DNS rebinding：
       * 攻击者让 `evil.com` 先解析到自己的服务器、再改解析到 127.0.0.1，
       * 此时页面**同源**（Origin 是 evil.com），浏览器不会加 CORS 限制，
       * 而请求确实打到本机端口。实测收敛前 `Host: evil.com:8400` 返回 200 且带 `ACAO: null`。
       * 正解 = 校验 Host 头必须是本机回环（这是防 rebinding 的标准手段）：
       * rebinding 场景下 Host 仍是 `evil.com`，会被这里拒掉。
       */
      const host = String(req.headers.host || '')
      const hostOk = !host || new RegExp('^(127\\.0\\.0\\.1|localhost|\\[::1\\])(?::' + selfPort + ')?$').test(host)
      if (!hostOk) {
        res.setHeader('Cache-Control', 'no-store')
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: '拒绝非本机 Host（疑似 DNS rebinding）', host }))
        return
      }
      if (originOk) {
        // 回显具体来源而非 `*`：`*` 会让任何站点都能读；回显回环来源则只对同源生效
        res.setHeader('Access-Control-Allow-Origin', origin || 'null')
        res.setHeader('Vary', 'Origin')
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      /**
       * BL-PERF-08：**只读 GET 允许私有缓存，写请求仍 no-store**。
       *
       * 收敛前无条件 `no-store`，把「HTTP 缓存」整层关掉：`/api/papers`（692 KB）、
       * `/api/capabilities`、`/api/pool/health` 等几乎不变的只读响应每次全量重传。
       * 现在：GET → `private, max-age=30`（私有缓存 30s，够吸收一次页面内的重复取数，
       * 又短到用户改完数据刷新就能看到）；非 GET → `no-store`（写响应绝不可缓存）。
       * `private` 而非 `public`：响应含 per-ws 进度，不能被中间代理共享。
       */
      // BL-HOST-06：与同源通道共用 cacheControlFor（实时性端点 no-store）
      res.setHeader('Cache-Control', cacheControlFor(path, req.method))
      // 变更类请求的跨站拦截（CORS 管不住写副作用，必须服务端拒绝）
      if (!originOk && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: '拒绝跨站写请求（来源不被信任）', origin }))
        return
      }
      const finish = (status: any, type: any, body: any) => {
        // AUDIT-04：错误响应绝不被缓存（缓存策略本身仍由 cacheControlFor 单一事实源决定）
        if (Number(status) >= 400 || /"(?:error"\s*:|"ready"\s*:\s*false|"fallback"\s*:\s*true)/.test(String(body || ''))) {
          res.setHeader('Cache-Control', KG_NO_STORE_CACHE_CONTROL)
        }
        sendBody(res, status, type, body, req)
        /**
         * BL-ERR-02：记账收敛到 `recordFinished`（与同源通道同一个实现）。
         *
         * 这里原本是本文件**唯一**正确记账的地方（带错误码），而生产主通道
         * （`attachWebRoute`）漏了同一件事——两处实现必然漂移，故合并为共用函数。
         * 语义不变：错误判定 = `status >= 400` ∨ 有业务错误码（后者由 recordFinished 解析）。
         */
        recordFinished(telemetry, path, status, body, t0, isDeclaredEndpoint(path, declaredEndpointSet))
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); recordFinished(telemetry, path, 204, '', t0, true); return }
      // BL-UI-20：与同源通道同口径（两侧共用 rootInfo，避免「只改一处」）
      if (path === '/' || path === '/index.html') {
        return finish(200, 'application/json; charset=utf-8', JSON.stringify(rootInfo()))
      }
      if (path.startsWith('/api/')) {
        // 图片端点走二进制流（T-018），不进 JSON 链路
        if (dispatchMediaEndpoint(path, params, res, getDomains(), req.method)) return
        void scope?.track(readBody(req).then(async ({ body, tooLarge, incomplete }) => {
          if (scope?.retiring) { finish(503, 'application/json; charset=utf-8', JSON.stringify({ error: '服务正在更新，请稍后刷新', ...errFields('SERVICE_UPDATING', '插件重载完成后重试') })); return }
          if (tooLarge) { finish(413, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体超过 ' + KG_MAX_BODY_BYTES + ' 字节上限', ...errFields('PAYLOAD_TOO_LARGE', '精简请求体后重试') })); return }
          if (incomplete) { finish(400, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体未完整接收', ...errFields('BAD_REQUEST', '客户端连接中断或请求体被截断，请重试') })); return }
          try {
            // AUDIT-04：两通道共用 parseJsonObjectBody（非法 JSON / null / 数组 / 原始值 → 400）
            const post = body ? parseJsonObjectBody(body) : {}
            if (!post) { finish(400, 'application/json; charset=utf-8', badJsonBody()); return }
            const payload = await handleApi(path, params, post, req.method, wsRaw, port)
            // cycle-76 BL-ERR-01：状态码映射已外提为纯函数 `statusForPayload`
            //（读机器码优先、文案兜底；见该函数注释）
            const status = statusForPayload(payload)
            finish(status, 'application/json; charset=utf-8', JSON.stringify(payload))
          } catch (e) {
            finish(500, 'application/json; charset=utf-8', internalErrorBody('standalone', e))
          }
        }).catch(() => { if (!res.writableEnded) finish(500, 'application/json; charset=utf-8', JSON.stringify({ error: '请求已中止', ...errFields('INTERNAL', '稍后重试该请求') })) }))
        return
      }
      finish(404, 'text/plain; charset=utf-8', 'Not found')
    } catch {
      try { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('Bad request') } catch { /* 头已发出则放弃 */ }
    }
  })
  // socket 级错误兜底（客户端中途断开等）：绝不冒泡为 uncaughtException
  server.on('clientError', (err, socket) => { try { socket.destroy() } catch {} })
  ;(server as any).__kgScope = createHttpScope()
  return server
}
