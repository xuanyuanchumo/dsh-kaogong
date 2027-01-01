---
title: 75 · 迭代 VII 数据流向、全链路完整性与用户体验闭环
status: current
updated: 2027-01-02
---

# 75 · 迭代 VII 数据流向、全链路完整性与用户体验闭环

> 基线：`develop @ 7adb9b4`（v1.57.0）之后，当前分支 `feature/AUDIT-08-ingest-closure`（沿用已验证的 `feature/AUDIT-07-iter6-closure` 提交史但按合规命名新建独立工作分支）；实现与文档本地提交 `7375412`（未推送）。
> 边界：主力 profile、真实数据库/真实宿主只读；所有写入/测试使用自有隔离 `KG_DATA_DIR`、自有临时端口与自有 `DSH_HOME`；仓库并行开发者改动不覆盖。

## 1. 需求与数据流模型（从给定参考推进到现行实现）

参考链「多外源仓库 → 各自适配器（通用 + 仓库适配）→ 整理清洗 → 统一数据库（题库/知识方法论/图路径/图特征）← 项目功能后端（增删查改）→ 项目前后端接口 → 前端（显示与渲染）」在当前项目中的落点如下：

| 层级 | 模块/契约 | 本轮检查结论与补齐 |
|---|---|---|
| L1 外源只读 | 16 数据根仓库、`REPOS_META` | 上游只读、不写入；真实用户数据根/上游仓库未由本轮写入 |
| L2 适配器 | `poolSources` 注册表 + `poolSourceImpls/Json/Knowledge` + 各库专用适配器 | 修复投影非原子/不校验/旧投影复用；naoku 专属指纹不再空；所有源部分失败不伪装成功；跨源内容指纹统一；关系/出处/解析版本统一合并目标；图片资产清单与证据口径统一 |
| L2.5 清洗/规范化 | `shared/kernel.kgNormalizeOptions`、`adapters/questionImageEvidence`、`contentFingerprint`、`deriveCanonicalId` | 富数组/对象/label+text 归一为 `{A:文本}`，选项键与文本不再错位；图片因子跨 `<img>`/kgimg/Markdown 统一，不同图保留区分；canonical 规则 qid > fp > 内容因子 > hash |
| L3 统一库 | `.kaogong.db` SQLite WAL schema v10；派生域 vs 用户态 | 全量/增量事务统一故障回滚；空指纹不跳过增量；派生悬空引用清理（relation/question_source/question_analysis）幂等不碰用户态；错题镜像纯增量不差集删库；显式移除/撤销与镜像同队列有序执行；人工裁决保持跨重建权威 |
| L4 服务端 | 域工厂、pool/SRS/history/paper/methodology/search 等 | 读/抽题/检索/诊断/重建/按需摄入受管 worker；HTTP 路由错误与业务错误分层；不完整请求 400 不触发业务；同根配置刷新不换代；重建收尾/超时预算与 worker 启动窗口取消闭环 |
| L4.5 接口/投影 | 同源 `/kaogong/api/*` + 独立端口 `/api/*`；`manifest` 能力 SSOT | `/api/check` 权威答案投影、`/api/paper/exam/submit` 统计与错题 canonicalId 完整；补录服务端重算 v4 `questionSig` 拒绝伪造；错误体保留 hint/retryable/code；`BAD_REQUEST→400` 显式机器码契约 |
| L5 前端 | React 18 原生面板/combo 工厂、视图自治 fetch、hooks/请求槽 | 图推空/未就绪不再崩 ErrorBoundary；专项判分仅确认成功才计分与揭示、用服务端权威答案，旧回包不落；弱依赖结构化 error 卡片降级；papers 错误不误报未安装；知识/方法论/补录检索 Abort+代次防旧响应覆盖新源新词；滑动白盒/覆盖/trace 错误不谎报齐全，过期语料入口真按钮并透传 onGo |

## 2. 数学模型/数据结构/算法与逻辑闭环审计

### 2.1 已有正确实现（复核保留）

- 抽题配额：`kgTakingCount` 对缺省/非法/0/负/小数/上限的边界归一化；分层抽题 L0 材料组/L1 带图/L2 五维/L3 普通由 `poolSample` 确定性配额；弱点权重 `w=1/(rate+0.15)`、`W=w(1+b)` 与 Hamilton 最大余数分配由 `shared/kernel`/`planSchedule` 单一实现；同输入输出深等。
- SRS：五箱间隔 `[1,2,3,7,15]` 天、`kgSrsDueAt/Of` 读侧自愈与到期优先 FIFO 降级；`kgSrsBox` 边界、`kgTrimWrongBook(300)` 统一内核；本轮保持，并修复模考与补录进入本后对权威/统计的边界。
- 存储：schema v10、迁移只追加、`withTx/withTxAsync` 嵌套深度与异步根排队；派生库重建不碰用户态；图片不复制进库、经安全路径/扩展名媒体端点；本题库问答/判分/错题/补录各域权威按域划分。

### 2.2 本轮发现缺口、修复与验证

1. **投影与指纹**：旧 `ensureNaokuDb` 直接 `writeFileSync(target)`、已存在即复用；`naoku` 指纹为空串；增量跳过条件 `prev[id] && prev[id]===fp` 令空指纹在更新后仍被 skip。修复见 `src/adapters/naoku.ts`、`poolSources.ts`、`poolIngest.ts`；测试 `audit08-data-flow.test.mjs` 覆盖原子合并、损坏重建、上游变化指纹、空指纹不可跳过；水沙 predata 自验。
2. **故障闸与异常吞没**：naoku/json/knowledge/gwy/impls 写入失败计入 `lastError/errorCount`，`ingestAll` 将所有该类失败归为 exception，`rebuildPool` 全量+增量统一回滚；naoku 形态/投影打开失败抛错；部分失败不再假成功或丢源。回归 `rebuild-safety`、`audit08-data-flow`。
3. **跨源指纹失配**：旧 `contentFingerprint` 数组分支把 label 当 key/html 当文本，naoku 与 xingce-app 同题交集 0。现统一 `kgNormalizeOptions` 并统一图片因子；`audit08-data-flow` 行为断言三者等价、不同图/不同选项不碰撞；旧静态守卫更新为意图（占位收集 + 由图因子保留）。
4. **关系/合并完整性**：旧 naoku 将整段 `mother` 文本拼成 `q:<文本>` 生成悬空 `DERIVED_FROM`，9 组姊妹 qid 合并后相关关系/出处置于幽灵 qid。现 qid→canonical 映射覆盖题目、出处、review、analysis（所有适配器用 `r.mergedInto||canon`），related 后置解析有效映射；`mother` 仅文本；images 汇总题面/选项/材料与有效题面 img_refs（解析图排除）；`poolMaintenance.pruneDanglingQuestionDerivatives` 幂等清理悬空派生，重建 worker 与后台维护迁移 `question-derived-integrity-v1` 落地；`audit08-data-flow` 断言只删不存在的 question-kind 引用、合法 kadian/用户态不变。
5. **事务二次回滚误标**：`poolWriteQueue` 已确认回滚后再次 ROLLBACK 报错被误写成 `commitUnknown/rollbackFailed`；现记录已回滚状态，已确认自动回滚也标 `rolledBack`，事务关闭状态正确。
6. **用户态镜像与撤销**：镜像是否按 JSON 差集删库、错题删除与旧镜像队列次序、在线答错命中旧补录错题撤销误删、`importedSigs` 过滤 undone、补录仍用旧 v1 指纹且信任客户端签名。修复：镜像纯增量 UPSERT；`saveProgress` 同步入队；remove/undo 删除同队列排后；转在线清 origin_batch 保留 SRS；撤销仅删纯补录错题并释放本批指纹；身份统一 `questionSig` v4 服务端重算，拒绝伪造/不一致；`audit08-data-flow` 单测覆盖伪造拒绝、长前缀两题不误合、在线错题撤销仍留、台账释放可重补。
7. **模考闭环**：`paperApi.exam.submit` 只对实际作答者累加分模块 `answered`；错题 canonicalId 取 `q.canonicalId||q.id`，写入 `lastResult='wrong'`/最近作答/到期并同步库，答错不入本未作答空答案；`em...` 对真实创建进行回读。
8. **HTTP/安全**：`readBody` 遇断连/截断/Content-Length 不足标记 incomplete，两通道返回 400 且不进 handleApi，不能把断连空串解释成 `{}` 触发默认全量重建；`statusForPayload` 显式 `BAD_REQUEST→400`（业务 POOL_NOT_READY 等仍 200）；`audit08-data-flow` 用真实 Node HTTP/TCP 半包断连与正常空请求验证。
9. **生命周期**：`shutdownPoolRebuild` 忽略超时竞态并二次 await；`ownedWorker` 启动窗口取消提前兑现 stopped；spawn 工厂仅查 active；同根 mirror-only 保存无条件重建域，旧只读/回填逃过 shutdown；poolApi close 预算未按实际等待扣减。修复后 `worker-ownership-protocol` 变更断言验证迟到句柄 terminate+exit 才 stopped；`read-worker-lifecycle`/`rebuild-safety`/`audit04-rebuild-cancel` 定向通过；同根刷新不换代、域旧实例保留。
10. **前端/UX**：图推未就绪/空过滤列表 `q.catName` 崩 ErrorBoundary，分类错误变假健康，提交错误被丢弃且计分；专项刷题结构化 /api/check 错误被当答错、旧本地答案覆盖权威、无条件入本文案；useApiMany 弱依赖 error 拖垮整页；useApiData fallback 吞结构化 error；papers 查询错误误报未安装；知识检索/方法论文档检索/补录搜索旧响应乱序覆盖新请求；方法论文档练习清单请求失败只当空清单；方法论覆盖 error 被吞成“无覆盖缺口”、trace 过期语料链不可达；obs 弱方法论卡缺 onGo/吞错误。修复为新请求槽 `useKgSearchSlot`（Abort+ticket+卸载）、判分布尔/错误/权威答案/Abort 代次、弱依赖卡片隔离、空态/错误分流并透传 onGo、`Hs13Practice` 文档清单结构化/网络错误显示并重试；真实 React 构建回归 `tests/render/audit08-client-regressions.test.mjs` 6/6（含新增三组练习清单断言），既有 `tests/smoke/client-arch`/`dead-fields`/`ongo-chain`/`biz-closure`/`deadend`/`error-retry` 102/102。

### 2.3 文档治理

- `docs/agents/DATA-FLOW.md` 全量重写为现行按域权威/受管 worker/错误契约/UI 数据流（旧 v1.31 直读与保留直读面移除）。
- `STORAGE-LAYER.md` 增 §3.3f（本轮合同）并纠正过时 I3 `media_ref`/基线数字；`API-REFERENCE.md` 更新 HTTP 错误与准入语义、`/api/check` 权威答案；`ARCHITECTURE.md` 更新显式异步域循环、迁移激活闸、方法论 knowledge 读；`ARCH-LAYOUT.md` 登记 naoku 投影/维护/请求槽职责；`CHANGELOG.md`/`BACKLOG.md` 与索引同步。

## 3. 全量回归与边界

- 定向回归：`tests/unit/audit08-data-flow.test.mjs` 5/5；`tests/render/audit08-client-regressions.test.mjs` 6/6；`tests/unit/mirror-columns.test.mjs` 5/5、`worker-ownership-protocol` 4/4、`read-worker-lifecycle` 10/10、`history.test.mjs` 12/12、`huasheng13-runtime2.test.mjs` 12/12、以及客户端/服务端专项均通过；
- 全量：自有隔离全量库 `iter6-testroot`（只读复用的 clone 副本） + `KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data`（只读上游）复跑见 §4；Loader 21/21；类型门/构建/combo通过；
- 沙箱：自有 `DSH_HOME`/profile/端口与隔离副本，验证插件加载、/api/status、关键端点（含错误路径）与退出/端口释放，见 §4；
- 边界：未执行真实桌面安装器或升级、未修改/升级主力 profile 与真实数据库（真实库仍只读、mtime/size未变）；真实宿主仅只读核验且仍运行发布版旧构建（`/api/huasheng13/trace` 仍复现 `idx.raw` 旧错，新修复在隔离沙箱/开发构建生效，未部署到主力）；未宣称全 UI 可访问性矩阵、所有宿主版本或大库压力完全认证；BL-AUDIT-07/BL-LIFE-11/BL-PERF-09 等未完成项继续登记 BACKLOG。

## 4. 实跑证据（最终汇总）

### 4.1 构建与回归

- 全量脚本：`npm run test:all`（`tsc && bundle-client && assert-combo && loader.test.mjs && vitest run`）。隔离环境：`KG_DATA_DIR=D:\Projects\TraeProjects\kaogong\dsh-kaogong\_tmp\data12-verify\iter6-testroot`（自有全量副本，1.5GB 级），`KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data`（只读上游仓库），`DSH_HOME=_tmp\iter15-sandbox-home`，`KG_PORT=19397`；完整日志 `_tmp\iter15-test-all.log`。
- 实跑输出摘要：`[bundle-client] 已合并 75 个模块 → dist/client/client.js（1007.3 KB）`；`[assert-combo] 首次: combo 形态 OK`；`═══ Loader 入口: 21/21 通过 ═══`；`Test Files  171 passed (171)`、`Tests  1301 passed (1301)`、`Duration 189.16s`、`EXIT=0`（日志 `_tmp/iter15-test-all.log`）。
- 专项：`tests/unit/audit08-data-flow.test.mjs` 5/5（naoku 原子投影/来源指纹变化/损坏重建；contentFingerprint 富数组/对象/label+text 等价与图片因子；悬空派生仅清 question-kind、保留合法引用且幂等；补录 v4 伪造拒绝/在线错题撤销保留/镜像纯增量；BAD_REQUEST→400/真实 HTTP 截断请求不触发重建）；`tests/render/audit08-client-regressions.test.mjs` 6/6（真实 React 构建：图推空态与分类/判分错误、服务端权威答案、弱依赖隔离、检索竞态/卸载取消、方法论 onGo 透传/coverage error、练习清单错误与重试）；对应日志 `_tmp\iter12-audit08-special.log`、最终复跑 `_tmp\iter15-target.log`（4 文件 26/26）。
- 文档门实跑：`docs:check` ✅ 120 篇 C1–C7；`facts:check` ✅ 7 类；`docs:api:check` ✅ 83 端点一致；`facts:sync:check` ✅ README 受管区一致；`git diff --check` 无输出。

### 4.2 自有隔离沙箱实测（rc2 CLI，非桌面升级）

- 环境：官方 rc2 CLI `0.3.0-rc.2`（`../_dshcli/node_modules/@deepseek-ai/dsh/lib/bin.js`），自有 `DSH_HOME=_tmp/data12-verify/iter6-sandbox/home`、profile `sb-kaogong-iter6`（`dsh-kaogong` 为 `link:` 当前工作区，实时加载本轮构建）、自有 `KG_DATA_DIR=_tmp\iter14-sandbox-data`（从全量库完整复制的新副本）、`KG_REPOS_DIR=...\data`（只读）、`KG_PORT=19422`、Web 端口 19421；未触碰主力 8400/真实数据库。最终构建（`dist/client/client.js` 1007.3 KB、`mtime 2027/1/2 2:46`）复跑的探针证据在 `_tmp/data12-verify/iter6-sandbox/evidence/iter08-sandbox-probe.json`、日志 `_tmp/iter15-sandbox-probe.log`。
- 探针最终实跑 `ok:true`、进程 `pid=79260`、`firstReadyMs=5612`、`apiPort=19422`、`writeQueueHealthy=true`；`/api/capabilities` http 200 → endpoints 83 / tools 6 / views 16；`/api/history/search?q=最接近` http 200 / 88ms / total 2（contentSig 存在）；`/api/pool/search?q=图形推理` http 200 / 72ms / count 3 / engine `fts5-trigram`；`/api/search/unified?q=图形推理` http 200 / 372ms / total 30（docs 20、history 1、huasheng13 3、kadian 3、pool 3）；`/api/huasheng13/trace` http 200 / error null / indexed true / source db / degraded false / allDeclared true；`/api/tuxing/cats` http 200 / ready true / total 354 / cats 13。
- 错误路径：`POST /api/pool/review {}` → 400 `BAD_REQUEST`、`retryable=false`、有 error；`GET /api/huasheng13/doc`（无 file）→ 400 `BAD_REQUEST`、有 error+hint；`POST /api/wrong/remove` 带 `Origin: https://evil.invalid` → 403；`status.dbPath` 在自有 `_tmp/iter14-sandbox-data` 副本内、自有端口/自有 PID 全部匹配；启动输出无 `skipping profile bundle` / `did not activate` / `uncaughtException` / `UnhandledPromiseRejection`，stderr 为空。
- 退出与隔离：探针 `finally` 发 `SIGTERM` 后 `softStopTimedOut=false`、`stopMs=101`、子进程已消失（`process.kill(pid,0)` false）且 19421/19422 两端口均不可连接；Windows Node 上 SIGTERM 为强制终止，`exitSignal=SIGTERM`/`exit=null`，不宣称优雅退出 ack/NSIS 升级路径。
- 说明：本轮前两次探针的 `stopMs≈14s` 是脚本误把 Windows `close`/`exit code=null` 当未退出导致的计时假象；修正为 `exit` 事件 + `exited` 标记后实测 101ms（修复前同平台 `iter14-sandbox-probe-final.log` 亦为 101ms/pid 68940），未改宿主/业务退出逻辑。

### 4.3 真机只读核验（未升级主力、未写真实库）

- 真实宿主只读：`GET http://127.0.0.1:8400/api/status` → `200 app=dsh-kaogong version=1.57.0 pid=71000 port=8400`；`/api/capabilities` → endpoints 83 / tools 6 / views 16。真实宿主仍运行**发布版旧构建**：其 `GET /api/huasheng13/trace` 返回 `error=方法论域内部错误：Cannot read properties of null (reading 'raw')`（研究 74 修复项），说明新开发线尚未部署到主力，真机不能作为新代码已运行证据。真实库 `C:\Users\86156\.dsh\kaogong\.kaogong.db`：`Length=1519247360`、`LastWriteTime=2027/1/1 14:17:52`，与审计前一致，未写入、未备份回滚、未操作更新器/NSIS/主力 profile。
