---
title: NativeObsView 长函数拆分 · 设计文档
status: current
updated: 2026-12-01
---

# NativeObsView 长函数拆分 · 设计文档

> 来源：用户目标 P1「长函数拆分与内聚/DRY」+ 研究 28 §10.3；用户 2026-12-01 确认「仅拆 NativeObsView」「只拆纯展示子块，NativePapersView 因 40+ 耦合 state 另议」。
> 本设计经用户逐项确认，依据 `brainstorming` 技能形成。

## 1. 目标与范围

**目标**：把 `NativeObsView`（`src/client/views/obs-view.tsx:751-1223`，472 行）中的**无状态纯展示子块**外提到 `views/obs-parts.tsx`，降低主函数行数与认知负担，**零行为变化**。

**证据与裁决**：
- 主函数现状：12 个 `useState`（`:753-764`）+ 8 个已抽子组件（`ObsGlassCard/ObsQuantCards/ObsFlowChart/...`）——作者已在局部践行拆分。
- 全块外提（能力对账表 :1072-1131）需传 15+ props（`rows/viewRows/filter/setFilter/onlyProblems/triFilter/sortHead/lamps/th/td/declared/consumed/...`），**收益低于风险**，不采用。
- **纯展示子块**无 hook、props 少、依赖可枚举，是本轮唯一外提对象。

**非目标**：NativePapersView（40+ 耦合 state）、色值收敛（BL-UI-04 剩余）、emoji 图标、任何服务端改动。

## 2. 分支与提交

- 起点：`develop`（当前 1.38.0、工作区干净）。
- 新分支：`feature/ui-longfunc-split`。
- 提交：守卫前置（先红）→ 外提实现 → 守卫转绿 → 全量验证 → 文档收口。

## 3. 外提清单（逐块，含精确行号与 props）

### 3.1 `ObsSortHead` — 表头排序按钮（:895-901）

现状：`const sortHead = (key, label) => h('th', {...})`，依赖 `sortKey`、`sortAsc`、`setSortKey`、`setSortAsc`、`th` 样式常量。

外提为：
```tsx
// views/obs-parts.tsx
export function ObsSortHead({ sortKey, sortAsc, onSort, th, k, label }: any) {
  const active = sortKey === k
  return h('th', { key: k, style: th },
    h('button', {
      onClick: () => onSort(k),
      style: { ... },
      'aria-label': '按 ' + label + ' 排序',
    }, label + (active ? (sortAsc ? ' ↑' : ' ↓') : '')))
}
```
主函数改：`const sortHead = (k, label) => h(ObsSortHead, { sortKey, sortAsc, onSort: toggleSort, th, k, label })`（保留一层薄封装，JSX 调用点零改动）。`toggleSort` 为现有 setter 组合（:863 附近的排序逻辑，直接内联为回调）。

### 3.2 `ObsStatusLamps` — 三态灯（:903-910）

现状：`const lamps = (r) => h('span', {...})`，纯函数、仅依赖 `r` 与 `G_TAG` 样式。

外提为：
```tsx
export function ObsStatusLamps({ row }: any) {
  // 原样复制 :903-910 的三段 span（unconsumed/orphan/active 三态）
}
```
主函数改：`const lamps = (r: any) => h(ObsStatusLamps, { row: r })`。

### 3.3 `ObsSlowEndpoints` — 慢端点 TOP 卡片（:1132-1140，9 行）

现状：`topSlow.length ? h(ObsGlassCard, {...topSlow.slice(0,6).map(...)}) : null`，依赖 `topSlow`、`maxP95`、`ObsGlassCard`、`Bar`。

外提为：
```tsx
export function ObsSlowEndpoints({ topSlow, maxP95 }: any) {
  if (!topSlow || !topSlow.length) return null
  return h(ObsGlassCard, { title: '🐌 慢端点 TOP（p95 降序）', accent: '#f59e0b' },
    /* 原样复制 :1133-1139 的 map 渲染 */)
}
```
主函数改为一行：`h(ObsSlowEndpoints, { topSlow, maxP95 })`。

### 3.4 combo 纪律（不可违反）

- 新文件 `views/obs-parts.tsx` 顶层名必须前缀 `Obs*`（全局唯一，禁止裸词，教训⑨）。
- 与 ui-kit 的依赖：`h` 从 `'../ui-kit.js'` import（ui-kit 已 `export const h`，views 同层可用）；**不得 `import React`**（C24-06 唯一 require 纪律）；`ObsGlassCard`/`Bar`/`G_TAG`/`G_BTN` 从 `'../ui-kit.js'` 与 `'./obs-view.js'` 取用——注意 `ObsGlassCard` 定义在 obs-view.tsx，会形成 `obs-view → obs-parts → obs-view` 环！**正解**：把 `ObsGlassCard` 也一并迁到 `obs-parts.tsx`（它是纯展示卡片，无 hook），obs-view 改为从 obs-parts import；这样依赖单向 `obs-view → obs-parts`，无环。
- 早退规则（`ObsSlowEndpoints` 的 `if (!topSlow) return null`）在该组件**所有 hooks 之后**——该组件零 hook，天然满足（C24-2）。

## 4. 守卫设计（先红后绿）

在 `tests/smoke/client-arch.test.mjs` 追加：
- `SPLIT-01`：`src/client/views/obs-parts.tsx` 存在、含 `ObsSortHead`/`ObsStatusLamps`/`ObsSlowEndpoints` 三个 export、零 hook、零 `import React`。
- `SPLIT-02`：`obs-view.tsx` 的 `NativeObsView` 函数体行数 < 400（拆分前 472，目标约 430——谨慎设阈值，只验证「确实变短」）。
- `SPLIT-03`：无环——`obs-view.tsx` 不再定义 `ObsGlassCard`（已迁），改为 import；`obs-parts.tsx` 不 import `obs-view`。

先跑确认全红（文件不存在），再实现转绿。

## 5. 验证

- `npx tsc --noEmit`（只读、无 combo 污染）。
- `npm run build`（combo 形态 OK）+ `npm run test:all`（482/482，含 obs-journey 真实点击旅程逐区块断言）。
- render 旅程重点：`obs-journey` 的能力对账表排序、三态灯、慢端点卡片渲染断言保持绿。

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| ObsGlassCard 迁移形成环 | 一并迁到 obs-parts，obs-view 单向 import（§3.4） |
| 排序按钮语义变化（aria-label 新增） | 只加 aria-label，不改 onClick 行为；render 旅程验证点击排序 |
| EOL 翻转（R27） | 新文件 LF（当前仓库统一 LF，.gitattributes 固化）；提交前 numstat 检查 |
| 行数阈值守卫误判 | SPLIT-02 阈值设宽松（<400），只防「完全没拆」不制造脆弱断言 |

## 7. 验收清单

- [ ] 设计文档提交。
- [ ] 守卫前置先红（SPLIT-01..03）。
- [ ] ObsGlassCard/ObsSortHead/ObsStatusLamps/ObsSlowEndpoints 外提到 obs-parts.tsx。
- [ ] obs-view 主函数 < 400 行，行为零变化。
- [ ] 守卫全绿 + build combo OK + 482/482 全绿。
- [ ] PR（本地 squash 回 develop，用户暂不发布）。
