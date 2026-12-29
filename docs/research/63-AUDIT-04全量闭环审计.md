---
title: 63 · AUDIT-04 全量闭环审计：答案裁决、数据投影与生命周期
status: current
updated: 2026-12-29
---

# 63 · AUDIT-04 全量闭环审计

> 审计基线：`feature/UI-37-repo-browse-cancel` @ `808387e`（v1.54.1）。
> 实现分支：`feature/AUDIT-04-closure-hardening`。参考 DSH 官方插件知识库、运行中 0.3.0-rc.5 宿主包、研究 26/27/28/33/41/42/43，以及独立草稿 UI-24/28–36。
> 证据纪律：结论来自源码、真实只读数据或可控夹具；不将只读审计、静态验证、行为回归与真机浏览器验证混称。

## 1. 基线（修复前实跑）

- `npm run build`：0 error TS，72 个 client 模块合并，`assert-combo` 通过。
- `npm run test:all`：Loader 入口 21/21；Vitest **123 文件 / 1032 测试通过**，退出码 0。
- 四道文档门：`docs:check`（87 篇）、`facts:check`、`docs:api:check`（83 端点）、`facts:sync:check` 全绿。
- 基线全绿并不代表闭环：以下缺口全部在既有通过测试之外，且各有可解释的用户后果。
- 真实数据只读事实：`review` 53 行，均可 `JOIN question`，修正值与 `question.answer` 无差异；本机主库 86,668 题中 naoku 可作答单选的 **27,135/27,135** 行 `options` 为 JSON 富数组。

## 2. 发现与修复

| ID | 证据与根因 | 影响 | 本轮修复 |
|---|---|---|---|
| BL-API-28 | `poolApi.ts` 旧写口只写派生 `review`；`poolIngest.ts` 全量重建清空并重灌上游 `review_verified`；详情的七段读取、`questionToLegacyRow`、回炉及试卷读层都不消费人工裁决 | “校验答案”看起来成功，但同页仍示旧答案；后续判分/回炉与重建后的答案脱节；写失败 catch 后也可能假成功 | v10 `question_review` 用户态表（按 canonical_id，同数据根跨工作区共享，不入 `POOL_TABLES`）；`saveQuestionReview` 同事务验证题目存在、规范化、同步错题快照并按新答案重算单选/占位标记；`applyEffectiveReview` 统一投影到详情、抽题、SRS/题库搜索、图推、真题卷；重建尾部只还原派生标记不覆盖裁决；失败明确返回错误；UI 显示成功态、错误锚点、同步刷新父层详情并做同步忙态闸防双击 |
| BL-DATA-08 | `questionToLegacyRow` 将 `poolQuestionDetail` 的富选项数组原样下发，而 `poolRowToQuestion` 与客户端 `poolOptionsOf` 各自归一 | `/api/pool/questions`→`detailBatch`→回炉/练习的 naoku 题选项可能显示 `[object Object]`、键 0/1/2/3 | 服务器投影层归一为 `{A:文本}`；保留原始富选项到规范对象的映射；实际只读池行复核；新增 `normalizeOptions` 纯函数、同源选项/答案测试 |
| BL-DATA-09 | 写入 `progress.history[].date` 用 UTC ISO 切日，`/api/stats` streak 用本地日历拼日键；UTC+8 00:00–08:00 写入与本地口径错位 | 凌晨学习后“连续学习”少一天、甚至归零；“今日/趋势”分桶错位 | 内核 `kgDayKey`/`kgPreviousDayKey` 本地自然日纯函数，`/api/check`、补录与 `/api/stats` 三处同源；冻结时钟单测覆盖跨月/闰年/连续日/断连与昨天续算 |
| BL-SEC-08 | GET 默认 `private,max-age=30`，只黑名单少数实时接口，漏掉 progress/wrong/stats/pool/repos 等用户态；写后浏览器仍命中旧值；gzip 设置 Vary 覆盖独立端口 Origin | 判分/错题增删/重建后的刷新最多陈旧 30 秒，监控或客户端误读状态 | `cacheControlFor` 反转为默认 `no-store`，仅 `GET /api/papers`、`/api/paper`、`/api/plan`、`/api/essay/list` 纯内容白名单允许私有缓存；HEAD/其余方法全部不缓存；错误响应强制不缓存；`mergeVaryHeader` 合并 Origin/Accept-Encoding 并去重；真实 HTTP `node:http` 写后读回与 gzip 行为回归 |
| BL-SEC-09 | 同源通道无视 `statusForPayload` 固定 200；两通道把非法 JSON 错误映射 500 并回显原始 `e.message` | 405/404 在监控和客户端被伪装成功；异常原文可能泄漏内部路径/SQL；畸形请求收到 500 | 两通道共享 `parseJsonObjectBody`：非法/非对象/尾随垃圾→400 BAD_REQUEST；空体→{}；同源状态映射 405/404/413/403；未捕获内部异常 500 INTERNAL 受控文案并仅写本地服务日志；业务域错误保留原载荷；两通道真实行为测试 |
| BL-SEC-10 | adopt 判据 `if (dbp)` 在 `dbPath` 缺失时跳过数据根检查 | 池尚未打开/失败的别的 profile 可能被误 adopt，导致沙箱读写主力数据 | 无有效 `dbPath` 一律不 adopt；dbPath 与本进程数据根下 `.kaogong.db` 规范化全路径/父路径一致才复用；app/version 仍必须匹配；四种拒绝与同根成功行为测试 |
| BL-LIFE-08 | `runRebuildInWorker` worker 与 `rebuildJobs` 状态隐藏于闭包/模块；host cleanup 只关库未 terminate 活跃 worker；`startServer`/`initPoolDb` 异步结果卸载后迟到仍写入 | 重建中热卸载/HMR 留下旧代 worker 写盘、端口/DB 句柄泄漏或新代再次启动双写 | 重建层 `runRebuildInWorker` options.signal + `activeRuns`/`cancelActiveRebuilds`/`resetPoolRebuild` + epoch，旧代 done 不得写归档/刷新缓存/广播，finally 保证 terminate 与只读连接释放；`httpRuntimeState`/`poolBootDb` 串行代次守卫；host apply 代次/AbortController，`cleanupHostRuntime` 先取消再 reset；重启新代可再启动；worker/端口/资源行为回归 |
| BL-API-29 | `NativePracticeView` 考点深链 `/pool/by-kadian` 返回题目后未 setModule；界面仍停在模块选择页 | 从统一题库详情点“练此知识点”看不到抽到的题，只能再点模块覆盖 | 命中后按题面 module（缺失时合法默认）进入题目卡并记忆，清空旧空态；空返回也进入解释性空态与去路；真实组件旅程覆盖有题/无题 |
| BL-UI-38 | 分层抽题就地练习的业务错误仍是 HTTP200（无 `isCorrect`），旧代码照单揭示“回答错误”并计分；catch 静默；next/reset 在途无代次取消 | 判分失败被伪装成错题，统计污染；慢判分迟到覆盖新题/新轮 | `submit` 仅对真实布尔 `isCorrect` 揭示和统计；失败保留选择显示可重试错误锚点；请求 generation/AbortController、next/reset/jump/卸载使旧回包失效并清 busy；render 真实组件测试 |
| BL-API-30 | `/api/pool/question` 的获取父层没有后到请求保护；校验答案后父层 detail 不刷新 | 快速切题旧响应覆盖新详情；校验后页面继续显示旧答案只能重新检索 | `NativePoolView.pick` 代次 + 仅撤自己的 AbortController，错误显示；父层提供 refresh 重新取同题，旧代回包不得覆盖；忙态同步闸测试与组件刷新行为 |
| BL-UI-39 | 9 个本地已推送独立草稿（UI-24/28..36）不在 HEAD 基线祖先线：重建/重试生命周期、通道/图谱/导出/申论/轮询取消、模型目录旧响应等 | develop 基线上仍存在迟到旧回包、泄漏计时器/重复退避等问题；草稿之间 UI-24 reset 与 UI-31 scheduler 有语义冲突 | 本分支合入全部源码和测试；统一 retry 契约为持续错误逐档 3/6/12/24/30 秒、异步落地后再排；暂停不抹计数、显式 reset 清零、手动替换旧 timer；合并 `observePoolRebuild` + 兼容 `poolRebuildWatch`/`poolRebuildScope` 单代次锁；不搬草稿文档 |

## 3. 架构与取舍

- **权威边界**：上游目录/语料仍只读；派生题库（`POOL_TABLES`）可重建；个人裁决、进度、错题与导入台账是用户事实，与派生表分开。`question_review` 研 27 的 `entity_attr` 可表达标注，但独立表有清晰非空答案/状态/时间戳约束与唯一主键，更适合问答事实与事务 upsert。
- **单一映射点**：题目有多个读取形状（池原生、练习出站、图推、深度题库、真题卷、回炉）；均只加有效答案投影，不复制裁决/归一算法。
- **迁移纪律**：schema v10 追加用户表（IF NOT EXISTS），不删改历史迁移，不重写已有 question 数据列；打开旧库自动具备新表，读取失败时保留官方答案；已有个人错题快照只同步答案，不擅自改 SRS 排期。
- **低依赖**：新 `questionReview.ts` 是适配层纯 DB 操作，沿用 `withTx`、内核判据；新 `httpRuntimeState.ts` 零依赖，避免 `http ↔ httpBootstrap` 循环。无新增运行时 npm 依赖。
- **HTTP 性能取舍**：只允许纯内容 4 条白名单可私有缓存，其他默认不缓存；对白名单大 JSON 保留 Vary 合并与 gzip，不因默认关闭缓存而压缩 CPU 或全局安全头回退。图片资源独立走流式安全出口，不在本轮扩大改动。

## 4. 可运行验证与证据

- `npm run build`：0 error TS，`bundle-client` 73 模块合并（966–970KB），`assert-combo` 通过。
- `npm run test:all`（AUDIT-04 最终构建）：Loader 入口 **21/21**；Vitest **141 文件 / 1151 测试全部通过**（退出码 0；基线 123/1032）。新增/重写的服务端行为测试 `audit04-http-hardening` 13、`audit04-bootstrap-errors` 11、`audit04-adopt-signal` 8、`audit04-rebuild-cancel` 5；客户端 UI 草稿迁移 13 文件/78 测试（UI-28 6、UI-29 5、UI-30 8、UI-31 5、UI-32 3、UI-33 3、UI-34 5、UI-35 3、UI-36 6、UI-37 5、恢复旅程 12、memory-repos 10、recovery-state-hook 7）；人工校验/投影/Closure 等加入全量。`file-size.test.mjs` 4/4；有效行 > 600 为 0，软区间 8 个（最高 graph-physics 538）无新增越界。
- 缓存/安全专项实测：`http-cache-safety` 8、`http-transport` 12、`review-projection` 4、`pool-review` 9、`pool-closure-journey` 4 等均通过；原 `pool-review` REVIEWAPI-05 从仅 grep 文案加强到同步忙态闸，实测修复测试一度捕获 `PoolReviewBtn` 同帧双击发两次 POST，后以 `inFlightRef` 同步锁和真实忙态重复点击断言通过。
- 独立 Cordis 沙箱（CLI 0.3.0-rc.2，`sb-kg-inject`，既有 `_sb-home`，数据根 `TEMP/kg-audit04-sandbox-data`）：Host 插件激活（1.54.1、离线 UI + 6 工具），同源 `/kaogong/*` 与独立端口 18732 同时服务，两端口均属本沙箱 pid（不是主力 9992）；同源无 cookie 401；带会话 cookie 探测：status 200/gzip/no-store/四安全头齐，POST 只读→405、未知→404、坏 JSON→400 BAD_REQUEST、progress GET→`no-store`；POST day=7 后同 URL GET 返回 7（非旧缓存），跨站 Origin 写→403，伪造 Host→403 no-store。独立端口同步重建隔离样本（实际启动 node worker，限制 `maxFiles:2/maxPapers:2`）：`ok:true`、38679 题/305599 边、schemaVersion=10、freshness ready，随后详情、路径写出与人工校验读回成立，不接触主力库。
- Chromium（真实 headless 浏览器，连接沙箱 DSH Web）：原生左栏「考公学习」全屏面板加载，12 个导航 tab（仪表盘/计划/…），初始加载后页面读到 16/16 仓库、0 答题；统一题库卡显示 38679 题/schema v10；390×844 窄屏无横向溢出（document scrollWidth=390）。真实浏览器中通过 DOM `click()` 驱动 React 事件：检索「根据」打开 `q:cea:Q_02`，答案「B」→打开校验→填 `C`→确认：同页 `正确答案：C（人工校验）`、随后 GET 独立端口 `answer=C reviewed=true`，全程 `pageerror=0 / console.error=0`。该验证为真实浏览器 DOM 事件而非操作系统级鼠标输入；初次检查有宿主未登录引导/等待登录弹层（非本插件）短暂遮挡，关闭后插件全程可用；未登录、未提交任何凭据。
- 真实环境只读保护：主力桌面进程 pid=9992 保持运行，未热重载/写库；修复前主库 `pool/health` available true/86668 题/571434 边/新鲜度 ready（schema 9）。主库文件以原进程打开，新增 `question_review` 将随下一次真实宿主重启/重载自动创建，无手工迁移、无 `DROP/ALTER` 生产数据，无 npm 发布。
- 诚实边界：本机独立的桌面包 0.3.0-rc.5 未重启，因此未声称主力进程已经用新构建做实机多次 GUI 热重载或主动写 `question_review`；已验证的是真实 Cordis loader 与 CLI 沙箱 Web 浏览器、以及行为测试中的代次取消/重建/释放。未提交真实模型图像识别请求，也未更新 npm/GitHub Release/市场条目。沙箱进程及临时数据在验证后已清理。
- **发布 PR 取证补充（2026-12-29）**：在 UTC 的 GitHub Actions runner 上，`REVIEW-PROJ-03` 的首版断言把自己构造的东八区时刻又按 runner 本地时区换算日期，导致 CI 唯一假红（142/143 文件）。复核生产内核在真实 `TZ=Asia/Shanghai` 下把 `2026-12-30T01:00:00+08:00` 映射为 `2026-12-30 / previous=2026-12-29`；测试改为在临时固定该 TZ 的子进程中验证，并保留不依赖 runner 时区的本地凌晨/闰年/跨月断言。修复后在本机显式 `TZ=UTC` 与 `TZ=Asia/Shanghai` 均 `4/4` 绿。生产算法未改；首次全量计数保留为历史，最终以发布 PR 再跑与发布记录为准。

## 5. 后续未纳入本轮的范围

- `BL-UI-04` 的 NativeObsView 对账表 / NativePapersView 三 pane 外提、`BL-UI-13` 判别联合与虚拟化继续保留待办；不把 9 个草稿合入误写成所有 UI 债清零。
- 媒体流自有 `public,max-age=86400`（内容寻址图片）仍为独立媒体例外，不由 API cache policy 管：不做破坏性全局断言。
- 应用版本号仍为 1.54.1；本轮是集成分支闭环，不自动发版、打 tag、改 npm/市场条目。
- 真机 release 或完整的 Cordis 热重载 GUI 点击会按本机实际可运行的沙箱与本机工具证据报告；没有浏览器验证时不宣称真实浏览器通过。
