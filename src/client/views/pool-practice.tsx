/**
 * views/pool-practice.tsx — 分层抽题就地练习（从 pool-view 外提）
 *
 * 承接：PoolSamplePractice（按模块/分层抽一组题 → 就地开练 → 提交判分，复用 QwPaperMode）。
 * 与主视图的分界是**职责**：本文件持有**一次练习会话**的状态（当前题、自选、判分结果），
 * 主视图持有的是检索条件与结果集；两者状态生命周期不同（会话态要能随抽题重置）。
 *
 * 纪律：七段卡与判分容器复用 question-kit（study-view 同构，不另造一套判分）；
 * QwZoomHost 包裹以支持题干图片放大；hook 在组件顶部；早退在 hooks 之后。
 */
import { h, React, KV_TAG, KV_BTN } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'
import { KgIcon } from '../components/primitives/KgIcon.js'
import { QwPaperMode, QwZoomHost } from '../question/question-kit.js'
import { poolOptionsOf } from './pool-shared.js'

/** 缺省无题集的稳定引用：效果依赖 qs 不得每次渲染造新数组。 */
const POOL_SAMPLE_NO_QUESTIONS: any[] = []

/**
 * 🃏 分层抽题练习卡（v1.38b）：**抽题结果的唯一呈现**——与卡片融合，不再「列表 + 练习区」两块重复。
 * 抽到的题直接可作答/判分/看解析，导航栏即 QwPaperMode 自带答题卡（点序号跳题 = 原列表的导航语义），
 * 单题详情入口移到卡头。完全复用 study-view.tsx 已验证的「选择→提交 /api/check→揭示反馈」范式：
 * · 题目映射走 questionToLegacyRow 的真实出站字段（correctAnswer 优先，非 answer——修旧显示缺陷）；
 * · QwPaperMode mode='practice' 承担题干/选项/材料/解析四区，selected/right/revealed 由本组件持有；
 * · 主观题（无选项）诚实降级并给「跳过此题」出口（C32 教训：降级≠死路）。
 */
export function PoolSamplePractice({ questions, api, onPickDetail }: any) {
  const qs = Array.isArray(questions) ? questions : POOL_SAMPLE_NO_QUESTIONS
  const [idx, setIdx] = React.useState(0)
  const [sel, setSel] = React.useState(null as any)
  const [result, setResult] = React.useState(null as any)
  const [busy, setBusy] = React.useState(false)
  const [submitErr, setSubmitErr] = React.useState('')
  const [stat, setStat] = React.useState({ done: 0, right: 0 })
  // 作答属于这一题+这张卷；切换题/重练/新题集后旧请求即使迟到也不能揭示或计分。
  const attemptRef = React.useRef({ generation: 0, abort: null as any })
  const q = qs[idx] || null
  const options = q ? poolOptionsOf(q.options || q.answer) : {}
  const hasOptions = Object.keys(options).length > 0
  const supersede = React.useCallback(() => {
    const cur = attemptRef.current
    cur.generation++
    const ctl = cur.abort
    cur.abort = null
    try { if (ctl && typeof ctl.abort === 'function') ctl.abort() } catch { /* 忽略已取消 */ }
    setSubmitErr('')
  }, [])
  React.useEffect(() => {
    supersede()
    setBusy(false)
    // 新题集是一张新卷：必须回第 1 题；只清结果不清 idx，会让短于旧卷的新卷整张卡消失。
    setIdx(0); setSel(null); setResult(null); setStat({ done: 0, right: 0 })
    return () => supersede()
  }, [qs, supersede])

  const submit = React.useCallback(async () => {
    if (!q || !sel || busy) return
    setSubmitErr('')
    const state = attemptRef.current
    const generation = ++state.generation
    const live = () => state.generation === generation
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
    state.abort = ctl
    setBusy(true); setResult(null)
    try {
      const r = await api('/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        ...(ctl ? { signal: ctl.signal } : {}),
        body: JSON.stringify({ question: q, answer: sel }),
      })
      if (!live()) return
      // 业务错误仍是 HTTP200；没有真实布尔判分不得揭示为“回答错误”或计入已答。
      if (!r || typeof r.isCorrect !== 'boolean') {
        setResult(null)
        setSubmitErr(String((r && (r.hint || r.error)) || '判分服务未返回结果，请重试'))
        return
      }
      setResult(r)
      setStat((s: any) => ({ done: s.done + 1, right: s.right + (r.isCorrect ? 1 : 0) }))
    } catch (e: any) {
      if (live()) {
        // 保留选择与题面；显示可重试原因，不能静默当作提交成功。
        setSubmitErr(String((e && e.message) || e || '判分请求失败，请重试'))
      }
    } finally {
      if (state.abort === ctl) state.abort = null
      if (live()) setBusy(false)
    }
  }, [q, sel, busy, api])

  const next = React.useCallback(() => {
    supersede()
    setBusy(false)
    setIdx((i: number) => Math.min(i + 1, qs.length - 1))
    setSel(null); setResult(null)
  }, [qs.length, supersede])

  const reset = React.useCallback(() => {
    supersede(); setBusy(false); setIdx(0); setSel(null); setResult(null); setStat({ done: 0, right: 0 })
  }, [supersede])

  if (!q) return null
  const answered = !!result
  const correct = answered && !!result.isCorrect
  const rightAnswer = result ? (result.correctAnswer || result.answer || q.correctAnswer || q.answer) : (q.correctAnswer || q.answer)

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={KV_TAG}>第 {idx + 1}/{qs.length} 题 · 已答 {stat.done} · 对 {stat.right}</span>
        {onPickDetail && q.canonicalId ? (
          <button style={KV_BTN} onClick={() => onPickDetail(q.canonicalId)}>{[h(KgIcon, { key: 'ic', name: 'search', decorative: true }), ' 单题详情']}</button>
        ) : null}
        <button style={{ ...KV_BTN, marginLeft: 'auto' }} onClick={reset}>重练本轮</button>
      </div>
      <QwZoomHost children={
        <QwPaperMode
          mode="practice"
          questions={qs.map((qq: any, i: number) => ({
            no: qq.no || qq.number || i + 1, score: qq.score, type: qq.type || qq.qtype,
            module: qq.module || '', kadian: qq.kadian || '', source: qq.source || '',
            exam: qq.exam, year: qq.year, region: qq.region, paperFile: qq.paperFile,
            stem: qq.stem, options: poolOptionsOf(qq.options || qq.answer), analysis: qq.analysis,
            dims: qq.dims, groupMaterial: qq.groupMaterial || '', groupMaterialNo: qq.groupMaterialNo || 0,
            materialRef: qq.materialRef, sources: qq.sources, requirement: qq.requirement, reference: qq.reference,
            correctAnswer: qq.correctAnswer || qq.answer,
          }))}
          current={idx}
          onJump={(i: number) => { supersede(); if (i >= 0 && i < qs.length && i !== idx) { setIdx(i); setSel(null); setResult(null) }; setBusy(false) }}
          paperMeta={{ subject: q.module || '分层抽题' }}
          selected={sel || undefined}
          right={rightAnswer || undefined}
          revealed={answered}
          disabled={answered}
          onSelect={(L: string) => { if (!answered) setSel(L) }}
        />
      } />
      {!hasOptions ? (
        <div style={{ fontSize: 11, color: C_AMBER, background: 'rgba(245,158,11,.08)', borderRadius: 8, padding: '7px 10px', marginTop: 8 }}>
          主观题（无选项）暂不支持在线判分。
          <button style={{ ...KV_BTN, marginLeft: 8 }} onClick={next}>{idx < qs.length - 1 ? '跳过此题 ' : '已是最后一题'}</button>
        </div>
      ) : !answered ? (
        sel ? <button className="kg-navbtn on" style={{ marginTop: 8, padding: '8px 18px', borderRadius: 10 }} disabled={busy} onClick={submit}>
          {busy ? '判分中…' : '提交判分'}
        </button> : <div style={{ fontSize: 11, color: 'var(--text-faint,#94a3b8)', marginTop: 8 }}>选择一个选项后提交</div>
      ) : (
        <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: correct ? 'rgba(16,185,129,.08)' : 'rgba(239,68,68,.08)', fontSize: 12 }}>
          <span style={{ color: correct ? '#059669' : '#dc2626', fontWeight: 700 }}>{correct ? '回答正确' : '回答错误'}</span>
          {' · 你的答案 ' + sel + ' · 正确答案 ' + String(rightAnswer || '—')}
          {idx < qs.length - 1
            ? <button style={{ ...KV_BTN, marginLeft: 10 }} onClick={next}>下一题 </button>
            : <button style={{ ...KV_BTN, marginLeft: 10 }} onClick={reset}>本轮完成 · 再来一轮</button>}
        </div>
      )}
      {submitErr ? (
        <div role="status" aria-live="polite" data-kg-practice-error="1" style={{ fontSize: 11.5, color: C_AMBER, marginTop: 8 }}>
          {'判分未完成：' + submitErr}
          {!busy && sel ? <button style={{ ...KV_BTN, marginLeft: 8 }} onClick={submit}>重试判分</button> : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 主视图。
 *
 * ⚠️ hook 纪律（cycle-24 C24-2）：全部 hook 在顶部，**早退 return 必须在最后一个 hook 之后**。
 * ⚠️ 早退守卫用 `st === null`（未加载）而不是 `!st`（未就绪）——未就绪是**合法状态**，
 *    必须在视图内降级展示（卡片级），不能提前 return 把整个视图清空。
 */
