/**
 * AUDIT-04 行为回归：重建 worker 可取消/重置、旧代完成不广播/不入历史；host cleanup 同步关闭
 * 活跃资源（terminate 活跃 worker + 重置重建态 + 关读连接 + 关自有 server），新代可再次启动。
 */
import { test, expect, vi, afterEach } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { errFields } from '../../dist/shared/errors.js'
import {
  runRebuildInWorker, cancelActiveRebuilds, resetPoolRebuild,
  handlePoolRebuild, handlePoolRebuildStatus,
} from '../../dist/server/poolRebuild.js'
import { cleanupHostRuntime } from '../../dist/host/index.js'
import { isRebuilding, poolDb, poolDbStatus, initPoolDb, resetPoolDb } from '../../dist/adapters/poolDb.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-rb-'))
const statusOf = () => handlePoolRebuildStatus({ errFields, params: new URLSearchParams() }, { params: new URLSearchParams() })
const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-repo-'))
const env = { repoRoot: emptyRepo, dataDir: dir }

afterEach(() => { resetPoolRebuild(); vi.restoreAllMocks() })

test('CANCEL-01 runRebuildInWorker：已 aborted 的 signal 立即受控失败，不留 activeRuns', async () => {
  const ctrl = new AbortController(); ctrl.abort(new Error('已取消'))
  const r = await runRebuildInWorker(env, 'full', {}, undefined, { signal: ctrl.signal })
  expect(r).toMatchObject({ ok: false, cancelled: true })
  expect(r.error).toContain('已取消')
  expect(cancelActiveRebuilds()).toBe(0)
})

test('CANCEL-02 在途 runRebuildInWorker 被 cancelActiveRebuilds 取消：同一 tick 收敛、activeRuns 清空、重复取消幂等', async () => {
  const p = runRebuildInWorker(env, 'full', {})
  expect(cancelActiveRebuilds('测试取消')).toBe(1)
  expect(cancelActiveRebuilds('再次取消')).toBe(0)
  const r = await p
  expect(r).toMatchObject({ ok: false, cancelled: true, error: '测试取消' })
  expect(cancelActiveRebuilds()).toBe(0)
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
  resetPoolRebuild('宿主卸载')
  // 重置同步生效：作业槽/归档清空、标志关闭
  expect(statusOf()).toEqual({ running: null, history: [] })
  // resetPoolRebuild 操作真实连接态（不经 ctx 注入的 spy）：重建标志必须已关闭
  expect(isRebuilding()).toBe(false)
  // 等旧 async 完成收尾（被取消的 worker 已 terminate）：不得广播/失效缓存/重新写回作业槽
  await new Promise((r) => setTimeout(r, 120))
  expect(broadcast).not.toHaveBeenCalled()
  expect(invalidate).not.toHaveBeenCalled()
  expect(statusOf()).toEqual({ running: null, history: [] })
  expect(cancelActiveRebuilds()).toBe(0)
})

test('CANCEL-04 reset 后新代可再次启动重建（不残留旧 running 阻塞）', async () => {
  const setRebuildingSpy = vi.fn()
  const ctx = {
    repoRoot: env.repoRoot, dataDir: env.dataDir, poolDb: () => null, poolStats: () => ({}),
    getCachedStats: vi.fn(), invalidateStatsCache: vi.fn(), broadcast: vi.fn(), errFields,
    setRebuilding: setRebuildingSpy,
  }
  const a = await handlePoolRebuild(ctx, { post: { mode: 'full' } })
  resetPoolRebuild()
  const b = await handlePoolRebuild(ctx, { post: { mode: 'incremental' } })
  expect(a.ok).toBe(true)
  expect(b.ok).toBe(true)
  // jobId 由毫秒时间戳派生：同毫秒内两次启动可同名，此处锚定「新代确实启动成功」
  expect(typeof b.jobId).toBe('string')
  expect(b.state).toBe('running')
  resetPoolRebuild()
  await new Promise((r) => setTimeout(r, 50))
})

test('HOST-CLEANUP-01 cleanupHostRuntime：同步关闭自有 server、不误关 adopt、取消重建/重置态/关闭读连接', async () => {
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
  // 模拟重建期已建立只读连接/重建标志
  const fs = await import('node:fs')
  expect(fs.existsSync(poolDbStatus().path)).toBe(true)

  let closed = 0
  const life = new AbortController()
  cleanupHostRuntime({ server: { close: () => { closed++ } }, adopted: false, resetDb: false, lifecycle: life })
  expect(life.signal.aborted).toBe(true)
  expect(closed).toBe(1)
  expect(poolDb()).toBeNull()
  expect(isRebuilding()).toBe(false)
  expect(statusOf()).toEqual({ running: null, history: [] })

  // adopt 的 server 归原主：不关闭
  cleanupHostRuntime({ server: { close: () => { closed++ } }, adopted: true, resetDb: false })
  expect(closed).toBe(1)
  await new Promise((r) => setTimeout(r, 80))
  expect(broadcast).not.toHaveBeenCalled()
  resetPoolDb()
})
