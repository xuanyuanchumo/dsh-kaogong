/**
 * views/pool-image.tsx — 统一题库的图片检索链路（从 pool-view 外提）
 *
 * 承接：PoolImageSearch（上传/粘贴图片 → 多 provider 检索 → 聚合去重）+ 聚合函数
 * poolAggregateImageHits + 模型偏好记忆（poolReadModelMem/poolWriteModelMem，走 kgStorage 门面）。
 * 与主视图的分界是**职责**：图片检索是一条独立外部依赖链路（宿主图像模型 + 格式白名单），
 * 它失败只影响自己那一卡，不该与文本检索的生命周期耦合。
 *
 * 纪律：入模格式白名单来自 shared/media（与服务端同源，禁止前端另抄一份）；
 * hook 全部在组件顶部；模型偏好仅存本地 UI 偏好（不是学习数据，故不进 progress）。
 */
import { React, KV_TAG, KV_BTN, kgStorage } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'
import { isAdmissibleImageMime, admissionExtensions } from '../../shared/media.js'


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


export function PoolImageSearch({ api, onHits }: any) {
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
  // 模型清单每次切换都属于一代请求；旧代理的响应或错误不得写回当前 provider 与共享模型记忆。
  const pickRef: any = React.useRef({ generation: 0, active: false, abort: null })
  React.useEffect(() => {
    const state = pickRef.current
    state.active = true
    return () => {
      state.active = false
      state.generation++
      const ctl = state.abort
      state.abort = null
      try { if (ctl) ctl.abort() } catch { /* 已取消仍由generation拒旧 */ }
    }
  }, [])

  /**
   * 选 provider 后拉该 provider 的模型。v1.38：
   * · restoreModel 非空时优先恢复记忆里的 model（在清单中才恢复），否则回退首个 vision 模型；
   * · 自动选/恢复后都写回记忆——切换 provider 的记忆即时生效，无需用户再点一次模型。
   */
  const pickProvider = React.useCallback(async (p: string, restoreModel: string = '') => {
    const state = pickRef.current
    const generation = ++state.generation
    const ctl = state.abort
    state.abort = null
    try { if (ctl) ctl.abort() } catch { /* 新选择替换旧请求，旧结果拒写 */ }
    const live = () => state.active && state.generation === generation
    setProvider(p); setModel(''); setModels([])
    if (!p) { poolWriteModelMem('', ''); return }
    const own = typeof AbortController !== 'undefined' ? new AbortController() : null
    state.abort = own
    try {
      const opts: any = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: p }) }
      if (own) opts.signal = own.signal
      const d = await api('/img-search/models', opts)
      if (!live()) return
      const ms = Array.isArray(d && d.models) ? d.models : []
      setModels(ms)
      const saved = restoreModel && ms.find((m: any) => m.id === restoreModel)
      const vision = saved || ms.find((m: any) => m.vision) || ms[0]
      const picked = vision ? String(vision.id) : ''
      if (picked) setModel(picked)
      poolWriteModelMem(p, picked)   // provider 有效即落记忆；model 取回退值也记下（白名单以服务端为准）
    } catch (e: any) { if (live()) setMsg(String((e && e.message) || e)) }
    finally { if (state.abort === own) state.abort = null }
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
