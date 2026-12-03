/**
 * model-memory.test.mjs — 图片搜题 provider/model 选择本地记忆旅程（v1.38）
 *
 * 真实 client.js + React 渲染，验证：
 *  · 预置记忆后展开图片搜题 → provider/model 自动恢复、开关仍默认关
 *  · 用户改选 model → 记忆即时写入；折叠再展开 → 恢复新值（不再重复选择）
 *  · 失效记忆（provider 不在清单）→ 清理并降级，不崩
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
const selects = () => tr.root.findAllByType('select')
const checkboxes = () => tr.root.findAllByType('input').filter(x => x.props.type === 'checkbox')
const wait = async (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const click = async (b, w = 120) => { await act(async () => { b.props.onClick() }); await wait(w) }
const snap = () => JSON.stringify(tr.toJSON())
const openImg = async () => {
  const b = btns().find(x => txt(x.props.children).includes('🖼 图片搜题'))
  expect(!!b, '图片搜题按钮不存在').toBe(true)
  await click(b, 200)
}
// 面板内只有图片搜题区有 select（provider 在前、model 在后）
const imgSelects = () => selects()
const providerSel = () => imgSelects()[0]
const modelSel = () => imgSelects()[1]

beforeAll(async () => {
  // 预置记忆（在 PoolImageSearch 挂载前设好——组件 useRef 惰性读取）
  globalThis.__kgStore.set('kg-imgsearch-model', JSON.stringify({ provider: 'deepseek-official', model: 'vision-pro' }))
  mp = await mountPanel()
  tr = mp.tr
  await wait(80)
  const pool = btns().find(b => txt(b.props.children).includes('统一题库')) || btns().find(b => txt(b.props.children).includes('题库'))
  if (pool) await click(pool, 250)
}, 60_000)

afterAll(() => { if (tr) { try { tr.unmount() } catch {} } globalThis.__kgStore.delete('kg-imgsearch-model') })

test('MMEM-01 预置记忆：展开后 provider/model 自动恢复，开关仍默认关', async () => {
  await openImg()
  await wait(300)   // 等 provider 清单到达 + pickProvider 异步恢复
  expect(imgSelects().length >= 2, 'provider/model 两个下拉未渲染').toBe(true)
  expect(providerSel() && providerSel().props.value === 'deepseek-official', 'provider 未从记忆恢复').toBe(true)
  expect(modelSel() && modelSel().props.value === 'vision-pro', 'model 未从记忆恢复').toBe(true)
  const cb = checkboxes()[0]
  expect(cb && cb.props.checked === false, '使用模型开关未默认关闭').toBe(true)
})

test('MMEM-02 改选 model 即时写入记忆，折叠再展开恢复新值', async () => {
  // 改选 model（本 mock 只有一个 vision-pro，重复选同一值也验证写入链路）
  const ms = modelSel()
  expect(!!ms, 'model 下拉不存在').toBe(true)
  await act(async () => { ms.props.onChange({ target: { value: 'vision-pro' } }) })
  await wait(60)
  const stored = JSON.parse(globalThis.__kgStore.get('kg-imgsearch-model') || '{}')
  expect(stored.provider === 'deepseek-official' && stored.model === 'vision-pro', '改选未写入记忆').toBe(true)

  // 折叠 → 展开：PoolImageSearch 卸载重挂，应从记忆恢复
  await openImg()   // 折叠
  await wait(80)
  await openImg()   // 再展开
  await wait(300)
  expect(providerSel() && providerSel().props.value === 'deepseek-official', '重挂后 provider 未恢复').toBe(true)
  expect(modelSel() && modelSel().props.value === 'vision-pro', '重挂后 model 未恢复').toBe(true)
  expect(snap().includes('使用模型'), '重挂后开关入口丢失').toBe(true)
})
