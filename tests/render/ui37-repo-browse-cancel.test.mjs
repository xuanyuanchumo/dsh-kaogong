/**
 * UI-37：真实编译 NativeReposView 的仓库目录浏览请求归属。
 * 真实 React + TestRenderer；隔离 api 只提供合成仓库/浏览数据，不读取磁盘目录、不启动 git、不写正式数据。
 */
import { test, expect, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.React = React
globalThis.h = React.createElement
globalThis.require = require
const { NativeReposView } = await import('../../dist/client/views/repos-view.js')
delete globalThis.require

const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const plain = node => Array.isArray(node) ? node.map(plain).join('')
  : node == null || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node.children) ? plain(node.children) : node.props ? plain(node.props.children) : ''
const buttons = view => view.root.findAllByType('button').filter(b => typeof b.props.onClick === 'function')
const clickableDivs = view => view.root.findAll(n => n.type === 'div' && typeof n.props.onClick === 'function')
const button = (view, label) => buttons(view).find(b => plain(b.props.children).trim() === label)
async function click(node, label) {
  expect(node, '未找到控件 ' + (label || '')).toBeTruthy()
  await act(async () => { node.props.onClick(); await flush() })
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const repo = (key, present = true) => ({ key, tier: present ? 'required' : 'optional', size: '3MB', desc: '合成仓库 ' + key, upstream: '', present, isGit: true, files: 2, health: present ? 'ok' : 'absent', lastCommitAt: null, job: null })
const listing = (key, sub, items, extra = {}) => ({ key, sub, items, total: items.length, limit: 120, truncated: false, ...extra })
const ROOT_LISTING = {
  alpha: listing('alpha', '', [{ name: 'docs', dir: true, size: null }, { name: '说明.md', dir: false, size: 2048 }]),
  beta: listing('beta', '', [{ name: 'notes', dir: true, size: null }, { name: '索引.md', dir: false, size: 1024 }]),
  'alpha/docs': listing('alpha', 'docs', [{ name: 'guide.md', dir: false, size: 1024 }]),
  'beta/notes': listing('beta', 'notes', [{ name: 'new.md', dir: false, size: 512 }]),
}
const state = { status: null, location: null, calls: [], pending: [], offlineBrowse: false }
const statusPayload = () => ({
  root: 'D:/ui37-synthetic-repos', rootSource: 'managed-default', mirror: '', git: true,
  previousRoot: null, previousRootRepos: 0, diskFreeMB: 51200, recentJobs: [],
  self: { name: 'dsh-kaogong', version: '1.54.1', repo: '', homepage: '', releases: '', issues: '' },
  repos: [repo('alpha'), repo('beta'), { ...repo('absent', false), tier: 'optional' }], summary: { total: 3, present: 2, requiredMissing: [], running: 0, health: { ok: 2, 'no-git': 0, 'half-clone': 0, empty: 0, absent: 1 } },
})
const locationPayload = { userDataRoot: 'D:/ui37-synthetic-data', source: 'managed-default', reposRoot: { root: 'D:/ui37-synthetic-repos', source: 'managed-default' }, pkgResidual: [], migration: { status: 'migrated', movedCount: 0 }, legacyPkgRepos: { exists: false, count: 0 } }
const requestOf = (path, opts) => {
  const u = new URL(path, 'http://ui37.invalid')
  return { path: u.pathname, key: u.searchParams.get('key') || '', sub: u.searchParams.get('sub') || '', method: opts?.method || 'GET' }
}
let api
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-12-29T05:00:00Z'))
  state.status = statusPayload()
  state.location = locationPayload
  state.calls = []
  state.pending = []
  state.offlineBrowse = false
  api = vi.fn((path, opts) => {
    const req = requestOf(String(path), opts)
    state.calls.push({ ...req, opts })
    if (req.path === '/repos' && req.method === 'GET') return Promise.resolve(state.status)
    if (req.path === '/data-location') return Promise.resolve(state.location)
    if (req.path === '/repos/browse' && req.method === 'GET') {
      if (state.offlineBrowse) return Promise.reject(new Error('UI37 模拟目录离线'))
      const gate = state.pending.shift()
      if (gate) return gate.promise
      const reply = ROOT_LISTING[req.key + (req.sub ? '/' + req.sub : '')]
      return Promise.resolve(reply || { error: '测试目录不可用' })
    }
    throw new Error('UI37 unexpected path/method: ' + req.path + ' ' + req.method)
  })
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
afterAll(() => { delete globalThis.React; delete globalThis.h; delete globalThis.IS_REACT_ACT_ENVIRONMENT })

async function mount() {
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(NativeReposView, { api })); await flush(); await flush() })
  expect(plain(view.toJSON())).toContain('数据根与镜像代理')
  expect(button(view, '浏览'), '真实仓库列表未渲染浏览按钮').toBeTruthy()
  return view
}
async function unmount(view) { if (!view) return; try { view.root; await act(async () => { view.unmount() }) } catch { /* 幂等清理 */ } }
const browseRequests = () => state.calls.filter(c => c.path === '/repos/browse' && c.method === 'GET')
const pendingGate = () => { const gate = deferred(); state.pending.push(gate); return gate }

test('UI37-01 正常打开/下钻/返回上级：显示目录与文件，子目录点击加载对应列出项', async () => {
  const view = await mount()
  try {
    await click(button(view, '浏览'))
    expect(plain(view.toJSON())).toContain('浏览 · alpha')
    expect(plain(view.toJSON())).toContain('说明.md')
    await click(clickableDivs(view).find(n => plain(n).includes('docs')))
    expect(plain(view.toJSON())).toContain('浏览 · alpha / docs')
    expect(plain(view.toJSON())).toContain('guide.md')
    expect(plain(view.toJSON())).not.toContain('说明.md')
    expect(button(view, '上级')).toBeTruthy()
    await click(button(view, '上级'))
    expect(plain(view.toJSON())).toContain('浏览 · alpha')
    expect(plain(view.toJSON())).toContain('说明.md')
    expect(browseRequests().map(c => [c.key, c.sub])).toEqual([['alpha', ''], ['alpha', 'docs'], ['alpha', '']])
  } finally { await unmount(view) }
})

test('UI37-02 打开alpha的子目录后关闭抽屉，旧回包不得重新打开浏览卡或重建旧目录', async () => {
  const view = await mount()
  try {
    await click(button(view, '浏览')) // alpha root immediate
    const oldDocDir = pendingGate(ROOT_LISTING['alpha/docs'])
    await click(clickableDivs(view).find(n => plain(n).includes('docs')))
    expect(button(view, '关闭'), '目录加载中仍可显示关闭按钮').toBeTruthy()
    await click(button(view, '关闭'))
    expect(plain(view.toJSON()), '关闭后旧回包又把抽屉重新打开').not.toContain('浏览 · alpha')
    expect(plain(view.toJSON())).not.toContain('guide.md')
    // 即使底层无视abort，旧回包最终落地也不得写入当前浏览状态。
    await act(async () => { oldDocDir.resolve(ROOT_LISTING['alpha/docs']); await flush() })
    expect(plain(view.toJSON()), '关闭后迟到回包复活旧浏览卡').not.toContain('浏览 · alpha')
    expect(plain(view.toJSON())).not.toContain('guide.md')
    expect(browseRequests().at(-1).opts?.signal, '浏览子目录未附带可取消signal').toBeTruthy()
    expect(browseRequests().at(-1).opts?.signal?.aborted, '关闭未取消本代在途目录请求').toBe(true)
  } finally { await unmount(view) }
})

test('UI37-03 从alpha切换到beta：旧alpha目录结果不得覆盖刚点开的beta浏览；只认最新选仓', async () => {
  const view = await mount()
  try {
    const alphaGate = pendingGate(ROOT_LISTING.alpha)
    const betaGate = pendingGate(ROOT_LISTING.beta)
    await click(button(view, '浏览')) // alpha slow
    expect(browseRequests().at(-1).key).toBe('alpha')
    // 目录未回来时直接点另一个仓库的浏览入口；两者不得串数据。
    const browses = buttons(view).filter(b => plain(b.props.children).trim() === '浏览')
    expect(browses.length, '需两个真实可点浏览入口').toBe(2)
    await click(browses[1]) // beta slow, alpha stale
    expect(browseRequests().map(c => c.key)).toEqual(['alpha', 'beta'])
    await act(async () => { betaGate.resolve(ROOT_LISTING.beta); await flush(); await flush() })
    expect(plain(view.toJSON())).toContain('浏览 · beta')
    expect(plain(view.toJSON())).toContain('索引.md')
    await act(async () => { alphaGate.resolve(ROOT_LISTING.alpha); await flush(); await flush() })
    expect(plain(view.toJSON()), '迟到的alpha替换了当前beta').toContain('浏览 · beta')
    expect(plain(view.toJSON())).toContain('索引.md')
    expect(plain(view.toJSON())).not.toContain('浏览 · alpha')
    expect(plain(view.toJSON())).not.toContain('说明.md')
    expect(browseRequests()[0].opts?.signal?.aborted, '切换仓库未取消旧alpha目录请求').toBe(true)
    expect(browseRequests()[1].opts?.signal?.aborted, '已完成的beta请求不应被误取消').not.toBe(true)
  } finally { await unmount(view) }
})

test('UI37-04 快速进入后关闭再重开、或同目录连选时只认最新结果：旧错误不得覆盖当前目录', async () => {
  const view = await mount()
  try {
    await click(button(view, '浏览')) // root immediate
    const oldDocs = pendingGate()
    const rootGate = pendingGate()
    await click(clickableDivs(view).find(n => plain(n).includes('docs'))) // docs slow, old generation
    await click(button(view, '关闭'))
    await click(button(view, '浏览')) // root slow (newer generation)
    await act(async () => { rootGate.resolve(ROOT_LISTING.alpha); await flush(); await flush() })
    expect(plain(view.toJSON())).toContain('浏览 · alpha')
    expect(plain(view.toJSON())).toContain('说明.md')
    expect(plain(view.toJSON())).not.toContain('guide.md')
    // 旧docs请求失败也不能覆盖已经显示的root；后来真实成功的新docs仍可下钻。
    await act(async () => { oldDocs.reject(new Error('UI37 旧 docs 失败')); await flush(); await flush() })
    expect(plain(view.toJSON()), '旧目录错误污染当前浏览').not.toContain('UI37 旧 docs 失败')
    expect(plain(view.toJSON())).toContain('浏览 · alpha')
    expect(plain(view.toJSON())).toContain('说明.md')
    expect(browseRequests()[2].opts?.signal?.aborted).toBe(false)
    const newDocs = pendingGate()
    await click(clickableDivs(view).find(n => plain(n).includes('docs')))
    expect(browseRequests().at(-1).opts?.signal?.aborted).toBe(false)
    await act(async () => {
      newDocs.resolve(listing('alpha', 'docs', [{ name: 'docs', dir: true, size: null }, { name: 'guide.md', dir: false, size: 1024 }]))
      await flush(); await flush()
    })
    expect(plain(view.toJSON())).toContain('浏览 · alpha / docs')
    expect(plain(view.toJSON())).toContain('guide.md')
    expect(browseRequests()[1].opts?.signal?.aborted, '已被重开浏览取代的 docs 查询未撤销').toBe(true)
    // 已显示 docs 时再点 docs 子目录，只允许较新的目录结果修改列表；旧错误后被忽略。
    const oldChild = pendingGate()
    const newChild = pendingGate()
    await click(clickableDivs(view).find(n => plain(n).includes('docs')))
    await click(clickableDivs(view).find(n => plain(n).includes('docs')))
    expect(browseRequests().at(-2).opts?.signal?.aborted, '同目录重入没有取消旧代查询').toBe(true)
    expect(browseRequests().at(-1).opts?.signal?.aborted).toBe(false)
    await act(async () => { oldChild.reject(new Error('UI37 同目录旧代失败')); await flush(); await flush() })
    expect(plain(view.toJSON()), '旧同目录错误覆盖当前列表').not.toContain('UI37 同目录旧代失败')
    expect(plain(view.toJSON())).toContain('guide.md')
    await act(async () => { newChild.resolve(listing('alpha', 'docs/docs', [{ name: 'fresh.md', dir: false, size: 300 }])); await flush(); await flush() })
    expect(plain(view.toJSON())).toContain('浏览 · alpha / docs/docs')
    expect(plain(view.toJSON())).toContain('fresh.md')
    expect(browseRequests().map(c => [c.key, c.sub])).toEqual([['alpha', ''], ['alpha', 'docs'], ['alpha', ''], ['alpha', 'docs'], ['alpha', 'docs/docs'], ['alpha', 'docs/docs']])
    expect(state.pending).toEqual([])
  } finally { await unmount(view) }
})

test('UI37-05 浏览请求后卸载整个管理视图：取消旧目录signal且迟到回包/错误无状态更新', async () => {
  const view = await mount()
  try {
    const gate = pendingGate()
    await click(button(view, '浏览'))
    await unmount(view)
    const req = browseRequests().at(-1)
    expect(req.opts?.signal?.aborted, '卸载没有取消旧目录查询').toBe(true)
    await act(async () => { gate.resolve(ROOT_LISTING.alpha); await flush(); await flush() })
    expect(state.calls.filter(c => c.path === '/repos/browse')).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await unmount(view) }
})
