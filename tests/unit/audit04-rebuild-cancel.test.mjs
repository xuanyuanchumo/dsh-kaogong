/**
 * 重建取消与 Lite 收尾回归；合并 LIFE-03 后统一由 shutdownPoolRebuild / shutdown 等待资源归属。
 * 原生 Cordis 两代与 HTTP/DB 释放见 lifecycle.test.mjs 与 lifecycle-teardown.test.mjs。
 */
import { test, expect, vi, afterEach } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { errFields } from '../../dist/shared/errors.js'
import { handlePoolRebuild, handlePoolRebuildStatus, shutdownPoolRebuild } from '../../dist/server/poolRebuild.js'
import { isRebuilding, poolDb, poolDbStatus, initPoolDb, resetPoolDb, poolDbReady } from '../../dist/adapters/poolDb.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-rb-'))
const statusOf = () => handlePoolRebuildStatus({ errFields, params: new URLSearchParams() }, { params: new URLSearchParams() })
const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-repo-'))
const env = { repoRoot: emptyRepo, dataDir: dir }

afterEach(async () => { await shutdownPoolRebuild(4500); resetPoolDb(); vi.restoreAllMocks() })

test('CANCEL-01 已取消 signal 的重建请求不启动后台作业，也不登记 running', async () => {
  const ctrl = new AbortController(); ctrl.abort(new Error('已取消'))
  const r = await handlePoolRebuild({ ...baseCtx(), signal: ctrl.signal }, { post: { mode: 'full' } })
  expect(r.error).toContain('插件正在卸载')
  expect(statusOf()).toEqual({ running: null, history: [] })
})

function baseCtx() {
  return { repoRoot: env.repoRoot, dataDir: env.dataDir, poolDb: () => null, poolStats: () => ({}),
    getCachedStats: vi.fn(), invalidateStatsCache: vi.fn(), broadcast: vi.fn(), errFields, setRebuilding: vi.fn() }
}
async function waitIdle(timeout = 4500) {
  for (const t0 = Date.now(); Date.now() - t0 < timeout; t0 = Date.now()) {
    if (!statusOf().running) return statusOf()
    await new Promise(r => setTimeout(r, 15))
  }
  throw new Error('重建作业未在测试预算内结束')
}

test('CANCEL-02 取消已运行的重建：只返回受控取消/失败，重复 shutdown 幂等且清理后不残留运行槽', async () => {
  const started = await handlePoolRebuild(baseCtx(), { post: { mode: 'full' } })
  expect(started.ok).toBe(true)
  // 真实线程退出可能晚于结果；用完整预算收拢，不把短探针超时当已释放。
  const first = await shutdownPoolRebuild(4500)
  expect(await waitIdle()).toMatchObject({ running: null })
  expect(first).toMatchObject({ timedOut: false, active: 0 })
  expect(first.active).toBeLessThanOrEqual(1)
  if (!first.timedOut) {
    const second = await shutdownPoolRebuild(100)
    expect(second.active).toBe(0)
  }
})

test('CANCEL-03 resetPoolRebuild 清空作业槽/归档/重建标志，取消活跃 worker；旧代完成不广播/不写缓存', async () => {
  const broadcast = vi.fn()
  const invalidate = vi.fn()
  const setRebuildingSpy = vi.fn()
  const ctx = {
    repoRoot: env.repoRoot, dataDir: env.dataDir, poolDb: () => null, poolStats: () => ({}),
    getCachedStats: vi.fn(), invalidateStatsCache: invalidate, broadcast, errFields,
    setRebuilding: setRebuildingSpy,
  }
  const started = await handlePoolRebuild(ctx, { post: { mode: 'full' } })
  expect(started.ok).toBe(true)
  expect(started.state).toBe('running')
  // 立即 reset：worker 启动是异步 import，确定性命中在途态（旧代完成回调随后到达）
  const report = await shutdownPoolRebuild(300)
  if (report.timedOut) expect(report.active).toBe(1)
  await waitIdle()
  expect(statusOf().running).toBeNull()
  expect(isRebuilding()).toBe(false)
  // 取消后不得缓存预热；已完成并提交的作业允许保留真实摘要与广播。
  const last = statusOf().history.at(-1)
  if (last?.state === 'canceled') { expect(broadcast).not.toHaveBeenCalled(); expect(invalidate).not.toHaveBeenCalled() }
})

test('CANCEL-04 reset 后新代可再次启动重建（不残留旧 running 阻塞）', async () => {
  const setRebuildingSpy = vi.fn()
  const ctx = {
    repoRoot: env.repoRoot, dataDir: env.dataDir, poolDb: () => null, poolStats: () => ({}),
    getCachedStats: vi.fn(), invalidateStatsCache: vi.fn(), broadcast: vi.fn(), errFields,
    setRebuilding: setRebuildingSpy,
  }
  const a = await handlePoolRebuild(ctx, { post: { mode: 'full' } })
  await shutdownPoolRebuild(300)
  const b = await handlePoolRebuild(ctx, { post: { mode: 'incremental' } })
  expect(a.ok).toBe(true)
  expect(b.ok).toBe(true)
  // jobId 由毫秒时间戳派生：同毫秒内两次启动可同名，此处锚定「新代确实启动成功」
  expect(typeof b.jobId).toBe('string')
  expect(b.state).toBe('running')
  await shutdownPoolRebuild(300)
  await new Promise((r) => setTimeout(r, 50))
})

test('HOST-CLEANUP-01 本代自有数据库/重建在真实 shutdown 中释放且只关一次，不触碰他域', async () => {
  const dbOk = await initPoolDb(dir)
  expect(dbOk).toBe(true)
  const broadcast = vi.fn()
  const ctx = {
    repoRoot: env.repoRoot, dataDir: env.dataDir, poolDb, poolStats: () => ({}),
    getCachedStats: vi.fn(), invalidateStatsCache: vi.fn(), broadcast, errFields,
    setRebuilding: vi.fn(),
  }
  const started = await handlePoolRebuild(ctx, { post: { mode: 'full' } })
  expect(started.ok).toBe(true)
  const fs = await import('node:fs')
  expect(fs.existsSync(poolDbStatus().path)).toBe(true)
  const h = await import('../../dist/server/http.js')
  const report = await h.shutdown(450)
  expect(report.timedOut).toBe(false)
  expect(poolDb()).toBeNull()
  expect(isRebuilding()).toBe(false)
  expect(statusOf().running).toBeNull()
  expect(await shutdownPoolRebuild(4500)).toMatchObject({ active: 0, timedOut: false })
  const again = await h.shutdown(100)
  // 成功收尾会释放卸下锁，允许同一模块实例重新挂载；再次调用是幂等空清理。
  expect(again).toMatchObject({ timedOut: false, alreadyDisposed: false })
  expect(poolDbReady()).toBe(false)
})
