---
title: 42 · AUDIT-02 全栈闭环与 DSH 官方规范对齐审计
status: current
updated: 2026-12-26
---

# 42 · AUDIT-02 全栈闭环与 DSH 官方规范对齐审计

> 审计对象：`dsh-kaogong` 在 v1.53.0 拆分收口后的当前状态（HEAD `32df1ce`）。
> 方法：文档集驱动（BACKLOG / ARCH / UI-GUIDE / DSH-HOST-CAPABILITIES / 研究 41）+ 官方
> 知识库 `dsh-plugin-dev-kb`（快照 `e018ed8`，2026-12-25）+ 真机 / 沙箱实测 + 真实产物直测。
> 纪律：每条结论带文件:行号或可复现命令；只收「当前真实存在」的缺口，不重复已闭环项。

## 1. 审计基线

| 项 | 实测 |
|---|---|
| 分支 | `feature/AUDIT-02-fullstack-closure`（从上一轮 HEAD 切出；旧分支 `refactor/SPLIT-01-*` 因 pre-push 分支名规则不合规——`BRANCH_RE` 只认 `feature/<ISSUE>-<slug>` / `release/vX.Y` / `hotfix/*`） |
| build | `npm run build` 0 error TS；combo 72 模块，`assert-combo` OK |
| 测试 | `npx vitest run` **120 文件 / 1018 测试全绿**（含新增 8 条守卫） |
| 文档门 | `docs:check`（84 篇）/ `facts:check` / `docs:api:check`（83 端点）/ `facts:sync:check` 全绿 |
| 体量 | `eff>600 = 0`；`eff>400 = 5`（poolApi 576 / graph-physics 562 / graph-engine 445 / poolSourceImpls 425 / client.tsx 406 —— 均在可接受区，无新增） |
| 宿主版本 | 桌面 0.3.0-rc.5（app.asar 实测）· CLI `_dshcli` 0.3.0-rc.2 · KB 最新到 0.4.0-alpha.1 |

## 2. DSH 官方规范对齐（升级指南 v0.3.0-rc.2 → v0.4.0-alpha.1 逐条核对）

| 变更 | 影响面 | 本插件 | 结论 |
|---|---|---|---|
| `cordis-associate-colon`：关联服务键名 `:` 替代 `.`（兼容期仍接受旧 `.`） | inject / ctx.inject / ctx.get 等键名 | grep `remote.` / `connection.authentication` / `uiSession.` 全仓 **0 命中**；插件只用 `tools` / `webServer` / `sessions` 等非关联键 | ✅ 无需迁移 |
| `cordis-event-options`：`ctx.on()` 第三参不再接受布尔值 | 事件监听 | 插件零 `ctx.on(...)` 三参布尔用法 | ✅ 无需迁移 |
| `tool-registry-selector`：移除 tool-presentation，改直接挂注册表 | 自定义 preset/插件挂载 | 插件只 `ctx.tools.register`（`inject: ['tools']`），不挂注册表 | ✅ 无需迁移 |
| 其它（exec-host / session-persistence / budget / forge / credentials / cua 坐标等） | 仅相关子系统 | 插件不触及 | ✅ 不适用 |
| **`tools.md`：`execute(args, exec)` 必须 observe/forward `exec.signal`** | Host 工具 | 6 工具全部 `execute(args)` 无 exec、内部固定 8s/15s 超时 | ❌ **真实缺口 → 已修（§3.1）** |
| `tools.md`：`output: {schema, render}` / `presentCall/presentResult` total 纯函数 / `ContentBlock[]` | Host 工具契约 | 已是 `output: textOutput` + `kgTextBlock` 数组；`isConcurrencySafe` 未声明（默认独占，保守=安全） | ✅ 合规（不并发）。`isConcurrencySafe` 可选增强，不阻塞 |

> 说明：宿主运行时仍接受旧 `.` 键名（过渡兼容层），因此上述两项 Cordis 变更即使插件将来引入关联键也必须用 `:`。

## 3. 本轮修复（全部带守卫 + 变异验证）

### 3.1 HOSTC-12 · 工具取消不被转发（官方 `exec.signal` 契约）

- **现状**：`src/host/index.ts` 6 个工具全部写成 `async execute(args)`；`callApi` 固定 `AbortSignal.timeout(8000)`（`kaogong_ai_essay_review` 另有 15s 超时）。
- **影响**：用户在宿主里取消/中止时，工具主体**仍阻塞到本地超时**，且返回的结果看起来像「服务未就绪」的正常降级——取消被吞成假故障；宿主则一直等该调用 settle。
- **修法**：
  1. 6 个 execute 改签名 `(args, exec?)`，把 `exec` 透传进 `callApi(path, ws, exec)` 与 essay 的 `fetch`；
  2. `kgSignal(exec, ms)` = `AbortSignal.any([exec.signal, AbortSignal.timeout(ms)])`（无 exec 时退回纯超时，向后兼容）；
  3. catch 中 `kgRethrowIfCancelled(exec, e)`：`exec.signal.aborted` 时原样抛出，让宿主记录 `AbortError / ABORTED`。
- **验证**：`tests/unit/tool-cancellation.test.mjs` 5 条（静态签名/转发/放行判据 + 行为级慢网取消 + 无 exec 兼容 + 降级形状防御）。
  - 行为实测：80ms 后 abort → **82ms 以 `AbortError('caller cancelled')` 收敛**（旧实现要等 8s）。
  - **变异验证**：把 `kgSignal` 退回纯超时 → 2 条红（HOSTC-12a 静态 + HOSTC-12c 得 `TimeoutError` 且耗时 10.7s）。

### 3.2 AUDIT-02 · 统一响应安全头缺失

- **现状**：两条通道（同源 `attachWebRoute` / 独立端口 `buildHttpServer`）响应只带 `Content-Type/Encoding/Cache-Control`，零防滥用头（grep `X-Content-Type-Options|X-Frame-Options|Referrer-Policy` = 0 命中）。
- **影响**：纵深不足——(a) 图片端点可返回 svg/二进制，无 `nosniff` 时浏览器可能嗅探类型；(b) 任何本地网页可 `<iframe>` 嵌入只读响应做点击劫持；(c) 跨源跳转 Referer 可能带出带 token 的 URL；(d) 本地 API 可被跨源页面作资源加载。
- **修法**：`shared/media.ts` 新增 `KG_SECURITY_HEADERS`（**跨端唯一事实源**）：
  `X-Content-Type-Options: nosniff` · `X-Frame-Options: DENY` · `Referrer-Policy: no-referrer` · `Cross-Origin-Resource-Policy: same-origin`。
  - `httpTransport.applySecurityHeaders(res)` 在两个通道 handler 入口调一次（覆盖早期 4xx/204 分支）；
  - `sendBody` 的压缩/未压缩/文本响应与 `pipeFileToResponse` 的图片流均带；
  - 不设 CSP（JSON API 无 HTML 文档，CSP 无意义且可能误伤宿主内联渲染）。
- **验证**：`tests/unit/security-guards.test.mjs` 追加 SEC-HEADER-01/02/03（单一事实源·sendBody 各分支·真实 HTTP 200 JSON 与 404 文本响应实测均带四头）。
  - 真实独立端口实测：`/api/status` 200 与 `/nope` 404 均带 `nosniff/DENY/no-referrer/same-origin`。
  - **变异验证**：删除两处 `applySecurityHeaders(res)` → SEC-HEADER-01 红（`expected 0 to be >= 2`）。

### 3.3 UI-GUIDE §六 · 文档标识符被剥空（历史损伤）

- **现状**：`docs/agents/UI-GUIDE.md:70-77` 多处反引号内标识符为空——「优先消费 （单端点）」「内置 cancelled 防御 +  收敛」「React 经  获取」「主源错误进 、」。git 历史（`e10d760` 首次写入时）已是空——某次批量替换剥掉了反引号内容。
- **修法**：按 `src/client/hooks/*.ts` 源码恢复：`useApiData` / `useApiMany` / `err`+`errMeta` 收敛 / React 经 `ui-kit` 获取；并把「迁移进度」更新为当前事实（hooks 已被 10 个 client 文件消费；手写 cancelled 只剩 3 处合法例外）。
- **验证**：`docs:check` C1–C7 通过；`grep -nE '优先消费\s+（|\u7ecf\s+\u83b7\u53d6'` 无命中。

### 3.4 img.test.mjs 三条「恒真跳过」假绿守卫（AUDIT-02 附带发现）

- **现状**：`tests/smoke/img.test.mjs` 的 `SMOKE-C23-03` / `SMOKE-IMG22-03` / `SMOKE-IMG22-04` 都先调**已退役的 `/api/naoku/status`**（cycle-62 退役，实测 404 `{code:'UNKNOWN_API'}`），随后 `if (!nk22.ready) return expect(true).toBe(true)` —— `ready` 恒 `undefined` → 三条**永远在打恒真断言**，从未覆盖材料覆盖率 / kgimg 占位 / 图片 200。
- **修法**：三条全部改走真实在役的统一池端点 `/api/pool/questions?source=naoku&module=…`；字段按池出站形状（材料 = `groupMaterial`，占位 = `stem/analysis` 的 `kgimg://`）；去掉恒真跳过，改为**显式 fail-fast 给原因**（池未就绪须报错）。
- **验证**：`npx vitest run tests/smoke/img.test.mjs` 11/11 通过，三条真实执行（不再走跳过分支）。
- **全量毒化复核**：把全仓 11 个测试文件的 `expect(true).toBe(true)` 临时替换为必失败断言后跑 smoke → **97/97 通过**，说明其余跳过分支在当前有数据环境下**一次未触发**（属 CI 无数据时的诚实降级，非假绿）；已恢复原文件。

### 3.5 BL-SEC-07 · 图片 src 协议白名单（顺手闭环）

- **现状**：`RichText.tsx`（题目富文本）与 `huasheng13-md.tsx:hs13Inline`（方法论 Markdown）把 `![alt](src)` 的 src 原样放进 `<img src>`（只对 `kgimg://` 改写）。React 不做 innerHTML 故无 XSS，但可加载任意外部 URL（追踪像素/外链资源），与「纯本地离线」不符。
- **修法**：`src/shared/media.ts` 新增 `kgIsSafeImageSrc(raw)`（**跨端唯一事实源**，与 `IMAGE_MIME`/`KG_SECURITY_HEADERS` 同处）：先剥空白与 C0/C1 控制字符（防 `java\tscript:` 绕过）→ 拒协议相对 `//evil`、反斜杠伪装 → 有 scheme 只放行 `kgimg` / `http` / `https` / `data:image/<png|jpeg|gif|webp|avif|svg+xml>`；无 scheme 视为相对·同源路径放行。两处渲染器对拒绝的 src **不生成 `<img>`**，原样当文本保留（不丢内容、不放行外部资源）。
- **验证**：`tests/unit/img-src-whitelist.test.mjs` 3 条（放行 11 种真实形态 / 拒绝 16 种伪协议与外链 / 两处渲染器消费唯一事实源且定义只有一处）。**变异验证**：把 scheme 分支放宽为「任何 scheme 都放行」→ `SEC-IMGSRC-02` 红（`javascript:` 被放行）；恢复 → 3 绿（注：首版变异写成恒 return true 导致 TS 不可达报错、dist 未更新 → 测试读旧产物假绿；已改编译通过的变异复验）。受影响 render/smoke 97 条 + 全量 **121 文件 / 1021 测试** 绿。

## 4. 核实后「已决策不做 / 记录」的项

| 项 | 结论 |
|---|---|
| **MA-10** `cache.snapshot()` 零消费 | 已在 41 §8 决策「保留为可选能力 + 修正误导文档」；本轮复核不变 |
| **BL-API-11** `/api/questions` 无 source/kadian | 复核：练习主链路已（cycle-46）切到 `/api/pool/questions`（本就支持 source/kadian/category/has）；`/api/questions` 仅剩兼容 + SRS 回炉（`sort=srs`）。故**扩展 `/api/questions` 无实际消费方** → 决策「不扩展，保持兼容面」；研究 12 口径已澄清 |
| **DSH 0.4 Cordis 变更** | 插件零命中受影响 API，不改代码；不限制宿主上界仍成立（engines.dsh 仅下界 `>=0.2.3-alpha.1`） |
| 其余 `expect(true).toBe(true)` 跳过点（~30 处） | 毒化实验证明当前环境无一触发；属 CI/无数据环境的诚实三态，保留 |
| `isConcurrencySafe`（官方可选元数据） | 工具全部只读本地 HTTP、不共享可变状态，当前默认独占 = 保守安全；未声明不构成缺口（可选增强） |

## 5. 本轮未做 / 后续候选（登记到 BACKLOG）

- **naoku.ts 退役查询面死代码**：`/api/naoku/*` 退役后 `naokuReady/naokuStatus/naokuStats/naokuQuestions/searchKadian/searchQuestionsByStem/questionsByKadian/papersByCategory/categoryList/open/initNaoku` 在 `src/` 中零调用；同文件内 `ensureDb` 与 `ensureNaokuDb` 逐字重复。仍被使用的是 `ensureNaokuDb`（poolSourceImpls 摄入）与 `resetNaoku`（host cleanup）。→ 登记 **BL-SPLIT-03**（下轮按守卫同波次删除/收敛，避免一次删太多牵动 img 静态断言）。
- **客户端 `RichText` / `hs13Inline` 图片 src 无协议白名单**（**已在本轮顺手闭环 → BL-SEC-07 ✅**）：`![](src)` 原样进 `<img src>`（React 不执行 javascript: 但仍可加载外部 URL）→ `shared/media.ts:kgIsSafeImageSrc` 唯一事实源（放行 kgimg/http(s)/data:image/相对·同源；拒伪协议/协议相对/反斜杠伪装；先剥空白控制字符），两处渲染器对拒绝 src 不生成 `<img>`；守卫 `tests/unit/img-src-whitelist.test.mjs` 3 条 + 变异验证（scheme 放宽 → 红）；受影响 render/smoke 97 条 + 全量 **121 文件 / 1021 测试** 绿。
- **`BL-UI-04` / `BL-UI-13` / `BL-DATA-02` / `BL-REL-03`**：状态未变（P2 增强/外部依赖），不在本轮范围。

## 6. 沙箱与真机验证记录（2026-12-26）

- **沙箱**：`node _dshcli/.../bin.js --profile sb-kaogong --port 3181 --no-open` 启动成功，日志 `[dsh-kaogong] Host 插件已加载 (1.52.0)` / `宿主同源路由已挂载: /kaogong/*` / `学习平台就绪: http://127.0.0.1:8400`；测试后已停止（pid 20952），3181/8400 端口已释放。
- **独立端口 8400**：`/api/status` 200 且带齐四头（`X-Content-Type-Options: nosniff` · `X-Frame-Options: DENY` · `Referrer-Policy: no-referrer` · `Cross-Origin-Resource-Policy: same-origin`）；`/api/pool/status` 200 带 nosniff。
- **宿主同源 3181**：带 token cookie 请求 `/kaogong/api/status` → `HTTP/1.1 200 OK` 且四头同样齐备（证明两条通道都生效）。
- **Playwright 真机 GUI**（headless Chromium，1440×900，token URL）：「考公学习」入口点击后仪表盘正常渲染（16/16 资源、121 累计答题、各模块掌握度、资源总览），**0 个 console error / pageerror**；截图 `_tmp/verify-audit02/gui-after.png`。
- **Loader e2e**：`node tests/e2e/loader.test.mjs` **21/21** 通过；`npm run build` 0 error TS，combo 72 模块 OK。
- **文档闸**：`docs:check`（**85 篇**，含新报告 42）/ `facts:check` / `docs:api:check`（83 端点）/ `facts:sync:check` 全绿。

## 7. 诚实边界

- DSH 官方 KB 为 master 快照（0.4.0-alpha.1）；桌面实装为 0.3.0-rc.5。工具 `exec.signal` 的转发在 vitest 行为级（fake exec + 真实 abort 信号）与 loader e2e 通过；宿主 0.3.0-rc.5 实际把 exec 第二参传入的行为由宿主调度器负责（官方 tools.md 契约），本级未能直接驱动宿主模型回合。
- 全量 vitest 毒化实验只覆盖 `tests/smoke` 的 11 个文件（97 测试）；其余测试目录无 `expect(true).toBe(true)` 跳过形态。
- `isConcurrencySafe` 未声明（默认独占）；naoku.ts 死代码只登记不修（BL-SPLIT-03）。RichText/hs13Inline src 白名单已闭环（BL-SEC-07 ✅）。
