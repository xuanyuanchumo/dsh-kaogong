/**
 * views/papers-detail.tsx — 单卷详情（三模式：全卷浏览 / 限时答题 / 单题学习）
 *
 * 承接自 papers-view 的详情区：整卷取数（/paper?id）、材料逐份折叠、自答对照（全卷模式）、
 * exam 域三端点（答题模式：start 剥答案 → 倒计时 → submit 服务端判分）、单题即时判分（学习模式）。
 *
 * ── 为什么整块搬出而不是从父层传 53 个 props ──
 *   详情区的状态（browseIdx / browseSel / browseReveal / paperMode / answer 三态 / learn 五态 / collapsedMats）
 *   **只服务这一张详情页**，父层从不读它们。把它们留在父层会形成「父层持有子页私有状态」
 *   的反向耦合：任何模式新增都要改父层签名。搬迁后详情自洽——父层只给 paperId/api/onGo/onClose。
 *
 * ── 行为零变化 ──
 *   逻辑逐字保留，只有两处**等价改写**：
 *     ① 父层的 `openId` state → 本组件的 `paperId` prop（父层持有「打开哪张卷」）；
 *     ② 换卷重置 effect 的依赖 `[openId]` → `[paperId]`（同一驱动源，同一次换卷）。
 *   文案、样式、类名、data-kg-* 锚点、判分口径、倒计时时长全部不动。
 *
 * ── 纪律 ──
 *   hook 全部在组件顶部（倒计时 effect + 两个取数无关 effect），早退在全部 hooks 之后；
 *   子区块一律 JSX 真挂载；事件驼峰；绝不 role="alert"。
 */
import { React, Bar, Card, RichText, KV_TAG, KV_BTN, KgLoad, KgErr, KgEmpty } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { KgIcon } from '../components/primitives/KgIcon.js'
import { QwZoomHost, QwPaperMode } from '../question/question-kit.js'
import { useApiData } from '../hooks/index.js'

/** 详情 props：父层只给「打开哪张卷 + 取数口 + 去路」，不参与详情内部状态 */
interface PapersDetailProps {
  api: ViewApi
  paperId: string
  onClose: () => void
  onGo?: (view: string, params?: any) => void
  /** 深链开考：父层在「exam 别名路由」命中时置 true，本组件消费一次后由父层清除 */
  deepLinkAnswer?: boolean
  onDeepLinkConsumed?: () => void
}

export function PapersDetail({ api, paperId, onClose, onGo, deepLinkAnswer, onDeepLinkConsumed }: PapersDetailProps) {
  // 换卷取数：paperId 为空不取数（父层只在打开时才挂载本组件，保留同一守卫语义）
  const { data: detailData, loading: detailLoading, reload: reloadDetail } = useApiData(api,
    paperId ? '/paper?id=' + encodeURIComponent(paperId) : null, [],
    { fallback: { error: '加载失败' } })
  const detail: any = (paperId && detailLoading) ? null : detailData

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
// 深链开考：父层在「exam 别名路由」命中时置 deepLinkAnswer=true → 首次挂载即直入答题模式
// （原实现在父层换卷 effect 里读 ppDeepLinkArmed 决定 browse/answer，语义等价搬迁）
const [paperMode, setPaperMode] = React.useState(deepLinkAnswer ? 'answer' : 'browse')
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
  if (answerBusy || !paperId) return
  setAnswerBusy(true)
  setAnswerErr(null)
  try {
    const d = await api('/paper/exam/start?id=' + encodeURIComponent(paperId))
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
// 答题模式：服务端判分结果 → 每题解析揭示（卷面 correctAnswer 由 start 不下发，
// 交卷后从 report.detail（mine/right/isCorrect）重建每题判色 + 用 detail.questions 的 analysis 展示解析）
// cycle-14：材料逐份折叠（用户诉求：给定材料除全局折叠外，支持材料 1/2/3/4 单独折叠展开）。
// 键=材料段号，值=true 表示该份折叠；换卷时重置为全展开。
const [collapsedMats, setCollapsedMats] = React.useState({})
const toggleMat = (no: any) => setCollapsedMats((m: any) => ({ ...m, [no]: !m[no] }))
const mats = (detail && detail.materials) || []
const allCollapsed = mats.length > 0 && mats.every((m: any) => collapsedMats[m.no])
// 债务清理：换卷副作用（5 处同步状态重置）留在纯 effect，取数迁 useApiData。
// cycle-26 D-2 修复保留：渲染用值不进取数依赖；换卷由 paperId 单独驱动，无无限循环。
React.useEffect(() => {
  if (!paperId) return
  setCollapsedMats({})   // cycle-14：换卷重置材料折叠态（新卷默认全展开）
  setBrowseIdx(0)   // cycle-27：换卷重置整卷浏览当前题
  setBrowseSel({})   // cycle-30：换卷重置自答对照态（自选 + 揭示）
  setBrowseReveal({})
}, [paperId])

  // ── R9 早退守卫：全部 hooks（含倒计时 effect）之后 ──
  if (!detail) return <KgLoad label="加载试卷…" />

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <button style={KV_BTN} onClick={() => onClose()}>{'返回列表'}</button>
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
