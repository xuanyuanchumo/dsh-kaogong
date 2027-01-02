/**
 * AUDIT-10 真实 React 回归（仅 import 已构建 client；mock API，不触网络/DB）：
 *  - 申论列表旧慢回包不覆盖新题型；列表/材料结构化错误可见并重试；评分错误不显示结果、迟回旧评分不污染新题；
 *  - 专项刷题抽题 Abort+代次防旧响应覆盖新卷；抽题异常可见；重答本题不重复累加 done；
 *  - 考点深链 paperTotal 分母为 1。
 */
import { describe, test, expect, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.React = React
globalThis.h = React.createElement
globalThis.require = require
const { NativeEssayView } = await import('../../dist/client/views/papers-essay.js')
const { NativePracticeView } = await import('../../dist/client/views/study-view.js')
delete globalThis.require
afterEach(() => { vi.restoreAllMocks() })
const settle = async (ms = 25) => { await act(async () => { await new Promise(r => setTimeout(r, ms)) }) }
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const plain = (n) => Array.isArray(n) ? n.map(plain).join('') : n == null || typeof n === 'boolean' ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : typeof n === 'object' ? plain(n.children) + plain(n.props && n.props.children) : ''
const textOf = (tr) => plain(tr.toJSON())
const mount = async (Comp, props) => { let tr; await act(async () => { tr = TestRenderer.create(React.createElement(Comp, props)); await flush(); await settle() }); return tr }
const button = (tr, label, exact = false) => tr.root.findAllByType('button').find(b => { if (typeof b.props.onClick !== 'function') return false; const t = plain(b.props.children); return exact ? t === label : t.includes(label) })
const click = async (node) => {
  expect(node, '待点击节点不存在').toBeTruthy()
  await act(async () => {
    const ret = node.props.onClick({ preventDefault() {}, stopPropagation() {} })
    if (ret && typeof ret.catch === 'function') ret.catch(() => {})
    await flush()
  })
  await settle()
}
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }

describe('AUDIT10-UI 申论请求归属与错误', () => {
  test('列表旧响应不覆盖新题型，结构化错误显示并重试恢复；材料旧回包不覆盖新题，错误可见', async () => {
    const listCalls = [], paperCalls = []
    let listIdx = 0
    const api = vi.fn((p, opt) => {
      if (p.startsWith('/essay/list')) {
        const n = listIdx++
        if (n < 2) { const d = deferred(); listCalls.push({ p, opt, ...d }); return d.promise }
        listCalls.push({ p, opt })
        if (n === 2) return Promise.resolve({ error: '列表暂不可用', hint: '稍后再试', retryable: true })
        return Promise.resolve({ questions: [{ id: 'q3', no: 1, paperId: 'P3', stem: '第三题型申论题', year: 2026, exam: '国考', paperType: '省考', score: 20, requirement: '80字' }] })
      }
      if (p.startsWith('/paper?id=')) { const d = deferred(); paperCalls.push({ p, opt, ...d }); return d.promise }
      return Promise.resolve({})
    })
    const tr = await mount(NativeEssayView, { api })
    expect(listCalls.length).toBe(1)
    await click(button(tr, '概括'))
    expect(listCalls.length).toBe(2)
    expect(listCalls[0].opt?.signal?.aborted, '切换题型必须取消旧列表请求').toBe(true)
    await act(async () => { listCalls[1].resolve({ questions: [{ id: 'q2', no: 1, paperId: 'P2', stem: '第二题型申论题', year: 2026, exam: '国考', paperType: '省考', score: 20, requirement: '80字' }] }); await flush() })
    await settle()
    await act(async () => { listCalls[0].resolve({ questions: [{ id: 'q1', no: 1, paperId: 'P1', stem: 'OLD题型申论题', year: 2026, exam: '国考', paperType: '省考', score: 20, requirement: '80字' }] }); await flush() })
    await settle()
    expect(textOf(tr)).toContain('第二题型申论题'); expect(textOf(tr)).not.toContain('OLD题型申论题')
    // 再切题型遇结构化错误：显示错误+重试（不伪装空列表）
    await click(button(tr, '分析'))
    expect(textOf(tr)).toContain('申论题目列表加载失败：稍后再试')
    await click(button(tr, '重试'))
    expect(textOf(tr)).toContain('第三题型申论题')
    // 材料请求：题 A 慢回包不能覆盖后来打开的题 B
    const rows = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('第三题型申论题'))
    await click(rows[0])
    expect(paperCalls.length).toBe(1)
    // 返回列表再入另一题（同 paperId 变更模拟）：直接改 api 返回不同材料
    await click(button(tr, '返回题目列表'))
    expect(paperCalls[0].opt?.signal?.aborted, '离开题目必须取消旧材料请求').toBe(true)
    await act(async () => { paperCalls[0].resolve({ materials: [{ no: 1, text: 'OLD_MATERIAL_不应出现' }] }); await flush() }); await settle()
    expect(textOf(tr)).not.toContain('OLD_MATERIAL_不应出现')
    await act(async () => { tr.unmount() })
  })

  test('评分结构化错误不显示结果并展示错误；成功结果仅当前题且迟回旧评分不覆盖新题', async () => {
    let mode = 'error'; const grades = []
    const api = vi.fn((p, opt) => {
      if (p.startsWith('/essay/list')) return Promise.resolve({ questions: [{ id: 'q1', no: 1, paperId: 'P', stem: '甲申论题', year: 2026, exam: '国考', paperType: '省考', score: 20, requirement: '80字' }, { id: 'q2', no: 2, paperId: 'P', stem: '乙申论题', year: 2026, exam: '国考', paperType: '省考', score: 20, requirement: '80字' }] })
      if (p.startsWith('/paper?id=')) { if (mode === 'materialErr') return Promise.resolve({ error: '材料暂不可用', hint: '稍后重试' }); return Promise.resolve({ materials: [{ no: 1, text: '材料正文' }] }) }
      if (p.startsWith('/essay/grade') || p.startsWith('/essay/article')) { const d = deferred(); grades.push({ p, opt, ...d }); return d.promise }
      return Promise.resolve({})
    })
    const tr = await mount(NativeEssayView, { api })
    const rowA = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('甲申论题'))[0]
    await click(rowA)
    expect(textOf(tr)).toContain('材料正文')
    const ta = tr.root.findAllByType('textarea')[0]
    await act(async () => { ta.props.onChange({ target: { value: '这是足够长的作答内容用于评分验证与结果判定。' } }); await flush() })
    await click(button(tr, '提交评分'))
    expect(grades.length).toBe(1)
    await act(async () => { grades[0].resolve({ error: '评分服务临时不可用', hint: '稍后重试' }); await flush(); await settle() })
    expect(textOf(tr)).toContain('评分失败：稍后重试'); expect(textOf(tr)).not.toContain('评分结果')
    await click(button(tr, '提交评分'))
    expect(grades.length).toBe(2)
    await act(async () => { grades[1].resolve({ score: 12, max: 20, chars: 20, dims: { coverage: 70, structure: 80, length: 90, language: 85 }, feedback: ['结果来自当前题'], hitTerms: [], missingTerms: [] }); await flush(); await settle() })
    expect(textOf(tr)).toContain('评分结果'); expect(textOf(tr)).toContain('12'); expect(textOf(tr)).toContain('结果来自当前题')
    // 旧评分迟到不覆盖新题：重新作答触发一个 pending，换题后旧评分 resolve 不得显示结果
    await click(button(tr, '重新作答'))
    await act(async () => { tr.root.findAllByType('textarea')[0].props.onChange({ target: { value: '第二个作答等待返回。' } }); await flush() })
    await click(button(tr, '提交评分'))
    const oldGrade = grades[grades.length - 1]
    await click(button(tr, '返回题目列表'))
    expect(oldGrade.opt?.signal?.aborted, '离开题目必须中止旧评分请求').toBe(true)
    await act(async () => { oldGrade.resolve({ score: 19, max: 20, chars: 20, dims: { coverage: 95, structure: 95, length: 95, language: 95 }, feedback: ['OLD_GRADE'], hitTerms: [], missingTerms: [] }); await flush(); await settle() })
    expect(textOf(tr)).not.toContain('OLD_GRADE'); expect(textOf(tr)).not.toContain('评分结果')
    // 材料结构化错误可见并可重试
    mode = 'materialErr'
    const rowB = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('乙申论题'))[0]
    await click(rowB)
    expect(textOf(tr)).toContain('材料加载失败：稍后重试'); expect(textOf(tr)).toContain('重试'); expect(textOf(tr)).not.toContain('该卷未附带材料')
    mode = 'ok'
    await click(button(tr, '重试'))
    expect(textOf(tr)).toContain('材料正文')
    await act(async () => { tr.unmount() })
  })
})

describe('AUDIT10-UI 专项刷题抽题与统计', () => {
  test('抽题旧回包被取消/不覆盖新卷；抽题异常显示可见错误不崩溃', async () => {
    const calls = []
    const api = vi.fn((p, opt) => {
      if (p === '/memory') return Promise.resolve({})
      if (p.startsWith('/questions') || p.startsWith('/pool/questions')) {
        const n = calls.length
        if (n === 0) { const d = deferred(); calls.push({ p, opt, ...d }); return d.promise }
        calls.push({ p, opt })
        if (n === 1) return Promise.reject(new Error('抽题网络故障'))
        return Promise.resolve({ questions: [{ id: 'q:new', no: 1, module: '判断推理', type: '逻辑', stem: '新卷题目', options: { A: '甲', B: '乙' }, correctAnswer: 'A' }], count: 1 })
      }
      return Promise.resolve({})
    })
    const tr = await mount(NativePracticeView, { api, onGo: () => {}, onGoWrongbook: () => {} })
    const tiles = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('判断推理') && plain(n.props.children).includes('点击开始'))
    expect(tiles.length).toBeGreaterThan(0)
    await click(tiles[0])
    expect(calls.length).toBe(1)
    await click(button(tr, '换模块'))
    expect(calls[0].opt?.signal?.aborted, '换模块/重新抽题必须取消在途抽题').toBe(true)
    await act(async () => { calls[0].resolve({ questions: [{ id: 'q:old', no: 1, module: '判断推理', stem: 'OLD_STALE_QUESTION', options: { A: '甲', B: '乙' }, correctAnswer: 'A' }] }); await flush() }); await settle()
    expect(textOf(tr)).not.toContain('OLD_STALE_QUESTION')
    // 重抽得到网络异常 → 显示错误，不崩
    const tiles2 = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('判断推理') && plain(n.props.children).includes('点击开始'))
    await click(tiles2[0])
    await settle(40)
    expect(textOf(tr)).toContain('抽题失败：抽题网络故障'); expect(textOf(tr)).not.toContain('面板渲染降级')
    await click(button(tr, '重新抽题'))
    expect(textOf(tr)).toContain('新卷题目')
    await act(async () => { tr.unmount() })
  })

  test('重答本题不重复累加 done；答完一张卷、再来一张后统计重新归零', async () => {
    let idx = 0
    const api = vi.fn((p) => {
      if (p === '/memory') return Promise.resolve({})
      if (p.startsWith('/questions') || p.startsWith('/pool/questions')) {
        idx++
        return Promise.resolve({ questions: [{ id: 'q:a' + idx, no: 1, module: '判断推理', type: '逻辑', stem: '统计试卷题' + idx, options: { A: '甲', B: '乙' }, correctAnswer: 'A' }], count: 1 })
      }
      if (p === '/check') return Promise.resolve({ isCorrect: false, correctAnswer: 'A', analysis: '解析' })
      return Promise.resolve({})
    })
    const tr = await mount(NativePracticeView, { api, onGo: () => {}, onGoWrongbook: () => {} })
    const tile = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('判断推理') && plain(n.props.children).includes('点击开始'))[0]
    await click(tile)
    const pickOpt = async (letter) => { const opt = tr.root.findAll(n => n.type === 'button' && typeof n.props.onClick === 'function' && plain(n.props.children).includes(letter === 'A' ? '甲' : '乙'))[0]; await click(opt) }
    await pickOpt('B'); await click(button(tr, '提交判分'))
    expect(textOf(tr)).toContain('答对 0/1 题')
    await click(button(tr, '重答本题'))
    await pickOpt('B'); await click(button(tr, '提交判分'))
    // 重答同一题（1 道卷）仍应为 0/1，不应虚增为 0/2
    expect(textOf(tr)).toContain('答对 0/1 题'); expect(textOf(tr)).not.toContain('答对 0/2 题')
    await click(button(tr, '本卷已答完 · 再来一张'))
    expect(textOf(tr)).toContain('统计试卷题2')
    await pickOpt('B'); await click(button(tr, '提交判分'))
    expect(textOf(tr)).toContain('答对 0/1 题')
    await act(async () => { tr.unmount() })
  })

  test('考点深链 initialKadian 单题练习分母为 1，不出现本卷（0 题）', async () => {
    const api = vi.fn((p) => {
      if (p === '/memory') return Promise.resolve({})
      if (p.startsWith('/pool/by-kadian')) return Promise.resolve({ questions: [{ id: 'q:k', no: 1, module: '判断推理', type: '逻辑', stem: '考点深链题', options: { A: '甲', B: '乙' }, correctAnswer: 'A', kadian: '图形推理' }] })
      if (p === '/check') return Promise.resolve({ isCorrect: false, correctAnswer: 'A', analysis: '解析' })
      return Promise.resolve({})
    })
    const tr = await mount(NativePracticeView, { api, onGo: () => {}, onGoWrongbook: () => {}, initialKadian: '图形推理' })
    expect(textOf(tr)).toContain('考点深链题')
    const opt = tr.root.findAll(n => n.type === 'button' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('乙'))[0]
    await click(opt); await click(button(tr, '提交判分'))
    expect(textOf(tr)).toContain('本卷（1 题）已完成'); expect(textOf(tr)).not.toContain('本卷（0 题）')
    await act(async () => { tr.unmount() })
  })
})
