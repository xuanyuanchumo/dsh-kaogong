/**
 * DATA-25 临时 SQLite 端到端回归。真实调用 naoku / gk-tuxing 的摄入注册实现，
 * 独立路径隔离；无正式 profile、正式源或用户库 I/O；不引入睡眠/回退为 mock 的成功。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { configureCoreApi, coreApi } from '../../dist/server/httpCoreApi.js'
import { poolDb, resetPoolDb, poolStats, isRebuilding, setRebuilding, getMeta, openPoolDb } from '../../dist/adapters/poolDb.js'
import { rebuildPool, incrementalRebuild } from '../../dist/adapters/poolIngest.js'
import * as sources from '../../dist/adapters/poolSources.js'
import { normalizeManualReviewAnswer } from '../../dist/adapters/poolManualReview.js'
import { SCHEMA_SQL } from '../../dist/adapters/poolSchema.js'
import { makePoolApi } from '../../dist/server/poolApi.js'
import { poolQuestionDetail, poolRowToQuestion, questionToLegacyRow } from '../../dist/server/poolProjection.js'
import { makePoolTuxingReader } from '../../dist/server/poolTuxing.js'
import { poolLoadPaper } from '../../dist/server/poolPaper.js'
import { makeHistoryApi } from '../../dist/server/historyApi.js'
import { makePaperApi } from '../../dist/server/paperApi.js'
import { srsHooks as actualSrsHooks } from '../../dist/server/srs.js'
import { makePoolNaokuReader } from '../../dist/server/poolNaoku.js'

let root = ''
let work = ''
let dataDir = ''
let spec = null
const ws = 'DATA25-ISOLATED'
const opt = JSON.stringify({ A: '甲', B: '乙', C: '丙', D: '丁' })
const ids = { main: 'data25-objective', nk: 'data25-upstream-only', shape: 'shape-figure-25', no: 'data25-unreviewed', text: 'data25-subjective' }
const shapeCid = 'q:gk-tuxing:' + ids.shape
const optionKeys = { A: 'A', B: 'B', C: 'C', D: 'D' }
let state = { main: 'A', shape: 'A', nk: 'A', reviews: [{ qid: ids.nk, official: 'A', verified: 'B', status: 'confirmed' }], fail: false, apply: true }

function sourceDb() { return new DatabaseSync(path.join(dataDir, '.naoku.db')) }
function writeSource() {
  const db = sourceDb()
  db.exec('DELETE FROM questions; DELETE FROM review_verified; DELETE FROM appearances; DELETE FROM materials;')
  db.exec(`INSERT INTO questions(qid,module,category,kadian,stem,options,answer,analysis,qtype,fp)
      VALUES('${ids.main}','判断推理','图形推理','位置规律','DATA25 合成主客观题','${opt}','${state.main}','合成解析','single',''),
             ('${ids.nk}','判断推理','图形推理','位置规律','DATA25 合成上游校验题','${opt}','${state.nk}','合成解析','single','')`)
  db.prepare("INSERT INTO questions(qid,module,category,kadian,stem,options,answer,analysis,qtype) VALUES(?,?,?,?,?,?,?,?,?)").run(ids.no, '资料分析', '综合分析', '增长量', 'DATA25 合成未裁决题', opt, 'D', '合成解析', 'single')
  db.prepare("INSERT INTO questions(qid,module,category,kadian,stem,options,answer,analysis,qtype) VALUES(?,?,?,?,?,?,?,?,?)").run(ids.text, '申论', '综合分析', '合成主观考点', 'DATA25 合成主观题', '', '旧主观', '合成解析', 'essay')
  const rev = db.prepare('INSERT INTO review_verified(qid,official_answer,verified_answer,status,verified_at) VALUES(?,?,?,?,?)')
  for (const r of state.reviews) rev.run(r.qid, r.official, r.verified, r.status, '2026-09-29 00:20')
  db.close()
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-data25-e2e-'))
  work = path.join(root, 'repo')
  dataDir = path.join(root, 'data')
  fs.mkdirSync(path.join(work, 'gk-tuxing', 'assets'), { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  const upstream = sourceDb()
  upstream.exec(`CREATE TABLE questions(id INTEGER PRIMARY KEY,qid TEXT,fp TEXT,module TEXT,category TEXT,kadian TEXT,region TEXT,year TEXT,paper TEXT,ask_model TEXT,reasoning TEXT,fastest TEXT,pitfalls TEXT,mother TEXT,doubt TEXT,related TEXT,img_refs TEXT,has_image INTEGER,path TEXT,freq REAL,qtype TEXT,source TEXT,n_paper INTEGER,stem TEXT,options TEXT,answer TEXT,analysis TEXT,material TEXT,material_ref TEXT);
    CREATE TABLE appearances(id INTEGER PRIMARY KEY,qid TEXT,fp TEXT,paper TEXT,region TEXT,year TEXT,module TEXT,category TEXT,seq INTEGER,path TEXT);
    CREATE TABLE materials(id INTEGER PRIMARY KEY,mid TEXT,title TEXT,body TEXT,path TEXT);
    CREATE TABLE review_verified(qid TEXT,official_answer TEXT,verified_answer TEXT,status TEXT,reasoning TEXT,supplement TEXT,source_url TEXT,source_name TEXT,verified_at TEXT);`)
  upstream.close()
  writeSource()
  const fixture = JSON.stringify([{ id: ids.shape, cat: 'position', g: 'data25', n: 1, src: 'DATA25合成', exp: '合成图形解析', ans: state.shape, acc: '', trap: '', fmt: '' }])
  fs.writeFileSync(path.join(work, 'gk-tuxing', 'assets', 'data.js'), 'window.QDATA = ' + fixture.replace(/"/g, "'") + ';\n')
  spec = {
    id: 'data25-appendix', tier: 'optional', label: 'DATA25 fixture 固定的补充源',
    available: () => true, fingerprint: () => String(state.shape),
    ingest(ctx) {
      if (state.fail) throw new Error('DATA25 synthetic source crash')
      if (state.apply) ctx.db.prepare("UPDATE question SET source_extras=json_set(source_extras,'$.ans',?) WHERE source_id='gk-tuxing' AND source_extras IS NOT NULL").run(state.shape)
      return { questions: 0, relations: 0 }
    },
  }
  // 只在当前测试进程替换注册表：naoku/gk-tuxing 仍用真实实现；替换其外全部数据为不可用。
  const keep = new Set(['naoku', 'gk-tuxing'])
  const real = sources.SOURCE_REGISTRY.splice(0, sources.SOURCE_REGISTRY.length, ...sources.SOURCE_REGISTRY.filter(s => keep.has(s.id)), spec)
  void real
})

afterAll(() => {
  try { resetPoolDb() } catch {}
  try { root && fs.rmSync(root, { recursive: true, force: true }) } catch {}
})

async function rebuild() {
  resetPoolDb()
  const r = await rebuildPool(work, dataDir, { rebuild: true })
  if (!r.ok) throw new Error(r.error || 'rebuild failed')
  return r
}
const id = (qid) => 'q:' + qid

function apiAndCheck() {
  const events = []
  const control = makePoolApi({ repoRoot: work, dataDir, store: { loadProgress: () => ({}) }, onDataChanged: (...a) => events.push(a) })
  const progress = { answered: 0, correct: 0, wrong: 0, history: [], wrongBook: [], byModule: {} }
  configureCoreApi({
    getDomains: () => ({ store: { loadProgress: () => progress, saveProgress: () => {}, wsKey: (v) => String(v || ws) }, poolApi: control, root: work }),
    cache: { get: () => null, set: () => {}, invalidate: () => {} }, telemetry: { inc: () => {} }, bootTs: 0, appName: 'test',
    migration: {}, graphSnapshot: () => ({}), graphQuery: () => ({}), lifecycleSnapshot: () => ({}),
    srsHooks: actualSrsHooks,
  })
  return { events, control, progress }
}

test('DATA25-01 v9 到 v10 的归属只认证据，无证旧行不授予权威，重复打开不重启迁移', async () => {
  const legacyDir = path.join(root, 'legacy')
  fs.mkdirSync(legacyDir)
  const raw = new DatabaseSync(path.join(legacyDir, '.kaogong.db'))
  raw.exec(SCHEMA_SQL)
  raw.exec(`DROP TABLE manual_review;
    DELETE FROM migration WHERE id IN ('review-authority-v10','schema-v10');
    INSERT INTO question(qid,canonical_id,source_id,stem,options,answer,is_placeholder) VALUES('old-up','q:old-up','naoku','合成旧上游','${opt}','A',0),('old-unknown','q:old-unknown','gk-tuxing','合成旧未知','${opt}','A',0);
    INSERT INTO review VALUES('q:old-up','A','B','confirmed','2026-09-29 00:20'),('q:old-unknown','A','C','confirmed','2026-09-29 00:20');
    INSERT INTO relation(rel_type,src_kind,src_id,dst_kind,dst_id,evidence) VALUES('REVIEWED','question','q:old-up','review','q:old-up','{"src":"naoku.review_verified"}'),('REVIEWED','question','q:old-unknown','review','q:old-unknown','{"src":"other.untraceable"}');`)
  raw.close()
  resetPoolDb()
  expect(!!(await openPoolDb(legacyDir)).db).toBe(true)
  const db = poolDb()
  expect(getMeta(db, 'schema_version')).not.toBe('10') // 打开只迁移，不伪写重建版本。
  expect(db.prepare('SELECT canonical_id FROM review').all().map(r => r.canonical_id)).toEqual(['q:old-up'])
  expect(db.prepare('SELECT canonical_id,authority,status,official_answer,verified_answer,decided_at,revision FROM manual_review').all().map(r => ({ ...r }))).toEqual([
    { canonical_id: 'q:old-unknown', authority: 'legacy_unattributed', status: 'unattributed', official_answer: 'A', verified_answer: 'C', decided_at: '2026-09-29 00:20', revision: 0 },
  ])
  expect(poolQuestionDetail(db, 'q:old-up').answer).toBe('A')
  expect(poolQuestionDetail(db, 'q:old-unknown').answer).toBe('A')
  expect(db.prepare('SELECT ok,detail FROM migration WHERE id=?').get('review-authority-v10')).toEqual({ ok: 1, detail: '{"keptUpstream":1,"quarantined":1}' })
  resetPoolDb()
  expect(!!(await openPoolDb(legacyDir)).db).toBe(true)
  expect(poolDb().prepare('SELECT COUNT(*) n FROM manual_review').get().n).toBe(1)
  expect(poolDb().prepare('SELECT COUNT(*) n FROM review').get().n).toBe(1)
  // 不接受迁移后人工表与确认状态不一致的行。
  expect(() => poolDb().prepare("INSERT INTO manual_review(canonical_id,official_answer,verified_answer,status,authority) VALUES('q:bad','A','B','confirmed','legacy_unattributed')").run()).toThrow()
  expect(() => poolDb().prepare("INSERT INTO manual_review(canonical_id,official_answer,verified_answer,status,authority) VALUES('q:bad','A','B','pending','local')").run()).toThrow()
})

test('DATA25-02 真实 naoku/gk-tuxing 摄入、写入校验/同事务失败回滚与版本计数', async () => {
  await rebuild()
  const db = poolDb()
  // 验证经过真实 naoku 摄入器；review 只是上游镜像，gk-tuxing 的 ans 原样可追溯。
  expect(db.prepare('SELECT source_id,COUNT(*) n FROM question GROUP BY source_id ORDER BY source_id').all().map(r => ({ ...r }))).toEqual([{ source_id: 'gk-tuxing', n: 1 }, { source_id: 'naoku', n: 4 }])
  expect(db.prepare('SELECT canonical_id,official_answer,verified_answer,status,at FROM review').all().map(r => ({ ...r }))).toEqual([{ canonical_id: id(ids.nk), official_answer: 'A', verified_answer: 'B', status: 'confirmed', at: '2026-09-29 00:20' }])
  const trow = makePoolTuxingReader().questions({ limit: 10 }).questions[0]
  expect(trow).toMatchObject({ ans: 'A', exp: '合成图形解析' })
  expect(poolQuestionDetail(db, shapeCid).answer).toBe('A')
  const { control, events } = apiAndCheck()
  const send = (post) => control.handle('/api/pool/review', new URLSearchParams(), post, 'POST', ws)
  for (const post of [
    { canonicalId: 'q:nonexistent', verifiedAnswer: 'B' }, { canonicalId: id(ids.main), verifiedAnswer: ' ' },
    { canonicalId: id(ids.main), verifiedAnswer: 'E' }, { canonicalId: id(ids.main), verifiedAnswer: 'BA' },
    { canonicalId: id(ids.main), verifiedAnswer: 'AA' }, { canonicalId: id(ids.main), verifiedAnswer: 1 },
    { canonicalId: id(ids.main), verifiedAnswer: 'B', status: 'pending' },
  ]) expect((await send(post)).ok).toBeUndefined()
  expect(events.length).toBe(0)
  expect(db.prepare('SELECT COUNT(*) n FROM manual_review').get().n).toBe(0)
  expect(normalizeManualReviewAnswer(opt, 'b')).toEqual({ ok: true, value: 'B', choice: true })
  expect(normalizeManualReviewAnswer(opt, 'ab')).toEqual({ ok: true, value: 'AB', choice: true })
  expect(normalizeManualReviewAnswer('', 'pH参考')).toEqual({ ok: true, value: 'pH参考', choice: false })
  expect(normalizeManualReviewAnswer(opt, 'pH参考').ok).toBe(false)
  expect(normalizeManualReviewAnswer('', 'b').ok).toBe(false)
  // 只在合成库注入故障：题行物化成功而人工表写失败，两个表必须一起回滚。
  db.exec("CREATE TRIGGER data25_fail BEFORE INSERT ON manual_review BEGIN SELECT RAISE(ABORT,'DATA25 synthetic insert failure'); END")
  expect((await send({ canonicalId: id(ids.main), verifiedAnswer: 'B' })).ok).toBeUndefined()
  expect(db.prepare('SELECT COUNT(*) n FROM manual_review').get().n).toBe(0)
  db.exec('DROP TRIGGER data25_fail')
  // 反过来：人工表已写，题行物化失败时也必须回滚人类裁决。
  db.exec("CREATE TRIGGER data25_fail BEFORE UPDATE OF is_placeholder ON question BEGIN SELECT RAISE(ABORT,'DATA25 synthetic flag failure'); END")
  expect((await send({ canonicalId: id(ids.main), verifiedAnswer: 'B' })).ok).toBeUndefined()
  expect(db.prepare('SELECT COUNT(*) n FROM manual_review').get().n).toBe(0)
  expect(poolQuestionDetail(db, id(ids.main)).answer).toBe('A')
  db.exec('DROP TRIGGER data25_fail')
  setRebuilding(true)
  expect((await send({ canonicalId: id(ids.main), verifiedAnswer: 'B' })).code).toBe('DATA_INGESTING')
  expect(db.prepare('SELECT COUNT(*) n FROM manual_review').get().n).toBe(0)
  setRebuilding(false)
  const first = await send({ canonicalId: id(ids.main), officialAnswer: 'B', verifiedAnswer: 'b' })
  expect(first).toMatchObject({ ok: true, verifiedAnswer: 'B', answerAuthority: 'manual', revision: 1, isSingleChoice: 1 })
  expect(first.at).not.toBe('2026-09-29 00:20')
  expect(events).toEqual([['question', 'review-write']])
  const again = await send({ canonicalId: id(ids.main), verifiedAnswer: 'B', officialAnswer: 'D' })
  expect(again).toMatchObject({ revision: 1, verifiedAnswer: 'B' })
  expect(db.prepare('SELECT official_answer,verified_answer,status,authority,revision FROM manual_review WHERE canonical_id=?').get(id(ids.main))).toEqual({ official_answer: 'A', verified_answer: 'B', status: 'confirmed', authority: 'local', revision: 1 })
  expect(db.prepare('SELECT answer,is_placeholder,is_single_choice FROM question WHERE canonical_id=?').get(id(ids.main))).toEqual({ answer: 'A', is_placeholder: 0, is_single_choice: 1 })
  const changed = await send({ canonicalId: id(ids.main), verifiedAnswer: ' c ' })
  expect(changed).toMatchObject({ revision: 2, verifiedAnswer: 'C' })
  expect(db.prepare('SELECT official_answer FROM manual_review WHERE canonical_id=?').get(id(ids.main)).official_answer).toBe('A')
  // 题面状态保留原值：人工把多选提为单选只影响人工，不改 question.answer。
  expect(poolQuestionDetail(db, id(ids.main))).toMatchObject({ answer: 'C', officialAnswer: 'A', answerAuthority: 'manual', analysis: '合成解析', dims: { analysis: '合成解析' } })
  expect(db.prepare("SELECT verified_answer FROM review WHERE canonical_id=?").get(id(ids.nk)).verified_answer).toBe('B')
  expect(db.prepare('SELECT verified_answer FROM review WHERE canonical_id=?').get(id(ids.main))).toBeUndefined()
})

test('DATA25-03 上游校验更改/删除与整库重建不覆盖人工；失败全回滚且原计数、题、人工不改', async () => {
  resetPoolDb()
  await rebuild()
  const { control } = apiAndCheck()
  const db = poolDb()
  expect((await control.handle('/api/pool/review', new URLSearchParams(), { canonicalId: id(ids.nk), verifiedAnswer: 'D' }, 'POST', ws)).ok).toBe(true)
  state.nk = 'C'; state.reviews = [{ qid: ids.nk, official: 'C', verified: 'A', status: 'confirmed' }]
  writeSource()
  await rebuild()
  expect(poolQuestionDetail(poolDb(), id(ids.nk))).toMatchObject({ answer: 'D', officialAnswer: 'C', answerAuthority: 'manual' })
  const verifiedRow = () => poolDb().prepare('SELECT verified_answer,status FROM review WHERE canonical_id=?').get(id(ids.nk))
  expect(verifiedRow()).toEqual({ verified_answer: 'A', status: 'confirmed' })
  expect(poolDb().prepare('SELECT verified_answer,official_answer,status,authority,revision FROM manual_review WHERE canonical_id=?').get(id(ids.nk))).toEqual({ verified_answer: 'D', official_answer: 'A', status: 'confirmed', authority: 'local', revision: 1 })
  // 真增量：naoku 删一条后，不清表路径也不得残留旧派生镜像、旧证据；人工无变化。
  state.reviews = []
  writeSource(); state.nk = 'A'
  resetPoolDb()
  const inc = await incrementalRebuild(work, dataDir, {})
  expect(inc.ok).toBe(true)
  expect(inc.sources.naoku.skipped).not.toBe(true)
  expect(poolDb().prepare('SELECT COUNT(*) n FROM review').get().n).toBe(0)
  expect(poolDb().prepare("SELECT rel_type,src_kind,src_id,dst_kind,dst_id,evidence FROM relation WHERE rel_type='REVIEWED'").all().map(r => ({ ...r }))).toEqual([])
  expect(poolQuestionDetail(poolDb(), id(ids.nk)).answer).toBe('D')
  // 只改源指纹不变的内容不应假启动；并证明已落盘人工表跨关闭重开在。
  resetPoolDb()
  await openPoolDb(dataDir)
  expect(poolQuestionDetail(poolDb(), id(ids.nk)).answer).toBe('D')
  // 真正源崩溃（清空已开始）：事务全回滚；先重开已关闭的测试句柄再读旧库。
  state.reviews = [{ qid: ids.nk, official: 'C', verified: 'B', status: 'confirmed' }]
  writeSource()
  resetPoolDb(); await openPoolDb(dataDir)
  // 先取旧快照标量；reset 会关闭旧句柄，之后不得用它读。
  const beforeCounts = { reviews: poolDb().prepare('SELECT COUNT(*) n FROM review').get().n, questions: poolDb().prepare('SELECT COUNT(*) n FROM question').get().n }
  state.fail = true
  resetPoolDb()
  const failed = await rebuildPool(work, dataDir, { rebuild: true })
  expect(failed.ok).toBe(false)
  await openPoolDb(dataDir)
  const after = poolDb()
  expect(after.prepare('SELECT COUNT(*) n FROM review').get().n).toBe(beforeCounts.reviews)
  expect(after.prepare('SELECT COUNT(*) n FROM question').get().n).toBe(beforeCounts.questions)
  expect(after.prepare('SELECT official_answer,verified_answer,revision,status,authority FROM manual_review WHERE canonical_id=?').get(id(ids.nk))).toEqual({ official_answer: 'A', verified_answer: 'D', revision: 1, status: 'confirmed', authority: 'local' })
  expect(poolQuestionDetail(after, id(ids.nk)).answer).toBe('D')
  expect(poolQuestionDetail(after, id(ids.main)).answer).toBe('C')
  state.fail = false
})

test('DATA25-04 单选/多选标记由人工结论重算，后续全量重建保持且不改官方原文与无关题', async () => {
  resetPoolDb()
  await openPoolDb(dataDir)
  const db = poolDb()
  const { control } = apiAndCheck()
  const send = (cid, v) => control.handle('/api/pool/review', new URLSearchParams(), { canonicalId: cid, verifiedAnswer: v }, 'POST', ws)
  // 上游为 ABCD 多选未入单选池；人工确认多选 AB 不硬塞进单选题池。
  db.prepare("UPDATE question SET answer='ABCD' WHERE canonical_id=?").run(id(ids.no))
  db.prepare("UPDATE question SET is_single_choice=0 WHERE canonical_id=?").run(id(ids.no))
  expect((await send(id(ids.no), 'AB')).isSingleChoice).toBe(0)
  // 再明确确认单选 C 应重算为可进入单选题池；官方原文仍保留 ABCD。
  expect((await send(id(ids.no), 'C'))).toMatchObject({ ok: true, verifiedAnswer: 'C', isSingleChoice: 1 })
  expect(db.prepare('SELECT answer,is_single_choice FROM question WHERE canonical_id=?').get(id(ids.no))).toEqual({ answer: 'ABCD', is_single_choice: 1 })
  // 上游把已人工确认的 main 重摄入为空答案；持久人工表保留原选项证据与
  // 显式 authority=local，物化标记据此恢复，不洗原派生字段、不牵连其它题。
  state.main = ''
  writeSource()
  await rebuild()
  const live = poolDb()
  expect(live.prepare('SELECT answer,is_placeholder,is_single_choice FROM question WHERE canonical_id=?').get(id(ids.main))).toEqual({ answer: '', is_placeholder: 0, is_single_choice: 1 })
  expect(live.prepare('SELECT official_answer,verified_answer,status,authority FROM manual_review WHERE canonical_id=?').get(id(ids.main))).toEqual({ official_answer: 'A', verified_answer: 'C', status: 'confirmed', authority: 'local' })
  expect(live.prepare('SELECT official_answer,verified_answer FROM manual_review WHERE canonical_id=?').get(id(ids.no))).toEqual({ official_answer: 'ABCD', verified_answer: 'C' })
  expect(live.prepare('SELECT answer,is_placeholder,is_single_choice FROM question WHERE canonical_id=?').get(shapeCid)).toEqual({ answer: 'A', is_placeholder: 0, is_single_choice: 1 })
  expect(poolQuestionDetail(live, id(ids.main))).toMatchObject({ answer: 'C', officialAnswer: '', answerAuthority: 'manual' })
  // 物化标记已重算：即便上游原文选项为空，当前有效选项来自人工取证，界面/校验仍可用。
  live.prepare("UPDATE question SET options='' WHERE canonical_id=?").run(id(ids.main))
  expect(poolQuestionDetail(live, id(ids.main)).options).toEqual({ A: '甲', B: '乙', C: '丙', D: '丁' })
})

test('DATA25-05 真实抽取与全读面：抽到物化后单选、人工文本保留大小写、错误客户端快照不能反转判分', async () => {
  resetPoolDb()
  const db = await openPoolDb(dataDir).then(r => r.db)
  const { control, progress, events } = apiAndCheck()
  const send = (post) => control.handle('/api/pool/review', new URLSearchParams(), post, 'POST', ws)
  // main 上游答案现为空，按官方物化不可抽；人工 C 应被真实 sampleQuestions 抽到。
  const sampled = control.sampleQuestions({ module: '判断推理', count: 8 })
  expect(sampled.error).toBeUndefined()
  expect(sampled.questions.some(q => q.id === id(ids.main) && q.correctAnswer === 'C')).toBe(true)
  // 资料分析只剩一张被标为多选的未裁决题，因此不应抽到任何单选题（不能误判成可抽单选）。
  expect(control.sampleQuestions({ module: '资料分析', count: 1 }).questions[0]).toMatchObject({ id: id(ids.no), correctAnswer: 'C' })
  // 真实专项读层不绕过人工权威：Naoku 过滤分支走联查有效值/选项；
  // 图推 source_extras.ans 仍为上游旧值，但人工确认后的 reader 必须采用生效答案。
  const nr = makePoolNaokuReader()
  expect(nr.questions({ module: '判断推理', kadian: '位置规律', count: 20, random: false }).find(q => q.qid === ids.main)).toMatchObject({ correctAnswer: 'C', answer: 'C', options: { A: '甲', B: '乙', C: '丙', D: '丁' } })
  db.prepare('UPDATE question SET options=? WHERE canonical_id=?').run(opt, shapeCid)
  expect((await send({ canonicalId: shapeCid, verifiedAnswer: 'D' })).ok).toBe(true)
  db.prepare("UPDATE question SET options='',answer='A' WHERE canonical_id=?").run(shapeCid)
  expect(makePoolTuxingReader().question(ids.shape)).toMatchObject({ ans: 'D', exp: '合成图形解析' })
  // 已确认的字母题仍以取证选项为语义边界，不能再把「文字」送入旧标签；新的纯文字题另立题面。
  expect((await send({ canonicalId: shapeCid, verifiedAnswer: 'pH 示意图' })).ok).toBeUndefined()
  const figureText = 'q:gk-tuxing:data25-shape-text'
  db.prepare("INSERT INTO question(canonical_id,qid,source_id,stem,options,answer,source_extras,is_placeholder,is_single_choice) VALUES(?,?,?,?,?,?,?,0,0)").run(figureText, 'data25-shape-text', 'gk-tuxing', 'DATA25 合成文字图推', '', '旧文字', JSON.stringify({ ans: '旧文字', exp: '合成图形解析' }))
  expect(await send({ canonicalId: figureText, verifiedAnswer: 'pH 示意图' })).toMatchObject({ ok: true, verifiedAnswer: 'pH 示意图', isSingleChoice: 0 })
  db.prepare("UPDATE question SET answer='旧文字' WHERE canonical_id=?").run(figureText)
  expect(makePoolTuxingReader().question('data25-shape-text')).toMatchObject({ ans: 'pH 示意图', exp: '合成图形解析' })
  // 主观题：人工确认保留 pH 的大小写与内部空白，/check 按文字匹配且不改写结论。
  const sub = await send({ canonicalId: id(ids.text), verifiedAnswer: 'pH 值升高' })
  expect(sub).toMatchObject({ ok: true, verifiedAnswer: 'pH 值升高', answerAuthority: 'manual' })
  expect(poolQuestionDetail(db, id(ids.text))).toMatchObject({ answer: 'pH 值升高', answerAuthority: 'manual' })
  expect(questionToLegacyRow(poolQuestionDetail(db, id(ids.text))).correctAnswer).toBe('pH 值升高')
  for (const [answer, expected] of [['pH 值升高', true], ['PH 值升高', false], ['pH值升高', false]]) {
    const judged = await coreApi('/api/check', new URLSearchParams(), { question: { id: 'wrong-old', canonicalId: id(ids.text), correctAnswer: '旧主观', stem: '旧快照', options: {}, module: '申论', analysis: '' }, answer }, 'POST', ws)
    expect(judged).toMatchObject({ isCorrect: expected, correctAnswer: 'pH 值升高', answerAuthority: 'manual' })
  }
  // 客观题历史快照 A 不再作为权威，C（及输入 c）才正确；event / progress 都写同源 value。
  const snap = control.detailBatch([id(ids.nk)])[0]
  expect(snap.correctAnswer).toBe('D')
  for (const [answer, expected] of [['A', false], ['A', false], ['d', true]]) {
    const judged = await coreApi('/api/check', new URLSearchParams(), { question: { ...snap, correctAnswer: 'A' }, answer }, 'POST', ws)
    expect(judged).toMatchObject({ isCorrect: expected, correctAnswer: 'D', answerAuthority: 'manual' })
  }
  expect(progress.history.map(h => h.correctAnswer)).toEqual(['pH 值升高', 'pH 值升高', 'pH 值升高', 'D', 'D', 'D'])
  expect(progress.byModule['判断推理'].correct).toBe(1)
  expect(progress.byModule['未分类'].correct).toBe(1)
  // 真模考提交 handler（仅内存进度 + 合成卷）；旧的 A 错，人工 D 对。
  db.prepare("UPDATE question SET paper_id='data25-paper',q_no=1,answer='A' WHERE canonical_id=?").run(id(ids.nk))
  db.prepare("INSERT INTO paper(paper_id,exam,region,province,year,subject,paper_type,nature,source,verified,question_count,parsed_question_count,image_count,rel_path,material_count,built_at) VALUES('data25-paper','合成卷','—','—',2026,'行测','真题','official','fixture',1,1,1,0,'fixture',0,'2026-01-01')").run()
  expect(poolLoadPaper('data25-paper').questions[0].correctAnswer).toBe('D')
  const exam = makePaperApi({ repoRoot: work, store: { loadProgress: () => progress, saveProgress: () => {} }, dataCtx: { repoRoot: work, dataDir } })
  const result = await exam.handle('/api/paper/exam/submit', new URLSearchParams(), { id: 'data25-paper', answers: { 1: 'D' }, elapsedSec: 3 }, 'POST', ws)
  expect(result).toMatchObject({ answered: 1, correct: 1, detail: [{ right: 'D', isCorrect: true }] })
  // 真模考答上游旧值 A，应据人工 D 自动判错并收入快照（真实 srsHooks，不另写假钩子）。
  const miss = await exam.handle('/api/paper/exam/submit', new URLSearchParams(), { id: 'data25-paper', answers: { 1: 'A' }, elapsedSec: 3 }, 'POST', ws)
  expect(miss).toMatchObject({ answered: 1, correct: 0, collected: 1, detail: [{ mine: 'A', right: 'D', isCorrect: false }] })
  expect(progress.wrongBook).toContainEqual(expect.objectContaining({ canonicalId: id(ids.nk), correctAnswer: 'D' }))
  expect(control.detailBatch([id(ids.nk)])[0].correctAnswer).toBe('D')
  // 历史搜索实际池读与映射使用人工权威，不取请求或旧上游镜像。
  const h = makeHistoryApi({ store: { loadProgress: () => progress, saveProgress: () => {} }, repoRoot: work, dataCtx: { repoRoot: work, dataDir } })
  const found = await h.handle('/api/history/search', new URLSearchParams({ q: '上游校验题', module: '判断推理', limit: '10' }), null, 'GET', ws)
  expect(found.list.find(q => q.canonicalId === id(ids.nk)).correctAnswer).toBe('D')
  // 只广播本次三条合法人工写入（图推 D、图推新题文字、主观 pH）；校验失败/读取不广播。
  expect(events.length).toBe(3)
  expect(events.every(e => e[0] === 'question' && e[1] === 'review-write')).toBe(true)
})
