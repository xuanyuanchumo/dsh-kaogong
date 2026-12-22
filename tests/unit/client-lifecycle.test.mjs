/**
 * tests/unit/client-lifecycle.test.mjs —— 客户端资源生命周期守卫（BL-UI-23 / UI-24）
 *
 * ── 为什么需要这个文件 ──
 * 第三轮审计发现两类「看着没问题、实际在漏」的客户端缺陷：
 *
 * ① **主题层是裸副作用**（BL-UI-23）：`<style>` 挂 head 从不移除、
 *    `MutationObserver` 从不 disconnect、`matchMedia` 监听从不移除、
 *    两个 `setTimeout` 从不 clear。热重载时（R7：新代 apply 早于旧代 cleanup）
 *    每重载一次就多一个 style 块 + 一个 observer → 10 次重载后 10 个 observer
 *    同时响应每次主题变化。不崩、不错色，所以从未被测试发现。
 *
 * ② **错误边界「重试」是死按钮**（BL-UI-24）：只 `setState({err:null})`，
 *    不重跑渲染、不重置子树 state。确定性错误会立刻再抛 → 用户看到「闪一下又回来」。
 *    这是 C24「清状态 ≠ 重取数」教训在边界层的同族形态。
 *
 * ── 本文件锁什么 ──
 *   A. 主题层必须挂在 ctx.effect 上，且 cleanup 覆盖四类资源
 *   B. 边界重试必须改变子树身份（key），不能只清错误态
 *   C. KgErr 的两种调用形态都必须带 onRetry（JSX 与 h() 函数形态）
 *
 * 运行：npx vitest run tests/unit/client-lifecycle.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '')

/* ══ A. 主题层生命周期 ══ */

test('CLIFE-01 主题层挂在 ctx.effect 上（不是 apply 里的裸副作用）', () => {
  const code = stripComments(readSrc('src/client/client.tsx'))
  expect(/ctx\.effect\(themeEffect,\s*'kaogong theme adapter'\)/.test(code),
    '主题层未挂 ctx.effect（热重载会累积 style/observer）').toBe(true)
  // 负向：不得退回「void theme」那种裸副作用形态
  expect(/void theme\b/.test(code), '退回裸副作用形态（void theme）').toBe(false)
})

test('CLIFE-02 主题层 cleanup 覆盖四类资源（observer / 监听 / 定时器 / style 节点）', () => {
  const code = stripComments(readSrc('src/client/client.tsx'))
  const idx = code.indexOf('const themeEffect')
  expect(idx, '未找到 themeEffect').toBeGreaterThan(-1)
  const body = code.slice(idx, idx + 6000)
  // 四类资源逐一断言
  expect(/mo\.disconnect\(\)/.test(body), 'MutationObserver 未 disconnect').toBe(true)
  expect(/removeEventListener\('change'/.test(body) || /removeListener\(onChange\)/.test(body),
    'matchMedia 监听未移除').toBe(true)
  expect(/clearTimeout\(t1\)/.test(body) && /clearTimeout\(t2\)/.test(body), '延迟重算定时器未清除').toBe(true)
  expect(/removeChild\(style\)/.test(body), 'style 节点未移除').toBe(true)
  // 必须真的 return 一个 cleanup 函数
  expect(/return \(\) => \{/.test(body), 'themeEffect 未返回 cleanup 函数').toBe(true)
})

test('CLIFE-03 style 节点先查同 id 复用（避免同代重复插入）', () => {
  const code = stripComments(readSrc('src/client/client.tsx'))
  const idx = code.indexOf('const themeEffect')
  const body = code.slice(idx, idx + 1200)
  expect(/getElementById\('kg-theme-adapter'\)/.test(body), '未查同 id 复用（多次挂载会插入多个 style）').toBe(true)
  expect(/if \(!PREV\) document\.head\.appendChild\(style\)/.test(body), '未做「仅首次插入」判断').toBe(true)
})

/* ══ B. 错误边界重试 ══ */

test('CLIFE-04 边界重试必须改变子树身份（key），不能只清错误态', () => {
  const code = stripComments(readSrc('src/client/ui-kit.tsx'))
  const idx = code.indexOf('class KaogongErrorBoundary')
  expect(idx, '未找到边界类').toBeGreaterThan(-1)
  const body = code.slice(idx, idx + 2600)
  // 必须维护 retryKey 并参与子树 key
  expect(/retryKey/.test(body), '缺 retryKey（重试只清错误态 = 死按钮）').toBe(true)
  expect(/key:\s*'kg-eb-'\s*\+\s*this\.state\.retryKey/.test(body),
    '子树 key 未参与重试计数（React 不会重建子树）').toBe(true)
  // 重试按钮必须同时递增 key
  expect(/retryKey:\s*s\.retryKey\s*\+\s*1/.test(body), '重试未递增 retryKey').toBe(true)
  // 负向：不得只有 setState({err:null})
  expect(/onClick:\s*\(\)\s*=>\s*this\.setState\(\{\s*err:\s*null\s*\}\)/.test(body),
    '退回「只清错误态」的死按钮形态').toBe(false)
})

test('CLIFE-05 边界降级保留 role=alert 且透出重试次数（可观测）', () => {
  const code = stripComments(readSrc('src/client/ui-kit.tsx'))
  const idx = code.indexOf('class KaogongErrorBoundary')
  const body = code.slice(idx, idx + 2600)
  expect(/role:\s*'alert'/.test(body), '降级块丢了 role=alert').toBe(true)
  expect(/已重试/.test(body), '未透出重试次数（用户无从判断是否真的重试了）').toBe(true)
})

/* ══ C. KgErr 两种调用形态 ══ */

test('CLIFE-06 KgErr 的 JSX 与 h() 两种调用形态都必须带 onRetry', () => {
  const views = fs.readdirSync(path.join(REPO, 'src', 'client', 'views')).filter(f => f.endsWith('.tsx'))
  const offenders = []
  for (const f of views) {
    const code = stripComments(readSrc('src/client/views/' + f))
    for (const m of code.matchAll(/<KgErr\b[^>]*>/g)) {
      if (!/onRetry=/.test(m[0])) offenders.push(f + ' [JSX] ' + m[0].slice(0, 80))
    }
    for (const m of code.matchAll(/h\(\s*KgErr\s*,\s*\{[^}]*\}/g)) {
      if (!/onRetry:/.test(m[0])) offenders.push(f + ' [h()] ' + m[0].slice(0, 80))
    }
  }
  expect(offenders, 'KgErr 缺 onRetry:\n' + offenders.join('\n')).toEqual([])
})
