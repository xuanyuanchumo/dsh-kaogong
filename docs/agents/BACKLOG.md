---
title: BACKLOG · dsh-kaogong 唯一未完成清单
status: current
updated: 2026-11-26
---

# BACKLOG · dsh-kaogong 唯一未完成清单

> **本文件是本项目「未完成事项」的唯一事实源**（SSOT）。
> 任何"遗留""待办""下一步"只允许登记在这里，禁止散落在报告末尾、issue 评论或对话里。
>
> 规则继承 `dsh-kaogong` 既有纪律 + NearSlot 实践，强制点见 §4。

---

## 1. 编号规则

```
BL-<域>-<两位序号>
```

| 域 | 含义 | 覆盖范围 |
|---|---|---|
| `PROC` | 流程基建 | 分支/钩子/评审/发布流程本身 |
| `DOC` | 文档 | 文档漂移、缺失文档、文档门禁 |
| `TEST` | 测试 | 断言缺口、守卫缺失、回归覆盖 |
| `POOL` | 统一题目池 | `.kaogong.db`、摄入、去重、跨源检索 |
| `API` | 端点与契约 | manifest、端点语义、兼容性 |
| `UI` | 客户端视图 | 视图、交互、主题、降级 |
| `DATA` | 数据源适配 | 16 仓库注册、字段映射、解析 |
| `PERF` | 性能 | 复杂度预算、缓存、响应时延 |
| `SEC` | 安全 | 路径穿越、凭据、注入 |
| `REL` | 发布 | npm、GitHub Release、市场条目 |

- 序号从 `01` 起，**只增不复用**；条目删除时保留编号并标 ❌ 作废。
- 一个条目只描述**一件事**；跨域拆成多条并互相引用。

## 2. 优先级

| 级别 | 判定 | 处理要求 |
|---|---|---|
| **P0** | 阻断使用 / 安全 / 数据损坏 / 发布阻断 | 本轮必须闭合，未闭合不得发布 |
| **P1** | 体验缺陷、完整性缺口、文档失真 | 本轮尽量闭合，可跨轮但必须有进展 |
| **P2** | 优化、增强、卫生 | 空闲时处理，允许长期挂起 |

## 3. 状态与条目结构

**状态仅三态**：⬜ 未开始 · 🟡 进行中 · ✅ 已完成

**每个条目必须包含三要素**（缺一不得登记）：

1. **现状**：问题是什么，附**文件位置 / 端点 / 行号**（可定位）
2. **为何暂缓**（若未开始/进行中）：卡在什么上
3. **验收标准**：**可执行断言**（命令 + 预期输出），不接受"应该没问题"

**完成时**：状态改 ✅，在 §5 完成记录追加一行（编号 / 时间 / 提交 / 验证方式）。**条目不删除**——保留决策轨迹。

---

## 4. 强制点（本文件的规则如何被执行）

| 规则 | 强制点 | 触发时机 |
|---|---|---|
| 变更必须关联 BL 编号 | `scripts/git-hooks/pre-push` → `check-backlog-entry.mjs` | `git push` |
| 条目三要素齐全 | 人工评审（PR 模板勾选项） | PR 创建 |
| 完成必须写完成记录 | 人工评审（PR 模板勾选项） | PR 创建 |
| 未完成项不得只写在别处 | 评审 reviewer-git 检查 | 预审阶段 |
| 逃生门 | `SKIP_BACKLOG_CHECK=1 git push` | 确实无关的变更（如 CI 修复） |

> 逃生门使用必须在 PR 描述里写一句理由——**显式绕过可审计，暗中绕过不可审计**。

---

## 5. 条目清单

### 5.1 P0（阻断）

| 编号 | 事项 | 现状 | 为何暂缓 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| **BL-PROC-01** | 建立 backlog 唯一清单 | 债务散落在 `ROADMAP.md`，且原 `.cycles/tech-debt/backlog.md` 已随 `305c13c` 取消跟踪，实际维护位置失联 | — | 本文件存在；每条在办工作能指到 BL 编号 | ✅ |
| **BL-PROC-02** | git 钩子机器化提交/分支校验 | 无 husky/commitlint；CI 无提交信息校验；Conventional Commits 纯靠自觉 | — | `scripts/git-hooks/` 三钩子生效；违规提交被拒；负向验证通过 | ✅ |
| **BL-PROC-03** | 评审制度化（四员 + 五维 + 定级） | PR #7 实证 4 评审员抓 17 blocker 有效，但流程未落文档、无报告模板 | — | `docs/agents/REVIEW.md` 存在；`reviews/` 目录存在；模板可用 | ✅ |
| **BL-DOC-01** | 修复文档数字漂移 | README badge `437/66`、README 正文 `350/59`、ROADMAP `404`、CLAUDE.md `262` 四处不一致（R25 陈旧文案教训复发） | — | 单一事实源 `docs/facts.json`；`check-facts.mjs` 校验全绿；负向验证通过 | ✅ |
| **BL-TEST-01** | 补「真实 Loader 入口」测试 | smoke 直接 `import dist/server/http.js` 启真实 server（这是真实产物路径 ✅），但 **`dist/host/index.js` 经真实 Cordis Loader 加载的路径完全无覆盖**。这是官方事故复盘 0001 的核心教训 | — | `loader.test.mjs` 17/17：真实 Loader 激活 + 命名空间导出 + 6 工具注册 + 服务就绪；**负向验证注入 `export default` 后降到 5/17**（证明守卫有效） | ✅ |

### 5.2 P1（体验与完整性）

| 编号 | 事项 | 现状 | 为何暂缓 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| **BL-PROC-04** | gitflow + 发布流程纳入强制点 | `CONTRIBUTING.md` 已规定双线与合并方式，但分支名/PR 前置无机器校验 | 依赖 BL-PROC-02 | pre-push 校验分支名；PR 模板含版本时序检查项 | ✅ |
| **BL-DOC-02** | 文档门禁（六检） | 无 frontmatter 校验、无链接可达校验、无 current 可达校验 | 依赖 BL-DOC-01 的事实源 | `scripts/docs/check-docs.mjs` 实现六检；挂 pre-commit + CI | ✅ |
| **BL-DOC-03** | 架构目录结构向 dsh 官方规范对齐 | `src/` 已分 `adapters/client/host/server/shared/ui`，但缺「按 dsh 插件形态」的显式分层说明与目录约定文档；`docs/` 无根索引 | — | `docs/agents/ARCH-LAYOUT.md` 存在并说明每层职责与禁区；`docs/README.md` 索引存在 | ✅ |
| **BL-DOC-04** | 双语文档 | 仅 `README.md` 中文；官方插件（kb/README）双语惯例 | 需翻译工作量 | README 增英文段落或 `README.en.md`；locale 已有 en/zh | ✅ |
| **BL-TEST-02** | 反模式清理：移除断言数基线门禁 | 原实现用 `facts.run.json`/`facts.baseline.json` 做「断言数只增不减」门禁，但 CI 比对的是提交进仓库的 json 而非测试真实结果——自我声明式假门禁（用户指出） | — | 三份 facts 冗余文件减为一份（仅机器可派生的能力计数）；CI 只以测试退出码为质量门；端点/工具计数篡改负向验证 exit=1 | ✅ |
| **BL-TEST-03** | 负向验证（证明门禁会红）纳入流程 | 已有实践（v1.13.1 变异测试），但未制度化 | — | `REVIEW.md` 规定每个新守卫必须配变异测试；至少 6 例已执行记录（见评审报告） | ✅ |
| **BL-TEST-04** | KG_PORT 端口隔离守卫 | `ISOLATION.md` §5 提到 R-KGPORT 守卫但原 BACKLOG 无条目（reviewer-issues 指出指向空洞） | — | 生产代码 `src/host/index.ts` 已加 `Number.isInteger && 1..65531` 校验；非法值回退 8400；边界单测通过 | ✅ |
| **BL-PROC-05** | issue 模板（环境矩阵） | `.github/` 仅 PR 模板 + ci.yml，无 issue 模板；issue #4/#5 内容详实但格式各异 | — | `.github/ISSUE_TEMPLATE/bug_report.yml` + `feature_request.yml` 含环境矩阵 | ✅ |
| **BL-PROC-06** | 变更连带义务表 | 规则散落（改端点→manifest、改版本→三锚点），未成表 | — | `CONTRIBUTING.md` 含「改动类型 → 必须同步」表 | ✅ |

### 5.3 P2（优化与卫生）

| 编号 | 事项 | 现状 | 为何暂缓 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| **BL-PROC-07** | `lint` 名不副实 | `package.json:82` `"lint": "tsc --noEmit"`（`:69 typecheck` 同款），实为类型检查 | 引入风格工具会增加依赖，违背零依赖定位 | 改名 `typecheck` 或明确注释其等价性 | ✅ |
| **BL-DOC-05** | 架构基线/路线图数字漂移 | `ARCH-CONVERGENCE-BASELINE.md` cycle-49 的「现状」段与同文件 cycle-50~62 的 ✅ 完成记录自相矛盾；`ROADMAP.md` 表头仍标 v1.30.0 当前状态；README 自检示例写死 `1.34.0` | — | 三处均标注「历史快照 + 当前事实源指针」；`check-docs.mjs` 六检绿；版本号不再写死 | ✅ |
| **BL-API-02** | 能力对账 consumer 词表漂移 | `manifest.ts:117` `/api/repos/jobs` 的 consumer 写 `ui:obs`，全仓真实视图 id 为 `observability` → 对账恒判「消费方不存在」假漂移（v1.8 遥测事故同族） | — | 改为 `ui:observability` + smoke C70-CONS-01 守卫（禁 `ui:obs` 复辟）；负向注入应变红 | ✅ |
| **BL-PROC-10** | develop 血缘漂移 | `develop` 落后 `origin/main` 4 个提交（v1.34.4 发布 bump 未回灌），违反 BRANCHING-STRATEGY §6.3「发布后必须回灌」→ 下次 release PR 再断裂 | — | `git merge-base --is-ancestor origin/main develop` = 0；冲突取 develop 功能超集（tag 识别 + SEC-DIST-01 保留） | ✅ |
| **BL-PROC-08** | `_tmp/` 卫生 | 工作区堆积 100+ 一次性调试脚本 | 含历史取证价值，需甄别 | `.gitignore` 覆盖；保留白名单说明 | ✅ |
| **BL-REL-01** | release workflow 自动化（独立项目 C · 需 secrets 授权） | 无 tag 触发 workflow；notes 手工操作 | **需用户在 GitHub 仓库配置 secrets 并授权**：npm 发布保持 vault_run 手动（凭据安全），不做自动发布 | ① 用户配置所需 secrets 并确认授权范围；② 新增 `.github/workflows/release.yml`：tag 触发、显式最小 permissions、第三方 action 固定 SHA、concurrency、密钥走 secrets；③ tag 推送后自动创建 GitHub Release + notes；④ npm 发布仍手动 vault_run，不进 workflow；⑤ workflow 通过 gitkb_check target=workflow；⑥ **已落地** `.github/workflows/release.yml`（tag v*.*.* 触发 / contents:write 最小权限 / 两个 action 固定 SHA / concurrency / timeout 5min / CHANGELOG 段落抽取生成 notes / tag 与 package+manifest 版本一致性门禁 / **npm publish 明文禁止入 CI**）；⑦ `REL-01` 守卫（负向验证：write-all 与 npm publish 均变红）| ✅ |
| **BL-PROC-09** | hotfix 流程桌面演练 | `CONTRIBUTING.md:13` 有规定，git 历史零 hotfix 痕迹——规则从未被执行 | 无真实紧急场景 | ① 演练记录 `docs/agents/reviews/2026-12-14-hotfix-drill.md`（假设 P0 场景，推演双 PR 顺序）；② **演练首个产出是规范缺陷**：`CONTRIBUTING.md` §一 `hotfix/*` 重复列两行且内容矛盾（一行带命名约定一行不带）→ 已删重复行；③ 确立顺序不变式「**切出源必须 main / main 合并必须早于 develop / 回灌必须在 tag 之后**」；④ 发现 release.yml 的「tag 与 package 版本一致」门禁可复用为 hotfix 强制点；⑤ 诚实边界：真实 PR 合并/真 tag 触发/npm 回滚**仍待首次实战验证**，不把桌面演练当已验证 | ✅ |
| **BL-PROC-16** | 仓库规范设施达 100/100（CI permissions + CODEOWNERS） | `gitkb_audit` 原 24/100：CI 缺 permissions（error）、concurrency/timeout/action SHA 固定缺失、无 CODEOWNERS（warn） | — | ① ci.yml 补 permissions: contents: read + concurrency + timeout-minutes: 15 + 三处 action 固定到真实 commit SHA（经 gh api 核验）；② 新增 `.github/CODEOWNERS`（`*` 兜底首条 + 关键目录单独指派）；③ `gitkb_check` workflow/codeowners PASS + `gitkb_audit` 100/100 无 error | ✅ |
| **BL-UI-09** | 界面 emoji 图标清理首批 + TS/React/DSH 最佳实践审计（研究28 P0-1） | 视图内部约 310 处 emoji（含结构性图标与文案装饰混用），违反 ui-ux-pro-max no-emoji-icons | 剩余受 String()/Card.title 类型与 `===` 全等断言约束，需专项改组件 API + 同步断言 | ① `KG_ICON_PATHS` 16→36 key（Lucide ISC 几何 + a11y 双态，ICON-06）；② 4 处结构性按钮 emoji 换 SVG（search×2/practice/save，ICON-05 + render 12/12）；③ `→ ← ▼▲` 等文案装饰按规范保留；④ TS/React/DSH 审计结论合规（focus-visible/reduced-motion/aria-pressed/combo 守卫/gitkb 100），无需修复；⑤ 全量 63 文件 / 535 断言绿 | ✅ |
| **BL-UI-10** | 全量清理界面可见 emoji（用户明确要求「清理所有 emoji」，口径=仅界面可见文本、注释保留） | src/client 界面可见 emoji 424 处（含按钮/标题/状态徽章/纯文本箭头/表单标签），违反 no-emoji-icons | — | ① 三次脚本化分批清理（字符串字面量→代理对码点→JSX 文本节点），界面可见 emoji 归零；② 同步修正 20 处测试锚点（含 4 处 === 全等、9 处 includes）；③ 新增 ICON-08 零 emoji 守卫（负向验证：注入 🎯 即红）；④ 全量 63 文件 / 537 断言 + Loader 18/18 + combo OK + docs/facts 全绿 | ✅ |
| **BL-UI-17** | 跨层 emoji 深挖清理 + 路由/状态树增量加固 + 零依赖性能打磨（用户「下一步清理所有页面表情图标，重点专题枢纽」） | BL-UI-10 的 ICON-08 只守 src/client 可见文本，三条盲区仍漏进 DOM：① 服务端 /api/topics 下发 icon:'📐'/'✍️'，papers-view 直接 `c.icon + c.name` 拼进专题枢纽频道按钮；② shared/manifest NODE_META/HUASHENG13_META 携带 emoji 被图谱/方法论渲染；③ ui/index.html 旧 SPA 兜底通道 + host 工具输出卡片大面积 emoji | 路由/状态树经研究28评估为健康（view-registry + VIEW_ROUTES 单一事实源），不推倒重构；注释 emoji 按 BL-UI-10 口径保留 | ① 服务端频道 icon 改语义 key（chart-bar/file-text）+ KgIcon 渲染（isKgIconName 边界守卫，未知 key 降级）；② NODE_META icon 空串（与 client graph-analytics 降级副本同构，色点表达类型）；③ HUASHENG13_META 六模块 emoji→语义 key + 两处 KgIcon 渲染；④ 旧 SPA 全量去 emoji（favicon 换纯 SVG 书形路径）+ host 工具输出去 emoji；⑤ 零依赖性能：PoolSearchRow + 旧 SPA .sres/.wcard 加 content-visibility:auto（跳屏外渲染）；⑥ CLE-01..06 跨层守卫（含负向验证：注入 📐 即红）；⑦ 沙箱 0.3.0-rc.4 真机 GUI 实证：专题枢纽频道按钮渲染 SVG chart-bar/file-text、15 图标、DOM 零 emoji、控制台零告警；⑧ 全量 76 文件 / 654 断言 + build combo OK + tsc 绿 | ✅ |
| **BL-PROC-15** | 生产库 rebuild + 全端点回归（独立项目 B · 环境操作） | `~/.dsh/kaogong/.kaogong.db` 仍是旧版（cf 污染 80 行 / 图推 925 / paper 0）→ `poolFresh().ready=false`，多域回落外源；代码侧 freshness 门与按需摄入已就绪（ARCH-BASELINE §1） | **需用户授权择时**：全量重建约 1.4GB / ~4 分钟，期间事件循环阻塞、status 轮询超时属预期 | ① 用户授权后触发 `POST /api/pool/rebuild?mode=full`；② 实测 `insert=… merge=… rows=…` 与 ARCH-BASELINE:119 基线对照（merge 应≈9、kadian 图形推理 1895）；③ `/api/pool/health.freshness.ready=true`；④ 全端点回归 `npm run test:all` 绿；⑤ 确认 freshness 门自动切池、无外源直读；⑥ **2026-12-14 实测验收**：freshness.ready=true / schema=9 / cf 污染 0 / 图推 1895=1895 / 6 域全就绪 / 87434 题 8 项质量指标全 ok——库已是新版，**无需重建** | ✅ |
| **BL-DATA-02** | 图推选项图可恢复性判定（研究 31）：**原"题干指纹对齐"路线经实测判定不成立**，已改为分类降级 + 独立模型方案 | 原假设「用题干指纹把 gk-tuxing 整图对齐到通用库」隐含三个前提，实测全部或部分不成立：①两库无可判定一一对应（`question_source` 用 `canonical_id` 而非 qid，首次查询即踩空）；②**题干高度同质**——300 抽样仅 109 互异骨架，前 3 个骨架覆盖 43%，互信息 I(s;c)≈0，随机配对期望正确率 1/870≈0.11%；③gk-tuxing 给的是整图，不是通用库缺的那部分裁切 | — | ① 规模实测（取代旧"2728 题"失真数字）：图推 1895 题 / 已带图 12 / 纯字母 1573 / ①②③组合 254 / 纯文字 56；② **方案 A 已落地**：降级提示按题干语义分类，实测消除 357 道误报（22.7%），保留 1216 道真缺图提示，`C37-01` 守卫（源码级判据 + 行为断言 + 负向验证）；③ 研究 31 完整记录证据链；④ 方案 C（模型读图生成选项描述）**另开条目**，需用户配置模型 | 🟡 |
| **BL-PROC-11** | 阶段 4 inject 扩展 llm 的前置论证（C5/R11b） | `src/host/index.ts` 原 `inject=['tools']`，扩 llm 有「声明 boot 图不存在服务→条目永不激活」风险（R11b） | — | 三重证据：① 沙箱 `--dump-config` 确认 boot 图含 `@deepseek-ai/dsh-llm`；② loader.test 18/18（声明 llm 后 entry 仍激活）；③ 独立 DSH_HOME 沙箱实测插件激活 + API 可用、无 did not activate | ✅ |
| **BL-API-03** | 图片搜题功能（issue #4 阶段 4） | 用户上传题目图片无法在插件内匹配原题；阶段 4 前置（C5/R11b）已在 BL-PROC-11 清零，功能本体未做 | — | 三端点 `/api/img-search/{models,analyze,match}` + imgsearch 视图四件套（上传/抽取/匹配/加入错题本）+ 四态降级；`IMGSEARCH-01..05`/`IMGAPI-01..07`/`BRIDGE-01..05` 守卫绿；沙箱 models 返回真实 provider + analyze 走 attachments 校验；真实识别准确率待用户截图验收 | ✅ |
| **BL-API-04** | 图片搜题入口整合 + 统一检索结果渲染/错题本缺陷（用户反馈） | 图片搜题是独立视图未并入「统一题库 → 跨源统一检索」；`PoolSearchRow`/`PoolDetail` 只渲染题干/出处，缺选项/答案/题号/材料/图片；无加入错题本能力 | — | 图片搜题并入 pool-view 检索区（模型开关+provider/model 切换一等控件），删除独立视图；PoolDetail 七段渲染（RichText 题图/选项图）+ `PoolAddWrongBtn` 走 `/api/history/entries`；match 命中补 canonicalId；`SEARCHINT-01..05` + `ISINT-01..04` 真实 UI 旅程；60 文件/473 断言绿 | ✅ |
| **BL-SEC-01** | 验证环境隔离（沙箱/真机是否污染目录） | 实测发现：数据根 `~/.dsh/kaogong` 按用户而非按 profile 隔离，未设 `KG_DATA_DIR` 的探针 adopt 到主力 8400 实例并读到主力进度；端口 8400 硬编码导致假阳性 | — | `docs/agents/ISOLATION.md` 三层隔离；`KG_PORT` 可配置；`loader.test.mjs` 断言 pid/port/数据根隔离；负向验证可观察污染 | ✅ |
| **BL-REL-02** | v1.34.0 发布收口（文档事实校准 + GitHub/npm 发布 + 市场条目更新） | 文档端点数/断言数/题库口径三处漂移（78 端点 → 实为 82；276 断言 × 35 文件 → 实为 411 × 50；统一池仍写 v1.30 的 27,506 题 → 实为 86,454）；发布线 `main` 落后 `origin/main` 5 个提交；`.dsh/` overlay 70 个文件曾被 git 跟踪 | — | ① `npm run facts:check` 全绿；② `npm run test:all` 全绿（50 文件 / 411 断言 + Loader 17/17）；③ `.dsh/` 出库且 gitignore 覆盖；④ `develop` → `main` 合并 + tag `v1.34.0` + GitHub Release；⑤ npm `dsh-kaogong@1.34.0` 认证通道复验；⑥ 上游市场条目描述数字与 manifest 核对一致（本地镜像已更新 + smoke 守卫 6 断言）；⑦ v1.34.1 补丁版 npm 发布（latest=1.34.1 + tag + Release）；⑧ 市场条目更新 PR 已提（awesome-dsh-plugin #19069，只改本条 +2/-2） | ✅ |
| **BL-REL-03** | v1.42.0 npm 发布 + 市场条目更新（PR #23115） | ① npm latest 停在 1.37.0（落后 5 个版本，v1.38–1.42 全部未发）；② 市场条目题量仍写 86,454（实测 87,434），且末尾有安全评语「Its HTTP routes have no DSH access check」——该缺陷 cycle-68 已修但评语未撤 | — | ① npm `dsh-kaogong@1.42.0` 已发布并经 trinity 验证（`dist-tags.latest=1.42.0` / 认证通道 view=1.42.0 / tarball GET 1,646,173 B 可下载 / 解包含 cordis.patch+dist/host+dist/client）；② 市场条目 PR #23115（只改自己那一条，2 行）：题量 87,434 + 移除失效安全评语；③ 安全评语失效四条探针取证（同源路由恶意 Origin→403、独立端口跨站 GET→无 ACAO、两处跨站 POST→403）已写入 PR 描述与本地镜像注释；④ 本地自检复现规范 CI 十项（filename↔slug / url 形状 / category / description.en 非空单行句号 / icon GitHub 位图 / 无注释 / 无手写 npm:）全通过；⑤ 待上游合并后同步本地镜像数字 | 🟡 |
| **BL-SEC-02** | 路由准入未显式声明（市场评审 PR #23115 技术复核） | `webServer.register({kind,path,handler})` 未声明 `auth`；`engines.dsh` 覆盖 0.2.0-rc.2～0.3.x，而官方 upgrade-guide 明确「0.2.2-rc.2 之前未声明 auth 的路由是公开（匿名）的」→ **在旧宿主上该路由确实可被任意网页调用**（原披露句在当时准确） | — | ① 显式 `auth: 'required'`（与宿主版本解耦）；② `engines.dsh`+peer 下界抬到 `>=0.2.3-alpha.1 \|\| >=0.3.0-rc.0`，**上界仍开放**（0.4.0-rc.1 兼容）；③ `dshReleases` 校准为实测兼容版本；④ `AUTH-01` 守卫（显式 auth / 下界不覆盖默认公开版本 / 上界开放 / 禁已移除 API，**先剥注释再判**）；⑤ 负向验证：移除 auth → 红；⑥ 沙箱四探针 + 合法 cookie 路径 200 + 浏览器实测 0 alert | ✅ |
| **BL-API-09** | 统一检索 kadian provider 恒空（AUDIT-01 P0-1） | `searchRegistry.ts:130` kadian provider 直取 `ctx.pool.handle`，而 `http.ts:111-135` 装配的域对象只有 `poolApi` 键（无 `pool`）→ TypeError 被 `search()` 的 catch 静默收敛为 `{total:0}`；`C60-RT-02` 只测信封形状，全绿掩盖恒空（v9「同一数据两条路一条恒空」事故复发） | — | ① kadian provider 复用 `poolOf()` 唯一解析点 + 句柄缺失显式 error（不静默 0）；② `C61-RT-01b` 直连有结果 ⇒ 统一入口 total>0 真值断言（已修正：直连响应无 count 字段，用 total/list 判定，避免假跳过）；③ 静态守卫锚定 kadian 注册块禁 `ctx.pool.handle`；④ **负向验证实证**：注入 `ctx.pool` → 2 断言变红（runtime total=0 + 静态 poolOf 缺失），恢复后全绿；⑤ 真机 8400（pid 20384）热重载后 `/api/search/unified?provider=kadian&q=图形推理` total=3/results=3/provider=kadian | ✅ |
| **BL-API-10** | SRS 五箱「间隔档」未落地（AUDIT-01 P0-2） | 研究03/27 定义 box 1-5 → 1/2/3/7/15 天与 `srs_due_at` 物化（`poolDb.ts:255,446` 索引），但 `srs.ts:113-114` 回炉只按 lastAt FIFO、`http.ts:649` `srsDueAt=lastAt` 无间隔偏移；回炉读 JSON、错题本读库，双源分裂 | — | ① `dueAt(lastAt,box)=lastAt+[1,2,3,7,15][box-1]×DAY` 单一事实源；② 回炉改库优先 + `due_at≤now` 过滤（无到期题才 FIFO 降级）；③ 答错/升箱写入 srsDueAt 按间隔函数；④ 负向验证 + 沙箱间隔断言（入本 +1 天、升箱递增）；⑤ 研究33 的 16 条验收断言 | ✅ |
| **BL-API-11** | 练习主链路 `/api/questions` 无 source/kadian 参数 + 守卫锚点错位（AUDIT-01 P1-3） | `http.ts:573-585` 只解析 `module`/`count`/`sort`；`source` 仅在 `/api/pool/questions`（`poolApi.ts:230`）；研究12 的 `SMOKE-POOL-03` 实为 `/api/pool/questions` 断言，却表述为「抽题接口」，误导为练习链路支持按源/考点抽题 | 研究12 已按真实端点澄清口径；功能扩展需评审（抽题语义变更） | ① 研究12 已注明「仅统一池端点」（本轮完成）；② 若决定扩展：`/api/questions?source=&kadian=` 透传 `sampleQuestions` + 真值断言；③ 守卫更名对准真实端点 | 🟡 |


| **BL-API-01** | 深度题库双端点冗余（`/api/naoku/*` 与 `/api/pool/*` 同源） | v9 统一数据层改造后，`/api/naoku/*` 六端点的数据层已完全是统一池（`poolNaoku` 读层，源码级「只有一条读路径，绝不直读 `.naoku.db`」）→ 同一能力两套端点：能力对账要维护两份声明、消费方无从判断该走哪套、白盒面板有双源假漂移风险 | — | ① 池新增 3 个补齐缺失语义的端点（`kadians` / `by-kadian` / `papers-by-kadian`）+ `?has=` 过滤；② 6 个 `/api/naoku/*` 端点**物理删除**（仅保留 `naoku-img` 图片服务——媒体引用非题目事实）；③ 客户端 8 处消费点改池端点；④ 端点 82 → **79**；⑤ 守卫同步 7 处（含 `C60-FRESH-03` 重写为收敛后形态）；⑥ 全量 54 文件 / 435 断言绿 + 对账零漂移 | ✅ |
| **BL-TEST-05** | CI 环境依赖缺失（CI 长期红：25 文件 / 54 断言） | ① 一批 smoke 断言天然依赖真实题库数据（统一池五维/关系边/带图题、真题卷索引、方法论语料）——CI runner 无题库 → 必红；② render harness 硬编码开发机 `../_kgtest/node_modules` 的 React → 7 个 render 文件整体失败；③ naoku 源可用判定只认 `.naoku.db` 投影库，而合并只在 ingest 阶段触发 → **自锁**（池永远缺 27,506 题五维 + kadian 边）；④ paper-index 测试硬编码「仓库上级目录」找真题卷 | — | ① CI 装全量题库 + `scripts/ci/build-pool.mjs` 一次性建池（actions/cache 缓存题库与池），**测试代码零改动**；② React/react-test-renderer 进 devDependencies（**不进运行时依赖面**），harness 改「本仓优先 · 开发机回退」；③ naoku 可用判定改为「投影库 **或** 上游分片任一存在」+ 摄入阶段自动合并；④ paper-index 认 `KG_REPOS_DIR`；⑤ rebuild-safety 改自建 fixture 源（**完全离线自足**）；⑥ CI 实跑绿（51 文件 / 417 断言，run 45808732145）；⑦ v1.34.1 补丁版已发（naoku 自锁 + isAbsolute 跨平台两处生产修复） | ✅ | | ① 一批 smoke 断言天然依赖真实题库数据（统一池五维/关系边/带图题、真题卷索引、方法论语料）——CI runner 无题库 → 必红；② render harness 硬编码开发机 `../_kgtest/node_modules` 的 React → 7 个 render 文件整体失败；③ naoku 源可用判定只认 `.naoku.db` 投影库，而合并只在 ingest 阶段触发 → **自锁**（池永远缺 27,506 题五维 + kadian 边）；④ paper-index 测试硬编码「仓库上级目录」找真题卷 | — | ① CI 装全量题库 + `scripts/ci/build-pool.mjs` 一次性建池（actions/cache 缓存题库与池），**测试代码零改动**；② React/react-test-renderer 进 devDependencies（**不进运行时依赖面**），harness 改「本仓优先 · 开发机回退」；③ naoku 可用判定改为「投影库 **或** 上游分片任一存在」+ 摄入阶段自动合并；④ paper-index 认 `KG_REPOS_DIR`；⑤ rebuild-safety 改自建 fixture 源（**完全离线自足**）；⑥ CI 实跑绿（51 文件 / 417 断言，run 45808732145）；⑦ v1.34.1 补丁版已发（naoku 自锁 + isAbsolute 跨平台两处生产修复） | ✅ |


| **BL-UI-01** | P0 前端规范硬伤与可访问性修复（用户 2026-11-29 要求） | sidebarRight service 句柄直传组件违反 DSH client-components 规范；无 focus-visible/reduced-motion；OptionRow 可点 div 键盘不可达；Props 类型化仅 3/16 | — | ① onOpenBrowser(url) 窄回调（client.tsx inject 工厂）；② CSS 焦点环 + 减弱动效；③ OptionRow 语义 button + aria-pressed；④ 16 视图 api 签名统一 ViewApi；⑤ P0-G1..G5 守卫先红后绿；⑥ 沙箱 GUI 三项实证（docs/agents/reviews/p0-gui-verification.md）；⑦ 60 文件/478 断言绿 | ✅ |
| **BL-UI-02** | 前端组件树统一收敛（用户 2026-11-30 要求：完整可收纳可复用组件工厂） | 80 组件散在 12 文件、无统一目录/工厂；ui-kit.tsx 356 行混装基建与业务组件 | — | ① components/{primitives,composites}/ 9 文件物理迁移；② ui-kit 门面化（import-then-export，视图零改动）；③ component-registry.ts 惰性登记 47 个导出组件（key→module/exportName，零 import）；④ TREE-01..04 守卫；⑤ KaogongErrorBoundary 因 TDZ 留守 ui-kit（设计 §3.6）；⑥ 60 文件/482 断言绿 | ✅ |
| **BL-PROC-12** | 仓库 EOL 统一 LF 并用 .gitattributes 固化（用户 2026-12-01 要求） | 仓库 167 CRLF/61 LF 混杂，本会话 R27 事故复发 3 次 | — | ① 新增 .gitattributes（* text=auto eol=lf，.cmd/.bat CRLF，二进制 -text）；② git add --renormalize 全量归一（纯 EOL diff，内容零变化）；③ 工作区 259 LF/0 CRLF 文本文件；④ 提交 1752ed7 | ✅ |
| **BL-UI-03** | ✅ 已完成：Emoji 图标统一为 Lucide ISC SVG 系统（2026-12-03，16 导航图标 + 4 ICON 守卫 + RENDER-ICON；检索按钮歧义修复） | 16 个视图图标 100% emoji（严格口径代码 304 处）；违反 ui-ux-pro-max no-emoji-icons | 用户本轮明确「仅 P0」，图标系统列为 P1 独立主题 | KgIcon 组件 + KG_ICON_PATHS + view-registry icon 字段改语义 key + audit 断言；render 断言 svg[data-kg-icon] | ✅ |
| **BL-UI-05** | ✅ hooks 内聚完成（2026-12-04）：useChannel/useKgMem 外提到 hooks/（4 hook 统一归属，HOOK-01..04 守卫），暗色 --text-faint 对比度 4.0:1→5.3:1（达 AA）。字号 ≤11px 365 处仍待办。原始描述：hooks 双轨 + 令牌/字号债务（P2，研究 28 §10） | useApiData/useApiMany 抽取后仅 1/10 视图使用；字号 ≤11px 共 374 处；对比度 #94a3b8 等 <4.5:1 | 低优先级债，待 P1 后清偿 | hooks 二选一（全迁或删除）；字号 11→12 下限；语义色 token 替换；暗色对比度复验 | ✅ |
| **BL-UI-04** | 🟡 部分完成（2026-12-05 O-A 增量）：数据域/缓存两卡从 NativeObsView 外提到 obs-parts（ObsDataDomainsCard/ObsCacheCard，零 hook，SPLIT-01b 守卫）；色值 token 与 hooks 内聚前序已交付。**剩余**：NativeObsView 对账表（O-B，~9 props 穿线）+ NativePapersView 三模式 pane（P-A/P-B）。原始描述：长函数拆分与模块内聚 | NativeObsView 466 行 / NativePapersView 500 行（当前实测；研究 28 的 472/520 行号已漂移）；**P-A 暂缓**：papers 材料折叠块被 `client-arch.test.mjs:38-44` cycle-14 守卫锚定（collapsedMats/toggleMat/「▼ 展开全部材料」），外提需同波次改守卫且触及 C30/C32 交互面，收益 30 行不抵风险 | O-B 穿线 ~9 props + render O-13/O-14/过滤旅程同步；P-B 穿线 ~25 props + 同步 C30/C32 readSrc 目标、render PP-30/31b/32/59 逐 mode 点击 | 🟡 |
| **BL-UI-06** | ✅ 数据域后台入库自动轮询（2026-12-05）：obs-view 对 /data-domains 加 2s 轮询（ingestingSig 内容签名 deps、清空停表、15 分钟上限、cancelled cleanup），兑现 dataGate 「本页会自动刷新」承诺 | 后端 /api/data-domains 已透出 ingesting[]（http.ts:785），paper 域 ingestMode=background（+149s），但 obs-view 只在挂载/手动刷新取一次 → 用户可见虚假承诺；harness mock paper 域恒 ingesting | — | DDP-01..04 静态守卫 + RENDER-O-18 旅程（ingesting→2s 轮询→ready→停表）；build 全绿 + 62 文件/512 断言全绿 | ✅ |
| **BL-PROC-14** | ✅ 门禁配置断链修复（2026-12-05）：config.yml lint_cmd 改 npm run typecheck（旧 npm run lint 不存在）、test_cmd 改 test:all（覆盖 bundler/assert-combo/Loader）、E1-E8 空 checklist_ref 清理；packaging.test.mjs 新增「命令指向真实 npm script」断链守卫 | config.yml:16 lint_cmd 指向不存在脚本；:20 test_cmd 只跑 vitest（漏产物形态污染窗口）；E1-E8 空 checklist_ref 无消费者（R25 陈旧文案同族） | — | BL-PROC-14 守卫：config 命令全部命中 package.json scripts + test_cmd 含 bundle-client.mjs；packaging 17/17 通过 | ✅ |
| **BL-DATA-01** | ✅ 旧版包内题库遗留探测（2026-12-05，研究审计 R-A 方案③）：`dataRoot.ts` 纯函数 `probeLegacyRepos` + `detectLegacyPkgRepos`（REPOS_META 单一事实源、顶层 readdir 不递归、零迁移副作用），`/api/data-location` 透出 `legacyPkgRepos`，repos-view 数据安全卡红色警告 + 题库管理去路 | ≤v1.15 用户包内 GB 级题库不在迁移白名单，升级整目录替换会静默物理丢失（issue #2 场景 B） | — | SMOKE-DX-07 + RENDER R-A + unit RA-01/02；全量 63 文件 / 516 断言绿 | ✅ |
| **BL-UI-07** | ✅ 补录空结果三态可解释性（2026-12-05，研究审计 R-C）：`study-view.KgHistoryImport` 消费服务端 `hint/ready/ingesting`——未就绪/入库中显示 hint+「稍后重试」（琥珀色，`data-kg-import-hint=unready`），无命中才走通用换词（`nomatch`）；不再一刀切误导 | 服务端已透出三态字段，但 UI 空结果恒显示「换个更短关键词」——数据入库中用户被误导改词（issue #3 补录可用性同族） | — | SMOKE-HIST-14 + RENDER R-C-01；全量 63 文件 / 518 断言绿 | ✅ |
| **BL-UI-08** | ✅ 取数 hook 收敛全部批次（2026-12-06/09 · 项目 A 收官）：`useApiData` 增 `transform/fallback` + path=null；原「10 处手写 cancelled effect」**10 处全部迁移**（NativeWrongbookView、TopicMethodView ×2、NativeMethodView 主取数、NativePapersView `/papers` 列表 + 换卷、NativeDashboardView 5 源、NativeGraphView 双源、NativeObsView 13 源、NativePracticeView 一次性深链；后四者迁 useApiMany/useApiData）；另迁 2 处非 cancelled 条件取数（papers kadians/papers-by-kadian，原不在 10 处之列）；HOOK-05..14 守卫 + render 九处真点击 | ARCH-BASELINE 维护性项「10 处手写 cancelled effect 未迁移」 | **0 处遗留**。难点两处等价迁移：papers 换卷拆「副作用纯 effect[openId] + useApiData(path=openId)」+ loading 守卫防陈旧闪烁（C26-04 死循环守卫形态同步更新）；study 一次性 ref 门控 path + 数据应用 effect。views/ 现仅 2 处 single-guard（obs 轮询 BL-UI-06、plan 深链），合法新增不计债务 | HOOK-05..14 + 九处 render 旅程（papers 三模式 PP-30/59 + study 深链 TC-02/03 + obs 轮询 13/13）；全量测试绿 | ✅ |
| **BL-API-05** | 宿主兼容上界策略与判定源失真（cycle-35） | `engines.dsh`/peer 上界 `<0.4.0-0` 会预先拒绝整个 0.4 系列（含 rc），而适配从未验证过——「未验证」被硬编码成「不兼容」，宿主升级即拒装；**且文档声称 `dsh.compatibility.dshReleases` 是闸门，实测宿主 app-boot 全文零引用它** | — | ① 从 `app.asar` 取证 `unmetRequirements()` 真实判定逻辑（只读 `engines.dsh`，`includePrerelease:true`）；② 范围改为下界式四段（`>=0.2.0-rc.2 \|\| >=0.2.1-rc.0 \|\| >=0.2.2-rc.0 \|\| >=0.3.0-rc.0`），engines 与 peer 逐字同源；③ `COMPAT-01`（禁硬上界 + 每段带 rc + 两处同源）+ `COMPAT-02`（真实 semver 求值：0.2.1-rc.5/0.3.0-rc.1/0.4.0-rc.1 必须真，0.2.0-rc.1 必须假）守卫；④ 文档按实测口径改写并附取证表；⑤ 负向验证：加回 `<0.4.0-0` 即红 | ✅ |
| **BL-API-06** | `/api/status.db` 陈旧判据（v1.8 假阳性同族） | `db` 探测 `<数据根>/GongkaoNaoku/kaogong.db`——v9 统一存储前就退役的遗留投影库。生产实测：池 87,434 题就绪时 `db:false`，与 `/api/pool/health.available:true` 直接矛盾；任何以其为「数据库可用」判据的消费方得到相反结论 | — | ① `db: poolDbReady()` 指向真实运行期连接 + `dbKind:'kaogong-pool'` + `dbPath`；② 遗留探测降级为 `legacyNaokuDb`（只读事实，剥夺判据地位）；③ smoke `R29`（dbKind 固定 + `db=true ⇒ dbPath 非空` 单向蕴含，容忍 failed 态合法降级）；④ 三件套语义写进代码注释即契约 | ✅ |
| **BL-API-07** | 真题卷列表截断静默且 total 不可信（教训㊼ 复发） | `poolListPapers` 硬编码 `LIMIT 2000` 且 `total = out.length` → 卷数跨 2000 时 total 与真实总数脱钩、无任何 truncated 信号；UI 直接把它当「共多少套」渲染，数字永远停在 2000。当前生产 1683 套故尚未显形（跨阈值那天才爆） | — | ① 三件套 `{total: COUNT(*) 派生, returned, truncated, limit}`；② 不变式 `returned=|papers| ∧ total≥returned ∧ truncated≡(total>returned)`；③ UI 仅在 truncated 时渲染「仅显示前 N 套（共 M 套）」，数字全取服务端；④ smoke `R30` + render `RENDER-P-33a/33b`；⑤ **守卫实测抓到真 bug**：COUNT 漏传 `...args` → 筛选下 total=0 而 returned=739，`catch` 吞错回退 0 破坏不变式 | ✅ |
| **BL-UI-11** | 能力健康度把「未消费」当不健康（度量口径假阴性·教训㉖ 同族） | 旧公式按 0.30 权重计入「未消费率」，而它是「本进程还没访问过」的时间/行为函数 → 冷启打开面板恒得 ≈71 分，面板对完全正常的插件持续告警 | — | ① 公式改 `H=100×(.40(1−孤儿)+.30(1−漂移)+.30(1−错误))`；② 未消费降级为「信息项（不计分）」独立行，如实显示百分比与去路；③ `RENDER-O-12b` 文案/权重同源守卫 + `RENDER-O-12c` **数值守卫**；④ **元教训**：首版守卫只锚文案，回退公式仍全绿 = 假守卫 → 改为数值断言（96.2 必须出现 / 82.5 不得出现），负向验证通过 | ✅ |
| **BL-UI-12** | 虚假承诺：界面承诺「自动恢复」但无任何重试实现（4 处） | `repos-view` / `huasheng13-view`（×2）/ `graph-view` 的错误态与空态文案均写「服务可用时自动恢复」，实际无轮询无重试——服务重启/端口切换/数据层按需入库期间页面永远停在错误态，只能切走再切回或刷新整个 GUI。四处**全部通过既有 smoke/render**（测试测渲染，不测承诺兑现） | — | ① 新增 `hooks/useAutoRetry`（指数退避 3→6→12→24→30s 封顶、无随机抖动、成功即停表、卸载清理 R7）；② 三件套缺一不可：retry + visible（计数/倒计时）+ manual（立即重试）；③ 错误分类：通道缺失不空转重试、只给去路；④ `graphTick` 作显式刷新令牌参与 `useApiMany` deps（教训「永久 spinner」同源）；⑤ `C36-01` 行为守卫（断言请求**真的发出**，非仅 UI 状态）；⑥ 负向验证：`onClick` 置空即红 | ✅ |
| **BL-A11Y-01** | 亮色 `--text-faint` 对比度 2.56:1 不达 WCAG AA | `--text-faint` 原值 `#94a3b8` 对白底仅 **2.56:1**（AA 正文需 4.5:1），而它被大量用于说明文字/计数副标题/时间戳等需要真正读的内容；另有 3 处直接以不合格 `C_MUTED(#94a3b8)` 作文字色 | — | ① 重排四级文本色，亮/暗两套每级均 ≥4.5:1 且层级单调（亮 17.85/7.58/5.53/4.76，暗 12.74/10.58/6.12/4.75）；② 3 处 `C_MUTED` 文字色改语义变量；③ `A11Y-CONTRAST-01` 从源码解析四级色并按 WCAG 2.1 相对亮度**实测**（非"看起来能看清"）；④ 修守卫寻址缺陷：`find(l => l.includes('--text-faint'))` 会命中注释行，必须锚定定义行；⑤ 负向验证：回落 `#94a3b8` 即红（报错精确到 2.56<4.5） | ✅ |
| **BL-PERF-05** | 能力空转：`/api/topics` 每次请求重跑全表聚合（849ms），而 `stats` 缓存域建好无消费方 | 逐条 SQL 归因：kadian 覆盖 186ms + module GROUP BY 218ms + catCounts UNION ALL 517ms = 849ms（生产首访 10.1s）。`CACHE_DOMAINS.stats`（ttl=0 永不过期）与 `INVALIDATION_GRAPH` 上游早已接好，但全仓检索 `domain:'stats'` **只有 invalidate 无 get/set**——基础设施完备、无负载，比「没建」更隐蔽 | — | ① `poolBuildTopicTreeCached(cache, rootFp)` 接既有 stats 域，保留无缓存纯函数同源；② 键含 root 不含 ws，并把「若加 per-ws 字段须同步加 ws 进键」写成源码契约注释；③ 失效走既有事件链，poolTopics 内零 invalidate；④ `PERF-TOPICS-01` 守卫；⑤ 语义五项验证：命中/跨根隔离/重建失效/事件级联/无 cache 退化；⑥ 实测 849ms → **0-6ms**（响应字节级相同），命中率 75-83% | ✅ |
| **BL-API-18** | 唯一写库端点零消费零守卫（P0-3） | `POST /api/pool/review` 是本插件**唯一的写库端点**（写 `review` 表：official→verified 答案校验），实现完整——含 `invalidateStatsCache('review-write')` + `broadcast('question')` 让图谱/检索/统计级联刷新。但**既无 UI 消费也无任何测试**（client grep=0 / tests grep=0）。后果不是「功能少一点」：① 题库里答案有争议的题（多源冲突时尤其常见）**无法人工裁决** —— 用户只能看着两个不同答案，没有入口把它标成「已核对」；② 这条写路径一旦语义漂移（如 officialAnswer 覆盖 verified），无人发现 | — | ① 详情页「答案」段旁加内联「校验答案」入口（`PoolReviewBtn`）：默认填当前答案、改了才提交、成功就地显示、失败保留输入并显示原因；② `data-kg-review-open/submit` 锚点供 render 断言；③ render harness 补 `/api/pool/review` mock（此前完全没有，与该端点零消费状态一致）；④ 守卫 `pool-review.test.mjs` 6 条（**该端点首条测试**）：正常写入四字段 / 幂等更新非重复行 / 参数校验三态 / 写入必须触发缓存失效+广播（源码级，运行时难观测缓存内部）/ 客户端真入口 / manifest method=POST；⑤ **负向验证实证**：删 `invalidateStatsCache` → REVIEWAPI-04 红，恢复后 6/6 绿 | ✅ |
| **BL-UI-16** | 三处空转字段未接线 + 真题卷未就绪无去路 | 「生产端加了字段，消费端没接线 = 等于没加」第四、五例（**由本会话自己的修复产生**）：① BL-API-10 让回炉有「到期优先/降级 FIFO」两层语义并透出 `srsDueBased/srsDueCount/srsPendingCount` 解释「为什么是这些题」，但客户端 grep = **0** —— 用户看到的回炉题与随机抽题一模一样，无从知道是真到期还是提前复习；② BL-API-08 的透明化三件套 `requested/capped/available` 同样零消费 —— 请求 10 题只拿到 3 题时分不清「该模块只有 3 题」还是「被 50 上限截了」；③ `/api/papers` 未就绪返回 `{ready,fallback,ingesting,hint}`，而 UI 的 `fallback` 把它整体替换成 `{papers:[],total:0}` → 未装 gwy-zhenti 的用户只见「真题卷库（0 套）」+ 空白，既不知原因也无去路 | — | ① 练习页题目卡头加调度口径徽章「到期回炉 · N 道」（绿）/「提前复习 · N 道待到期」（灰）+ `data-kg-srs-due` 锚点，仅 `mode==='retry'` 时有值；② 配额不足徽章「本卷 3/10 题（库存不足）/（上限截断）」+ `data-kg-quota-capped`，仅实得<请求时显示；③ 真题卷列表头未就绪条区分「正在后台入库」/「尚未就绪」两态 + 服务端 hint + 「刷新重试」/「去题库管理」两去路，fallback 保留 ready/ingesting/hint；④ 顺带补 `NativePapersView` 的 `onGo` 声明（父层早已注入但组件未解构 = 死参数，与 `NativePracticeView` 同形态）；⑤ 守卫 `dead-fields-wiring.test.mjs` 5 条；⑥ **负向验证实证**：删 `data-kg-srs-due` 锚点 → 3 红，恢复后 5/5 绿 | ✅ |
| **BL-API-17** | 「加入错题本」走补录通道（语义错配） | 统一题库详情的按钮走 `/api/history/entries`（**历史补录**），条目被标 `source:'import'` + `historical:true` → ① 不计入今日新刷/趋势/打卡；② 错题本显示「纸质补录」。而用户是**今天在题库里看了题、主动标为错题**，与「翻出纸质错题册补录」是两回事。原通道语义没错，错的是**复用它**。**延伸发现**：外部审计按「`ui:*` 必须在 views 里」一刀切报「9 处 consumers 假声明」，而 `guards.test.mjs` C70-CONS-01 注释写明 `ui:header` 是 shell 层合法 consumer——两处口径冲突的真因是**判据缺一层分类** | — | ① 新增 `POST /api/wrong`（主动标记为错题）：与练习答错**同等对待**（进本/箱位1/按五箱算 dueAt），但**不写 history**（用户没作答，伪造答题记录会污染正确率）、**不**标 historical/import；复用 `srsHooks.upsertWrong` 不另造箱位逻辑；② 客户端改走新通道 + 文案「已加入错题本（第 N 箱，明天起可回炉）」；③ manifest 补 `method:'GET\|POST'` + consumers 加 `ui:pool`；④ **词表分层机器化**：`CONSUMER_LAYERS`/`SHELL_CONSUMERS`/`consumerLayer()` 作单一事实源，对账新增 `unknownConsumers`/`shellConsumers` 两维度；⑤ 守卫 `wrong-manual-mark.test.mjs` 6 条 + `consumer-vocab.test.mjs` 5 条；⑥ **负向验证实证**：客户端改回补录通道 → 1 红；去掉 shell 检查 → 3 红；⑦ **实测全仓 123 个 consumer 分类 = view 107 / shell 1 / tool 14 / client 1 / unknown 0**——审计「9 处假声明」结论被证伪，真实情况是判据太粗 | ✅ |
| **BL-API-16** | 模考错题不入错题本（链路断在「判分 → 错题」） | `/api/paper/exam/submit` 只把汇总写进 `progress.examRecords`，对错题**没有任何入本动作**。而练习链路 `/api/check` 答错是自动入本的（`srsHooks.upsertWrong`）→ 同一道判断推理，刷题页答错进本、模考答错消失。这是 C30「换容器时交互语义静默丢失」的第二次复发（第一次是 browse 只读态吞自答对照），这次丢的是**数据** | — | ① **复用** `srsHooks.upsertWrong`（禁止第二套入本逻辑，否则同一题两份 SRS 状态）；② 入本**三判据**：有正确答案 + 用户真作答 + 答错（空白题不入本——没作答≠不会，会污染弱点画像；申论无字母答案不入本——无法判对错）；③ 入本条目带模考出处（`source='模考'` + `exam` + `paperFile` + `no/seq` + 材料字段，回炉可溯源）；④ `submit` 响应新增 `collected` 可观测；⑤ 守卫 `exam-wrongbook.test.mjs` 4 条运行时断言（答错全入本/未作答不入本/答对不入本/跨链路签名去重）；⑥ **负向验证实证**：放宽判据让所有题入本 → `EXAMWB-02/03` 2 红（空白与答对题各塞 135 条），恢复后 4/4 绿；⑦ **顺带修测试基础设施**：`clearProgressNamespace` 只删 JSON 不删库 → v9 库优先读路径下清理是假的（EXAMWB-01 假红「135 不大于 135」），已改为同时清六张用户态表 + 用 LIKE 前缀连带清 `_SUFFIX` 变体 | ✅ |
| **BL-UI-15** | 错题本无移除入口（只能靠 300 容量自然淘汰） | `/api/wrong/remove` 服务端健在（含库侧同步删除，`srs.ts`），但**原生错题本没有删除按钮**，只有 legacy SPA 在调。误收的错题（点错、补录选错）永久留着；容量淘汰规则是「先淘汰已掌握再淘汰最旧」——用户无法主动腾位置 →「错题本 = 复习工作台」名不副实 | — | ① 条目行尾加「移除」按钮，**两步二次确认**（点击→确认态→再点才删），不用 `window.confirm`（宿主内嵌环境体验割裂且 render 难覆盖）；② `data-kg-wb-remove`/`data-kg-wb-confirm` 锚点供 render 断言；③ `wbTick` 参与 `useApiData` deps（删后重取，教训「永久 spinner」推论）；④ 失败不假装成功：保留条目 + `data-kg-wb-rm-err` 显示原因，`removed===0` 如实提示「已不存在」；⑤ 守卫 `wrongbook-remove.test.mjs` 6 条；⑥ **负向验证实证**：去掉两步确认 → 1 红，恢复后 6/6 绿 | ✅ |
| **BL-API-15** | 孤儿判据恒假（白盒孤儿面板永久 0） | `graphMetrics` 孤儿判据是「入度为 0」，而 `buildGraph` 给**每个端点**都加 `plugin --produces--> endpoint` 边（82 条）→ 每端点入度恒 ≥1 → `orphans` **永远空数组**。三重后果：① 白盒「孤儿端点」面板永久 0，对真实无消费端点视而不见；② `healthScore` 连通性项 `1-orphans/V` 恒 100%（健康分永久虚高）；③ smoke 只断言 `Array.isArray(orphans)` → 测不出恒空 | — | ① `KG_EDGE_REL` 分离生产类（produces/registers/contains/hosts/serves/next）与消费类（consumed-by/consumes）边；② **按角色分方向**（更隐蔽的第二处错）：`addEdge(endpoint, view, 'consumed-by')` 与 `addEdge(tool, endpoint, 'consumes')` 的**消费方是 target**，故端点看 `consumed-by` 出边、视图/工具看入边——只修语义不清方向时实测得 73 端点+6 工具「孤儿」，含 `/api/questions` 这种高频端点；③ 新增 `orphanBasis`/`orphanCount` 让「0 个孤儿」能自证口径；④ 守卫 `orphan-truth.test.mjs` 7 条（含合成图真能抓到孤儿）；⑤ **负向验证实证**：改回总入度判据 → 3 红，恢复后 7/7 绿 | ✅ |
| **BL-PERF-06** | 用户态写队列零可观测（失败/溢出全静默） | `poolDb.ts` 只有 `writeQueueDepth()` 且**全仓零消费方**（能力空转，与 BL-PERF-05 的 stats 缓存空转同族）；三条静默路径都没有计数：① `try { job() } catch {}` 单条写失败静默（研究 33 §4.3 点名「库写失败而用户无感」= 错题凭空消失、无人能查）；② `if (length > 500) splice` 队列溢出丢弃最旧静默（「可重放」是设计假设，但「丢了多少」从没被验证）；③ `enqueueUserWrite` 自身 catch 入队失败静默。后果：用户态数据（错题/进度镜像）可能长期写不进去而无人知晓 | — | ① `writeQueueStats` 四计数（enqueued/done/failed/dropped）+ `writeQueueSnapshot()` 含 `healthy`/`degradedReason`；② **记账恒等式** `enqueued === done + failed + dropped + depth`（守卫固化）；③ 降级三档判定（溢出 > 失败率>1% > 积压>200）各给可解释原因；④ `/api/status` 透出 `writeQueue` + `StatusResponse` 类型同步；⑤ **顺带修边界差一**：旧写法先判 `>500` 再 push，稳态深度实为 501（上限声明与实际不符）→ 改为预留入队位；⑥ 守卫 `tests/unit/write-queue.test.mjs` 8 条；⑦ **负向验证实证**：去掉 `failed++` → 3 红，恢复后 8/8 绿 | ✅ |
| **BL-API-08** | 抽题截断不可辨：`count=999` 静默截到 50，响应无法区分「被截断」与「库里就这么多」 | `Math.min(50, …)` 静默截断；响应只有 `count`，`quota.total` 透出的是清洗后的 n 而非请求量。实测：判断推理请求 999 → 返 42（capped）；请求 50 → 返 42（未 capped，库里就 42 题）——**两者响应同形**（教训㊼ 同族） | — | ① 三件套 `{requested, capped, available}`，`capped` 由同一常量 50 派生；② 保留 `count`/`quota` 向后兼容；③ **修中间层静默丢弃**：`repoData.getRandomQuestions` 逐字段重建对象会吞掉新字段（本轮实测踩到），改显式透传且可空字段不臆造；④ `TRANSPARENT-01` 守卫；⑤ 负向验证：删透传即红 | ✅ |
| **BL-PERF-01** | 大规模图谱布局近似（octree/barnes-hut）未登记（研究04 悬空断点） | 研究04:41 写「V>600 走抽样近似（T-026 登记的 octree 缺口）」，但 ROADMAP 的 T-026 是「图谱学习画像」（cycle-30 另有一个同名 T-026 已清偿的真题卷交互项）——**octree 从未真正登记**，是编号错指造成的悬空；当前 V≈140 未触发 | 当前规模未触发，属前瞻性性能护栏；不与已落地的 FR 布局冲突 | ① 图谱节点数超过阈值（如 V>600）时 O(V²) 斥力计算改近似（barnes-hut/octree 或等价分块）；② 确定性不回退（同输入深相等，SMOKE-GRAPH 族）；③ 阈值由实测标定而非魔数；④ 未达标时白盒如实提示规模上限，不静默卡顿；**RES-04 实测已决策**：`graph-physics.ts:136` 早有 `stride = n>600 ? ceil(n/600) : 1` 抽样降级（等价近似），实测 140 次迭代 N=140/600/601/1200/2000 = 48/416/**285**/896/1242ms——601 因 stride=2 反而比 600 快 31%，2000 节点一次性预收敛仅 1.2s 且确定性 PASS。**结论：现有降级已满足性能目标，octree/barnes-hut 非必要，本条收口为「已决策·不实施」**；若未来 V>5000 再现卡顿，另立新条目并引用本实测基线 | ✅ |
| **BL-UI-13** | papers 模式状态机判别联合 + 长列表虚拟化（研究28 未登记增强项） | 研究28 §8.1/§5 建议把 papers 三模式字符串+多 useState 改判别联合 `mode: browse\|answer\|learn`，并对 >50 项列表做虚拟化；Props 类型化在 BL-UI-01 已覆盖（16 视图 api 签名统一），但判别联合与虚拟化两项无 BL 登记 | 属 P2 增强，非功能缺陷；三模式交互已由 C30/C32 守卫覆盖，改动需同步 render 旅程 | ① papers 三模式状态用判别联合表达，编译期消除非法状态组合；② pool-view/obs-view 列表 >50 项虚拟化或给出性能实测证明无需；③ render PP-30/31b/32/59 逐 mode 回归绿；④ 复杂度预算 ≤180；**RES-04 实测**：papers 列表 739 项 / 单卷答题卡 135 项 / 检索 50 项（确有 >50 场景），但 react-test-renderer 渲染基准 50/100/300/739 行 = 3.5/2.3/5.2/**13.4**ms，远低于 100ms 感知阈值（诚实标注：基准用近似行结构，真实卡片 DOM 更重）。**结论：虚拟化当前无必要（不做）；判别联合属可读性收益、非性能必需，保留为可选增强**——若未来列表引用真实重卡片复测 >100ms，或做 papers 重构时顺带实施，届时同步 C30/C32/render 守卫 | 🟡 |
| **BL-API-12** | 管理数据读侧切库 progress.json→study_event（研究24 C7 缺口终态登记） | 研究24 §四 6「管理数据读侧切库 C7 缺口仍在」，但该账本已加历史快照指针（cycle-50~62 多数完成），C7 是否完成无明确终态；study_event 表已建但「只写不读」（ROADMAP:117 阶段2说明） | — | **RES-03 已决策（零代码路径）**：v9 架构已明确「progress.json 权威 + study_event 只沉淀分析流水 + `readProgressFromDb` 仅做 round-trip 校验不切读」——证据 `http.ts:658-660` 注释、`poolDb.ts:1072-1078`（明写「切换读侧是独立决策，不在本轮偷做」）。研究24 §四 6 已标注该终态。**结论：维持 JSON 权威，C7 不是缺口而是有意设计**；若未来要切读侧，另立新条目走四期迁移（迁移+双写校验+切读+JSON 降级+白盒 tier），不在本条反复。 | ✅ |
| **BL-API-19** | SRS 回炉「双源分裂」：存量错题永不到期（BL-API-10 半修复态复发） | `srsQuestions`（`srs.ts:122-151`）读 **JSON 快照** `progress.wrongBook` 并按 `srsDueAt` 判定到期；而 `/api/wrong`（`srs.ts:261-279`）读**库** `wrong_book`。cycle-72 只给三个**写口**补了 `srsDueAt`，**存量快照条目没有该字段** → `kgSrsIsDue(undefined)===false` → 全部归入 L2 降级集 → L1「到期优先」主分支对老用户**恒空**。**生产实测（2026-12-20, ws=default-7505d64a）**：库侧 27 行全带 `srs_due_at`、未掌握且已到期 **10** 道；JSON 侧 27 行仅 2 行带该字段、到期 **0** 道 → 回炉永远走 FIFO，五箱间隔对存量用户完全失效。用户可感知：答对升到第 5 箱（应 15 天后）的题下一轮立刻又被抽出，升箱毫无意义 | — | ① `kernel.ts` 新增 `kgSrsDueAtOf(item, now)` **读侧归一**：已有合法 `srsDueAt` 原样返回（写口权威）／缺失则由 `(lastAt, box)` 用**与三写口同一公式**推导／`lastAt` 也非法则返回 `null`（绝不臆造到期）；② `srs.ts` 的 `open` 改为「filter → map 归一」链，L1/L2 判定消费归一后的值；③ 取值策略=**读时惰性归一**而非批量迁移（信息本就可再生：`due = lastAt + interval(box)` 是纯函数；下次 `saveProgress` 自然写回 → 幂等收敛、无迁移脚本、无改写用户文件风险）；④ 守卫 `SRS-DUE-11..14`（原样返回／推导／非法 lastAt→null／幂等收敛／回炉必须经归一 + 归一必须在 dueList 之前 + 裸读形态禁止复辟）；⑤ **负向验证**：把 `kgSrsDueAtOf(w, now)` 换回 `w.srsDueAt` → `SRS-DUE-14` 变红，恢复后 14/14 绿；⑥ **生产数据实证**：修复前 L1 到期 0 道 → 修复后 **10** 道（幂等二次归一深相等 true，箱 1 偏移 +1d 正确）；⑦ 同步修正 `SRS-DUE-09` 的形态锚点（`open` 由裸 filter 改为链式，教训④：守卫要跟架构形态同步） | ✅ |
| **BL-DOC-06** | API 参考整篇过时（v1.15.0/60 端点）+ 三道文档门均测不到「文档不描述当前代码」 | `docs/agents/API-REFERENCE.md` 是「改/加 HTTP 端点」第一必读，但端点表**手写**：头部停在「v1.15.0 · 60 端点」（真值 82），§四「深度题库」整节列着 **6 个已在 cycle-62 物理删除的 `/api/naoku/*` 端点**（`naokuApi.ts:16` 明写退役），§十一视图清单列已删除的 `deepbank`、漏掉 `pool`。而 `check-docs`(C1–C7) / `check-facts`(仅端点+工具两类规则，仅 6 个文件) / `gen-facts --check`(只比 facts.json 是否随 manifest 更新) **三道门全绿**——它们检查「文档内数字自洽」与「facts.json 新鲜度」，**从不检查「文档是否描述当前代码」** | — | ① 新增 `scripts/docs/gen-api-reference.mjs`（零依赖，从 `dist/shared/manifest.js` 派生）：受管区协议 `gen:endpoints:begin/end` 按**路径前缀分组**生成端点表（路径/方法/说明/消费方），分组规则是「前缀→组名」而非端点清单，故新增端点自动进组、未登记前缀在 `--check` 报错；② `API-REFERENCE.md` 重写：受管区（自动）+ 手写语义区（SRS 两层语义/三模式矩阵/降级口径/对账三态），**视图清单改为指向 manifest 不复制**（复制即漂移源）；③ `check-facts` 补 `views`/`repos` 两类规则（此前只存在于 facts.json 而无规则消费 → 「17 个视图」长期绿），受检面收窄到「声明当前规模」的文档（TESTING/ARCHITECTURE/CONVENTIONS 含大量历史叙述如「当时只点 3 个视图」「其它 15 仓库」，纳入会制造假阳性——假阳性会训练人忽略门禁，比没有门禁更糟）；④ 门禁三处同源：`npm run docs:api:check` + pre-commit（缺 dist 时跳过而非失败）+ CI「API reference gate」（在 Build 之后）；⑤ **负向验证**：把受管区 `/api/status` 改成 `/api/BOGUS` → `--check` 报「首处差异在文档第 46 行」并 exit 1，恢复后绿；⑥ 修 `README.md:385` 与 `docs/agents/README.md:34` 的 17→16 视图（新规则首次即抓出） | ✅ |
| **BL-API-13** | 行测六模块清单 6 处重复字面量 + 顺序漂移（用户可见） | 「六大模块」在 `adapters/repoData.ts` / `server/planSchedule.ts` / `server/poolTopics.ts` / `server/ws.ts` / `shared/manifest.ts` / `client/views/study-view.tsx` **各写一份**，且顺序不一致（客户端「判断推理优先」vs 服务端「政治理论优先」）→ 练习页模块卡顺序与统计面板/排程长期对不上。**根因不是「忘了抽公共」**：客户端无法 import `repoData.ts`（它 `import node:fs`，会把 fs 拉进浏览器 bundle 且违反 SMOKE-KERNEL-01）→ 只能手抄。另 `ws.ts` 白名单与 `/api/check` 写入侧判据是**两份独立字面量**，不同步即静默数据错位 | — | ① 新增 `src/shared/modules.ts`（零 IO：`XINGCE_MODULE_NAMES` 考纲顺序 + `XINGCE_MODULE_SET` 含「未分类」+ `normalizeModuleName`/`isXingceModule`/`xingceModules`）；② **六消费方全部改派生**（adapter 目录名 `0N-<模块名>` 由模块名派生，客户端换成 `xingceModules()`）；③ 写入侧（`http.ts`）与读取侧（`ws.ts`）共用同一归一函数，消除双白名单；④ bundler `EXTRA_MODULES` 收编 `shared/modules`；⑤ 守卫 `tests/unit/module-ssot.test.mjs` 10 条（形状/顺序/零 node 依赖/六消费方派生/负向禁手写数组/双白名单复辟/目录名派生/bundler 收编）；⑥ **负向验证实证**：把 `planSchedule` 改回手写数组 → 2 红（`MODULE-SSOT-06` + `-07`），恢复后 10/10 绿；⑦ 文档：`CONVENTIONS.md` §3.1 新增「跨半共享业务常量必须放 shared 零依赖层」判据表；⑧ `SMOKE-KERNEL-07` 形态守卫跟架构变更同步（原锚定整行字面量 → 改解析数组并断言包含，教训④） | ✅ |

---

## 6. 完成记录

> 格式：编号 / 完成时间 / 提交 / 验证方式

| 编号 | 完成时间 | 提交 | 验证方式 |
|---|---|---|---|
| BL-PROC-01 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | 本文件存在；各条目三要素齐全 |
| BL-PROC-02 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | 三钩子脚本就位；负向验证（违规提交被拒）见 `docs/agents/REVIEW.md` §5 |
| BL-PROC-03 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `docs/agents/REVIEW.md` + `reviews/` 目录；四员分工表可执行 |
| BL-PROC-04 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `pre-push` 校验分支名；PR 模板含版本时序项 |
| BL-PROC-05 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | 两个 issue 模板含环境矩阵字段 |
| BL-PROC-06 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `CONTRIBUTING.md` §六 变更连带义务表 |
| BL-DOC-01 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `docs/facts.json` 单一事实源；`check-facts.mjs` 全绿 |
| BL-DOC-02 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `check-docs.mjs` 六检；负向验证通过 |
| BL-DOC-03 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `ARCH-LAYOUT.md` + `docs/README.md` |
| BL-TEST-02 | 2026-11-20 | 待提交（反模式清理） | facts 三文件减一；CI 以测试退出码为唯一质量门；端点/工具篡改 exit=1 |
| BL-TEST-03 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `REVIEW.md` §5 负向验证规程 + 3 例记录 |
| BL-TEST-01 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `loader.test.mjs` 17/17；注入 export default → 5/17（负向验证） |
| BL-SEC-01 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | `ISOLATION.md` 三层隔离；KG_PORT 可配置；pid/port 断言；临时目录清理 OK |
| **BL-REL-02** | 2026-11-26 | 29102d2(release v1.34.0) + 884a32f(release v1.34.1) | v1.34.0：facts:check/test:all 全绿 → `.dsh/` 出库 → main+tag+GitHub Release → npm `dsh-kaogong@1.34.0`（认证通道复验 latest）；v1.34.1 补丁：CI 长期红根治 + 2 处生产修复 → npm `dsh-kaogong@1.34.1`（latest=1.34.1）+ tag v1.34.1 + Release |
| **BL-TEST-05** | 2026-11-26 | 50e4c59 / 6808d54 / cc66ea2 / ed7e7c8 / 122e69c / 884a32f | CI 实跑全绿（run 45810676238：51 文件 / 417 断言，建池 68.2s / 题 87,768 / 五维 27,497）；CI 此前连续红 12 次（自 2026-11-21） |
| **BL-UI-06** | 2026-12-05 | 本轮（develop，待提交） | `npm run build` 全绿；DDP-01..04 + RENDER-O-18 实证 ingesting→轮询→ready→停表；全量 62 文件 / 512 断言绿 |
| **BL-PROC-14** | 2026-12-05 | 本轮（develop，待提交） | `packaging.test.mjs` 17/17（含断链守卫）；全量 62 文件 / 512 断言绿 |
| **BL-DATA-01** | 2026-12-05 | 本轮（develop，待提交） | SMOKE-DX-07 + RENDER R-A + unit RA-01/02 全绿；全量 63 文件 / 516 断言绿 |
| **BL-UI-07** | 2026-12-05 | 本轮（develop，待提交） | SMOKE-HIST-14 + RENDER R-C-01 全绿；全量 63 文件 / 518 断言绿 |
| **BL-UI-08** | 2026-12-06 | 本轮（develop，待提交） | HOOK-05/05b + C18-09 + Wrongbook（521 断言）；HOOK-06 + RENDER-P-18（523 断言）；HOOK-07 + HOOK-07b 深链收敛（525 断言）全绿 |

---

| BL-TEST-04 | 2026-11-20 | 892c174(feature/workflow-governance-v1.31) | 端口边界单测通过（负数/小数/70000→8400） |
| **BL-PROC-10** | 2026-11-27 | c733b87(develop 回灌 v1.34.4) | `merge-base --is-ancestor origin/main develop`=0；tag 识别 + SEC-DIST-01 保留 |
| **BL-API-02** | 2026-11-27 | 本轮 refactor/consistency-drift-v1.35 | smoke C70-CONS-01 + 对账零漂移 |
| **BL-DOC-05** | 2026-11-27 | 本轮 refactor/consistency-drift-v1.35 | `check-docs` 六检 + `check-facts` 绿；三处快照标注 |
| **BL-PROC-11** | 2026-11-27 | feat/llm-inject-gate-v1.36 | dump-config + loader 18/18 + 沙箱实测三重证据 |
| **BL-API-03** | 2026-11-28 | feature/image-search-v1.36 | 57 文件/459 断言绿 + 沙箱 models/analyze 链路实测；四员评审 CHANGES-REQUESTED 全修 |
| **BL-PROC-15** | 2026-12-14 | 本轮（feature/DEBT-01） | 生产库实测验收（非重建）：`/api/pool/health` freshness.ready=true / schema=9 / cfPollutionRows=0 / tuxingKadian 1895=1895；`/api/data-domains` 6/6 就绪；87434 题 8 项质量指标全 ok。库已是新版，重建非必要 |
| **BL-REL-01** | 2026-12-14 | 本轮（feature/DEBT-01） | `.github/workflows/release.yml` 落地；`gitkb_check target=workflow` ✅；`REL-01` 守卫 20/20 绿；负向验证两条（write-all 超权 / npm publish 入 CI 均变红） |
| **BL-UI-12** | 2026-12-14 | 本轮（feature/DEBT-01） | `useAutoRetry` + 四处修复；`C36-01` 加 render 守卫 10/10 绿；负向验证（onClick 置空 → 报「重试未真正发起 /api/repos 请求」）；全量 63 文件 / 549 断言绿 |
| **BL-A11Y-01** | 2026-12-14 | 本轮（feature/DEBT-01） | 四级文本色重排 + `A11Y-CONTRAST-01` 实测守卫；client-arch 56/56 绿；负向验证（回落 #94a3b8 → 报 2.56<4.5）；全量 549 断言绿 |
| **BL-SEC-02** | 2026-12-15 | PR #35 + #36 (v1.43.0) | 显式 `auth: required` + engines 下界 `>=0.2.3-alpha.1 \|\| >=0.3.0-rc.0`（上界开放）；`AUTH-01` 守卫 + 负向验证；沙箱四探针 + cookie 合法路径 200 + 浏览器 0 alert；npm `dsh-kaogong@1.43.0` 发布并核包内 auth；已回复上游 PR #23115 请复核 |
| **BL-API-10** | 2026-12-19 | feature/API-10-srs-interval | ① `kernel.ts` 新增 `KG_DAY_MS`/`KG_SRS_INTERVALS`/`kgSrsBox`/`kgSrsIntervalDays`/`kgSrsDueAt`/`kgSrsIsDue` 六件套（单一事实源）；② **三写口同源**：`srs.ts` 降箱/升箱、`http.ts` 判分单条 upsert、`poolDb.ts` 整本镜像、`historyApi.ts` 补录全部调 `kgSrsDueAt`（消除零偏移 + 镜像写 NULL + 顺序依赖）；③ 回炉新增**到期优先 L1 + 降级 FIFO L2** 两层语义，透出 `srsDueBased`/`srsDueCount`/`srsPendingCount`/`srsIntervalDays`；④ UI 错题本显示「已到期 / 下次 MM-DD」+ 箱位间隔 title；⑤ 守卫：`tests/unit/srs-due.test.mjs` 10 条 + `tests/smoke/srs.test.mjs` §11b 运行时段（答错+1天/升箱+2天/未到期降级/到期优先/双源边界）；⑥ **负向验证实证**：变异 `kgSrsDueAt` 为零偏移 → 3 红（含运行时「实测 0.000 天」），恢复后 17/17 绿；⑦ 全量 `npx vitest run` **64 文件 / 571 断言**绿（基线 561 + 新增 10） |
| **BL-API-13** | 2026-12-19 | feature/API-13-module-ssot | ① 新增 `src/shared/modules.ts` 六件套（`XINGCE_MODULE_NAMES` 考纲顺序 / `XINGCE_MODULE_SET` 含「未分类」/ `normalizeModuleName` / `isXingceModule` / `xingceModules` / `UNCLASSIFIED_MODULE`）；② **六消费方全部改派生**（`repoData` 目录名 `0N-<模块名>` 由模块名派生、`planSchedule`/`poolTopics`/`ws`/`manifest`/`study-view` 同源）；③ 写入侧（`http.ts`）与读取侧（`ws.ts`）共用 `normalizeModuleName`，消除双白名单；④ bundler `EXTRA_MODULES` 收编 `shared/modules`（40 模块合并）；⑤ 守卫 `tests/unit/module-ssot.test.mjs` 10 条 + `SMOKE-KERNEL-07` 形态守卫同步（原锚定整行字面量 → 改解析数组，教训④）；⑥ **负向验证实证**：`planSchedule` 改回手写数组 → 2 红（`MODULE-SSOT-06`+`-07`），恢复后 10/10 绿；⑦ 文档 `CONVENTIONS.md` §3.1 新增「跨半共享业务常量必须放 shared 零依赖层」判据表 |
| **BL-API-18** | 2026-12-19 | 0d848dc (feature/API-18-review-verify) | ① 详情页校验答案内联入口 + 锚点；② render mock 补齐；③ 守卫 6 条（端点首测，含幂等/校验/缓存级联）；④ 负向验证：删 invalidateStatsCache → 1 红，恢复 6/6 绿 |
| **BL-UI-16** | 2026-12-19 | c89d939 (feature/UI-16-dead-fields-wiring) | ① SRS 三字段渲染（徽章+锚点+单卷清空）；② 配额三件套渲染（两原因文案可分辨）；③ 真题卷未就绪两态+两去路+onGo 接线；④ 守卫 5 条；⑤ 负向验证：删锚点 → 3 红，恢复 5/5 绿 |
| **BL-API-17** | 2026-12-19 | 08e925d + bd41246 (feature/API-17-pool-wrong-semantics) | ① `POST /api/wrong` 主动标记通道（不写 history、不标 import）+ 客户端改接 + manifest 双 method；② consumer 词表分层机器化 + 对账双维度；③ 守卫 6+5 条；④ 负向验证：改回补录通道 → 1 红，去 shell 检查 → 3 红，恢复后 11/11 绿；⑤ 实测 123 consumer 零 unknown |
| **BL-API-16** | 2026-12-19 | 3d689d6 + 5bbea29 (feature/UI-15-wrongbook-remove) | ① 模考错题复用 `srsHooks.upsertWrong` 入本 + 三判据 + 出处标注 + `collected` 可观测；② 守卫 4 条运行时断言；③ 负向验证：放宽判据 → 2 红（空白/答对题各塞 135 条），恢复 4/4 绿；④ 顺带修 `clearProgressNamespace` 只删 JSON 不删库的测试基础设施缺陷 |
| **BL-UI-15** | 2026-12-19 | b8cf137 (feature/UI-15-wrongbook-remove) | ① 移除按钮 + 两步二次确认 + 锚点；② `wbTick` 删后重取；③ 失败不假装成功（保留条目 + 显示原因）；④ 守卫 6 条；⑤ 负向验证：去两步确认 → 1 红，恢复 6/6 绿 |
| **BL-API-15** | 2026-12-19 | 9830d42 (feature/API-15-orphan-truth) | ① `KG_EDGE_REL` 生产/消费边分离 + 按角色分方向判据；② `orphanBasis`/`orphanCount` 口径自证；③ 守卫 7 条含合成图真值验证；④ 负向验证：改回总入度 → 3 红，恢复 7/7 绿 |
| **BL-PERF-06** | 2026-12-19 | feature/PERF-06-write-queue-observability | ① 四计数 + `writeQueueSnapshot()`（含 healthy/degradedReason）；② 记账恒等式守卫；③ 降级三档（溢出/失败率>1%/积压>200）；④ `/api/status.writeQueue` + `StatusResponse` 类型；⑤ 修溢出边界差一（稳态 501 → 500）；⑥ 守卫 8 条 + 负向验证（去 `failed++` → 3 红，恢复 8/8 绿）；⑦ 全量 65 文件 / 582 断言绿（当轮） |
| **BL-API-14** | 2026-12-19 | feature/API-14-host-compat-p1 | ① **三处 P1 宿主契约错配**修正（真机 0.3.0-rc.4 asar 源码取证）：`presentCall/presentResult` 的 `content` 改 `ContentBlock[]`（曾直传 string，JS 层不校验故长期隐形）+ **撤回 C29 错误结论**（内置 Web Client 根本不消费这两个方法，走 `tool.call.toolview`）；`image/svg+xml` 从**入模**白名单剔除（拆 `IMAGE_MIME` 出图表 / `ADMISSION_MIME` 入模表，宿主 `ImageMediaType` 仅 png/jpeg/webp/gif 四值）——此前 svg 放行后在下游抛 `UNSUPPORTED_IMAGE_TYPE` 被 catch 成「模型调用失败」，用户查不到真因；`sessions.scope().workspacePath` **不存在**（`AgentContext` 只有 remote；全 asar 扫 `workspacePath` 仅 12 处且全在 workspace-files/profile/chat-import）→ 旧三级兜底恒不命中、try/catch 让它静默成功；改 `{key,basis}` 并在面板如实显示「按会话隔离」；② P2：`dshReleases` 补 `0.3.0-rc.4`（真机版本，此前只到 rc.2）+ 更正「它是兼容闸门」的事实错误（宿主零引用，真闸门是 `engines.dsh` 独占判定 + `includePrerelease:true`）+ 提交钩子 SCOPES 补 perf/cache/telemetry/compat；③ 守卫 `tests/unit/host-contract.test.mjs` 9 条；④ **负向验证实证**：svg 加回入模表 → HOSTC-01 红，恢复后 9/9 绿；⑤ 全量 67 文件 / 599 断言绿 |
| **BL-API-19** | 2026-12-20 | feature/API-19-srs-dual-source | ① `kernel.ts` 新增 `kgSrsDueAtOf(item, now)` 读侧归一（合法原样／缺失由 `(lastAt,box)` 同公式推导／`lastAt` 非法→`null` 不臆造）；② `srs.ts` 回炉 `open` 改「filter→map 归一」链，L1/L2 消费归一值；③ 惰性归一而非批量迁移（纯函数可再生、下次 saveProgress 自然写回、幂等收敛、不改写用户文件）；④ 守卫 `SRS-DUE-11..14` 四条；⑤ **负向验证**：`kgSrsDueAtOf(w, now)`→`w.srsDueAt` 使 `SRS-DUE-14` 变红，恢复后 14/14 绿；⑥ **生产数据实证**（ws=default-7505d64a）：修复前 L1 到期 0 → 修复后 **10** 道，幂等 true，箱 1 偏移 +1d 正确 |
| **BL-DOC-06** | 2026-12-20 | feature/DOC-06-api-ref-generator | ① `gen-api-reference.mjs` 从 `dist/shared/manifest.js` 派生受管区（按路径前缀分组，82 端点/12 组）；② `API-REFERENCE.md` 重写为「受管区 + 手写语义区」，视图清单改为指向 manifest 不复制；③ `check-facts` 补 views/repos 两类规则 + 受检面收窄到声明型文档；④ 门禁三处同源（docs:api:check / pre-commit / CI 在 Build 之后）；⑤ **负向验证**：受管区改 `/api/BOGUS` → `--check` 定位到第 46 行并 exit 1，恢复后绿；⑥ 新规则首次即抓出 `README.md:385` 与 `docs/agents/README.md:34` 的 17→16 视图 |
| **BL-UI-17** | 2026-12-20 | c401c52 (feature/UI-17-cross-layer-emoji) | ① 服务端频道 icon→语义 key + `isKgIconName` 边界守卫（未知 key 降级不渲染）+ KgIcon 渲染；② `NODE_META` icon 空串 / `HUASHENG13_META` 六模块 emoji→语义 key；③ 旧 SPA 全量去 emoji（favicon 换纯 SVG 书形路径）+ host 工具输出去 emoji；④ 零依赖性能：`PoolSearchRow` 与旧 SPA `.sres/.wcard` 加 `content-visibility:auto`；⑤ 守卫 `CLE-01..06`；⑥ 全量 76 文件 / 654 断言绿 |
| **BL-UI-14** | 2026-12-19 | feature/UI-14-deadend-fixes | ① **P0 日进度无法推进**：`progress.day` 唯一写入口 `POST /api/progress` 原生 UI 零控件 → 用户永远停在 D1；且 plan-view 的 `curDay` 错取 `plan.day`，而 `/api/plan` 是**模板端点**（`makeStudyPlan` 返回 `{phases,days,raw}`，**无 day**，沙箱实测 `plan.day` 为空）→ 「今天」高亮/排程画像/仪表盘进度全部错位。修法：plan-view 新增第三数据源 `/progress` 作 `curDay` 唯一来源 + 「前一天/完成今日」控件（规范 POST：`JSON.stringify` + `Content-Type`）+ `progTick` 显式刷新令牌参与 deps + `data-kg-cur-day` 锚点；进度未记录时如实显示「按第 1 天」不假装；② **P1 练习空态死路**：服务端池未就绪时返回 `{questions:[],hint,ingesting}`，UI 只取 `questions` 就 return → hint 丢失 → 用户看「试试其他模块」不知题库没装。修法：`emptyInfo` state 存 hint/ingesting + 三条去路（换模块/重新抽题/去题库管理）+ 两态专用说明（`data-kg-empty-state=ingesting\|not-ready`）；顺带补 `NativePracticeView` 的 `onGo` 声明（父层早已注入但组件未解构 = 死参数）；③ 守卫 `tests/unit/deadend.test.mjs` 8 条；④ **负向验证实证**：curDay 改回 `plan.day` → 2 红，恢复后 8/8 绿；⑤ **沙箱端到端实测**：`day=1 → POST 7 → GET 7`（持久化成立）、`day=0` 被拒保持 7、`day=99` clamp 到 30、`/api/plan.day` 确认为空（根因确证）；⑥ 全量 68 文件 / 607 断言绿 |

---

## 7. 维护约定

- **每轮迭代收口前**：复核全表状态与代码现状是否一致，防「以为做了其实没做」。
- **每个 PR 合并前**：确认本次工作对应的 BL 条目状态已更新。
- **发布前**：确认无 P0 处于 ⬜/🟡；有则不得发布（见 `BRANCHING-STRATEGY.md` §6.2）。
- **新增条目**：先查是否已存在同类条目，禁止重复登记。
