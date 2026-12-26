/**
 * tests/unit/stats-cache-scope.test.mjs —— 统计快照的**失效粒度**守卫（BL-PERF-07）
 *
 * ── 为什么需要这个文件 ──
 * `poolDb.ts` 的 `statsCache` 里同时住着两种成本量级完全不同的条目：
 *   · 轻量聚合（`poolStats` / `srcCount`，毫秒级）
 *   · 重量索引（`materialGroups` 材料组索引，**353–444ms**，全表扫 18,722 行 + 建组）
 * 而失效钩子曾是**无条件 `clear()`**（`http.ts` 订阅任何实体都清全部）。
 * 实测后果：用户每答一题（写 `user` 实体）就把材料组索引一起清掉 →
 * 下次抽题**重新付 353ms** → 冷启动 `/api/topics` 770ms 里最大单项落在请求路径上。
 *
 * ── 本文件锁什么 ──
 *   A. `invalidateStatsCache` 的 key 粒度语义（缺省全清 = rebuild 语义；给 keys 只清这些）
 *   B. `invalidateStatsCacheFor(entity)` 按依赖表分流（user 实体不得波及 materialGroups）
 *   C. 静态守卫：http.ts 不得退回「无条件清全部」形态（负向）
 *   D. 漏登记兜底：未在 STAts_CACHE_DEPS 登记的 key 必须被保守清掉（宁可多清不可读脏）
 *
 * 运行：npx vitest run tests/unit/stats-cache-scope.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {

  getCachedStats, invalidateStatsCache, invalidateStatsCacheFor, statsCacheStatus, STATS_CACHE_DEPS,
  poolDbReady,
} from '../../dist/adapters/poolDb.js'

import { readFamily } from '../_harness/src-scan.mjs'

/** poolDb 职责族（BL-SPLIT-01 后已拆 8 文件；族定义见 src-scan.mjs 的 FAMILIES） */
const readPdbFamily = () => readFamily('poolDb')

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/** 每个用例前后都清空，避免用例间互相污染（缓存是模块级单例） */
const reset = () => { try { invalidateStatsCache('test-reset') } catch { /* 库未就绪 */ } }

test('STATS-CACHE-01 invalidateStatsCache：缺省清全部（保留 rebuild 语义）', () => {
  reset()
  getCachedStats('poolStats', () => ({ a: 1 }))
  getCachedStats('materialGroups', () => ({ b: 2 }))
  expect(statsCacheStatus().entries).toBeGreaterThanOrEqual(2)
  const n = invalidateStatsCache('rebuild')
  expect(n).toBeGreaterThanOrEqual(2)
  expect(statsCacheStatus().entries).toBe(0)
})

test('STATS-CACHE-02 invalidateStatsCache(keys)：只清指定 key，其余保留', () => {
  reset()
  getCachedStats('poolStats', () => 'stats')
  getCachedStats('materialGroups', () => 'matIdx')
  const n = invalidateStatsCache('targeted', ['poolStats'])
  expect(n).toBe(1)
  const keys = statsCacheStatus().keys
  expect(keys, 'materialGroups 被误清').toContain('materialGroups')
  expect(keys, 'poolStats 应已清').not.toContain('poolStats')
})

test('STATS-CACHE-03 invalidateStatsCacheFor("user")：不得波及 materialGroups（本次修复的核心）', () => {
  reset()
  getCachedStats('materialGroups', () => 'matIdx')
  getCachedStats('poolStats', () => 'stats')
  invalidateStatsCacheFor('user')
  const keys = statsCacheStatus().keys
  expect(keys, '写 user 实体（判分）竟清掉了 353ms 的材料组索引').toContain('materialGroups')
})

test('STATS-CACHE-04 invalidateStatsCacheFor("question")：题目变化必须清 materialGroups', () => {
  reset()
  getCachedStats('materialGroups', () => 'matIdx')
  invalidateStatsCacheFor('question')
  expect(statsCacheStatus().keys, '题目变化后材料组索引必须失效（否则读到旧分组）').not.toContain('materialGroups')
})

test('STATS-CACHE-05 依赖表覆盖全部已知 key（新增 getCachedStats 必须登记）', () => {
  // BL-SPLIT-03（AUDIT-03）：getCachedStats 调用点已分散到 poolSample.ts → 读 poolApi 职责族
  const src = stripComments(readPdbFamily()) + stripComments(readFamily('poolApi'))
    + stripComments(readSrc('src/server/dataApi.ts'))
  const used = new Set([...src.matchAll(/getCachedStats\(\s*'([^']+)'/g)].map(m => m[1]))
  expect(used.size, '未找到任何 getCachedStats 调用点（正则失效？）').toBeGreaterThan(0)
  const declared = new Set(Object.keys(STATS_CACHE_DEPS))
  const missing = [...used].filter(k => !declared.has(k))
  expect(missing, '这些缓存 key 未在 STAts_CACHE_DEPS 登记（会被兜底清空，失去粒度收益）').toEqual([])
})

test('STATS-CACHE-06 未登记 key 被保守清掉（宁可多清，不可读脏数据）', () => {
  reset()
  getCachedStats('someFutureKey', () => 'x')
  invalidateStatsCacheFor('paper')
  expect(statsCacheStatus().keys, '未登记依赖的 key 必须保守清掉').not.toContain('someFutureKey')
})

test('STATS-CACHE-07 负向静态守卫：http.ts 不得退回「无条件清全部」', () => {
  // BL-SPLIT-01 形态同步：订阅注册留在 http.ts 装配层，但判据问的是「HTTP 层有没有退回全清」
  const http = stripComments(readFamily('http'))
  // 缺陷形态：clear: () => invalidateStatsCache('data-event')  —— 不看 entity 就清全部
  expect(/clear:\s*\(\)\s*=>\s*\{\s*invalidateStatsCache\(/.test(http),
    'poolDb.statsCache 订阅退回无条件全清（材料组索引会被判分反复重置）').toBe(false)
  // 正确形态：订阅者必须按实体分流
  expect(/invalidateStatsCacheFor\(/.test(http), '订阅未按实体失效').toBe(true)
})

test('STATS-CACHE-08 依赖表语义正确（materialGroups 只依赖 question）', () => {
  expect(STATS_CACHE_DEPS.materialGroups).toEqual(['question'])
  // 池健康/统计与题/卷/关系都有关
  expect(STATS_CACHE_DEPS.poolHealth).toContain('question')
  expect(STATS_CACHE_DEPS.poolHealth).toContain('paper')
  // 每个 key 的依赖必须是非空字符串数组
  for (const [k, v] of Object.entries(STATS_CACHE_DEPS)) {
    expect(Array.isArray(v) && v.length > 0, k + ' 的依赖声明非法').toBe(true)
    expect(v.every(x => typeof x === 'string' && x.length > 0), k + ' 含非法实体名').toBe(true)
  }
})

test('STATS-CACHE-09 纯函数安全：库未就绪时也不抛错', () => {
  // 不依赖真实库；只验证三个失效入口对空缓存是 total 的
  reset()
  expect(() => invalidateStatsCache('empty')).not.toThrow()
  expect(() => invalidateStatsCacheFor('question')).not.toThrow()
  expect(() => statsCacheStatus()).not.toThrow()
  expect(typeof poolDbReady()).toBe('boolean')
})
