/**
 * server/poolReadJobs.ts —— 练题兼容路径的受管只读任务（每请求一任务，归属 domain 工厂）。
 *
 * 使用 ownedWorker 的真实退出协议：结果可先交付，stopped 只在真实 exit 后兑现；
 * close 取消本代全部在途任务，在预算内等待真实回收并如实返回 timedOut。
 * 不在主线程执行抽样 SQL；任务 worker 使用自己的只读 SQLite，关闭后才回传。
 */
import { startOwnedWorker, type OwnedWorkerTask } from './ownedWorker.js'
import { statsCacheEpochNow } from '../adapters/poolStatsCache.js'

export interface PoolReadResult {
  ok: boolean
  result?: any
  error?: string
  retryable?: boolean
  aborted?: boolean
}

const MAX_ACTIVE_READ_WORKERS = 8

export function makePoolReadJobs({ getDb, getDbPath }: { getDb: () => any, getDbPath: () => string }) {
  const active = new Set<OwnedWorkerTask<PoolReadResult>>()
  let closed = false
  let closing: Promise<{ timedOut: boolean, active: number }> | null = null

  /** 仅用于测试/白盒观察：本代正在收尾的受管任务数（含结果已交付但尚未 exit）。 */
  function pending() { return active.size }

  async function run(taskName: string, args: any, opts: { attempts?: number } = {}): Promise<PoolReadResult> {
    if (closed) return { ok: false, error: '插件正在更新，请稍后重试', retryable: true, aborted: true }
    const dbPath = getDbPath()
    if (!getDb() || !dbPath) return { ok: false, error: '统一池未就绪（先 POST /api/pool/rebuild）', retryable: true }
    if (active.size >= MAX_ACTIVE_READ_WORKERS) return { ok: false, error: '只读抽题线程繁忙，请稍后重试', retryable: true }
    const attempts = opts.attempts ?? 2
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (closed) return { ok: false, error: '插件正在更新，请稍后重试', retryable: true, aborted: true }
      const epoch = statsCacheEpochNow()
      const task = startOwnedWorker<PoolReadResult>({
        async spawn(owner) {
          if (!owner.active || owner.cancelRequested || closed) return null
          const { Worker } = await import('node:worker_threads')
          if (!owner.active || owner.cancelRequested || closed) return null
          const w: any = new Worker(new URL('./poolReadWorker.js', import.meta.url), {
            workerData: { task: taskName, args, dbPath },
            resourceLimits: { maxOldGenerationSizeMb: 256 },
          })
          try { w.unref?.() } catch { /* 旧引擎/兼容对象 */ }
          return w
        },
        onMessage(msg, owner) {
          if (!msg || typeof msg !== 'object') return
          if (msg.type === 'done') owner.finish({ ok: true, result: msg.result })
          else if (msg.type === 'failed') owner.finish({ ok: false, error: String(msg.error || '只读任务失败'), retryable: true })
        },
        onFailure(reason) { return { ok: false, error: reason, retryable: true } },
        cancelMessage(reason) { return { type: 'cancel', reason } },
        hardCancel(reason) { return { ok: false, error: reason, retryable: true, aborted: true } },
      })
      active.add(task)
      void task.stopped.then(() => { active.delete(task) })
      const res = await task.promise
      // 交付结果可能先到、线程退出稍后才到；这里不等待真实 exit 才返回响应，所有权留给 close() 的记录。
      if (closed) return { ok: false, error: '插件正在更新，请稍后重试', retryable: true, aborted: true }
      if (res.ok && statsCacheEpochNow() !== epoch) continue // 数据写停/重建改变代次：旧快照不得交付给当前调用
      return res
    }
    return { ok: false, error: '统一池正在更新，请稍后重试', retryable: true }
  }

  /** 取消并等待本代所有活跃任务真实退出；预算耗尽如实返回 timedOut=true。 */
  async function close(timeoutMs = 300): Promise<{ timedOut: boolean, active: number }> {
    closed = true
    if (closing) return closing
    closing = (async () => {
      const tasks = [...active].filter(t => t.active)
      for (const t of tasks) if (!t.delivered) t.cancel('插件卸载/数据根更新', 160)
      if (!tasks.length) return { timedOut: false, active: active.size }
      const done = Promise.all(tasks.map(t => t.stopped)).then(() => true)
      let timer: ReturnType<typeof setTimeout> | null = null
      const bounded = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); timer.unref?.() })
      try { const finished = await Promise.race([done, bounded]); return { timedOut: !finished, active: active.size } }
      finally { if (timer) clearTimeout(timer) }
    })()
    return closing
  }

  return { run, close, pending }
}
