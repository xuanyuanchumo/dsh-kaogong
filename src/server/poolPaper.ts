/**
 * server/poolPaper.ts — 真题卷统一读层（cycle-60 R8 换源）
 *
 * ── 定位 ──
 *   `/api/papers|paper|topics|essay/*|paper/exam/*` 长期直读 gwy-zhenti md（buildPaperIndex/
 *   loadPaper）。cycle-60 R6/R7 已把 1683 卷的卷级元数据、材料、题卷级字段入池
 *   （paper / paper_material / question 新列）。本层从池重建同形对象，供 paperApi 在
 *   新鲜度门通过时切源；旧库仍回落 md（避免未 rebuild 的库读到空数据）。
 *
 * ── 口径纪律 ──
 *   · shape 与 listPapers/loadPaper **逐字段对齐**（paperApi 与客户端零改动）；
 *   · 卷级标量以 paper 表为准（索引口径，含 province/relPath），nature 已合并入库；
 *   · questionCount 用 parsed_question_count（详情口径），question_count 供 facet；
 *   · 申论答案在 reference（correctAnswer 恒 null），消费方双源兜底（CLAUDE C30）。
 */
import { poolDb } from '../adapters/poolDb.js'
import { errFields } from '../shared/errors.js'
// LIKE 通配符转义唯一事实源（未转义时用户输入 `%` 会匹配全部真题卷）
import { kgLikeContains } from '../shared/kernel.js'
import { effectiveAnswerSql, effectiveOptionsSql } from '../adapters/poolManualReview.js'

/**
 * cycle-60 R9：方法论参考从 knowledge 表读（替代 getMethodRef 的 md 直读）。
 * 摄入时 skill 文档以 kn_id='skill:<filename>' 入 knowledge（body 上限 64KB，比 20KB 文件读更全）。
 * @param fileName METHOD_MAP 解析出的文件名（如 xingce.md）
 */
export function poolGetMethodRef(topic: string, fileName: string): any {
  const db = poolDb()
  if (!db || !fileName) return null
  try {
    const knId = 'skill:' + String(fileName).replace(/\.md$/, '')
    const row = db.prepare('SELECT body, title, path FROM knowledge WHERE kn_id = ?').get(knId) as any
    if (!row) return null
    return { topic, file: fileName, content: String(row.body || ''), title: row.title || '', path: row.path || '', sourceTier: 'pool' }
  } catch { return null }
}

/** 卷列表（与 listPapers 同 shape：{papers,total,...}） */
export function poolListPapers(filters: any = {}): any {
  const db = poolDb()
  if (!db) return { papers: [], total: 0, subjects: [], provinces: [] }
  const where: string[] = []
  const args: any[] = []
  if (filters.subject) { where.push('subject = ?'); args.push(filters.subject) }
  if (filters.exam) { where.push('exam = ?'); args.push(filters.exam) }
  if (filters.year) { where.push('year = ?'); args.push(Number(filters.year)) }
  if (filters.province) { where.push('province = ?'); args.push(filters.province) }
  /**
   * 真题卷关键词搜索：模式串转义通配符（`kgLikeContains` 唯一事实源）。
   * 未转义时用户输入 `%` 会命中**全部卷**（「搜索」退化成「列出全部」），
   * 这是真题卷库的真实入口，失真直接表现为「搜什么都一样」。
   * SQL 侧 `ESCAPE '\'` 与转义函数成对，缺一即失效。
   */
  if (filters.q) {
    const qPat = kgLikeContains(filters.q)
    where.push("(paper_id LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')")
    args.push(qPat, qPat)
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
  let papers: any[] = []
  /**
   * 截断口径（cycle-35 R30 · 教训㊼ 复发）：`LIMIT 2000` 曾让 `total` 直接等于**返回条数**，
   * 于是「卷数 > 2000」时 total 与真实总数脱钩，且没有任何 `truncated` 信号——
   * UI 把服务端返回的 total 当「共多少套」渲染（真题卷库（N 套）），N 会永远停在 2000。
   * 修法：`total` 由独立的 `COUNT(*)` 派生（真实总数），返回集单独截断并显式透出
   * `truncated`（= 总数 > 返回数）与 `limit`（当前上限，供 UI 解释为什么只看到这么多）。
   * 纪律：分页/截断的「共多少」只能有一个事实源，客户端不得二次裁剪后再自报数字。
   */
  const LIST_LIMIT = 2000
  let total = 0
  try {
    // ⚠️ 必须传 ...args：漏传时带筛选的 COUNT 会因绑定参数个数不符抛错，
    // 被 catch 吞成 total=0，而返回集仍是 739 条 → total<truncated 自相矛盾（R30 守卫实测抓到）。
    const c = db.prepare(`SELECT COUNT(*) c FROM paper ${w}`).get(...args) as any
    total = c && c.c != null ? Number(c.c) : 0
  } catch { total = 0 }
  try {
    papers = db.prepare(`SELECT paper_id id, exam, region, province, year, subject, paper_type paperType,
      question_count questionCount, parsed_question_count parsedQuestionCount, image_count imageCount,
      verified, source, nature, rel_path relPath
      FROM paper ${w} ORDER BY year DESC, paper_id LIMIT ${LIST_LIMIT}`).all(...args) as any[]
  } catch { papers = [] }
  // facet 从 paper 表派生（与 aggregateIndex 同口径，码点排序确定性）
  const bySubject = new Map<string, any>()
  const byProvince = new Map<string, any>()
  for (const p of papers) {
    const s = bySubject.get(p.subject) || { subject: p.subject, count: 0, questionTotal: 0, years: new Set<number>(), exams: new Set<string>() }
    s.count++; s.questionTotal += p.questionCount || 0
    if (p.year) s.years.add(Number(p.year)); if (p.exam) s.exams.add(p.exam)
    bySubject.set(p.subject, s)
    const pv = p.province || '未知'
    const pr = byProvince.get(pv) || { name: pv, total: 0, ys: [] as number[], subjCnt: {} as any }
    pr.total++; if (p.year) pr.ys.push(Number(p.year))
    pr.subjCnt[p.subject] = (pr.subjCnt[p.subject] || 0) + 1
    byProvince.set(pv, pr)
  }
  const subjects = [...bySubject.values()].map(s => ({
    subject: s.subject, count: s.count, questionTotal: s.questionTotal,
    years: [...s.years].sort((a, b) => b - a), exams: [...s.exams],
  })).sort((a, b) => b.count - a.count)
  const provinces = [...byProvince.values()].map(pr => ({
    name: pr.name, total: pr.total,
    minYear: pr.ys.length ? Math.min(...pr.ys) : null,
    maxYear: pr.ys.length ? Math.max(...pr.ys) : null,
    subjects: pr.subjCnt,
  })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  // verified 转布尔（loadPaper/listPapers 口径）；sourceTier 让白盒一眼看出数据来自池
  const out = papers.map(p => ({ ...p, verified: !!p.verified, sourceTier: 'pool' }))
  // 截断三件套：total=真实总数（COUNT 派生，非返回数）、returned=本次返回数、truncated=是否被截断。
  // facets（subjects/provinces）从**返回集**派生——它们本就用于「在当前筛选下继续收窄」，
  // 与返回集同域才有意义；真实总量由 total 单独承担，两者不同源是有意设计，注释即契约。
  return {
    papers: out,
    total,
    returned: out.length,
    truncated: total > out.length,
    limit: LIST_LIMIT,
    subjects, provinces, sourceTier: 'pool',
  }
}

/** 单卷详情（与 loadPaper 同 shape：{id,exam,region,year,subject,...,materials,questions}） */
export function poolLoadPaper(paperId: string): any {
  const db = poolDb()
  if (!db) return { error: '统一池未就绪', ...errFields('POOL_NOT_READY', '到「统一题库」重建') }
  let meta: any
  try {
    meta = db.prepare(`SELECT paper_id id, exam, region, province, year, subject, paper_type paperType,
      question_count questionCount, parsed_question_count parsedQuestionCount, image_count imageCount,
      verified, source, nature, rel_path relPath
      FROM paper WHERE paper_id = ?`).get(paperId)
  } catch { meta = null }
  if (!meta) return { error: `试卷不存在: ${paperId}` }
  let materials: any[] = []
  try {
    materials = db.prepare(`SELECT no, title, body text FROM paper_material WHERE paper_id=? AND kind='s' ORDER BY no`).all(paperId) as any[]
  } catch { materials = [] }
  let rows: any[] = []
  try {
    /**
     * cycle-75 BL-MOD-03：**必须取 module 与 canonical_id**。
     *
     * 缺陷（kernel-math 审计实测 2026-12-22）：本 SELECT 漏了这两列，而下游
     * `paperApi.ts` 的模考入本写 `module: q.module || q.type` —— q.module 恒 undefined
     * → **回落到题型值**（`综合` / `新思想` / `数学运算` / `片段阅读`…）。
     * 实测后果：真实用户错题本 188 行里只有 47 行 module 是合法模块名（六模块∪未分类∪申论），
     * 141 行（75%）是题型值 → 「错题本按模块筛选」命中率仅 25%，回炉按模块取不到题。
     *
     * 这是「两条链路口径分裂」的典型：抽题链（poolApi.sampleQuestions）带 module，
     * 模考链（本函数）不带 → 同一道题两条路写进错题本的 module 不同。
     * 修法 = 补齐列，让两条链路走**同一字段**（下一行的 fallback 链见 paperApi）。
     */
  rows = db.prepare(`SELECT q_no no, stem, options, ${effectiveOptionsSql('question')} effective_options, answer correct_answer, ${effectiveAnswerSql('question')} effective_answer, analysis, score,
      requirement, reference, related_materials relatedMaterials, group_material groupMaterial,
      material_mid, qtype, module, canonical_id
      FROM question WHERE paper_id=? ORDER BY q_no`).all(paperId) as any[]
  } catch { rows = [] }
  const questions = rows.map(r => {
    let options: any = {}
    try { if (typeof r.effective_options === 'string' && r.effective_options) options = JSON.parse(r.effective_options) } catch { options = {} }
    return {
      no: Number(r.no || 0), stem: String(r.stem || ''), type: String(r.qtype || ''), options,
      correctAnswer: String(r.effective_answer == null ? (r.correct_answer || '') : r.effective_answer),
      score: r.score == null ? null : Number(r.score),
      requirement: String(r.requirement || ''), relatedMaterials: String(r.relatedMaterials || ''),
      reference: String(r.reference || ''), analysis: String(r.analysis || ''),
      groupMaterial: String(r.groupMaterial || ''),
      groupMaterialNo: r.material_mid ? Number(String(r.material_mid).split(':').pop()) || 0 : 0,
      /**
       * cycle-75 BL-MOD-03：透出真实模块名与 canonical_id（见上方 SELECT 注释）。
       * `module` 可为空（旧库未回填完）——留空由下游归一，**绝不**在此填题型值冒充模块。
       */
      module: String(r.module || ''),
      canonicalId: String(r.canonical_id || ''),
    }
  })
  return {
    id: paperId, exam: String(meta.exam || ''), region: String(meta.region || ''),
    year: meta.year == null ? null : Number(meta.year), subject: String(meta.subject || ''),
    paperType: String(meta.paperType || ''), nature: String(meta.nature || ''), source: String(meta.source || ''),
    verified: !!meta.verified, questionCount: questions.length || Number(meta.questionCount || 0),
    imageCount: Number(meta.imageCount || 0), materials, questions,
    sourceTier: 'pool',
  }
}
