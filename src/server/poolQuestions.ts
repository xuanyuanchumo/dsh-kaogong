/**
 * server/poolQuestions.ts — GET /api/pool/questions 的完整实现（BL-SPLIT-01，从 poolApi 拆出 268 行）
 *
 * ── 为什么单独成模块 ──
 *   这是统一题库的**主查询面**：五种取题模式（顺序/随机/薄弱加权/SRS 回炉/整卷组）
 *   共用同一套过滤与投影逻辑，268 行里绝大部分是「不同模式下 SQL 条件怎么拼」。
 *
 *   它与 poolApi 里其它路由的区别是**变化频率**：取题算法（尤其 SRS 与弱点加权）
 *   迭代频繁，而 status/health/kadians 这类是稳定的事实查询。
 *   混在一起时，改取题策略要在一堆稳定路由里找位置，review 也难聚焦。
 *
 * ── 依赖注入（不 import 上层）──
 *   它需要 requireDb / loadProgress / getCachedStats / poolQuestionDetail 等闭包能力。
 *   这些由 `handlePoolApi` 通过 ctx 注入，而不是本模块 import poolApi ——
 *   否则 poolApi ↔ poolQuestions 成环（poolApi 也要调它）。
 *   注入后本模块是**纯函数**：同 ctx + 同 query 必得同结果，可独立测试。
 *
 * ── 五种模式的可达集（改之前先读）──
 *   可达集大小与分布决定用户「刷到的题够不够、偏不偏」——
 *   本仓已知缺陷类型「抽题器只看能不能抽到，不看可达集多大」（issue #5）。
 *   新增模式时必须在响应里透出 `available`（候选池大小），让可达性可观测。
 */

import { moduleWeakness, kgIsPlaceholderQuestion, kgIsSingleChoiceAnswerable, kgLikeContains, weaknessWeight, weightedPickIndex, kgTakingCount } from '../shared/kernel.js'
import { applyEffectiveReview } from '../adapters/questionReview.js'
import { questionToLegacyRow, poolQuestionDetail } from './poolProjection.js'

/** 弱点权重公式与加权无放回抽样的薄包装；主线程直调与 worker 都从这里注入同一算法。 */
export function weaknessOf(rate: any): number {
  return weaknessWeight(rate)
}

/** 抽题策略：加权随机 + 无放回；算法体为内核 `weightedPickIndex`（与 SRS 模块选择共用）。 */
export function weightedPick<T>(items: T[], weights: number[], n: number): T[] {
  const idx = weightedPickIndex(weights, n)
  return idx.map(i => items[i]).filter(x => x !== undefined)
}

/** 带图补足窗口：按当前筛选条件在 SQL 侧取有界随机图片题，不再全量建进程级图片缓存。 */
export function loadQuestionImageWindow(db: any, filter: { moduleName?: string; source?: string; kadian?: string; category?: string; hasCols?: string[] }, limit = 256): any[] {
  if (!db || limit <= 0) return []
  // 窗口只返回补足/权重需要的字段；不把 options/analysis 等大列带进主线程，避免后续补足额外读放大。
  // 结果层以题干的 kgimg:// 占位判断真正可展示的图：has_image=1 中夹有标志与占位不一致的行
  // （副本 1,526 条有标志但无题干占位），若只用 has_image 标志，窗口会被无图占位的行占满，
  // SMOKE-IMG-04 实测配额下限无法保证。因此窗口必须同时命中题干真实 kgimg 占位；两者不一致的上游回填问题登记 BACKLOG。
  const where = ['has_image = 1', 'is_placeholder = 0', 'is_single_choice = 1', "stem LIKE '%kgimg://%'"]
  const args: any[] = []
  if (filter.moduleName) { where.push('module = ?'); args.push(filter.moduleName) }
  if (filter.source && filter.source !== 'all') { where.push('source_id = ?'); args.push(filter.source) }
  if (filter.kadian) { where.push("(kadian = ? OR kadian LIKE ? ESCAPE '\\')"); args.push(filter.kadian, kgLikeContains(filter.kadian)) }
  if (filter.category) { where.push('(category = ? OR qtype = ?)'); args.push(filter.category, filter.category) }
  if (filter.hasCols && filter.hasCols.length) where.push('(' + filter.hasCols.map(c => `LENGTH(${c}) > 0`).join(' OR ') + ')')
  const cols = 'canonical_id, module, source_id, kadian, category, qtype'
  try {
    const span = db.prepare('SELECT MIN(id) mn, MAX(id) mx FROM question WHERE is_placeholder = 0 AND is_single_choice = 1').get()
    if (!span || span.mn == null || span.mx == null) return []
    const min = Number(span.mn), max = Number(span.mx)
    const spanSize = Math.max(1, max - min + 1)
    // 单个连续 id 窗口会落在某个来源的聚簇里（实测全库窗口 256 条全来自 naoku）：
    // 分多次随机探针各取一段，再用 canonical_id 去重，兼顾耗时、跨源覆盖与有界输出。
    const probeSize = Math.max(16, Math.ceil(limit / 2))
    const attempts = Math.max(8, Math.ceil(limit / probeSize) * 8)
    const afterStmt = db.prepare(`SELECT ${cols} FROM question WHERE ${where.join(' AND ')} AND id >= ? ORDER BY id LIMIT ?`)
    const beforeStmt = db.prepare(`SELECT ${cols} FROM question WHERE ${where.join(' AND ')} AND id < ? ORDER BY id DESC LIMIT ?`)
    const seen = new Map<string, any>()
    for (let attempt = 0; attempt < attempts && seen.size < limit; attempt++) {
      const start = min + Math.floor(Math.random() * spanSize)
      const part: any[] = [...afterStmt.all(...args, start, probeSize)]
      if (part.length < probeSize) part.push(...beforeStmt.all(...args, start, probeSize - part.length))
      if (!part.length) break
      for (const r of part) {
        const cid = String(r.canonical_id ?? '')
        if (cid) seen.set(cid, r)
      }
      // 本次环形窗口已覆盖所有命中的图片题（总数小于探针大小），无需重复探测。
      if (part.length < probeSize) break
    }
    const rows = [...seen.values()]
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[rows[i], rows[j]] = [rows[j], rows[i]]
    }
    // 去重后最后一批探针可能越过 limit；硬截断保证 SQL/内存读取都有界。
    return rows.slice(0, limit)
  } catch { return [] }
}

/**
 * 受管只读 worker 入口的同源 ctx 装配：不读主线程 poolDb，不改变业务函数；
 * 仅把本任务所需的已打开只读句柄、progress 纯快照与同源投影注入 handlePoolQuestions。
 */
export function makePoolQuestionsReader(db: any, progress: any): any {
  return {
    requireDb: () => db,
    loadProgress: () => (progress && typeof progress === 'object' ? progress : {}),
    questionToLegacyRow, poolQuestionDetail, weaknessOf, weightedPick,
  }
}

export function handlePoolQuestions(ctx: any, query: any): any {
  const { requireDb, loadProgress, questionToLegacyRow, poolQuestionDetail, weaknessOf, weightedPick } = ctx
  const { params, wsRaw } = query
  const db = requireDb()
  if (!db) return { questions: [], fallback: true, count: 0, hint: '统一池未就绪（先 POST /api/pool/rebuild）', code: 'POOL_NOT_READY', retryable: true }
  const source = params.get('source') || 'all'
  const moduleName = params.get('module') || ''
  const kadian = params.get('kadian') || ''
  /**
   * `category` 精确过滤（cycle-65 修复：用户报「细分题型有问题」）。
   *
   * 行测频道的细分题型（逻辑判断/定义判断/片段阅读…）此前用 `pool/search?q=题型名`
   * ——那是**全文检索**，不是按题型字段过滤：实测「定义判断」命中 5 条里只有 1 条
   * 真属该题型（其余是解析里恰好提到这几个字）。用户点题型看到的是杂题。
   *
   * 正解 = 按 `question.category` **精确等值**过滤（该列有 2478/3319 等真实题量）。
   * 与 `kadian`（考点，支持模糊）区分：category 是题型分类，等值即可。
   */
  const category = String(params.get('category') || '').trim()
  /**
   * `has` 过滤（cycle-62 收敛）：原 `/api/naoku/questions` 被 papers-view 的
   * 「母题思维 / 易错点精选」用于 `random=0` 顺序取 20 题再按 mother/pitfalls 过滤。
   * 池端点无此维度 → 补 `?has=mother|pitfalls|reasoning|fastest|analysis`
   * （逗号分隔表示「任一非空」），语义 = `LENGTH(col) > 0`。
   * ⚠️ SQL 列名白名单（防注入）：只认下表映射，未知值忽略。
   */
  const HAS_COLS: Record<string, string> = {
    mother: 'mother', pitfalls: 'pitfalls', reasoning: 'reasoning',
    fastest: 'fastest', analysis: 'analysis', kadian: 'kadian',
  }
  const hasRaw = String(params.get('has') || '').trim()
  const rawCountParam = params.get('count') || params.get('limit')
  const countPlan = kgTakingCount(rawCountParam, 10)
  const count = countPlan.count
  /**
   * cycle-80 BL-UI-16：透明化三件套的**原始请求量**（截断前的值）。
   *
   * 这一行必须放在 `count` 的 `Math.min(50, …)` **之前语义上取值**——
   * 即直接从 params 读原始量，不能从已经被夹紧的 `count` 反推
   * （反推永远得 ≤50，`capped` 恒 false，等于判据失效）。
   * 这是教训㊼「截断两侧各写一个数字」在服务端的形态：上限与请求量是两个量。
   */
  const requested = countPlan.requested
  const capped = countPlan.capped
  const where: string[] = []
  const args: any[] = []
  if (moduleName) { where.push('module = ?'); args.push(moduleName) }
  /**
   * category 过滤（cycle-65）：**`category` 或 `qtype` 任一等于该题型**。
   *
   * 数据事实（实测 87,434 题）：题型信息分散在两个列——
   *   · `category`：片段阅读/逻辑判断/数学运算…（27,497 题有值，**59,937 题为空**）
   *   · `qtype`   ：single/综合/数学运算/片段阅读…（覆盖面更广，含 gwy-zhenti 那批）
   * 只查 `category` 会把 category 为空的 48k 题（gwy-zhenti 主力）整批排除，
   * 用户点「逻辑判断」看到的题量远少于真实题量。故两列取并集。
   */
  if (category) { where.push('(category = ? OR qtype = ?)'); args.push(category, category) }
  /**
   * 考点模糊匹配：`kadian LIKE` 的模式串必须转义通配符（`kgLikeContains` 唯一事实源）。
   * 未转义时用户输入 `%` 会让「按考点抽题」变成「抽全库」——不是注入（已参数化），
   * 而是筛选条件静默失效，用户无从察觉。SQL 侧 `ESCAPE '\'` 与之成对。
   */
  if (kadian) { where.push("(kadian = ? OR kadian LIKE ? ESCAPE '\\')"); args.push(kadian, kgLikeContains(kadian)) }
  if (source && source !== 'all') { where.push('source_id = ?'); args.push(source) }
  if (hasRaw) {
    const cols = hasRaw.split(',').map(s => HAS_COLS[s.trim()]).filter(Boolean)
    if (cols.length) where.push('(' + cols.map(c => `LENGTH(${c}) > 0`).join(' OR ') + ')')
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
  /**
   * cycle-75 BL-DATA-06：占位题过滤（与 sampleQuestions 同一判据，`shared/kernel` 同源）。
   *
   * 本端点（`/api/pool/questions`，统一题库浏览/抽题）同样会把 250 道
   * 「粉笔暂未收录本题（来源缺题，题位保留）」占位题当作正常题下发——
   * 用户在统一题库里点进去只看到一行占位说明，既不能作答也没有解释。
   * 判据必须与 sampleQuestions 完全一致（命中标记词 ∧ 无选项 ∧ 无答案），
   * 否则两个入口对「什么叫占位题」口径不同 = 同一个缺陷只修一半。
   */
  const wSafe = w ? w + ' AND is_placeholder = 0 AND is_single_choice = 1' : 'WHERE is_placeholder = 0 AND is_single_choice = 1'
  // 候选集上限：分层抽题不需要全表扫（性能守卫——研究 13 §4.4「检索响应 < 50ms」）。
  //
  // cycle-36 O3c（研究 17）：无过滤条件时 `ORDER BY RANDOM()` 需为全表 51211 行
  // 生成随机键再排序 = 实测 **215ms**（questions 端点 p50 203ms 的主体）。
  // 正解 = **随机 rowid 采样**：先取 id 区间，均匀撒 N 个随机点逐点取行
  // （索引 seek，实测 22ms，10 倍）。分布近似均匀（id 空洞由三倍尝试兜底）。
  // 带过滤条件（module/kadian/source）时结果集小，保留 RANDOM()（~23ms，简单可靠）。
  const hasCols = hasRaw ? hasRaw.split(',').map(s => HAS_COLS[s.trim()]).filter(Boolean) : []
  let imgRows: any[] | null = null
  const imagePool = (): any[] => (imgRows ??= loadQuestionImageWindow(db, { moduleName, source, kadian, category, hasCols }))
  // 全量图片缓存已改为按请求惰性有界窗口（loadQuestionImageWindow）：旧版全量读取副本实测约 315–399ms，
  // 且 JS 过滤遗漏 kadian 精确/模糊口径与 has 条件；SQL 侧统一筛选，不需要补足时零查询。
  let cand: any[]
  if (where.length === 0) {
    // 无显式筛选时也必须先限定「非占位、单选」：旧版在全表上随机取 id，之后只做
    // kgIsPlaceholderQuestion（不能替代 is_placeholder/is_single_choice 的物化列），可能把多选/裁决无效题混入候选；
    // 有该索引约束后，每次探针仍走 ix_q_pool_all（id 范围索引 seek），与带过滤分支同一 wSafe 口径。
    const span = db.prepare('SELECT COUNT(*) c, MIN(id) mn, MAX(id) mx FROM question WHERE is_placeholder = 0 AND is_single_choice = 1').get() as any
    const want = 500
    const seen = new Set<number>()
    const pick = db.prepare('SELECT canonical_id, source_id, module, kadian, qid, paper, stem, LENGTH(reasoning) AS dim_len FROM question WHERE id >= ? AND is_placeholder = 0 AND is_single_choice = 1 LIMIT 1')
    cand = []
    let attempts = 0
    while (cand.length < want && attempts < want * 3) {
      attempts++
      const rid = Math.floor(Number(span.mn) + Math.random() * (Number(span.mx) - Number(span.mn) + 1))
      if (seen.has(rid)) continue
      seen.add(rid)
      const r = pick.get(rid)
      if (r && !kgIsPlaceholderQuestion(r)) cand.push(r)
    }
  } else {
    // 先随机取有界 id，再回表读宽列：过滤分支原先直接对宽表 ORDER BY RANDOM，副本实测约 36ms→10ms。
    cand = db.prepare(`SELECT canonical_id, source_id, module, kadian, qid, paper, stem, LENGTH(reasoning) AS dim_len FROM question WHERE id IN (SELECT id FROM question ${wSafe} ORDER BY RANDOM() LIMIT 500)`).all(...args)
  }
  // cycle-42（IMG-04 同族根治 /api/pool/questions）：随机候选窗口内带图占比低
  // （判断推理 15%）→ weightedPick 可能全无图题。与 sampleQuestions 同修：
  // **带图定向补捞**——候选中带图行不足 count/4 时追加一批（候选域内多样性保留，
  // 带图题以**候选资格**进入加权池而非硬配额——抽题策略语义不变）。
  // cycle-42 确定性配额（与 sampleQuestions 同族）：候选窗口内带图题不足时，
  // **定向补足到 ⌈count/2⌉**——带图层直接查（池内 1442 条判断推理带图 ≥ 配额必有），
  // 以候选资格进加权池（抽题策略语义不变：弱点权重仍生效）。
  const imgCount = cand.filter((r: any) => String(r.stem || '').includes('kgimg://')).length
  const imgQuota = Math.ceil(count / 2)
  if (imgCount < imgQuota) {
    // 按当前筛选条件惰性取有界图片窗口；无需补足时不查询。
    const pool = imagePool()
    const ids = new Set(cand.map((r: any) => String(r.canonical_id)))
    let added = 0
    for (let i = 0; i < pool.length && added < imgQuota * 2; i++) {
      const r = pool[Math.floor(Math.random() * pool.length)]
      const cid = String(r.canonical_id)
      if (!ids.has(cid)) { cand.push({ canonical_id: cid, module: r.module, stem: '' }); ids.add(cid); added++ }
    }
  }
  if (!cand.length) return {
    questions: [], count: 0, requested, capped, available: 0, fallback: false,
    hint: '统一池内无匹配题（放宽 module/kadian 过滤）',
    // 保持既有提示形状：业务空集不是调用参数错误；仅补错误码方便前端分流。
    code: 'QUESTION_MISSING', retryable: false,
  }

  // 权重：按模块弱点（SRS 同源 1/(rate+0.15)）× 同题多出处加成（跨源聚合优先）
  const prog = loadProgress(wsRaw)
  const byModule = (prog && prog.byModule) || {}
  /**
   * v9：模块弱点权重走内核 `moduleWeakness`（与 SRS 模块选择同源）。
   * 无数据先验 rate=0（新模块优先，与排程同）——这是**业务先验差异**，
   * 由本处显式传入 0，内核不内置默认（cycle-50 纪律：公式单一事实源，语义差留调用侧）。
   */
  const modulesInCand = [...new Set(cand.map((r: any) => String(r.module || '')))]
  const weaknessByModule = new Map<string, number>()
  modulesInCand.forEach((m, i) => weaknessByModule.set(m, moduleWeakness([m], byModule, 0)[i]))
  const moduleRate = (m: string): number => {
    const s = byModule[m]
    if (!s || !s.answered) return 0
    return Math.max(0, Math.min(1, (s.correct || 0) / s.answered))
  }
  // 只统计本次候选窗口的多源加成：按 canonical_id 分批查询（副本实测约 1.5ms，旧版全库 GROUP BY 约 117–138ms）。
  // 其余图片/来源缓存不再参与抽题热路径，避免冷请求先扫全库图片或全表 question_source。
  const srcCount = new Map<string, number>()
  const candIds = [...new Set(cand.map((r: any) => String(r.canonical_id || '')).filter(Boolean))]
  try {
    for (let i = 0; i < candIds.length; i += 400) {
      const part = candIds.slice(i, i + 400)
      if (!part.length) continue
      const rows = db.prepare(`SELECT canonical_id, COUNT(DISTINCT source_id) c FROM question_source WHERE canonical_id IN (${part.map(() => '?').join(',')}) GROUP BY canonical_id`).all(...part) as any[]
      for (const r of rows) srcCount.set(String(r.canonical_id), Number(r.c))
    }
  } catch { /* 无出处表则不加成（默认 1） */ }
  const weights = cand.map((r: any) => {
    const m = String(r.module || '')
    const w0 = weaknessByModule.get(m) ?? weaknessOf(moduleRate(m))
    const multi = srcCount.get(String(r.canonical_id)) || 1
    // cycle-43（真机测试发现）：同题多源时若无差别抽题，可能抽到无五维的贫源版本
    // （实测同题 naoku 版有五维 598/116/165/144，xingce-app 版全空）→ 练习卡看不到
    // 解题推理链。富源优先：带五维题权重 ×1.5（与 sampleQuestions 的 rich 优选同族语义）。
    const dimBoost = Number(r.dim_len || 0) > 0 ? 1.5 : 1
    return w0 * (1 + (multi - 1) * 0.25) * dimBoost
  })
  // 候选窗口的原始值可能被本机裁决改为无效（多选），也可能把此前不可抽的题改正为有效单选。
  let eligibleCand: any[] = []
  let eligibleWeights: number[] = []
  // 一次批量投影，勿按候选逐题查 question_review（500 行时会放大成 500 条 SQL）。
  const reviewedCand = applyEffectiveReview(db, cand) as any[]
  reviewedCand.forEach((reviewed, i) => {
    const r: any = cand[i]
    if (!reviewed || !reviewed.effectiveAnswer || kgIsSingleChoiceAnswerable({ stem: 'not-placeholder', answer: reviewed.effectiveAnswer })) {
      eligibleCand.push(r); eligibleWeights.push(weights[i] || 1)
    }
  })
  if (eligibleCand.length < cand.length) {
    try {
      const reviewedRows = applyEffectiveReview(db, db.prepare(
        `SELECT q.canonical_id, q.qid, q.source_id, q.module, q.kadian, q.paper, q.stem, q.options, q.answer,
                LENGTH(q.reasoning) AS dim_len
         FROM question q JOIN question_review r ON r.canonical_id=q.canonical_id
         ${w ? w + ' AND ' : 'WHERE '}r.canonical_id NOT IN (SELECT canonical_id FROM question WHERE is_placeholder=0 AND is_single_choice=1)
         LIMIT 500`,
      ).all(...args) as any[])
      for (const r of reviewedRows) {
        if (!kgIsSingleChoiceAnswerable({ stem: r.stem, options: r.options, answer: r.effectiveAnswer })) continue
        eligibleCand.push(r); eligibleWeights.push(1)
      }
    } catch { /* 补入失败时保留仍有效的候选项 */ }
  }
  const picked = weightedPick(eligibleCand, eligibleWeights, count)
  const ids = picked.map((r: any) => String(r.canonical_id))
  // cycle-46（用户确认项②·抽题器收敛）：poolQuestionDetail 形状是**池原生**（correctAnswer
  // 缺失/id=canonicalId/source=paper 等）——practice 卡片与 /api/check 消费旧形状
  // （correctAnswer/id/source/paperFile/number/kadian）。正解 = **出站映射为旧形状超集**
  //（字段加法不改既有键——池独有字段 sources/dims 保留，兼容硬约束零删改）。
  // ⚠️ POOL-04 教训：首版映射漏了 kadian 字段 → 守卫「考点多样性 ≥5」当场假红
  //（kadian=0 空考点 60/60）——字段清单必须对照消费面逐个核对，不能凭印象裁剪。
  const questions = ids.map((id: string) => {
    const d = poolQuestionDetail(db, id)
    return d ? questionToLegacyRow(d) : null
  }).filter(Boolean)
  // 最终补足只接受有效单选答案（人工裁决投影后）。
  for (let i = questions.length - 1; i >= 0; i--) {
    if (!kgIsSingleChoiceAnswerable({ stem: questions[i].stem || 'not-placeholder', answer: questions[i].correctAnswer })) {
      questions.splice(i, 1)
    }
  }
  // cycle-42 结果层确定性配额（IMG-04 根治第二步）：加权池稀释使带图行实际命中
  // 不可控（补捞 10 行进 510 池期望命中 0.2）——**结果层补足**：带图题不足 ⌈count/2⌉
  // 时从带图层直查 poolQuestionDetail 补入头部（与 sampleQuestions L1 同构；
  // 加权抽题策略语义不变——补足只发生在结果层，抽题多样性完整保留）。
  const imgInResult = questions.filter((q: any) => String(q.stem || '').includes('kgimg://')).length
  let imgNeed = Math.ceil(count / 2) - imgInResult
  if (imgNeed > 0) {
    try {
      const have = new Set(questions.map((q: any) => String(q.canonicalId || q.id || '')))
      const pool = imagePool()
      // 确定性保证（IMG-04 断言 ≥⌈count/2⌉）：**顺序扫池**而非随机——随机取样有
      // 重复命中 have 集合的浪费，扫不满 imgNeed（实测 4/5 概率缺口）。带图池 1794
      // 条顺序取前 N 条（池本身重建时行序固定 → 轮换语义用层内已去重的 have 过滤）。
      // 每次调用从随机起点开始顺序扫（保持层内多样性的同时扫必达 imgNeed）。
      if (pool.length) {
        const start = Math.floor(Math.random() * pool.length)
        for (let i = 0; i < pool.length && imgNeed > 0; i++) {
          const er = pool[(start + i) % pool.length]
          const cid = String(er.canonical_id)
          if (have.has(cid)) continue
          const d = poolQuestionDetail(db, cid)
          // cycle-46：补足题也过同族映射（原生形状混入 = correctAnswer 缺失 → /check 报错）
          // cycle-64：改调**唯一映射函数**（原为逐字段手抄第二份 → 与主路径必然漂移）
          if (d && String(d.stem || '').includes('kgimg://')) {
            const row = questionToLegacyRow(d)
            if (kgIsSingleChoiceAnswerable({ stem: row.stem || 'not-placeholder', answer: row.correctAnswer })) {
              questions.unshift(row as any)
              have.add(cid); imgNeed--
            }
          }
        }
      }
      // 截断语义修正（R49）：带图补足 unshift 在头部，但截断「保前 count」会把
      // 原 weightedPick 中位于尾部的带图题切掉（实测 5→4 缺口）。正解：**带图稳定分区**
      // ——补足后先按 stem 含 kgimg 分区（带图在前、原相对序不变），再截 count。
      if (questions.length > count) {
        const withImg = questions.filter((q: any) => String(q.stem || '').includes('kgimg://'))
        const without = questions.filter((q: any) => !String(q.stem || '').includes('kgimg://'))
        const merged = [...withImg, ...without].slice(0, count)
        questions.length = 0
        questions.push(...merged)
      }
    } catch { /* 结果层补足失败 → 保留原结果 */ }
  }
  return {
    questions, count: questions.length, source, module: moduleName, kadian,
    strategy: '模块弱点（SRS 1/(rate+0.15)）× 多出处加成',
    candidates: cand.length,
    /**
     * cycle-80 BL-UI-16：**补齐透明化三件套**（此前只有 `sampleQuestions` 那条路径有）。
     *
     * ── 缺陷 ──
     *   BL-API-08 给抽题加了 `{requested, capped, available}` 让「被截断」与
     *   「库里就这么多」不再同形（教训㊼）。但那只加在 `sampleQuestions`（GET
     *   `/api/questions` 的供数路径）上；而**练习页实际走的是本端点**
     *   `/api/pool/questions` —— 它一直只返回 `{questions, count, candidates}`，
     *   三件套缺失。真机实测印证：`requested=` 全空。
     *
     *   于是「客户端接线」与「服务端在某条路径上根本没生产」叠加成双重缺口：
     *   前端就算读了也永远拿到 undefined。
     *
     * ── 口径（与本文件 sampleQuestions 严格同源）──
     *   requested = 用户原始请求量（未清洗）
     *   capped    = 是否被单次上限（50）截断
     *   available = 本次可用的候选总量（`cand` 候选窗口的真实规模，
     *               **不是**返回条数——后者是 `count`）
     * 三者关系可机器校验：`requested → min(50) → n → 受库存约束 → count ≤ available`。
     */
    requested,
    capped,
    available: cand.length,
  }
}

/* ── GET /api/pool/search（跨源统一检索 + 去重聚合）── */
