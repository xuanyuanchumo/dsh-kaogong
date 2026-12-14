---
title: P0 前端规范硬伤与可访问性修复 · 设计文档
status: current
updated: 2026-11-29
---

# P0 前端规范硬伤与可访问性修复 · 设计文档

> 来源：`docs/research/28-前端现代化与组件架构重构研究.md` §9（规范审计）/ §10（质量属性审计）/ §8（独立评审）。
> 本设计经用户逐项确认（范围=仅 P0、分支=从 develop 切新分支且文档28随行、类型化=只统一签名与接口、验证=build+test:all+真实GUI、方案=单 PR 守卫前置），依据 `brainstorming` 技能形成。

## 1. 目标与范围

**目标**：用一个 feature PR 修复研究文档识别出的 4 项 P0 问题，全部落在 `src/client/`，不改服务端、不动路由/注册表架构（它们是优等生，§10.5）。

| # | 修复项 | 规范依据 | 证据位置 |
|---|---|---|---|
| F1 | `sidebarRight` service 句柄收窄为 action 回调 | DSH `client-components.zh.md:7-14,137`（组件绝不接收 service 句柄） | `client.tsx:296,323,495` |
| F2 | 焦点环 + 减弱动效基线 | WCAG 2.4.7/2.3.3；ui-ux-pro-max focus-visible/reduced-motion | `client.tsx:425-448` CSS；`graph-view.tsx:687`、`huasheng13-view.tsx:516` outline:none；`papers-view.tsx:1193` transition:all |
| F3 | `OptionRow` 键盘可达 + 语义按钮 | WCAG 4.1.2；React「semantic HTML before role」 | `ui-kit.tsx:199-210`；调用方 `question-kit.tsx:235` |
| F4 | Props 类型化 3/16 → 16/16 | TS Props 契约；R12 事故复发面 | papers 6 处、study 5 处、huasheng13 7 处、repos 1 处、graph-view 1 处 `api:any` |

**非目标**（明确排除，避免范围蔓延）：KgIcon 图标系统、长函数拆分、色值收敛、hooks 双轨治理、`api<T>` 泛型信封、任何服务端代码。这些属 P1/P2，另立分支。

## 2. 分支与提交策略

- 起点：`develop`（`git switch develop && git pull --ff-only origin/develop`）。
- 新分支：`feature/ui-p0-fixes`。
- 提交顺序（一个 PR 一个主题，PR 内原子提交）：
  1. `docs(research): 前端架构与规范审计报告（研究文档 28）` —— 把工作区现有文档 28 随行提交。
  2. `test(ui): P0 守卫前置——当前应红，证明守卫有效`。
  3. `fix(ui): sidebarRight service 句柄收窄为 onOpenBrowser 回调（F1）`。
  4. `style(ui): 焦点环与减弱动效基线（F2）`。
  5. `fix(ui): OptionRow 语义按钮与键盘可达（F3）`。
  6. `refactor(ui): 统一 16 视图 Props 的 api 签名（F4）`。
- 合并：`feature/ui-p0-fixes` → `develop`，squash（CONTRIBUTING §三 5）。

## 3. 架构与数据流

### 3.1 F1 · sidebarRight 收窄（唯一触及数据流的修复）

现状：`client.tsx:495` inject 工厂返回 `sidebarRight: ctx.get('sidebarRight')`，`KaogongTabBody({sidebarRight})` 直接持有 service 并调 `sidebarRight.openTab('browser',{params:{url}})`（`:323`）。

改法（服务持有留在 apply/注入面，组件只收回调）：
```
inject 工厂（client.tsx:493-497）:
  const sidebarRight = ctx.get('sidebarRight') || null
  return {
    wsKey, t,
    onOpenBrowser: (url: string) => {
      try {
        if (sidebarRight && sidebarRight.openTab) sidebarRight.openTab('browser', { params: { url } })
        else window.open(url, '_blank')
      } catch { window.open(url, '_blank') }
    }
  }
KaogongTabBody props: { wsKey, t, channel, reloadKey, onOpenBrowser }
  按钮 onClick: () => onOpenBrowser(url)
```
ErrorBoundary 包裹链不变；`KaogongTabBody` 的 props 类型里不再出现任何 service 对象。

### 3.2 F2 · 焦点环与减弱动效

- 在 `client.tsx:425-448` 的 CSS 常量追加：
  - `:focus-visible{outline:2px solid var(--brand,#6366f1);outline-offset:2px}`（仅键盘焦点，符合「Use :focus-visible over :focus」）。
  - `@media (prefers-reduced-motion:reduce){ .kg-spin,.kg-frame *,[style*="animation"]{animation-duration:.01ms!important;transition-duration:.01ms!important} }`。
- 移除 `graph-view.tsx:687`、`huasheng13-view.tsx:516` 的 `outline:'none'`（或保留但由 `:focus-visible` 覆盖——优先直接删）。
- `papers-view.tsx:1193` 的 `transition:'all .25s'` 改显式 `transition:'transform .25s, box-shadow .25s'`。
- DSH 规范对齐说明（§9.3）：不引入 CSS Module（combo 约束），此为已知偏差并登记；本修复仅注入全局 focus/a11y 规则，不定义第二套主题。

### 3.3 F3 · OptionRow 语义按钮

- `ui-kit.tsx:199-210` 的 `<div onClick>` → `<button type="button">`，保留现有视觉（用 `width:100%;text-align:left;font:inherit` 消除 button 默认样式差异）。
- `disabled` 用原生 `disabled` 属性（同步消除原 `onClick:undefined` 的语义缺口）。
- 选择态用 `aria-pressed={state === 'chosen' || state === 'right' || state === 'wrong'}`（表达「已作答」；判对/错有可见文字/颜色+aria 标签，不靠颜色单一信号）。
- 调用方 `question-kit.tsx:235` 的 `as any` 在 Props 类型化（F4）后移除（若该处不是 api:any 则单独核对）。

### 3.4 F4 · Props 类型化（只统一签名与接口）

- 定义标准接口（放 `ui-kit.tsx` 或各 props 内联，不新造文件）：`type ViewApi = (p: string, opts?: any) => Promise<any>`。
- 把 13 处 `api: any` 替换为 `api: ViewApi`；`onGo`/`initial*`/`onGoWrongbook` 等字段补基础类型（`onGo?: (v: string, params?: Record<string, unknown>) => void` 等）。
- `graph-view.tsx:29` 的 `props: any` 改 `interface GraphViewProps { api: ViewApi; wsKey: string; statsApi?: ViewApi; onGo?: ... }`。
- 不引入 `api<T>` 泛型、不新增端点 envelope 类型（明确非目标）；保持服务端字段可选降级的现有代码零改动。

## 4. 错误处理与降级

- F1 的 `onOpenBrowser` 保留原 try/catch → `window.open` 兜底（行为等价，仅持有者从组件变回调）。
- F2 的 CSS 为纯增量规则；TestRenderer 无 document 时不注入的既有分支不变（`client.tsx:354 HAS_DOM`）。
- F3 的 `button` 在 `disabled` 时原生不可点，替代原 `onClick: undefined`。
- F4 纯类型改动，`noEmitOnError` 保证不产生半成品 dist。

## 5. 测试策略（守卫前置，先红后绿）

**阶段 0（先红）**——先写守卫并运行，确认它们对当前代码失败：
- `tests/smoke/client-arch.test.mjs` 新增静态断言：
  - G1：`KaogongTabBody` 的 props/inject 返回值中不含 `sidebarRight` service 句柄（正则或 AST 代理：`inject` 返回块含 `onOpenBrowser` 且 `KaogongTabBody` 函数签名不含 `sidebarRight`）。
  - G2：注入 CSS 含 `:focus-visible` 与 `prefers-reduced-motion`。
  - G3：src/client 全局无 `outline:'none'`（允许显式声明豁免注释）。
  - G4：`OptionRow` 以 `<button type="button"` 渲染且含 `aria-pressed`，调用方无 `as any` 绕过。
  - G5：`views/*.tsx` 与 `graph-view.tsx` 中无 `api: any` / `props: any`（Props 类型化）。
- 此刻运行 `npm run test:all` 应出现上述断言失败（证明守卫有效），记录输出作为证据。

**阶段 1（实现后转绿）**：逐项实现 F1–F4，每项后跑针对性守卫；全绿后跑完整门：
- `npm run build`（combo 形态守卫，㊵ 教训：任何直接 tsc 会破坏 combo）。
- `npm run test:all`（loader 17 + vitest 全量，含 render 旅程逐视图点击）。
- render 旅程若因语义按钮/Props 变化假红，按形态锚点同步（C24-4 教训：守卫要跟形态）。

**阶段 2（真实 GUI 实证，用户已选）**：
- 用 `dsh-dev-sandbox` 技能起隔离 profile（token 行取 URL），`agent-browser` 打开 GUI：
  - Tab 键遍历：导航按钮、OptionRow 有可见焦点环（截屏证据）。
  - 系统减弱动效开启后：kg-spin 不旋转（或动画时长≈0）。
  - 深色模式：卡片文字/焦点环/按钮对比可见。
- 证据落 `docs/agents/reviews/` 或研究文档附录（路径在实现时定）。

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| F1 回调化后 `openTab` 行为漂移 | inject 工厂里保留完全相同的 try/catch 与 fallback，GUI 实证点一次「浏览器标签」按钮 |
| F3 语义按钮改变 render 旅程 DOM（role=button 变化） | render 旅程断言按语义更新而非按旧 div 形态；若用户可见行为变化则回退 button 改用 role/tabIndex/onKeyDown 方案 |
| F4 类型改动引发连锁编译错误 | 只改 Props 声明，不改取数逻辑；`tsc --noEmit` 逐步验证；服务端可选字段降级代码不动 |
| 守卫误报（如 G1 正则锚错） | 先红阶段确认每条断言因目标缺陷而红，非因语法误判 |

## 7. 验收清单（PR 模板对应）

- [ ] 研究文档 28 已提交（docs 主题）。
- [ ] 阶段 0 守卫全红输出已记录（证据）。
- [ ] F1–F4 实现完成，守卫全绿。
- [ ] `npm run build` 通过（combo 形态 OK）。
- [ ] `npm run test:all` 全绿（loader + vitest 全量含 render）。
- [ ] 沙箱 GUI 实证三项（焦点环/减弱动效/深色模式）有截屏或文字记录。
- [ ] PR 模板 8 项清单逐项自检（用户确认的验证标准不含独立四评审员报告；如 PR 模板要求则按模板执行，不额外拦门）。
- [ ] PR 标题遵循 Conventional Commits，目标 develop，squash 合并。
