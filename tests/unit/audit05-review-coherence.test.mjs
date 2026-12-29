/**
 * AUDIT-05 回归：旧进度镜像、错题收集/回读、池投影与回炉统一服从人工有效答案和富选项规范形状。
 * 内存 SQLite 及独立临时数据根，不访问真实数据；v9 最小夹具无 question_review 表应原样可写。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const { mirrorProgressToDb, readProgressFromDb } = await import('../../dist/adapters/poolProgressMirror.js')
const { saveQuestionReview, readQuestionReview, effectiveQuestionForReview } = await import('../../dist/adapters/questionReview.js')
const poolDbMod = await import('../../dist/adapters/poolDb.js')
const { upsertWrongEntry, readWrongBook } = await import('../../dist/server/reviewStore.js')
const { SCHEMA_SQL } = await import('../../dist/adapters/poolSchema.js')

const rich = [{ key: 'A', letter: 'A', html: '【图:kgimg://x.png】' }, { key: 'B', label: '乙' }]
const norm = { A: '【图:kgimg://x.png】', B: '乙' }
const seed = (db, ws = 's1', sig = 'w1', answer = 'A', options = rich, canonicalId = 'q:one') => db.prepare(
  'INSERT INTO wrong_book(ws,sig,canonical_id,module,stem,options,correct_answer,analysis,wrong_count,box,consecutive,mastered,last_at,updated_at,origin_batch) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
).run(ws, sig, canonicalId, '判断推理', '旧题干', JSON.stringify(options), answer, '旧解析', 1, 2, 1, 0, 123, '2026-01-01', 'batch-1')
let dir = null, realDb = null
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit05-'))
  realDb = (await poolDbMod.openPoolDb(dir)).db
  expect(poolDbMod.poolDb(), '隔离池未打开').toBeTruthy()
})
afterAll(() => {
  try { poolDbMod.resetPoolDb() } catch {}
  try { dir && fs.rmSync(dir, { recursive: true, force: true }) } catch {}
})

test('AUDIT05-REVIEW-01 缺表旧镜像仍成功：富选项规范，既有/新增/回读不抛也不改入参', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE wrong_book(ws TEXT, sig TEXT, canonical_id TEXT, module TEXT, type TEXT, stem TEXT, options TEXT, correct_answer TEXT,
    analysis TEXT, wrong_count INTEGER, box INTEGER, consecutive INTEGER, mastered INTEGER, last_at INTEGER, source TEXT, exam TEXT, year TEXT, paper_file TEXT,
    group_material TEXT, group_material_no INTEGER, updated_at TEXT, kadian TEXT, dims TEXT, first_at INTEGER, lapses INTEGER,
    srs_due_at INTEGER, last_result TEXT, historical INTEGER, origin_batch TEXT, PRIMARY KEY(ws,sig));
    CREATE TABLE user_kv(ws TEXT, domain TEXT, k TEXT, v TEXT, updated_at TEXT, PRIMARY KEY(ws,domain,k));`)
  seed(db)
  try {
    const snapshot = { wrongBook: [{ sig: 'w1', module: '判断推理', stem: '旧题干', options: rich, correctAnswer: 'A', analysis: '旧解析', wrongCount: 3, box: 2, consecutive: 1, lastAt: 123 }] }
    const result = mirrorProgressToDb(db, 's1', snapshot)
    expect(result.ok).toBe(true); expect(result.wrongRows).toBe(1)
    expect(db.prepare("SELECT correct_answer a, options o FROM wrong_book WHERE ws='s1'").get()).toEqual({ a: 'A', o: JSON.stringify(norm) })
    expect(snapshot.wrongBook[0].options).toBe(rich)
    const read = readProgressFromDb(db, 's1')
    expect(read.wrongBook[0].options).toEqual(norm)
  } finally { db.close() }
})

test('AUDIT05-REVIEW-02 人工答案覆盖各 ws 镜像回读、迟到错题入队、JSON 回退，不改 JSON 快照且异题不串', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(SCHEMA_SQL)
  for (const t of ['app_setting','asset','entity_attr','import_batch','import_item','ingest_job','knowledge','material','paper_material','paper','practice_session','question_source','relation','review','search_event','snapshot','study_event','user_kv','question_analysis','wrong_book','question_review','question']) {
    try { db.exec(`DELETE FROM "${t}"`) } catch { /* FTS 虚表单独重建；主业务表未建即抛，不应吞 */ }
  }
  db.prepare("INSERT INTO question(canonical_id,stem,options,answer) VALUES(?,?,?,?)").run('q:one', '旧题干', JSON.stringify(rich), 'A')
  seed(db, 's1'); seed(db, 's2', 'w2'); seed(db, 's1', 'other', 'D', { A: '甲', B: '乙', C: '丙', D: '丁' })
  db.prepare("UPDATE wrong_book SET canonical_id='q:other' WHERE sig='other'").run()
  try {
    const saved = saveQuestionReview(db, { canonicalId: 'q:one', verifiedAnswer: ' c ' })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    expect(saved.record.officialAnswer).toBe('A'); expect(saved.record.verifiedAnswer).toBe('C')
    expect(db.prepare('SELECT COUNT(*) c FROM question_review').get().c).toBe(1)
    for (const ws of ['s1', 's2']) expect(db.prepare('SELECT correct_answer a, options o FROM wrong_book WHERE ws=? AND canonical_id=?').get(ws, 'q:one')).toEqual({ a: 'C', o: JSON.stringify(norm) })
    expect(db.prepare("SELECT correct_answer a FROM wrong_book WHERE sig='other'").get().a).toBe('D')
    expect(db.prepare("SELECT is_single_choice s FROM question WHERE canonical_id='q:one'").get().s).toBe(1)
    // 镜像旧快照：字段新值进入，但答案仍为 C，且快照对象不被修改。
    const oldSnapshot = { wrongBook: [{ sig: 'w1', canonicalId: 'q:one', module: '判断推理', stem: '旧题干', options: rich, correctAnswer: 'A', analysis: '旧解析', wrongCount: 3, box: 2, consecutive: 1, lastAt: 125 }] }
    expect(mirrorProgressToDb(db, 's1', oldSnapshot).ok).toBe(true)
    expect(db.prepare("SELECT stem, options, correct_answer a, wrong_count n FROM wrong_book WHERE ws='s1' AND sig='w1'").get()).toEqual({ stem: '旧题干', options: JSON.stringify(norm), a: 'C', n: 3 })
    expect(oldSnapshot.wrongBook[0].correctAnswer).toBe('A')
    // 队列迟到：入队时携带旧题目快照，执行时仍读出 C，不以旧 JSON 覆盖。
    expect(upsertWrongEntry('s1', { ...oldSnapshot.wrongBook[0], sig: 'w1', options: rich, wrongCount: 4 })).toBe(true)
    expect(db.prepare("SELECT correct_answer a, options o FROM wrong_book WHERE ws='s1' AND sig='w1'").get()).toEqual({ a: 'C', o: JSON.stringify(norm) })
    // 回读的增量保护：队列在旧行已写完后再携旧答案重放，库行仍为 C 而 JSON 输入保持 A。
    const read = readProgressFromDb(db, 's1')
    expect(read.wrongBook.find(w => w.sig === 'w1').correctAnswer).toBe('C')
    expect(db.prepare("SELECT correct_answer a FROM wrong_book WHERE ws='s1' AND sig='w1'").get().a).toBe('C')
    expect(oldSnapshot.wrongBook[0].correctAnswer).toBe('A')
    expect(effectiveQuestionForReview(db, { canonicalId: 'q:other', correctAnswer: 'D' }).correctAnswer).toBe('D')
    // 判分/回炉读侧对带 canonicalId / 仅 id / 空白 canonicalId 及无裁决题都给精确投影，不改调用方。
    for (const alias of [{ canonicalId: 'q:one' }, { id: 'q:one' }, { canonicalId: '', id: 'q:one' }]) {
      const input = { ...alias, correctAnswer: 'A', answer: 'A' }
      const effective = effectiveQuestionForReview(db, input)
      expect(effective.correctAnswer).toBe('C'); expect(effective.reviewed).toBe(true)
      expect(input.correctAnswer).toBe('A')
    }
    expect(effectiveQuestionForReview(db, { canonicalId: 'q:other', correctAnswer: 'D' }).correctAnswer).toBe('D')
    // 重建删除上游 question/review 后保留裁决；重放后可读 C。
  db.exec('DELETE FROM question'); db.exec('DELETE FROM review')
    expect(readQuestionReview(db, 'q:one').verifiedAnswer).toBe('C')
  } finally { db.close() }
})

test('AUDIT05-REVIEW-03 正式隔离库上回读/JSON回退/迟到入队保护人工值，富数组统一为对象；缺表只退原语义', () => {
  expect(realDb, '隔离池未就绪').toBeTruthy()
  const db = poolDbMod.poolDb()
  db.prepare("INSERT INTO question(canonical_id,stem,options,answer) VALUES(?,?,?,?)").run('q:audit-coherence', '真库夹具', JSON.stringify(rich), 'A')
  const ws = 'audit05-coherence-ws', other = 'audit05-coherence-other-ws'
  try {
    seed(db, ws, 'w1', 'A', rich, 'q:audit-coherence'); seed(db, other, 'w-same', 'A', rich, 'q:audit-coherence'); seed(db, ws, 'w-other', 'D', { A: '甲', B: '乙', C: '丙', D: '丁' }, 'q:audit-other')
    db.prepare("UPDATE wrong_book SET canonical_id='q:audit-other' WHERE sig='w-other'").run()
    const saved = saveQuestionReview(db, { canonicalId: 'q:audit-coherence', verifiedAnswer: ' c ' })
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    for (const w of [ws, other]) {
      const listed = readWrongBook(w)
      const got = listed.list.find(x => x.canonicalId === 'q:audit-coherence')
      // 对照当前生产池库（schema v9）缺 question_review 时无法投影；隔离正式 v10 库用真实保存路径。
      expect(listed.tier).toBe('db')
      expect(got, '隔离正式 v10 库回读须投影人工答案').toBeTruthy()
      expect(got.correctAnswer).toBe('C'); expect(got.options).toEqual(norm)
      const raw = db.prepare('SELECT correct_answer a, options o FROM wrong_book WHERE ws=? AND sig=? LIMIT 1').get(w, w === other ? 'w-same' : 'w1')
      expect(raw.a).toBe('C'); expect(JSON.parse(raw.o)).toEqual(norm)
    }
    expect(readWrongBook(ws).list.find(x => x.sig === 'w-other').correctAnswer).toBe('D')
    // 没有该 ws 库行 → JSON fallback 也必须看到全局裁决；options 规范化不修改 JSON 原对象。
    const jsonOnly = [{ sig: 'fallback', canonicalId: 'q:audit-coherence', module: '判断推理', stem: 's', options: rich, correctAnswer: 'A' }]
    const gotJson = readWrongBook('audit05-never-mirrored', jsonOnly)
    expect(gotJson.tier).toBe('json'); expect(gotJson.list[0].correctAnswer).toBe('C'); expect(gotJson.list[0].options).toEqual(norm)
    expect(jsonOnly[0].correctAnswer).toBe('A'); expect(jsonOnly[0].options).toBe(rich)
    // 正式库已有 question_review 后，旧 JSON 整本镜像 + 直接单条迟到仍保留个人裁决。
    const snap = { wrongBook: [{ sig: 'w1', canonicalId: 'q:audit-coherence', module: '判断推理', stem: '旧题干', options: rich, correctAnswer: 'A', analysis: '旧解析', wrongCount: 3, box: 2, consecutive: 1, lastAt: 125 }] }
    expect(mirrorProgressToDb(db, ws, snap).ok).toBe(true)
    expect(db.prepare("SELECT correct_answer a, options o FROM wrong_book WHERE ws=? AND sig='w1'").get(ws)).toEqual({ a: 'C', o: JSON.stringify(norm) })
    expect(upsertWrongEntry(ws, { ...snap.wrongBook[0], wrongCount: 4 })).toBe(true)
    expect(db.prepare("SELECT correct_answer a FROM wrong_book WHERE ws=? AND sig='w1'").get(ws).a).toBe('C')
    // 旧单条 API 仍同步回原调用方；镜像给出规范化、不可变的新视图。
    expect(mirrorProgressToDb(db, ws, { ...snap, answered: 4 }).ok).toBe(true)
    expect(readProgressFromDb(db, ws).wrongBook.find(w => w.sig === 'w1').correctAnswer).toBe('C')
    expect(readProgressFromDb(db, ws).wrongBook.find(w => w.sig === 'w1').options).toEqual(norm)
  } finally {
    for (const w of [ws, other]) db.prepare('DELETE FROM wrong_book WHERE ws=?').run(w)
    db.prepare('DELETE FROM question_review WHERE canonical_id=?').run('q:audit-coherence')
    db.prepare('DELETE FROM question WHERE canonical_id=?').run('q:audit-coherence')
  }
})
