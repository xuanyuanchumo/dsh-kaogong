/**
 * tests/unit/css-scope.test.mjs —— 插件 CSS 必须限定作用域（BL-UI-25）
 *
 * ── 为什么需要这个文件（规范审计 P0-2）──
 * DSH 官方样式规范（`extra/web-styling.zh.md`）明确：
 *   · 全局样式表归 `ui-theme`，功能包必须隔离自己的样式；
 *   · 选择器最右侧复合选择器必须用 class/id/属性/标签作键；
 *   · `:hover` 必须放进 `@media (hover: hover)`。
 *
 * 我们的注入 CSS 曾经有三条**全局选择器**，会穿透到宿主 UI：
 *   ① `[style*="cursor: pointer"]:hover{filter:brightness(1.06)}` —— 属性选择器不限作用域，
 *      会命中宿主**每一个**行内 `cursor:pointer` 的元素（所有按钮/链接/可点卡片）：
 *      用户把鼠标移到 DSH 任何按钮上，亮度都被本插件改掉；
 *   ② 裸 `:focus-visible` —— **全站**焦点环，把宿主 focus ring 强制成本插件品牌色；
 *   ③ `@media (prefers-reduced-motion:reduce){ .kg-frame * }` —— `.kg-frame` 只出现在
 *      右侧 tab，左栏主面板根是 `.kg-page`，**不在约束范围内**。
 *
 * ── 本文件锁什么 ──
 *   A. 注入 CSS 的每条顶层规则必须带 `.kg-` 作用域前缀（媒体查询内的规则同样检查）
 *   B. `:hover` 规则必须包在 `@media (hover:hover)` 里
 *   C. reduced-motion 必须同时覆盖 `.kg-shell` 与 `.kg-page` 两个根
 *   D. 负向：守卫判据对违规文本有反应（自证有效）
 *
 * 运行：npx vitest run tests/unit/css-scope.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/** 从 client.tsx 抽出 `const CSS = \`...\`` 的模板内容 */
function extractCss() {
  const src = readSrc('src/client/client.tsx')
  const start = src.indexOf('const CSS = `')
  if (start < 0) throw new Error('未找到 CSS 常量')
  const bodyStart = start + 'const CSS = `'.length
  // 找到闭合反引号（CSS 里不应再有反引号——这正是 BL-UI-25 的教训）
  const end = src.indexOf('`', bodyStart)
  if (end < 0) throw new Error('CSS 模板未闭合')
  return src.slice(bodyStart, end)
}

/** 拆出所有「选择器 { 声明 }」对（忽略 @media/@supports 包装层，但要记录是否在 hover 媒体内） */
function rules(css) {
  const out = []
  // 记录每个位置是否处于 @media (hover ...) 块内
  const hoverSpans = []
  for (const m of css.matchAll(/@media\s*\(([^)]*hover[^)]*)\)\s*\{/gi)) {
    // 从 { 起做花括号配平找块结束
    let depth = 0, i = m.index + m[0].length - 1, end = -1
    for (; i < css.length; i++) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') { depth--; if (depth === 0) { end = i; break } }
    }
    hoverSpans.push({ start: m.index, end, condition: m[1] })
  }
  const inHover = (idx) => hoverSpans.some(s => idx >= s.start && idx <= s.end && /hover\s*:\s*hover/i.test(s.condition))

  for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim()
    if (!sel || /^[\s;]*$/.test(sel)) continue
    out.push({ selector: sel, body: m[2], at: m.index, inHoverMedia: inHover(m.index) })
  }
  return out
}

test('CSS-01 注入 CSS 的每条规则都必须限定在 .kg- 作用域内', () => {
  const rs = rules(extractCss())
  expect(rs.length, '未解析出任何规则（抽取逻辑失效）').toBeGreaterThan(10)
  const offenders = []
  for (const r of rs) {
    // 允许：@media 内的选择器同样必须带 .kg- 前缀
    const selectors = r.selector.split(',').map(s => s.trim()).filter(Boolean)
    for (const sel of selectors) {
      // 合法形态：以 .kg- 开头；或 @-rule 关键字（已在上方过滤）
      if (!/^\.kg-[a-z0-9-]+/i.test(sel) && !/^\.kg-/.test(sel)) {
        // 特例：@keyframes 内部（name 不带 .kg-）——按 'from/to/NN%' 形态排除
        if (/^(from|to|\d+%)$/i.test(sel)) continue
        offenders.push(sel.slice(0, 90))
      }
    }
  }
  expect(offenders, '注入 CSS 存在未限定作用域的全局选择器（会污染宿主 UI）:\n' + offenders.join('\n')).toEqual([])
})

test('CSS-02 :hover 规则必须包在 @media (hover:hover) 内', () => {
  const rs = rules(extractCss())
  const hoverRules = rs.filter(r => /:hover/.test(r.selector))
  expect(hoverRules.length, '未找到任何 :hover 规则（形态已变，守卫需同步）').toBeGreaterThan(0)
  const offenders = hoverRules.filter(r => !r.inHoverMedia).map(r => r.selector.slice(0, 90))
  expect(offenders, ':hover 规则未包 @media (hover:hover)（触屏无 hover 语义）:\n' + offenders.join('\n')).toEqual([])
})

test('CSS-03 reduced-motion 必须同时覆盖 .kg-shell 与 .kg-page', () => {
  const css = extractCss()
  const idx = css.indexOf('prefers-reduced-motion')
  expect(idx, '缺 prefers-reduced-motion 块').toBeGreaterThan(-1)
  const seg = css.slice(idx, idx + 420)
  expect(seg, 'reduced-motion 未覆盖 .kg-shell').toMatch(/\.kg-shell/)
  expect(seg, 'reduced-motion 未覆盖 .kg-page（左栏主面板不受控）').toMatch(/\.kg-page/)
})

test('CSS-04 负向：裸 :focus-visible / 裸属性选择器必须被判违规（守卫自证）', () => {
  const probe = ':focus-visible{outline:2px solid red} [style*="cursor: pointer"]:hover{filter:brightness(1.06)}'
  const rs = rules(probe)
  const bad = rs.filter(r => !/^\.kg-/.test(r.selector.trim()))
  expect(bad.length, '守卫判据对违规文本无反应（恒真）').toBe(2)
})

test('CSS-05 模板字符串内不得出现反引号（会提前终止 CSS 常量）', () => {
  const src = readSrc('src/client/client.tsx')
  const start = src.indexOf('const CSS = `')
  const bodyStart = start + 'const CSS = `'.length
  const end = src.indexOf('`', bodyStart)
  const css = src.slice(bodyStart, end)
  // 若 CSS 被提前截断，末尾不会是合理的样式文本
  expect(/[};]\s*$/.test(css.trim()) || css.trim().endsWith('}'), 'CSS 模板疑似被反引号提前截断').toBe(true)
  expect(css.length, 'CSS 模板过短（几乎肯定被截断）').toBeGreaterThan(500)
})
