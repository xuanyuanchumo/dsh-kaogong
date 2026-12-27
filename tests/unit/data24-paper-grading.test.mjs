/**
 * DATA-24 模考领域真实 handler / 临时内存进度：固定真实真题卷仅作为可替换依赖，
 * 避免依赖外部题库或修改磁盘进度；同时检查纯投影不会把 pH 类文字变成 PH。
 */
import { test, expect, vi } from 'vitest'
import { kgCanonicalAnswer } from '../../dist/shared/kernel.js'

const opts = { A: '甲', B: '乙', C: '丙', D: '丁' }
const paperFixture = {
  id: 'DATA24/合成/行测', subject: '行测', exam: '合成', year: '2026', paperType: '验证',
  questions: [
    { no: 1, type: '单选题', module: '判断推理', stem: 'DATA24模考字母', options: opts, correctAnswer: ' b ', score: 2 },
    { no: 2, type: '多选题', module: '判断推理', stem: 'DATA24模考多选', options: opts, correctAnswer: ' c, a ', score: 2 },
    { no: 3, type: '单选题', module: '常识判断', stem: 'DATA24模考文字', options: opts, correctAnswer: ' pH ', score: 2 },
    { no: 4, type: '单选题', module: '判断推理', stem: 'DATA24模考缺答', options: opts, correctAnswer: ' d ', score: 2 },
    { no: 5, type: '多选题', module: '判断推理', stem: 'DATA24模考多选错答', options: opts, correctAnswer: ' c, a ', score: 2 },
  ],
}
vi.mock('../../dist/server/poolPaper.js', () => ({
  poolLoadPaper: (id) => id === paperFixture.id ? structuredClone(paperFixture) : null,
  poolListPapers: () => ({ papers: [], total: 0 }),
}))

test('DATA24-PAPER-01 真模考交卷/入本：字母与多选规范化、文字不改大小写、错题与汇总一致', async () => {
  const { makePaperApi } = await import('../../dist/server/paperApi.js')
  let progress = { history: [], wrongBook: [], examRecords: [] }
  let saved = 0
  const store = { loadProgress: () => progress, saveProgress: (_ws, next) => { progress = next; saved++ } }
  const api = makePaperApi({ repoRoot: '', store, mountPath: '/kaogong' })
  const r = await api.handle('/api/paper/exam/submit', new URLSearchParams(), {
    id: paperFixture.id, elapsedSec: 12,
    answers: { 1: 'B', 2: 'a、C', 3: 'ph', 5: 'A' },
  }, 'POST', 'DATA24-PAPER')
  expect(r.error).toBeUndefined()
  expect(r).toMatchObject({ answered: 4, correct: 2, rate: 50, scored: 4, totalScore: 10, collected: 2 })
  expect(r.detail.map(x => [x.no, x.mine, x.right, x.isCorrect])).toEqual([
    [1, 'B', 'B', true], [2, 'AC', 'AC', true], [3, 'ph', 'pH', false], [4, null, 'D', false], [5, 'A', 'AC', false],
  ])
  expect(progress.wrongBook.map(w => [w.stem, w.correctAnswer])).toEqual([
    ['DATA24模考文字', 'pH'], ['DATA24模考多选错答', 'AC'],
  ])
  expect(progress.examRecords[0]).toMatchObject({ answered: 4, correct: 2, rate: 50, scored: 4 })
  expect(saved).toBe(1)
})

test('DATA24-PAPER-02 读/写共用选项上下文：纯投影保留文字答案，旧错题再错可自愈但空标准不清空', async () => {
  const { questionToLegacyRow, poolRowToQuestion } = await import('../../dist/server/poolProjection.js')
  const { poolRowToNaoku } = await import('../../dist/server/poolNaoku.js')
  const { apiPractice } = await import('../../dist/server/methodologyPractice.js')
  const { srsHooks } = await import('../../dist/server/srs.js')
  expect(questionToLegacyRow({ answer: ' pH ', options: opts }).correctAnswer).toBe('pH')
  expect(questionToLegacyRow({ answer: ' c, a ', options: opts }).correctAnswer).toBe('AC')
  expect(poolRowToQuestion({ answer: ' c, a ', options: JSON.stringify(opts) }).correctAnswer).toBe('AC')
  expect(poolRowToQuestion({ answer: ' b ', options: opts }).correctAnswer).toBe('B')
  const naoku = poolRowToNaoku({ id: 7, answer: ' pH ', options: opts })
  expect([naoku.answer, naoku.correctAnswer]).toEqual(['pH', 'pH'])
  const lesson = ['## 练习 1', '题干：DATA24 共享归一练习', '**答案**： a ', '## 练习 2', '题干：DATA24 文字答案保留', '**答案**：pH'].join('\n')
  const mctx = {
    ensureIndex: () => ({ idx: { docs: [{ file: 'data24-synth', text: lesson }] } }),
    FILES: new Map([['data24-synth', { file: 'data24-synth.md', title: 'DATA24合成练习', moduleId: 'ziliao' }]]),
    DECLARED_IDS: ['data24-synth'],
  }
  // 只注入合成索引与计数端口，使用真实解析/映射边界检查归一化。
  const normalized = apiPractice(mctx, new URLSearchParams('file=data24-synth&n=5'), { recent: [] })
  expect(normalized.items, JSON.stringify(normalized)).toBeDefined()
  expect(normalized.items.map(x => x.answer)).toEqual(['A', 'pH'])
  const oldQ = { module: '常识判断', stem: 'DATA24已有标准不能清空', options: opts }
  const progress = { wrongBook: [{ sig: srsHooks.questionSig(oldQ), module: oldQ.module, stem: oldQ.stem, options: opts, correctAnswer: ' pH ', wrongCount: 1, box: 2, consecutive: 1, mastered: false }] }
  const item = progress.wrongBook[0]
  srsHooks.upsertWrong(progress, { ...oldQ, correctAnswer: null })
  expect(item.correctAnswer).toBe('pH')
  expect(item.box).toBe(1)
  srsHooks.upsertWrong(progress, { ...oldQ, correctAnswer: ' c, a ' })
  expect(item.correctAnswer).toBe('AC')
  expect(kgCanonicalAnswer(' b ', opts)).toBe('B')
})
