/**
 * client/views/plan-view.tsx — cycle-46 幽灵视图补齐（用户确认项①）
 *
 * manifest 声明了 plan/search/method 三个视图、服务端端点全部存活
 * （/api/plan + /api/plan/schedule · /api/search · /api/method + /api/methods），
 * 但无路由无页面——「声明漂移第四形态」。本文件补齐三个轻量页面：
 *   · NativePlanView  学习计划：30 天静态日历 + 智能排程侧重（cycle-30b 域首获页面）
 *   · NativeSearchView 知识检索：sakib/kaogong-skill 全文搜索（DFS 限深 3）
 *   · NativeMethodView 方法参考：kaogong-skill 十主题参考文档
 *
 * 组件规范（cycle-24/C44）：自治 fetch · 早退在全部 hooks 后 · KgLoad/KgErr/KgEmpty 三态基建 ·
 * Props 类型化 · 全中文注释 · R9 零直调。
 */
import { React, Card, KV_TAG, KgLoad, KgErr, KgEmpty, Bar } from '../ui-kit.js'
import { C_BRAND, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { useApiData, useApiMany } from '../hooks/index.js'
import type { ViewApi } from '../ui-kit.js'
import { useKgSearchSlot } from '../hooks/index.js'
import type { SearchEnvelope } from '../../shared/types.js'
// BL-API-25：统一检索信封的纯投影层（分组/去重/截断口径全在那边，组件只管渲染）
import { unifiedRows, unifiedGroupStats, unifiedUnknownNote, unifiedProviderChoices } from '../search-unified.js'

/* ══════════════ NativePlanView · 学习计划 ══════════════ */

/**
 * ── BL-BIZ-11：补 `onGo`（业务审计实测的死参数）──
 *
 * 父层 `client.tsx` 一直在注入 `onGo`，而这里没声明也没用。后果：
 * 「今日侧重」卡片把「资料分析 12 题」渲染成**纯文本 span**——
 * 这行字最该是按钮（点它直接去练这一模块），却是死的。
 * 补上后每日建议题量变成可点入口，把「计划 → 执行」这条链闭合。
 */
interface PlanViewProps { api: (p: string, opts?: any) => Promise<any>; onGo?: (view: string, params?: any) => void }

/** 阶段配色（phase 序号 → 色板；确定性无随机） */
function planPhaseColor(i: number): string {
  const palette = [C_BRAND, '#0ea5e9', C_SUCCESS, C_WARN]
  return palette[i % palette.length]
}

export function NativePlanView({ api, onGo }: PlanViewProps) {
  /**
   * 日进度刷新令牌（教训「永久 spinner」同源：清空数据 + 依赖驱动重取必须有一个
   * 显式刷新令牌参与依赖，否则设置同一天时 effect 不重跑 → 界面停在旧值）。
   */
  const [progTick, setProgTick] = React.useState(0)
  /** 写日进度中（防重复点击 + 按钮 loading 态） */
  const [dayBusy, setDayBusy] = React.useState(false)
  const [dayErr, setDayErr] = React.useState('')
  const [dayOk, setDayOk] = React.useState('')
  /**
   * cycle-75 BL-UI-14：**新增第三个数据源 `/progress`**。
   *
   * ── 收敛前的真实缺陷（P0：日进度无法推进）──
   *   本视图的 `curDay` 取自 `plan.day`，但 `/api/plan` 只返回**学习计划模板**
   *   （`makeStudyPlan` → `{phases, days, raw}`，源码 `dataApi.ts:25-35`），
   *   **根本没有 `day` 字段** → `curDay` 恒为 1 → 日历永远高亮 D1。
   *   而 `day` 的唯一真实来源是 `/api/progress`（`progress.day`，主 profile 与
   *   legacy SPA 都在用），**原生 UI 从未请求过它**（`/api/progress` 的
   *   consumers 声明里的 ui:dashboard/ui:plan 是假声明）。
   *
   *   连带后果：`/api/plan/schedule` 同样不含 day（它只排「侧重」），
   *   于是「排程画像」「今日建议题量」「阶段高亮」全部锚在 D1 上。
   *
   * 为什么是「加一个源」而不是「让 /api/plan 顺带返回 day」：
   *   `/api/plan` 是**模板**端点的语义边界（模板与用户态严格分离，
   *   与 STORAGE-LAYER 的「模板不读用户态」一致）；把用户态混进模板会让
   *   端点语义分裂，且模板端点就带上了 ws 维度（缓存/隔离都要重算）。
   */
  const { data: dApi, loading, err: schedErr, reload: reloadPlan } = useApiMany(api, [
    { key: 'plan', path: '/plan' },
    { key: 'sched', path: '/plan/schedule', fallbackNull: true },
    // 日进度真实来源（弱依赖：取不到就退回 D1，不阻断整页）
    { key: 'prog', path: '/progress', fallbackNull: true },
  ], [api, progTick])
  const plan = dApi && dApi.plan
  const sched = dApi && dApi.sched
  const prog = dApi && dApi.prog
  const err = schedErr || (!plan && loading ? '' : (!plan ? '计划数据不可用' : ''))

  // 已有数据时重取只保留局部 busy（不把日历整页闪成 loading，避免丢失滚动与焦点）。
  if (loading && !dApi) return <KgLoad flex />
  if (err || !plan) return <KgErr msg={err || '无数据'} label="学习计划加载失败" onRetry={reloadPlan} />

  const days: any[] = Array.isArray(plan.days) ? plan.days : []
  const phases: any[] = Array.isArray(plan.phases) ? plan.phases : []
  const schedDays: any[] = (sched && Array.isArray(sched.schedule)) ? sched.schedule : []
  const schedByDay = new Map<number, any>()
  for (const d of schedDays) schedByDay.set(Number(d.day), d)
  const profile = sched && sched.profile
  /**
   * cycle-75 BL-UI-14：今日进度**以 /api/progress 为唯一来源**（此前错取 plan.day，
   * 而 /api/plan 是模板端点、不含该字段 → 恒 D1）。
   * 三级取值的最后一档退回 1 并**在界面标注「进度不可用」**，不假装是 D1。
   */
  const maxDay = days.length || 30
  const progDayRaw = prog && prog.day
  const hasProg = progDayRaw != null && Number(progDayRaw) >= 1
  const curDay = hasProg ? Math.min(maxDay, Math.max(1, Number(progDayRaw))) : 1

  /**
   * 写入日进度（`POST /api/progress {day}`）。
   * 写成功后自增 progTick 触发重取（显式刷新令牌），而不是假设 effect 会自己重跑。
   */
  const setDay = async (next: number) => {
    const d = Math.min(maxDay, Math.max(1, Math.floor(next)))
    if (dayBusy || d === curDay) return
    setDayBusy(true)
    setDayErr(''); setDayOk('')
    try {
      /**
       * ⚠️ body 必须 `JSON.stringify` + 显式 `Content-Type`：
       * `api()` 是 `fetch` 的薄包装（`client.tsx:130-134`），不做序列化。
       * 直接传对象会变成 `[object Object]`，服务端 `JSON.parse` 失败 → 静默 400
       * （复用既有 POST 调用的正确形态，见 pool-view 的 rebuild 调用）。
       */
      const r = await api('/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ day: d }),
      })
      if (r && r.error) setDayErr(String(r.hint || r.error))
      else setDayOk('已保存进度：第 ' + d + ' 天')
    } catch (e: any) { setDayErr(String((e && e.message) || e || '保存失败，请稍后重试')) }
    finally {
      /**
       * 无论成败都在 finally 里重取一次：
       * 显示值必须来自事实源（服务端真值），而不是本地的乐观值——
       * 否则「写失败但界面跳到第 N 天」就是虚假承诺（BL-UI-12 同族）。
       */
      setProgTick((k: number) => k + 1)
      setDayBusy(false)
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 800, fontSize: 15 }}>学习计划</span>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          {phases.length + ' 阶段 · ' + days.length + ' 天模板（study-plan.md 事实源）'}
          {sched ? ' · 智能排程已按画像重排侧重' : ''}
        </span>
      </div>
      {dayErr ? <div role="status" aria-live="polite" data-kg-plan-day-err="1" style={{ fontSize: 11.5, color: '#dc2626', marginBottom: 10 }}>{'进度保存失败：' + dayErr}<button type="button" className="kg-navbtn" style={{ marginLeft: 8, fontSize: 11 }} onClick={() => setDay(curDay + 1)}>重试</button></div> : null}
      {dayOk ? <div role="status" aria-live="polite" data-kg-plan-day-ok="1" style={{ fontSize: 11.5, color: '#059669', marginBottom: 10 }}>{dayOk}</div> : null}

      {/*
        cycle-75 BL-UI-14：**日进度控件**（此前完全缺失）。

        ── 缺陷 ──
        `progress.day` 的唯一写入口是 `POST /api/progress {day}`（http.ts），
        而原生 UI 全仓没有任何 setDay 控件（只有 legacy SPA 有滑块）。
        于是用户永远停在 D1：日历高亮错位、排程画像天数错位、
        仪表盘「计划进度 D1」恒不变——**数字自相矛盾**（用户可见）。

        ── 设计取舍 ──
        不做「自动按日期推进」：备考节奏因人而异（有人一天三章、有人隔天练），
        自动推进会把「用户真实进度」变成「日历流逝」。给显式控件 + 当前值可见，
        让进度是**用户声明的**事实而非系统猜测。
      */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12, padding: '8px 12px',
        borderRadius: 10, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' }}>
        <span style={{ fontSize: 12, fontWeight: 700 }}>当前进度</span>
        <span style={{ fontSize: 12.5, color: 'var(--text-brand,#4338ca)', fontWeight: 800 }} data-kg-cur-day={curDay}>{'第 ' + curDay + ' 天'}</span>
        {!hasProg
          ? <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>（进度未记录，按第 1 天显示）</span>
          : null}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
          <button type="button" disabled={dayBusy || curDay <= 1} onClick={() => setDay(curDay - 1)}
            style={{ ...KV_TAG, cursor: (dayBusy || curDay <= 1) ? 'default' : 'pointer', opacity: (dayBusy || curDay <= 1) ? .45 : 1, border: 0 }}
            aria-label="回到前一天">前一天</button>
          <button type="button" disabled={dayBusy || curDay >= maxDay} onClick={() => setDay(curDay + 1)}
            style={{ ...KV_TAG, cursor: (dayBusy || curDay >= maxDay) ? 'default' : 'pointer', opacity: (dayBusy || curDay >= maxDay) ? .45 : 1, border: 0 }}
            aria-label="推进到后一天">{dayBusy ? '保存中…' : '完成今日'}</button>
        </div>
      </div>
      {/**
        * 画像摘要（排程域透出的可解释字段；缺则整卡隐藏）。
        *
        * BL-UI-19：**字段名对齐**。收敛前这里读 `profile.focus`，而服务端
        * `/api/plan/schedule` 的 `profile` 只有 `{hasProfile, modules, openWrong, strategy}`
        * ——`focus` 是**日级**字段（`schedule[i].focus`），不是 profile 级。
        * 结果：`profile` 为真值 → 卡片渲染 → `profile.focus` 为 undefined →
        * 内部 map 空数组 → 用户看到一张**有标题没内容的空卡**。
        * 现在读 `modules`；`rate` 服务端给的是 '62%' 字符串（见 planSchedule.ts），
        * 这里两种形态都兼容（数值按比例渲染、字符串原样显示），不假设单一形状。
        */}
      {profile ? (
        <Card title="画像侧重（弱点 积压，1/(rate+0.15) 同源模型）">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 8 }}>
            {((profile.modules || profile.focus || []) as any[]).slice(0, 6).map((f: any, i: number) => {
              const rateText = typeof f.rate === 'number' ? '正确率 ' + Math.round(f.rate * 100) + '%'
                : typeof f.rate === 'string' && f.rate ? '正确率 ' + f.rate
                : typeof f.primaryRate === 'number' ? '正确率 ' + Math.round(f.primaryRate * 100) + '%'
                : '无作答数据'
              return (
                <div key={String(f.module) + i} data-kg-plan-profile={String(f.module || '')}
                  style={{ background: 'var(--surface-card,#fff)', border: '1px solid rgba(148,163,184,.15)', borderRadius: 10, padding: '8px 10px' }}>
                  <div style={{ fontWeight: 700, fontSize: 12 }}>{f.module}</div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                    {rateText}
                    {typeof f.backlog === 'number' && f.backlog > 0 ? ' · 积压 ' + f.backlog : ''}
                  </div>
                </div>
              )
            })}
          </div>
          {profile.strategy ? (
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 8 }}>{String(profile.strategy)}</div>
          ) : null}
        </Card>
      ) : null}
      {/* 30 天日历：静态任务 + 排程侧重标注 + 建议题量 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(240px,1fr))', gap: 10 }}>
        {days.map((d, i) => {
          const s = schedByDay.get(Number(d.day))
          const phaseIdx = phases.findIndex((p: any) => Number(d.day) >= p.startDay && Number(d.day) <= p.endDay)
          const c = planPhaseColor(phaseIdx >= 0 ? phaseIdx : i)
          const isToday = Number(d.day) === curDay
          return (
            <div key={String(d.day)} style={{
              background: 'var(--surface-card,#fff)', borderRadius: 12, padding: 12,
              border: isToday ? '2px solid #6366f1' : '1px solid rgba(148,163,184,.15)',
              boxShadow: isToday ? '0 0 0 3px rgba(99,102,241,.12)' : undefined,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                <span style={{ ...KV_TAG, background: c + '18', color: c }}>{'D' + d.day}</span>
                <span style={{ fontWeight: 700, fontSize: 12.5, flex: 1, minWidth: 0 }}>{d.title}</span>
                {isToday ? <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.14)', color: 'var(--text-brand,#4338ca)' }}>今天</span> : null}
              </div>
              {(d.tasks || []).slice(0, 3).map((t: string, ti: number) => (
                <div key={ti} style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5, marginBottom: 2 }}>{'· ' + t}</div>
              ))}
              {s && Array.isArray(s.focus) && s.focus.length ? (
                <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed rgba(148,163,184,.25)' }}>
                  {s.focus.slice(0, 3).map((f: any, fi: number) => (
                    <div key={fi} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                      {/* BL-BIZ-11：「今日侧重」的模块名改为可点 —— 点它直接去练这一模块（原来最该能点的一行反而是死文本） */}
                      {onGo && f.module
                        ? <button className="kg-navbtn" data-kg-plan-go={String(f.module)}
                            title={'去练「' + String(f.module) + '」'}
                            style={{ padding: '0 6px', fontSize: 10.5, border: 0, background: 'transparent', color: 'var(--text-secondary)', flex: 1, minWidth: 0, textAlign: 'left', cursor: 'pointer' }}
                            onClick={() => onGo('practice', { module: f.module })}>
                            {f.module + ' ›'}</button>
                        : <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', flex: 1, minWidth: 0 }}>{f.module}</span>}
                      <span style={{ fontSize: 10.5, fontWeight: 700, color: fi === 0 ? '#4338ca' : 'var(--text-muted)' }}>{(f.suggested || 0) + ' 题'}</span>
                    </div>
                  ))}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                    <Bar pct={(s.focus.reduce((t: number, f: any) => t + (f.weight || 0), 0) * 100) || 0} />
                  </div>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ══════════════ NativeSearchView · 知识检索 ══════════════ */

/**
 * ── BL-BIZ-12：补 `onGo`（死参数）──
 * 检索无命中时文案写「先到题库管理安装语料」，但那是纯文本、不是按钮。
 * 用户读完知道该干什么，却没有手去点。
 */
interface SearchViewProps { api: ViewApi; onGo?: (view: string, params?: any) => void }

/**
 * 检索语料源（cycle-49 md 三库 / 花生十三 BM25；cycle-58 加统一池 FTS5 跨源检索）。
 * 三源统一映射为 {file, snippet} 行渲染——不统一打分算法（各源语义不同，见 SearchHit 契约）。
 *
 * BL-API-25 再加第四档 `unified`：**跨源聚合**（`/api/search/unified`）。
 * 与前三档是互补的产品问法而不是重复功能：
 *   · 前三档回答「这一个源里有什么」（单源、单打分语义）；
 *   · unified 回答「这个考点在各处都怎么讲」（多源、各自排序后 round-robin 交替）。
 * 服务端自 cycle-60 起就实现了该端点并记检索流水（实测 pool 367 次调用），
 * 但客户端 grep 零命中——能力空转。本档是它的第一个消费方。
 */
type SearchSource = 'md' | 'hs13' | 'pool' | 'unified'

/**
 * 检索源选择器（仅 unified 档渲染）。
 *
 * 为什么抽成函数而不是内联 JSX：组件体已经承载了四档分支 + 三态渲染，
 * 再内联一段 picker 会把 `NativeSearchView` 推到复杂度预算边界
 * （本项目硬纪律：单函数 ≤180，见 `.cycles/config.yml` 的 band-detector）。
 * 抽成**无 hook 的纯渲染函数**（不是组件——不引入新 fiber，也不触发重挂载）。
 *
 * 语义纪律：**全不选 = 查全部源**。这条不能靠文案暗示，必须在 run() 里
 * 落实成「省略参数」（空串会被服务端当假值回落成只查 pool，见 run() 注释）。
 */
function renderPicker(choices: any[], picked: string[], setPicked: any) {
  return (
    <div data-kg-uni-picker="1" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
      <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>检索源</span>
      {choices.map((c: any) => {
        const on = picked.includes(c.id)
        return <button key={c.id} className="kg-navbtn"
          data-kg-search-pick={c.id}
          aria-pressed={on}
          title={c.label + '（' + (c.domain || '通用') + (c.requiresPool ? ' · 需统一池' : '') + '）'}
          style={{ fontSize: 10.5, padding: '2px 9px', ...(on ? { background: 'rgba(16,185,129,.14)', borderColor: C_SUCCESS, color: '#047857', fontWeight: 700 } : {}) }}
          onClick={() => setPicked((prev: string[]) => prev.includes(c.id) ? prev.filter((x: string) => x !== c.id) : prev.concat([c.id]))}>
          {c.label}
        </button>
      })}
      <span data-kg-uni-picked={picked.length ? 'some' : 'all'} style={{ fontSize: 10, color: 'var(--text-faint)' }}>
        {picked.length ? '已选 ' + picked.length + ' 个源' : '未选（= 查全部源）'}
      </span>
    </div>
  )
}

/**
 * 各源命中统计 + 未知源提示（仅 unified 档）。
 *
 * 为什么这是本档的核心可解释性：交替合并后用户看到的是混排列表，
 * 不给分组计数就无法判断「是不是某个源一条都没出」——而那通常意味着
 * 该源未安装/未入库（用户下一步该去题库管理，而不是换关键词）。
 *
 * 口径纪律：计数取信封 `groups[].total`（服务端真实命中量），
 * **不是**投影后的行数（受 limit 与去重影响）——两者混用会出现
 * 「显示 3 条却说命中 0 条」的自相矛盾（教训㊼ 分页口径同族）。
 */
function renderUniStats(env: any, rows: any[]) {
  const stats = unifiedGroupStats(env, rows)
  const note = unifiedUnknownNote(env)
  if (!stats.length && !note) return null
  return (
    <div data-kg-uni-stats="1" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
      {stats.map((g: any) => (
        <span key={g.provider} data-kg-uni-group={g.provider} data-kg-uni-group-error={g.error ? '1' : undefined}
          title={g.error ? ('来源失败：' + g.error + (g.hint ? ' · ' + g.hint : '')) : ('真实命中 ' + g.total + ' 条' + (g.took != null ? ' · ' + g.took + 'ms' : ''))}
          style={{ fontSize: 10.5, padding: '2px 9px', borderRadius: 20, background: g.error ? 'rgba(245,158,11,.12)' : 'rgba(99,102,241,.10)', color: g.error ? C_WARN : 'var(--text-brand,#4338ca)', fontWeight: 600 }}>
          {g.label + ' · ' + (g.error ? '暂不可用' : (g.total + ' 条')) + (g.took != null ? ' · ' + g.took + 'ms' : '')}
        </span>
      ))}
      {note ? <span data-kg-uni-unknown="1" style={{ fontSize: 10.5, color: C_WARN, fontWeight: 700 }}>{note}</span> : null}
    </div>
  )
}

export function NativeSearchView({ api, onGo }: SearchViewProps) {
  const [q, setQ] = React.useState('')
  // React 经 combo 为 any 形态，泛型调用会触发 TS2347——用类型断言代替 useState<T>
  const [source, setSource] = React.useState('md' as SearchSource)
  const [results, setResults] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState('')
  /**
   * unified 档的额外状态（其余三档不用，保持各自最小状态机）：
   *   · uniEnv    服务端原始信封（解构出 groups/unknown，用于「各源出几条」与未知源提示）
   *   · uniPicked 用户勾选的源（空数组 = 全部，交给服务端 searchMany 默认语义）
   *   · choices   可用源清单（消费 /api/search/providers；失败则回落「全部」）
   */
  const [uniEnv, setUniEnv] = React.useState(null)
  const [uniPicked, setUniPicked] = React.useState([])
  const [choices, setChoices] = React.useState([])
  const [choicesErr, setChoicesErr] = React.useState('')
  const [choicesTick, setChoicesTick] = React.useState(0)
  const searchSlot = useKgSearchSlot()
  /**
   * 源清单懒加载：只在首次切到 unified 档时取一次。
   *
   * 为什么不挂载即取：其余三档根本不需要它，挂载即取会让「打开检索页」
   * 多打一个端点（首屏请求数是实测过的成本项）。切档才取 = 按需。
   * 失败静默回落：没有源清单也能检索（服务端默认查全部源），
   * 只是少了「按源筛选」这个可选动作——不阻断主流程。
   */
  const needChoices = source === 'unified' && choices.length === 0
  React.useEffect(() => {
    if (!needChoices) return
    let cancelled = false
    setChoicesErr('')
    api('/search/providers').then((r: any) => {
      if (cancelled) return
      if (r && r.error) {
        // 保持数组不变量：null 会让下方 choices.length 崩溃进整页 ErrorBoundary。
        setChoices([])
        setChoicesErr(String(r.hint || r.error))
        return
      }
      const list = unifiedProviderChoices(r)
      if (list.length) setChoices(list)
    }).catch((e: any) => {
      // 出错表示清单不可用但默认全源检索仍可用；给可见提示/重试，不把异常留成 unhandled。
      if (!cancelled) { setChoices([]); setChoicesErr(String((e && e.message) || e || '来源清单加载失败')) }
    })
    return () => { cancelled = true }
  }, [api, needChoices, choicesTick])

  const run = React.useCallback(async (kw: string) => {
    const k = String(kw || '').trim()
    if (!k) return
    const req = searchSlot.begin()
    const chosenSource = source
    const chosenPicked = uniPicked.slice()
    setBusy(true); setErr('')
    try {
      if (chosenSource === 'unified') {
        /**
         * 跨源聚合：`providers` 为空时**不带该参数**（服务端缺省 = 全部已注册源）。
         *
         * ⚠️ 不能传 `providers=`（空串）：服务端 `rawIds = params.get('providers') || 'pool'`
         * 会把空串当假值 → 回落成「只查 pool」，用户勾掉全部源后反而只剩一个源，
         * 与「全不选 = 全部」的直觉相反。所以空数组时**整条参数省略**。
         */
        const qs = 'q=' + encodeURIComponent(k) + '&limit=12' +
          (chosenPicked.length ? '&providers=' + encodeURIComponent(chosenPicked.join(',')) : '')
        const env = await api('/search/unified?' + qs, { signal: req.signal })
        if (!req.live()) return
        if (env && env.error) { setErr(String(env.hint || env.error)); setResults([]); setUniEnv(null); return }
        setUniEnv(env)
        setResults(unifiedRows(env))
      } else if (chosenSource === 'hs13') {
        // cycle-49：落地 manifest 声明的 ui:search 消费 /api/huasheng13/search
        //（此前仅 /api/search 三库全文，方法论语料检索页查不到 → 声明漂移）。
        const r = await api('/huasheng13/search?q=' + encodeURIComponent(k) + '&limit=15', { signal: req.signal })
        if (!req.live()) return
        if (r && r.error) { setErr(String(r.hint || r.error)); setResults([]); setUniEnv(null); return }
        const rows = Array.isArray(r.results) ? r.results.map((x: any) => ({
          file: x.file || x.moduleId || '方法论语料',
          snippet: Array.isArray(x.snippets) && x.snippets.length
            ? x.snippets.map((s: any) => (s && typeof s === 'object' ? String(s.text || s.heading || '') : String(s || ''))).filter(Boolean).join('\n---\n')
            : String(x.highlight || x.title || ''),
        })) : []
        setResults(rows)
      } else if (chosenSource === 'pool') {
        // cycle-58：统一池 FTS5 trigram 跨源检索（跨源去重 + 源多样性轮转）——
        // 知识检索页成为「三源统一入口」，落地 manifest ui:search 消费 /api/pool/search。
        const r = await api('/pool/search?q=' + encodeURIComponent(k) + '&limit=20', { signal: req.signal })
        if (!req.live()) return
        if (r && r.error) { setErr(String(r.hint || r.error)); setResults([]); setUniEnv(null); return }
        const rows = Array.isArray(r.results) ? r.results.map((x: any) => ({
          file: [x.module, x.kadian].filter(Boolean).join(' · ') || '统一题库',
          snippet: String(x.stem || '').slice(0, 300) + (Array.isArray(x.sources) && x.sources.length ? '\n〔出处 ' + x.sources.length + ' 处〕' : ''),
        })) : []
        setResults(rows)
      } else {
        const r: any = await api<SearchEnvelope>('/search?q=' + encodeURIComponent(k), { signal: req.signal })
        if (!req.live()) return
        if (r && r.error) { setErr(String(r.hint || r.error)); setResults([]); setUniEnv(null); return }
        setResults(Array.isArray(r.results) ? r.results : [])
      }
    } catch (e: any) {
      if (req.live()) { setErr(String((e && e.message) || e)); setResults([]); setUniEnv(null) }
    } finally { req.done(); if (req.live()) setBusy(false) }
  }, [api, source, uniPicked, searchSlot])

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 800, fontSize: 15 }}>知识检索</span>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          {source === 'md' ? 'sakib / kaogong-skill / developer2gwy 三库全文（DFS 限深 3 · 命中上限 15）'
            : source === 'hs13' ? '花生十三体系 25 篇语料全文（BM25 · 只裁尾留首）'
            : source === 'pool' ? '统一题库 .kaogong.db 跨源检索（FTS5 trigram · 去重聚合 + 源轮转）'
            : '跨源聚合检索（多源各自排序后交替合并 · 分数只在同源内可比 · 不跨源总分排序）'}
        </span>
        {/* cycle-49：语料源切换——同一入口覆盖 md 三库与方法论语料（落地 manifest ui:search 双消费声明） */}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }} role="group" aria-label="检索语料源">
          {([['md', '三库全文'], ['hs13', '方法论语料'], ['pool', '统一题库'], ['unified', '跨源聚合']] as Array<[SearchSource, string]>).map(([s, label]) => (
            <button key={s} className="kg-navbtn" aria-pressed={source === s}
              data-kg-search-src={s}
              style={{ fontSize: 11, padding: '4px 10px', ...(source === s ? { background: 'rgba(99,102,241,.14)', borderColor: C_BRAND, color: 'var(--text-brand,#4338ca)', fontWeight: 700 } : {}) }}
              onClick={() => { if (source !== s) { searchSlot.cancel(); setBusy(false); setErr(''); setSource(s); setResults(null); setUniEnv(null) } }}>{label}</button>
          ))}
        </span>
      </div>
      {source === 'unified' && choicesErr ? (
        <div data-kg-uni-choices-err="1" role="status" style={{ fontSize: 11.5, color: C_WARN, marginBottom: 10 }}>
          {'来源清单加载失败：' + choicesErr}
          <button type="button" className="kg-navbtn" style={{ marginLeft: 8, fontSize: 11 }} onClick={() => setChoicesTick((n: number) => n + 1)}>重试</button>
          <span style={{ marginLeft: 6, color: 'var(--text-faint)' }}>（仍可直接检索全部来源）</span>
        </div>
      ) : null}
      {source === 'unified' && !choicesErr && Array.isArray(choices) && choices.length ? renderPicker(choices, uniPicked, setUniPicked) : null}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <input
          value={q}
          onChange={(e: any) => setQ(e.target.value)}
          onKeyDown={(e: any) => { if (e.key === 'Enter') run(q) }}
          placeholder="输入关键词，如：图形推理 / 截位直除 / 常识判断…"
          style={{ flex: 1, minWidth: 0, padding: '9px 13px', borderRadius: 10, border: '1.5px solid rgba(148,163,184,.35)', fontSize: 13, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'inherit' }}
        />
        <button className="kg-navbtn" style={{ padding: '9px 18px', fontWeight: 700 }} disabled={busy || !q.trim()} onClick={() => run(q)}>
          {busy ? '检索中…' : '检索'}
        </button>
      </div>
      {busy ? <KgLoad label="全文扫描中…" /> : null}
      {!busy && err ? <KgErr msg={err} label="检索失败" onRetry={() => run(q)} /> : null}
      {!busy && source === 'unified' && results !== null && !err
        ? renderUniStats(uniEnv, results as any[])
        : null}
      {!busy && results !== null && !err ? (
        (results as any[]).length
          ? (source === 'unified'
            ? <div>{(results as any[]).map((r: any) => (
                <div key={r.key}>
                  <Card>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                      <span data-kg-uni-src={r.provider}
                        style={{ fontSize: 10.5, fontWeight: 700, color: C_BRAND, padding: '1px 8px', borderRadius: 20, background: 'rgba(99,102,241,.10)' }}>{r.source}</span>
                      <span style={{ fontSize: 12.5, fontWeight: 700 }}>{r.title}</span>
                      {r.score != null
                        ? <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-faint)' }} title="分数只在同源内可比，不可跨源比较">{'同源分 ' + r.score.toFixed(2)}</span>
                        : null}
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.75, color: 'var(--text-secondary,#334155)' }}>{r.snippet}</div>
                    {r.note ? <div style={{ fontSize: 10, color: 'var(--text-faint)', marginTop: 6 }}>{r.note}</div> : null}
                  </Card>
                </div>
              ))}</div>
            : <div>{(results as any[]).map((r, i) => (
                <div key={String(r.key || r.file || ((r.snippet || '').slice(0, 32) + ':' + i))}>
                  <Card>
                    <div style={{ fontSize: 11, color: C_BRAND, marginBottom: 6, fontWeight: 600 }}>{r.file}</div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.75, whiteSpace: 'pre-wrap', color: 'var(--text-secondary,#334155)' }}>{r.snippet}</div>
                  </Card>
                </div>
              ))}</div>)
          : <div>
              <KgEmpty text={'「' + q + '」无命中 —— 换个关键词试试（' + (source === 'md' ? '仅匹配 md/txt 文件内容'
                : source === 'hs13' ? '检索方法论语料，未安装时请先到题库管理下载'
                : source === 'pool' ? '统一池未就绪时先到题库管理重建'
                : '多源均无命中：可减少勾选的源、或确认对应题库已安装') + '）'} pad={30} />
              {/* BL-BIZ-12：无命中时给真按钮 —— 原文案只是「告诉你去题库管理」，却没给手 */}
              {onGo ? <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: -8 }}>
                <button className="kg-navbtn" data-kg-search-go="repos" onClick={() => onGo('repos')}>去题库管理</button>
                {source === 'pool' || source === 'unified' ? <button className="kg-navbtn" data-kg-search-go="pool" onClick={() => onGo('pool')}>去统一题库</button> : null}
              </div> : null}
            </div>
      ) : null}
      {!busy && results === null && !err ? <KgEmpty text="输入关键词后回车或点「检索」" pad={30} /> : null}
    </div>
  )
}

/* ══════════════ NativeMethodView · 方法参考 ══════════════ */

interface MethodViewProps {
  api: (p: string, opts?: any) => Promise<any>
  /** cycle-49：图谱 method 节点深链（topic = methodTopics 之一，如 行测/申论） */
  initialTopic?: string
  /** cycle-49：统一跳转出口——去专题枢纽方法论主区（花生十三体系） */
  onGo?: (v: string, params?: any) => void
}

export function NativeMethodView({ api, initialTopic, onGo }: MethodViewProps) {
  const [cur, setCur] = React.useState(null)
  const [err, setErr] = React.useState('')
  // 债务清理：主取数 /methods 迁 useApiData（transform 过滤 exists，fallback []）——
  // 与旧 .then 内派生逐字等价；cancelled 防御由 hook 统一承担（R9：hook 全在顶部）。
  const { data: topics, loading, err: fetchErr, reload: reloadMethods } = useApiData(api, '/methods', [], {
    transform: (r: any) => (Array.isArray(r && r.topics) ? r.topics.filter((t: any) => t && t.exists) : []),
    fallback: [],
  })
  // 深链自动展开对应主题（图谱「读方法论」直达正文，不再停在空态）。
  // 原嵌在主取数 .then 内的二次请求带同一 cancelled（dual-guard，R7 跨代竞态面）；
  // 现拆为独立 effect：单一 cancelled + 依赖 topics 内容，主取数的 cancelled 由 hook 管。
  React.useEffect(() => {
    const seed = String(initialTopic || '')
    if (!seed || !topics) return
    const list = topics as any[]
    const hit = list.find((t: any) => String(t.id) === seed || String(t.label) === seed)
    if (!hit) return
    let cancelled = false
    api('/method?topic=' + encodeURIComponent(hit.id)).then((doc: any) => {
      if (!cancelled && doc && !doc.error) setCur(doc)
    }).catch(() => { /* 深链取文失败 → 保留主题列表，不 killing 视图 */ })
    return () => { cancelled = true }
  }, [api, initialTopic, topics])
  // 服务端返回的 {error} 由 hook 收敛到 fetchErr；视图层统一走 err 文案
  React.useEffect(() => { if (fetchErr) setErr(fetchErr) }, [fetchErr])

  const open = React.useCallback(async (t: any) => {
    setErr('')
    try {
      const r = await api('/method?topic=' + encodeURIComponent(t.id))
      if (r && r.error) setErr(String(r.error))
      else setCur(r)
    } catch (e: any) { setErr(String((e && e.message) || e)) }
  }, [api])

  if (loading) return <KgLoad flex />
  if (err && !topics) return <KgErr msg={err} label="方法参考加载失败" onRetry={reloadMethods} />

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 800, fontSize: 15 }}>方法参考</span>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>kaogong-skill 十主题参考文档（行测/申论/职测/公基…）</span>
        {/* cycle-49：两套方法论视图连通——去专题枢纽的花生十三体系主区（不删本页，避免移除已交付能力） */}
        {onGo ? <button className="kg-navbtn" style={{ marginLeft: 'auto', fontSize: 11, padding: '4px 10px' }}
          onClick={() => onGo('topics', { tab: 'method' })}>去专题·方法论主区 ›</button> : null}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {(topics || []).map((t: any) => (
          <button key={t.id} className="kg-navbtn" style={cur && cur.topic === t.id ? { background: 'rgba(99,102,241,.14)', borderColor: C_BRAND, color: 'var(--text-brand,#4338ca)', fontWeight: 700 } : undefined}
            onClick={() => open(t)}>{t.label}</button>
        ))}
      </div>
      {err ? <KgErr msg={err} label="读取失败" onRetry={reloadMethods} /> : null}
      {!cur && !err ? <KgEmpty text="点上方主题标签读取对应参考文档" pad={20} /> : null}
      {cur ? (
        <Card title={(cur.file || '') + '（' + String(cur.content || '').length + ' 字符）'}>
          <div style={{ fontSize: 12.5, lineHeight: 1.85, whiteSpace: 'pre-wrap' }}>{cur.content}</div>
        </Card>
      ) : null}
    </div>
  )
}
