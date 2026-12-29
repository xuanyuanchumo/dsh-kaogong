/**
 * UI-36：真实编译 PoolImageSearch 的 provider→模型清单元数据生命周期。
 * 受控延迟 API + 真实 React/kgStorage；合成图像、provider 与 model，不接触真实模型、题库或正式配置。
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
const { PoolImageSearch } = await import('../../dist/client/views/pool-image.js')
delete globalThis.require

const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const plain = node => Array.isArray(node) ? node.map(plain).join('')
  : node == null || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : node.props ? plain(node.props.children) : Array.isArray(node.children) ? plain(node.children) : ''
const button = (view, label) => view.root.findAllByType('button').find(b => typeof b.props.onClick === 'function' && plain(b.props.children).trim() === label)
const select = (view, index) => view.root.findAllByType('select')[index]
const choiceText = sel => sel.findAllByType('option').map(o => [o.props.value, plain(o.props.children)])
const providers = [{ id: 'alpha', name: '合成甲' }, { id: 'beta', name: '合成乙' }]
const modelsOf = {
  alpha: [{ id: 'alpha-a', name: '甲视觉', vision: true }, { id: 'alpha-b', name: '甲文本', vision: false }],
  beta: [{ id: 'beta-a', name: '乙文本', vision: false }, { id: 'beta-b', name: '乙视觉', vision: true }],
}
const store = new Map()
const memory = () => ({ stored: store.get('kg-imgsearch-model') || '', parsed: (() => { try { return JSON.parse(store.get('kg-imgsearch-model') || '{}') } catch { return {} } })() })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
let calls
let pending
let api

function modelResponse(request) {
  const p = request.provider
  inputProvider(request)
  return { ok: true, models: modelsOf[p] || [] }
}
function inputProvider(request) {
  if (!request || !Object.prototype.hasOwnProperty.call(modelsOf, request.provider)) throw new Error('unexpected synthetic provider: ' + JSON.stringify(request))
}
function gateForModels(request) {
  const raw = pending.get(request.provider)
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  // api只认领下一个句柄；settle()才释放认领并完成它，剩余队列一直保留到各轮结束。
  const gate = list.find(g => !g._claimed && !g._settled)
  if (!gate) return Promise.resolve(modelResponse(request))
  gate._claimed = true
  return gate.promise
}
function requestOf(options) { return options && options.body ? JSON.parse(options.body) : null }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-12-29T05:00:00Z'))
  store.clear()
  calls = []
  pending = new Map()
  api = vi.fn(async (path, opts) => {
    calls.push({ path, opts })
    if (path === '/img-search/models' && !opts?.method) return { ok: true, providers }
    if (path === '/img-search/models' && opts.method === 'POST') {
      const req = requestOf(opts)
      return await gateForModels(req)
    }
    if (path === '/img-search/analyze') throw new Error('UI36 metadata-only fixture should not analyze')
    if (path === '/img-search/match') throw new Error('UI36 metadata-only fixture should not match')
    throw new Error('unexpected UI36 API path: ' + path)
  })
  // 浏览器本地存储边界：独立键值映射，组件通过真实 kgStorage 门面使用。
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, String(value)) }, removeItem: key => { store.delete(key) } }
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); delete globalThis.localStorage })
afterAll(() => { delete globalThis.React; delete globalThis.h; delete globalThis.IS_REACT_ACT_ENVIRONMENT })

async function mountAndEnable(saved) {
  if (saved) store.set('kg-imgsearch-model', JSON.stringify(saved))
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(PoolImageSearch, { api, onHits: () => {} })); await flush() })
  const cb = view.root.findAllByType('input').find(i => i.props.type === 'checkbox')
  expect(cb).toBeTruthy()
  await act(async () => { cb.props.onChange({ target: { checked: true } }); await flush() })
  return view
}
async function chooseProvider(view, value) {
  const sel = select(view, 0)
  expect(sel.props.disabled).toBe(false)
  await act(async () => { sel.props.onChange({ target: { value } }); await flush() })
}
async function chooseModel(view, value) {
  const sel = select(view, 1)
  expect(sel.props.disabled, 'model selector should be enabled when provider has models').toBe(false)
  await act(async () => { sel.props.onChange({ target: { value } }); await flush() })
}
async function settle(name, value) {
  const raw = pending.get(name)
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const gate = list.find(g => g._claimed && !g._settled)
  expect(gate, '缺少等待落地的 ' + name + ' 模型请求').toBeTruthy()
  gate._settled = true
  if (list.every(g => g._settled)) pending.delete(name)
  await act(async () => { gate.resolve(value || modelResponse({ provider: name })); await flush(); await flush() })
}
const postsFor = name => calls.filter(c => c.path === '/img-search/models' && c.opts?.method === 'POST' && requestOf(c.opts)?.provider === name).length
const postFor = name => calls.filter(c => c.path === '/img-search/models' && c.opts?.method === 'POST' && requestOf(c.opts)?.provider === name).at(-1)

test('UI36-01 正常切换与恢复：先取 provider 清单，开启模型后按选中provider加载其视觉模型并落本地记忆', async () => {
  const view = await mountAndEnable()
  try {
    expect(calls.filter(c => c.path === '/img-search/models' && !c.opts?.method)).toHaveLength(1)
    expect(choiceText(select(view, 0))).toEqual([['', '选择 provider…'], ['alpha', '合成甲'], ['beta', '合成乙']])
    await chooseProvider(view, 'alpha')
    expect(choiceText(select(view, 1))).toEqual([['', '选择模型…'], ['alpha-a', '甲视觉 (视觉)'], ['alpha-b', '甲文本']])
    expect(select(view, 0).props.value).toBe('alpha')
    expect(select(view, 1).props.value).toBe('alpha-a')
    expect(memory().parsed).toEqual({ provider: 'alpha', model: 'alpha-a' })
    await chooseModel(view, 'alpha-b')
    expect(memory().parsed).toEqual({ provider: 'alpha', model: 'alpha-b' })
    expect(postsFor('alpha')).toBe(1)
  } finally { await act(async () => { view.unmount() }) }
})

test('UI36-02 A模型查询迟到而B已选并已改模型：旧A响应不得覆盖B模型/记忆，恢复只恢复最新选择', async () => {
  const view = await mountAndEnable()
  try {
    pending.set('alpha', deferred()); pending.set('beta', deferred())
    await chooseProvider(view, 'alpha')
    expect(select(view, 0).props.value).toBe('alpha')
    expect(select(view, 1).props.value).toBe('')
    expect(postFor('alpha').opts.signal, '选中 provider 的模型请求没有可取消信号').toBeTruthy()
    expect(postFor('alpha').opts.signal.aborted).toBe(false)
    // provider 已C切换为B；其模型请求先回来，用户选择B的文本模型。
    await chooseProvider(view, 'beta')
    expect(postFor('alpha').opts.signal.aborted, '切换后旧A模型查询未中止').toBe(true)
    await settle('beta')
    expect(select(view, 0).props.value).toBe('beta')
    expect(select(view, 1).props.value).toBe('beta-b')
    await chooseModel(view, 'beta-a')
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-a' })
    await settle('alpha') // 旧的A调用现在才落地
    expect(choiceText(select(view, 1)).map(x => x[0]), '旧A的模型混入当前B下拉').not.toContain('alpha-a')
    expect(choiceText(select(view, 1)).map(x => x[0])).toContain('beta-a')
    expect(select(view, 0).props.value, '旧A回调把provider改回A').toBe('beta')
    expect(select(view, 1).props.value, '旧A回调覆盖了用户选择的B模型').toBe('beta-a')
    expect(memory().parsed, '旧A晚到覆盖本地模型记忆').toEqual({ provider: 'beta', model: 'beta-a' })
    const count = calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flush() })
    expect(calls).toHaveLength(count)
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-a' })
  } finally { await act(async () => { view.unmount() }) }
})

test('UI36-03 选择B后清空，旧A的迟到成功不得恢复模型；随后重新选择A可正常生效', async () => {
  const view = await mountAndEnable()
  try {
    pending.set('alpha', [deferred(), deferred()])
    pending.set('beta', deferred())
    await chooseProvider(view, 'alpha') // A #1 slow
    await chooseProvider(view, 'beta') // B currently selected
    await settle('beta')
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-b' })
    await chooseProvider(view, '') // clear selection succeeds immediately
    expect(postFor('alpha').opts.signal.aborted, '清空选择未中止上一轮A模型查询').toBe(true)
    expect(postFor('beta').opts.signal?.aborted, '完成/替换B请求后不应残留待取消句柄').not.toBe(true)
    expect(select(view, 0).props.value).toBe('')
    expect(memory().parsed).toEqual({ provider: '', model: '' })
    await settle('alpha', { ok: true, models: modelsOf.alpha }) // A #1 late success
    expect(select(view, 0).props.value, '清空选择被迟到的旧代覆盖').toBe('')
    expect(select(view, 1).props.value, '清空选择被迟到模型恢复').toBe('')
    expect(plain(view.toJSON()), '存在旧代错误提示').not.toContain('过期模型错误')
    expect(memory().parsed).toEqual({ provider: '', model: '' })
    await chooseProvider(view, 'alpha') // A #2 current
    expect(postsFor('alpha')).toBe(2)
    expect(postFor('alpha').opts.signal.aborted).toBe(false)
    const queuedAlpha = pending.get('alpha')
    expect(Array.isArray(queuedAlpha)).toBe(true)
    expect(calls.filter(c => c.path === '/img-search/models' && c.opts?.method === 'POST' && requestOf(c.opts)?.provider === 'alpha')).toHaveLength(2)
    await settle('alpha')
    expect(postsFor('alpha')).toBe(2)
    expect(select(view, 1).props.value).toBe('alpha-a')
    expect(memory().parsed).toEqual({ provider: 'alpha', model: 'alpha-a' })
  } finally { await act(async () => { view.unmount() }) }
})

test('UI36-04 恢复记忆时provider核验慢于选新provider：旧核验不覆盖新选择或覆盖新记忆', async () => {
  pending.set('alpha', deferred())
  pending.set('beta', deferred())
  const view = await mountAndEnable({ provider: 'alpha', model: 'alpha-b' })
  try {
    expect(select(view, 0).props.value).toBe('alpha')
    // 恢复中的A模型查询尚未完成，用户已改选B。
    await chooseProvider(view, 'beta')
    expect(postFor('alpha').opts.signal.aborted, '记忆恢复中的旧模型查询未中止').toBe(true)
    await settle('beta')
    await chooseModel(view, 'beta-a')
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-a' })
    await settle('alpha')
    expect(select(view, 0).props.value).toBe('beta')
    expect(select(view, 1).props.value).toBe('beta-a')
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-a' })
  } finally { await act(async () => { view.unmount() }) }
})

test('UI36-05 切换provider的迟到成功/失败在卸载后不写内存存储，重挂载不沿用旧回调', async () => {
  pending.set('alpha', deferred())
  pending.set('beta', deferred())
  const first = await mountAndEnable({ provider: 'alpha', model: 'alpha-b' })
  const firstAlpha = postFor('alpha')
  expect(firstAlpha.opts.signal.aborted).toBe(false)
  const second = await mountAndEnable()
  try {
    expect(postFor('alpha')).not.toBe(firstAlpha)
    expect(firstAlpha.opts.signal.aborted).toBe(false)
    await chooseProvider(second, 'beta')
    await settle('beta')
    await chooseModel(second, 'beta-a')
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-a' })
    await act(async () => { first.unmount() })
    expect(firstAlpha.opts.signal.aborted, '卸载后未取消旧实例的在途模型查询').toBe(true)
    await settle('alpha') // first unmounted view receives old success
    expect(memory().parsed).toEqual({ provider: 'beta', model: 'beta-a' })
    expect(select(second, 0).props.value).toBe('beta')
    expect(select(second, 1).props.value).toBe('beta-a')
    expect(plain(second.toJSON())).not.toContain('过期模型错误')
  } finally { await act(async () => { first.unmount(); second.unmount() }) }
})

test('UI36-06 旧A查询失败不污染当前重新选择的A；当前A成功后正常落模型和记忆', async () => {
  pending.set('alpha', [deferred(), deferred()])
  pending.set('beta', deferred())
  const view = await mountAndEnable()
  try {
    await chooseProvider(view, 'alpha') // 旧代A #1
    await chooseProvider(view, 'beta')
    expect(postFor('alpha').opts.signal.aborted).toBe(true)
    await settle('beta')
    await chooseProvider(view, 'alpha') // 当前代A #2
    expect(postsFor('alpha')).toBe(2)
    expect(postFor('alpha').opts.signal.aborted).toBe(false)
    await settle('alpha', { ok: false, error: '过期模型错误' }) // 失败的是旧代A #1
    expect(plain(view.toJSON()), '旧A请求失败污染当前选择').not.toContain('过期模型错误')
    expect(select(view, 0).props.value).toBe('alpha')
    expect(select(view, 1).props.value).toBe('')
    await settle('alpha')
    expect(select(view, 1).props.value).toBe('alpha-a')
    expect(memory().parsed).toEqual({ provider: 'alpha', model: 'alpha-a' })
    expect(plain(view.toJSON())).not.toContain('过期模型错误')
  } finally { await act(async () => { view.unmount() }) }
})
