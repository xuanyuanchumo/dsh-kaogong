/**
 * server/poolImageBackfill.ts —— 旧库 has_image 证据回填的受管后台维护作业。
 *
 * 不占用主线程执行全表扫描/写入；仅在数据根就绪且未卸载时启动，提交后才广播
 * question 缓存失效。取消仅在事务开始前拒绝新作业；一旦 worker 已开始写入，
 * stop 只能真实等待/硬终止，不能假称已提交或已回滚。卸载超时保留实际超时信号。
 */
import { startOwnedWorker, type OwnedWorkerTask } from './ownedWorker.js'

export interface ImageBackfillResult { ok: boolean, result?: any, error?: string, aborted?: boolean }

export function makeImageBackfill({ getDb, getDbPath, onCommitted }: { getDb: () => any, getDbPath: () => string, onCommitted?: (result: any) => void }) {
  const active = new Set<OwnedWorkerTask<ImageBackfillResult>>()
  let started: Promise<ImageBackfillResult> | null = null
  let closed = false
  let stopReport: { timedOut: boolean, active: number } | null = null

  function start(): Promise<ImageBackfillResult> {
    if (started) return started
    if (closed) return Promise.resolve({ ok: false, error: '维护作业已停止', aborted: true })
    if (!getDb() || !getDbPath()) return Promise.resolve({ ok: false, error: '统一题库未打开' })
    // dataDir = DB 所在数据根；worker 自己按同源规则拼 .kaogong.db，不借用主线程连接。
    const dbPath = getDbPath()
    const dataDir = dbPath.replace(/[\\/][^\\/]+$/, '')
    const task = startOwnedWorker<ImageBackfillResult>({
      async spawn(owner) {
        if (!owner.active || owner.cancelRequested || closed) return null
        const { Worker } = await import('node:worker_threads')
        if (!owner.active || owner.cancelRequested || closed) return null
        const w: any = new Worker(new URL('../adapters/poolImageBackfillWorker.js', import.meta.url), {
          workerData: { dataDir }, resourceLimits: { maxOldGenerationSizeMb: 128 },
        })
        try { w.unref?.() } catch { /* 旧引擎 */ }
        return w
      },
      onMessage(msg, owner) {
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'done') owner.finish({ ok: true, result: msg.result })
        else if (msg.type === 'failed') owner.finish({ ok: false, error: String(msg.error || '图片证据回填失败') })
      },
      onFailure(reason) { return { ok: false, error: '维护 worker 中断：' + reason } },
      cancelMessage(reason) { return { type: 'cancel', reason } },
      hardCancel(reason) { return { ok: false, error: reason, aborted: true } },
    })
    active.add(task)
    void task.stopped.then(() => { active.delete(task) })
    started = task.promise.then((res) => {
      // 已实际提交的结果不因后续卸载被改写，但此时不再允许在旧代广播新写入。
      if (res.ok && res.result?.status === 'applied' && !closed) {
        try { onCommitted && onCommitted(res.result) } catch { /* 失效失败只多算一次 */ }
      }
      return res
    })
    return started
  }

  async function stop(timeoutMs = 250): Promise<{ timedOut: boolean, active: number }> {
    closed = true
    if (stopReport) return stopReport
    const tasks = [...active].filter(t => t.active)
    for (const t of tasks) if (!t.delivered) t.cancel('插件卸载/数据根更新', 160)
    if (!tasks.length) return (stopReport = { timedOut: false, active: active.size })
    const done = Promise.all(tasks.map(t => t.stopped)).then(() => true)
    let timer: ReturnType<typeof setTimeout> | null = null
    const bounded = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); timer.unref?.() })
    try {
      const finished = await Promise.race([done, bounded])
      // 不缓存尚在等待的中间报告（迟到真实退出后再次查询应能反映已回收）。
      const report = { timedOut: !finished, active: active.size }
      if (finished) stopReport = report
      return report
    } finally { if (timer) clearTimeout(timer) }
  }

  return { start, stop, pending: () => active.size }
}
