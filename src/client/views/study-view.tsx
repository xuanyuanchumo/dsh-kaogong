/**
 * study-view.ts — 学习类视图族（cycle-13 T-025 从 client.ts 拆出）
 * 仪表盘 / 刷题 / 错题本 / 图形推理 / 深度题库。
 * cycle-13 对话窗口瘦身：会话练题控件已整体删除，
 * 练题流程收敛到左栏「考公学习」面板（对话窗口回归纯对话）。
 */

import { React, entries, Stat, Bar, Card, RichText, KV_TAG, KV_BTN, SourceBadge, KgLoad, KgErr, KgChips, KgEmpty } from '../ui-kit.js'
import { useApiData, useApiMany, useKgMem } from '../hooks/index.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
// cycle-25：题目七段渲染接入统一组件域 question-kit（组装器 + QwZoomHost 图片放大宿主）
import { QwZoomHost, QwPaperMode } from '../question/question-kit.js'
// 图标清理（研究28 P0-1）：统一 SVG 图标系统（no-emoji-icons）
import { KgIcon } from '../components/primitives/KgIcon.js'
// cycle-72 BL-API-10：间隔档的**唯一事实源**在共享内核（服务端算 dueAt、客户端只读同一表）
import { kgSrsIntervalDays, kgSrsIsDue } from '../../shared/kernel.js'
// cycle-73 BL-API-13：六大模块唯一事实源（客户端与服务端同源，顺序即展示顺序）
import { xingceModules } from '../../shared/modules.js'

/* ════════════ cycle-15 专项刷题记忆（/api/memory · 按工作区命名空间隔离）════════════
   三端同步契约：manifest 声明 /api/memory → server/srs.js memoryApi 实现 → 本视图族消费。
   语义：进入专项视图时读「上次练到 xx 的 xx 题」，翻题/换题时静默回写；
   恢复 = 一键把该视图恢复到上次的模块 + 原题对象（题目整对象入记忆，保证「跳回原题」）。 */

/** 相对时间文案（确定性：同输入同输出；无效/未来时间戳回退为空 → 横幅自动隐藏该段） */
function kgMemAgo(ts: any): string {
  const t = Number(ts)
  if (!isFinite(t) || t <= 0) return ''
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000))
  if (s < 60) return '刚刚'
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前'
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'
  return Math.floor(s / 86400) + ' 天前'
}

/** 记忆恢复横幅（无 hook 纯组件）：渐变玻璃条 + 「上次练到 …」+ 相对时间 + 继续跳回/从头开始。
 *  data 为空或调用方判定不展示时返回 null（卡片级降级，绝不 role="alert"）。 */
/**
 * cycle-72 BL-API-10：复习到期的两个**渲染辅助**（纯函数，无 hook）。
 *
 * 纪律：客户端**不重算**间隔天数（那会变成第二份事实源，改服务端必漏一处）——
 * `kgSrsIntervalDays` 直接 import 共享内核；这里只做「时间戳 → 本地日期串」的展示转换。
 * 展示用本地时区（用户看到的日期应是自己的日历天），判定用共享内核的绝对时长口径，
 * 两者职责分离（研究 33 §4.4「时区纪律」）。
 */
function kgSrsDay(ts: any): string {
  const t = Number(ts)
  if (!isFinite(t) || t <= 0) return ''
  const d = new Date(t)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return mm + '-' + dd
}
/** 是否已到期（与服务端 kgSrsIsDue 同口径，仅用于配色/文案） */
function kgSrsDue(ts: any): boolean { return kgSrsIsDue(ts) }

interface KgMemBannerProps { data: any; text?: any; onResume?: any; onDismiss?: any }
function KgMemBanner(props: KgMemBannerProps) {
  const d = props && props.data
  if (!d) return null
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
      marginBottom: 12, padding: '9px 13px', borderRadius: 12,
      background: 'linear-gradient(135deg,rgba(99,102,241,.10),rgba(139,92,246,.08))',
      border: '1px solid rgba(99,102,241,.28)',
    }}>
      <span style={{ fontSize: 12.5, fontWeight: 700, color: '#4f46e5' }}>{'' + String(props.text || '上次练到这里')}</span>
      {d.at ? <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{kgMemAgo(d.at)}</span> : null}
      <button
        style={{ marginLeft: 'auto', border: 0, cursor: 'pointer', fontFamily: 'inherit', padding: '6px 14px', borderRadius: 9, fontSize: 12, fontWeight: 700, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' }}
        onClick={props.onResume}
      >{'继续上次'}</button>
      <button
        style={{ border: '1px solid rgba(148,163,184,.4)', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', padding: '6px 12px', borderRadius: 9, fontSize: 12, color: 'var(--text-muted)' }}
        onClick={props.onDismiss}
      >{'从头开始'}</button>
    </div>
  )
}

    /* ── 子视图：真组件（R9：一律经 h(Comp, props) 挂载）── */

    /**
     * cycle-24 P0-1 取数下沉：仪表盘视图自治 fetch（原由父层 Promise.all 拉取整包下发）。
     * 窄 props = { api }；五个数据源并行拉齐，任一失败就地降级（extra 卡隐藏，不拖垮首屏）。
     * hook 链恒定：useState×3 + useEffect×1。
     */
    interface NativeDashboardViewProps {
      api: ViewApi
      /** cycle-49：统一跳转出口——仪表盘从「展示柜」变「启动台」（薄弱模块/空态一键开练） */
      onGo?: (v: string, params?: any) => void
    }
    export function NativeDashboardView({ api, onGo }: NativeDashboardViewProps) {
      // 债务清理：5 源手写 cancelled effect 迁 useApiMany（cancelled 防御 + pathsKey 依赖由 hook 统一承担）。
      // 主源 status/stats 失败即 err（弱依赖不阻塞）；3 个弱依赖 fallbackNull=true（失败时不进 err，
      // 派生 extra 用 || 默认值兜底——与旧 .catch(() => 默认对象) 逐字等价）。
      const { data: dApi, loading, err, reload: reloadDash } = useApiMany(api, [
        { key: 'st', path: '/status' },
        { key: 'stats', path: '/stats' },
        { key: 'papers', path: '/papers?_=1', fallbackNull: true },
        { key: 'eh', path: '/essay/history', fallbackNull: true },
        { key: 'xh', path: '/paper/exam/history', fallbackNull: true },
      ], [api])
      if (loading) return <KgLoad flex />
      if (err || !dApi) return <KgErr msg={err || '无数据'} label="仪表盘加载失败" onRetry={reloadDash} />
      const st: any = dApi.st || {}
      const stats: any = dApi.stats || {}
      const papers: any = dApi.papers
      const eh: any = dApi.eh
      const xh: any = dApi.xh
      const subj = (papers && papers.subjects) || []
      const extra = {
        paperTotal: (papers && papers.total) || 0,
        essayPapers: (subj.find((x: any) => x.subject === '申论') || {}).count || 0,
        xingcePapers: (subj.find((x: any) => x.subject === '行测') || {}).count || 0,
        essayCount: (eh && eh.total) || 0, avgEssay: (eh && eh.avgRatio) || 0,
        examCount: (xh && xh.total) || 0, avgExam: (xh && xh.avgRate) || 0,
      }
      const rate = stats.rate
      const rc = rate >= 80 ? C_SUCCESS : rate >= 60 ? C_BRAND : rate >= 40 ? C_WARN : C_DANGER
      return (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12, marginBottom: 14 }}>
            {/**
              * BL-BIZ-03：`st.repos` 必须防御式读取（UX 审计实测的崩溃级缺陷）。
              *
              * 收敛前是裸解引用 `${st.repos.ready}/${st.repos.total}`：
              * `/api/status` 的 `repos` 字段一旦缺失（服务端降级、旧版本、字段重命名），
              * 这里直接抛 `Cannot read properties of undefined (reading 'ready')`
              * → 被 ErrorBoundary 捕获 → **整个仪表盘降级成错误页**。
              * 同文件 `:118-119` 的其它派生量都写了 `|| 0`，唯独这处漏了
              * ——「一处漏防御，整页不可用」正是 R12/教训「UI 工具函数必须 null 防御」的同族。
              *
              * 同时接上 B-1 的出口：缺仓库时这是**可点按钮**（去题库管理），
              * 齐全时保持纯展示。此前它是死数字 —— 用户看到「0/16」却无处可去，
              * 真正装题库要 3 跳（去练 › 抽不到题 › 去题库管理）。
              */}
            {(() => {
              const rp: any = (st && st.repos) || {}
              const ready = Number.isFinite(Number(rp.ready)) ? Number(rp.ready) : null
              const total = Number.isFinite(Number(rp.total)) ? Number(rp.total) : null
              const label = (ready === null || total === null) ? '—' : (ready + '/' + total)
              const missing = ready !== null && total !== null && ready < total
              // 缺仓库 → 可点入口；齐全/未知 → 纯展示（不制造假按钮）
              return missing
                ? <button className="kg-navbtn" onClick={() => onGo && onGo('repos')}
                    title="有题库未安装，点击去题库管理" data-kg-dash-repos="1"
                    style={{ padding: 0, border: 0, background: 'none' }}>
                    <Stat v={label} l="资源仓库 " color={C_DANGER} />
                  </button>
                : <Stat v={label} l="资源仓库" color={C_BRAND} />
            })()}
            <Stat v={stats.answered} l="累计答题" color={C_SUCCESS} />
            <Stat v={rate + '%'} l="总体正确率" color={rc} />
            {/* cycle-49：计划进度日可点直达学习计划（原纯文本展示 → 打通计划链路） */}
            <button className="kg-navbtn" onClick={() => onGo && onGo('plan')} title="查看 30 天计划"
              style={{ padding: 0, border: 0, background: 'none' }}>
              <Stat v={'D' + (stats.day || 1)} l="计划进度日 " color={C_WARN} />
            </button>
            {stats.streak > 1 ? <Stat v={'' + stats.streak} l="连续学习" color={C_DANGER} /> : null}
          </div>
          <Card title="模块掌握度（正确率置信）">
            {entries(stats.mastery || {}).sort((a, b) => a[1].mastery - b[1].mastery).map(([m, s]) =>
              <div key={m} style={{ marginBottom: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 4 }}>
                  <span>{m}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: 'var(--text-muted)' }}>{`${s.answered}题 · ${s.rate}% · 掌握${s.mastery}`}</span>
                    {/* cycle-49：薄弱模块一键开练（学习主链路核心出口；原数值展示无出口） */}
                    <button className="kg-navbtn" onClick={() => onGo && onGo('practice', { module: m })}
                      style={{ fontSize: 10.5, padding: '2px 8px' }}>{'去练 ›'}</button>
                  </span>
                </div>
                <Bar pct={s.mastery} color={s.mastery >= 80 ? 'linear-gradient(135deg,#10b981,#34d399)' : s.mastery < 50 ? 'linear-gradient(135deg,#f59e0b,#fbbf24)' : undefined} />
              </div>)}
            {!Object.keys(stats.mastery || {}).length && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {'暂无数据 — '}
              {onGo
                ? <button className="kg-navbtn" onClick={() => onGo('practice')} style={{ fontSize: 11, padding: '3px 10px' }}>去「刷题」开练 ›</button>
                : '去「刷题」开练'}
            </div>}
          </Card>
          {/* v1.7 数据总览：题库规模 + 申论/模考战绩 */}
          {extra ? <Card title="资源总览">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 10 }}>
              <Stat v={extra.paperTotal || 0} l="真题卷总数" color={C_BRAND} />
              <Stat v={extra.essayPapers || 0} l="申论套卷" color="#8b5cf6" />
              <Stat v={extra.xingcePapers || 0} l="行测套卷" color="#0ea5e9" />
              <Stat v={(extra.essayCount || 0)} l="申论已练" color={C_SUCCESS} />
              <Stat v={(extra.avgEssay || 0) + '%'} l="申论均分率" color={C_WARN} />
              <Stat v={(extra.examCount || 0)} l="模考场次" color={C_DANGER} />
              <Stat v={(extra.avgExam || 0) + '%'} l="模考均分率" color="#14b8a6" />
              <Stat v={(stats.wrong && stats.wrong.open) || 0} l="待消灭错题" color="#dc2626" />
            </div>
          </Card> : null}
        </div>
      )
    }

    /** 刷题视图：useState 在组件自身；父层 key 保证换题干净重挂载（R9 根治点） */
    /**
     * 刷题视图（v1.7 重写）：自管数据 + 完整判分反馈。
     * 修复：v1.6 提交后只 setTick 重挂载，用户看不到对错/解析（「刷题有问题」的根因）。
     * 现流程：选模块 → 抽题 → 作答 → 提交并**就地展示判分+解析** → 下一题。
     */
    interface NativePracticeViewProps {
      api: ViewApi; onGoWrongbook: any; initialModule?: any
      /**
       * 视图跳转（cycle-75 BL-UI-14）：父层 `client.tsx:167` **早已注入** `onGo: go`，
       * 但组件 props 未声明也未解构 → 空态无法给「去题库管理」去路。
       * 这里补上声明（父层零改动，纯消费既有能力）。
       */
      onGo?: (view: string, params?: any) => void
      /** cycle-49：SRS 回炉深链——错题本「🔁 SRS 回炉」传入，强制进入错题优先模式 */
      initialSrs?: boolean
      /** cycle-63：「练此知识点」深链——统一题库跳转时传入，挂载即按考点抽一题 */
      initialKadian?: string
  /** cycle-67：细分题型深链——专题-行测频道点题型时传入，挂载即开一张该题型的卷 */
  initialCategory?: string
    }
    export function NativePracticeView({ api, onGoWrongbook, onGo, initialModule = '', initialSrs, initialKadian = '', initialCategory = '' }: NativePracticeViewProps) {
      /**
       * cycle-73 BL-API-13：模块清单改由共享事实源派生。
       *
       * 原来这里手写一份，且顺序是「判断推理优先」——与服务端考纲顺序
       * （政治理论→常识判断→言语→数量→判断→资料）**不一致**，
       * 于是练习页模块卡顺序与统计面板/排程的模块顺序长期对不上。
       * 客户端不能 import `adapters/repoData.ts`（它引 node:fs，会把 fs 拉进浏览器
       * bundle 且违反 SMOKE-KERNEL-01），所以事实源必须放在零依赖的 shared 层。
       */
      const MODULES = xingceModules()
      /**
       * cycle-66（用户要求「改为每次固定几道答题卷」）：一轮练习 = 固定 N 题的一张卷。
       * SRS 回炉与随机抽题**同一口径**（都抽 N 题），差别只在「怎么选这 N 题」。
       * N=10：一次坐下能做完，又不至于每题都要回模块页重开。
       */
      const PAPER_SIZE = 10
      const [module, setModule] = React.useState(initialModule || '')
      // cycle-49：initialSrs 显式传入时以其为准（undefined → 保留默认 true）。
      // 修复 wrongbook 传 {srs:1} 但此处恒 true 的死参——用户切随机后从错题本跳回，
      // 现在能强制回到 SRS 回炉态。
      const [srs, setSrs] = React.useState(initialSrs === undefined ? true : !!initialSrs)
      const [q, setQ] = React.useState(null)
      const [sel, setSel] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      // BL-BIZ-04：判分失败态（此前 try/finally 无 catch → 失败静默、用户「点了没反应」）
      const [submitErr, setSubmitErr] = React.useState(null)
      const [stat, setStat] = React.useState({ done: 0, right: 0 })
      // cycle-15：专项刷题记忆（上次练到 xx 的 xx 题；hook 数恒定，R9）
      const { data: memData, loaded: memLoaded, save: memSave } = useKgMem(api, 'practice')
      const [memOff, setMemOff] = React.useState(false)
      const remember = (question: any, mod: any) => { if (question) memSave({ module: mod || module || '', question }) }

      const queueRef = React.useRef([])   // 单一数据源：剩余题队列
      const [queueLen, setQueueLen] = React.useState(0)
      /** cycle-66：本卷固定题数（抽题时确定；答完即交卷，不自动续抽） */
  const [paperTotal, setPaperTotal] = React.useState(0)
  /**
   * 空态降级信息（cycle-75 BL-UI-14）：`{hint, ingesting}` 或 null。
   * 用于把服务端的诚实降级原因透给用户，而不是让他看通用空态猜。
   */
  const [emptyInfo, setEmptyInfo] = React.useState(null as any)
  /**
   * SRS 调度口径（cycle-80 BL-UI-16）：`{dueBased, dueCount, pendingCount}` 或 null。
   * 仅回炉卷有值——让用户知道「这次是真到期」还是「提前复习」。
   */
  const [srsInfo, setSrsInfo] = React.useState(null as any)
  /**
   * 抽题配额透出口径（cycle-80 BL-UI-16）：`{requested, got, capped, available}` 或 null。
   * 仅当实得 < 请求时才非 null——让用户分辨「库里就这么多」与「被上限截断」。
   */
  const [quotaInfo, setQuotaInfo] = React.useState(null as any)

      const takeNext = () => {
        const rest = queueRef.current.slice(1)
        queueRef.current = rest
        setQueueLen(rest.length)
        setQ(rest[0] || null)
        setSel(null)
        setResult(null)
        remember(rest[0], module)   // cycle-15：翻题即记忆（写「上次练到」）
      }

      const draw = React.useCallback(async (mod: any, useSrs: any, cat?: any) => {
        /**
         * cycle-66：`draw` 现在语义 = **开一张新卷**（固定 N 题）。
         * 原实现开头有「队列还有题 → takeNext() 复用」，那会让「再来一张」变成「下一题」，
         * 用户永远开不了新卷。卷内前进由 `takeNext` 单独负责（见「下一题 →」按钮）。
         */
        // cycle-46（用户确认项②·抽题器收敛）：practice 切到**纯池端点** /api/pool/questions
        //（分层配额 L0 材料组/L1 带图/L2 五维/L3 普通——确定性保障），替代旧 /api/questions
        //（池优先+目录回落双轨）。形状实测：池对象是旧对象超集且同形字段全兼容，
        // SRS 回炉语义由前端 useSrs 走 /api/questions?sort=srs 保留（池端点无错题本语义）。
        //
        // cycle-66（用户要求「改为每次固定几道答题卷」）：抽题即**一张固定 N 题的答题卷**，
        // SRS 与随机抽题同一口径（都走下面同一个 count）。答完这张卷的最后一题 → 提示交卷/再抽一张，
        // 不再「答完一题自动续抽」——那样用户永远不知道这一轮有多少题、什么时候算结束。
        // N 取 10：一次坐下能做完，又不至于每题都要重新点「开始」。
        //
        // cycle-67（用户报「点细分题型没跳到刷题页」）：新增 `cat` 参数——按**题型**刷题。
        // 专题-行测频道的细分题型（片段阅读/法律常识/逻辑判断…）现在直接落到本视图，
        // 带 category 抽一张该题型的卷（而不是把用户丢进「统一题库」的检索页）。
        const catQ = cat ? '&category=' + encodeURIComponent(cat) : ''
        const url = useSrs
          ? '/questions?module=' + encodeURIComponent(mod || '判断推理') + '&count=' + PAPER_SIZE + '&sort=srs'
          : '/pool/questions?module=' + encodeURIComponent(mod || '判断推理') + '&count=' + PAPER_SIZE + catQ
        const data = await api(url)
        const list = data.questions || []
        /**
         * cycle-75 BL-UI-14：抽不到题时**保留服务端的降级信息**，不再静默清空。
         *
         * ── 收敛前的缺陷（诚实降级 ≠ 死路 的铁律被违反）──
         *   服务端在池未就绪/域未入库时会返回 `{questions:[], hint, ingesting, error}`
         *   （`http.ts` 的 `/api/questions` 分支专门透出 `hint: g.hint || out.error`），
         *   但这里只取 `data.questions` 就 `return`，**hint 被丢弃**——
         *   用户看到的是通用空态「该模块暂无题目，试试其他模块」，
         *   完全不知道「只是题库没装/正在入库」，也无从修复。
         *   这与 cycle-32「主观题降级必须给跳过按钮」、BL-UI-12「自动恢复」同族：
         *   降级可以，**必须回答用户下一步怎么走**。
         *
         * 落法：把 hint/ingesting/error 存进 state，空态卡按它分流给去路
         * （去题库管理 / 稍后重试 / 换模块）。
         */
        if (!list.length) {
          queueRef.current = []; setPaperTotal(0); setQueueLen(0); setQ(null)
          setEmptyInfo({
            hint: String((data && (data.hint || data.error)) || ''),
            ingesting: !!(data && (data.ingesting || (data.ready === false))),
          })
          return
        }
        setEmptyInfo(null)
        queueRef.current = list
        // 本卷总题数（答题卡分母 + 「已答 x/N」进度口径）
        setPaperTotal(list.length)
        setQueueLen(list.length - 1)
        setQ(list[0])
        setSel(null)
        setResult(null)
        /**
         * cycle-80 BL-UI-16：**消费 SRS 调度口径字段**（此前服务端生产、客户端零引用）。
         *
         * ── 空转缺陷 ──
         *   BL-API-10 让回炉有了「到期优先 / 降级 FIFO」两层语义，并透出
         *   `srsDueBased` / `srsDueCount` / `srsPendingCount` 解释「这次为什么是这些题」。
         *   但**客户端从没读过它们**（全仓 grep client=0）——用户看到的回炉题
         *   与随机抽题长得一模一样，无从知道「是真到期该复习了」还是
         *   「一道都没到期，系统提前给你练」。
         *   这与 BL-PERF-05（stats 缓存建好无消费方）、BL-API-08（三件套生产了但
         *   UI 不读）是同族：**生产端加了字段，消费端没接线 = 等于没加**。
         *
         * ── 落法 ──
         *   仅当真是回炉（`mode==='retry'`）时记录；非回炉清空（不残留上一卷的口径）。
         */
        setSrsInfo(data && data.mode === 'retry' ? {
          dueBased: !!data.srsDueBased,
          dueCount: Number(data.srsDueCount || 0),
          pendingCount: Number(data.srsPendingCount || 0),
        } : null)
        /**
         * cycle-80 BL-UI-16：**消费透明化三件套**（`requested` / `capped` / `available`）。
         *
         * ── 空转缺陷 ──
         *   BL-API-08 给抽题加了 `{requested, capped, available}` 让「被截断」与
         *   「库里就这么多」不再同形（教训㊼：截断两侧各写一个数字）。服务端生产了，
         *   **UI 从没读过**（client grep = 0）——用户请求 10 题只拿到 3 题时，
         *   看不到「因为该模块只有 3 题」还是「被 50 上限截了」。
         *
         * ── 落法 ──
         *   只在**真的不足**时提示（实得 < 请求，且不是回炉卷——回炉的
         *   `available` 语义是采纳数，与库存无关，混进来会误导）。
         */
        const reqN = Number(data && data.requested)
        const gotN = Number(list.length)
        setQuotaInfo(
          Number.isFinite(reqN) && reqN > gotN && (data && data.mode !== 'retry')
            ? { requested: reqN, got: gotN, capped: !!(data && data.capped), available: Number(data && data.available) || gotN }
            : null,
        )
        remember(list[0], mod)   // cycle-15：抽题即记忆
      }, [api])

      // v1.7.1：从专题入口带 initialModule 进来时自动抽题（无需再点模块）
      const bootRef = React.useRef(false)
      React.useEffect(() => {
        if (bootRef.current || !initialModule) return
        bootRef.current = true
        draw(initialModule, true)
      }, [initialModule, draw])

      /**
       * cycle-67（用户报「点细分题型没跳到刷题页」）：`initialCategory` 深链——
       * 专题-行测频道的细分题型（片段阅读/法律常识/逻辑判断…）点进来**直接开一张该题型的卷**。
       *
       * 与 initialModule 的差异：模块是「六大模块之一」（判断推理），题型是更细的
       * category（片段阅读属于「言语理解与表达」模块）。两者可同时给出——此时
       * module 用于卷头展示、category 用于精确抽题。
       */
      const bootCatRef = React.useRef(false)
      React.useEffect(() => {
        const cat0 = String(initialCategory || '').trim()
        if (bootCatRef.current || !cat0) return
        bootCatRef.current = true
        /**
         * ⚠️ 必须同时置 `module`：模块选择页的判据是 `if (!module)`（见下方渲染分支），
         * 只设 category 而 module 仍为空 → 页面停在「选择练习模块」，
         * 用户点题型后看到的是模块列表（**这正是用户报「没跳转到刷题页面」的直接原因**）。
         * 题型归属模块的映射与后端池口径一致（片段阅读/逻辑填空→言语，图形推理→判断分析…）。
         */
        const CAT_MODULE: Record<string, string> = {
          图形推理: '判断推理', 逻辑判断: '判断推理', 定义判断: '判断推理', 类比推理: '判断推理',
          逻辑填空: '言语理解与表达', 片段阅读: '言语理解与表达', 语句表达: '言语理解与表达',
          数学运算: '数量关系', 资料分析: '资料分析',
          常识判断: '常识判断', 人文常识: '常识判断', 科技常识: '常识判断',
          法律常识: '常识判断', 政治常识: '常识判断', 思维策略: '数量关系',
        }
        const m0 = initialModule || CAT_MODULE[cat0] || '判断推理'
        setModule(m0)
        // 有 category 时用「随机」而非 SRS（题型精练语义，不掺错题回炉的到期队列）
        draw(m0, false, cat0)
      }, [initialCategory, initialModule, draw])

      /**
       * cycle-63：`initialKadian` 深链——「🗄 统一题库 → 练此知识点」直接跳到刷题页并按考点抽题。
       *
       * 背景：这条深链原指向已删除的「深度题库」分区（其视图带 initialKadian 能力）。
       * 分区删除后深链不能失效 → 能力下沉到 practice：挂载即调 /api/pool/by-kadian 取一题。
       * 与 practice 常规抽题的区别：按 kadian 精确命中（不是模块加权），且不排队（单题精练）。
       */
      // 债务清理：一次性深链取数迁 useApiData —— kadBootRef 决定单次 path（取过即锁空），
      // 取数取消防御由 hook 承担；拿到数据后的应用（queueRef + 5 set + remember）留纯 effect。
      const kadBootRef = React.useRef(false)
      const [kadBootPath, setKadBootPath] = React.useState(null)
      React.useEffect(() => {
        if (kadBootRef.current || !initialKadian) return
        kadBootRef.current = true
        setKadBootPath('/pool/by-kadian?kadian=' + encodeURIComponent(initialKadian) + '&count=1')
      }, [initialKadian])
      const { data: kadBootData } = useApiData(api, kadBootPath, [], { fallback: null })
      React.useEffect(() => {
        if (!kadBootData) return
        const dq = ((kadBootData as any).questions || [])[0] || null
        queueRef.current = dq ? [dq] : []
        setQueueLen(0)
        setQ(dq)
        setSel(null)
        setResult(null)
        if (dq) remember(dq, dq.module || '')
      }, [kadBootData])

      const submit = async () => {
        if (!q || !sel || busy) return
        setBusy(true)
        try {
          const r = await api('/check', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ question: q, answer: sel }),
          })
          setResult(r)
          setStat((st: any) => ({ done: st.done + 1, right: st.right + (r.isCorrect ? 1 : 0) }))
        } catch (e: any) {
          /**
           * ── BL-BIZ-04：判分失败必须让用户看见（UX 审计实测的静默失败）──
           *
           * 收敛前是 `try { … } finally { setBusy(false) }` —— **没有 catch**。
           * 网络异常（服务重启 / 宿主断连）时 Promise 拒绝无人接住：
           * 按钮文案从「判分中…」回到「提交判分」，页面毫无变化，
           * 用户唯一感受是「点了没反应」，于是反复点。这正是「静默失败」最典型的形态。
           *
           * 修法：置错误态（在题目卡下方渲染，带重试入口），并保留 busy 复位。
           */
          setSubmitErr(String((e && e.message) || e || '判分失败'))
        } finally { setBusy(false) }
      }

      // 模块选择面板
      if (!module) {
        return (
          <div>
            {/* cycle-15：记忆恢复横幅（带 initialModule 的专题直入不弹——显式意图优先） */}
            {(!initialModule && memLoaded && memData && memData.question && !memOff)
              ? <KgMemBanner
                  {...{ key: 'kgmem-practice' }}
                  data={memData}
                  text={'上次练到「' + (memData.module || '未记录模块') + '」· ' + String((memData.question && memData.question.stem) || '').slice(0, 26) + '…'}
                  onResume={() => {
                    const mq = memData.question
                    setModule(memData.module || '判断推理')
                    queueRef.current = [mq]   // 恢复队列=只含上次那题，「下一题」走正常抽题
                    setQueueLen(0)
                    setQ(mq)
                    setSel(null)
                    setResult(null)
                  }}
                  onDismiss={() => setMemOff(true)}
                />
              : null}
            <Card title="选择练习模块">
              <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
                <button style={{ ...KV_BTN, ...(srs ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setSrs(true)}>{'SRS 智能（错题回炉优先）'}</button>
                <button style={{ ...KV_BTN, ...(!srs ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setSrs(false)}>{'随机抽题'}</button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
                {MODULES.map(m2 => <div
                  key={m2} style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 14, cursor: 'pointer', textAlign: 'center' }}
                  onClick={() => { setModule(m2); queueRef.current = []; setQueueLen(0); draw(m2, srs) }}
                >
                  <div style={{ fontWeight: 800, fontSize: 13.5 }}>{m2}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{'点击开始'}</div>
                </div>)}
              </div>
            </Card>
            {stat.done > 0 ? <Card title="本次练习">
              <div style={{ fontSize: 13 }}>{'已答 ' + stat.done + ' 题 · 正确 ' + stat.right + ' 题 · 正确率 ' + Math.round(stat.right / stat.done * 100) + '%'}</div>
            </Card> : null}
          </div>
        )
      }

      // 题目为空
      if (!q) {
        /**
         * cycle-75 BL-UI-14：空态按**服务端降级原因**分流给去路（不再是通用猜谜）。
         *
         * 三档（与 `dataGate` 的 ingestMode 语义一一对应）：
         *   · 正在入库（ingesting）→ 「稍后点重试」+ 说明后台在装（对应 background 域）；
         *   · 未就绪且无 hint     → 「去题库管理安装/重建」（对应 sync 域或空库）；
         *   · 有 hint             → 原样显示 hint + 重试（服务端给的因最准）。
         * 共同保留「换模块」，因为换模块永远是有效去路。
         */
        const hint = emptyInfo && emptyInfo.hint
        const ingesting = !!(emptyInfo && emptyInfo.ingesting)
        return (
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <button style={KV_BTN} onClick={() => setModule('')}>{'换模块'}</button>
              {/* 重试：重新走 draw（成功后 emptyInfo 会被清空、题目进来） */}
              <button style={KV_BTN} onClick={() => { setEmptyInfo(null); draw(module, srs) }}>{'重新抽题'}</button>
              {/* 去题库管理：题库没装/池未建时的正解入口（onGo 由父层注入） */}
              {onGo ? <button style={KV_BTN} onClick={() => onGo('repos')}>{'去题库管理'}</button> : null}
            </div>
            <KgEmpty
              text={hint || (ingesting
                ? '题库正在后台入库，稍等片刻点「重新抽题」'
                : '该模块暂无题目：可能题库未安装，或统一题库尚未建立')}
              pad={40}
            />
            {/* 结构化说明（不是 role=alert——本面板禁用 alert 角色，见 render 守卫） */}
            {ingesting
              ? <div style={{ fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center', marginTop: -18 }} data-kg-empty-state="ingesting">
                  数据入库在后台进行（真题卷首次约 2-3 分钟），完成后本页会自动恢复
                </div>
              : <div style={{ fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center', marginTop: -18 }} data-kg-empty-state="not-ready">
                  若题库已安装，请到「题库管理」重建统一题库（首次建库需数十秒）
                </div>}
          </div>
        )
      }

      const answered = !!result
      const correct = answered && result.isCorrect
      // cycle-21（issue #1 用户旅程）：上游数据形态限制——2728 道图形推理题的选项
      // 在数据源里就是纯字母 A/B/C/D（选项图未随上游收录）。选项为纯字母时：
      // · 题干带图 或 题型是图形推理 → 选项图缺失提示（图形推理选项必然是图，不依赖 stem 占位）
      // · 旧错题回炉（图片修复前入库，stem 已被旧解析剥图）→ 历史数据提示
      // cycle-22：选项占位计数——含 kgimg:// 的选项不算「纯字母」（选项配图已恢复，不再误报降级提示）
      const optsVals = entries(q.options || {}).map(([L, t]) => String(t || '').trim())
      const optImgCount = optsVals.filter(v => v.includes('kgimg://')).length
      const lettersOnly = optsVals.length >= 4 && optsVals.every(v => /^[A-D]$/.test(v))
      const stemHasImg = String(q.stem || '').includes('kgimg://')
      const isTuxingType = /图形推理/.test(String(q.type || '')) && lettersOnly
      const legacyNoImg = !stemHasImg && /上图|如图|统计图|所示/.test(String(q.stem || ''))
      /**
       * cycle-37（BL-DATA-02 研究 31 §5 方案 A）：降级提示按**题干语义**分类，消掉误报。
       *
       * ── 问题 ──
       * 实测 1895 道图推题里「选项=纯字母」有 1573 道，但其中约 **44% 的题干根本
       * 没有描述图形**（是文字类题，选项本就是文字 ABCD）——对这些题提示
       * 「选项配图未收录」是**假告警**：它让用户以为数据有缺陷，实际一切正常。
       *
       * ── 判据 ──
       * 题干出现「四个选项/四个图形/问号处/呈现出…规律性」→ 选项必然是图形 → 真缺图，该提示；
       * 否则 → 选项无需配图 → **不提示**（不制造噪声）。
       * 这与教训㉖同族：「度量口径先问该维度对该对象是否成立」，不适用维度不进分母、
       * 也不产生告警文案。
       *
       * ⚠️ 若题干带图（stemHasImg）仍按原逻辑提示——题干有图说明题本身就是图形题，
       * 此时选项缺图是真实信息（用户需要知道「图只在题干里」）。
       */
      // 判据覆盖实测出现过的全部图推题干模板（研究 31 §3.1 的骨架频次表）：
      //   ① 从所给的四个选项中…（66/300）  ② 把下面的六个图形分为两类…（30/300）
      //   ③ 问号处 / 呈现规律性 / 下图为 / 展开图 等变体
      const stemDescribesFigure = /四个选项|四个图形|六个图形|问号处|呈现出.{0,6}规律|规律性|下图为|展开图|多面体|视图/.test(String(q.stem || ''))
      const needOptImgHint = lettersOnly && (stemHasImg || isTuxingType || stemDescribesFigure)
      return (
        <div style={{ maxWidth: 780 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
            <button style={KV_BTN} onClick={() => setModule('')}>{'模块'}</button>
            <span style={KV_TAG}>{q.module || module}</span>
            {q.type ? <span style={{ ...KV_TAG, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{q.type}</span> : null}
            {q.fromWrongBook ? <span style={{ ...KV_TAG, background: 'rgba(239,68,68,.12)', color: C_DANGER }}>{'错题回炉·箱' + q.box}</span> : null}
            {/*
              cycle-80 BL-UI-16：消费 SRS 调度口径（服务端此前生产、客户端零引用）。
              让用户知道「这次是真到期该复习」还是「一道都没到期，提前给你练」——
              两者都是合理行为，但用户有权知道区别（否则会以为间隔模型没生效）。
              字段全可选缺失降级：srsInfo 为 null 时不渲染。
            */}
            {srsInfo
              ? <span
                  data-kg-srs-due={srsInfo.dueBased ? '1' : '0'}
                  title={srsInfo.dueBased
                    ? `有 ${srsInfo.dueCount} 道已到复习期（按五箱间隔 1/2/3/7/15 天判定），优先回炉`
                    : `暂无到期错题；剩余 ${srsInfo.pendingCount} 道未到复习期，按最久未复习降级提前练习`}
                  style={{ ...KV_TAG, background: srsInfo.dueBased ? 'rgba(16,185,129,.14)' : 'rgba(148,163,184,.16)', color: srsInfo.dueBased ? '#059669' : 'var(--text-muted)' }}
                >{srsInfo.dueBased ? '到期回炉 · ' + srsInfo.dueCount + ' 道' : '提前复习 · ' + srsInfo.pendingCount + ' 道待到期'}</span>
              : null}
            {/*
              cycle-80 BL-UI-16：配额透明化提示。
              「本次卷只凑到 N 题」不该是谜——可能该模块题库就这么少（available 约束），
              也可能请求量被 50 上限截断（capped）。两者修法不同，用户有权知道。
            */}
            {quotaInfo
              ? <span
                  data-kg-quota-capped={quotaInfo.capped ? '1' : '0'}
                  title={quotaInfo.capped
                    ? `请求 ${quotaInfo.requested} 题，单次上限 50 题已截断；本卷实际凑到 ${quotaInfo.got} 题`
                    : `请求 ${quotaInfo.requested} 题，该模块题库只有 ${quotaInfo.available} 题可用，本卷凑到 ${quotaInfo.got} 题`}
                  style={{ ...KV_TAG, background: 'rgba(245,158,11,.14)', color: '#b45309' }}
                >{'本卷 ' + quotaInfo.got + '/' + quotaInfo.requested + ' 题' + (quotaInfo.capped ? '（上限截断）' : '（库存不足）')}</span>
              : null}
            <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)' }}>{'本次 ' + stat.done + ' 题 · 对 ' + stat.right}</span>
            {/* cycle-66：进度改为「第 x/N 题」——用户必须知道这张卷有多少题、还剩几题 */}
            <span style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>{'第 ' + Math.max(1, paperTotal - queueLen) + '/' + (paperTotal || queueLen + 1) + ' 题'}</span>
          </div>
          {/* cycle-25：QwZoomHost 整卡图片可放大。本仓 JSX 工厂（classic/preact 签名）不把 JSX children 折叠进
              attrs 类型校验（ui-kit Card 能用是因其 children? 可选），QwZoomHostProps.children 必填 → 显式传参 */}
          {/* cycle-28：四区对齐模考——队列即整卷（同卷资料分析题组连续抽取），材料区/切换区/答题卡区由 QwPaperMode 承担。
              当前题 = queueRef 队列首；判分交互经 selected/right/revealed 下传；提交判分按钮与反馈区留在容器之外（宿主职责）。
              注意：队列剩余题作为 questions 传入（答题卡四态=已答标记），当前题映射为 number→no。 */}
          <QwZoomHost children={
            <QwPaperMode
              mode="practice"
              questions={[
                ...queueRef.current.map((x: any) => ({
                  no: x.number, score: x.score, type: x.type, module: x.module || module,
                  source: x.source, exam: x.exam, year: x.year, region: x.region, paperFile: x.paperFile,
                  stem: x.stem, options: x.options, answer: x.correctAnswer || x.answer, analysis: x.analysis,
                  groupMaterial: x.groupMaterial || '',
                  groupMaterialNo: x.groupMaterialNo || 0,
                  // cycle-43（评审修复 issue #5 后果③）：透传五维标注——API 已供 dims、
                  // 共享卡 QwQuestionCard 已消费 q.dims，但本处组装练习卡时漏传 → 五维块不渲染。
                  dims: x.dims,
                })),
              ]}
              current={0}
              onJump={(i) => {
                // 跳转 = 重排队列头（保持既有 takeNext 单一数据源语义；i>0 时把前面的题移到队尾循环）
                const arr = queueRef.current.slice()
                if (i > 0 && i < arr.length) { const head = arr.splice(0, i); arr.push(...head); queueRef.current = arr; setQueueLen(arr.length - 1) }
                const nq = arr[0] || null
                setQ(nq); setSel(null); setResult(null)
                remember(nq, module)
              }}
              paperMeta={{ subject: q.module || module }}
              selected={sel}
              right={result ? (result.correctAnswer || result.answer || (q as any).correctAnswer) : undefined}
              revealed={!!result}
              disabled={!!result}
              onSelect={(L: string) => { if (!result) setSel(L) }}
            />
          } />
          {/* cycle-37：提示只在「选项真的应为图形」时出现（needOptImgHint）——
              实测约 44% 的纯字母题是文字题，对它们告警属假阳性（研究 31 §5）。 */}
          {needOptImgHint
            ? <div data-kg-optimg-hint="1" style={{ fontSize: 11.5, color: C_AMBER, background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.25)', borderRadius: 9, padding: '7px 10px', marginTop: 8 }}>
                {optImgCount > 0
                  ? 'ℹ 该题选项配图已在题库数据源中收录 ' + optImgCount + ' 个，其余选项为纯字母——请结合题干图与解析推理作答。'
                  : 'ℹ 本题选项为图形，题库数据源未收录选项图（上游限制）——请结合题干图与解析推理作答。'}
              </div>
            : null}
          {legacyNoImg && !lettersOnly
            ? <div style={{ fontSize: 11.5, color: 'var(--text-muted)', background: 'rgba(148,163,184,.08)', border: '1px dashed rgba(148,163,184,.3)', borderRadius: 9, padding: '7px 10px', marginTop: 8 }}>
                {'ℹ 该题引用了图表但题干未携带配图（修复前入库的历史错题，或原文即文字题）——可到「真题卷」查看原卷完整配图。'}
              </div>
            : null}
          {!answered ? (sel ? <button
            className="kg-navbtn on" disabled={busy}
            style={{ marginTop: 6, padding: '9px 22px', borderRadius: 10 }}
            onClick={() => { setSubmitErr(null); void submit() }}
          >{busy ? '判分中…' : '提交判分'}</button> : <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginTop: 6 }}>{'选择一个选项后提交'}</div>) : null}
          {/* BL-BIZ-04：判分失败必须可见（此前 try/finally 无 catch → 异常被吞，用户「点了没反应」） */}
          {submitErr ? <div data-kg-submit-err="1" style={{
            marginTop: 8, padding: '8px 12px', borderRadius: 8, fontSize: 12,
            background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', color: C_DANGER,
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          }}>
            <span>{'判分失败：' + submitErr}</span>
            <button className="kg-navbtn" style={{ marginLeft: 'auto' }}
              onClick={() => { setSubmitErr(null); void submit() }}>重试</button>
          </div> : null}
          {/* 判分反馈（v1.7 新增：这是此前缺失的关键环节；解析改由 QwQuestionCard 第 6 段呈现，此处保留对错结论与导航） */}
          {answered ? <Card title={correct ? '回答正确' : '回答错误'}>
            <div style={{ display: 'flex', gap: 10, marginBottom: 10, fontSize: 12.5, flexWrap: 'wrap' }}>
              <span style={{ color: correct ? C_SUCCESS : C_DANGER, fontWeight: 700 }}>{'你的答案 ' + sel}</span>
              <span style={{ color: C_SUCCESS, fontWeight: 700 }}>{'正确答案 ' + q.correctAnswer}</span>
              {result.wrongEvent ? <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.12)', color: C_BRAND }}>
                {result.wrongEvent.type === 'mastered' ? '错题已掌握' : result.wrongEvent.type === 'promoted' ? '升箱至 ' + result.wrongEvent.box : '已入错题本'}</span> : null}
            </div>
            {/* cycle-25：解析改由 QwQuestionCard 第 6 段呈现；无解析题的诚实占位保留（旧文案契约，render 提交后断言锚定） */}
            {!q.analysis ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{'该题无解析'}</div> : null}
            <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
              {/**
               * cycle-66（用户要求「每次固定几道答题卷」）：本卷答完 → 提示交卷 + 再来一张；
               * 未答完 → 「下一题」在这张卷内前进（不跨卷续抽，用户知道边界在哪）。
               */}
              {queueLen > 0
                ? <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '8px 18px' }} onClick={() => takeNext()}>{'下一题 '}</button>
                : <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#10b981,#059669)', color: '#fff', border: 0, padding: '8px 18px' }} onClick={() => draw(module, srs)}>{'本卷已答完 · 再来一张'}</button>}
              <button style={KV_BTN} onClick={() => { setSel(null); setResult(null) }}>{'重答本题'}</button>
              {onGoWrongbook ? <button style={KV_BTN} onClick={onGoWrongbook}>{'去错题本'}</button> : null}
            </div>
            {/* 本卷完成横幅：明确「这一轮结束」，而不是让用户以为还要无限答下去 */}
            {queueLen === 0 ? <div style={{ marginTop: 10, padding: '8px 12px', background: 'rgba(16,185,129,.1)', borderRadius: 8, fontSize: 12, color: '#059669' }}>
              {'本卷（' + paperTotal + ' 题）已完成：答对 ' + stat.right + '/' + stat.done + ' 题' + (stat.done > stat.right ? '，错题已入错题本' : '')}
            </div> : null}
          </Card> : null}
        </div>
      )
    }

    /**
     * 纸质刷题记录补录（cycle-21 H5 · issue #3 第一阶段）
     * 四步旅程：① 题干关键词搜候选 → ② 展示题干/选项/来源供核对 →
     * ③ 补录 对/错/结果未知（可选书名页码/原始日期）→ ④ 批次撤销（环形 30）。
     * 纪律：历史补录不进「今日新刷」（服务端统计隔离）；重复补录=冲突提示；可整批撤销。
     */
    interface KgHistoryImportProps { api: ViewApi }
    function KgHistoryImport({ api }: KgHistoryImportProps) {
      const [kw, setHikw] = React.useState('')
      const [results, setHiResults] = React.useState(null)     // 搜索结果
      const [picks, setHiPicks] = React.useState({})           // sig → {question, result}
      const [srcNote, setHiSrc] = React.useState('')           // 书名/页码（可选）
      const [happenedAt, setHiDate] = React.useState('')       // 原始作答日期（可选）
      const [msg, setHiMsg] = React.useState(null)             // {ok, text}
      const [batches, setHiBatches] = React.useState(null)
      const [busy, setHiBusy] = React.useState(false)

      const loadBatches = React.useCallback(() => {
        api('/history/batches').then((d: any) => setHiBatches(d)).catch(() => setHiBatches(null))
      }, [api])
      React.useEffect(() => { loadBatches() }, [loadBatches])

      const doSearch = async () => {
        if (!kw.trim()) return
        setHiBusy(true)
        try {
          const d = await api('/history/search?q=' + encodeURIComponent(kw.trim()) + '&limit=12')
          setHiResults(d && d.list ? d : { list: [] })
          setHiPicks({})
        } catch (e: any) { setHiMsg({ ok: false, text: '搜索失败: ' + ((e && e.message) || e) }) }
        finally { setHiBusy(false) }
      }

      const pick = (item: any, result: string) => {
        setHiPicks((p: any) => {
          const next = Object.assign({}, p)
          if (result === 'none') delete next[item.contentSig]
          else next[item.contentSig] = { question: item, result, contentSig: item.contentSig }
          return next
        })
      }

      const submit = async () => {
        const list = Object.values(picks)
        if (!list.length) { setHiMsg({ ok: false, text: '先在候选里标记对/错' }); return }
        setHiBusy(true)
        try {
          const entries = list.map((x: any) => ({
            contentSig: x.contentSig, question: x.question, result: x.result,
            source: srcNote.trim() || null, happenedAt: happenedAt || null,
          }))
          const r = await api('/history/entries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entries, source: srcNote.trim() || null }) })
          if (r && r.error) { setHiMsg({ ok: false, text: r.error }) }
          else {
            setHiMsg({ ok: true, text: '已补录 ' + r.accepted + ' 题（批次 ' + String(r.batchId || '').slice(0, 12) + '）'
              + (r.conflicts && r.conflicts.length ? ' · 冲突跳过 ' + r.conflicts.length + ' 题' : '')
              + (r.rejected && r.rejected.length ? ' · 无效 ' + r.rejected.length + ' 题' : '')
              + ' · 错题已进错题本（历史练习不计入今日新刷）' })
            setHiPicks({}); setHiResults(null); setHikw(''); setHiSrc(''); setHiDate('')
            loadBatches()
          }
        } catch (e: any) { setHiMsg({ ok: false, text: '补录失败: ' + ((e && e.message) || e) }) }
        finally { setHiBusy(false) }
      }

      const undoBatch = async (id: string) => {
        setHiBusy(true)
        try {
          const r = await api('/history/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batchId: id }) })
          setHiMsg(r && r.error ? { ok: false, text: r.error } : { ok: true, text: '已撤销批次：移除 ' + (r.removedHistory || 0) + ' 条历史 + ' + (r.removedWrong || 0) + ' 条错题' })
          loadBatches()
        } catch (e: any) { setHiMsg({ ok: false, text: '撤销失败: ' + ((e && e.message) || e) }) }
        finally { setHiBusy(false) }
      }

      const pickList = Object.values(picks)
      return (
        <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'save', decorative: true }), ' 纸质刷题补录（把纸上的对错记进系统）']}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
            {'① 输入题干关键词搜现有题库 ② 核对候选（题干/选项/来源）③ 标记 已做对/已做错/结果未知 ④ 保存（错题自动进错题本，同批次可撤销）。原始日期未知可留空。'}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            <input
              value={kw} onChange={(e: any) => setHikw(e.target.value)} onKeyDown={(e: any) => { if (e.key === 'Enter') doSearch() }}
              placeholder="题干关键词，如「林产品出口」「模态命题」"
              style={{ flex: '1 1 260px', padding: '7px 11px', borderRadius: 9, border: '1.5px solid rgba(148,163,184,.35)', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
            <button style={{ ...KV_BTN, padding: '7px 14px' }} onClick={doSearch} disabled={busy}>{busy ? '…' : [React.createElement(KgIcon, { key: 'ic', name: 'search', decorative: true }), ' 搜索候选']}</button>
          </div>
          {/* ② 核对候选 */}
          {results ? <div style={{ marginBottom: 8 }}>
            {results.list && results.list.length
              ? results.list.map((it: any) => {
                  const picked = picks[it.contentSig]
                  const stemPlain = String(it.stem || '').slice(0, 110)
                  return (
                    <div key={it.contentSig} style={{ border: '1.5px solid ' + (picked ? C_BRAND : 'rgba(148,163,184,.25)'), borderRadius: 10, padding: '9px 11px', marginBottom: 6, background: picked ? 'rgba(99,102,241,.05)' : 'transparent' }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                        <span style={KV_TAG}>{it.module || ''}</span>
                        {it.matchSource ? <span style={{ ...KV_TAG, fontSize: 9.5 }}>{it.matchSource === 'naoku' ? '深度题库' : '真题库'}</span> : null}
                        {it.year ? <span style={{ ...KV_TAG, fontSize: 9.5 }}>{String(it.year)}</span> : null}
                        {picked ? <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.12)', color: 'var(--text-brand,#4338ca)', fontSize: 9.5 }}>{'已标记: ' + (picked.result === 'right' ? '做对' : picked.result === 'wrong' ? '做错' : '结果未知')}</span> : null}
                      </div>
                      <div style={{ fontSize: 12, lineHeight: 1.6 }}>{stemPlain + (String(it.stem || '').length > 110 ? '…' : '')}</div>
                      <div style={{ display: 'flex', gap: 5, marginTop: 6, flexWrap: 'wrap' }}>
                        <button style={{ ...KV_BTN, fontSize: 10.5, ...(picked && picked.result === 'right' ? { background: 'rgba(16,185,129,.14)', color: '#059669', borderColor: C_SUCCESS } : {}) }} onClick={() => pick(it, 'right')}>{'已做对'}</button>
                        <button style={{ ...KV_BTN, fontSize: 10.5, ...(picked && picked.result === 'wrong' ? { background: 'rgba(239,68,68,.14)', color: '#dc2626', borderColor: C_DANGER } : {}) }} onClick={() => pick(it, 'wrong')}>{'已做错'}</button>
                        <button style={{ ...KV_BTN, fontSize: 10.5, ...(picked && picked.result === 'unknown' ? { background: 'rgba(245,158,11,.14)', color: C_AMBER, borderColor: C_WARN } : {}) }} onClick={() => pick(it, 'unknown')}>{'? 结果未知'}</button>
                      </div>
                    </div>
                  )
                })
              : results.hint && results.ready === false
                // 研究 R-C：通道级可解释性——池未就绪/入库中由服务端给出去路与状态，不误报「换个关键词」
                ? <div data-kg-import-hint="unready" style={{ fontSize: 12, color: C_AMBER, padding: '10px 0', lineHeight: 1.7 }}>
                    {'' + String(results.hint)}
                    {results.ingesting ? <span style={{ marginLeft: 6, color: 'var(--text-muted)' }}>（数据入库中，稍后重试即可）</span> : null}
                  </div>
                : <div data-kg-import-hint="nomatch" style={{ fontSize: 12, color: 'var(--text-faint)', padding: '10px 0' }}>
                    {results.hint ? String(results.hint) : '未找到含该关键词的题目——换个更短的关键词试试'}
                  </div>}
          </div> : null}
          {/* ③ 补录附加信息 + 提交 */}
          {pickList.length ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', padding: '8px 10px', borderRadius: 10, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-brand,#4338ca)' }}>{'待补录 ' + pickList.length + ' 题'}</span>
            <input value={srcNote} onChange={(e: any) => setHiSrc(e.target.value)} placeholder="纸质来源（书名·页码，可选）" style={{ flex: '1 1 180px', padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(148,163,184,.3)', fontSize: 11, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
            <input value={happenedAt} onChange={(e: any) => setHiDate(e.target.value)} placeholder="原始作答日期 YYYY-MM-DD（可选）" style={{ flex: '1 1 180px', padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(148,163,184,.3)', fontSize: 11, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
            <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, fontWeight: 700, padding: '6px 14px' }} onClick={submit} disabled={busy}>{busy ? '保存中…' : [React.createElement(KgIcon, { key: 'ic', name: 'save', decorative: true }), ' 保存补录']}</button>
          </div> : null}
          {msg ? <div style={{ fontSize: 11.5, marginTop: 8, color: msg.ok ? '#059669' : '#dc2626' }}>{(msg.ok ? '' : '') + msg.text}</div> : null}
          {/* ④ 批次台账 + 撤销 */}
          {batches && batches.importedTotal > 0
            ? <div style={{ marginTop: 10, borderTop: '1px dashed rgba(148,163,184,.2)', paddingTop: 8 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 5 }}>{'累计补录 ' + batches.importedTotal + ' 题 · 近 ' + (batches.batches || []).length + ' 批（可撤销窗口 30 批）'}</div>
                {(batches.batches || []).slice(0, 5).map((b: any) => <div key={b.batchId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 10.5, color: 'var(--text-muted)', padding: '2px 0' }}>
                  <span style={{ fontFamily: 'monospace' }}>{String(b.batchId).slice(0, 14)}</span>
                  <span>{b.count + ' 题'}</span>
                  {b.source ? <span>{'· ' + String(b.source).slice(0, 24)}</span> : null}
                  <button style={{ ...KV_BTN, fontSize: 9.5, marginLeft: 'auto', color: '#dc2626', borderColor: 'rgba(239,68,68,.4)' }} onClick={() => undoBatch(b.batchId)} disabled={busy}>{'撤销此批'}</button>
                </div>)}
              </div>
            : null}
        </Card>
      )
    }

    /**
     * cycle-24 P0-1 取数下沉：错题本视图自治 fetch（原 props.data.wb 由父层拉取下发）。
     * 窄 props = { api }；单端点 /wrong 自取，hook 链恒定：useState×3 + useEffect×1。
     */
/**
 * ── BL-BIZ-10：补 `onGo` 声明（父层一直在注入，此处未声明 = 死参数）──
 *
 * `onGoPractice` 是「SRS 回炉」的专用快捷通道（带 srs:1 参数）；
 * `onGo` 是通用跳转，用于空态「去刷题」与模块深链。两者并存不冲突：
 * 回炉走专用口（语义精确），普通练习走通用口（可带 module 参数）。
 */
interface NativeWrongbookViewProps { api: ViewApi; onGoPractice?: any; onGo?: (view: string, params?: any) => void }
    /**
     * NativeWrongbookView — 错题本工作台（cycle-33 issue#3 完善重写）
     * 新增：① 模块/状态筛选条 ② 「SRS 回炉」跳刷题（srs=1 直达回炉抽题）
     *       ③ 内嵌纸质补录卡（KgHistoryImport 复用——用户收「错题已进错题本」提示后
     *          回错题本能直接再补录，不再要去深度题库页找入口）④ 条目展开全文。
     * 保留：统计双卡 / SRS 箱位 / 出处标签 / mastered 灰化（cycle-21 形态不变）。
     */
export function NativeWrongbookView({ api, onGoPractice, onGo }: NativeWrongbookViewProps) {
      // 债务清理：单端点取数迁 useApiData（与旧手写 effect 逐字等价——cancelled 防御 +
      // err 收敛 + loading 语义；/wrong 不返回 {error}，故 d.error 分支不会误伤，srs.ts:211）。
      // 纪律：hook 全在顶部 + 早退在最后一个 hook 之后（R9/C24-2）。
      /**
       * cycle-77 BL-UI-15：**移除错题**入口（此前完全没有）。
       *
       * ── 缺陷 ──
       *   `/api/wrong/remove` 服务端健在（`srs.ts`，含库侧同步删除——
       *   否则「库优先读路径」会立刻把删掉的题读回来），但**原生错题本没有删除按钮**，
        *   只有 legacy SPA（`ui/index.html`，已于 v1.45.0 移除）在调。于是：
       *     · 误收的错题（错点、补录选错）永久留着，只能靠 300 容量环形自然淘汰；
       *     · 「错题本 = 复习工作台」名不副实（工作台不能清理）；
       *     · 容量淘汰规则是「先淘汰已掌握再淘汰最旧」——用户无法主动腾位置。
       *
       * ── 设计取舍 ──
       *   · **二次确认**：删除是不可撤销的（服务端硬删 `wrong_book` 行 + JSON 过滤），
       *     单击即删会让手滑变成数据丢失。用「点击 → 变成确认态 → 再点才删」的两步，
       *     不用 `window.confirm`（宿主内嵌环境里原生弹窗体验割裂，且 render 测试难覆盖）。
       *   · **删后重取**：`wbTick` 参与 `useApiData` 的 deps——教训「永久 spinner」：
       *     清了数据但 effect 不重跑 = 界面停在旧值/空态。
       *   · **失败不假装成功**：移除请求失败时显示错误文案并**不**把条目从列表里抹掉。
       */
      const [wbTick, setWbTick] = React.useState(0)
      const [confirmSig, setConfirmSig] = React.useState('')   // 进入二次确认态的条目
      const [rmBusy, setRmBusy] = React.useState('')
      const [rmErr, setRmErr] = React.useState('')
      const { data: wb, loading, err, reload: reloadWb } = useApiData(api, '/wrong', [wbTick])
      const [modFilter, setModFilter] = React.useState('')
      const [stateFilter, setStateFilter] = React.useState('all')
      const [expanded, setExpanded] = React.useState({})   // sig → 展开全文
      const [importOpen, setImportOpen] = React.useState(false)
      if (loading) return <KgLoad flex />
      if (err || !wb) return <KgErr msg={err || '无数据'} label="错题本加载失败" onRetry={reloadWb} />
      const { wrong, summary } = wb as any
      /**
       * 移除一条错题（cycle-77 BL-UI-15）。
       * 服务端 `POST /api/wrong/remove {sig}` 同时删 JSON 与库行（否则库优先读路径会读回）。
       * 成功后自增 wbTick 触发重取；失败**保留条目**并显示原因（不做乐观删除）。
       */
      const removeWrong = async (sig: string) => {
        if (!sig || rmBusy) return
        setRmBusy(sig)
        setRmErr('')
        try {
          const r = await api('/wrong/remove', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sig }),
          })
          /**
           * 判定口径：服务端返回 `{removed, remaining, dbSynced}`。
           * `removed===0` 说明「本来就没有这条」（可能已在别处删除）——
           * 这不算失败，但也不该显示「已移除」，如实提示即可。
           */
          if (r && (r.error)) { setRmErr(String(r.error)); return }
          if (r && Number(r.removed) === 0) setRmErr('该错题已不存在（可能已在别处移除）')
          setConfirmSig('')
          setWbTick((k: number) => k + 1)
        } catch (e: any) {
          setRmErr('移除失败：' + String((e && e.message) || e))
        } finally {
          setRmBusy('')
        }
      }
      const tagStyle = { background: 'var(--tag-bg,#eef2ff)', color: 'var(--text-brand,#4338ca)', padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600 }
      // cycle-33 筛选：模块 chips（来源=条目里出现过的模块，确定性）+ 状态三态
      const modulesAll = Array.from(new Set<string>((wrong || []).map((w: any) => String(w.module || '未知')))).sort()
      const filtered = (wrong || []).filter((w: any) => {
        if (modFilter && String(w.module || '未知') !== modFilter) return false
        if (stateFilter === 'open' && w.mastered) return false
        if (stateFilter === 'mastered' && !w.mastered) return false
        return true
      })
      return (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12, marginBottom: 14 }}>
            <Stat v={(summary && summary.open) || 0} l="待消灭" color={C_DANGER} />
            <Stat v={(summary && summary.mastered) || 0} l="已掌握" color={C_SUCCESS} />
          </div>
          {/* cycle-33 工作台操作条：SRS 回炉入口 + 纸质补录折叠开关（错题本=复习工作台，不只展示） */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {onGoPractice ? <button
              style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, fontWeight: 700 }}
              onClick={() => onGoPractice({ srs: 1 })}
              data-kg-wb-srs="1"
              title="跳到刷题页的 SRS 智能回炉（未掌握错题最久未复习优先）"
            >{'SRS 回炉复习'}</button> : null}
            <button
              style={{ ...KV_BTN, ...(importOpen ? { background: 'rgba(99,102,241,.12)', borderColor: 'rgba(99,102,241,.5)', color: '#4f46e5', fontWeight: 700 } : {}) }}
              onClick={() => setImportOpen((v: any) => !v)}
              data-kg-wb-import="1"
            >{importOpen ? '收起纸质补录' : '纸质刷题补录'}</button>
            <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{(filtered || []).length + ' / ' + (wrong || []).length + ' 条'}</span>
            {/*
              cycle-77 BL-UI-15：移除失败/「本来就没有」的原因必须显示——
              否则用户点了「确认移除」却什么都没发生，是最难查的一类静默失败。
            */}
            {rmErr ? <span data-kg-wb-rm-err="1" style={{ fontSize: 10.5, color: C_DANGER }}>{rmErr}</span> : null}
          </div>
          {importOpen ? <div style={{ marginBottom: 14 }}><KgHistoryImport api={api} /></div> : null}
          {/* cycle-33 筛选条：模块 chips + 状态三态（cycle-44：chips 走 ui-kit 基建组件，
              active 态与配色由调用方声明——组件不做场景推断） */}
          <KgChips items={[
            { key: '', text: '全部模块', active: modFilter === '' },
            ...modulesAll.map((m: string) => ({ key: m, text: m, active: modFilter === m })),
          ]} onPick={k => setModFilter(k)} />
          {/* BL-BIZ-10：选中模块后可一键去练该模块（onGo 的通用跳转口；回炉另有专用口 onGoPractice） */}
          {onGo && modFilter ? <div style={{ marginTop: -6, marginBottom: 8 }}>
            <button className="kg-navbtn" data-kg-wb-go-practice={modFilter}
              title={'去刷题页专项练「' + modFilter + '」'}
              onClick={() => onGo('practice', { module: modFilter })}>
              {'去练「' + modFilter + '」›'}</button>
          </div> : null}
          <KgChips items={[['all', '全部'], ['open', '待消灭'], ['mastered', '已掌握']]
            .map(([k, label]: any) => ({ key: String(k), text: String(label), active: stateFilter === String(k),
              style: stateFilter === String(k) ? { background: 'linear-gradient(135deg,#f59e0b,#f97316)', color: '#fff', border: 0 } : {} }))}
            onPick={k => setStateFilter(k)} />
          {!(filtered || []).length && <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
      {/**
        * BL-BIZ-10：错题本空态必须给去路（业务审计 C32「降级≠死路」的延伸）。
        * 原为纯文本「错题本空空如也 — 保持！」——夸了一句就把用户晾在那儿。
        * 空错题本是好事，但用户此刻的意图是「继续练」，所以给「去刷题」。
        */}
      {!(wrong || []).length
        ? <span>
            错题本空空如也 — 保持！
            {onGoPractice ? <button className="kg-navbtn" data-kg-wb-empty-go="1"
              style={{ marginLeft: 10 }} onClick={() => onGoPractice({})}>去刷题保持手感</button> : null}
          </span>
        : '当前筛选无条目 — 试试放宽模块/状态筛选'}
          </div>}
          {(filtered || []).map((w: any) => <div key={w.sig} style={{ border: '1.5px solid rgba(148,163,184,.3)', borderRadius: 12, padding: '13px 15px', marginBottom: 9, background: 'var(--surface-card,#fff)', opacity: w.mastered ? .6 : 1 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
              <span style={tagStyle}>{w.module}</span>
              <span style={tagStyle}>{'错' + w.wrongCount + '次'}</span>
              {(w.source || w.exam) ? <span style={{ ...tagStyle, background: 'rgba(99,102,241,.1)', color: 'var(--text-brand,#4338ca)' }}>{'' + ([w.exam || w.paperFile, w.year].filter(Boolean).join(' · ') || w.module)}</span> : null}
              {w.fromImport ? <span style={{ ...tagStyle, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{'纸质补录'}</span> : null}
              <span title={'SRS 箱位 ' + w.box + '/5'} style={{ display: 'inline-flex', gap: 3 }}>{Array.from({ length: 5 }, (_, i) => <i key={i} style={{ width: 7, height: 7, borderRadius: '50%', background: i < w.box ? (w.mastered ? C_SUCCESS : C_BRAND) : 'rgba(148,163,184,.3)' }} />)}</span>
              {/*
                cycle-72 BL-API-10：**间隔档可见化**。
                此前界面上只有 5 个圆点，用户无法知道「箱位到底意味着什么」——
                五箱间隔（1/2/3/7/15 天）在服务端从未生效，UI 也就无从提示。
                现在服务端按间隔算 srsDueAt（内核 kgSrsDueAt 单一事实源），
                这里如实显示「箱 N · 每 X 天」与下次复习日期；已掌握/无 dueAt 显示占位。
                字段全可选缺失降级（旧数据无 srsDueAt → 只显示箱位，不臆造日期）。
              */}
              {!w.mastered && w.srsDueAt != null
                ? <span
                    style={{ ...tagStyle, background: kgSrsDue(w.srsDueAt) ? 'rgba(239,68,68,.12)' : 'rgba(148,163,184,.14)', color: kgSrsDue(w.srsDueAt) ? C_DANGER : 'var(--text-muted)' }}
                    title={'五箱间隔：第 ' + w.box + ' 箱 = 每 ' + kgSrsIntervalDays(w.box) + ' 天复习一次'}
                  >{kgSrsDue(w.srsDueAt) ? '已到期 · ' : '下次 ' + kgSrsDay(w.srsDueAt)}</span>
                : null}
              {w.mastered ? <span style={{ color: C_SUCCESS, fontSize: 11, fontWeight: 700 }}>{'已掌握'}</span> : null}
              {/*
                cycle-77 BL-UI-15：移除入口（二次确认，两步）。
                放在行尾而非条目底部——与其它元信息同一视觉行，不打断题干阅读。
              */}
              <button
                type="button"
                data-kg-wb-remove={w.sig}
                data-kg-wb-confirm={confirmSig === w.sig ? '1' : '0'}
                disabled={rmBusy === w.sig}
                onClick={() => {
                  if (confirmSig === w.sig) removeWrong(w.sig)
                  else { setRmErr(''); setConfirmSig(w.sig) }
                }}
                title={confirmSig === w.sig ? '再点一次确认移除（不可撤销）' : '从错题本移除这道题'}
                style={{
                  marginLeft: 'auto', ...KV_TAG, cursor: rmBusy === w.sig ? 'default' : 'pointer', border: 0,
                  background: confirmSig === w.sig ? 'rgba(239,68,68,.16)' : 'rgba(148,163,184,.14)',
                  color: confirmSig === w.sig ? C_DANGER : 'var(--text-muted)',
                  fontWeight: confirmSig === w.sig ? 700 : 600,
                }}
              >{rmBusy === w.sig ? '移除中…' : (confirmSig === w.sig ? '确认移除？' : '移除')}</button>
            </div>
            {/* cycle-33 条目展开：点题干全文切换（默认 66px 截断，长题干看不全） */}
            <div
              style={{ fontSize: 12.5, lineHeight: 1.65, maxHeight: expanded[w.sig] ? 'none' : 66, overflow: 'hidden', cursor: 'pointer' }}
              onClick={() => setExpanded((m: any) => ({ ...m, [w.sig]: !m[w.sig] }))}
              title={expanded[w.sig] ? '点击收起' : '点击展开全文'}
            >{w.stem}</div>
            {!expanded[w.sig] && String(w.stem || '').length > 90
              ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 3, cursor: 'pointer' }} onClick={() => setExpanded((m: any) => ({ ...m, [w.sig]: true }))}>{'… 展开全文'}</div>
              : null}
            {/**
              * ── BL-BIZ-15：错题详情必须可复盘（业务审计「只渲染 stem」）──
              *
              * `srs.ts` 入本时快照了 `options / correctAnswer / analysis`，
              * 而这里**只渲染 stem**——用户想复盘「我到底错在哪」，
              * 选项和解析都在数据里却看不见，只能回刷题页随缘再抽到这道题。
              *
              * 展开态补齐三项（只读不交互，不改变错题语义）：选项（标正确/你选的）、
              * 正确答案、解析（RichText 以支持 kgimg:// 题图）。
              * 字段全可选：旧快照无 options/analysis 时逐项降级，不臆造。
              */}
            {expanded[w.sig] ? (() => {
              const opts = w.options && typeof w.options === 'object' ? w.options : null
              const optKeys = opts ? Object.keys(opts) : []
              const right = w.correctAnswer != null ? String(w.correctAnswer).toUpperCase() : ''
              const mine = (w.userAnswer != null ? w.userAnswer : w.lastUserAnswer) != null
                ? String(w.userAnswer != null ? w.userAnswer : w.lastUserAnswer).toUpperCase() : ''
              return (
                <div data-kg-wb-detail={w.sig} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed rgba(148,163,184,.28)' }}>
                  {optKeys.length ? <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
                    {optKeys.map((k: string) => {
                      const isRight = !!right && String(k).toUpperCase() === right
                      const isMine = !!mine && String(k).toUpperCase() === mine
                      return (
                        <div key={k} data-kg-wb-opt={k} style={{
                          display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.55, padding: '3px 8px', borderRadius: 6,
                          background: isRight ? 'rgba(16,185,129,.10)' : (isMine ? 'rgba(239,68,68,.09)' : 'transparent'),
                          border: '1px solid ' + (isRight ? 'rgba(16,185,129,.30)' : (isMine ? 'rgba(239,68,68,.28)' : 'transparent')),
                        }}>
                          <span style={{ fontWeight: 700, color: isRight ? C_SUCCESS : (isMine ? C_DANGER : 'var(--text-muted)'), minWidth: 16 }}>{String(k).toUpperCase()}</span>
                          <span style={{ flex: 1, minWidth: 0 }}><RichText text={String(opts[k] == null ? '' : opts[k])} /></span>
                          {isRight ? <span style={{ fontSize: 10, color: C_SUCCESS, fontWeight: 700 }}>正确</span> : null}
                          {isMine && !isRight ? <span style={{ fontSize: 10, color: C_DANGER, fontWeight: 700 }}>你选的</span> : null}
                        </div>
                      )
                    })}
                  </div> : null}
                  {right ? <div style={{ fontSize: 12, marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>{'正确答案 '}</span>
                    <span style={{ color: C_SUCCESS, fontWeight: 700 }}>{right}</span>
                    {mine ? <span style={{ marginLeft: 10, color: 'var(--text-muted)' }}>{'你的答案 '}<span style={{ color: C_DANGER, fontWeight: 700 }}>{mine}</span></span> : null}
                  </div> : null}
                  {w.analysis
                    ? <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--text-secondary)' }}>
                        <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 3 }}>{'解析'}</div>
                        <RichText text={String(w.analysis)} />
                      </div>
                    : <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{'（该题未收录解析——上游数据限制，可到真题卷查看原卷）'}</div>}
                </div>
              )
            })() : null}
          </div>)}
        </div>
      )
    }
    /**
     * BL-UI-19：补 `onGo`。
     *
     * 收敛前接口只有 api，而数据不可用时的降级卡（下面 `if (!cats.ready)`）
     * 只渲染两行灰字「回落方案：用「统一题库」按规律检索，或「行测刷题」」——
     * **一个字都不是按钮**，用户点无可点。文案提到的两个视图在结构上无法跳转。
     * 这是 C32「降级≠死路」在图形推理专项上的直接违反。
     */
    interface NativeTuxingViewProps { api: ViewApi; onGo?: (v: string, params?: any) => void }
    /**
     * 图推列表单页量（客户端分页粒度）。
     *
     * 与服务端 `TUXING_PAGE_MAX=50` 是**两个不同的事实**，不可合并：
     *   · 服务端上限 = 硬边界（保护响应体积，越界即截断，由 `capped` 透出）；
     *   · 客户端页量 = 体验选择（首屏够快 + 「加载更多」节奏有人感）。
     * 20 的选择理由：首屏 20 张图的可视化加载感知约 1–2s（实测图均 <40KB），
     * 一次拉 50 会让首屏白等更久而无收益（用户一次只看一题）。
     * 纪律：客户端页量**必须 ≤ 服务端上限**，否则每次请求都被截断却以为取了 20+。
     */
    const TUXING_PAGE = 20
    export function NativeTuxingView({ api, onGo }: NativeTuxingViewProps) {
      const [cats, setCats] = React.useState(null)
      const [cat, setCat] = React.useState('')
      const [list, setList] = React.useState(null)
      const [idx, setIdx] = React.useState(0)
      const [sel, setSel] = React.useState('')
      const [revealed, setRevealed] = React.useState(false)
      const [stat, setStat] = React.useState({ done: 0, right: 0 })
      const [busy, setBusy] = React.useState(false)
      // BL-BIZ-07：图推题库加载失败态（原 try/finally 无 catch → 数据未装时页面静默）
      const [listErr, setListErr] = React.useState(null)
      // cycle-15：图形推理记忆（规律类型 + 题号 + idx；hook 数恒定，R9）
      const { data: memData, loaded: memLoaded, save: memSave } = useKgMem(api, 'tuxing')
      const [memOff, setMemOff] = React.useState(false)

      React.useEffect(() => {
        api('/tuxing/cats').then((d: any) => setCats(d)).catch(() => setCats({ ready: false, cats: [] }))
      }, [api])

      const load = React.useCallback(async (c: string, resumeIdx?: number) => {
        setBusy(true)
        setListErr(null)   // BL-BIZ-07：重试/切换类别先清旧错误，否则旧错会一直挂着
        try {
          /**
           * ── BL-API-26：改为「按需分页」而不是固定取 20 条 ──
           *
           * 收敛前恒 `limit=20`：界面上「3 / 354」的头像说明该规律下有 354 题，
           * 但翻到第 20 题后按钮变成「再来一组」→ 重新拉到**同样那 20 条**（同一 cat、
           * 同一 offset=0、服务端顺序稳定），于是第 21 题永远摸不到。
           * 用户可感知：题量大的规律类（如图形推理/数量规律，动辄上百题）实际只能练前 20 道。
           *
           * 现在：首屏取一页（20），末尾「加载更多」按 offset 追加下一页，
           * 直到 `offset+count >= total` 才真正取尽（按钮消失并如实提示已到末尾）。
           * 单页量仍受服务端 TUXING_PAGE_MAX=50 约束——这里用 20 是为了首屏够快，
           * 与上限无关（上限是服务端事实，客户端不重复声明）。
           */
          const d = await api('/tuxing/list?limit=' + TUXING_PAGE + (c ? '&cat=' + encodeURIComponent(c) : ''))
          setList(d)
          // cycle-15：记忆恢复路径——按上次的 idx 落位（clamp 到列表长度内；非恢复路径 idx=0）
          const ri = Number(resumeIdx) > 0 ? Math.min(Math.floor(Number(resumeIdx)), ((d && d.questions) || []).length - 1) : 0
          setIdx(ri < 0 ? 0 : ri)
          setSel('')
          setRevealed(false)
        } catch (e: any) {
          /**
           * ── BL-BIZ-07：图推列表加载失败不得静默（同族缺陷）──
           *
           * 收敛前 `try { … } finally { setBusy(false) }` 无 catch：
           * `/tuxing/list` 失败时（数据未安装 / 服务异常）页面停在 spinner 后回到原样，
           * 用户既看不到错误也看不到「去题库管理」的指路。
           * 图推是「必选包未装」时最常撞到的视图，这条静默尤其伤。
           */
          setListErr(String((e && e.message) || e || '图形推理题库加载失败'))
        } finally { setBusy(false) }
      }, [api])

      /**
       * 追加下一页（BL-API-26）。
       *
       * 独立函数而不是复用 load()：load 会重置 idx/sel/revealed（换类别语义），
       * 而「加载更多」必须**保留当前答题位置**（用户正看到第 12 题，不能跳回第 1 题）。
       * 两件事的语义不同，共用一个函数就必须加 mode 参数——那是把两套状态机塞进一个入口。
       */
      const loadMore = React.useCallback(async () => {
        if (!list || busy) return
        const cur = Array.isArray(list.questions) ? list.questions : []
        const have = cur.length
        const tot = Number(list.total) || 0
        if (have >= tot) return    // 已取尽：不发无意义请求
        setBusy(true); setListErr(null)
        try {
          const d = await api('/tuxing/list?limit=' + TUXING_PAGE + '&offset=' + have + (cat ? '&cat=' + encodeURIComponent(cat) : ''))
          const more = Array.isArray(d && d.questions) ? d.questions : []
          setList((prev: any) => {
            if (!prev) return prev
            /**
             * 去重（按 id）：服务端顺序稳定，理论上不该重叠；但若分页期间上游
             * 数据被重建，offset 会错位并可能重复下发同一题——重复题在练习里
             * 表现为「同一道题连着出两次」，比少几道更让人困惑。
             * 按 id 去重是廉价的确定性防线（不依赖服务端保证）。
             */
            const seen = new Set(((prev.questions as any[]) || []).map((x: any) => String(x.id)))
            const add = more.filter((x: any) => !seen.has(String(x.id)))
            return { ...prev, questions: ((prev.questions as any[]) || []).concat(add), count: (((prev.questions as any[]) || []).length + add.length) }
          })
          /**
           * ── 追加成功后**必须自动前进到新题**（本轮实测抓到的死路）──
           *
           * 首版只追加数据、不动 idx：用户正在第 20 题（本页最后一题）点「加载更多」，
           * 数据变成了 25 条、位置指示更新为「20 / 25」，但**页面仍停在第 20 题**，
           * 而第 20 题此刻已是「已重做」态（actionRow 只在本页末题时给「加载更多」）——
           * 加载完按钮消失、题号不动、下一题入口不存在 = **用户卡死，无路可走**。
           * 这正是 C32「降级/过渡≠死路」的同族：一个看似成功的动作把用户留在原地。
           *
           * 正解：追加到「至少有一条新题」后，立即落到第 `have` 条（= 原末题的下一题），
           * 并重置选择/揭示态（新题必须干净开始）。用户点「加载更多」的意图本就是
           * 「继续练下一题」，不是「把数据准备好然后自己找」。
           */
          if (more.length) {
            setIdx(have)
            setSel('')
            setRevealed(false)
          }
        } catch (e: any) {
          setListErr(String((e && e.message) || e || '加载更多失败'))
        } finally { setBusy(false) }
      }, [api, list, cat, busy])

      // cycle-15：翻题即记忆（写「上次练到 xx 类 · 第 N 题」；save 稳定引用，不引发循环）
      React.useEffect(() => {
        const cur = list && list.questions ? list.questions[idx] : null
        if (cur) memSave({ cat, catName: cur.catName || '', no: cur.no || 0, idx })
      }, [idx, list, cat, memSave])

      const q = list && list.questions ? list.questions[idx] : null

      if (!cats) return <KgLoad label="加载图形推理题库…" />

      /**
       * BL-BIZ-07：图推列表加载失败 → 显式错误 + 去题库管理出口。
       *
       * 收敛前该失败被 `try/finally` 吞掉（无 catch）：数据域未就绪或服务异常时，
       * 页面 spinner 转完回到原样，用户既看不到原因也没有去路。
       * 图推正是「必选包未安装」时最常撞到的视图，这条静默尤其伤。
       */
      if (listErr) {
        return (
          <div>
            <div data-kg-tuxing-err="1" style={{
              padding: '10px 14px', borderRadius: 10, fontSize: 12.5, marginBottom: 12,
              background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', color: C_DANGER,
            }}>{'图形推理题库加载失败：' + listErr}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="kg-navbtn" onClick={() => { setListErr(null); void load(cat) }}>重试</button>
              {onGo ? <button className="kg-navbtn" onClick={() => onGo('repos')}>去题库管理</button> : null}
            </div>
          </div>
        )
      }

      if (!cats.ready) {
        /**
         * BL-UI-19：**降级必须给可点的去路**（C32「降级≠死路」）。
         *
         * 收敛前这里只有两行灰字，文案里提到的「统一题库」「行测刷题」**都不是按钮**，
         * 组件 props 也没有 onGo → 结构上无法跳转 = 纯死路。
         * 顺带修正过期诊断文案：v9 之后图形推理数据走统一池 `source_extras`，
         * 不再是「assets/data.js 缺失」（`tuxingApi.ts` 早已改造）。
         */
        const ingest = !!cats.ingesting
        const hintText = String(cats.hint || '')
        return (
          <Card title="图形推理专项">
            <div style={{ fontSize: 13, color: C_WARN }}>
              {ingest ? '图形推理数据正在入库…' : 'gk-tuxing 数据尚未就绪'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, lineHeight: 1.7 }}>
              {hintText || (ingest
                ? '后台入库完成后本页会自动恢复，也可以稍后重新打开。'
                : '未安装 gk-tuxing 题库，或统一池尚未摄入该源。可先去题库管理安装，或用下面的替代入口。')}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              {onGo ? <button className="kg-navbtn" data-kg-tuxing-go="pool"
                onClick={() => onGo('pool', {})}>去统一题库</button> : null}
              {onGo ? <button className="kg-navbtn" data-kg-tuxing-go="practice"
                onClick={() => onGo('practice', { module: '判断推理' })}>去行测刷题</button> : null}
              {onGo ? <button className="kg-navbtn" data-kg-tuxing-go="repos"
                onClick={() => onGo('repos', {})}>去题库管理</button> : null}
            </div>
          </Card>
        )
      }

      // ── 分类选择页 ──
      if (!list) {
        return (
          <div>
            {/* cycle-15：记忆恢复横幅（一键回到「上次的规律类型 · 上次的题」） */}
            {(memLoaded && memData && memData.cat !== undefined && !memOff)
              ? <KgMemBanner
                  {...{ key: 'kgmem-tuxing' }}
                  data={memData}
                  text={'上次练到「' + (memData.catName || memData.cat || '未记录规律') + '」' + (memData.no ? ' · 第 ' + memData.no + ' 题' : '')}
                  onResume={() => { setCat(memData.cat || ''); load(memData.cat || '', Number(memData.idx) || 0) }}
                  onDismiss={() => setMemOff(true)}
                />
              : null}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10, marginBottom: 14 }}>
              <Stat v={cats.total} l="图形推理真题" color={C_BRAND} />
              <Stat v={cats.cats.length} l="规律类型" color="#8b5cf6" />
              <Stat v="13 类" l="按规律分类" color={C_SUCCESS} />
            </div>
            <Card title="选择规律类型（按题量排序）">
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                <button
                  style={{ ...KV_BTN, ...(cat === '' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
                  onClick={() => { setCat(''); load('') }}
                >{'全部 ' + cats.total}</button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
                {cats.cats.map((c: any) => <div
                  key={c.cat}
                  style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 14, cursor: 'pointer', textAlign: 'center' }}
                  onClick={() => { setCat(c.cat); load(c.cat) }}
                >
                  <div style={{ fontWeight: 800, fontSize: 14 }}>{c.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{c.count + ' 题'}</div>
                </div>)}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{busy ? '加载中…' : '点击规律类型开始专项练习'}</div>
            </Card>
          </div>
        )
      }

      // ── 答题页 ──
      /**
       * 两个不同口径的计数（BL-API-26）：
       *   · `loadedN` = **已下发**多少题（用户可翻范围的上界）；
       *   · `totalN`  = 该筛选下**真实总量**（服务端 total）。
       * 收敛前只有 `total`，被同时当作「位置分母」和「总题量」用，
       * 于是「3 / 354」在只加载 20 条时是错的（该 354 里 334 道翻不到）。
       */
      const loadedN = (list.questions || []).length
      const totalN = Number(list.total) || 0
      const remainN = Math.max(0, totalN - loadedN)
      const pct = stat.done ? Math.round(stat.right / stat.done * 100) : 0

      const header = (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
          <button style={KV_BTN} onClick={() => { setList(null); setSel(''); setRevealed(false) }}>{'换规律'}</button>
          <span style={KV_TAG}>{q.catName}</span>
          {q.src ? <span style={{ ...KV_TAG, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{q.src}</span> : null}
          {/**
           * 位置指示必须**同时**说明「本组位置」与「该类总量」，否则两个数字互相打架：
           *   · `idx+1 / loadedN` —— 用户当前在哪一题（可按「下一题」推进的范围）；
           *   · `已加载 loadedN / 共 totalN` —— 数据面（还有多少没拉下来）。
           * 收敛前只显示 `idx+1 / total`（如「3 / 354」），而实际只加载了 20 条 →
           * 用户翻到第 20 题就卡住，界面上却还写着 /354（教训㊼ 同族：
           * 「共多少」与「能翻多少」被混成同一个数字）。
           */}
          <span data-kg-tuxing-pos="1" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {(idx + 1) + ' / ' + loadedN}
            {loadedN < totalN ? '（已加载 ' + loadedN + ' · 共 ' + totalN + '）' : ''}
          </span>
          <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)' }}>{'本次 ' + stat.done + ' 题 · 对 ' + stat.right + (stat.done ? ' · ' + pct + '%' : '')}</span>
        </div>
      )

      // 选项（图片题：选项文字在题干图内，这里只给 A/B/C/D 按钮）
      const optRows = ['A', 'B', 'C', 'D'].map((L) => {
        const isRight = revealed && L === q.ans
        const isWrong = revealed && L === sel && L !== q.ans
        const chosen = !revealed && L === sel
        const border = isRight ? C_SUCCESS : isWrong ? C_DANGER : chosen ? C_BRAND : 'rgba(148,163,184,.3)'
        const bg = isRight ? 'rgba(16,185,129,.09)' : isWrong ? 'rgba(239,68,68,.08)' : chosen ? 'rgba(99,102,241,.08)' : 'transparent'
        const badge = isRight ? C_SUCCESS : isWrong ? C_DANGER : chosen ? C_BRAND : 'rgba(148,163,184,.15)'
        return (
          <div
            key={L}
            style={{ width: 54, height: 54, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px solid ' + border, background: bg, borderRadius: 12, cursor: revealed ? 'default' : 'pointer', fontWeight: 800, fontSize: 18, color: isRight || isWrong || chosen ? '#fff' : 'inherit' }}
            onClick={() => { if (!revealed) setSel(L) }}
          ><span style={{ background: badge, width: 40, height: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 10, color: isRight || isWrong || chosen ? '#fff' : 'inherit' }}>{L}</span></div>
        )
      })

      // 解析区（答案 + 思路 + 分析 + 陷阱）
      const dims: any[] = []
      if (revealed) {
        dims.push(<div key="ans" style={{ marginBottom: 10, padding: 12, background: q.ans === sel ? 'rgba(16,185,129,.08)' : 'rgba(239,68,68,.06)', borderRadius: 10 }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4, color: q.ans === sel ? C_SUCCESS : C_DANGER }}>
            {q.ans === sel ? '回答正确' : '回答错误（你选 ' + (sel || '—') + '）'}
          </div>
          <div style={{ fontSize: 12.5 }}>{'正确答案：' + q.ans + (q.fmt ? ' · ' + q.fmt : '')}</div>
        </div>)
        if (q.exp) dims.push(<div key="exp" style={{ marginBottom: 10, padding: 12, background: 'rgba(14,165,233,.06)', borderRadius: 10, borderLeft: '3px solid #0ea5e9' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: '#0ea5e9' }}>{'解题思路（本站原创）'}</div>
          <RichText text={q.exp} />
        </div>)
        if (q.acc) dims.push(<div key="acc" style={{ marginBottom: 10, padding: 12, background: 'rgba(139,92,246,.06)', borderRadius: 10, borderLeft: '3px solid #8b5cf6' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: '#8b5cf6' }}>{'图形分析'}</div>
          <RichText text={q.acc} />
        </div>)
        if (q.trap) dims.push(<div key="trap" style={{ padding: 12, background: 'rgba(245,158,11,.08)', borderRadius: 10, borderLeft: '3px solid #f59e0b' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: C_WARN }}>{'易错陷阱'}</div>
          <RichText text={q.trap} />
        </div>)
      }

      /**
       * 操作行（BL-API-26 重写）。
       *
       * 收敛前末尾按钮是「再来一组」→ `load(cat)` 重新拉**同样那 20 条**，
       * 第 21 题永远摸不到（见 load() 内注释）。现在三档分明：
       *   ① 组内还有未答题 → 「下一题」；
       *   ② 本页答完但服务端还有更多（loaded < total）→ 「加载更多（还剩 N 题）」；
       *   ③ 真的全部答完 → 「重新开始」并如实说明「已练完该类的 N 题」。
       * 关键纪律：**「加载更多」与「下一题」是不同动作**，不能被同一个按钮的
       * 文案切换糊在一起——用户需要知道点下去是翻页还是拉新数据。
       */
      const actionRow = revealed
        ? <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            {idx < (loadedN - 1)
              ? <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '8px 20px' }} onClick={() => { setIdx(idx + 1); setSel(''); setRevealed(false) }}>{'下一题 '}</button>
              : (remainN > 0
                ? <button data-kg-tuxing-more="1" disabled={busy} style={{ ...KV_BTN, background: 'linear-gradient(135deg,#0ea5e9,#22d3ee)', color: '#fff', border: 0, padding: '8px 20px', opacity: busy ? 0.6 : 1 }} onClick={() => loadMore()}>
                    {busy ? '加载中…' : ('加载更多（还剩 ' + remainN + ' 题）')}
                  </button>
                : <button data-kg-tuxing-restart="1" style={{ ...KV_BTN, background: 'linear-gradient(135deg,#10b981,#34d399)', color: '#fff', border: 0, padding: '8px 20px' }} onClick={() => load(cat)}>{'重新开始 '}</button>)}
            <button style={KV_BTN} onClick={() => { setSel(''); setRevealed(false) }}>{'重做本题'}</button>
          </div>
        : <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginTop: 10 }}>{sel ? '' : '先选一个答案'}</div>

      return (
        <div>
          {header}
          <Card title={'第 ' + q.no + ' 题 · ' + q.catName}>
            {/* cycle-21：图形推理题出处（gk-tuxing + 上游原始出处 src） */}
            <SourceBadge {...({ source: q.source || 'gk-tuxing', exam: q.src, paperFile: q.src ? String(q.src).replace(/\.md$/, '') : null } as any)} />
            <img
              src={q.imgUrl} alt="图形推理题"
              style={{ maxWidth: '100%', maxHeight: 340, display: 'block', margin: '6px 0 14px', borderRadius: 10, border: '1px solid rgba(148,163,184,.25)', background: '#fff' }}
            />
            <div style={{ display: 'flex', gap: 10, marginBottom: 6 }}>{optRows}</div>
            {!revealed && sel ? <button
              style={{ ...KV_BTN, marginTop: 10, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '8px 20px' }}
              onClick={() => {
                setRevealed(true)
                setStat((st2: any) => ({ done: st2.done + 1, right: st2.right + (sel === q.ans ? 1 : 0) }))
                /**
                 * ── BL-BIZ-02：图推作答必须进统计与错题本（业务闭环审计实测的阻断项）──
                 *
                 * 收敛前这里**只**改本地 `setStat`，不调 `/api/check`：
                 * 用户在图推页答 20 题、对 14 题，回仪表盘看到「累计答题 0、正确率 0%」，
                 * 错题本也空着——练了个寂寞。而 tuxingApi 三个端点全是 GET，
                 * **服务端根本没有判分写口**，所以这条链路不是「忘了写库」而是从未接通。
                 *
                 * 根因是字段名不兼容：`/api/check` 要求 `question.correctAnswer`，
                 * 而 gk-tuxing 的题用 `q.ans`（见上方 optRows 的 `L === q.ans`）。
                 *
                 * 修法：映射 `correctAnswer: q.ans` 后复用**同一个判分器**——
                 * 零新端点、零新判分逻辑，模块归入「判断推理」（normalizeModuleName 白名单内），
                 * 题型用 `q.catName` 保留图推细分（位置规律/六面体…）。
                 * 失败静默容忍：统计写不进去不该阻断用户看思路。
                 */
                void (async () => {
                  try {
                    await api('/check', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        answer: sel,
                        question: {
                          ...q,
                          module: '判断推理',
                          type: q.catName || '',
                          // 关键映射：让 /api/check 的 `q.correctAnswer` 有值（否则它返回「缺少题目对象」）
                          correctAnswer: q.ans,
                        },
                      }),
                    })
                  } catch { /* 统计失败不阻断看思路 */ }
                })()
              }}
            >{'提交并看思路'}</button> : actionRow}
          </Card>
          {dims.length ? <div style={{ marginTop: 14 }}>{dims}</div> : null}
        </div>
      )
    }
