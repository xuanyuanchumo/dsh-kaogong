/**
 * server/poolRebuild.ts — 统一库重建：作业编排 + Worker 执行 + 轮询（BL-SPLIT-01）
 *
 * ── 为什么这三件事必须在一起 ──
 *   它们共享两份**可变状态**：`rebuildJobs`（运行中作业）与 `rebuildHistory`（归档环形）。
 *   状态与读写它的代码分居两个文件，是「谁持有、谁清理」永远说不清的那类结构——
 *   本仓已有多个同类事故（模块级状态 + cleanup 的竞态）。
 *
 * ── Worker 必须 terminate（真实泄漏事故，成本极高）──
 *   worker 脚本自己 `process.exit` 时线程会退，但**异常路径不会**：
 *   worker 抛错后 Node 只把 error 事件发给主线程，线程与堆仍挂在进程上。
 *   实测（5 个各持 32MB 的 worker）：不 terminate → rss +41MB 且不回落；terminate → 释放 22MB。
 *   每轮重建泄漏约 8MB + 1 线程，而重建是用户会重复做的操作（装题库后、换数据根后、
 *   数据域按需摄入也会触发）→ 累积效应是宿主内存单调上升，最终 OOM。
 *   故所有终止路径统一走 `settle()`：先置 settled（幂等）→ resolve → terminate。
 *
 * ── 作业归档 ──
 *   `rebuildJobs` 只存进行中，完成态进 `rebuildHistory` 环形。
 *   理由：用户会问「上次重建为什么失败」，而只存当前态的系统永远答不了这个。
 *
 * ── 依赖注入 ──
 *   dataDir / broadcast / getCachedStats / invalidateStatsCache / setRebuilding 由 poolApi 注入。
 */

import { poolDbBytes, poolDbStatus, getMeta } from '../adapters/poolDb.js'
import { errFields as kgErrFields } from '../shared/errors.js'
// 健康快照（预热用）与逐阶段诊断：与 poolApi 同源，避免两份口径
import { poolHealth, ingestDiagnostics } from './poolObservability.js'

/** 运行中作业（key 固定为 running：单机同一时刻只允许一个重建） */
const rebuildJobs = new Map<string, any>()
const rebuildHistory: any[] = []

export interface RebuildTask { promise: Promise<any>, cancel(reason?: string, graceMs?: number): void }

function runRebuildInWorker(
    env: { repoRoot: string, dataDir: string },
    mode: 'full' | 'incremental',
    payload: { maxFiles?: number, maxPapers?: number },
    onProgress?: (p: any) => void,
  ): RebuildTask {
    let cancelRequested = false
    let cancelReason = '重建已取消'
    let worker: any = null
    let settled = false
    let settle: (v: any) => void = () => {}
    let cancelGuard: ReturnType<typeof setTimeout> | null = null
    const cancel = (reason = '重建已取消', graceMs = 1500) => {
      if (cancelRequested) return
      cancelRequested = true
      cancelReason = reason
      if (settled) return
      if (!worker) return // 尚未构造完成；构造后立刻检查取消标记，绝不让线程逃逸。
      try { worker.postMessage({ type: 'cancel', reason }) } catch { /* 线程正在退出 */ }
      // 协作取消只在源边界与让出点生效；宽限期后强制回收。SQLite 未提交事务将自动回滚。
      cancelGuard = setTimeout(() => {
        if (!settled) settle({ ok: false, canceled: true, error: reason + '（同步任务被强制终止，未提交事务回滚）' })
      }, Math.max(20, graceMs))
      cancelGuard.unref?.()
    }
    const promise = new Promise<any>((resolve) => {
      const { repoRoot, dataDir } = env
      /**
       * cycle-76 BL-RES-02：**Worker 必须 terminate，否则每轮重建泄漏一个线程 + 其堆**。
       *
       * ── 缺陷（实测取证）──
       *   收敛前收到 `done` / `failed` / `error` 只是 `resolve(v)`，
       *   从不 `w.terminate()`。worker 脚本自己 `process.exit` 时线程会退，
       *   但**异常路径不会**：worker 抛错后 Node 只把 'error' 事件发给主线程，
       *   线程本身可能仍在跑它的 GC / 未完成的同步栈 → 线程与堆挂在进程上。
       *
       *   实测（`_tmp/audit2/probe-worker.mjs`，5 个各持 32MB 的 worker）：
       *     · 不 terminate：rss +41MB，且**不回落**
       *     · terminate：释放 22MB，rss 回落
       *   → 每轮重建泄漏约 8MB + 1 线程。重建是用户会重复做的操作
       *     （装题库后重建、换数据根后重建、数据域自动按需摄入也会触发），
       *     累积效应是宿主进程内存单调上升，最终 OOM 或被迫重启。
       *
       * 修法：所有终止路径统一走 `settle()`——它先置 settled（幂等），
       * 再 resolve，**然后 terminate**（terminate 是异步的，不 await 也没关系，
       * 但必须调用；失败只降级日志，绝不影响已 resolve 的结果）。
       */
      settle = (v: any) => {
        if (settled) return
        settled = true
        const held = worker
        // worker 报 done 时可能已完成提交；保留真实结果，不把已提交误报为可重试的取消。
        const result = v
        let done = false
        let timer: ReturnType<typeof setTimeout> | null = null
        const release = () => {
          if (done) return
          done = true
          if (cancelGuard) { clearTimeout(cancelGuard); cancelGuard = null }
          if (timer) clearTimeout(timer)
          held?.removeAllListeners?.()
          worker = null
          resolve(result)
        }
        if (worker && typeof worker.terminate === 'function') {
          // terminate 完成才算真正释放；异常/超时也收敛，不能悬挂卸载 Promise。
          try { Promise.resolve().then(() => worker.terminate()).then(release, release) } catch { release() }
          timer = setTimeout(release, 1000)
          timer.unref?.()
        } else release()
      }
      ;(async () => {
        try {
          const { Worker } = await import('node:worker_threads')
          const workerUrl = new URL('../adapters/poolRebuildWorker.js', import.meta.url)
          const w = new Worker(workerUrl, {
            workerData: { repoRoot, dataDir, mode, maxFiles: payload.maxFiles, maxPapers: payload.maxPapers },
            // 资源限制：重建是 CPU+IO 密集但内存可控（流式读取），给 512MB 上限防泄漏拖垮宿主
            resourceLimits: { maxOldGenerationSizeMb: 512 },
          })
          worker = w
          /**
           * 竞态防线：`await import('node:worker_threads')` 期间外层可能已超时/被取消
           * （`settled` 已 true）。此时刚创建出来的 worker 无人接管 → 泄漏。
           * 故创建后立刻检查：已 settled 就自己把自己回收掉。
           */
          if (settled) {
            try { w.terminate().catch(() => {}).finally(() => w.removeAllListeners?.()) } catch { w.removeAllListeners?.() }
            return
          }
          if (cancelRequested) { settle({ ok: false, canceled: true, error: cancelReason }); return }
          let gotMsg = false
          w.on('message', (m: any) => {
            gotMsg = true
            if (!m || typeof m !== 'object') return
            if (m.type === 'progress') { if (!cancelRequested) { try { onProgress && onProgress(m.progress) } catch { /* 进度失败不影响 */ } } return }
            if (m.type === 'ready') return
            if (m.type === 'done') settle(m.result)
            else if (m.type === 'failed') settle({ ok: false, canceled: cancelRequested || !!m.canceled,
              error: (cancelRequested || m.canceled ? cancelReason + ': ' : '重建失败（worker）: ') + String(m.error || '') })
          })
          w.on('error', (e: any) => settle({ ok: false, error: '重建 worker 异常: ' + String((e && e.message) || e) }))
          w.on('exit', (code: number) => {
            // settle 持有真实句柄直到 terminate 完成；exit 不得提前清掉仍待回收的引用。
            if (settled) return
            settle({
              ok: false,
              canceled: cancelRequested,
              error: code === 0
                ? '重建 worker 未返回结果即退出（疑似被资源限制终止）'
                : (cancelRequested ? cancelReason + ': ' : '重建 worker 退出（code=' + code + '）') + (gotMsg ? '' : '，无任何消息'),
            })
          })
        } catch (e: any) {
          settle({ ok: false, error: '无法启动重建 worker: ' + String((e && e.message) || e) })
        }
      })()
    })
    return { promise, cancel }
  }


export async function handlePoolRebuild(ctx: any, query: any): Promise<any> {
  const { repoRoot, dataDir, poolDb, broadcast, getCachedStats, invalidateStatsCache, errFields, setRebuilding, poolStats } = ctx
  const post = query && query.post

  const mode = String((post && post.mode) || 'full')
  if (!['full', 'incremental'].includes(mode)) return { ok: false, error: '不支持的重建模式：' + mode, ...kgErrFields('BAD_REQUEST', '仅支持 full 或 incremental') }
  const parsedLimit = (v: any) => {
    if (v == null || v === '') return undefined
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
  }
  const maxFiles = parsedLimit(post?.maxFiles)
  const maxPapers = parsedLimit(post?.maxPapers)
  const asyncMode = !(post && post.async === false)
  const signal: AbortSignal | undefined = ctx.signal || query?.signal
  if (signal?.aborted) return { error: '重建已取消：插件正在卸载', ...errFields('REPO_JOB_RUNNING', '重新加载插件后重试') }
  if (asyncMode) {
    const jobId = 'pool-rb-' + Date.now().toString(36)
    const previous = rebuildJobs.get('running')
    if (previous) {
      return { error: '已有重建作业在运行（' + rebuildJobs.get('running').jobId + '），请等待完成或稍后再试', ...errFields('REPO_JOB_RUNNING', '等当前重建完成，或在「统一题库」查看进度') }
    }
    const job: any = {
      jobId, state: 'running', mode, maxFiles: maxFiles ?? null, maxPapers: maxPapers ?? null,
      startedAt: Date.now(), finishedAt: 0, result: null, error: null,
      // v9-b：进度（worker 逐个源上报；前端可显示「第 3/10 个源：gwy-zhenti」）
      progress: { phase: 'queued', source: null, index: 0, total: 0, at: Date.now() },
    }
    rebuildJobs.set('running', job)
    // v9-b：标记重建中 → 读路径切只读连接（WAL 快照，不受写锁排队影响）
    try { setRebuilding(true) } catch { /* ignore */ }
    /**
     * v9-b：worker 完成后，**主线程**必须自己再失效一次缓存 + 广播数据变更。
     *
     * 为什么：worker 有独立的模块实例，`invalidateStatsCache` / `emitDataChanged`
     * 在 worker 里执行只清 worker 自己的进程内缓存；主线程的 `statsCache`（模块级 Map）
     * 与 `kgCache` 完全不知情 → 重建完成后 `/api/pool/status` 仍显示重建前的旧统计
     * （实测 q=0 假象）。跨线程的「数据已变」必须由主线程在收到 done 后重放。
     *
     * ⚠️ 但**不能在重建刚结束的那一刻**就把所有聚合缓存清空——实测后果：
     *   重建期间被高频探测的 `/api/status`、`/api/search/unified` 在失效后
     *   **同时**重算 `poolStats`（全表 COUNT）、`srcCount`（57 万行 GROUP BY）、
     *   FTS+溯源 JOIN，彼此争锁 → 单次请求 5087ms，且同线程的 `/api/status` 一起被拖到 4886ms
     *   （用户感知「重建完反而更卡」）。
     * 正解：**预热代替失效**——先用一次聚合把新快照算好并写回缓存（此时锁已释放、
     * 且只有一次重算），再让后续请求直接命中。失效只在预热失败时兜底。
     */
    const refreshMainThreadCaches = () => new Promise<void>((resolve) => {
      try { invalidateStatsCache('rebuild:worker-done') } catch { /* ignore */ }
      try { broadcast('question', 'rebuild') } catch { /* ignore */ }
      /**
       * 预热（**分片串行 + 让出事件循环**）。
       *
       * 为什么分片：三个聚合各自是秒级全表扫描（poolStats 多表 COUNT / poolHealth 20+
       * 聚合 / srcCount 57 万行 GROUP BY）。若在 done 回调里一口气跑完，就会把主线程
       * 再独占数秒——实测统一检索在「重建完成瞬间」仍被拖到 5085ms（就是这段预热与
       * 首批请求抢锁）。分片后：每算完一个就让出事件循环，期间请求照常服务；
       * 且预热只算**一次**，之后所有请求直接命中（比让 N 个并发请求各算一遍好得多）。
       */
      const steps: Array<() => void> = [
        () => { const db = poolDb(); if (db) getCachedStats('poolStats', () => poolStats(db)) },
        () => {
          const db = poolDb()
          if (db) getCachedStats('poolHealth', () => poolHealth(db, { bytes: poolDbBytes(dataDir), path: poolDbStatus().path, builtAt: getMeta(db, 'built_at') }))
        },
        () => {
          const db = poolDb()
          if (!db) return
          getCachedStats('srcCount', () => {
            const m = new Map<string, number>()
            for (const r of db.prepare('SELECT canonical_id, COUNT(DISTINCT source_id) c FROM question_source GROUP BY canonical_id').all() as any[]) {
              m.set(String(r.canonical_id), Number(r.c))
            }
            return m
          })
        },
      ]
      let i = 0
      const pump = () => {
        if (i >= steps.length) { resolve(); return }
        try {
          if (ctx.cancelled?.() || job.state !== 'finalizing') { resolve(); return }
          const step = steps[i++]
          setImmediate(() => {
            try {
              // 分片之间重新检查取消：后台预热不能成为卸载后继续扫库的隐身任务。
              if (ctx.cancelled?.() || job.state !== 'finalizing') { resolve(); return }
              step()
            } catch { /* 单步失败 → 该缓存按需重算 */ }
            pump()
          })
        } catch { resolve() }
      }
      setImmediate(pump)
    })
    // 后台执行（worker 线程；主线程只做状态机——事件循环零阻塞）
    const task = runRebuildInWorker({ repoRoot, dataDir }, mode as any, { maxFiles, maxPapers }, (p: any) => {
      if (job.state === 'running') job.progress = { ...p, at: Date.now() }
    })
    job._task = task
    const onAbort = () => {
      if (job.state === 'finalizing') {
        // 提交已成功；只取消后台缓存预热/收尾，最终仍以 done 标示已落盘结果。
        job.state = 'canceled'
        job.error = '重建已提交，后台预热/收尾已取消'
        return
      }
      if (job.state !== 'running') return
      job.state = 'canceled'
      job.error = '插件卸载，已请求停止重建（若提交已完成则以实际结果为准）'
      task.cancel(job.error, 160)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    const done = (async () => {
      try {
        const r = await task.promise
        job.result = r
        if (r && r.ok) {
          // 成功/取消以 worker 实际提交结果为准；若父线程在完成前已请求停止但结果已提交，不谎称回滚。
          job.error = null
          if (job.state !== 'canceled') { job.state = 'finalizing'; await refreshMainThreadCaches() }
          job.state = 'done'
          job.error = null
        } else {
          job.state = (r?.canceled || job.state === 'canceled') ? 'canceled' : 'failed'
          if (r && r.error) job.error = r.error
        }
      } catch (e: any) {
        job.state = job.state === 'canceled' ? 'canceled' : 'failed'
        job.error = '重建异常: ' + (e && e.message ? e.message : String(e))
      } finally {
        signal?.removeEventListener('abort', onAbort)
        job.finishedAt = Date.now()
        // 归档（环形 10）——「上次重建是什么结果」在只存当前态的系统里无法回答（教训㊸）
        rebuildHistory.push(job)
        if (rebuildHistory.length > 10) rebuildHistory.shift()
        if (rebuildJobs.get('running') === job) rebuildJobs.delete('running')
        // v9-b：重建结束 → 关闭只读连接（回到主连接，避免长期双连接）
        try { setRebuilding(false) } catch { /* ignore */ }
      }
    })()
    job._done = done
    return { ok: true, jobId, state: 'running', mode, poll: '/api/pool/rebuild/status?jobId=' + jobId }
  }
  // 同步路径（兼容保留：{async:false}）——**同样走 worker**（否则调用方线程还是会被冻结）
  const task = runRebuildInWorker({ repoRoot, dataDir }, mode as any, { maxFiles, maxPapers })
  // 同步请求虽等 worker 完成，但 Host 卸载/HTTP 断开仍需能中断它；不为此另造常驻定时器。
  const onAbort = () => task.cancel('调用已取消或插件卸载')
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()
  let r: any
  try { r = await task.promise } finally { signal?.removeEventListener('abort', onAbort) }
  if (r && r.ok) {
    try { invalidateStatsCache('rebuild:worker-done') } catch { /* ignore */ }
    try { broadcast('question', 'rebuild') } catch { /* ignore */ }
  }
  // 可观测：重建结果附逐阶段诊断（失败时给根因线索，不只说「失败」）
  return { ...r, diagnostics: ingestDiagnostics(r) }
}

/** 卸载边界：拒绝新调度，取消本代唯一重建并等待其释放；幂等。 */
export async function shutdownPoolRebuild(timeoutMs = 900): Promise<{ canceled: boolean, timedOut: boolean, active: number }> {
  const running = rebuildJobs.get('running')
  const done = running?._done as Promise<void> | undefined
  if (!running || !done || running.state === 'done') return { canceled: false, timedOut: false, active: 0 }
  if (running.state === 'running') {
    running.state = 'canceled'
    running.error = '插件卸载，已请求停止重建（若提交已完成则以实际结果为准）'
    running._task?.cancel(running.error, 160)
  } else if (running.state === 'finalizing') {
    running.state = 'canceled'
    running.error = '重建已提交，后台预热/收尾已取消'
  }
  let timedOut = false
  if (done) {
    let timer: ReturnType<typeof setTimeout> | null = null
    const wait = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)) })
    timedOut = !(await Promise.race([done.then(() => true), wait]))
    if (timer) clearTimeout(timer)
  }
  return { canceled: true, timedOut, active: 1 }
}

/** 测试隔离用：清理终态归档；生产卸载保留归档供诊断，仅清内存任务槽。 */
export function resetPoolRebuildHistory(): void {
  const s = rebuildStatusSnapshot()
  if (!s.running) rebuildHistory.length = 0
}

export function rebuildStatusSnapshot(): any {
  const running = rebuildJobs.get('running')
  return { running: !!running, state: running?.state || 'idle', mode: running?.mode || null, jobId: running?.jobId || null, recent: rebuildHistory.map(j => ({ jobId: j.jobId, state: j.state, error: j.error || null })) }
}


export function handlePoolRebuildStatus(ctx: any, query: any): any {
  const { errFields } = ctx
  const params = (query && query.params) || ctx.params

  const jobId = String(params.get('jobId') || '')
  const running = rebuildJobs.get('running')
  if (running && (!jobId || running.jobId === jobId)) {
    // v9-b：透出 worker 实时进度（phase/source/index/total）——
    // 「重建要多久、卡在哪」必须可回答（旧实现只有 startedAt，用户只能干等）
    return { jobId: running.jobId, state: running.state, mode: running.mode, startedAt: running.startedAt, elapsedMs: Date.now() - running.startedAt, progress: running.progress }
  }
  if (jobId) {
    const done = rebuildHistory.find(j => j.jobId === jobId)
    if (done) {
      return {
        jobId: done.jobId, state: done.state, mode: done.mode,
        startedAt: done.startedAt, elapsedMs: done.finishedAt - done.startedAt,
        error: done.error,
        // 完成态附摘要（不回带全量 result——诊断走 done.result 的 stats/diagnostics）
        summary: done.result ? { ok: done.result.ok, elapsedMs: done.result.elapsedMs, stats: done.result.stats, diagnostics: ingestDiagnostics(done.result) } : null,
      }
    }
    return { error: '作业不存在或已过归档窗口: ' + jobId, ...errFields('REPO_JOB_FAILED', '重新发起一次重建即可'), jobs: rebuildHistory.map(j => ({ jobId: j.jobId, state: j.state, mode: j.mode, startedAt: j.startedAt })) }
  }
  // 无参数：返回当前作业 + 归档清单（运维视角：「上次重建是什么结果」）
  return {
    running: running ? { jobId: running.jobId, state: running.state, mode: running.mode, startedAt: running.startedAt, elapsedMs: Date.now() - running.startedAt } : null,
    history: rebuildHistory.map(j => ({ jobId: j.jobId, state: j.state, mode: j.mode, startedAt: j.startedAt, elapsedMs: j.finishedAt - j.startedAt, error: j.error })),
  }
}
