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

/* ══ BL-ERR-02：业务错误分类卡（服务端早就算，客户端此前零消费） ══ */

/**
 * RENDER-O-19：错误码聚合卡必须真实渲染。
 *
 * 背景（能力空转第七例）：`/api/telemetry.errorCodes` 从 cycle-76 起就存在，
 * `telemetrySnapshot` 也已经把「可重试码 >20 次」升级成 warn 告警，
 * 但 `src/client/**` 对该字段 **grep 零命中** —— 面板上看不到，
 * 于是「用户最常撞到哪类错」这个问题在整个产品里无法被回答。
 *
 * 本断言同时固化三件事：
 *   ① 卡片存在且吃到数据（不是降级态）；
 *   ② 三条样本码全部渲染（按码逐个可查，不是笼统一行）；
 *   ③ 可重试高频码与不可重试高频码在文案上被区分（口径可解释）。
 */
/**
 * 从 react-test-renderer 的 `toJSON()` 树里按 `data-kg-errcode` 取出该行的全部文本。
 *
 * 为什么需要这个辅助：`TestInstance.findAll(n => typeof n === 'string')` 在本项目的
 * harness（TestRenderer）里**拿不到文本节点**——实测返回空串，于是所有
 * 「行内文案必须出现 X」的断言都会静默变成 `''.includes(...) === false`。
 * 直接 `toJSON()` 后递归取 children 才是可靠的文本面。
 */
/**
 * 从 `toJSON()` 树里按属性锚点取出该子树的全部文本。
 *
 * ⚠️ 三个坑，逐个踩过（记录在此避免下一个人重踩）：
 *   ① `TestInstance.findAll(n => typeof n === 'string')` **拿不到文本节点**
 *      （本项目 TestRenderer 下实测返回空串）→ 改用 `toJSON()` 结果；
 *   ② `toJSON()` 节点的子节点字段是 **`node.children`**，不是 `node.props.children`
 *      （props.children 仍然存在，但那是 React 元素输入，字形不同）；
 *   ③ 宿主元素（span/div）的 `children` 可以直接是字符串数组。
 */
function subtreeTextByAttr(attr, value) {
  const walk = (node, hit) => {
    if (node == null) return ''
    if (typeof node === 'string' || typeof node === 'number') return hit ? String(node) + ' ' : ''
    if (Array.isArray(node)) return node.map(x => walk(x, hit)).join('')
    const isHit = node.props && String(node.props[attr] || '') === String(value)
    return walk(node.children, hit || isHit)
  }
  return walk(tr.toJSON(), false)
}
const errRowText = (key) => subtreeTextByAttr('data-kg-errcode', key)
const truncRowText = (val) => subtreeTextByAttr('data-kg-errcodes-trunc', val)

test('RENDER-O-19: 业务错误分类卡渲染（按码聚合 + retryable 口径可辨）', async () => {
  // 前置用例可能切过视图，重入观测页（tick 重挂载 + 重新取数）
  const obsBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
  if (obsBtn) {
    await act(async () => { obsBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 120)) })
  }
  const txt = JSON.stringify(tr.toJSON())
  // ① 卡片在场且非降级（标题带总次数）
  expect(txt.includes('业务错误分类'), '错误码卡片未渲染').toBe(true)
  expect(txt.includes('共 45 次'), '未按服务端 total 渲染总次数').toBe(true)
  // ② 逐码可查（data 锚点 + 文本双判据：文本能被用户看见，锚点供后续守卫定位）
  const anchors = tr.root.findAll(n => n.props && n.props['data-kg-errcode'])
  const codes = anchors.map(n => String(n.props['data-kg-errcode']))
  expect(codes, '未逐码渲染').toContain('POOL_NOT_READY')
  expect(codes, '未逐码渲染').toContain('QUOTA_CAPPED')
  expect(codes, '未逐码渲染').toContain('BAD_REQUEST')
  // ③ retryable 口径必须出现在行内（可重试/不可重试是给用户的解释，不是内部术语）
  expect(txt.includes('可重试'), '缺少 retryable 解释').toBe(true)
  // ④ 不可重试码不得被标成「可重试」（口径错标比不标更糟）
  const quotaRow = anchors.find(n => String(n.props['data-kg-errcode']) === 'QUOTA_CAPPED')
  /**
   * ⚠️ 不能对 TestInstance 直接 JSON.stringify（children 里是 TestInstance 自身，
   * 循环引用 → TypeError）。正确做法：对它渲染出的**子树文本**取字符串
   * （`findAll(n => typeof n === 'string')` 拿的是 fiber 内的文本节点）。
   *
   * ⚠️⚠️ 首版写的是 `rowText.includes('不可重试') || !rowText.includes('可重试')`——
   * 这条**永远为真**（`!contains` 那一支把「误标成可重试」也放行了）。
   * 变异验证当场揭穿：把 `const retryable = !!e.retryable` 改成恒 `true`
   * （所有码都标「可重试」）后，18/18 仍然全绿。
   * 改为**双向强断言**：可重试码必须出现「可重试」且不得出现「不可重试」；
   * 不可重试码反之。两支都断言，漏一支就等于没判。
   */
  const quotaText = errRowText('QUOTA_CAPPED')
  expect(quotaText.includes('不可重试'), 'QUOTA_CAPPED(retryable=false) 未标「不可重试」').toBe(true)
  expect(quotaText.includes('可重试') && !quotaText.includes('不可重试'), 'QUOTA_CAPPED 文本同时出现两种标注（歧义）').toBe(false)
  // 阳性对照：可重试码必须标「可重试」（否则「都标不可重试」的变异也会溜过去）
  const poolText = errRowText('POOL_NOT_READY')
  expect(poolText.includes('可重试'), 'POOL_NOT_READY(retryable=true) 未标「可重试」').toBe(true)
  expect(poolText.includes('不可重试'), 'POOL_NOT_READY 被误标为「不可重试」').toBe(false)
  // ⑤ 渲染不得降级
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '错误码卡渲染降级').toBe(0)
})

/**
 * RENDER-O-20：截断必须透明（教训㊼：两侧数字只能有一个事实源）。
 *
 * mock 里 `all` 有 4 个码而 `top` 只有 3 个 → 必须出现「仅显示前 N 个」行，
 * 且其中的数字全部取自服务端（top.length / total），不得由客户端二次裁剪后自报。
 */
test('RENDER-O-20: 错误码卡截断透明（all > top 时必须声明只显示了前几个）', () => {
  const txt = JSON.stringify(tr.toJSON())
  /**
   * ⚠️ 首版只断言 `includes('仅显示前 3 个码')`。变异验证揭穿：
   * 把截断行的 `data-kg-errcodes-trunc` 锚点改名（文案不动）**不会变红**——
   * 那条断言压根没看锚点。真正的风险不是「锚点改名」，而是**整行删掉**。
   * 故改为「锚点 + 四个数字」三重判据，任一支丢失即红：
   *   · 锚点存在（供后续守卫/脚本定位这一行）；
   *   · 文案含「仅显示前 N 个码」；
   *   · 同一行里同时给出「前 N 名合计」与「共 total 次」——两侧数字必须都在，
   *     只给一个就等于让用户自己去猜（教训㊼ 的核心：共多少只有一个事实源）。
   */
  const trunc = tr.root.findAll(n => n.props && n.props['data-kg-errcodes-trunc'] === '1')
  expect(trunc.length, '截断行未渲染（all 有 4 个码但 top 只有 3 个）').toBe(1)
  const truncText = truncRowText('1')
  expect(truncText.includes('仅显示前 3 个码'), '截断文案缺失或数字错').toBe(true)
  expect(truncText.includes('共 45 次'), '截断行未给出总量（用户无法判断覆盖率）').toBe(true)
  expect(truncText.includes('前 3 名合计'), '截断行未给出已展示量').toBe(true)
  // 反向：客户端不得把 top 长度冒充总码数（真实码数 4，不得写成 3）
  expect(JSON.stringify(tr.toJSON()).includes('共 3 个码'), '客户端把 top 长度冒充总码数').toBe(false)
})

/**
 * RENDER-O-21：字段缺失时卡片级降级，不得白屏/告警。
 *
 * 这是「残缺数据下 UI 优雅降级」的回归面：老宿主/旧服务端没有 errorCodes 字段时，
 * 面板其余 12 个卡片必须照常渲染。R9 事故（视图 prop 形状不匹配整页崩）的同族防线。
 */
test('RENDER-O-21: telemetry 缺 errorCodes 时卡片级降级（其余区块不受影响）', async () => {
  const fullFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, opts) => {
      const u = String(url)
      if (u.includes('/api/telemetry')) {
        // 真实老服务端的形状：有 endpoints/histogram，但没有 errorCodes
        return { json: async () => ({
          uptimeSec: 100, totalRequests: 50, qpsWindow: 0.5, coverage: 0.9,
          endpoints: { '/api/status': { count: 5, errors: 0, errRate: 0, p50: 1, p95: 3, series: [1, 2, 3] } },
          histogram: { p50: 2, p90: 100, p95: 260, p99: 300, max: 320 },
          topSlow: [], alerts: [],
        }) }
      }
      return fullFetch(url, opts)
    }
    const dashBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('仪表盘'))
    await act(async () => { dashBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const obsBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
    await act(async () => { obsBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 120)) })
    const txt = JSON.stringify(tr.toJSON())
    // 降级态声明（诚实：告诉用户字段缺失，而不是渲染 0）
    const miss = tr.root.findAll(n => n.props && n.props['data-kg-errcodes'] === 'missing')
    expect(miss.length, '缺字段时未走降级分支').toBe(1)
    // 其余区块照常（面板不能因一个字段缺失整体降级）
    expect(txt.includes('生命周期状态机'), '缺字段拖垮了其它区块').toBe(true)
    expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '降级路径抛错进 ErrorBoundary').toBe(0)
  } finally {
    globalThis.fetch = fullFetch
  }
})

/**
 * RENDER-O-22：服务端**只给 top、没给 all** 时必须如实说明「无法核对完整性」。
 *
 * 为什么单独一条：`all` 是`telemetrySnapshot` 直接透出的全量码表，但它是可选字段
 * （降级/裁剪的代理层可能只转发 top）。收敛前的判据 `top.length < Object.keys(all).length`
 * 在 all 缺失时 `0 < 0` 恒假 → 用户看到 3 行**以为那就是全部**（静默截断，教训㊼ 原形态）。
 * 本用例把 fetch 换成「有 top 无 all」的形状，断言必须落到 `unknown` 分支。
 *
 * 负向验证（已实测）：把 `if (!allKeys.length)` 分支改成 `if (false)` →
 * 本断言变红（截断行消失，用户被静默误导）。
 */
test('RENDER-O-22: 只有 top 无 all 时如实声明「无法核对完整性」（不得静默）', async () => {
  const fullFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, opts) => {
      const u = String(url)
      if (u.includes('/api/telemetry')) {
        return { json: async () => ({
          uptimeSec: 100, totalRequests: 50, qpsWindow: 0.5, coverage: 0.9,
          endpoints: { '/api/status': { count: 5, errors: 0, errRate: 0, p50: 1, p95: 3, series: [1] } },
          histogram: { p50: 1, p90: 2, p95: 3, p99: 4, max: 5 },
          topSlow: [], alerts: [],
          // 关键：有 top，**没有 all**（模拟代理层只转发 top）
          errorCodes: { total: 30, top: [{ code: 'POOL_NOT_READY', count: 30, retryable: true, layer: 'data' }] },
        }) }
      }
      return fullFetch(url, opts)
    }
    const dashBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('仪表盘'))
    await act(async () => { dashBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const obsBtn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('可观测'))
    await act(async () => { obsBtn.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 120)) })
    const unknown = tr.root.findAll(n => n.props && n.props['data-kg-errcodes-trunc'] === 'unknown')
    expect(unknown.length, 'all 缺失时未走「无法核对」分支（静默截断）').toBe(1)
    const txt = truncRowText('unknown')
    expect(txt.includes('无法核对'), '未如实声明无法核对完整性').toBe(true)
    /**
     * 断言不得假装知道总数（真值全量码数未知，不能说「全量 1 个码」）。
     *
     * ⚠️ 首版写 `txt.includes('全量') === false`，基线上就是红的——因为卡片的
     * **常规说明行**里有「全量」二字，而 `truncRowText` 取的是锚点子树，
     * 说明行不在子树内……真正的原因是 unknown 分支的文案本身写了
     * 「服务端未透出全量码表」——那句话里就有「全量」。
     * 教训：**否定式断言必须锚定到「具体的错误表述」，不能锚定单个词**
     * （词会出现在解释它的那句话里）。改为锚定数量模式。
     */
    expect(/全量\s*\d+\s*个码/.test(txt), 'all 缺失时不得声称知道全量码数').toBe(false)
  } finally {
    globalThis.fetch = fullFetch
  }
})
