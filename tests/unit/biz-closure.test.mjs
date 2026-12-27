/**
 * tests/unit/biz-closure.test.mjs —— 业务闭环与统计一致性守卫（BL-BIZ-02 / BIZ-03）
 *
 * ── 为什么需要这个文件 ──
 * 业务闭环审计（biz-v4）以「考生真实学习流程」为线索逐环节推演，发现两类
 * 静态代码审查抓不到、但用户一定会撞上的缺陷：
 *
 * ① **图形推理答题完全不进统计**（阻断级）：
 *    `study-view.tsx` 的图推提交只改本地 `setStat`，从不调 `/api/check`；
 *    而 `tuxingApi` 三个端点全是 GET，服务端**根本没有判分写口**。
 *    用户在图推页答 20 题、对 14 题，回仪表盘看到「累计答题 0、正确率 0%」，
 *    错题本也空着——练了个寂寞。
 *    根因是字段名不兼容：`/api/check` 要 `question.correctAnswer`，
 *    而 gk-tuxing 的题用 `q.ans`。修法就是一行映射，复用同一个判分器。
 *
 * ② **`st.repos` 裸解引用 → 整页崩溃**：
 *    `study-view.tsx` 原写 `${st.repos.ready}/${st.repos.total}`。
 *    `/api/status` 的 `repos` 一旦缺失（服务端降级/字段重命名），
 *    这里直接抛错 → ErrorBoundary 接管 → **整个仪表盘变错误页**。
 *    同文件其它派生量都写了 `|| 0`，唯独这处漏了。
 *
 * ── 本文件锁什么 ──
 *   A. 图推提交必须接 `/api/check` 且映射 `correctAnswer`
 *   B. 仪表盘对 `st.repos` 必须防御式读取
 *   C. 负向：不得退回「只改本地 state」的假闭环
 *
 * 运行：npx vitest run tests/unit/biz-closure.test.mjs
 */
import { test, expect } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
/** 剥注释：解释性注释里会提到被禁的旧写法，不剥会假红（AUTH-01 同款纪律） */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '')

const study = () => stripComments(readFamily('studyView'))

/* ══ A. 图推统计闭环 ══ */

test('BIZ-01 图形推理提必须调用 /api/check（否则答题不入统计/错题本）', () => {
  const code = study()
  // 定位图推提交按钮的 onClick 区域（以 '提交并看思路' 为锚点向前找）
  const idx = code.indexOf('提交并看思路')
  expect(idx, '未找到图推提交按钮（形态已变，守卫需同步）').toBeGreaterThan(-1)
  const seg = code.slice(Math.max(0, idx - 2000), idx)
  expect(/api\('\/check'/.test(seg), '图推提交未调用 /api/check（答题不进统计）').toBe(true)
})

test('BIZ-02 图推提交必须把 q.ans 映射为 correctAnswer（字段名不兼容的根因）', () => {
  const code = study()
  const idx = code.indexOf('提交并看思路')
  const seg = code.slice(Math.max(0, idx - 2000), idx)
  // /api/check 要求 question.correctAnswer；tuxing 题用 q.ans
  // 意图：图推的 q.ans 必须被映射到 /check 的 correctAnswer（可先共享归一，不重置风格锚点）。
  expect(/correctAnswer:\s*(?:q\.ans|rightLetter)\b/.test(seg), '未把 q.ans 映射为 correctAnswer（/api/check 会返回「缺少题目对象」）').toBe(true)
  expect(/const rightLetter = kgCanonicalAnswer\(q\.ans\)/.test(code) || /correctAnswer:\s*q\.ans/.test(seg)).toBe(true)
})

test('BIZ-03 图推提交必须归入判断推理模块（normalizeModuleName 白名单内）', () => {
  const code = study()
  const idx = code.indexOf('提交并看思路')
  const seg = code.slice(Math.max(0, idx - 2000), idx)
  expect(/module:\s*'判断推理'/.test(seg), '图推未归入合法模块（会被判为「未分类」或丢弃）').toBe(true)
})

test('BIZ-04 负向：图推提交不得只改本地 state（假闭环）', () => {
  const code = study()
  const idx = code.indexOf('提交并看思路')
  // 取 onClick 到按钮结束的区间
  const seg = code.slice(Math.max(0, idx - 1600), idx + 40)
  // 必须同时存在「本地 setStat」与「/api/check」——只有前者就是旧缺陷形态
  const hasLocal = /setStat\(/.test(seg) || /setStat\(/.test(code.slice(idx - 2000, idx))
  const hasCheck = /api\('\/check'/.test(seg)
  expect(hasLocal && hasCheck, '只有本地统计没有服务端判分（图推答题将被丢弃）').toBe(true)
})

/* ══ B. 仪表盘防御 ══ */

test('BIZ-05 仪表盘不得裸解引用 st.repos（缺字段会整页进 ErrorBoundary）', () => {
  const code = study()
  /**
   * 缺陷形态：`${st.repos.ready}` / `st.repos.total` 直接取属性。
   * 修后形态：先 `(st && st.repos) || {}` 再取值。
   */
  expect(/\$\{st\.repos\.ready\}/.test(code), '退回裸解引用 st.repos.ready（缺字段即整页崩溃）').toBe(false)
  expect(/st\.repos\.total(?!\s*\|\|)/.test(code.replace(/\?\?[^;]*/g, '')), 'st.repos.total 未防御').toBe(false)
  // 必须存在防御式取用
  expect(/\(st && st\.repos\) \|\| \{\}/.test(code) || /st\.repos \|\| \{\}/.test(code),
    '未对 st.repos 做防御式读取').toBe(true)
})

test('BIZ-06 仪表盘「资源仓库」在缺失时必须可点（不能是死数字）', () => {
  const code = study()
  expect(/data-kg-dash-repos/.test(code), '资源仓库卡缺可点入口（用户看到 0/16 却无处可去）').toBe(true)
  expect(/onGo\('repos'\)|onGo && onGo\('repos'\)/.test(code), '资源仓库卡未接题库管理跳转').toBe(true)
})

/* ══ C. 静态形态守卫 ══ */

test('BIZ-07 所有视图的 try/finally 配 setBusy 必须有 catch（否则失败静默）', () => {
  const views = fs.readdirSync(path.join(REPO, 'src', 'client', 'views')).filter(f => f.endsWith('.tsx'))
  const offenders = []
  for (const f of views) {
    const code = stripComments(readSrc('src/client/views/' + f))
    // 匹配 `} finally { setBusy(false) }`，向前查最近的 try 块是否带 catch
    for (const m of code.matchAll(/\}\s*finally\s*\{\s*setBusy\(false\)\s*\}/g)) {
      const before = code.slice(Math.max(0, m.index - 1200), m.index)
      const tryIdx = before.lastIndexOf('try {')
      if (tryIdx < 0) continue
      const between = before.slice(tryIdx)
      // try 与 finally 之间必须有 catch；否则异常会被 finally 吞掉、用户零可见
      if (!/\}\s*catch\b/.test(between)) offenders.push(f + ' @ ' + m.index)
    }
  }
  /**
   * 基线已清零（BL-BIZ-04..07 一轮修完）：
   *   · study-view 判分 submit / 图推 load
   *   · papers-view 模考 start/doSubmit、答题模式 start/submit、申论评分 submit
   * 这些原本全是 `try { … } finally { setBusy(false) }` —— 异常被 finally 吞掉，
   * 用户只看到「点了没反应」。现在每处都补了 catch + 可见错误态（带重试）。
   *
   * 阈值固定为 0：**不允许再新增**。若将来确有「失败无需提示」的正当场景，
   * 请在该处写一个带说明的 catch 分支（catch 里注明「有意静默：理由」），
   * 而不是漏掉 catch——漏掉会让异常变成 unhandled rejection。
   */
  expect(offenders.length, '出现「try/finally 无 catch」的静默失败（异常会被吞掉）:\n' + offenders.join('\n')).toBe(0)
})
