/**
 * tests/render/obs-journey.test.mjs — 渲染旅程·可观测域（cycle-47 阶段 19 迁移）
 *
 * 从 render.test.mjs 白盒段迁移（L975-1024 + L1097-1098）：
 * 白盒八区块 + 生命周期 stepper + 能力对账表 state 徽标 + sparkline + 过滤输入 +
 * 问题端点开关 + RENDER-O-11..15（能力流三列图/量化四卡/三态灯列/泳道热力格/字段缺失降级）。
 * fresh mount 独立步进（harness mountPanel）；判定逐字等价。
 *
 * 运行：npx vitest run tests/render/obs-journey.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, act, React, TestRenderer } from '../_harness/render.mjs'

let mp = null
let tr = null

beforeAll(async () => {
  mp = await mountPanel()
  tr = mp.tr
  // 进入可观测视图
  const oBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
  if (!oBtn) throw new Error('未找到可观测导航按钮')
  await act(async () => { oBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
}, 60_000)

afterAll(() => {
  if (tr) { try { tr.unmount() } catch { /* 已卸载 */ } }
})

test('白盒面板八区块齐备（生命周期/对账/性能/告警/命名空间/管理动作）', async () => {
  const obsText = JSON.stringify(tr.toJSON())
  const required = ['白盒管理面板', '生命周期状态机', '能力对账', '慢端点', '工作区命名空间', '导出诊断', '我的学习质量']
  const missing = required.filter(k => !obsText.includes(k))
  expect(missing, '白盒面板区块缺失').toEqual([])
})

test('生命周期 stepper：阶段名 + 三态可见', () => {
  const obsText = JSON.stringify(tr.toJSON())
  expect(obsText.includes('serve') && obsText.includes('cleanup'), '生命周期 stepper 未渲染阶段名').toBe(true)
})

test('能力对账表：table 形态 + state 徽标（未触达）', () => {
  expect(tr.root.findAllByType('table').length).toBeGreaterThan(0)
  expect(JSON.stringify(tr.toJSON()).includes('未触达')).toBe(true)
})

test('端点性能表 sparkline（内联 SVG）+ 过滤输入生效（表格范围）', async () => {
  const svgs = tr.root.findAll(n => n.type === 'svg')
  expect(svgs.length, '端点性能表缺 sparkline').toBeGreaterThan(0)
  const filters = tr.root.findAll(n => n.type === 'input' && /过滤端点/.test(String(n.props.placeholder || '')))
  expect(filters.length, '能力对账缺过滤输入框').toBeGreaterThan(0)
  await act(async () => { filters[0].props.onChange({ target: { value: '/api/status' } }) })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  const tableRows = tr.root.findAllByType('table')
  expect(tableRows.length, '过滤后表格消失').toBeGreaterThan(0)
  function tblText(node) {
    if (node == null) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(tblText).join(' ')
    if (node.props) return tblText(node.props.children)
    return ''
  }
  const tableText = tblText(tableRows[0].props.children)
  expect(tableText.includes('/api/status'), '过滤后目标行丢失').toBe(true)
  expect(tableText.includes('/api/questions'), '过滤未生效（/api/questions 仍在表内）').toBe(false)
})

test('问题端点开关（可点、不降级）', async () => {
  const pBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('仅问题端点'))
  if (pBtn) {
    await act(async () => { pBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '问题端点开关后渲染降级').toBe(0)
  }
})

test('RENDER-O-11: 能力流三列图渲染（注册生产消费 SVG + 贝塞尔链接）', () => {
  const obsText = JSON.stringify(tr.toJSON())
  expect(obsText.includes('能力流 · 注册生产消费')).toBe(true)
  const svgs = tr.root.findAll(n => n.type === 'svg')
  const flowSvg = svgs.find(s => s.findAll(n => n.type === 'path').length > 0)
  expect(!!flowSvg, '流动图 SVG（含链接 path）未渲染').toBe(true)
})

test('RENDER-O-12: 量化四卡渲染（SLO 达成率/错误预算/遥测样本/能力健康度）', () => {
  const obsText = JSON.stringify(tr.toJSON())
  const quad = ['SLO 达成率', '错误预算', '遥测样本', '能力健康度']
  const missQ = quad.filter(k => !obsText.includes(k))
  expect(missQ, '量化卡缺失').toEqual([])
})

/**
 * cycle-35 R31（度量口径假阴性·教训㉖ 同族）：能力健康度曾把「未消费率」按 0.30 权重计入，
 * 而「未消费」= 本进程还没访问过的端点（时间与用户行为的函数），冷启打开面板即恒得约 71 分
 * → 面板对完全正常的插件持续告警。
 *
 * 本守卫同时固化两件事：
 *   ① 未消费必须以「信息项（不计分）」的措辞出现，不得再出现在健康分的派生口径里；
 *   ② 健康度副标题只列 孤儿/漂移/错误 三率（计入项），不列「未消费」。
 * 负向验证：把 uncRate 重新加回公式或副标题，本断言必须变红。
 */
test('RENDER-O-12b: 能力健康度不计未消费（口径=孤儿/漂移/错误），未消费降级为信息项', () => {
  const obsText = JSON.stringify(tr.toJSON())
  expect(obsText.includes('信息项（不计分）'), '未消费必须显式标注为不计分信息项').toBe(true)
  expect(obsText.includes('孤儿.40/漂移.30/错误.30'), '健康度权重口径必须与实现同源声明').toBe(true)
  // 反例：旧口径文本不得回归
  expect(obsText.includes('.30/.30/.20/.20'), '旧四率口径残留').toBe(false)
  expect(/能力健康度[\s\S]{0,120}未消费/.test(obsText), '未消费不得出现在健康分派生口径中').toBe(false)
})

/**
 * RENDER-O-12c（cycle-35 · 守卫自身修复）：上一条只锚定**文案**，把公式改回含 uncRate 的旧四率
 * 形态时它仍全绿 —— 文案与计算脱钩 = 假守卫（教训㊲「断言与源码漂移同罪」的镜像形态：
 * 断言对准了叙述而没对准行为）。本守卫改为**数值断言**：
 *
 * 用 harness mock 的实测输入（orphan 0/2、drift 0/2、err 1/8、unc 1/2）算两种口径：
 *   新（不计未消费）: 100×(.40×1 + .30×1 + .30×(1−0.125)) = 96.2 → 显示 "96.2"
 *   旧（含未消费）  : 100×(.30×1 + .30×0.5 + .20×1 + .20×0.875) = 82.5 → 显示 "82.5"
 * 两者相差 13.7 分，断言渲染出的健康度必须等于新口径值，且不得等于旧口径值。
 * 负向验证：把公式回退为旧四率，本断言必须变红（已实测）。
 */
test('RENDER-O-12c: 能力健康度数值按新口径渲染（未消费入公式即红）', () => {
  const obsText = JSON.stringify(tr.toJSON())
  // 新口径期望值（由 mock 输入解析计算，非硬编码猜测）
  expect(obsText.includes('96.2'), '能力健康度数值应为新口径 96.2').toBe(true)
  expect(obsText.includes('82.5'), '旧口径 82.5 不得出现（未消费被计分）').toBe(false)
})

test('RENDER-O-13: 能力对账表三态灯列 + 三态筛选 chips 渲染', () => {
  const obsText = JSON.stringify(tr.toJSON())
  expect(obsText.includes('注册·生产·消费')).toBe(true)
  expect(tr.root.findAllByType('button').some(b => /异常/.test(String(b.props.children))) &&
    tr.root.findAllByType('button').some(b => /未消费/.test(String(b.props.children)))).toBe(true)
})

test('RENDER-O-14: 生命周期事件泳道热力格渲染（阶段 14 天网格 ≥60 rect）', () => {
  const obsText = JSON.stringify(tr.toJSON())
  expect(obsText.includes('事件泳道 · 阶段 近 14 天')).toBe(true)
  const svgs = tr.root.findAll(n => n.type === 'svg')
  const laneSvg = svgs.find(s => s.findAll(n => n.type === 'rect').length >= 60)
  expect(!!laneSvg, '泳道热力格 SVG 未渲染').toBe(true)
})

test('RENDER-O-15: obs 全字段缺失降级不抛错（卡片级降级，无 role=alert）', async () => {
  const fullFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/api/capabilities') || u.includes('/api/telemetry') || u.includes('/api/lifecycle') || u.includes('/api/workspaces')) {
        return { json: async () => ({}) }
      }
      return fullFetch(url)
    }
    const dashBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('仪表盘'))
    await act(async () => { dashBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const obsBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
    await act(async () => { obsBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 90)) })
    const alert = tr.root.findAll(n => n.props && n.props.role === 'alert')
    expect(alert.length, '字段缺失降级失败').toBe(0)
  } finally {
    globalThis.fetch = fullFetch
  }
})

/* ══ cycle-61 v9：数据域矩阵 + 缓存白盒两卡（真实 React 渲染） ══ */

test('RENDER-O-16: 数据域就绪矩阵卡渲染（六域 + 就绪徽标）', async () => {
  // 回到可观测（前序用例可能已切换视图）；重复进入用 tick 重挂载
  const obsBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
  if (obsBtn) {
    await act(async () => { obsBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 120)) })
  }
  const txt = JSON.stringify(tr.toJSON())
  expect(txt.includes('数据域就绪矩阵'), '数据域卡片未渲染').toBe(true)
  // 六域标签至少出现其一二（harness mock 提供完整六域）
  expect(/练习题|真题卷|图形推理|方法论|统一题库/.test(txt), '域标签缺失').toBe(true)
  // 就绪/未入库/入库中 三态词表之一（状态机而非布尔）
  expect(/就绪|未入库|入库中/.test(txt), '域状态词缺失').toBe(true)
})

test('RENDER-O-17: 统一缓存卡渲染（域命中率/失效图/订阅者）+ 不出现 role=alert', async () => {
  const txt = JSON.stringify(tr.toJSON())
  expect(txt.includes('统一缓存'), '缓存卡片未渲染').toBe(true)
  // 失效图与订阅者是可解释字段（架构事实可观测）
  expect(txt.includes('失效图') || txt.includes('订阅者'), '缓存白盒缺可解释字段').toBe(true)
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '缓存卡渲染降级').toBe(0)
})

test('RENDER-O-18: 后台入库自动轮询——ingesting 态经 2s 轮询到达 ready 自动刷新（无手动刷新）', async () => {
  const fullFetch = globalThis.fetch
  let domainCalls = 0
  try {
    // 先切走再切回，令 obs-view 重挂载并吃到新的 mock（挂载时 paper 域 ingesting=true）
    const dashBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('仪表盘'))
    await act(async () => { dashBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    globalThis.fetch = async (url, opts) => {
      const u = String(url)
      if (u.includes('/api/data-domains')) {
        domainCalls++
        // 首取（挂载）：paper 入库中；轮询第二次起：就绪（模拟后台摄入完成）
        const ingesting = domainCalls === 1
        return { json: async () => ({
          domains: [
            { id: 'paper', label: '真题卷', desc: '1683 套真题卷', ready: !ingesting, ingesting, sources: ['gwy-zhenti'], views: ['papers'], available: true, details: [] },
            { id: 'question', label: '练习题', desc: '模块化练习题', ready: true, ingesting: false, sources: ['xingcezhenti'], views: ['practice'], available: true, details: [] },
          ],
          contracts: { problems: [], consistent: true },
          quality: { fresh: true, hint: null },
          pending: ingesting ? [{ id: 'paper', label: '真题卷', sources: ['gwy-zhenti'] }] : [],
          ingesting: ingesting ? [{ id: 'paper', label: '真题卷', sources: ['gwy-zhenti'] }] : [],
          ready: ingesting ? 1 : 2, total: 2,
        }) }
      }
      return fullFetch(url, opts)
    }
    const obsBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
    await act(async () => { obsBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 100)) })
    const before = JSON.stringify(tr.toJSON())
    expect(before.includes('入库中'), '首次未渲染入库中态').toBe(true)
    expect(domainCalls, '首取未发生').toBeGreaterThanOrEqual(1)
    // 不点任何刷新按钮，等待 2s 轮询触发（放大到 3s 留调度余量）
    await act(async () => { await new Promise(r => setTimeout(r, 2800)) })
    const after = JSON.stringify(tr.toJSON())
    expect(domainCalls, '轮询未重新请求 /api/data-domains').toBeGreaterThanOrEqual(2)
    expect(after.includes('2/2 就绪'), '轮询后未自动刷新为就绪态').toBe(true)
    // 停表验证：再等一个周期，请求数不再增长（ingesting 清空）
    const callsAtReady = domainCalls
    await act(async () => { await new Promise(r => setTimeout(r, 2300)) })
    expect(domainCalls, 'ingesting 清空后轮询未停止').toBe(callsAtReady)
  } finally {
    globalThis.fetch = fullFetch
  }
})
