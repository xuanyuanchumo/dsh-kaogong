/**
 * DATA-27：真实临时 SQLite + 真实 progress 文件 + 真实 SRS/core/history handlers。
 * 只在 mkdtemp 私有目录注入故障，验证批次撤销保留在线学习并真实反馈失败。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openPoolDb, resetPoolDb, poolDb, writeQueueDepth, writeQueueSnapshot, resetWriteQueueStats, enqueueUserWrite, enqueueUserWriteResult, undoImportWrongRows } from '../../dist/adapters/poolDb.js'
import { makeWsStore } from '../../dist/server/ws.js'
import { makeSrsApi, srsHooks } from '../../dist/server/srs.js'
import { makeHistoryApi } from '../../dist/server/historyApi.js'
import { configureCoreApi, coreApi } from '../../dist/server/httpCoreApi.js'

let root, dataDir, progressDir, store, srs, history
const nextTurn = () => new Promise(r => setImmediate(r))
async function drain() {
  for (let i = 0; i < 2400; i++) {
    await nextTurn()
    if (writeQueueDepth() === 0) { await nextTurn(); await nextTurn(); if (writeQueueDepth() === 0) return }
  }
  throw new Error('DATA27 write queue did not settle')
}
const q = (over = {}) => ({
  id: 'q:data27-synthetic', module: '资料分析', type: '计算', stem: 'DATA27 合成资料分析题',
  options: { A: '合成甲', B: '合成乙', C: '合成丙', D: '合成丁' }, correctAnswer: 'A', analysis: '合成解析', ...over,
})
const wrongs = ws => srs('/api/wrong', new URLSearchParams(), null, 'GET', ws)
const add = (ws, entries) => history.addEntries({ entries, source: '合成错题册' }, ws)
const undo = (ws, batchId) => history.undo(batchId, ws)
const checkWrong = (ws, question) => coreApi('/api/check', new URLSearchParams(), { question, answer: 'B' }, 'POST', ws)
const checkRight = (ws, question) => coreApi('/api/check', new URLSearchParams(), { question: { ...question, fromWrongBook: true }, answer: 'A' }, 'POST', ws)
const markWrong = (ws, question) => srs('/api/wrong', new URLSearchParams(), { question }, 'POST', ws)
const progress = ws => store.loadProgress(ws)
const key = ws => store.wsKey(ws)
const dbExec = sql => poolDb().exec(sql)
const rawWrong = ws => poolDb().prepare('SELECT sig, origin_batch, historical, wrong_count, box, consecutive, mastered, last_result FROM wrong_book WHERE ws=? ORDER BY sig').all(key(ws)).map(r => ({ ...r }))

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-data27-unit-'))
  dataDir = path.join(root, 'data'); progressDir = path.join(root, 'progress')
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(progressDir, { recursive: true })
  expect(!!(await openPoolDb(dataDir)).db).toBe(true)
  store = makeWsStore(progressDir)
  srs = makeSrsApi({ repoRoot: root, store, pool: null })
  history = makeHistoryApi({ store, repoRoot: root })
  configureCoreApi({
    getDomains: () => ({ store: { loadProgress: ws => store.loadProgress(ws), saveProgress: (ws, p) => store.saveProgress(ws, p), wsKey: ws => store.wsKey(ws) }, root }),
    cache: {}, telemetry: {}, bootTs: 0, appName: 'data27-test', migration: {},
    graphSnapshot: () => ({}), graphQuery: () => ({}), lifecycleSnapshot: () => ({}), srsHooks,
  })
})
afterAll(async () => {
  try { await drain() } catch {}
  try { resetPoolDb() } catch {}
  try { fs.rmSync(root, { recursive: true, force: true }) } catch {}
})

test('D27-01 补录错题再在线答错后撤销：保留在线复习进度与错误统计，不再标纸质补录', async () => {
  const ws = 'd27-online-after-import', question = q()
  const row = add(ws, [{ question, result: 'wrong' }])
  await drain()
  expect(row.accepted).toBe(1)
  const first = wrongs(ws).wrong[0]
  expect(first).toMatchObject({ fromImport: row.batchId, historical: true })
  const c = await checkWrong(ws, question)
  await drain()
  expect(c.wrongEvent.type).toBe('collected')
  const onlineSig = c.wrongEvent.sig
  expect(onlineSig).not.toBe(first.sig) // 基线旧纸质签名在线作答时按既有逻辑升级为当前算法；同一行不重复。
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: onlineSig, wrongCount: 2, historical: false, lastResult: 'wrong' })
  expect(wrongs(ws).wrong[0].fromImport, '在线做题后的读模型仍标纸质补录').toBeUndefined()
  expect(progress(ws).wrongBook[0].fromImport, '在线作答没有清掉 JSON 的补录归属').toBeUndefined()
  const r = await undo(ws, row.batchId)
  await drain()
  expect(r).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 0 })
  expect(progress(ws).wrongBook).toHaveLength(1)
  expect(wrongs(ws)).toMatchObject({ tier: 'db', summary: { total: 1, open: 1, mastered: 0 } })
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: onlineSig, wrongCount: 2, historical: false, box: 1, lastResult: 'wrong' })
  expect(wrongs(ws).wrong[0].fromImport).toBeUndefined()
  expect(progress(ws).history).toHaveLength(1)
  expect(progress(ws).history[0].source, '撤销补录不能删掉在线作答历史').not.toBe('import')
  expect(progress(ws).history.some(h => h.source === 'import' && h.importMeta?.batchId === row.batchId)).toBe(false)
  expect(rawWrong(ws)).toEqual([expect.objectContaining({ sig: onlineSig, historical: 0, wrong_count: 2, last_result: 'wrong' })])
  expect(progress(ws).wrongBook[0].lastResult).toBe('wrong')
  expect(poolDb().prepare('SELECT status FROM import_batch WHERE ws=? AND batch_id=?').get(key(ws), row.batchId).status).toBe('undone')
})

test('D27-02 在线错题再补录做对后撤销：仅移除历史记录，保留原在线错题及错题次数，不重复撤销', async () => {
  const ws = 'd27-import-right', question = q({ id: 'q:data27-right', stem: 'DATA27 合成先在线做错再补录' })
  await checkWrong(ws, question)
  await drain()
  const w0 = wrongs(ws).wrong[0]
  const priorCount = w0.wrongCount
  expect(w0.fromImport).toBeFalsy()
  const row = add(ws, [{ contentSig: w0.sig, question, result: 'right' }])
  await drain()
  expect(row).toMatchObject({ accepted: 1, conflicts: [] })
  expect(progress(ws).wrongBook).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: w0.sig, lastResult: 'wrong', historical: false, wrongCount: priorCount })
  expect(wrongs(ws).wrong[0].fromImport).toBeUndefined()
  expect(progress(ws).wrongBook[0].lastResult).toBe('wrong')
  const r = await undo(ws, row.batchId)
  await drain()
  expect(r).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 0 })
  expect(progress(ws).wrongBook).toHaveLength(1)
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: w0.sig, wrongCount: priorCount, historical: false, lastResult: 'wrong' })
  expect(wrongs(ws).wrong[0].fromImport).toBeUndefined()
  expect((await undo(ws, row.batchId)).undone, '已撤销批次再次撤销不能报成功或误删在线错题').not.toBe(true)
  await drain()
  expect(progress(ws).wrongBook).toHaveLength(1); expect(wrongs(ws).wrong).toHaveLength(1)
})

test('D27-03 纯补录可撤销并重新补录；同批重复、非法结果和已补录冲突不增错题次数或伪造对错', async () => {
  const ws = 'd27-import-only', question = q({ id: 'q:data27-only', stem: 'DATA27 合成纯纸质错题' })
  const row = add(ws, [
    { question, result: 'wrong' }, { question, result: 'right' },
    { question: { ...question, correctAnswer: '' }, result: 'unknown', happenedAt: '2025-09-01' },
    { question: { ...question, stem: 'DATA27 合成坏结果' }, result: 'skip' },
  ])
  await drain()
  expect(row).toMatchObject({ accepted: 1, conflicts: [{ reason: '同批次内重复' }, { reason: '同批次内重复' }], rejected: [{ reason: expect.stringContaining('result 必须是') }] })
  expect(row.conflicts.every(c => c.sig === row.acceptedItems[0].sig)).toBe(true)
  expect(progress(ws).history).toHaveLength(1)
  expect(progress(ws).history[0]).toMatchObject({ source: 'import', historical: true, happenedAt: null })
  const imported = wrongs(ws).wrong
  expect(imported).toHaveLength(1)
  expect(imported[0]).toMatchObject({ wrongCount: 1, box: 1, consecutive: 0, lastResult: undefined })
  expect(imported[0].fromImport).toBeTruthy()
  const firstBatch = imported[0].fromImport
  const again = add(ws, [{ question, result: 'right' }])
  expect(again).toMatchObject({ batchId: null, accepted: 0, conflicts: [{ sig: imported[0].sig, reason: '此前已补录（批次 ' + firstBatch + '）' }] })
  expect(wrongs(ws).wrong[0]).toMatchObject({ wrongCount: 1, box: 1 })
  const r = await undo(ws, firstBatch)
  await drain()
  expect(r).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 1 })
  expect(wrongs(ws)).toMatchObject({ summary: { total: 0, open: 0, mastered: 0 } })
  expect(progress(ws).wrongBook).toEqual([])
  const reimported = add(ws, [{ contentSig: imported[0].sig, question, result: 'wrong' }])
  await drain()
  expect(reimported).toMatchObject({ accepted: 1, conflicts: [] })
  expect(reimported.batchId).not.toBe(firstBatch)
  expect(reimported.acceptedItems[0].sig).toBe(imported[0].sig)
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ fromImport: reimported.batchId, wrongCount: 1, historical: true })
})

test('D27-04 补录错题在线答对升箱后撤销：保留已升箱错题并解除补录归属', async () => {
  const ws = 'd27-resolve-import', question = q({ id: 'q:data27-right-review', stem: 'DATA27 合成补录后回炉答对' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  const before = wrongs(ws).wrong[0]
  const c = await checkRight(ws, question)
  await drain()
  expect(c.isCorrect).toBe(true); expect(c.wrongEvent.type).toBe('promoted')
  const onlineSig = c.wrongEvent.sig
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: onlineSig, box: 2, consecutive: 1, mastered: false, historical: false, lastResult: 'right' })
  expect(wrongs(ws).wrong[0].fromImport).toBeUndefined()
  expect(progress(ws).wrongBook[0].fromImport).toBeUndefined()
  const r = await undo(ws, row.batchId)
  await drain()
  expect(r).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 0 })
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: onlineSig, box: 2, consecutive: 1, historical: false, lastResult: 'right' })
  expect(rawWrong(ws)[0]).toMatchObject({ sig: onlineSig, box: 2, consecutive: 1, historical: 0, last_result: 'right' })
})

test('D27-05 兼容基线已受影响的旧记录：库证明有在线作答，撤销保留而非把它当纯补录删除', async () => {
  const ws = 'd27-legacy-online', question = q({ id: 'q:data27-legacy', stem: 'DATA27 合成基线旧记录' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  const sig = wrongs(ws).wrong[0].sig
  // 手工构造旧版本真实写出的状态（见 _tmp/data27-baseline-red.log A_online）：历史 JSON 没有新标记，
  // 库行保留 origin_batch/historical=1，但 last_result='wrong'、wrong_count=7，是旧在线链路留下的足迹。
  // 只构造旧数据的 JSON/DB 两侧字节，不调用新写口覆盖历史形态。
  const filename = path.join(progressDir, key(ws) + '.json')
  const legacy = progress(ws); legacy.wrongBook[0].wrongCount = 2
  fs.writeFileSync(filename, JSON.stringify(legacy))
  dbExec(`UPDATE wrong_book SET last_result='wrong', wrong_count=7 WHERE ws='${key(ws)}' AND sig='${sig}'`)
  const r = await undo(ws, row.batchId); await drain()
  expect(r).toMatchObject({ undone: true, removedWrong: 0, removedHistory: 1 })
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig, wrongCount: 7, historical: false, lastResult: 'wrong' })
  expect(progress(ws).wrongBook[0].wrongCount, '撤销把滞后的 JSON 错误次数回灌覆盖在线库值').toBe(7)
  expect(wrongs(ws).wrong[0].fromImport).toBeUndefined()
  expect(rawWrong(ws)[0]).toMatchObject({ sig, historical: 0, wrong_count: 7, last_result: 'wrong' })
})

test('D27-06 真实库删除失败时撤销不伪成功、不提前消耗批次；撤销状态与错误可观测，移除故障后原批次重试收敛', async () => {
  const ws = 'd27-fail-delete', question = q({ id: 'q:data27-db', stem: 'DATA27 合成数据库删除失败题' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  expect(wrongs(ws).wrong).toHaveLength(1)
  const beforeJson = JSON.stringify(progress(ws))
  dbExec(`CREATE TRIGGER d27_fail_undo_delete BEFORE DELETE ON wrong_book WHEN OLD.ws='${key(ws)}' BEGIN SELECT RAISE(ABORT,'d27 synthetic delete failure'); END`)
  await drain(); resetWriteQueueStats()
  const failed = await undo(ws, row.batchId)
  expect(failed).toMatchObject({ retryable: true, code: 'POOL_QUERY_FAILED' })
  expect(failed.error).toBeTruthy(); expect(failed.undone).not.toBe(true)
  expect(failed.error, '底层 SQL/故障文本不应直接透给 UI').not.toContain('d27 synthetic delete failure')
  expect(JSON.stringify(progress(ws))).toBe(beforeJson)
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(poolDb().prepare('SELECT status FROM import_batch WHERE ws=? AND batch_id=?').get(key(ws), row.batchId).status).toBe('active')
  expect(history.batches(ws).batches.find(b => b.batchId === row.batchId).status).toBe('active')
  expect(writeQueueSnapshot()).toMatchObject({ failed: 1, depth: 0, healthy: false })
  dbExec('DROP TRIGGER d27_fail_undo_delete')
  const retry = await undo(ws, row.batchId); await drain()
  expect(retry).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 1 })
  expect(wrongs(ws).wrong).toEqual([])
  expect(progress(ws).wrongBook).toEqual([]); expect(progress(ws).history).toEqual([])
  expect(history.batches(ws).batches.find(b => b.batchId === row.batchId).status).toBe('undone')
  expect(typeof history.batches(ws).batches.find(b => b.batchId === row.batchId).undoneAt).toBe('number')
})

test('D27-07 JSON 若未确认落盘，撤销不报成功并保留可重试数据；恢复后重试收敛', async () => {
  const ws = 'd27-save-fails', question = q({ id: 'q:data27-save', stem: 'DATA27 合成保存失败题' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  const before = JSON.stringify(progress(ws))
  let failNextSave = true
  // 仅替换持久化边界制造明确的失败返回；DB 是真临时库，不伪造成功。
  const flaky = makeHistoryApi({ store: {
    loadProgress: raw => store.loadProgress(raw), wsKey: raw => store.wsKey(raw),
    saveProgress: (raw, p) => { if (failNextSave) { failNextSave = false; return false } return store.saveProgress(raw, p) },
  }, repoRoot: root })
  // 旧 store.saveProgress 的返回契约/异步撤销意图由实际 API 面证明。
  const first = await flaky.undo(row.batchId, ws); await drain()
  expect(first).toMatchObject({ retryable: true, code: 'POOL_QUERY_FAILED' })
  expect(first.undone).not.toBe(true)
  expect(JSON.stringify(progress(ws))).toBe(before) // JSON 尚未消费批次，用户能重试
  expect(rawWrong(ws)).toHaveLength(1)
  expect(poolDb().prepare('SELECT status FROM import_batch WHERE ws=? AND batch_id=?').get(key(ws), row.batchId).status).toBe('active')
  expect(history.batches(ws).batches.find(b => b.batchId === row.batchId).status).toBe('active')
  // DB 同为幂等：即便首轮已软删/删库而 JSON 写入失败，第二轮仍接受 JSON 中尚存的批次并收敛。
  const second = await history.undo(row.batchId, ws); await drain()
  expect(second).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 1 })
  expect(wrongs(ws).wrong).toEqual([])
  expect(progress(ws).wrongBook).toEqual([]); expect(progress(ws).history).toEqual([])
})

test('D27-08 在线手动标记不能由旧批撤销；JSON 丢失不领用数据库旧批次，跨租户不越界', async () => {
  const ws = 'd27-manual', other = 'd27-other', question = q({ id: 'q:data27-manual', stem: 'DATA27 合成手动标记题' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  const first = wrongs(ws).wrong[0]
  const onlineQuestion = { ...question, stem: 'DATA27 合成在线手动题', id: 'q:data27-manual-other' }
  const online = wrongs(ws).wrong.length
  expect(markWrong(ws, onlineQuestion).ok).toBe(true); await drain()
  expect(wrongs(ws).wrong).toHaveLength(online + 1)
  expect(wrongs(ws).wrong.find(w => w.stem === onlineQuestion.stem)).toMatchObject({ historical: false, lastResult: 'wrong' })
  const manual = wrongs(ws).wrong.find(w => w.stem === onlineQuestion.stem)
  expect(manual.fromImport).toBeUndefined()
  // 另租户真实保存相同 sig 的补录错题，撤销 ws 不可误删/释放归属。
  const sigOther = 'd27-shared-signature'
  const pOther = { day: 1, answered: 0, correct: 0, wrong: 0, history: [], byModule: {}, wrongBook: [{ sig: sigOther, module: '判断推理',
    type: '单选', stem: 'DATA27 合成其他租户题', options: { A: '甲' }, correctAnswer: 'A', wrongCount: 1, box: 1, consecutive: 0,
    mastered: false, lastAt: 100, historical: true, fromImport: 'imp-other' }], importedSigs: { [sigOther]: 'imp-other' }, importBatches: {} }
  expect(store.saveProgress(other, pOther)).toBe(true); await drain()
  expect(rawWrong(other)).toContainEqual(expect.objectContaining({ sig: sigOther, origin_batch: 'imp-other' }))
  const r = await undo(ws, row.batchId); await drain()
  expect(r).toMatchObject({ undone: true, removedWrong: 1 })
  expect(wrongs(ws).wrong).toHaveLength(1)
  expect(wrongs(ws).wrong[0]).toMatchObject({ sig: manual.sig, historical: false, lastResult: 'wrong' })
  expect(wrongs(ws).wrong[0].fromImport).toBeUndefined()
  expect(rawWrong(other)).toContainEqual(expect.objectContaining({ sig: sigOther, origin_batch: 'imp-other', historical: 1 }))
  // JSON 台账丢失而库仍有该批：撤销窗口只认 JSON 持久化证据，不通过数据库猜旧批 spec 或删行。
  const row2 = add(ws, [{ question: q({ id: 'q:data27-json-gone', stem: 'DATA27 合成快照缺少题' }), result: 'wrong' }]); await drain()
  const before = progress(ws); before.importBatches = {}; before.history = []
  fs.writeFileSync(path.join(progressDir, key(ws) + '.json'), JSON.stringify(before))
  const missingJson = await undo(ws, row2.batchId); expect(missingJson.undone).not.toBe(true)
  expect(rawWrong(ws).some(w => w.origin_batch === row2.batchId)).toBe(true)
  expect(progress(ws).wrongBook.some(w => w.fromImport === row2.batchId)).toBe(true)
  expect(missingJson).toMatchObject({ code: 'BAD_REQUEST', retryable: false })
})

test('D27-09 需结果队列接口：真实抛错计 failed、溢出丢弃拒绝等待任务而非挂起，仍不阻塞其它用户写入', async () => {
  await drain(); resetWriteQueueStats()
  const thrown = new Error('d27 synthetic real persistence fail')
  const failed = await enqueueUserWriteResult(() => { throw thrown }).catch(e => e)
  expect(failed).toBe(thrown)
  expect(writeQueueSnapshot()).toMatchObject({ done: 0, failed: 1, dropped: 0, depth: 0 })
  resetWriteQueueStats()
  const order = []
  for (let i = 0; i < 500; i++) enqueueUserWrite(() => { order.push('before') })
  const overflow = enqueueUserWriteResult(() => { order.push('overflowed') })
  for (let i = 0; i < 500; i++) enqueueUserWrite(() => { order.push('after') })
  const rejected = await overflow.catch(e => e)
  expect(rejected).toBeInstanceOf(Error); expect(String(rejected.message)).toContain('写队列')
  await drain()
  expect(order.filter(x => x === 'before')).toHaveLength(0) // 最早被腾位置时丢弃的普通任务。
  expect(order.filter(x => x === 'after')).toHaveLength(500)
  // 1000 次入队，前 499 个入槽后，余下 501 次都各挤掉最旧一个，最后留下 500 个 after；待结果的 overflow 已被拒绝。
  expect(order).not.toContain('overflowed'); expect(writeQueueSnapshot().dropped).toBe(501)
  expect(writeQueueSnapshot()).toMatchObject({ failed: 0, depth: 0 })
  expect(await enqueueUserWriteResult(() => 'served')).toBe('served')
})

test('D27-10 真实 SQLite 事务内先改库再模拟 JSON 保存失败：批次、错题、台账都不半提交，随后真实重试收敛', async () => {
  const ws = 'd27-savepoint', question = q({ id: 'q:data27-sp', stem: 'DATA27 合成原子边界题' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  const k = key(ws), file = path.join(progressDir, k + '.json')
  const beforeFile = fs.readFileSync(file, 'utf8'), beforeRows = rawWrong(ws), beforeBatches = history.batches(ws)
  let calls = 0
  const partial = undoImportWrongRows(poolDb(), k, row.batchId, row.acceptedItems.map(a => a.sig), decision => {
    calls++
    expect(decision.deleted.size).toBe(1) // 真实 DELETE 已执行，但返回 false 模拟文件写入未确认。
    return false
  })
  expect(partial).toMatchObject({ ok: false, removed: 0, reason: 'save' })
  expect(calls).toBe(1)
  expect(rawWrong(ws)).toEqual(beforeRows); expect(fs.readFileSync(file, 'utf8')).toBe(beforeFile)
  expect(history.batches(ws)).toEqual(beforeBatches)
  const r = await undo(ws, row.batchId); await drain()
  expect(r).toMatchObject({ undone: true, removedWrong: 1 })
  expect(rawWrong(ws)).toEqual([]); expect(history.batches(ws).batches[0].status).toBe('undone')
  expect(progress(ws).wrongBook).toEqual([])
})

test('D27-11 库侧台账尚未镜像的纯补录仍可撤销，旧 JSON-only 批次不因缺台账而卡死', async () => {
  const ws = 'd27-json-only', question = q({ id: 'q:data27-json-only', stem: 'DATA27 合成未镜像的纯补录题' })
  const row = add(ws, [{ question, result: 'wrong' }]); await drain()
  const k = key(ws), sig = row.acceptedItems[0].sig
  dbExec(`DELETE FROM wrong_book WHERE ws='${k}' AND sig='${sig}'; DELETE FROM import_batch WHERE ws='${k}' AND batch_id='${row.batchId}'`)
  expect(history.batches(ws)).toMatchObject({ tier: 'json' }) // JSON 仍有批、库无台账（临时隔离的镜像失败形式）。
  expect((await undo(ws, row.batchId))).toMatchObject({ undone: true, removedHistory: 1, removedWrong: 1, tier: 'db' })
  await drain()
  expect(progress(ws).wrongBook).toEqual([]); expect(progress(ws).importBatches[row.batchId]).toBeUndefined()
  expect(poolDb().prepare('SELECT status FROM import_batch WHERE ws=? AND batch_id=?').get(k, row.batchId)).toMatchObject({ status: 'undone' })
})
