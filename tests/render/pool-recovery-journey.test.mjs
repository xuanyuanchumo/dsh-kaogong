/**
 * BL-UI-24：真实 NativePoolView / NativeGraphView + 真实 client 构建的恢复旅程。
 * 所有外部请求用假定时器与受控 fetch 实现驱动，不访问真实服务或用户数据。
 */
import { describe, test, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'
import { NativePoolView } from '../../dist/client/views/pool-view.js'
import { NativeGraphView } from '../../dist/client/views/graph-view.js'
import { Hs13Overview, Hs13Catalog } from '../../dist/client/views/huasheng13-catalog.js'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-27T10:00:00Z'))
  globalThis.React = React
  globalThis.h = React.createElement
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.React
  delete globalThis.h
})
afterAll(() => { vi.restoreAllMocks() })

const advance = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const mount = async (Comp, props) => {
  let tr
  await act(async () => { tr = TestRenderer.create(React.createElement(Comp, props)) })
  return tr
}
const text = (tr) => JSON.stringify(tr.toJSON())
const button = (tr, label) => tr.root.findAllByType('button').find(b => String(b.props.children).includes(label))
const rebuildButton = (tr) => tr.root.findAllByType('button').find(b => b.props.disabled === true || String(b.props.children).includes('重建'))
const poolStatus = (extra = {}) => ({
  ready: true, built: true, builtAt: '2026-12-27T08:00:00Z', schemaVersion: 1, bytes: 4096,
  stats: { questions: 77, relations: 14, questionSources: 80, withKadian: 70 }, registry: [], health: { available: true, quality: [], relTypes: [], modules: [] }, ...extra,
})

describe('NativePoolView 异步重建状态机', () => {
  test.each([
    ['canceled', '重建已取消：插件卸载'],
    ['failed', '重建失败：上游数据异常'],
    ['archived', '无法获取重建状态：作业不存在或已过归档窗口'],
  ])('%s：完成一次真实轮询即收敛，恢复可操作错误文案，卸载无旧轮询', async (kind, errorText) => {
    let phase = 'initial'
    let statusReads = 0
    const api = vi.fn(async (path) => {
      if (path.startsWith('/pool/status')) { statusReads++; return poolStatus() }
      if (path === '/pool/rebuild') return { ok: true, jobId: 'job-life24' }
      if (path.startsWith('/pool/rebuild/status')) {
        if (kind === 'canceled') return { state: 'canceled', error: '插件卸载' }
        if (kind === 'failed') return { state: 'failed', error: '上游数据异常' }
        return { error: '作业不存在或已过归档窗口', code: 'REPO_JOB_FAILED', jobs: [] }
      }
      return {}
    })
    const tr = await mount(NativePoolView, { api })
    expect(text(tr)).toContain('统一库状态')
    await act(async () => { rebuildButton(tr).props.onClick() })
    expect(text(tr), '提交后用户应看到真实作业状态').toContain('重建作业 job-life24 已启动')
    expect(api.mock.calls.filter(([p]) => p.startsWith('/pool/rebuild/status'))).toHaveLength(0)
    const before = statusReads
    await advance(2000)
    const statusCalls = api.mock.calls.filter(([p]) => p.startsWith('/pool/rebuild/status'))
    expect(statusCalls).toHaveLength(1)
    expect(statusCalls[0][0], 'jobId 应正确编码').toBe('/pool/rebuild/status?jobId=job-life24')
    expect(text(tr), '终态文案必须可见，不能不到 2 秒就静默解锁').toContain(errorText)
    expect(statusReads, '终结后应主动刷新一次库状态').toBe(before + 1)
    expect(rebuildButton(tr).props.disabled, '页面离开错误态后应恢复可重建').toBeFalsy()
    await advance(60000)
    expect(statusCalls).toHaveLength(1)
    expect(statusReads).toBe(before + 1)
    expect(vi.getTimerCount()).toBe(0)
    tr.unmount()
  })
  test('done：暂停轮询，刷新后给出最新成功状态；瞬时网络错不丢作业观察', async () => {
    let polls = 0
    let questionCount = 77
    const api = vi.fn(async (path) => {
      if (path.startsWith('/pool/status')) return poolStatus({ stats: { questions: questionCount, relations: 14, questionSources: 80, withKadian: 70 } })
      if (path === '/pool/rebuild') return { ok: true, jobId: 'job-success' }
      if (path.startsWith('/pool/rebuild/status')) {
        polls++
        if (polls === 1) throw new Error('connection reset')
        if (polls === 2) return { state: 'done' }
        throw new Error('已 done 后不能再查询')
      }
      return {}
    })
    const tr = await mount(NativePoolView, { api })
    await act(async () => { rebuildButton(tr).props.onClick() })
    await advance(2000)
    expect(polls).toBe(1)
    expect(text(tr)).toContain('正在等待状态')
    questionCount = 101
    await advance(2000)
    expect(polls).toBe(2)
    expect(text(tr)).toContain('重建已完成，下面显示最新题库状态')
    expect(text(tr)).toContain('101')
    await advance(60000)
    expect(polls).toBe(2)
    expect(vi.getTimerCount()).toBe(0)
    tr.unmount()
  })
  test('忙碌时拒绝第二次 POST；卸载立刻撤销轮询，迟到响应不能更新已卸载组件', async () => {
    let release
    let statusReads = 0
    const api = vi.fn(async (path, options) => {
      if (path.startsWith('/pool/status')) { statusReads++; return poolStatus() }
      if (path === '/pool/rebuild') return { jobId: 'job-late' }
      if (path.startsWith('/pool/rebuild/status')) return new Promise(resolve => { release = resolve })
      return {}
    })
    const tr = await mount(NativePoolView, { api })
    const before = vi.getTimerCount()
    const staleHandler = rebuildButton(tr).props.onClick
    // 同一渲染帧里连点：ref 守卫必须拒绝重叠作业，不等 setBusy 的下一帧才生效。
    await act(async () => { staleHandler(); staleHandler() })
    await advance(0)
    // 轮询到第一次状态请求挂起时卸载。卸载应取消在途 signal 并清理一切等待。
    await advance(2000)
    expect(api.mock.calls.filter(([p]) => p === '/pool/rebuild')).toHaveLength(1)
    const during = api.mock.calls.find(([p]) => p.startsWith('/pool/rebuild/status'))
    expect(during[1]?.signal?.aborted).toBe(false)
    await act(async () => { tr.unmount() })
    expect(during[1]?.signal?.aborted, '轮询 receive signal，卸载可中断').toBe(true)
    expect(vi.getTimerCount(), '卸载后不能残留轮询或倒计时 timer').toBe(before)
    const readsAtUnmount = statusReads
    release({ state: 'done' })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(vi.getTimerCount()).toBe(before)
    expect(statusReads, '已卸载后迟到的 done 不得触发状态刷新').toBe(readsAtUnmount)
  })
  test('重建状态卡跨越 15 分钟预算有明确错误，不无限轮询', async () => {
    const api = vi.fn(async (path) => {
      if (path.startsWith('/pool/status')) return poolStatus()
      if (path === '/pool/rebuild') return { jobId: 'job-timeout' }
      if (path.startsWith('/pool/rebuild/status')) return { state: 'running' }
      return {}
    })
    const tr = await mount(NativePoolView, { api })
    await act(async () => { rebuildButton(tr).props.onClick() })
    await advance(15 * 60 * 1000)
    expect(api.mock.calls.filter(([p]) => p.startsWith('/pool/rebuild/status'))).toHaveLength(450)
    expect(text(tr)).toContain('重建状态在 15 分钟内未完成')
    expect(rebuildButton(tr).props.disabled).toBeFalsy()
    expect(vi.getTimerCount()).toBe(0)
    await advance(30000)
    expect(api.mock.calls.filter(([p]) => p.startsWith('/pool/rebuild/status'))).toHaveLength(450)
    tr.unmount()
  })
  test.each([
    ['同步拒绝', { error: '已有重建作业在运行（pool-rb-busy）', code: 'REPO_JOB_RUNNING' }, '已有重建作业在运行'],
    ['同步失败', { ok: false, error: '绑定阻塞，无法重建' }, '重建失败：绑定阻塞'],
    ['无 jobId 的异常响应', {}, '重建请求未返回作业标识或结果'],
  ])('%s：提交响应显式失败时可见报错并恢复按钮，不误报已启动', async (_kind, payload, message) => {
    const api = vi.fn(async (path) => path.startsWith('/pool/status') ? poolStatus() : path === '/pool/rebuild' ? payload : {})
    const tr = await mount(NativePoolView, { api })
    await act(async () => { rebuildButton(tr).props.onClick() })
    expect(text(tr)).toContain(message)
    expect(text(tr)).not.toContain('已启动')
    expect(rebuildButton(tr).props.disabled).toBeFalsy()
    expect(vi.getTimerCount()).toBe(0)
    expect(api.mock.calls.filter(([p]) => p.startsWith('/pool/rebuild/status'))).toHaveLength(0)
    await act(async () => { tr.unmount() })
  })
})

describe('NativeGraphView 空图自动重试', () => {
  test('空图自动失败两次后第三次拿到节点，连续超时由真实退避推动并停表', async () => {
    let nodes = []
    let graphReads = 0
    const api = vi.fn(async (path) => {
      if (path === '/graph') {
        graphReads++
        if (graphReads <= 2) throw new Error('知识层暂未就绪')
        return { nodes, edges: [], nodeMeta: {}, edgeMeta: {} }
      }
      if (path === '/stats') return { rate: 80 }
      return {}
    })
    const tr = await mount(NativeGraphView, { api, wsKey: 'life24-render' })
    // useApiMany 的失败为空数据；hook 应在首轮图请求落地后自动发起下一次（禁止靠手动按钮）。
    expect(graphReads).toBe(1)
    await advance(2500)
    expect(graphReads, '首档 3s 前仍应等待').toBe(1)
    await advance(650)
    expect(graphReads, '3s 档应真正自动取 graph').toBe(2)
    // 服务端第三次返回真实节点，表示知识库从暂未就绪恢复。
    nodes = [{ id: 'q:life24', type: 'question', label: '示意题' }]
    await advance(5000)
    expect(graphReads, '6s 档未到不得叠加').toBe(2)
    await advance(1500)
    expect(graphReads, '第二次失败继续排 6s 档').toBe(3)
    // 取数 hook 暴露图数据给视图，不传 AbortSignal；成功后的实际图谱数据证明恢复。
    expect(api.mock.calls.filter(([p]) => p === '/graph')[2][0]).toBe('/graph')
    await advance(120000)
    expect(graphReads, '拿到恢复数据后不再自动重排').toBe(3)
    expect(text(tr)).not.toContain('已自动重试')
    await act(async () => { tr.unmount() })
    expect(vi.getTimerCount(), '整页卸载后无遗留恢复或取数 timer').toBe(0)
  })
})

describe('Hs13 体系总览与目录恢复', () => {
  for (const [label, Comp, fixture, errorBody] of [
    ['总览', Hs13Overview, { modules: [], meta: { label: '花生十三体系', docCount: 0 } }, { error: '目录索引更新中', retryable: true }],
    ['目录', Hs13Catalog, { modules: [{ id: 'ziliao', label: '资料分析', docs: [], examples: [] }] }, { error: '目录索引更新中', retryable: true }],
  ]) {
    test(`${label}：HTTP 200 的 {error} 不是成功，自动连续两次失败后恢复且错误消失、计数归零`, async () => {
      let reads = 0
      const api = vi.fn(async (path) => {
        if (path === '/huasheng13/catalog') {
          reads++
          if (reads <= 3) return { ...errorBody }
          return fixture
        }
        if (path === '/huasheng13/coverage') return { overall: 0.9, modules: [] }
        return {}
      })
      const tr = await mount(Comp, { api })
      expect(text(tr), '首轮业务错误应显示为错误而非空数据').toContain('目录索引更新中')
      expect(text(tr)).toContain('已自动重试 0 次')
      await advance(3000)
      expect(reads, '首次 3 秒档应自动重试').toBe(2)
      // 本次自动请求已落地失败，错误条恢复且真实计数为 1、下一档 6 秒；不把加载间隙清零。
      expect(text(tr)).toContain('目录索引更新中')
      expect(text(tr)).toContain('已自动重试 1 次')
      expect(text(tr)).toContain('约 6 秒后再试')
      // 重试完成并失败后按真实尝试代际排 6s 档；中途仍可能因窗口错开尚未到期。
      await advance(5000)
      expect(reads, '6s 档未到期不得提前轮询').toBe(2)
      await advance(1000)
      expect(reads).toBe(3)
      expect(text(tr), '二次自动重试后应显示 2 次并继续约 12 秒退避').toContain('已自动重试 2 次')
      expect(text(tr)).toContain('约 12 秒后再试')
      await advance(12000)
      expect(reads, '第三次自动重试应返回恢复数据').toBe(4)
      expect(text(tr), '恢复后错误条应清除').not.toContain('目录索引更新中')
      expect(text(tr)).not.toContain('已自动重试')
      await advance(60000)
      expect(reads, '成功后不再轮询').toBe(4)
      await act(async () => { tr.unmount() })
      expect(vi.getTimerCount()).toBe(0)
    })
  }
})
