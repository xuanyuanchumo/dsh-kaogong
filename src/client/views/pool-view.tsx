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
 */
import { h, React, Stat, Card, RichText, KV_TAG, KV_BTN, KgLoad, kgStorage } from '../ui-kit.js'
// 图标清理（研究28 P0-1）：统一 SVG 图标系统（no-emoji-icons）
import { KgIcon } from '../components/primitives/KgIcon.js'
import { C_AMBER, C_BRAND } from '../components/primitives/ui-tokens.js'
// cycle-74 BL-API-14：入模附件格式白名单事实源（与宿主 ImageMediaType 逐字一致）
import { isAdmissibleImageMime, admissionExtensions } from '../../shared/media.js'
// v1.38 分层抽题就地练习：复用已验证的七段卡 + QwPaperMode practice 判分容器（study-view 同构）
import { QwZoomHost, QwPaperMode } from '../question/question-kit.js'

/** props（窄口径——父层只给 api 与可选初始模块） */
interface NativePoolViewProps {
  api: (p: string, opts?: any) => Promise<any>
  initialModule?: string
  /** cycle-65：「行测频道 → 某题型」深链——挂载即按该题型检索并展示结果 */
  /** cycle-65：行测频道细分题型深链——挂载即按 category 精确过滤取题 */
  initialCategory?: string
  initialQuery?: string
  /** cycle-49：统一跳转出口——未就绪引导去题库管理、单题详情一键开练 */
  onGo?: (v: string, params?: any) => void
}

/** 关系类型标签（服务端 REL_TYPE_META 的**降级副本**——服务端缺失时用它兜底；
 *  服务端给了就以服务端为准（单一事实源在服务端，客户端只做兜底不造事实）） */
const POOL_REL_FALLBACK: any = {
  SAME_AS: '同题', APPEARS_IN: '出处', BELONGS_TO: '知识点', IN_MODULE: '模块',
  HAS_MATERIAL: '材料', RELATED_TO: '相关', HAS_DOUBT: '疑点', DERIVED_FROM: '母题',
  SAME_REGION: '地域', REVIEWED: '已校验',
}

/** 字节数人读化（null 降级为 ''——不臆造 0） */
function poolSize(bytes: any): string {
  const v = Number(bytes)
  if (!isFinite(v) || v <= 0) return ''
  return v >= 1024 * 1024 * 1024 ? (v / 1024 / 1024 / 1024).toFixed(2) + ' GB'
    : v >= 1024 * 1024 ? (v / 1024 / 1024).toFixed(1) + ' MB'
    : Math.round(v) + ' B'
}

/** 时间戳人读化（ISO → 本地；无效 → ''） */
function poolTime(iso: any): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    return d.toLocaleString('zh-CN', { hour12: false })
  } catch { return '' }
}

/** 指标条（value/total；total 缺失时只显 value） */
function PoolMetric({ label, value, total, ok, desc }: any) {
  const pct = (Number(total) > 0) ? Math.round((Number(value) / Number(total)) * 100) : null
  const color = ok === false ? '#dc2626' : '#059669'
  return (
    <div style={{ minWidth: 132 }}>
      <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)' }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 700, color: ok === false ? '#dc2626' : 'var(--text-primary)' }}>
        {String(value ?? '—')}{Number(total) > 0 ? <span style={{ fontSize: 10, color: 'var(--text-faint,#94a3b8)', fontWeight: 400 }}> / {String(total)}</span> : null}
      </div>
      {pct !== null ? (
        <div style={{ height: 3, background: 'rgba(148,163,184,.25)', borderRadius: 2, marginTop: 3, overflow: 'hidden' }}>
          <div style={{ width: Math.min(100, pct) + '%', height: '100%', background: color }} />
        </div>
      ) : null}
      {desc ? <div style={{ fontSize: 9, color: 'var(--text-faint,#94a3b8)', marginTop: 2 }}>{desc}</div> : null}
    </div>
  )
}

/** 库状态卡（观测性核心：状态 + 健康指标 + 源注册表） */
function PoolStatusCard({ st, onRebuild, busy, onGo }: any) {
  if (!st) return null
  const health = st.health || null
  const stats = st.stats || null
  const registry = st.registry || []
  return (
    <Card title="统一库状态">
      {!st.ready ? (
        <div style={{ fontSize: 11, color: C_AMBER, lineHeight: 1.7 }}>
          {st.hint || '统一池未就绪'}
          <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button style={KV_BTN} disabled={busy} onClick={onRebuild}>{busy ? '⏳ 重建中…' : '立即重建'}</button>
            {/* cycle-49：数据链打通——库空的根因常是「仓库未安装」，一键去题库管理而非让用户猜 */}
            {onGo ? <button style={KV_BTN} onClick={() => onGo('repos')}>去题库管理安装数据 ›</button> : null}
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 8 }}>
            <Stat l="题目" v={stats ? stats.questions : '—'} />
            <Stat l="关系边" v={stats ? stats.relations : '—'} />
            <Stat l="出处" v={stats ? stats.questionSources : '—'} />
            <Stat l="知识点覆盖" v={stats ? stats.withKadian : '—'} />
            <Stat l="库体积" v={poolSize(st.bytes) || '—'} />
          </div>
          <div style={{ fontSize: 10, color: 'var(--text-faint,#94a3b8)', marginBottom: 8 }}>
            构建于 {poolTime(st.builtAt) || '—'} · schema v{st.schemaVersion ?? '—'} · 快照 {health && health.snapshotMs != null ? health.snapshotMs + 'ms' : '—'}
            <button style={{ ...KV_BTN, marginLeft: 8 }} disabled={busy} onClick={onRebuild}>{busy ? '⏳ 重建中…' : '重建'}</button>
          </div>
          {/* 源注册表（可扩展性的可见面：新增源自动出现，本视图零改动） */}
          {registry.length ? (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 4 }}>已注册源（新增源自动出现在此，无需改前端）</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {registry.map((r: any) => (
                  <span key={r.id} style={{ ...KV_TAG, background: r.available ? 'rgba(16,185,129,.12)' : 'rgba(148,163,184,.14)', color: r.available ? '#059669' : 'var(--text-muted)' }}>
                    {/**
                     * cycle-75 BL-UI-23：此处原为 `{r.available ? '✅' : '⏸'}`，emoji 清理后
                     * 变成 `{r.available ? '' : ''}` —— 源可用性标记彻底消失，
                     * 用户无法分辨「这个源已就绪」还是「源没装所以聚合里没有它」。
                     * 改为 SVG 状态点（可用=实心圆，不可用=空心圆）+ 文字说明，
                     * 状态不再只靠颜色表达（色盲可辨）。
                     */}
                    <span aria-hidden="true" style={{
                      display: 'inline-block', width: 7, height: 7, borderRadius: '50%', marginRight: 5, verticalAlign: 'middle',
                      background: r.available ? 'currentColor' : 'transparent',
                      border: r.available ? 'none' : '1.5px solid currentColor',
                    }} />
                    {r.label || r.id}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {/* 数据质量指标（每条附判据来源——可解释） */}
          {health && health.quality && health.quality.length ? (
            <div>
              <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 5 }}>数据质量（判据来自服务端 SQL，口径唯一）</div>
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                {health.quality.map((q: any) => (
                  <PoolMetric key={q.key} label={q.label} value={q.value} total={q.total} ok={q.ok} desc={q.desc} />
                ))}
              </div>
            </div>
          ) : null}
          {/* 关系类型分布（词表在服务端；未登记类型显式标出——可扩展性守卫的可见面） */}
          {health && health.relTypes && health.relTypes.length ? (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 4 }}>关系类型分布</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {health.relTypes.map((r: any) => (
                  <span key={r.type} style={{ ...KV_TAG, background: (r.color || 'var(--text-faint)') + '18', color: r.color || 'var(--text-muted)' }}
                    title={r.desc + (r.known ? '' : '（未在词表登记——新增关系类型请先在服务端 REL_TYPE_META 登记）')}>
                    {r.label || r.type} {r.count}{r.known ? '' : ' '}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </Card>
  )
}

/** 搜索结果行（跨源聚合：一条 canonical_id 一行，出处列全） */
function PoolSearchRow({ r, onPick }: any) {
  const sources = r.sources || []
  return (
    <div style={{ padding: '7px 0', borderBottom: '1px solid rgba(148,163,184,.16)', contentVisibility: 'auto', containIntrinsicSize: 'auto 50px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.12)', color: '#4f46e5', flexShrink: 0 }}>{r.module || '未分类'}</span>
        <span style={{ fontSize: 11, lineHeight: 1.6, flex: 1, cursor: 'pointer' }} onClick={() => onPick && onPick(r.canonicalId)}>
          {String(r.stem || '').slice(0, 140)}
        </span>
        <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669', flexShrink: 0 }} title="同一道题在多个源/多套卷出现">
          {sources.length} 处出处
        </span>
      </div>
      {r.kadian ? <div style={{ fontSize: 9.5, color: 'var(--text-faint,#94a3b8)', marginTop: 2, marginLeft: 4 }}>知识点：{r.kadian}</div> : null}
      {sources.length ? (
        <div style={{ fontSize: 9, color: 'var(--text-faint,#94a3b8)', marginTop: 2, marginLeft: 4 }}>
          {sources.slice(0, 4).map((s: any, i: number) => (
            <span key={i} style={{ marginRight: 8 }}>{s.source}{s.paper ? ' · ' + String(s.paper).slice(0, 26) : ''}{s.year ? ' · ' + s.year : ''}</span>
          ))}
          {sources.length > 4 ? <span>…共 {sources.length} 处</span> : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 🖼 图片搜题命中聚合（v1.38）：把 match 返回的跨源 hits 收敛成统一检索结果行。
 *
 * · 按 canonicalId 去重——同一道题在多个 provider/多套卷出现时合并为一条，
 *   sources 汇总全部出处（「N 处出处」才真实，cycle-60 统一池同源语义）。
 * · 保留 score；仅当命中带**可比** score 时按相关度降序（稳定排序，原序兜底）。
 *   跨源分数语义不同（研究26 §2.3）——只在全体都有 score 时排序，否则尊重各组原序。
 * · 只裁尾、永留首条（教训㉜）：阈值过滤会误杀中文短查询，故低相关不丢弃。
 */
function poolAggregateImageHits(rows: any[]): any[] {
  if (!Array.isArray(rows)) return []
  const byKey = new Map<string, any>()
  for (const h of rows) {
    const canonicalId = String(h.canonicalId || h.id || '')
    if (!canonicalId) continue
    const sources = Array.isArray(h.sources) ? h.sources
      : (h.meta && Array.isArray(h.meta.sources) ? h.meta.sources : [])
    const prev = byKey.get(canonicalId)
    if (!prev) {
      byKey.set(canonicalId, {
        canonicalId,
        stem: h.title || h.snippet || String(h.stem || ''),
        module: h.module || (h.meta && h.meta.module) || '',
        kadian: h.kadian || (h.meta && h.meta.kadian) || '',
        score: typeof h.score === 'number' ? h.score : undefined,
        sources: sources.slice(),
      })
    } else {
      // 同题多源：出处合并（按 source+paper+year 去重），题干取首个非空
      const seen = new Set(prev.sources.map((s: any) => [s.source, s.paper, s.year].join('|')))
      for (const s of sources) {
        const k = [s.source, s.paper, s.year].join('|')
        if (!seen.has(k)) { seen.add(k); prev.sources.push(s) }
      }
      if (!prev.stem && h.title) prev.stem = h.title
    }
  }
  const out = [...byKey.values()]
  // 全体都有可比 score 才排序，避免跨源假排序
  if (out.length > 1 && out.every(r => typeof r.score === 'number')) {
    out.sort((a, b) => (b.score as number) - (a.score as number))
  }
  return out
}

/**
 * 图片搜题子区（并入「跨源统一检索」卡，不设独立视图——用户 2026-11-28 反馈）。
 *
 * 一等控件：**是否使用模型开关** + **provider/model 切换入口**。
 * · 未启用模型 / 未选模型 不假装用了 AI：给出明确提示，检索按钮不可用；
 * · 启用并选好模型 上传图片 analyze（结构化抽取）match onHits 回调喂给统一检索结果区。
 * 全部字段视为可选、失败结构化降级（卡片级，绝不 role="alert"）。
 */
/** v1.38：模型选择本地记忆键（UI 偏好走 kgStorage 门面，静默降级；useModel 开关默认关且不持久化） */
const POOL_IMG_MODEL_MEM = 'kg-imgsearch-model'

/** 读取记忆的 provider/model（形状校验，失败返回空——绝不臆造） */
function poolReadModelMem(): { provider: string; model: string } {
  try {
    const v = JSON.parse(kgStorage.get(POOL_IMG_MODEL_MEM, '') || '{}')
    return {
      provider: typeof v.provider === 'string' ? v.provider : '',
      model: typeof v.model === 'string' ? v.model : '',
    }
  } catch { return { provider: '', model: '' } }
}

/** 写入记忆（静默降级；存储失败不影响识别链路） */
function poolWriteModelMem(provider: string, model: string): void {
  try { kgStorage.set(POOL_IMG_MODEL_MEM, JSON.stringify({ provider, model })) } catch { /* kgStorage 已兜底 */ }
}

function PoolImageSearch({ api, onHits }: any) {
  const [useModel, setUseModel] = React.useState(false)      // 是否使用模型（默认关，纯离线优先；不持久化）
  const savedMemRef = React.useRef(poolReadModelMem())        // v1.38：挂载读记忆（惰性，仅一次）
  const [providers, setProviders] = React.useState([])
  const [provider, setProvider] = React.useState(() => savedMemRef.current.provider)
  const [models, setModels] = React.useState([])
  const [model, setModel] = React.useState(() => savedMemRef.current.model)
  const [kind, setKind] = React.useState('auto')             // ziliao | tuxing | auto
  const [image, setImage] = React.useState('')               // base64（仅内存态）
  const [mediaType, setMediaType] = React.useState('')
  const [extraction, setExtraction] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState('')
  const alive = React.useRef(true)

  React.useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  /**
   * 选 provider 后拉该 provider 的模型。v1.38：
   * · restoreModel 非空时优先恢复记忆里的 model（在清单中才恢复），否则回退首个 vision 模型；
   * · 自动选/恢复后都写回记忆——切换 provider 的记忆即时生效，无需用户再点一次模型。
   */
  const pickProvider = React.useCallback(async (p: string, restoreModel: string = '') => {
    setProvider(p); setModel(''); setModels([])
    if (!p) { poolWriteModelMem('', ''); return }
    try {
      const d = await api('/img-search/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: p }) })
      if (!alive.current) return
      const ms = Array.isArray(d && d.models) ? d.models : []
      setModels(ms)
      const saved = restoreModel && ms.find((m: any) => m.id === restoreModel)
      const vision = saved || ms.find((m: any) => m.vision) || ms[0]
      const picked = vision ? String(vision.id) : ''
      if (picked) setModel(picked)
      poolWriteModelMem(p, picked)   // provider 有效即落记忆；model 取回退值也记下（白名单以服务端为准）
    } catch (e: any) { if (alive.current) setMsg(String((e && e.message) || e)) }
  }, [api])

  // provider 清单（挂载即取；无模型服务时诚实降级）
  React.useEffect(() => {
    ;(async () => {
      try {
        const d = await api('/img-search/models')
        if (!alive.current) return
        const ps = Array.isArray(d && d.providers) ? d.providers : []
        setProviders(ps)
        // v1.38：记忆恢复——记忆中的 provider 仍在清单里则自动重选（拉模型并恢复 model）
        const saved = savedMemRef.current
        if (saved.provider && ps.some((p: any) => p.id === saved.provider)) {
          void pickProvider(saved.provider, saved.model)
        } else if (saved.provider) {
          poolWriteModelMem('', '')   // 失效记忆清理（provider 已不在清单）
        }
        if (d && d.ok === false) setMsg(String(d.hint || '宿主未配置模型服务'))
      } catch (e: any) { if (alive.current) setMsg(String((e && e.message) || e)) }
    })()
  }, [api, pickProvider])

  const onFile = React.useCallback((e: any) => {
    const f = e && e.target && e.target.files && e.target.files[0]
    if (!f) return
    setMsg('')
    /**
     * cycle-74 BL-API-14：格式判定改走**入模白名单事实源**，并诚实拒绝不支持的类型。
     *
     * 收敛前这里用内联正则 `/^image\/(png|jpe?g|webp|gif)$/` 判定，不匹配时
     * **静默假报为 `image/png`**——用户拖进 SVG/HEIC/PDF 后会被当成 PNG 送去识别，
     * 模型侧必然失败，而界面显示的是「模型调用失败」，用户完全查不到真因。
     * 现在：不支持的格式**当场拒绝**并说明支持哪几种（错误在入口，不在下游）。
     */
    if (!isAdmissibleImageMime(f.type)) {
      setImage('')
      setExtraction(null)
      setMsg('不支持的图片格式：' + (f.type || '(未知)') + '（请用 ' + admissionExtensions().join(' / ') + '）')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const full = String(reader.result || '')
      const comma = full.indexOf(',')
      setMediaType(f.type)
      setImage(comma >= 0 ? full.slice(comma + 1) : full)
      setExtraction(null)
    }
    reader.onerror = () => setMsg('图片读取失败，请重试')
    reader.readAsDataURL(f)
  }, [])

  const run = React.useCallback(async () => {
    if (!useModel) { setMsg('请先打开「使用模型」开关'); return }
    if (!provider || !model) { setMsg('请先选择 provider 与模型'); return }
    if (!image) { setMsg('请先上传题目图片'); return }
    setBusy(true); setMsg(''); setExtraction(null)
    try {
      const a = await api('/img-search/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image, mediaType, kind, provider, model }),
      })
      if (!alive.current) return
      if (!a || !a.ok) { setMsg(String((a && a.error) || '识别失败')); return }
      setExtraction(a.extraction)
      const m = await api('/img-search/match', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // v1.38：limit 是每组上限（searchMany 语义）——提到服务端上限 30，关联统一题库所有高相关内容
        body: JSON.stringify({ extraction: a.extraction, limit: 30 }),
      })
      if (!alive.current) return
      if (!m || !m.ok) { setMsg(String((m && m.error) || '匹配失败')); return }
      // 命中映射成统一检索结果形状（canonicalId 优先，复用 PoolSearchRow + PoolDetail）
      // v1.38：按 canonicalId 去重合并全部出处 + 可比 score 时按相关度排序（poolAggregateImageHits）
      const mapped = poolAggregateImageHits(Array.isArray(m.hits) ? m.hits : [])
      if (!mapped.length) { setMsg('未匹配到原题——换一张更清晰的题面试试，或用文字检索'); return }
      onHits && onHits({ results: mapped, query: String(m.query || '图片搜题'), engine: '模型读图 · ' + model, tookMs: a.tookMs })
    } catch (e: any) { if (alive.current) setMsg(String((e && e.message) || e)) }
    finally { if (alive.current) setBusy(false) }
  }, [api, useModel, provider, model, image, mediaType, kind, onHits])

  return (
    <div style={{ marginTop: 10, padding: '9px 10px', border: '1px dashed rgba(99,102,241,.35)', borderRadius: 8, background: 'rgba(99,102,241,.03)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 7 }}>
        {/* ★ 是否使用模型开关（一等控件，默认关，离线优先） */}
        <label style={{ fontSize: 11, display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={useModel} onChange={(e: any) => setUseModel(!!e.target.checked)} />
          使用模型（图片读题）
        </label>
        {/* ★ provider / model 切换入口（仅在开关打开时可用） */}
        <select value={provider} disabled={!useModel} onChange={(e: any) => pickProvider(String(e.target.value))}
          style={{ fontSize: 11, padding: '4px 6px', borderRadius: 6, opacity: useModel ? 1 : .5 }}>
          <option value="">选择 provider…</option>
          {providers.map((p: any) => <option key={p.id} value={p.id}>{p.name || p.id}</option>)}
        </select>
        <select value={model} disabled={!useModel || !provider} onChange={(e: any) => {
          const m = String(e.target.value)
          setModel(m)
          poolWriteModelMem(provider, m)   // v1.38：用户改选模型即时记忆
        }}
          style={{ fontSize: 11, padding: '4px 6px', borderRadius: 6, opacity: (useModel && provider) ? 1 : .5 }}>
          <option value="">选择模型…</option>
          {models.map((m: any) => <option key={m.id} value={m.id}>{m.name || m.id}{m.vision ? ' (视觉)' : ''}</option>)}
        </select>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={onFile} disabled={!useModel}
          style={{ fontSize: 11, maxWidth: 260 }} />
        {image ? <img src={'data:' + (mediaType || 'image/png') + ';base64,' + image} alt="题图预览"
          style={{ width: 46, height: 46, objectFit: 'cover', borderRadius: 6, border: '1px solid rgba(148,163,184,.3)' }} /> : null}
        <div style={{ display: 'flex', gap: 4 }}>
          {['auto', 'ziliao', 'tuxing'].map((k: string) => (
            <button key={k} style={{ ...KV_TAG, cursor: 'pointer', opacity: kind === k ? 1 : .6 }}
              onClick={() => setKind(k)}>{k === 'auto' ? '自动判断' : k === 'ziliao' ? '资料分析' : '图形推理'}</button>
          ))}
        </div>
        <button style={KV_BTN} disabled={busy || !useModel} onClick={run}>{busy ? '⏳ 识别中…' : '识别并搜图'}</button>
      </div>
      {extraction ? (
        <div style={{ marginTop: 7, fontSize: 10.5, lineHeight: 1.7, background: 'rgba(16,185,129,.07)', borderRadius: 6, padding: '6px 8px' }}>
          <div>题干：{String(extraction.stem || '—').slice(0, 160)}</div>
          {extraction.chartData ? <div>图表数据：{String(extraction.chartData).slice(0, 160)}</div> : null}
          {extraction.figureFeatures ? <div>图形特征：{String(extraction.figureFeatures).slice(0, 160)}</div> : null}
          <div>判断：{extraction.module || '—'} · {extraction.kind || '—'}</div>
        </div>
      ) : null}
      {msg ? <div style={{ marginTop: 6, fontSize: 10.5, color: C_AMBER }}>{msg}</div> : null}
      {!useModel ? <div style={{ marginTop: 6, fontSize: 9.5, color: 'var(--text-faint,#94a3b8)' }}>默认关闭模型：纯离线检索不受影响；开启后可上传题目图片，由宿主模型读图并在统一题库中匹配原题。</div> : null}
    </div>
  )
}

/** 选项防御式归一：d.options 可能是对象 / JSON 字符串 / 数组，统一成 {A:文本,...} */
function poolOptionsOf(raw: any): Record<string, string> {
  if (!raw) return {}
  let o = raw
  if (typeof raw === 'string') { try { o = JSON.parse(raw) } catch { return { raw: String(raw).slice(0, 600) } } }
  if (Array.isArray(o)) {
    const out: Record<string, string> = {}
    o.forEach((x: any, i: number) => {
      const k = String((x && (x.key || x.label)) || String.fromCharCode(65 + i))
      out[k] = String((x && (x.text || x.label || x.html)) || '')
    })
    return out
  }
  if (typeof o === 'object') {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(o)) out[k] = String(v ?? '')
    return out
  }
  return {}
}

/** 加入错题本按钮（真组件化：hook 在本组件内，走 /api/history/entries 真实补录契约） */
function PoolAddWrongBtn({ d, api }: any) {
  const [state, setState] = React.useState('idle')
  const [msg, setMsg] = React.useState('')
  const add = React.useCallback(async () => {
    if (!d || !d.stem) { setState('err'); setMsg('缺少题干，无法加入错题本'); return }
    setState('busy')
    try {
      const question: any = {
        stem: d.stem, module: d.module || '', type: d.type || d.qtype || '',
        options: poolOptionsOf(d.options), correctAnswer: d.answer || d.correctAnswer || '',
        analysis: d.analysis || '', kadian: d.kadian || '', canonicalId: d.canonicalId || '',
        groupMaterial: d.groupMaterial || '', no: d.no || d.number || 0,
      }
      /**
       * cycle-79 BL-API-17：改走 `POST /api/wrong`（**主动标记为错题**），
       * 不再复用 `/api/history/entries`（**历史补录**通道）。
       *
       * ── 收敛前的语义错配 ──
       *   补录通道会给条目打 `source:'import'` + `historical:true`，于是：
       *     · 不计入「今日新刷/趋势/打卡」（统计隔离按 source 判定）；
       *     · 错题本显示「纸质补录」标签。
       *   可用户是**今天在题库里看了题、主动标为错题**，与「翻出纸质错题册补录」
       *   是两回事。原通道语义没错，错的是复用它。
       *
       * ── 新语义 ──
       *   与练习中答错**同等对待**：进错题本、箱位=1、按五箱间隔算 dueAt；
       *   但**不写 history**（用户没作答，伪造答题记录会污染正确率——
       *   比标错 source 更严重）。
       */
      const out = await api('/wrong', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      })
      if (out && out.ok) {
        setState('done')
        // 文案带箱位信息，让用户知道它已进入 SRS 调度（不只是「收进夹子」）
        setMsg('已加入错题本（第 ' + (out.box || 1) + ' 箱，明天起可回炉）')
      } else {
        setState('err'); setMsg(String((out && out.error) || '加入失败'))
      }
    } catch (e: any) { setState('err'); setMsg(String((e && e.message) || e)) }
  }, [api, d])
  if (state === 'done') return <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{msg}</span>
  return (
    <span>
      <button style={KV_BTN} disabled={state === 'busy'} onClick={add}>{state === 'busy' ? '加入中…' : '加入错题本'}</button>
      {state === 'err' ? <span style={{ fontSize: 9.5, color: C_AMBER, marginLeft: 6 }}>{msg}</span> : null}
    </span>
  )
}

/**
 * 关系子图（BL-API-26 · `/api/pool/graph` 的首个消费方）。
 *
 * ── 为什么需要它（能力空转第 N 例）──
 *   `/api/pool/graph` 自统一池落地起就实现完整（BFS 邻域、深度受限、rel_type 过滤），
 *   但 `src/client/**` 对它 **grep 零命中**。实测 `?node=判断推理&depth=1` 能返回
 *   201 节点 / 200 边——**能力是真的、只是没人用**。
 *
 * ── 与 `/api/graph/neighborhood` 的区别（不要混用）──
 *   两者都叫「图」，但语义完全不同，混用会得到错误的认知：
 *     · `/api/graph/neighborhood` = **插件能力图**（端点/视图/工具之间的 produces/consumes 边）
 *       —— 答「这个端点被谁消费」。
 *     · `/api/pool/graph`        = **题库内部关系图**（题 ↔ 考点/材料/模块/相似题）
 *       —— 答「这道题和哪些知识单元相连」。
 *   本组件消费后者，故**不渲染知识图谱的 canvas 引擎**（那是能力图专用的物理布局），
 *   只用列表/芯片形态：关系图的用户价值在「看清连接」，不在「看动画」。
 *
 * ── 设计约束 ──
 *   · 懒加载：点击才请求（详情页已 7 段渲染，再加一次首屏请求是净负担）；
 *   · 深度固定 1：`depth=2` 在稠密考点上会爆炸（实测 1 跳已 201 节点）；
 *   · 截断透明：服务端 `nodeCount/edgeCount` 是**截断后**的计数（BFS 每条边 LIMIT 200），
 *     故必须显式说明「已展开 N 个节点」，不能让用户以为是全图（教训㊼）；
 *   · 降级：`fallback`/`error` 时保留详情原有内嵌 relations，只显示原因，不空转。
 */
function PoolGraphBtn({ d, api }: any) {
  const [open, setOpen] = React.useState(false)
  const [state, setState] = React.useState('idle')   // idle | busy | done | err
  const [msg, setMsg] = React.useState('')
  const [g, setG] = React.useState(null)
  const nodeId = String((d && (d.canonicalId || d.id)) || '')
  const open_ = React.useCallback(async () => {
    if (!nodeId) { setState('err'); setMsg('缺少题目标识，无法展开子图'); return }
    setState('busy'); setMsg('')
    try {
      /**
       * `depth=1` 是刻意的：`/api/pool/graph` 的 BFS 每跳对每个节点取 `LIMIT 200` 条边，
       * depth=2 在「判断推理」这类稠密模块上会把上千节点拉回客户端。1 跳已足够回答
       * 「这题直接连着什么」，而用户真正的下一步（练此知识点/看相似题）都在一跳内。
       */
      const out = await api('/pool/graph?node=' + encodeURIComponent(nodeId) + '&depth=1&limit=120')
      if (out && out.error) { setState('err'); setMsg(String(out.error)); return }
      if (out && out.fallback) {
        /**
         * 池未就绪：不标成「错误」——这是**已知的降级态**（不是失败）。
         * 与详情内嵌 relations 的区别说清楚，避免用户以为数据坏了。
         */
        setState('err'); setMsg('统一池未就绪，关系子图不可用（可先重建题库）'); return
      }
      setG(out || { nodes: [], edges: [] })
      setState('done')
    } catch (e: any) { setState('err'); setMsg(String((e && e.message) || e || '子图加载失败')) }
  }, [api, nodeId])
  const toggle = () => {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (state === 'idle') void open_()
  }
  if (!open) {
    return <button style={KV_BTN} data-kg-poolgraph-open="1" onClick={toggle}>{'关系子图 ›'}</button>
  }
  const nodes = (g && Array.isArray(g.nodes)) ? g.nodes : []
  const edges = (g && Array.isArray(g.edges)) ? g.edges : []
  /**
   * 边类型聚合：用户要看的是「有哪些关系」，不是 200 条边的原始清单。
   * 排序按 count 降序 + 类型名字典序（同 count 时稳定，避免抖动）。
   */
  const byType = new Map<string, number>()
  for (const e of edges) {
    const t = String((e && e.type) || '?')
    byType.set(t, (byType.get(t) || 0) + 1)
  }
  const typeRows = [...byType.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  /**
   * 节点按 kind 聚合（question / kadian / material / module …）。
   * kind 来自服务端 `relation.src_kind/dst_kind`，是题库 schema 的真实维度。
   */
  const byKind = new Map<string, number>()
  for (const x of nodes) {
    const k = String((x && x.kind) || '?')
    byKind.set(k, (byKind.get(k) || 0) + 1)
  }
  const kindRows = [...byKind.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  return (
    <div data-kg-poolgraph="1" style={{ marginTop: 8, padding: 9, borderRadius: 10, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#4f46e5' }}>关系子图（1 跳邻域）</span>
        {state === 'done' ? <span style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>{nodes.length} 节点 · {edges.length} 边</span> : null}
        <button style={{ ...KV_BTN, marginLeft: 'auto', fontSize: 10, padding: '1px 8px' }} onClick={toggle}>{'收起'}</button>
      </div>
      {state === 'busy' ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'加载中…'}</div> : null}
      {state === 'err' ? <div data-kg-poolgraph-err="1" style={{ fontSize: 10.5, color: C_AMBER }}>{msg}</div> : null}
      {state === 'done' && !nodes.length ? (
        <div data-kg-poolgraph-empty="1" style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'该题在库里没有关系边（孤立题）——通常意味着它是单源且未标注考点'}</div>
      ) : null}
      {state === 'done' && nodes.length ? (
        <div>
          <div style={{ fontSize: 9.5, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>节点构成</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 7 }}>
            {kindRows.map(([k, n]) => (
              <span key={k} data-kg-poolgraph-kind={k} style={Object.assign({}, KV_TAG, { fontSize: 9.5 })}>{k + ' · ' + n}</span>
            ))}
          </div>
          <div style={{ fontSize: 9.5, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>关系类型</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {typeRows.map(([t, n]) => (
              <span key={t} data-kg-poolgraph-rel={t} style={Object.assign({}, KV_TAG, { fontSize: 9.5, background: 'rgba(148,163,184,.14)', color: 'var(--text-secondary,#475569)' })}>
                {(POOL_REL_FALLBACK[t] || t) + ' · ' + n}
              </span>
            ))}
          </div>
          {/**
           * 截断透明（教训㊼ 同族）：服务端 BFS 每条边 `LIMIT 200`、整体 `limit` 参数上限 800，
           * 而 `nodeCount/edgeCount` 是**截断后**的计数。用户看到「201 节点」时必须知道
           * 这是「展开了 201 个」而不是「总共 201 个」——否则会误以为关系图很小。
           * 判据：命中服务端 limit 上限（≥120 即我们请求的量）时提示可能被截断。
           */}
          {edges.length >= 120 ? (
            <div data-kg-poolgraph-trunc="1" style={{ fontSize: 9.5, color: C_AMBER, marginTop: 6 }}>
              {'已展开 ' + edges.length + ' 条边（触及单次上限）——关系可能更多；可到「知识图谱」按考点查看全局'}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 人工校验答案按钮（cycle-81 · BL-API-18）。
 *
 * ── 为什么需要它 ──
 *   `POST /api/pool/review` 是本插件**唯一的写库端点**（写入 `review` 表：
 *   official→verified 答案校验），实现完整——含统计快照失效 + `broadcast('question')`
 *   让图谱/检索/统计级联刷新。但它**既无 UI 消费也无任何测试**（client grep=0,
 *   tests grep=0），是审计标记的 P0-3「零消费零守卫的写端点」。
 *
 *   后果不是「功能少一点」，而是：
 *     · 题库里答案有争议的题（多源冲突时尤其常见）**无法人工裁决**——
 *       用户只能看着两个不同答案，没有任何入口把它标成「已核对」；
 *     · 这条写路径一旦语义漂移（如 officialAnswer 覆盖 verified），无人发现。
 *
 * ── 设计 ──
 *   · 不弹窗、不新页面：按钮就在详情「答案」段旁，点开内联一行输入；
 *   · 默认值取当前答案（`d.answer`），用户改了才提交——减少无意义写入；
 *   · 成功后就地显示「已校验」并**不**自动关闭（用户可能还要继续看解析）；
 *   · 失败保留输入并显示原因（不假装成功）。
 */
function PoolReviewBtn({ d, api }: any) {
  const [open, setOpen] = React.useState(false)
  const [val, setVal] = React.useState('')
  const [state, setState] = React.useState('idle')  // idle | busy | done | err
  const [msg, setMsg] = React.useState('')
  const cur = String((d && (d.answer || d.correctAnswer)) || '')
  const start = () => { setVal(cur); setMsg(''); setOpen(true) }
  const submit = React.useCallback(async () => {
    const v = String(val || '').trim()
    if (!v) { setState('err'); setMsg('答案不能为空'); return }
    if (!d || !d.canonicalId) { setState('err'); setMsg('缺少 canonicalId，无法校验'); return }
    setState('busy')
    try {
      const out = await api('/pool/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ canonicalId: d.canonicalId, officialAnswer: cur, verifiedAnswer: v, status: 'confirmed' }),
      })
      if (out && out.ok) { setState('done'); setMsg('已校验为 ' + v); setOpen(false) }
      else { setState('err'); setMsg(String((out && out.error) || '校验失败')) }
    } catch (e: any) { setState('err'); setMsg(String((e && e.message) || e)) }
  }, [api, d, val, cur])
  if (state === 'done') return <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{msg}</span>
  if (!open) return <button style={KV_BTN} data-kg-review-open="1" onClick={start}>{'校验答案'}</button>
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <input value={val} onChange={(e: any) => setVal(e.target.value)} placeholder="人工核对后的答案"
        data-kg-review-input="1"
        style={{ fontSize: 11, width: 120, padding: '3px 6px', borderRadius: 6, border: '1px solid rgba(148,163,184,.4)' }} />
      <button style={KV_BTN} disabled={state === 'busy'} data-kg-review-submit="1" onClick={submit}>{state === 'busy' ? '提交中…' : '确认'}</button>
      <button style={KV_BTN} onClick={() => { setOpen(false); setState('idle'); setMsg('') }}>{'取消'}</button>
      {state === 'err' ? <span style={{ fontSize: 9.5, color: C_AMBER }}>{msg}</span> : null}
    </span>
  )
}

/**
 * 跨源解析差异（BL-API-26 · `/api/pool/analysis-versions` 的首个消费方）。
 *
 * ── 为什么需要它 ──
 *   统一池把同一道题在**多个题库里的不同解析**各存一行（研究 21 纪律③），
 *   端点 `/api/pool/analysis-versions` 实现完整，但客户端 grep 零命中。
 *   实测 `?id=q:19283956` 返回 2 个版本（xingcezhenti / naoku），解析文本**内容相同**
 *   ——那本身就是有价值的信号（「两源一致 = 可信度高」）。
 *
 * ── 用户价值（不是「再显示一遍解析」）──
 *   详情页已显示单份解析。本组件的价值是回答**「这份解析可信吗」**：
 *     · 多源文本一致 → 高可信（不同来源独立给出同样结论）；
 *     · 多源文本不同 → 需要人工裁决（配合同页的「校验答案」按钮形成闭环）；
 *     · 只有一源 → 无对照，如实说明（不谎称「已交叉验证」）。
 *
 * ── 差异呈现的取舍（不做完整 diff 算法）──
 *   完整行级 diff（LCS）在本场景收益不抵成本：解析文本通常 100–500 字，
 *   用户要的是「有没有差别、差在哪一句」，不是「第 7 个字符不同」。
 *   故用轻量判据：
 *     · 归一化（折叠空白）后**完全相等** → 标「一致」；
 *     · 否则按句号/换行切句，取「只出现在部分版本里的句子」作为差异点。
 *   这样既避免引入 diff 依赖（本项目零 npm 运行时依赖），又给出可操作信息。
 *
 * ── 降级 ──
 *   `count <= 1` 时**不渲染入口**（单一解析无对照价值，渲染只会增加噪声）；
 *   失败保留原有解析显示，只给一行原因。
 */
function PoolAnalysisVersionsBtn({ d, api }: any) {
  const [open, setOpen] = React.useState(false)
  const [state, setState] = React.useState('idle')   // idle | busy | done | err
  const [msg, setMsg] = React.useState('')
  const [data, setData] = React.useState(null)
  const cid = String((d && (d.canonicalId || d.id)) || '')
  const load = React.useCallback(async () => {
    if (!cid) { setState('err'); setMsg('缺少题目标识'); return }
    setState('busy'); setMsg('')
    try {
      const out = await api('/pool/analysis-versions?id=' + encodeURIComponent(cid))
      if (out && out.error) { setState('err'); setMsg(String(out.error)); return }
      setData(out || { versions: [], count: 0 })
      setState('done')
    } catch (e: any) { setState('err'); setMsg(String((e && e.message) || e || '解析版本加载失败')) }
  }, [api, cid])
  const toggle = () => {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (state === 'idle') void load()
  }
  const versions: any[] = (data && Array.isArray(data.versions)) ? data.versions : []
  /**
   * 入口只在「可能有多版」时出现。
   *
   * 判据用 `d.sourceCount > 1`（题目层面的多出处数），而不是等接口返回 count——
   * 否则要先发一次请求才能决定是否显示按钮（首屏净负担 + 闪烁）。
   * `sourceCount` 是 `/api/pool/question` 已下发的字段，零成本。
   */
  const maybeMulti = Number((d && d.sourceCount) || 0) > 1
  if (!maybeMulti && state === 'idle') return null
  if (!open) {
    return <button style={KV_BTN} data-kg-analysis-versions-open="1" onClick={toggle}>{'跨源解析对照 ›'}</button>
  }
  // 归一化：折叠所有空白（含换行）——上游各仓的换行风格不同，不归一会产生假差异
  const norm = (s: any) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  const texts = versions.map((v: any) => norm(v && v.analysis))
  const uniq = new Set(texts.filter(Boolean))
  /**
   * 一致性判定：只看**有解析文本**的版本。
   * 全空（各源都没解析）与「有解析且一致」是两件事，不能合并——
   * 前者是「无对照信息」，后者是「交叉验证通过」。
   */
  const withText = texts.filter(Boolean)
  const allSame = withText.length > 1 && uniq.size === 1
  const noText = withText.length === 0
  /** 只出现在部分版本里的句子（轻量差异点，非完整 diff） */
  const sentences = (s: string): string[] => s.split(/(?<=[。！？；\n])/).map(x => x.trim()).filter(x => x.length >= 6)
  const diffSents: string[] = []
  if (!allSame && withText.length > 1) {
    const counts = new Map<string, number>()
    for (const t of withText) for (const se of sentences(t)) counts.set(se, (counts.get(se) || 0) + 1)
    for (const [se, n] of counts) if (n < withText.length) diffSents.push(se)
  }
  const answers = new Set(versions.map((v: any) => String((v && v.answer) || '').trim().toUpperCase()).filter(Boolean))
  return (
    <div data-kg-analysis-versions="1" style={{ marginTop: 8, padding: 9, borderRadius: 10, background: 'rgba(14,165,233,.06)', border: '1px solid rgba(14,165,233,.18)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#0369a1' }}>跨源解析对照</span>
        {state === 'done' ? <span style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>{versions.length + ' 个来源'}</span> : null}
        <button style={{ ...KV_BTN, marginLeft: 'auto', fontSize: 10, padding: '1px 8px' }} onClick={toggle}>{'收起'}</button>
      </div>
      {state === 'busy' ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'加载中…'}</div> : null}
      {state === 'err' ? <div data-kg-analysis-versions-err="1" style={{ fontSize: 10.5, color: C_AMBER }}>{msg}</div> : null}
      {state === 'done' ? (
        <div>
          {/**
           * 三态徽章（口径必须可区分，不能都写成「已对照」）：
           *   · 一致     → 绿：交叉验证通过
           *   · 有差异   → 琥珀：需人工裁决（指向同页「校验答案」）
           *   · 无解析   → 灰：没有对照信息（不是「一致」）
           */}
          {/**
           * ⚠️ 界面文案禁用 emoji/符号字形（ICON-08 守卫：src/client 可见文本零 emoji）。
           * 三态区分只能靠**文字 + 颜色**表达（绿/琥珀/灰），不能靠 ✓/⚠/⛔ 这类字形——
           * 它们在不同字体下渲染不一致，且违反 no-emoji-icons 规范。
           * 语义强度靠措辞承担：「一致」/「存在差异」/「无对照信息」本身已经足够明确。
           */}
          {noText
            ? <div data-kg-analysis-versions-state="notext" style={{ fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 6 }}>{'各来源均未提供解析文本 —— 无对照信息（这不等于「解析一致」）'}</div>
            : allSame
              ? <div data-kg-analysis-versions-state="same" style={{ fontSize: 10.5, color: '#047857', marginBottom: 6, fontWeight: 700 }}>{withText.length + ' 个来源的解析文本一致（交叉验证通过）'}</div>
              : <div data-kg-analysis-versions-state="diff" style={{ fontSize: 10.5, color: C_AMBER, marginBottom: 6, fontWeight: 700 }}>{withText.length + ' 个来源的解析存在差异，建议人工核对'}</div>}
          {/**
           * 答案分歧是比解析差异更硬的信号（解析措辞不同很常见，答案不同则是数据冲突）。
           * 单独一行、更高优先级，并直接指向可执行的「校验答案」。
           */}
          {answers.size > 1 ? (
            <div data-kg-analysis-versions-answer-conflict="1" style={{ fontSize: 10.5, color: '#dc2626', marginBottom: 6, fontWeight: 700 }}>
              {'答案冲突：' + [...answers].join(' / ') + ' —— 请用上方「校验答案」裁决'}
            </div>
          ) : null}
          {versions.map((v: any, i: number) => (
            <details key={i} style={{ marginBottom: 3 }} data-kg-analysis-version={String((v && v.sourceId) || i)}>
              <summary style={{ fontSize: 10.5, color: '#0369a1', cursor: 'pointer' }}>
                {String((v && v.sourceId) || '?')}
                {v && v.answer ? ' · 答案 ' + String(v.answer) : ''}
                {v && v.localKeys && v.localKeys.length > 1 ? ' · ' + v.localKeys.length + ' 处' : ''}
              </summary>
              <div style={{ fontSize: 10.5, lineHeight: 1.7, marginTop: 3, whiteSpace: 'pre-wrap', color: 'var(--text-secondary,#475569)' }}>
                {String((v && v.analysis) || '（该来源无解析）').slice(0, 1500)}
              </div>
              {v && v.localKey ? (
                <div style={{ fontSize: 9.5, color: 'var(--text-faint)', marginTop: 2 }}>{'出处：' + String(v.localKey)}</div>
              ) : null}
            </details>
          ))}
          {diffSents.length ? (
            <details style={{ marginTop: 5 }} data-kg-analysis-versions-diff="1">
              <summary style={{ fontSize: 10.5, color: C_AMBER, cursor: 'pointer' }}>{'差异句（' + diffSents.length + '）'}</summary>
              <div style={{ fontSize: 10, lineHeight: 1.7, marginTop: 3, color: 'var(--text-secondary,#475569)' }}>
                {diffSents.slice(0, 12).map((s, i) => <div key={i}>{'· ' + s.slice(0, 200)}</div>)}
                {diffSents.length > 12 ? <div style={{ color: 'var(--text-faint)' }}>{'…另有 ' + (diffSents.length - 12) + ' 句（仅显示前 12 句）'}</div> : null}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 单题聚合详情（七段渲染：来源/题型/题号 → 材料 → 题干 → 选项 → 答案 → 解析 → 五维/出处/关系） */
function PoolDetail({ d, onClose, onGo, api }: any) {
  if (!d) return null
  const dims = d.dims || {}
  const dimRows: any[] = [
    ['解题思路', dims.reasoning], ['最快解法', dims.fastest], ['易错陷阱', dims.pitfalls],
    ['母题规律', dims.mother], ['模型提示', dims.askModel], ['疑点', dims.doubt],
  ].filter((x: any) => x[1])
  const optEntries = Object.entries(poolOptionsOf(d.options))
  const answer = String(d.answer || d.correctAnswer || '').trim()
  const no = d.no || d.number || ''
  return (
    <Card title="单题聚合视图">
      <div style={{ textAlign: 'right', marginTop: -6, marginBottom: 6, display: 'flex', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
        {/* cycle-49：单题聚合视图不再是死胡同——按知识点/模块一键开练 */}
        {onGo && d.kadian ? <button style={KV_BTN} onClick={() => onGo('practice', { kadian: d.kadian })}>{[h(KgIcon, { key: 'ic', name: 'practice', decorative: true }), ' 练此知识点 ›']}</button> : null}
        {onGo && d.module ? <button style={KV_BTN} onClick={() => onGo('practice', { module: d.module })}>练此模块 ›</button> : null}
        {api ? <PoolAddWrongBtn d={d} api={api} /> : null}
        {/* cycle-81 BL-API-18：人工校验入口（此前 /api/pool/review 零消费零守卫） */}
        {api ? <PoolReviewBtn d={d} api={api} /> : null}
        <button style={KV_BTN} onClick={onClose}>关闭</button>
      </div>
      {/* ① 来源/题型/题号 */}
      <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 4 }}>
        {d.module || '未分类'} · {d.category || '—'} · {d.qtype || '—'} · {no ? '第 ' + no + ' 题 · ' : ''}{d.sourceCount} 处出处 · {d.year || ''}{d.region || ''}
      </div>
      {d.kadian ? <div style={{ fontSize: 10, color: C_BRAND, marginBottom: 6 }}>知识点：{d.kadian}</div> : null}
      {/* ② 材料（整段不截断） */}
      {d.groupMaterial ? (
        <details style={{ marginBottom: 8 }}>
          <summary style={{ fontSize: 10.5, color: '#7c3aed', cursor: 'pointer' }}>给定材料{d.groupMaterialNo ? ' ' + d.groupMaterialNo : ''}</summary>
          <div style={{ fontSize: 11, lineHeight: 1.8, marginTop: 5, maxHeight: 300, overflowY: 'auto' }}><RichText text={String(d.groupMaterial)} /></div>
        </details>
      ) : null}
      {/* ③ 题干（RichText 支持 kgimg:// 题图，不截断） */}
      <div style={{ fontSize: 11.5, lineHeight: 1.75, marginBottom: 8 }}><RichText text={String(d.stem || '')} /></div>
      {/* ④ 选项（RichText 支持选项图） */}
      {optEntries.length ? (
        <div style={{ marginBottom: 8 }}>
          {optEntries.map(([k, v]) => (
            <div key={k} style={{ fontSize: 11, lineHeight: 1.7, marginBottom: 3, display: 'flex', gap: 8 }}>
              <span style={{ ...KV_TAG, flexShrink: 0, background: 'rgba(99,102,241,.1)', color: '#4f46e5' }}>{k}</span>
              <span style={{ flex: 1 }}><RichText text={v} /></span>
            </div>
          ))}
        </div>
      ) : null}
      {/* ⑤ 答案 */}
      {answer ? <div style={{ fontSize: 11, marginBottom: 8, padding: '5px 9px', background: 'rgba(16,185,129,.09)', borderRadius: 8, color: '#047857' }}>正确答案：{answer}</div> : null}
      {/* ⑥ 解析（放宽到 3000 字） */}
      {d.analysis ? (
        <details style={{ marginBottom: 8 }}>
          <summary style={{ fontSize: 10.5, color: '#4f46e5', cursor: 'pointer' }}>官方解析</summary>
          <div style={{ fontSize: 11, lineHeight: 1.7, marginTop: 5 }}><RichText text={String(d.analysis).slice(0, 3000)} /></div>
        </details>
      ) : null}
      {/* ⑦ 五维标注 */}
      {dimRows.length ? (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>五维标注</div>
          {dimRows.map((r: any, i: number) => (
            <details key={i} style={{ marginBottom: 3 }}>
              <summary style={{ fontSize: 10.5, color: '#059669', cursor: 'pointer' }}>{r[0]}</summary>
              <div style={{ fontSize: 10.5, lineHeight: 1.7, marginTop: 3, whiteSpace: 'pre-wrap', color: 'var(--text-secondary,#475569)' }}>{String(r[1]).slice(0, 1500)}</div>
            </details>
          ))}
        </div>
      ) : null}
      {d.sources && d.sources.length ? (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>出处（{d.sources.length} 处）</div>
          {d.sources.map((s: any, i: number) => (
            <div key={i} style={{ fontSize: 10, color: 'var(--text-secondary,#475569)', lineHeight: 1.7 }}>
              · {s.source_id}{s.paper ? ' · ' + s.paper : ''}{s.region ? ' · ' + s.region : ''}{s.year ? ' · ' + s.year : ''}
            </div>
          ))}
        </div>
      ) : null}
      {d.relations && d.relations.length ? (
        <div>
          <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>关系邻居（{d.relations.length}）</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {d.relations.slice(0, 24).map((r: any, i: number) => (
              <span key={i} style={KV_TAG} title={String(r.src_id).slice(0, 40)}>
                {POOL_REL_FALLBACK[r.rel_type] || r.rel_type}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {/**
       * BL-API-26：两个此前零消费端点的接线。
       *
       * 放在最底部是刻意的——它们都是**可选深化**（展开子图 / 对照多源解析），
       * 不是阅读一道题必需的信息。放在详情开头会把七段主体挤下去。
       *
       * 两者都自带入口按钮 + 懒加载，未点击时只占一个按钮位。
       */}
      {api ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          <PoolGraphBtn d={d} api={api} />
          <PoolAnalysisVersionsBtn d={d} api={api} />
        </div>
      ) : null}
    </Card>
  )
}

/**
 * 🃏 分层抽题练习卡（v1.38b）：**抽题结果的唯一呈现**——与卡片融合，不再「列表 + 练习区」两块重复。
 * 抽到的题直接可作答/判分/看解析，导航栏即 QwPaperMode 自带答题卡（点序号跳题 = 原列表的导航语义），
 * 单题详情入口移到卡头。完全复用 study-view.tsx 已验证的「选择→提交 /api/check→揭示反馈」范式：
 * · 题目映射走 questionToLegacyRow 的真实出站字段（correctAnswer 优先，非 answer——修旧显示缺陷）；
 * · QwPaperMode mode='practice' 承担题干/选项/材料/解析四区，selected/right/revealed 由本组件持有；
 * · 主观题（无选项）诚实降级并给「跳过此题」出口（C32 教训：降级≠死路）。
 */
function PoolSamplePractice({ questions, api, onPickDetail }: any) {
  const qs = Array.isArray(questions) ? questions : []
  const [idx, setIdx] = React.useState(0)
  const [sel, setSel] = React.useState(null as any)
  const [result, setResult] = React.useState(null as any)
  const [busy, setBusy] = React.useState(false)
  const [stat, setStat] = React.useState({ done: 0, right: 0 })
  const q = qs[idx] || null
  const options = q ? poolOptionsOf(q.options || q.answer) : {}
  const hasOptions = Object.keys(options).length > 0

  const submit = React.useCallback(async () => {
    if (!q || !sel || busy) return
    setBusy(true)
    try {
      const r = await api('/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, answer: sel }),
      })
      setResult(r)
      setStat((s: any) => ({ done: s.done + 1, right: s.right + (r && r.isCorrect ? 1 : 0) }))
    } catch { /* 判分失败保留作答态，用户可重试 */ }
    finally { setBusy(false) }
  }, [q, sel, busy, api])

  const next = React.useCallback(() => {
    setIdx((i: number) => Math.min(i + 1, qs.length - 1))
    setSel(null); setResult(null)
  }, [qs.length])

  const reset = React.useCallback(() => { setIdx(0); setSel(null); setResult(null); setStat({ done: 0, right: 0 }) }, [])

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
          onJump={(i: number) => { if (i >= 0 && i < qs.length) { setIdx(i); setSel(null); setResult(null) } }}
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

  const pick = React.useCallback(async (canonicalId: string) => {
    try {
      const d = await api('/pool/question?id=' + encodeURIComponent(canonicalId))
      if (!aliveRef.current) return
      setDetail(d)
    } catch { /* 详情失败不打断主面板 */ }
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

      {detail ? <PoolDetail d={detail} onClose={() => setDetail(null)} onGo={onGo} api={api} /> : null}

      <div style={{ fontSize: 9.5, color: 'var(--text-faint,#94a3b8)', lineHeight: 1.7 }}>
        统一题库是**派生层**：全部内容可从上游重建（上游仓库只读，永不修改）。
        统一身份 = qid 优先，fp 次之，内容哈希兜底；同一道题在多源出现时合并为一条并列出 N 处出处。
      </div>
    </div>
  )
}
