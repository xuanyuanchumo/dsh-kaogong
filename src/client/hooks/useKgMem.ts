/**
 * client/hooks/useKgMem.ts — 记忆钩子（从 study-view.tsx 原样外提，语义零变化）
 *
 * GET /api/memory 载入指定 kind + save() 静默 POST 回写；字段全可选降级。
 * hook 数恒定：useState×2 + useEffect×1 + useCallback×1（R9 纪律）。
 */
import { React } from '../ui-kit.js'
import type { ViewApi } from '../ui-kit.js'

/** 记忆钩子：GET /api/memory 载入指定 kind + save() 静默 POST 回写。
 *  字段全部可选降级：端点未就绪/网络失败一律 loaded=true + data=null（不阻塞视图）；
 *  save 永不抛错（学习路径不因记忆失败中断）。hook 数恒定：useState×2 + useEffect×1 + useCallback×1。 */
export function useKgMem(api: ViewApi, kind: string) {
  const [data, setData] = React.useState(null)
  const [loaded, setLoaded] = React.useState(false)
  React.useEffect(() => {
    let dead = false
    setLoaded(false)
    try {
      Promise.resolve(api('/memory')).then((d: any) => {
        if (dead) return
        const m = d && d.memory && d.memory[kind]
        setData(m && typeof m === 'object' ? m : null)
        setLoaded(true)
      }).catch(() => { if (!dead) setLoaded(true) })
    } catch { if (!dead) setLoaded(true) }
    return () => { dead = true }
  }, [api, kind])
  const save = React.useCallback((patch: any) => {
    try {
      Promise.resolve(api('/memory', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, data: patch }),
      })).catch(() => {})
    } catch { /* 记忆失败静默 */ }
  }, [api, kind])
  return { data, loaded, save }
}
