/**
 * UI-29：真实编译的 graph-engine + 隔离的 Canvas2D/动画时钟/观察者。
 * 只观察生命周期与真实绘制调用；浏览器绘制 API 用记录桩替代，不连接桌面或真实题库。
 * 先装 rAF 再动态导入，使生产闭包在创建时拿到与浏览器相同的 rAF/cancelAnimationFrame。
 */
import { test, expect, beforeAll, beforeEach, afterAll } from 'vitest'

const env = { frames: [], observers: [], windowResize: new Set(), failCancel: false, seq: 0 }
const orig = {
  raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame,
  ro: globalThis.ResizeObserver, win: globalThis.window,
}
class Ui29ResizeObserver {
  constructor(cb) { this.cb = cb; this.disconnected = 0; this.observed = []; env.observers.push(this) }
  observe(el) { this.observed.push(el) }
  disconnect() { this.disconnected++ }
}
const pending = () => env.frames.filter(f => !f.cancelled && !f.fired)
function deliver(rec, ts) {
  if (rec.cancelled || rec.fired) throw new Error('UI29 尝试派发已撤销的帧')
  rec.fired = true; rec.cb(ts)
}
function canvas2d(kind) {
  const ops = [], handlers = new Map()
  const c = {
    kind, ops, style: {}, width: 0, height: 0, clientWidth: 640, clientHeight: 420,
    getContext(type) {
      if (type !== '2d') return null
      if (!c.ctx) c.ctx = new Proxy({}, {
        get(target, prop) {
          if (prop === 'measureText') return text => ({ width: String(text).length * 6 })
          if (prop === 'createRadialGradient') return () => ({ addColorStop() {} })
          if (typeof prop === 'symbol' || prop in target) return target[prop]
          return (...args) => { ops.push({ op: String(prop), args }) }
        },
        set(target, prop, value) { target[prop] = value; return true },
      })
      return c.ctx
    },
    getBoundingClientRect() { return { width: 720, height: 460 } },
    addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type).add(fn) },
    removeEventListener(type, fn) {
      handlers.get(type)?.delete(fn)
      if (!handlers.get(type)?.size) handlers.delete(type)
    },
    listenerCount() { return [...handlers.values()].reduce((n, s) => n + s.size, 0) },
    setPointerCapture() {},
    opCount(name) { return ops.filter(o => o.op === name).length },
  }
  return c
}
let createGraphEngine
beforeAll(async () => {
  globalThis.requestAnimationFrame = cb => {
    const rec = { id: ++env.seq, cb, cancelled: false, fired: false }
    env.frames.push(rec); return rec.id
  }
  globalThis.cancelAnimationFrame = id => {
    if (env.failCancel) throw new Error('UI29 synthetic cancel failure')
    const rec = env.frames.find(f => f.id === id)
    if (rec) rec.cancelled = true
  }
  globalThis.ResizeObserver = Ui29ResizeObserver
  globalThis.window = {
    addEventListener: (type, fn) => { if (type === 'resize') env.windowResize.add(fn) },
    removeEventListener: (type, fn) => { if (type === 'resize') env.windowResize.delete(fn) },
  }
  ;({ createGraphEngine } = await import('../../dist/client/graph/graph-engine.js'))
})
beforeEach(() => {
  env.frames.length = 0; env.observers.length = 0; env.windowResize.clear()
  env.failCancel = false
})
afterAll(() => {
  globalThis.requestAnimationFrame = orig.raf; globalThis.cancelAnimationFrame = orig.caf
  globalThis.ResizeObserver = orig.ro; globalThis.window = orig.win
})
function makeEngine(extra = {}) {
  const canvas = canvas2d('main'), wrap = canvas2d('wrap'), miniCanvas = canvas2d('mini')
  const eng = createGraphEngine({
    canvas, wrap, miniCanvas, nodes: [{ id: 'a', label: 'a', type: 'module', x: 0, y: 0 }, { id: 'b', label: 'b', type: 'module', x: 5, y: 5 }],
    edges: [{ source: 'a', target: 'b', rel: 'contains' }], ...extra,
  })
  expect(eng.ok).toBe(true)
  return { eng, canvas, wrap, miniCanvas }
}

test('R-UI29-01 destroy 撤销排程并解绑；失效引擎的 API 不再排帧、绘制、改画布或重复断开', () => {
  const { eng, canvas, wrap, miniCanvas } = makeEngine()
  expect(pending()).toHaveLength(1)
  expect(env.observers[0].observed).toEqual([wrap])
  eng.destroy()
  expect(pending()).toHaveLength(0)
  expect(canvas.listenerCount()).toBe(0); expect(miniCanvas.listenerCount()).toBe(0)
  expect(env.observers[0].disconnected).toBe(1)
  const ops = [canvas.ops.length, miniCanvas.ops.length, canvas.width, canvas.style.width]
  eng.requestDraw(); eng.kick(0.8); eng.setLayout('circular'); eng.setView({ flowParticles: true, selected: 'a' })
  eng.setPath(['a', 'b']); eng.setFocus('a'); eng.fit(); eng.reset(); eng.resize(); eng.zoomBy(1.5); eng.panTo(20, 30); eng.focusNode('a')
  expect(pending()).toHaveLength(0)
  expect([canvas.ops.length, miniCanvas.ops.length, canvas.width, canvas.style.width]).toEqual(ops)
  eng.destroy()
  expect(env.observers[0].disconnected).toBe(1)
})

test('R-UI29-02 destroy 前已取出的旧帧迟到调用：不再绘制、重读/续物理，也不能重启', () => {
  const { eng, canvas, miniCanvas } = makeEngine()
  const stale = pending()[0]
  eng.destroy()
  expect(stale.cancelled).toBe(true)
  const before = [canvas.ops.length, miniCanvas.ops.length]
  stale.cb(100) // 模拟调度回调已取出、平台取消未追上执行入口的竞态
  expect([canvas.ops.length, miniCanvas.ops.length]).toEqual(before)
  expect(pending()).toHaveLength(0)
})

test('R-UI29-03 同名换源重建：旧引擎的迟到帧/API 不能画旧画布、排旧帧或取消新引擎的帧', () => {
  const old = makeEngine(), fresh = makeEngine()
  const oldFrame = pending()[0], freshFrame = pending()[1]
  old.eng.destroy()
  expect(oldFrame.cancelled).toBe(true); expect(freshFrame.cancelled).toBe(false)
  expect(pending()).toEqual([freshFrame])
  const oldOps = old.canvas.ops.length, freshOps = fresh.canvas.ops.length
  oldFrame.cb(100)
  old.eng.requestDraw(); old.eng.kick(0.5)
  expect(pending()).toEqual([freshFrame])
  expect([old.canvas.ops.length, fresh.canvas.ops.length]).toEqual([oldOps, freshOps])
  deliver(freshFrame, 120)
  expect(fresh.canvas.opCount('clearRect')).toBe(1)
  expect(fresh.canvas.ops.length).toBeGreaterThan(freshOps)
  expect(old.canvas.ops.length).toBe(oldOps)
  fresh.eng.destroy(); expect(pending()).toHaveLength(0)
})

test('R-UI29-04 正常绘帧/过渡不被停掉；过渡最终停帧，之后 destroy 再次释放', () => {
  const { eng, canvas } = makeEngine()
  const initial = pending()[0]; deliver(initial, performance.now())
  expect(canvas.opCount('clearRect')).toBe(1); expect(pending()).toHaveLength(0)
  eng.requestDraw(); const redraw = pending()[0]; deliver(redraw, performance.now())
  expect(canvas.opCount('clearRect')).toBe(2); expect(pending()).toHaveLength(0)
  eng.setLayout('circular')
  expect(pending().length).toBeGreaterThanOrEqual(1)
  for (let i = 0; i < 8 && pending().length; i++) deliver(pending()[0], performance.now() + 1000 + i * 20)
  expect(pending()).toHaveLength(0)
  expect(canvas.opCount('clearRect')).toBeGreaterThanOrEqual(3)
  eng.destroy(); expect(pending()).toHaveLength(0)
})

test('R-UI29-05 单个底层取消抛错仍完成桥接/观察者/窗口解绑；迟到帧亦被拒，不阻止重试式幂等销毁', () => {
  const { eng, canvas, miniCanvas } = makeEngine()
  const stale = pending()[0]
  env.failCancel = true
  expect(() => eng.destroy()).not.toThrow()
  expect(canvas.listenerCount()).toBe(0); expect(miniCanvas.listenerCount()).toBe(0)
  expect(env.observers[0].disconnected).toBe(1)
  const before = canvas.ops.length
  stale.cb(100)
  expect(canvas.ops.length).toBe(before); expect(pending()).toHaveLength(1)
  env.failCancel = false
  eng.destroy(); expect(pending()).toHaveLength(0)
  expect(env.observers[0].disconnected).toBe(1)
})
