---
title: hooks 内聚收敛与对比度修复 · 设计文档
status: current
updated: 2026-12-04
---

# hooks 内聚收敛与对比度修复 · 设计文档

> 来源：用户目标债务 BL-UI-05 + 用户 2026-12-04 明确要求「所有 hooks 相关内容都在 hooks 文件夹内维护」。
> 研究文档 28 §8.1/§10 双轨治理；分支 feature/UI-05-hooks-contrast（Git Flow 完整版）。

## 1. 目标与范围

**目标**：把散落在 hooks/ 之外的自定义 hook 收敛到 `src/client/hooks/`，使 hooks/ 成为唯一 hook 归属层；顺带修复暗色 `--text-faint` 对比度。

**取证**：
- hooks/ 已有 `useApiData`（零消费）、`useApiMany`（plan-view 1 处）
- 散落 2 个：`client.tsx:72 useChannel`（通道探测）、`study-view.tsx:33 useKgMem`（记忆钩子）
- 暗色 `--text-faint=${dark ? '#64748b' : C_MUTED}`（client.tsx:403）—— `#64748b` 对深底约 4.0:1 < WCAG AA 4.5:1

**非目标**：字号 ≤11px（365 处）不动，登记 BACKLOG；不删除 useApiData（保留作新增代码范式，双轨文档改述为「hooks 层统一归属」）。

## 2. 语义等价外提（遵循 cycle-13 固定拆法）

### 2.1 `hooks/useChannel.ts`
- 从 client.tsx:72-96 原样外提，依赖 `MOUNT_PATH`/`APP_NAME`/`PORTS`/`React` 从 `../ui-kit.js` import。
- 顶层名 `useChannel` 前缀合规（hooks/ 内唯一）。
- client.tsx 删原定义，改 `import { useChannel } from './hooks/index.js'`。

### 2.2 `hooks/useKgMem.ts`
- 从 study-view.tsx:33-57 原样外提，依赖 `React` 从 `../ui-kit.js`，`ViewApi` 用 `import type`（verbatimModuleSyntax 擦除）。
- study-view.tsx 删原定义，改 import。

### 2.3 `hooks/index.ts` barrel
- 增加 `import { useChannel } from './useChannel.js'` / `useKgMem`，`export { useApiData, useApiMany, useChannel, useKgMem }`。
- 保持 import + 独立 export 形态（C29 export-from 纪律，守卫锁定）。

### 2.4 对比度修复
- `client.tsx:403` 暗色 `--text-faint` 值 `#64748b` → `#94a3b8`（对 `#232324` 深底约 5.3:1，达 AA）。亮色分支 `C_MUTED`(#94a3b8) 不变。

## 3. combo 纪律

- 两个新 hook 只 `import { React, MOUNT_PATH, APP_NAME, PORTS } from '../ui-kit.js'`（唯一 require 纪律 C24-06）。
- `import type { ViewApi }` 类型导入（verbatimModuleSyntax 擦除）。
- 零 `import React from 'react'`；bundler 递归扫 hooks/ 子目录已验证。

## 4. 守卫设计（先红后绿）

`tests/smoke/client-arch.test.mjs` 追加：
- `HOOK-01`：`hooks/useChannel.ts` / `hooks/useKgMem.ts` 存在，含 `export function useXxx`，零 `import React from 'react'`。
- `HOOK-02`：`hooks/index.ts` barrel 导出四个 hook（含 useChannel/useKgMem），保持 import+独立 export 形态（原 SEC 守卫扩展）。
- `HOOK-03`：`client.tsx` / `study-view.tsx` 不再定义 `function useChannel` / `function useKgMem`，改为从 hooks/index.js import。
- `HOOK-04`：暗色 `--text-faint` 不再用 `#64748b` 作深色值（对比度 AA）。

先跑确认全红再实现。

## 5. 验证

- `npx tsc --noEmit` / `npm run build`（combo OK）/ `npm run test:all`（全绿）
- render 旅程重点：主面板通道探测（useChannel 迁移后仍能挂载）、记忆横幅（useKgMem 迁移后行为不变）

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| useChannel 依赖闭包常量 | 从 ui-kit import（MOUNT_PATH/APP_NAME/PORTS 已 export） |
| useKgMem 的 ViewApi 类型丢失 | import type 擦除，运行时无影响 |
| hook 迁移引发 R9 hook 数变化 | 原样外提，hook 序列不变；render 旅程兜底 |
| EOL 翻转 | 脚本 newline='' 保持；numstat 检查 |

## 7. 验收清单

- [ ] 设计文档提交
- [ ] HOOK-01..04 守卫先红
- [ ] 2 hook 外提 + barrel + 消费点改造
- [ ] 对比度修复
- [ ] 守卫全绿 + build + 全量测试
- [ ] 评审 + PR（feature/UI-05-hooks-contrast → develop）
