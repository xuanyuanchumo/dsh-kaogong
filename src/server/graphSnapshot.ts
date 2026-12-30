/**
 * server/graphSnapshot.ts —— 知识图谱快照（5s TTL 缓存；节点/边/指标/健康度/分析层）
 *
 * ── 为什么整块独立成文件 ──
 *   本模块把一个**领域概念**（「图谱快照」）连同它的缓存键口径一起收敛到一处：
 *   缓存维度（domain/ws/root）与快照内容是一体两面，分居两个文件时最容易漂移的是
 *   「键少了一个维度」——那会变成跨工作区读到别处进度的事故（cycle-17 已踩过）。
 *
 * ── 依赖注入而不是 import ──
 *   它需要 http.ts 装配期的 `domains`（数据根 + store + studyPlan）与 `kgCache`（统一缓存门面）。
 *   两者都是**模块级单例**、随热重载换代重建。若本模块直接 import http.ts 就成了循环依赖，
 *   且在 bundle 场景会绑死旧代闭包。故由装配点注入，本模块保持无状态、可独立测试。
 *
 * ── 缓存纪律（cycle-17 / cycle-60）──
 *   快照内嵌 progress（ws 相关字段）→ 缓存**必须按 wsKey 分槽**，否则工作区 A 先访问后，
 *   B 在 TTL 内命中同一份缓存、读到 A 的进度（跨项目污染）。
 *   TTL/LRU 由缓存门面统一持有（domain=graph，键含 ws|root）。
 */
import { join } from 'node:path'
import {
  CAPABILITIES, NODE_META, EDGE_META, buildGraph, graphMetrics, healthScore,
  degreeAnalysis, labelPropagation, clusteringCoefficient, brandesBetweenness,
  topoLayers, layeredLayout,
} from '../shared/manifest.js'
import { REPOS, XINGCE_MODULES, exists, safeReadDir, repoStats } from '../adapters/repoData.js'
import { telemetrySnapshot } from './telemetry.js'

/** 装配期注入的依赖（一次性配置，避免模块级 import 造成循环） */
export interface GraphSnapshotDeps {
  /** 当前代域对象（含 store / root / studyPlan） */
  getDomains: () => any
  /** 统一缓存门面 */
  cache: any
  /** 遥测实例（已声明端点计数与启动耗时由本模块补） */
  telemetry: any
  /** 本代挂载起点（ms 或动态时钟）——健康度用「运行时长」口径 */
  bootTs: number | (() => number)
}

let deps: GraphSnapshotDeps | null = null

/** 装配点调用一次（热重载新代会用自己的 domains/kgCache 重新配置） */
export function configureGraphSnapshot(next: GraphSnapshotDeps): void {
  deps = next
}

const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

export function graphSnapshot(wsRaw: any): any {
  if (!deps) throw new Error('graphSnapshot 未配置依赖（configureGraphSnapshot 未调用）')
  const { getDomains, cache, telemetry, bootTs } = deps
  const domains = getDomains()
  const cacheDims = { domain: 'graph', ws: domains.store.wsKey(wsRaw), root: domains.root }
  const hit = cache.get(cacheDims)
  if (hit) return hit
  const banks = {
    banks: Object.fromEntries(entries(REPOS).map(([k, v]) => [k, { desc: v, exists: exists(join(domains.root, k)) }])),
    ...repoStats(domains.root),
  }
  const modules = { modules: Object.fromEntries(entries(XINGCE_MODULES).map(([name, dir]) => {
    const p = join(domains.root, 'xingcezhenti', dir)
    return [name, { dir, fileCount: exists(p) ? safeReadDir(p).filter(f => f.endsWith('.md')).length : 0 }]
  })) }
  const plan = domains.studyPlan('all')
  delete plan.raw
  const ge = buildGraph({ banks, modules, plan, capabilities: CAPABILITIES })
  const metrics = graphMetrics(ge.nodes, ge.edges)
  const tel = telemetrySnapshot(telemetry, CAPABILITIES.endpoints.length, typeof bootTs === 'function' ? bootTs() : bootTs)
  const p = domains.store.loadProgress(wsRaw || undefined)
  // ── v1.8 追加：分析层（纯函数、确定性；每次缓存未命中重算，5s TTL）──
  const deg = degreeAnalysis(ge.nodes, ge.edges)
  const analytics = {
    degree: deg.degree,
    degreeStats: deg.stats,
    communities: labelPropagation(ge.nodes, ge.edges),
    clustering: clusteringCoefficient(ge.nodes, ge.edges),
    betweenness: brandesBetweenness(ge.nodes, ge.edges),
    layers: topoLayers(ge.nodes, ge.edges),
  }
  const data = {
    generatedAt: new Date().toISOString(),
    nodes: ge.nodes, edges: ge.edges,
    /**
     * cycle-76 BL-API-15：**显式挑选字段时必须带上口径标记**。
     *
     * 这里一直是「挑字段」而非整包透传（避免 rank 等大字段重复下发），
     * 于是 `graphMetrics` 新增的 `orphanBasis`/`orphanCount` 若不补就**永远到不了前端**
     * ——白盒面板看不到口径，也就无法分辨「孤儿 = 0」是「真的没人用」还是
     * 「判据又没在工作」（本轮修的就是后者的老形态）。
     * 同理 `health` 也会消费 `metrics.orphans`，口径必须一起可见。
     */
    metrics: {
      V: metrics.V, E: metrics.E, density: metrics.density,
      orphans: metrics.orphans, components: metrics.components,
      orphanBasis: metrics.orphanBasis, orphanCount: metrics.orphanCount,
    },
    rank: entries(metrics.rank).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, v]) => ({ id, pr: +v.toFixed(4) })),
    health: healthScore({ metrics, telemetry: tel, banks }),
    progress: { day: p.day, answered: p.answered, byModule: Object.keys(p.byModule || {}).length },
    banks: { ready: banks.ready, total: banks.total },
    // v1.8 追加字段（既有字段一个不动，仅追加，旧 UI 不受影响）
    nodeMeta: NODE_META,
    edgeMeta: EDGE_META,
    analytics,
    layout: layeredLayout(ge.nodes, ge.edges),
  }
  cache.set(cacheDims, data)
  return data
}
