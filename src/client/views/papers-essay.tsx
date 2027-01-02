/**
 * views/papers-essay.tsx — 申论评改视图（从 papers-view 外提）
 *
 * 承接：NativeEssayView（申论逐题评改：材料折叠 + 作答暂存 + 提交评改 + 贯史对照）。
 * 与 NativePapersView 的分界是**职责**：申论是主观题链路（本地草稿暂存 + 服务端评改），
 * 与真题卷客观题判分链路没有共享状态。
 *
 * 本文件独占的本地态：申论草稿（kg-essay-draft: 命名空间，走 kgStorage 门面，隐私模式静默降级）。
 * 草稿键与读写函数留在此处——只服务本视图，上提到父层会让「草稿语义」与「卷库语义」耦合。
 */
import { React, Bar, Card, RichText, KV_TAG, KV_BTN, KgLoad, kgStorage } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { KgIcon } from '../components/primitives/KgIcon.js'
import { QwQuestionCard } from '../question/question-kit.js'
import { useKgSearchSlot } from '../hooks/index.js'

const kgEssayErr = (e: any, fallback = '请求失败') => String((e && e.message) || e || fallback)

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
  const [listErr, setListErr] = React.useState('')
  const [paperErr, setPaperErr] = React.useState('')
  const listSlot = useKgSearchSlot()
  const paperSlot = useKgSearchSlot()
  const gradeSlot = useKgSearchSlot()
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
  // 延时滚动的计划与计时器只归当前已挂载观察者；换题、重复定位或卸载不得执行旧回调。
  const jumpPlanRef: any = React.useRef(null)
  const cancelMaterialJump = () => {
    const plan = jumpPlanRef.current
    if (!plan) return
    jumpPlanRef.current = null
    try { clearTimeout(plan.timer) } catch { /* 已触发，代次仍保证拒旧 */ }
    plan.disposed = true
  }
  React.useEffect(() => {
    const plan = jumpPlanRef.current
    if (plan) plan.disposed = false
    return cancelMaterialJump
  }, [])
  const jumpToMaterial = (no: number) => {
    cancelMaterialJump()
    setShowMaterials(true)
    setCollapsedMats((m: any) => (m[no] ? { ...m, [no]: false } : m))   // 折叠中的关联材料自动展开，否则滚过去看不到正文
    setHlNo(no)
    const plan: any = { disposed: false, timer: null, no }
    plan.timer = setTimeout(() => {
      if (jumpPlanRef.current !== plan || plan.disposed) return
      jumpPlanRef.current = null
      plan.timer = null
      const el = matRefs.current[no]
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 160)
    jumpPlanRef.current = plan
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
    cancelMaterialJump(); paperSlot.cancel(); gradeSlot.cancel()
    const req = listSlot.begin()
    setType(t); setList(null); setCur(null); setResult(null); setListErr(''); setGradeErr(null); setBusy(false)
    api('/essay/list?limit=40' + (t ? '&type=' + encodeURIComponent(t) : ''), { signal: req.signal }).then((d: any) => {
      if (!req.live()) return
      if (d && d.error) { setList(null); setListErr(String(d.hint || d.error)); return }
      setList(d && typeof d === 'object' ? { ...d, questions: Array.isArray(d.questions) ? d.questions : [] } : { questions: [] })
    }).catch((e: any) => { if (req.live()) { setList(null); setListErr(kgEssayErr(e, '申论题目列表加载失败')) } })
      .finally(() => { req.done() })
  }, [api, listSlot, paperSlot, gradeSlot])
  React.useEffect(() => { load(initialType || '') }, [load])

  const openQuestion = (q: any) => {
    cancelMaterialJump(); gradeSlot.cancel(); setBusy(false); setGradeErr(null)
    setCur(q); setAnswer(readDraft(q)); setResult(null); setPaperDetail(null); setPaperErr(''); setShowMaterials(true); setCollapsedMats({})
    const req = paperSlot.begin()
    api('/paper?id=' + encodeURIComponent(q.paperId), { signal: req.signal }).then((d: any) => {
      if (!req.live()) return
      if (d && d.error) { setPaperDetail(null); setPaperErr(String(d.hint || d.error)); return }
      setPaperErr(''); setPaperDetail(d && typeof d === 'object' ? { ...d, materials: Array.isArray(d.materials) ? d.materials : [] } : { materials: [] })
    }).catch((e: any) => { if (req.live()) { setPaperDetail(null); setPaperErr(kgEssayErr(e, '材料加载失败')) } })
      .finally(() => { req.done() })
  }
  const leaveQuestion = () => {
    if (cur) writeDraft(cur, '')
    cancelMaterialJump(); paperSlot.cancel(); gradeSlot.cancel(); setBusy(false); setGradeErr(null)
    setCur(null); setResult(null); setAnswer(''); setPaperDetail(null); setPaperErr('')
  }

  const submit = async () => {
    if (!answer.trim() || !cur) return
    const question = cur
    const text = answer
    const req = gradeSlot.begin()
    setBusy(true)
    setGradeErr(null)
    try {
      // 大作文（分值≥35 或题干含「文章/议论文/自拟标题」）走结构论证制评分
      const isArticle = (question.score || 0) >= 35 || /文章|议论文|自拟标题|联系实际/.test(question.stem || '')
      const r = await api(isArticle ? '/essay/article' : '/essay/grade', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: req.signal,
        body: JSON.stringify({ paperId: question.paperId, no: question.no, answer: text, requirement: question.requirement }),
      })
      if (!req.live()) return
      if (!r || typeof r !== 'object' || r.error) {
        setGradeErr(String((r && (r.hint || r.error)) || '评分服务未返回有效结果'))
        return
      }
      setResult({ ...r, isArticle })
      // cycle-14：提交评分成功 → 清掉该题草稿（评分结果页已留存内容，重答从零开始）
      kgStorage.remove(essayDraftKey(question))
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
      if (req.live()) setGradeErr(kgEssayErr(e, '评分失败'))
    } finally { req.done(); if (req.live()) setBusy(false) }
  }

  if (result && !result.error) {
    const pct = result.max ? Math.round(result.score / result.max * 100) : 0
    const color = pct >= 75 ? C_SUCCESS : pct >= 50 ? C_BRAND : C_WARN
    return (
      <div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <button style={KV_BTN} onClick={() => { setResult(null); setAnswer(''); if (cur) writeDraft(cur, '') }}>{'重新作答'}</button>
          <button style={KV_BTN} onClick={leaveQuestion}>{'换一题'}</button>
        </div>
        <Card title="评分结果">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 40, fontWeight: 800, color }}>{result.score}</span>
            <span style={{ fontSize: 16, color: 'var(--text-muted)' }}>{'/ ' + result.max}</span>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{'(' + pct + '% · ' + result.chars + ' 字' + (result.limit ? ' / 限 ' + result.limit : '') + ')'}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: 8, marginBottom: 14 }}>
            {(result.isArticle
              ? [['结构条理', result.dims.structure, '权重40%'], ['论证深度', result.dims.argument, '权重30%'], ['语言规范', result.dims.language, '权重30%']]
              : [['要点覆盖', result.dims.coverage, '权重50%'], ['结构条理', result.dims.structure, '权重20%'], ['字数合规', result.dims.length, '权重15%'], ['语言规范', result.dims.language, '权重15%']]).map(([k, v, w]) =>
              <div key={k} style={{ background: 'rgba(148,163,184,.08)', borderRadius: 10, padding: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{k + ' ' + w}</div>
                <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 4 }}>{Number.isFinite(Number(v)) ? v : '—'}</div>
                <Bar pct={Number.isFinite(Number(v)) ? Number(v) : 0} color={Number(v) >= 70 ? 'linear-gradient(135deg,#10b981,#34d399)' : Number(v) >= 40 ? undefined : 'linear-gradient(135deg,#f59e0b,#fbbf24)'} />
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
          <button style={KV_BTN} onClick={leaveQuestion}>{'返回题目列表'}</button>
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
          {paperErr ? <div role="status" aria-live="polite" data-kg-paper-err="1" style={{ fontSize: 12, color: C_DANGER }}>
            {'材料加载失败：' + paperErr}
            <button type="button" className="kg-navbtn" style={{ marginLeft: 8, fontSize: 11 }} onClick={() => cur && openQuestion(cur)}>重试</button>
          </div> : null}
          {!paperDetail && !paperErr ? <KgLoad label="加载材料…" /> : null}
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
          {gradeErr ? <div role="status" aria-live="polite" data-kg-grade-err="1" style={{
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
        {!list && !listErr ? <KgLoad label="加载中…" /> : null}
        {listErr ? <div role="status" aria-live="polite" data-kg-essay-list-err="1" style={{ padding: '12px 0', fontSize: 12.5, color: C_DANGER }}>
          {'申论题目列表加载失败：' + listErr}
          <button type="button" className="kg-navbtn" style={{ marginLeft: 8, fontSize: 11.5 }} onClick={() => load(type)}>重试</button>
        </div> : null}
        {list ? (list.questions || []).map((q: any, i: any) =>
          <div
            key={i}
            style={{ padding: '9px 11px', borderRadius: 9, marginBottom: 5, background: 'rgba(148,163,184,.06)', cursor: 'pointer', fontSize: 12.5, lineHeight: 1.65 }}
            onClick={() => openQuestion(q)}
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
