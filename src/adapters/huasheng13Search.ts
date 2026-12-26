/**
 * adapters/huasheng13Search.ts — BM25 字段加权检索（bigram + 单字双粒度 + 短语加成）
 *
 * 算法（Okapi BM25 字段加权变体，超参来自 huasheng13Model）：
 *   score(q,d) = Σ_t qw(t)·idf(t)·[ tfW·(k1+1) ] / [ tfW + k1·(1-b + b·lenW/avgLenW) ]
 *   字段加权直接折进词频（title×3 / heading×2 / body×1），查询侧单字打折、整串命中加成。
 *
 * ── 模块级可变状态纪律（拆分硬约束）──
 *   `invertedCache`（WeakMap 倒排缓存）与读写它的 ensureTf / getInverted **必须同文件**。
 *   倒排索引按索引对象生命周期缓存（对象回收即释放，无泄漏），但缓存与它的构建/读取
 *   分居两文件时，读侧可能拿到「与当前索引不同源」的倒排——表现为分数正确但命中集合错位。
 *
 * 空查询 / 空索引 → 返回 []，绝不抛错（API 层「空 q 返回 200 + 空数组」依赖这个契约）。
 */
import { countOccurrences, pickExcerpt, tokenize, termKind, clampInt, numOr } from './huasheng13-text.js'
import { BM25_K1, BM25_B, UNIGRAM_WEIGHT, PHRASE_BOOST } from './huasheng13Model.js'
import { toIndexDoc, type FixtureItem, type Huasheng13Doc, type Huasheng13Index } from './huasheng13Index.js'
import { type CorpusEntry } from './huasheng13Parse.js'

/* ────────────────────────────────────────────────────────────────────────────
 * 6. search：BM25 字段加权检索（含 bigram 双粒度与短语加成）
 * ──────────────────────────────────────────────────────────────────────────── */

/** 倒排索引（进程内派生结构，随索引对象生命周期缓存，不进快照） */
interface Posting { i: number; tf: number }
interface InvertedIndex { postings: Map<string, Posting[]>; avgLenW: number }

/** WeakMap 缓存：索引对象被回收时倒排索引自动释放，无泄漏 */
const invertedCache = new WeakMap<object, InvertedIndex>()

/** 补建 tf（兼容「快照缺 tf」的旧数据或外部手工索引）；返回 term→加权词频 */
function ensureTf(doc: Huasheng13Doc): Record<string, number> {
  if (doc.tf && typeof doc.tf === 'object') return doc.tf
  const entry: CorpusEntry = {
    id: doc.file, dir: doc.dir || 'references', rel: doc.rel,
    moduleId: doc.moduleId, moduleLabel: doc.moduleLabel, kind: doc.kind, title: doc.title,
  }
  const item: FixtureItem = {
    entry, abs: doc.path, dir: entry.dir, rel: doc.rel, size: 0, mtimeMs: 0, ok: true, dirMismatch: null,
  }
  const built = toIndexDoc(item, {
    file: doc.file, title: doc.title, sections: doc.sections || [],
    tables: doc.tables || 0, formulas: doc.formulas || 0, chars: doc.chars || 0,
    path: doc.path, rel: doc.rel, text: doc.text || '', lines: 0,
    weight: doc.weight || 1,
  })
  doc.tf = built.tf
  doc.lenW = built.lenW
  return doc.tf
}

/**
 * 构建（或读取缓存的）倒排索引。
 * 复杂度：O(T)，T = 全库 token 总量（约 2×字符数 × 25 篇 ≈ 60 万，实测 < 20ms）；缓存后 O(1)。
 */
function getInverted(index: Huasheng13Index): InvertedIndex {
  const cached = invertedCache.get(index as any)
  if (cached) return cached
  const postings = new Map<string, Posting[]>()
  let totalLen = 0
  for (let i = 0; i < index.docs.length; i++) {
    const doc = index.docs[i]
    const tf = ensureTf(doc)
    totalLen += doc.lenW || 0
    for (const term of Object.keys(tf)) {
      const v = tf[term]
      if (!v) continue
      const arr = postings.get(term)
      if (arr) arr.push({ i, tf: v })
      else postings.set(term, [{ i, tf: v }])
    }
  }
  const inv: InvertedIndex = {
    postings,
    avgLenW: index.docs.length > 0 && totalLen > 0 ? totalLen / index.docs.length : 1,
  }
  invertedCache.set(index as any, inv)
  return inv
}

export interface SearchOptions {
  /** 返回条数上限（默认 10，夹取 1..100） */
  limit?: number
  /** 最低分阈值（默认 0，>0 才入选） */
  minScore?: number
  /** 中文单字查询权重（默认 UNIGRAM_WEIGHT=0.35，传 1 可关闭折扣） */
  unigramWeight?: number
  /** 短语加成系数（默认 PHRASE_BOOST=1.35，传 1 关闭） */
  phraseBoost?: number
  /** 是否生成 snippets/highlight（默认 true；批量打分场景可关掉省 CPU） */
  snippets?: boolean
  /** BM25 k1（默认 1.2） */
  k1?: number
  /** BM25 b（默认 0.75） */
  b?: number
}

/** 单条命中 */
export interface SearchHit {
  /** 文档 id */
  file: string
  title: string
  /** BM25 得分（已含字段加权与短语加成），保留 4 位小数 */
  score: number
  /** 最佳命中片段（纯文本，未加 HTML 标记；UI 自行用 terms 高亮） */
  highlight: string
  /** 高价值小节片段（最多 3 条） */
  snippets: Array<{ heading: string; text: string }>
  /** 实际参与打分的查询词（已展开 bigram/单字）；UI 高亮直接用 */
  terms: string[]
  /* —— 附加字段（便于 UI 直接展示模块归属） —— */
  moduleId: string | null
  kind: 'doc' | 'example' | 'strategy'
  weight: number
}

/**
 * BM25 检索。
 *
 * 算法（Okapi BM25，字段加权变体）：
 *   score(q,d) = Σ_t  qw(t) · idf(t) · [ tfW(t,d)·(k1+1) ] / [ tfW(t,d) + k1·(1-b + b·lenW(d)/avgLenW) ]
 *   idf(t)     = ln(1 + (N - df + 0.5) / (df + 0.5))        ← 加 1 平滑，df=N 时仍为正
 *   tfW(t,d)   = 3·tf_title + 2·tf_heading + 1·tf_body       ← 字段加权直接折进词频
 *   qw(t)      = 1 + ln(qtf)（查询词频饱和） × unigramWeight（仅汉字单字）
 * 命中后若文档含查询整串短语（去空白），再乘 PHRASE_BOOST。
 *
 * 复杂度：O(|Q|·df + N) 量级（|Q|=查询 token 数，df=该词文档频次；倒排索引避免全库扫描），
 *         排序 O(M log M)，M = 有分文档数。
 * 空查询 / 空索引 → 返回 []（绝不抛错，这是 API 层「空 q 200 返回空数组」的依赖）。
 */
export function search(index: Huasheng13Index, query: string, opts: SearchOptions = {}): SearchHit[] {
  const raw = String(query == null ? '' : query).replace(/\s+/g, ' ').trim()
  if (!raw) return []
  if (!index || !Array.isArray(index.docs) || index.docs.length === 0) return []

  const limit = clampInt(opts.limit, 10, 1, 100)
  const k1 = numOr(opts.k1, BM25_K1)
  const b = numOr(opts.b, BM25_B)
  const uniW = numOr(opts.unigramWeight, UNIGRAM_WEIGHT)
  const phraseBoost = numOr(opts.phraseBoost, PHRASE_BOOST)
  const wantSnippets = opts.snippets !== false
  const minScore = numOr(opts.minScore, 0)

  const tokens = tokenize(raw)
  if (tokens.length === 0) return []

  // 查询词频（去重后按 qtf 加权）
  const qtf = new Map<string, number>()
  for (const t of tokens) qtf.set(t, (qtf.get(t) || 0) + 1)

  const inv = getInverted(index)
  const N = index.docs.length
  const scores = new Float64Array(N)

  for (const [term, qn] of qtf) {
    const post = inv.postings.get(term)
    if (!post || post.length === 0) continue
    const df = post.length
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
    const kind = termKind(term)
    const qw = (1 + Math.log(qn)) * (kind === 'unigram' ? uniW : 1)
    for (let p = 0; p < post.length; p++) {
      const { i, tf } = post[p]
      const doc = index.docs[i]
      const dl = doc.lenW || inv.avgLenW || 1
      const denom = tf + k1 * (1 - b + b * (dl / (inv.avgLenW || 1)))
      if (denom <= 0) continue
      scores[i] += qw * idf * ((tf * (k1 + 1)) / denom)
    }
  }

  // 短语加成：整串命中说明语义高度相关（如「截位直除」四字连续出现）
  if (phraseBoost !== 1 && raw.length >= 2) {
    const phrase = raw.replace(/\s+/g, '')
    for (let i = 0; i < N; i++) {
      if (scores[i] <= 0) continue
      const doc = index.docs[i]
      const hay = `${doc.title || ''}\n${doc.text || ''}`
      if (hay.indexOf(phrase) >= 0) scores[i] *= phraseBoost
    }
  }

  // 收集 + 排序（分数降序；同分按 file 升序，保证跨机器确定性）
  const picked: number[] = []
  for (let i = 0; i < N; i++) if (scores[i] > minScore) picked.push(i)
  picked.sort((a, bb) => (scores[bb] - scores[a]) || (index.docs[a].file < index.docs[bb].file ? -1 : 1))

  // 高亮用词：优先 bigram/英文词（精度高），无则退回单字
  const narrow = Array.from(new Set(tokens.filter((t) => termKind(t) !== 'unigram')))
  const hlTerms = narrow.length > 0 ? narrow : Array.from(new Set(tokens))

  const hits: SearchHit[] = []
  for (let k = 0; k < picked.length && hits.length < limit; k++) {
    const i = picked[k]
    const doc = index.docs[i]
    const score = Math.round(scores[i] * 10000) / 10000
    let snippets: Array<{ heading: string; text: string }> = []
    let highlight = ''
    if (wantSnippets) {
      snippets = pickSections(doc, hlTerms, 3)
      highlight = (snippets[0] && snippets[0].text) || pickExcerpt(doc.text || '', hlTerms)
    }
    hits.push({
      file: doc.file,
      title: doc.title,
      score,
      highlight,
      snippets,
      terms: hlTerms,
      moduleId: doc.moduleId,
      kind: doc.kind,
      weight: doc.weight,
    })
  }
  return hits
}

/** 从文档小节里挑出命中最多的小节，生成 ≤maxN 条片段（复杂度 O(S·T)） */
function pickSections(doc: Huasheng13Doc, terms: string[], maxN: number): Array<{ heading: string; text: string }> {
  const secs = doc.sections || []
  if (secs.length === 0) {
    const only = pickExcerpt(doc.text || '', terms)
    return only ? [{ heading: doc.title, text: only }] : []
  }
  const scored = secs.map((s) => {
    const hay = `${s.heading}\n${s.body}`
    let n = 0
    for (const t of terms) n += countOccurrences(hay, t)
    return { s, n }
  })
  scored.sort((a, bb) => (bb.n - a.n) || (a.s.startLine - bb.s.startLine))
  const out: Array<{ heading: string; text: string }> = []
  for (const item of scored) {
    if (out.length >= maxN) break
    if (item.n <= 0 && out.length > 0) break
    const text = pickExcerpt(item.s.body || item.s.heading, terms)
    if (!text) continue
    out.push({ heading: item.s.heading || doc.title, text })
  }
  return out
}
