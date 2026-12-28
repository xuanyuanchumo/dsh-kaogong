/**
 * client/hooks/useAutoRetry.ts — 错误态自动恢复（cycle-36；UI-31 重整计时所有权）。
 *
 * 退避：3s → 6s → 12s → 24s → 30s 封顶，持续失败时逐轮自动重排；成功后停表并清零。
 * 本 hook 只负责计时、立即重试入口和可见的 retries/nextInSec；请求成功与否由调用方
 * 的 active 表达。自动/手动尝试都经 try 调用调用方的 run，再由其状态决定是否继续。
 * 每个 hook 实例自己的计数器和计时句柄：旧轮次、手动重试之前到期的回调或卸载后的
 * 回调都不能触发新轮次，也不能更新已卸载组件。
 * React 纪律（C24-06）：唯一 require('react') 在 ui-kit，本模块经其导出的 React 获取。
 */
import { React } from '../ui-kit.js'

/** 退避序列（毫秒）：3s → 6s → 12s → 24s，之后封顶 30s */
const KG_RETRY_BASE_MS = 3000
const KG_RETRY_MAX_MS = 30000

export interface AutoRetryState {
  /** 当前错误周期内已自动重试次数 */
  retries: number
  /** 距离下次自动重试的秒数（0 = 无排程） */
  nextInSec: number
  /** 手动立即重试：撤销旧排程/倒计时、重置退避计数，若仍处于错误态则重新排 3 秒后 */
  retryNow: () => void
}

/**
 * @param active  当前是否仍需自动恢复（调用方请求成功/失效应先更新它）
 * @param run     重试动作（读取最新引用；通常调用方 load，结果通过 active 反映）
 */
export function useAutoRetry(active: boolean, run: () => void): AutoRetryState {
  const [retries, setRetries] = React.useState(0)
  const [nextInSec, setNextInSec] = React.useState(0)
  // 泛型不可用：ui-kit 的 React 是 any 类型面；这里只存 hook 自己的调度器、最新值。
  const [scheduler] = React.useState(() => {
    const handle: any = {
      active: false, disposed: false, retries: 0, timer: null, ticker: null, epoch: 0,
      run: () => {}, setRetries: (_n: number) => {}, setNextInSec: (_n: number) => {},
    }
    const cancel = () => {
      handle.epoch += 1
      if (handle.timer != null) { try { clearTimeout(handle.timer) } catch { /* 已清 */ } }
      if (handle.ticker != null) { try { clearInterval(handle.ticker) } catch { /* 已清 */ } }
      handle.timer = null; handle.ticker = null
    }
    const invoke = () => {
      // 调用方异常继续由自己的 active/错误态管理，计时器仍可安排下一轮。
      try { handle.run() } catch { /* 同上 */ }
    }
    handle.cancel = cancel
    // 每一轮排程拥有独立代次：过期/手动替换/失活之后，旧 setTimeout/Interval 即使放到队列也不执行。
    handle.arm = () => {
      cancel()
      if (handle.disposed || !handle.active) return
      const delay = Math.min(KG_RETRY_MAX_MS, KG_RETRY_BASE_MS * Math.pow(2, Math.min(4, handle.retries)))
      const epoch = handle.epoch
      const deadline = Date.now() + delay
      handle.setNextInSec(Math.ceil(delay / 1000))
      handle.ticker = setInterval(() => {
        if (handle.epoch !== epoch || handle.disposed || !handle.active) return
        handle.setNextInSec(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
      }, 1000)
      handle.timer = setTimeout(() => {
        if (handle.epoch !== epoch || handle.disposed || !handle.active) return
        cancel()
        handle.retries += 1
        handle.setRetries(handle.retries)
        invoke()
        // run 可能在同步调用中卸载/恢复：由 disposed 与最新 active 拒绝重排；持续失败才排下一轮。
        handle.arm()
      }, delay)
    }
    handle.retryNow = () => {
      cancel()
      if (handle.disposed) return
      handle.retries = 0
      handle.setRetries(0)
      invoke()
      // 手动入口始终可执行；仍在错误态时获得新的 3 秒排程，run 随后改变 active 由 cleanup 兜底。
      handle.arm()
    }
    return handle
  })
  scheduler.run = run
  scheduler.active = !!active
  scheduler.setRetries = setRetries
  scheduler.setNextInSec = setNextInSec

  // active 切换时重启；run 引用或 retries 状态变化不应叠起第二个计时器。
  React.useEffect(() => {
    scheduler.arm()
    return () => { scheduler.cancel() }
  }, [active, scheduler])

  // 挂载/StrictMode 清理重放时同一 scheduler 按新代重新启用；真正卸载关闭。
  React.useEffect(() => {
    scheduler.disposed = false
    if (scheduler.active) scheduler.arm()
    else { scheduler.cancel(); scheduler.retries = 0; setRetries(0); setNextInSec(0) }
    return () => {
      scheduler.disposed = true
      scheduler.cancel()
    }
  }, [scheduler, setRetries, setNextInSec])

  React.useEffect(() => {
    if (!active) {
      // 恢复后清零，下次失败重新从最短退避开始。
      scheduler.retries = 0
      scheduler.setRetries(0)
      scheduler.setNextInSec(0)
    }
  }, [active, scheduler])

  return { retries, nextInSec, retryNow: scheduler.retryNow }
}
