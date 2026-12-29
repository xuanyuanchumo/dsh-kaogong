/**
 * client/hooks/useAutoRetry.ts — 错误态自动恢复（cycle-36）
 *
 * ── 问题（三个视图同族缺陷）──
 *  `repos-view` / `huasheng13-view`（×2）/ `graph-view` 的错误态文案都写着
 *  「（服务可用时自动恢复）」，但代码里**没有任何轮询或重试机制**。
 *  用户的真实体验：插件服务重启、端口切换、数据层按需入库期间，页面永远停在错误态，
 *  只能切走再切回（或刷新整个 GUI）——文案承诺的东西从未发生。
 *  这是「虚假承诺」类缺陷，与 BL-UI-06（dataGate 承诺「本页会自动刷新」但只取一次）同族。
 *
 * ── 修法 ──
 *  抽一个 hook 统一实现「指数退避自动重试」，让所有声明自动恢复的视图共用同一份语义：
 *    · 退避：3s → 6s → 12s → 24s → 30s（封顶），避免服务长时间不可用时打满事件循环；
 *    · active=false 只暂停（可能在请求中）；调用方确认成功必须 reset() 清零，
 *      持续失败时每次尝试落地后再排下一档，不在加载间隙重置次数；
 *    · 卸载清理（R7：定时器必须挂在本代 cleanup 上，绝不放模块级）；
 *    · 同时透出 `retries`（已重试次数）与 `nextInSec`（倒计时），让「自动恢复」**可见**。
 *
 * ── 纪律 ──
 *  任何「会自动恢复/自动刷新」的用户承诺，必须同时满足三件事：
 *    ① 有真实的自动重试实现；② 状态可见（次数/倒计时）；③ 有手动「立即重试」入口。
 *  只有文案没有实现 = 给用户画饼（教训㉑ 呈现层同源的推论）。
 *
 * ── 为什么不复用 useApiData ──
 *  useApiData 负责「取数 + 状态」，「失败后按退避再取」是正交策略；
 *  且本 hook 需要被「非 useApiData」的取数点（repos 的 load 回调）复用，
 *  故独立成 hook，由调用方在 error 变化时驱动。
 *
 * ⚠️ React 纪律（C24-06）：全组合唯一 require('react') 在 ui-kit——本模块经
 * `import { React } from '../ui-kit.js'` 获取（combo factory 闭包可见）。
 */
import { React } from '../ui-kit.js'

/** 退避序列（毫秒）：3s → 6s → 12s → 24s，之后封顶 30s */
const KG_RETRY_BASE_MS = 3000
const KG_RETRY_MAX_MS = 30000

export interface AutoRetryState {
  /** 已自动重试次数 */
  retries: number
  /** 距离下次重试的秒数（0 = 无排程） */
  nextInSec: number
  /** 手动立即重试（暂停态也可执行但不排程；active=true 时本次落地后仍失败则从最短退避续排） */
  retryNow: () => void
  /** 明确确认业务已恢复后清零失败计数；加载中的瞬时 active=false 只暂停、不清零。 */
  reset: () => void
}

/**
 * @param active  是否处于「需要恢复」的错误态（true 才开始排程）
 * @param run     重试动作（通常是原 load 函数；必须稳定引用，否则会反复重排）
 *                返回 Promise 时以落地为一次尝试完成，不并发叠加下一次自动重试
 * @returns 可见状态 + 手动入口 + 确认成功 reset
 */
export function useAutoRetry(active: boolean, run: () => void | Promise<unknown>): AutoRetryState {
  const [retries, setRetries] = React.useState(0)
  const [nextInSec, setNextInSec] = React.useState(0)
  // 本代定时器与目标时刻一律 ref 持有，卸载即清（R7 纪律）。
  // ⚠️ 泛型不可用：ui-kit 导出的 React 是 any 类型面（与 repos-view 的 pollRef 同因）
  const timerRef = React.useRef(null)
  const tickRef = React.useRef(null)
  const runRef = React.useRef(run)
  runRef.current = run
  const retriesRef = React.useRef(0)
  const activeRef = React.useRef(active)
  activeRef.current = active
  const attemptRef = React.useRef(0)
  // UI kit 的 React 类型为 any；通过 any 变量调用，避免 TS 对未类型化 useRef 的泛型报错。
  const engineRef: any = React.useRef({ invokeNow() {}, reset() {} })
  // 同一次挂载共享一份退避计数与调度入口；effect 只负责本代计时句柄，
  // active 变动只暂停/恢复，不叠起第二个计时器。

  React.useEffect(() => {
    let disposed = false
    const clearTimers = () => {
      try { if (timerRef.current) clearTimeout(timerRef.current) } catch { /* 已清 */ }
      try { if (tickRef.current) clearInterval(tickRef.current) } catch { /* 已清 */ }
      timerRef.current = null
      tickRef.current = null
    }
    const delayFor = (count: number) => Math.min(KG_RETRY_MAX_MS, KG_RETRY_BASE_MS * Math.pow(2, Math.min(4, Math.max(0, count))))
    const publishNext = (deadline: number) => {
      if (!disposed) setNextInSec(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
    }
    const finish = (token: number) => {
      if (disposed || token !== attemptRef.current || !activeRef.current) return
      // 每次尝试完成后才排下一次；Promise 未落地时不叠加并发重试。
      arm(delayFor(retriesRef.current))
    }
    const invokeNow = () => {
      // 手动重试在暂停态也可执行；但暂停态不自动续排，只有 active=true 且本次落地后才排下一档。
      if (disposed) return
      clearTimers()
      const token = ++attemptRef.current
      retriesRef.current = 0
      setRetries(0)
      setNextInSec(0)
      let result: any
      try { result = runRef.current() } catch { finish(token); return }
      if (result && typeof result.then === 'function') Promise.resolve(result).then(() => finish(token), () => finish(token))
      else finish(token)
    }
    const reset = () => {
      if (disposed) return
      clearTimers()
      ++attemptRef.current
      retriesRef.current = 0
      setRetries(0)
      setNextInSec(0)
    }
    function arm(delay: number) {
      if (disposed || !activeRef.current) return
      clearTimers()
      const token = ++attemptRef.current
      const deadline = Date.now() + delay
      publishNext(deadline)
      // 倒计时每秒刷新；每个定时器/interval 归本 effect，active=false 即暂停，卸载即清。
      tickRef.current = setInterval(() => publishNext(deadline), 1000)
      timerRef.current = setTimeout(() => {
        if (disposed || token !== attemptRef.current || !activeRef.current) return
        clearTimers()
        retriesRef.current += 1
        setRetries(retriesRef.current)
        setNextInSec(0)
        let result: any
        try { result = runRef.current() } catch { finish(token); return }
        if (result && typeof result.then === 'function') Promise.resolve(result).then(() => finish(token), () => finish(token))
        else finish(token)
      }, delay)
    }
    engineRef.current = { invokeNow, reset }
    clearTimers()
    ++attemptRef.current
    setNextInSec(0)
    // inactive 只表示暂停（可能在做下一次请求）；不把已有退避进度抹成 0。
    if (activeRef.current) arm(delayFor(retriesRef.current))
    return () => {
      disposed = true
      ++attemptRef.current
      clearTimers()
      engineRef.current = { invokeNow() {}, reset() {} }
    }
  }, [active])

  const retryNow = React.useCallback(() => {
    engineRef.current.invokeNow()
  }, [])
  const reset = React.useCallback(() => { engineRef.current.reset() }, [])

  return { retries, nextInSec, retryNow, reset }
}
