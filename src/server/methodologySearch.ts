/**
 * server/methodologySearch.ts —— BM25 全文检索端点（BL-SPLIT-01 拆出）
 *
 *   GET /api/huasheng13/search     ?q=&limit= BM25 全文检索（D1 引擎）
 *
 * ── 本模块的难点不在「把查询交给 BM25」，在**检索结果该不该丢** ──
 *   中文 bigram 的固有特性是「任何汉字串都会产出 bigram」，虚词（的/如果/所以）
 *   会撞上高频 bigram 拿到 2~5 分 → 「查了个不存在的词也返回 10 条」。但**原始分数
 *   不能当判据**——实测真实短查询反而更低：「数量」top=1.68、「判断」top=2.11
 *   （真实模块名）vs「不存在的词」top=4.79（噪声）。故只做两件**互不干扰**的事：
 *     ① 尾部裁剪：score < max(ABS_FLOOR, topScore × REL_CUT) 的尾部丢弃，首条永不淘汰；
 *     ② 相关性置信度：整串命中 > 全 token 共现 > 仅部分 token，标注但不丢弃。
 *   把「这条到底像不像真命中」的判断权交给 UI/调用方，而不是在服务端硬杀结果。
 *
 * ── 缓存状态的归属 ──
 *   `normTexts` 的「去空白归一表」是**每代索引只算一次**的派生缓存，本模块用
 *   `makeNormTextCache()` 把它关在自己的闭包里（状态与读写它的代码同文件），
 *   由 methodologyApi 在索引失效时调 `reset()`——与 idxSlot 同一时刻失效。
 *   若把它做成模块级全局，换数据根后新旧语料的归一表会互相污染。
 */

import { kgNum as num, kgRound2 as round2, kgRound4 as round4 } from '../shared/kernel.js'
import { search as hs13Search, tokenize } from '../adapters/huasheng13.js'
import { normalizeFileId, docsOf, qget, clampInt } from './methodologySupport.js'
import { note } from './methodologyCounters.js'
import type { WsCounter } from './methodologyCounters.js'

/**
 * 检索参数（实测数据驱动，见下方 relevanceOf 注释）：
 *   ABS_FLOOR 绝对下限：低于此分基本是单字/虚词噪声
 *   REL_CUT   相对下限：低于 top 的 15% 视为长尾
 * 实测对 18 个真实查询（单字/双字/整句/英文缩写）**top-1 全部不变**，
 * 仅削掉明显离群的长尾（如「隔板法」10 条 → 2 条）。
 */
const SEARCH_ABS_FLOOR = 1.0
const SEARCH_REL_CUT = 0.15

/**
 * 去空白归一表缓存（每代索引只算一次）：判定「查询整串是否真的出现在某篇语料里」。
 * 键 = `builtAt | 篇数`，索引重建即失效；由实例在索引失效时 reset()。
 */
export function makeNormTextCache() {
  let cache: { key: string; map: Map<string, string> } | null = null
  return {
    /** 取本代索引的归一文本表（同代复用，换代重算） */
    get(slot: any): Map<string, string> {
      const docs = docsOf(slot && slot.idx)
      const key = `${slot && slot.idx ? slot.idx.builtAt : 0}|${docs.length}`
      if (cache && cache.key === key) return cache.map
      const map = new Map<string, string>()
      for (const d of docs) {
        const id = normalizeFileId(d.file ?? d.id)
        if (id) map.set(id, String(d.text || '').replace(/[\s\u3000]+/g, ''))
      }
      cache = { key, map }
      return map
    },
    /** 索引失效时清空（与 idxSlot / catalogCache 同一时刻失效） */
    reset(): void { cache = null },
  }
}

/** 单篇文档覆盖查询 token 的最大比例（0~1）。O(候选词 × 25 篇)，量级极小 */
function bestTokenCoverage(idx: any, q: string): number {
  try {
    const terms = Array.from(new Set(tokenize(q)))
    if (!terms.length) return 0
    let best = 0
    for (const d of docsOf(idx)) {
      const tf = d && d.tf
      if (!tf || typeof tf !== 'object') continue
      let hit = 0
      for (const t of terms) if (tf[t] > 0) hit++
      const cov = hit / terms.length
      if (cov > best) best = cov
      if (best === 1) break          // 已满分，无需继续扫
    }
    return round4(best)
  } catch {
    return 0
  }
}

/**
 * 相关性置信度三档（**提示性信号，绝不用于丢弃结果**）：
 *   high   —— 查询整串（去空白）真的出现在某篇语料里：这就是精确命中，哪怕查询词是
 *             「如果」这类虚词，文档里确实有它，返回它是对的（不该被当成假阳性）。
 *   medium —— 查询全部 token 在同一篇里共现，但整串不相邻：模糊但指向明确。
 *   low    —— 只有部分 token 命中：中文 bigram 的固有噪声（如「不存在的词」被拆成
 *             「不存/存在/在的/的词」命中）。UI 可据此提示「无精确匹配」。
 */
function relevanceOf(normTexts: (slot: any) => Map<string, string>, slot: any, q: string,
  coverage: number, topScore: number): { level: string; phraseHit: boolean } {
  let phraseHit = false
  try {
    const hay = q.replace(/[\s\u3000]+/g, '')
    if (hay && slot.idx) {
      for (const text of normTexts(slot).values()) {
        if (text.includes(hay)) { phraseHit = true; break }
      }
    }
  } catch { phraseHit = false }
  const scoreOk = topScore >= SEARCH_ABS_FLOOR
  let level = 'low'
  if (phraseHit && scoreOk) level = 'high'
  else if (coverage >= 1 && scoreOk) level = 'medium'
  return { level, phraseHit }
}

export function apiSearch(ctx: any, params: any, c: WsCounter): any {
  const { ensureIndex, FILES, normTexts } = ctx
  const q = qget(params, 'q').trim()
  const limit = clampInt(qget(params, 'limit'), 10, 1, 30)
  // 空查询不是「未命中」，不进搜索命中率分母（仍记链路事件，白盒能看到空查行为）
  if (!q) {
    c.searches.empty++
    note(c, 'search', '(空查询：未检索任何语料)', 0)
    return { query: '', took: 0, limit, total: 0, results: [] }
  }
  const slot = ensureIndex()
  if (slot.degraded && !slot.idx) {
    c.searches.total++
    c.searches.miss++
    note(c, 'search', `${q} (语料缺失，降级)`, 0)
    return { query: q, took: 0, limit, total: 0, results: [], degraded: true, error: slot.error }
  }
  const t0 = process.hrtime.bigint()
  let results: any[] = []
  let err = ''
  try {
    // 先取比 limit 更多的候选（尾部裁剪后仍能填满 limit）
    const r = hs13Search(slot.idx, q, { limit: Math.min(limit * 3, 100) })
    results = Array.isArray(r) ? r : []
  } catch (e: any) {
    err = e && e.message ? e.message : String(e)
  }
  const took = round2(Number(process.hrtime.bigint() - t0) / 1e6)

  // 尾部裁剪：保住首条，只削相对离群的长尾（真实查询 top-1 恒定不受影响）
  const rawCount = results.length
  if (results.length > 1) {
    const top = num(results[0].score)
    const floor = Math.max(SEARCH_ABS_FLOOR, top * SEARCH_REL_CUT)
    results = results.filter((r, i) => i === 0 || num(r.score) >= floor)
  }
  const coverage = slot.idx ? bestTokenCoverage(slot.idx, q) : 0
  const topScore = results.length ? num(results[0].score) : 0
  // 相关性置信度：整串命中 > 全 token 共现 > 仅部分 token（详见 relevanceOf 注释）
  const rel = slot.idx
    ? relevanceOf(normTexts, slot, q, coverage, topScore)
    : { level: 'low', phraseHit: false }
  results = results.slice(0, limit)

  c.searches.total++
  if (results.length) c.searches.hit++
  else c.searches.miss++
  note(c, 'search', `${q} → ${results.length}/${rawCount} 条 (${rel.level})`, took)

  const out: any = {
    query: q,
    took,
    limit,
    total: results.length,
    // 白盒：裁剪前候选数 + 相关性置信度（UI 可据此提示「未找到精确匹配」）
    rawTotal: rawCount,
    filtered: rawCount - results.length,
    confidence: rel.level,
    coverage,
    // 查询整串是否真的落在某篇语料里（high 的充分条件，也是「不是假阳性」的直接证据）
    phraseHit: rel.phraseHit,
    results: results.map(r => ({
      file: r.file,
      title: r.title,
      score: round4(r.score),
      highlight: String(r.highlight || ''),
      snippets: Array.isArray(r.snippets) ? r.snippets : [],
      terms: Array.isArray(r.terms) ? r.terms : [],
      moduleId: r.moduleId || (FILES.get(normalizeFileId(r.file)) || ({} as any)).moduleId || '',
      kind: r.kind || '',
      weight: round2(num(r.weight) || 1),
    })),
  }
  if (err) {
    out.error = `检索失败：${err}`
    out.degraded = true
  } else if (slot.degraded) {
    out.degraded = true
    out.error = slot.error
  } else if (!results.length) {
    out.note = '未找到匹配语料（中文 bigram 检索对纯虚词/生造词召回不稳定，建议改用具体考点术语）'
  } else if (rel.level === 'low') {
    out.note = '仅有部分查询词命中：中文 bigram 会把生造词拆成常见双字，结果可能不相关'
  }
  return out
}
