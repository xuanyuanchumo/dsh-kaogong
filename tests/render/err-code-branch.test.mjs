/**
 * tests/render/err-code-branch.test.mjs —— BL-ERR-03 错误码 UI 分流（真实组件渲染）
 *
 * ── 缺陷（本轮修复前）──
 *   `KgErr` 只有一个「重试」按钮：调用方传了 `onRetry` 就渲染，与错误**是否可重试**无关。
 *   于是「缺参数」「路径不存在」「镜像配置非法」这类**重试永远不会成功**的错误也显示
 *   「重试」——用户点几次后开始怀疑插件坏了。给一个注定无效的动作比不给更消耗信任。
 *
 * ── 为什么必须渲染（而不是读源码）──
 *   源码级断言能证明「代码里有 canRetry 分支」，证明不了：
 *     ① 不可重试时按钮**真的没渲染**；
 *     ② hint **真的出现在界面文本里**（而不是只在 props 里）；
 *     ③ 未迁移端点（无 code）**仍走旧行为**（回归面）。
 *
 * ── 加载方式（踩坑记录）──
 *   `KgState.tsx` 编译产物依赖**模块外层**的 `React` / `h`（combo 单作用域约定：
 *   全组合唯一 require('react') 在 ui-kit，其余模块直接用裸标识符）。
 *   直接 `import` dist 的 KgState.js 会因 `React is not defined` 崩。
 *   正解 = 与 combo 运行时一致：先注入 `globalThis.React` / `globalThis.h`，
 *   再动态 import——这正是宿主组合加载器做的事。
 *
 * 运行：npx vitest run tests/render/err-code-branch.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { React, TestRenderer } from '../_harness/render.mjs'

let host = null
let KgErr = null

beforeAll(async () => {
  /**
   * 复刻 combo factory 的作用域：`React` 与 `h` 是模块外层可见的裸标识符。
   * `h` = React.createElement（classic runtime 的等价物）。
   */
  globalThis.React = React
  globalThis.h = React.createElement
  ;({ KgErr } = await import('../../dist/client/components/primitives/KgState.js'))
  host = TestRenderer.create(React.createElement('div', null,
    // ① 可重试：应显示重试 + code
    React.createElement(KgErr, { msg: '统一池未就绪', label: '加载失败', code: 'POOL_NOT_READY', retryable: true, onRetry: () => {} }),
    // ② 不可重试：**不得**显示重试（尽管也传了 onRetry），应显示 hint
    React.createElement(KgErr, { msg: '镜像前缀非法', label: '配置失败', code: 'MIRROR_INVALID', retryable: false, hint: '留空即直连', onRetry: () => {} }),
    // ③ 未迁移端点（无 code / 无 retryable）：保持旧行为（有 onRetry 就给重试）
    React.createElement(KgErr, { msg: '旧端点错误', label: '加载失败', onRetry: () => {} }),
  ))
}, 30_000)

afterAll(() => {
  if (host) { try { host.unmount() } catch { /* 已卸载 */ } }
  delete globalThis.React
  delete globalThis.h
})

const root = () => host.root
const text = () => JSON.stringify(host.toJSON())
const retryButtons = () => root().findAllByType('button').filter(b => String(b.props.children) === '重试')

test('ERRUI-01 可重试错误带 code 标记 + 显示重试', () => {
  const rows = root().findAll(n => n.props && n.props['data-kg-err'] === 'POOL_NOT_READY')
  expect(rows.length, '可重试错误未带 data-kg-err 锚点').toBe(1)
  const codes = root().findAll(n => n.props && n.props['data-kg-err-code'] === 'POOL_NOT_READY')
  expect(codes.length, '错误码未渲染给用户（报障时无法定位到底是哪种失败）').toBe(1)
  /**
   * 全页共 2 个「重试」：可重试那条（①）+ 未迁移那条（③）。
   * 不可重试那条（②）**传了 onRetry 也不给**——若实现只看 `!!onRetry` 会得到 3 个。
   */
  expect(retryButtons().length, '重试按钮数量不符（应为 2：可重试 + 未迁移）').toBe(2)
})

test('ERRUI-02 不可重试错误不得出现「重试」（即使调用方传了 onRetry）', () => {
  const row = root().findAll(n => n.props && n.props['data-kg-err'] === 'MIRROR_INVALID')
  expect(row.length, '不可重试错误未渲染').toBe(1)
  const buttons = row[0].findAllByType('button')
  expect(buttons.length, '不可重试错误仍渲染了重试按钮（给用户注定无效的动作）').toBe(0)
})

test('ERRUI-03 不可重试错误显示 hint（下一步该做什么）', () => {
  const hint = root().findAll(n => n.props && n.props['data-kg-err-hint'] === '1')
  expect(hint.length, 'hint 未渲染（不可重试时用户无去路）').toBe(1)
  expect(text()).toContain('留空即直连')
})

test('ERRUI-04 未迁移端点（无 code）保持旧行为：有 onRetry 就显示重试', () => {
  /**
   * 渐进迁移期的兼容底线：存量手写 error 串尚未全部迁移，那些端点响应里没有 `code`。
   * 若新实现按「无码一律不给重试」处理，会让**所有未迁移端点**的既有重试能力凭空消失。
   */
  /**
   * ⚠️ 判据必须看**真值**而不是 `hasOwnProperty`：React 会把
   * `data-kg-err={undefined}` 仍写进 props（值为 undefined），
   * 于是 hasOwnProperty 探针对「无码」那条也会命中 → 假红。
   * 用 `typeof === 'string'` 才是「这个属性真的渲染出来了」的判据。
   */
  const withAnchor = root().findAll(n => n.props && typeof n.props['data-kg-err'] === 'string')
  expect(withAnchor.length, '无码错误错误地带了 data-kg-err（3 条里应只有 2 条带码）').toBe(2)
  expect(text(), '无码错误未渲染').toContain('旧端点错误')
  expect(retryButtons().length, '无码错误丢了重试能力（回归）').toBe(2)
})

test('ERRUI-05 渲染不降级、不产出 undefined、不渲染空码壳', () => {
  const t = text()
  expect(root().findAll(n => n.props && n.props.role === 'alert').length, 'KgErr 渲染降级').toBe(0)
  expect(t.includes('undefined'), '渲染出 undefined（字段缺失未降级）').toBe(false)
  expect(/data-kg-err-code=\\"\\"/.test(t), '空码渲染了空壳 span').toBe(false)
})
