/**
 * server/topicsReadJobs.ts —— /api/topics 首次聚合的受管只读任务。
 *
 * 缓存仍是既有 kgCache.stats + root 键与 INVALIDATION_GRAPH；本模块只在缓存未命中时
 * 起只读 worker，完成后对照启动代次与现有缓存键，防止旧代回填或覆盖新代结果。
 * 失效不在这里手工清：question/paper 事件走既有 emitDataChanged 链。close 只回收线程。
 */
import { startOwnedWorker, type OwnedWorkerTask } from './ownedWorker.js'

export interface TopicsReadResult { ok: boolean, payload?: any, error?: string, aborted?: boolean, stale?: boolean }
export interface TopicsJobsDeps {
  cache: any
  getDb: () => any
  getDbPath: () => string
}

/**
 * 失效代次辅助。门面没有代次（旧测试 mock）时保守返回不可缓存：仅返回本次结果，
 * 下一请求重取（安全降级，不静默把旧代写入共享缓存）。
 */
function statsEpoch(cache: any): number | null {
  try { return cache && typeof cache.domainEpoch === 'function' ? Number(cache.domainEpoch('stats')) : null }
  catch { return null }
}

export function makeTopicsReadJobs({ cache, getDb, getDbPath }: TopicsJobsDeps) {
  const active = new Set<OwnedWorkerTask<TopicsReadResult>>()
  let inflight: { task: OwnedWorkerTask<TopicsReadResult>, promise: Promise<TopicsReadResult>, db: any, dims: any, epoch: number | null } | null = null
  let closed = false

  function pending() { return active.size }

  async function getPayload(rootFp: string): Promise<TopicsReadResult> {
    if (closed) return { ok: false, error: '插件正在更新，请稍后重试', aborted: true }
    const dims = { domain: 'stats', params: { k: 'topics' }, root: String(rootFp || '-') }
    if (cache && typeof cache.get === 'function') {
      const hit = cache.get(dims)
      if (hit !== undefined) return { ok: true, payload: hit }
    }
    const db = getDb()
    if (!db) return { ok: true, payload: { channels: [], topics: [], subjects: [], stats: {}, sourceTier: 'pool' } }
    if (inflight && inflight.db === db && inflight.dims.root === dims.root) return await inflight.promise
    const dbPath = getDbPath()
    if (!dbPath) return { ok: false, error: '专题只读快照暂不可用（暂无数据库路径）' }
    const epoch = statsEpoch(cache)
    const task = startOwnedWorker<TopicsReadResult>({
      async spawn(owner) {
        if (!owner.active || owner.cancelRequested || closed) return null
        const { Worker } = await import('node:worker_threads')
        if (!owner.active || owner.cancelRequested || closed) return null
        const w: any = new Worker(new URL('./poolTopicsWorker.js', import.meta.url), {
          workerData: { dbPath },
          resourceLimits: { maxOldGenerationSizeMb: 128 },
        })
        try { w.unref?.() } catch { /* 兼容旧引擎 */ }
        return w
      },
      onMessage(msg, owner) {
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'done') owner.finish({ ok: true, payload: msg.payload })
        else if (msg.type === 'failed') owner.finish({ ok: false, error: String(msg.error || '专题聚合失败') })
      },
      onFailure(reason) { return { ok: false, error: '专题只读任务中断：' + reason } },
      cancelMessage(reason) { return { type: 'cancel', reason } },
      hardCancel(reason) { return { ok: false, error: reason, aborted: true } },
    })
    active.add(task)
    void task.stopped.then(() => { active.delete(task) })
    const promise = task.promise.then((res) => {
      if (closed || !res.ok || !res.payload) return closed ? { ok: false, error: '插件正在更新，请稍后重试', aborted: true } : res
      if (getDb() !== db) return { ok: false, error: '统一题库数据根已变化，请重试' }
      const now = statsEpoch(cache)
      if (now === null || epoch === null || now !== epoch) {
        // 没有可靠代次不能证明结果有效；有代次但已改变则明确报告过期，避免伪装成现算。
        return epoch === null ? { ok: true, payload: res.payload }
          : { ok: false, error: '统一题库统计快照在生成期间已更新，请重试', stale: true }
      }
      if (cache && typeof cache.get === 'function' && cache.get(dims) !== undefined) {
        return { ok: true, payload: cache.get(dims) }
      }
      // 若代次在「检查缓存」与 set 之间发生变化，只可能是同线程同步失效，因此无竞态窗口。
      if (cache && typeof cache.set === 'function') cache.set(dims, res.payload)
      return res
    }).finally(() => { if (inflight?.task === task) inflight = null })
    inflight = { task, promise, db, dims, epoch }
    return await promise
  }

  async function close(timeoutMs = 250): Promise<{ timedOut: boolean, active: number }> {
    closed = true
    const tasks = [...active].filter(t => t.active)
    if (inflight?.task && tasks.includes(inflight.task)) inflight = null
    for (const t of tasks) if (!t.delivered) t.cancel('插件卸载/数据根更新', 160)
    if (!tasks.length) return { timedOut: false, active: active.size }
    const done = Promise.all(tasks.map(t => t.stopped)).then(() => true)
    let timer: ReturnType<typeof setTimeout> | null = null
    const bounded = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); timer.unref?.() })
    try { const finished = await Promise.race([done, bounded]); return { timedOut: !finished, active: active.size } }
    finally { if (timer) clearTimeout(timer) }
  }

  return { getPayload, close, pending }
}
