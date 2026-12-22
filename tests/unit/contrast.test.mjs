/**
 * tests/unit/contrast.test.mjs —— 文本对比度守卫（BL-A11Y-01）
 *
 * ── 为什么需要这个文件 ──
 * UI 可访问性审计实测出三类硬编码色值绕过主题映射，用户在暗色/亮色下看不清字：
 *
 *   · `#cbd5e1` 当正文色用在**亮底**：1.48:1（AA 要 4.5）——几乎不可读，13 处；
 *   · `#4338ca` 品牌色用在**暗底**：1.99:1——深紫字压暗面，15 处；
 *   · `#64748b` 次要色用在**暗底**：3.30:1——35 处。
 *
 * 根因不是「颜色选错了」，而是**硬编码色值绕过了主题层**：
 * `client.tsx` 的主题适配器已经把 `--text-*` 校准到双向达标，
 * 但内联硬编码的字面量不走那条通路，于是同一个「次要文字」在亮色下合格、暗色下不合格。
 *
 * 修法：把这三类文本色改用主题变量（`--text-secondary` / `--text-faint` / 新增 `--text-brand`）。
 *
 * ── 本文件锁什么 ──
 *   A. 六个主题变量在各自底色上必须 ≥ 4.5:1（WCAG AA 正文）
 *   B. 客户端源码不得再把这三类色值用作 `color`（可作 background/border）
 *   C. 负向：守卫的对比度计算本身要对已知不合格色报红（自证有效）
 *
 * 运行：npx vitest run tests/unit/contrast.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/* ── WCAG 2.x 相对亮度与对比度（实算，不查表） ── */
function relLum(hex) {
  const h = hex.replace('#', '')
  const ch = [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}
function contrast(fg, bg) {
  const a = relLum(fg), b = relLum(bg)
  const hi = Math.max(a, b), lo = Math.min(a, b)
  return (hi + 0.05) / (lo + 0.05)
}

const AA = 4.5   // 正文
const LIGHT_BG = '#ffffff'
const DARK_BG = '#232324'   // 与主题层 --surface-card 暗色同值

test('A11Y-01 六个主题文本变量在各自底色上必须达标 AA', () => {
  const cases = [
    ['--text-primary   亮', '#0f172a', LIGHT_BG],
    ['--text-secondary 亮', '#475569', LIGHT_BG],
    ['--text-muted     亮', '#596a80', LIGHT_BG],
    ['--text-faint     亮', '#64748b', LIGHT_BG],
    ['--text-brand     亮', '#4338ca', LIGHT_BG],
    ['--text-primary   暗', '#e2e8f0', DARK_BG],
    ['--text-secondary 暗', '#cbd5e1', DARK_BG],
    ['--text-muted     暗', '#94a3b8', DARK_BG],
    ['--text-faint     暗', '#7d8fa6', DARK_BG],
    ['--text-brand     暗', '#a5b4fc', DARK_BG],
  ]
  const bad = []
  for (const [name, fg, bg] of cases) {
    const r = contrast(fg, bg)
    if (r < AA) bad.push(`${name}: ${fg} on ${bg} = ${r.toFixed(2)} < ${AA}`)
  }
  expect(bad, '主题变量未达 WCAG AA:\n' + bad.join('\n')).toEqual([])
})

test('A11Y-02 --text-brand 变量必须在主题层定义（否则上面那条断言只是纸上算数）', () => {
  const cl = readSrc('src/client/client.tsx')
  expect(/--text-brand:/.test(cl), '主题层未定义 --text-brand').toBe(true)
  // 双色分支必须存在（亮/暗各一）
  const m = cl.match(/--text-brand:\$\{dark \? '(#[0-9a-f]{6})' : '(#[0-9a-f]{6})'\}/i)
  expect(m, '--text-brand 未按明暗双分支定义').toBeTruthy()
  const [, darkC, lightC] = m
  expect(contrast(lightC, LIGHT_BG), '亮色分支不达标: ' + lightC).toBeGreaterThanOrEqual(AA)
  expect(contrast(darkC, DARK_BG), '暗色分支不达标: ' + darkC).toBeGreaterThanOrEqual(AA)
})

test('A11Y-03 三类问题色不得再作为 color 硬编码（可作 background/border）', () => {
  const dirs = ['src/client']
  const files = []
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) walk(p)
      else if (/\.(tsx|ts)$/.test(f.name)) files.push(p)
    }
  }
  for (const d of dirs) walk(path.join(REPO, d))

  const BAD = ['#cbd5e1', '#4338ca', '#64748b']
  const offenders = []
  for (const f of files) {
    const rel = path.relative(REPO, f)
    const src = fs.readFileSync(f, 'utf8')
    // 只查 color 属性（background/borderColor 不是文本对比度问题）
    for (const m of src.matchAll(/color:\s*'(#[0-9a-fA-F]{6})'/g)) {
      const hex = m[1].toLowerCase()
      if (BAD.includes(hex)) offenders.push(rel + ' → color: ' + hex)
    }
  }
  expect(offenders, '仍以硬编码问题色作文本色（绕过主题映射，暗/亮一侧必不达标）:\n' + offenders.slice(0, 20).join('\n')).toEqual([])
})

test('A11Y-04 负向：对比度判据对已知不合格色必须报红（守卫自证）', () => {
  // 这三个是实测的缺陷值，判据必须能把它们挑出来
  expect(contrast('#cbd5e1', LIGHT_BG), '判据失效：#cbd5e1 对白底应 <4.5').toBeLessThan(AA)
  expect(contrast('#4338ca', DARK_BG), '判据失效：#4338ca 对暗底应 <4.5').toBeLessThan(AA)
  expect(contrast('#64748b', DARK_BG), '判据失效：#64748b 对暗底应 <4.5').toBeLessThan(AA)
  // 而修复后的变量值必须过
  expect(contrast('#475569', LIGHT_BG)).toBeGreaterThanOrEqual(AA)
  expect(contrast('#a5b4fc', DARK_BG)).toBeGreaterThanOrEqual(AA)
})

test('A11Y-05 图谱画布等不随主题的固定浅底必须在注释里声明取舍', () => {
  const gp = readSrc('src/client/graph/graph-physics.ts')
  // 画布用固定 #f8fafc（深字浅底，画布内自洽）——这是**有意的**取舍，
  // 但必须在代码里写明，否则后人会以为漏了暗色适配。
  const hasFill = /#f8fafc/i.test(gp)
  if (hasFill) {
    expect(/暗色|dark|主题/.test(gp), '画布固定浅底未声明暗色取舍（易被误判为漏适配）').toBe(true)
  }
})

test('A11Y-06 不得有不透明浅色 background（暗色面板里会成刺眼亮块）', () => {
  /**
   * ── 为什么单列一条 ──
   * 文本对比度只管「字看不看得清」，但暗色模式还有另一类问题：
   * **不透明浅色底**（亮度 > 0.75）落在深色面板上就是一块亮矩形。
   *
   * 实测全仓只有 3 处这种底色，其中 2 处是标签底 #eef2ff（亮度 0.89），
   * 而压在它上面的文字是暗色下的 --text-brand（浅紫 #a5b4fc）——浅底浅字。
   * 已改为 --tag-bg 变量（暗 #1e1b4b 亮度 0.016 / 亮 #eef2ff），
   * 暗色下 #a5b4fc on #1e1b4b = 8.02:1。
   *
   * 第 3 处是图谱画布的 #f8fafc——那是**已声明取舍**（画布内色板整体为浅底标定），
   * 由 A11Y-05 单独看管，这里排除。
   */
  const files = []
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) walk(p)
      else if (/\.(tsx|ts)$/.test(f.name)) files.push(p)
    }
  }
  walk(path.join(REPO, 'src', 'client'))

  // 这三个文件是同一处取舍：图谱画布的浅底（容器 + canvas 填充 + 装配原语）
  const WHITELIST = ['graph/graph-physics.ts', 'graph/graph-canvas.ts', 'views/graph-view.tsx']
  const offenders = []
  for (const f of files) {
    const rel = path.relative(REPO, f).replace(/\\/g, '/')
    if (WHITELIST.some(w => rel.endsWith(w))) continue
    const src = fs.readFileSync(f, 'utf8')
    for (const m of src.matchAll(/(?:background|backgroundColor|bg):\s*'(#[0-9a-fA-F]{6})'/g)) {
      const hex = m[1].toLowerCase()
      if (relLum(hex) > 0.75) {
        const line = src.slice(0, m.index).split('\n').length
        offenders.push(rel + ':' + line + ' -> ' + hex + ' (亮度 ' + relLum(hex).toFixed(2) + ')')
      }
    }
  }
  expect(offenders, '不透明浅色背景（暗色下成亮块，应用 CSS 变量按明暗分支）:\n' + offenders.join('\n')).toEqual([])
})

test('A11Y-07 --tag-bg 变量必须明暗双分支且暗色侧不是亮块', () => {
  const cl = readSrc('src/client/client.tsx')
  const m = cl.match(/--tag-bg:\$\{dark \? '(#[0-9a-f]{6})' : '(#[0-9a-f]{6})'\}/i)
  expect(m, '--tag-bg 未按明暗双分支定义').toBeTruthy()
  const darkC = m[1]
  const lightC = m[2]
  expect(relLum(darkC), '暗色侧标签底是亮块（亮度 ' + relLum(darkC).toFixed(2) + '）').toBeLessThan(0.2)
  expect(contrast('#a5b4fc', darkC), '暗色标签 文字/底色 对比不足').toBeGreaterThanOrEqual(AA)
  expect(relLum(lightC), '亮色侧标签底应保持浅色').toBeGreaterThan(0.5)
})
