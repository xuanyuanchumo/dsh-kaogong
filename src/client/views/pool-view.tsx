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

    export function NativePoolView({ api, initialModule, initialCategory = '', initialQuery = '', onGo }: NativePoolViewProps) {
  /* ── hooks 顶部恒定 ── */
  const [st, setSt] = React.useState(null)          // /api/pool/status
  const [q, setQ] = React.useState('')                // 检索词
  const qRef = React.useRef('')                       // 与 q 同步的输入快照——消除 onChange→点检索的闭包时序窗口
  const [results, setResults] = React.useState(null) // 检索结果
  const [searching, setSearching] = React.useState(false)
  const [detail, setDetail] = React.useState(null)   // 单题详情
  const [sampled, setSampled] = React.useState(null) // 抽题结果
  const [module, setModule] = React.useState(initialModule || '')
  const [busy, setBusy] = React.useState(false)       // 重建中
  const [err, setErr] = React.useState('')
  const [imgOpen, setImgOpen] = React.useState(false) // 🖼 图片搜题子区展开态（并入跨源统一检索区）
  const aliveRef = React.useRef(true)

  const load = React.useCallback(async () => {
    try {
      const d = await api('/pool/status')
      if (!aliveRef.current) return
      setSt(d)
      setErr('')
    } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
  }, [api])

  React.useEffect(() => {
    aliveRef.current = true
    load()
    return () => { aliveRef.current = false }
  }, [load])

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
      setBusy(true)
      try {
        const d = await api('/pool/questions?category=' + encodeURIComponent(cat0) + '&count=10')
        if (!aliveRef.current) return
        setSampled(d)
        setErr('')
      } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
      finally { if (aliveRef.current) setBusy(false) }
    })()
  }, [initialCategory, api])

  const bootQueryRef = React.useRef(false)
  React.useEffect(() => {
    const kw0 = String(initialQuery || '').trim()
    if (bootQueryRef.current || !kw0) return
    bootQueryRef.current = true
    setQ(kw0); qRef.current = kw0
    // 直接发检索（不能只 setQ 等用户点按钮——「点了题型却什么都没出来」= 半成品体验）
    ;(async () => {
      setSearching(true)
      try {
        const d = await api('/pool/search?q=' + encodeURIComponent(kw0) + '&limit=20')
        if (!aliveRef.current) return
        setResults(d)
      } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
      finally { if (aliveRef.current) setSearching(false) }
    })()
  }, [initialQuery, api])

  const doSearch = React.useCallback(async () => {
    const kw = String((qRef.current != null && qRef.current !== '') ? qRef.current : (q || '')).trim()
    if (!kw) { setResults(null); return }
    setSearching(true)
    try {
      const d = await api('/pool/search?q=' + encodeURIComponent(kw) + '&limit=20')
      if (!aliveRef.current) return
      setResults(d)
      setErr('')
    } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
    finally { if (aliveRef.current) setSearching(false) }
  }, [api, q, qRef])

  const doSample = React.useCallback(async () => {
    setBusy(true)
    try {
      const d = await api('/pool/questions?count=5' + (module ? '&module=' + encodeURIComponent(module) : ''))
      if (!aliveRef.current) return
      setSampled(d)
      setErr('')
    } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
    finally { if (aliveRef.current) setBusy(false) }
  }, [api, module])

  // cycle-37 T-032：重建改**异步作业**——立即返回 jobId，轮询至终态再刷新。
  // 旧同步模式会阻塞 HTTP 220-326s（研究 17 O4）；服务端保留 {async:false} 兼容路径，
  // 客户端默认走异步（长任务不站柜台）。
  const doRebuild = React.useCallback(async () => {
    setBusy(true)
    try {
      const d = await api('/pool/rebuild', { method: 'POST', body: JSON.stringify({ mode: 'full' }) })
      if (!aliveRef.current) return
      // 兼容：若服务端直接返回同步结果（旧构建），按旧路径处理
      if (d && d.jobId) {
        const jobId = String(d.jobId)
        // 轮询（2s 间隔；终态 done/failed 退出；上限 15 分钟防泄漏）
        for (let i = 0; i < 450; i++) {
          await new Promise(r => setTimeout(r, 2000))
          if (!aliveRef.current) return
          const st = await api('/pool/rebuild/status?jobId=' + encodeURIComponent(jobId)).catch(() => null)
          if (!st) continue
          if (st.state === 'done' || st.state === 'failed') {
            if (st.state === 'failed') setErr('重建失败: ' + (st.error || '未知错误'))
            break
          }
        }
        await load()
      } else if (d && (d.ok !== undefined)) {
        setSt((prev: any) => ({ ...(prev || {}), ...d, health: d.health, stats: d.stats }))
        await load()
      } else if (d && d.error) {
        setErr(String(d.error))
      }
    } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
    finally { if (aliveRef.current) setBusy(false) }
  }, [api, load])

  // 选择与回读共用代次：只允许最新题目的响应更新详情；关闭/卸载使旧请求失效。
  const detailEpoch = React.useRef(0)
  const pick = React.useCallback(async (canonicalId: string) => {
    const epoch = ++detailEpoch.current
    try {
      const d = await api('/pool/question?id=' + encodeURIComponent(canonicalId))
      if (!aliveRef.current || epoch !== detailEpoch.current || !d || d.error) return
      setDetail(d)
    } catch { /* 详情失败不打断主面板 */ }
  }, [api])
  const closeDetail = React.useCallback(() => { detailEpoch.current++; setDetail(null) }, [])
  // 用回读结果取代局部「已校验」文案；不将 POST 回包直接当成整页权威。
  const refreshReviewed = React.useCallback(async (canonicalId: string) => {
    const epoch = ++detailEpoch.current
    try {
      const fresh = await api('/pool/question?id=' + encodeURIComponent(canonicalId))
      if (!aliveRef.current || epoch !== detailEpoch.current) return null
      if (!fresh || fresh.error || fresh.canonicalId !== canonicalId || fresh.answerAuthority !== 'manual' || !String(fresh.answer || '').trim()) return null
      setDetail(fresh)
      return fresh
    } catch { return null }
  }, [api])

  // ⚠️ 早退在所有 hook 之后（cycle-24 C24-2）
  // cycle-44：加载态走 ui-kit 基建组件（早退位置/条件零变化）
  if (st === null && !err) {
    return h(KgLoad, { flex: true })
  }

  const modules = (st && st.health && st.health.modules) ? st.health.modules : []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 错误条：字段级降级，绝不 role="alert"（避免误报为致命） */}
      {err ? <div style={{ fontSize: 11, color: C_AMBER, background: 'rgba(245,158,11,.1)', borderRadius: 8, padding: '7px 10px' }}>{err}</div> : null}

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
          <button style={KV_BTN} disabled={busy} onClick={doSample}>分层抽题</button>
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
          <PoolSamplePractice questions={sampled.questions} api={api} onPickDetail={pick} />
        </Card>
      ) : null}

      {detail ? <PoolDetail d={detail} onClose={closeDetail} onGo={onGo} api={api} onReviewed={refreshReviewed} /> : null}

      <div style={{ fontSize: 9.5, color: 'var(--text-faint,#94a3b8)', lineHeight: 1.7 }}>
        题目正文来自可重建的上游派生层（上游仓库只读，永不修改）；人工答案结论单独持久保留。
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
