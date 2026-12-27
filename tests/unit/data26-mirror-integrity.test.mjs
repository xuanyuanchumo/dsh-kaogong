/**
 * DATA-26：真实临时 SQLite + 真实进度文件，验证 JSON 权威与镜像边界。
 * 不打开生产数据根；外源的生成、故障触发仅在本测试私有目录。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { poolDb, openPoolDb, resetPoolDb, mirrorProgressToDb, readProgressFromDb, writeQueueSnapshot, writeQueueDepth, resetWriteQueueStats, enqueueUserWrite } from '../../dist/adapters/poolDb.js'
import { makeWsStore } from '../../dist/server/ws.js'
import { makeSrsApi } from '../../dist/server/srs.js'
import { kgSrsDueAt } from '../../dist/shared/kernel.js'
import { enqueueProgressMirror } from '../../dist/adapters/poolProgressMirror.js'
import { latestProgressRevision, progressSnapshotForRevision } from '../../dist/shared/progressRevision.js'

let root, dataDir, progressDir, store
const nextTurn = () => new Promise(r => setImmediate(r))
async function drainQueue() {
  for (let i = 0; i < 200; i++) {
    await nextTurn()
    if (writeQueueDepth() === 0) { await nextTurn(); await nextTurn(); if (writeQueueDepth() === 0) return }
  }
  throw new Error('DATA26 queue did not settle')
}
const w = (over = {}) => ({
  sig: 'd26-good', module: '判断推理', type: '单选', stem: 'DATA26合成题', options: { A: '甲', B: '乙' },
  correctAnswer: 'A', analysis: '合成解析', wrongCount: 2, box: 2, consecutive: 1, mastered: false,
  lastAt: 1000, source: 'naoku', exam: '合成卷', year: '2026', paperFile: 'd26.md',
  groupMaterial: '合成材料', groupMaterialNo: 1, canonicalId: 'q:data26-synthetic', kadian: '图形推理',
  dims: { kadian: '图形推理', reasoning: '合成推理' }, firstAt: 600, lapses: 3, srsDueAt: 2000,
  lastResult: 'wrong', historical: false, fromImport: 'd26-batch',
  ...over,
})
function snap(over = {}) {
  return { day: 4, answered: 7, correct: 3, wrong: 4, label: '合成备考', byModule: { '判断推理': { answered: 5, correct: 2 } },
    memory: { practice: { module: '判断推理', at: 100 } }, examRecords: [{ paperId: 'p-d26', rate: 60 }],
    essayRecords: [{ id: 'e-d26', score: 40 }], importBatches: { 'd26-batch': { at: 500, count: 1, source: '纸面' } },
    band: { note: '合成范围' }, wrongBook: [w()], ...over }
}
const row = (ws) => poolDb().prepare("SELECT sig,box,consecutive,mastered,wrong_count,lapses,last_result,historical,origin_batch,canonical_id,kadian,dims,first_at,srs_due_at FROM wrong_book WHERE ws=? ORDER BY sig").all(ws).map(r => ({ ...r }))
const kv = (ws) => poolDb().prepare("SELECT v FROM user_kv WHERE ws=? AND domain='progress' AND k='stats'").get(ws).v
const api = () => makeSrsApi({ repoRoot: root, store, pool: null })

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-data26-unit-'))
  dataDir = path.join(root, 'data'); progressDir = path.join(root, 'progress')
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(progressDir, { recursive: true })
  expect(!!(await openPoolDb(dataDir)).db).toBe(true)
  store = makeWsStore(progressDir)
})
afterAll(async () => {
  try { await drainQueue() } catch { /* 无法完成的部分不掩盖已发生断言 */ }
  try { resetPoolDb() } catch {}
  try { fs.rmSync(root, { recursive: true, force: true }) } catch {}
})

test('D26-01 坏条目不能让整笔镜像减损旧数据或伪报 ok；整快照原子回滚，修正后可更新', async () => {
  const db = poolDb(), ws = 'd26-atomic'
  expect(mirrorProgressToDb(db, ws, snap())).toMatchObject({ ok: true, wrongRows: 1, kvRows: 6 })
  const initial = row(ws), initialStats = kv(ws)
  // 不可 JSON 序列化的合成选项，制造真实的镜像序列化失败；不输出真实用户数据。
  const bad = w({ box: 3, wrongCount: 4, options: { A: 1n } })
  const result = mirrorProgressToDb(db, ws, snap({ day: 99, wrongBook: [bad, w({ sig: 'd26-second', box: 1 })] }))
  expect(result.ok, '不可存储的条目仍提交成功').toBe(false)
  expect(result).toMatchObject({ wrongRows: 0, kvRows: 0 })
  expect(String(result.error).toLowerCase()).toContain('wrongbook[0]')
  expect(row(ws), '失败的镜像把原先可表示的错题当成差集删掉或改了').toEqual(initial)
  expect(kv(ws), '失败快照的其它进度域与错题未原子回滚').toBe(initialStats)
  for (const malformed of [null, w({ sig: '' })]) {
    expect(mirrorProgressToDb(db, ws, snap({ day: 98, wrongBook: [malformed] })).ok).toBe(false)
    expect(row(ws)).toEqual(initial); expect(kv(ws)).toBe(initialStats)
  }
  expect(mirrorProgressToDb(db, ws, snap({ day: 98, wrongBook: null })).ok).toBe(false)
  expect(row(ws)).toEqual(initial); expect(kv(ws)).toBe(initialStats)
  // 合法空错题本仍是显式清空，不能把“无效列表”和“用户明确清空”混为一谈。
  const cleared = mirrorProgressToDb(db, ws, snap({ day: 5, wrongBook: [] }))
  expect(cleared).toMatchObject({ ok: true, wrongRows: 0, kvRows: 6 })
  expect(row(ws)).toEqual([])
  expect(JSON.parse(kv(ws)).day).toBe(5)
})

test('D26-02 数据库在中途约束失败要整笔回滚并报告失败，不能返回部分计数；嵌套事务可收敛', async () => {
  const db = poolDb(), ws = 'd26-rollback'
  expect(mirrorProgressToDb(db, ws, snap()).ok).toBe(true)
  const before = row(ws), beforeStats = kv(ws)
  db.exec("CREATE TRIGGER d26_fail_stats BEFORE UPDATE ON user_kv WHEN NEW.domain='progress' AND NEW.k='stats' BEGIN SELECT RAISE(ABORT,'d26 injected stats failure'); END")
  const failed = mirrorProgressToDb(db, ws, snap({ day: 11, wrongBook: [w({ mastered: true, box: 3, consecutive: 2, wrongCount: 5 })] }))
  expect(failed.ok).toBe(false)
  expect(failed).toMatchObject({ wrongRows: 0, kvRows: 0 })
  expect(typeof failed.error).toBe('string')
  expect(failed.error).not.toContain('d26 injected stats failure') // 不向业务层泄露 SQL/用户值
  expect(row(ws)).toEqual(before); expect(kv(ws)).toBe(beforeStats)
  db.exec('DROP TRIGGER d26_fail_stats')
  db.exec('BEGIN IMMEDIATE')
  try {
    expect(mirrorProgressToDb(db, ws, snap({ day: 12, label: '外层事务内镜像' }))).toMatchObject({ ok: true, wrongRows: 1, kvRows: 6 })
    db.exec('ROLLBACK')
  } catch (e) { try { db.exec('ROLLBACK') } catch {}; throw e }
  expect(row(ws), '嵌套事务的失败/回滚损坏外层旧数据').toEqual(before)
  expect(kv(ws)).toBe(beforeStats)
})

test('D26-03 JSON 真落盘才安排镜像；镜像失败计入 queue.failed 而非 done，下次保存可收敛', async () => {
  const db = poolDb(), ws = 'd26-file-queue'
  await drainQueue(); resetWriteQueueStats()
  expect(store.saveProgress(ws, snap({ wrongBook: [w({ box: 1, wrongCount: 1, mastered: false })] })), 'saveProgress 未返回持久化结果').toBe(true)
  await drainQueue()
  let q = writeQueueSnapshot()
  expect(q).toMatchObject({ done: 1, failed: 0, dropped: 0, depth: 0 })
  const normalized = store.wsKey(ws)
  expect(row(normalized)[0]).toMatchObject({ box: 1, wrong_count: 1, mastered: 0 })
  const filename = path.join(progressDir, normalized + '.json')
  expect(JSON.parse(fs.readFileSync(filename, 'utf8')).label).toBe('合成备考')
  db.exec("CREATE TRIGGER d26_fail_wrong BEFORE UPDATE OF box ON wrong_book BEGIN SELECT RAISE(ABORT,'d26 injected wrong failure'); END")
  const savedNew = snap({ day: 8, label: 'JSON已落盘镜像待恢复', wrongBook: [w({ box: 3, consecutive: 2, mastered: true, wrongCount: 5, lapses: 4, lastResult: 'mastered' })] })
  expect(store.saveProgress(ws, savedNew)).toBe(true)
  await drainQueue()
  q = writeQueueSnapshot()
  expect(q, '镜像失败被吞或错误计为 done，白盒仍显示健康').toMatchObject({ done: 1, failed: 1, dropped: 0, depth: 0, healthy: false })
  expect(String(q.degradedReason)).toContain('失败率')
  expect(JSON.parse(fs.readFileSync(filename, 'utf8')).day).toBe(8) // JSON 权威不受镜像失败影响
  expect(row(normalized)[0]).toMatchObject({ box: 1, mastered: 0 }) // 镜像保留最后成功快照，不写半笔
  db.exec('DROP TRIGGER d26_fail_wrong')
  expect(store.saveProgress(ws, snap({ day: 9, wrongBook: savedNew.wrongBook }))).toBe(true)
  await drainQueue()
  q = writeQueueSnapshot()
  expect(q).toMatchObject({ done: 2, failed: 1, dropped: 0, depth: 0, healthy: false }) // 历史失败仍可查
  expect(q.enqueued).toBe(q.done + q.failed + q.dropped + q.depth)
  expect(row(normalized)[0]).toMatchObject({ box: 3, mastered: 1, wrong_count: 5, lapses: 4, last_result: 'mastered' })
  expect(JSON.parse(kv(normalized)).day).toBe(9)
  // 不可 JSON 序列化的内存值不能进镜像，不能把上一个保存留下。
  expect(store.saveProgress(ws, snap({ day: 10, wrongBook: [w({ options: { A: 1n } })] }))).toBe(false)
  await drainQueue(); expect(q = writeQueueSnapshot()).toMatchObject({ done: 2, failed: 1 }) // 没排入新镜像
  expect(JSON.parse(fs.readFileSync(filename, 'utf8')).day).toBe(9)
  expect(row(normalized)[0].box).toBe(3)
  expect(fs.existsSync(filename)).toBe(true)
})

test('D26-04 错题本列表与统计同一读取权威：库可达读库、JSON 降级两者同源', async () => {
  const db = poolDb(), ws = 'd26-stats', srs = api()
  await drainQueue()
  expect(store.saveProgress(ws, snap({ wrongBook: [w({ box: 2, mastered: false })] }))).toBe(true)
  await drainQueue()
  const normalized = store.wsKey(ws)
  // 模拟单条 SRS 权威已更新到库，而尚未产生下一次整本镜像；/api/wrong 与 /api/stats 不得各说一套。
  db.prepare("UPDATE wrong_book SET mastered=1 WHERE ws=?").run(normalized)
  const list = srs('/api/wrong', new URLSearchParams(), null, 'GET', ws)
  expect(list).toMatchObject({ tier: 'db', summary: { open: 0, mastered: 1, total: 1 } })
  expect(srs('/api/stats', new URLSearchParams(), null, 'GET', ws).wrong, '/api/stats 仍用旧 JSON，和库读错题清单矛盾').toEqual(list.summary)
  resetPoolDb()
  const fallbackList = srs('/api/wrong', new URLSearchParams(), null, 'GET', ws)
  expect(fallbackList.tier).toBe('json')
  expect(srs('/api/stats', new URLSearchParams(), null, 'GET', ws).wrong).toEqual(fallbackList.summary)
  await new Promise(r => setTimeout(r, 25)); await drainQueue()
  expect(!!(await openPoolDb(dataDir)).db).toBe(true)
})

test('D26-05 已镜像字段的往返保真：byModule 及各错题增强列不丢失；重开后读取同一真实库', async () => {
  const ws = 'd26-roundtrip', db = poolDb(), p = snap({ wrongBook: [w()] })
  db.prepare("INSERT INTO user_kv(ws,domain,k,v,updated_at) VALUES(?,?,?,?,?)").run(ws, 'progress', 'main', '{"判断推理":{"answered":1}}', 'legacy')
  expect(mirrorProgressToDb(db, ws, p)).toMatchObject({ ok: true, wrongRows: 1, kvRows: 6 })
  const back = readProgressFromDb(db, ws)
  expect(db.prepare("SELECT COUNT(*) c FROM user_kv WHERE ws=? AND domain='progress' AND k='main'").get(ws).c, '成功镜像未清旧重复 byModule 行').toBe(0)
  expect(back).toMatchObject({ day: 4, answered: 7, correct: 3, wrong: 4, label: '合成备考' })
  expect(back.byModule, 'byModule 被错放在 progress 子对象').toEqual(p.byModule)
  for (const k of ['memory', 'examRecords', 'essayRecords', 'importBatches', 'band']) expect(back[k], '往返丢失域 '+k).toEqual(p[k])
  expect(back.wrongBook[0]).toMatchObject({ canonicalId: 'q:data26-synthetic', kadian: '图形推理', dims: { kadian: '图形推理', reasoning: '合成推理' },
    firstAt: 600, lapses: 3, srsDueAt: kgSrsDueAt(1000, 2), lastResult: 'wrong', historical: false, fromImport: 'd26-batch' })
  expect(readProgressFromDb(db, 'd26-never')).toBeNull()
  resetPoolDb()
  expect(!!(await openPoolDb(dataDir)).db).toBe(true)
  expect(readProgressFromDb(poolDb(), ws).wrongBook[0].canonicalId).toBe('q:data26-synthetic')
})

test('D26-06 修订镜像只消费登记快照：旧修订拒绝，成功消费后不能再排', async () => {
  const ws = 'd26-revision', key = store.wsKey(ws)
  await drainQueue()
  expect(store.saveProgress(ws, snap({ day: 2, wrongBook: [w({ box: 1, wrongCount: 1 })] }))).toBe(true)
  const rev1 = latestProgressRevision(key)
  expect(store.saveProgress(ws, snap({ day: 3, wrongBook: [w({ box: 3, wrongCount: 5, mastered: true })] }))).toBe(true)
  const rev2 = latestProgressRevision(key)
  await drainQueue()
  // 模拟较早保存的异步 import 晚到：只有旧修订号，不能携带自选快照覆盖较新落盘。
  expect(enqueueProgressMirror(key, rev1, poolDb)).toBe(false)
  await drainQueue()
  expect(JSON.parse(kv(key)).day).toBe(3)
  expect(row(key)[0]).toMatchObject({ box: 3, wrong_count: 5, mastered: 1 })
  // 一次真实保存的导入已消费 rev2；接口不接受调用者携带另一份快照，已消费的不能再次执行。
  expect(JSON.parse(kv(key)).day).toBe(3)
  expect(row(key)[0]).toMatchObject({ box: 3, wrong_count: 5, mastered: 1 })
  expect(progressSnapshotForRevision(key, rev2), '成功镜像后进程仍保留整份快照').toBeUndefined()
  expect(enqueueProgressMirror(key, rev2, poolDb), '已消费快照的迟到导入应无操作').toBe(false)
})

test('D26-07 真实 /api/wrong POST/remove 与 /api/stats 同源；镜像暂不可用时 JSON 已提交、之后收敛', async () => {
  const db = poolDb(), ws = 'd26-api-check', key = store.wsKey(ws), srs = api()
  await drainQueue(); resetWriteQueueStats()
  expect(store.saveProgress(ws, snap({ day: 1, answered: 0, correct: 0, wrong: 0, wrongBook: [] }))).toBe(true)
  await drainQueue()
  const initial = srs('/api/wrong', new URLSearchParams(), null, 'GET', ws)
  expect(initial).toMatchObject({ tier: 'db', summary: { total: 0, open: 0, mastered: 0 } })
  expect(srs('/api/stats', new URLSearchParams(), null, 'GET', ws).wrong).toEqual(initial.summary)
  const added = srs('/api/wrong', new URLSearchParams(), { question: { stem: 'DATA26 合成主动错题', module: '判断推理', options: { A: '甲', B: '乙' }, correctAnswer: 'A' } }, 'POST', ws)
  expect(added.ok).toBe(true)
  await drainQueue()
  const after = srs('/api/wrong', new URLSearchParams(), null, 'GET', ws)
  expect(after).toMatchObject({ tier: 'db', summary: { total: 1, open: 1 } })
  expect(after.wrong[0].sig).toBe(added.sig)
  expect(srs('/api/stats', new URLSearchParams(), null, 'GET', ws).wrong).toEqual(after.summary)
  const removed = srs('/api/wrong/remove', new URLSearchParams(), { sig: added.sig }, 'POST', ws)
  expect(removed).toMatchObject({ removed: 1, dbSynced: true, remaining: 0 })
  await drainQueue()
  const empty = srs('/api/wrong', new URLSearchParams(), null, 'GET', ws)
  expect(empty).toMatchObject({ tier: 'db', summary: { total: 0, open: 0 } })
  expect(JSON.parse(fs.readFileSync(path.join(progressDir, key + '.json'), 'utf8')).wrongBook).toEqual([])
  expect(srs('/api/stats', new URLSearchParams(), null, 'GET', ws).wrong).toEqual(empty.summary)
})

test('D26-08 缺行删除是幂等成功，真实库错误才算 dbSynced false；JSON 保存失败不发出修订镜像', async () => {
  const db = poolDb(), ws = 'd26-remove-idem', key = store.wsKey(ws), srs = api()
  expect(store.saveProgress(ws, snap({ wrongBook: [w({ sig: 'd26-remove' })] }))).toBe(true)
  await drainQueue()
  // 库行已被清理、JSON 留一条旧行：重试删除不报数据库失败，真实 remove 才读取权威。
  db.prepare('DELETE FROM wrong_book WHERE ws=?').run(key)
  const removed = srs('/api/wrong/remove', new URLSearchParams(), { sig: 'd26-remove' }, 'POST', ws)
  expect(removed).toMatchObject({ removed: 1, dbSynced: true, remaining: 0 })
  await drainQueue()
  db.exec("CREATE TRIGGER d26_remove_fail BEFORE DELETE ON wrong_book BEGIN SELECT RAISE(ABORT,'d26 injected remove failure'); END")
  expect(store.saveProgress(ws, snap({ wrongBook: [w({ sig: 'd26-remove-again' })] }))).toBe(true)
  await drainQueue()
  const failed = srs('/api/wrong/remove', new URLSearchParams(), { sig: 'd26-remove-again' }, 'POST', ws)
  expect(failed).toMatchObject({ removed: 1, dbSynced: false })
  db.exec('DROP TRIGGER d26_remove_fail')
  // 库有旧行但 JSON 已无该行：删除仍要实际同步库，不能因 removedSigs 为空就伪称已删。
  db.prepare('INSERT INTO wrong_book(ws,sig,module,stem) VALUES(?,?,?,?)').run(key, 'd26-db-only', '判断推理', '旧镜像残留')
  const dbOnly = srs('/api/wrong/remove', new URLSearchParams(), { sig: 'd26-db-only' }, 'POST', ws)
  expect(dbOnly).toMatchObject({ removed: 0, dbSynced: true })
  expect(srs('/api/wrong', new URLSearchParams(), null, 'GET', ws).wrong.some(x => x.sig === 'd26-db-only')).toBe(false)
  // /api/check 判分在临时数据库插入 study_event 失败时计入队列失败，不能返回 done。
  const { configureCoreApi, coreApi } = await import('../../dist/server/httpCoreApi.js')
  const { srsHooks } = await import('../../dist/server/srs.js')
  const progress = { answered: 0, correct: 0, wrong: 0, history: [], wrongBook: [], byModule: {} }
  configureCoreApi({ getDomains: () => ({ store: { loadProgress: () => progress, saveProgress: () => true, wsKey: x => String(x || ws) }, root: root }),
    cache: {}, telemetry: {}, bootTs: 0, appName: 'd26-test', migration: {}, graphSnapshot: () => ({}), graphQuery: () => ({}), lifecycleSnapshot: () => ({}), srsHooks })
  await drainQueue(); resetWriteQueueStats()
  db.exec("CREATE TRIGGER d26_study_fail BEFORE INSERT ON study_event BEGIN SELECT RAISE(ABORT,'d26 injected event failure'); END")
  const judged = await coreApi('/api/check', new URLSearchParams(), { question: { id: 'q:d26-other', correctAnswer: 'A', module: '判断推理', stem: 'DATA26 合成目录题', options: { A: '甲', B: '乙' } }, answer: 'A' }, 'POST', ws)
  expect(judged.isCorrect).toBe(true)
  await drainQueue()
  expect(writeQueueSnapshot()).toMatchObject({ done: 0, failed: 1, depth: 0 })
  db.exec('DROP TRIGGER d26_study_fail')
  // JSON 序列化失败不落盘也不发布新修订；旧磁盘文件仍然可读，镜像也不抢先更新。
  const before = fs.readFileSync(path.join(progressDir, key + '.json'), 'utf8')
  const beforeDb = JSON.parse(kv(key)).day
  const circular = snap({ day: 70 }); circular.self = circular
  await new Promise(r => setTimeout(r, 30)); await drainQueue()
  const revs = writeQueueSnapshot().enqueued
  expect(store.saveProgress(ws, circular)).toBe(false)
  await new Promise(r => setTimeout(r, 30))
  await drainQueue()
  expect(fs.readFileSync(path.join(progressDir, key + '.json'), 'utf8')).toBe(before)
  expect(JSON.parse(kv(key)).day).toBe(beforeDb)
  expect(writeQueueSnapshot().enqueued).toBe(revs)
})

test('D26-09 已入队的旧任务遇到较新保存成为无操作；较新镜像真实失败可重排并收敛', async () => {
  const db = poolDb(), ws = 'd26-inflight', key = store.wsKey(ws)
  await drainQueue(); resetWriteQueueStats()
  expect(store.saveProgress(ws, snap({ day: 10, wrongBook: [w({ box: 1 })] }))).toBe(true)
  await drainQueue(); resetWriteQueueStats()
  const SENTINELS = 100
  for (let i = 0; i < SENTINELS; i++) enqueueUserWrite(() => {})
  expect(store.saveProgress(ws, snap({ day: 10, wrongBook: [w({ box: 2 })] }))).toBe(true)
  const revOld = latestProgressRevision(key)
  // 同步真实入队：已取得旧快照的合法任务现在排在前置让步任务之后，尚未执行。
  expect(enqueueProgressMirror(key, revOld, poolDb)).toBe(true)
  expect(progressSnapshotForRevision(key, revOld)).toBeDefined()
  expect(store.saveProgress(ws, snap({ day: 12, wrongBook: [w({ box: 3, wrongCount: 5, mastered: true })] }))).toBe(true)
  const revNew = latestProgressRevision(key)
  expect(revNew).toBeGreaterThan(revOld)
  db.exec("CREATE TRIGGER d26_only_new_fails BEFORE UPDATE ON user_kv WHEN NEW.domain='progress' AND NEW.k='stats' AND json_extract(NEW.v,'$.day')=12 BEGIN SELECT RAISE(ABORT,'d26 injected newer failure'); END")
  await drainQueue()
  const q = writeQueueSnapshot()
  expect(q).toMatchObject({ depth: 0, failed: 1 })
  expect(q.done).toBe(SENTINELS + 1) // 100 个让步任务 + 被较新保存取代的旧任务；新任务失败而非 done。
  expect(progressSnapshotForRevision(key, revOld), '已入队旧任务在被取代后仍执行了镜像').toBeUndefined()
  expect(JSON.parse(kv(key)).day, '已入队旧任务在被取代后仍写回旧版本').toBe(10)
  expect(row(key)[0].box).toBe(1)
  expect(progressSnapshotForRevision(key, revNew), '较新镜像失败却消费了待恢复快照').toBeDefined()
  expect(JSON.parse(fs.readFileSync(path.join(progressDir, key + '.json'), 'utf8')).day).toBe(12)
  db.exec('DROP TRIGGER d26_only_new_fails')
  expect(enqueueProgressMirror(key, revNew, poolDb)).toBe(true)
  await drainQueue()
  expect(writeQueueSnapshot()).toMatchObject({ done: SENTINELS + 2, failed: 1, depth: 0 })
  expect(JSON.parse(kv(key)).day).toBe(12)
  expect(row(key)[0]).toMatchObject({ box: 3, wrong_count: 5, mastered: 1 })
  expect(progressSnapshotForRevision(key, revNew)).toBeUndefined()
})
