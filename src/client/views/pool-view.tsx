/**
 * pool-view.tsx — NativePoolView 统一题库视图（cycle-34 阶段 1 · K-4）
 *
 * 定位（研究 13/14/15 阶段 1）：把「散落各源的题库」收敛成「一张可查询的知识库」的
 * **可见面**。用户在这里看到：库状态（白盒）· 跨源检索（去重聚合）· 分层抽题 · 关系图。
 *
 * ── 三性设计（cycle-34 用户要求：扩展性 / 观测性 / 维护性）──
 * ① **扩展性**：视图只消费 `/api/pool/*` 的**通用契约**，不硬编码任何源名/字段名；
 *     新增源/新增端点时**本文件零改动**（源清单在服务端注册表，关系词表在服务端词表）。
 * ② **观测性**：所有字段视为可选，缺失即**卡片级降级**（绝不 role="alert"）；
 *     数字口径一律服务端给（面板不二次裁剪、不自报数字——cycle-20 教训㊼）。
 * ③ **维护性**：顶层名统一 `Pool*` 前缀（combo 单作用域防重名——教训⑨）；
 *     组件拆分清晰（本文件只做视图，不含算法）；hook 全部在顶部、早退在最后（cycle-24 C24-2）。
 *
 * ── 组件规范（cycle-24 纪律）──
 *   · 视图自治 fetch（父层不下发 data）
 *   · props 窄口径：`{ api, initialModule? }`
 *   · 所有接口字段缺失即降级，绝不抛错进 ErrorBoundary
 *
 * ── 按职责拆分（BL-SPLIT-01 收口）──
 *   本文件只保留 NativePoolView 的**编排**：检索条件/结果集/抽题触发与分区装配。
 *   展示与交互块按职责外提到同目录模块（导出面在本文件末尾收口，消费方零改动）：
 *     · pool-shared.ts    props 契约 + 关系词降级副本 + 字节/时间/选项归一（零 JSX）
 *     · pool-status.tsx   库状态卡（PoolStatusCard / PoolMetric）
 *     · pool-image.tsx    图片检索链路（上传 → 多 provider → 聚合去重 + 模型偏好记忆）
 *     · pool-detail.tsx   单题详情 + 四个关系/操作按钮（只被详情挂载）
 *     · pool-practice.tsx 分层抽题就地练习（持有一次练习会话的状态）
 *   依赖方向单向：view → status/image/detail/practice → shared，被外提模块不反向 import 本文件。
 */
import { h, React, Card, KV_TAG, KV_BTN, KgLoad } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'
// 外提的展示块与共享层（导出面在文件末尾收口，消费方零改动）
import type { NativePoolViewProps } from './pool-shared.js'
import { PoolStatusCard } from './pool-status.js'
import { PoolImageSearch } from './pool-image.js'
import { PoolSearchRow } from './pool-search.js'
import { PoolDetail } from './pool-detail.js'
import { PoolSamplePractice } from './pool-practice.js'
import { observePoolRebuild, poolRebuildScope } from '../hooks/poolRebuildPoll.js'
import { classifyPoolRead, poolReadNoticeSuffix } from '../../shared/poolResponse.js'

    export function NativePoolView({ api, initialModule, initialCategory = '', initialQuery = '', onGo }: NativePoolViewProps) {
  /* ── hooks 顶部恒定 ── */
  const [st, setSt] = React.useState(null)          // /api/pool/status
  const [q, setQ] = React.useState('')                // 检索词
  const qRef = React.useRef('')                       // 与 q 同步的输入快照——消除 onChange→点检索的闭包时序窗口
  const [results, setResults] = React.useState(null) // 检索结果
  const [searching, setSearching] = React.useState(false)
  const [detail, setDetail] = React.useState(null)   // 单题详情
  const [sampled, setSampled] = React.useState(null) // 抽题结果
  const [sampleNotice, setSampleNotice] = React.useState('') // 抽题业务失败/空集的显式提示
  const [searchNotice, setSearchNotice] = React.useState('') // 搜索失败/空集与可重试降级
  const [module, setModule] = React.useState(initialModule || '')
  const [busy, setBusy] = React.useState(false)       // 重建中
  const [rebuildDone, setRebuildDone] = React.useState(false)
  const [err, setErr] = React.useState('')
  const [imgOpen, setImgOpen] = React.useState(false) // 🖼 图片搜题子区展开态（并入跨源统一检索区）
  const [jobHint, setJobHint] = React.useState('')
  const aliveRef = React.useRef(true)
  const [rebuildScope] = React.useState(poolRebuildScope)
  // 搜索与抽题各有独立请求槽：晚到响应不能覆盖更新的一次查询，卸载使在途任务失效。
  const readSeqRef = React.useRef({ search: 0, sample: 0, searchAbort: null as any, sampleAbort: null as any })
  const beginRead = React.useCallback((kind: 'search' | 'sample') => {
    const slot = readSeqRef.current
    const abortKey = kind === 'search' ? 'searchAbort' : 'sampleAbort'
    try { slot[abortKey]?.abort() } catch { /* 旧请求已结束 */ }
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
    slot[abortKey] = ctl
    const ticket = ++slot[kind]
    return { ctl, live: () => aliveRef.current && slot[kind] === ticket && !ctl?.signal.aborted }
  }, [])
  const cancelSearch = React.useCallback(() => { beginRead('search') }, [beginRead])
  // 详情获取/关闭/卸载共用同一个归属槽：迟到的 fetch 不得重新打开已关闭抽屉。
  const pickSeqRef = React.useRef({ generation: 0, abort: null as any })
  const cancelPick = React.useCallback(() => {
    const state = pickSeqRef.current
    state.generation++
    const prev = state.abort
    state.abort = null
    try { if (prev) prev.abort() } catch { /* 旧详情请求已取消 */ }
  }, [])
  const closeDetail = React.useCallback(() => {
    cancelPick()
    setDetail(null)
  }, [cancelPick])

  const load = React.useCallback(async (options: { preserveError?: boolean } = {}) => {
    try {
      const d = await api('/pool/status')
      if (!aliveRef.current) return false
      setSt(d)
      if (!options.preserveError) setErr('')
      return true
    } catch (e: any) {
      if (aliveRef.current && !options.preserveError) setErr(String((e && e.message) || e))
      return false
    }
  }, [api])

  React.useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      cancelPick()
      beginRead('search'); beginRead('sample') // 使全部在途搜索/抽题失效并中止(若有)
      rebuildScope.abort()
    }
  }, [cancelPick, rebuildScope, beginRead])
  // api/load 引用更新只重新取主状态；真正卸载才中止本实例自己的作业观察。
  React.useEffect(() => { load() }, [load])

  /**
   * cycle-65：`initialQuery` 深链——从「🎯 专题 → 🧭 总览 → 行测频道」点某个**题型**
   * （片段阅读/逻辑填空/图形推理…）时，直接带该题型名进统一题库并**立即检索出该题型的题**。
   *
   * 背景：行测频道的题型 entry 原指向已删除的 `deepbank` 视图（点进去路由不到）。
   * 落点改为统一题库后，仅传参不自动检索的话用户还得自己再敲一次关键词——
   * 那是「能进去但要手动再操作一遍」的半成品体验。故此处挂载即搜。
   */
  /**
   * cycle-65：`initialCategory` 深链——从「🎯 专题 → 🧭 总览 → 行测频道」点某个**细分题型**
   * （逻辑判断/定义判断/片段阅读…）时，挂载即按该题型**精确过滤**取题并展示。
   *
   * ⚠️ 为什么不用 `pool/search?q=题型名`（我上一版的做法，已证伪）：
   * search 是**全文检索**，不是按题型字段过滤。实测「定义判断」命中 5 条里仅 1 条真属该题型
   * （其余是解析里恰好出现了这几个字）→ 用户点题型看到一堆杂题。
   * 正解 = `pool/questions?category=<题型>` 按 `question.category` **等值**过滤。
   */
  const bootCatRef = React.useRef(false)
  React.useEffect(() => {
    const cat0 = String(initialCategory || '').trim()
    if (bootCatRef.current || !cat0) return
    bootCatRef.current = true
    ;(async () => {
      const ticket = beginRead('sample')
      setBusy(true)
      try {
        const d = await api('/pool/questions?category=' + encodeURIComponent(cat0) + '&count=10', ticket.ctl ? { signal: ticket.ctl.signal } : undefined)
        if (!ticket.live()) return
        const out = classifyPoolRead(d, '该题型暂无可用单选题')
        setSampled(out.ok ? d : null)
        setSampleNotice(out.message ? String(out.message) + poolReadNoticeSuffix(out) + (!out.ok && out.retryable !== false ? '（可点击「分层抽题」重试）' : '') : '')
        if (!out.ok) setErr(String(out.message))
      } catch (e: any) { if (ticket.live() && !(ticket.ctl?.signal.aborted)) setErr(String((e && e.message) || e)) }
      finally { if (ticket.live()) setBusy(false) }
    })()
  }, [initialCategory, api, beginRead])

  const bootQueryRef = React.useRef(false)
  React.useEffect(() => {
    const kw0 = String(initialQuery || '').trim()
    if (bootQueryRef.current || !kw0) return
    bootQueryRef.current = true
    setQ(kw0); qRef.current = kw0
    // 直接发检索（不能只 setQ 等用户点按钮——「点了题型却什么都没出来」= 半成品体验）
    ;(async () => {
      const ticket = beginRead('search')
      setSearching(true)
      try {
        const d = await api('/pool/search?q=' + encodeURIComponent(kw0) + '&limit=20', ticket.ctl ? { signal: ticket.ctl.signal } : undefined)
        if (!ticket.live()) return
        const out = classifyPoolRead(d)
        setResults(d)
        setSearchNotice(out.ok ? '' : out.message)
        if (!out.ok) setErr(out.message)
      } catch (e: any) { if (ticket.live() && !(ticket.ctl?.signal.aborted)) setErr(String((e && e.message) || e)) }
      finally { if (ticket.live()) setSearching(false) }
    })()
  }, [initialQuery, api, beginRead])

  const doSearch = React.useCallback(async () => {
    const kw = String((qRef.current != null && qRef.current !== '') ? qRef.current : (q || '')).trim()
    if (!kw) { cancelSearch(); setResults(null); setSearchNotice(''); setErr(''); setSearching(false); return }
    const ticket = beginRead('search')
    setSearching(true)
    try {
      const d = await api('/pool/search?q=' + encodeURIComponent(kw) + '&limit=20', ticket.ctl ? { signal: ticket.ctl.signal } : undefined)
      if (!ticket.live()) return
      const out = classifyPoolRead(d)
      setResults(d)
      setSearchNotice(out.ok ? '' : out.message)
      if (out.ok) setErr('')
      else setErr(out.message)
    } catch (e: any) { if (ticket.live() && !(ticket.ctl?.signal.aborted)) setErr(String((e && e.message) || e)) }
    finally { if (ticket.live()) setSearching(false) }
  }, [api, q, qRef, beginRead, cancelSearch])

  const doSample = React.useCallback(async () => {
    const ticket = beginRead('sample')
    setBusy(true)
    try {
      const d = await api('/pool/questions?count=5' + (module ? '&module=' + encodeURIComponent(module) : ''), ticket.ctl ? { signal: ticket.ctl.signal } : undefined)
      if (!ticket.live()) return
      const out = classifyPoolRead(d, '当前筛选下暂无可用单选题')
      setSampled(out.ok && Array.isArray(d && d.questions) && d.questions.length ? d : null)
      setSampleNotice(out.message ? String(out.message) + poolReadNoticeSuffix(out) + (!out.ok && out.retryable !== false ? '（可点击「分层抽题」重试）' : '') : '')
      if (out.ok) setErr('')
      else setErr(String(out.message))
    } catch (e: any) { if (ticket.live() && !(ticket.ctl?.signal.aborted)) setErr(String((e && e.message) || e)) }
    finally { if (ticket.live()) setBusy(false) }
  }, [api, module, beginRead])

  // cycle-37 T-032：重建走异步作业；观察者只轮询自己的作业，终态/超时都有可读结果。
  // UI-30：可取消等待交由策略，卸载或重复点击不叠起旧循环；done 再刷新主状态。
  const doRebuild = React.useCallback(async () => {
    const signal = rebuildScope.begin()
    if (!signal) return
    setBusy(true)
    setRebuildDone(false)
    setJobHint('')
    setErr('')
    const isCurrent = () => aliveRef.current && rebuildScope.active && !signal.aborted
    try {
      const d = await api('/pool/rebuild', { method: 'POST', body: JSON.stringify({ mode: 'full' }), signal })
      if (!isCurrent()) return
      // 兼容：若服务端直接返回同步结果（旧构建），按旧路径处理
      if (d && d.jobId) {
        const jobId = String(d.jobId)
        setJobHint('重建作业 ' + jobId + ' 已启动，正在等待状态')
        const result = await observePoolRebuild(api, jobId, { signal })
        if (!isCurrent() || result.state === 'aborted') return
        if (result.state === 'done') {
          // 旧实现只清界面 busy；这里先拒绝成功覆盖，再主动读一次最新库状态，读取失败单独提示。
          setErr(''); setJobHint('重建已完成，正在刷新题库状态')
          const refreshed = await load()
          if (!isCurrent()) return
          setRebuildDone(true)
          setJobHint(refreshed ? '重建已完成，下面显示最新题库状态' : '重建已完成，但题库状态刷新失败，请手动重新加载')
        } else {
          // 作业终态失败/取消/超时优先于状态查询成功；不要先写 err 再被 load() 无条件清掉。
          await load({ preserveError: true })
          if (!isCurrent()) return
          setJobHint(''); setErr(result.message)
        }
      } else if (d && (d.ok !== undefined)) {
        if (d.ok === false) setErr('重建失败：' + String(d.error || '未知错误'))
        else {
          setSt((prev: any) => ({ ...(prev || {}), ...d, health: d.health, stats: d.stats }))
          await load()
          if (isCurrent()) setRebuildDone(true)
        }
      } else if (d && d.error) {
        setErr(String(d.error))
      } else {
        setErr('重建请求未返回作业标识或结果，未开始等待，请稍后重试')
      }
    } catch (e: any) { if (isCurrent()) setErr(String((e && e.message) || e)) }
    finally {
      const owned = rebuildScope.finish(signal)
      if (owned && aliveRef.current) setBusy(false)
    }
  }, [api, load, rebuildScope])

  const pick = React.useCallback(async (canonicalId: string, options: { preserveDetail?: boolean } = {}) => {
    const state = pickSeqRef.current
    const generation = ++state.generation
    const prev = state.abort
    state.abort = null
    try { if (prev) prev.abort() } catch { /* 旧详情请求已取消 */ }
    const live = () => aliveRef.current && state.generation === generation
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
    state.abort = ctl
    try {
      const d = await api('/pool/question?id=' + encodeURIComponent(canonicalId), ctl ? { signal: ctl.signal } : undefined)
      if (!live()) return
      if (d && d.error) { setErr(String(d.hint || d.error)); if (!options.preserveDetail) setDetail(null); return }
      // 父层持有刷新入口：人工校验成功后重新取同题并保序，不关闭详情也不让旧响应覆盖新答案。
      setDetail({ ...d, refresh: () => void pick(canonicalId, { preserveDetail: true }) })
    } catch (e: any) { if (live()) setErr(String((e && e.message) || e || '题目详情加载失败')) }
    finally { if (state.abort === ctl) state.abort = null }
  }, [api])

  // ⚠️ 早退在所有 hook 之后（cycle-24 C24-2）
  // cycle-44：加载态走 ui-kit 基建组件（早退位置/条件零变化）
  if (st === null && !err) {
    return h(KgLoad, { flex: true })
  }

  const modules = (st && st.health && st.health.modules) ? st.health.modules : []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {jobHint ? <div data-kg-pool-job="1" aria-live="polite" style={{ fontSize: 11, color: 'var(--text-muted,#64748b)' }}>{jobHint}</div> : null}
      {/* 错误条：字段级降级，绝不 role="alert"（避免误报为致命） */}
      {err ? <div style={{ fontSize: 11, color: C_AMBER, background: 'rgba(245,158,11,.1)', borderRadius: 8, padding: '7px 10px' }}>{err}</div> : null}
      {rebuildDone ? <div data-kg-pool-rebuild-result="done" style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>重建已完成</div> : null}

      <PoolStatusCard st={st} onRebuild={doRebuild} busy={busy} onGo={onGo} />

      {/* 检索区 */}
      <Card title="跨源统一检索">
        {results && results.tookMs != null ? <div style={{ textAlign: 'right', marginTop: -6, marginBottom: 6 }}><span style={KV_TAG}>{results.tookMs}ms · {results.engine || '—'}</span></div> : null}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            value={q}
            onChange={(e: any) => { const v = String(e && e.target ? e.target.value : ''); qRef.current = v; setQ(v) }}
            onKeyDown={(e: any) => { if (e.key === 'Enter') doSearch() }}
            placeholder="输入关键词（≥3 字走 FTS5 trigram，短词自动降级）"
            style={{ flex: 1, minWidth: 200, fontSize: 11.5, padding: '6px 9px', borderRadius: 8, border: '1px solid rgba(148,163,184,.35)' }}
          />
          <button style={KV_BTN} disabled={searching} onClick={doSearch}>{searching ? '⏳ 检索中…' : '检索'}</button>
          <button style={{ ...KV_BTN, opacity: busy ? .65 : 1 }} disabled={busy} onClick={doSample}>{busy ? '处理中…' : '分层抽题'}</button>
          {/* 图片搜题并入统一检索区（用户反馈：不设独立视图）——与文本检索共用下方结果渲染 */}
          <button style={{ ...KV_BTN, opacity: imgOpen ? 1 : .75 }} onClick={() => setImgOpen((v: any) => !v)}>
            图片搜题{imgOpen ? ' ' : ' '}
          </button>
        </div>
        {imgOpen ? <PoolImageSearch api={api} onHits={(r: any) => { if (aliveRef.current) setResults(r) }} /> : null}
        {modules.length ? (
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 8 }}>
            <button style={{ ...KV_TAG, cursor: 'pointer', opacity: module ? 1 : 0.6 }} onClick={() => setModule('')}>全部模块</button>
            {modules.slice(0, 12).map((m: any) => (
              <button key={m.module} style={{ ...KV_TAG, cursor: 'pointer', opacity: module === m.module ? 1 : 0.6 }}
                onClick={() => setModule(m.module)}>
                {m.module} <span style={{ opacity: .7 }}>{m.count}</span>
              </button>
            ))}
          </div>
        ) : null}
        {searchNotice ? <div data-kg-pool-search-notice="1" aria-live="polite" style={{ fontSize: 11, color: C_AMBER, marginTop: 8 }}>{searchNotice}{results && results.retryable === true ? '（可重试）' : results && results.retryable === false ? '（不可重试）' : ''}</div> : null}
        {results && results.query && results.results && results.results.length && results.engine ? <div style={{ fontSize: 10, color: 'var(--text-faint,#94a3b8)', marginTop: 6 }}>{String(results.engine)}{results.ftsDegraded ? ' · FTS 降级已由 LIKE 兜底' : ''} · {results.rotation === 'source-round-robin' ? '跨源轮转' : '按相关度'}</div> : null}
        {results && results.results && results.results.length ? (
          <div style={{ marginTop: 8, maxHeight: 320, overflowY: 'auto' }}>
            {results.results.map((r: any) => <PoolSearchRow key={r.canonicalId} r={r} onPick={pick} />)}
          </div>
        ) : results && results.results && !results.results.length ? (
          <div style={{ fontSize: 11, color: 'var(--text-faint,#94a3b8)', marginTop: 8 }}>未命中「{results.query}」——换用更长的关键词或先重建统一库。</div>
        ) : null}
      </Card>

      {/* 抽题结果：融合为单一练习卡（v1.38b）——同一批题只呈现一次；
          原题干列表删去，导航栏由 QwPaperMode 答题卡承担，单题详情入口并入卡头。 */}
      {sampled && sampled.questions && sampled.questions.length ? (
        <Card title="分层抽题">
          <div style={{ fontSize: 10, color: 'var(--text-faint,#94a3b8)', marginBottom: 6 }}>
            候选 {sampled.candidates ?? '—'} 题 · 策略：{sampled.strategy || '—'}（权重复用 SRS 的 1/(rate+0.15)，与错题本同源）
          </div>
          {/* 新抽出的一批题是新卷：按身份重置练习会话；抽到同一数组对象不会重置。 */}
          <PoolSamplePractice questions={sampled.questions} api={api} onPickDetail={pick} />
        </Card>
      ) : null}

      {sampleNotice ? <div data-kg-pool-sample-notice="1" aria-live="polite" style={{ fontSize: 11, color: 'var(--text-faint,#94a3b8)', marginBottom: 6 }}>{sampleNotice}</div> : null}
      {detail ? <PoolDetail key={String(detail.canonicalId || detail.id || '')} d={detail} onClose={closeDetail} onGo={onGo} api={api} /> : null}

      <div style={{ fontSize: 9.5, color: 'var(--text-faint,#94a3b8)', lineHeight: 1.7 }}>
        统一题库是**派生层**：全部内容可从上游重建（上游仓库只读，永不修改）。
        统一身份 = qid 优先，fp 次之，内容哈希兜底；同一道题在多源出现时合并为一条并列出 N 处出处。
      </div>
    </div>
  )
}

/**
 * 导出面说明（拆分纪律：对外导出不变，消费方零改动）。
 *
 * 原文件只有 `NativePoolView` 一个对外导出（client.tsx:36 单点消费），
 * 被外提的 PoolStatusCard / PoolImageSearch / PoolDetail / PoolSamplePractice / 四个 Btn
 * 全部是**文件内私有**的子视图——它们不经由本文件再导出，避免「私有件意外成为 API」。
 */
