/**
 * tests/render/field-shape-journey.test.mjs — 迭代 VI 字段修复的真实 React 渲染回归
 *
 * 覆盖：申论大作文评分结果按 isArticle 渲染结构/论证/语言三维度（不再读不存在的 coverage/length →
 * 空白与 NaN 进度条）；同时验证分值<35 小题仍显示要点覆盖/字数合规。
 */
import { test, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'
import { NativeEssayView } from '../../dist/client/views/papers-essay.js'

beforeAll(() => {
  // 编译产物是经典 JSX，直接加载需由宿主作用域提供 React 与 h（与 ui32 旅程一致）。
  globalThis.React = React
  globalThis.h = React.createElement
})
afterAll(() => { delete globalThis.React; delete globalThis.h })
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const textOf = (tr) => JSON.stringify(tr.toJSON())
const plain = (node) => Array.isArray(node) ? node.map(plain).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : node && node.props ? plain(node.props.children) : ''
const getBtn = (tr, needle) => tr.root.findAllByType('button').filter(b => typeof b.props.onClick === 'function').find(b => plain(b.props.children).includes(needle))

let tr = null
afterEach(() => { try { tr?.unmount() } catch {} ; tr = null })

async function mountAndSubmit(question, response) {
  const api = async (path, opts) => {
    if (String(path).startsWith('/essay/list')) return { questions: [question] }
    if (String(path).startsWith('/paper?id=')) return { materials: [] }
    if (String(path).startsWith('/essay/article') || String(path).startsWith('/essay/grade')) return response
    return {}
  }
  await act(async () => { tr = TestRenderer.create(React.createElement(NativeEssayView, { api })); await flush() })
  // 点进题目
  const row = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes(question.stem))[0]
    || getBtn(tr, question.stem)
  expect(row, '未渲染申论题目入口').toBeTruthy()
  await act(async () => { row.props.onClick(); await flush() })
  // 填写作答
  const ta = tr.root.findAllByType('textarea')[0]
  expect(ta, '未渲染作答复文本域').toBeTruthy()
  await act(async () => { ta.props.onChange({ target: { value: '这是一个合规的申论作答内容，包含多个分论点与完整的总结。' } }); await flush() })
  const submit = getBtn(tr, '提交')
  expect(submit, '未找到提交评改按钮').toBeTruthy()
  await act(async () => { submit.props.onClick(); await flush(); await flush() })
  return tr
}

test('FIELDSHAPE-ESSAY-01 大作文(分值≥35)结果页渲染结构/论证/语言三维度且无 undefined/NaN', async () => {
  const q = { id: 'art#1', paperId: 'syn-art', no: 1, type: '大作文', score: 40, stem: '请结合材料，写一篇文章谈谈乡村振兴', requirement: '不少于 1000 字' }
  const resp = { score: 78, max: 100, chars: 1100, limit: 1100, dims: { structure: 80, argument: 75, language: 82 }, feedback: ['结构完整'], elements: {}, lengthBand: '合格', lengthPenalty: 0 }
  await mountAndSubmit(q, resp)
  const t = textOf(tr)
  expect(t).toContain('结构条理')
  expect(t).toContain('论证深度')
  expect(t).toContain('语言规范')
  expect(t).not.toContain('要点覆盖')
  expect(t).not.toContain('字数合规')
  expect(t).not.toContain('undefined')
  expect(t).not.toContain('NaN')
})

test('FIELDSHAPE-ESSAY-02 小题(分值<35)仍渲染要点覆盖/字数合规四维度', async () => {
  const q = { id: 'small#1', paperId: 'syn-small', no: 1, type: '概括', score: 20, stem: '根据给定材料，概括主要问题', requirement: '不超过 200 字' }
  const resp = { score: 16, max: 20, chars: 180, limit: 200, dims: { coverage: 80, structure: 76, length: 90, language: 85 }, feedback: ['要点较全'], hitTerms: [], missingTerms: [] }
  await mountAndSubmit(q, resp)
  const t = textOf(tr)
  expect(t).toContain('要点覆盖')
  expect(t).toContain('字数合规')
  expect(t).not.toContain('undefined')
})
