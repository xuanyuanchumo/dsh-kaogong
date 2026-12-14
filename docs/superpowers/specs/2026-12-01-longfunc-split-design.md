---
title: NativeObsView 长函数拆分 · 设计文档
status: current
updated: 2026-12-01
---

# NativeObsView 长函数拆分 · 设计文档

> 来源：用户目标 P1「长函数拆分与内聚/DRY」+ 研究 28 §10.3；用户 2026-12-01 确认「仅拆 NativeObsView」「只拆纯展示子块，NativePapersView 因 40+ 耦合 state 另议」。
> 本设计经用户逐项确认，依据 `brainstorming` 技能形成。

## 1. 目标与范围

**目标**：把 `NativeObsView`（`src/client/views/obs-view.tsx:751-1223`，472 行）中的**无状态纯展示子块**外提到 `views/obs-parts.tsx`，建立 `*-parts.tsx` 辅助层与单向依赖范式，**零行为变化**。

**实际收益（如实记录，2026-12-01）**：主函数跨度 481→474 行（仅 -7），文件总行 1231→1203。本轮是**建立分层范式 + 小步外提**，并非「把 472 行降到 200 行」——后者需传 15+ props 的大块外提，风险与收益不匹配，已在 §1 明确排除。后续若要实质降行数，需按 P1 的 BL-UI-04 单独立项。

**证据与裁决**：
- 主函数现状：12 个 `useState`（`:753-764`）+ 8 个已抽子组件（`ObsGlassCard/ObsQuantCards/ObsFlowChart/...`）——作者已在局部践行拆分。
- 全块外提（能力对账表 :1072-1131）需传 15+ props（`rows/viewRows/filter/setFilter/onlyProblems/triFilter/sortHead/lamps/th/td/declared/consumed/...`），**收益低于风险**，不采用。
- **纯展示子块**无 hook、props 少、依赖可枚举，是本轮唯一外提对象。

**非目标**：NativePapersView（40+ 耦合 state）、色值收敛（BL-UI-04 剩余）、emoji 图标、任何服务端改动。

**二次取证后的范围收缩（2026-12-01 读源码）**：原计划的 `sortHead`/`lamps` 经核实是**带闭包依赖的函数**（`sortHead` 依赖 `doSort`+`setSortKey`/`setSortAsc`；`lamps` 依赖闭包 `lamp`），外提需传行为回调，反而增加耦合——**移出本轮范围**。本轮只外提两个真正无依赖的纯展示块：`ObsGlassCard`（:100-110，13 行）与 `ObsSlowEndpoints`（:1132-1140，9 行）。降级为「小步、零风险、可验证」的正确粒度。

## 2. 分支与提交

- 起点：`develop`（当前 1.38.0、工作区干净）。
- 新分支：`feature/ui-longfunc-split`。
- 提交：守卫前置（先红）→ 外提实现 → 守卫转绿 → 全量验证 → 文档收口。

## 3. 外提清单（逐块，含精确行号与 props）

### 3.1 `ObsGlassCard` — 玻璃卡片容器（:100-110，13 行）

现状：`function ObsGlassCard(props)`，纯展示、无 hook、仅依赖 `OBS_GLASS` 样式常量与 `h`。它被 `NativeObsView` 内 10 处调用（:982-1201），无其他 Obs* 子组件引用（已 grep 核实）。

外提：`OBS_GLASS` 常量（:21）与 `ObsGlassCard`（:100-110）一并迁到 `views/obs-parts.tsx`（obs-parts 顶部 `import { h } from '../ui-kit.js'`）；obs-view 改为 `import { OBS_GLASS, ObsGlassCard, ObsSlowEndpoints } from './obs-parts.js'` 并删除这两个旧定义。取证：`OBS_GLASS` 在 obs-view 内被 :172 等多个子组件使用（全在本文件），迁走后 obs-view 从 obs-parts 单向 import，无环、DRY 成立。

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
- `SPLIT-01`：`src/client/views/obs-parts.tsx` 存在、含 `ObsGlassCard`/`ObsSlowEndpoints` 两个 export、零 hook、零 `import React`。
- `SPLIT-02`：`obs-view.tsx` 不再定义 `ObsGlassCard`/`OBS_GLASS`，改为从 `./obs-parts.js` import（结构断言，不锚定行数——行数目标已在本轮范围收缩后放弃）。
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
| 守卫锚定行数脆弱 | SPLIT-02 改用结构断言（定义迁移 + import 存在），不锚定行数（C24-4 教训） |

## 7. 验收清单

- [ ] 设计文档提交。
- [ ] 守卫前置先红（SPLIT-01..03）。
- [ ] ObsGlassCard/ObsSortHead/ObsStatusLamps/ObsSlowEndpoints 外提到 obs-parts.tsx。
- [ ] obs-view 主函数行数下降（实测 481→474）、行为零变化；大块外提（目标 <200 行）明确不在本轮范围，登记 BL-UI-04。
- [ ] 守卫全绿 + build combo OK + 482/482 全绿。
- [ ] PR（本地 squash 回 develop，用户暂不发布）。
