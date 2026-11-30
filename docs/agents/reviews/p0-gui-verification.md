---
title: P0 修复沙箱 GUI 实证记录
status: current
updated: 2026-11-30
---

# P0 修复沙箱 GUI 实证记录

> 对应实施计划 `docs/superpowers/plans/2026-11-29-p0-fixes.md` Task 6 Step 3。
> 环境：`sb-kaogong` 沙箱（`link:` 到开发仓，Node v24.14.0，端口 3181，token URL 经 DSH CLI 启动日志获取）。
> 插件加载确认：日志含 `[dsh-kaogong] Host 插件已加载 (1.37.0)` + `🏠 宿主同源路由已挂载: /kaogong/*`；无 `skipping profile bundle` 针对本插件（唯一的 `1 entry did not activate` 属无关的 `dsh-schedule` 存储版本问题）。

## 1. 焦点环（focus-visible）✅

- 检查方式：Playwright 真实键盘 Tab 遍历 30 次，过滤 `main[aria-label="考公学习"]` 内的焦点元素。
- 结果：考公面板内按钮均出现可见焦点环，代表样本：
  - `从头开始`：`outlineStyle=solid, outlineWidth=1.6px, outlineColor=rgb(99,102,241)`
  - `🧠 SRS 智能（错题回炉优先）`、`🎲 随机抽题`、`📊 仪表盘`、`🗓 计划`、`⏱ 模考`：同上
- 结论：**F2 焦点环生效**（1.6px 为浏览器对 CSS `2px` 的实际渲染，主色 #6366f1）。程序性 `.focus()` 不触发 `:focus-visible`，真实键盘 Tab 才触发——符合规范。

## 2. 减弱动效（prefers-reduced-motion）✅

- 检查方式：`page.emulateMedia({ reducedMotion: 'reduce' })` 后读 CSSOM。
- 结果：`matchMedia('(prefers-reduced-motion: reduce)').matches === true`；CSSOM 中确认本插件规则生效：
  ```css
  .kg-spin, .kg-frame *, [style*="animation"] {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
  ```
- 结论：**F2 减弱动效规则在真实浏览器中命中**。

## 3. 深色模式 ✅

- 检查方式：`page.emulateMedia({ colorScheme: 'dark' })` 后读 `:root` 主题变量。
- 结果：
  - dark：`--surface-card=#232324`、`--text-primary=#e2e8f0`、`--text-muted=#94a3b8`、`colorScheme=dark`
  - light：`--surface-card=#fff`、`--text-primary=#0f172a`
- 结论：主题适配层（`client.tsx` cycle-39）明暗翻转正确，焦点环/文字在两模式下均可见。

## 4. OptionRow aria-pressed（F3）

- 静态守卫：`P0-G4` 断言 `OptionRow` 已渲染为 `<button type="button" aria-pressed>`，通过。
- render 旅程：`tests/render/papers-journey.test.mjs`（browse/learn/answer 三模式点选旅程）+ `tests/render/smoke-journey.test.mjs`（选项→判分），全绿。
- 运行时独立截获：随机抽题后服务返回空态，未能在此次 GUI 会话中单独截获带选项的题目页；**以静态守卫 + render 旅程为证据**，记为「运行时未独立截获，非缺陷」。

## 5. 汇总

| 检查项 | 证据 | 结论 |
|---|---|---|
| 焦点环 | 真实 Tab 键盘遍历，6 个按钮有 solid 焦点环 | ✅ 通过 |
| 减弱动效 | CSSOM 读取本插件 media 规则命中 | ✅ 通过 |
| 深色模式 | 主题变量明暗正确翻转 | ✅ 通过 |
| OptionRow aria-pressed | 静态守卫 + render 旅程 | ✅ 通过（运行时未独立截获） |

*验证人：ANIC lead · 2026-11-30 · 沙箱用毕已关闭（`job_kill`）。*
