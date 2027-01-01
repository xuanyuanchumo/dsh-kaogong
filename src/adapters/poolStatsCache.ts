/**
 * adapters/poolStatsCache.ts — 库统计的**进程内缓存与失效图**（BL-SPLIT-01）
 *
 * ── 为什么单独成模块 ──
 *   它是 poolDb.ts 里**唯一持有模块级可变状态**的部分：一个 Map（statsCache）+
 *   一张失效级联表（STATS_CACHE_DEPS）+ 一个 builtAt 记录表。
 *   其余函数全是「拿 db 句柄算一次」的无状态操作。
 *
 *   混在一起的实际代价（本仓真实踩过）：
 *     · 热重载时「谁持有这个 Map、谁负责清」需要通读 1600 行才能确认；
 *     · cycle-7x 的 worker 跨线程失效事故（worker 有独立模块实例，主线程 Map 不会被清）
 *       正是因为「缓存与业务逻辑同文件」导致清理点不显眼。
 *   单独成模块后，「缓存的持有者」在文件层面就一目了然。
 *
 * ── 纪律 ──
 *   · 本模块只做**缓存与失效**，不做业务计算（计算由调用方传入 compute）；
 *   · `invalidateStatsCacheFor(entity)` 是**按实体**失效的唯一入口 ——
 *     过度失效（任何广播都清空全部）与漏失效同样有害，前者把成本变成周期性尖峰；
 *   · 空 key 列表语义必须显式区分：`undefined` = 全部失效，`[]` = 什么都不失效。
 *     两者混同会让「订阅了但没声明关心哪些实体」的调用方静默清空整个缓存。
 */

interface StatsCacheEntry { data: any, builtAt: number }
const statsCache = new Map<string, StatsCacheEntry>()
/** 缓存代次：每次失效递增；异步 worker 计算结果必须对照代次，旧代结果不得回填新缓存。 */
let statsCacheEpoch = 0

/** 取统计快照（命中返回缓存；未命中由 compute 回填） */
export function getCachedStats<T>(key: string, compute: () => T): { data: T, builtAt: number, cached: boolean } {
  const hit = statsCache.get(key)
  if (hit) return { data: hit.data as T, builtAt: hit.builtAt, cached: true }
  const data = compute()
  statsCache.set(key, { data, builtAt: Date.now() })
  return { data, builtAt: statsCache.get(key)!.builtAt, cached: false }
}

/** 只查缓存（不触发同步计算）；异步取数路径据此判断是否必须起 worker。 */
export function peekCachedStats<T>(key: string): { data: T, builtAt: number } | null {
  const hit = statsCache.get(key)
  return hit ? { data: hit.data as T, builtAt: hit.builtAt } : null
}

/** 回填异步计算结果（调用方负责对照缓存代次，避免脏回填）。 */
export function putCachedStats<T>(key: string, data: T): { data: T, builtAt: number } {
  const builtAt = Date.now()
  statsCache.set(key, { data, builtAt })
  return { data, builtAt }
}

/** 当前缓存代次（不透明令牌，仅用于比较）。 */
export function statsCacheEpochNow(): number { return statsCacheEpoch }

/**
 * 失效统计快照。
 *
 * ── 为什么需要 key 粒度（BL-PERF-07 · 2026-12-20 性能实测）──
 * 收敛前这里无条件 `statsCache.clear()`，而订阅方 `http.ts:202` 是**任何实体变化都清全部**。
 * 后果链（实测）：`materialGroups`（材料组索引，SQL 扫 18,722 行 + 建组 = **353–444ms**）
 * 与轻量聚合（`srcCount` / `poolStats`）**躺在同一个 Map 里** ——
 * 用户每答一题（写 `user` 实体）就把材料组索引一起清掉，下次抽题**重新付 353ms**。
 * 「一次性成本」被写入事件反复重置，这是冷启动 770ms 里最大的一项在**请求路径**上的原因。
 *
 * @param reason 审计用原因（透传到日志/白盒，便于定位谁清的）
 * @param keys   要清的 key 集合；**缺省 = 清全部**（保留 rebuild 语义：重建后一切皆变）
 * @returns      实际清掉的条目数
 */
export function invalidateStatsCache(reason = '', keys?: string[]): number {
  /**
   * ⚠️ `undefined` 与 `[]` 必须是**两种语义**：
   *   · `keys === undefined` → 清全部（rebuild 语义：重建后一切皆变）
   *   · `keys === []`        → **一个都不清**（某些实体与任何快照无关，例如写 `user`）
   * 首版实现写成 `if (!keys || !keys.length)` 全清 —— 于是「按实体失效」在实体无依赖时
   * 退化成全清，等于修复完全没生效（守卫 STATS-CACHE-03 当场抓住）。
   * 教训：**「缺省」与「空集合」在 API 设计上不是一回事**，必须用 `undefined` 显式区分。
   */
  if (keys === undefined) {
    statsCacheEpoch++
    const n = statsCache.size
    statsCache.clear()
    return n
  }
  // 指定 key 即使当前无缓存条目也可能有异步 worker 正在计算它；保守推进代次。
  if (keys.length > 0) statsCacheEpoch++
  let n = 0
  for (const k of keys) if (statsCache.delete(k)) n++
  return n
}

/**
 * 各缓存 key 的「依赖实体」声明（谁变了才清谁）。
 *
 * 纪律：**新增 getCachedStats 调用点时必须在此登记**，
 * 未登记的 key 会被 `invalidateStatsCacheFor()` 兜底清空（宁可多清，不可读到脏数据）。
 * 这与 `INVALIDATION_GRAPH`（cache.ts）是同一条「谁缓存谁负责清」契约的池侧实现。
 */
export const STATS_CACHE_DEPS: Record<string, string[]> = {
  /** 题表聚合：题目增删改都要清 */
  poolStats: ['question', 'paper', 'relation'],
  /** 健康快照：同上（含来源/关系分布） */
  poolHealth: ['question', 'paper', 'relation'],
  /** 带图题计数：只与题有关 */
  imgPool: ['question'],
  /** 源计数：与题/卷都有关 */
  srcCount: ['question', 'paper'],
  /** 材料组索引：**只与题有关**（材料是题的分组属性）——用户答题写 user 实体时绝不该清它 */
  materialGroups: ['question'],
  /** 模块分布（dataApi）：只与题有关 */
  'dataapi-modules': ['question'],
}

/**
 * 按**实体**失效：只清「依赖该实体」的 key（STAts_CACHE_DEPS 驱动）。
 *
 * 这是性能修复的主入口：数据事件带 entity（question/paper/knowledge/relation/source/user），
 * 此前一律清全部 → 轻量写（如判分写 user）也清掉分钟级成本的 materialGroups。
 */
export function invalidateStatsCacheFor(entity: string): number {
  const hit = Object.keys(STATS_CACHE_DEPS).filter(k => STATS_CACHE_DEPS[k].includes(entity))
  const unknown = [...statsCache.keys()].filter(k => !(k in STATS_CACHE_DEPS))
  // 未登记依赖的 key 无法判定 → 保守清掉（绝不读到脏数据），并计入返回数目以便白盒发现漏登记
  return invalidateStatsCache('entity:' + entity, [...hit, ...unknown])
}

/** 快照状态（白盒透出：面板显示「快照缓存命中率/构建时间」） */
export function statsCacheStatus(): { entries: number, keys: string[], builtAt: Record<string, number> } {
  const builtAt: Record<string, number> = {}
  for (const [k, v] of statsCache.entries()) builtAt[k] = v.builtAt
  return { entries: statsCache.size, keys: [...statsCache.keys()], builtAt }
}

/** 库内容统计（白盒：/api/pool/status 消费） */
