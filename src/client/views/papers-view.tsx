/**
 * papers-view.ts — 真题卷族视图（cycle-13 T-025 从 client.ts 拆出）
 * 模考 / 真题卷库 / 专题 / 申论评改。
 */

// cycle-52：申论草稿 localStorage 收敛到 kgStorage 门面
// cycle-52 续：手写加载/错误/空态收拢到 ui-kit 三态基建（KgLoad/KgErr/KgEmpty，C44 纪律）
import { React, entries, Stat, Bar, Card, RichText, KV_TAG, KV_BTN, KgLoad, KgErr, KgEmpty, KgChips, kgStorage } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
// cycle-13 专题枢纽：行测刷题 / 图形推理 / 深度题库 三个既有视图嵌入本页分区（R9：h() 挂载）
import { NativePracticeView, NativeTuxingView } from './study-view.js'
// cycle-18：专题枢纽「📖 方法论」分区直接挂花生十三体系（语料由「📦 题库管理」安装到数据根）。
// 依赖方向 papers-view → huasheng13-view 是单向的；bundler 会按拓扑序排布（不会成环）。
import { NativeHuasheng13View } from './huasheng13-view.js'
// cycle-25：题目渲染接入统一组件域（QwQuestionCard 七段卡 / 答题卡 / QwZoomHost 图片放大宿主）
import { QwQuestionCard, QwZoomHost, QwPaperMode } from '../question/question-kit.js'
// 债务清理：TopicMethodView 两处单端点取数迁统一 hook（cancelled 防御 + fallback 收敛）
import { useApiData } from '../hooks/index.js'
// 图标清理（研究28 P0-1）：统一 SVG 图标系统（no-emoji-icons）
import { KgIcon, isKgIconName } from '../components/primitives/KgIcon.js'

    /* ══ v1.6 新增：真题卷 / 专题 / 申论评改（全部宿主原生渲染，组件自管数据）══ */

    /** T-016 整卷模考：计时作答 → 交卷 → 模块得分分布 */
    interface NativeExamViewProps { api: ViewApi }
    export function NativeExamView({ api }: NativeExamViewProps) {
      const [papers, setPapers] = React.useState(null)
      const [exam, setExam] = React.useState(null)
      const [answers, setAnswers] = React.useState({})
      const [idx, setIdx] = React.useState(0)
      const [left, setLeft] = React.useState(0)
      const [report, setReport] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      // BL-BIZ-05：模考开始/交卷失败态（此前 if(error) return 与无 catch → 失败全静默）
      const [examErr, setExamErr] = React.useState(null)
      // cycle-25：答题卡标记旗 Set<no>——七段卡旗标与答题卡黄点共享（state 全部在组件顶部声明，不受 R9 跨渲染约束）
      const [flags, setFlags] = React.useState(() => new Set())

      React.useEffect(() => {
        api('/papers?subject=行测').then((d: any) => setPapers(d)).catch(() => setPapers({ papers: [] }))
      }, [api])

      // 倒计时（仅考试中且未交卷）
      React.useEffect(() => {
        if (!exam || report) return
        const t = setInterval(() => setLeft((v: any) => (v <= 1 ? 0 : v - 1)), 1000)
        return () => clearInterval(t)
      }, [exam, report])

      const fmt = (sec: any) => {
        const hh = Math.floor(sec / 3600)
        const mm = Math.floor((sec % 3600) / 60)
        const ss = sec % 60
        return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0')
      }

      const start = async (id: any) => {
        setBusy(true)
        setExamErr(null)
        try {
          const d = await api('/paper/exam/start?id=' + encodeURIComponent(id))
          /**
           * ── BL-BIZ-05：开始模考失败必须让用户看见（业务审计实测的阻断项）──
           *
           * 收敛前是 `if (d.error) return` —— **完全静默**：点「开始作答」，
           * spinner 转完回到原样，页面毫无变化。用户唯一感受是「是不是没点上」，
           * 于是反复点。而 `finally` 又把 busy 复位，连「正在加载」的线索都没了。
           *
           * 这是「静默失败」的典型形态：错误被 if + return 吃掉，一个字都没透出。
           */
          if (d && d.error) { setExamErr(String(d.error)); return }
          setExam(d)
          setAnswers({})
          setFlags(new Set())   // cycle-25：开新卷清空标记旗（flags 随卷走）
          setIdx(0)
          setLeft(d.durationSec || 7200)
          setReport(null)
        } catch (e: any) {
          setExamErr(String((e && e.message) || e || '开始失败'))
        } finally { setBusy(false) }
      }

      const doSubmit = async () => {
        if (!exam || busy) return
        setBusy(true)
        setExamErr(null)
        try {
          const r = await api('/paper/exam/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: exam.id, answers, elapsedSec: (exam.durationSec || 0) - left }),
          })
          // BL-BIZ-05：交卷失败同样不得静默（原实现无条件 setReport，失败时报告页显示空数据）
          if (r && r.error) { setExamErr(String(r.error)); return }
          setReport(r)
        } catch (e: any) {
          setExamErr(String((e && e.message) || e || '交卷失败'))
        } finally { setBusy(false) }
      }

      // ── 分支 1：交卷报告 ──
      if (report) {
        const pct = report.totalScore ? Math.round(report.scored / report.totalScore * 100) : report.rate
        const color = pct >= 75 ? C_SUCCESS : pct >= 50 ? C_BRAND : C_WARN
        const wrongList = (report.detail || []).filter((d: any) => !d.isCorrect)
        const wrongRows = wrongList.slice(0, 30).map((d: any) =>
          <div
            key={d.no}
            style={{ display: 'flex', gap: 8, fontSize: 12, padding: '4px 0', borderBottom: '1px solid rgba(148,163,184,.12)' }}
          >
            <span style={{ ...KV_TAG, minWidth: 52 }}>{'第' + d.no + '题'}</span>
            <span style={{ flex: 1, color: 'var(--text-muted)' }}>{d.type || ''}</span>
            <span style={{ color: C_DANGER }}>{'你 ' + (d.mine || '—')}</span>
            <span style={{ color: C_SUCCESS }}>{'对 ' + (d.right || '?')}</span>
          </div>)
        return (
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <button style={KV_BTN} onClick={() => { setExam(null); setReport(null) }}>{'换一套卷'}</button>
            </div>
            <Card title={'模考报告 · ' + report.subject + ' ' + report.year}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 38, fontWeight: 800, color }}>{pct + '%'}</span>
                <span style={{ fontSize: 14, color: 'var(--text-muted)' }}>{'答 ' + report.answered + ' 题 · 对 ' + report.correct + ' 题 · 正确率 ' + report.rate + '%'}</span>
                <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>{'用时 ' + fmt(report.elapsedSec || 0)}</span>
              </div>
              <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>{'模块得分分布（弱强）'}</div>
              {(report.modules || []).map((m: any) =>
                <div key={m.type} style={{ marginBottom: 9 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                    <span>{m.type + (m.total ? '（' + m.total + ' 题）' : '')}</span>
                    <span style={{ color: 'var(--text-muted)' }}>{m.correct + '/' + m.answered + ' · ' + m.rate + '%'}</span>
                  </div>
                  <Bar pct={m.rate} color={m.rate >= 75 ? 'linear-gradient(135deg,#10b981,#34d399)' : m.rate >= 50 ? undefined : 'linear-gradient(135deg,#f59e0b,#fbbf24)'} />
                </div>)}
            </Card>
            <Card title={'错题清单（' + wrongList.length + ' 题）'}>
              {wrongRows}
              {wrongList.length === 0 ? <div style={{ fontSize: 12, color: C_SUCCESS }}>{'全对！'}</div> : null}
            </Card>
          </div>
        )
      }

      // ── 分支 2：考试中 ──
      if (exam) {
        const q = exam.questions[idx]
        if (!q) return <KgLoad label="题目加载异常" />
        {/* cycle-27：四区划分收敛进 QwPaperMode（区1 材料区·无则隐藏 / 区2 题目区 / 区3 切换区 / 区4 答题卡区）。
            QwZoomHost 整卡图片可放大；倒计时/交卷属宿主职责保留在容器外。 */}
        return (
          <QwZoomHost children={
            <div>
              {/* 顶部状态条：倒计时/卷源/交卷保留（「已答 x/y」由答题卡头部统计承担，避免双事实源） */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 800, color: left < 300 ? C_DANGER : 'var(--text-primary,#0f172a)' }}>{'⏱ ' + fmt(left)}</span>
                <span style={KV_TAG}>{exam.subject + ' ' + exam.year}</span>
                <button
                  style={{ ...KV_BTN, marginLeft: 'auto', background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', border: 0, padding: '6px 16px' }}
                  disabled={busy} onClick={doSubmit}
                >{busy ? '交卷中…' : '交卷'}</button>
              </div>
              {/* 整卷四区容器：材料区（题组材料·无则隐藏）→ 题目区 → 切换区 → 答题卡区 */}
              <QwPaperMode
                mode="exam"
                questions={exam.questions}
                current={idx}
                onJump={(i) => setIdx(i)}
                paperMeta={{ exam: exam.subject, year: exam.year, subject: exam.subject }}
                answers={answers}
                flags={flags}
                onSelect={(L) => setAnswers((a: any) => ({ ...a, [q.no]: L }))}
                onToggleFlag={(no) => setFlags((f: any) => { const n = new Set(f); n.has(no) ? n.delete(no) : n.add(no); return n })}
              />
            </div>
            } />
        )
      }

      // ── 分支 3：选题 ──
      const listRows = papers
        ? papers.papers.slice(0, 60).map((pp: any) =>
            <div
              key={pp.id}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 9, marginBottom: 4, background: 'rgba(148,163,184,.06)', fontSize: 12.5 }}
            >
              <span style={{ width: 46, fontWeight: 700, color: C_BRAND }}>{pp.year}</span>
              <span style={{ flex: 1 }}>{pp.exam + ' · ' + pp.paperType}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: 11.5, marginRight: 8 }}>{pp.questionCount + ' 题'}</span>
              <button style={{ ...KV_BTN, padding: '3px 12px' }} disabled={busy} onClick={() => start(pp.id)}>{'开始模考'}</button>
            </div>)
        : null

      return (
        <div>
          <Card title="⏱ 行测整卷模考（真实考场计时）">
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>{'选一套卷 限时作答（行测 120 分钟）交卷得模块得分分布与错题清单'}</div>
            {/* BL-BIZ-05：模考开始/交卷失败必须可见（此前 `if (d.error) return` 静默、交卷无 catch） */}
            {examErr ? <div data-kg-exam-err="1" style={{
              marginBottom: 10, padding: '8px 12px', borderRadius: 8, fontSize: 12,
              background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', color: C_DANGER,
              display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
            }}>
              <span>{'操作失败：' + examErr}</span>
              <button className="kg-navbtn" style={{ marginLeft: 'auto' }}
                onClick={() => setExamErr(null)}>知道了</button>
            </div> : null}
            {!papers ? <KgLoad label="加载卷库…" /> : null}
            {listRows ? <div style={{ maxHeight: '56vh', overflowY: 'auto' }}>{listRows}</div> : null}
          </Card>
        </div>
      )
    }

    /** 真题卷库 */
    interface NativePapersViewProps {
      api: ViewApi
      initialSubject?: any
      /**
       * 视图跳转（cycle-80 BL-UI-16）：父层 `client.tsx:161` **早已注入** `onGo: go`，
       * 但组件 props 未声明也未解构 → 未就绪时无法给「去题库管理」去路。
       * 与 `NativePracticeView` 的 `onGo` 是同一形态（传了但没接 = 死参数）。
       */
      onGo?: (view: string, params?: any) => void
      /** cycle-深链融合：exam 别名路由直达答题模式（深链命中卷时自动开考） */
      initialMode?: 'answer'
      /** cycle-深链融合：深链指定的试卷 id（命中卷列表才生效，否则保持现状） */
      initialPaperId?: string
    }
    export function NativePapersView({ api, onGo, initialSubject = '', initialMode, initialPaperId }: NativePapersViewProps) {
      // cycle-13 省份维度：filters 新增 province（与 subject/year 并列，URL 构建自动透传 ?province=）
      const [filters, setFilters] = React.useState({ subject: initialSubject || '', year: '', province: '' })
      // T-019：按考点看卷
      const [mode, setMode] = React.useState('year')
      const [cat, setCat] = React.useState('')
      // 债务清理：两处条件取数迁 useApiData（path=null 即条件不取数，与旧 effect 的
      // `if (...) return` 等价；cancelled 防御/错误收敛由 hook 统一承担）。
      // ① 考点目录：仅 topic 模式取一次（deps=[] 不重取；path=null 时 data 保持 null → cats=[]）
      // cycle-62 收敛：/naoku/categories → /pool/kadians（响应含 k + kadian + category 超集）
      const { data: catsData } = useApiData(api,
        mode === 'topic' ? '/pool/kadians?limit=30' : null, [],
        { transform: (d: any) => (d && d.list) || [], fallback: [] })
      const cats: any[] = (catsData as any) || []
      // ② 按考点看卷：cat 为空 → path=null（派生 catPapers=null，等价旧 setCatPapers(null)）
      // cycle-62 收敛：/naoku/papers → /pool/papers-by-kadian
      const { data: catPapersData } = useApiData(api,
        cat ? '/pool/papers-by-kadian?category=' + encodeURIComponent(cat) : null, [cat],
        { transform: (d: any) => (d && d.papers) || [], fallback: [] })
      const catPapers = cat ? ((catPapersData as any) || []) : null
      const [openId, setOpenId] = React.useState(null)
      // 债务清理：换卷取数迁 useApiData——openId 为空 → path=null 不取数；
      // fallback 与旧 .catch 逐字等价；detail 派生加 loading 守卫（换卷瞬间 data 仍是旧卷 → null，防陈旧闪烁）。
      const { data: detailData, loading: detailLoading, reload: reloadDetail } = useApiData(api,
        openId ? '/paper?id=' + encodeURIComponent(openId) : null, [],
        { fallback: { error: '加载失败' } })
      const detail: any = (openId && detailLoading) ? null : detailData
      // cycle-27：整卷浏览当前题下标（换卷重置；QwPaperMode browse 态驱动）
      const [browseIdx, setBrowseIdx] = React.useState(0)
      // cycle-30（用户报「真题卷的答案选择交互功能没了」）：browse 态恢复自答对照交互。
      // 根因：cycle-27 把整卷浏览收敛进 QwPaperMode mode="browse" 只读态（interactive=false、
      // onSelect=undefined），v1.17 前的点选行为在重构中被降级丢失；而卷面 correctAnswer 数据
      // 一直存在（parseQuestion 从 <details> 提取）。
      // 设计「自答对照」：browse 选项可点选记录自选（不自动判分）→ 主动点「对照答案」揭示卷面
      // 正确答案（绿/红判色 + 答案维度段展开）；换卷重置。纯 UI 态，宿主持有（与 practice 同构）。
      const [browseSel, setBrowseSel] = React.useState({})
      const [browseReveal, setBrowseReveal] = React.useState({})
      const curQ = detail && Array.isArray(detail.questions) ? detail.questions[browseIdx] : null
      const browseRevealed = !!(curQ && browseReveal[curQ.no])
      const browseSelected = curQ ? (browseSel[curQ.no] || null) : null
      const browseCorrect = curQ && typeof curQ.correctAnswer === 'string' ? curQ.correctAnswer.toUpperCase() : (curQ && typeof curQ.answer === 'string' && /^[A-D]$/.test(curQ.answer.toUpperCase()) ? curQ.answer.toUpperCase() : null)
      // cycle-32（用户诉求：真题要有两种模式——答题模式和当前这种全卷模式）：
      // paperMode ∈ 'browse'（📖 全卷模式，cycle-30 自答对照）| 'answer'（📝 答题模式，复用
      // exam 域三端点：start 剥答案防作弊 / 限时倒计时 / submit 服务端判分）
      // | 'learn'（🎓 学习模式，cycle-32b 用户追加：单题作答 → 立即判分给答案与解析 → 下一题）。
      // 答题态三件套（answers/answerLeft/answerReport）宿主持有；换卷全部重置。
      // 学习模式（learnSel/learnReveal）：与 practice 同构——选中即判分揭示（selected/right/
      // revealed 三态由宿主持有），对错即时反馈 + 解析展开，下一题推进；无需 exam 域（解析
      // 在 /api/paper 已下发，纯客户端判分），无倒计时无交卷，节奏自控。
      const [paperMode, setPaperMode] = React.useState('browse')
      const [answerExam, setAnswerExam] = React.useState(null)
      const [answerIdx, setAnswerIdx] = React.useState(0)
      const [answerSel, setAnswerSel] = React.useState({})
      const [answerFlags, setAnswerFlags] = React.useState(() => new Set())
      const [answerLeft, setAnswerLeft] = React.useState(0)
      const [answerReport, setAnswerReport] = React.useState(null)
      const [answerBusy, setAnswerBusy] = React.useState(false)
      // BL-BIZ-05：答题模式开始/交卷失败态（原 `if (d.error) return` 与 `if (!r.error) set` 全静默）
      const [answerErr, setAnswerErr] = React.useState(null)
      // 学习模式态：单题选中即揭示（对/错判色 + 解析）；learnIdx 驱动逐题推进
      const [learnIdx, setLearnIdx] = React.useState(0)
      const [learnSel, setLearnSel] = React.useState(null)
      const [learnReveal, setLearnReveal] = React.useState(false)
      const [learnCorrectCount, setLearnCorrectCount] = React.useState(0)
      const [learnAnsweredCount, setLearnAnsweredCount] = React.useState(0)
      // 答题模式倒计时（考试中且未交卷）
      React.useEffect(() => {
        if (paperMode !== 'answer' || !answerExam || answerReport) return
        const t = setInterval(() => setAnswerLeft((v: any) => (v <= 1 ? 0 : v - 1)), 1000)
        return () => clearInterval(t)
      }, [paperMode, answerExam, answerReport])
      const startAnswerMode = async () => {
        if (answerBusy || !openId) return
        setAnswerBusy(true)
        setAnswerErr(null)
        try {
          const d = await api('/paper/exam/start?id=' + encodeURIComponent(openId))
          /**
           * ── BL-BIZ-05：开始作答失败不得静默（业务审计实测的阻断项）──
           *
           * 收敛前 `if (d && d.error) return`：点「开始作答」，spinner 转完回到原样，
           * 页面毫无变化。用户唯一感受是「是不是没点上」，于是反复点。
           */
          if (d && d.error) { setAnswerErr(String(d.error)); return }
          setAnswerExam(d)
          setAnswerSel({}); setAnswerFlags(new Set()); setAnswerIdx(0)
          setAnswerLeft(d.durationSec || (detail && detail.subject === '申论' ? 9000 : 7200))
          setAnswerReport(null)
        } catch (e: any) {
          setAnswerErr(String((e && e.message) || e || '开始失败'))
        } finally { setAnswerBusy(false) }
      }
      const submitAnswerMode = async () => {
        if (answerBusy || !answerExam) return
        setAnswerBusy(true)
        setAnswerErr(null)
        try {
          const r = await api('/paper/exam/submit', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: answerExam.id, answers: answerSel, elapsedSec: (answerExam.durationSec || 0) - answerLeft }),
          })
          // 原写法 `if (r && !r.error) setAnswerReport(r)` —— 失败时连错误都没有，用户面对原页面
          if (r && r.error) { setAnswerErr(String(r.error)); return }
          setAnswerReport(r)
        } catch (e: any) {
          setAnswerErr(String((e && e.message) || e || '交卷失败'))
        } finally { setAnswerBusy(false) }
      }
      const fmtAnswerClock = (sec: any) => {
        const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60
        return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0')
      }
      // 答题模式：服务端判分结果 → 每题解析揭示（卷面 correctAnswer 由 start 不下发，
      // 交卷后从 report.detail（mine/right/isCorrect）重建每题判色 + 用 detail.questions 的 analysis 展示解析）
      const answerQ = answerExam && Array.isArray(answerExam.questions) ? answerExam.questions[answerIdx] : null
      const answerDetailRow = answerReport && Array.isArray(answerReport.detail) ? answerReport.detail.find((d: any) => d.no === (answerQ && answerQ.no)) : null
          const answerRevealed = !!answerReport   // 交卷后全部揭示（判色 + 解析）
      // cycle-深链融合：exam 别名路由（papers + initialMode:'answer'）的一次性开考旗标。
      // 声明置于换卷 effect 之前——换卷 effect 需读 armed 决定重置到 browse 还是直入 answer。
      const [ppDeepLinkApplied, setPpDeepLinkApplied] = React.useState(false)
      const [ppDeepLinkArmed, setPpDeepLinkArmed] = React.useState(false)
      // 换卷重置双模式全部状态（browseSel/browseReveal/答题态/学习态）
      // 深链命中时 armed=true → 本次换卷重置后直接进入 answer（不覆盖深链意图）；
      // 之后立即解 armed，用户后续手动换卷仍回到 browse（换卷重置语义不变）。
      React.useEffect(() => {
        if (!openId) return
        setPaperMode(ppDeepLinkArmed ? 'answer' : 'browse')
        if (ppDeepLinkArmed) setPpDeepLinkArmed(false)
        setAnswerExam(null); setAnswerReport(null); setAnswerSel({}); setAnswerFlags(new Set()); setAnswerIdx(0)
        setLearnIdx(0); setLearnSel(null); setLearnReveal(false); setLearnCorrectCount(0); setLearnAnsweredCount(0)
      }, [openId])
      // cycle-14：材料逐份折叠（用户诉求：给定材料除全局折叠外，支持材料 1/2/3/4 单独折叠展开）。
      // 键=材料段号，值=true 表示该份折叠；换卷时重置为全展开。
      const [collapsedMats, setCollapsedMats] = React.useState({})
      const toggleMat = (no: any) => setCollapsedMats((m: any) => ({ ...m, [no]: !m[no] }))
      const mats = (detail && detail.materials) || []
      const allCollapsed = mats.length > 0 && mats.every((m: any) => collapsedMats[m.no])

      // 债务清理：卷列表取数迁 useApiData（fallback {papers:[],total:0} 与旧 .catch 逐字等价；
      // path 由 filters 内容序列化——filters 是对象状态，字符串化后内容变化即重取，引用变化不重取）。
      const listQs = entries(filters).filter(([, v]) => v).map(([k, v]) => '&' + k + '=' + encodeURIComponent(v)).join('')
      /**
       * cycle-80 BL-UI-16：**保留未就绪信息**（此前 fallback 只说 `{papers:[],total:0}`）。
       *
       * ── 缺陷 ──
       *   服务端在卷数据未入库时返回 `{ready:false, fallback:true, ingesting, hint}`,
       *   而 UI 的 fallback 把响应整体替换成 `{papers:[],total:0}` —— hint/ready 全丢。
       *   未装 gwy-zhenti 的用户看到的是「真题卷库（0 套）」+ 一片空白，
       *   既不知道原因，也没有「去题库管理」的入口 → 整条真题卷链路不可用且无从修复。
       *   这与 BL-UI-14 的练习空态、BL-UI-12 的「自动恢复」是同一族：
       *   **诚实降级 ≠ 死路**。
       *
       * 落法：fallback 保留 ready/ingesting/hint，列表头按它分流给去路。
       */
      /**
       * BL-PERF-08：**删除 `?_=1` 缓存破坏参数**。
       *
       * 收敛前这里写死 `?_=1`，与两处服务端口径同时锁死了缓存：
       *   ① 服务端统一 `Cache-Control: no-store`（http.ts，两处 finish 前）；
       *   ② 客户端再叠一个 `_=1` 伪参数强制每次视为不同 URL。
       * 结果 `/api/papers` 每次全量下发 **692 KB**（实测），而它一天内几乎不变。
       * 只改一处等于白改——必须**两侧同波次**松开（这是本注释存在的理由）。
       *
       * 现在：URL 稳定 → 浏览器/中间缓存可复用 + 服务端 gzip（692 KB → 41 KB）。
       * 数据变化由 `tick` 显式刷新令牌驱动（用户点刷新/筛选变更时 URL 会带真实参数变化）。
       */
      const { data: list } = useApiData(api, '/papers' + listQs, [], {
        fallback: { papers: [], total: 0, ready: false, ingesting: false, hint: '' },
      })
      /**
       * ── BL-BIZ-14：模考历史必须可见（业务审计「recent[] 零消费」）──
       *
       * 服务端 `/api/paper/exam/history` 一直返回 `{total, recent[], avgRate}`，
       * 而客户端**只有仪表盘读 total/avgRate**（两个聚合数字），`recent[]` 零消费——
       * 用户想问「这套卷我上周做过、多少分来着」，界面上无答案。
       *
       * 这里补一个弱依赖取数（失败返回 null，卡片级降级，绝不拖垮列表页）。
       */
      const { data: examHist } = useApiData(api, '/paper/exam/history', [], { fallback: null })

      // cycle-深链融合：exam 别名路由（papers + initialMode:'answer'）直达答题模式。
      // 守纪律：仅在卷列表就绪、initialPaperId 命中列表时开考；依赖精确（list/initialMode/initialPaperId），
      // 一次性 applied 状态防死循环（setOpenId 触发的换卷 effect 不得重跑本 effect）。
      // 与「换卷重置」语义协同：本 effect 先置开考旗标，换卷 effect 见旗标命中则进入 answer 而非 browse。
      React.useEffect(() => {
        if (ppDeepLinkApplied || initialMode !== 'answer' || !initialPaperId || !list) return
        const hit = Array.isArray(list.papers) && list.papers.some((p: any) => p && p.id === initialPaperId)
        if (!hit) { setPpDeepLinkApplied(true); return }
        setPpDeepLinkArmed(true)
        setOpenId(initialPaperId)
        setPpDeepLinkApplied(true)
      }, [ppDeepLinkApplied, initialMode, initialPaperId, list])

      // 债务清理：换卷副作用（5 处同步状态重置）留在纯 effect，取数迁 useApiData。
      // cycle-26 D-2 修复保留：渲染用值不进取数依赖；换卷由 openId 单独驱动，无无限循环。
      React.useEffect(() => {
        if (!openId) return
        setCollapsedMats({})   // cycle-14：换卷重置材料折叠态（新卷默认全展开）
        setBrowseIdx(0)   // cycle-27：换卷重置整卷浏览当前题
        setBrowseSel({})   // cycle-30：换卷重置自答对照态（自选 + 揭示）
        setBrowseReveal({})
      }, [openId])

      if (openId) {
        if (!detail) return <KgLoad label="加载试卷…" />
        return (
          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
              <button style={KV_BTN} onClick={() => setOpenId(null)}>{'返回列表'}</button>
              {detail.exam ? <span style={KV_TAG}>{detail.exam + ' ' + detail.year}</span> : null}
              {detail.subject ? <span style={KV_TAG}>{detail.subject}</span> : null}
              {detail.paperType ? <span style={KV_TAG}>{detail.paperType}</span> : null}
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{((detail.materials || []).length) + ' 材料 · ' + ((detail.questions || []).length) + ' 题'}</span>
            </div>
            {/* BL-UI-18：错误态必须给「重试」入口（KgErr 早就实现 onRetry，此前 9 个调用点零传参 → 按钮从未渲染） */}
            {detail.error ? <KgErr msg={detail.error} label="试卷加载失败" onRetry={reloadDetail} /> : null}
            {/* cycle-14：给定材料逐份折叠——每份材料头部可点击折叠/展开（含字数提示），另有「全部展开/收起」总开关 */}
            {(detail.materials || []).length > 0 ? <Card title="给定材料">
              <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
                <button
                  style={KV_BTN}
                  onClick={() => setCollapsedMats(() => {
                    const next: Record<string, any> = {}
                    for (const m of mats) next[m.no] = !allCollapsed
                    return next
                  })}
                >{allCollapsed ? '展开全部材料（' + mats.length + ' 份）' : '收起全部材料'}</button>
                <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>{'点击「材料 N」标题可单独折叠/展开该份材料'}</span>
              </div>
              {detail.materials.map((m: any) => {
                const wordCount = String(m.text || '').replace(/\s/g, '').length
                const isCollapsed = !!collapsedMats[m.no]
                return (
                  <div key={m.no} style={{ marginBottom: 14, paddingBottom: isCollapsed ? 0 : 10, borderBottom: '1px dashed rgba(148,163,184,.18)' }}>
                    <div
                      style={{ fontWeight: 700, fontSize: 12, color: C_BRAND, marginBottom: 4, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, userSelect: 'none' }}
                      onClick={() => toggleMat(m.no)}
                      title={isCollapsed ? '展开材料 ' + m.no : '折叠材料 ' + m.no}
                    >
                      <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 12, height: 12, transition: 'transform .2s', transform: isCollapsed ? 'rotate(0deg)' : 'rotate(90deg)' }}><KgIcon name="chevron" size={12} /></span>
                      <span>{'材料 ' + m.no}</span>
                      <span style={{ fontWeight: 400, fontSize: 10.5, color: 'var(--text-faint)' }}>{'约 ' + wordCount + ' 字' + (isCollapsed ? ' · 已折叠' : '')}</span>
                    </div>
                    {!isCollapsed ? <RichText text={m.text} maxHeight={240} /> : null}
                  </div>
                )
              })}
            </Card> : null}
            {/* cycle-32：双模式切换条（用户诉求：真题要有两种模式——答题模式和全卷模式）。
                📝 答题模式 = 复用 exam 域（start 剥答案防作弊 + 限时倒计时 + submit 服务端判分）；
                📖 全卷模式 = cycle-30 自答对照（点选记录 → 主动揭示卷面答案）。 */}
            <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                style={{ ...KV_BTN, ...(paperMode === 'browse' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, fontWeight: 700 } : {}) }}
                onClick={() => setPaperMode('browse')}
                data-kg-paper-mode="browse"
              >{'全卷模式'}</button>
              <button
                style={{ ...KV_BTN, ...(paperMode === 'answer' ? { background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', border: 0, fontWeight: 700 } : {}) }}
                onClick={() => setPaperMode('answer')}
                data-kg-paper-mode="answer"
              >{'答题模式'}</button>
              <button
                style={{ ...KV_BTN, ...(paperMode === 'learn' ? { background: 'linear-gradient(135deg,#10b981,#059669)', color: '#fff', border: 0, fontWeight: 700 } : {}) }}
                onClick={() => setPaperMode('learn')}
                data-kg-paper-mode="learn"
              >{'学习模式'}</button>
              {paperMode === 'answer' && !answerExam ? (
                <button
                  style={{ ...KV_BTN, background: 'linear-gradient(135deg,#10b981,#059669)', color: '#fff', border: 0, fontWeight: 700 }}
                  disabled={answerBusy}
                  onClick={startAnswerMode}
                  data-kg-answer-start="1"
                >{answerBusy ? '加载试卷…' : '开始作答（限时 ' + ((detail.subject === '申论' ? 150 : 120)) + ' 分钟）'}</button>
              ) : null}
              <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>
                {paperMode === 'browse' ? '全卷模式：逐题浏览卷面答案与解析（自答对照）'
                  : paperMode === 'learn' ? '学习模式：单题作答 立即判分出答案与解析 下一题（节奏自控）'
                  : '答题模式：限时作答 服务端判分 错题解析（answer 剥离防作弊）'}
              </span>
            </div>
            {/* BL-BIZ-05：开始作答/交卷失败必须可见（此前 `if (d.error) return` 与 `if (!r.error) set` 全静默） */}
            {answerErr ? <div data-kg-answer-err="1" style={{
              marginBottom: 10, padding: '8px 12px', borderRadius: 8, fontSize: 12,
              background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', color: C_DANGER,
              display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
            }}>
              <span>{'操作失败：' + answerErr}</span>
              <button className="kg-navbtn" style={{ marginLeft: 'auto' }}
                onClick={() => setAnswerErr(null)}>知道了</button>
            </div> : null}
            {paperMode === 'learn' ? (
              // ── 🎓 学习模式（cycle-32b 用户追加）：单题作答 → 立即判分给答案与解析 → 下一题。
              // 与 practice 同构（选中即揭示）；解析/答案来自 /api/paper 已下发数据（纯客户端判分）。
              (() => {
                const lq = detail && Array.isArray(detail.questions) ? detail.questions[learnIdx] : null
                if (!lq) return <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'graduation-cap', decorative: true }), ' 学习模式']}><KgEmpty text="本题卷无题目" /></Card>
                const lCorrect = typeof lq.correctAnswer === 'string' ? lq.correctAnswer.toUpperCase() : (typeof lq.answer === 'string' && /^[A-D]$/.test(lq.answer.toUpperCase()) ? lq.answer.toUpperCase() : null)
                const lIsCorrect = learnSel != null && lCorrect != null && learnSel === lCorrect
                const hasOpts = lq.options && Object.keys(lq.options).length > 0
                return (
                  <div>
                    <div style={{ display: 'flex', gap: 10, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={KV_TAG}>{'学习进度 ' + (learnIdx + 1) + '/' + (detail.questions || []).length}</span>
                      <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{'已答 ' + learnAnsweredCount + ' · 对 ' + learnCorrectCount}</span>
                      <span style={{ fontSize: 10.5, color: 'var(--text-faint)', marginLeft: 'auto' }}>{'选中即判分揭示（不可改选）· 节奏自控'}</span>
                    </div>
                    <QwZoomHost children={
                      <QwPaperMode
                        mode="practice"
                        questions={detail.questions || []}
                        current={learnIdx}
                        onJump={(i) => { setLearnIdx(i); setLearnSel(null); setLearnReveal(false) }}
                        paperMeta={{ exam: detail.exam, year: detail.year, subject: detail.subject, paperType: detail.paperType }}
                        selected={learnSel || undefined}
                        right={lCorrect || undefined}
                        revealed={learnReveal}
                        onSelect={(L) => {
                          if (learnReveal) return   // 已揭示不可改选（practice 同构语义）
                          setLearnSel(L)
                          setLearnReveal(true)
                          setLearnAnsweredCount((n: any) => n + 1)
                          if (lCorrect != null && L === lCorrect) setLearnCorrectCount((n: any) => n + 1)
                        }}
                      />}
                    />
                    {learnReveal && lCorrect ? (
                      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ ...KV_TAG, background: lIsCorrect ? 'rgba(16,185,129,.14)' : 'rgba(239,68,68,.14)', color: lIsCorrect ? '#059669' : '#dc2626', fontWeight: 700 }}>
                          {lIsCorrect ? '回答正确（卷面：' + lCorrect + '）' : '回答错误 · 卷面答案：' + lCorrect}
                        </span>
                        <button
                          style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, fontWeight: 700 }}
                          disabled={learnIdx >= (detail.questions || []).length - 1}
                          onClick={() => { setLearnIdx((i: any) => i + 1); setLearnSel(null); setLearnReveal(false) }}
                          data-kg-learn-next="1"
                        >{learnIdx >= (detail.questions || []).length - 1 ? '已是最后一题' : '下一题 '}</button>
                        <button style={KV_BTN} onClick={() => { setLearnSel(null); setLearnReveal(false) }}>{'重做此题'}</button>
                      </div>
                    ) : !hasOpts ? (
                      // 申论形态题（无选项）：学习模式不支持在线判分，引导全卷模式 + 跳下一题（防死路）
                      <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--text-faint)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span>{'本题为主观题（无选项），学习模式不支持在线判分 —— 请切「全卷模式」查看材料与参考答案'}</span>
                        <button
                          style={KV_BTN}
                          disabled={learnIdx >= (detail.questions || []).length - 1}
                          onClick={() => { setLearnIdx((i: any) => i + 1); setLearnSel(null); setLearnReveal(false) }}
                          data-kg-learn-skip="1"
                        >{learnIdx >= (detail.questions || []).length - 1 ? '已是最后一题' : '跳过此题 '}</button>
                      </div>
                    ) : null}
                  </div>
                )
              })()
            ) : paperMode === 'answer' ? (
              // ── 📝 答题模式（复用 exam 域；未开始给引导，交卷后给报告+解析）──
              !answerExam && !answerReport ? (
                <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'exam', decorative: true }), ' 答题模式（未开始）']}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.8 }}>
                    {'点击上方「开始作答」进入限时答题：' + ((detail.questions || []).length) + ' 题 · 行测 ' + 120 + ' 分钟 / 申论 ' + 150 + ' 分钟'}
                    <br />{'作答中答案不下发（防作弊）；交卷后服务端判分，错题逐题显示卷面答案与解析。'}
                    <br />{'中途切回「全卷模式」不会清空作答记录；换卷才会重置。'}
                  </div>
                </Card>
              ) : answerReport ? (
                // 交卷报告（复用 exam 域判分结果；解析逐题揭示走 detail.questions.analysis）
                <div>
                  <Card title={'答题报告 · ' + (answerReport.subject || detail.subject) + ' ' + (answerReport.year || detail.year)}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 36, fontWeight: 800, color: (answerReport.rate || 0) >= 75 ? C_SUCCESS : (answerReport.rate || 0) >= 50 ? C_BRAND : C_WARN }}>{(answerReport.rate || 0) + '%'}</span>
                      <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{'答 ' + answerReport.answered + ' 题 · 对 ' + answerReport.correct + ' 题 · 用时 ' + fmtAnswerClock(answerReport.elapsedSec || 0)}</span>
                      {/**
                        * BL-UI-19：**错题已入错题本必须对用户可见**。
                        *
                        * 服务端 `paper/exam/submit` 早已返回 `collected`（本轮实际入本数），
                        * 源码注释也明写「可观测：用户能对上错题清单 N 条」——但客户端全仓
                        * `collected` **零命中**。于是模考答错后服务端确实入本了，用户却看不到任何
                        * 提示，只能自己去错题本猜；而练习链路（study-view）**是有**「已入错题本」
                        * 徽章的。同一语义两条链路一可见一不可见。
                        */}
                      {Number(answerReport.collected || 0) > 0 ? (
                        <span data-kg-exam-collected={String(answerReport.collected)}
                          style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS, borderColor: 'rgba(16,185,129,.35)' }}>
                          {'已入错题本 ' + Number(answerReport.collected) + ' 题'}
                        </span>
                      ) : null}
                      {Number(answerReport.collected || 0) > 0 && onGo ? (
                        <button className="kg-navbtn" data-kg-exam-go="wrongbook"
                          onClick={() => onGo('wrongbook', {})}>{'去错题本回炉 ›'}</button>
                      ) : null}
                      <button style={{ ...KV_BTN, marginLeft: 'auto' }} onClick={() => { setAnswerReport(null); setAnswerExam(null); setAnswerSel({}); setAnswerFlags(new Set()); setAnswerIdx(0) }}>{'再来一次'}</button>
                    </div>
                    {(answerReport.modules || []).map((m: any) =>
                      <div key={m.type} style={{ marginBottom: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                          <span>{m.type + (m.total ? '（' + m.total + ' 题）' : '')}</span>
                          <span style={{ color: 'var(--text-muted)' }}>{m.correct + '/' + m.answered + ' · ' + m.rate + '%'}</span>
                        </div>
                        <Bar pct={m.rate} color={m.rate >= 75 ? 'linear-gradient(135deg,#10b981,#34d399)' : m.rate >= 50 ? undefined : 'linear-gradient(135deg,#ef4444,#f87171)'} />
                      </div>)}
                  </Card>
                  <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'exam', decorative: true }), ' 逐题回顾（含卷面答案与解析）']}>
                    {answerQ ? (
                      <QwZoomHost children={
                        <QwPaperMode
                          mode="browse"
                          questions={detail.questions || []}
                          current={detail.questions.findIndex((q: any) => q.no === answerQ.no) >= 0 ? detail.questions.findIndex((q: any) => q.no === answerQ.no) : 0}
                          onJump={(i) => setAnswerIdx(answerExam.questions.findIndex((q: any) => q.no === (detail.questions[i] && detail.questions[i].no)) >= 0 ? answerExam.questions.findIndex((q: any) => q.no === (detail.questions[i] && detail.questions[i].no)) : i)}
                          paperMeta={{ exam: detail.exam, year: detail.year, subject: detail.subject, paperType: detail.paperType }}
                          selected={(answerSel[answerQ.no] || null)}
                          right={answerDetailRow ? answerDetailRow.right : null}
                          revealed={answerRevealed}
                          browseAnswers={answerSel}
                          onSelect={(letter) => setAnswerSel((m: any) => ({ ...m, [answerQ.no]: letter }))}
                        />}
                      />
                    ) : <KgEmpty text="题目索引异常" />}
                  </Card>
                </div>
              ) : answerExam ? (
                // 考试中：倒计时 + QwPaperMode exam 态（交互四态 + 答题卡）
                <div>
                  <div style={{ display: 'flex', gap: 10, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 800, color: answerLeft < 300 ? C_DANGER : 'var(--text-primary,#0f172a)' }}>{'⏱ ' + fmtAnswerClock(answerLeft)}</span>
                    <span style={KV_TAG}>{(answerExam.subject || detail.subject) + ' ' + (answerExam.year || detail.year)}</span>
                    <button
                      style={{ ...KV_BTN, marginLeft: 'auto', background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', border: 0, padding: '6px 16px', fontWeight: 700 }}
                      disabled={answerBusy} onClick={submitAnswerMode} data-kg-answer-submit="1"
                    >{answerBusy ? '交卷中…' : '交卷'}</button>
                  </div>
                  {answerQ ? (
                    <QwZoomHost children={
                      <QwPaperMode
                        mode="exam"
                        questions={answerExam.questions}
                        current={answerIdx}
                        onJump={(i) => setAnswerIdx(i)}
                        paperMeta={{ exam: detail.subject, year: answerExam.year || detail.year, subject: detail.subject }}
                        answers={answerSel}
                        flags={answerFlags}
                        onSelect={(L) => setAnswerSel((a: any) => ({ ...a, [answerQ.no]: L }))}
                        onToggleFlag={(no) => setAnswerFlags((f: any) => { const n = new Set(f); n.has(no) ? n.delete(no) : n.add(no); return n })}
                      />}
                    />
                  ) : <KgEmpty text="题目加载异常" />}
                </div>
              ) : null
            ) : (
              // ── 📖 全卷模式（cycle-30 自答对照，原形态不变）──
              <>
            <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'exam', decorative: true }), ' 题目与参考答案（整卷模式：材料区 · 题目区 · 切换区 · 答题卡区）']}>
              {/* cycle-27：整卷模式接入 QwPaperMode browse 态——整卷由单题组合成，
                  材料区随当前题组切换（无组材料的题隐藏）、只读答题卡跳转、题间导航。
                  （cycle-26 D-2 修复的 openId/detail 取数 effect 不动；browseMode 为纯 UI 状态） */}
              <QwZoomHost children={
                <QwPaperMode
                  mode="browse"
                  questions={detail.questions || []}
                  current={browseIdx}
                  onJump={(i) => setBrowseIdx(i)}
                  paperMeta={{ exam: detail.exam, year: detail.year, subject: detail.subject, paperType: detail.paperType }}
                  // cycle-30：browse 态恢复自答对照交互——点选项记录自选（QwPaperMode 内部
                  // 转发 browse 语义），主动揭示对照卷面答案（绿/红判色 + 答案维度段展开）。
                  selected={browseSelected}
                  right={browseCorrect}
                  revealed={browseRevealed}
                  browseAnswers={browseSel}
                  onSelect={(letter) => setBrowseSel((m: any) => ({ ...m, [curQ.no]: letter }))}
                />}
              />
              {/* cycle-30：对照操作条——自选未揭示时提示点选项；揭示后给重做入口 */}
              {curQ && typeof browseCorrect === 'string' ? (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                  {!browseRevealed ? (
                    <button
                      style={{ ...KV_BTN, background: 'rgba(99,102,241,.12)', borderColor: 'rgba(99,102,241,.5)', color: '#4f46e5', fontWeight: 700 }}
                      onClick={() => setBrowseReveal((m: any) => ({ ...m, [curQ.no]: true }))}
                      data-kg-browse-reveal="1"
                    >{browseSelected ? '对照答案（卷面：' + browseCorrect + '）' : '直接看答案（卷面：' + browseCorrect + '）'}</button>
                  ) : (
                    <button style={KV_BTN} onClick={() => setBrowseReveal((m: any) => ({ ...m, [curQ.no]: false }))}>{'重做此题'}</button>
                  )}
                  <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'点选项=记录自选 · 对照后绿=自选正确 / 红=错答 · 答案与解析自动展开'}</span>
                </div>
              ) : null}
            </Card>
              </>
            )}
          </div>
        )
      }

      return (
        <div>
          <Card title={'真题卷库' + (list ? '（' + list.total + ' 套）' : '')}>
            {/*
              cycle-80 BL-UI-16：**未就绪分流提示**（此前 fallback 吞掉 ready/hint，
              用户只看到「0 套」而不知原因、也无去路）。
              三档语义与 dataGate 的 ingestMode 一一对应：
                · 正在入库 → 说明后台在装 + 重试；
                · 未就绪无 hint → 去题库管理安装/重建；
                · 有 hint → 原样显示服务端原因。
            */}
            {list && list.ready === false
              ? <div data-kg-papers-notready={list.ingesting ? 'ingesting' : 'not-ready'}
                  style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 10, background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.28)' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#b45309' }}>
                    {list.ingesting ? '真题卷正在后台入库' : '真题卷数据尚未就绪'}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, lineHeight: 1.6 }}>
                    {list.hint || (list.ingesting
                      ? '首次入库约 2-3 分钟（1683 套卷逐卷解析），完成后本页刷新即可'
                      : '请在「题库管理」安装 gwy-zhenti 并重建统一题库')}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button style={KV_BTN} data-kg-papers-retry="1"
                      onClick={() => { try { window.location.reload() } catch { /* 兜底：无 location 环境忽略 */ } }}>{'刷新重试'}</button>
                    {onGo ? <button style={KV_BTN} data-kg-papers-gorepos="1"
                      onClick={() => onGo('repos')}>{'去题库管理'}</button> : null}
                  </div>
                </div>
              : null}
            {/* T-019 浏览模式：按科目/年份 或 按考点反查 */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'浏览'}</span>
              <button style={{ ...KV_BTN, ...(mode === 'year' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setMode('year')}>{'按科目/年份'}</button>
              <button style={{ ...KV_BTN, ...(mode === 'topic' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setMode('topic')}>{'按考点'}</button>
              {cat ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{'考点：' + cat}</span> : null}
            </div>
            {mode === 'topic' ? <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
                {cats.slice(0, 18).map((c: any) =>
                  <button
                    key={c.k}
                    style={{ ...KV_BTN, fontSize: 11, ...(cat === c.k ? { background: 'rgba(99,102,241,.15)', color: C_BRAND, borderColor: C_BRAND } : {}) }}
                    onClick={() => setCat(cat === c.k ? '' : c.k)}
                  >{c.k + ' ' + c.c}</button>)}
              </div>
              {!cats.length ? <KgLoad label="加载考点…" /> : null}
              {cat && catPapers === null ? <KgLoad label={'查询含「' + cat + '」的卷…'} /> : null}
              {cat && catPapers ? <div style={{ maxHeight: '46vh', overflowY: 'auto' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>{'共 ' + catPapers.length + ' 套卷含该考点（按题量排序）'}</div>
                {catPapers.map((cp: any, i: number) =>
                  /**
                   * ── BL-BIZ-13：按考点看卷的试卷行必须可点（业务审计阻断项）──
                   *
                   * 收敛前这里是纯 div：用户按考点筛出「共 12 套卷含该考点」，
                   * 一套都打不开——鼠标点上去毫无反应，连 cursor 都没变。
                   *
                   * 服务端已补 `paperId`，但实测该源（naoku）填充率 0%
                   * （gwy-zhenti 100% 有值，但两源卷名是两套命名体系、按名匹配命中率 0%）。
                   * 所以按有无 id 分流，两种都给可点的去路（C32「降级≠死路」）：
                   *   · 有 paperId → 打开该卷；
                   *   · 无 paperId → 去统一题库按该考点检索（等价能力，同样是「练这些题」）。
                   */
                  {
                    const pid = cp.paperId ? String(cp.paperId) : ''
                    const label = String(cp.paper || '').replace(/（网友回忆版）|《行测》题|《申论》题/g, '')
                    const clickable = pid ? true : !!(onGo && cat)
                    const go = () => { if (pid) setOpenId(pid); else if (onGo) onGo('pool', { q: cat }) }
                    return (
                      <div
                        key={i}
                        data-kg-kadian-paper={pid || 'no-id'}
                        role={clickable ? 'button' : undefined}
                        tabIndex={clickable ? 0 : undefined}
                        title={pid ? '打开这套卷' : (clickable ? '该卷无原卷 id，去统一题库按此考点检索' : label)}
                        onClick={clickable ? go : undefined}
                        onKeyDown={clickable ? (e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go() } } : undefined}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8, marginBottom: 4, background: 'rgba(148,163,184,.06)', fontSize: 12, cursor: clickable ? 'pointer' : 'default' }}
                      >
                        <span style={{ width: 44, fontWeight: 700, color: C_BRAND }}>{String(cp.year || '—')}</span>
                        <span style={{ width: 50, color: 'var(--text-muted)' }}>{cp.region || ''}</span>
                        <span style={{ flex: 1 }}>{label}</span>
                        <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{cp.count + ' 题'}</span>
                        {clickable ? <span style={{ fontSize: 10.5, color: C_BRAND }}>{pid ? '打开 ›' : '去检索 ›'}</span> : null}
                      </div>
                    )
                  })}
              </div> : null}
            </div> : null}
            {list && list.subjects ? <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              <button style={{ ...KV_BTN, ...(filters.subject === '' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setFilters({ subject: '', year: '', province: '' })}>{'全部'}</button>
              {list.subjects.map((sc: any) =>
                <button
                  key={sc.subject}
                  style={{ ...KV_BTN, ...(filters.subject === sc.subject ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
                  onClick={() => setFilters({ subject: sc.subject, year: '', province: '' })}
                >{sc.subject + ' ' + sc.count}</button>)}
            </div> : null}
            {/* cycle-13 省份维度 chips：provinces facet 驱动（索引 v2 起可用；旧数据无 facet 时整行隐藏）
                cycle-44：chips 走 ui-kit 基建 KgChips（active 态调用方声明；render 锚点「省份」标签保留） */}
            {list && Array.isArray(list.provinces) && list.provinces.length ? <div>
              <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'省份'}</span>
              <KgChips gap={5} items={[
                { key: '', text: '全部', active: filters.province === '' },
                ...list.provinces.map((p: any) => ({
                  key: p.name,
                  text: p.name + ' ' + p.total,
                  active: filters.province === p.name,
                  title: p.subjects ? entries(p.subjects).map(([s, n]) => s + ' ' + n).join(' · ') + `（${p.minYear || '?'}-${p.maxYear || '?'}）` : p.name,
                })),
              ]} onPick={k => setFilters({ ...filters, province: filters.province === k ? '' : k })} />
            </div> : null}
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              {['2026', '2025', '2024', '2023', '2022', '2021', '2020'].map(y =>
                <button
                  key={y}
                  style={{ ...KV_BTN, ...(filters.year === y ? { background: 'rgba(99,102,241,.15)', color: C_BRAND, borderColor: C_BRAND } : {}) }}
                  onClick={() => setFilters({ ...filters, year: filters.year === y ? '' : y })}
                >{y}</button>)}
            </div>
            {/* cycle-35 R30：截断如实告知（total=服务端真实总数，服务端字段为单一事实源；
                客户端不再二次裁剪后自报数字——教训㊼）。仅在服务端声明 truncated 时提示。 */}
            {list && list.truncated ? <div style={{ fontSize: 11, color: C_WARN, marginBottom: 8, lineHeight: 1.6 }}>
              {'仅显示前 ' + (list.returned || (list.papers || []).length) + ' 套（共 ' + list.total + ' 套）——请用上方科目/年份/省份筛选收窄范围'}
            </div> : null}
            {!list ? <KgLoad label="加载中…" /> : null}
            {list ? <div style={{ maxHeight: '52vh', overflowY: 'auto' }}>
              {list.papers.map((p: any) =>
                <div
                  key={p.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 9, marginBottom: 4, cursor: 'pointer', background: 'rgba(148,163,184,.06)', fontSize: 12.5 }}
                  onClick={() => { if (initialMode === 'answer') setPpDeepLinkArmed(true); setOpenId(p.id) }}
                >
                  <span style={{ width: 46, fontWeight: 700, color: C_BRAND }}>{p.year || '—'}</span>
                  <span style={{ width: 58, color: 'var(--text-muted)' }}>{p.province || p.exam}</span>
                  <span style={{ flex: 1 }}>{p.subject + ' · ' + p.paperType}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{p.questionCount + ' 题'}</span>
                  {p.verified ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{'已核验'}</span> : null}
                </div>)}
            </div> : null}
          </Card>
          {/**
            * ── BL-BIZ-14：最近模考记录（此前 recent[] 零消费）──
            *
            * 用户问「这套卷我上周做过、多少分来着」——服务端一直有这个数据，
            * 客户端只用了两个聚合数字（total/avgRate），逐场记录从没渲染过。
            * 弱依赖：examHist 为 null 时整卡不渲染（列表页不受影响）。
            */}
          {examHist && Array.isArray(examHist.recent) && examHist.recent.length ? (() => {
            const rows = examHist.recent.slice(0, 8)
            return (
              <Card title={'最近模考 · ' + Number(examHist.total || rows.length) + ' 场（均分率 ' + (examHist.avgRate != null ? examHist.avgRate + '%' : '—') + '）'}>
                <div data-kg-exam-history="1">
                  {rows.map((h: any, i: number) => {
                    const rate = Number(h.rate || 0)
                    const color = rate >= 75 ? C_SUCCESS : rate >= 50 ? C_BRAND : C_WARN
                    // 完成度：答了多少 / 卷面多少 —— 只答一半却显示高正确率会误导（教训㊼：一个数字一个事实源）
                    const done = Number(h.answered || 0)
                    const t0 = h.ts ? new Date(Number(h.ts)) : null
                    const when = t0 && !isNaN(t0.getTime())
                      ? (t0.getFullYear() + '-' + String(t0.getMonth() + 1).padStart(2, '0') + '-' + String(t0.getDate()).padStart(2, '0'))
                      : '—'
                    return (
                      <div key={i} data-kg-exam-hist-row={String(h.paperId || i)}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, marginBottom: 4, background: 'rgba(148,163,184,.06)', fontSize: 12 }}>
                        <span style={{ width: 84, color: 'var(--text-muted)', fontSize: 11 }}>{when}</span>
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={String(h.paperId || '')}>{String(h.subject || '') + ' ' + String(h.year || '') + (h.paperId ? ' · ' + String(h.paperId).split('/').slice(-1)[0] : '')}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{'答 ' + done + ' 题'}</span>
                        <span style={{ fontWeight: 700, color, minWidth: 44, textAlign: 'right' }}>{rate + '%'}</span>
                        {h.paperId ? <button className="kg-navbtn" data-kg-exam-hist-open={String(h.paperId)}
                          style={{ fontSize: 10.5, padding: '1px 8px' }}
                          onClick={() => setOpenId(String(h.paperId))}>重看</button> : null}
                      </div>
                    )
                  })}
                </div>
              </Card>
            )
          })() : null}
        </div>
      )
    }


    /** 专题 → 练习枢纽 */
    /**
     * 专题练习枢纽（cycle-13 升级，组件名与 props 契约不变）：
     * 导航精简后「刷题 / 图形推理 / 深度题库 / 申论」四个一级入口全部收敛到本页分区 tab。
     * 分区结构：🧭 总览（v1.7.1 既有专题树，行为零变化）｜✏️ 行测刷题｜🔷 图形推理｜🧠 深度题库｜✍️ 申论｜📖 方法论。
     * 子视图懒挂载（visited 标记，首次进入才挂载）+ 常驻（display:none 隐藏）+ 固定 key：
     * 切换分区不重挂载、不丢状态、不重复请求（R9：子视图一律 h() 挂载，父 hook 数恒定）。
     */
    const TOPIC_HUB_TABS = [
      { id: 'overview', label: '总览' },
      { id: 'practice', label: '行测刷题' },
      { id: 'tuxing', label: '图形推理' },
      // cycle-63（用户要求）：深度题库分区已删除——数据层与语义完全并入统一池后，
      // 「按模块/按 kadian 抽题」在「✏️ 行测刷题」与「🗄 统一题库」都能完成，
      // 独立分区只剩重复入口价值。视图组件与路由登记同步移除。
      { id: 'essay', label: '申论' },
      { id: 'method', label: '方法论' },
    ]

    interface NativeTopicsViewProps {
      api: ViewApi; onGo: any; initialModule?: any
      /** cycle-49：外部深链直达指定枢纽分区（如 method 页「去专题方法论」） */
      initialTab?: string
    }
    export function NativeTopicsView({ api, onGo, initialModule = '', initialTab = '' }: NativeTopicsViewProps) {
      const [tree, setTree] = React.useState(null)
      const [channel, setChannel] = React.useState('xingce')
      // 深链优先级：initialTab（显式分区）> initialModule（历史语义→practice）> 总览。
      // cycle-49：initialTab 让 method/search 等页能一键把用户带到专题枢纽对应分区。
      const validTab = TOPIC_HUB_TABS.some(t => t.id === initialTab) ? initialTab : ''
      const seedSec = validTab || (initialModule ? 'practice' : 'overview')
      const [sec, setSec] = React.useState(seedSec)
      const [visited, setVisited] = React.useState(() => ({ overview: true, [seedSec]: true }))

      React.useEffect(() => { api('/topics').then(setTree).catch(() => setTree(null)) }, [api])

      const visit = (id: string) => {
        setSec(id)
        setVisited((v: any) => (v[id] ? v : { ...v, [id]: true }))
      }

      // 胶囊分区 tab 条（选中渐变；data-kg-hub-tab 供测试/脚本锚定）
      const tabRow = (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 14, padding: 4, background: 'rgba(148,163,184,.09)', borderRadius: 12 }}>
          {TOPIC_HUB_TABS.map(tb =>
            <button
              key={tb.id}
              data-kg-hub-tab={tb.id}
              style={{ ...KV_BTN, border: 0, padding: '7px 15px', fontSize: 12.5, fontWeight: 700, borderRadius: 9, ...(sec === tb.id ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' } : {}) }}
              onClick={() => visit(tb.id)}
            >{tb.label}</button>)}
        </div>
      )

      // ── 总览分区：既有专题树（行测/申论频道 + 练习入口），内部行为零变化 ──
      const chs = tree ? (tree.channels || []) : []
      const cur = chs.find((c: any) => c.id === channel) || chs[0]
      const go = (entry: any) => { if (entry && onGo) onGo(entry.view, entry.params || {}) }
      const st = tree ? (tree.stats || {}) : {}

      // 频道切换 + 统计
      const head = (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            {chs.map((c: any) =>
              <button
                key={c.id}
                data-kg-channel={c.id}
                style={{ ...KV_BTN, padding: '8px 18px', fontSize: 13, ...(c.id === channel ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
                onClick={() => setChannel(c.id)}
              >{isKgIconName(c.icon) ? <KgIcon name={c.icon} decorative={true} /> : null} {c.name + '频道'}</button>)}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 10, marginBottom: 14 }}>
            <Stat v={st.paperTotal} l="真题卷总数" color={C_BRAND} />
            <Stat v={st.xingcePapers} l="行测套卷" color="#0ea5e9" />
            <Stat v={st.essayPapers} l="申论套卷" color="#8b5cf6" />
            <Stat v={st.naokuTotal} l="深度标注题" color={C_SUCCESS} />
          </div>
        </div>
      )

      // 频道内的练习入口（cur 缺席时降级为提示，绝不抛错）
      const entriesCard = cur ? <Card title={'' + cur.name + '练习入口'}>
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>{cur.desc}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10 }}>
          {(cur.entries || []).map((e: any, i: any) =>
            <div
              key={i}
              style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 14, cursor: 'pointer', textAlign: 'center', background: 'rgba(148,163,184,.04)' }}
              onClick={() => go({ view: e.view, params: e.params })}
            >
              <div style={{ fontWeight: 800, fontSize: 13.5 }}>{e.label}</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 4 }}>{'点击进入'}</div>
            </div>)}
        </div>
      </Card>
        : <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'rocket', decorative: true }), ' 练习入口']}><KgEmpty text="专题数据暂不可用 — 可直接使用上方分区练习" /></Card>

      // 专题列表（按 kind 分组）
      const topics = cur ? (cur.topics || []) : []
      const groups: any = {}
      for (const t2 of topics) (groups[t2.kind] = groups[t2.kind] || []).push(t2)
      const KIND_LABEL = { module: '六大模块', category: '细分题型', 'essay-type': '申论题型' }

      const topicCards = entries(groups).map(([kind, list]) =>
        <Card {...{ key: kind }} title={((KIND_LABEL as Record<string, any>)[kind] || kind) + '（' + list.length + '）'}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 10 }}>
            {list.map((t2: any) =>
              <div
                key={t2.id}
                style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 13, cursor: 'pointer' }}
                onClick={() => go(t2.entry)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <span style={{ fontWeight: 800, fontSize: 13.5 }}>{t2.title}</span>
                  {t2.questionCount ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{t2.questionCount + ' 题'}</span> : null}
                  {t2.papers ? <span style={{ ...KV_TAG, fontSize: 10 }}>{t2.papers + ' 套'}</span> : null}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>{t2.desc || ''}</div>
                <div style={{ fontSize: 10.5, color: C_BRAND, marginTop: 6, fontWeight: 600 }}>{'开始练习 '}</div>
              </div>)}
          </div>
        </Card>)

      const overview = !tree
        ? <KgLoad label="加载专题…" />
        : <div>{head}{entriesCard}{...topicCards}</div>

      // 分区包裹：非当前分区 display:none 隐藏（保持挂载 → 状态不丢）
      const wrap = (id: string, node: any) => <div key={id} style={sec === id ? undefined : { display: 'none' }}>{node}</div>

      return (
        <div>
          {tabRow}
          {visited.overview ? wrap('overview', overview) : null}
          {/**
            * BL-UI-19：**四个分区挂载点必须透传 onGo**。
            *
            * 收敛前这里全部没传，而枢纽自己是有 onGo 的（`NativeTopicsView` 已解构）——
            * 后果：枢纽内「行测刷题」抽不到题时，「去题库管理」按钮因 `{onGo ? … : null}`
            * 直接不渲染；「图形推理」降级卡更是纯灰字（无任何可点去路）。
            * 这是 cycle-49「消灭死胡同」只做到一级视图、**没穿透到枢纽内部**的残留。
            */}
          {visited.practice ? wrap('practice', <NativePracticeView {...{ key: 'topic-practice' }} api={api} initialModule={initialModule || ''} onGo={onGo} onGoWrongbook={onGo ? () => onGo('wrongbook', {}) : undefined} />) : null}
          {visited.tuxing ? wrap('tuxing', <NativeTuxingView {...{ key: 'topic-tuxing' }} api={api} onGo={onGo} />) : null}
          {visited.essay ? wrap('essay', <NativeEssayView {...{ key: 'topic-essay' }} api={api} initialType="" onGo={onGo} />) : null}
          {visited.method ? wrap('method', <TopicMethodHub {...{ key: 'topic-method-hub' }} api={api} onGo={onGo} />) : null}
        </div>
      )
    }

    /**
     * 方法论技巧分区（cycle-13 新增，用户点名缺失）：两部分数据全部来自既有端点（只消费不新增）——
     * ① kaogong-skill 十主题方法论：/api/methods（目录）+ /api/method?topic=（markdown 正文）；
     * ② naoku 母题思维 / 易错点精选：/api/naoku/questions?count=20&random=0（ORDER BY id，确定性）
     *    过滤出带 mother/pitfalls 标注的题，取前 6 条做卡片。
     * 字段全部可选降级：目录缺失 / 题库未就绪 → 友好空态 + 静态引导卡，绝不抛错、绝不臆造字段。
     * R9：真组件（useState×6 + useEffect×2，hook 数恒定），由 NativeTopicsView 经 h() 挂载。
     */
    interface TopicMethodViewProps { api: ViewApi }
    export function TopicMethodView({ api }: TopicMethodViewProps) {
      const [open, setOpen] = React.useState('')                // 当前展开的方法论主题
      const [contents, setContents] = React.useState({})        // 主题正文缓存 { [topic]: content }
      const [busy, setBusy] = React.useState(false)
      const [pickOpen, setPickOpen] = React.useState(-1)

      // 债务清理：两处单端点取数迁 useApiData（与旧手写 effect 逐字等价——
      // 成功路径 transform 派生、异常/缺字段 fallback []，cancelled 防御由 hook 统一承担）。
      // hook 仍在组件顶部、数量恒定（R9）；本组件后续无早退 return。
      const { data: topics } = useApiData(api, '/methods', [], {
        transform: (d: any) => (d && Array.isArray(d.topics) ? d.topics : []), fallback: [],
      })
      // cycle-62 收敛：/naoku/questions?random=0 → /pool/questions?has=mother,pitfalls
      // （`has` 在服务端做 LENGTH(col)>0 过滤，替代「取 20 题再客户端过滤」的浪费）
      const { data: picks } = useApiData(api, '/pool/questions?count=20&source=naoku&has=mother,pitfalls', [], {
        transform: (d: any) => {
          const qs = (d && d.questions) || []
          return qs.filter((x: any) => x && ((x.dims && (x.dims.mother || x.dims.pitfalls)) || x.mother || x.pitfalls)).slice(0, 6)
        }, fallback: [],
      })

      const openTopic = async (label: string) => {
        if (open === label) { setOpen(''); return }
        setOpen(label)
        if (contents[label]) return
        setBusy(true)
        try {
          const d = await api('/method?topic=' + encodeURIComponent(label))
          setContents((c: any) => ({ ...c, [label]: (d && d.content) || '内容暂缺' }))
        } catch {
          setContents((c: any) => ({ ...c, [label]: '内容加载失败，请稍后重试' }))
        } finally { setBusy(false) }
      }

      // ① 方法论目录卡（网格）
      const methodGrid = topics === null
        ? <KgLoad label="加载方法论目录…" />
        : topics.length === 0
          ? <div style={{ fontSize: 12, color: C_WARN }}>{'方法论目录暂不可用（kaogong-skill 参考文件缺失）'}</div>
          : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
              {topics.map((tp: any) =>
                <div
                  key={tp.id || tp.label}
                  style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 13, cursor: 'pointer', textAlign: 'center', background: open === tp.label ? 'rgba(99,102,241,.07)' : 'rgba(148,163,184,.04)' }}
                  onClick={() => openTopic(String(tp.label))}
                >
                  <div style={{ fontWeight: 800, fontSize: 13 }}>{'' + tp.label}</div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 4 }}>{open === tp.label ? '点击收起' : '点击展开全文'}</div>
                </div>)}
            </div>

      // 展开的方法论正文（RichText 渲染 markdown）
      const methodDetail = open && contents[open]
        ? <Card title={'' + open + ' · 方法论全文'}>
            <RichText text={String(contents[open])} fontSize={12.5} maxHeight={'48vh' as any} />
          </Card>
        : open ? <Card title={'' + open}><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{busy ? '加载正文…' : '正文暂缺'}</div></Card> : null

      // ② 母题思维 / 易错点精选卡
      const pickCards = picks === null
        ? <KgLoad label="加载母题精选…" />
        : picks.length === 0
          ? <Card title="母题思维 / 易错点精选">
              <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.8 }}>
              {/*
                BL-COMPAT-02：原文案写「需 Node ≥ 22.19 内置 node:sqlite」——**不准确**。
                实测 Node 官方沿革：`node:sqlite` 在 **22.5.0** 引入，但 22.x 与
                23.0–23.3 必须加 `--experimental-sqlite` 才可用；**23.4.0 起免 flag**。
                用户按「≥22.19」去对照版本号，会得出「我够了」的错误结论，
                然后面对一个查不到原因的降级界面（正是㉘「陈旧文案是用户可见缺陷」同族）。
                现在宿主自身要求 `^24.22.3 || >=26.13.1`，正常安装的宿主必然满足；
                这条提示只在「宿主被换过 Node」或「GongkaoNaoku 分片缺失」时才有意义，
                所以文案改为**指向真实原因**（分片/存储层），不再给版本号误导。
              */}
              {'深度题库未就绪（需统一的 SQLite 存储层可用，且 GongkaoNaoku 分片已安装），母题精选暂缺。'}
                <div style={{ marginTop: 6, color: '#4f46e5' }}>{'可先阅读上方方法论；或在左栏面板「深度题库」分区练习（那里有未掌握时的回落方案）。'}</div>
              </div>
            </Card>
          : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 }}>
              {picks.map((q: any, i: number) =>
                <div key={q.id || i}>
                  <div
                    style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 13, cursor: 'pointer', background: pickOpen === i ? 'rgba(139,92,246,.06)' : 'rgba(148,163,184,.04)' }}
                    onClick={() => setPickOpen(pickOpen === i ? -1 : i)}
                  >
                    <div style={{ display: 'flex', gap: 5, marginBottom: 5, flexWrap: 'wrap' }}>
                      <span style={KV_TAG}>{q.module || '深度标注'}</span>
                      {q.type ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{q.type}</span> : null}
                      {q.mother ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{'母题'}</span> : null}
                      {q.pitfalls ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(239,68,68,.12)', color: C_DANGER }}>{'易错'}</span> : null}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 600, lineHeight: 1.6 }}>{String(q.kadian || q.stem || '').slice(0, 56) + (String(q.kadian || q.stem || '').length > 56 ? '…' : '')}</div>
                    <div style={{ fontSize: 10.5, color: C_BRAND, marginTop: 6, fontWeight: 600 }}>{pickOpen === i ? '收起 ' : '展开详情 '}</div>
                  </div>
                  {pickOpen === i ? <div style={{ border: '1.5px solid rgba(139,92,246,.35)', borderTop: 0, borderRadius: '0 0 12px 12px', padding: 12, background: 'rgba(139,92,246,.04)' }}>
                    {q.stem ? <div style={{ marginBottom: 8 }}><div style={{ fontWeight: 700, fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 3 }}>{'题干'}</div><RichText text={String(q.stem).slice(0, 400)} fontSize={11.5} maxHeight={160} /></div> : null}
                    {q.mother ? <div style={{ marginBottom: 8 }}><div style={{ fontWeight: 700, fontSize: 11.5, color: '#8b5cf6', marginBottom: 3 }}>{'母题思维'}</div><RichText text={q.mother} fontSize={11.5} maxHeight={200} /></div> : null}
                    {q.pitfalls ? <div><div style={{ fontWeight: 700, fontSize: 11.5, color: C_DANGER, marginBottom: 3 }}>{'易错点'}</div><RichText text={q.pitfalls} fontSize={11.5} maxHeight={200} /></div> : null}
                  </div> : null}
                </div>)}
            </div>

      return (
        <div>
          <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'method', decorative: true }), ' 方法论技巧（kaogong-skill 十主题）']}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>
              {'行测 / 申论 / 职测 / 综应 / 公基 / 公文 / 面试 / 时政 / 报考 / 复盘 十大主题备考方法论，点击主题展开全文。'}
            </div>
            {methodGrid}
          </Card>
          {methodDetail}
          <Card title="母题思维 / 易错点精选（深度题库标注）">
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>
              {'从 GongkaoNaoku 27506 题的五维标注中精选带「母题思维 / 易错点」的真题，点击卡片展开题干与标注全文。'}
            </div>
            {pickCards}
          </Card>
        </div>
      )
    }

    /**
     * 专题枢纽「📖 方法论」分区容器（cycle-18，用户明确要求）：
     * 「不要单独弄一个导航入口，放在专题下的方法论下即可」。
     *
     * 结构 = 主区 + 折叠附区：
     *  - 主区 = NativeHuasheng13View（花生十三体系，内置 25 篇语料，**零题库数据亦可用的底座**）
     *  - 附区 = TopicMethodView（kaogong-skill 十主题 + 深度题库母题精选，**依赖外部仓库安装**）
     *
     * 为什么保留附区而不直接删：后者是既有已交付能力，删掉等于悄悄移除功能；
     * 但两者数据域不同（huasheng13 六模块体系 vs 外部十主题仓库），混排会让读者以为是一套东西，
     * 因此用默认折叠的「另见」区隔开，并标明各自的数据依赖。
     *
     * R9：真组件，hook 数恒定（1 个 useState 管折叠态），子视图经 h() 挂载。
     */
    /** BL-UI-19：枢纽必须能向子视图转发跨视图出口（否则语料未安装时「去题库管理」是死链） */
    interface TopicMethodHubProps { api: ViewApi; onGo?: (v: string, params?: any) => void }
    export function TopicMethodHub({ api, onGo }: TopicMethodHubProps) {
      const [showLegacy, setShowLegacy] = React.useState(false)
      return (
        <div>
          <NativeHuasheng13View key="hs13-in-hub" api={api} initialSection="overview" onGo={onGo} />
          <div style={{ marginTop: 14, borderTop: '1px dashed rgba(148,163,184,.35)', paddingTop: 12 }}>
            <button
              key="legacy-toggle"
              className="kg-navbtn"
              data-kg-hub-legacy="1"
              onClick={() => setShowLegacy((v: any) => !v)}
            >{(showLegacy ? '收起 · ' : '展开 · ') + '另见：kaogong-skill 十主题方法论 + 深度题库母题精选'}</button>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', margin: '4px 0 0' }}>
              {'（这一部分是外部仓库内容：kaogong-skill 十主题 + GongkaoNaoku 母题精选；'}
              {'上方花生十三体系同样需要先在「题库管理」安装必选包 huasheng13，未装时上方会显示安装引导）'}
            </div>
            {showLegacy ? <TopicMethodView {...{ key: 'topic-method-legacy' }} api={api} /> : null}
          </div>
        </div>
      )
    }

    /** 申论练习 + 离线评改 */
    /** BL-UI-19：补 `onGo`（申论视图的评价历史空态需要「去整卷模考」等出口） */
    interface NativeEssayViewProps { api: ViewApi; initialType?: any; onGo?: (v: string, params?: any) => void }
    export function NativeEssayView({ api, initialType = '', onGo }: NativeEssayViewProps) {
      const [type, setType] = React.useState(initialType || '')
      const [list, setList] = React.useState(null)
      const [cur, setCur] = React.useState(null)
      const [answer, setAnswer] = React.useState('')
      const [result, setResult] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      // BL-BIZ-06：评分失败态（原 try/finally 无 catch，失败时用户停在作答页且零提示）
      const [gradeErr, setGradeErr] = React.useState(null)
      const [paperDetail, setPaperDetail] = React.useState(null)   // v1.7：材料区
      const [showMaterials, setShowMaterials] = React.useState(true)
      // cycle-14 体验：申论草稿本地暂存（localStorage，按 paperId:no 键）——误关/切题不丢作答
      const essayDraftKey = (q: any) => 'kg-essay-draft:' + (q && (q.id || (q.paperId + ':' + q.no)) || 'unknown')
      const readDraft = (q: any) => kgStorage.get(essayDraftKey(q))
      const writeDraft = (q: any, v: any) => { v ? kgStorage.set(essayDraftKey(q), v) : kgStorage.remove(essayDraftKey(q)) }
      // cycle-14：材料逐份折叠（用户诉求：全局折叠保留之外，材料 1/2/3/4 可单独折叠展开）
      const [collapsedMats, setCollapsedMats] = React.useState({})
      const toggleMat = (no: any) => setCollapsedMats((m: any) => ({ ...m, [no]: !m[no] }))
      // T-021：材料-题目联动（点关联段号 → 滚动并高亮；若目标材料处于折叠态先自动展开）
      const [hlNo, setHlNo] = React.useState(0)
      const matRefs = React.useRef({})
      const jumpToMaterial = (no: number) => {
        setShowMaterials(true)
        setCollapsedMats((m: any) => (m[no] ? { ...m, [no]: false } : m))   // 折叠中的关联材料自动展开，否则滚过去看不到正文
        setHlNo(no)
        setTimeout(() => {
          const el = matRefs.current[no]
          if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }, 160)
      }
      /** 把「材料 1、材料 3」解析成段号数组 */
      const parseMatNos = (txt: string): number[] => {
        const out: number[] = []
        for (const m of String(txt || '').matchAll(/材料\s*(\d+)/g)) out.push(+m[1])
        return out
      }
      /**
       * 是否为主观题（申论/大作文）——决定是否显示「你的作答」文本域。
       *
       * 判据（cycle-62）：有作答要求 requirement（申论「不超过 800 字」这类），
       * 或**没有任何 A–D 选项**（主观题靠文字作答）。
       * 反例（行测选择题）：有四选项 → 不显示 textarea（选项交互在 QwQuestionCard 里）。
       */
      const hasEssayForm = (q: any): boolean => {
        if (!q) return false
        if (String(q.requirement || '').trim()) return true
        const opts = (q && q.options) || {}
        const letters = Object.keys(opts)
        return !letters.some(k => /^[A-Da-d]$/.test(k))
      }

      const load = React.useCallback((t: any) => {
        setType(t); setList(null); setCur(null); setResult(null)
        api('/essay/list?limit=40' + (t ? '&type=' + encodeURIComponent(t) : '')).then(setList).catch(() => setList({ questions: [] }))
      }, [api])
      React.useEffect(() => { load(initialType || '') }, [load])

      const submit = async () => {
        if (!answer.trim() || !cur) return
        setBusy(true)
        try {
          // 大作文（分值≥35 或题干含「文章/议论文/自拟标题」）走结构论证制评分
          const isArticle = (cur.score || 0) >= 35 || /文章|议论文|自拟标题|联系实际/.test(cur.stem || '')
          const r = await api(isArticle ? '/essay/article' : '/essay/grade', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ paperId: cur.paperId, no: cur.no, answer, requirement: cur.requirement }),
          })
          setResult({ ...r, isArticle })
          // cycle-14：提交评分成功 → 清掉该题草稿（评分结果页已留存内容，重答从零开始）
          if (!r || !r.error) kgStorage.remove(essayDraftKey(cur))
        } catch (e: any) {
          /**
           * ── BL-BIZ-06：申论评分失败不得静默（业务审计实测的阻断项）──
           *
           * 收敛前是 `try { … } finally { setBusy(false) }` —— 没有 catch。
           * 评分接口异常时用户停在作答页，毫无提示；而结果页判据是
           * `if (result && !result.error)`，所以 `r.error` 时**既不显示错误也不显示结果**，
           * 用户看到的就是「点了提交，什么也没发生」。
           *
           * 修法：置错误态（作答区上方渲染，带重试）。
           */
          setGradeErr(String((e && e.message) || e || '评分失败'))
        } finally { setBusy(false) }
      }

      if (result && !result.error) {
        const pct = result.max ? Math.round(result.score / result.max * 100) : 0
        const color = pct >= 75 ? C_SUCCESS : pct >= 50 ? C_BRAND : C_WARN
        return (
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <button style={KV_BTN} onClick={() => { setResult(null); setAnswer(''); if (cur) writeDraft(cur, '') }}>{'重新作答'}</button>
              <button style={KV_BTN} onClick={() => { if (cur) writeDraft(cur, ''); setCur(null); setResult(null); setAnswer('') }}>{'换一题'}</button>
            </div>
            <Card title="评分结果">
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 14 }}>
                <span style={{ fontSize: 40, fontWeight: 800, color }}>{result.score}</span>
                <span style={{ fontSize: 16, color: 'var(--text-muted)' }}>{'/ ' + result.max}</span>
                <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{'(' + pct + '% · ' + result.chars + ' 字' + (result.limit ? ' / 限 ' + result.limit : '') + ')'}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: 8, marginBottom: 14 }}>
                {[['要点覆盖', result.dims.coverage, '权重50%'], ['结构条理', result.dims.structure, '权重20%'], ['字数合规', result.dims.length, '权重15%'], ['语言规范', result.dims.language, '权重15%']].map(([k, v, w]) =>
                  <div key={k} style={{ background: 'rgba(148,163,184,.08)', borderRadius: 10, padding: 10 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{k + ' ' + w}</div>
                    <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 4 }}>{v}</div>
                    <Bar pct={v} color={v >= 70 ? 'linear-gradient(135deg,#10b981,#34d399)' : v >= 40 ? undefined : 'linear-gradient(135deg,#f59e0b,#fbbf24)'} />
                  </div>)}
              </div>
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 6 }}>{'批改建议'}</div>
                {(result.feedback || []).map((f: any, i: any) => <div key={i} style={{ fontSize: 12.5, lineHeight: 1.7 }}>{'• ' + f}</div>)}
              </div>
              {(result.hitTerms || []).length > 0 ? <div style={{ marginBottom: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5 }}>{'已覆盖采分点'}</div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{result.hitTerms.map((t: any, i: any) => <span key={i} style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{t}</span>)}</div>
              </div> : null}
              {(result.missingTerms || []).length > 0 ? <div>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5 }}>{'可能遗漏的要点'}</div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{result.missingTerms.map((t: any, i: any) => <span key={i} style={{ ...KV_TAG, background: 'rgba(245,158,11,.12)', color: C_WARN }}>{t}</span>)}</div>
              </div> : null}
            </Card>
          </div>
        )
      }

      if (cur) {
        return (
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <button style={KV_BTN} onClick={() => { setCur(null); setAnswer('') }}>{'返回题目列表'}</button>
              <span style={KV_TAG}>{cur.year + ' ' + cur.exam + ' ' + cur.paperType}</span>
              {cur.score ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{cur.score + ' 分'}</span> : null}
            </div>
            <Card title={'第 ' + cur.no + ' 题'}>
              {/* cycle-25：题干/作答要求接入统一组件域（QwQuestionCard browse 只读）
                  cycle-62 七段修复（用户报「题目七段组件化显示有问题」）：
                  原实现只传 `{ no, score, stem, requirement }` 四个字段 →
                  **选项 / 答案 / 解析 / 材料全部不渲染**，行测选择题在这个页面
                  既不能作答也看不到答案（只剩下方申论 textarea）。
                  正解 = 照抄服务端字段传**七段全集**（browse 态 QwOptions 可点记录自选、
                  QwAnswerDims 完整显示解析与参考答案——cycle-30/31 的 browse 语义）。 */}
              <QwQuestionCard
                mode="browse"
                q={{
                  no: cur.no, score: cur.score,
                  // 1 来源 / 2 题型（本卷上下文已知，题目对象可能缺）
                  source: cur.source, exam: cur.exam, year: cur.year, region: cur.region,
                  paperFile: cur.paperFile, type: cur.type, module: cur.module,
                  // 3 材料：本题若绑定材料号，用材料正文补齐（无则整段隐藏）
                  groupMaterial: cur.groupMaterial || cur.material,
                  groupMaterialNo: cur.groupMaterialNo, materialRef: cur.materialRef,
                  // 4 题干 / 5 选项
                  stem: cur.stem, requirement: cur.requirement, options: cur.options,
                  // 6 答案 / 7 解析（双写法兼容：correctAnswer 与 answer 都透传）
                  correctAnswer: cur.correctAnswer, answer: cur.answer,
                  analysis: cur.analysis, dims: cur.dims, reference: cur.reference,
                } as any}
              />
              {/* 行测选择题的选项交互交由 QwQuestionCard（browse 态可点记录自选 + 对照判色）；
                  下方申论评分作答区仅对**主观题**显示（有 requirement 或无限选项形态）。 */}
              {cur.relatedMaterials ? <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap', fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                <span>{'关联材料：'}</span>
                {parseMatNos(cur.relatedMaterials).length
                  ? parseMatNos(cur.relatedMaterials).map(n =>
                      <button
                        key={n}
                        style={{ ...KV_BTN, padding: '1px 8px', fontSize: 11, borderColor: C_BRAND, color: C_BRAND }}
                        onClick={() => jumpToMaterial(n)}
                      >{'材料 ' + n}</button>)
                  : <span>{cur.relatedMaterials}</span>}
              </div> : null}
            </Card>
            {/* v1.7 给定材料阅读区（可折叠；考场必须先读材料）；cycle-14：逐份折叠——材料 N 标题可点击单独折叠/展开 */}
            <Card title={'给定材料' + (paperDetail && paperDetail.materials ? '（' + paperDetail.materials.length + ' 段）' : '')}>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button style={KV_BTN} onClick={() => setShowMaterials((v: any) => !v)}>{showMaterials ? '收起材料' : '展开材料（' + ((paperDetail && paperDetail.materials) || []).length + ' 段）'}</button>
                {showMaterials && paperDetail && paperDetail.materials && paperDetail.materials.length > 0 ? (() => {
                  const mats = paperDetail.materials
                  const allCollapsed = mats.every((mm: any) => collapsedMats[mm.no])
                  return <button
                    style={KV_BTN}
                    onClick={() => setCollapsedMats(() => {
                      const next: Record<string, any> = {}
                      for (const mm of mats) next[mm.no] = !allCollapsed
                      return next
                    })}
                  >{allCollapsed ? '全部展开' : '全部收起'}</button>
                })() : null}
                {paperDetail && paperDetail.materials && paperDetail.materials.length > 0 ? <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>{'点击「材料 N」标题可单独折叠 · 阅读材料后在下方作答区作答'}</span> : null}
              </div>
              {!paperDetail ? <KgLoad label="加载材料…" /> : null}
              {paperDetail && (!paperDetail.materials || paperDetail.materials.length === 0) ? <div style={{ fontSize: 12, color: C_WARN }}>{'该卷未附带材料（部分年份采集稿缺材料）'}</div> : null}
              {showMaterials && paperDetail && (paperDetail.materials || []).map((mm: any) => {
                const isCollapsed = !!collapsedMats[mm.no]
                const wordCount = String(mm.text || '').replace(/\s/g, '').length
                return (
                  <div
                    key={mm.no}
                    ref={(el: any) => { matRefs.current[mm.no] = el }}
                    style={{
                      marginBottom: 14, paddingBottom: isCollapsed ? 6 : 12, paddingTop: hlNo === mm.no ? 8 : 0,
                      paddingLeft: hlNo === mm.no ? 10 : 0,
                      borderBottom: '1px dashed rgba(148,163,184,.2)',
                      borderLeft: hlNo === mm.no ? '3px solid #6366f1' : '3px solid transparent',
                      background: hlNo === mm.no ? 'rgba(99,102,241,.06)' : 'transparent',
                      borderRadius: hlNo === mm.no ? 8 : 0,
                      transition: 'transform .25s, box-shadow .25s',
                    }}
                  >
                    <div
                      style={{ fontWeight: 700, fontSize: 11.5, color: C_BRAND, marginBottom: 5, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, userSelect: 'none' }}
                      onClick={() => toggleMat(mm.no)}
                      title={isCollapsed ? '展开材料 ' + mm.no : '折叠材料 ' + mm.no}
                    >
                      <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 12, height: 12, transition: 'transform .2s', transform: isCollapsed ? 'rotate(0deg)' : 'rotate(90deg)' }}><KgIcon name="chevron" size={12} /></span>
                      <span>{'材料 ' + mm.no}</span>
                      <span style={{ fontWeight: 400, fontSize: 10.5, color: 'var(--text-faint)' }}>{'约 ' + wordCount + ' 字' + (isCollapsed ? ' · 已折叠' : '')}</span>
                    </div>
                    {!isCollapsed ? <RichText text={mm.text} maxHeight={300} fontSize={12.5} /> : null}
                  </div>
                )
              })}
            </Card>
            {/* 申论/主观题作答区（cycle-62：仅主观题显示）——
                行测选择题在 QwQuestionCard 里点选项即可（browse 态记录自选 + 对照判色），
                再给一个空 textarea 既无语义也误导用户「这题要写作文」。
                判据：无限选项（无 A-D）或带 requirement（申论作答要求）→ 主观题。 */}
            {(hasEssayForm(cur)) ? <Card title="你的作答（离线评分，无需模型）">
              <textarea
                value={answer} onChange={e => { setAnswer(e.target.value); writeDraft(cur, e.target.value) }}
                placeholder="在此作答…建议分条（一、二、三 或 1. 2. 3.），要点覆盖权重最高（50%）"
                style={{ width: '100%', minHeight: 200, padding: 12, borderRadius: 10, border: '1.5px solid rgba(148,163,184,.35)', fontSize: 13, lineHeight: 1.75, fontFamily: 'inherit', resize: 'vertical', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)', boxSizing: 'border-box' }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '8px 20px', fontSize: 13, fontWeight: 700 }} disabled={busy || !answer.trim()} onClick={submit}>{busy ? '评分中…' : '提交评分'}</button>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{answer.replace(/\s/g, '').length + ' 字'}</span>
                <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }} title="作答内容已自动暂存在本机浏览器，误关页面或切换题目不会丢失">{'草稿已本地暂存，误关不丢'}</span>
              </div>
              {/* BL-BIZ-06：评分失败必须可见（原 try/finally 无 catch，失败时停在作答页零提示） */}
              {gradeErr ? <div data-kg-grade-err="1" style={{
                marginTop: 10, padding: '8px 12px', borderRadius: 8, fontSize: 12,
                background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', color: C_DANGER,
                display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
              }}>
                <span>{'评分失败：' + gradeErr}</span>
                <button className="kg-navbtn" style={{ marginLeft: 'auto' }}
                  onClick={() => { setGradeErr(null); void submit() }}>重试</button>
              </div> : null}
            </Card> : null}
          </div>
        )
      }

      return (
        <div>
          <Card title={'申论练习' + (list ? '（' + (list.questions || []).length + ' 题）' : '')}>
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              {['', '概括', '分析', '对策', '应用文', '大作文'].map(t =>
                <button
                  key={t || 'all'}
                  style={{ ...KV_BTN, ...(type === t ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
                  onClick={() => load(t)}
                >{t || '全部'}</button>)}
            </div>
            {!list ? <KgLoad label="加载中…" /> : null}
            {list ? (list.questions || []).map((q: any, i: any) =>
              <div
                key={i}
                style={{ padding: '9px 11px', borderRadius: 9, marginBottom: 5, background: 'rgba(148,163,184,.06)', cursor: 'pointer', fontSize: 12.5, lineHeight: 1.65 }}
                onClick={() => {
                setCur(q); setAnswer(readDraft(q)); setResult(null); setPaperDetail(null); setShowMaterials(true); setCollapsedMats({})
                api('/paper?id=' + encodeURIComponent(q.paperId)).then((d: any) => setPaperDetail(d)).catch(() => setPaperDetail({ materials: [] }))
              }}
              >
                <div style={{ display: 'flex', gap: 6, marginBottom: 3, flexWrap: 'wrap' }}>
                  <span style={KV_TAG}>{String(q.year)}</span>
                  <span style={{ ...KV_TAG, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{q.paperType}</span>
                  {q.score ? <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{q.score + '分'}</span> : null}
                </div>
                <div>{(q.stem || '').slice(0, 110) + ((q.stem || '').length > 110 ? '…' : '')}</div>
              </div>) : null}
          </Card>
        </div>
      )
    }
