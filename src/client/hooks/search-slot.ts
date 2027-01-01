/**
 * client/hooks/search-slot.ts — 检索请求槽（AUDIT-08）。
 *
 * 每次 begin() 递增代次并 abort 上一请求；响应只有在 live() 时才允许落 state。
 * 卸载时 cleanup 取消在途请求并令旧闭包永远失效，避免旧源/旧词覆盖当前结果。
 */
import { React } from '../ui-kit.js'
import type { MutableRefObject } from 'react'

export function useKgSearchSlot() {
  const genRef: MutableRefObject<number> = (React as any).useRef(0) as any
  const ctrlRef: MutableRefObject<any> = (React as any).useRef(null) as any
  React.useEffect(() => () => {
    genRef.current++
    try { ctrlRef.current?.abort?.() } catch { /* 已结束 */ }
    ctrlRef.current = null
  }, [])
  const cancel = React.useCallback(() => {
    genRef.current++
    const running = ctrlRef.current
    ctrlRef.current = null
    try { running?.abort?.() } catch { /* 已结束 */ }
  }, [])
  const begin = React.useCallback(() => {
    cancel()
    const gen = genRef.current
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    ctrlRef.current = ctrl
    return {
      gen,
      signal: ctrl ? ctrl.signal : undefined,
      live: () => gen === genRef.current && !(ctrl && ctrl.signal.aborted),
      done: () => { if (ctrlRef.current === ctrl) ctrlRef.current = null },
    }
  }, [cancel])
  return React.useMemo(() => ({ begin, cancel }), [begin, cancel])
}
