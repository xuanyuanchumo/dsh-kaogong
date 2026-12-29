/**
 * server/ownedWorker.ts — 一次性 Worker 的归属与真实回收证据。
 *
 * 结果可以先于线程退出交付（例如 worker 已原子提交并报告 done），但 `stopped`
 * 只在收到真实 exit 或 terminate 的完成结果后兑现。等待方自行设截止线，绝不把
 * 定时器到期当成“已退出”；启动取消后迟到的工厂也不得再创建线程。
 */

export interface TerminableWorker {
  readonly threadId?: number
  on(event: 'message' | 'error' | 'exit', listener: (...args: any[]) => void): unknown
  once(event: 'exit', listener: (...args: any[]) => void): unknown
  postMessage?(value: any): void
  terminate(): Promise<number | undefined>
  removeAllListeners?(): unknown
}

export interface OwnedWorkerTask<T> {
  readonly promise: Promise<T>
  /** 只在真实 exit（或无任何线程被创建）时完成；不要再加“到期算成功”。 */
  readonly stopped: Promise<void>
  readonly active: boolean
  readonly cancelRequested: boolean
  readonly delivered: boolean
  /** 交付首个真实结果：幂等；正常成果不被随后到来的 terminate 信号改写。 */
  finish(result: T): void
  cancel(reason?: string, graceMs?: number): void
}

export interface OwnedWorkerOptions<T> {
  /** 工厂在 await 后若 task.active 已为 false，应返回 null、不要构造线程。 */
  spawn(task: OwnedWorkerTask<T>): Promise<TerminableWorker | null>
  onMessage(message: any, task: OwnedWorkerTask<T>): void
  onFailure(reason: string): T
  cancelMessage(reason: string): any
  hardCancel(reason: string): T
  /** 正常交付或取消宽限到期后仍无退出确认；系统回收只关本任务自有句柄,不伪报已知提交/回滚。 */
  graceReclaimMs?: number
  reclaim?(worker: TerminableWorker): Promise<void>
}

export function startOwnedWorker<T>(opts: OwnedWorkerOptions<T>): OwnedWorkerTask<T> {
  let outcomeSet = false
  let cancelFlag = false
  let cancelReason = '任务已取消'
  let whyCanceled = false
  let stoppedFlag = false
  let worker: TerminableWorker | null = null
  let grace: ReturnType<typeof setTimeout> | null = null
  let reclaimTimer: ReturnType<typeof setTimeout> | null = null
  let resolveOutcome: (result: T) => void = () => {}
  let resolveStopped: () => void = () => {}
  const promise = new Promise<T>((resolve) => { resolveOutcome = resolve })
  const stopped = new Promise<void>((resolve) => { resolveStopped = resolve })

  const clearGrace = () => { if (grace) { clearTimeout(grace); grace = null } }
  const clearReclaim = () => { if (reclaimTimer) { clearTimeout(reclaimTimer); reclaimTimer = null } }
  const markStopped = () => {
    if (stoppedFlag) return
    stoppedFlag = true
    clearGrace()
    clearReclaim()
    const held = worker
    worker = null
    try { held?.removeAllListeners?.() } catch { /* 已回收 */ }
    resolveStopped()
  }
  const requestTerminate = () => {
    const held = worker
    if (!held || stoppedFlag) { if (!held) markStopped(); return }
    try {
      Promise.resolve(held.terminate()).then(markStopped, () => { /* 仍等真实 exit；等待方会如实报超时 */ })
    } catch { /* 同上：不把请求失败伪装成线程已退出 */ }
  }
  const armReclaim = () => {
    const held = worker
    const ms = opts.graceReclaimMs ?? 0
    const reclaimOwned = opts.reclaim
    // 计时从“真实结果交付/宽限请求终止之后”开始，不能从任务启动时起算误杀正常长任务。
    if (!held || !reclaimOwned || ms <= 0 || reclaimTimer || stoppedFlag) return
    reclaimTimer = setTimeout(() => {
      reclaimTimer = null
      if (task.active && held.threadId != null) void reclaimOwned(held).catch(() => {})
    }, ms)
    reclaimTimer.unref?.()
  }
  const task: OwnedWorkerTask<T> = {
    promise, stopped,
    get active() { return !stoppedFlag },
    get cancelRequested() { return cancelFlag },
    get delivered() { return outcomeSet },
    finish(result) {
      if (outcomeSet) return
      outcomeSet = true
      clearGrace()
      resolveOutcome(result)
      // 结果已交付，但句柄仍由 stopped 负责；正常提交不被清理过程改写。
      requestTerminate()
      armReclaim()
    },
    cancel(reason = '任务已取消', graceMs = 1500) {
      if (cancelFlag || outcomeSet) return
      cancelFlag = true
      cancelReason = reason
      whyCanceled = true
      if (!worker) {
        // spawn 尚未完成：立即关闭结果入口，迟到工厂用 active=false 拒绝建线程。
        task.finish(opts.hardCancel(reason))
        return
      }
      try { worker.postMessage?.(opts.cancelMessage(reason)) } catch { /* 线程退出中 */ }
      grace = setTimeout(() => {
        if (!outcomeSet) task.finish(opts.hardCancel(reason))
      }, Math.max(20, graceMs))
      grace.unref?.()
    },
  }

  ;(async () => {
    try {
      const w = await opts.spawn(task)
      if (!w) {
        // 工厂约定此时不建线程；即使外部给了句柄它也未被接管，不伪称为本任务释放。
        markStopped()
        if (!outcomeSet) task.finish(opts.onFailure(whyCanceled ? cancelReason : 'worker 工厂未返回句柄'))
        return
      }
      if (!task.active || outcomeSet) {
        // 句柄已构造但启动窗口内取消：必须回收，不能把它留作无人接管的线程。
        try { await w.terminate() } catch { /* 等待方仍不把失败当真实 exit */ }
        markStopped()
        return
      }
      worker = w
      w.on('message', (message: any) => opts.onMessage(message, task))
      w.on('error', (error: any) => task.finish(opts.onFailure('worker 异常: ' + String(error?.message || error))))
      w.once('exit', (code: number, signal?: string) => {
        markStopped()
        if (!outcomeSet) {
          const tail = task.cancelRequested ? cancelReason + ': ' : ''
          task.finish(opts.onFailure(tail + 'worker 未返回结果即退出（code=' + String(code) + (signal ? ', signal=' + signal : '') + '）'))
        }
      })
    } catch (error: any) {
      markStopped()
      task.finish(opts.onFailure((whyCanceled ? cancelReason + ': ' : '') + '无法启动 worker: ' + String(error?.message || error)))
    }
  })()
  return task
}
