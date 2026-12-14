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
 *    · 成功即停表（`active` 变 false 时清定时器）；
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
  /** 手动立即重试（同时重置退避计数） */
  retryNow: () => void
}

/**
 * @param active  是否处于「需要恢复」的错误态（true 才开始排程）
 * @param run     重试动作（通常是原 load 函数；必须稳定引用，否则会反复重排）
 * @returns 可见状态 + 手动入口
 */
export function useAutoRetry(active: boolean, run: () => void): AutoRetryState {
  const [retries, setRetries] = React.useState(0)
  const [nextInSec, setNextInSec] = React.useState(0)
  // 本代定时器与目标时刻一律 ref 持有，卸载即清（R7 纪律）。
  // ⚠️ 泛型不可用：ui-kit 导出的 React 是 any 类型面（与 repos-view 的 pollRef 同因）
  const timerRef = React.useRef(null)
  const tickRef = React.useRef(null)
  const runRef = React.useRef(run)
  runRef.current = run
  const retriesRef = React.useRef(0)

  React.useEffect(() => {
    const clearAll = () => {
      try { if (timerRef.current) clearTimeout(timerRef.current) } catch { /* 已清 */ }
      try { if (tickRef.current) clearInterval(tickRef.current) } catch { /* 已清 */ }
      timerRef.current = null
      tickRef.current = null
    }
    clearAll()
    if (!active) {
      // 恢复后归零，下次再出错从最短退避重新开始
      if (retriesRef.current !== 0) { retriesRef.current = 0; setRetries(0) }
      setNextInSec(0)
      return clearAll
    }
    const delay = Math.min(KG_RETRY_MAX_MS, KG_RETRY_BASE_MS * Math.pow(2, Math.min(4, retriesRef.current)))
    const deadline = Date.now() + delay
    setNextInSec(Math.ceil(delay / 1000))
    // 倒计时每秒刷新（可见性），到期由 timer 真正触发
    tickRef.current = setInterval(() => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      setNextInSec(left)
    }, 1000)
    timerRef.current = setTimeout(() => {
      if (timerRef.current) { try { clearTimeout(timerRef.current) } catch { /* 已触发 */ } ; timerRef.current = null }
      if (tickRef.current) { try { clearInterval(tickRef.current) } catch { /* 已触发 */ } ; tickRef.current = null }
      retriesRef.current += 1
      setRetries(retriesRef.current)
      try { runRef.current() } catch { /* 重试本身失败由调用方 error 状态收敛 */ }
    }, delay)
    return clearAll
  }, [active])

  const retryNow = React.useCallback(() => {
    retriesRef.current = 0
    setRetries(0)
    try { runRef.current() } catch { /* 同上 */ }
  }, [])

  return { retries, nextInSec, retryNow }
}
