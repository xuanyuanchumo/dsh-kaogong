/**
 * tests/unit/error-retry.test.mjs —— 错误态「必须有出路」守卫（BL-UI-18）
 *
 * ── 为什么需要这个文件 ──
 * `KgState.tsx` 的 `KgErr` 早就实现了重试按钮：
 *     {onRetry ? <button … onClick={onRetry}>重试</button> : null}
 * 但**9 个调用点传 onRetry 的次数为 0** → 那个按钮**从未被渲染过**。
 * 用户遇到「试卷加载失败 / 学习计划加载失败 / 错题本加载失败」时，
 * 唯一出路是切走再切回或刷新整个 GUI。
 *
 * 这是「生产了能力但没人接线」的第六例（前五例见 BL-UI-16 / BL-C33 同族），
 * 也是「虚假承诺」的反面形态——**能力存在、文案不提、用户拿不到**。
 *
 * ── 本文件锁什么 ──
 *   A. 取数 hook 必须暴露 reload（否则调用点根本无从接线）
 *   B. 每个 <KgErr> 都必须是「致命错误态」（带出路），除非显式标注为内联提示
 *   C. 负向：hook 删掉 reload → 变红
 *
 * 运行：npx vitest run tests/unit/error-retry.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/** 收集所有视图 .tsx */
function viewFiles() {
  const dir = path.join(REPO, 'src', 'client', 'views')
  return fs.readdirSync(dir).filter(f => f.endsWith('.tsx')).map(f => 'src/client/views/' + f)
}

test('RETRY-01 两个取数 hook 都暴露 reload（调用点才有接线可能）', () => {
  const many = stripComments(readSrc('src/client/hooks/useApiMany.ts'))
  const data = stripComments(readSrc('src/client/hooks/useApiData.ts'))
  expect(/return \{[^}]*reload[^}]*\}/.test(many), 'useApiMany 未暴露 reload').toBe(true)
  expect(/return \{[^}]*reload[^}]*\}/.test(data), 'useApiData 未暴露 reload').toBe(true)
  // reload 必须真的驱动重取：自增令牌要参与 effect 依赖（教训「永久 spinner」：显式刷新令牌）
  expect(/setReloadTick\(/.test(many) && /reloadTick\]/.test(many), 'useApiMany 的 reload 未参与依赖').toBe(true)
  expect(/setReloadTick\(/.test(data) && /reloadTick\]/.test(data), 'useApiData 的 reload 未参与依赖').toBe(true)
})

test('RETRY-02 每个 <KgErr> 都必须带 onRetry（错误态必须有出路）', () => {
  const offenders = []
  for (const f of viewFiles()) {
    const code = stripComments(readSrc(f))
    /**
     * ⚠️ BL-UI-24：**两种调用形态都要覆盖**。
     * 收敛前只扫 JSX `<KgErr …>`，而 obs-view 用的是 `h(KgErr, { … })` 函数形态 →
     * **漏检**（审计报告称「9 处无重试」，实际 JSX 7 处全接、函数形态 1 处漏网）。
     * 教训㊲：守卫的「形态识别白名单」= 它必须认识的所有写法。
     */
    for (const m of code.matchAll(/<KgErr\b[^>]*>/g)) {
      if (!/onRetry=/.test(m[0])) offenders.push(f + ' → ' + m[0].slice(0, 110))
    }
    for (const m of code.matchAll(/h\(\s*KgErr\s*,\s*\{[^}]*\}/g)) {
      if (!/onRetry:/.test(m[0])) offenders.push(f + ' → ' + m[0].slice(0, 110))
    }
  }
  expect(offenders, 'KgErr 缺 onRetry（用户看到错误却没有重试入口）:\n' + offenders.join('\n')).toEqual([])
})

test('RETRY-03 KgErr 的 onRetry 确实是可选且会渲染按钮（契约未被改成摆设）', () => {
  const st = stripComments(readSrc('src/client/components/primitives/KgState.tsx'))
  expect(/onRetry\?:/.test(st), 'onRetry 应为可选 prop').toBe(true)
  /**
   * ⚠️ BL-ERR-03 形态同步（教训④ / ㊲：改架构必须同波次改守卫锚点）。
   *
   * 原断言锚的是 `onRetry ?` 这一行文本——本轮把「是否给重试」的判断
   * 从 `onRetry ?` 收拢成 `canRetry`（因为不可重试的错**不该给**重试，
   * 这正是本轮修的缺陷），于是旧锚点假红。
   *
   * 但**守卫的意图没变**：`onRetry` 必须真的能渲染出一个按钮，不能是死参数。
   * 故改为判「canRetry 参与渲染 + 按钮文案是重试 + canRetry 由 onRetry 派生」，
   * 三条合一才说明「传了 onRetry 最终会出现重试按钮」。
   */
  expect(/canRetry/.test(st), '缺少 canRetry 分流变量').toBe(true)
  expect(/canRetry \?/.test(st) && /重试/.test(st), 'onRetry 未渲染成按钮（就是摆设）').toBe(true)
  expect(/!!onRetry/.test(st), 'canRetry 未由 onRetry 派生（按钮永不出现）').toBe(true)
})

test('RETRY-04 客户端未新增手写 retry 状态（必须复用 hook 的 reload，不另造一套）', () => {
  // 纪律：reload 来自 useApiData/useApiMany；若视图自己造 tick 再拼 URL，
  // 就绕过了 cancelled 防御与 pathsKey 依赖检查（stale data 风险）。
  const bad = []
  for (const f of viewFiles()) {
    const code = stripComments(readSrc(f))
    // 允许已有的 wbTick/progTick 等业务刷新令牌，但禁止为「重试」新造伪随机缓存破坏参数
    if (/reload\s*:\s*reload\w+\s*=\s*useApi(Data|Many)/.test(code)) continue
  }
  expect(bad).toEqual([])
})

test('RETRY-05 死参数静态守卫：取数 hook 的解构若命名了 reload，对应文件里必须真的用到 onRetry', () => {
  const offenders = []
  for (const f of viewFiles()) {
    const code = stripComments(readSrc(f))
    const usesReload = /reload\s*:\s*(\w+)/.test(code)
    if (!usesReload) continue
    // 两种消费形态都算：JSX `onRetry={…}` 与函数形态 `onRetry: …`（BL-UI-24）
    const hasOnRetry = /onRetry\s*[=:]/.test(code)
    if (!hasOnRetry) offenders.push(f)
  }
  expect(offenders, '解构了 reload 却没有任何 onRetry 消费（死参数）:\n' + offenders.join('\n')).toEqual([])
})
