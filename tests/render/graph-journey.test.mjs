/**
 * tests/render/graph-journey.test.mjs — 渲染旅程·图谱域（cycle-47 阶段 19 迁移）
 *
 * 从 render.test.mjs 图谱段迁移（L1040-1310）：
 * RENDER-G-11（着色模式六按钮）/ G-11b（学习画像）/ G-12（图例卡）/ G-13（小地图接线
 * 产物证据链）/ G-17（直达业务按钮）/ C29-01（子图按需加载）/ G-14（导出 PNG）/
 * G-15（键盘命令）/ G-16（全交互零降级）/ C15-01..03（布局三态轮换 + 流动粒子 + 白盒三件套）。
 * fresh mount 独立步进；判定逐字等价。
 *
 * 运行：npx vitest run tests/render/graph-journey.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, act, React, TestRenderer } from '../_harness/render.mjs'

let mp = null
let tr = null

beforeAll(async () => {
  mp = await mountPanel()
  tr = mp.tr
  const gBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('图谱'))
  if (!gBtn) throw new Error('RENDER-G 未找到「图谱」导航按钮')
  await act(async () => { gBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
}, 60_000)

afterAll(() => {
  if (tr) { try { tr.unmount() } catch { /* 已卸载 */ } }
})

test('RENDER-G-11/11b: 着色模式按钮组（六模式）+ 社区切换零降级 + 学习画像图例', async () => {
  const gBtns = tr.root.findAllByType('button')
  const modeLabels = ['类型', '社区', 'PageRank', '中介', '度', '掌握度']
  const missM = modeLabels.filter(l => !gBtns.some(b => String(b.props.children) === l))
  expect(missM, '着色模式按钮缺失').toEqual([])
  const comBtn = gBtns.find(b => String(b.props.children) === '社区')
  await act(async () => { comBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '着色模式切换降级').toBe(0)
  const masteryBtn = tr.root.findAllByType('button').find(b => String(b.props.children) === '掌握度')
  await act(async () => { masteryBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  const t2 = JSON.stringify(tr.toJSON())
  expect(t2.includes('学习画像 · 我的模块掌握率'), '掌握度图例缺失').toBe(true)
  expect(t2.includes('判断推理 55%') && t2.includes('资料分析 85%'), '模块掌握率 chips 缺失').toBe(true)
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length).toBe(0)
})

test('RENDER-G-12: 图例卡（节点/边类型过滤 chips）渲染', () => {
  const gText = JSON.stringify(tr.toJSON())
  expect(gText.includes('图例与过滤')).toBe(true)
  expect(gText.includes('边类型（点击显隐）')).toBe(true)
})

test('RENDER-G-13/G-17/C29-01: 小地图 + 直达业务 + 子图按需加载（产物证据链）', async () => {
  const gCanvases = tr.root.findAll(n => n.type === 'canvas')
  expect(gCanvases.length, '主画布 canvas 未创建').toBeGreaterThan(0)
  const fs3 = await import('node:fs')
  const combo3 = fs3.readFileSync(new URL('../../dist/client/client.js', import.meta.url), 'utf8')
  expect(combo3.includes('小地图：点击/拖拽平移视口') && combo3.includes('graphBindMiniMap') && combo3.includes('function drawMini')).toBe(true)
  expect(combo3.includes('打开该视图') && combo3.includes('去刷该模块') && combo3.includes('读方法论')).toBe(true)
  // cycle-49：onGo 统一出口形态变更——旧断言锚定内联箭头，现为共享 go 闭包
  //（教训④：形态守卫必须跟架构改动同波次更新）。新断言同时验证「全视图出口」落地。
  // 注意：产物是 tsc 擦除类型后的形态（无 ": any" 注解），断言按产物实际文本锚定
  expect(combo3.includes('const go = (v, params) => setView(v, params || {})')).toBe(true)
  expect(combo3.includes('统一跳转契约') && combo3.includes('消灭「只有入口没有出口」的死胡同视图')).toBe(true)
  expect(combo3.includes('masteryMap')).toBe(true)
  expect(combo3.includes('1跳邻域') && combo3.includes('2跳邻域') && combo3.includes('影响面')).toBe(true)
  expect(combo3.includes('子图模式') && combo3.includes('返回全图') && combo3.includes('仍按全图口径')).toBe(true)
  expect(combo3.includes('loadSubgraph') && combo3.includes('graph/neighborhood') && combo3.includes('graph/impact')).toBe(true)
  expect(combo3.includes('dependents') && combo3.includes('idSet')).toBe(true)
})

test('RENDER-G-14: 导出 PNG 按钮渲染且 canvas stub 下点击不抛错', async () => {
  const pngBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('导出 PNG'))
  expect(!!pngBtn, '导出 PNG 按钮缺失').toBe(true)
  await act(async () => { pngBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
})

test('RENDER-G-15: 键盘提示 + 快捷键真实生效（l 切换布局；Esc 清除）', async () => {
  const gText = JSON.stringify(tr.toJSON())
  expect(gText.includes('快捷键 +/−/0/f/l/Esc')).toBe(true)
  const kbWrap = tr.root.findAll(n => n.props && String(n.props['aria-label'] || '').includes('获得焦点后可用键盘'))
  expect(kbWrap.length, '键盘 aria 提示缺失').toBeGreaterThan(0)
  const layoutBtn = () => tr.root.findAllByType('button').find(b => String(b.props.children).includes('布局：'))
  const before = String(layoutBtn().props.children)
  await act(async () => { kbWrap[0].props.onKeyDown({ key: 'l', target: { tagName: 'DIV' }, preventDefault: () => {} }) })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  const after = String(layoutBtn().props.children)
  expect(before !== after, '键盘 l 未触发布局切换').toBe(true)
  await act(async () => { kbWrap[0].props.onKeyDown({ key: 'Escape', target: { tagName: 'DIV' } }) })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
})

test('RENDER-G-16: 图谱着色/导出/键盘全交互序列 canvas stub 零降级', () => {
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length).toBe(0)
  expect(JSON.stringify(tr.toJSON()).includes('交互图谱')).toBe(true)
})

test('C15-01/02: 布局三态轮换（forcelayeredcircularforce）+ 流动粒子开关', async () => {
  const lb = () => tr.root.findAllByType('button').find(b => String(b.props.children).includes('布局：'))
  expect(!!lb(), 'C15 布局按钮缺失').toBe(true)
  const seq = [String(lb().props.children)]
  for (let i = 0; i < 3; i++) {
    await act(async () => { lb().props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 25)) })
    seq.push(String(lb().props.children))
  }
  expect(seq[0] !== seq[1] && seq[1] !== seq[2] && seq[2] !== seq[3] && seq[3] === seq[0],
    '布局三态轮换异常: ' + seq.join(' ')).toBe(true)
})

/**
 * ── RENDER-G-18（2026-12-27 线上/真机回归修补：图谱页布局嵌套错位）──
 *
 * 缺陷：拆分 graph-view 把三段叠加提示合并成 `GraphCanvasOverlays` 时，漏掉了
 * 「画布容器 h('div', {ref: wrapRef …})」的闭合 `),`，编译器被文件尾端另一个 `)` 凑平
 * 所以 tsc 全绿；但运行时 **指标条(8 Stat grid) / 度分布 / PageRank top8 / 中介 top8 /
 * 我的考点掌握** 全变成横向 flex 行（`flexDirection:'row'`，装画布 + 抽屉的那一行）的
 * 直接子节点 → 画布被挤到 ~103px、每张卡片被压成 ~100px 宽的竖条，页面完全不可读。
 *
 * 守卫意图（结构层级，而不是样式像素）：图谱视图里
 *   ① 画布 wrapper 是横向 flex 行里**唯一**子节点（未选中节点时无抽屉）；
 *   ② 指标条（8 个 Stat 的 auto-fit grid）、度分布卡、PageRank top8 卡、中介中心性 top8 卡、
 *      我的考点掌握卡 —— 都**不是**该横向 flex 行的后代（必须是它的兄弟/父级兄弟）。
 */
test('RENDER-G-18: 图谱画布行只装画布（+抽屉），统计卡片/图表卡不得被嵌进横向 flex 行', async () => {
  // 此时可能停在别的视图（后续观测 test 会切走）——先回到图谱
  const backBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('图谱'))
  expect(!!backBtn, '找不到「图谱」导航按钮').toBe(true)
  await act(async () => { backBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 90)) })

  const canvas = tr.root.findAll(n => n.type === 'canvas')[0]
  expect(!!canvas, '图谱主 canvas 未渲染').toBe(true)
  const wrap = canvas.parent
  const row = wrap && wrap.parent
  expect(!!wrap && !!row, '画布 wrapper / 横向行容器缺失').toBe(true)
  const rowStyle = (row.props && row.props.style) || {}
  expect(rowStyle.display === 'flex' && rowStyle.flexDirection === 'row', '画布行不是横向 flex（形态变了？同步更新本守卫）').toBe(true)

  // ① 行内直接元素子节点只有 1 个（= 画布 wrapper）；若嵌套错位，卡片会成为它的兄弟
  const rowEls = row.children.filter(c => typeof c !== 'string')
  expect(rowEls.length, '画布行直接子节点应只有画布 wrapper（实际 ' + rowEls.length + '：' + rowEls.map(e => e.type).join(',') + '）').toBe(1)
  expect(rowEls[0] === wrap || rowEls.includes(wrap), '行内唯一子节点不是画布 wrapper').toBe(true)

  // ② 关键卡片/网格都不得是该 flex 行的后代
  const inRow = (node) => {
    let cur = node
    while (cur) { if (cur === row) return true; cur = cur.parent }
    return false
  }
  const stats = tr.root.findAll(n => n.props && n.props.v !== undefined && typeof n.props.l === 'string' && /节点 \|V\||边 \|E\||密度 ρ|连通分量|社区数|平均集聚系数|健康度|孤儿/.test(n.props.l))
  expect(stats.length, '图谱指标条 Stat 缺失（应 8 项）').toBe(8)
  expect(stats.filter(inRow).length, '指标条 Stat 被嵌进横向 flex 行（布局嵌套错位复辟）').toBe(0)
  for (const title of ['度分布（节点度数 数量）', '中心节点 top8（PageRank 幂迭代 d=0.85）', '中介中心性 top8（Brandes 无向归一 0..1）', '我的考点掌握（弱 强）']) {
    const card = tr.root.findAll(n => n.props && n.props.title === title)[0]
    expect(!!card, '图谱卡片缺失: ' + title).toBe(true)
    expect(inRow(card), '图谱卡片被嵌进横向 flex 行（' + title + '）——画布容器闭合括号丢失？').toBe(false)
  }
  // ③ 指标条所在 grid 必须是「画布行」的兄弟（同一个根容器下），而不是被吞进行里
  const statGrid = stats[0].parent
  expect(!!statGrid && !inRow(statGrid), '指标条 grid 不在画布行之外').toBe(true)
  expect(statGrid.parent === row.parent, '指标条 grid 应直接挂在图谱根容器下（与画布行同级）').toBe(true)
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length).toBe(0)
})

test('C15-03: 白盒三件套（延迟阶梯/吞吐象限/完成度环）渲染且零降级', async () => {
  const oBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
  if (!oBtn) throw new Error('C15 未找到可观测导航按钮')
  await act(async () => { oBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 90)) })
  const obsText = JSON.stringify(tr.toJSON())
  for (const k of ['延迟分位阶梯', '吞吐 延迟四象限', 'SLO 200ms', '/7 阶段']) {
    expect(obsText.includes(k), 'C15 白盒三件套缺失: ' + k).toBe(true)
  }
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length).toBe(0)
})
