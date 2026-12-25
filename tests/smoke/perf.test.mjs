/**
 * tests/smoke/perf.test.mjs — 性能守卫静态域（cycle-47 阶段 4 迁移）
 *
 * 从 smoke.test.mjs 迁移的段：SMOKE-PERF 静态子集
 *   PERF-01（快照缓存）/ 02（srcCount 缓存）/ 02b（rowid 采样）/ 02c（单列索引）
 *   / 03（自环存在性探测）/ 05（合成 stem 降权）/ 06/06c（重建作业化 + manifest 登记）
 *
 * 特征：零 server 依赖、纯源码扫描。运行时延迟断言（PERF-04/05b/06b）留在旧文件
 * 待 server harness 域迁移时一并处理——本文件只迁静态判据。判定逐字等价。
 *
 * 运行：npx vitest run tests/smoke/perf.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { readFamily } from '../_harness/src-scan.mjs'

/**
 * poolDb 职责族源码（BL-SPLIT-01 后原 poolDb.ts 已按职责拆成 8 个文件）。
 * 静态守卫的意图是「这个存储层里有没有某段实现」，与「它写在哪个文件」无关——
 * 写死单一路径会在每次拆分后假红，而假红会训练人忽略门禁。
 * 族定义见 tests/_harness/src-scan.mjs 的 FAMILIES.poolDb（单一事实源）。
 */
const readPdbFamily = () => readFamily('poolDb')

const readSrc = (p) => fs.readFileSync(new URL('../../' + p.replace(/^\.\//, ''), import.meta.url), 'utf8')

const pdbSrcP = readPdbFamily()
// poolApi 职责族（含 poolQuestions/poolSearch/poolRebuild）：拆分后读族，不读单文件
const poolApiSrcP = readFamily('poolApi')
const obsSrcP = readSrc('src/server/poolObservability.ts')

test('SMOKE-PERF-01 统计快照缓存落地（getCachedStats + invalidateStatsCache + 双失效钩子）', () => {
  expect(pdbSrcP.includes('getCachedStats') && pdbSrcP.includes('invalidateStatsCache')).toBe(true)
  expect(poolApiSrcP.includes("getCachedStats('poolStats'")).toBe(true)
  expect(poolApiSrcP.includes("getCachedStats('poolHealth'")).toBe(true)
  expect(poolApiSrcP.includes('invalidateStatsCache(')).toBe(true)
})

test('SMOKE-PERF-02 srcCount 预聚合走缓存（多出处权重不再 87ms/请求）', () => {
  expect(poolApiSrcP.includes("getCachedStats('srcCount'")).toBe(true)
})

test('SMOKE-PERF-02b 无过滤候选随机 rowid 采样（全表 RANDOM 退化路径已替换）', () => {
  expect(poolApiSrcP.includes('WHERE id >= ? LIMIT 1') && /where\.length === 0/.test(poolApiSrcP)).toBe(true)
})

test('SMOKE-PERF-02c 关系邻域单列索引（ix_rel_src_id / ix_rel_dst_id）', () => {
  expect(pdbSrcP.includes('ix_rel_src_id ON relation(src_id)') && pdbSrcP.includes('ix_rel_dst_id ON relation(dst_id)')).toBe(true)
})

test('SMOKE-PERF-03 自环改存在性探测（LIMIT 1；写入侧 putRelation 已禁自环）', () => {
  expect(obsSrcP.includes('LIMIT 1') && /src_kind = dst_kind AND src_id = dst_id LIMIT 1/.test(obsSrcP)).toBe(true)
})

test('SMOKE-PERF-05 检索合成 stem 降权（CASE WHEN stem LIKE 置后，非过滤——低置信不丢弃）', () => {
  expect(poolApiSrcP.includes("ORDER BY CASE WHEN q.stem LIKE '【%' THEN 1 ELSE 0 END, bm25(question_fts)")).toBe(true)
})

test('SMOKE-PERF-06 重建作业化（jobId 立即返回 + status 轮询 + 归档环形 + async:false 兼容）', () => {
  expect(poolApiSrcP.includes('rebuildJobs') && poolApiSrcP.includes("rebuildJobs.set('running'")).toBe(true)
  expect(poolApiSrcP.includes('rebuildHistory') && poolApiSrcP.includes('async')).toBe(true)
})

test('SMOKE-PERF-06c 重建端点已声明（manifest + 新 status 端点登记）', () => {
  const mfSrc = readSrc('src/shared/manifest.ts')
  expect(mfSrc.includes("path: '/api/pool/rebuild/status'") && poolApiSrcP.includes('/api/pool/rebuild/status')).toBe(true)
})

// ── 运行时判据（阶段 15 补迁：PERF-04/05b/06b，走 setupDomain）──

let hRt = null

beforeAll(async () => {
  const { setupDomain } = await import('../_harness/server.mjs')
  hRt = await setupDomain({ ws: 'PROJ_VTEST_PERF' })
}, 120_000)

afterAll(async () => {
  if (hRt) await hRt.close()
})

test('SMOKE-PERF-04 运行时延迟（status 二查 <150ms · questions 二查 <300ms）', async () => {
  // RES-04 加固：原版单一绝对阈值在系统负载高时偶发假红（全量串行实测 questions 二查 350ms，
  // 而单独跑同测试 11/11 绿、status 仅 5ms —— 属"断言测环境状态而非对象属性"，R37 同族）。
  // 正解双判据：① 绝对阈值仍守（宽松保留，超阈值先重测一次容忍突发）；
  //            ② 相对判据——二查应显著快于首查（缓存生效才是被测语义），不受机器快慢影响。
  const measure = async () => {
    const t0 = Date.now()
    await hRt.J('/api/pool/status?ws=PROJ_VTEST_PERF')
    const t1 = Date.now()
    await hRt.J('/api/pool/status?ws=PROJ_VTEST_PERF')
    const t2 = Date.now()
    await hRt.J('/api/pool/questions?count=3&ws=PROJ_VTEST_PERF')
    const t3 = Date.now()
    await hRt.J('/api/pool/questions?count=3&ws=PROJ_VTEST_PERF')
    const t4 = Date.now()
    return { statusFirst: t1 - t0, statusSecond: t2 - t1, questionsFirst: t3 - t2, questionsSecond: t4 - t3 }
  }
  let m = await measure()
  const overBudget = () => m.statusSecond >= 150 || m.questionsSecond >= 300
  if (overBudget()) m = await measure()   // 突发负载容忍：一次重测
  const msg = `status 二查 ${m.statusSecond}ms · questions 二查 ${m.questionsSecond}ms`
  // ① 绝对阈值（重测后仍守）
  expect(m.statusSecond < 150, msg).toBe(true)
  // ② 相对判据：questions 二查不得慢于首查（缓存命中应不劣于冷查；
  //    首查已预热时二者接近，故用 1.5x 宽容系数，只抓"二查反而更慢"的退化）
  const rel = m.questionsFirst > 0 ? m.questionsSecond / m.questionsFirst : 0
  expect(m.questionsSecond < 300 || rel < 1.5,
    `${msg}（首查 ${m.questionsFirst}ms，二查/首查=${rel.toFixed(2)}；绝对阈值超但相对未退化=缓存仍生效）`).toBe(true)
})

test('SMOKE-PERF-05b 检索首条为真实题干（合成标签行不占榜首）', async () => {
  const sr37 = await hRt.J(`/api/pool/search?q=${encodeURIComponent('图形推理')}&limit=10&ws=PROJ_VTEST_PERF`)
  const first37 = (sr37.results || [])[0]
  expect(!!first37 && !String(first37.stem || '').startsWith('【图形推理 ·'),
    String((first37 && first37.stem) || '').slice(0, 40)).toBe(true)
})

test('SMOKE-PERF-06b 作业轮询结构（running + history 字段齐备，不臆造）', async () => {
  const st37 = await hRt.J('/api/pool/rebuild/status?ws=PROJ_VTEST_PERF')
  expect(typeof st37.running !== 'undefined' && Array.isArray(st37.history)).toBe(true)
})
