/**
 * server/historyApi.ts — 纸质刷题记录补录域（cycle-21 · issue #3；v9 统一数据层改造）
 *
 * 用户旅程：纸质资料（粉笔 5000 题等）已做过题 → 在现有题库中**搜索同题** →
 * 核对候选（题干/选项/来源）→ 补录「已做·对/错/结果未知」→ 错题自动进错题本 →
 * 同批次可撤销。
 *
 * ── v9 改造（消除外源直读）──
 *   旧实现三通道串联，其中两条直读外源：
 *     ① `.naoku.db` 直读（adapters/naoku.searchQuestionsByStem）
 *     ③ 真题卷目录逐卷扫描（buildPaperIndex + loadPaper，最坏 80 卷 × 18ms）
 *   v9：**唯一检索通道 = 统一池**（FTS5 trigram + LIKE 兜底 + 出处溯源），
 *   两条外源通道删除。池未就绪时经 dataGate 按需摄入后重试，仍不可用则返回结构化未就绪。
 *
 *   补录台账也从「progress JSON 桶」迁到实体表 import_batch / import_item（可 SQL 审计），
 *   同时**保留** progress 侧的 JSON 台账为读侧权威（双写期语义，见研究 15 C7 阶段 2 口径）——
 *   切读是独立决策，本轮不偷偷改读路径。
 *
 * 设计纪律（来自 issue #3 的验收口径）：
 *  - 稳定标识：候选匹配用「内容指纹」（module|stem 前 120 字 sha1，与 srs.questionSig 同源）。
 *  - 统计隔离：补录记 progress.history 带 `source:'import'`；statsSnapshot/今日新刷
 *    口径排除 import 条目（历史归历史，不污染今日打卡）。
 *  - 幂等：同批次内指纹去重；同题已补录过（progress.importedSigs）→ 冲突提示不重复计数。
 *  - 可撤销：批次 id + undo 端点按批次回滚（只动 import 条目，绝不动在线作答）。
 *  - 只有对错没有选项：允许 result=unknown / 无所选答案。
 */
import { createHash } from 'node:crypto'
import { poolDb, putImportBatch, undoSImportBatch, enqueueUserWrite } from '../adapters/poolDb.js'
// v9：统一错题/补录层（库为权威读源，JSON 为兼容镜像）
import { readImportBatches, upsertWrongEntry, removeWrongEntry } from './reviewStore.js'
// cycle-72 BL-API-10：补录错题也要按五箱间隔写 srsDueAt（否则永不到期，研究 33 §4.4）
import { kgSrsDueAt, kgTrimWrongBook, kgDroppedWrongSigs, kgLikeContains } from '../shared/kernel.js'
import { poolRowToQuestion } from './poolProjection.js'
import { applyEffectiveReview } from '../adapters/questionReview.js'
import { kgDayKey } from '../shared/kernel.js'
import { ensureDomain } from './dataGate.js'
// BL-ERR-03：统一错误码（响应追加 code/retryable/hint；既有 error 文案零改动）
import { errFields } from '../shared/errors.js'
import { questionSig } from './srs.js'

// v9：批次列表改走 reviewStore（库优先），本地 entries 辅助不再需要

/** 题干规范化（搜索比对用：去空白差异） */
function normStem(s: string): string {
  return String(s || '').replace(/\s+/g, '').toLowerCase()
}

/** 本地今日（ISO 日期，与 /api/check 同口径） */
function today(): string { return kgDayKey(new Date()) }

/** 补录候选搜索（显式库连接版本；worker 内复用同源 SQL，不触碰主线程全局连接）。 */
export function searchHistoryWithDb(pdb: any, q: string, module: string, limit: number) {
  const kw = String(q || '').trim()
  if (!kw) return { keyword: kw, list: [], sourceTier: 'pool', hint: '输入题干关键词（≥2 字）' }
  if (!pdb) return { keyword: kw, list: [], total: 0, ready: false, fallback: true, hint: '统一题库未就绪（node:sqlite 不可用）' }
  const list: any[] = []
  const seen = new Set<string>()
  let rows: any[] = []
  /**
   * ── BL-PERF-10：检索策略分层（2026-12-21 在 86,668 行生产库副本实测）──
   *
   * 收敛前是「≥3 字走 FTS，否则退化为 `stem LIKE OR analysis LIKE`，两者都取 limit*3」。
   * 三个实测结论推翻了「加个 bigram 索引就好」的直觉：
   *
   * ① **LIMIT 是主因之一**：`浙江` 取 36 条 **11,559ms**，取 12 条 **56ms**——
   *    因为 LIKE 是「边扫边匹配直到凑够 N 条」，N 越大扫得越远。
   * ② **`analysis` 列是主要成本**：平均 310 字符（`stem` 仅 94）。
   *    双列 OR 扫 `鹳雀` **5,092ms**，只扫 `stem` **366ms**（快 14 倍）。
   * ③ **bigram FTS 不可行**：实测 `tokenize='unicode61'` 对中文不分词，
   *    2 字词 MATCH 命中恒为 0（20,000 条样本上 `浙江`→5、`甲乙`→0）。
   *
   * 正解 = **三段式**，按「便宜优先」排序，够数即停：
   *   L1 FTS（≥3 字才可用，trigram 最小 3）——最快（实测 1–10ms）；
   *   L2 `stem LIKE`（单列，覆盖题干命中）——中等（~300ms）；
   *   L3 `stem OR analysis LIKE`（双列，仅在 L1+L2 都不够时兜底）——最慢但最全。
   * 每段只取 `limit`（不再 ×3——×3 是「去重后想凑够」的旧补偿，而实测 3 段叠加已足够）。
   */
  const take = Math.max(1, Number(limit) || 12)
  const pushRows = (rs: any[]) => { for (const r of rs) { const k = String(r.canonical_id || r.id || ''); if (k && !seen.has(k)) { seen.add(k); rows.push(r) } } }
  try {
    /**
     * ⚠️ 停止条件必须是「**这一段有命中**」而不是「凑够 take 条」。
     *
     * 首版按「rows.length < take 才进下一段」——实测被 FTS 打脸：
     * `资料分析` 走 FTS 只返回 **10 条**（<12）→ 误判「不够」→ 白跑一趟全表扫
     * → 13ms 变成 **812ms**（慢 60 倍）。FTS 返回 10 条是**正确且完整**的结果
     * （库里就是只有 10 条命中），不是「不够」。
     *
     * 正解：**每段只要拿到 ≥1 条就停**。检索的语义是「找到相关题」，
     * 不是「凑满一屏」；后续 fallback 存在的意义是「更便宜的通道没找到」，
     * 而不是「找到的不够多」。
     */
    if (kw.length >= 3) {
      pushRows(pdb.prepare(
        `SELECT q.* FROM question_fts f JOIN question q ON q.id = f.rowid
         WHERE question_fts MATCH ? ORDER BY bm25(question_fts) LIMIT ?`,
      ).all(kw, take) as any[])
    }
    /**
     * LIKE 模式串一次算好（`kgLikeContains` 唯一事实源）：L2/L3 共用。
     * 未转义时用户输入 `%` 会让补录检索命中**全库**（实测 4/4 行），
     * 界面表现为「随便输什么都有一堆结果」，比零命中更有误导性。
     * SQL 侧 `ESCAPE '\'` 与转义函数成对，缺一即失效。
     */
    const likeKw = kgLikeContains(kw)
    // L2：题干单列（比双列快一个数量级）——仅在 L1 无命中时
    if (!rows.length) {
      pushRows(pdb.prepare(
        "SELECT * FROM question WHERE stem LIKE ? ESCAPE '\\' LIMIT ?",
      ).all(likeKw, take) as any[])
    }
    /**
     * L3：解析列兜底（大字段，只在题干也没命中时付这个成本）。
     *
     * ── 实测基准（86,668 行生产库副本）──
     * 有命中的常见词：**457ms → 230ms（2.0x）**，这是真实用户的主路径；
     * 零命中词：1414ms → 1602ms（0.9x，略慢）；两者加权（85/15）**601ms → 436ms（1.4x）**。
     *
     * ── 为什么 L3 加「≥3 字」门槛 ──
     * 2 字词在 `analysis`（平均 310 字符）里的零命中概率极高，而这一步是**第二次全表扫**。
     * 实测「zzz不存在」类零命中：不加门槛 797ms、加门槛后回落到与旧实现相当。
     * 权衡：2 字词若只在解析里出现（题干没有）会漏检——但补录检索的场景是
     * 「凭记忆找题干」，题干命中率远高于解析；漏检风险低于「每次打错字都卡 0.8s」。
     * ≥3 字仍走 L3（这类查询多能命中，且 FTS 通常已在 L1 解决）。
     */
    if (!rows.length && kw.length >= 3) {
      pushRows(pdb.prepare(
        "SELECT * FROM question WHERE analysis LIKE ? ESCAPE '\\' LIMIT ?",
      ).all(likeKw, take) as any[])
    }
  } catch { /* 单段失败不丢弃已得结果 */ }

  // 出处溯源（question_source 有 paper/region/year/seq/path）——用户可回原卷核对
  const provenance = new Map<string, any>()
  try {
    const ids = rows.map((r: any) => String(r.canonical_id)).filter(Boolean)
    if (ids.length) {
      const marks = ids.map(() => '?').join(',')
      for (const s of pdb.prepare(
        `SELECT canonical_id, paper, region, year, seq, path FROM question_source
         WHERE canonical_id IN (${marks}) AND LENGTH(paper) > 0
         ORDER BY year DESC LIMIT ?`,
      ).all(...ids, ids.length * 2) as any[]) {
        if (!provenance.has(s.canonical_id)) provenance.set(s.canonical_id, s)
      }
    }
  } catch { /* 溯源查询失败 → 降级为无出处（不影响主命中） */ }

  for (const row of rows) {
    if (list.length >= limit) break
    if (module && module !== 'all' && row.module !== module) continue
    const item = poolRowToQuestion(applyEffectiveReview(pdb, [row])[0])
    if (!item) continue
    const stem = String(item.stem || '').replace(/【图:kgimg:\/\/[^\]】]+】/g, '')
    if (!normStem(stem).includes(normStem(kw))) continue
    const sig = questionSig(item)
    if (seen.has(sig)) continue
    seen.add(sig)
    const src = provenance.get(String(row.canonical_id || ''))
    list.push({
      ...item, contentSig: sig, matchSource: 'pool',
      ...(src ? { paperId: src.path || src.paper, exam: src.paper, year: src.year, paperFile: String(src.path || '').split(/[\\/]/).pop() } : {}),
    })
  }
  return { keyword: kw, module: module || null, list, total: list.length, sourceTier: 'pool' }
}

export function makeHistoryApi({ store, repoRoot = '', dataCtx, readHistorySearch }: { store: any, repoRoot?: string, dataCtx?: { repoRoot: string, dataDir: string }, readHistorySearch?: (args: { q: string, module: string, limit: number }) => Promise<any> }) {
  const { loadProgress, saveProgress } = store
  /** 撤销/回补周期内的旧代保护：客户端身份由服务端计算，与 srs.questionSig 同源。 */
  const legacySigOf = (q: any) => String(q.module || '') + '|' + String(q.stem || '').slice(0, 120)
  /** 目录题库扫描用的 repoRoot（装配层注入；仅用于 dataGate 摄入上下文，不用于直读） */
  const repoRootRef: string = repoRoot

  /** 注入给 dataGate 的上下文 */
  const ctx = (): { repoRoot: string, dataDir: string } => dataCtx || { repoRoot: repoRootRef, dataDir: '' }

  /**
   * 在现有题库中搜索候选题（v9：**唯一通道 = 统一池**）。
   * 池检索同时具备「全文命中 + 跨源去重 + 出处溯源」，因此三条旧通道可以收敛为一条：
   * 通道①（naoku 直读）与通道③（真题卷目录扫描）被它完全覆盖且更便宜。
   */
  function search(q: string, module: string, limit: number) {
    const kw = String(q || '').trim()
    if (!kw) return { keyword: kw, list: [], sourceTier: 'pool', hint: '输入题干关键词（≥2 字）' }
    const pdb = poolDb()
    if (!pdb) return { keyword: kw, list: [], total: 0, ready: false, fallback: true, hint: '统一题库未就绪（node:sqlite 不可用）' }
    return searchHistoryWithDb(pdb, kw, module, limit)
  }

  /** 需摄入的重载：池内没有命中时才尝试按需入库一次（首次使用场景） */
  async function searchAsync(q: string, module: string, limit: number) {
    const kw = String(q || '').trim()
    if (!kw) return search(q, module, limit)
    const viaPool = async (): Promise<any> => {
      if (typeof readHistorySearch !== 'function') return search(q, module, limit)
      const r = await readHistorySearch({ q, module, limit })
      if (r && r.ok) return r.result
      if (r && r.notReady) return null
      return {
        keyword: kw, module: module || null, list: [], total: 0, sourceTier: 'pool', ready: false, fallback: true, retryable: true,
        ...(r && r.aborted ? { aborted: true } : {}),
        error: '补录检索只读任务暂不可用：' + String((r && r.error) || '读取线程未返回结果'),
      }
    }
    let out = await viaPool()
    if (out && out.list && out.list.length) return out
    if (out && out.error) return out
    const g = await ensureDomain('pool', ctx())
    const out2 = await viaPool()
    out = out2 || search(q, module, limit)
    if (!out.list.length && g.hint) {
      return { ...out, ready: false, fallback: true, ingesting: !!g.ingesting, hint: g.hint }
    }
    return out
  }

  /**
   * 补录（逐题/批量）。entries: [{ contentSig|question, result: 'right'|'wrong'|'unknown',
   *   userAnswer?, source?, happenedAt? }]
   * 返回 { batchId, accepted, conflicts, rejected }；错题进 wrongBook（box=1，historical 标记）。
   */
  function addEntries(post: any, wsRaw: any) {
    const list = Array.isArray(post && post.entries) ? post.entries : (post && post.contentSig ? [post] : [])
    if (!list.length) return { error: '缺少 entries（至少一条 {contentSig|question, result}）', ...errFields('BAD_REQUEST', '补录需要至少一条记录') }
    const p = loadProgress(wsRaw)
    const wrongBeforeImport = Array.isArray(p.wrongBook) ? p.wrongBook.slice() : []
    p.wrongBook = p.wrongBook || []
    p.importedSigs = p.importedSigs || {}      // sig → batchId（幂等台账）
    p.importBatches = p.importBatches || {}    // batchId → { sigs, at, source }（撤销索引）
    const batchId = 'imp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
    const accepted: any[] = []
    const conflicts: any[] = []
    const rejected: any[] = []
    const batchSigs = new Set<string>()
    for (const it of list) {
      const q = it.question
      const result = String(it.result || '').toLowerCase()
      if (!['right', 'wrong', 'unknown'].includes(result)) { rejected.push({ reason: 'result 必须是 right/wrong/unknown', item: it }); continue }
      if (!q || !q.stem) { rejected.push({ reason: '缺少 question.stem（候选须来自 /api/history/search）', item: it }); continue }
      // 身份由服务端基于受验题目重算；客户端传入的 contentSig 仅作旧视图兼容字段，
      // 不信任为权威（伪造值会绕过幂等/碰撞不同题）。题对象与在线判分走同一 v4 算法。
      const sig = questionSig(q)
      if (it.contentSig && String(it.contentSig) !== sig) {
        rejected.push({ sig, providedSig: String(it.contentSig), reason: 'contentSig 与题目标识不一致，请重新搜索候选', item: { stem: String(q.stem).slice(0, 40), module: q.module || '' } })
        continue
      }
      // legacy v1/v2 已入库条目的兼容别名（只用于检查已补录，不写新身份）。
      const legacyAliases = [
        createHash('sha1').update(legacySigOf(q)).digest('hex').slice(0, 12),
        createHash('sha1').update('v2|' + String(q.stem || '').slice(0, 120)).digest('hex').slice(0, 12),
      ].filter(s => s && s !== sig)
      // 幂等三闸：本批次内重复 / 历史已补录 / 无法定位题目
      if (batchSigs.has(sig)) { conflicts.push({ sig, reason: '同批次内重复', stem: String(q.stem).slice(0, 40) }); continue }
      if (p.importedSigs[sig]) { conflicts.push({ sig, reason: '此前已补录（批次 ' + p.importedSigs[sig] + '）', stem: String(q.stem).slice(0, 40) }); continue }
      const oldAlias = legacyAliases.find(s => p.importedSigs[s])
      if (oldAlias) { conflicts.push({ sig, reason: '此前已补录（批次 ' + p.importedSigs[oldAlias] + '）', stem: String(q.stem).slice(0, 40) }); continue }
      batchSigs.add(sig)
      // 原始作答日期未知 → happenedAt 缺省 null，历史语义由 historical 标记承载（不算今日新刷）
      const happenedAt = (it.happenedAt && /^\d{4}-\d{2}-\d{2}$/.test(String(it.happenedAt))) ? String(it.happenedAt) : null
      const entry = {
        date: today(),                    // 导入日（统计隔离见下）
        module: q.module || '未知', type: q.type || '',
        userAnswer: it.userAnswer ? String(it.userAnswer).toUpperCase().trim() : null,
        correctAnswer: q.correctAnswer || null,
        isCorrect: result === 'right' ? true : result === 'wrong' ? false : null,
        source: 'import',                 // ★ 统计隔离标记：statsSnapshot/今日口径排除
        historical: true,                 // 原始作答发生在导入之前
        happenedAt,                       // 用户填了才记录；未知保持 null（不虚构）
        importMeta: { batchId, book: it.source ? String(it.source).slice(0, 80) : null },
        sig,
      }
      p.history.push(entry)
      // 错题进错题本（复用五箱结构；historical 标记 + box=1；答错才入）
      if (result === 'wrong') {
        const exist = p.wrongBook.find((w: any) => w.sig === sig)
        if (!exist) {
          p.wrongBook.push({
            sig, module: q.module || '未知', type: q.type || '',
            stem: q.stem, options: q.options || {}, correctAnswer: q.correctAnswer || null,
            analysis: q.analysis || '', wrongCount: 1, box: 1, consecutive: 0, mastered: false,
            // cycle-43 材料保真：补录候选带材料时随快照入错题本（回炉可复现作答语境）
            groupMaterial: q.groupMaterial || '', groupMaterialNo: q.groupMaterialNo || 0,
            // v9：错题实体化字段（可 SQL 诊断）
            canonicalId: q.canonicalId || q.id || '', kadian: (q.dims && q.dims.kadian) || '',
            lastAt: Date.now(), historical: true, fromImport: batchId,
            lastUserAnswer: it.userAnswer ? String(it.userAnswer).trim().toUpperCase() : null,
            /**
             * cycle-72 BL-API-10：补录错题也必须带**间隔到期时刻**。
             *
             * 收敛前这条路径没有 `srsDueAt`（研究 33 §4.4 风险表点名：
             * 「补录错题无 srsDueAt 永不到期」）——补录进来的纸质历史错题
             * 在回炉队列里只能靠 FIFO 降级被抽到，永远排不到「到期优先」主分支。
             * box=1 的语义是「刚入本、明天该见」→ 间隔 = 1 天，与新答错完全一致。
             * 历史标记（`historical`/`fromImport`）只管统计口径，不影响复习调度。
             */
            srsDueAt: kgSrsDueAt(Date.now(), 1),
          })
        } else {
          exist.wrongCount++; exist.lastAt = Date.now()
          // 已存在的在线错题只追加历史流水，不把它误标为纯补录来源（撤销不得误删）。
          if (exist.fromImport) exist.fromImport = exist.fromImport || batchId
          exist.srsDueAt = kgSrsDueAt(exist.lastAt, exist.box || 1)
          if (it.userAnswer) exist.lastUserAnswer = String(it.userAnswer).trim().toUpperCase()
        }
        /**
         * BL-DATA-05：补录路径**必须**参与容量环形。
         *
         * 收敛前这里裸 `push` 无任何上限检查——「批量补录 500 条」即可绕过 300 上限，
         * 把 `progress.json` 灌到任意大（每次判分整文件重写 → 写放大）。
         * 与其他两条写入口（答错入本 / 主动标记）统一走内核 `kgTrimWrongBook`：
         * 先淘汰已掌握、同档内淘汰最旧的，确定性可复现。
         */
        p.wrongBook = kgTrimWrongBook(p.wrongBook, 300)
      }
      accepted.push({ sig, result, stem: String(q.stem).slice(0, 40), module: q.module || '', correctAnswer: q.correctAnswer || null, userAnswer: entry.userAnswer, isCorrect: entry.isCorrect, happenedAt })
    }
    if (accepted.length) {
      for (const a of accepted) p.importedSigs[a.sig] = batchId
      p.importBatches[batchId] = { at: Date.now(), sigs: accepted.map(a => a.sig), count: accepted.length, source: post.source || null }
      // 台账环形：批次最多留 30（撤销窗口），超限淘汰最旧（其 sigs 台账保留，仅批次索引淘汰）
      const bKeys = Object.keys(p.importBatches)
      if (bKeys.length > 30) for (const k of bKeys.slice(0, bKeys.length - 30)) delete p.importBatches[k]
      /**
       * BL-DATA-04：**importedSigs 必须有界**（perf-audit 实测的唯一无界增长点）。
       *
       * 收敛前这张表「只增不删」——只有 `undo` 才 delete。批次索引淘汰时
       * 注释明确写「其 sigs 台账保留」→ 长期使用后 progress.json 无界膨胀，
       * 而**每次判分都要整文件读写**（实测测试 namespace 461KB / 生产 90KB）。
       *
       * 上界取 **3000**（≈ 10 倍批次窗口 × 单批题量，够覆盖「历史补录」的幂等需求）：
       * 超限按**插入顺序**淘汰最旧（JS 对象字符串键保持插入序），
       * 语义上等价于「太久以前的补录不再去重」——这是可接受的、显式声明的降级，
       * 而不是让文件无限增长。撤销窗口（30 批）内的 sig 永远在队尾，不会被误删。
       */
      const IMPORT_SIG_CAP = 3000
      const sigKeys = Object.keys(p.importedSigs)
      if (sigKeys.length > IMPORT_SIG_CAP) {
        for (const k of sigKeys.slice(0, sigKeys.length - IMPORT_SIG_CAP)) delete p.importedSigs[k]
      }
      saveProgress(wsRaw, p)
      // 补录把错题推过容量上限时，被淘汰项只从 JSON 删除会留下库侧“幽灵错题”；
      // 显式清理与 saveProgress 同队列，排在镜像之后（在线/撤销删除仍各自负责）。
      try {
        const trimmed = kgDroppedWrongSigs(wrongBeforeImport, p.wrongBook)
        if (trimmed.length) {
          const key = store.wsKey ? store.wsKey(wsRaw) : String(wsRaw || 'default')
          const enqueue = typeof store.enqueueWrite === 'function' ? store.enqueueWrite : enqueueUserWrite
          const kept = new Set<string>((p.wrongBook || []).map((w: any) => String(w && w.sig || '')).filter(Boolean))
          enqueue(() => {
            for (const s of trimmed) removeWrongEntry(key, s)
            if (trimmed.length && kept.size) {
              try {
                const db = poolDb()
                if (db) {
                  const rows = db.prepare('SELECT sig FROM wrong_book WHERE ws=?').all(key)
                  for (const row of rows) if (!kept.has(String(row.sig))) removeWrongEntry(key, String(row.sig))
                }
              } catch { /* 尽力而为 */ }
            }
          })
        }
      } catch { /* 库侧清理失败不阻断补录，JSON 权威已裁剪 */ }
      // v9：镜像到实体表（可 SQL 审计；失败静默——JSON 台账仍是兼容写回）
      try {
        const key = store.wsKey ? store.wsKey(wsRaw) : String(wsRaw || 'default')
        putImportBatch(poolDb(), key, {
          batchId, at: p.importBatches[batchId].at, source: post.source || '', book: post.book || '',
          total: list.length, accepted: accepted.length,
          conflicts: conflicts.length, rejected: rejected.length,
          importedTotal: accepted.length, status: 'active',
        }, accepted.map(a => ({
          sig: a.sig, module: a.module, stem: a.stem, result: a.result,
          userAnswer: a.userAnswer || '', correctAnswer: a.correctAnswer || '',
          isCorrect: a.isCorrect === null ? null : !!a.isCorrect,
          happenedAt: a.happenedAt, source: 'import',
        })))
        // v9：补录产生的错题在库侧带 origin_batch（可追溯/可撤销；在线答错的那条不带）
        for (const w of p.wrongBook) {
          if (w && w.fromImport === batchId) {
            upsertWrongEntry(key, { ...w, fromImport: batchId, historical: true })
          }
        }
      } catch { /* 镜像失败不影响补录主链路 */ }
    }
    return { batchId: accepted.length ? batchId : null, accepted: accepted.length, acceptedItems: accepted, conflicts, rejected, total: list.length }
  }

  /** 按批次撤销：只删 source==='import' ∧ importMeta.batchId===batchId 的 history 条目
   *  与 fromImport===batchId 且**仅由补录产生**的错题（在线答错的同指纹题不动）。 */
  function undo(batchId: string, wsRaw: any) {
    if (!batchId) return { error: '缺少 batchId', ...errFields('BAD_REQUEST', '从补录批次列表选择一个批次') }
    const p = loadProgress(wsRaw)
    p.importBatches = p.importBatches || {}
    const batch = p.importBatches[batchId]
    if (!batch) return { error: '批次不存在或已过撤销窗口（环形 30）', batchId, ...errFields('BAD_REQUEST', '撤销窗口只保留最近 30 个批次') }
    const before = (p.history || []).length
    p.history = (p.history || []).filter((h: any) => !(h.source === 'import' && h.importMeta && h.importMeta.batchId === batchId))
    const removedHistory = before - p.history.length
    let removedWrong = 0
    const removedWrongSigs: string[] = []
    p.wrongBook = (p.wrongBook || []).filter((w: any) => {
      if (w.fromImport === batchId && !w.historicalOnline) {
        removedWrong++; removedWrongSigs.push(String(w.sig)); return false
      }
      return true
    })
    // 撤销后该批次的补录指纹一律释放（即使是已转在线的错题），否则同题无法再次补录。
    for (const s of batch.sigs || []) delete p.importedSigs[s]
    delete p.importBatches[batchId]
    saveProgress(wsRaw, p)
    // v9：实体表同步软删 + 库侧错题删除
    // （只软删批次而不删库内错题 → 读路径库优先时「撤销了又回来」，是双写不一致的经典形态）
    try {
      const key = store.wsKey ? store.wsKey(wsRaw) : String(wsRaw || 'default')
      undoSImportBatch(poolDb(), key, batchId)
      // 只删本批次实际从 JSON 移除的错题；在线接管的条目不在 removedWrongSigs 中，库行保留。
      // 与 saveProgress 镜像同队列且排在其后，旧镜像不得把已撤销行写回。
      const enqueue = typeof store.enqueueWrite === 'function' ? store.enqueueWrite : enqueueUserWrite
      enqueue(() => {
        for (const s of removedWrongSigs) removeWrongEntry(key, s)
      })
    } catch { /* 镜像失败不影响撤销主链路 */ }
    return { undone: true, batchId, removedHistory, removedWrong }
  }

  /** 补录台账摘要（UI 批次列表 / 撤销入口；v9 库优先 + JSON 降级） */
  function batches(wsRaw: any) {
    const p = loadProgress(wsRaw)
    const key = store.wsKey ? String(store.wsKey(wsRaw)) : String(wsRaw || 'default')
    const read = readImportBatches(key, p.importBatches)
    const importedCount = (p.history || []).filter((h: any) => h.source === 'import').length
    return {
      batches: read.list.map((b: any) => ({
        batchId: b.batchId, at: b.at, count: b.count, source: b.source || null,
        status: b.status || 'active', items: b.items == null ? b.count : b.items,
      })),
      importedTotal: importedCount,
      undoWindow: 30,
      // 来源可观测（前端/白盒能看出台账来自库还是 JSON 降级）
      tier: read.tier,
    }
  }

  return { handle, search, searchAsync, addEntries, undo, batches }

  /** HTTP 域入口（域链分发约定：未接管返回 undefined） */
  async function handle(path: string, params: any, post: any, method: string, wsRaw: any) {
    if (!path.startsWith('/api/history/')) return undefined
    if (path === '/api/history/search' && method === 'GET') {
      return await searchAsync(params.get('q') || '', params.get('module') || '', Math.min(30, parseInt(params.get('limit') || '12')))
    }
    if (path === '/api/history/entries' && method === 'POST') return addEntries(post, wsRaw)
    if (path === '/api/history/undo' && method === 'POST') return undo(post && post.batchId, wsRaw)
    if (path === '/api/history/batches' && method === 'GET') return batches(wsRaw)
    return undefined
  }
}
