/**
 * 异步重建作业的轮询政策：HTTP 读成功与业务终态分开判定。
 * 服务端会归档 done/canceled/failed；查询已淘汰作业返回 {error}，不是运行中。
 * 定时器只归当前观察者：卸载/新观察者通过 AbortSignal 立刻撤下等待，不更新旧 UI。
 */
export const KG_POOL_REBUILD_POLL_MS = 2000
export const KG_POOL_REBUILD_MAX_MS = 15 * 60 * 1000

export type PoolRebuildObservation =
  | { state: 'done' | 'failed' | 'canceled' | 'timeout' | 'aborted', message: string }

export function poolRebuildTerminal(st: any): PoolRebuildObservation | null {
  if (!st || typeof st !== 'object') return null
  const state = typeof st.state === 'string' ? st.state : ''
  if (state === 'done') return { state: 'done', message: '' }
  if (state === 'failed') return { state: 'failed', message: '重建失败：' + String(st.error || '未知错误') }
  if (state === 'canceled') return { state: 'canceled', message: '重建已取消' + (st.error ? '：' + String(st.error) : '') }
  // 只有查询协议明确返回 error（例如归档窗口过期）才结束观察；瞬时网络错误由上层续试。
  if (st.error) return { state: 'failed', message: '无法获取重建状态：' + String(st.error) }
  return null
}

export async function observePoolRebuild(
  api: (p: string, opts?: { signal?: AbortSignal }) => Promise<any>,
  jobId: string,
  opts: { signal?: AbortSignal, pollMs?: number, maxMs?: number } = {},
): Promise<PoolRebuildObservation> {
  const signal = opts.signal
  const pollMs = Math.max(1, opts.pollMs ?? KG_POOL_REBUILD_POLL_MS)
  const maxMs = Math.max(0, opts.maxMs ?? KG_POOL_REBUILD_MAX_MS)
  const aborted = (): PoolRebuildObservation => ({ state: 'aborted', message: '' })
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    if (signal?.aborted) { resolve(); return }
    let timer: ReturnType<typeof setTimeout> | null = null
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    signal?.addEventListener('abort', finish, { once: true })
    timer = setTimeout(finish, ms)
  })
  try {
    let elapsed = 0
    while (elapsed < maxMs) {
      const step = Math.min(pollMs, maxMs - elapsed)
      await sleep(step)
      elapsed += step
      if (signal?.aborted) return aborted()
      let st: any = null
      try { st = await api('/pool/rebuild/status?jobId=' + encodeURIComponent(jobId), { signal }) } catch { st = null }
      if (signal?.aborted) return aborted()
      const result = poolRebuildTerminal(st)
      if (result) return result
    }
    return signal?.aborted ? aborted() : { state: 'timeout', message: `重建状态在 ${Math.round(maxMs / 60000)} 分钟内未完成，请稍后重查题库状态后再试` }
  } finally {
    // sleep 在到期/中止时自己移除 signal listener；循环无悬挂定时器。
  }
}

/**
 * UI-30 兼容观察入口：共用本文件的取消等待、终态规则与观察预算。
 * 终态失败/取消/归档 error 都带可读 message；传输错误继续有界轮询，仅由调用方 signal 取消。
 */
export async function poolRebuildWatch(
  jobId: string,
  api: (path: string, opts?: { signal?: AbortSignal }) => Promise<any>,
  signal: AbortSignal,
  statusPath: (id: string) => string,
): Promise<{ outcome: 'done' | 'failed' | 'canceled' | 'error' | 'timeout' | 'aborted', message: string, sawStatus: boolean }> {
  let sawStatus = false
  const pollMs = KG_POOL_REBUILD_POLL_MS
  const maxMs = KG_POOL_REBUILD_MAX_MS
  const aborted = (): { outcome: 'aborted', message: string, sawStatus: boolean } => ({ outcome: 'aborted', message: '', sawStatus })
  const sleep = (ms: number) => new Promise<boolean>((resolve) => {
    if (signal.aborted) { resolve(false); return }
    let timer: ReturnType<typeof setTimeout> | null = null
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = () => finish(false)
    signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => finish(true), ms)
  })
  let elapsed = 0
  while (!signal.aborted && elapsed < maxMs) {
    const step = Math.min(pollMs, maxMs - elapsed)
    const waited = await sleep(step)
    elapsed += step
    if (!waited || signal.aborted) return aborted()
    let st: any = null
    try { st = await api(statusPath(jobId), { signal }) } catch { st = null }
    if (signal.aborted) return aborted()
    if (!st || typeof st !== 'object') continue
    const terminal = poolRebuildTerminal(st)
    if (terminal) return { outcome: terminal.state === 'failed' && st.error && st.state !== 'failed' ? 'error' : terminal.state, message: terminal.message, sawStatus: true }
    if (st.state === 'running') sawStatus = true
  }
  return signal.aborted ? aborted() : { outcome: 'timeout', message: `重建状态在 ${Math.round(maxMs / 60000)} 分钟内未完成，请稍后重查题库状态后再试`, sawStatus }
}

/** 每个观察者持有自己的取消句柄和代次；过期收尾不能解锁或关闭当前观察者。 */
export function poolRebuildScope() {
  let controller: AbortController | null = null
  return {
    get active() { return controller !== null },
    begin() {
      if (controller) return null
      controller = new AbortController()
      return controller.signal
    },
    finish(signal: AbortSignal): boolean {
      if (controller?.signal !== signal) return false
      controller = null
      return true
    },
    abort() {
      const ctl = controller
      controller = null
      try { ctl?.abort() } catch { /* 已取消 */ }
    },
  }
}
