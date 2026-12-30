/**
 * server/httpScope.ts — 一次 HTTP 通道（路由或独立端口）的在途请求与有界收尾。
 *
 * 与业务域解耦：只记账本代响应完成/断连和异步处理 Promise，不读取任何题库数据。
 * 关闭分为「停止接纳 → 等待在途自然收敛 → 截止强制断开」，不可用无限 timer 轮询。
 */

export interface HttpScope {
  /** 路由正在卸载：新请求直接 503。 */
  retiring: boolean
  /** 记账一次在途处理，结束时自动移除；用于等待请求体读取与处理器 Promise。 */
  track<T>(work: Promise<T>): Promise<T>
  /** 记账一个响应，finish/close 任一发生即移除。 */
  hold(res: any): void
  /** 有界等待在途响应与处理收敛。 */
  drain(timeoutMs: number): Promise<boolean>
  /** 仅在超过宽限期后断开剩余响应；正常排空时是空操作。 */
  destroyRemaining(): void
}

export function createHttpScope(): HttpScope {
  const works = new Set<Promise<unknown>>()
  const responses = new Set<any>()
  const idleWaiters = new Set<() => void>()
  const scope: HttpScope = {
    retiring: false,
    track(work) {
      works.add(work)
      const cleanup = () => {
        works.delete(work)
        if (!works.size && !responses.size) for (const notify of [...idleWaiters]) notify()
      }
      work.then(cleanup, cleanup)
      return work
    },
    hold(res) {
      if (!res || typeof res.once !== 'function') return
      if (responses.has(res)) return
      responses.add(res)
      let released = false
      const release = () => {
        if (released) return
        released = true
        responses.delete(res)
        if (!works.size && !responses.size) for (const notify of [...idleWaiters]) notify()
      }
      res.once('finish', release)
      res.once('close', release)
      res.once('error', release)
    },
    drain(timeoutMs) {
      if (!works.size && !responses.size) return Promise.resolve(true)
      return new Promise((resolve) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | null = null
        const finish = (ok: boolean) => {
          if (settled) return
          settled = true
          idleWaiters.delete(check)
          if (timer) clearTimeout(timer)
          resolve(ok)
        }
        const check = () => { if (!works.size && !responses.size) finish(true) }
        idleWaiters.add(check)
        timer = setTimeout(() => finish(!works.size && !responses.size), Math.max(0, timeoutMs))
      })
    },
    destroyRemaining() {
      for (const res of [...responses]) {
        try { if (typeof res.destroy === 'function') res.destroy(); else if (typeof res.end === 'function') res.end() } catch { /* 已断开 */ }
      }
    },
  }
  return scope
}

/** 独立端口的有界关闭：先拒绝新连接、释放空闲 keep-alive，在途超时后才强制断开。 */
export async function closeNodeServer(server: any, scope: HttpScope, timeoutMs: number): Promise<{ closed: boolean, timedOut: boolean }> {
  if (!server) return { closed: true, timedOut: false }
  scope.retiring = true
  let closeEvent = false
  try { server.once?.('close', () => { closeEvent = true }) } catch { /* 替身 */ }
  const closeTask = new Promise<void>((resolve) => {
    let done = false
    const finish = () => { if (!done) { done = true; resolve() } }
    try {
      if (typeof server.close === 'function') server.close(finish)
      else finish()
    } catch { finish() }
    try { server.closeIdleConnections?.() } catch { /* 旧 Node */ }
  })
  // 先等应用工作自然排空（宽限期），再处理已无处理器归属的传输连接。
  const deadline = Date.now() + Math.max(0, timeoutMs)
  const appQuiet = scope.drain(Math.max(0, deadline - Date.now()))
  let quiet = false
  const closeDuringGrace = closeTask
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    // 只看应用 work 是否排空；socket close 不能掩掉挂在 scope 上的未完成工作。
    quiet = await Promise.race([appQuiet, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())) })])
  } finally { if (timer) clearTimeout(timer) }
  // 到达截止线尚未完成业务 work，即使 socket close 在追加快掉，也不把该轮报为预算内成功。
  const deadlineReached = !quiet
  if (quiet && !closeEvent) {
    // 客户端未消费的响应体可让 keep-alive socket 在服务端显示繁忙；处理器与响应均已完成时，
    // 关闭这些残留传输句柄不等同于中断业务计算，也不该拖住宿主退出。
    try { server.closeIdleConnections?.() } catch { /* 旧 Node */ }
    let flush: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([closeDuringGrace, new Promise<void>((resolve) => { flush = setTimeout(resolve, 30) })])
    } finally { if (flush) clearTimeout(flush) }
    if (!closeEvent) { try { server.closeAllConnections?.() } catch { /* 旧 Node */ }; scope.destroyRemaining() }
  }
  let timedOut = false
  try {
    await Promise.race([closeDuringGrace, new Promise<void>((resolve) => { timer = setTimeout(resolve, 80) })])
  } finally { if (timer) clearTimeout(timer) }
  if (!closeEvent) {
    timedOut = true
    scope.destroyRemaining()
    try { server.closeAllConnections?.() } catch { /* 旧 Node */ }
    // 强制断开后只留极短的 close 回调收敛窗口；不让评分/析构悬空。
    let grace: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([closeTask, new Promise<void>((resolve) => { grace = setTimeout(resolve, 80) })])
    } finally { if (grace) clearTimeout(grace) }
  }
  if (!closeEvent && typeof server.closeAllConnections === 'function') {
    try { server.closeAllConnections() } catch { /* 已释放 */ }
  }
  return { closed: closeEvent, timedOut: timedOut || deadlineReached }
}

/** 二次卸载必须仍能等到第一轮已发出的强制断开落地；不能因为 retiring=true 就直接报“已关闭”。 */
export async function confirmQuiet(server: any, scope: HttpScope, timeoutMs: number): Promise<boolean> {
  const before = await scope.drain(timeoutMs)
  if (before) return true
  scope.destroyRemaining()
  try { server?.closeAllConnections?.() } catch { /* 替身 */ }
  return await scope.drain(Math.min(timeoutMs, 150))
}
