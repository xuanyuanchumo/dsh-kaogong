/**
 * adapters/questionReview.ts — 本机人工校验答案的**用户态存储与有效答案投影**。
 *
 * 上游 `review` 表是派生参考，每次全量重建都会重灌。以前 POST /api/pool/review
 * 只写这张表，且没有阻塞异常（catch 后仍返回 ok）；重建或写失败时，用户裁决静默消失。
 * v10 起把个人裁决写入 `question_review`（USER_TABLES，重建保留），并让读取层统一优先：
 *   本机 verified_answer > 上游/原始 answer
 * 不修改上游 review_verified，也不回写第三方仓库；这是本机数据根的持久事实。
 */
import { withTx } from './poolWriteQueue.js'
import { kgIsPlaceholderQuestion, kgIsSingleChoiceAnswerable, kgSrsDueAt } from '../shared/kernel.js'

export interface QuestionReviewRecord {
  canonicalId: string
  officialAnswer: string
  verifiedAnswer: string
  status: string
  at: string
}

/** 统一答案格式（判分侧同样会 trim+upper；保留最多 32 字符防异常大值）。 */
export function normalizeReviewedAnswer(value: any): string {
  return String(value == null ? '' : value).trim().toUpperCase().slice(0, 32)
}

/** 读取单题的本机人工裁决；库/表不可用时返回 null（读路径保留官方值）。 */
export function readQuestionReview(db: any, canonicalId: any): QuestionReviewRecord | null {
  const id = String(canonicalId || '').trim()
  if (!db || !id) return null
  try {
    const r = db.prepare(
      'SELECT canonical_id, official_answer, verified_answer, status, at FROM question_review WHERE canonical_id=?',
    ).get(id) as any
    if (!r || !String(r.verified_answer || '').trim()) return null
    return {
      canonicalId: String(r.canonical_id), officialAnswer: String(r.official_answer || ''),
      verifiedAnswer: String(r.verified_answer), status: String(r.status || 'confirmed'), at: String(r.at || ''),
    }
  } catch { return null }
}

/**
 * 批量应用有效答案：返回新对象，不改调用方行；无裁决的行原样返回其数据副本。
 * 同时覆盖 answer / correct_answer 两个上游别名；`effectiveAnswer` 供忽略 answer 的投影识别。
 */
export function applyEffectiveReview<T extends Record<string, any>>(db: any, rows: T[]): T[] {
  if (!Array.isArray(rows) || !rows.length || !db) return rows
  const ids = [...new Set(rows.map(r => String((r && (r.canonical_id || r.canonicalId)) || '')).filter(Boolean))]
  if (!ids.length) return rows
  const overrides = new Map<string, string>()
  try {
    // 分批避免超过 SQLite 变量上限；所有调用方单批通常 < 200 行。
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      const marks = part.map(() => '?').join(',')
      for (const r of db.prepare(
        `SELECT canonical_id, verified_answer FROM question_review WHERE canonical_id IN (${marks})`,
      ).all(...part) as any[]) {
        const ans = String(r.verified_answer || '').trim()
        if (ans) overrides.set(String(r.canonical_id), ans)
      }
    }
  } catch { return rows }
  if (!overrides.size) return rows
  return rows.map(r => {
    const cid = String((r && (r.canonical_id || r.canonicalId)) || '')
    const verified = overrides.get(cid)
    return verified ? { ...r, answer: verified, correct_answer: verified, effectiveAnswer: verified } : r
  })
}

/**
 * 写入人工裁决（事务：裁决 + 可作答标记 + 既有错题答案快照同步）。
 * @returns {{ok:true, record:QuestionReviewRecord}|{ok:false, code:string, error:string}}
 */
export function saveQuestionReview(db: any, input: { canonicalId: any, verifiedAnswer: any, status?: any }): any {
  if (!db) return { ok: false, code: 'POOL_NOT_READY', error: '统一池未就绪' }
  const canonicalId = String((input && input.canonicalId) || '').trim()
  if (!canonicalId) return { ok: false, code: 'BAD_REQUEST', error: '缺少 canonicalId' }
  const verifiedAnswer = normalizeReviewedAnswer(input && input.verifiedAnswer)
  if (!verifiedAnswer) return { ok: false, code: 'BAD_REQUEST', error: '缺少 verifiedAnswer' }
  const rawStatus = String((input && input.status) || 'confirmed').trim().slice(0, 32)
  const status = rawStatus || 'confirmed'
  try {
    const q = db.prepare('SELECT canonical_id, stem, options, answer FROM question WHERE canonical_id=?').get(canonicalId) as any
    if (!q) return { ok: false, code: 'QUESTION_MISSING', error: '题目不存在: ' + canonicalId }
    const officialAnswer = String(q.answer == null ? '' : q.answer)
    const at = new Date().toISOString()
    withTx(db, () => {
      db.prepare(
        `INSERT INTO question_review(canonical_id, official_answer, verified_answer, status, at)
         VALUES(?,?,?,?,?)
         ON CONFLICT(canonical_id) DO UPDATE SET
           verified_answer=excluded.verified_answer, status=excluded.status, at=excluded.at`,
      ).run(canonicalId, officialAnswer, verifiedAnswer, status, at)
      // 答案改变会改变可作答性（空答案/多选答案修正为单选，或反之）→ 同事务重算物化标记。
      const probe = { stem: q.stem, options: q.options, answer: verifiedAnswer }
      db.prepare('UPDATE question SET is_placeholder = ?, is_single_choice = ? WHERE canonical_id = ?')
        .run(kgIsPlaceholderQuestion(probe) ? 1 : 0, kgIsSingleChoiceAnswerable(probe) ? 1 : 0, canonicalId)
      // 已有错题快照的答案与实时投影一致，避免错题本/回炉仍显示/判分旧值。
      // 仅改答案；已有错题的排期由 SRS 推进，缺失 due 的行才补默认间隔。
      db.prepare('UPDATE wrong_book SET correct_answer = ?, srs_due_at = COALESCE(srs_due_at, ?) WHERE canonical_id = ?')
        .run(verifiedAnswer, kgSrsDueAt(Date.now(), 1), canonicalId)
    })
    return { ok: true, record: { canonicalId, officialAnswer, verifiedAnswer, status, at } as QuestionReviewRecord }
  } catch (e: any) {
    console.error('[question-review] 写入失败:', String((e && e.message) || e))
    return { ok: false, code: 'POOL_QUERY_FAILED', error: '写入失败：人工裁决未保存，请稍后重试' }
  }
}

/**
 * 将已保存的人工裁决投影到派生标记：重建/增量导入后还原 is_placeholder 与 is_single_choice。
 * 必须在写入 question 的同一事务里调用（由 poolIngest 注入，保持适配层单向依赖）。
 */
export function reapplySavedQuestionReviews(db: any): number {
  if (!db) return 0
  let rows: any[] = []
  try {
    rows = db.prepare(
      `SELECT q.canonical_id, q.stem, q.options, r.verified_answer
       FROM question q JOIN question_review r ON r.canonical_id = q.canonical_id`,
    ).all() as any[]
  } catch { return 0 }
  let changed = 0
  try {
    const upd = db.prepare('UPDATE question SET is_placeholder = ?, is_single_choice = ? WHERE canonical_id = ?')
    for (const q of rows) {
      const probe = { stem: q.stem, options: q.options, answer: q.verified_answer }
      const res = upd.run(kgIsPlaceholderQuestion(probe) ? 1 : 0, kgIsSingleChoiceAnswerable(probe) ? 1 : 0, q.canonical_id)
      changed += Number((res && res.changes) || 0)
    }
  } catch { /* 维护失败不抹除已有用户态裁决；读路径仍优先个人答案 */ }
  return changed
}
