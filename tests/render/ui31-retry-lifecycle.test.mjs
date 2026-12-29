/**
 * UI-31：真实编译的 React hook（与 combo 相同 require 约定）+ 真实 React 状态 + 可控时钟。
 * 观察持续失败时的重排、手动重试替换旧计时、暂停与显式 reset、卸载取消；不使用真实服务或数据。
 * 统一契约：active=false 只暂停并保留计数（清 timer）；调用方确认成功时 reset() 清零停表；
 * 持续 active=true 时失败逐轮续排；retryNow 立即执行，active=true 且落地后仍失败则从 3s 重排。
 */
import { test, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
globalThis.require = require
const { useAutoRetry } = await import('../../dist/client/hooks/useAutoRetry.js')
delete globalThis.require

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const textOf = node => node.children.map(c => typeof c === 'string' ? c : textOf(c)).join('')
const buttonsOf = tr => tr.root.findAll(n => n.type === 'button' && typeof n.props.onClick === 'function')
const clickText = (tr, needle) => buttonsOf(tr).find(b => textOf(b).includes(needle))
let view = null
async function unmount() { if (!view) return; const instance = view; view = null; await act(async () => { instance.unmount() }) }

function AutoLabel({ active, run }) {
  const auto = useAutoRetry(active, run)
  return React.createElement('div', { 'data-ui31-auto': '1' },
    React.createElement('span', { 'data-ui31-retries': auto.retries }, String(auto.retries)),
    React.createElement('span', { 'data-ui31-next': auto.nextInSec }, String(auto.nextInSec)),
    React.createElement('button', { onClick: auto.retryNow }, '立即重试'),
    React.createElement('button', { onClick: auto.reset }, '确认恢复'))
}
const readLabel = tr => {
  const entries = tr.toJSON().children.filter(n => n && n.props).map(n => [Number(n.children.join('')), n.props])
  const value = key => Number(entries.find(([, props]) => Object.prototype.hasOwnProperty.call(props, key))?.[0])
  return { retries: value('data-ui31-retries'), next: value('data-ui31-next') }
}
const advance = async ms => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); await flush() }) }
const clickManual = async () => { await act(async () => { clickText(view, '立即重试').props.onClick(); await flush() }) }
const clickReset = async () => { await act(async () => { clickText(view, '确认恢复').props.onClick(); await flush() }) }
async function mount(active, run) {
  await act(async () => { view = TestRenderer.create(React.createElement(AutoLabel, { active, run })); await flush() })
}

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) })
afterEach(async () => { await unmount(); vi.clearAllTimers(); vi.useRealTimers() })

test('R-UI31-01 首次自动重试到点后仍未恢复：计数增，下一轮从6s退避继续且倒计时更新', async () => {
  let runs = 0
  await mount(true, () => { runs++ })
  expect(readLabel(view)).toEqual({ retries: 0, next: 3 })
  await advance(2000)
  expect(runs).toBe(0); expect(readLabel(view)).toEqual({ retries: 0, next: 1 })
  await advance(1000)
  expect(runs).toBe(1)
  expect(readLabel(view), '首次重试失败后没有排下一轮：计数有增，倒计时归0且停止').toEqual({ retries: 1, next: 6 })
  await advance(5000)
  expect(runs).toBe(1); expect(readLabel(view)).toEqual({ retries: 1, next: 1 })
  await advance(1000)
  expect(runs).toBe(2); expect(readLabel(view)).toEqual({ retries: 2, next: 12 })
})

test('R-UI31-02 手动 retryNow 立刻重试并替换旧 deadline；active 仍 true 时落地后从3s续排，旧计时不触发第二次', async () => {
  let runs = 0
  await mount(true, () => { runs++ })
  await advance(1000)
  expect(runs).toBe(0); expect(readLabel(view)).toEqual({ retries: 0, next: 2 })
  await clickManual()
  expect(runs).toBe(1)
  expect(readLabel(view), '手动重试仍 active=true 时未从最短档续排').toEqual({ retries: 0, next: 3 })
  // 原自动计时 3s 到点（t=3000）：不应触发第二次；新 3s 计时从手动点击（t=1000）后才开始。
  await advance(1999)
  expect(runs, '旧 deadline 仍在手动重试后触发').toBe(1)
  expect(readLabel(view)).toEqual({ retries: 0, next: 2 })
  await advance(1)
  expect(runs).toBe(1); expect(readLabel(view)).toEqual({ retries: 0, next: 1 })
  await advance(999)
  expect(runs).toBe(1); expect(readLabel(view)).toEqual({ retries: 0, next: 1 })
  await advance(1)
  expect(runs).toBe(2); expect(readLabel(view)).toEqual({ retries: 1, next: 6 })
  await advance(6000)
  expect(runs, '6s 后未继续自动重试').toBe(3)
  expect(readLabel(view)).toEqual({ retries: 2, next: 12 })
})

test('R-UI31-03 active=false 只暂停并保留计数；显式 reset 清零停表，再次失败从3s重新起步', async () => {
  let runs = 0
  const run = () => { runs++ }
  await mount(true, run)
  await advance(3000)
  expect(runs).toBe(1)
  expect(readLabel(view)).toEqual({ retries: 1, next: 6 })
  await act(async () => { view.update(React.createElement(AutoLabel, { active: false, run })); await flush() })
  // 暂停并非成功：保留退避进度，但计时清零，不能把中间加载态当作恢复。
  expect(readLabel(view)).toEqual({ retries: 1, next: 0 })
  expect(vi.getTimerCount()).toBe(0)
  await advance(60000)
  expect(runs, '暂停后旧自动重试仍在运行').toBe(1)
  await act(async () => { view.update(React.createElement(AutoLabel, { active: true, run })); await flush() })
  expect(readLabel(view)).toEqual({ retries: 1, next: 6 })
  await advance(5999)
  expect(runs).toBe(1)
  await advance(1)
  expect(runs).toBe(2); expect(readLabel(view)).toEqual({ retries: 2, next: 12 })
  // 调用方确认业务已恢复后显式 reset：仅关掉当前计时并归零，不新排第二个 timer。
  await clickReset()
  expect(readLabel(view)).toEqual({ retries: 0, next: 0 })
  expect(vi.getTimerCount()).toBe(0)
  await advance(60000)
  expect(runs, 'reset 后不可残留旧轮次').toBe(2)
  await act(async () => { view.update(React.createElement(AutoLabel, { active: false, run })); await flush() })
  await act(async () => { view.update(React.createElement(AutoLabel, { active: true, run })); await flush() })
  expect(readLabel(view), '再次失败未从最短档重新开始').toEqual({ retries: 0, next: 3 })
  await advance(3000)
  expect(runs).toBe(3); expect(readLabel(view)).toEqual({ retries: 1, next: 6 })
})

test('R-UI31-04 卸载清除延时与可见性 tick；迟到旧任务不触发，新实例仅按自己的退避运行', async () => {
  let runs = 0
  await mount(true, () => { runs++ })
  await advance(1000)
  expect(readLabel(view)).toEqual({ retries: 0, next: 2 })
  await unmount()
  await advance(60000)
  expect(runs).toBe(0)
  let freshRuns = 0
  await mount(true, () => { freshRuns++ })
  expect(readLabel(view)).toEqual({ retries: 0, next: 3 })
  await advance(3000)
  expect(freshRuns).toBe(1); expect(runs).toBe(0)
  expect(readLabel(view)).toEqual({ retries: 1, next: 6 })
})

test('R-UI31-05 连续失败退避封顶30s且按轮触发；暂停时手动重试调最新run并清计数，但不自动排程', async () => {
  let runs = 0, run = () => { runs++ }
  await mount(true, run)
  const scheduled = []
  for (const [elapsed, retryCount] of [[3000, 1], [6000, 2], [12000, 3], [24000, 4], [30000, 5], [30000, 6]]) {
    await advance(elapsed)
    expect(runs).toBe(retryCount)
  }
  expect(readLabel(view).next).toBe(30)
  // effect 的失活轮次取消后仍可手动立即重试；这次新 run 在闭包捕获旧 run 的情况下也不能误用旧引用。
  await act(async () => { view.update(React.createElement(AutoLabel, { active: false, run: () => { runs += 100 } })); await flush() })
  expect(readLabel(view), '暂停必须保留已发生的失败计数').toEqual({ retries: 6, next: 0 })
  expect(vi.getTimerCount(), '暂停仍有旧计时').toBe(0)
  await clickManual()
  expect(runs).toBe(106)
  // 手动入口一致地重置退避计数；暂停态不自动续排，避免恢复前叠加定时器。
  expect(readLabel(view)).toEqual({ retries: 0, next: 0 })
  expect(vi.getTimerCount()).toBe(0)
  await advance(60000)
  expect(runs).toBe(106)
  // 若错误态再次为 true，则新的错误周期从 3s 起步，手动调用仍取最新 run。
  await act(async () => { view.update(React.createElement(AutoLabel, { active: true, run: () => { runs += 100 } })); await flush() })
  expect(readLabel(view)).toEqual({ retries: 0, next: 3 })
  await advance(3000)
  expect(runs).toBe(206); expect(readLabel(view)).toEqual({ retries: 1, next: 6 })
})
