/**
 * client/hooks/useApiData.ts — 自定义 hooks（cycle-48 阶段 2 · 取数模式复用抽取）
 *
 * 背景：10 处「cancelled + try/catch + setLoading(false)」取数模式散在 5 个视图，
 * 形态一致但各自手写——useApiData：单端点取数（cancelled 防御 + {error} 收敛）。
 * 取数语义（错误收敛 {error} / cancelled 防御 / 早退在 hooks 后）。
 *
 * ⚠️ React 纪律（C24-06）：全组合唯一 require('react') 在 ui-kit——本模块经
 * `import { React } from '../ui-kit.js'` 获取（combo factory 闭包可见）。
 * 迁移状态：原 10 处手写 cancelled **全部收敛**（NativeWrongbookView、TopicMethodView ×2、
 * NativeMethodView 主取数、NativePapersView 列表+换卷、NativeDashboardView 5 源、NativeGraphView 双源、
 * NativeObsView 13 源、NativePracticeView 一次性深链；多源迁 useApiMany、单源迁 useApiData）；
 * 另迁 2 处非 cancelled 条件取数（papers kadians/papers-by-kadian）。views/ 仅存 2 处合法 single-guard
 * （obs 轮询、plan 深链），不计入债务。副作用型迁移要点：papers 换卷拆纯 effect[openId]+loading 守卫，
 * study 一次性 ref 门控 path+数据应用 effect。
 * 每批迁移走 npm run test:all 全量兜底。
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

export function useApiData(fetcher: (p: string, opts?: any) => Promise<any>, path: string | null, deps: any[],
  opt?: { label?: string, fallbackNull?: boolean, fallback?: any, transform?: (d: any) => any }) {
  const [data, setData] = React.useState(null)
  const [loading, setLoading] = React.useState(!!path)
  const [err, setErr] = React.useState('')
  /**
   * ── BL-ERR-03：把错误码一并透出，让界面能按「可重试 / 不可重试」分流 ──
   *
   * 收敛前 hook 只回 `err`（字符串），视图层拿到的是纯文本——
   * 于是所有错误只能渲染成同一个样子（一条红字 +（可选）重试）。
   * 但服务端从 cycle-76 起就已透出 `code` / `retryable` / `hint` 三个可编程字段，
   * 只是**取数层把它们丢掉了**（`setErr(String(d.error))` 后其余字段消失）。
   *
   * 这是「生产端加了字段、中间层静默丢弃」的又一例（BL-UI-16 同族）：
   * 服务端做对了，视图层愿意消费，但中间的 hook 把信息吃了。
   * 正解 = hook 原样透出 `{code, retryable, hint}`，视图按需取用；
   * **不传就不变**（旧调用点读 `err` 的行为逐字不变）。
   */
  const [errMeta, setErrMeta] = React.useState(null)
  /**
   * BL-UI-18：**重试令牌**。
   *
   * 收敛前本 hook 只暴露 {data, loading, err}，没有「重新取数」的入口——
   * 于是所有错误态都只能渲染 `<KgErr msg=… />`（无 onRetry），用户唯一出路是
   * 切走再切回或刷新整个 GUI。而 `KgErr` 本身早就实现了 `onRetry` 按钮
   * （`KgState.tsx`），**9 个调用点传参次数为 0** —— 按钮从未被渲染过。
   * 这是「生产了能力但没人接线」的第六例（前五例见 BL-UI-16）。
   *
   * 加一个自增令牌参与 effect 依赖即可：`reload()` → 依赖变化 → effect 重跑。
   * 这与「永久 spinner」教训要求的「显式刷新令牌参与依赖」是同一条纪律。
   */
  const [reloadTick, setReloadTick] = React.useState(0)
  const reload = React.useCallback(() => { setReloadTick((n: number) => n + 1) }, [])
  React.useEffect(() => {
    if (!path) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    setErr('')
    /**
     * 每次取数开始都要清空上一次的错误元数据。
     *
     * 为什么不能只在「失败时覆写」：成功路径也必须清——否则用户看到的是
     * 「数据已经加载出来了，旁边还挂着上一轮的错误码」，自相矛盾。
     * 这与「消息 → 状态」类代码的通用纪律一致：状态的设置点必须覆盖**所有**分支，
     * 而不是只覆盖「会让它非空」的那一支。
     */
    setErrMeta(null)
    ;(async () => {
      /**
       * 债务清理：新增两个**向后兼容**的可选项，让「成功路径有派生 / 失败路径有降级值」
       * 的手写 effect 可行为等价迁移（否则 fallbackNull 只能置 null，会改变空态语义）：
       *  - transform：对成功响应做派生（如 `d.topics` / 过滤切片），等价于旧 .then 内的处理；
       *  - fallback：异常（含 `{error}` 响应）时写入的降级值（如 `[]`），等价于旧 .catch。
       * 不传这两个选项时语义与旧版逐字一致（plan-view / NativeWrongbookView 已验证）。
       */
      const hasFallback = !!(opt && Object.prototype.hasOwnProperty.call(opt, 'fallback'))
      const useFallback = () => { setData(hasFallback ? opt!.fallback : null); setErr('') }
      try {
        const d = await fetcher(path)
        if (cancelled) return
        if (d && d.error) {
          // 未指定 fallback 时保持旧语义（err 收敛、data=null）；指定 fallback 时走降级值（旧手写 .catch 形态）
          if (hasFallback) useFallback()
          else {
            setErr(String(d.error))
            setData(null)
            /**
             * 只在服务端**真的给了**这些字段时才记录——缺省即 null，
             * 让视图能区分「可重试」与「这个端点还没迁移（不知道）」。
             * 不臆造 `retryable: true`（那是「假装知道」，与 kgSrsDueAtOf 对非法 lastAt
             * 返回 null 是同一条纪律）。
             */
            setErrMeta(
              (d.code || d.retryable !== undefined || d.hint)
                ? { code: d.code || '', retryable: d.retryable, hint: d.hint || '' }
                : null,
            )
          }
        } else { setData(opt?.transform ? opt.transform(d) : d); setErr(''); setErrMeta(null) }
      } catch (e: any) {
        if (!cancelled) {
          if (hasFallback) useFallback()
          else if (opt?.fallbackNull) setData(null)
          else {
            setErr(String((e && e.message) || e))
            /**
             * 网络/解析异常**没有**服务端错误码——此时 `errMeta` 必须置 null，
             * 而不是残留上一次的错误码（否则界面会显示一个与当前失败无关的码，
             * 比不显示更误导）。这是「清空数据 + 依赖驱动重取」家族的状态一致性要求。
             */
            setErrMeta(null)
          }
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [path, ...deps, reloadTick])
  return { data, loading, err, errMeta, setErr, reload }
}

/**
 * 多端点并行取数 hook（Promise.all 形态——plan-view 双源先例）。
 * 每个条目可独立声明 fallbackNull（弱依赖端点失败不阻塞页面）。
 */
