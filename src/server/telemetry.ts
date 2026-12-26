/**
 * server/telemetry.ts — 遥测域（cycle-34 复杂度预算治理外提）
 *
 * ── 为什么外提（cycle-13 教训① 的固定拆法）──
 *   `http.ts` 引入统一题目池域后复杂度达 **201 > 预算 180**（band-detector 热点 #1）。
 *   沿用项目既有拆法：**只读纯函数外提 + 闭包值同名参数穿线**——
 *   本文件承载「遥测记录与快照」这一自洽单元（记录 → 分位 → 快照 → 告警），
 *   `http.ts` 侧只保留调用点，**函数体逐语义等价**（不做行为改动）。
 *
 * ── 边界纪律 ──
 *   · 只读 + 进程内状态（不碰文件系统、不碰数据库）；
 *   · 未声明端点只进 `__unmatched__` 聚合桶（不进端点对账表——cycle-18 ㉗）；
 *   · UI 壳路径（'/' 与 '/index.html'）不进对账（cycle-19 ㉞）；
 *   · 告警阈值与排序**稳定可复现**（同输入两次输出深相等）。
 */

/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

// cycle-49 内核收敛：分位函数改用 shared/kernel 单一事实源
//（原本地 percentile 与 methodologyApi.ts 逐字重复，现删除）。
import { percentile, ringPush } from '../shared/kernel.js'
// cycle-76 BL-ERR-01：错误码语义（retryable/layer）—— 告警分级用
// BL-ERR-02：readErrorCode 供 errorCodeOf 复用（两条 HTTP 通道共用的唯一解析点）
import { isRetryable, errorLayer, readErrorCode } from '../shared/errors.js'

/** 单端点统计（环形延迟样本 + 计数） */
export interface EpStat { count: number; errors: number; lat: number[]; lastTs?: number }

/** 未声明端点的聚合桶键（不进端点对账表，避免永久「影子端点」） */
export const UNMATCHED_BUCKET = '__unmatched__'

/** 延迟环形样本上限 */
const LAT_RING = 100

/**
 * 告警阈值**唯一事实源**（MA-08 加固，2026-12-25）。
 *
 * 收敛前同一文件里散着四种阈值表达：`0.01`（比例）、文案里的「1%」、
 * 错误码告警的 `20`（绝对次数）、以及 `errRate.toFixed(3)` 的第三种精度口径。
 * 它们**当前彼此一致**（0.01 就是 1%）——没有功能缺陷；
 * 但审计时我曾把 `> 0.01` 一眼误读成「0.01%」。可读性风险本身就是缺陷：
 *   · 比例类阈值用**显式命名**的常量，文案由同一个常量插值生成（改一处文案自动跟）；
 *   · 比例与绝对次数是**两种不同量纲**（低流量下比例会叫、高流量下次数才有意义），
 *     这里分别命名并各自注释选型理由，而不是都裸写成数字。
 */
export const ALERT_THRESHOLDS = {
  /** 端点延迟：p95 超过它 → warn（ms） */
  p95WarnMs: 200,
  /** 端点延迟：p95 超过它 → error（ms） */
  p95ErrorMs: 500,
  /**
   * 错误率（0~1 的**比例**）：超过它 → warn。`0.01` 即 1%。
   * 用比例而非「次数」：错误率是端点自身的质量，低流量下也应有意义。
   */
  errorRateWarn: 0.01,
  /**
   * 可重试错误码的**绝对次数**：超过它 → warn。
   * 为什么不用比例：比例在低流量下会乱叫；而「同一种错撞了 20 次」
   * 无论流量多少都值得看一眼（说明某个依赖长期不可用）。
   */
  retryableCodeWarnCount: 20,
} as const

/** 比例阈值 → 可读文案（`0.01` → `1%`）——文案与常量同源，不会各写一份 */
export function alertPercentText(ratio: number): string {
  return String(+(ratio * 100).toFixed(2)) + '%'
}

/** 遥测状态（进程内；由 createTelemetry 持有） */
export interface TelemetryState {
  endpoints: Record<string, EpStat>
  requests: number[]
  window: number
  /**
   * cycle-76 BL-ERR-01：**按错误码聚合的计数**。
   *
   * ── 为什么必须单独一维 ──
   *   `EpStat.errors` 的口径是「HTTP 状态码 >= 400」。而本项目的业务错误
   *   **刻意仍返回 200**（「请求成功处理、但结果是错误」——如 `{error:'统一池未就绪'}`），
   *   否则会破坏全部既有前端断言。结果是：
   *     · 用户反复遇到「池未就绪」→ 端点 errors 恒 0 → 监控完全看不见；
   *     · 白盒面板上这个端点健康度满分，而用户实际上一个题都刷不了。
   *   这是「度量口径假阴性」（教训㉖ / BL-UI-11 同族）：**维度选错了，指标恒绿**。
   *
   *   加上这一维后，`/api/telemetry` 能回答「用户最常撞到哪类错误」——
   *   这比 p95 更接近真实体验。零成本（一次对象自增），且不影响既有字段。
   */
  errorCodes: Record<string, number>
}

/** 创建独立的遥测状态（便于测试隔离；避免模块级可变状态跨 fiber 残留——教训 R7） */
export function createTelemetry(): TelemetryState {
  return { endpoints: {}, requests: [], window: 60_000, errorCodes: {} }
}

/**
 * 是否为已声明端点。
 * 非 /api/* 路径（UI/静态）不参与端点对账，一律视为 matched；
 * UI 壳路径（'/' 与 '/index.html'）同样不进对账——它们是页面壳而非能力端点。
 */
export function isDeclaredEndpoint(path: any, declaredSet: Set<string>): boolean {
  const p = String(path || '')
  if (p === '/' || p === '/index.html') return true
  if (!p.startsWith('/api/')) return true
  return declaredSet.has(p)
}

/**
 * 记录一次请求（计数 + 延迟样本 + 时间戳窗口）。
 *
 * ── BL-SEC-05（sec-audit 实测）──
 * 收敛前 `key = declared === false ? UNMATCHED_BUCKET : path`，而调用方传的是
 * `isDeclaredEndpoint(...)` —— 该函数对**非 `/api/` 路径一律返回 true**（UI/静态不分桶）。
 * 于是任意非 API 路径都会以**自身全名**成为 endpoints 表的新 key：
 * 实测扫 30 次 `/probe-N` → endpoints 从 8 涨到 38，且
 * `/api/capabilities.reconciliation.missingProducers` 冒出 30 条垃圾路径（**污染对账**）。
 *
 * 与 cycle-18 ㉗「影子端点」、cycle-19 ㉞「UI 壳混入对账」是同族：**记什么**必须显式收窄。
 * 现在：只有 `/api/` 前缀才可能进端点表，其余（UI/静态/扫描探针）一律进 `__unmatched__` 桶
 * ——观测余量保留（能看到有人扫），但对账不被污染。
 */
export function recordRequest(telemetry: TelemetryState, path: any, ms: any, isError: any, declared?: boolean, errorCode?: any): void {
  const p = String(path || '')
  const isApiPath = p.startsWith('/api/')
  const key = (declared === false || !isApiPath) ? UNMATCHED_BUCKET : p
  const t = (telemetry.endpoints[key] = telemetry.endpoints[key] || { count: 0, errors: 0, lat: [] })
  t.count++
  if (isError) t.errors++
  /**
   * cycle-76 BL-ERR-01：错误码单独聚合（见 TelemetryState.errorCodes 的注释）。
   * 只在**确有错误码**时才记账——正常响应不该产生噪声键。
   */
  if (errorCode) {
    const c = String(errorCode)
    if (c) {
      if (!telemetry.errorCodes) telemetry.errorCodes = {}
      telemetry.errorCodes[c] = (telemetry.errorCodes[c] || 0) + 1
    }
  }
  ringPush(t.lat, Math.round(ms), LAT_RING)
  t.lastTs = Date.now()
  ringPush(telemetry.requests, t.lastTs, 1000)
}

/**
 * 从响应体里读错误码（**纯函数**，两条 HTTP 通道共用）。
 *
 * BL-ERR-02：此前这段逻辑只在独立端口的 `finish` 里手写了一遍，
 * 同源通道（生产主通道）漏了 → `errorCodes` 在真实使用中恒空。
 * 抽出来是为了让「记什么码」只有一个实现，两侧不可能再分叉。
 *
 * @param body 已序列化的响应体（string）或已解析对象
 * @returns 错误码字符串；无错误/解析失败返回 ''（**不臆造**）
 */
export function errorCodeOf(body: any): string {
  try {
    const b = typeof body === 'string' ? JSON.parse(body) : body
    return readErrorCode(b) || ''
  } catch { return '' }
}

/**
 * 「发响应 + 记遥测」的唯一收敛点（两条通道都调这个，**禁止再各写一份**）。
 *
 * 为什么要把它做成一个函数而不是「两边各写两行」：本项目的三轮假漂移事故
 * （v1.8 遥测路径口径 / cycle-18 影子端点 / cycle-19 UI 壳混入对账）全是
 * 「同一语义两处实现，改了一处」；BL-ERR-02 是第四个同族。
 * 结构上只留一个实现，就不会有第五个。
 *
 * ⚠️ 本函数**只记账、不发响应**——发包仍由调用方 `sendBody` 完成，
 *    因为两条通道的 res 句柄类型不同（宿主 webServer 与 node:http）。
 *    调用顺序无关：记账在发包前后都等价（只依赖 body 与 status）。
 */
export function recordFinished(
  telemetry: TelemetryState,
  path: any,
  status: any,
  body: any,
  t0: number,
  declared?: boolean,
): void {
  const code = errorCodeOf(body)
  /**
   * 错误判定口径（**与独立端口逐字同义**）：
   *   · `status >= 400` → 传输层错误；
   *   · 业务错误刻意返回 200（见 TelemetryState.errorCodes 注释），
   *     它们靠 `errorCode` 这一维被看见，而不是靠 status。
   */
  recordRequest(telemetry, path, Date.now() - t0, Number(status) >= 400, declared, code)
}

/**
 * percentile 由 shared/kernel.ts 导出；此处保留 re-export 以维持既有 import 兼容
 *（tests 与其它模块可能从 telemetry 直接引用，verbatimModuleSyntax 保证纯类型/重导出擦除可控）。
 */
export { percentile } from '../shared/kernel.js'

/**
 * 遥测快照（端点表 + 全局直方图 + 慢端点排行 + 告警）。
 *
 * @param telemetry 遥测状态
 * @param declaredCount 已声明端点数（能力矩阵长度）——口径与 manifest 同源
 * @param bootTs 进程启动时间戳（uptimeSec 基准）
 */
export function telemetrySnapshot(telemetry: TelemetryState, declaredCount: number, bootTs: number): any {
  const now = Date.now()
  const inWindow = telemetry.requests.filter(ts => now - ts < telemetry.window).length
  const eps: any = {}
  let unmatchedCount = 0, unmatchedErrors = 0
  for (const [path, t] of entries(telemetry.endpoints)) {
    // 未声明端点的请求只进聚合桶，不混入端点对账表（否则会成为永久「影子端点」）
    if (path === UNMATCHED_BUCKET) { unmatchedCount = t.count; unmatchedErrors = t.errors; continue }
    const sorted = [...t.lat].sort((a, b) => a - b)
    eps[path] = {
      count: t.count, errors: t.errors,
      errRate: t.count ? +(t.errors / t.count).toFixed(3) : 0,
      p50: percentile(sorted, 50), p95: percentile(sorted, 95),
      lastActive: t.lastTs ? Math.round((now - t.lastTs) / 1000) : null,
      series: t.lat,
    }
  }
  const totalReq: number = (Object.values(eps) as any[]).reduce((s: number, e: any) => s + e.count, 0)
  const totalErr: number = (Object.values(eps) as any[]).reduce((s: number, e: any) => s + e.errors, 0)

  // ── 全局延迟直方图（各端点最新环形样本合并，有序统计）──
  const allLat: number[] = []
  for (const t of Object.values(telemetry.endpoints) as EpStat[]) allLat.push(...t.lat)
  allLat.sort((a, b) => a - b)
  const histogram = {
    p50: percentile(allLat, 50), p90: percentile(allLat, 90),
    p95: percentile(allLat, 95), p99: percentile(allLat, 99),
    max: allLat.length ? allLat[allLat.length - 1] : 0,
  }

  // ── 慢端点排行（p95 降序 → count 降序 → path 字典序，稳定可复现）──
  const topSlow = entries(eps)
    .filter(([path]) => !path.includes('-img')) // 二进制流不计入慢端点排名
    .map(([path, e]: [string, any]) => ({ path, p95: e.p95, count: e.count }))
    .sort((a, b) => b.p95 - a.p95 || b.count - a.count || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, 10)

  // ── 告警（阈值全部取自 ALERT_THRESHOLDS 单一事实源；文案由同源常量插值）──
  const alerts: any[] = []
  for (const [path, e] of entries(eps) as Array<[string, any]>) {
    if (e.p95 > ALERT_THRESHOLDS.p95ErrorMs) alerts.push({ level: 'error', msg: `${path} p95 ${e.p95}ms 超过 ${ALERT_THRESHOLDS.p95ErrorMs}ms` })
    else if (e.p95 > ALERT_THRESHOLDS.p95WarnMs) alerts.push({ level: 'warn', msg: `${path} p95 ${e.p95}ms 超过 ${ALERT_THRESHOLDS.p95WarnMs}ms` })
    if (e.count > 0 && e.errors / e.count > ALERT_THRESHOLDS.errorRateWarn) {
      alerts.push({ level: 'warn', msg: `${path} 错误率 ${(e.errors / e.count * 100).toFixed(1)}% 超过 ${alertPercentText(ALERT_THRESHOLDS.errorRateWarn)}` })
    }
  }
  if (totalReq > 0 && totalErr / totalReq > ALERT_THRESHOLDS.errorRateWarn) {
    alerts.push({ level: 'warn', msg: `全局错误率 ${(totalErr / totalReq * 100).toFixed(1)}% 超过 ${alertPercentText(ALERT_THRESHOLDS.errorRateWarn)}` })
  }
  // 命中未声明端点的请求（拼错/扫描器/旧客户端）——有量就提示，但不进端点表
  if (unmatchedCount > 0) {
    alerts.push({ level: 'info', msg: `有 ${unmatchedCount} 次请求命中未声明端点（已聚合，未计入端点对账）` })
  }
  /**
   * cycle-76 BL-ERR-01：**业务错误按码告警**——补上「业务错误对监控不可见」的洞。
   *
   * 背景：业务错误刻意返回 200（不破坏既有断言），所以 `errors` 恒 0、
   * 告警永远不会为「池未就绪」这类真实体验问题亮灯。这里用错误码独立聚合补上：
   *   · 任一码累计出现 → info（让面板能显示「用户最常撞到什么」）
   *   · 可重试码高频出现（>20 次）→ warn（说明某个依赖长期不可用，
   *     例如池一直没建、数据根不可写）
   * 阈值用绝对值而非比例：比例在低流量下会乱叫，而「同一种错撞了 20 次」
   * 无论流量多少都值得看一眼。
   */
  const errorCodes = telemetry.errorCodes || {}
  const errorTop = Object.entries(errorCodes)
    .map(([code, count]) => ({ code, count, retryable: isRetryable(code), layer: errorLayer(code) }))
    .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  for (const e of errorTop) {
    if (e.count > ALERT_THRESHOLDS.retryableCodeWarnCount && e.retryable) {
      alerts.push({ level: 'warn', msg: `错误码 ${e.code} 已出现 ${e.count} 次（可重试但持续发生，依赖可能长期不可用）` })
    }
  }
  // 稳定排序：error 在前，同级按消息字典序（避免 telemetry 插入序导致抖动）
  alerts.sort((a, b) => (a.level === b.level
    ? (a.msg < b.msg ? -1 : a.msg > b.msg ? 1 : 0)
    : (a.level === 'error' ? -1 : 1)))

  return {
    uptimeSec: Math.round((now - bootTs) / 1000),
    qpsWindow: +(inWindow / (telemetry.window / 1000)).toFixed(3),
    totalRequests: totalReq,
    endpoints: eps,
    activeEndpoints: Object.keys(eps).length,
    declaredEndpoints: declaredCount,
    coverage: +(Object.keys(eps).length / declaredCount).toFixed(3),
    histogram,
    topSlow,
    alerts,
    // 未声明端点请求的可观测余量（不含具体路径，避免影子端点回流；
    // 有计数就说明「有人在打不存在的 API」——这个信号本身必须保留）
    unmatched: { count: unmatchedCount, errors: unmatchedErrors },
    /**
     * cycle-76 BL-ERR-01：按错误码聚合（含 retryable/layer 语义），
     * 让「业务错误」与「HTTP 错误」两个口径都能被看到。
     */
    errorCodes: { total: errorTop.reduce((s, e) => s + e.count, 0), top: errorTop.slice(0, 12), all: errorCodes },
  }
}
