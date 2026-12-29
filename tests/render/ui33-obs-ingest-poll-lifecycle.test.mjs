/**
 * UI-33：真实编译 NativeObsView 的后台入库轮询，在受控时钟与隔离 API 上验证：
 * 在途请求不叠发、十五分钟预算不发布迟到响应、卸载中止请求。
 * 只使用合成遥测/域状态与 deferred promise，不启动服务、不读写正式数据。
 */
import { test, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.React = React
globalThis.h = React.createElement
globalThis.require = require
const { NativeObsView } = await import('../../dist/client/views/obs-view.js')
delete globalThis.require

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const advance = async ms => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); await flush() }) }
const textOf = view => JSON.stringify(view.toJSON())
const LIMIT = 15 * 60 * 1000
function domains(ingesting, desc) {
  return {
    domains: [
      { id: 'paper', label: '真题卷', desc, ready: !ingesting, ingesting, sources: ['gwy-zhenti'], views: ['papers'], available: true, details: [] },
      { id: 'question', label: '练习题', desc: '合成常备域', ready: true, ingesting: false, sources: ['xingcezhenti'], views: ['practice'], available: true, details: [] },
    ],
    contracts: { problems: [], consistent: true }, quality: { fresh: true, hint: null },
    pending: ingesting ? [{ id: 'paper', label: '真题卷', sources: ['gwy-zhenti'] }] : [],
    ingesting: ingesting ? [{ id: 'paper', label: '真题卷', sources: ['gwy-zhenti'] }] : [],
    ready: ingesting ? 1 : 2, total: 2,
  }
}
function deferredSignal() {
  const calls = []
  const api = vi.fn((path, opts) => {
    calls.push({ path, opts })
    if (path === '/telemetry') return Promise.resolve({ endpoints: {} })
    if (path === '/capabilities') return Promise.resolve({ endpoints: [], reconciliation: {} })
    if (path === '/lifecycle') return Promise.resolve({ bootMs: 0, stages: [{ stage: 'serve', desc: '合成稳态', state: 'current' }], events: [], current: 'serve' })
    if (path === '/data-domains') {
      // 第一次是挂载主取数；第二次起是后台轮询。用挂起模拟慢盘/传输，不依赖任何真实 API。
      if (calls.filter(c => c.path === '/data-domains').length === 1) return Promise.resolve(domains(true, '初始入库状态'))
      return new Promise(resolve => { pending.push(resolve) }) // 故意忽略 signal，验证代码自身拒收迟到数据
    }
    return Promise.resolve(null)
  })
  const pending = []
  return { api, calls, pending }
}
async function mount(run) {
  let view
  const onReload = vi.fn()
  await act(async () => {
    view = TestRenderer.create(React.createElement(NativeObsView, { api: run.api, onReload, onGo: () => {} }))
    await flush()
  })
  const text = textOf(view)
  expect(text).toContain('白盒管理面板')
  expect(text).toContain('数据域就绪矩阵 · 1/2 就绪')
  expect(text).toContain('入库中')
  return { view, onReload, text: () => textOf(view) }
}
async function unmount(view) {
  if (!view) return
  try { view.root; await act(async () => { view.unmount() }) } catch { /* 已卸载后 finally 的幂等收尾 */ }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-12-29T00:00:00Z'))
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
afterAll(() => { delete globalThis.React; delete globalThis.h; delete globalThis.IS_REACT_ACT_ENVIRONMENT })

test('UI33-01 前一次后台轮询未落地时，后续tick不得叠发新请求，完成后下一周期仍正常', async () => {
  const run = deferredSignal()
  const { view, onReload, text } = await mount(run)
  try {
    await advance(2000)
    expect(run.pending).toHaveLength(1)
    await advance(2000) // 旧请求仍挂起；若周期定时器无在途闸，会发第二路后台查询
    expect(run.pending, '在途期间计时器仍重复发查询').toHaveLength(1)
    expect(onReload).not.toHaveBeenCalled()
    await act(async () => { run.pending[0](domains(false, 'UI33第二轮已完成')); await flush() })
    expect(text()).toContain('数据域就绪矩阵 · 2/2 就绪')
    expect(text()).toContain('UI33第二轮已完成')
    const count = run.calls.length
    await advance(4000)
    expect(run.calls).toHaveLength(count)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await unmount(view) }
})

test('UI33-02 轮询请求慢过十五分钟预算：停止后继查询并中止在途signal，不应用迟到响应', async () => {
  const run = deferredSignal()
  const { view, text } = await mount(run)
  try {
    await advance(2000)
    const firstPoll = run.calls.filter(c => c.path === '/data-domains')[1]
    expect(run.pending).toHaveLength(1)
    expect(firstPoll.opts && firstPoll.opts.signal, '后台轮询没有传可取消AbortSignal').toBeTruthy()
    expect(firstPoll.opts.signal.aborted).toBe(false)
    await advance(LIMIT) // 跨过 15 分钟；in-flight 查询故意忽略 abort，仍可能迟到返回
    expect(run.pending, '十五分钟内慢请求挂起后仍继续叠发').toHaveLength(1)
    expect(firstPoll.opts.signal.aborted, '到观察上限未中止在途请求').toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => { run.pending[0](domains(true, 'UI33超时后迟到数据')); await flush() })
    expect(text(), '超时后迟到响应仍覆盖面板状态').not.toContain('UI33超时后迟到数据')
    expect(text()).toContain('数据域就绪矩阵 · 1/2 就绪')
    const count = run.calls.length
    await advance(6000)
    expect(run.calls).toHaveLength(count)
  } finally { await unmount(view) }
})

test('UI33-03 卸载中止本代后台查询并清掉定时器；忽略signal的迟到响应无副作用', async () => {
  const run = deferredSignal()
  const { view } = await mount(run)
  try {
    await advance(2000)
    const firstPoll = run.calls.filter(c => c.path === '/data-domains')[1]
    expect(run.pending).toHaveLength(1)
    expect(firstPoll.opts && firstPoll.opts.signal, '后台轮询没有传可卸载取消的AbortSignal').toBeTruthy()
    await unmount(view)
    expect(firstPoll.opts.signal.aborted, '卸载后旧HTTP查询仍未中止').toBe(true)
    expect(vi.getTimerCount(), '卸载后后台入库timer仍在').toBe(0)
    await act(async () => { run.pending[0](domains(false, 'UI33卸载后迟到')); await flush() })
    const count = run.calls.length
    await advance(6000)
    expect(run.calls).toHaveLength(count)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await unmount(view) }
})
