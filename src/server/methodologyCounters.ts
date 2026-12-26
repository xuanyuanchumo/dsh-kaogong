/**
 * server/methodologyCounters.ts —— 方法论域白盒计数器（BL-SPLIT-01 拆出）
 *
 * ── 状态与读写它的代码必须同文件（本仓已多次踩到）──
 *   `wsSlots` 是**模块级可变状态**：按 ws 分槽、LRU 淘汰。它的读（getCounter）、
 *   写（getCounter / note / recordCall）若散在别的文件里，「谁持有、谁淘汰、谁清零」
 *   就再也说不清——正是本仓「模块级状态 + cleanup」事故族的结构。
 *   故整个计数器（类型 + 分槽表 + 读改写函数）作为一个模块存在。
 *
 * ── 为什么是模块级而不是实例级 ──
 *   换数据根会重建域实例（buildDomains）。计数器若挂在实例里，链路证据会随重建清零，
 *   白盒面板上的 p50/p95 与命中数会「凭空归零」——那不是真实流量，是观测断层。
 *   故计数器活过实例重建；只有 `resetMethodologyIndex` 管的**索引缓存**才是实例级的。
 *
 * ── ws 分槽（cycle-17 ㉙ R20 事故推论）──
 *   A/B 两个工作区的命中数必须互不污染：wsKey 由 ws.ts 的 store.wsKey(raw) 归一
 *   （slug-hash8），本模块只按 key 分槽，不认识「工作区」三个字。
 */

import { percentile, ringPush, kgRound2 as round2, kgRound4 as round4 } from '../shared/kernel.js'
import { HS13_ENDPOINTS } from './methodologyEndpoints.js'

// ── trace 环形缓冲参数 ──
export const RECENT_RING = 200      // recent 事件环形容量（只保留最近 200 条，防内存无界增长）
export const TRACE_RECENT = 20      // trace 响应实际返回条数
export const LAT_RING = 100         // 每端点延迟样本环形（与 http.ts telemetry 同规格）
export const WS_SLOT_LIMIT = 24     // ws 分槽上限（LRU 淘汰最久未访问的工作区）

export interface EpLocus { hits: number; lat: number[]; lastAt: number }
export interface WsCounter {
  endpoints: Record<string, EpLocus>
  searches: { total: number; hit: number; miss: number; empty: number }
  docs: Record<string, number>
  recent: Array<{ at: number; kind: string; detail: string; ms: number }>
}

function newCounter(): WsCounter {
  const endpoints: Record<string, EpLocus> = {}
  for (const p of HS13_ENDPOINTS) endpoints[p] = { hits: 0, lat: [], lastAt: 0 }
  return { endpoints, searches: { total: 0, hit: 0, miss: 0, empty: 0 }, docs: {}, recent: [] }
}

/** ws 分槽表：LRU（Map 插入序 = 访问序，命中即重插到尾部） */
const wsSlots = new Map<string, WsCounter>()

export function getCounter(wsKey: string): WsCounter {
  let c = wsSlots.get(wsKey)
  if (c) {
    wsSlots.delete(wsKey)
    wsSlots.set(wsKey, c)   // 触碰 → 移到队尾（最热）
    return c
  }
  c = newCounter()
  wsSlots.set(wsKey, c)
  if (wsSlots.size > WS_SLOT_LIMIT) {
    const oldest = wsSlots.keys().next()
    if (!oldest.done) wsSlots.delete(oldest.value as string)
  }
  return c
}

/** 当前分槽数（trace 的 ring 段展示用；不暴露分槽表本身，防外部乱改 LRU 序） */
export function wsSlotsSize(): number {
  return wsSlots.size
}

/** 记一条链路事件（环形 200；detail 强制字符串化，防非字符串污染 JSON） */
export function note(c: WsCounter, kind: string, detail: any, ms: number): void {
  ringPush(c.recent, {
    at: Date.now(),
    kind,
    detail: typeof detail === 'string' ? detail : String(detail == null ? '' : detail),
    ms: round2(ms),
  }, RECENT_RING)
}

// ── 端点调用的读改写（handle / handleAsync 共用的唯一实现）──

/**
 * 取本端点槽位并记这次调用：`hits` 先自增，`lastAt` 记开始时刻。
 *
 * 为什么先自增：trace 自身也要体现「本次调用已计入」——否则用户刚点开白盒面板，
 * 看到的 trace.hits 里没有这次点击，会以为计数器坏了。
 */
export function beginCall(c: WsCounter, path: string, startedAt: number): EpLocus {
  const ep = (c.endpoints[path] = c.endpoints[path] || { hits: 0, lat: [], lastAt: 0 })
  ep.hits++
  ep.lastAt = startedAt
  return ep
}

/** 记一条延迟样本（毫秒，环形 100，与 telemetry 同规格） */
export function recordLatin(ep: EpLocus, ms: number): void {
  ringPush(ep.lat, ms, LAT_RING)
}

/** 端点延迟分位（p50/p95）。排序副本，不改原样本序 */
export function latPercentiles(e: EpLocus): { p50: number; p95: number; samples: number } {
  const sorted = e.lat.slice().sort((a, b) => a - b)
  return {
    p50: round2(percentile(sorted, 50)),
    p95: round2(percentile(sorted, 95)),
    samples: e.lat.length,
  }
}

/** 搜索命中率口径：分母只算真实检索（空查询不进分母，见 apiSearch 注释） */
export function hitRateOf(c: WsCounter): number {
  return c.searches.total ? round4(c.searches.hit / c.searches.total) : 0
}
