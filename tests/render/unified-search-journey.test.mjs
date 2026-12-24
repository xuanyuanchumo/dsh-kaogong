/**
 * tests/render/unified-search-journey.test.mjs —— BL-API-25 跨源聚合检索真实 UI 旅程
 *
 * ── 为什么必须有这一组（而不是只留纯函数单测）──
 *   `/api/search/unified` 与 `/api/search/providers` 曾有 6 个 cycle 是 `client:unused`。
 *   纯函数单测能保证「投影算得对」，但保证不了三件只能靠真渲染发现的事：
 *     ① 切到「跨源聚合」档时**真的发出**了 `/api/search/unified` 请求（不是只改了文案）；
 *     ② 源选择器**真的消费**了 `/api/search/providers`（否则又是一个「生产了没人用」）；
 *     ③ 勾选源后请求 URL **真的带上了 providers=**（参数接线断掉是最静默的缺陷）。
 *   本仓库历史教训反复出现「服务端建好、客户端没接」——只有请求级断言能抓它。
 *
 * ── 判据口径 ──
 *   一律用 `globalThis.__kgFetchLog`（harness 记录的**真实请求 URL**）判定，
 *   不用 UI 文案——文案可以改，发出去的请求才是行为。
 *
 * 运行：npx vitest run tests/render/unified-search-journey.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, act } from '../_harness/render.mjs'

let mp = null
let tr = null

beforeAll(async () => {
  mp = await mountPanel()
  tr = mp.tr
}, 60_000)

afterAll(() => {
  if (tr) { try { tr.unmount() } catch { /* 已卸载 */ } }
})

/** 进入知识检索页（幂等：已在页内也能重入） */
async function gotoSearch() {
  const btn = tr.root.findAllByType('button').find(b => String(b.props.children).includes('检索'))
  if (!btn) throw new Error('未找到「检索」导航按钮')
  await act(async () => { btn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
}

/** 点击「跨源聚合」档 */
async function pickUnified() {
  const b = tr.root.findAll(n => n.props && n.props['data-kg-search-src'] === 'unified')
  if (!b.length) throw new Error('未找到「跨源聚合」档按钮')
  await act(async () => { b[0].props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
}

/** 输入关键词并点检索 */
async function runQuery(kw) {
  const input = tr.root.findAllByType('input').find(i => String(i.props.placeholder || '').includes('输入关键词'))
  if (!input) throw new Error('检索输入框缺失')
  await act(async () => { input.props.onChange({ target: { value: kw } }) })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  const runBtn = tr.root.findAllByType('button').find(b => String(b.props.children) === '检索')
  if (!runBtn) throw new Error('检索执行按钮缺失')
  const before = globalThis.__kgFetchLog.length
  await act(async () => { runBtn.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 120)) })
  return globalThis.__kgFetchLog.slice(before)
}

test('UNISEARCH-01: 切到「跨源聚合」档会真实请求 /api/search/providers（源选择器数据源）', async () => {
  await gotoSearch()
  const before = globalThis.__kgFetchLog.length
  await pickUnified()
  const hit = globalThis.__kgFetchLog.slice(before).find(x => x.includes('/api/search/providers'))
  expect(!!hit, '切档未请求 /api/search/providers（源清单无法派生）').toBe(true)
  // 源选择器真的渲染出来（消费了响应，不是取了不用）
  const picker = tr.root.findAll(n => n.props && n.props['data-kg-uni-picker'] === '1')
  expect(picker.length, '源选择器未渲染').toBe(1)
  const pickBtns = tr.root.findAll(n => n.props && typeof n.props['data-kg-search-pick'] === 'string')
  expect(pickBtns.length, '源清单未映射成可点按钮').toBe(5)
})

test('UNISEARCH-02: 未勾选任何源时请求**省略** providers 参数（默认全部源）', async () => {
  const urls = await runQuery('图形推理')
  const uni = urls.find(x => x.includes('/api/search/unified'))
  expect(!!uni, '未请求 /api/search/unified').toBe(true)
  /**
   * ⚠️ 关键断言：空勾选时**不得**发 `providers=`（空串）。
   * 服务端 `rawIds = params.get('providers') || 'pool'` 会把空串当假值 →
   * 回落成「只查 pool」，与「全不选 = 全部」的直觉相反（用户勾掉全部源反而只剩一个）。
   */
  expect(/[?&]providers=/.test(uni), '空勾选时仍发了 providers 参数（服务端会回落成只查 pool）').toBe(false)
  expect(uni.includes('q=' + encodeURIComponent('图形推理')), '查询词未透传').toBe(true)
})

test('UNISEARCH-03: 检索结果渲染来源徽标 + 标题 + 摘要（结构化行，非简约卡）', async () => {
  const txt = JSON.stringify(tr.toJSON())
  const srcBadges = tr.root.findAll(n => n.props && typeof n.props['data-kg-uni-src'] === 'string')
  expect(srcBadges.length, '结果未带来源徽标').toBeGreaterThanOrEqual(3)
  const providers = srcBadges.map(n => String(n.props['data-kg-uni-src']))
  expect(providers, 'pool 源结果缺失').toContain('pool')
  expect(providers, 'huasheng13 源结果缺失').toContain('huasheng13')
  // 标题与摘要都来自信封（不是把 snippet 当 title 用）
  expect(txt.includes('图形推理专项'), '命中标题未渲染').toBe(true)
  expect(txt.includes('各子题型提供专项突破方法'), '摘要未渲染').toBe(true)
  // 可解释标注（模块/考点/出处）
  expect(txt.includes('模块 判断推理'), '模块标注未渲染').toBe(true)
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '结果渲染降级').toBe(0)
})

test('UNISEARCH-04: 各源命中统计取自 groups.total（不是投影行数）', async () => {
  const stats = tr.root.findAll(n => n.props && typeof n.props['data-kg-uni-group'] === 'string')
  expect(stats.length, '各源统计未渲染').toBe(2)
  const byProvider = new Map(stats.map(n => [String(n.props['data-kg-uni-group']), n]))
  const txt = (n) => n.findAll(x => typeof x === 'string').map(x => String(x)).join(' ')
  const poolText = String(byProvider.get('pool').props.title || '')
  /**
   * mock 里 pool 的真实 total=5，而投影只出 2 行。
   * 断言必须看到 5（服务端真值）——若显示 2，说明用了投影行数（教训㊼ 同族缺陷）。
   */
  expect(poolText.includes('5 条'), 'pool 统计用了投影行数而非 groups.total').toBe(true)
  expect(poolText.includes('2 条'), 'pool 统计把投影行数当真值').toBe(false)
  // 耗时透传（可解释「为什么这个源慢」）
  expect(poolText.includes('110ms'), '源耗时未透传').toBe(true)
  void txt
})

test('UNISEARCH-05: 勾选源后请求真实带上 providers=（参数接线不得断）', async () => {
  const pick = tr.root.findAll(n => n.props && n.props['data-kg-search-pick'] === 'huasheng13')
  expect(pick.length, '未找到 huasheng13 源按钮').toBe(1)
  await act(async () => { pick[0].props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  // 勾选态必须可见（aria-pressed + 计数文案）
  const after = tr.root.findAll(n => n.props && n.props['data-kg-search-pick'] === 'huasheng13')
  expect(after[0].props['aria-pressed'], '勾选态未反映到 aria-pressed').toBe(true)
  const pickedLabel = tr.root.findAll(n => n.props && n.props['data-kg-uni-picked'])
  expect(pickedLabel.length, '勾选计数未渲染').toBe(1)
  expect(pickedLabel[0].props['data-kg-uni-picked'], '勾选状态未透出').toBe('some')

  const urls = await runQuery('图形推理')
  const uni = urls.find(x => x.includes('/api/search/unified'))
  expect(!!uni, '勾选后未重新检索').toBe(true)
  expect(uni.includes('providers=' + encodeURIComponent('huasheng13')), 'providers 参数未透传（接线断了）').toBe(true)

  // 取消勾选 → 回到「全部源」语义（参数重新消失）
  const unpick = tr.root.findAll(n => n.props && n.props['data-kg-search-pick'] === 'huasheng13')
  await act(async () => { unpick[0].props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  const urls2 = await runQuery('图形推理')
  const uni2 = urls2.find(x => x.includes('/api/search/unified'))
  expect(/[?&]providers=/.test(uni2 || ''), '取消勾选后 providers 参数未清除').toBe(false)
})

test('UNISEARCH-06: 其它三档行为零回归（切回三库全文仍是单源 /api/search）', async () => {
  const md = tr.root.findAll(n => n.props && n.props['data-kg-search-src'] === 'md')
  await act(async () => { md[0].props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  const urls = await runQuery('图形推理')
  // 三库全文档：必须打 /api/search，且**不得**打 /api/search/unified
  expect(urls.some(x => /\/api\/search\?/.test(x)), '三库全文档未请求 /api/search').toBe(true)
  expect(urls.some(x => x.includes('/api/search/unified')), '三库全文档误入统一检索').toBe(false)
  // 源选择器在该档不渲染（仅 unified 档需要）
  expect(tr.root.findAll(n => n.props && n.props['data-kg-uni-picker'] === '1').length, '非 unified 档仍在渲染源选择器').toBe(0)
})
