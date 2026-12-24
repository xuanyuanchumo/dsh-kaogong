/**
 * tests/render/tuxing-paging-journey.test.mjs —— BL-API-26 图推分页真实 UI 旅程
 *
 * ── 缺陷（用户可感知）──
 *   收敛前图推恒 `limit=20` 且**无分页**：界面写「3 / 354」，翻到第 20 题后
 *   按钮变「再来一组」→ `load(cat)` 重新拉**同样那 20 条**（同 cat、同 offset=0、
 *   服务端顺序稳定）→ **第 21 题永远摸不到**。
 *   题量大的规律类（图形推理/数量规律，动辄上百题）实际只能练前 20 道，
 *   而界面上的 /354 让人以为全都能练。
 *
 * ── 为什么必须真渲染测（纯单测测不到）──
 *   纯函数能保证「offset 传出去对」，但保证不了：
 *     ① 末题时按钮真的换成「加载更多」（而不是仍显示「再来一组」）；
 *     ② 点下去真的发了 `offset=20` 的请求（参数接线断掉最静默）；
 *     ③ 追加后**列表真的变长**且当前题号不跳（用户不能刚看到第 20 题就被打回第 1 题）；
 *     ④ 取尽后按钮真的变成「重新开始」且不再发请求。
 *   这四件事只有请求级 + DOM 级断言能抓。
 *
 * 运行：npx vitest run tests/render/tuxing-paging-journey.test.mjs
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

/** 文本工具：toJSON 节点的 children 字段才是真实子树（props.children 是元素输入） */
function textOf(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return textOf(node.children)
}

/** 进入图推视图并选一个规律类（走真实点击） */
async function enterTuxing() {
  /**
   * 导航纪律（教训④）：图推**没有一级导航**（cycle-13 收敛进专题枢纽），
   * 必须走「点专题 → 点 data-kg-hub-tab=tuxing 分区」两步。
   * 用 harness 的 `enterHubTab`（与 memory-repos.test.mjs 同款），
   * 而不是自己再写一遍枢纽钻取——否则导航再变时这里会单独腐坏。
   */
  await mp.enterHubTab('tuxing')
  await act(async () => { await new Promise(r => setTimeout(r, 100)) })
  /**
   * 分类页：点规律类型卡。
   * ⚠️ 定位纪律——必须选**带 onClick 且文本最短**的那个 div：
   * 页面上有多层 div 都含「数量规律 · 40 题」（外层容器文本是本卡超集），
   * 取 `find` 第一个会命中容器（无 onClick → 直接 TypeError）。
   * 正解：先过滤出**真的有 onClick** 的，再取文本最短的（= 最内层卡片本体）。
   */
  const cards = tr.root.findAllByType('div').filter(n => {
    const t = textOf(n)
    return typeof n.props.onClick === 'function' && /数量规律/.test(t) && /题/.test(t)
  })
  if (!cards.length) throw new Error('未找到可点击的规律类型卡')
  const catCard = cards.sort((a, b) => textOf(a).length - textOf(b).length)[0]
  await act(async () => { catCard.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 120)) })
}

/** 答当前题（选 A → 提交并看思路 → 揭示），返回是否成功 */
async function answerCurrent() {
  const optA = tr.root.findAllByType('div').filter(n => textOf(n).trim() === 'A')
  if (!optA.length) return false
  await act(async () => { optA[optA.length - 1].props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  const submit = tr.root.findAllByType('button').find(b => String(b.props.children).includes('提交并看思路'))
  if (!submit) return false
  await act(async () => { submit.props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  return true
}

test('TUX-PAGE-01: 首屏位置指示同时说明「本组位置」与「已加载/总量」（不得只写 /354）', async () => {
  await enterTuxing()
  const pos = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-pos'] === '1')
  expect(pos.length, '位置指示未渲染').toBe(1)
  const t = textOf(pos[0])
  expect(t, '未显示本组位置分母（已加载数）').toContain('/ 20')
  expect(t, '未说明已加载量与总量（用户以为 /354 全能翻）').toContain('已加载 20 · 共 25')
  expect(t.includes('/ 25'), '把总量当成了可翻范围（缺陷原形态）').toBe(false)
})

test('TUX-PAGE-02: 翻到本页末题后按钮变「加载更多」并如实给出剩余数', async () => {
  // 逐题推进到第 20 题（每步：答题 → 下一题）
  for (let i = 0; i < 19; i++) {
    const ok = await answerCurrent()
    if (!ok) throw new Error('第 ' + (i + 2) + ' 题无法作答')
    const next = tr.root.findAllByType('button').find(b => String(b.props.children).includes('下一题'))
    if (!next) throw new Error('第 ' + (i + 2) + ' 题缺「下一题」按钮')
    await act(async () => { next.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 15)) })
  }
  const okLast = await answerCurrent()
  expect(okLast, '末题无法作答').toBe(true)
  const more = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-more'] === '1')
  expect(more.length, '末题未出现「加载更多」按钮（缺陷：仍会显示「再来一组」并重拉同一页）').toBe(1)
  expect(textOf(more[0]), '未如实给出剩余题数').toContain('还剩 5 题')
  // 反向：不得出现旧的「再来一组」（那正是重拉同一页的形态）
  const restart = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-restart'] === '1')
  expect(restart.length, '还有剩余却显示「重新开始」').toBe(0)
})

test('TUX-PAGE-03: 点「加载更多」真实发出 offset=20 请求（参数接线不得断）', async () => {
  const more = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-more'] === '1')
  const before = globalThis.__kgFetchLog.length
  await act(async () => { more[0].props.onClick() })
  await act(async () => { await new Promise(r => setTimeout(r, 140)) })
  const req = globalThis.__kgFetchLog.slice(before).find(x => x.includes('/api/tuxing/list'))
  expect(!!req, '未发出图推列表请求').toBe(true)
  expect(req.includes('offset=20'), '未按已加载数发 offset（分页接线断了）').toBe(true)
  expect(req.includes('limit=20'), '页量与常量不同源').toBe(true)
})

test('TUX-PAGE-04: 追加后自动前进到新题（不得卡在已答完的末题），列表变长', async () => {
  const pos = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-pos'] === '1')
  const t = textOf(pos[0])
  /**
   * ── 本轮实测抓到的死路（首版实现的缺陷）──
   *   「加载更多」只追加数据、不动 idx：用户停在第 20 题（页面已「已重做」态），
   *   按钮消失、题号不动、下一题入口不存在 → **卡死无路**。
   *   因此本断言必须同时锁两件事：
   *     ① 位置指示的分母更新为 25（数据真的追加了）；
   *     ② 当前题号**前进到 21**（用户被带到新题，而不是留在原地找按钮）。
   *   只断言 ① 会放过死路（首版就是这样假绿的）。
   */
  expect(t, '追加后本组位置分母未更新').toContain('/ 25')
  expect(t.trim().startsWith('21 /'), '追加后未自动前进到新题（用户卡死在第 20 题）').toBe(true)
  expect(t.includes('已加载'), '已取尽却仍显示「已加载 … 共 …」').toBe(false)
})

test('TUX-PAGE-05: 取尽后按钮变「重新开始」且不再发列表请求', async () => {
  /**
   * 推进到**真正的末态**：追加后共 25 题，当前在第 20 题 → 还要答 5 次。
   * 首版只推进一步就断言「重新开始」出现，属于「没走到那个状态就测那个状态」的假红
   * （与 BL-API-26 想修的「没翻到第 21 题就以为练完了」恰好同族——好在这次是测试自己踩到）。
   * 用 while 循环推进到按钮出现为止（上限 40 步防死循环）。
   */
  let steps = 0
  while (steps++ < 40) {
    if (tr.root.findAll(n => n.props && n.props['data-kg-tuxing-restart'] === '1').length) break
    const ok = await answerCurrent()
    if (!ok) break
    const next = tr.root.findAllByType('button').find(b => String(b.props.children).includes('下一题'))
    if (!next) break
    await act(async () => { next.props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 15)) })
  }
  const restart = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-restart'] === '1')
  expect(restart.length, '取尽 25 题后未出现「重新开始」').toBe(1)
  expect(tr.root.findAll(n => n.props && n.props['data-kg-tuxing-more'] === '1').length, '取尽后仍显示「加载更多」').toBe(0)
  // 取尽后点「加载更多」（若存在残留）也不得再发无意义请求
  const more = tr.root.findAll(n => n.props && n.props['data-kg-tuxing-more'] === '1')
  if (more.length) {
    const before = globalThis.__kgFetchLog.length
    await act(async () => { more[0].props.onClick() })
    await act(async () => { await new Promise(r => setTimeout(r, 80)) })
    const extra = globalThis.__kgFetchLog.slice(before).filter(x => x.includes('/api/tuxing/list'))
    expect(extra.length, '取尽后仍发无意义请求').toBe(0)
  }
})
