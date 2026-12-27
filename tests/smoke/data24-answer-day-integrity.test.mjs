/**
 * tests/smoke/data24-answer-day-integrity.test.mjs — DATA-24 真实 HTTP 回归。
 *
 * 只在本进程固定东八区，使用测试隔离数据根；所有题目是合成夹具，不依赖
 * 外部题库，也不读取或修改主力桌面数据。只伪造 Date：真实 fetch、服务器、
 * JSON 进度和错题读路径都照常运行。
 */
import { test, expect, beforeAll, afterAll, vi } from 'vitest'

process.env.TZ = 'Asia/Shanghai'
const { setupDomain, J, P } = await import('../_harness/server.mjs')

let h
const BASE = 'PROJ_DATA24_HTTP'
const suffix = (s) => BASE + '_' + s
const opts = { A: '甲', B: '乙', C: '丙', D: '丁' }
const ask = (ws, question, answer) => P(h.base, `/api/check?ws=${encodeURIComponent(ws)}`, { question, answer })
const askGet = (ws, path) => J(h.base, `${path}${path.includes('?') ? '&' : '?'}ws=${encodeURIComponent(ws)}`)
const qFor = (stem, correctAnswer) => ({
  module: '判断推理', type: '单选题', stem: `DATA24合成题 ${stem}`,
  options: opts, correctAnswer, analysis: '离线回归夹具',
})

const localDaysBack = (n) => {
  const out = []
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(2026, 11, 28 - i))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`)
  }
  return out
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-28T04:00:00Z'))
  h = await setupDomain({ ws: BASE })
}, 60_000)

afterAll(async () => {
  try { if (h) await h.close() } finally { vi.useRealTimers() }
})

test('DATA24-HTTP-01 单题判分归一：两端字母/多选/空白一致，文字答案保留大小写', async () => {
  const ws = suffix('JUDGE')
  const single = await ask(ws, qFor('单题小写空格', ' a '), 'A')
  expect(single.isCorrect, '标准答案小写带空白时用户答对却被判错').toBe(true)
  expect(single.correctAnswer).toBe('A')
  expect(single.wrongEvent).toBeNull()

  const multi = await ask(ws, qFor('多选分隔', ' c, a '), 'a、C')
  expect(multi.isCorrect, '多选两端排序与分隔格式不同被误判').toBe(true)
  expect(multi.correctAnswer).toBe('AC')

  const text = await ask(ws, qFor('大小写文字', ' pH '), 'pH')
  expect(text.isCorrect, '知识文字答案应保留大小写').toBe(true)
  expect(text.correctAnswer).toBe('pH')
  const textWrong = await ask(ws, qFor('大小写文字', ' pH '), 'PH')
  expect(textWrong.isCorrect, '大小写相反的文字答案不得被判为正确').toBe(false)
  expect(textWrong.correctAnswer).toBe('pH')

  const wrong = await ask(ws, qFor('错题标准规范', ' b '), 'A')
  expect(wrong.isCorrect).toBe(false)
  expect(wrong.correctAnswer).toBe('B')
  expect(wrong.wrongEvent?.type).toBe('collected')

  const progress = await askGet(ws, '/api/progress')
  const tail = progress.history.slice(-5).map(x => [x.userAnswer, x.correctAnswer, x.isCorrect])
  expect(tail).toEqual([['A', 'A', true], ['AC', 'AC', true], ['pH', 'pH', true], ['PH', 'pH', false], ['A', 'B', false]])
  expect(tail.every(x => x[0] && x[1])).toBe(true)

  const wb = await askGet(ws, '/api/wrong')
  const item = wb.wrong.find(w => w.stem === qFor('错题标准规范', 'b').stem)
  expect(item?.correctAnswer, '错题快照应保存规范化标准答案').toBe('B')
  const textItem = wb.wrong.find(w => w.stem === qFor('大小写文字', 'pH').stem)
  expect(textItem?.correctAnswer).toBe('pH')
})

test('DATA24-HTTP-02 空/缺答案不报错且不污染错题标准，真回炉按同口径升箱', async () => {
  const ws = suffix('SRS')
  const q = qFor('回炉标准小写', ' b ')
  const empty = await ask(ws, q, null)
  expect(empty.isCorrect).toBe(false)
  expect(empty.error).toBeUndefined()

  const wrong = await ask(ws, q, false)
  expect(wrong.isCorrect).toBe(false)
  const wb = await askGet(ws, '/api/wrong')
  const row = wb.wrong.find(w => w.stem === q.stem)
  expect(row?.correctAnswer, '错题库/JSON 读出都应是规范标准').toBe('B')

  const retry = { ...q, fromWrongBook: true, sig: row.sig }
  const r1 = await ask(ws, retry, ' b ')
  expect(r1.isCorrect, '回炉作答与首次答错应使用同一标准').toBe(true)
  expect(r1.wrongEvent?.type).toBe('promoted')
  const r2 = await ask(ws, retry, 'B')
  expect(r2.wrongEvent?.type).toBe('mastered')
  const progress = await askGet(ws, '/api/progress')
  expect([progress.answered, progress.correct, progress.wrong]).toEqual([4, 2, 2])
})

test('DATA24-HTTP-03 东八区 07:30 判分：记录与统计同属本地今日而非 UTC 昨日', async () => {
  const ws = suffix('EARLY')
  vi.setSystemTime(new Date('2026-12-27T23:30:00Z'))
  const r = await ask(ws, qFor('清晨跨UTC', 'a'), 'a')
  expect(r.isCorrect).toBe(true)
  const progress = await askGet(ws, '/api/progress')
  expect(progress.history.at(-1)?.date, '清晨作答写成 UTC 昨日').toBe('2026-12-28')
  const stats = await askGet(ws, '/api/stats')
  expect(stats.answered).toBe(1)
  expect(stats.days.at(-1)).toMatchObject({ date: '2026-12-28', answered: 1, correct: 1 })
  expect(stats.streak, '当日作答未参与连续学习').toBe(1)
})

test('DATA24-HTTP-04 历史补录按本地导入日记录、标准归一但保持统计隔离', async () => {
  const ws = suffix('IMPORT')
  vi.setSystemTime(new Date('2026-12-27T23:30:00Z'))
  const body = {
    source: '合成纸质笔记',
    entries: [
      { question: qFor('补录大小写', ' b '), result: 'right', userAnswer: '  b ', happenedAt: '2026-12-20' },
      { question: { ...qFor('补录文字', '未知'), correctAnswer: ' pH ' }, result: 'unknown', userAnswer: 'pH' },
    ],
  }
  const r = await P(h.base, `/api/history/entries?ws=${encodeURIComponent(ws)}`, body)
  expect(r.accepted, JSON.stringify(r)).toBe(2)
  expect(r.acceptedItems[0]).toMatchObject({ correctAnswer: 'B', userAnswer: 'B', happenedAt: '2026-12-20' })
  const progress = await askGet(ws, '/api/progress')
  expect(progress.history.map(x => x.date)).toEqual(['2026-12-28', '2026-12-28'])
  expect(progress.history.map(x => x.correctAnswer)).toEqual(['B', 'pH'])
  expect(progress.history[0].source).toBe('import')
  const stats = await askGet(ws, '/api/stats')
  expect(stats).toMatchObject({ importedTotal: 2, answered: 0, streak: 0, days: [] })
})

test('DATA24-HTTP-05 真实连续 61 天作答不断档；今日未学保留、断档才归零且查询不写进度', async () => {
  const ws = suffix('STREAK')
  const q = qFor('长连击逐日', 'a')
  for (let i = 60; i >= 0; i--) {
    vi.setSystemTime(Date.UTC(2026, 11, 28 - i, 4))
    const r = await ask(ws, q, 'a')
    expect(r.isCorrect).toBe(true)
  }
  const expected = localDaysBack(61)
  const progress = await askGet(ws, '/api/progress')
  expect(progress.history.map(x => x.date), '61 天记录日期应按本地日历连续').toEqual(expected)
  const s1 = await askGet(ws, '/api/stats')
  expect(s1.answered).toBe(61)
  expect(s1.streak, '连续 61 天被固定上限封顶或断档').toBe(61)
  expect(s1.days.length).toBe(14)
  expect(s1.days.map(x => x.date)).toEqual(expected.slice(-14))

  vi.setSystemTime(Date.UTC(2026, 11, 29, 4))
  const s2 = await askGet(ws, '/api/stats')
  expect(s2.streak, '今天尚未学就打断昨天以前的长连击').toBe(61)
  expect((await askGet(ws, '/api/progress')).history.map(x => x.date)).toEqual(expected)

  vi.setSystemTime(Date.UTC(2026, 11, 30, 4))
  const s3 = await askGet(ws, '/api/stats')
  expect(s3.streak, '隔了一整天应断档').toBe(0)
  expect(s3.answered).toBe(61)
  expect((await askGet(ws, '/api/progress')).history.map(x => x.date)).toEqual(expected)
})
