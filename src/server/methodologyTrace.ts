/**
 * server/methodologyTrace.ts —— 本域消费链路白盒追踪端点（BL-SPLIT-01 拆出）
 *
 *   GET /api/huasheng13/trace      本域消费链路白盒追踪（真实计数，环形缓冲）
 *
 * ── 为什么这个端点的代码必须能回答「三件事」──
 *   ① 六端点各自被调了多少次、p50/p95 多少（计数来自 methodologyCounters，不伪造）；
 *   ② 路由表里的六条路径**是否都被 manifest 声明**（v1.8「白盒假阳性」事故的固化
 *      守卫：当时遥测记 mountPath+rel、声明记 /api/...，两者永不相等 → 全部端点被判
 *      「未声明」。本端点把这条对账做成可测事实，而不是靠人记得）；
 *   ③ 语料侧现状（目录在不在、索引哪一代、多久没更新）——「方法论查不到东西」时，
 *      这是用户/开发者唯一能区分「没装语料」与「装了但没入库」的地方。
 *
 * ── 状态全部注入，本模块零实例状态 ──
 *   `idxSlot` 的读写都在 methodologyApi（它才是重读库的那一层）。本模块只拿一个
 *   `indexState()` 快照函数，把「当前索引是哪一代」如实透出。
 */

import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CAPABILITIES, HUASHENG13_META } from '../shared/manifest.js'
import { kgNum as num } from '../shared/kernel.js'
import { HS13_ENDPOINTS } from './methodologyEndpoints.js'
import {
  RECENT_RING, TRACE_RECENT, LAT_RING, WS_SLOT_LIMIT,
  latPercentiles, hitRateOf, wsSlotsSize,
} from './methodologyCounters.js'
import type { WsCounter } from './methodologyCounters.js'

const META: any = HUASHENG13_META

/** 语料目录 mtime 与「多久没更新」提示（题库管理 pull 后 mtime 会刷新） */
function updateHintOf(corpusDir: string): any {
  try {
    const st = statSync(corpusDir)
    const ageDays = Math.floor((Date.now() - st.mtimeMs) / 86400000)
    return {
      lastChangedDaysAgo: ageDays,
      lastChangedAt: new Date(st.mtimeMs).toISOString().slice(0, 10),
      stale: ageDays > 30,
    }
  } catch { return null }
}

export function apiTrace(ctx: any, c: WsCounter, wsKey: string): any {
  const { corpusDir, dataDir, indexState } = ctx
  const endpoints: Record<string, any> = {}
  for (const p of HS13_ENDPOINTS) {
    const e = c.endpoints[p] || { hits: 0, lat: [], lastAt: 0 }
    const lat = latPercentiles(e)
    endpoints[p] = {
      hits: e.hits,
      p50: lat.p50,
      p95: lat.p95,
      lastAt: e.lastAt || 0,
      samples: lat.samples,
    }
  }
  const s = c.searches
  // 声明对账：路由表 ↔ CAPABILITIES.endpoints（v1.8 假阳性事故的固化守卫）
  const declaredSet = new Set((CAPABILITIES.endpoints || []).map((x: any) => x.path))
  const declaration = HS13_ENDPOINTS.map(p => ({ path: p, declared: declaredSet.has(p) }))

  /** 当前索引代快照（idxSlot 本身归 methodologyApi 持有，此处只读；未构建过时为 null） */
  const slot = indexState() || null
  const idx = slot && slot.idx ? slot.idx : null
  const snapshotPath = join(dataDir, '.huasheng13-index.json')

  return {
    ws: wsKey,
    endpoints,
    searches: {
      total: s.total,
      hit: s.hit,
      miss: s.miss,
      empty: s.empty,
      hitRate: hitRateOf(c),
    },
    docs: { reads: { ...c.docs }, distinct: Object.keys(c.docs).length },
    recent: c.recent.slice(-TRACE_RECENT),
    ring: {
      recentCap: RECENT_RING, recentLen: c.recent.length,
      latCap: LAT_RING, slotsCap: WS_SLOT_LIMIT, slots: wsSlotsSize(),
    },
    declaration: {
      endpoints: declaration,
      allDeclared: declaration.every(d => d.declared),
      declaredTotal: declaredSet.size,
    },
    corpus: {
      root: corpusDir,
      rootRel: String(META.root || 'huasheng13'),
      dirPresent: existsSync(corpusDir),
      snapshot: snapshotPath,
      snapshotPresent: existsSync(snapshotPath),
      indexed: !!idx,
      degraded: slot ? slot.degraded : null,
      builtAt: idx ? num(idx.builtAt) : 0,
      source: idx ? String(idx.source || 'db') : 'none',
      buildMs: idx ? num(idx.buildMs) : 0,
      error: slot ? slot.error : '',
      // cycle-30（T-031 清偿）：语料更新提示——磁盘目录 mtime 探测（题库管理 pull 后
      // 语料文件 mtime 会刷新）+ 上游 repo 信息，方法论视图据此显示「语料版本/更新时间」
      // 与「去题库管理更新」入口链接（不重复造安装器，T-031 硬门槛）。
      diskMtime: (() => { try { return statSync(corpusDir).mtimeMs } catch { return 0 } })(),
      upstream: String(META.upstream || ''),
      updateHint: updateHintOf(corpusDir),
    },
    at: Date.now(),
  }
}
