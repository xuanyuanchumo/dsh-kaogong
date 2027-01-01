/**
 * AUDIT-08 真实 React 组件回归：图推空态与判分错误、专项刷题判分错误/权威答案、
 * 弱依赖隔离与 papers 错误态、跨源检索竞态/卸载、方法论错误与可达出口。
 * 全部 mock API，不访问网络、真实 DB 或用户数据根；只 import 已构建 client 产物。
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
const { NativeTuxingView, NativePracticeView } = await import('../../dist/client/views/study-view.js')
const { NativePlanView, NativeSearchView } = await import('../../dist/client/views/plan-view.js')
const { NativePapersView } = await import('../../dist/client/views/papers-view.js')
const { NativeHuasheng13View } = await import('../../dist/client/views/huasheng13-view.js')
const { Hs13Overview } = await import('../../dist/client/views/huasheng13-catalog.js')
const { Hs13Trace, Hs13Practice } = await import('../../dist/client/views/huasheng13-practice.js')
const { NativeObsView } = await import('../../dist/client/views/obs-view.js')
delete globalThis.require

afterEach(() => { vi.restoreAllMocks() })
const settle = async (ms = 20) => { await act(async () => { await new Promise(r => setTimeout(r, ms)) }) }
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const plain = (node) => Array.isArray(node) ? node.map(plain).join('')
  : node == null || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : typeof node === 'object' ? plain(node.children) + plain(node.props && node.props.children) : ''
const textOf = tr => plain(tr.toJSON())
const mount = async (Comp, props) => {
  let tr
  await act(async () => { tr = TestRenderer.create(React.createElement(Comp, props)); await flush(); await settle() })
  return tr
}
const button = (tr, label, exact = false) => tr.root.findAllByType('button').find(b => {
  if (typeof b.props.onClick !== 'function') return false
  const t = plain(b.props.children)
  return exact ? t === label : t.includes(label)
})
const click = async (node) => {
  expect(node, '待点击节点不存在').toBeTruthy()
  await act(async () => {
    // 事件处理器可能返回 run() 的未决 Promise；测试只驱动点击，不把整段网络请求 await 进 act（会假超时）。
    const ret = node.props.onClick({ preventDefault() {}, stopPropagation() {} })
    if (ret && typeof ret.catch === 'function') ret.catch(() => {})
    await flush()
  })
  await settle()
}
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }

describe('AUDIT08-UI 图推与刷题判分', () => {
  test('图推空/未就绪列表显示服务端 hint 与重试，不崩；分类结构化错误可重试', async () => {
    const api = vi.fn(async (p) => {
      if (p === '/tuxing/cats') return { ready: true, total: 1, cats: [{ cat: '数量规律', name: '数量规律', count: 9 }] }
      if (p.startsWith('/tuxing/list')) return { ready: false, total: 0, questions: [], hint: 'gk-tuxing 尚在入库，请稍后重试', ingesting: true }
      return {}
    })
    const tr = await mount(NativeTuxingView, { api, onGo: () => {} })
    const tile = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('数量规律') && plain(n.props.children).includes('9 题'))[0]
    await click(tile)
    const out = textOf(tr)
    expect(out).toContain('gk-tuxing 尚在入库'); expect(out).toContain('重试'); expect(out).not.toContain('面板渲染降级')
    expect(button(tr, '去题库管理')).toBeTruthy()
    await act(async () => { tr.unmount() })

    let calls = 0
    const api2 = vi.fn(async (p) => {
      if (p === '/tuxing/cats') return calls++ === 0 ? { error: '分类读取故障', hint: '稍后再试', retryable: true } : { ready: false, total: 0, cats: [], hint: '图形推理数据尚未就绪，请到题库管理安装该源' }
      return {}
    })
    const tr2 = await mount(NativeTuxingView, { api: api2, onGo: () => {} })
    expect(textOf(tr2)).toContain('图形推理分类加载失败：稍后再试'); expect(button(tr2, '重试')).toBeTruthy()
    await click(button(tr2, '重试'))
    expect(textOf(tr2)).toContain('数据尚未就绪')
    await act(async () => { tr2.unmount() })
  })

  test('图推 /api/check 业务错误不揭示/不计分并显示错误；成功用服务端权威答案', async () => {
    let mode = 'error'
    const api = vi.fn(async (p) => {
      if (p === '/tuxing/cats') return { ready: true, total: 1, cats: [] }
      if (p.startsWith('/tuxing/list')) return { ready: true, total: 1, questions: [{ id: 't1', catName: '数量规律', no: 1, ans: 'A', fmt: '单选', imgUrl: '/x.png', src: '' }] }
      if (p === '/check') return mode === 'error'
        ? { error: '判分服务暂不可用', hint: '请稍后重试', retryable: true }
        : { isCorrect: false, correctAnswer: 'B', analysis: '以服务端为准' }
      return {}
    })
    const tr = await mount(NativeTuxingView, { api, onGo: () => {} })
    await click(button(tr, '全部 1'))
    const optA = tr.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function' && n.props.style && n.props.style.width === 54)[0]
    await click(optA)
    await click(button(tr, '提交并看思路'))
    let out = textOf(tr)
    expect(out).toContain('提交判分失败：请稍后重试'); expect(out).not.toContain('回答错误'); expect(out).not.toContain('本次 1 题')
    mode = 'ok'
    await click(button(tr, '提交并看思路'))
    out = textOf(tr)
    expect(out).toContain('正确答案：B'); expect(out).toContain('回答错误'); expect(out).toContain('本次 1 题')
    await act(async () => { tr.unmount() })
  })

  test('专项刷题 /api/check 结构化 error 不判错/不计数、可重试；成功显示服务端答案且仅按确认事件提示入本', async () => {
    let mode = 'error'
    const q = { id: 'q:a', number: 1, no: 1, module: '判断推理', type: '逻辑', stem: '可靠判分测试题', options: { A: '甲选项', B: '乙选项', C: '丙选项', D: '丁选项' }, correctAnswer: 'A', analysis: '解析' }
    const api = vi.fn(async (p) => {
      if (p.startsWith('/questions') || p.startsWith('/pool/questions')) return { questions: [q], count: 1 }
      if (p === '/check') return mode === 'error'
        ? { error: '校验失败', hint: '请重新提交', retryable: true }
        : { isCorrect: false, correctAnswer: 'B', analysis: '服务端解析', wrongEvent: { type: 'collected', sig: 'abc' }, progress: {} }
      return {}
    })
    const tr = await mount(NativePracticeView, { api, onGoWrongbook: () => {}, onGo: () => {}, initialModule: '判断推理', initialSrs: false })
    const opt = tr.root.findAll(n => n.type === 'button' && typeof n.props.onClick === 'function' && plain(n.props.children).includes('甲选项'))[0]
    await click(opt)
    await click(button(tr, '提交判分'))
    let out = textOf(tr)
    expect(out).toContain('判分失败：请重新提交'); expect(out).not.toContain('回答错误'); expect(out).not.toContain('本次 1 题'); expect(button(tr, '重试')).toBeTruthy()
    mode = 'ok'
    await click(button(tr, '提交判分'))
    out = textOf(tr)
    expect(out).toContain('正确答案 B'); expect(out).toContain('回答错误'); expect(out).toContain('已入错题本'); expect(out).toContain('本次 1 题')
    await act(async () => { tr.unmount() })
  })
})

describe('AUDIT08-UI 弱依赖、检索竞态与方法论出口', () => {
  test('useApiMany 弱依赖结构化 error 不拖垮学习计划整页；papers 错误不误报未安装；obs 弱项不拖垮面板', async () => {
    const api = vi.fn(async (p) => {
      if (p === '/plan') return { phases: [{ id: 'p1', name: '基础阶段' }], days: [{ day: 1 }] }
      if (p === '/plan/schedule') return { error: '排程不可用', hint: '画像未就绪', retryable: true }
      if (p === '/progress') return { day: 1 }
      if (p.startsWith('/papers')) return { error: '列表临时失败', hint: '请稍后重试', retryable: true }
      return {}
    })
    const tr = await mount(NativePlanView, { api, onGo: () => {} })
    const planText = textOf(tr)
    expect(planText).toContain('学习计划'); expect(planText).toContain('1 阶段'); expect(planText).not.toContain('学习计划加载失败')
    await act(async () => { tr.unmount() })
    const tr2 = await mount(NativePapersView, { api, onGo: () => {} })
    const out = textOf(tr2)
    expect(out).toContain('列表临时失败'); expect(out).toContain('请稍后重试'); expect(button(tr2, '重试')).toBeTruthy(); expect(out).not.toContain('尚未就绪'); expect(out).not.toContain('未安装')
    await act(async () => { tr2.unmount() })

    const apiObs = vi.fn(async (p) => {
      if (p === '/telemetry') return { endpoints: { '/api/status': { count: 1, errors: 0, p50: 1, p95: 2, series: [1] } }, histogram: {}, alerts: [], topSlow: [], uptimeSec: 100, totalRequests: 1, qpsWindow: 0, coverage: 0.5, activeEndpoints: 1, declaredEndpoints: 1 }
      if (p === '/capabilities') return { endpoints: [{ path: '/api/status', label: '状态', consumers: ['ui:test'] }], reconciliation: {}, lifecycle: { stages: [], events: [], current: '' }, plugin: { id: 'kaogong', version: '1.57.0' } }
      if (p === '/lifecycle') return { error: '生命周期日志不可用', hint: '稍后重试', retryable: true }
      if (p === '/essay/history') return { error: '申论历史不可用', hint: '卡片降级', retryable: true }
      return {}
    })
    const tr3 = await mount(NativeObsView, { api: apiObs, onGo: () => {} })
    expect(textOf(tr3)).toContain('白盒管理面板'); expect(textOf(tr3)).not.toContain('白盒面板加载失败')
    await act(async () => { tr3.unmount() })
  })

  test('知识检索旧 md 慢响应不能覆盖新 unified 结果；切源取消旧请求且卸载不落状态', async () => {
    const pending = []
    const api = vi.fn((p, opt) => {
      if (p === '/search/providers') return Promise.resolve({ providers: [{ id: 'pool', label: '题库' }] })
      const d = deferred(); pending.push({ p, opt, ...d }); return d.promise
    })
    const tr = await mount(NativeSearchView, { api, onGo: () => {} })
    const input = () => tr.root.findAllByType('input').find(x => typeof x.props.onChange === 'function')
    await act(async () => { input().props.onChange({ target: { value: 'alpha' } }); await flush() })
    await click(button(tr, '检索', true))
    const old = pending[0]; expect(old.p).toContain('/search?q=alpha')
    const srcBtn = (s) => tr.root.findAllByType('button').find(b => b.props['data-kg-search-src'] === s)
    await click(srcBtn('unified'))
    await act(async () => { input().props.onChange({ target: { value: 'beta' } }); await flush() })
    await click(button(tr, '检索', true))
    expect(old.opt && old.opt.signal && old.opt.signal.aborted).toBe(true)
    const uni = pending.find(x => x.p.startsWith('/search/unified'))
    expect(uni).toBeTruthy()
    await act(async () => { uni.resolve({ results: [{ provider: 'pool', source: '统一题库', title: 'NEW_UNIFIED_beta', snippet: '新结果' }], groups: [] }); await flush() })
    await settle()
    await act(async () => { old.resolve({ results: [{ file: 'OLD_MD_SNIPPET', snippet: '旧结果' }] }); await flush() })
    await settle()
    const out = textOf(tr)
    expect(out).toContain('NEW_UNIFIED_beta'); expect(out).not.toContain('OLD_MD_SNIPPET')
    await act(async () => { input().props.onChange({ target: { value: 'gamma' } }); await flush() })
    await click(button(tr, '检索', true))
    const gamma = pending[pending.length - 1]
    await act(async () => { tr.unmount() })
    expect(gamma.opt?.signal?.aborted).toBe(true)
    await act(async () => { gamma.resolve({ results: [{ provider: 'pool', title: 'AFTER_UNMOUNT', snippet: '' }], groups: [] }); await flush() })
  })

  test('方法论 trace 过期语料入口真 button 且父视图透传 onGo；未注入不渲染死控件；coverage error 不显示齐全', async () => {
    const staleTrace = { at: 100, endpoints: {}, searches: {}, docs: {}, corpus: { source: 'db', buildMs: 1, updateHint: { stale: true, lastChangedAt: '2025-01-01', lastChangedDaysAgo: 40 } } }
    const spy = vi.fn()
    const tr = await mount(NativeHuasheng13View, { api: async p => p === '/huasheng13/trace' ? staleTrace : {}, initialSection: 'trace', onGo: spy })
    const tab = tr.root.findAll(n => n.props && n.props['data-kg-hs13-tab'] === 'trace')[0]
    await click(tab)
    const upd = button(tr, '去题库管理更新')
    expect(upd).toBeTruthy(); expect(upd.props.type).toBe('button')
    await click(upd)
    expect(spy).toHaveBeenCalledWith('repos', {})
    await act(async () => { tr.unmount() })
    const tr3 = await mount(Hs13Trace, { api: async () => staleTrace })
    expect(button(tr3, '去题库管理更新')).toBeFalsy()
    await act(async () => { tr3.unmount() })
    const tr4 = await mount(Hs13Overview, { api: async p => p === '/huasheng13/catalog' ? { modules: [], meta: { docCount: 0 } } : { error: 'coverage failed', degraded: true, hint: '索引不可用' } })
    const out = textOf(tr4)
    expect(out).toContain('覆盖矩阵暂不可用'); expect(out).toContain('索引不可用'); expect(out).not.toContain('六模块语料维度齐全')
    expect(button(tr4, '重试')).toBeTruthy()
    await act(async () => { tr4.unmount() })
    // 方法论文档练习清单：结构化错误与网络异常都显示可见错误+重试，不伪装成正在读取/空清单；
    // 重试成功后再显示实际练习集。
    let practiceCalls = 0
    const practiceApi = vi.fn(async (p) => {
      if (p === '/huasheng13/catalog') return practiceCalls++ === 0
        ? { error: 'catalog failed', hint: '语料目录暂时不可用', retryable: true }
        : { modules: [{ label: '资料分析', examples: [{ file: 'ziliao-lianxi', title: '资料练习' }] }] }
      if (p.startsWith('/huasheng13/practice')) return { items: [] }
      return {}
    })
    const tr5 = await mount(Hs13Practice, { api: practiceApi })
    expect(textOf(tr5)).toContain('练习清单加载失败：语料目录暂时不可用')
    expect(textOf(tr5)).not.toContain('练习清单读取中')
    await click(button(tr5, '重试'))
    expect(textOf(tr5)).not.toContain('练习清单加载失败')
    expect(textOf(tr5)).toContain('资料分析 · 资料练习')
    await act(async () => { tr5.unmount() })
    const tr6 = await mount(Hs13Practice, { api: async p => {
      if (p === '/huasheng13/catalog') throw new Error('catalog network down')
      if (p.startsWith('/huasheng13/practice')) return { items: [] }
      return {}
    } })
    expect(textOf(tr6)).toContain('练习清单加载失败：catalog network down')
    expect(button(tr6, '重试')).toBeTruthy()
    await act(async () => { tr6.unmount() })
  })
})
