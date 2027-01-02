/**
 * server/poolSnapshot.ts —— 统一池重统计（poolStats / poolHealth）的异步快照入口。
 *
 * 冷查询在真实 1.5GB 库上实测可达数秒；直接在主线程跑会阻塞桌面更新控制消息，
 * 导致 Host 无法在宽限期内确认 shutdown。大库统一走只读 worker + 单飞 + 缓存；
 * worker 结果只在不曾失效的代次内回填；卸载/换根取消并等待真实退出。
 */
import { startOwnedWorker, type OwnedWorkerTask } from './ownedWorker.js'
import { statSync } from 'node:fs'
import {
  poolDb, poolDbStatus, poolStats, poolDbBytes, getMeta,
  getCachedStats, peekCachedStats, putCachedStats, statsCacheEpochNow,
} from '../adapters/poolDb.js'
import { poolHealth } from './poolObservability.js'

export interface PoolSnapshot {
  stats: any
  health: any
  builtAt: string | null
  cached: boolean
  healthBuiltAt: number
}

const activeTasks = new Set<OwnedWorkerTask<any>>()
let inflight: { task: OwnedWorkerTask<any>, promise: Promise<PoolSnapshot | null>, db: any } | null = null
let warmTimer: ReturnType<typeof setTimeout> | null = null
/** 取消代次：stop/cancel 后旧任务不得在主线程回落同步计算。 */
let cancelEpoch = 0

/** 主线程只保留缓存命中快查；计算必须与当前仍存活的同一个主连接一致。 */
function cachedSnapshot(): PoolSnapshot | null {
  const stats = peekCachedStats<any>('poolStats')
  const health = peekCachedStats<any>('poolHealth')
  if (!stats || !health) return null
  return { stats: stats.data, health: health.data, builtAt: health.data?.builtAt ?? null, cached: true, healthBuiltAt: health.builtAt }
}

/** 异常降级：仅当 worker 不可用且插件仍在运行时回落到同步计算（小库/测试兜底）。 */
function syncSnapshot(dataDir: string): PoolSnapshot | null {
  const db = poolDb()
  if (!db) return null
  // 只允许对小型库走主线程兜底；大库 worker 失败时宁可返回空快照（界面显示—），也不阻塞 Host 控制通道。
  try {
    const path = poolDbStatus().path || ''
    if (!path) return null
    const size = statSync(path).size
    if (size > 16 * 1024 * 1024) return null
  } catch { return null }
  const stats = getCachedStats('poolStats', () => poolStats(db)).data
  const builtAt = getMeta(db, 'built_at')
  const health = getCachedStats('poolHealth', () => poolHealth(db, { bytes: poolDbBytes(dataDir), path: poolDbStatus().path, builtAt })).data
  return { stats, health, builtAt, cached: false, healthBuiltAt: Date.now() }
}

/**
 * 取得一致的统计/健康快照；命中缓存同步返回，否则等待只读 worker。
 * @param signal 本代令牌：已卸载/换根或计算途中失效时不再起新任务/回落同步计算。
 */
export async function getPoolSnapshot(dataDir: string, opts: { signal?: AbortSignal } = {}): Promise<PoolSnapshot | null> {
  const hit = cachedSnapshot()
  if (hit) return hit
  if (opts.signal?.aborted) return null
  if (inflight && inflight.promise && inflight.db === poolDb()) {
    try { return await inflight.promise } catch { return null }
  }
  const db = poolDb()
  if (!db) return null
  const epoch = statsCacheEpochNow()
  const cancelAtStart = cancelEpoch
  const dbPath = poolDbStatus().path || ''
  if (!dbPath) return syncSnapshot(dataDir)
  const task = startOwnedWorker<PoolSnapshot | null>({
    async spawn(owner) {
      if (!owner.active || owner.cancelRequested) return null
      const { Worker } = await import('node:worker_threads')
      if (!owner.active || owner.cancelRequested) return null
      const w: any = new Worker(new URL('./poolSnapshotWorker.js', import.meta.url), { workerData: { dataDir, dbPath } })
      // 兜底：清理超时也不因后台只读线程拖住宿主进程自然退出。
      try { w.unref?.() } catch { /* 旧 Node */ }
      return w
    },
    onMessage(msg, owner) {
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'done') owner.finish({ stats: msg.stats, health: msg.health, builtAt: msg.builtAt ?? null, cached: false, healthBuiltAt: 0 })
      else if (msg.type === 'failed') owner.finish(null)
    },
    onFailure() { return null },
    cancelMessage(reason) { return { type: 'cancel', reason } },
    hardCancel() { return null },
  })
  activeTasks.add(task)
  void task.stopped.then(() => { activeTasks.delete(task) })
  const promise = task.promise.then(async (snap) => {
    if (!snap) return null
    // 代次失效 / 卸载后绝不回填；写入代次已变时重取一次（保持快照与写入一致）。
    // 取消/换根后即使 worker 在终止前已送出结果，也不得回填新缓存。
    if (opts.signal?.aborted || cancelEpoch !== cancelAtStart || poolDb() !== db) return null
    if (statsCacheEpochNow() !== epoch) {
      if (inflight?.task === task) inflight = null
      return await getPoolSnapshot(dataDir, opts)
    }
    putCachedStats('poolStats', snap.stats)
    const written = putCachedStats('poolHealth', snap.health)
    snap.healthBuiltAt = written.builtAt
    return snap
  }).then((snap) => {
    if (snap || opts.signal?.aborted || task.cancelRequested || cancelEpoch !== cancelAtStart) return snap
    // worker 意外失败但不是卸载：小库/受限环境回落同步计算，保证接口可用。
    if (!opts.signal?.aborted && poolDb() === db) return syncSnapshot(dataDir)
    return null
  }).finally(() => { if (inflight?.task === task) inflight = null })
  inflight = { task, promise, db }
  return await promise
}

/** 启动后台预热：大库首次打开统一题库/白盒前就先在 worker 算好，HTTP 冷请求直接命中缓存。 */
export function prewarmPoolSnapshot(dataDir: string, delayMs = 800): void {
  if (warmTimer) return
  const scheduledEpoch = cancelEpoch
  warmTimer = setTimeout(() => {
    warmTimer = null
    // stop 取消过的后台预热不得在清理后才触发新线程；显式请求走 getPoolSnapshot 自带代次守卫。
    if (!poolDb() || cancelEpoch !== scheduledEpoch) return
    void getPoolSnapshot(dataDir).catch(() => {})
  }, Math.max(0, delayMs))
  warmTimer.unref?.()
}

/** 卸载/换根边界：取消后台预热与在途统计线程，预算内等真实退出；超时如实返回 false。 */
export async function stopPoolSnapshotWarm(timeoutMs = 300): Promise<boolean> {
  if (warmTimer) { clearTimeout(warmTimer); warmTimer = null }
  cancelEpoch++
  const tasks = [...activeTasks].filter(t => t.active)
  if (inflight?.task && tasks.includes(inflight.task)) inflight = null
  for (const t of tasks) t.cancel('插件卸载/数据根更新', 160)
  if (!tasks.length) return true
  const all = Promise.all(tasks.map(t => t.stopped)).then(() => true)
  let timer: ReturnType<typeof setTimeout> | null = null
  const bounded = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs))
    timer.unref?.()
  })
  try { return await Promise.race([all, bounded]) }
  finally { if (timer) clearTimeout(timer) }
}
