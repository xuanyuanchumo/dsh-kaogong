/**
 * BL-UI-24：真实 React 渲染 hook，假定时器推进实际退避链。
 * 不采用手动 retryNow 伪装“自动重试”，也不依赖真实 3/6/12 秒等待。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'

let useAutoRetry, observePoolRebuild
beforeAll(async () => {
  globalThis.React = React
  globalThis.h = React.createElement
  ;({ useAutoRetry } = await import('../../dist/client/hooks/useAutoRetry.js'))
  ;({ observePoolRebuild } = await import('../../dist/client/hooks/poolRebuildPoll.js'))
})
afterAll(() => { delete globalThis.React; delete globalThis.h })
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function mountHook(initialActive, run) {
  let hook
  function Probe({ active }) {
    hook = useAutoRetry(active, run)
    return null
  }
  let tr
  act(() => { tr = TestRenderer.create(React.createElement(Probe, { active: initialActive })) })
  return { get: () => hook, setActive: (active) => act(() => { tr.update(React.createElement(Probe, { active })) }), unmount: () => act(() => tr.unmount()) }
}
async function advance(ms) { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

describe('useAutoRetry 实测恢复状态机', () => {
  it('持续自动失败按 3/6/12/24 秒续排；加载中 active=false 不清零，确认成功后才停表和归零', async () => {
    let attempts = 0
    let succeed = false
    const run = async () => {
      attempts++
      if (!succeed) throw new Error('still unavailable')
    }
    const probe = mountHook(true, run)
    expect(probe.get().retries).toBe(0)
    expect(probe.get().nextInSec).toBe(3)
    await advance(2999)
    expect(attempts).toBe(0)
    await advance(1)
    expect(attempts).toBe(1)
    expect(probe.get().retries).toBe(1)
    expect(probe.get().nextInSec).toBe(6)
    // 调用方在加载期间清错误态是正常行为，不代表重试已成功。
    probe.setActive(false)
    expect(probe.get().retries).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    probe.setActive(true)
    expect(probe.get().retries).toBe(1)
    expect(probe.get().nextInSec).toBe(6)
    await advance(6000)
    expect(attempts).toBe(2)
    expect(probe.get().nextInSec).toBe(12)
    await advance(12000)
    expect(attempts).toBe(3)
    expect(probe.get().nextInSec).toBe(24)
    await advance(24000)
    expect(attempts).toBe(4)
    expect(probe.get().retries).toBe(4)
    // 封顶 30s，持久失败继续重试，不进入永久停表。
    expect(probe.get().nextInSec).toBe(30)
    await advance(30000)
    expect(attempts).toBe(5)
    expect(probe.get().nextInSec).toBe(30)
    succeed = true
    await advance(30000)
    expect(attempts).toBe(6)
    // 只有调用方确认业务成功后重置，不把成功前的最后一次失败计成第 7 次或残留 tray timer。
    act(() => { probe.get().reset() })
    expect(attempts).toBe(6)
    expect(probe.get().retries).toBe(0)
    expect(probe.get().nextInSec).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    probe.unmount()
  })
  it('立即重试真实执行且不会被进行中的退避旧 timer 重复触发；持续失败从最短档重排', async () => {
    let attempts = 0
    const run = async () => { attempts++ }
    const probe = mountHook(true, run)
    await advance(3000)
    expect(attempts).toBe(1)
    expect(probe.get().nextInSec).toBe(6)
    act(() => { probe.get().retryNow() })
    await act(async () => { await Promise.resolve() })
    expect(attempts).toBe(2)
    expect(probe.get().retries).toBe(0)
    expect(probe.get().nextInSec).toBe(3)
    await advance(2999)
    expect(attempts).toBe(2)
    await advance(1)
    expect(attempts).toBe(3)
    expect(probe.get().retries).toBe(1)
    expect(probe.get().nextInSec).toBe(6)
    probe.unmount()
  })
  it('慢请求不重叠自动重试：只有 Promise 落地才排下一档；成功后 reset 清尾，手动重试落地前的旧 timer 无效', async () => {
    const pending = []
    let succeed = false
    let attempts = 0
    const run = () => new Promise((resolve, reject) => { attempts++; pending.push({ resolve, reject }) })
    const probe = mountHook(true, run)
    await advance(3000)
    expect(attempts).toBe(1)
    // 第一次仍在等待服务响应时，即使时间超过下一档也不得叠发第二次。
    await advance(30000)
    expect(attempts).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => { pending[0].reject(new Error('offline')); await Promise.resolve() })
    expect(probe.get().nextInSec).toBe(6)
    await advance(6000)
    expect(attempts).toBe(2)
    await act(async () => { pending[1].resolve({ ok: true }); await Promise.resolve() })
    act(() => { probe.get().reset() })
    expect(probe.get().nextInSec).toBe(0)
    await advance(120000)
    expect(attempts).toBe(2)
    expect(vi.getTimerCount()).toBe(0)
    probe.unmount()
  })
  it('卸载后迟到响应不得继续排表；暂停不计旧尝试为成功，重新激活有界重排', async () => {
    const pending = []
    let attempts = 0
    const run = () => new Promise((resolve, reject) => { attempts++; pending.push({ resolve, reject }) })
    const probe = mountHook(true, run)
    await advance(3000)
    expect(attempts).toBe(1)
    probe.setActive(false)
    await act(async () => { pending[0].resolve({}); await Promise.resolve() })
    expect(vi.getTimerCount()).toBe(0)
    probe.setActive(true)
    expect(probe.get().retries).toBe(1)
    expect(probe.get().nextInSec).toBe(6)
    await advance(6000)
    expect(attempts).toBe(2)
    probe.unmount()
    await act(async () => { pending[1].resolve({}); await Promise.resolve() })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('异步题库重建观察器：终态、错误与预算', () => {
  it('canceled、failed、状态归档 error 立即终止，仅 recognizes done 成功', async () => {
    for (const [status, outcome] of [
      [{ state: 'canceled', error: '插件卸载' }, 'canceled'],
      [{ state: 'failed', error: '磁盘已满' }, 'failed'],
      [{ error: '作业不存在或已过归档窗口', code: 'REPO_JOB_FAILED' }, 'failed'],
      [{ state: 'done' }, 'done'],
    ]) {
      const api = vi.fn(async () => status)
      let result
      const pending = observePoolRebuild(api, 'life24' + outcome).then(r => { result = r })
      await vi.advanceTimersByTimeAsync(2000)
      await pending
      expect(result.state, JSON.stringify(status)).toBe(outcome)
      expect(api, '终态后不得继续轮询').toHaveBeenCalledTimes(1)
      if (outcome === 'failed') expect(result.message).toContain(status.error)
    }
  })
  it('瞬时网络异常继续有界轮询；15 分钟耗尽给出明确超时且不遗留定时器', async () => {
    vi.setSystemTime(new Date('2026-12-27T00:00:00Z'))
    const api = vi.fn(async () => { throw new Error('connection reset') })
    let result
    const pending = observePoolRebuild(api, 'life24offline', { signal: new AbortController().signal }).then(r => { result = r })
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
    await pending
    expect(result.state).toBe('timeout')
    expect(result.message).toContain('15 分钟')
    expect(api).toHaveBeenCalledTimes(450)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('卸载/新观察者 abort 立即停止倒计时和响应落地后的过期回调', async () => {
    const ac = new AbortController()
    let releaseStatus
    const api = vi.fn(() => new Promise(resolve => { releaseStatus = resolve }))
    let settle
    const obs = observePoolRebuild(api, 'life24abort', { signal: ac.signal }).then(r => { settle = r })
    // abort 发生在第一次 sleep 中：不必等待 2s，也绝不能发起状态请求。
    await vi.advanceTimersByTimeAsync(900)
    ac.abort()
    await obs
    expect(settle.state).toBe('aborted')
    expect(api).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    // 已经发起的请求直到 abort 才返回，也不能继续排下个 poll。
    const ac2 = new AbortController()
    let settle2
    const obs2 = observePoolRebuild(api, 'life24late', { signal: ac2.signal }).then(r => { settle2 = r })
    await vi.advanceTimersByTimeAsync(2000)
    expect(api).toHaveBeenCalledTimes(1)
    ac2.abort()
    releaseStatus({ state: 'done' })
    await obs2
    expect(settle2.state).toBe('aborted')
    expect(vi.getTimerCount()).toBe(0)
  })
})
