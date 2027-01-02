/** 记录一次迁移（幂等：同 id 只留首条——迁移是历史事实，不可覆盖） */
export function recordMigration(db: any, id: string, ok = true, detail = ''): boolean {
  if (!db || !id) return false
  try {
    db.prepare('INSERT INTO migration(id,applied_at,ok,detail) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING')
      .run(String(id), new Date().toISOString(), ok ? 1 : 0, String(detail || ''))
    return true
  } catch { return false }
}

/**
 * adapters/poolMaintenance.ts — 库的**维护动作**：清表 / 存量回填 / FTS 重建（BL-SPLIT-01）
 *
 * ── 为什么这三类归在一起 ──
 *   它们共同的语义是「**修复既有数据**」，而不是「写入新数据」：
 *     · clearPoolTables：全量重建前的清场（按 POOL_TABLES 白名单，绝不手写表名）；
 *     · backfillPlaceholderFlags：给存量占位题补 is_placeholder 标记（新库由 SCHEMA_SQL 建全，零操作）；
 *     · backfillPaperModules：从真题卷结构回填六模块（需要 loadPaper 注入 —— 本模块不读盘）；
 *     · rebuildFts：FTS5 索引全量重建（内容寻址变更后必须重建）。
 *
 *   与 CRUD 分开的实际理由：**维护动作都是「一次跑完、会影响全库」的重操作**，
 *   而 CRUD 是高频小事务。混在一起时，读者很难判断某个函数能不能在请求路径里调。
 *   放到独立文件后，「这个文件里的函数只该在启动/重建/迁移时调」成为文件级约定。
 *
 * ── 纪律 ──
 *   · backfillPaperModules 的 loadPaper **必须注入**（本模块零 fs 依赖）——
 *     它要读 1683 套卷，而「怎么读」属于 adapters/paperData，不该被本模块反向依赖；
 *   · 清表和 FTS 重建都是**幂等**的，重复执行安全；
 *   · 任何回填都必须返回可核对的计数（不得只回 ok:true），否则「补了多少」无从回答。
 */

import { POOL_TABLES } from '../shared/storage.js'
// 占位题/单选判定的 SQL 片段（与阅读侧 kgIsPlaceholderQuestion/kgIsSingleChoiceAnswerable 同源）
import { KG_PLACEHOLDER_POSITIVE_SQL, KG_SINGLE_CHOICE_POSITIVE_SQL } from '../shared/kernel.js'
import { QUESTION_IMAGE_EVIDENCE_SQL } from './questionImageEvidence.js'

/**
 * 存量 has_image 收敛（只由重建 worker 或显式受管维护执行，禁止宿主请求路径全表重算）。
 * 返回实际翻转数；幂等第二遍应为 updated=0。与生产者共用同一证据 SQL，不算解析图。
 */
export function backfillQuestionImageFlags(db: any): any {
  if (!db) return { updated: 0 }
  const r = db.prepare(`UPDATE question SET has_image = CASE WHEN ${QUESTION_IMAGE_EVIDENCE_SQL} THEN 1 ELSE 0 END
    WHERE COALESCE(has_image,-1) <> CASE WHEN ${QUESTION_IMAGE_EVIDENCE_SQL} THEN 1 ELSE 0 END`).run()
  return { updated: Number((r as any).changes || 0) }
}


export function clearPoolTables(db: any): void {
  for (const t of POOL_TABLES) {
    // FTS 是外部内容表，DELETE 走 rebuild 指令（不能直接 DELETE，否则索引与内容失配）
    if (t === 'question_fts' || t === 'knowledge_fts') continue
    try { db.exec(`DELETE FROM ${t}`) } catch { /* 表不存在 = 新库，正常 */ }
  }
}

/* ══ 元信息 ══ */

/** 写 meta（UPSERT） */
export function setMeta(db: any, k: string, v: string): void {
  try { db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)) } catch { /* 元信息写不进不阻塞业务 */ }
}

/** 读 meta */
export function getMeta(db: any, k: string): string | null {
  try { const r = db.prepare('SELECT v FROM meta WHERE k=?').get(k); return r ? r.v : null } catch { return null }
}

/* ══ canonical_id 派生（研究 15 §1.1 统一口径：qid 优先 > fp 次之 > sha256 兜底）══ */

/**

 */
export function backfillPlaceholderFlags(db: any): any {
  const MIG_ID = 'placeholder-flag-v1'
  const REPAIR_ID = 'materialized-flags-repair-v1'
  const report: any = { id: MIG_ID, status: 'skipped', pending: 0, placeholders: 0, updated: 0 }
  if (!db) { report.reason = 'no-db'; return report }
  try {
    /**
     * cycle-75 BL-DATA-07：本迁移**同时回填两列**（`is_placeholder` 与 `is_single_choice`）。
     *
     * 为什么合并到一个迁移：两列都是「抽题池有效性」的物化标记，都由**同一批行**首次计算，
     * 且都必须在任何抽题请求之前收敛 NULL（请求路径用裸 `= 0/1`，NULL 不匹配 → 抽不到题）。
     * 分成两个迁移意味着两轮全表扫（实测各 ~7s / 86,668 行），没有收益。
     *
     * `is_single_choice` 的判据（`KG_SINGLE_CHOICE_POSITIVE_SQL`）：
     *   答案恰好是单个 A-D 字母 **且** 非占位题。这样排除：
     *     · 多选题 405 道（`ABCD`/`ABD`/`AC`）——用户在单选题界面只能点一个，恒判错、污染 SRS；
     *     · 行测空答案 ~995 道——`/api/check` 对无 correctAnswer 直接返 error，抽到即死路；
     *   但**保留**申论主观题判据之外的路径（申论走文本评分，不进单选题池是正确行为）。
     */
    const pendingPh = Number((db.prepare('SELECT COUNT(*) c FROM question WHERE is_placeholder IS NULL').get() || {}).c || 0)
    const pendingSc = Number((db.prepare('SELECT COUNT(*) c FROM question WHERE is_single_choice IS NULL').get() || {}).c || 0)
    report.pending = Math.max(pendingPh, pendingSc)
    if (!pendingPh && !pendingSc) {
      // 已无 NULL 行：仍需一次性修复「新库直写源（naoku/xingcezhenti）落在 DEFAULT 0」的错标行。
      // 迁移记录门控，只跑一次（86,668 行 LIKE 判据一次约数百 ms，不能每次启动复扫）。
      let repaired = false
      try {
        const done = db.prepare('SELECT 1 AS ok FROM migration WHERE id=?').get(REPAIR_ID)
        if (!done) {
          const rSc = db.prepare(`UPDATE question SET is_single_choice = 1 WHERE is_single_choice = 0 AND ${KG_SINGLE_CHOICE_POSITIVE_SQL}`).run()
          const rPh = db.prepare(`UPDATE question SET is_placeholder = 1 WHERE is_placeholder = 0 AND ${KG_PLACEHOLDER_POSITIVE_SQL}`).run()
          const non = Number(rSc.changes || 0) + Number(rPh.changes || 0)
          recordMigration(db, REPAIR_ID, true, `singleChoiceRepaired=${Number(rSc.changes || 0)} placeholderRepaired=${Number(rPh.changes || 0)}`)
          report.repaired = non
          repaired = non > 0
        }
      } catch { /* 修复尽力而为，不阻塞回填 */ }
      report.status = repaired ? 'migrated' : 'already-done'
      return report
    }
    // 一条 UPDATE 完成「判定 + 写入」：正向判据与 JS 侧同源
    // （KG_PLACEHOLDER_POSITIVE_SQL / KG_SINGLE_CHOICE_POSITIVE_SQL 都由 kernel 派生，改一处两处同步）
    const setPh = db.prepare(`UPDATE question SET is_placeholder = 1 WHERE is_placeholder IS NULL AND ${KG_PLACEHOLDER_POSITIVE_SQL}`)
    const setOk = db.prepare('UPDATE question SET is_placeholder = 0 WHERE is_placeholder IS NULL')
    const setSc = db.prepare(`UPDATE question SET is_single_choice = 1 WHERE is_single_choice IS NULL AND ${KG_SINGLE_CHOICE_POSITIVE_SQL}`)
    const setScNo = db.prepare('UPDATE question SET is_single_choice = 0 WHERE is_single_choice IS NULL')
    db.exec('BEGIN IMMEDIATE')
    try {
      const r1 = pendingPh ? setPh.run() : { changes: 0 }
      const r2 = pendingPh ? setOk.run() : { changes: 0 }
      const r3 = pendingSc ? setSc.run() : { changes: 0 }
      const r4 = pendingSc ? setScNo.run() : { changes: 0 }
      db.exec('COMMIT')
      report.placeholders = Number(r1 && r1.changes || 0)
      report.singleChoice = Number(r3 && r3.changes || 0)
      report.updated = report.placeholders + Number(r2 && r2.changes || 0) + report.singleChoice + Number(r4 && r4.changes || 0)
    } catch (e: any) {
      try { db.exec('ROLLBACK') } catch { /* 已自动回滚 */ }
      report.status = 'failed'
      report.reason = String((e && e.message) || e).slice(0, 200)
      return report
    }
    report.status = report.updated > 0 ? 'migrated' : 'skipped'
    if (report.updated > 0) recordMigration(db, MIG_ID, true, `placeholder=${report.placeholders} singleChoice=${report.singleChoice} total=${report.updated}`)
    return report
  } catch (e: any) {
    report.status = 'failed'
    report.reason = String((e && e.message) || e).slice(0, 200)
    return report
  }
}

/* ══ cycle-75 BL-MOD-01：存量 module 回填迁移 ══ */

/**
 * 一次性、幂等的「行测桶 → 六模块」回填迁移。
 *
 * ── 为什么需要迁移而不是只改摄入 ──
 *   cycle-75 修了**写侧**（`parsePaperText` 按卷首「题型与作答说明」注入题级 module），
 *   但生产库里已有 44,692 题 `module='行测'`（占 51.6%）——那些是**旧解析器的产物**。
 *   只改写侧，老用户必须重建整库（重灌 86,668 题 + 重建 FTS，分钟级）才能受益；
 *   而重建还会清用户态关联（虽然 POOL_TABLES 不含用户表，仍是不必要的破坏面）。
 *
 * ── 迁移形态的取舍 ──
 *   「读侧惰性推断」不可行：`module` 是抽题 SQL 的 WHERE 条件，惰性推断意味着
 *   每次抽题都要 join paper + 重解析卷首 → 请求路径回到数百 ms（违反 PERF-04）。
 *   **摄入期/迁移期一次算清**是唯一能满足「按模块抽题走索引」的形态。
 *
 * ── 数据来源 ──
 *   不重新扫盘（安装态可能没有题库目录）。复用库内已有事实：
 *   `question.paper_id`（44,692 题 **100% 已填**）+ `paper.rel_path`。
 *   但 rel_path 指向磁盘文件，安装态同样可能不存在。
 *   ⇒ 因此迁移**只在题库目录可用时执行**；不可用时留台账 `skipped-no-repo`，
 *   等用户下次重建/摄入时由写侧自然修正（写侧已修，重建即正确）。
 *
 * ── 幂等与可回滚 ──
 *   幂等：只在 `module` 仍是科目名（`行测`）时改写，且以 `migration` 台账 id 去重；
 *   跑第二遍命中 0 行。
 *   可回滚：不改列结构、不动其它列；`migration.detail` 记录改写行数，
 *   需要回滚时 `UPDATE question SET module='行测' WHERE source_id='gwy-zhenti'` 即还原。
 */
export function backfillPaperModules(db: any, opts: { loadPaper: any, repoRoot?: string, listPaperIds?: () => Array<{ paperId: string, subject: string }> }): any {
  const MIG_ID = 'module-backfill-v1'
  const report: any = { id: MIG_ID, status: 'skipped', scannedPapers: 0, updated: 0, failedPapers: 0, reason: '' }
  if (!db) { report.reason = 'no-db'; return report }
  // 台账幂等：已跑过就只在有新增「行测」题时补跑（重建后新数据可能又落回科目名）
  try {
    const done = db.prepare('SELECT id FROM migration WHERE id = ?').get(MIG_ID)
    const stale = db.prepare("SELECT COUNT(*) c FROM question WHERE module = '行测'").get()
    const staleCount = Number(stale && stale.c || 0)
    report.staleBefore = staleCount
    if (done && staleCount === 0) { report.status = 'already-done'; return report }
    if (!opts || typeof opts.loadPaper !== 'function') { report.reason = 'no-loader'; return report }
    // 卷清单：只处理行测卷（申论不细分）
    let papers: Array<{ paperId: string, subject: string }> = []
    try {
      papers = db.prepare("SELECT paper_id AS paperId, subject FROM paper WHERE subject = '行测'").all() as any[]
    } catch { report.reason = 'no-paper-table'; return report }
    if (!papers.length) { report.reason = 'no-xingce-papers'; return report }

    const upd = db.prepare("UPDATE question SET module = ? WHERE paper_id = ? AND q_no = ? AND module = '行测'")
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const p of papers) {
        report.scannedPapers++
        let paper: any = null
        // ⚠️ loadPaper(repoRoot, paperId) 的第一个参数是**数据根**（内部再拼 gwy-zhenti 前缀）。
        // 传 null 会让 join(null,…) 抛错 → 全部卷 unreadable（实测 721/721 全失败）。
        try { paper = opts.loadPaper(opts.repoRoot || '', p.paperId) } catch { paper = null }
        // 卷不可读（安装态无题库目录 / 索引未就绪）→ 跳过该卷，不留半成品
        if (!paper || paper.error || !Array.isArray(paper.questions)) { report.failedPapers++; continue }
        for (const q of paper.questions) {
          const mod = q && q.module
          if (!mod) continue
          try {
            const r = upd.run(String(mod), String(p.paperId), Number(q.no))
            if (r && r.changes) report.updated += Number(r.changes)
          } catch { /* 单行失败不阻塞整轮（幂等重跑可补） */ }
        }
      }
      db.exec('COMMIT')
    } catch (e: any) {
      try { db.exec('ROLLBACK') } catch { /* 已被 SQLite 自动回滚 */ }
      report.status = 'failed'
      report.reason = String((e && e.message) || e).slice(0, 200)
      return report
    }
    // 台账：只在真有写入时记 done（全跳过则记 skipped，便于白盒看出「题库没装」而非「已修好」）
    report.after = Number((db.prepare("SELECT COUNT(*) c FROM question WHERE module = '行测'").get() || {}).c || 0)
    if (report.updated > 0) {
      report.status = 'migrated'
      recordMigration(db, MIG_ID, true, `updated=${report.updated} staleBefore=${report.staleBefore} after=${report.after} failedPapers=${report.failedPapers}`)
    } else {
      report.status = 'skipped'
      report.reason = report.failedPapers ? 'papers-unreadable' : 'nothing-to-update'
    }
    return report
  } catch (e: any) {
    report.status = 'failed'
    report.reason = String((e && e.message) || e).slice(0, 200)
    return report
  }
}

/* ══ FTS 同步 ══ */

/**
 * 重建 FTS 索引（外部内容表模式）。
 * FTS5 外部内容表不能逐行 INSERT（须走 content 表同步），全量 rebuild 是正解：
 * `INSERT INTO question_fts(question_fts) VALUES('rebuild')`。
 * 实测 5 万行 rebuild 311ms（研究 13 §2.3）。
 *
 * cycle-61 v9：knowledge_fts 同步重建——方法论/技能文档入库后可零外源直读检索。
 */
export function rebuildFts(db: any): void {
  try { db.exec("INSERT INTO question_fts(question_fts) VALUES('rebuild')") } catch { /* 无 FTS5 时降级 */ }
  try { db.exec("INSERT INTO knowledge_fts(knowledge_fts) VALUES('rebuild')") } catch { /* 同上 */ }
}

/**
 * 派生引用一致性清理（幂等）：合并题后，旧版本可能留下指向已不存在 canonical 的
 * relation/question_source/question_analysis。清理目标不存在的派生行，绝不触碰
 * 用户态表，也不删除仍指向有效题/材料/知识词表的关系。返回各类清理数供白盒对账。
 */
export function pruneDanglingQuestionDerivatives(db: any): { relations: number, sources: number, analyses: number } {
  const out = { relations: 0, sources: 0, analyses: 0 }
  if (!db) return out
  try {
    const hasQuestion = !!db.prepare("SELECT 1 AS ok FROM sqlite_schema WHERE type='table' AND name='question'").get()
    if (!hasQuestion) return out
    const run = (sql: string): number => { try { return Number(db.prepare(sql).run()?.changes || 0) } catch { return 0 } }
    out.analyses = run('DELETE FROM question_analysis WHERE canonical_id NOT IN (SELECT canonical_id FROM question WHERE LENGTH(canonical_id) > 0)')
    out.sources = run('DELETE FROM question_source WHERE canonical_id NOT IN (SELECT canonical_id FROM question WHERE LENGTH(canonical_id) > 0)')
    // 只在 src_kind/dst_kind='question' 时校验题主键；其它如 paper/material/knowledge 由各自域拥有。
    out.relations = run("DELETE FROM relation WHERE (src_kind='question' AND src_id NOT IN (SELECT canonical_id FROM question WHERE LENGTH(canonical_id) > 0)) OR (dst_kind='question' AND dst_id NOT IN (SELECT canonical_id FROM question WHERE LENGTH(canonical_id) > 0))")
    return out
  } catch { return out }
}
