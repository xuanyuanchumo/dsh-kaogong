/**
 * UI-35：真实编译 NativeObsView 的手动刷新生命周期。
 * 隔离父层沿用真实 client.tsx 的 route.key(tick)+onReload 约定；API/数据为合成桩，不访问服务或正式数据。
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

const NOW = new Date('2026-12-29T05:00:00Z')
const STAMP = '刷新于 ' + NOW.toLocaleTimeString()
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const advance = async ms => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); await flush() }) }
// React元素的文本在props.children；TestRenderer.toJSON的节点把children放在同一层。
const plainText = node => Array.isArray(node) ? node.map(plainText).join('')
  : node == null || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node.children) ? plainText(node.children) : node.props ? plainText(node.props.children) : ''
// 过滤和状态都从当前真实渲染树读取，不持有子实例 ref（它不是forwardRef组件）。
const buttonNamed = (root, label) => root.root.findAllByType('button').find(b => typeof b.props.onClick === 'function' && plainText(b.props.children) === label)
const pageText = root => plainText(root.toJSON())
const hasButton = (root, label) => !!buttonNamed(root, label)
const telemetryReads = () => calls.filter(p => p === '/telemetry').length

let calls
let visits
let Parent

function fixture() {
  return {
    domains: { domains: [{ id: 'paper', label: '合成域', desc: '就绪', ready: true, ingesting: false, available: true, sources: ['fixture'], views: [] }], contracts: { consistent: true, problems: [] }, quality: { fresh: true, hint: null }, ingesting: [], pending: [], ready: 1, total: 1 },
    telemetry: { endpoints: { '/api/status': { count: 1, errors: 0, p50: 1, p95: 2, series: [1] }, '/api/questions': { count: 2, errors: 0, p50: 1, p95: 2, series: [2] } }, histogram: {}, alerts: [], topSlow: [], uptimeSec: 100, totalRequests: 1, qpsWindow: 0, coverage: 0.5, activeEndpoints: 2, declaredEndpoints: 2 },
    capabilities: { endpoints: [{ path: '/api/status', label: '合成状态', consumers: ['ui:test'] }, { path: '/api/questions', label: '合成抽题', consumers: ['ui:test'] }], reconciliation: {}, lifecycle: { stages: [{ stage: 'serve', desc: '合成稳态', state: 'current' }], events: [], current: 'serve' }, plugin: { id: 'kaogong', version: '1.54.1' } },
    lifecycle: { bootMs: 0, stages: [{ stage: 'serve', desc: '合成稳态', state: 'current' }], events: [], current: 'serve' },
    cache: {}, workspaces: [], essay: {}, exam: {}, trace: {}, coverage: {}, catalog: {}, migration: null,
  }
}
const data = fixture()
const requests = { '/telemetry': data.telemetry, '/capabilities': data.capabilities, '/lifecycle': data.lifecycle, '/data-domains': data.domains, '/cache': data.cache, '/workspaces': data.workspaces, '/essay/history': data.essay, '/paper/exam/history': data.exam, '/huasheng13/trace': data.trace, '/huasheng13/coverage': data.coverage, '/huasheng13/catalog': data.catalog, '/pool/migration': data.migration }
const runApi = vi.fn(async path => {
  if (!Object.prototype.hasOwnProperty.call(requests, path)) throw new Error('unexpected UI35 API path: ' + path)
  calls.push(path)
  return requests[path]
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(NOW)
  calls = []
  visits = []
  runApi.mockClear()
  // 忠实模拟父路由：手动onReload改tick、图谱route.key(tick)更换，从而卸载并重新挂载子实例。
  Parent = function Ui35Host({ paused }) {
    const [tick, setTick] = React.useState(0)
    if (paused) return React.createElement('span', { 'data-ui35-away': '1' }, '合成相邻页面')
    return React.createElement(NativeObsView, {
      key: 'o' + tick, api: runApi, onGo: () => {},
      onReload: () => { visits.push(tick); setTick(t => t + 1) },
    })
  }
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
afterAll(() => { delete globalThis.React; delete globalThis.h; delete globalThis.IS_REACT_ACT_ENVIRONMENT })

async function mountParent() {
  let root
  await act(async () => { root = TestRenderer.create(React.createElement(Parent, { paused: false })); await flush(); await flush() })
  expect(pageText(root)).toContain('白盒管理面板')
  expect(hasButton(root, '刷新')).toBe(true)
  expect(telemetryReads()).toBe(1)
  return root
}
const clickButton = async handler => { await act(async () => { handler.props.onClick(); await flush() }) }
const leave = async root => { await act(async () => { root.update(React.createElement(Parent, { paused: true })); await flush() }) }
const reenter = async root => { await act(async () => { root.update(React.createElement(Parent, { paused: false })); await flush(); await flush() }) }

test('UI35-01 正常手动刷新：原位重取并保留筛选，新请求期间可见刷新中，500ms后才解锁并显示刷新时间', async () => {
  const root = await mountParent()
  try {
    const filter = root.root.findAllByType('input').find(n => n.props['aria-label'] === '过滤端点')
    expect(filter).toBeTruthy()
    await act(async () => { filter.props.onChange({ target: { value: '/api/status' } }); await flush() })
    const before = telemetryReads()
    await clickButton(buttonNamed(root, '刷新'))
    expect(telemetryReads(), '手动刷新没有重新读取遥测').toBe(before + 1)
    expect(hasButton(root, '刷新中…'), '重新挂起或新建实例丢失了刷新中反馈').toBe(true)
    expect(root.root.findAllByType('input').find(n => n.props['aria-label'] === '过滤端点').props.value, '刷新不应丢掉当前筛选').toBe('/api/status')
    expect(pageText(root)).not.toContain(STAMP)
    await advance(499)
    expect(hasButton(root, '刷新中…'), '未到500ms就已提前解锁').toBe(true)
    expect(pageText(root)).not.toContain(STAMP)
    await advance(1)
    expect(hasButton(root, '刷新'), '刷新完成后没有恢复按钮').toBe(true)
    expect(pageText(root), '刷新于时间没有显示在当前面板').toContain(STAMP)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await act(async () => { root.unmount() }) }
})

test('UI35-02 刷新期间离开当前面板：卸载撤掉本代计时器；重新进入不继承旧代的刷新中或完成时间', async () => {
  const root = await mountParent()
  try {
    const before = telemetryReads()
    await clickButton(buttonNamed(root, '刷新'))
    expect(telemetryReads()).toBe(before + 1)
    expect(hasButton(root, '刷新中…')).toBe(true)
    expect(vi.getTimerCount(), '刷新反馈没有本代的500ms计时').toBe(1)
    await leave(root)
    expect(vi.getTimerCount(), '卸载后仍遗留刷新计时器').toBe(0)
    await advance(1000)
    await reenter(root)
    expect(pageText(root)).toContain('白盒管理面板')
    expect(hasButton(root, '刷新')).toBe(true)
    expect(hasButton(root, '刷新中…'), '新进入不应沿用上一观察者的刷新中状态').toBe(false)
    expect(pageText(root), '新进入不应沿用旧实例的刷新完成时间').not.toContain(STAMP)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await act(async () => { root.unmount() }) }
})

test('UI35-03 同一渲染帧连点刷新与计时重入：只增发一次重取与一个计时，到点收尾后再次刷新可重新开始', async () => {
  const root = await mountParent()
  try {
    const before = telemetryReads()
    const stale = buttonNamed(root, '刷新')
    await act(async () => { stale.props.onClick(); stale.props.onClick(); await flush() })
    expect(telemetryReads(), '同帧双击叠发刷新请求').toBe(before + 1)
    expect(vi.getTimerCount(), '同帧双击留下重叠的完成计时').toBe(1)
    expect(hasButton(root, '刷新中…')).toBe(true)
    await advance(499)
    expect(hasButton(root, '刷新中…')).toBe(true)
    await advance(1)
    expect(hasButton(root, '刷新')).toBe(true)
    expect(pageText(root)).toContain(STAMP)
    expect(vi.getTimerCount()).toBe(0)
    await clickButton(buttonNamed(root, '刷新'))
    expect(telemetryReads()).toBe(before + 2)
    expect(hasButton(root, '刷新中…'), '完成一次恢复后再次刷新无法进入进行态').toBe(true)
    await advance(500)
    expect(hasButton(root, '刷新')).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await act(async () => { root.unmount() }) }
})
