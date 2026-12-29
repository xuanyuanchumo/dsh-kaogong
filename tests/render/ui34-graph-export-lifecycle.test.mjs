/**
 * UI-34：真实编译图谱视图的 PNG 导出生命周期边界。
 * 真实 React + 合成画布回调（可控延迟 toBlob）；document/URL 与 PNG blob 仅为明确命名的下载桩。
 * 不读写正式数据、不启动服务，不访问真实浏览器下载目录或网络。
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
const { NativeGraphView } = await import('../../dist/client/views/graph-view.js')
delete globalThis.require

const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const advance = async ms => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); await flush() }) }
const rawLabel = node => Array.isArray(node) ? node.map(rawLabel).join('')
  : node == null || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : node.props ? rawLabel(node.props.children) : ''
const labelText = node => JSON.stringify(node, (key, value) => key === '_owner' || key === '_store' ? '[React内部引用]' : value)
const clickButton = async (view, needle) => {
  const b = view.root.findAllByType('button').find(n => typeof n.props.onClick === 'function' && rawLabel(n.props.children).includes(needle))
  expect(b, '预期按钮未渲染: ' + needle).toBeTruthy()
  await act(async () => { b.props.onClick(); await flush() })
}

const originals = { DOCUMENT: globalThis.document, URL: globalThis.URL, Blob: globalThis.Blob }
let downloadStub
let pendingExports
let originalUrlSeq = 0
let canvases

function setupDownloadBoundary() {
  // 只替换浏览器下载边界的构造/对象URL/Blob；组件本身、React和引擎都是真实构建。
  pendingExports = []
  canvases = []
  downloadStub = { links: [], blobs: [], clicks: [], removed: [], appends: [], createdUrls: [], revokedUrls: [], events: [] }
  class SyntheticURL extends originals.URL {}
  SyntheticURL.createObjectURL = blob => { const url = 'blob:ui34-synthetic/' + (++originalUrlSeq); downloadStub.createdUrls.push({ url, blob }); return url }
  SyntheticURL.revokeObjectURL = url => { downloadStub.revokedUrls.push(url) }
  class SyntheticBlob {
    constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; downloadStub.blobs.push(this) }
  }
  globalThis.URL = SyntheticURL
  globalThis.Blob = SyntheticBlob
  globalThis.document = {
    createElement(tag) {
      expect(tag).toBe('a')
      const a = {
        href: '', download: '',
        click() {
          downloadStub.clicks.push({ href: a.href, download: a.download })
          downloadStub.events.push('click')
          if (downloadStub.failClick) throw new Error('UI34 synthetic click failure')
        },
        remove() { downloadStub.removed.push(a); downloadStub.events.push('remove') },
      }
      downloadStub.links.push(a)
      return a
    },
    body: {
      appendChild(a) {
        downloadStub.appends.push(a)
        downloadStub.events.push('append')
        if (downloadStub.failAppend) throw new Error('UI34 synthetic append failure')
      },
      removeChild(a) { downloadStub.removed.push(a); downloadStub.events.push('remove') },
    },
  }
}

async function mountGraph() {
  const nodes = [{ id: 'plugin:ui34a', type: 'plugin', label: '合成知识点甲' }, { id: 'view:ui34b', type: 'view', label: '合成知识点乙' }]
  const edges = [{ source: 'plugin:ui34a', target: 'view:ui34b', rel: 'registers', weight: 1 }]
  // 与当前 /api/graph 顶层响应一致：analytics/rank/health/metrics 并列在顶层，不是 graph 子对象。
  const payload = {
    nodes, edges, metrics: { V: 2, E: 1, density: 0.2, components: 1, orphans: [] },
    analytics: { communities: [{ id: 'plugin:ui34a', size: 2, members: [nodes[0].id, nodes[1].id] }], degree: {}, degreeStats: {}, betweenness: [], clustering: { avg: 0.5 }, layers: {} },
    rank: [], health: { total: 1 }, nodeMeta: {}, edgeMeta: {}, layout: {},
  }
  const api = vi.fn(async p => p === '/graph' ? payload : p === '/stats' ? { mastery: {}, available: true } : null)
  const createNodeMock = el => {
    if (el.type === 'canvas') {
      const label = typeof el.props.className === 'string' ? el.props.className : ''
      const cv = {
        width: 800, height: 500, style: {},
        getContext: () => null, // 引擎使用已有的无2D stub 降级；导出仍应使用真实 canvas 边界，无需伪画 2D 帧。
        getBoundingClientRect: () => ({ width: 800, height: 500, top: 0, left: 0 }),
        addEventListener() {}, removeEventListener() {},
        toBlob(callback, mime) {
          expect(mime).toBe('image/png')
          pendingExports.push(callback)
        },
      }
      canvases.push(cv)
      return cv
    }
    if (el.type === 'div') return { getBoundingClientRect: () => ({ width: 900, height: 500 }), clientWidth: 900, addEventListener() {}, removeEventListener() {} }
    return {}
  }
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(NativeGraphView, { api, wsKey: 'ui34-synthetic' }), { createNodeMock }); await flush(); await flush() })
  expect(view.root.findAllByType('button').some(b => rawLabel(b.props.children) === '导出 PNG')).toBe(true)
  return { view, api }
}
async function unmount(view) {
  if (!view) return
  try { view.root; await act(async () => { view.unmount() }) } catch { /* 已卸载的 finally 收尾 */ }
}
const pendingBlob = () => new globalThis.Blob(['synthetic PNG bytes'], { type: 'image/png' })

beforeAll(() => { setupDownloadBoundary() })
afterAll(() => {
  globalThis.document = originals.DOCUMENT
  globalThis.URL = originals.URL
  globalThis.Blob = originals.Blob
  delete globalThis.React; delete globalThis.h; delete globalThis.IS_REACT_ACT_ENVIRONMENT
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-12-29T00:00:00Z'))
  setupDownloadBoundary()
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

test('UI34-01 正常导出：toBlob返回后创建PNG下载链接，点击与移除，并在3秒后释放对象URL', async () => {
  const { view } = await mountGraph()
  try {
    await clickButton(view, '导出 PNG')
    expect(pendingExports).toHaveLength(1)
    expect(downloadStub.clicks).toEqual([])
    // 普通设置变化会重渲染同一张图；尚未返回的编码回调不能因此被丢失。
    await clickButton(view, '社区')
    await act(async () => { pendingExports[0](pendingBlob()); await flush() })
    expect(downloadStub.events).toEqual(['append', 'click', 'remove'])
    expect(downloadStub.clicks).toHaveLength(1)
    expect(downloadStub.clicks[0].download).toMatch(/^kaogong-graph-2x1\.png$/)
    expect(downloadStub.clicks[0].href).toBe(downloadStub.createdUrls[0].url)
    expect(downloadStub.blobs[0].type).toBe('image/png')
    expect(downloadStub.revokedUrls).toEqual([])
    await advance(2999)
    expect(downloadStub.revokedUrls).toEqual([])
    await advance(1)
    expect(downloadStub.revokedUrls).toEqual([downloadStub.createdUrls[0].url])
    expect(vi.getTimerCount()).toBe(0)
  } finally { await unmount(view) }
})

test('UI34-02 导出编码仍是异步时卸载图谱：迟到的toBlob完成不得在新页面触发下载或定时释放', async () => {
  const run = await mountGraph()
  try {
    await clickButton(run.view, '导出 PNG')
    expect(pendingExports).toHaveLength(1)
    await unmount(run.view)
    await act(async () => { pendingExports[0](pendingBlob()); await flush() })
    expect(downloadStub.clicks, '卸载后迟到编码结果仍触发下载').toEqual([])
    expect(downloadStub.createdUrls, '卸载后迟到编码结果仍占用/创建对象URL').toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    await advance(5000)
    expect(downloadStub.clicks).toEqual([])
    expect(downloadStub.revokedUrls).toEqual([])
  } finally { await unmount(run.view) }
})

test('UI34-03 点击下载后尚未释放URL时切走图谱：本代释放计时取消并立即归还自己URL，不干扰后继导出的对象URL', async () => {
  const run = await mountGraph()
  try {
    await clickButton(run.view, '导出 PNG')
    await act(async () => { pendingExports[0](pendingBlob()); await flush() })
    expect(downloadStub.createdUrls).toHaveLength(1)
    const oldUrl = downloadStub.createdUrls[0].url
    await unmount(run.view)
    // 已触发下载的旧URL应随观察者收尾释放；不能延后3秒或在后继图谱运行时误释放新URL。
    expect(downloadStub.createdUrls, '旧对象URL不是本次唯一创建').toHaveLength(1)
    expect(downloadStub.revokedUrls, '切走图谱后旧对象URL仍挂到延迟定时').toEqual([oldUrl])
    expect(downloadStub.clicks).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    await advance(5000)
    expect(downloadStub.revokedUrls).toEqual([oldUrl])
    // 重新打开图谱是新一代：旧代已撤的计时不能影响新导出的URL，也不能被提前归还。
    const next = await mountGraph()
    try {
      await clickButton(next.view, '导出 PNG')
      await act(async () => { pendingExports.at(-1)(pendingBlob()); await flush() })
      expect(downloadStub.createdUrls).toHaveLength(2)
      const newUrl = downloadStub.createdUrls[1].url
      expect(downloadStub.revokedUrls).toEqual([oldUrl])
      await advance(2999)
      expect(downloadStub.revokedUrls).toEqual([oldUrl])
      await advance(1)
      expect(downloadStub.revokedUrls).toEqual([oldUrl, newUrl])
      expect(vi.getTimerCount()).toBe(0)
    } finally { await unmount(next.view) }
  } finally { await unmount(run.view) }
})

test('UI34-04 创建或触发链接失败仍释放已建对象URL，不遗留失效链接且不抛出面板', async () => {
  const { view } = await mountGraph()
  try {
    for (const mode of ['failAppend', 'failClick']) {
      const before = downloadStub.createdUrls.length
      downloadStub.failAppend = mode === 'failAppend'
      downloadStub.failClick = mode === 'failClick'
      const pendingCount = pendingExports.length
      await clickButton(view, '导出 PNG')
      expect(pendingExports, mode + ' 没有调用真实画布toBlob').toHaveLength(pendingCount + 1)
      await act(async () => { pendingExports[pendingCount](pendingBlob()); await flush() })
      expect(downloadStub.createdUrls, mode + ' 未创建本次对象URL').toHaveLength(before + 1)
      const url = downloadStub.createdUrls.at(-1).url
      expect(downloadStub.revokedUrls, mode + ' 失败后没有释放对象URL').toContain(url)
      expect(labelText(view.toJSON())).toContain('交互图谱')
      expect(view.root.findAll(n => n.props && n.props.role === 'alert')).toEqual([])
      await advance(3500)
      expect(downloadStub.revokedUrls.filter(u => u === url)).toHaveLength(1)
      if (mode === 'failClick') {
        expect(downloadStub.events, '下载点击抛错后仍遗留已追加链接').toContain('remove')
        expect(downloadStub.removed).toContain(downloadStub.appends.at(-1))
      }
    }
  } finally { await unmount(view) }
})

test('UI34-05 无实际blob/编码失败：不触发下载也不创建对象URL，面板仍可继续使用', async () => {
  const { view } = await mountGraph()
  try {
    await clickButton(view, '导出 PNG')
    await act(async () => { pendingExports[0](null); await flush() })
    expect(downloadStub.createdUrls).toEqual([])
    expect(downloadStub.clicks).toEqual([])
    const pendingCount = pendingExports.length
    await clickButton(view, '导出 PNG')
    expect(pendingExports, '空blob没有消耗掉后续导出按钮/函数').toHaveLength(pendingCount + 1)
    await act(async () => { pendingExports[pendingCount](pendingBlob()); await flush() })
    expect(downloadStub.blobs).toHaveLength(1)
    expect(downloadStub.clicks).toHaveLength(1)
    expect(downloadStub.createdUrls).toHaveLength(1)
    await advance(3000)
    expect(downloadStub.revokedUrls).toHaveLength(1)
  } finally { await unmount(view) }
})
