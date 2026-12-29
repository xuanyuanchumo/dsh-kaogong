/**
 * server/poolRebuild.ts — 重建作业编排与有界资源回收（Worker 本体在 adapters/poolRebuildWorker）。
 * 职责边界：作业状态只在这里；每一条线程（含 async:false）都由 ownedWorker 归属。
 * 提交结果与真实线程退出分开，shutdown 必须等实际 exit，不能用截止线冒充释放。
 */
import { poolDbBytes, poolDbStatus, getMeta } from '../adapters/poolDb.js'
import { errFields as kgErrFields } from '../shared/errors.js'
import { poolHealth, ingestDiagnostics } from './poolObservability.js'
import { startOwnedWorker, type OwnedWorkerTask } from './ownedWorker.js'
import { terminateProcessTree } from './safeProcessTree.js'

const rebuildJobs = new Map<string, any>()
const rebuildHistory: any[] = []
interface OwnedRebuild { task: OwnedWorkerTask<any>, owner: AbortSignal | null }
const ownedTasks = new Set<OwnedRebuild>()
/** 每个任务绑定创建它的代次信号：旧数据根关闭不能取消另一个新池的运行任务。 */
export interface RebuildTask { promise: Promise<any>, cancel(reason?: string, graceMs?: number): void, stopped: Promise<void>, readonly active: boolean }

function runRebuildInWorker(
  env: { repoRoot: string, dataDir: string },
  mode: 'full' | 'incremental',
  payload: { maxFiles?: number, maxPapers?: number },
  onProgress?: (p: any) => void,
  owner: AbortSignal | null = null,
): RebuildTask {
  // 工厂仅返回 Worker 或 null；取消后即便 import 才 resolve 也不再构造新线程。
  const task: OwnedWorkerTask<any> = startOwnedWorker<any>({
    async spawn(owner) {
      if (!owner.active) return null
      const { Worker } = await import('node:worker_threads')
      if (!owner.active) return null
      return new Worker(new URL('../adapters/poolRebuildWorker.js', import.meta.url), {
        workerData: { repoRoot: env.repoRoot, dataDir: env.dataDir, mode, maxFiles: payload.maxFiles, maxPapers: payload.maxPapers },
        resourceLimits: { maxOldGenerationSizeMb: 512 },
      })
    },
    onMessage(m, owner) {
      if (!m || typeof m !== 'object') return
      if (m.type === 'progress') { if (!owner.cancelRequested) { try { onProgress && onProgress(m.progress) } catch { /* 进度失败不影响 */ } } return }
      if (m.type === 'ready') return
      if (m.type === 'done') owner.finish(m.result)
      else if (m.type === 'failed') owner.finish({ ok: false, canceled: owner.cancelRequested || !!m.canceled,
        error: (owner.cancelRequested || m.canceled ? '重建已取消: ' : '重建失败（worker）: ') + String(m.error || '') })
    },
    onFailure(reason) { return { ok: false, canceled: task.cancelRequested, error: reason } },
    cancelMessage(reason) { return { type: 'cancel', reason } },
    hardCancel(reason) { return { ok: false, canceled: true, error: reason + '（已请求终止线程；未确认退出时以清理报告为准）' } },
    graceReclaimMs: 280,
    reclaim: (worker: any) => worker.threadId == null ? Promise.resolve()
      : terminateProcessTree({ pid: worker.threadId, kill: () => { try { worker.terminate().catch(() => {}); return true } catch { return false } } }),
  })
  const record: OwnedRebuild = { task, owner }
  ownedTasks.add(record)
  void task.stopped.then(() => { ownedTasks.delete(record) })
  return { promise: task.promise, cancel: (reason, graceMs) => task.cancel(reason, graceMs), stopped: task.stopped, get active() { return task.active } }
}

/** 预热聚合是已提交后的观测优化；按单条读取/让出分片，禁用时完全跳过，绝不阻断退出。 */
async function warmViews(ctx: any, job: any, env: { dataDir: string }): Promise<void> {
  if (ctx.cancelled?.() || job.state !== 'finalizing') return
  const steps = [
    () => { const db = ctx.poolDb(); if (db) ctx.getCachedStats('poolStats', () => ctx.poolStats(db)) },
    () => {
      const db = ctx.poolDb()
      if (db) ctx.getCachedStats('poolHealth', () => poolHealth(db, { bytes: poolDbBytes(env.dataDir), path: poolDbStatus().path, builtAt: getMeta(db, 'built_at') }))
    },
    () => {
      const db = ctx.poolDb()
      if (!db) return
      ctx.getCachedStats('srcCount', () => new Map<string, number>(
        (db.prepare('SELECT canonical_id, COUNT(DISTINCT source_id) c FROM question_source GROUP BY canonical_id').all() as any[])
          .map(r => [String(r.canonical_id), Number(r.c)])))
    },
  ]
  for (const step of steps) {
    await new Promise<void>(resolve => setImmediate(resolve))
    if (ctx.cancelled?.() || job.state !== 'finalizing') return
    try { step() } catch { /* 预热的单步失败仅影响缓存命中，按需可重算 */ }
  }
}

export async function handlePoolRebuild(ctx: any, query: any): Promise<any> {
  const { repoRoot, dataDir, poolDb, broadcast, getCachedStats, invalidateStatsCache, setRebuilding, poolStats, errFields } = ctx || {}
  const post = query && query.post
  const mode = String((post && post.mode) || 'full')
  if (!['full', 'incremental'].includes(mode)) return { ok: false, error: '不支持的重建模式：' + mode, ...kgErrFields('BAD_REQUEST', '仅支持 full 或 incremental') }
  const parsedLimit = (v: any) => {
    if (v == null || v === '') return undefined
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
  }
  const maxFiles = parsedLimit(post?.maxFiles), maxPapers = parsedLimit(post?.maxPapers)
  const signal: AbortSignal | undefined = ctx.signal || query?.signal
  const fail = typeof errFields === 'function' ? errFields : kgErrFields
  if (signal?.aborted) return { error: '重建已取消：插件正在卸载', ...fail('REPO_JOB_RUNNING', '重新加载插件后重试') }
  // 同步与后台共用同一整库写锁：后台运行期间拒绝同步；同步完成前用占位阻止后台入口。
  const running = rebuildJobs.get('running')
  if (running) return { error: '已有重建作业在运行（' + running.jobId + '），请等待完成或稍后再试', ...fail('REPO_JOB_RUNNING', '等当前重建完成，或在「统一题库」查看进度') }
  if (post?.async === false) {
    const task = runRebuildInWorker({ repoRoot, dataDir }, mode as any, { maxFiles, maxPapers }, undefined, signal || null)
    const gate = { jobId: 'pool-rb-sync', state: 'running', _task: task }
    rebuildJobs.set('running', gate)
    const onAbort = () => task.cancel('调用已取消或插件卸载')
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    let r: any
    try { r = await task.promise } finally {
      signal?.removeEventListener('abort', onAbort)
      const release = () => { if (rebuildJobs.get('running') === gate) rebuildJobs.delete('running') }
      await task.stopped
      release()
    }
    if (r?.ok) {
      try { invalidateStatsCache('rebuild:worker-done') } catch { /* 缓存按需重算 */ }
      try { broadcast('question', 'rebuild') } catch { /* 失效不覆盖提交结果 */ }
    }
    return { ...r, diagnostics: ingestDiagnostics(r) }
  }
  const jobId = 'pool-rb-' + Date.now().toString(36)
  const job: any = {
    jobId, state: 'running', mode, maxFiles: maxFiles ?? null, maxPapers: maxPapers ?? null,
    startedAt: Date.now(), finishedAt: 0, result: null, error: null,
    progress: { phase: 'queued', source: null, index: 0, total: 0, at: Date.now() },
  }
  rebuildJobs.set('running', job)
  try { setRebuilding(true) } catch { /* 只读快照不可用则诚实降级主连接 */ }
  const task = runRebuildInWorker({ repoRoot, dataDir }, mode as any, { maxFiles, maxPapers },
    (p: any) => { if (job.state === 'running') job.progress = { ...p, at: Date.now() } }, signal || null)
  job._task = task
  job._owner = signal || null
  // 写路径不再读取外部注入的两个可变标志；每代状态直接由 job 和 db 连接所有权决定。
  const work = { ...ctx, poolDb: ctx.poolDb || poolDb, poolStats: ctx.poolStats || poolStats,
    getCachedStats: ctx.getCachedStats || getCachedStats, broadcast: ctx.broadcast || broadcast, invalidateStatsCache: ctx.invalidateStatsCache || invalidateStatsCache }
  const finalize = async () => {
    try {
      const r = await task.promise
      job.result = r
      if (r?.ok) {
        job.error = null
        if (job.state !== 'canceled') { job.state = 'finalizing'; await warmViews(work, job, { dataDir }) }
        job.state = 'done' // 只读已提交结果；预热被取消不改写实际提交事实
      } else {
        job.state = (r?.canceled || job.state === 'canceled') ? 'canceled' : 'failed'
        if (r?.error) job.error = r.error
      }
    } catch (e: any) {
      job.state = job.state === 'canceled' ? 'canceled' : 'failed'
      job.error = '重建异常: ' + ((e && e.message) || e)
    } finally {
      job.finishedAt = Date.now()
      if (!rebuildHistory.includes(job)) rebuildHistory.push(job)
      while (rebuildHistory.length > 10) rebuildHistory.shift()
      // 已交付提交结果仍可能等 terminate；保留 running 同步门直到 stopped，不让新整库重建覆盖旧退场。
      const releaseGate = () => { if (rebuildJobs.get('running') === job) rebuildJobs.delete('running'); try { setRebuilding(false) } catch { /* 旧连接已释放 */ } }
      if (task.stopped) void task.stopped.then(releaseGate)
      else releaseGate()
    }
  }
  job._done = finalize()
  return { ok: true, jobId, state: 'running', mode, poll: '/api/pool/rebuild/status?jobId=' + jobId }
}

/** 卸载边界：取消全部在途重建（含同步），等待真实线程退出；若超时保留任务，下次继续验实。 */
export async function shutdownPoolRebuild(timeoutMs = 900, owner?: AbortSignal): Promise<{ canceled: boolean, timedOut: boolean, active: number }> {
  const running = rebuildJobs.get('running')
  const scoped = (record: OwnedRebuild) => !owner || record.owner === owner
  const ownsJob = !owner || running?._owner === owner
  const tasks = [...ownedTasks].filter(record => scoped(record) && record.task.active).map(record => record.task)
  const doneTasks: Promise<any>[] = ownsJob && running?._done ? [running._done] : []
  let canceled = false
  if (ownsJob && running && ['running', 'finalizing'].includes(running.state)) {
    running.state = 'canceled'
    running.error = '插件卸载，已请求停止重建（若提交已完成则以实际结果为准）'
  }
  for (const task of tasks) {
    if (!task.cancelRequested && !task.delivered) { task.cancel('插件卸载，已请求停止重建', 160); canceled = true }
  }
  // 正常结果先交付时仍等 stopped；_done 可能还在收尾，一并排空但不以计时器到期假报退出。
  const waits: Promise<unknown>[] = tasks.map(task => task.stopped)
  waits.push(...doneTasks)
  const allSettled = Promise.allSettled(waits).then(() => true)
  let timer: ReturnType<typeof setTimeout> | null = null
  await Promise.race([
    allSettled,
    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)) }),
  ])
  if (timer) clearTimeout(timer)
  const workCompleted = await allSettled
  const active = [...ownedTasks].filter(record => scoped(record) && record.task.active).length
    + (ownsJob && running?._done && !workCompleted && running?.state === 'finalizing' ? 1 : 0)
  return { canceled, timedOut: !workCompleted, active }
}

/** 测试隔离用：仅清终态归档；任务内存槽在真实退出后回收。 */
export function resetPoolRebuildHistory(): void {
  if (!rebuildStatusSnapshot().running) rebuildHistory.length = 0
}

export function rebuildStatusSnapshot(): any {
  const running = rebuildJobs.get('running')
  return { running: !!running, state: running?.state || 'idle', mode: running?.mode || null, jobId: running?.jobId || null,
    recent: rebuildHistory.map(j => ({ jobId: j.jobId, state: j.state, error: j.error || null })) }
}

export function handlePoolRebuildStatus(ctx: any, query: any): any {
  const { errFields } = ctx
  const params = (query && query.params) || ctx.params
  const jobId = String(params.get('jobId') || '')
  const running = rebuildJobs.get('running')
  if (running && (!jobId || running.jobId === jobId)) {
    return { jobId: running.jobId, state: running.state, mode: running.mode, startedAt: running.startedAt, elapsedMs: Date.now() - running.startedAt, progress: running.progress }
  }
  if (jobId) {
    const done = rebuildHistory.find(j => j.jobId === jobId)
    if (done) return {
      jobId: done.jobId, state: done.state, mode: done.mode, startedAt: done.startedAt, elapsedMs: done.finishedAt - done.startedAt, error: done.error,
      summary: done.result ? { ok: done.result.ok, elapsedMs: done.result.elapsedMs, stats: done.result.stats, diagnostics: ingestDiagnostics(done.result) } : null,
    }
    return { error: '作业不存在或已过归档窗口: ' + jobId, ...errFields('REPO_JOB_FAILED', '重新发起一次重建即可'), jobs: rebuildHistory.map(j => ({ jobId: j.jobId, state: j.state, mode: j.mode, startedAt: j.startedAt })) }
  }
  return {
    running: running ? { jobId: running.jobId, state: running.state, mode: running.mode, startedAt: running.startedAt, elapsedMs: Date.now() - running.startedAt } : null,
    history: rebuildHistory.map(j => ({ jobId: j.jobId, state: j.state, mode: j.mode, startedAt: j.startedAt, elapsedMs: j.finishedAt - j.startedAt, error: j.error })),
  }
}
