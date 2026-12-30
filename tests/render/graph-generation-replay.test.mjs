/**
 * BL-UI-24：真实 React 渲染 useGraphEngineMount + useGraphEngineSync。
 * 验证数据/子图换源重建新引擎后，当前布局/过滤/着色/粒子/路径/聚焦被受控重放；
 * engineGeneration 单调递增，旧代销毁且不再接收同步。不连接真实桌面/题库。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'

let useGraphEngineMount, useGraphEngineSync, useGraphEngineSyncSrc
beforeAll(async () => {
  globalThis.React = React
  globalThis.h = React.createElement
  ;({ useGraphEngineMount } = await import('../../dist/client/graph/use-graph-engine-mount.js'))
  ;({ useGraphEngineSync } = await import('../../dist/client/graph/use-graph-engine-sync.js'))
})
afterAll(() => { delete globalThis.React; delete globalThis.h })

function fakeCanvas() {
  const noop = () => {}
  return {
    width: 0, height: 0, style: {}, clientWidth: 640, clientHeight: 420,
    getContext: () => new Proxy({}, {
      get(target, prop) {
        if (prop === 'measureText') return () => ({ width: 10 })
        if (prop === 'createRadialGradient') return () => ({ addColorStop: noop })
        if (typeof prop === 'symbol' || prop in target) return target[prop]
        return noop
      },
      set(target, prop, value) { target[prop] = value; return true },
    }),
    getBoundingClientRect: () => ({ width: 640, height: 420 }),
    addEventListener: noop, removeEventListener: noop, setPointerCapture: noop,
  }
}

describe('图谱引擎重建后的受控状态重放（BL-UI-24）', () => {
  it('数据换源重建：engineGeneration 递增；新引擎收到当前布局/过滤/着色/粒子/路径/聚焦，旧引擎被销毁', () => {
    const oldTimers = globalThis.setTimeout
    const oldRaf = globalThis.requestAnimationFrame
    // 引擎使用 rAF 调度；用微任务式假实现避免真实绘制，确保测试只观察同步调用。
    globalThis.requestAnimationFrame = (cb) => { void cb; return 1 }
    globalThis.cancelAnimationFrame = () => {}
    try {
      const canvas = fakeCanvas(), wrap = fakeCanvas(), mini = fakeCanvas()
      let scheduled = 0
      globalThis.requestAnimationFrame = () => { scheduled++; return 1 }
      globalThis.cancelAnimationFrame = () => {}
      const refs = { canvasRef: { current: canvas }, wrapRef: { current: wrap }, miniRef: { current: mini },
        engineRef: { current: null }, aliveRef: { current: true }, pathRequestRef: { current: null },
        engineGeneration: { current: 0 } }
      const state = {
        layout: 'layered', hiddenTypes: new Set(['repo']), hiddenEdges: new Set(['contains']), showOrphans: false, showLabels: false,
        selected: 'a', paint: { colors: {}, radius: {}, legend: null }, radiusBoost: true, statsData: { mastery: { m: { rate: 50 } } },
        flowOn: true, pathState: { path: ['a', 'b'] }, focusId: 'a',
      }
      // 用真实 createGraphEngine（fake canvas 仅承接绘制）；重建后核对代次、旧引擎销毁与
      // 新引擎实际恢复的布局/粒子（layoutMode + rAF 调度）。
      function Probe({ deps, state }) {
        const active = useGraphEngineMount(refs, {
          raw: deps.raw, subData: deps.subData, nodes: deps.nodes, edges: deps.edges,
          nodeMeta: {}, edgeMeta: {}, setSelected() {}, setCanvasOk() {},
        })
        useGraphEngineSync(refs.engineRef, state, refs.engineGeneration)
        return React.createElement('div', { 'data-gen': refs.engineGeneration.current, 'data-nodes': active.activeNodes.length })
      }
      let tr
      act(() => { tr = TestRenderer.create(React.createElement(Probe, { deps: { raw: { nodes: [{ id: 'a', type: 'module', x: 0, y: 0 }], edges: [] }, subData: null, nodes: [{ id: 'a', type: 'module', x: 0, y: 0 }], edges: [] }, state })) })
      const firstGen = refs.engineGeneration.current
      const first = refs.engineRef.current
      expect(firstGen).toBe(1)
      expect(first && first.ok).toBe(true)
      expect(first.layoutMode()).toBe('layered')
      const firstDraw = scheduled
      expect(firstDraw).toBeGreaterThan(0)
      const firstDestroy = first.destroy.bind(first)
      let firstDestroyed = false
      first.destroy = () => { firstDestroyed = true; firstDestroy() }
      // 换源：触发重建，字段状态保持不变
      const nextNodes = [{ id: 'a', type: 'module', x: 1, y: 1 }, { id: 'b', type: 'module', x: 2, y: 2 }]
      act(() => { tr.update(React.createElement(Probe, { deps: { raw: { nodes: nextNodes, edges: [] }, subData: null, nodes: nextNodes, edges: [] }, state })) })
      const second = refs.engineRef.current
      expect(refs.engineGeneration.current).toBeGreaterThan(firstGen)
      expect(second).not.toBe(first)
      expect(firstDestroyed).toBe(true)
      // 重放后新引擎真实布局/粒子状态恢复（不依赖浏览器绘制）。
      expect(second.layoutMode()).toBe('layered')
      expect(scheduled).toBeGreaterThan(firstDraw)
      act(() => { tr.unmount() })
      expect(refs.engineRef.current).toBeNull()
    } finally {
      globalThis.requestAnimationFrame = oldRaf
      globalThis.setTimeout = oldTimers
    }
  })
  it('useGraphEngineSync 代次变化会把全部受控面重放到新引擎（假引擎直接观察调用）', () => {
    const calls = []
    const engine = {
      ok: true,
      setLayout(v) { calls.push(['layout', v]) },
      setView(v) { calls.push(['view', v]) },
      setPath(v) { calls.push(['path', v]) },
      setFocus(v) { calls.push(['focus', v]) },
    }
    const engineRef = { current: engine }
    const engineGeneration = { current: 1 }
    const state = {
      layout: 'circular', hiddenTypes: new Set(['repo']), hiddenEdges: new Set(['contains']), showOrphans: false, showLabels: false,
      selected: 'a', paint: { colors: { a: '#fff' }, radius: { a: 3 }, legend: null }, radiusBoost: true,
      statsData: { mastery: { m: { rate: 50 } } }, flowOn: true, pathState: { path: ['a', 'b'] }, focusId: 'a',
    }
    function Probe({ state, gen }) {
      engineGeneration.current = gen
      useGraphEngineSync(engineRef, state, engineGeneration)
      return null
    }
    let tr
    act(() => { tr = TestRenderer.create(React.createElement(Probe, { state, gen: 1 })) })
    expect(calls.some(c => c[0] === 'layout' && c[1] === 'circular')).toBe(true)
    expect(calls.some(c => c[0] === 'view' && c[1] && c[1].hiddenTypes && c[1].hiddenEdges)).toBe(true)
    expect(calls.some(c => c[0] === 'view' && c[1] && c[1].colorModel && c[1].radiusBoost === true)).toBe(true)
    expect(calls.some(c => c[0] === 'view' && c[1] && c[1].masteryMap)).toBe(true)
    expect(calls.some(c => c[0] === 'view' && c[1] && c[1].flowParticles === true)).toBe(true)
    expect(calls.some(c => c[0] === 'path' && Array.isArray(c[1]))).toBe(true)
    expect(calls.some(c => c[0] === 'focus' && c[1] === 'a')).toBe(true)
    // 换源重建 = 新引擎实例 + 代次递增，字段值完全不变；必须再次重放全部面。
    const fresh = { ...engine, setLayout(v) { calls.push(['layout2', v]) }, setView(v) { calls.push(['view2', v]) }, setPath(v) { calls.push(['path2', v]) }, setFocus(v) { calls.push(['focus2', v]) } }
    engineRef.current = fresh
    act(() => { tr.update(React.createElement(Probe, { state, gen: 2 })) })
    expect(calls.some(c => c[0] === 'layout2' && c[1] === 'circular')).toBe(true)
    expect(calls.some(c => c[0] === 'view2' && c[1] && c[1].hiddenTypes && c[1].hiddenEdges)).toBe(true)
    expect(calls.some(c => c[0] === 'view2' && c[1] && c[1].colorModel && c[1].radiusBoost === true)).toBe(true)
    expect(calls.some(c => c[0] === 'view2' && c[1] && c[1].masteryMap)).toBe(true)
    expect(calls.some(c => c[0] === 'view2' && c[1] && c[1].flowParticles === true)).toBe(true)
    expect(calls.some(c => c[0] === 'path2' && Array.isArray(c[1]))).toBe(true)
    expect(calls.some(c => c[0] === 'focus2' && c[1] === 'a')).toBe(true)
    act(() => { tr.unmount() })
  })
})
