---
title: 前端组件树统一收敛 · 设计文档
status: current
updated: 2026-11-30
---

# 前端组件树统一收敛 · 设计文档

> 来源：用户要求「前端框架统一收敛为一个完整的界面组件树（不能孤立，可收纳，可复用的组件工厂，项目原有界面组件统一进行收敛和重构）」。
> 事实基线：`docs/research/28` §10.2（ui-kit 职责稀释）、组件盘点（80 个组件 / 12 文件 / 已有前缀体系但无统一注册表）。
> 本设计经用户逐项确认（工厂形态=分层目录+注册表、覆盖=全部 80 登记但视图零改动、目录=保留 views/question 域仅新增 components/、分支=develop→feature/ui-component-tree、验证=build+test:all），依据 `brainstorming` 技能形成。

## 1. 目标与范围

**目标**：把 80 个散落组件收敛为一棵**可收纳、可复用、有单一事实源**的组件树——物理分层（components/ 收纳基建与复合组件）+ 逻辑注册（component-registry.ts 登记全部组件，工厂按 key 取用），**视图零改动**。

| 维度 | 现状 | 目标 |
|---|---|---|
| 物理组织 | ui-kit.tsx 356 行混装 14 组件 + 12 常量；基建/复合/业务混在一起 | components/primitives/ + composites/ 分层收纳；views/question 域保留 |
| 逻辑组织 | 无组件目录，复用靠 import 记忆前缀 | component-registry.ts 单一注册表，按 primitive/composite/domain 分层，工厂 `resolveComponent(key)` |
| 消费方式 | 视图直接 import（已验证，不动） | 保持直接 import；注册表是「目录 + 工厂」而非强制消费路径 |
| 回归面 | 478 测试全绿（P0 后） | 零改动视图 → 478 测试应保持全绿 |

**非目标**（明确排除）：视图内部逻辑改动、P0 修复内容（在独立分支）、路由/注册表架构重做、图标系统（KgIcon 属 P1 另一主题）、引入 React 运行时依赖。

## 2. 分支与提交策略

- 起点：`develop`（已 `git switch develop && git switch -c feature/ui-component-tree`）。
- 与 P0 分支关系：两个 feature 分支同基于 develop，各自 squash 回 develop，互不依赖。
- 提交顺序：
  1. `refactor(ui): 分层目录收敛基建与复合组件（primitives/composites）`
  2. `refactor(ui): ui-kit 改为 import-then-export 门面，视图零改动`
  3. `feat(ui): 组件注册表与工厂（component-registry.ts 惰性登记 47 个导出组件（80 盘点 - 6 entry 壳））`
  4. `test(ui): 组件树守卫 + client-arch 目录白名单同步`
  5. `docs(ui): 组件树设计文档`

## 3. 架构设计

### 3.1 物理分层（components/）

```
src/client/components/
├── primitives/                 # 无业务语义的 UI 原子（复用频率最高）
│   ├── Stat.tsx                # Stat / Bar
│   ├── Card.tsx                # Card
│   ├── RichText.tsx            # RichText（图片/Lightbox 链路）
│   ├── Sparkline.tsx           # Sparkline
│   ├── KgState.tsx             # KgLoad / KgErr / KgEmpty
│   ├── KgChips.tsx             # KgChips + G_BTN/G_CHIP/KV_* 样式常量
├── composites/                 # 跨视图复用的业务复合组件
│   ├── OptionRow.tsx           # OptionRow + optionStyle + DIM_META/DimBlock（判分域）
│   ├── SourceBadge.tsx         # SourceBadge + KG_SOURCE_META
│   └── TagRow.tsx              # TagRow
└── (index.ts? — 不建 barrel，见 §3.3)
```

**判定边界**：
- primitives = 无业务语义、任何视图都能用（Stat/Bar/Card/RichText/Sparkline/KgState/KgChips/ErrorBoundary）。
- composites = 有考公业务语义但跨视图复用（判分组件、出处徽章、标签行）。
- domain（views/question 内的组件）= 绑定单一视图域（NativeXxx/Obs*/Pool*/Hs13*/Rp*/Qw*），**留在原地**（拆散会破坏内聚，且它们已是内聚的视图族）。

### 3.2 门面保持（ui-kit.tsx）

ui-kit.tsx 从「实现地」变为「统一出口门面」：
```typescript
// 唯一 require('react') 仍在此（C24-06 单 require 纪律不变）
const React = require('react')
export const h = React.createElement
export { React }

// 从新分层目录 import，再独立 export（**禁 export-from**，hooks/index.ts:8-12 已验证形态）
import { Stat, Bar } from './components/primitives/Stat.js'
import { Card } from './components/primitives/Card.js'
// ... 全部基建/复合组件
export { Stat, Bar, Card, RichText, Sparkline, KgLoad, KgErr, KgEmpty, KgChips,
         OptionRow, DimBlock, TagRow, SourceBadge, KaogongErrorBoundary }
// 样式常量（G_BTN/KV_TAG/...）与 ViewApi 类型、kgStorage/MOUNT_PATH/entries 等基建继续留在 ui-kit（它们是 shared 基建，不是组件）
```
**关键点**：视图 `import { Stat, Card, OptionRow } from '../ui-kit.js'` 完全不改；bundler 按名去重 + 拓扑序保证实现体只落一次。

**可行性已核实（2026-11-30 读 `scripts/bundle-client.mjs:140-215`）**：
- `visit()` 以 entry 为根 DFS 拓扑排序，依赖模块先落位（`:140-157`）；
- `collectExports()` 剥 `export {A,B}` 为独立 export 行并收集名字（hooks/index.ts:8-12 已验证形态，禁止的是 `export-from` 带源形态）；
- `declOwner` 全局重名防御：同一顶层名只允许一个模块声明（`:192-200`）——原样迁移不重命名即可通过；
- `pick()` 按名去重（`need = list.filter(n => !bound.has(n))`，`:205-208`）：实现名先落位后，门面与视图的 import 变成空/被跳过，直接引用单作用域内已声明的绑定。**门面 re-export 不会造成重复声明**——方案在 combo 约束下成立。

### 3.3 为什么不用 components/index.ts barrel

hooks/index.ts 的 barrel 是 2 个 hook 的小门面；组件有 20+ 个，再套一层 barrel 会增加一个聚合模块（拓扑序更深、重名面更大），且视图已经通过 ui-kit 门面消费，**双门面无收益**。故不建 components/index.ts，注册表工厂直接 import 各分层文件。

### 3.4 组件注册表与工厂（component-registry.ts）

```typescript
export type ComponentLayer = 'primitive' | 'composite' | 'domain'
export interface ComponentEntry {
  key: string           // 语义 key，如 'ui.stat' / 'question.option-row' / 'view.graph'
  layer: ComponentLayer
  module: string        // 模块路径（如 './components/primitives/Stat.js'）——惰性引用，不 import 组件
  exportName: string    // 导出名（如 'Stat'）
  desc: string          // 一句话职责（文档/白盒可读）
}
export const COMPONENT_REGISTRY: ComponentEntry[] = [ /* 47 条纯数据：全部导出 UI 组件（内部子组件/纯样式工具函数不登记，见 §3.4） */ ]
export function resolveComponent(key: string): ComponentEntry | null {
  return MAP.get(String(key || '')) || null   // 返回「模块+导出名」描述，非组件实例
}
export function componentsByLayer(layer: ComponentLayer): ComponentEntry[] { /* 过滤 */ }
export function auditComponentRegistry(): string[] { /* key 唯一、layer 合法、module/exportName/desc 非空 */ }
```

**「组件工厂」语义边界（避免误读，2026-12-02 补记）**：本注册表提供的是**组件目录查询工厂**——`resolveComponent(key)` 返回 `{module, exportName}` 描述对象，供文档/白盒/工具链按 key 定位和检视组件；它**不是**「按 key 实例化组件实例」的运行时工厂（视图仍按既有方式直接 import 组件，这是用户确认的「零改动」前提）。全量登记表若持有组件函数引用会 import 几乎全部视图模块，带来重编译连锁与环风险——2026-11-30 用户明确裁决采用惰性映射，代价是运行时不通过本工厂取组件实例。这个取舍是有意的，评价本方案时应按「目录/检视工厂」而非「依赖注入容器」衡量。

**惰性映射决策（用户 2026-11-30 裁决）**：注册表**不持有组件函数引用**，只登记 `module + exportName` 描述。收益：
- 注册表零 import 组件模块 → **无环风险**（不碰 entry client.js）、**无重编译连锁**（改视图不影响注册表）。
- 维护成本仅为纯数据条目；工厂 `resolveComponent(key)` 返回描述对象，调用方按需 `require(__kgR(module))[exportName]`（combo 环境下惰性取用）。
- 与 `view-registry.ts` 的「组件运行时引用留在 client.tsx」同理：**运行时引用与元数据分离**是本仓库已验证的架构纪律。

**单一事实源纪律**（继承 view-registry.ts）：
- `key` 命名 = `<域>.<语义>`（ui.* / question.* / view.* / obs.* / pool.* / hs13.* / repos.*），与组件前缀体系一致。
- 注册表是**组件目录的唯一事实源**：新增/删除组件必须同步注册表；`auditComponentRegistry()` 提供自检；`C61` 式守卫断言「注册表 key 数 === 盘点组件数」「每个登记表在物理文件可解析」。
- 与 `view-registry.ts` 分工：**view-registry 管「页面路由」，component-registry 管「组件复用」**——两者都是注册表但职责不同，不合并（合并会把 47 个可复用组件塞进 16 视图的元数据里，语义污染）。

### 3.5 守卫同步（client-arch.test.mjs）

- `:92` 的禁 import React 目录白名单加入 `src/client/components/primitives` 与 `src/client/components/composites`（新目录必须同守 C24-06 纪律）。
- 新增守卫：
  - `TREE-01`：components/ 目录只含 primitives/composites 两个子目录，且每个文件是 .tsx。
  - `TREE-02`：ui-kit.tsx 无 `export ... from` 形态（门面必须 import-then-export）；视图的 import 路径不变（抽样断言若干视图仍 `from '../ui-kit.js'`）。
  - `TREE-03`：`auditComponentRegistry()` 返回空；注册表 key 数 = 80（组件盘点基线，随新增组件更新）。
  - `TREE-04`：bundler 重名防御由现有构建保证；新增顶层名沿用前缀+语义（Stat 等既有名从原文件原样迁移，不重命名→零冲突）。

## 4. 错误处理与降级

- `resolveComponent(key)` 未知 key 返回 `null`（不抛错，与 `viewMeta()` 同纪律），调用方按缺省降级。
- 注册表 pure data + pure function，零 IO、零 hook，与 view-registry 同层（client/ 根，C24 白名单需加 `component-registry.ts`）。
- 组件迁移是**逐文件移动**（原样保留实现与导出名），不做行为改写；任何行为变化都在 review 时发现并回退。

## 5. 测试策略

- **迁移前基线**：`npm run build` + `npm run test:all`（478/478）在 P0 完成后已绿——本分支起点即基线。
- **每批迁移后**：`npx tsc --noEmit`（只读、不产 dist，避免 combo 污染）+ 守卫 `TREE-01..04`。
- **全部完成后**：`npm run build`（combo 形态 OK）+ `npm run test:all`（478/478 保持）。视图零改动 → render 旅程应全绿；若假红，说明门面 re-export 漏了某个符号，补齐即可。
- **无需 GUI 实证**：本轮不改变运行时行为（视图代码未动），build + 全量测试即足够（用户确认的验证标准）。

### 3.6 事故记录：class extends React.Component 的 TDZ 约束（2026-11-30 实测）

**事故**：首轮把 `KaogongErrorBoundary`（`class ... extends React.Component`）迁到 `primitives/` 后，11 个 render 旅程 collect 阶段全崩 `Element type is invalid ... undefined`。探针定位真因：`ReferenceError: Cannot access 'React' before initialization` —— 合并产物中 primitives 模块按拓扑序落在 `const React = require('react')`（ui-kit 模块体）**之前**，函数组件的函数体延迟到渲染期才引用 React 故无碍，但 **class 的 `extends` 子句在类定义求值时立即读取 `React.Component`**，触发 TDZ。

**裁决**：**所有 `class extends React.Component` 的组件必须留在 ui-kit.tsx**（与唯一 `require('react')` 同模块），不迁出。函数式组件（含用 `React.createElement` 的 h() 组件）可安全迁移——它们的 React 引用延迟到渲染期。

**守卫**：render 旅程 60 文件全量即为该约束的机器守卫（collect 阶段崩即失败）；本设计文档固化此纪律，避免下次迁移重蹈覆辙。

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| bundler 不认新目录的 import 形态 | 复用 hooks/index.ts 已验证的「import + 独立 export」；每批迁移后 build 验证 |
| ui-kit 门面漏 re-export 某符号 → 视图 import undefined | 守卫抽样 + 全量 render 旅程会立刻暴露；补齐 export 即可 |
| 组件迁移中顶层名冲突（combo 单作用域） | 原样迁移不重命名；bundler 有全局重名防御（构建期响亮失败） |
| EOL 翻转（R27，本会话已踩 3 次） | 脚本按每个文件 HEAD 的实际 EOL 写入；提交前 `git diff --numstat` 检查非整文件改写 |
| 注册表 key 数与盘点数漂移 | TREE-03 守卫固化基线 80；新增组件必须同步登记 |

## 7. 验收清单

- [ ] 设计文档提交。
- [ ] primitives/ + composites/ 分层文件就位，组件实现原样迁移（class extends React.Component 的 ErrorBoundary 例外，留 ui-kit）。
- [ ] ui-kit.tsx 门面化（import-then-export），视图 import 路径零改动。
- [ ] component-registry.ts 惰性登记 47 个导出组件（key→module/exportName 描述，零组件 import），audit 自检通过。
- [ ] client-arch 守卫同步（目录白名单 + TREE-01..04）。
- [ ] `npm run build` combo OK。
- [ ] `npm run test:all` 478/478 全绿。
- [ ] `git diff --numstat` 无整文件 EOL 翻转。
- [ ] PR feature/ui-component-tree → develop（squash）。
