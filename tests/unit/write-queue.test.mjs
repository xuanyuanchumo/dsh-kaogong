/**
 * tests/unit/write-queue.test.mjs — 用户态写队列可观测性（cycle-74 · BL-PERF-06）
 *
 * ── 收敛前的真实缺陷 ──
 *   `poolDb.ts` 有 `writeQueueDepth()` 但**全仓零消费方**，且三条静默路径全不可观测：
 *     ① `try { job() } catch {}`    —— 单条写失败静默（研究 33 §4.3 点名：
 *        「库写失败而用户无感」= 错题凭空消失，没人能查）；
 *     ② `if (length > 500) splice`  —— 队列溢出丢弃最旧静默（「可重放」是设计假设，
 *        但「丢了多少」从没被验证过）；
 *     ③ `enqueueUserWrite` 自身 catch —— 入队失败静默。
 *   后果：用户态数据（错题/进度镜像）可能长期写不进去而无人知晓。
 *
 * ── 本文件锁什么 ──
 *   A. 记账恒等式（一条写入要么成功/失败/在队列/被丢弃，四者必居其一）
 *   B. 三条静默路径现在各自可计数
 *   C. 判定语义（healthy/degradedReason）与阈值
 *   D. `/api/status` 真的透出该字段（不是「生产了没人看」）
 *
 * 运行：npx vitest run tests/unit/write-queue.test.mjs
 */
import { test, expect } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  enqueueUserWrite, writeQueueSnapshot, writeQueueDepth, resetWriteQueueStats,
} from '../../dist/adapters/poolDb.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
/** 等队列排空（pumpWrites 用 setImmediate 逐条推进） */
const settle = (ms = 120) => new Promise(r => setTimeout(r, ms))

test('WRITEQ-01 记账恒等式：enqueued === done + failed + dropped + depth', async () => {
  resetWriteQueueStats()
  expect(writeQueueSnapshot().enqueued).toBe(0)
  for (let i = 0; i < 5; i++) enqueueUserWrite(() => { /* 成功 */ })
  await settle()
  const s = writeQueueSnapshot()
  expect(s.done, '成功的写入未计入 done').toBe(5)
  expect(s.enqueued).toBe(5)
  expect(s.enqueued, '记账不平：enqueued ≠ done+failed+dropped+depth')
    .toBe(s.done + s.failed + s.dropped + s.depth)
})

test('WRITEQ-02 单条写失败必须计数（不再静默吞掉）', async () => {
  resetWriteQueueStats()
  enqueueUserWrite(() => { throw new Error('模拟库写失败') })
  enqueueUserWrite(() => { /* 成功 */ })
  await settle()
  const s = writeQueueSnapshot()
  expect(s.failed, '失败任务未被计数（静默吞错复辟）').toBe(1)
  expect(s.done, '失败不应阻断后续任务').toBe(1)
  // 失败后队列必须继续工作（单条失败不影响队列——既有纪律，不可回退）
  enqueueUserWrite(() => { /* 又一条成功 */ })
  await settle()
  expect(writeQueueSnapshot().done).toBe(2)
})

test('WRITEQ-03 队列溢出丢弃必须计数（可重放是假设，「丢了多少」要可查）', async () => {
  resetWriteQueueStats()
  /**
   * 构造溢出：上限 500。入队 520 条**同步**（pumpWrites 用 setImmediate，
   * 同步循环期间一条都不会被消费，故必然触发丢弃最旧 20 条）。
   */
  let executed = 0
  for (let i = 0; i < 520; i++) enqueueUserWrite(() => { executed++ })
  const mid = writeQueueSnapshot()
  expect(mid.dropped, '溢出丢弃未被计数').toBeGreaterThan(0)
  expect(mid.depth, '队列未按上限裁剪').toBeLessThanOrEqual(500)
  await settle(900)   // 520 条 setImmediate 推进需要更久
  const s = writeQueueSnapshot()
  expect(s.enqueued, '记账不平（溢出场景）').toBe(s.done + s.failed + s.dropped + s.depth)
  expect(executed, '被执行数应等于 done').toBe(s.done)
})

test('WRITEQ-04 判定语义：溢出/高失败率/深积压各自给出可解释原因', async () => {
  /**
   * ⚠️ 本测试复用**同一个全局队列**（模块级单例），前一条用例若留下未排空的任务，
   * 这里的「空队列」假定就不成立（WRITEQ-03 灌了 520 条，实测残留导致首断言假红）。
   * 故先等排空再重置计数——测试隔离是全局单例测试的必备步骤，不是可选项。
   */
  await settle(900)
  // ① 干净态
  resetWriteQueueStats()
  expect(writeQueueDepth(), '前序用例残留未排空（测试隔离失败）').toBe(0)
  expect(writeQueueSnapshot().healthy, '空队列不应被判为降级').toBe(true)
  expect(writeQueueSnapshot().degradedReason).toBeNull()

  // ② 失败率 > 1% → 降级且原因含百分比
  resetWriteQueueStats()
  for (let i = 0; i < 10; i++) enqueueUserWrite(() => { throw new Error('x') })
  await settle()
  const f = writeQueueSnapshot()
  expect(f.healthy, '全失败却不报降级').toBe(false)
  expect(String(f.degradedReason)).toContain('失败率')

  // ③ 溢出优先报告（比失败率更严重：数据确实没落库）
  resetWriteQueueStats()
  for (let i = 0; i < 520; i++) enqueueUserWrite(() => {})
  const d = writeQueueSnapshot()
  expect(String(d.degradedReason), '溢出未进入降级原因').toContain('溢出')
  await settle(900)

  // ④ 单个失败不误报（阈值 1%，1/200 远低于阈值）
  resetWriteQueueStats()
  enqueueUserWrite(() => { throw new Error('x') })
  for (let i = 0; i < 199; i++) enqueueUserWrite(() => {})
  await settle(500)
  const t = writeQueueSnapshot()
  expect(t.failed).toBe(1)
  expect(t.healthy, '单次偶发失败被误报为系统性降级（阈值失效）').toBe(true)
})

test('WRITEQ-05 非函数入队被忽略且不破坏记账', async () => {
  resetWriteQueueStats()
  enqueueUserWrite(null)
  enqueueUserWrite(undefined)
  enqueueUserWrite('not a function')
  await settle(60)
  const s = writeQueueSnapshot()
  expect(s.enqueued, '非法入队被计入 enqueued').toBe(0)
  expect(s.healthy).toBe(true)
})

test('WRITEQ-06 /api/status 真的透出 writeQueue（不是生产了没人看）', () => {
  const http = stripComments(readFamily('http'))
  expect(http.includes('writeQueue: writeQueueSnapshot()'), '/api/status 未透出 writeQueue').toBe(true)
  expect(http.includes('writeQueueSnapshot'), 'http.ts 未导入 writeQueueSnapshot').toBe(true)
  // 类型契约同步（曾发生「类型声明必填而实现不返回」的漂移）
  const types = stripComments(readSrc('src/shared/types.ts'))
  expect(/interface StatusResponse \{[\s\S]*?writeQueue\?:/.test(types),
    'StatusResponse 缺 writeQueue 字段声明').toBe(true)
})

test('WRITEQ-07 负向守卫：三条静默路径不得退回「无计数」形态', () => {
  /**
   * ⚠️ BL-SPLIT-01 形态同步（教训④/㊲ 的又一次实证）：
   *   写队列实现已从 `poolDb.ts` 拆到 `poolWriteQueue.ts`（按职责边界）。
   *   本守卫原本只读 `poolDb.ts` → 拆分后立刻假红（找不到那些形态）。
   *
   * 修法不是「把路径改到新文件」，而是**扫描全部候选文件**：
   *   守卫的意图是「三条静默路径不得退回无计数形态」，与「代码在哪个文件」无关。
   *   写死单一路径 = 下次再拆分又会假红，而假红会训练人忽略门禁。
   *   故这里把「实现可能所在的文件」列出来并合并扫描——
   *   无论实现住哪儿，只要形态退化就必红。
   */
  const CANDIDATES = ['src/adapters/poolWriteQueue.ts', 'src/adapters/poolDb.ts']
  const src = CANDIDATES.map(p => stripComments(readSrc(p))).join('\n')
  // ① 失败分支必须带计数（旧形态是裸 catch + 无计数）；真实落库行为由 WRITEQ-02 及锁测试覆盖。
  expect(src, '单条失败计数被移除（静默吞错复辟）').toMatch(/catch\s*\{\s*writeQueueStats\.failed\+\+\s*\}/)
  expect(!/catch \{ \/\* 单条失败不影响队列 \*\/ \}/.test(src), '旧的无计数 catch 注释形态复辟').toBe(true)
  expect(src, '活跃写提前清槽会让等待方误判静止').toMatch(/finally\s*\{\s*if\s*\(\s*activeWrite === entry\s*\)\s*activeWrite = null\s*\}/)
  expect(src, '丢弃活跃同步写不得抹掉 activeWrite').not.toMatch(/if\s*\(pumping && activeWrite\?\.owner[^\n]*\)\s*\{\s*activeWrite = null/)
  expect(src, 'revoke 必须拒绝尚未执行的旧 owner 任务').toMatch(/revokedOwners\.has\(entry\.owner\)[\s\S]{0,240}writeQueueStats\.dropped\+\+/)
  // ② 溢出必须同时计数
  expect(src.includes('writeQueueStats.dropped += overflow'), '溢出丢弃计数被移除').toBe(true)
  // ③ 入队必须计数
  expect(src.includes('writeQueueStats.enqueued++'), '入队计数被移除').toBe(true)
  // ④ 队列深度函数保留（白盒既有消费面）
  expect(src.includes('export function writeQueueDepth'), 'writeQueueDepth 被误删').toBe(true)
})

test('WRITEQ-08 深度函数与快照同源（不出现两份深度口径）', async () => {
  resetWriteQueueStats()
  for (let i = 0; i < 30; i++) enqueueUserWrite(() => {})
  // 同步入队后尚未消费 → depth 应为 30，两处口径必须一致
  expect(writeQueueDepth(), 'writeQueueDepth 与快照 depth 不同源')
    .toBe(writeQueueSnapshot().depth)
  await settle(300)
  expect(writeQueueDepth()).toBe(0)
})
