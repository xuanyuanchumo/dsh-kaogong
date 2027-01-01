/**
 * 启动/收尾的受管 worker 回归：
 *   · 真题卷预热不再在 Host 主线程扫盘：缺失快照由 worker 重建并原子落盘；取消/卸载等待真实退出。
 *   · 统一池统计/健康快照由只读 worker 计算并回到同一缓存；缓存代次阻止旧任务脏回填。
 * 全部使用系统临时目录下的自有数据，不触碰真实 profile / 数据根。
 */
import { test, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  initPoolDb, resetPoolDb, poolDb, invalidateStatsCache, invalidateStatsCacheFor, peekCachedStats,
  putCachedStats, statsCacheEpochNow, getCachedStats,
} from '../../dist/adapters/poolDb.js'

const root = path.resolve(import.meta.dirname, '..', '..')
const dirs = []
function scratch(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(d)
  return d
}

afterEach(async () => {
  try { resetPoolDb() } catch { /* 已释放 */ }
  try { invalidateStatsCache('test-cleanup') } catch { /* 无缓存 */ }
  for (const d of dirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }) } catch { /* Windows 句柄释放延迟，留给系统清理 */ }
  }
})

test('预热 worker：缺快照时在后台重建并原子落盘；done 不当作已回收，stop 验实退出', async () => {
  const oldCwd = process.cwd()
  const cwd = scratch('kg-prewarm-cwd-')
  const repo = scratch('kg-prewarm-repo-')
  const paperRepo = path.join(repo, 'gwy-zhenti')
  const examDir = path.join(paperRepo, '国考', '2026')
  fs.mkdirSync(examDir, { recursive: true })
  // 足够多的卷让构建持续到可观察的取消窗口，同时仍用小型自有夹具避免把真实题库带入测试。
  const content = '---\n考试: 国考\n地区: 全国\n年份: 2026\n科目: 行测\n卷型: 模拟卷\n---\n# 模拟卷\n<!-- gwy:overview:start -->1 题 · 图片 0 处<!-- gwy:overview:end -->\n## 题目\n### 第 1 题\n题干\n'
  for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(examDir, `行测-模拟${String(i).padStart(3, '0')}.md`), content)
  const paper = await import('../../dist/adapters/paperData.js')
  try {
    process.chdir(cwd)
    const snapPath = path.join(cwd, 'data', '.paper-index.json')
    // 启动前无快照；启动调度本身应非阻塞返回。
    paper.prewarmPaperIndex(repo)
    const t0 = Date.now()
    while (!fs.existsSync(snapPath) && Date.now() - t0 < 15000) await sleep(40)
    expect(fs.existsSync(snapPath), 'worker 未在预算内写出索引快照').toBe(true)
    const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'))
    expect(snap.schemaVersion).toBe(2)
    expect(snap.total).toBe(500)
    // 不残留 .tmp 原子写中间文件；临时文件只会在 rename 前存在。
    expect(fs.readdirSync(path.join(cwd, 'data')).filter(n => n.includes('.tmp-'))).toEqual([])
    // 线程可能已随 done 后自我回收；stop 必须真实收敛而非一直挂着。
    expect(await paper.stopPaperPrewarm(2500)).toBe(true)
    expect(await paper.stopPaperPrewarm(50)).toBe(true)
  } finally {
    process.chdir(oldCwd)
  }
}, 30_000)

test('预热取消：reset 在定时器窗口内取消则不再起线程；有在途线程时 stop 等真实退出', async () => {
  const oldCwd = process.cwd()
  const cwd = scratch('kg-prewarm-cancel-')
  const repo = scratch('kg-prewarm-cancel-repo-')
  fs.mkdirSync(path.join(repo, 'gwy-zhenti'), { recursive: true })
  const paper = await import('../../dist/adapters/paperData.js')
  try {
    process.chdir(cwd)
    paper.prewarmPaperIndex(repo)
    paper.resetPaperIndex()
    await sleep(900)
    expect(fs.existsSync(path.join(cwd, 'data', '.paper-index.json')), '取消后仍执行了预热并落盘').toBe(false)
    expect(await paper.stopPaperPrewarm(200)).toBe(true)
  } finally {
    process.chdir(oldCwd)
  }
}, 15_000)

test('预热回收：reset 摘除句柄后，stopPaperPrewarm 仍等待已终止线程真实 exit 并确认回收', async () => {
  const oldCwd = process.cwd()
  const cwd = scratch('kg-prewarm-reset-')
  const repo = scratch('kg-prewarm-reset-repo-')
  fs.mkdirSync(path.join(repo, 'gwy-zhenti'), { recursive: true })
  const paper = await import('../../dist/adapters/paperData.js')
  try {
    process.chdir(cwd)
    paper.prewarmPaperIndex(repo)
    // 等过 600ms 调度窗口，让 worker 真正启动（小目录也会立即 done 并退出，仍可验证真实 exit 等待幂等）。
    await sleep(850)
    paper.resetPaperIndex()
    expect(await paper.stopPaperPrewarm(2500)).toBe(true)
    expect(await paper.stopPaperPrewarm(50)).toBe(true)
  } finally {
    process.chdir(oldCwd)
  }
}, 15_000)

test('统一池快照 worker：返回与主线程同形的统计/健康数据，缓存命中不再起线程', async () => {
  const dir = scratch('kg-pool-snapshot-')
  expect(await initPoolDb(dir)).toBe(true)
  invalidateStatsCache('snapshot-test-before')
  const { getPoolSnapshot, stopPoolSnapshotWarm } = await import('../../dist/server/poolSnapshot.js')
  const first = await getPoolSnapshot(dir)
  expect(first && first.stats && first.health).toBeTruthy()
  expect(first.cached).toBe(false)
  expect(first.stats.questions).toBe(0)
  expect(first.health.available).toBe(true)
  expect(Array.isArray(first.health.tables)).toBe(true)
  expect(peekCachedStats('poolStats')?.data.questions).toBe(0)
  const cached = await getPoolSnapshot(dir)
  expect(cached?.cached).toBe(true)
  expect(cached?.stats.questions).toBe(0)
  expect(await stopPoolSnapshotWarm(1000)).toBe(true)
})

test('统一池快照失效：写入后推进代次；旧缓存被替换为只读线程的新值', async () => {
  const dir = scratch('kg-pool-fresh-')
  expect(await initPoolDb(dir)).toBe(true)
  invalidateStatsCache('fresh-test-before')
  const { getPoolSnapshot, stopPoolSnapshotWarm } = await import('../../dist/server/poolSnapshot.js')
  const before = await getPoolSnapshot(dir)
  expect(before?.stats.questions).toBe(0)
  const db = poolDb()
  expect(db).toBeTruthy()
  db.prepare("INSERT INTO question(canonical_id, qid, stem, source_id, is_placeholder, is_single_choice) VALUES(?,?,?,?,?,?)")
    .run('q:snapshot-fresh-1', 'snap-1', '快照新鲜度验真题干', 'test', 0, 1)
  const epochBefore = statsCacheEpochNow()
  invalidateStatsCacheForFreshSnapshot()
  expect(statsCacheEpochNow()).toBeGreaterThan(epochBefore)
  const after = await getPoolSnapshot(dir)
  expect(after?.cached).toBe(false)
  expect(after?.stats.questions).toBe(1)
  expect(after?.health.quality?.find(q => q.key === 'identity')?.value).toBeGreaterThanOrEqual(1)
  expect(await stopPoolSnapshotWarm(1000)).toBe(true)
})

test('缓存代次与只读回填：peek 不触发 compute；put 覆盖旧值；无关失效不制造无意义代次漂移', () => {
  invalidateStatsCache('epoch-test')
  let calls = 0
  expect(peekCachedStats('poolStats')).toBeNull()
  getCachedStats('poolStats', () => { calls++; return { questions: 1 } })
  expect(calls).toBe(1)
  expect(putCachedStats('poolStats', { questions: 2 }).data.questions).toBe(2)
  expect(peekCachedStats('poolStats')?.data.questions).toBe(2)
  const e0 = statsCacheEpochNow()
  invalidateStatsCache('no-op-empty-keys', [])
  expect(statsCacheEpochNow()).toBe(e0)
  invalidateStatsCacheFor('user')
  expect(statsCacheEpochNow()).toBe(e0)
  invalidateStatsCacheFor('question')
  expect(statsCacheEpochNow()).toBeGreaterThan(e0)
  expect(peekCachedStats('poolStats')).toBeNull()
})

test('统一池快照关闭：已取消 signal 的请求不启动计算也不写缓存；stop 幂等', async () => {
  const dir = scratch('kg-pool-cancel-')
  expect(await initPoolDb(dir)).toBe(true)
  invalidateStatsCache('cancel-test-before')
  const { getPoolSnapshot, stopPoolSnapshotWarm } = await import('../../dist/server/poolSnapshot.js')
  const ctrl = new AbortController()
  ctrl.abort(new DOMException('模拟卸载', 'AbortError'))
  const p = await getPoolSnapshot(dir, { signal: ctrl.signal })
  expect(p).toBeNull()
  expect(peekCachedStats('poolStats')).toBeNull()
  expect(peekCachedStats('poolHealth')).toBeNull()
  // 无预热定时器/任务时 stop 幂等且立即确认。
  expect(await stopPoolSnapshotWarm(100)).toBe(true)
})

async function invalidateStatsCacheForFreshSnapshot() {
  invalidateStatsCache('fresh-test-after-write', ['poolStats', 'poolHealth'])
}
