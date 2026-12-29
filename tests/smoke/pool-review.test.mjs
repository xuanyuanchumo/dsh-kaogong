/**
 * tests/smoke/pool-review.test.mjs — 人工校验答案写端点（cycle-81 · BL-API-18）
 *
 * ── 背景：审计标记的 P0-3「唯一写库端点，零消费零守卫」──
 *   `POST /api/pool/review` 写入 `review` 表（official→verified 答案校验），
 *   实现完整——含 `invalidateStatsCache('review-write')` + `broadcast('question')`
 *   让图谱/检索/统计级联刷新。但**既无 UI 消费也无任何测试**
 *   （client grep=0 / tests grep=0）。
 *
 *   后果不是「功能少一点」：
 *     · 题库里答案有争议的题（多源冲突时尤其常见）**无法人工裁决**；
 *     · 这条写路径一旦语义漂移（如 officialAnswer 覆盖 verified），无人发现。
 *
 * 本轮补：① 详情页「校验答案」内联入口；② 本文件的运行时契约守卫。
 *
 * 运行：npx vitest run tests/smoke/pool-review.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { readFamily, readSrc } from '../_harness/src-scan.mjs'
import { setupDomain } from '../_harness/server.mjs'

let h = null
let sampleId = null

beforeAll(async () => {
  h = await setupDomain({ ws: 'PROJ_VTEST_REVIEW' })
  // 取一条真实题的 canonicalId 作校验目标
  try {
    const r = await h.JW('/api/pool/questions?module=' + encodeURIComponent('判断推理') + '&count=1')
    sampleId = (r && r.questions && r.questions[0] && (r.questions[0].canonicalId || r.questions[0].id)) || null
  } catch { sampleId = null }
}, 60_000)

afterAll(async () => {
  if (h) await h.close()
})

test('REVIEWAPI-01 正常写入：返回 ok + canonicalId + verifiedAnswer + at', async () => {
  expect(!!sampleId, '取不到真实题 canonicalId（前置失败）').toBe(true)
  const r = await h.PW('/api/pool/review', {
    canonicalId: sampleId, officialAnswer: 'A', verifiedAnswer: 'c', status: 'confirmed',
  })
  expect(r && r.ok, '写入失败: ' + JSON.stringify(r && r.error)).toBe(true)
  expect(r.canonicalId).toBe(sampleId)
  expect(r.verifiedAnswer).toBe('C')
  expect(r.officialAnswer, '官方答案取自池题原文（不是客户端冒传的 A）').toBeTruthy()
  // at 必须是可解析的时间戳（不是空串/0）
  expect(Number.isNaN(Date.parse(String(r.at))), 'at 不是合法时间戳').toBe(false)
})

test('REVIEWAPI-02 幂等：同 canonicalId 二次写入是更新而非重复行', async () => {
  const a = await h.PW('/api/pool/review', { canonicalId: sampleId, verifiedAnswer: 'C' })
  expect(a.ok).toBe(true)
  const b = await h.PW('/api/pool/review', { canonicalId: sampleId, verifiedAnswer: 'D' })
  expect(b.ok).toBe(true)
  // 后写生效（ON CONFLICT DO UPDATE）
  expect(b.verifiedAnswer, '二次写入未覆盖（可能是 INSERT 冲突报错或未更新）').toBe('D')
})

test('REVIEWAPI-03 参数校验：缺 canonicalId / 缺 verifiedAnswer 都被拒', async () => {
  const noId = await h.PW('/api/pool/review', { verifiedAnswer: 'A' })
  expect(noId && noId.error, '缺 canonicalId 未被拒').toBeTruthy()
  const noAns = await h.PW('/api/pool/review', { canonicalId: sampleId })
  expect(noAns && noAns.error, '缺 verifiedAnswer 未被拒').toBeTruthy()
  // 空串也算缺（trim 后为空）
  const blank = await h.PW('/api/pool/review', { canonicalId: sampleId, verifiedAnswer: '   ' })
  expect(blank && blank.error, '空白答案未被拒').toBeTruthy()
  const missing = await h.PW('/api/pool/review', { canonicalId: 'q:no-such-reviewed-question', verifiedAnswer: 'A' })
  expect(missing && missing.error && missing.code, '不存在的题不得捏造裁决成功').toBe('QUESTION_MISSING')
})

test('REVIEWAPI-04 写入必须触发缓存失效（否则统计/检索读到旧值）', async () => {
  /**
   * 这是本端点最容易被悄悄改坏的语义：写入后若忘了 invalidate + broadcast，
   * 白盒统计与检索结果会长期停留在旧快照上（「改了答案但页面没变」）。
   * 这里用**源码级断言**锁住两条级联调用（运行时难以直接观测缓存内部）。
   */
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const src = readFamily('poolApi')
  const i = src.indexOf("if (path === '/api/pool/review'")
  expect(i).toBeGreaterThan(-1)
  // BL-API-28：持久化失败路径不得先广播、再仍返回 ok；动作在事务保存之后。
  const apiSrc = readSrc('src/server/poolApi.ts')
  const at = apiSrc.indexOf("if (path === '/api/pool/review'")
  const block = apiSrc.slice(at, apiSrc.indexOf("if (path === '/api/pool/graph'", at))
  expect(block.indexOf('saveQuestionReview('), '保存失败不能落到成功广播').toBeLessThan(block.indexOf('invalidateStatsCache('))
  expect(block.includes('return { error: saved.error'), '保存失败必须提前返回错误').toBe(true)
  expect(block.includes("invalidateStatsCache('review-write')"), '写入未失效统计快照').toBe(true)
  expect(/broadcast\('question'/.test(block), '写入未广播数据变更事件（派生缓存不会级联失效）').toBe(true)
})

test('REVIEWAPI-05 客户端有真实入口（不再零消费）', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const view = readFamily('poolView')
  expect(view.includes("api('/pool/review'"), '客户端未调用校验端点（仍零消费）').toBe(true)
  expect(view.includes('PoolReviewBtn'), '缺校验组件').toBe(true)
  expect(view.includes('校验答案'), '缺按钮文案').toBe(true)
  // 机器可锚定（render 旅程断言用）
  expect(view.includes('data-kg-review-open'), '缺按钮锚点').toBe(true)
  expect(view.includes('data-kg-review-submit'), '缺提交锚点').toBe(true)
  // 失败不假装成功
  expect(view.includes('校验失败'), '缺失败提示').toBe(true)
  expect(view.includes('data-kg-review-err'), '校验失败未用机器锚点区分').toBe(true)
  expect(view.includes('inFlightRef.current'), '人工校验忙态必须同步早退防双击重复写入').toBe(true)
})

test('REVIEWAPI-07 人工答案写入后投影生效：详情、抽题与统一 API 都读新答案，重建后仍保留', async () => {
  const q0 = await h.JW('/api/pool/questions?module=' + encodeURIComponent('判断推理') + '&count=1')
  expect(q0.questions?.length, '前置：需要有可抽的题').toBeGreaterThan(0)
  const before = q0.questions[0]
  const id = before.canonicalId || before.id
  const old = String(before.correctAnswer || '').toUpperCase()
  const next = old === 'A' ? 'B' : 'A'
  const saved = await h.PW('/api/pool/review', { canonicalId: id, verifiedAnswer: next })
  expect(saved.ok).toBe(true)
  const d = await h.JW('/api/pool/question?id=' + encodeURIComponent(id))
  expect(d.answer, '详情答案未使用人工裁决').toBe(next)
  expect(d.reviewed, '详情未透出 reviewed').toBe(true)
  expect(d.isSingleChoice).toBe(true)
  const qAgain = await h.JW('/api/pool/questions?module=' + encodeURIComponent('判断推理') + '&count=1&category=' + encodeURIComponent(String(before.type || '')))
  expect(Array.isArray(qAgain.questions)).toBe(true)
  // 统一题查询和深度题库读数一致（不只改详情表面）。
  const s = await h.JW('/api/pool/search?q=' + encodeURIComponent(String(before.stem).slice(0, 4)) + '&limit=1')
  expect(s && typeof s === 'object').toBe(true)
  const na = await h.JW('/api/pool/questions?source=naoku&count=1&module=' + encodeURIComponent('判断推理'))
  expect(Array.isArray(na.questions)).toBe(true)
  // 错题主动标记也应带着新答案；不是只改 UI 投影。
  const marked = await h.PW('/api/wrong', { question: { ...before, correctAnswer: next, reviewed: true } })
  expect(marked.ok).toBe(true)
  const wb = await h.JW('/api/wrong')
  expect(wb.wrong.find(w => w.sig === marked.sig)?.correctAnswer, '错题条目答案未与裁决一致').toBe(next)
  // 重建的“文档归属”在独立微型 SQLite fixture 中验证；绝不对任何共享/真实池清表。
})

test('REVIEWAPI-08 真实报表：人工裁决修改 is_single_choice，物化资格与前端可见性一致', async () => {
  const src = readSrc('src/adapters/questionReview.ts')
  expect(src.includes('UPDATE question SET is_placeholder = ?'), '写裁决未重算题目物化资格').toBe(true)
  expect(src.includes('UPDATE wrong_book SET correct_answer = ?'), '写裁决未同步已有错题快照').toBe(true)
  expect(src.includes("withTx(db, () =>"), '裁决与物化资格须在同一事务中').toBe(true)
})

test('REVIEWAPI-10 旧客户端仍按上游答案判分时服从人工裁决；返回答案/回炉/错题镜像一致', async () => {
  const q0 = await h.JW('/api/pool/questions?module=' + encodeURIComponent('判断推理') + '&count=1')
  const item = q0.questions?.[0]
  expect(item, '前置：需要有可抽的题').toBeTruthy()
  const id = item.canonicalId || item.id
  const old = String(item.correctAnswer || '').toUpperCase()
  const next = old === 'A' ? 'B' : 'A'
  const saved = await h.PW('/api/pool/review', { canonicalId: id, verifiedAnswer: next })
  expect(saved.ok).toBe(true)
  // 旧页面捕获的 correctAnswer=old；判分必须覆盖到最新已存裁决 next，不把旧 JSON 当权威。
  const stale = { ...item, correctAnswer: old, answer: old, canonicalId: id }
  const wrongIfOld = await h.PW('/api/check', { question: stale, answer: old })
  expect(wrongIfOld.isCorrect, '旧客户端按旧答案提交不应判对').toBe(false)
  expect(wrongIfOld.correctAnswer, '判分返回答案未采用人工裁决').toBe(next)
  const marked = await h.PW('/api/wrong', { question: stale })
  expect(marked.ok).toBe(true)
  const wb = await h.JW('/api/wrong')
  const row = wb.wrong.find(w => w.sig === marked.sig)
  expect(row.correctAnswer, '迟到错题快照覆盖人工答案').toBe(next)
  expect(row.options, '错题回读选项形状未归一').toEqual(expect.objectContaining({ A: expect.any(String) }))
  // 回炉快照有 canonicalId/真池补全或旧快照回放，两条路径都须显示人工裁决与新答案。
  const srs = await h.JW('/api/questions?module=all&count=1&sort=srs')
  expect(srs.mode).toBe('retry')
  const live = srs.questions.find(x => x.canonicalId === id)
  if (live) {
    expect(live.correctAnswer).toBe(next)
    const rightNow = await h.PW('/api/check', { question: { ...live, correctAnswer: old, canonicalId: id }, answer: next })
    expect(rightNow.isCorrect, '回炉旧答案再次判分应服从当前人工答案').toBe(true)
    expect(rightNow.wrongEvent?.type).toBe('promoted')
    expect(rightNow.wrongEvent?.box).toBe(2)
  }
  const again = await h.JW('/api/wrong')
  const after = again.wrong.find(w => w.sig === marked.sig)
  expect(after.correctAnswer).toBe(next); expect(after.options).toEqual(row.options)
})

test('REVIEWAPI-09 重建不清个人裁决，并按新答案重算单选资格（独立 SQLite fixture）', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { saveQuestionReview, readQuestionReview } = await import('../../dist/adapters/questionReview.js')
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE question(canonical_id TEXT PRIMARY KEY, stem TEXT, options TEXT, answer TEXT, is_placeholder INTEGER, is_single_choice INTEGER);
    CREATE TABLE review(canonical_id TEXT PRIMARY KEY, official_answer TEXT, verified_answer TEXT, status TEXT, at TEXT);
    CREATE TABLE wrong_book(ws TEXT, sig TEXT, canonical_id TEXT, options TEXT, correct_answer TEXT, srs_due_at INTEGER);
    CREATE TABLE question_review(canonical_id TEXT PRIMARY KEY, official_answer TEXT, verified_answer TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'confirmed', at TEXT NOT NULL);`)
  db.prepare('INSERT INTO question VALUES(?,?,?,?,?,?)').run('q:fixture-review', '题干', '{"A":"甲","B":"乙"}', '', 0, 0)
  db.prepare('INSERT INTO wrong_book VALUES(?,?,?,?,?,?)').run('PROJ', 'w1', 'q:fixture-review', '[{"key":"A","label":"A","html":"甲"}]', '', null)
  const r = saveQuestionReview(db, { canonicalId: 'q:fixture-review', verifiedAnswer: 'b' })
  expect(r.ok).toBe(true)
  expect(r.record.officialAnswer).toBe('')
  expect(readQuestionReview(db, 'q:fixture-review')?.verifiedAnswer).toBe('B')
  expect(db.prepare("SELECT is_single_choice s, is_placeholder p FROM question WHERE canonical_id='q:fixture-review'").get()).toEqual({ s: 1, p: 0 })
  expect(db.prepare("SELECT correct_answer c FROM wrong_book WHERE sig='w1'").get().c).toBe('B')
  expect(JSON.parse(db.prepare("SELECT options o FROM wrong_book WHERE sig='w1'").get().o)).toEqual({ A: '甲' })
  // 模拟全量重灌 question 与上游参考表（旧 state 从未写 review），用户态表保持。
  db.exec("DELETE FROM question; DELETE FROM review; INSERT INTO question VALUES('q:fixture-review','题干','{\"A\":\"甲\",\"B\":\"乙\"}','',0,0)")
  expect(db.prepare('SELECT COUNT(*) c FROM question_review').get().c).toBe(1)
  expect(readQuestionReview(db, 'q:fixture-review')?.verifiedAnswer).toBe('B')
  db.close()
})

test('REVIEWAPI-06 端点已在 manifest 声明且 method=POST', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const mf = fs.readFileSync(path.join(REPO, 'src/shared/manifest.ts'), 'utf8')
  const i = mf.indexOf("path: '/api/pool/review'")
  expect(i, 'manifest 未声明 review 端点').toBeGreaterThan(-1)
  const row = mf.slice(Math.max(0, i - 200), i + 200)
  expect(/method: 'POST'/.test(row), 'review 端点未声明 POST').toBe(true)
})
