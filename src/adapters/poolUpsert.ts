/**
 * adapters/poolUpsert.ts — 共享 UPSERT 语句（cycle-35）
 *
 * ── 为什么单独成文件（可维护性）──
 *   五个源实现（naoku/xingcezhenti/xingce-app/gk-tuxing/qiuzhao/cea）需要**同一条**
 *   question 表 UPSERT。若各处复制 SQL，合并语义（只填空位）改动时要改五处——
 *   「同文件不留幸存者」纪律（cycle-22）的反面教材。单一事实源：改一处，全源生效。
 *
 * ── 合并语义（铁律）──
 *   「跨源只填空位」：现有值非空则保留，空则取新值（`CASE WHEN LENGTH(现有) > 0 THEN 现有 ELSE 新值 END`）。
 *   否则「最后写入者赢」会把先到源的富字段（五维标注）洗掉。
 *   数值字段（has_image/freq/n_paper/seq）按「现有更大/非零优先」。
 *   同源同 canonical 的上游修订（AUDIT-10）：UPSERT 后由 `applySameSourceRevision` 在既有
 *   `source_id` 与本次一致时，用**非空入站值**更新可变题面/答案/解析/内容指纹，避免上游勘误不生效；
 *   跨源合并不走该更新，仍保留先到源正文。
 */
import { putRelation, putQuestionSource } from './poolDb.js'
import { kgIsPlaceholderQuestion, kgIsSingleChoiceAnswerable } from '../shared/kernel.js'
import { recomputeQuestionImageFlag } from './questionImageEvidence.js'

/** question 表列清单（33 个绑定参数，与 prepare 顺序严格一致） */
export const QUESTION_COLS = `qid,fp,canonical_id,source_id,local_key,module,category,kadian,rule_type,qtype,ask_model,
  stem,options,answer,analysis,reasoning,fastest,pitfalls,mother,doubt,related,
  group_material,group_material_no,material_ref,images,has_image,freq,paper,region,year,seq,n_paper,updated_at,content_fp`

/** 统一题目 UPSERT（只填空位合并语义；所有源实现共用） */
export function prepareQuestionUpsert(db: any) {
  return db.prepare(
    `INSERT INTO question(${QUESTION_COLS})
     VALUES(${QUESTION_COLS.split(',').map((_, i) => '?').join(',')})
     ON CONFLICT(canonical_id) DO UPDATE SET
       stem=CASE WHEN LENGTH(question.stem) > 0 THEN question.stem ELSE excluded.stem END,
       options=CASE WHEN LENGTH(question.options) > 0 THEN question.options ELSE excluded.options END,
       answer=CASE WHEN LENGTH(question.answer) > 0 THEN question.answer ELSE excluded.answer END,
       analysis=CASE WHEN LENGTH(question.analysis) > 0 THEN question.analysis ELSE excluded.analysis END,
       reasoning=CASE WHEN LENGTH(question.reasoning) > 0 THEN question.reasoning ELSE excluded.reasoning END,
       fastest=CASE WHEN LENGTH(question.fastest) > 0 THEN question.fastest ELSE excluded.fastest END,
       pitfalls=CASE WHEN LENGTH(question.pitfalls) > 0 THEN question.pitfalls ELSE excluded.pitfalls END,
       mother=CASE WHEN LENGTH(question.mother) > 0 THEN question.mother ELSE excluded.mother END,
       doubt=CASE WHEN LENGTH(question.doubt) > 0 THEN question.doubt ELSE excluded.doubt END,
       related=CASE WHEN LENGTH(question.related) > 0 THEN question.related ELSE excluded.related END,
       group_material=CASE WHEN LENGTH(question.group_material) > 0 THEN question.group_material ELSE excluded.group_material END,
       material_ref=CASE WHEN LENGTH(question.material_ref) > 0 THEN question.material_ref ELSE excluded.material_ref END,
       images=CASE WHEN LENGTH(question.images) > 2 THEN question.images ELSE excluded.images END,
       has_image=CASE WHEN question.has_image = 1 THEN 1 ELSE excluded.has_image END,
       freq=CASE WHEN question.freq > 0 THEN question.freq ELSE excluded.freq END,
       category=CASE WHEN LENGTH(question.category) > 0 THEN question.category ELSE excluded.category END,
       kadian=CASE WHEN LENGTH(question.kadian) > 0 THEN question.kadian ELSE excluded.kadian END,
       rule_type=CASE WHEN LENGTH(question.rule_type) > 0 THEN question.rule_type ELSE excluded.rule_type END,
       qtype=CASE WHEN LENGTH(question.qtype) > 0 THEN question.qtype ELSE excluded.qtype END,
       ask_model=CASE WHEN LENGTH(question.ask_model) > 0 THEN question.ask_model ELSE excluded.ask_model END,
       paper=CASE WHEN LENGTH(question.paper) > 0 THEN question.paper ELSE excluded.paper END,
       region=CASE WHEN LENGTH(question.region) > 0 THEN question.region ELSE excluded.region END,
       year=CASE WHEN LENGTH(question.year) > 0 THEN question.year ELSE excluded.year END,
       seq=CASE WHEN question.seq > 0 THEN question.seq ELSE excluded.seq END,
       n_paper=CASE WHEN question.n_paper > 0 THEN question.n_paper ELSE excluded.n_paper END,
       updated_at=excluded.updated_at`,
  )
}

/**
 * 同源修订更新（唯一写口）：仅当既有行的主来源 `source_id` 与本次写入一致、
 * 且 canonical 命中既有行时更新。空串不覆盖旧值（可空字段不臆造），也不碰
 * 人工裁决 question_review 与用户态；跨源合并（source_id 不同）仍只填空位。
 * 返回是否确实为同源既有行。
 */
export function applySameSourceRevision(db: any, canonicalId: string, sourceId: string, q: any): boolean {
  if (!db || !canonicalId || !sourceId) return false
  try {
    const row = db.prepare('SELECT source_id FROM question WHERE canonical_id = ?').get(String(canonicalId)) as any
    if (!row || String(row.source_id || '') !== String(sourceId)) return false
    const nonEmpty = (v: any) => String(v ?? '').length > 0
    const values: any[] = []
    const setIf = (col: string, v: any) => {
      // 仅非空入站值覆盖；空值/空串保留旧值，避免源变更导致字段被洗白。
      if (nonEmpty(v)) { values.push(String(v)); return `${col}=?` }
      return null
    }
    const sets: string[] = []
    const pairs: Array<[string, any]> = [
      ['stem', q.stem], ['options', q.options], ['answer', q.answer], ['analysis', q.analysis],
      ['reasoning', q.reasoning], ['fastest', q.fastest], ['pitfalls', q.pitfalls], ['mother', q.mother],
      ['doubt', q.doubt], ['category', q.category], ['kadian', q.kadian], ['rule_type', q.ruleType],
      ['qtype', q.qtype], ['ask_model', q.askModel], ['group_material', q.groupMaterial],
      ['material_ref', q.materialRef], ['paper', q.paper], ['region', q.region], ['year', q.year],
      ['content_fp', q.contentFp],
    ]
    for (const [col, v] of pairs) { const s = setIf(col, v); if (s) sets.push(s) }
    const images = typeof q.images === 'string' ? q.images : (Array.isArray(q.images) && q.images.length ? JSON.stringify(q.images) : '')
    if (images && images.trim() !== '[]') { values.push(images); sets.push('images=?') }
    if (Number(q.groupMaterialNo ?? 0) > 0) { values.push(Number(q.groupMaterialNo)); sets.push('group_material_no=?') }
    if (Number(q.seq ?? 0) > 0) { values.push(Number(q.seq)); sets.push('seq=?') }
    if (Number(q.nPaper ?? 0) > 0) { values.push(Number(q.nPaper)); sets.push('n_paper=?') }
    if (!sets.length) return true
    values.push(new Date().toISOString(), String(canonicalId))
    db.prepare(`UPDATE question SET ${sets.join(', ')}, updated_at=? WHERE canonical_id=?`).run(...values)
    recomputeQuestionImageFlag(db, String(canonicalId))
    return true
  } catch { return false } // 修订是尽力而为；不阻断摄入/合并
}

/**
 * 物化抽题有效性两列（is_placeholder / is_single_choice）——**唯一写入函数**。
 *
 * 为什么必须由所有写口调用：新库 DDL 这两列是 `INTEGER DEFAULT 0`，
 * 而抽题路径用裸 `is_single_choice = 1 AND is_placeholder = 0` 过滤；
 * 若直接 `insQ.run` 的源（naoku/xingcezhenti）不写这两列，行就落在默认 0 上，
 * 迁移回填又只修 `IS NULL` → 全新库 naoku 27,497 题全被过滤（CI 实证 source=naoku 抽题 0）。
 * 判据与 kernel 单一事实源同源，禁止各源自写第二套。
 */
export function materializeQuestionFlags(db: any, canonicalId: string, probe: { stem?: any, options?: any, answer?: any }): void {
  try {
    db.prepare('UPDATE question SET is_placeholder = ?, is_single_choice = ? WHERE canonical_id = ?')
      .run(kgIsPlaceholderQuestion(probe) ? 1 : 0, kgIsSingleChoiceAnswerable(probe) ? 1 : 0, String(canonicalId))
  } catch { /* 单列写失败不阻塞摄入：迁移回填会兜底收敛 NULL */ }
}

/**
 * cycle-55：content_fp 家族统一回填 pass（摄入完成后调用）。
 *
 * 为什么需要：naoku 是富源（kadian/五维），注册表排首位先入库；其它源（xingcezhenti 等）
 * 后到时若因自身 fp/cf 未命中而**另插一条 canonical**（同 content_fp 家族、不同 qid），
 * naoku 先到的归并回填只打当时存在的行，后到的主行拿不到富字段——
 * 实测 kadian 含「图形推理」naoku.db 1895 题 / pool 仅 925 题。
 * 逐源回填无法覆盖「主行后到」时序（在 naoku 分支回填时后到主行还不存在 → no-op）。
 *
 * 正解：全源摄入结束后，按 content_fp 家族把富字段**并集**回填到组内每一行（只填空位）。
 * 幂等：CASE WHEN LENGTH(现有)>0 保旧值，连续两次执行结果完全相同。
 * 不变量：只改富字段（kadian/五维/fp/materials），绝不改 canonical_id/qid/source_id
 * （跨源身份不变，question_source/analysis/relation 的引用全部保持有效）。
 *
 * @returns 回填影响行数（白盒可观测）
 */
export function backfillContentFpFamilies(db: any): number {
  if (!db) return 0
  const RICH_COLS = ['fp', 'kadian', 'reasoning', 'fastest', 'pitfalls', 'mother', 'doubt', 'group_material', 'material_ref', 'images']
  const NUM_COLS = ['has_image', 'n_paper']
  try {
    // 家族 = 相同 content_fp 且非空；只处理多行家族（单行无补齐对象）
    const families = db.prepare(
      `SELECT content_fp FROM question WHERE LENGTH(content_fp) > 0
       GROUP BY content_fp HAVING COUNT(*) > 1`,
    ).all() as any[]
    if (!families.length) return 0
    let touched = 0
    const getRow = db.prepare('SELECT * FROM question WHERE content_fp = ?')
    const upd = db.prepare(
      `UPDATE question SET
         fp = CASE WHEN LENGTH(fp) = 0 THEN ? ELSE fp END,
         kadian = CASE WHEN LENGTH(kadian) = 0 THEN ? ELSE kadian END,
         reasoning = CASE WHEN LENGTH(reasoning) = 0 THEN ? ELSE reasoning END,
         fastest = CASE WHEN LENGTH(fastest) = 0 THEN ? ELSE fastest END,
         pitfalls = CASE WHEN LENGTH(pitfalls) = 0 THEN ? ELSE pitfalls END,
         mother = CASE WHEN LENGTH(mother) = 0 THEN ? ELSE mother END,
         doubt = CASE WHEN LENGTH(doubt) = 0 THEN ? ELSE doubt END,
         group_material = CASE WHEN LENGTH(group_material) = 0 THEN ? ELSE group_material END,
         material_ref = CASE WHEN LENGTH(material_ref) = 0 THEN ? ELSE material_ref END,
         images = CASE WHEN LENGTH(images) <= 2 THEN ? ELSE images END,
         has_image = CASE WHEN has_image = 0 THEN ? ELSE has_image END,
         n_paper = CASE WHEN n_paper = 0 THEN ? ELSE n_paper END
       WHERE canonical_id = ?`,
    )
    for (const fam of families) {
      const rows = getRow.all(String(fam.content_fp)) as any[]
      // 家族并集：每个富字段取组内第一个非空值（确定性：按 canonical_id 字典序）
      const sorted = rows.slice().sort((a, b) => String(a.canonical_id).localeCompare(String(b.canonical_id)))
      const union: Record<string, any> = {}
      for (const col of [...RICH_COLS, ...NUM_COLS]) {
        union[col] = sorted.find(r => {
          const v = r[col]
          if (NUM_COLS.includes(col)) return Number(v) > 0
          if (col === 'images') { try { const arr = JSON.parse(String(v ?? '')); return Array.isArray(arr) && arr.length > 0 } catch { return false } }
          return String(v ?? '').length > 0
        })?.[col] ?? (NUM_COLS.includes(col) ? 0 : (col === 'images' ? '[]' : ''))
      }
      for (const row of sorted) {
        // 幂等计数：只有确实存在「空位且家族有值可补」时才 UPDATE——否则 SQL changes
        // 会把「值没变但仍执行 UPDATE」也计入，导致连续两次 rebuild 的 enrichedRows
        // 数字不同（违反同输入两次深相等纪律）。
        const emptyRich = (v: any) => {
          const s = String(v ?? '').trim()
          if (!s) return true
          try { const arr = JSON.parse(s); return Array.isArray(arr) && arr.length === 0 } catch { return false }
        }
        const need = [...RICH_COLS].some(col => emptyRich(row[col]) && union[col] != null && !emptyRich(union[col]))
          || NUM_COLS.some(col => Number(row[col] || 0) === 0 && Number(union[col] || 0) > 0)
        if (!need) continue
        const r = upd.run(
          union.fp, union.kadian, union.reasoning, union.fastest, union.pitfalls,
          union.mother, union.doubt, union.group_material, union.material_ref, union.images,
          Number(union.has_image) || 0, Number(union.n_paper) || 0,
          String(row.canonical_id),
        )
        touched += Number((r as any)?.changes || 0)
      }
    }
    return touched
  } catch {
    return 0   // 回填失败不影响 rebuild 主链路（与 USES_METHOD 同纪律）
  }
}

/** 统一题目插入参数行（与 prepareQuestionUpsert 的列顺序严格一致） */
export function questionRow(q: {
  qid?: any, fp?: any, canonicalId: any, sourceId: any, localKey?: any,
  module?: any, category?: any, kadian?: any, ruleType?: any, qtype?: any, askModel?: any,
  stem?: any, options?: any, answer?: any, analysis?: any,
  reasoning?: any, fastest?: any, pitfalls?: any, mother?: any, doubt?: any, related?: any,
  groupMaterial?: any, groupMaterialNo?: any, materialRef?: any,
  images?: any, hasImage?: any, freq?: any,
  paper?: any, region?: any, year?: any, seq?: any, nPaper?: any, contentFp?: any,
}): any[] {
  return [
    String(q.qid ?? ''), String(q.fp ?? ''), String(q.canonicalId), String(q.sourceId), String(q.localKey ?? ''),
    String(q.module ?? ''), String(q.category ?? ''), String(q.kadian ?? ''), String(q.ruleType ?? ''), String(q.qtype ?? ''), String(q.askModel ?? ''),
    String(q.stem ?? ''), String(q.options ?? ''), String(q.answer ?? ''), String(q.analysis ?? ''),
    String(q.reasoning ?? ''), String(q.fastest ?? ''), String(q.pitfalls ?? ''), String(q.mother ?? ''), String(q.doubt ?? ''), String(q.related ?? ''),
    String(q.groupMaterial ?? ''), Number(q.groupMaterialNo ?? 0), String(q.materialRef ?? ''),
    String(q.images ?? '[]'), Number(q.hasImage ?? 0), Number(q.freq ?? 0),
    String(q.paper ?? ''), String(q.region ?? ''), String(q.year ?? ''), Number(q.seq ?? 0), Number(q.nPaper ?? 0),
    new Date().toISOString(),
    String(q.contentFp ?? ''),
  ]
}

/**
 * 内容指纹归并后的只填空位回填（跨源同题合并唯一实现）。
 * 不覆盖主行已有的题干/选项/解析版本正文；只补齐主行缺失的材料、图片、富字段与出处维度，
 * 之后按合并结果重算 has_image。调用方须在摄入事务内。
 */
export function backfillMergedQuestion(db: any, canonicalId: string, q: any): void {
  if (!db || !canonicalId) return
  try {
    const rawImages = q && q.images
    const images = typeof rawImages === 'string' ? rawImages : (rawImages == null ? '[]' : JSON.stringify(rawImages))
    db.prepare(`UPDATE question SET
      fp=CASE WHEN COALESCE(LENGTH(question.fp),0) = 0 THEN ? ELSE question.fp END,
      kadian=CASE WHEN COALESCE(LENGTH(question.kadian),0) = 0 THEN ? ELSE question.kadian END,
      reasoning=CASE WHEN COALESCE(LENGTH(question.reasoning),0) = 0 THEN ? ELSE question.reasoning END,
      fastest=CASE WHEN COALESCE(LENGTH(question.fastest),0) = 0 THEN ? ELSE question.fastest END,
      pitfalls=CASE WHEN COALESCE(LENGTH(question.pitfalls),0) = 0 THEN ? ELSE question.pitfalls END,
      mother=CASE WHEN COALESCE(LENGTH(question.mother),0) = 0 THEN ? ELSE question.mother END,
      doubt=CASE WHEN COALESCE(LENGTH(question.doubt),0) = 0 THEN ? ELSE question.doubt END,
      group_material=CASE WHEN COALESCE(LENGTH(question.group_material),0) = 0 THEN ? ELSE question.group_material END,
      group_material_no=CASE WHEN COALESCE(question.group_material_no,0) = 0 THEN ? ELSE question.group_material_no END,
      material_ref=CASE WHEN COALESCE(LENGTH(question.material_ref),0) = 0 THEN ? ELSE question.material_ref END,
      images=CASE WHEN question.images IS NULL OR NOT json_valid(question.images) OR json_type(question.images) != 'array' OR json_array_length(question.images) = 0 THEN ? ELSE question.images END,
      paper=CASE WHEN COALESCE(LENGTH(question.paper),0) = 0 THEN ? ELSE question.paper END,
      region=CASE WHEN COALESCE(LENGTH(question.region),0) = 0 THEN ? ELSE question.region END,
      year=CASE WHEN COALESCE(LENGTH(question.year),0) = 0 THEN ? ELSE question.year END,
      seq=CASE WHEN COALESCE(question.seq,0) = 0 THEN ? ELSE question.seq END,
      n_paper=CASE WHEN COALESCE(question.n_paper,0) = 0 THEN ? ELSE question.n_paper END
      WHERE canonical_id = ?`).run(
      String(q.fp ?? ''), String(q.kadian ?? ''), String(q.reasoning ?? ''), String(q.fastest ?? ''),
      String(q.pitfalls ?? ''), String(q.mother ?? ''), String(q.doubt ?? ''), String(q.groupMaterial ?? ''),
      Number(q.groupMaterialNo ?? 0), String(q.materialRef ?? ''), images, String(q.paper ?? ''),
      String(q.region ?? ''), String(q.year ?? ''), Number(q.seq ?? 0), Number(q.nPaper ?? 0), String(canonicalId),
    )
    recomputeQuestionImageFlag(db, canonicalId)
  } catch { /* 回填是富字段增强，不阻断出处归并；主行已有字段保持不变 */ }
}

/** 写一条题 + 出处 + 基础关系（大多数源的同构路径；在调用方事务内执行） */
export function upsertQuestionBundle(
  insQ: any,
  q: Parameters<typeof questionRow>[0],
  extras: { evidence?: string, relations?: Array<{ type: any, dstKind: string, dstId: string, weight?: number }> } = {},
  putQs?: { db: any, localKey?: string, paper?: string, region?: string, year?: string, seq?: number, path?: string },
): { ok: boolean, mergedInto?: string } {
  const db = putQs && putQs.db
  const cfp = String(q.contentFp ?? '').trim()
  // ── cycle-40 跨源去重（研究 21 §2 纪律②）：内容指纹命中已有行 → **归并而非新行**。
  // canonical_id 靠 qid/namespace 隔离防撞库（跨源天然不同）——内容级同题的合并靠
  // content_fp 查重：命中则把本源出处挂到已有 canonical 下（来源标记不丢），本行不插入。
  if (db && cfp) {
    try {
      const existing = db.prepare('SELECT canonical_id FROM question WHERE content_fp = ? LIMIT 1').get(cfp)
      if (existing && existing.canonical_id && String(existing.canonical_id) !== String(q.canonicalId)) {
        const canon = String(existing.canonical_id)
        backfillMergedQuestion(db, canon, q)
        if (putQs && putQs.db) {
          putQuestionSource(db, canon, String(q.sourceId), putQs.localKey || String(q.localKey ?? ''),
            putQs.paper || String(q.paper ?? ''), putQs.region || String(q.region ?? ''),
            putQs.year || String(q.year ?? ''), putQs.seq ?? Number(q.seq ?? 0), putQs.path || '')
        }
        for (const r of extras.relations || []) {
          putRelation(db, r.type, 'question', canon, r.dstKind, r.dstId, r.weight ?? 1.0, extras.evidence || '')
        }
        return { ok: true, mergedInto: canon }   // 合并未插行——出处已挂
      }
    } catch { /* 查重失败 → 走正常插入（不去重但不丢数据） */ }
  }
  try {
    insQ.run(...questionRow(q))
  } catch {
    return { ok: false }
  }
  const canon = String(q.canonicalId)
  if (putQs && putQs.db) {
    applySameSourceRevision(putQs.db, canon, String(q.sourceId), q)
  }
  const ev = extras.evidence || ''
  /**
   * cycle-75 BL-DATA-06：写侧物化 `is_placeholder`。
   *
   * 为什么不在 QUESTION_COLS 里加一列参与 UPSERT：那会让 33 个绑定参数变成 34，
   * 全部源实现的 `questionRow()` 都要同步改（6 个源 + 2 个测试 fixture），
   * 一处漏改就是错位插入。改为**插入后单列 UPDATE**（走 canonical_id 主键，O(1)），
   * 语义更直接：占位判定是**派生事实**，不是源提供的原始字段。
   *
   * 为什么必须在写侧写：否则每次 pool rebuild 后新插入的行 `is_placeholder` 为 NULL，
   * 而请求路径用裸 `is_placeholder = 0` → NULL 不匹配 → **重建后抽不到任何题**。
   * 这是「物化列」方案的必然后果，必须同波次落地（教训：声明与实现同源）。
   */
  if (putQs && putQs.db) {
    try {
      const probe = { stem: q.stem, options: q.options, answer: q.answer }
      // cycle-75：两列一次写完（占位判定 + 单选题可作答判定，同源 kernel 判据）
      putQs.db.prepare('UPDATE question SET is_placeholder = ?, is_single_choice = ? WHERE canonical_id = ?')
        .run(kgIsPlaceholderQuestion(probe) ? 1 : 0, kgIsSingleChoiceAnswerable(probe) ? 1 : 0, canon)
      // 插入或被跨源更新后，以已合并行重算 has_image（题面/选项/材料图或非空资产清单）。
      recomputeQuestionImageFlag(putQs.db, canon)
    } catch { /* 单列写失败不阻塞摄入：迁移回填会兜底收敛 NULL */ }
  }
  for (const r of extras.relations || []) {
    putRelation(putQs?.db, r.type, 'question', canon, r.dstKind, r.dstId, r.weight ?? 1.0, ev)
  }
  if (putQs && putQs.db) {
    putQuestionSource(putQs.db, canon, String(q.sourceId), putQs.localKey || String(q.localKey ?? ''),
      putQs.paper || String(q.paper ?? ''), putQs.region || String(q.region ?? ''),
      putQs.year || String(q.year ?? ''), putQs.seq ?? Number(q.seq ?? 0), putQs.path || '')
  }
  return { ok: true }
}
