/**
 * study-view.ts — 学习类视图族（cycle-13 T-025 从 client.ts 拆出）
 * 仪表盘 / 刷题 / 错题本 / 图形推理 / 深度题库。
 * cycle-13 对话窗口瘦身：会话练题控件已整体删除，
 * 练题流程收敛到左栏「考公学习」面板（对话窗口回归纯对话）。
 *
 * ── 按职责拆分（BL-SPLIT-01 收口）──
 *   本文件只保留 NativePracticeView（专项刷题会话 + 判分：本族唯一持有会话状态的主链路）。
 *   其余按职责外提到同目录模块，并在文件末尾原样 re-export：
 *     · study-dashboard.tsx NativeDashboardView（学习启动台：五源聚合 + 去路，无会话状态）
 *     · study-memory.tsx    KgMemBanner 与 SRS 展示辅助（练习页/图推页共用，零 hook）
 *     · study-wrongbook.tsx NativeWrongbookView + 纸质补录卡 KgHistoryImport
 *     · study-tuxing.tsx    NativeTuxingView（图片型题库独立分页链路）
 *   导出面不变（client.tsx 的 VIEW_ROUTES 与 papers-view 专题枢纽零改动）。
 */

import { React, entries, Card, KV_TAG, KV_BTN, KgEmpty } from '../ui-kit.js'
import { useApiData, useKgMem, useKgSearchSlot } from '../hooks/index.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
// cycle-25：题目七段渲染接入统一组件域 question-kit（组装器 + QwZoomHost 图片放大宿主）
import { QwZoomHost, QwPaperMode } from '../question/question-kit.js'
// cycle-73 BL-API-13：六大模块唯一事实源（客户端与服务端同源，顺序即展示顺序）
import { xingceModules } from '../../shared/modules.js'
// 外提的链路（导出面在此收口，消费方零改动）
import { NativeDashboardView } from './study-dashboard.js'
import { KgMemBanner } from './study-memory.js'
import { NativeWrongbookView } from './study-wrongbook.js'
import { NativeTuxingView } from './study-tuxing.js'
const kgErrMsg = (e: any, fallback = '请求失败') => String((e && e.message) || e || fallback)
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
      const [authAnswer, setAuthAnswer] = React.useState('')
      const [stat, setStat] = React.useState({ done: 0, right: 0 })
      const submitSlot = useKgSearchSlot()
      const drawSlot = useKgSearchSlot()
      const [drawErr, setDrawErr] = React.useState('')
      const [drawBusy, setDrawBusy] = React.useState(false)
      /** 本卷每个题键只计一次；重答本题只修正该题对错，不重复累加 done。 */
      const answeredOutcomeRef = React.useRef(new Map())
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
        submitSlot.cancel()
        setBusy(false); setSubmitErr(null); setAuthAnswer('')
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
        submitSlot.cancel()
        const req = drawSlot.begin()
        setBusy(false); setSubmitErr(null); setAuthAnswer(''); setDrawErr(''); setDrawBusy(true)
        setStat({ done: 0, right: 0 }); answeredOutcomeRef.current = new Map()
        queueRef.current = []; setPaperTotal(0); setQueueLen(0); setQ(null); setEmptyInfo(null)
        const url = useSrs
          ? '/questions?module=' + encodeURIComponent(mod || '判断推理') + '&count=' + PAPER_SIZE + '&sort=srs'
          : '/pool/questions?module=' + encodeURIComponent(mod || '判断推理') + '&count=' + PAPER_SIZE + catQ
        let data: any
        try {
          data = await api(url, { signal: req.signal })
        } catch (e: any) {
          if (req.live()) {
            const msg = kgErrMsg(e)
            setDrawErr(msg)
            setEmptyInfo({ hint: msg, ingesting: false })
          }
          return
        } finally { req.done(); if (req.live()) setDrawBusy(false) }
        if (!req.live()) return
        if (data && data.error) {
          const msg = String(data.hint || data.error)
          setDrawErr(msg)
          setEmptyInfo({ hint: msg, ingesting: !!(data.ingesting || data.ready === false) })
          return
        }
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
      }, [api, drawSlot, submitSlot])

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
        setPaperTotal(dq ? 1 : 0)
        setStat({ done: 0, right: 0 }); answeredOutcomeRef.current = new Map()
        setQ(dq)
        setSel(null)
        setResult(null)
        if (dq) {
          const m = String(dq.module || '').trim()
          // 选择页的判据是 !module：显式进入已有题目的考点练习，而非再要求用户先选择模块。
          // 旧快照缺 module 时按合法默认进入，题卡不回落到全空模块，用户仍可换模块退出。
          if (m) setModule(m)
          else if (!module) setModule('判断推理')
          setEmptyInfo(null)
          remember(dq, m || module || '判断推理')
        } else if (kadBootData) {
          const kd: any = kadBootData
          setEmptyInfo({ hint: kd.hint || kd.error || '该考点暂无可用题目', ingesting: !!kd.ingesting })
          // 空/未就绪明确进入有去路的空态，不把用户困在模块选择器或旧题中。
          setModule(initialModule || '判断推理')
        }
      }, [kadBootData])

      const submit = async () => {
        if (!q || !sel || busy) return
        const req = submitSlot.begin()
        const question = q
        const answer = sel
        setBusy(true)
        setSubmitErr(null)
        try {
          const r = await api('/check', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            signal: req.signal,
            body: JSON.stringify({ question, answer }),
          })
          if (!req.live()) return
          if (!r || r.error || typeof r.isCorrect !== 'boolean') {
            setSubmitErr(String((r && (r.hint || r.error)) || '判分服务未返回有效结果，请重试'))
            return
          }
          const right = String(r.correctAnswer || r.answer || question.correctAnswer || '').trim().toUpperCase()
          setAuthAnswer(right)
          if (right) {
            question.correctAnswer = right
            const inQueue = queueRef.current.find((x: any) => x && (x === question || (x.id && question.id && x.id === question.id)))
            if (inQueue) inQueue.correctAnswer = right
          }
          setResult(r)
          const qKey = String(question.id || question.canonicalId || question.qid || question.stem || '')
          const prev = answeredOutcomeRef.current.get(qKey)
          if (prev === undefined) {
            answeredOutcomeRef.current.set(qKey, !!r.isCorrect)
            setStat((st: any) => ({ done: st.done + 1, right: st.right + (r.isCorrect ? 1 : 0) }))
          } else if (prev !== !!r.isCorrect) {
            answeredOutcomeRef.current.set(qKey, !!r.isCorrect)
            setStat((st: any) => ({ ...st, right: Math.max(0, st.right + (r.isCorrect ? 1 : -1)) }))
          }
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
          if (req.live()) setSubmitErr(String((e && e.message) || e || '判分失败'))
        } finally { req.done(); if (req.live()) setBusy(false) }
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
                  onClick={() => { setModule(m2); queueRef.current = []; setQueueLen(0); setEmptyInfo(null); draw(m2, srs) }}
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
              <button style={KV_BTN} onClick={() => { drawSlot.cancel(); setDrawBusy(false); setDrawErr(''); setModule('') }}>{'换模块'}</button>
              {/* 重试：重新走 draw（成功后 emptyInfo 会被清空、题目进来） */}
              <button style={KV_BTN} disabled={drawBusy} onClick={() => { setEmptyInfo(null); draw(module, srs) }}>{drawBusy ? '抽题中…' : '重新抽题'}</button>
              {/* 去题库管理：题库没装/池未建时的正解入口（onGo 由父层注入） */}
              {onGo ? <button style={KV_BTN} onClick={() => onGo('repos')}>{'去题库管理'}</button> : null}
            </div>
            <KgEmpty
              text={(drawBusy ? '正在抽题…' : '') || (drawErr ? '' : hint) || (ingesting
                ? '题库正在后台入库，稍等片刻点「重新抽题」'
                : '该模块暂无题目：可能题库未安装，或统一题库尚未建立')}
              pad={40}
            />
            {drawErr ? <div role="status" aria-live="polite" data-kg-draw-err="1" style={{ fontSize: 11.5, color: C_AMBER, textAlign: 'center', marginTop: -12 }}>{'抽题失败：' + drawErr}</div> : null}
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
            <button style={KV_BTN} onClick={() => { drawSlot.cancel(); setDrawBusy(false); setDrawErr(''); setModule('') }}>{'模块'}</button>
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
                submitSlot.cancel(); setBusy(false); setSubmitErr(null); setAuthAnswer('')
                // 跳转 = 重排队列头（保持既有 takeNext 单一数据源语义；i>0 时把前面的题移到队尾循环）
                const arr = queueRef.current.slice()
                if (i > 0 && i < arr.length) { const head = arr.splice(0, i); arr.push(...head); queueRef.current = arr; setQueueLen(arr.length - 1) }
                const nq = arr[0] || null
                setQ(nq); setSel(null); setResult(null)
                remember(nq, module)
              }}
              paperMeta={{ subject: q.module || module }}
              selected={sel}
              right={result ? (authAnswer || result.correctAnswer || result.answer || (q as any).correctAnswer) : undefined}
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
              <span style={{ color: C_SUCCESS, fontWeight: 700 }}>{'正确答案 ' + (authAnswer || result.correctAnswer || result.answer || q.correctAnswer || '')}</span>
              {result.wrongEvent && ['collected', 'mastered', 'promoted'].includes(result.wrongEvent.type) ? <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.12)', color: C_BRAND }}>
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
              <button style={KV_BTN} onClick={() => { submitSlot.cancel(); setBusy(false); setSubmitErr(null); setAuthAnswer(''); setSel(null); setResult(null) }}>{'重答本题'}</button>
              {onGoWrongbook ? <button style={KV_BTN} onClick={onGoWrongbook}>{'去错题本'}</button> : null}
            </div>
            {/* 本卷完成横幅：明确「这一轮结束」，而不是让用户以为还要无限答下去 */}
            {queueLen === 0 ? <div style={{ marginTop: 10, padding: '8px 12px', background: 'rgba(16,185,129,.1)', borderRadius: 8, fontSize: 12, color: '#059669' }}>
              {'本卷（' + paperTotal + ' 题）已完成：答对 ' + stat.right + '/' + stat.done + ' 题' + (stat.done > stat.right ? '，错题已记入练习记录' : '')}
            </div> : null}
          </Card> : null}
        </div>
      )
    }

/**
 * 导出面收口（拆分纪律：原文件保留全部对外导出，消费方零改动）。
 * 被外提的模块不反向 import 本文件，故无环，bundler 拓扑序稳定。
 */
export { NativeDashboardView, NativeWrongbookView, NativeTuxingView, KgMemBanner }
