---
title: 色值语义 token 收敛 · 设计文档
status: current
updated: 2026-12-04
---

# 色值语义 token 收敛 · 设计文档

> 来源：用户目标债务 BL-UI-04；研究文档 28 §10 色值硬编码审计；用户 2026-12-04 逐项确认收缩方案。
> 分支模型已按 Git Flow 完整版对齐（`feature/UI-04-color-tokens`，[kb:flows/gitflow@1.0.0]）。

## 1. 目标与范围

**目标**：把客户端**作为 JS 字符串字面量使用**的高频裸 hex 收敛为语义 token，建立单一事实源，使后续调色只需改一处。

**取证（2026-12-04）**：6 个高频色共 354 处（#6366f1×101、#10b981×76、#f59e0b×52、#ef4444×49、#b45309×45、#94a3b8×31），分布 15+ 文件。

**范围边界（用户逐项确认）**：
- ✅ 替换：JS 表达式中的字符串字面量 `'#hex'`（如 `h(Stat,{color:'#6366f1'})`、`statCards` 的 `['#10b981']`）。
- ❌ 保留：`client.tsx` 的 `<style>` 模板字符串与 CSS 变量定义（`--brand:#6366f1` 等）——浏览器 CSS 解析，不经过 JS 变量。
- **零行为变化**：token 值 = 原字面量，逐字节相同。

## 2. 语义映射（单一事实源）

| token | 值 | 语义 |
|---|---|---|
| `C_BRAND` | `#6366f1` | 品牌主色 / 强调 |
| `C_SUCCESS` | `#10b981` | 成功 / 正向指标 |
| `C_WARN` | `#f59e0b` | 警告 / 需关注 |
| `C_DANGER` | `#ef4444` | 错误 / 负向 |
| `C_AMBER` | `#b45309` | 琥珀 / 次级强调 |
| `C_MUTED` | `#94a3b8` | 弱化文字 / 次要 |

## 3. 实现设计

### 3.1 `src/client/ui-tokens.ts`（新文件）

```ts
/** 语义色 token（单一事实源；值 = 原字面量，零行为变化） */
export const C_BRAND = '#6366f1'
export const C_SUCCESS = '#10b981'
export const C_WARN = '#f59e0b'
export const C_DANGER = '#ef4444'
export const C_AMBER = '#b45309'
export const C_MUTED = '#94a3b8'
```

- 顶层名 `C_*` 前缀唯一（combo 单作用域纪律）。
- 零 `import React`、零副作用；纯常量模块，bundler 拓扑序安全。

### 3.2 消费点改造

对每个含 JS 字符串 hex 的文件：
- 加 `import { C_XXX } from '<相对路径>/ui-tokens.js'`
- 将 `'#hex'` 字面量替换为 `C_XXX`（仅 JS 字符串，不动 CSS 模板字符串）。

### 3.3 combo 纪律

- 新模块放 `src/client/` 根 → `CLIENT_ROOT_ALLOW` 需加 `ui-tokens.ts`（与 component-registry.ts 同款，守卫白名单扩展）。
- 或放 `src/client/components/primitives/ui-tokens.ts` 免改白名单——**采用后者**，降低守卫变更面。

## 4. 守卫设计（先红后绿）

`tests/smoke/client-arch.test.mjs` 追加：
- `TOKEN-01`：`components/primitives/ui-tokens.ts` 存在且 6 个 token 值精确匹配。
- `TOKEN-02`：`ui-tokens.ts` 零副作用（只有 `export const C_` 行，无函数/调用）。
- `TOKEN-03`：至少 5 个消费文件 import 了 `ui-tokens.js`（证明真实接线，非空定义）。

**不设「裸 hex 总数下降」断言**——因 CSS 字符串保留，总数下降取决于替换覆盖率，脆弱；改用「token 被真实消费」的结构断言。

先跑确认 TOKEN-01..03 全红，再实现转绿。

## 5. 验证

- `npx tsc --noEmit`
- `npm run build`（combo 形态）
- `npm run test:all`（62 文件 / 498 断言全绿）
- 抽样核对：3 处被替换的 statCard 颜色与 token 值逐字节一致

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| 替换误伤 CSS 模板字符串 | 脚本仅替换 JS 字符串字面量（`'#hex'`），client.tsx 的 `<style>` 块整体跳过 |
| 顶层名撞名 | `C_*` 前缀；bundler 重名防御兜底 |
| EOL 翻转（R27） | 脚本用 `newline=''` 保持原 EOL；提交前 numstat 检查 |
| 测试锚点漂移 | 不锚定具体行号，只断言结构存在 |

## 7. 验收清单

- [ ] 设计文档提交
- [ ] 守卫前置先红（TOKEN-01..03）
- [ ] ui-tokens.ts + ≥5 消费文件接线
- [ ] 守卫全绿 + build + 498 测试
- [ ] 评审 + PR（feature/UI-04-color-tokens → develop，squash）
