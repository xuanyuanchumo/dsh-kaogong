/**
 * tests/unit/wrongbook-trim.test.mjs —— 错题本容量淘汰语义守卫（BL-DATA-05 / DATA-05b）
 *
 * ── 为什么需要这个文件 ──
 * 错题本上限 300，三条写入口（答错入本 / 主动标记 / 纸质补录）收敛到内核
 * `kgTrimWrongBook` 单一事实源——机制对。但**首版判据写反了**：
 *
 *   首版：`sort((a,b) => a.m - b.m || a.t - b.t)` + `slice(len - cap)`（取尾段）
 *   升序时「未掌握(0)」在前、「已掌握(1)」在后 → 取尾段 = **优先保留已掌握**
 *   与注释承诺的「已掌握优先淘汰」完全相反。
 *
 * 实测（cap=5，3 已掌握最旧 + 4 未掌握较新）：
 *   首版保留 3 条已掌握、淘汰两条**未掌握**的 → 错题本满 300 后
 *   **已毕业的题永久占坑，真正要回炉的未掌握题被挤出去**。
 * 这比收敛前更糟（收敛前 `findIndex(w => w.mastered)` 至少方向是对的）。
 *
 * ── 本文件锁什么 ──
 *   A. 已掌握优先淘汰（方向）
 *   B. 同档内最旧先淘汰（LRU 语义）
 *   C. 确定性（同输入两次深相等）
 *   D. 边界（未超限零拷贝、cap 夹取、脏数据不崩）
 *   E. 三条写入口确实都调它（防某条路径又裸 push）
 *
 * 运行：npx vitest run tests/unit/wrongbook-trim.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kgTrimWrongBook } from '../../dist/shared/kernel.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

const mk = (sig, mastered, lastAt) => ({ sig, mastered, lastAt })

/* ══ A. 方向：已掌握优先淘汰 ══ */

test('TRIM-01 已掌握优先淘汰（未掌握必须全部保留）', () => {
  const list = [
    mk('M-old', true, 100), mk('M-mid', true, 200), mk('M-new', true, 300),
    mk('U-oldest', false, 400), mk('U-2', false, 500), mk('U-3', false, 600), mk('U-newest', false, 700),
  ]
  const kept = kgTrimWrongBook(list, 5).map(x => x.sig)
  // 4 条未掌握全部保留（它们才是要回炉的），剩 1 位给已掌握里最新的
  for (const u of ['U-oldest', 'U-2', 'U-3', 'U-newest']) {
    expect(kept, '未掌握错题被淘汰了: ' + u).toContain(u)
  }
  // 淘汰的必须是已掌握里最旧的
  expect(kept, '最旧的已掌握题未被淘汰').not.toContain('M-old')
  expect(kept, '次旧的已掌握题未被淘汰').not.toContain('M-mid')
  expect(kept, '最新的已掌握题应被保留').toContain('M-new')
})

test('TRIM-02 已掌握数量少于可用位时，全部未掌握 + 全部已掌握都保留', () => {
  const list = [mk('M1', true, 10), mk('U1', false, 20), mk('U2', false, 30)]
  const kept = kgTrimWrongBook(list, 5).map(x => x.sig)
  expect(kept.length).toBe(3)   // 未超限 → 原样
})

test('TRIM-03 全是已掌握时，淘汰最旧的', () => {
  const list = [mk('a', true, 100), mk('b', true, 200), mk('c', true, 300), mk('d', true, 400)]
  const kept = kgTrimWrongBook(list, 2).map(x => x.sig)
  expect(kept.sort()).toEqual(['c', 'd'])
})

/* ══ B. 同档内最旧先淘汰 ══ */

test('TRIM-04 同档内按 lastAt 最旧先淘汰（LRU 语义）', () => {
  const list = [mk('oldest', false, 1), mk('mid', false, 2), mk('newest', false, 3)]
  const kept = kgTrimWrongBook(list, 2).map(x => x.sig)
  expect(kept, '最旧的应被淘汰').not.toContain('oldest')
  expect(kept.sort()).toEqual(['mid', 'newest'])
})

/* ══ C. 确定性 ══ */

test('TRIM-05 确定性：同输入两次深相等（不依赖随机/时钟）', () => {
  const list = Array.from({ length: 50 }, (_, i) => mk('s' + i, i % 3 === 0, 1000 + i))
  const a = kgTrimWrongBook(list, 20).map(x => x.sig)
  const b = kgTrimWrongBook(list, 20).map(x => x.sig)
  expect(a).toEqual(b)
  expect(a.length).toBe(20)
})

test('TRIM-06 lastAt 相同/缺失时按数组序 tiebreak（仍然确定）', () => {
  const list = [mk('a', false, 0), mk('b', false, 0), mk('c', false, 0)]
  expect(kgTrimWrongBook(list, 2).map(x => x.sig)).toEqual(['a', 'b'])
  expect(kgTrimWrongBook(list, 1).map(x => x.sig)).toEqual(['a'])
})

/* ══ D. 边界 ══ */

test('TRIM-07 未超限时零拷贝（返回原数组引用，避免无谓分配）', () => {
  const list = [mk('a', false, 1)]
  expect(kgTrimWrongBook(list, 300)).toBe(list)
})

test('TRIM-08 脏输入不崩（null / 非数组 / 非法 cap / 脏条目）', () => {
  expect(kgTrimWrongBook(null, 10)).toEqual([])
  expect(kgTrimWrongBook(undefined, 10)).toEqual([])
  expect(kgTrimWrongBook('x', 10)).toEqual([])
  expect(() => kgTrimWrongBook([null, undefined, {}, mk('a', false, 1)], 2)).not.toThrow()
  /**
   * ── cycle-75 BL-KERNEL-02 修正本断言 ──
   *   原断言：「cap 非法（NaN）应夹取为 1」。
   *   这个期望本身是危险的：`kgNum(NaN)=0` → 若实现照直用，**整个错题本会被清空**；
   *   若夹到 1，用户 300 条错题被删到只剩 1 条——两种都不可接受。
   *   脏配置（JSON 里 300 被写成 "abc"）不该让用户丢数据。
   *   新语义三档（见 kernel 注释）：
   *     · 非法/未提供 → **回退默认上限 300**（安全默认，不丢数据）
   *     · 显式 0/负数 → 清空（与同项目 `ringTrim(x,0)` 口径一致）
   *     · 正数 → 取整
   */
  const dirty = Array.from({ length: 40 }, (_, i) => mk('d' + i, false, i))
  expect(kgTrimWrongBook(dirty, NaN).length, 'NaN cap 应回退默认 300（不清空、不夹到 1）').toBe(40)
  expect(kgTrimWrongBook(dirty, undefined).length, 'undefined cap 应回退默认 300').toBe(40)
  expect(kgTrimWrongBook(dirty, 'abc').length, '非数 cap 应回退默认 300').toBe(40)
  // null / false / 空串 / 布尔 / 容器不是显式容量：Number() 隐式转成 0 会清空数据。
  for (const cap of [null, false, true, '', '   ', [], {}, Infinity, -Infinity, Symbol('cap'), 10n]) {
    expect(kgTrimWrongBook(dirty, cap).length, String(cap) + ' 应回退安全默认').toBe(40)
  }
  expect(kgTrimWrongBook(dirty, ' 5 ').length, '数字串是显式容量，可去除首尾空白').toBe(5)
  expect(kgTrimWrongBook(dirty, '0'), '数字串 0 显式清空').toEqual([])
  // 显式非正 → 清空（与 ringTrim 对齐，两处环形工具口径必须相同）
  expect(kgTrimWrongBook(dirty, 0), 'cap=0 应清空（与 ringTrim 对齐）').toEqual([])
  expect(kgTrimWrongBook(dirty, -5), 'cap<0 应清空').toEqual([])
})

test('TRIM-09 结果长度恒等于 min(len, cap) 且元素不重复', () => {
  for (const cap of [1, 5, 10, 300]) {
    const list = Array.from({ length: 40 }, (_, i) => mk('s' + i, i % 2 === 0, i))
    const out = kgTrimWrongBook(list, cap)
    expect(out.length).toBe(Math.min(40, cap))
    expect(new Set(out.map(x => x.sig)).size, '出现重复元素').toBe(out.length)
  }
})

/* ══ E. 三条写入口统一调用 ══ */

test('TRIM-10 三条写入口都调 kgTrimWrongBook（防某条路径又裸 push）', () => {
  const srs = stripComments(readSrc('src/server/srs.ts'))
  const hist = stripComments(readSrc('src/server/historyApi.ts'))
  expect(/kgTrimWrongBook\(progress\.wrongBook/.test(srs), 'srs.ts 未调用容量裁剪').toBe(true)
  expect(/kgTrimWrongBook\(p\.wrongBook/.test(hist), 'historyApi.ts 补录路径未调用容量裁剪').toBe(true)
  // 负向：补录路径不得再出现「push 后无裁剪」的旧形态
  const pushIdx = hist.indexOf('p.wrongBook.push(')
  expect(pushIdx).toBeGreaterThan(-1)
  const after = hist.slice(pushIdx, pushIdx + 2600)
  expect(/kgTrimWrongBook/.test(after), 'push 之后没有容量裁剪（可被批量补录绕过上限）').toBe(true)
})
