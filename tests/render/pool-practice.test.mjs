/**
 * pool-practice.test.mjs — 分层抽题就地练习旅程（v1.38，对齐 C30 RENDER-PP-30 行为回归）
 *
 * 真实 client.js + React：统一题库 → 🎲 分层抽题 → 选选项 → 提交判分 → 揭示对错/正确答案。
 * 必须测「行为」而非只测渲染形态（C30 教训：换容器时交互语义静默丢失）。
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
const wait = async (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const click = async (b, w = 120) => { await act(async () => { b.props.onClick && b.props.onClick() }); await wait(w) }
const snap = () => JSON.stringify(tr.toJSON())
/** 取节点及子树全部文本（OptionRow 的文本嵌在子节点里） */
const deepTxt = (n) => {
  if (n == null) return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(deepTxt).join('')
  if (typeof n === 'object') return deepTxt(n.children) + deepTxt(n.props && n.props.children)
  return ''
}

beforeAll(async () => {
  mp = await mountPanel()
  tr = mp.tr
  await wait(80)
  const pool = btns().find(b => txt(b.props.children).includes('统一题库')) || btns().find(b => txt(b.props.children).includes('题库'))
  if (pool) await click(pool, 250)
}, 60_000)

afterAll(() => { if (tr) { try { tr.unmount() } catch {} } })

test('PP38-01 点🎲分层抽题 → 抽题结果融为单一练习卡（题干不重复）', async () => {
  const sample = btns().find(b => txt(b.props.children).includes('分层抽题'))
  expect(!!sample, '分层抽题按钮不存在').toBe(true)
  await click(sample, 300)
  const t = snap()
  expect(t.includes('🎲 分层抽题'), '抽题结果卡片未渲染').toBe(true)
  expect(t.includes('答题卡'), '练习卡未渲染（答题卡导航即抽题列表）').toBe(true)
  expect(t.includes('抽到的统一池题目'), '抽到的题未渲染').toBe(true)
  // 融合判据：题干在同一张卡里只出现一次（旧实现「列表 + 练习区」出现两遍）
  const stem = '抽到的统一池题目'
  expect(t.split(stem).length - 1, '题干出现多次——列表与练习区未融合').toBe(1)
  // 单题详情入口已移到卡头（原列表点题干入口的等价替代）
  expect(btns().some(b => txt(b.props.children).includes('单题详情')), '卡头缺单题详情入口').toBe(true)
  // 策略/候选元信息保留在卡内
  expect(t.includes('候选'), '抽题元信息丢失').toBe(true)
})

test('PP38-02 选选项 → 提交判分 → 揭示对错与正确答案（真实交互）', async () => {
  // 选项在 QwPaperMode 的 OptionRow 里，找到「选项甲」对应可点节点
  const all = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (n.props && typeof n.props.onClick === 'function') all.push(n)
    if (n.children) for (const c of n.children) walk(c)
  }
  walk(tr.root)
  const opt = all.find(n => deepTxt(n.children).includes('选项甲') || deepTxt(n.children).includes('选项乙'))
  expect(!!opt, '可点选项不存在').toBe(true)
  await click(opt, 80)

  const submit = btns().find(b => txt(b.props.children).includes('提交判分'))
  expect(!!submit, '提交判分按钮未出现（选选项后应可见）').toBe(true)
  await click(submit, 250)

  const t = snap()
  expect(t.includes('回答正确') || t.includes('回答错误'), '未揭示判分结论').toBe(true)
  expect(t.includes('正确答案'), '未显示正确答案').toBe(true)
  const statNode = tr.root.findAllByType('span').find(n => deepTxt(n.children).includes('已答'))
  expect(statNode && deepTxt(statNode.children).includes('已答 1'), '统计未更新').toBe(true)
  expect(btns().some(b => txt(b.props.children).includes('下一题')), '判分后无推进按钮').toBe(true)
})

test('PP38-03 重练本轮重置判分态', async () => {
  const reset = btns().find(b => txt(b.props.children).includes('重练本轮'))
  expect(!!reset, '重练按钮不存在').toBe(true)
  await click(reset, 120)
  const t = snap()
  expect(t.includes('已答 0'), '重练未清零统计').toBe(true)
})
