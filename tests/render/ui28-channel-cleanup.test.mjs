/**
 * UI-28：真实构建的 useChannel 生命周期。所有 fetch 都是本测试隔离桩，
 * 不打开真实端口；只观察请求 signal、定时句柄是否撤销及组件是否仍更新。
 */
import { test, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
const origFetch = globalThis.fetch
const origTimeout = AbortSignal.timeout
const origSetTimeout = globalThis.setTimeout
const origClearTimeout = globalThis.clearTimeout
globalThis.React = React
const { useChannel } = await import('../../dist/client/hooks/useChannel.js')

const pause = ms => new Promise(resolve => origSetTimeout(resolve, ms))
const state = {
  mode: 'same-origin', fetches: [], timers: [], renders: [], seq: 0,
  release: null, sameOriginAborted: false, wrappedSignals: [],
}
let view = null
const answer = (port, app = 'dsh-kaogong') => ({ ok: true, status: 200, json: async () => ({ app, port }) })
const latest = () => state.renders.at(-1) || null
const probeTimers = () => state.timers.filter(t => [900, 5000, 3000].includes(t.delay))
const liveProbeTimers = () => probeTimers().filter(t => !t.cancelled && !t.fired && !(t.signal && t.signal.aborted))
const networkUrls = () => state.fetches.map(f => f.url)
const refused = () => new TypeError('UI28 synthetic refused probe')
const aborted = signal => new Promise((_resolve, reject) => {
  if (!signal) { state.mode === 'hang-same-origin' && state.wrappedSignals.push({ leak: true }); reject(new Error('missing cancel signal')); return }
  const onAbort = () => { signal.removeEventListener('abort', onAbort); state.sameOriginAborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
  if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true })
})

function Probe() {
  const channel = useChannel()
  state.renders.push(channel)
  return React.createElement('div', { 'data-ui28-channel': channel ? channel.kind : 'pending' }, channel ? channel.base : 'pending')
}
async function mount() {
  await act(async () => { view = TestRenderer.create(React.createElement(Probe)) })
}
async function unmount() {
  if (!view) return
  const target = view; view = null
  await act(async () => { target.unmount(); await pause(15) })
}
async function waitUntil(predicate, label) {
  // 冷首包回归要真实等到 1.5s；旧 1.2s 超时若提前触发，会先在断言处被抓到。
  for (let i = 0; i < 400; i++) {
    await act(async () => { await pause(5) })
    if (predicate()) return
  }
  throw new Error('UI28 wait timeout: ' + label)
}

beforeAll(() => {
  globalThis.setTimeout = (fn, ms, ...args) => {
    const rec = {
      id: ++state.seq, delay: ms, cancelled: false, fired: false, kind: 'timer',
      raw: origSetTimeout(() => { rec.fired = true; rec.raw = null; fn(...args) }, ms),
    }
    // 兼容可能用 ref/unref 处理真实 Timeout 的开发依赖；被测 hook 只使用 clearTimeout。
    rec.unref = () => { rec.raw?.unref(); return rec }
    rec.ref = () => { rec.raw?.ref(); return rec }
    rec.fire = () => { if (rec.cancelled || rec.fired) return; if (rec.raw) origClearTimeout(rec.raw); rec.raw = null; rec.fired = true; fn(...args) }
    state.timers.push(rec)
    return rec
  }
  globalThis.clearTimeout = id => {
    if (id && typeof id === 'object' && id.id) { id.cancelled = true; if (id.raw) origClearTimeout(id.raw); id.raw = null }
  }
  AbortSignal.timeout = ms => {
    const ctl = new AbortController()
    const rec = {
      id: ++state.seq, delay: ms, cancelled: false, fired: false, kind: 'signal-timeout', signal: ctl.signal,
      raw: origSetTimeout(() => { rec.fired = true; rec.raw = null; ctl.abort(new DOMException('timeout', 'TimeoutError')) }, ms),
    }
    rec.fire = () => { if (rec.cancelled || rec.fired) return; if (rec.raw) origClearTimeout(rec.raw); rec.raw = null; rec.fired = true; ctl.abort(new DOMException('timeout', 'TimeoutError')) }
    state.timers.push(rec); state.wrappedSignals.push(rec)
    return ctl.signal
  }
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    state.fetches.push({ url: u, signal: opts.signal })
    if (u.includes('127.0.0.1')) {
      // 与真实 fetch 一样，signal 已经取消立即抛出 AbortError；没有 signal 的旧探测经过任务轮次再拒绝。
      if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (!opts.signal) await pause(5)
      const port = Number(new URL(u).port)
      if ((state.mode === 'port' || state.mode === 'hang-then-port') && port === 8403) return answer(port)
      throw refused()
    }
    if (u !== '/kaogong/api/status') throw new Error('unexpected UI28 URL: ' + u)
    if (state.mode === 'same-origin') return answer(0)
    if (state.mode === 'slow-same-origin') {
      // 真宿主冷首包实测可超过旧 1.2s：保留同一原生响应，仅在 abort 时取消等待。
      return await new Promise((resolve, reject) => {
        const signal = opts.signal
        if (!signal) { reject(new Error('missing cancel signal')); return }
        if (signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return }
        const timer = origSetTimeout(() => resolve(answer(0)), 1500)
        signal.addEventListener('abort', () => { origClearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }, { once: true })
      })
    }
    if (state.mode === 'port') return answer(0, 'another-app')
    if (state.mode === 'unreachable') return answer(0, 'another-app')
    if (state.mode === 'hang-same-origin') return aborted(opts.signal)
    if (state.mode === 'hang-then-port') {
      if (!state.firstTimeoutSeen) {
        // 第一次同源请求与真实超时一样由其 signal 取消，下一次重试才成功回退端口。
        if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        return aborted(opts.signal)
      }
      return answer(0, 'another-app')
    }
    if (state.mode === 'ignores-abort-resolve' || state.mode === 'ignores-abort-reject') {
      return await new Promise((resolve, reject) => { state.release = () => state.mode === 'ignores-abort-reject' ? reject(refused()) : resolve(answer(0, 'another-app')) })
    }
    return answer(0)
  }
})

afterEach(async () => {
  // 清理上一测试的计时/挂起桩；不触发真实服务连接。
  if (view) { const target = view; view = null; await act(async () => { target.unmount() }) }
  for (const rec of state.wrappedSignals) { try { rec.fire() } catch {} }
  for (const rec of state.timers) { if (rec.raw) { origClearTimeout(rec.raw); rec.raw = null } rec.cancelled = true }
  state.fetches.length = 0; state.timers.length = 0; state.renders.length = 0; state.release = null
  state.sameOriginAborted = false; state.wrappedSignals.length = 0; state.mode = 'same-origin'
})
afterAll(() => {
  globalThis.fetch = origFetch; AbortSignal.timeout = origTimeout
  globalThis.setTimeout = origSetTimeout; globalThis.clearTimeout = origClearTimeout
  delete globalThis.React
})

test('R-UI28-01 同源成功即停：只发一次带 signal 请求，成功与卸载均不遗留超时', async () => {
  state.mode = 'same-origin'
  await mount()
  await waitUntil(() => latest()?.kind === 'same-origin', '同源成功')
  await unmount()
  expect(networkUrls()).toEqual(['/kaogong/api/status'])
  expect(state.fetches[0].signal).toBeTruthy()
  expect(liveProbeTimers(), '成功/卸载后遗留探测超时计时器').toEqual([])
})

test('R-UI28-02 本地探测均不可用后退避：卸载立即撤销 3 秒等待，不遗留排程', async () => {
  state.mode = 'unreachable'
  await mount()
  await waitUntil(() => probeTimers().some(t => t.delay === 3000), '进入退避')
  const scheduled = probeTimers().find(t => t.delay === 3000)
  const count = state.fetches.length
  await unmount()
  expect(scheduled.cancelled, '卸载仍留完整 3 秒退避计时器').toBe(true)
  expect(networkUrls()).toHaveLength(count)
  expect(liveProbeTimers()).toEqual([])
})

test('R-UI28-03 正在同源探测时卸载：在途请求立刻中止，不转去扫描端口', async () => {
  state.mode = 'hang-same-origin'
  await mount()
  await waitUntil(() => state.fetches.length >= 1, '开始同源请求')
  const signal = state.fetches[0].signal
  expect(signal).toBeTruthy()
  await unmount()
  expect(signal.aborted).toBe(true)
  expect(state.sameOriginAborted).toBe(true)
  expect(networkUrls().some(u => u.includes('127.0.0.1'))).toBe(false)
  expect(liveProbeTimers()).toEqual([])
})

test('R-UI28-04 忽略 abort 的 fetch 返回结果/抛错：迟到后不得继续端口探测或写回界面', async () => {
  for (const mode of ['ignores-abort-resolve', 'ignores-abort-reject']) {
    state.mode = mode
    await mount()
    await waitUntil(() => !!state.release, mode + ' 挂起')
    const beforeUnmount = state.renders.length
    await unmount()
    state.release(); state.release = null
    await act(async () => { await pause(20) })
    expect(networkUrls().filter(u => u.includes('127.0.0.1')), mode + ' 在取消后开始端口探测').toEqual([])
    expect(state.renders.length).toBe(beforeUnmount)
    state.fetches.length = 0; state.renders.length = 0; state.timers.length = 0
  }
})

test('R-UI28-05 兼容回退：首个端口失败继续、唯一可用端口成功即停并释放所有计时', async () => {
  state.mode = 'port'
  await mount()
  await waitUntil(() => latest()?.kind === 'port', '端口成功')
  expect(latest()).toEqual({ kind: 'port', base: 'http://127.0.0.1:8403' })
  expect(networkUrls()).toEqual(['/kaogong/api/status', ...[8400,8401,8402,8403].map(p => `http://127.0.0.1:${p}/api/status`)])
  expect(liveProbeTimers()).toEqual([])
  await unmount(); expect(liveProbeTimers()).toEqual([])
})

test('R-UI28-06 同源超时真实中止其信号并回退端口，成功后不再持计时器', async () => {
  state.mode = 'hang-then-port'
  await mount()
  await waitUntil(() => state.timers.some(t => t.delay === 5000), '同源超时排程')
  const timeout = state.timers.find(t => t.delay === 5000)
  state.firstTimeoutSeen = true
  await act(async () => { timeout.fire(); await pause(20) })
  await waitUntil(() => latest()?.kind === 'port', '超时后的端口回退')
  expect(state.sameOriginAborted).toBe(true)
  expect(latest()).toEqual({ kind: 'port', base: 'http://127.0.0.1:8403' })
  expect(liveProbeTimers()).toEqual([])
  await unmount(); expect(liveProbeTimers()).toEqual([])
})

test('R-UI28-07 同源冷首包超过旧 1.2s 仍留在原生通道，不提前取消或扫描其它端口', async () => {
  state.mode = 'slow-same-origin'
  await mount()
  await waitUntil(() => latest()?.kind === 'same-origin', '慢同源响应')
  expect(networkUrls()).toEqual(['/kaogong/api/status'])
  expect(state.sameOriginAborted, '慢首包被过早取消').toBe(false)
  expect(liveProbeTimers()).toEqual([])
  await unmount()
})
