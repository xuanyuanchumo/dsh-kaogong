/**
 * UI-30：真实构建的 NativePoolView + 真实 React 状态，配隔离 API 桩与可控时钟。
 * 只观察重建作业的生命周期、接口请求与显示；不接触真实题库、worker 或服务端口。
 */
import { test, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
globalThis.React = React
const { poolRebuildScope } = await import('../../dist/client/hooks/poolRebuildPoll.js')
const { NativePoolView } = await import('../../dist/client/views/pool-view.js')

const READY = {
  ready: true, schemaVersion: 9, builtAt: 1700000000000, bytes: 1048576,
  stats: { questions: 12, relations: 3, questionSources: 4, withKadian: 5 },
  health: { snapshotMs: 3, modules: [], quality: [], relTypes: [] }, registry: [],
}
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve() }
const pause = async () => { await act(async () => { await flush() }) }
const textOf = node => node.children.map(c => typeof c === 'string' ? c : textOf(c)).join('')
const buttonsOf = tr => tr.root.findAll(n => n.type === 'button' && typeof n.props.onClick === 'function')
const rebuildButton = tr => buttonsOf(tr).find(b => textOf(b).includes('重建'))
const pollOf = calls => calls.filter(c => c.path.startsWith('/pool/rebuild/status'))
const statusLoads = calls => calls.filter(c => c.path === '/pool/status')

function makeApi(polls = []) {
  const calls = []
  const api = async (path, opts = {}) => {
    const call = { path, opts }
    calls.push(call)
    if (path === '/pool/status') return { ...READY }
    if (path === '/pool/rebuild' && opts.method === 'POST') return { ok: true, jobId: 'rb-ui30', state: 'running' }
    if (path.startsWith('/pool/rebuild/status?')) {
      expect(path).toBe('/pool/rebuild/status?jobId=rb-ui30')
      const response = polls.length ? polls.shift() : { state: 'running' }
      if (response instanceof Error) throw response
      if (response.defer) {
        return await new Promise(resolve => { response.resolve = resolve }) // 模拟忽略取消、迟到才返回的传输层
      }
      return response
    }
    throw new Error('UI30 unexpected API path: ' + path)
  }
  return { api, calls }
}
let view = null
async function mount(api) {
  await act(async () => {
    view = TestRenderer.create(React.createElement(NativePoolView, { api }))
    await flush()
  })
  expect(textOf(view.root)).toContain('重建')
}
async function start(api) {
  const { calls } = api
  await mount(api.api)
  expect(calls.filter(c => c.path === '/pool/rebuild')).toHaveLength(0)
  const button = rebuildButton(view)
  expect(button.props.disabled).toBe(false)
  await act(async () => { button.props.onClick(); await flush() })
  expect(calls.filter(c => c.path === '/pool/rebuild' && c.opts.method === 'POST')).toHaveLength(1)
}
async function advance(ms) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); await flush() }) }
async function unmount() { if (!view) return; const instance = view; view = null; await act(async () => { instance.unmount() }) }

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) })
afterEach(async () => {
  await unmount()
  vi.clearAllTimers()
  vi.useRealTimers()
})

test('R-UI30-01 正常异步旅程：running 保持重建中，done 刷新状态并解除按钮锁定', async () => {
  const api = makeApi([{ state: 'running' }, { state: 'done' }])
  await start(api)
  expect(rebuildButton(view).props.disabled).toBe(true)
  expect(pollOf(api.calls)).toHaveLength(0)
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(1)
  expect(rebuildButton(view).props.disabled).toBe(true)
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(2)
  expect(statusLoads(api.calls)).toHaveLength(2)
  expect(rebuildButton(view).props.disabled).toBe(false)
  expect(textOf(rebuildButton(view))).toBe('重建')
})

test('R-UI30-02 failed 显示服务原因：刷新主状态后不能把失败原因抹掉，且马上停止轮询', async () => {
  const failed = makeApi([{ state: 'failed', error: 'worker 派生索引失败' }])
  await start(failed)
  await advance(2000)
  expect(pollOf(failed.calls)).toHaveLength(1)
  expect(textOf(view.root)).toContain('worker 派生索引失败')
  expect(rebuildButton(view).props.disabled).toBe(false)
  await advance(8000)
  expect(pollOf(failed.calls)).toHaveLength(1)
  await unmount()
})

test('R-UI30-03 查询返回错误信封（作业被淘汰）：立刻展示原因并解除 busy，不伪装成持续运行', async () => {
  const api = makeApi([{ error: '作业不存在或已过归档窗口: rb-ui30', code: 'REPO_JOB_FAILED', hint: '重新发起一次重建即可' }])
  await start(api)
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(1)
  expect(textOf(view.root)).toContain('作业不存在或已过归档窗口')
  expect(rebuildButton(view).props.disabled, '错误响应仍显示重建中').toBe(false)
  await advance(6000)
  expect(pollOf(api.calls)).toHaveLength(1)
})

test('R-UI30-04 卸载取消排程等待；在途状态即使无视 abort 迟到返回，也不能刷新或写回旧 UI', async () => {
  const api = makeApi(Array.from({ length: 6 }, () => ({ state: 'running' })))
  await start(api)
  // 尚未轮询前卸载：中止信号并清理本代等待计时器。
  await unmount()
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(0)
  expect(statusLoads(api.calls)).toHaveLength(1)

  const deferred = { defer: true, resolve: null }
  const inflight = makeApi([deferred])
  await start(inflight)
  await advance(2000)
  expect(pollOf(inflight.calls)).toHaveLength(1)
  const signal = pollOf(inflight.calls)[0].opts?.signal
  expect.soft(signal, '状态查询未传可取消 signal').toBeTruthy()
  const loadsBeforeUnmount = statusLoads(inflight.calls).length
  const callsBeforeUnmount = inflight.calls.length
  await unmount()
  expect.soft(signal?.aborted, '卸载后没有中止在途状态查询').toBe(true)
  // 放行无视取消的旧查询：迟到后才返回 failed；不能刷新主状态/写回旧组件。
  deferred.resolve({ state: 'failed', error: 'UI30 已卸载才到达的响应' })
  await pause()
  expect(inflight.calls).toHaveLength(callsBeforeUnmount)
  expect(statusLoads(inflight.calls)).toHaveLength(loadsBeforeUnmount)
})

test('R-UI30-05 达 15 分钟上限停止轮询并说明未确认完成，不静默复位', async () => {
  const api = makeApi(Array.from({ length: 500 }, () => ({ state: 'running' })))
  await start(api)
  await advance(15 * 60 * 1000 + 3000)
  expect(pollOf(api.calls).length).toBeGreaterThan(1)
  expect(api.calls.length).toBeLessThan(470)
  expect(rebuildButton(view).props.disabled, '超时后仍永久重建中').toBe(false)
  expect(textOf(view.root), '超时静默停表，没有说明尚未确认完成').toMatch(/15 分钟|尚未确认完成/)
  const count = api.calls.length
  await advance(10000)
  expect(api.calls).toHaveLength(count)
})

test('R-UI30-06 单次网络失败可重试，下一次 running→done 正常收敛（不把瞬时断线误当终态）', async () => {
  const api = makeApi([new TypeError('UI30 模拟临时断线'), { state: 'running' }, { state: 'done' }])
  await start(api)
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(1)
  expect(rebuildButton(view).props.disabled).toBe(true)
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(2)
  expect(rebuildButton(view).props.disabled).toBe(true)
  await advance(2000)
  expect(pollOf(api.calls)).toHaveLength(3)
  expect(rebuildButton(view).props.disabled).toBe(false)
  expect(statusLoads(api.calls)).toHaveLength(2)
})

test('R-UI30-07 同次提交连续点击、过期回调重入都只发一个重建；POST 在途卸载中止后不启轮询', async () => {
  let releasePost
  const calls = []
  const api = async (path, opts = {}) => {
    calls.push({ path, opts })
    if (path === '/pool/status') return { ...READY }
    if (path === '/pool/rebuild') return await new Promise(resolve => { releasePost = () => resolve({ ok: true, jobId: 'rb-once', state: 'running' }) })
  if (path.startsWith('/pool/rebuild/status')) return { ...READY, state: 'done' }
    throw new Error('unexpected ' + path)
  }
  await mount(api)
  const button = rebuildButton(view)
  const submit = button.props.onClick
  act(() => { submit(); submit() })
  await pause()
  expect(calls.filter(c => c.path === '/pool/rebuild')).toHaveLength(1)
  const postSignal = calls.find(c => c.path === '/pool/rebuild').opts.signal
  expect(postSignal).toBeTruthy()
  submit() // 模拟在途时较早渲染的回调重入
  await pause()
  expect(calls.filter(c => c.path === '/pool/rebuild')).toHaveLength(1)
  releasePost()
  await pause()
  await advance(2000)
  expect(statusLoads(calls)).toHaveLength(2)
  expect(textOf(view.root)).toContain('重建已完成')
  expect(rebuildButton(view).props.disabled).toBe(false)
  await unmount()
  // done 已正常收束观察者：扫尾不再保留可中止的旧句柄；卸载无须再触碰已结束的传输。
  expect(pollOf(calls)).toHaveLength(1)

  let finishPost
  const late = []
  const pendingPost = async (path, opts = {}) => {
    late.push({ path, opts })
    if (path === '/pool/status') return { ...READY }
    if (path === '/pool/rebuild') return await new Promise(resolve => { finishPost = () => resolve({ ok: true, jobId: 'rb-ignored', state: 'running' }) })
    throw new Error('unexpected after unmount: ' + path)
  }
  await mount(pendingPost)
  await act(async () => { rebuildButton(view).props.onClick(); await flush() })
  const lateSignal = late.find(c => c.path === '/pool/rebuild').opts.signal
  await unmount()
  expect(lateSignal.aborted).toBe(true)
  finishPost()
  await pause(); await advance(5000)
  expect(late).toHaveLength(2) // 首次 mount 读 status + POST；不再发 status 轮询或 load。
})

test('R-UI30-08 观察者句柄按代写入：旧代迟到收尾不解锁/关掉新代，新的 done/超时后可重启', async () => {
  const scope = poolRebuildScope()
  const first = scope.begin()
  expect(first).toBeTruthy(); expect(scope.begin()).toBeNull()
  // 卸载/重建中止第一代，新代完成前旧代即使迟到也不能释放当前锁。
  scope.abort()
  expect(first.aborted).toBe(true); expect(scope.active).toBe(false)
  const second = scope.begin()
  expect(second).toBeTruthy(); expect(second).not.toBe(first)
  expect(scope.finish(first)).toBe(false)
  expect(scope.active).toBe(true)
  expect(scope.begin()).toBeNull()
  expect(scope.finish(second)).toBe(true)
  expect(scope.active).toBe(false)
  expect(scope.finish(second)).toBe(false)
  scope.abort()
  const third = scope.begin()
  expect(third).toBeTruthy()
  expect(scope.finish(third)).toBe(true)
})
