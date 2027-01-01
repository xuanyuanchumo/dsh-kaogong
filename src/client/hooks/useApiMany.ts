/**
 * client/hooks/useApiMany.ts — 自定义 hooks（cycle-48 阶段 2 · 取数模式复用抽取）
 *
 * 背景：10 处「cancelled + try/catch + setLoading(false)」取数模式散在 5 个视图，
 * 形态一致但各自手写——useApiMany：多端点并行取数（Promise.all + 条目级 fallbackNull 弱依赖降级）。
 * 取数语义（错误收敛 {error} / cancelled 防御 / 早退在 hooks 后）。
 *
 * ⚠️ React 纪律（C24-06）：全组合唯一 require('react') 在 ui-kit——本模块经
 * `import { React } from '../ui-kit.js'` 获取（combo factory 闭包可见）。
 * 迁移状态：plan-view 主取数已迁 useApiMany（cycle-48）；其余多源视图按语义逐批收敛，
 * 每批迁移走 npm run test:all 全量兜底（pathsKey 内容序列化守 stale/无限重取）。
 */
import { React } from '../ui-kit.js'

/**
 * 单端点取数 hook（cancelled 防御 + error 收敛）。
 *
 * @param fetcher 视图标准接口 api（视图自治取数纪律——api 由宿主注入）
 * @param path    请求路径（含查询串；为 null 时不取数——条件取数场景）
 * @param deps    依赖数组（路径变化/刷新令牌参与依赖——教训「永久 spinner」）
 * @param opt     label（错误消息前缀）/ fallbackNull（请求失败时 data 置 null 而非进 err）
 */

export function useApiMany(fetcher: (p: string, opts?: any) => Promise<any>,
  paths: Array<{ key: string, path: string, fallbackNull?: boolean }>, deps: any[]) {
  const [data, setData] = React.useState(null)
  const [loading, setLoading] = React.useState(paths.some(p => p.path))
  const [err, setErr] = React.useState('')
  /**
   * BL-ERR-03：与 `useApiData` 同款语义——透出第一条错误的可编程元数据。
   *
   * 多源并行时可能有多个端点同时失败，这里只保留**第一条**（首个非空 error）
   * 的元数据：本 hook 的既有语义就是「firstErr 决定页面错误态」，
   * 呈现多条错误会让调用方无从判断该显示哪个。要看全部错误应改用 `useApiData`
   * 逐源取数（这正是「一个 hook 一个语义」的边界）。
   */
  const [errMeta, setErrMeta] = React.useState(null)
  /**
   * BL-UI-18：重试令牌（与 useApiData 同款语义，两处必须一致）。
   * 理由见 useApiData 内注释：KgErr 的 onRetry 按钮存在但 9 个调用点零传参 → 从未渲染。
   */
  const [reloadTick, setReloadTick] = React.useState(0)
  const reload = React.useCallback(() => { setReloadTick((n: number) => n + 1) }, [])
  /**
   * cycle-54 修复（状态管理基建正确性）：原 effect 依赖仅 [deps]，paths 内容变化时
   * 不重取——调用方内联构造 paths（每次渲染新数组）时若 path 含动态参数（wsKey/刷新令牌/
   * 筛选条件），会得到 stale data（「永久 spinner」家族：依赖未覆盖全部取数输入）。
   * 对 paths 做**纯内容序列化**（只读 key/path/fallbackNull，忽略函数/引用差异）作为稳定依赖，
   * 既覆盖内容变化，又不会因内联新数组每次渲染触发无限重取（引用比较的陷阱）。
   */
  const pathsKey = JSON.stringify((paths || []).map(p => [p && p.key, p && p.path, !!(p && p.fallbackNull)]))
  React.useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErrMeta(null)
    ;(async () => {
      try {
        const results = await Promise.all(paths.map(p =>
          fetcher(p.path).catch(() => null)))
        if (cancelled) return
        const next: Record<string, any> = {}
        let firstErr = ''
        let firstMeta: any = null
        paths.forEach((p, i) => {
          const d = results[i]
          if (d && d.error) {
            // 弱依赖（fallbackNull）的结构化业务错误只令该卡片为空，不提升成整页失败；
            // 否则单个未就绪辅助端点会吞掉可用主数据（HTTP200 业务错误比断网更致命）。
            if (p.fallbackNull) {
              next[p.key] = null
              return
            }
            if (!firstErr) {
              firstErr = String(d.error)
              // 与 useApiData 同判据：只有服务端真的给了字段才记录，不臆造 retryable
              firstMeta = (d.code || d.retryable !== undefined || d.hint)
                ? { code: d.code || '', retryable: d.retryable, hint: d.hint || '' }
                : null
            }
            return
          }
          if (!d && !p.fallbackNull) { if (!firstErr) firstErr = p.key + ' 请求失败'; return }
          next[p.key] = d
        })
        setData(next)
        setErr(firstErr)
        setErrMeta(firstMeta)
      } catch (e: any) {
        if (!cancelled) { setErr(String((e && e.message) || e)); setErrMeta(null) }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [...deps, pathsKey, reloadTick])
  return { data, loading, err, errMeta, reload }
}
