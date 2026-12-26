/**
 * views/papers-exam.tsx — 整卷模考视图（从 papers-view 外提）
 *
 * 承接：NativeExamView（T-016 整卷模考：计时作答 → 交卷 → 模块得分分布）。
 * 与 NativePapersView 的分界是**职责**：本文件是「限时整卷作答」一条独立链路（exam 域
 * start/submit 三端点），而 NativePapersView 是卷库浏览 + 单卷三模式。两者无共享状态。
 *
 * 纪律：hook 全部在组件顶部，早退在 hooks 之后；七段卡与答题卡复用 question-kit。
 */
import { React, Bar, Card, KV_TAG, KV_BTN, KgLoad } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { QwPaperMode, QwZoomHost } from '../question/question-kit.js'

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