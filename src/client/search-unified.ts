/**
 * client/views/search-unified.ts — 统一检索信封的**纯投影层**（BL-API-25）
 *
 * ── 为什么需要一个独立纯模块 ──
 *   `/api/search/unified`（`server/http.ts:838`）与 `/api/search/providers`
 *   （`:873`）从 cycle-60 起就已完成实现，服务端甚至记录了每次检索的流水
 *   （`search_event` 表，实测 pool 367 次调用 / kadian 215ms 均值），
 *   但 `src/client/**` 对这两个路径 **grep 零命中** —— 能力空转第八例。
 *
 *   接线时最容易犯的错是「在组件里现写一遍映射」：于是映射逻辑
 *   （provider 分组、unknown 提示、截断口径）与 UI 状态机缠在一起，
 *   既不可单测，也会在下次改信封时再次漂移。按本项目既有纪律
 *   （graphQuery / graph-subgraph 的「只读纯函数外提」），把投影抽到这里：
 *     · 入参决定输出，零 IO、零 React、零闭包状态；
 *     · 组件只负责「调它 → 渲染它返回的行」。
 *
 * ── 与既有三源（md / hs13 / pool）的关系 ──
 *   不替换、不合并：那三条是**单源**检索，各有自己的打分语义与降级文案；
 *   本模块处理的是**跨源聚合**（信封含 `groups[]`，各源独立排序后 round-robin
 *   交替合并）。两者在产品上是互补的两种问法：
 *     「我只想看方法论怎么讲」→ 单源
 *     「这个考点在各处都怎么讲」→ 跨源
 */

/** 统一信封里的单条命中（`SearchHit`，字段全可选——服务端各源形状不同） */
export interface UnifiedHit {
  id?: string
  source?: any
  title?: string
  snippet?: string
  score?: number
  provider?: string
  meta?: any
}

/** 统一信封（与 `shared/types.ts` 的 SearchEnvelope 同源，仅补 groups/providers/unknown） */
export interface UnifiedEnvelope {
  query?: string
  results?: UnifiedHit[]
  total?: number
  took?: number
  groups?: Array<{ provider?: string, label?: string, total?: number, took?: number, confidence?: any, hits?: UnifiedHit[], error?: string, degraded?: any, hint?: string }>
  providers?: string[]
  unknown?: string[]
}

/** 投影后的一行（渲染层只认这三个字段 + 可选溯源） */
export interface UnifiedRow {
  /** 稳定 key（id 可能重复——不同 provider 的同 id 是不同证据） */
  key: string
  /** 来源标签（provider 的 label，缺省回落 provider id） */
  source: string
  /** 原始 provider id（用于按源着色/过滤） */
  provider: string
  /** 标题（题干/文档标题；无则说明「无标题」而不是空串） */
  title: string
  /** 摘要（snippet / 解析；截断到 320 字，超出加省略号） */
  snippet: string
  /** 各源打分语义不同**不可跨源比较**——只在同源内展示，故保留原值由 UI 决定是否显示 */
  score?: number
  /** 该结果在几个源里出现过（跨源去重后的「证据数」，≥1） */
  evidence: number
  /** kadian / module 等可解释标注（已拼成一句话） */
  note?: string
}

/** 摘要截断长度（与 RichText 的阅读宽度匹配；太短丢信息、太长撑爆卡片） */
const SNIPPET_MAX = 320

/** 字符串安全化：任何非字符串输入都不抛错，也不产出 "undefined" 字样 */
function str(v: any): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return ''
}

/** 一句话摘要（折叠空白 + 截断 + 省略号；截断点不落在代理对中间） */
export function unifiedSnippet(raw: any, max: number = SNIPPET_MAX): string {
  const s = str(raw).replace(/\s+/g, ' ').trim()
  if (!s) return ''
  if (s.length <= max) return s
  // 不切在代理对中间（否则会产出孤立代理项 → 渲染成乱码方块）
  let cut = max
  const code = s.charCodeAt(cut - 1)
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  return s.slice(0, cut) + '…'
}

/**
 * 把统一信封投影成可渲染行。
 *
 * 关键设计：**保留 round-robin 原始顺序**，不重新排序。
 * 为什么：各源的打分语义不同（FTS5 bm25 / 字段加权 BM25 / 无打分），
 * 跨源比分数是无意义的（研究 26 §2.3）。若在这里按 `score` 重排，
 * 等于用一个假的总分把用户糊住——而 `score` 只在同源内可比。
 *
 * @param env 服务端信封（字段全可选，缺失即降级）
 * @returns 行数组（永不为 null；无结果返回 []）
 */
export function unifiedRows(env: UnifiedEnvelope | null | undefined): UnifiedRow[] {
  const results = env && Array.isArray(env.results) ? env.results : []
  if (!results.length) return []
  // provider id → label（信封 groups 里带 label，来自 manifest 端点声明的 label）
  const labelOf = new Map<string, string>()
  for (const g of (env && Array.isArray(env.groups) ? env.groups : [])) {
    const id = str(g && g.provider)
    if (id) labelOf.set(id, str(g && g.label) || id)
  }
  const rows: UnifiedRow[] = []
  const seenKey = new Set<string>()
  results.forEach((h, i) => {
    if (!h || typeof h !== 'object') return
    const provider = str(h.provider) || 'unknown'
    const id = str(h.id)
    // 去重键与聚合层同源（provider + id）：跨源同 id 不算重复——它们是不同来源的证据
    const key = provider + '|' + (id || '#' + i)
    if (seenKey.has(key)) return
    seenKey.add(key)
    const meta = (h.meta && typeof h.meta === 'object') ? h.meta : {}
    // 可解释标注：module / kadian 优先，都没有就不写（不产出「module: 」这种空壳）
    const bits: string[] = []
    const mod = str(meta.module)
    const kad = str(meta.kadian)
    if (mod) bits.push('模块 ' + mod)
    if (kad) bits.push('考点 ' + kad)
    // 出处（pool 源的 source 是对象 {source,paper,region,year}；其它源是字符串）
    const srcObj = (h.source && typeof h.source === 'object') ? h.source : null
    if (srcObj) {
      const paper = str(srcObj.paper) || [str(srcObj.region), str(srcObj.year)].filter(Boolean).join(' ')
      if (paper) bits.push('出处 ' + paper)
    } else {
      const s = str(h.source)
      if (s && s !== provider) bits.push('出处 ' + s)
    }
    rows.push({
      key,
      source: labelOf.get(provider) || provider,
      provider,
      title: unifiedSnippet(h.title, 120) || '（无标题）',
      snippet: unifiedSnippet(h.snippet) || '（该来源未提供摘要）',
      score: typeof h.score === 'number' && Number.isFinite(h.score) ? h.score : undefined,
      /**
       * evidence：这条结果在信封里出现几次（不同 provider 的同 id 不合并，
       * 但同一 provider 内的重复是聚合层的 bug，这里如实反映成 1 而不是编造 >1）。
       * 真正的「跨源复用数」在 meta.sources（pool 源提供），单独暴露。
       */
      evidence: Math.max(1, Array.isArray(meta.sources) ? meta.sources.length : 1),
      note: bits.length ? bits.join(' · ') : undefined,
    })
  })
  return rows
}

/**
 * 每个来源的命中计数（用于「本次检索各源各出几条」的可解释行）。
 *
 * ⚠️ 计数**必须以信封 groups 的 total 为准**，不能用投影后的行数——
 * 行数受 limit 与去重影响，而 total 是服务端真实命中量。两者混用就会出现
 * 「显示 3 条却说命中 0 条」的自相矛盾（教训㊼ 分页口径同族）。
 *
 * @param env   服务端信封
 * @param rows  投影后的行（用于在 total 缺失时回落计数，并标注来源）
 */
export function unifiedGroupStats(env: UnifiedEnvelope | null | undefined, rows: UnifiedRow[]): Array<{ provider: string, label: string, total: number, shown: number, took?: number, error?: string, hint?: string }> {
  const groups = (env && Array.isArray(env.groups)) ? env.groups : []
  const shownByProvider = new Map<string, number>()
  for (const r of rows) shownByProvider.set(r.provider, (shownByProvider.get(r.provider) || 0) + 1)
  if (groups.length) {
    return groups.filter(Boolean).map(g => {
      const id = str(g.provider) || 'unknown'
      return {
        provider: id,
        label: str(g.label) || id,
        total: typeof g.total === 'number' && Number.isFinite(g.total) ? g.total : 0,
        shown: shownByProvider.get(id) || 0,
        took: typeof g.took === 'number' && Number.isFinite(g.took) ? g.took : undefined,
        ...(g.error ? { error: String(g.error) } : {}),
        ...(g.hint ? { hint: String(g.hint) } : {}),
      }
    })
  }
  // 退化：信封没有 groups（单 provider 检索时服务端走 search() 而非 searchMany()）
  // → 按投影行自行聚合，并明确这是**退化口径**（total 未知时用 shown 顶替）
  const out: Array<{ provider: string, label: string, total: number, shown: number, took?: number }> = []
  for (const [id, shown] of shownByProvider) {
    out.push({ provider: id, label: id, total: shown, shown })
  }
  return out.sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0))
}

/**
 * 未知 provider 提示（信封 `unknown[]`）。
 *
 * 为什么必须显示：`/api/search/unified?providers=pool,nope` 里 `nope` 不存在时
 * 服务端**不报错**（返回空信封 + unknown 列表）。若不提示，用户会以为
 * 「这个源没有结果」，而事实是「这个源根本不存在」——两种完全不同的处境，
 * 不能长得一样（「诚实降级」的核心：不知道 vs 没有，必须可区分）。
 */
export function unifiedUnknownNote(env: UnifiedEnvelope | null | undefined): string {
  const list = env && Array.isArray(env.unknown) ? env.unknown.filter(Boolean).map(String) : []
  if (!list.length) return ''
  return '以下检索源不存在（已忽略）：' + list.join('、') + ' —— 可用源见上方「检索源」选择'
}

/**
 * 目标源清单（消费 `/api/search/providers`）。
 *
 * 三档降级：
 *   ① 端点给了 `list[]`（含 label/domain/requiresPool）→ 直接用；
 *   ② 只给 `providers[]`（id 数组）→ 用 id 当 label；
 *   ③ 端点不可用 → 返回空数组，调用方回落到「全部源」默认行为。
 *
 * @param resp `/api/search/providers` 响应
 */
export function unifiedProviderChoices(resp: any): Array<{ id: string, label: string, domain?: string, requiresPool?: boolean }> {
  if (!resp || typeof resp !== 'object') return []
  if (Array.isArray(resp.list) && resp.list.length) {
    return resp.list.filter(Boolean).map((p: any) => ({
      id: str(p.id),
      label: str(p.label) || str(p.id),
      domain: str(p.domain) || undefined,
      requiresPool: p.requiresPool !== false,
    })).filter((p: { id: string }) => !!p.id)
  }
  if (Array.isArray(resp.providers) && resp.providers.length) {
    return resp.providers.filter(Boolean).map((id: any) => ({ id: String(id), label: String(id) }))
  }
  return []
}
