---
title: emoji 图标统一为 SVG 图标系统 · 设计文档
status: current
updated: 2026-12-02
---

# emoji 图标统一为 SVG 图标系统 · 设计文档

> 来源：用户目标「债务闭环」选择 BL-UI-03；研究文档 28 §3 P0-1 + 阶段 A 方案；`ui-ux-pro-max` 的 `no-emoji-icons` / `icon-style-consistent` 硬规则。
> 用户 2026-12-02 逐项确认方案，依据 `brainstorming` 技能形成。

## 1. 目标与范围

**目标**：把 16 个一级/枢纽视图图标从 emoji 改为统一的 SVG 图标（`KgIcon` 组件），接入 `view-registry.ts` 单一事实源，实现跨平台一致、主题跟随（`currentColor`）、屏幕阅读器语义可控。

**现状取证**：
- `view-registry.ts:56-75` 16 个 `icon: <emoji>`（📊🗓⏱📚🎯🗄📕🕸📡🔎📖📦✏️🔷✍️📐）
- 消费点 2 个：`view-registry.ts:99`（`v.icon + ' ' + v.label`）与 `client.tsx:202`（`vm.icon + ' ' + vm.label`）
- 唯一现有 SVG：`client.tsx:223` panel icon；无图标组件基建

**非目标**：视图文件内长尾 emoji（卡片标题/按钮文案，严格口径 304 处）不在本轮范围（研究 28 阶段 A3/A4）；不改服务端；不引入 npm 依赖。

## 2. 分支与提交

- 起点：`develop`（已推 origin/develop 由 PR #21 CI verify 通过；本分支从 develop 切）。
- 分支：`feat/ui-icon-system`（已切）。
- 闭环：设计文档 → 守卫前置（先红）→ 实现 → 转绿 → build + 493 测试 → 评审 → PR 到 develop。

## 3. 实现设计

### 3.1 `src/client/icons.tsx`（新文件）

```tsx
/** 图标语义 key（与 view id 对齐，新增图标须在此登记） */
export type KgIconName = 'dashboard' | 'plan' | 'exam' | 'papers' | 'topics' | 'pool'
  | 'wrongbook' | 'graph' | 'observability' | 'search' | 'method' | 'repos'
  | 'practice' | 'tuxing' | 'essay' | 'huasheng13'

/** 24×24 viewBox、fill:none、stroke:currentColor、strokeWidth:1.75 的 path 表（lucide 风格） */
const KG_ICON_PATHS: Record<KgIconName, string[]> = { /* 16 项 */ }

/** 装饰图标 aria-hidden；语义图标 role=img + aria-label（由调用方给中文名） */
export function KgIcon({ name, size = 15, decorative = true, label }: {
  name: KgIconName; size?: number; decorative?: boolean; label?: string
}) {
  const paths = KG_ICON_PATHS[name] || KG_ICON_PATHS.dashboard  // 未知 key 降级，绝不崩
  return h('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round',
    strokeLinejoin: 'round', 'data-kg-icon': name,
    ...(decorative ? { 'aria-hidden': 'true', focusable: 'false' }
                   : { role: 'img', 'aria-label': label || name }),
  }, paths.map((d, i) => h('path', { key: i, d })))
}
```

**combo 纪律**：
- 新文件放 `views/` 之外（client/ 根白名单 `CLIENT_ROOT_ALLOW` 需加 `icons.tsx`，与 component-registry.ts 同款）——**改用放 `components/primitives/KgIcon.tsx`**（复用已建目录，不改根白名单，降低形态守卫变更面）。顶层名 `KgIcon`/`KgIconName`/`KG_ICON_PATHS` 前缀唯一。
- 零 `import React`：顶部 `declare const h: any`（combo 单作用域，`h` 在 ui-kit 顶层声明），C24-06 纪律。
- 依赖单向：`view-registry.ts` 与 `client.tsx` import `./components/primitives/KgIcon.js`；icons 模块不 import 视图，无环。

### 3.2 `view-registry.ts` 改造

- `ViewMeta.icon: string` → `icon: KgIconName`（`import type { KgIconName } from './components/primitives/KgIcon.js'`，verbatimModuleSyntax 擦除）。
- 16 条 `icon: '📊'` → `icon: 'dashboard'` 等语义 key（与 id 同名或近义）。
- `buildNavGroups()` 返回 `[id, label, iconKey]` 三元组（原 `[id, icon+' '+label]`）。
- `auditViewMeta()` 增「icon ∈ KgIconName」断言（联合类型编译期已保，运行时再加一层防脏数据）。

### 3.3 `client.tsx` 两消费点

- 导航按钮（`:212-215`）：`g.items.map(([id, label, iconKey]) => h('button', ..., h(KgIcon, {name: iconKey, decorative: true}), label))`
- 当前视图徽标（`:201-202`）：`h(KgIcon, {name: vm.icon, decorative: true})` + vm.label
- 顶部标题（`:196`）与 DICTS 中 emoji 文案保持不动（非图标语义）。

### 3.4 无障碍

- 图标在按钮内伴随可见文字 → 装饰性：`aria-hidden="true" focusable="false"`（WCAG 1.1.1）。
- 需要单独表达时 `role="img" + aria-label`（本轮不使用，但 API 保留）。

## 4. 守卫设计（先红后绿）

`tests/smoke/client-arch.test.mjs` 追加：
- `ICON-01`：`view-registry.ts` 的 `icon:` 字段不含 emoji（正则 U+1F300-1FAFF/2600-27BF），且 16 条全有 `icon: 'xxx'`。
- `ICON-02`：`components/primitives/KgIcon.tsx` 存在，含 `export function KgIcon`、`KG_ICON_PATHS` 16 个 key、`aria-hidden`、`role: 'img'`，零 `import React`。
- `ICON-03`：`buildNavGroups()` 返回三元组（源码断言 map 里出现 `[v.id, v.label, v.icon]`）、`client.tsx` 两消费点出现 `h(KgIcon`。
- `ICON-04`：render 旅程断言一级导航按钮含 `svg[data-kg-icon]`（在 `tests/render/papers-journey.test.mjs` 或新的 icon render 测试）。

先跑确认 ICON-01/02/03/04 红，再实现转绿。

## 5. 验证

- `npx tsc --noEmit`（只读）
- `npm run build`（combo 形态 OK）
- `npm run test:all`（**493/493**，含全部 render 旅程）
- 沙箱 GUI 实证：Tab 导航可见图标、深色模式 currentColor 跟随（可选，视图零行为变化时以守卫+测试为准）

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| 新模块进 combo 拓扑序失败 | 放 components/primitives（bundler 递归发现已验证），每步 build |
| icon key 拼错 | KgIconName 联合类型编译期拦；未知 key 降级 dashboard |
| 导航按钮形态变化引发 render 假红 | 锚点按 `data-kg-icon` 属性新增，老断言（按钮文本）保持兼容 |
| EOL 翻转（R27） | 新文件 LF；提交前 numstat 检查 |

## 7. 验收清单

- [ ] 设计文档提交
- [ ] 守卫前置先红（ICON-01..04）
- [ ] KgIcon + 16 path 表实现
- [ ] view-registry icon 改 key + 消费点改造
- [ ] 守卫全绿 + build + 493 测试
- [ ] PR feat/ui-icon-system → develop（CI verify）
