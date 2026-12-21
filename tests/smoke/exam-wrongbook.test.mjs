/**
 * tests/smoke/exam-wrongbook.test.mjs — 模考错题入本闭环（cycle-78 · BL-API-16）
 *
 * ── 收敛前的断点（链路断在「判分 → 错题」）──
 *   用户交卷看到「错题清单」（detail 里 isCorrect=false 的条目），
 *   但**回错题本是空的**——因为 `/api/paper/exam/submit` 只把汇总写进
 *   `progress.examRecords`，对错题没有任何入本动作。
 *   而练习链路（`/api/check`）答错是自动入本的（`srsHooks.upsertWrong`），
 *   两条链路**语义不一致**：同样答错一道判断推理，在刷题页进本、在模考里消失。
 *   这是 C30「换容器时交互语义静默丢失」的第二次复发（第一次是 browse 只读态
 *   吞掉自答对照），只是这次丢的是**数据**而不是交互。
 *
 * ── 入本判据（三条同时成立）──
 *   ① 有正确答案（申论等主观题无字母答案 → 无法判对错，不入本）
 *   ② 用户真的作答了（空白题不等于不会，塞进错题本会污染弱点画像）
 *   ③ 答错了
 *
 * ── 复用而非另造 ──
 *   走 `srsHooks.upsertWrong`——箱位迁移/去重签名/容量环形/出处快照沿用练习链路
 *   同一实现。禁止第二套入本逻辑（那会让同一道题产生两份 SRS 状态）。
 *
 * 运行：npx vitest run tests/smoke/exam-wrongbook.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { setupDomain } from '../_harness/server.mjs'

let h = null
let paper = null

beforeAll(async () => {
  h = await setupDomain({ ws: 'PROJ_VTEST_EXAMWB' })
  // 取一套有题的卷（优先行测：有字母答案，能构造「答错」）
  const papers = await h.J('/api/papers')
  paper = (papers.papers || []).find(p => p.subject === '行测' && p.questionCount > 0) || (papers.papers || [])[0] || null
}, 60_000)

afterAll(async () => {
  if (h) await h.close()
})

test('EXAMWB-01 模考交卷后答错的题进入错题本（此前只写 examRecords）', async () => {
  expect(!!paper, '无可用真题卷（数据根未装 gwy-zhenti？）').toBe(true)
  const ws = 'PROJ_VTEST_EXAMWB'
  const detail = await h.J(`/api/paper?id=${encodeURIComponent(paper.id)}`)
  const qs = (detail.questions || []).filter(q => q.correctAnswer && /^[A-D]$/.test(String(q.correctAnswer).trim()))
  expect(qs.length, '该卷无带字母答案的题，无法构造答错').toBeGreaterThan(0)

  // 构造：全部故意答错（选一个必然不是正确答案的选项）
  const answers = {}
  for (const q of qs) answers[q.no] = String(q.correctAnswer).trim() === 'A' ? 'B' : 'A'

  // 交卷前错题本基数
  const before = await h.JW(`/api/wrong?ws=${ws}`)
  const beforeSigs = new Set((before.wrong || []).map(w => w.sig))

  // start 是 GET（`/api/paper/exam/start?id=`），submit 才是 POST
  const start = await h.JW(`/api/paper/exam/start?id=${encodeURIComponent(paper.id)}&ws=${ws}`)
  expect(start && !start.error, '模考 start 失败: ' + JSON.stringify(start && start.error)).toBe(true)

  const sub = await h.PW(`/api/paper/exam/submit?ws=${ws}`, { id: paper.id, answers, elapsedSec: 60 })
  expect(sub && !sub.error, '模考 submit 失败: ' + JSON.stringify(sub && sub.error)).toBe(true)
  // 断言 ①：服务端透出本次入本题数（可观测，用户能对上「错题清单 N 条」）
  expect(typeof sub.collected, 'submit 未透出 collected（入本结果不可观测）').toBe('number')
  expect(sub.collected, `本次故意全错，collected 应 > 0（实际 ${sub.collected}）`).toBeGreaterThan(0)

  const after = await h.JW(`/api/wrong?ws=${ws}`)
  const afterList = after.wrong || []
  expect(afterList.length, '交卷后错题本没有新增（模考错题链路仍断）').toBeGreaterThan(beforeSigs.size)

  // 断言 ②：入本的题带模考出处（回炉时能溯源）
  const fromExam = afterList.filter(w => w.source === '模考')
  expect(fromExam.length, '入本条目缺「模考」出处标注').toBeGreaterThan(0)
  expect(fromExam[0].exam, '模考错题缺科目（exam 字段）').toBeTruthy()
  expect(fromExam[0].paperFile, '模考错题缺卷 ID（paperFile 字段，回炉无法溯源）').toBeTruthy()

  // 断言 ③：入本的题箱位=1 且带间隔到期时刻（复用练习链路 SRS 语义）
  expect(fromExam[0].box, '模考入本箱位应为 1').toBe(1)
  expect(fromExam[0].srsDueAt, '模考入本缺 srsDueAt（间隔未生效）').toBeGreaterThan(0)
})

test('EXAMWB-02 未作答的题不入本（空白 ≠ 不会）', async () => {
  const ws = 'PROJ_VTEST_EXAMWB_UNANS'
  const detail = await h.J(`/api/paper?id=${encodeURIComponent(paper.id)}`)
  const qs = (detail.questions || []).filter(q => q.correctAnswer && /^[A-D]$/.test(String(q.correctAnswer).trim()))
  expect(qs.length).toBeGreaterThan(0)
  // 只答第一题（且答对），其余全部空白
  const answers = { [qs[0].no]: String(qs[0].correctAnswer).trim() }
  const sub = await h.PW(`/api/paper/exam/submit?ws=${ws}`, { id: paper.id, answers, elapsedSec: 30 })
  expect(sub && !sub.error).toBe(true)
  // 空白题不得入本：collected 应为 0
  expect(sub.collected, `空白题被塞进错题本（collected=${sub.collected}）`).toBe(0)
  const wb = await h.JW(`/api/wrong?ws=${ws}`)
  expect((wb.wrong || []).length, '未作答的题进了错题本（污染弱点画像）').toBe(0)
})

test('EXAMWB-03 答对的题不入本（只收真错题）', async () => {
  const ws = 'PROJ_VTEST_EXAMWB_RIGHT'
  const detail = await h.J(`/api/paper?id=${encodeURIComponent(paper.id)}`)
  const qs = (detail.questions || []).filter(q => q.correctAnswer && /^[A-D]$/.test(String(q.correctAnswer).trim()))
  expect(qs.length).toBeGreaterThan(0)
  const answers = {}
  for (const q of qs) answers[q.no] = String(q.correctAnswer).trim()
  const sub = await h.PW(`/api/paper/exam/submit?ws=${ws}`, { id: paper.id, answers, elapsedSec: 30 })
  expect(sub && !sub.error).toBe(true)
  expect(sub.correct, '全对场景 correct 应为题数').toBe(qs.length)
  expect(sub.collected, `全对却收了 ${sub.collected} 道错题`).toBe(0)
})

test('EXAMWB-04 同一道题不会因「模考 + 练习」重复入本（签名去重同源）', async () => {
  const ws = 'PROJ_VTEST_EXAMWB_DEDUP'
  const detail = await h.J(`/api/paper?id=${encodeURIComponent(paper.id)}`)
  const q0 = (detail.questions || []).find(q => q.correctAnswer && /^[A-D]$/.test(String(q.correctAnswer).trim()))
  expect(!!q0, '无可用题').toBe(true)
  const wrongAns = String(q0.correctAnswer).trim() === 'A' ? 'B' : 'A'

  // ① 模考答错 → 入本
  await h.PW(`/api/paper/exam/submit?ws=${ws}`, { id: paper.id, answers: { [q0.no]: wrongAns }, elapsedSec: 10 })
  // ② 练习链路再答同一题（模拟从错题本回炉/再次练到）
  await h.PW(`/api/check?ws=${ws}`, { question: { module: q0.module || q0.type || '', stem: q0.stem, correctAnswer: q0.correctAnswer, options: q0.options }, answer: wrongAns })

  const wb = await h.JW(`/api/wrong?ws=${ws}`)
  // 同一 (module|stem) 只应有一条——去重签名走同一个 questionSig
  const sameStem = (wb.wrong || []).filter(w => String(w.stem || '') === String(q0.stem || ''))
  expect(sameStem.length, `同一题出现 ${sameStem.length} 条（签名去重失效，入了两套逻辑）`).toBe(1)
  // 两条链路都答错 → wrongCount 应累计到 2（不是两条记录）
  expect(sameStem[0].wrongCount, '两次答错未累计到同一条（说明走了第二套入本逻辑）').toBeGreaterThanOrEqual(2)
})
