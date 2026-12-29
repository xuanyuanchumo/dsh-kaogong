/**
 * UI-32：真实编译 NativeEssayView + 真实 React + 受控时钟和合成卷料。
 * 验证材料链接延时定位的取消与代次；不访问真实题库、浏览器主进程或正式存储。
 */
import { test, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'
import { NativeEssayView } from '../../dist/client/views/papers-essay.js'

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const pause = async ms => { await act(async () => { if (ms > 0) await vi.advanceTimersByTimeAsync(ms); await flush() }) }
const textOf = tr => JSON.stringify(tr.toJSON())
const plainText = node => Array.isArray(node) ? node.map(plainText).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : node && node.props ? plainText(node.props.children) : ''
const rawContains = (node, needle) => Array.isArray(node) ? node.some(n => rawContains(n, needle))
  : node && typeof node === 'object' && node.props ? (typeof node.props.text === 'string' && node.props.text.includes(needle)) || rawContains(node.props.children, needle)
    : typeof node === 'string' && node.includes(needle)
const getButton = (tr, needle) => tr.root.findAllByType('button').filter(b => typeof b.props.onClick === 'function').find(b => (b.children || []).some(c => typeof c === 'string' && c.includes(needle)))
const click = async (b) => {
  expect(b, '预期按钮未渲染').toBeTruthy()
  await act(async () => { b.props.onClick(); await flush() })
}

function paperFixture() {
  const questions = [
    {
      id: 'ui32#main', paperId: 'ui32-SYNTH', no: 1, type: '概括', score: 20,
      stem: '合成申论题甲（UI32 定位测试）', requirement: '概括材料要点，不超过 200 字。',
      relatedMaterials: '材料 1、材料 2', exam: '合成模考', year: 2026, paperType: '合成卷',
    },
    {
      id: 'ui32#other', paperId: 'ui32-SYNTH', no: 2, type: '分析', score: 20,
      stem: '合成申论题乙（UI32 换题）', requirement: '分析给定材料，不超过 200 字。',
      relatedMaterials: '材料 1', exam: '合成模考', year: 2026, paperType: '合成卷',
    },
  ]
  const materials = [
    { no: 1, text: '合成材料甲：只用于 UI32 延时材料定位观察。' },
    { no: 2, text: '合成材料乙：只用于 UI32 延时材料定位观察。' },
  ]
  return { questions, materials }
}
function makeApi() {
  const fixture = paperFixture()
  const calls = []
  const api = vi.fn(async path => {
    calls.push(path)
    if (path.startsWith('/essay/list')) return { questions: fixture.questions }
    if (path.startsWith('/paper?id=')) return { materials: fixture.materials }
    return { error: 'UI32 unexpected API path: ' + path }
  })
  return { api, calls, fixture }
}
async function mount(run) {
  const { api, calls, fixture } = run
  let tr
  const hostNodes = new Map()
  const marks = []
  // 只跟踪该合成题挂载期间的真实 scrollIntoView 调用。
  const nodeFor = (id) => ({ id, scrollIntoView(options) { marks.push({ nodeId: id, options }) } })
  // React TestRenderer 默认把宿主 ref 置 null；提供带真实可观测滚动的合成节点供 ref 实际接线。
  const createNodeMock = el => {
    if (el && el.type === 'div' && el.props && el.props.style && el.props.style.borderLeft) {
      const material = fixture.materials.find(m => rawContains(el.props.children, m.text))
      if (material) {
        const node = nodeFor(material.no)
        hostNodes.set(material.no, node)
        return node
      }
    }
    return {}
  }
  await act(async () => { tr = TestRenderer.create(React.createElement(NativeEssayView, { api }), { createNodeMock }); await flush(); await flush() })
  expect(textOf(tr)).toContain('合成申论题甲')
  return { tr, calls, fixture, hostNodes, marks }
}
const openMain = async run => {
  const view = await mount(run)
  const { tr, calls, fixture } = view
  const listRow = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && /合成申论题甲/.test(plainText(n)))
  expect(listRow, '合成题行未渲染').toHaveLength(1)
  await click(listRow[0])
  expect(textOf(tr)).toContain('给定材料')
  expect(calls.some(p => p === '/paper?id=ui32-SYNTH')).toBe(true)
  expect([...view.hostNodes.keys()]).toEqual(fixture.materials.map(m => m.no))
  return { ...view, refs: view.hostNodes, text: () => textOf(tr) }
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // 编译产物是 combo 同形的经典 JSX，直接加载需由宿主作用域提供 React 与 h。
  globalThis.React = React
  globalThis.h = React.createElement
})
afterAll(() => { delete globalThis.React; delete globalThis.h })
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

test('UI32-01 正常定位：点击材料链接后160ms滚动实际对应材料，提前不触发，保留展开与高亮', async () => {
  const run = makeApi()
  const view = await openMain(run)
  try {
    await click(getButton(view.tr, '材料 2'))
    expect(view.marks).toEqual([])
    await pause(150)
    expect(view.marks).toEqual([])
    await pause(10)
    expect(view.marks).toHaveLength(1)
    expect(view.marks[0]).toEqual({ nodeId: 2, options: { behavior: 'smooth', block: 'center' } })
    expect(vi.getTimerCount()).toBe(0)
  } finally { view.tr.unmount() }
})

test('UI32-02 连续点材料2再点材料1：前一计时应被换新，不允许旧点击在提前到点后滚去材料2', async () => {
  const run = makeApi()
  const view = await openMain(run)
  try {
    await click(getButton(view.tr, '材料 2'))
    await pause(100)
    await click(getButton(view.tr, '材料 1'))
    await pause(70) // 若旧160ms计划仍存在，此刻会滚动旧材料2
    expect(view.marks.map(x => x.nodeId), '连续定位后旧计划仍滚动早先材料').toEqual([])
    await pause(89)
    expect(view.marks).toEqual([])
    await pause(1)
    expect(view.marks).toHaveLength(1)
    expect(view.marks[0].nodeId).toBe(1)
    await pause(500)
    expect(view.marks).toHaveLength(1)
  } finally { await act(async () => { view.tr.unmount() }) }
})

test('UI32-03 定位后切到另一题：旧材料计划取消，不在新题触发滚动；卸载也清掉本代计时', async () => {
  const run = makeApi()
  const view = await openMain(run)
  try {
    await click(getButton(view.tr, '材料 2'))
    await click(getButton(view.tr, '返回题目列表'))
    expect(view.text()).toContain('合成申论题乙')
    expect(vi.getTimerCount(), '切回题目列表后仍保留上一题的定位计时器').toBe(0)
    await pause(300)
    expect(view.marks, '切题后旧计时仍滚动材料').toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    const rows = view.tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && /合成申论题乙/.test(plainText(n)))
    expect(rows, '换题后第二轮列表未渲染').toHaveLength(1)
    await click(rows[0])
    await click(getButton(view.tr, '材料 1'))
    await act(async () => { view.tr.unmount() })
    expect(vi.getTimerCount(), '卸载后仍保留材料定位计时器').toBe(0)
    await pause(300)
    expect(view.marks, '卸载后旧计时仍访问节点').toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  } finally { view.tr.unmount() }
})
