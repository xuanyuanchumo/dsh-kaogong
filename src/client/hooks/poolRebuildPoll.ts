/**
 * 异步重建作业的轮询政策：HTTP 读成功与业务终态分开判定。
 * 服务端会归档 done/failed；查询已淘汰作业返回 {error}，不是运行中。
 * 定时器只归当前观察者：卸载/新观察者通过 AbortSignal 立刻撤下等待，不更新旧 UI。
 */
export const KG_POOL_REBUILD_POLL_MS = 2000
export const KG_POOL_REBUILD_MAX_MS = 15 * 60 * 1000

export function poolRebuildTerminal(st: any): { state: 'done' | 'failed'; message: string } | null {
  if (!st || typeof st !== 'object') return null
  const state = typeof st.state === 'string' ? st.state : ''
  if (state === 'done') return { state: 'done', message: '' }
  if (state === 'failed') return { state: 'failed', message: '重建失败：' + String(st.error || '未知错误') }
  return null
}

/**
 * 轮询到业务终态、错误信封或本地观察上限之一；传输错误留待下一次，不当作终态。
 * 有效业务响应（含直接读到 done/failed）标记 sawStatus 供调用方刷新主状态；卸载/取消时退出。
 * 本函数仅发取消信号与查状态，不直接操作 React；调用方负责按代次消费结果。
 */
export async function poolRebuildWatch(
  jobId: string,
  api: (path: string, opts?: any) => Promise<any>,
  signal: AbortSignal,
  statusPath: (id: string) => string,
): Promise<{ outcome: 'done' | 'failed' | 'error' | 'timeout' | 'aborted'; message: string; sawStatus: boolean }> {
  let sawStatus = false
  const endedAt = Date.now() + KG_POOL_REBUILD_MAX_MS
  while (!signal.aborted) {
    const remaining = endedAt - Date.now()
    if (remaining <= 0) return { outcome: 'timeout', message: '重建超过 15 分钟：尚未确认完成，请稍后查看作业状态或重试', sawStatus }
    if (!await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(true) }, Math.min(KG_POOL_REBUILD_POLL_MS, remaining))
      const onAbort = () => { clearTimeout(timer); resolve(false) }
      signal.addEventListener('abort', onAbort, { once: true })
    })) break
    if (signal.aborted) break
    // api 的 AbortSignal 与取消/超时复用同一个观察者 signal；忽略取消的底层实现仍由代次守卫兜底。
    let st: any = null
    try { st = await api(statusPath(jobId), { signal }) } catch { st = null } // 单次传输失败留待下一轮，不当作作业失败
    if (signal.aborted) break
    if (!st || typeof st !== 'object') continue // 非终态形状/传输层 null，下次仍可查询
    const terminal = poolRebuildTerminal(st)
    if (terminal) return { ...terminal, outcome: terminal.state, sawStatus: true }
    if (st.error) return { outcome: 'error', message: String(st.error), sawStatus }
    // 只有合法运行态才从本次读成功起算观察窗口；不把瞬时网络错误/未知形状当完成。
    if (st.state === 'running') sawStatus = true
  }
  return { outcome: 'aborted', message: '', sawStatus }
}

/** 观察者拥有取消句柄；终态完成或超时上限后关表，旧传输迟到不占新观察者。 */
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
    abort() { const ctl = controller; controller = null; try { ctl?.abort() } catch { /* 已取消 */ } },
  }
}
