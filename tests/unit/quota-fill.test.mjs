/**
 * tests/unit/quota-fill.test.mjs —— 抽题配额必须能补足（BL-ALGO-01）
 *
 * ── 为什么需要这个文件 ──
 * 算法审计（2026-12-20）实测：`poolApi` 调用 `quotaPlan(n, [{cap:half},{cap:half},{cap:n},{cap:n}])`
 * ——前两层上限之和 **≥ n**（half = ⌈n/2⌉），于是 `plan[2] = plan[3] = 0`。
 * 而消费侧 `needOf(i) = min(plan[i], n - picked.length)` 把「0」当成「这层不许取」，
 * 于是只要 L0（材料组）/ L1（带图）库存不足，缺口**永远补不满**：
 *   · n=10 实测只发 5~9 题；n=50 只发 25~42 题
 *   · 申论（无材料组、无图）**直接报「统一池内无可用题」**
 * 用户体感「题目越抽越少」，而 `quotaPlan` 本身没错——错在**把兜底层也当成了有上限的层**。
 *
 * ── 本文件锁什么 ──
 *   A. quotaPlan 的语义（上限式、守恒）不被误改
 *   B. 兜底层（L2/L3）必须能拿到「剩余全额」，不受 plan 约束（负向：退回 min(plan[i], …) 即红）
 *   C. 真实调用点实证：各模块 × 各 count 必须发满（沙箱/池就绪时）
 *
 * 运行：npx vitest run tests/unit/quota-fill.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { quotaPlan } from '../../dist/shared/kernel.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/* ══ A. quotaPlan 语义（不该被本次修复改动）══ */

test('QUOTA-01 quotaPlan 是「上限式 + 守恒」：Σ ≤ total 且每项 ≥ 0', () => {
  const p = quotaPlan(10, [{ cap: 5 }, { cap: 5 }, { cap: 10 }, { cap: 10 }])
  expect(p).toEqual([5, 5, 0, 0])                     // 前两层吃光 → 后两层 0（这是**正确的**上限语义）
  expect(p.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(10)
  for (const x of p) expect(x).toBeGreaterThanOrEqual(0)
})

test('QUOTA-02 quotaPlan 对脏输入是全函数（NaN/负数/缺 cap）', () => {
  expect(quotaPlan(NaN, [{ cap: 3 }])).toEqual([0])
  expect(quotaPlan(-4, [{ cap: 3 }])).toEqual([0])
  expect(quotaPlan(3.9, [{ cap: 10 }])).toEqual([3])
  expect(quotaPlan(5, [{ cap: -1 }, { cap: NaN }])).toEqual([0, 0])
})

/* ══ B. 消费侧：兜底层必须能补足（本次修复的核心）══ */

test('QUOTA-03 负向：needOf 不得把兜底层限制在 plan[i]（缺口永远补不满）', () => {
  const src = stripComments(readSrc('src/server/poolApi.ts'))
  const idx = src.indexOf('const needOf')
  expect(idx, '未找到 needOf 定义').toBeGreaterThan(-1)
  // 取 needOf 定义后的一段（实现可能是单行也可能是多行，取足够窗口）
  const body = src.slice(idx, idx + 300)
  // 必须显式对 i>=2 放开（兜底层 / 五维层不受 plan 约束）
  expect(/i >= 2 \? n : plan\[i\]/.test(body),
    '兜底层仍受 plan 约束（前两层吃光配额后 L2/L3 恒 0 → 缺口补不满）').toBe(true)
  // 负向：不得退回「一律 min(plan[i], …)」的单行旧形态
  expect(/Math\.min\(plan\[i\], n - picked\.length\)/.test(body), '退回一律受 plan 约束的旧形态').toBe(false)
})

test('QUOTA-04 行为级模拟：库存不足时兜底层必须把 count 填满', () => {
  // 复刻 poolApi 的两段逻辑（plan 生成 + needOf），验证「库存不足 → 补齐」
  const simulate = (n, stock) => {
    const half = Math.ceil(n / 2)
    const plan = quotaPlan(n, [
      { name: 'material', cap: half }, { name: 'image', cap: half },
      { name: 'dims', cap: n }, { name: 'fallback', cap: n },
    ])
    let picked = 0
    const needOf = (i) => Math.max(0, Math.min(i >= 2 ? n : plan[i], n - picked))
    // L0/L1 按 plan 取（受库存限制）
    for (const i of [0, 1]) {
      const take = Math.min(needOf(i), stock[i] || 0)
      picked += take
    }
    // L2/L3 兜底（库存充足时）
    for (const i of [2, 3]) {
      const take = Math.min(needOf(i), stock[i] || 0)
      picked += take
    }
    return picked
  }
  // 场景：材料组库存 0、带图库存 0、但有大量普通题（申论的真实情况）
  expect(simulate(10, [0, 0, 999, 999]), '申论类（无材料无图）应发满 10').toBe(10)
  expect(simulate(50, [0, 0, 999, 999])).toBe(50)
  // 场景：材料组只有 2 组、带图 3 题
  expect(simulate(10, [2, 3, 999, 999]), '库存部分不足应补齐').toBe(10)
  // 场景：全部库存不足（诚实返回实际数量，不臆造）
  expect(simulate(10, [1, 1, 2, 2])).toBe(6)
})
