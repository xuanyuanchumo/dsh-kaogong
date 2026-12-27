/**
 * 人工答案裁决的持久权威。与 `review`（上游校验的派生镜像）分离：
 * 本表不随题库重建清空，也不接受上游摄入写入。
 *
 * `local` + `confirmed` 才是用户在当前库中明确确认的结论；
 * v10 迁移遇到来源不明的旧 review 行只隔离为 `legacy_unattributed`，不参与判分。
 */
import { kgIsPlaceholderQuestion, kgIsSingleChoiceAnswerable } from '../shared/kernel.js'

export const REVIEW_AUTHORITY_MIGRATION = 'review-authority-v10'

/** 在已有题行的 SELECT 中追加该列；按主键查询，不改变调用方的过滤条件。 */
export function effectiveAnswerSql(qualifier = 'question'): string {
  return `(SELECT m.verified_answer FROM manual_review m WHERE m.canonical_id = ${qualifier}.canonical_id AND m.authority = 'local' AND m.status = 'confirmed')`
}

/** 人工确认时的选项上下文；上游后改选项时，不能再把旧结论指向新标签文字。 */
export function effectiveOptionsSql(qualifier = 'question'): string {
  return `COALESCE(NULLIF((SELECT m.reviewed_options FROM manual_review m WHERE m.canonical_id = ${qualifier}.canonical_id AND m.authority = 'local' AND m.status = 'confirmed'), ''), ${qualifier}.options)`
}

export interface EffectivePoolAnswer {
  officialAnswer: string
  answer: string
  authority: 'manual' | 'official'
  decidedAt: string | null
  isChoice: boolean
  /** 当前有效的选项上下文：人工确认过的快照优先于上游原文。 */
  options: string
}

/**
 * 人工答案只做保守的输入校验：带单字母选项的客观题按选项字母裁决（单选大小写归一；
 * 多选仅接受按字母序、无重复的大写组合），未知选项一律拒写。无可用选项的主观题保留
 * 非空原文，不擅自做大小写或字母归一。这里不依赖任何尚未合入本分支的 DATA-24 工具。
 */
export function normalizeManualReviewAnswer(optionsRaw: any, raw: any): { ok: true, value: string, choice: boolean } | { ok: false, error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'verifiedAnswer 必须是字符串' }
  const input = raw.trim()
  if (!input) return { ok: false, error: '人工核对后的答案不能为空' }
  let options: any = optionsRaw
  if (typeof optionsRaw === 'string') {
    try { options = optionsRaw.trim() ? JSON.parse(optionsRaw) : {} } catch { options = null }
  }
  let keys: string[] = []
  if (Array.isArray(options)) {
    keys = options.map((o: any) => String((o && (o.key ?? o.label)) || '').trim().toUpperCase()).filter(Boolean)
  } else if (options && typeof options === 'object') {
    keys = Object.keys(options).map(k => k.trim().toUpperCase()).filter(Boolean)
  }
  if (keys.length >= 2 && keys.every(k => /^[A-Z]$/.test(k))) {
    const available = new Set(keys)
    if (/^[A-Za-z]$/.test(input)) {
      const key = input.toUpperCase()
      return available.has(key) ? { ok: true, value: key, choice: true } : { ok: false, error: '答案不在本题的有效选项中' }
    }
    if (/^[A-Za-z]+$/.test(input)) {
      const letters = input.toUpperCase()
      if (new Set(letters).size !== letters.length || [...letters].sort().join('') !== letters) {
        return { ok: false, error: '多选题请按选项字母顺序填写且不要重复，例如 AB' }
      }
      if (![...letters].every(k => available.has(k))) return { ok: false, error: '答案包含本题不存在的选项，或题型不是按字母选择的客观题' }
      return { ok: true, value: letters, choice: true }
    }
    return { ok: false, error: '客观题请填写有效选项字母；多选按顺序填写，例如 AB' }
  }
  if (/^[A-Za-z]$/.test(input)) return { ok: false, error: '本题没有可核对的字母选项，不能保存为单选题答案；请填写完整文字答案' }
  return { ok: true, value: input, choice: false }
}

/** 判分时查当前库的权威，而不是信任客户端提交的 correctAnswer。 */
export function getPoolEffectiveAnswer(db: any, canonicalId: string): EffectivePoolAnswer | null {
  if (!db || !canonicalId) return null
  const r = db.prepare(
    `SELECT q.answer AS official_answer, COALESCE(${effectiveAnswerSql('q')}, q.answer) AS effective_answer,
       m.authority AS manual_authority, m.decided_at AS decided_at,
       CASE WHEN LENGTH(m.reviewed_options) > 0 THEN m.reviewed_options ELSE q.options END AS options
     FROM question q LEFT JOIN manual_review m ON m.canonical_id = q.canonical_id
       AND m.authority = 'local' AND m.status = 'confirmed'
     WHERE q.canonical_id = ?`,
  ).get(canonicalId) as any
  if (!r) return null
  const answer = String(r.effective_answer ?? '').trim()
  const checked = normalizeManualReviewAnswer(r.options, answer)
  return {
    officialAnswer: String(r.official_answer ?? ''),
    answer,
    authority: r.manual_authority === 'local' ? 'manual' : 'official',
    decidedAt: r.decided_at == null ? null : String(r.decided_at),
    // 历史人工结论即便与当前选项校验不再一致，仍以确认时的词法/字母集合鉴权判分；
    // 不借当前上游选项标签来重写用户确认的含义，也不让校验把已有结论降格为官方。
    isChoice: r.manual_authority === 'local' ? (checked.ok ? checked.choice : /^[A-Z]+$/.test(answer)) : (checked.ok && checked.choice),
    options: String(r.options ?? ''),
  }
}

/** SAVEPOINT 原子边界：顶层 RELEASE 即提交，嵌套时随外层事务一起提交或回滚。 */
function atomic<T>(db: any, fn: () => T): T {
  // SAVEPOINT 在最外层即提交；嵌套 withTx 时只合并，不能提前提交外层事务。
  const name = 'manual_review_atomic'
  db.exec('SAVEPOINT ' + name)
  try {
    const out = fn()
    db.exec('RELEASE ' + name)
    return out
  } catch (e) {
    try { db.exec('ROLLBACK TO ' + name) } catch { /* 保留原始错误 */ }
    try { db.exec('RELEASE ' + name) } catch { /* 保留原始错误 */ }
    throw e
  }
}

/**
 * 只写人工权威，并在同一事务里重算该题的抽题物化列。
 * `officialAnswer` 由调用方从库内原题读取，而非相信客户端回传。
 */
export function saveManualReview(
  db: any, canonicalId: string, officialAnswer: string, verifiedAnswer: string,
  decidedAt: string, q: { stem: string, options: string },
): { revision: number, isPlaceholder: number, isSingleChoice: number, decidedAt: string } {
  return atomic(db, () => {
    db.prepare(
      `INSERT INTO manual_review(canonical_id,official_answer,verified_answer,status,authority,decided_at,revision,reviewed_options)
       VALUES(?,?,?,'confirmed','local',?,1,?)
       ON CONFLICT(canonical_id) DO UPDATE SET
         official_answer=CASE WHEN manual_review.authority='local' AND manual_review.status='confirmed'
           THEN manual_review.official_answer ELSE excluded.official_answer END,
         verified_answer=excluded.verified_answer, status='confirmed', authority='local',
         decided_at=CASE WHEN manual_review.authority='local' AND manual_review.status='confirmed'
           AND manual_review.verified_answer IS excluded.verified_answer THEN manual_review.decided_at ELSE excluded.decided_at END,
         reviewed_options=CASE WHEN LENGTH(excluded.reviewed_options) > 0 THEN excluded.reviewed_options ELSE manual_review.reviewed_options END,
         revision=CASE WHEN manual_review.authority='local' AND manual_review.status='confirmed'
             AND manual_review.verified_answer IS excluded.verified_answer
           THEN manual_review.revision
           WHEN manual_review.authority='local' AND manual_review.status='confirmed'
           THEN manual_review.revision + 1 ELSE 1 END`,
    ).run(canonicalId, officialAnswer, verifiedAnswer, decidedAt, String(q.options ?? ''))
    const probe = { stem: q.stem, options: q.options, answer: verifiedAnswer }
    const ph = kgIsPlaceholderQuestion(probe) ? 1 : 0
    const sc = kgIsSingleChoiceAnswerable(probe) ? 1 : 0
    db.prepare('UPDATE question SET is_placeholder=?, is_single_choice=? WHERE canonical_id=?').run(ph, sc, canonicalId)
    const row = db.prepare("SELECT revision,decided_at FROM manual_review WHERE canonical_id=? AND authority='local' AND status='confirmed'").get(canonicalId) as any
    return { revision: Number(row.revision), isPlaceholder: ph, isSingleChoice: sc, decidedAt: String(row.decided_at) }
  })
}

/**
 * 摄入可能重置物化列；重建提交前以人工答案为最终输入重算。
 * 只在调用方事务内执行；孤儿裁决无题可改，保留待未来同 ID 题出现时生效。
 */
export function reconcileManualReviewFlags(db: any): { matched: number, singleChoice: number } {
  const rows = db.prepare(
    `SELECT q.canonical_id, q.stem, q.options, m.reviewed_options, m.verified_answer
     FROM manual_review m JOIN question q ON q.canonical_id=m.canonical_id
     WHERE m.authority='local' AND m.status='confirmed'`,
  ).all() as any[]
  const update = db.prepare('UPDATE question SET is_placeholder=?, is_single_choice=? WHERE canonical_id=?')
  let singleChoice = 0
  for (const r of rows) {
    // 以人工确认时的选项原文为准；上游后来换选项标签不能反转人工结论的物理含义。
    const options = String(r.reviewed_options || '') || String(r.options || '')
    const probe = { stem: r.stem, options, answer: r.verified_answer }
    const checked = normalizeManualReviewAnswer(options, r.verified_answer)
    const sc = checked.ok && checked.choice && kgIsSingleChoiceAnswerable(probe) ? 1 : 0
    singleChoice += sc
    update.run(kgIsPlaceholderQuestion(probe) ? 1 : 0, sc, r.canonical_id)
  }
  return { matched: rows.length, singleChoice }
}

/**
 * v10 一次性迁移。认 relation REVIEWED 的上游证据（而非日期）识别派生行。
 * 无该证据的旧行完整隔离进 manual_review，但不授予人工确认权威。
 */
export function migrateManualReviewAuthority(db: any): { status: 'applied' | 'already-applied', keptUpstream: number, quarantined: number } {
  const done = db.prepare('SELECT ok FROM migration WHERE id=?').get(REVIEW_AUTHORITY_MIGRATION) as any
  if (done && Number(done.ok) === 1) return { status: 'already-applied', keptUpstream: 0, quarantined: 0 }
  return atomic(db, () => {
    const rows = db.prepare('SELECT canonical_id,official_answer,verified_answer,status,at FROM review ORDER BY canonical_id').all() as any[]
    const edges = db.prepare("SELECT src_id, evidence FROM relation WHERE rel_type='REVIEWED' AND src_kind='question' AND dst_kind='review' AND evidence IS NOT NULL").all() as any[]
    const upstream = new Set<string>()
    for (const edge of edges) {
      try {
        const ev = JSON.parse(String(edge.evidence || ''))
        if (ev && ev.src === 'naoku.review_verified') upstream.add(String(edge.src_id))
      } catch { /* 不是可证明的上游来源 */ }
    }
    const quarantine = db.prepare(
      `INSERT INTO manual_review(canonical_id,official_answer,verified_answer,status,authority,decided_at,revision)
       VALUES(?,?,?,'unattributed','legacy_unattributed',?,0)
       ON CONFLICT(canonical_id) DO NOTHING`,
    )
    const remove = db.prepare('DELETE FROM review WHERE canonical_id=?')
    let keptUpstream = 0
    let quarantined = 0
    for (const r of rows) {
      const id = String(r.canonical_id || '')
      if (!id || upstream.has(id)) { if (upstream.has(id)) keptUpstream++; continue }
      quarantine.run(id, String(r.official_answer ?? ''), String(r.verified_answer ?? ''), String(r.at ?? ''))
      remove.run(id)
      quarantined++
    }
    db.prepare(
      'INSERT INTO migration(id,applied_at,ok,detail) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET applied_at=excluded.applied_at,ok=1,detail=excluded.detail',
    ).run(REVIEW_AUTHORITY_MIGRATION, new Date().toISOString(), 1, JSON.stringify({ keptUpstream, quarantined }))
    return { status: 'applied' as const, keptUpstream, quarantined }
  })
}
