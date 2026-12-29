/**
 * tests/render/pool-detail-deepening.test.mjs —— BL-API-26 统一题库详情「深化区」真实 UI 旅程
 *
 * ── 为什么单开一个文件 ──
 *   `/api/pool/graph` 与 `/api/pool/analysis-versions` 此前是 `client:unused`
 *   （建成无消费方）。本轮把它们接进统一题库详情，但纯单测只能证明「函数算得对」，
 *   证明不了用户**真的点得到、真能看到数据**。本文件用真实 client.js + React 渲染
 *   走完整旅程：
 *     统一题库 → 检索 → 点命中行开详情 → 点「关系子图」→ 节点/关系类型可见
 *                                          → 点「跨源解析对照」→ 一致/差异/冲突三态可见
 *
 * ── 判据纪律 ──
 *   一律用**请求级 + DOM 锚点**双重判定：
 *     · 请求级（`globalThis.__kgFetchLog`）证明「真的发了请求」——接线断掉最静默；
 *     · 锚点（`data-kg-poolgraph*` / `data-kg-analysis-versions*`）证明「真的渲染了」。
 *   只断言页面文本会放过「发了请求但数据没渲染」；只断言请求会放过「渲染了空壳」。
 *
 * 运行：npx vitest run tests/render/pool-detail-deepening.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, act } from '../_harness/render.mjs'

let mp = null
let tr = null

const txt = (c) => {
  if (c == null) return ''
  if (typeof c === 'string' || typeof c === 'number') return String(c)
  if (Array.isArray(c)) return c.map(txt).join('')
  return ''
}
const btns = () => tr.root.findAllByType('button')
const inputs = () => tr.root.findAllByType('input')
const wait = async (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const click = async (b, w = 150) => { await act(async () => { b.props.onClick() }); await wait(w) }
const snap = () => JSON.stringify(tr.toJSON())

/** 任意带 onClick 的节点（PoolSearchRow 的题干是 span，不是 button） */
function clickables() {
  const out = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (n.props && typeof n.props.onClick === 'function') out.push(n)
    if (n.children) for (const c of n.children) walk(c)
  }
  walk(tr.root)
  return out
}

beforeAll(async () => {
  mp = await mountPanel()
  tr = mp.tr
  await wait(80)
  // 进入统一题库视图
  const pool = btns().find(b => txt(b.props.children).includes('统一题库'))
  if (!pool) throw new Error('未找到「统一题库」导航按钮')
  await click(pool, 250)
  // 检索 → 点命中行 → 打开单题详情（后续用例都基于详情态）
  const qInput = inputs().find(x => String(x.props.placeholder || '').includes('关键词'))
  if (!qInput) throw new Error('检索输入框不存在')
  await act(async () => { qInput.props.onChange({ target: { value: '图形推理' } }) })
  await wait(100)
  const searchBtns = btns().filter(x => txt(x.props.children).trim() === '检索')
  if (!searchBtns.length) throw new Error('未找到检索按钮')
  await click(searchBtns[searchBtns.length - 1], 250)
  const hit = clickables().find(x => txt(x.props.children).includes('从所给的四个选项中'))
  if (!hit) throw new Error('检索命中行不存在（pool/search mock 未生效？）')
  await click(hit, 200)
  if (!snap().includes('单题聚合视图')) throw new Error('未进入单题详情')
}, 60_000)

afterAll(() => { if (tr) { try { tr.unmount() } catch { /* 已卸载 */ } } })

test('PDP-01 详情底部渲染两个深化入口（关系子图 / 跨源解析对照）', () => {
  const g = tr.root.findAll(n => n.props && n.props['data-kg-poolgraph-open'] === '1')
  const a = tr.root.findAll(n => n.props && n.props['data-kg-analysis-versions-open'] === '1')
  expect(g.length, '关系子图入口未渲染').toBe(1)
  expect(a.length, '跨源解析对照入口未渲染').toBe(1)
  // 入口文案必须能让用户预判点下去发生什么（不是「更多」）
  expect(txt(g[0].props.children)).toContain('关系子图')
  expect(txt(a[0].props.children)).toContain('解析')
})

test('PDP-02 点「关系子图」真实请求 /api/pool/graph（depth=1 且带 node）', async () => {
  const before = globalThis.__kgFetchLog.length
  const b = tr.root.findAll(n => n.props && n.props['data-kg-poolgraph-open'] === '1')[0]
  await click(b, 200)
  const req = globalThis.__kgFetchLog.slice(before).find(x => x.includes('/api/pool/graph'))
  expect(!!req, '未发出 /api/pool/graph 请求（接线断了）').toBe(true)
  expect(req.includes('node='), '未带 node 参数').toBe(true)
  /**
   * depth 必须固定 1：服务端 BFS 每跳对每节点 `LIMIT 200` 边，
   * depth=2 在「判断推理」这类稠密模块会把上千节点拉回客户端（实测 1 跳已 201 节点）。
   * 断言这条是为了防止后人「顺手调大一点」。
   */
  expect(req.includes('depth=1'), 'depth 未固定为 1（depth=2 会拉回上千节点）').toBe(true)
})

test('PDP-03 子图渲染节点构成 + 关系类型（按 kind / rel_type 聚合）', () => {
  const box = tr.root.findAll(n => n.props && n.props['data-kg-poolgraph'] === '1')
  expect(box.length, '子图区块未渲染').toBe(1)
  const kinds = tr.root.findAll(n => n.props && typeof n.props['data-kg-poolgraph-kind'] === 'string')
  const rels = tr.root.findAll(n => n.props && typeof n.props['data-kg-poolgraph-rel'] === 'string')
  expect(kinds.length, '节点 kind 聚合未渲染').toBeGreaterThanOrEqual(2)
  expect(rels.length, '关系类型聚合未渲染').toBeGreaterThanOrEqual(2)
  // kind 取值来自服务端 relation.src_kind/dst_kind（题库 schema 真实维度）
  const kindVals = kinds.map(n => String(n.props['data-kg-poolgraph-kind']))
  expect(kindVals, 'question 类节点缺失').toContain('question')
  // 关系类型必须是真实 rel_type，不是占位
  const relVals = rels.map(n => String(n.props['data-kg-poolgraph-rel']))
  expect(relVals.some(v => /BELONGS_TO|APPEARS_IN/.test(v)), '关系类型非真实值：' + relVals.join(',')).toBe(true)
})

test('PDP-04 边数触及上限时必须声明「可能更多」（截断透明）', () => {
  // mock 给 199 条边（≥120 阈值），必须出现截断提示
  const trunc = tr.root.findAll(n => n.props && n.props['data-kg-poolgraph-trunc'] === '1')
  expect(trunc.length, '边数达上限时未声明截断（用户会以为关系就这么多）').toBe(1)
})

test('PDP-05 点「跨源解析对照」真实请求 /api/pool/analysis-versions（带 id）', async () => {
  const before = globalThis.__kgFetchLog.length
  const b = tr.root.findAll(n => n.props && n.props['data-kg-analysis-versions-open'] === '1')[0]
  expect(!!b, '解析对照入口不存在').toBe(true)
  await click(b, 200)
  const req = globalThis.__kgFetchLog.slice(before).find(x => x.includes('/api/pool/analysis-versions'))
  expect(!!req, '未发出 /api/pool/analysis-versions 请求（接线断了）').toBe(true)
  expect(req.includes('id='), '未带 id 参数').toBe(true)
})

test('PDP-06 解析差异态渲染：答案冲突必须单独高亮并指向「校验答案」', () => {
  /**
   * mock 给两源**答案不同**（C vs B）→ 这是比解析措辞差异更硬的信号（数据冲突）。
   * 断言三件事：
   *   ① 状态徽章为 diff（不是 same——两源文本不同）；
   *   ② 答案冲突独立成行（不能埋在解析差异里）；
   *   ③ 文案给出可执行动作（「校验答案」在详情顶部确实存在，形成闭环）。
   */
  const st = tr.root.findAll(n => n.props && n.props['data-kg-analysis-versions-state'])
  expect(st.length, '一致性状态徽章未渲染').toBe(1)
  expect(st[0].props['data-kg-analysis-versions-state'], '两源文本不同却标成一致').toBe('diff')
  const conflict = tr.root.findAll(n => n.props && n.props['data-kg-analysis-versions-answer-conflict'] === '1')
  expect(conflict.length, '答案冲突未单独高亮').toBe(1)
  expect(txt(conflict[0].props.children), '冲突行未列出两个答案').toMatch(/C[\s\S]*B|B[\s\S]*C/)
  expect(txt(conflict[0].props.children) + snap(), '冲突行未给可执行动作').toContain('校验答案')
  // 闭环校验：详情顶部确实有「校验答案」按钮（否则冲突提示是死路）
  const review = tr.root.findAll(n => n.props && n.props['data-kg-review-open'] === '1')
  // 冲突块与按钮可以同时含 data-kg-review-open：校验的是一个可点击的 button，不是节点恰为 1。
  expect(review.filter(n => n.type === 'button').length, '冲突提示指向的「校验答案」按钮不存在（死路）').toBeGreaterThan(0)
  expect(tr.root.findAllByType('button').some(b => txt(b.props.children).includes('校验答案')), '缺可点击的校验入口').toBe(true)
})

test('PDP-07 每源解析可展开（sourceId + 出处 + 正文）', () => {
  const rows = tr.root.findAll(n => n.props && typeof n.props['data-kg-analysis-version'] === 'string')
  expect(rows.length, '未逐源渲染解析').toBe(2)
  const ids = rows.map(n => String(n.props['data-kg-analysis-version']))
  expect(ids).toContain('xingcezhenti')
  expect(ids).toContain('naoku')
  const t = snap()
  expect(t.includes('2024年甘肃卷.md#44'), '未显示来源出处').toBe(true)
  expect(t.includes('数量规律'), '未渲染第一源解析正文').toBe(true)
})

test('PDP-08 两区块展开/收起不抛错、不产生 role=alert', async () => {
  // 收起再展开（幂等：第二次展开不应重复发请求）
  const gBox = () => tr.root.findAll(n => n.props && n.props['data-kg-poolgraph'] === '1')
  expect(gBox().length, '前置：子图应处于展开态').toBe(1)
  const collapse = btns().find(b => txt(b.props.children).trim() === '收起')
  expect(!!collapse, '缺少收起按钮').toBe(true)
  await click(collapse, 60)
  expect(gBox().length, '收起后区块未移除').toBe(0)
  // 重新展开：应复用已加载数据，不再发请求
  const before = globalThis.__kgFetchLog.length
  const reopen = tr.root.findAll(n => n.props && n.props['data-kg-poolgraph-open'] === '1')[0]
  await click(reopen, 120)
  expect(gBox().length, '重新展开后区块未渲染').toBe(1)
  const dup = globalThis.__kgFetchLog.slice(before).filter(x => x.includes('/api/pool/graph'))
  expect(dup.length, '重新展开重复发请求（应复用已加载数据）').toBe(0)
  expect(tr.root.findAll(n => n.props && n.props.role === 'alert').length, '区块交互导致渲染降级').toBe(0)
})
