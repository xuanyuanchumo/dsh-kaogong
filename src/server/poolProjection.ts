/**
 * server/poolProjection.ts —— 统一池的**纯投影函数族**（BL-SPLIT-03 拆分 · AUDIT-03）
 *
 * ── 为什么从这里拆 ──
 *   poolApi.ts 到 576 有效行（raw 946，> 550 预警线）。按职责看它其实是三类东西挤在一起：
 *     ① 对外 HTTP 路由分发（handlePoolApi）与域工厂 makePoolApi；
 *     ② 供数给练习链路的抽题器（sampleQuestions —— 已拆到 poolSample.ts）；
 *     ③ **零闭包依赖的纯投影**（本文件）：池行 → 练习卡形状、detail 形状 → 旧形状、出处链归一。
 *   ③ 不读闭包、不碰状态、可独立单测，是最低风险的切点；拆出后 poolApi.ts 脱离预警区，
 *   且这些映射可在不改 HTTP 的情况下单测。
 *
 * ── 纪律 ──
 *   · 对外形状**零改动**：本文件函数逐字搬自 poolApi.ts，字段/顺序/文案完全一致。
 *   · poolApi.ts 保留同名再导出（import 回本文件），消费方（historyApi 的 poolRowToQuestion
 *     等）路径不变。
 *   · 导出面守卫：tests/smoke/question-render-fields.test.mjs 等读 poolApi 职责族
 *     （tests/_harness/src-scan.mjs），凡锚定本文件函数的断言应读族而不是单文件。
 */
import { effectiveAnswerSql, effectiveOptionsSql } from '../adapters/poolManualReview.js'

/** 单题查询：覆盖值已是 SELECT 列（与官方原文并存）；无覆盖时保持原样。 */
export function effectiveAnswerFields(d: any): any {
  if (!d) return d
  const hasDecision = d.authority === 'manual' || d.answerAuthority === 'manual'
  return {
    answer: hasDecision ? String(d.answer ?? '').trim() : d.answer,
    answerAuthority: hasDecision ? 'manual' : 'official',
    decidedAt: hasDecision ? String(d.decidedAt ?? '') || null : null,
  }
}

/**
 * 出处链归一（cycle-64 · 用户要求「来源要细到具体外源题库」）。
 *
 * 池的 `question_source` 是「一题 × N 处出处」的明细表：同一外源库可能在多套卷里
 * 出现（实测某 gwy-zhenti 题有 8 处出处、某言语题达 16 处）。直接逐条透出会让
 * 来源徽章刷屏，且前端只关心「**来自哪几个外源题库**」。
 *
 * 归一规则：**按 `sourceId` 合并**，`papers[]` 保留该源的全部卷出处（供悬停看明细），
 * `paper/region/year/seq` 取首条（兼容旧消费面只读标量字段的形状）。
 */
export function mergeSources(rows: any): any[] {
  const out: any[] = []
  const idx = new Map<string, number>()
  for (const x of (Array.isArray(rows) ? rows : [])) {
    const id = String((x && (x.source_id || x.source)) || '').trim()
    if (!id) continue
    const paper = String(x.paper || '')
    const at = idx.get(id)
    if (at === undefined) {
      idx.set(id, out.length)
      out.push({
        sourceId: id,
        paper, region: String(x.region || ''), year: String(x.year || ''), seq: Number(x.seq || 0),
        papers: paper ? [paper] : [],
        count: 1,
      })
    } else {
      const o = out[at]
      o.count += 1
      if (paper && !o.papers.includes(paper)) o.papers.push(paper)
    }
  }
  return out
}

/**
 * 池题（detail 形状）→ 练习链路题目对象（**唯一出站映射**）。
 *
 * ── cycle-64 架构收敛（用户指出：两个入口应共用同一数据层与同一形状）──
 * 此前同一条出站形状有**三份手写实现**：
 *   ① sampleQuestions 主路径（本函数前身）
 *   ② 带图补足路径（逐字段抄一遍）
 *   ③ srs.ts 错题回炉路径（自己构造 `number: 0`，连 sources 都没有）
 * → 三份必然漂移：cycle-62 修题号只改了 ①②、cycle-64 修来源又只改了 ①②，
 * 错题回炉卡片因此长期缺题号/缺出处链（用户感知「随机刷题单题渲染有问题」）。
 * 正解 = **本函数是唯一映射**，所有「取到池题 → 发给前端」的路径都调它；
 * 差异只允许存在于「选哪些题」（取题算法），不允许存在于「题目长什么样」。
 *
 * 归一铁律：可空字段不臆造（缺失即空串，不填占位）；`source` 必须是真实外源库 id。
 */
export function questionToLegacyRow(d: any): any {
  const s0 = (d.sources && d.sources[0]) || {}
  const seq = Number(s0.seq || 0) || Number(d.seq || 0) || 0
  return {
    // 旧形状兼容字段（/api/check 与 question-kit 消费面）
    id: d.canonicalId,
    /**
     * 卷内题号（cycle-62 修复：用户报「题号显示 ?」）：`no` 与 `number` 双写同取卷内序号。
     * seq=0 或缺出处时回落 0（question-kit 对 0/空按「无编号」处理，不臆造）。
     */
    no: seq,
    number: seq,
    type: d.qtype || d.category || '',
    module: d.module,
    kadian: d.kadian || '',
    exam: s0.paper || '',
    region: d.region || '',
    year: d.year || '',
    /**
     * ⚠️ cycle-64 来源字段修复（用户报「来源要细到具体外源题库」）：
     * 原实现读 `d.sources[0].source`，而 `poolQuestionDetail` 的出处行用 **`source_id`**
     * ——读错字段 → 恒落 `'pool'` 兜底 → 徽章只说「统一题库」，看不出真实外源库。
     */
    source: (s0 && (s0.source_id || s0.source)) || d.source_id || '',
    /** 出处链：按 sourceId 去重合并（一题可能在多套卷/多源出现，逐条列会刷屏） */
    sources: mergeSources(d.sources),
    sourceCount: (d.sources || []).length,
    paperFile: d.paper || '',
    qid: d.qid || '',
    stem: d.stem || '',
    options: d.options || {},
    // 人工作出的主观文字结论保留大小写；选项结论已在写侧完成保守归一。
    correctAnswer: d.answerAuthority === 'manual' ? String(d.answer || '').trim() : String(d.answer || '').trim().toUpperCase(),
    analysis: d.analysis || '',
    dims: d.dims,
    groupMaterial: d.groupMaterial || '',
    groupMaterialNo: d.groupMaterialNo || 0,
    materialRef: d.materialRef || '',
    // 池富字段保留：canonicalId 供 study_event 双写
    canonicalId: d.canonicalId,
  }
}

/**
 * 池行 → 练习链路的题目对象（形状与目录解析路径同形）。
 * 归一铁律：可空字段不臆造（缺失即空串，不填 0/占位）。
 *
 * ⚠️ `source` 字段：必须回填**真实上游源名**（`xingcezhenti` / `gk-tuxing` …），
 * 不可用 'pool' 之类的中性地名——客户端 `KG_SOURCE_META` 按源名渲染出处徽章
 * （错题本/练习卡的「来源」标签），填错会让用户看到「未知来源」，
 * 且 smoke SMOKE-HIST-12 会假红。存储层是**聚合层**，不是新的数据来源。
 */
export function poolRowToQuestion(r: any): any {
  if (!r) return null
  // cycle-38 阶段 2：五维标注注入 dims（形状对齐客户端 QwAnswerDims 契约——
  // study-view 的 QwQuestionCard 已消费 q.dims，零客户端改动即贯通）
  const dims: any = {}
  const reasoning = String(r.reasoning || '').trim()
  const fastest = String(r.fastest || '').trim()
  const pitfalls = String(r.pitfalls || '').trim()
  const mother = String(r.mother || '').trim()
  const kadian = String(r.kadian || '').trim()
  const doubt = String(r.doubt || '').trim()
  if (reasoning) dims.reasoning = reasoning
  if (fastest) dims.fastest = fastest
  if (pitfalls) dims.pitfalls = pitfalls
  if (mother) dims.mother = mother
  if (kadian) dims.kadian = kadian
  if (doubt) dims.doubt = doubt
  let options: any = {}
  const rawOpt = String(r.effective_options ?? r.options ?? '').trim()
  if (rawOpt) {
    try {
      const parsed = JSON.parse(rawOpt)
      if (Array.isArray(parsed)) {
        // naoku 形态：[{key,label,html,is_answer}] → {A:'文本', ...}
        for (const o of parsed) {
          const k = String((o && o.key) || '').trim()
          if (!k) continue
          const txt = String((o && o.html) || (o && o.label) || '').trim()
          options[k] = txt
        }
      } else if (parsed && typeof parsed === 'object') {
        options = parsed
      }
    } catch { options = { raw: rawOpt } }
  }
  const answer = String(r.effective_answer ?? r.answer ?? '').trim()
  // 源名回填：池内 source_id 是上游仓库名（naoku/xingcezhenti/gk-tuxing…）
  const srcId = String(r.source_id || '').trim()
  const source = srcId && srcId !== 'pool' ? srcId : 'xingcezhenti'
  /**
   * 卷内题号（cycle-62 修复：用户报「题号显示 ?」）——**这是 /api/questions 的主投影路径**
   * （sampleQuestions → toLegacyShape），原实现硬编码 `number: 0` 且不发 `no`，
   * 而 `QwNumberBadge` 读 `q.no` / `QwQuestionCard` 读 `q.no` → 练习/专题链路的题号整段失效。
   *
   * 数据来源优先级：
   *   ① `r.seq`：question 表卷内序号（摄入时由源写入，76,240 题有值）
   *   ② 无则 0 —— 前端对 0/空显示 `?`（**不臆造编号**，宁缺毋滥）
   * `no` 与 `number` 同值双写：`no` 是真题卷/模考的既有字段名，`number` 是池原生名。
   */
  const seqNo = Number(r.seq || 0) || 0
  return {
    id: String(r.canonical_id || ''),
    no: seqNo,
    number: seqNo,
    type: String(r.qtype || ''),
    module: String(r.module || ''),
    exam: '',
    region: String(r.region || ''),
    year: String(r.year || ''),
    source,
    paperFile: String(r.paper || ''),
    qid: String(r.qid || ''),
    stem: String(r.stem || ''),
    options,
    correctAnswer: answer,
    analysis: String(r.analysis || ''),
    dims: Object.keys(dims).length ? dims : undefined,
    groupMaterial: String(r.group_material || ''),
    groupMaterialNo: Number(r.group_material_no || 0),
    materialRef: String(r.material_ref || ''),
    canonicalId: String(r.canonical_id || ''),
  }
}

/**
 * 单题聚合视图（一份题干 + N 处出处 + 关系邻居）。
 * 跨源聚合的呈现核心——DoD §11.2：同一道题多源出现 → 1 条结果 + N 处出处。
 */
export function poolQuestionDetail(db: any, canonicalId: string): any {
  try {
    const q = db.prepare(
      `SELECT canonical_id, qid, fp, source_id, local_key, module, category, kadian, qtype, ask_model,
        stem, options, answer, ${effectiveAnswerSql('question')} AS effective_answer, ${effectiveOptionsSql('question')} AS effective_options, analysis, reasoning, fastest, pitfalls, mother, doubt, related,
        group_material, group_material_no, material_ref, images, has_image, freq, paper, region, year, seq
       FROM question WHERE canonical_id = ?`,
    ).get(canonicalId)
    if (!q) return null
    const sources = db.prepare(
      'SELECT source_id, local_key, paper, region, year, seq FROM question_source WHERE canonical_id = ? ORDER BY source_id, paper',
    ).all(canonicalId)
    const decision = db.prepare("SELECT decided_at FROM manual_review WHERE canonical_id=? AND authority='local' AND status='confirmed'").get(canonicalId) as any
    const relations = db.prepare(
      'SELECT rel_type, src_kind, src_id, dst_kind, dst_id, weight FROM relation WHERE src_id = ? OR dst_id = ? LIMIT 60',
    ).all(canonicalId, canonicalId)
    let images: any[] = []
    try { images = JSON.parse(String(q.images || '[]')) } catch { images = [] }
    let options: any = {}
    try { options = JSON.parse(String(q.effective_options || '{}')) } catch { options = { raw: String(q.effective_options || '') } }
    const effective = effectiveAnswerFields({
      answer: q.effective_answer == null ? q.answer : q.effective_answer,
      answerAuthority: decision ? 'manual' : 'official', decidedAt: decision ? decision.decided_at : null,
    })
    return {
      canonicalId: q.canonical_id, qid: q.qid, fp: q.fp,
      module: q.module, category: q.category, kadian: q.kadian, qtype: q.qtype,
      stem: q.stem, options, answer: effective.answer, officialAnswer: q.answer, answerAuthority: effective.answerAuthority, decidedAt: effective.decidedAt, analysis: q.analysis,
      /**
       * 五维标注（cycle-62 修复）：原 dims 缺 `analysis` 槽位 —— 消费方
       * `QwAnswerDims` 先读 `d.analysis`，缺了才回落到平铺 `q.analysis`。
       * 语义上空槽 + 回落能出内容，但**五维面板的「解析」卡片样式与其它五维不一致**
       * （回落分支用的是裸「📖 解析」块，不是 DimBlock 色板）。补齐后六维同构。
       */
      dims: { analysis: q.analysis, reasoning: q.reasoning, fastest: q.fastest, pitfalls: q.pitfalls, mother: q.mother, doubt: q.doubt, askModel: q.ask_model },
      related: q.related, groupMaterial: q.group_material, groupMaterialNo: q.group_material_no,
      materialRef: q.material_ref, images, hasImage: Number(q.has_image || 0),
      freq: q.freq, paper: q.paper, region: q.region, year: q.year,
      /** 卷内序号（question.seq；出处侧 seq 更权威，见出站映射的 no/number） */
      seq: Number(q.seq || 0),
      sources, sourceCount: sources.length,
      relations,
    }
  } catch {
    return null
  }
}
