# 变更日志

本文件记录 dsh-kaogong 的版本级变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.58.1] - 2027-01-02

### 修复

- **BL-AUDIT-11 WAL 写事务锁升级失败与 BEGIN IMMEDIATE 前滚补丁**：回灌后 develop push CI run `53262062521` 暴露 `tests/unit/audit09-quality-closure.test.mjs` reset 用例写队列偶发不健康（enqueued 5/done 4/failed 1/dropped 0/depth 0，吞掉的异常为 `SQLITE_BUSY: database is locked`）；根因是 `mirrorProgressToDb` 的根事务用 deferred `BEGIN` 先读 `question_review` 建立快照后再写 `user_kv`，期间启动期 `poolImageBackfillWorker`（`BEGIN IMMEDIATE`）提交，WAL 锁升级在 0ms 抛 `SQLITE_BUSY_SNAPSHOT`、不遵守 `busy_timeout=5000`。修复：`poolWriteQueue.beginGate`（覆盖 `withTx`/`withTxAsync` 根事务）及 `poolConnection` opts.rebuild 清库、`poolMaintenance` 两处回填、`poolUserWrites.putImportBatch` 的写事务根统一改 `BEGIN IMMEDIATE`，只读快照 worker 保持 deferred；嵌套深度/回滚/owner 语义不变。新增 `tests/unit/audit11-begin-immediate.test.mjs` 3/3 与 `tests/_harness/sqlite-lock-holder.mjs`（独立 worker 真 WAL 持锁 260ms，sync/async 先读后写等待≥120ms 后成功、嵌套原子、失败回滚无残留）；编译产物变异回旧 BEGIN 两项立刻 `database is locked` 失败；audit09 连续 12 次全绿，6 文件定向 50/50、相关 10 文件 70/70；PR #122 verify 53265881061 SUCCESS 后 squash develop `81a545b`。不改写已发布 v1.58.0 的 tag/npm 产物，按补丁 v1.58.1 前滚；保留：未做全宿主高并发写压测与锁等待极限分类、真实桌面升级/NSIS 未认证（BL-LIFE-11/BL-PERF-09/BL-AUDIT-07）。

## [1.58.0] - 2027-01-02

### 修复
- **AUDIT-10 PR #119 首轮 CI 暴露的详情主来源与池口径**：`poolQuestionDetail` 的出处链改为主来源 `question.source_id` 置首（其余保持 source_id,paper 相对序），`questionToLegacyRow` 的 `source` 直接以 `d.source_id` 优先，修复跨源归并后 naoku 主行徽章/筛选来源被字母序更早的 gwy-zhenti 覆盖；新增 audit10 单测覆盖混合来源与回退序。固定上游全新池实测 62,367 题 / 1,669 卷 / 482,195 边，市场条目 en/zh 与 README 口径同步、MKT-06 量级下限改 5 万（保留同环境偏差/卷数断言）、docs/facts.json 与 README 受管区重生成，CI 池缓存键升 kg-pool-v3；隔离 `_tmp/iter19-fresh-root` 定向 audit10 3/3、market-entry 6/6、pool.test 12/12。日志 _tmp/pr119-ci-full.log、_tmp/iter19-fresh-target.log。

- **AUDIT-10 迭代 IX 修订闭环、日志尾部与前端请求归属（研究77）**：新增共享 `applySameSourceRevision`——共享 `upsertQuestionBundle` 与 naoku/xingcezhenti 直写源在 UPSERT 后仅当既有行 `source_id` 与本次一致，才用非空入站值更新可变题干/选项/答案/解析/富字段/内容指纹并重算 `has_image`，跨源合并仍只填空位、空值不洗白旧值；`lifecycleLog` 改从文件尾反向分块读完整行、过滤损坏 JSON、有效行超过 300 时经临时文件+rename 原子保留最新 300 条，不写回截断哨兵并取消旧代节流定时器；申论列表/材料/评分各自用请求槽与 Abort/卸载取消、结构化错误可见并带重试恢复、按发起题目快照清草稿；专项刷题抽题取消/代次/异常提示、「重新抽题」忙态禁用、重答按题键去重统计不重复累加 `done`、考点深链卷分母为 1；新增 `audit10` 单测 3 项（含详情主来源置首/回退序）与真实 React 5 项，`connectivity`/`client-arch` 旧守卫按新语义更新；PR #119 首轮 CI 缓存未命中以固定上游全新建池 62,367 题（隔离 `_tmp/iter19-fresh-root` 复现），暴露的详情来源与市场/事实口径修复见下条。保留边界：源删题回收、写入失败计数门控、方法论截断透明化和全 UI a11y 矩阵。

- **AUDIT-09 迭代 VIII 全链路质量审计与跨层守卫闭环（研究76）**：错题管理闭环——`POST /api/progress {reset:true}` 同队列显式 `clearWrongBook` 清库，在线答错/补录/模考触发 300 容量淘汰时除逐条删除外按最终 JSON 保留集清掉该 ws 残留镜像行（幂等、仅触该 ws），保留普通镜像纯增量不按快照差集删库；在线接管补录错题时显式清库 `origin_batch/historical` 并与 JSON 一致；媒体端点非 GET 在 `dispatchMediaEndpoint` 返回结构化 405 `METHOD_NOT_ALLOWED`；默认增量源指纹改为递归目录树元数据指纹（文本/数据记录路径+size+mtime，媒体路径集合，跳过 `.git`/符号链接，修复根目录 mtime 盲区）；跨源内容指纹归并统一走共享 `backfillMergedQuestion` 只填空位回填材料/图片/富字段并重算 `has_image`，`backfillContentFpFamilies` 增图片回填且空族保持 `[]` 幂等；秋招适配器 `svgToSafeDataUri` 安全编码顶层/选项 SVG、`materialHtml/materialTitle` 入材料与引用、原字段入 `source_extras`，`contentFingerprint` 增 `data:image/svg+xml` 内容因子防误并；`paperData`/`huasheng13` 索引快照隔离到显式 dataDir（生产预热/摄入均传数据根），paper 快照增 `sourceHash` 校验源树内容变化失效重建；`http.ts` 幂等 `wireDataEvents` 重绑同模块重挂载订阅、换根显式 abort 旧 token、换根不误关共享 `aiBridge`、同步/异步重建完成后均广播 `question/rebuild`；`dataGate.ensureDomain` 先让微任务再执行快失败路径避免已 settled promise 锁死 inflight，单飞等待者/外层均校验 epoch/canceled；独立端口二次 shutdown 以 `confirmQuiet` 结果返回 `timedOut`，HTTP 200 软失败（error/ready:false/fallback:true）强制 `no-store`；`paperApi` 在域就绪时返回筛选空集 `ready:true` 与不存在试卷结构化 `BAD_REQUEST`（未就绪才提示入库）；`searchRegistry` 透传 provider `error/code/retryable/hint/degraded/aborted`、huasheng13 走 `handleAsync`、catch 不伪装空结果，UI 分组徽章显示来源暂不可用；`/api/pool/graph` BFS 增加全局 `limit` 节点与 `maxEdges=min(2000,limit*2)` 预算并标记 `truncated`；前端 provider 清单错误保持数组不变量并可重试、计划 `POST /progress` 可见失败/成功与局部加载不闪回、补录卡 `onChanged` 刷新父级错题本且已有数据重取不卸载补录卡、robots 配置草稿 dirty 保护与 `post` finally 清 busy、判分错误改 `role=status aria-live=polite`、TabHome 防御式 stats 解析。新增 `tests/unit/audit09-quality-closure.test.mjs`（9 项）、更新旧守卫与该行为回归；研究与文档同步见研究76 §4。

- **AUDIT-08 迭代 VII 数据流向、全链路完整性与用户体验闭环（研究75）**：naoku 分片投影改独立临时文件+fsync+SQLite 头校验+来源 sidecar 原子替换，修正专属来源指纹与增量空指纹跳过；全量与增量任源异常/部分失败统一事务回滚，naoku 形态/投影失败不再伪装跳过；`kgNormalizeOptions`/`contentFingerprint` 统一 naoku 富数组、xingce-app label+text 与对象选项及 `<img>`/kgimg/Markdown 图片内容因子；naoku 维护 qid→最终 canonical，合并姊妹题/related/appearances/review/analysis 不再幽灵引用，`mother` 仅存文本，images 资产清单覆盖题面/选项/材料与有效题面 `img_refs`（排除解析图）；重建/后台维护新增幂等 `pruneDanglingQuestionDerivatives`（迁移 `question-derived-integrity-v1`）清悬空 question-kind relation/source/analysis 不碰用户态；事务根已回滚后不再二次 ROLLBACK/误标 `commitUnknown`。
- **用户态/补录/模考闭环**：错题整本镜像改为纯增量 UPSERT、不再按 JSON 快照差集删库；`saveProgress` 同步入队、`/api/wrong/remove` 与补录撤销删除与旧镜像同队列顺序执行；在线答错命中旧补录错题转在线（清 `origin_batch` 保留 SRS），撤销只删纯补录错题、释放批次 `importedSigs` 且库台账过滤 `undone`；补录身份统一 `questionSig` v4 服务端重算并拒绝伪造/不一致 `contentSig`；模考仅实际作答计入分模块 answered，错题写 `canonicalId||id`/`lastResult='wrong'`/最近作答并同步库。
- **HTTP/生命周期**：`statusForPayload` 将显式路由 `BAD_REQUEST` 映射 400（业务 `POOL_NOT_READY` 仍 200）；`readBody` 识别断连/截断/Content-Length 不足并两侧 400 不进入 handleApi（不触发默认全量重建）；`shutdownPoolRebuild` 消费超时竞态并共享 poolApi 绝对预算；`ownedWorker` 启动窗口取消不提前兑现 stopped，迟到真实句柄 terminate/exit 后才回收；同根 mirror-only 配置保存不重建域代次，避免旧 worker/回填逃过关闭；所有 worker spawn 回调校验 `cancelRequested`。
- **前端与契约**：图推未就绪/空列表安全提示+重试、分类/判分错误可见且判分仅布尔 `isCorrect` 且无 error 才计数/揭示并用服务端 `correctAnswer`；专项刷题结构化 `/api/check` 错误不判错不计数、权威答案/仅按确认 `wrongEvent` 提示入本、Abort+题目代次；`useApiMany` 弱依赖结构化 error 卡片级降级，`useApiData` fallback 不吞 error/hint/retryable，papers 查询错误不误报未安装；新增 `useKgSearchSlot` 统一检索/方法论/补录搜索请求 Abort+代次防旧响应乱序；方法论 trace 过期语料入口真按钮并透传 onGo、coverage 结构化错误不谎报覆盖齐全、练习清单结构化/网络错误可见并可重试；obs 弱依赖错误可见且不拖垮面板。新增 `tests/unit/audit08-data-flow.test.mjs`（5项）与 `tests/render/audit08-client-regressions.test.mjs`（6项），文档 DATA-FLOW/STORAGE-LAYER/ARCHITECTURE/ARCH-LAYOUT/API-REFERENCE 与[研究75](docs/research/75-迭代VII数据流向完整性与用户体验闭环.md) 同步；实跑证据见研究75 §4。
- **BL-API-31 方法论 trace 白盒字段错位**：`methodologyTrace.ts` 误读不存在的 `idx.raw`（v1.53 拆分遗留），首调抛 `Cannot read properties of null (reading 'raw')`、索引非空时 `indexed/source/buildMs/degraded` 恒失真。改为按真实索引槽 `{idx,at,degraded,error}` 投影，新增 `tests/unit/methodology-trace-slot.test.mjs` 4 项与 HS13-08 运行时断言；变异验证 2 红恢复绿。
- **BL-DATA-15 摄入源上游地址单一事实源**：`poolSources.ts`/`poolSourceImpls.ts` 的 `naoku`、`xingcezhenti`、`huasheng13` upstream 与 `REPOS_META` 不一致，改为从 `REPOS_META` 派生；新增 `tests/unit/source-upstream-ssot.test.mjs` 3 项。
- **BL-DATA-07（部分闭环）上游漂移治理**：`scripts/ci/question-banks.txt` 增固定 commit SHA 列，CI 按 SHA 浅取检出；huasheng13 三组测试断言从 `HUASHENG13_CORPUS_COUNT` 派生并容错上游新增未声明示例；新增 `tests/unit/ci-upstream-pinning.test.mjs` 3 项。
- **BL-PERF-11 补录搜索受管只读 worker 化**：`/api/history/search` 的三段式 SQLite LIKE/FTS 检索（实测 0.3–1.6s）从主线程迁入 `poolReadJobs`/`poolReadWorker` 的 `historySearch` 任务；抽出同源 `searchHistoryWithDb`，统一检索 history provider 经 `handle → await searchAsync` 同走 worker；新增 read-worker-lifecycle 行为回归（10/10），pool-freshness 守卫改意图锚定。
- **BL-UI-42 字段形状错位批量修复（迭代 VI 审计）**：考点芯片读 `c.count`（原 `c.c` 恒 undefined）；补录台账库路径补 `count`；`plan-view` 与 `searchRegistry` 对对象数组 snippets 正确取值（不再 `[object Object]`）；`kaogong_ai_method` 工具把 `cov.gaps` 对象映射为可读文本；单题详情题号读 `seq`；大作文结果按 `isArticle` 渲染结构/论证/语言三维度（权重 40/30/30）并数值兜底；`graphReadPresetLayout` 识别服务端 `{id:{nodeId:{x,y}}}` 嵌套布局。新增 `tests/unit/field-shape-regressions.test.mjs` 3 项与 `tests/render/field-shape-journey.test.mjs` 2 项及 papers-journey 断言。
- **BL-DATA-16 / BL-UI-43 错题最近一次作答持久化**：新增 `wrong_book.last_user_answer` 列（CREATE + V9 迁移只追加，幂等）；判分/模考/补录入本写入最近一次作答；`rowToWrong`/读取 SELECT/整本镜像同步；空写不抹旧值；`review-store` REV-08 覆盖。
- **BL-DATA-17 全新库 naoku/xingcezhenti 抽题全被过滤（PR #118 CI 暴露）**：新库 `is_single_choice`/`is_placeholder` 默认 0，直写源未写物化列且回填只修 NULL → 全新库 `source=naoku` 返回 0。新增 `materializeQuestionFlags` 唯一写口并在 naoku/xingcezhenti 直写后调用；`backfillPlaceholderFlags` 增受迁移台账门控的幂等错标修复 `materialized-flags-repair-v1`。回归 `materialized-flags-fresh` 2 项。
- **BL-DATA-18 真题卷索引快照不校验 repoRoot 归属（PR #118 CI 暴露）**：`paperData` 快照固定 `cwd/data/.paper-index.json` 且只验 schemaVersion/total；CI 临时夹具命中真实快照致 0 行入库，本地临时夹具快照污染真实根。快照写入 `root`，读取要求 `resolve(snap.root)===resolve(repoRoot)`，旧无 root 快照失效重建。回归 `paper-snapshot-root`。
- **验证（PR #118 修复）**：自有全新库重建 87,768 题/155.1s，naoku 可抽 27,473、无 NULL；此前 CI 失败 7 断言在全新库 34/34 通过。

## [1.57.0] - 2027-01-01

### 修复

- **BL-AUDIT-06 迭代 II–V / v1.57.0 汇总**：有界只读 worker 接纳统一池统计/健康快照、兼容练题/SRS、首次专题聚合、池检索/抽题/数据域与迁移诊断；统一图片证据/选项归一与后台回填；完善排程/防偏斜模型边界与测试；题库视图显式展示HTTP200结构化错误/可重试降级并防迟到旧结果覆盖。HTTP装配惰性激活、清理不泄漏已有资源；修复测试夹具异步开库清理。对照各轮研究68–73、发行说明与BACKLOG。真实库事故/备份处置与真实升级证据按各记录；不宣称全矩阵认证或已消除全部残余冷查询。

- **BL-AUDIT-06 迭代 V（研究73）**：导入 HTTP 装配不再触发真实数据根迁移/建域/日志落盘，显式 `beginMount/startServer/attachWebRoute/getRepoRoot` 才激活；`shutdown` 仍回收已经直接打开的 DB/重建资源但不对未激活导入写日志根。`/api/data-location` 经 getter 读取激活后的迁移报告。修复测试夹具 `clearProgressNamespace` 漏 `await initPoolDb` 导致重跑沿用旧错题库行；新增自有临时根子进程回归，最终 Vitest162文件/1269tests绿。真实桌面升级与发布未认证、未提交/推送；研究72误写事故与未回滚处置保留。
- **BL-LIFE-03**：有界、幂等、可取消的宿主插件收尾。原同步 `server.close()` + 重置改为共享截止线的异步回收；覆盖 HTTP 在途、晚到端口绑定、重建 worker、git 进程树、用户态写镜像、SQLite 打开/重置代际与只读连接、按域摄入回滚和图片识别 AI 请求。超时逐组件写入生命周期日志，不把超时报告为成功。
- **评审修复**：写队列按数据根 owner 排空/丢弃，旧代不能误删新代镜像；异步根事务按连接严格排队；HTTP 自建端口和同源路由归插件 fiber 所有，换根不丢关闭句柄；关闭超时保持隔离、不武装新代；worker/git 等真实退出判据而非 UI 状态；晚到读连接返回受控不可用/当前句柄。真实测试覆盖 COMMIT 失败、嵌套回滚、跨代排空和 Loader 重挂载。
- **诊断时钟与尾批审计**：`runtime.startedAt`、状态 uptime、遥测与图谱运行时归到同一个本代挂载时钟，同模块重挂后刷新而不沿用旧代；生命周期节流尾批由非阻塞补写 timer 自动持久化，force flush 清理 pending timer，阶段快照不把上一代 cleanup 误报为当前态。
- 新增原生 Loader、真实 HTTP/进程树/worker/事务/队列/数据库竞态、可观测时钟与 AI 桥取消回归，已按职责族修正旧静态守卫；研究记录见[研究 44](docs/research/44-LIFE-03有界生命周期与资源收尾.md)。合并到当前开发线，未 bump 或发布。
- **开发线合入复核**：保留 v1.55.0/v1.55.1 行为并移除旧运行时态模块；引入 [`ownedWorker.ts`](src/server/ownedWorker.ts) 把交付与真实退出分开；同步与后台重建统一归属；worker 先关连接再交付终态；写队列丢弃活跃 task 只记一次且不清其占用槽。新增 [`研究 65`](docs/research/65-升级退出异常与真实收尾闭环.md) 澄清桌面升级的 ack/退出条件和 WAL/关库实测边界，未改版本或发布。
- **GitHub HTTPS 传输（BL-DATA-12）**：题库 clone/pull 使用独立 HTTPS Git 传输，规范 URL、隔离用户 SSH/证书覆写/凭据配置、HTTP1.1 与有界首进展/停滞预算及分级错误。镜像仅显式纯 HTTPS，作为单次 `url.*` 重写，origin 不失真；真实关闭及异步有界 staging 清理后归档，取消中状态可观测，失败不覆盖已有目录。状态/UI 展示实际路径与草稿保留，并向真实隔离 CLI/Chromium 和 HMR 闭环；见[研究 66](docs/research/66-GitHub-HTTPS连接与克隆传输治理.md)。

## [1.56.7] - 2026-12-31

### 修复

- **BL-API-28 / 统一检索网关 provider 去重与缺省全源**：`/api/search/unified` 缺省只查 `pool` 而 UI 宣称全部源；重复 `providers=pool,pool,...` 会重复执行、重复合计、重复记流水。`searchRegistry.searchMany` 对 provider ids 去重保序、空数组=全部已注册源；`httpCoreApi.ts` 的 `/api/search/unified` 对 providers 去重保序、未传/空取全部已注册源，单源保持既有扁平信封兼容（未知源仍返回旧空信封）。
- **验证**：新增 [`search-registry-dedupe.test.mjs`](tests/unit/search-registry-dedupe.test.mjs) 4 项与 `unified-layers-runtime` C61-RT-02b HTTP 真值回归；负向变异（去重回退 raw / 缺省回落 pool）变红、恢复后绿。`KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data npm run test:all`：Loader 通过，Vitest **153 文件 / 1,223 测试全部通过**。不改 schema/API 形状/依赖；正式 npm/GitHub Release 与真实 Host 1.56.7 复验见 v1.56.7 发行说明。

## [1.56.6] - 2026-12-31

### 修复与门禁

- **BL-API-28 / README 事实受管区同步门禁 + 关系边数修正**：README 第169行手写关系边 578,731 与事实源/受管区 571,434 不一致；CI Facts freshness gate 仅跑 `gen-facts --check` + `check-facts`，缺独立 `facts:sync:check`。新增 [ci.yml](.github/workflows/ci.yml) 独立 `Facts README sync gate` 步骤（`node scripts/docs/sync-readme-facts.mjs --check`），README 手写关系边改为事实源值 571,434；BACKLOG BL-API-28 注明仅本子项闭环，检索网关等其余审计项保留开放。
- **验证**：`npm run docs:check`（106 篇 C1–C7）、`facts:check`、`facts:sync:check`、`docs:api:check`（83 端点）、`git diff --check` 全部通过；负向验证临时将受管区关系边改为 999,999 → `sync-readme-facts --check` 退出1并报告首行差异，恢复后通过；PR #110 verify SUCCESS（3m48s）。不改运行时/API/schema/依赖；正式 npm/GitHub Release 与真实 Host 1.56.6 复验见 v1.56.6 发行说明。

## [1.56.5] - 2026-12-31

### 修复

- **BL-AUDIT-04 / 判分答案归一化单一事实源**：`/api/check` 原来只对用户输入 `toUpperCase().trim()`，标准答案 `q.correctAnswer` 未归一，导致标准答案 `'a'`/`' a '` 严格比较误判。新增 [`kgNormalizeAnswer`](src/shared/kernel.ts)（去首尾/内部空白、统一大写、空值归空串），`kgIsSingleChoiceAnswerable` 与 `/api/check` 两侧均复用；空答案不得判对。不改响应字段、进度存储形状或 API 契约。
- **验证**：新增 [`check-answer-normalize.test.mjs`](tests/unit/check-answer-normalize.test.mjs) 3 项；精确变异（恢复严格比较）确认回归变红、恢复后变绿；`KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data npm run test:all`：Loader 通过，Vitest **152 文件 / 1,218 测试全部通过**。仅本子项闭环，不宣称 BL-AUDIT-04 全部审计子项已修；正式 npm/GitHub Release 与真实 Host 1.56.5 复验见 v1.56.5 发行说明。

## [1.56.4] - 2026-12-31

### 修复

- **BL-UI-24 / 图谱引擎重建后受控状态重放**：数据或子图换源会重建图谱引擎并替换 `engineRef.current`，此前字段级同步 effect 只依赖状态值，字段未变时不会在新引擎上重放当前布局、过滤、着色/半径、掌握率、流动粒子、路径高亮与聚焦。新增 `engineGeneration` 代次：[`use-graph-engine-mount.ts`](src/client/graph/use-graph-engine-mount.ts) 每次装配递增、[`use-graph-engine-sync.ts`](src/client/graph/use-graph-engine-sync.ts) 七个同步 effect 依赖代次、[`graph-view.tsx`](src/client/views/graph-view.tsx) 传入同一 ref。原有 `useAutoRetry` 持续失败退避与 `pool-view`/`observePoolRebuild` 的 `canceled/failed/{error}`、15 分钟预算已由专项回归覆盖，本版关闭剩余图谱重放缺口。
- **验证**：`npm run build` 通过；新增 [`graph-generation-replay.test.mjs`](tests/render/graph-generation-replay.test.mjs) 2 项真实 React 回归；精确变异（破坏 layout 代次依赖）确认回归变红、恢复后变绿。`KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data npm run test:all`：Loader 通过，Vitest **151 文件 / 1,215 测试全部通过**。不改后端、API、schema、数据格式或依赖；正式 npm/GitHub Release 与真实 Host 1.56.4 复验见 v1.56.4 发行说明。

## [1.56.3] - 2026-12-31

### 修复

- **BL-DATA-13 / Windows 只读 Git pack 删除 EPERM**：真实已装考公 1.56.2（Electron 44.11.5 / 内嵌 Node 24.22.3）在 Windows 删除刚克隆仓库时稳定 `REPO_JOB_FAILED / EPERM`；失败后仅剩 `.git` 骨架与只读 `100444` 的 `pack-*.{idx,pack,rev}`。最小对照：同一只读 pack 数据独立 Node 26.15.1 `rmSync` 成功、Electron24/Node24 失败；先 `chmodSync(file,0o666)` 后 Electron24 立即成功。根因是 **Node24 Windows `rmSync` 不处理只读属性（Node26 已修复）**，不是只读永远不可删或外部句柄。修复 [`repoCleanup.ts`](src/server/repoCleanup.ts)：仅在 Windows 对调用方已校验的已登记目标内遍历，跳过符号链接、不越界，清除只读普通文件只读位后再删除；保留有限瞬时重试、失败保留目录与受控错误。新增 DREM-01b 回归。
- **验证**：`npm run build` 通过；`npx vitest run tests/unit/github-transport.test.mjs` 18 项通过；`KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data npm run test:all`：Loader 通过，Vitest **150 文件 / 1,213 测试全部通过**。独立 Electron44/Node24 对修复后的 `dist/server/repoCleanup.js` 删除只读 pack 目录成功；自有 rc5 Host（考公 1.56.1 + 本地补丁）经官方 HTTPS clone（3 s done）→ `/api/repos/remove` 返回 `ok:true, removed:true`、目标目录消失、无 staging 残留。真实桌面壳未升级，真实 16 题库未改。证据见[研究 66 §6](docs/research/66-GitHub-HTTPS连接与克隆传输治理.md)；正式 npm/GitHub Release 与真实 Host 1.56.3 复验见 v1.56.3 发行说明。

## [1.56.2] - 2026-12-31

### 修复

- **BL-LIFE-10 / 按需域摄入不再阻塞宿主主线程**：真实规模 `gwy-zhenti` 首次按需入库时，解析与 SQLite/FTS 写入原本在 Host 主线程同步执行；沙箱实测官方更新 `update-tasks` 被阻塞 **70,598 ms** 并触发 10 s 控制请求超时。现新增受管 [`domainIngestWorker.ts`](src/adapters/domainIngestWorker.ts)，在独立线程与连接内原子执行该域源摄入及 FTS 重建，先关连接再交付终态；[`dataGate.ts`](src/server/dataGate.ts) 主线程只保留单飞、冷却、代际守卫、成功后广播与真实回收等待，`resetGateState` 取消并等待受管 worker。修复后真实规模复测 `update-tasks` **1 ms** 响应，主线程状态探针 p95 **4 ms**、最大 **817 ms**；官方确认后 Host 正常 `shutdown-complete → exit 0`（总 1,529 ms）并到 NSIS 启动前拦截。
- **验证与边界**：新增 [`domain-ingest-worker.test.mjs`](tests/unit/domain-ingest-worker.test.mjs) 验证真实落库/FTS/广播、单飞、主线程心跳、取消与代际回收；`npm run test:all` 150 文件 / 1,212 测试通过（显式只读 `KG_REPOS_DIR` 纠正隔离测试根缺失）。不改公开 API、schema、用户数据格式，不新增运行时依赖。**沙箱修复验证不等于官方按钮真实安装到 rc2 的验收，也不宣称已覆盖 J 旧 Profile 特定 5 秒强退的全部条件；真实安装仍 0.3.0-rc.5，BL-DATA-13 删除 EPERM 仍开放。** 证据见[研究 67 §16](docs/research/67-rc5到rc2沙箱退出与包级升级验证.md)。

## [1.56.1] - 2026-12-30

**Windows 仓库删除瞬时占用的有界重试（BL-DATA-13，仍未修）**：真实已安装 1.56.0 删除专用验收根新克隆时反复 EPERM；新增只对已校验在数据根内的已登记单仓有限瞬时错误重试，耗尽仍保留错误/目录，不影响其他仓库或用户数据。不改公开 API、schema 或运行时依赖。**真实已装 1.56.1 复验仍 EPERM，删除缺陷开放，勿视作此版已解决；** 发布、桌面范围及证据见[研究 66 §5](docs/research/66-GitHub-HTTPS连接与克隆传输治理.md)与[发行说明](docs/release/v1.56.1.md)。

## [1.56.0] - 2026-12-30

**宿主生命周期闭环与 GitHub HTTPS 题库下载加固**：将已通过隔离与远端 CI 的生命周期、事务和传输修复统一发布为稳定小版本。题库下载不再受开发者用户的 SSH/证书覆写配置影响，有界失败可解释，取消/卸载后按真实退出与自有暂存目录清理收敛；保留既有公开 API 计数、schema v10 与用户数据。

### 修复

- **有界收尾**：HTTP/同源路由、重建 worker、git 进程树和用户态镜像写入归本代 fiber 管理；真实退出后才报 `stopped` 或 drained，超时只如实保留报告。异步根事务租约按连接排队，COMMIT/ROLLBACK 不确定不得伪装成功；原生 SQLite 并发压力无丢行。
- **网络层**：canonical GitHub HTTPS、显式镜像单次重写、HTTP1.1/证书校验/低速阈值与最小环境；TLS/认证不无序重试；真实取消首次观察到 Windows 暂存目录清理竞态，现为异步有界、父目录项核对与终态一致。UI 保留配置失败草稿并展示错误与路由；CI 固定传输参数并逐子进程汇总退出码。
- **不改变**：无新 npm 运行时依赖、端点/工具/视图/仓库计数不变；包仅含插件产物/元数据/文档，不含题库/用户数据。变更证据见[研究 65](docs/research/65-升级退出异常与真实收尾闭环.md)、[研究 66](docs/research/66-GitHub-HTTPS连接与克隆传输治理.md)与[发行说明](docs/release/v1.56.0.md)，真实安装后验收单列追加。

## [1.55.1] - 2026-12-29

**hotfix · 宿主原生同源首包的冷启动宽容（BL-UI-42）**：发布后真实浏览器发现原生 `/kaogong/api/status` 偶发首包超过旧 1.2s，被客户端主动取消后会退去扫描无关本机端口。改为同源最多等 5s，期间不并行扫端口；真超时/卸载仍取消并沿原兜底/退避。新增 1.5s 慢成功回归，保持全部生命周期语义；不改 API/schema/数据。见 [研究 64 §5](docs/research/64-AUDIT-05答案快照与视图生命周期的一致性.md)、[发行说明](docs/release/v1.55.1.md)。

## [1.55.0] - 2026-12-29

**人工答案权威全链路 + 审计闭环交付（AUDIT-04 + AUDIT-05）**：人工确认的答案真正跨重建、判分、错题回炉与旧客户端生效；富选项跨端归一；补齐 HTTP/安全/缓存边界和客户端异步回包/重试生命周期，并把此前滞留的独立修复与回归纳入可发布的统一版本。版本基线 `develop` @ `e03051a`（PR #78），不改变公开端点或 schema 版本（仍 v10）。

证据与边界：[研究 63 · AUDIT-04](docs/research/63-AUDIT-04全量闭环审计.md)、[研究 64 · AUDIT-05](docs/research/64-AUDIT-05答案快照与视图生命周期的一致性.md)。本段是 GitHub Release 与 npm 发布说明的来源。

### 修复

- **人工校验答案**：`question_review` 本机用户态（v10，重建保留）；详情、抽题、深度题库、图推、真题卷、回炉与判分统一有效答案投影；写事务更新可作答资格，同题错题快照同步答案/选项，既有 SRS 排期保留。AUDIT-05 增强 `/api/check`、主动错题及后台迟到入队/进度镜像/回读的保护；历史 JSON 不再被当作个人答案权威，判分失败也不伪装成答错。
- **数据与投影一致性**：选项统一为 `{A:文本}`；判分/补录/统计使用同一本地自然日，跨凌晨连击不归零；`progress.json` / SQLite 镜像/旧 UI 回退保留兼容降级；本地日键测试固定真实 `TZ=Asia/Shanghai` 子进程并覆盖 UTC runner。
- **HTTP 与宿主生命周期**：用户态 GET 默认 `no-store`，仅纯内容白名单短缓存；两通道非法 JSON→400、状态一致、500 脱敏且不缓存；`Vary` 保留合并；adopt 限本数据根；热卸载/重建取消 worker、旧代晚到启动与回调不回写。
- **客户端体验**：单题详情按题隔离、人工校验结果先显示再重跑校准，图谱/版本失败能重试且旧回包不串题；分层抽题失败不伪装错题、换短卷从第 1 题开始且旧判分不污染；考点深链直达题卡；自动重试与重建轮询统一代次/计时器归属；Graph/Obs/Papers/Repos/图片模型目录等集成源码以自有请求/计时器和可见降级收口。
- **集成来源**：AUDIT-04/05 主提交 `2ecf98e`、`6be8769`、`10226e7`；此前版本未合并的生命周期修复草稿源码及回归现已进入统一分支，后续对旧 PR 做来源归属与关闭处理，未采用的独立实现不虚称已合并。

### 未改变与边界

- npm 包仍只含构建产物/元数据/文档，不含任何题库或用户数据；应用版本为 `1.55.0`；无新增运行时依赖；不改上游仓库。遗留草稿 PR 的来源归属见发布说明。
- BL-DATA-07 上游快照漂移、BL-UI-04 Obs/Papers 拆分、BL-UI-13 判别联合/虚拟化、BL-REL-03 市场/发布台账继续保留；本版本发布后必须重新在隔离沙箱和真实环境验证，详见发布验证报告。

## [1.54.1] - 2026-12-27

**hotfix · 交互图谱页布局嵌套错位修复（用户真机反馈「紧急图谱页有问题」）。**

### 修复

| 编号 | 缺陷 | 用户可感知后果 |
|---|---|---|
| BL-UI-23 | `graph-view.tsx` 拆出 `GraphCanvasOverlays` 时漏掉画布容器的闭合 `),`；文件末尾孤立的 `)` 把括号数凑平 → `tsc` 与 CI 122 文件全绿，但运行时指标条（8 Stat grid）、度分布、PageRank top8、中介 top8、我的考点掌握卡全被塞进「画布 + 抽屉」那一行 `flexDirection:'row'` 的子节点 | **交互图谱页不可读**：画布被挤成约 103px 宽的细条、每张统计卡被压成约 100px 竖条（本地 8400 真机与沙箱 18450 双复现）→ 补回闭合 `),` 并删除文末多余 `)`；画布恢复 1120×602 全宽渲染，卡片整宽回归 |

### 测试

- 新增 `tests/render/graph-journey.test.mjs` **RENDER-G-18** 结构守卫：画布行直接子节点只能是画布 wrapper；指标条 Stat / 度分布 / PageRank / 中介 / 我的考点掌握不得是该横向 flex 行的后代，且 Stat grid 直接挂在图谱根容器下。
- **变异验证**：还原旧缺陷形态 → RENDER-G-18 红（「实际 7 子节点」），恢复 → 9/9 绿；沙箱 Playwright 实测画布 1120×602、0 console error；12 个 tab 回归扫描 0 窄条面板。
- 教训：JSX 嵌套错位会被文件尾部凑平衡的括号静默通过类型检查——渲染守卫必须断言**结构层级**（谁是谁的后代），不能只断言文本/可见性。

## [1.54.0] - 2026-12-26

**全栈闭环与工具取消协作 · 安全头 · 池域拆分 · 跨平台图片路径归一**（AUDIT-02 + AUDIT-03）。

详细证据链、变异验证、沙箱/真机取证见
[docs/research/42-AUDIT-02全栈对齐审计.md](docs/research/42-AUDIT-02全栈对齐审计.md) 与
[docs/research/43-AUDIT-03深度闭环与发布对齐.md](docs/research/43-AUDIT-03深度闭环与发布对齐.md)。

### 修复

| 编号 | 缺陷 | 用户可感知后果 |
|---|---|---|
| BL-API-27 | `/api/kg-img` 旧判据 `resolve(rel) === rel` 在 POSIX 上把池库真实占位（`kgimg:///90-图片/…`，带前导 `/`）误判绝对路径 | **Linux/macOS 上大量内联题图返回 403**（Windows 碰巧通过）→ 改为纯函数 `normalizeKgImageRel` 归一 + 显式拒绝外链/盘符/反斜杠/`..`；本地真实库 50 占位实测 48×200（2 个磁盘缺图 404）、穿越/外链仍 403 |
| BL-AUDIT-02 | 6 个 Host 工具的 `execute(args)` 不接 `exec.signal`、内部固定 8s/15s 超时 | 用户取消/中止后工具仍阻塞到本地超时，取消被吞成「服务未就绪」样子的假降级 → `(args, exec?)` + `kgSignal`（`AbortSignal.any` 合并）+ `kgRethrowIfCancelled` 放行 `AbortError`；实测 80ms abort → **82ms 以 AbortError 收敛** |
| BL-AUDIT-02 | 两条 HTTP 通道响应零防滥用头 | 图片端点/只读 API 无 `nosniff`、可被任意本地页面 iframe 嵌入、Referer 可带出带 token URL → 统一 `KG_SECURITY_HEADERS`（`X-Content-Type-Options: nosniff` / `X-Frame-Options: DENY` / `Referrer-Policy: no-referrer` / `Cross-Origin-Resource-Policy: same-origin`），两通道入口 + `sendBody` + 图片流全覆盖 |
| BL-AUDIT-02 | `kaogong_launch` 对 `/api/repos` 无 `summary` 的降级形状裸解引用 | 模型侧工具调用抛 `TypeError` → 防御式读取并如实显示「状态不可用」 |
| BL-SEC-07 | `RichText` 与 `hs13Inline` 把 `![alt](src)` 原样放进 `<img src>` | 可加载任意外部 URL（追踪/外链资源）与伪协议形态 → `shared/media.ts:kgIsSafeImageSrc` 白名单（kgimg/http(s)/data:image/相对·同源；拒 javascript:/vbscript:/data:text/html/blob/file、协议相对外链、反斜杠伪装；先剥空白控制字符）；被拒 src 不生成 `<img>`、原样当文本保留 |
| BL-BUILD-02 | CI/Release workflow `node-version: '22'` 与 `engines.node ^24.22.3 \|\| >=26.13.1` 不一致 | CI 日志反复 `warn EBADENGINE`、`npm ci` 回退 `npm install`、测试跑在声明支持范围之外 → 两份 workflow 改 `'24'`；新增 `AUDIT-03` 守卫（变异验证改回 22 → 红） |
| BL-BUILD-03 | `package-lock.json` 版本停在 1.52.0 而 package.json 已 1.53.0 | 锁文件与包版本永久漂移 → 同步到发布版本；`npm ci --dry-run` exit 0 |
| BL-AUDIT-02 | `tests/smoke/img.test.mjs` 三条静态守卫锚在已退役的 `/api/naoku/*` 查询面 | 守卫恒真跳过（假绿）→ 改锚活的摄入/映射层（`poolSourceImpls.ts` + `poolNaoku.ts`） |

### 重构（内部结构治理，零对外变更）

- **BL-SPLIT-03 · `adapters/naoku.ts` 收窄为摄入前置适配**：删除 11 个零调用导出（`naokuReady/…/initNaoku`）+ 与 `ensureNaokuDb` 逐字重复的 `ensureDb`；只留 `ensureNaokuDb` 与幂等 `resetNaoku`；零 sqlite 依赖；260 → **24 有效行**。
- **`server/poolApi.ts` 职责拆分** 576 → **297 有效行**（脱离 550 预警）：新增 `poolProjection.ts`（147 有效行，纯投影 `poolRowToQuestion/poolQuestionDetail/mergeSources/questionToLegacyRow`）与 `poolSample.ts`（142 有效行，`makePoolSampler(ctx)` 抽题器，ctx 注入）；`poolApi.ts` 保留同名再导出，dist 导出面实测一致（`makePoolApi/poolRowToQuestion/poolQuestionDetail`）；`tests/_harness/src-scan.mjs` 池族登记新成员，4 个守卫改 `readFamily('poolApi')` 读取。
- **v1.53.0 发布内容回灌 develop 线**：`origin/main` 的发布提交（version 三锚点/CHANGELOG）合并回 develop，消除「develop 停在 1.52.0 而 npm/Release 已 1.53.0」的双线漂移。

### 文档

- 新增研究 42/43（审计报告，含沙箱/真机证据与诚实边界）；UI-GUIDE §六被剥空标识符恢复（`useApiData`/`useApiMany`/`err`+`errMeta`/`ui-kit`）；ARCH-LAYOUT / STORAGE-LAYER / DATA-SOURCES / BACKLOG / README 索引同步。
- 文档四闸：`docs:check`（86 篇）/ `facts:check` / `docs:api:check`（83 端点）/ `facts:sync:check` 全绿。

### 测试

- 全量 vitest **122 文件 / 1026 测试** 绿；Loader e2e **21/21**；build 0 error TS（combo 72 模块）。
- 新增守卫：`tool-cancellation.test.mjs`（5）、`img-src-whitelist.test.mjs`（3）、`kgimg-path-normalize.test.mjs`（4）、SEC-HEADER-01/02/03、`packaging.test.mjs` AUDIT-03 引擎对齐；均经变异验证（改坏→真红→恢复→真绿）。
- 沙箱 sb-kaogong（3181/8400）实测关键端点 + Playwright 真机 GUI 回归（仪表盘/统一题库正常渲染，0 console error/pageerror）。

## [1.53.0] - 2026-12-24

**闭环缺口修复：能力接线 · 错误码可编程化 · 文档事实源**（本轮重点：让「修好了」可被机器验证）。

详细证据链、变异验证与沙箱/真机取证见
[docs/research/40-阶段A闭环修复.md](docs/research/40-阶段A闭环修复.md)。

### 新增能力

- **统一题库详情「关系子图」**：`/api/pool/graph` 接入界面。懒加载 1 跳邻域，
  按 `kind`/`rel_type` 聚合展示节点构成与关系类型；池未就绪与孤立题各有独立降级文案；
  边数触达上限时声明「可能更多」。
- **统一题库详情「跨源解析对照」**：`/api/pool/analysis-versions` 接入界面。
  回答**「这份解析可信吗」**——多源一致（交叉验证通过）/ 存在差异（需人工核对）/
  无解析（无对照信息）**三态严格区分**；答案冲突单独高亮并指向同页「校验答案」形成裁决闭环。
- **错误按可重试性分流**：`KgErr` 新增 `code`/`retryable`/`hint`。
  可重试给「重试」，不可重试**不给重试**改给下一步指引；`useApiData`/`useApiMany`
  透出 `errMeta`（有码透出 / 无码不臆造 / 成功与异常都清空）。

### 修复

| 问题 | 用户可感知后果 |
|---|---|
| `/api/pool/graph` 与 `/api/pool/analysis-versions` **建成无消费方** | 功能在、能跑、但界面无处可达（两端点实测均返回真实数据：201 节点 / 2 版本） |
| 错误码体系**只做一半**：服务端仅 7 处用码，前端读 `code` **0 处** | 所有错误在界面上长得一样，用户无法区分「稍后再试」与「再试也没用」 |
| 不可重试错误也显示「重试」 | 用户点几次必然同样失败，开始怀疑插件坏了 |
| README 能力数字**无任何门禁消费** | 题量/卷数/断言数四处全错（86,454 vs 86,668 等）而三道文档门全绿 |
| `dshReleases` 白名单缺实测宿主 `0.3.0-rc.5` | 市场索引与人工核对认为「未验证」 |

### 结构治理

- **文档数字改为受管区渲染**：`gen-facts` 扩 `corpus{}`（从统一库 `COUNT(*)` 派生，
  不可用即 `null` 不编 0），新增 `sync-readme-facts.mjs` 把数字**渲染**进 README
  受管区并 `--check` 检漂移。**数字不再由人手输入 → 结构上不可能腐坏**，强于「加规则事后发现」。
- **语料数字规则限定作用域**：`check-facts` 三类语料规则 `scope='managed'`——
  首版全文匹配会把「上游仓库自报 27,506 题」这类客观描述误判成漂移（真误报 4 条）。
- **协议层错误全部带码**：`errFields` 使用 7 → 71 处，手写 error 串 85 → 12
  （剩余为安全拒绝 / worker 内部消息 / 注释 / 长文案，均合理）。

### 已知边界

- `/api/tuxing/q` 保留为 `client:unused`：实测与 `/api/tuxing/list` **逐字段相同**
  （列表本就全量下发），是冗余但有公共契约价值的端点，**刻意不接**（非遗漏）。

### 验证

- 测试：**114 文件 / 977 断言**（上版 111 / 957，+20）；Loader 入口 21/21
- **变异验证 9 轮**（每轮证明守卫真的会红，恢复后全绿）
- 沙箱 `sb-kaogong`（3181 / 独立端口 8401）六项端点探针
- 真机 `desktop` profile（8400）热重载后四项复验；`capabilities.reconciliation` 零漂移
- 四道文档门全绿：`docs:check` / `facts:check` / `facts:sync:check` / `docs:api:check`

## [1.52.0] - 2026-12-24

**全栈审计与四项闭环修复**（本轮重点：闭环度 · 能力空转 · 真机验证）。

判据来源：机器化**三方对账**（manifest 声明 / 服务端实现 / 消费方），
不靠阅读印象。详细证据、变异验证与被推翻的假设见
[docs/research/39-全栈审计与四项闭环修复.md](docs/research/39-全栈审计与四项闭环修复.md)。

### 修复

| 编号 | 缺陷 | 用户可感知后果 |
|---|---|---|
| BL-ERR-02 | 宿主同源路由（**生产默认主通道**）的 `finish()` 漏传 `errorCode`，只有独立端口传 | `telemetry.errorCodes` 在真实使用中恒空 → 白盒「用户最常撞到什么错」永久无数据；「可重试码>20次→warn」告警在主通道从未有机会触发 |
| BL-ERR-02 | `/api/telemetry.errorCodes` 客户端**零消费**（能力空转第七例） | 服务端一直在算、告警一直在跑，只是没人看。而业务错误刻意返回 200 → 端点表 `errRate` 对它们恒 0，坏会话看起来完全健康 |
| BL-API-25 | `/api/search/unified` + `/api/search/providers` **零消费**（第八例） | 服务端实现完整、记了 `search_event` 流水（实测 pool 367 次调用），客户端 grep 零命中 |
| BL-API-26 | 图推列表恒 `limit=20` 且**无分页** | 界面写「3 / 354」，翻到第 20 题后按钮变「再来一组」重拉同样 20 条 → **第 21 题永远摸不到** |
| BL-API-26 | `Math.min(50, …)` 静默截断 | `limit=200` 只拿 50 条，`total` 与 `count` 并存却无「被截」信号（教训㊼ 第 N 次复发） |

### 新增能力

- **白盒「业务错误分类」卡**：按错误码聚合 + `retryable`/`layer` 语义 + 截断透明
- **知识检索「跨源聚合」档**：第四档，回答「这个考点在各处都怎么讲」（多源各自排序后 round-robin 交替，不跨源比分数）
- **图推「加载更多」**：offset 分页 + 按 id 去重 + 三档操作行（下一题 / 加载更多（还剩 N 题）/ 重新开始）
- **截断三件套**：`requested` / `capped` / `available`（`capped` 由 `TUXING_PAGE_MAX` 单一常量派生）

### 结构收敛（消灭「同一语义两处实现」）

- 遥测记账：`telemetry.recordFinished()` 成为**唯一**记账点，两条 HTTP 通道统一调用；`errorCodeOf()` 成为唯一解析点
- 图推分页上限：`poolTuxing`（生产读路径）从 `adapters/tuxing.ts` **导入** `TUXING_PAGE_MAX`，不再各写一个 50

### 顺带修掉的三处真实 UI 缺口

1. `retryable=false` 的行**不显示任何标注**（只在 `title` 里）→ 与可重试码无从区分，而「重试无用」那半边代价更高（用户会反复点）
2. 截断判据在「服务端只给 top、无 all」时恒假 → 用户看到 3 行以为全部（静默截断）
3. 图推位置指示把「总量」当「可翻范围」→ 拆成 `(idx+1)/loadedN` + 「已加载 N · 共 M」

### 本轮自己踩到并修掉的缺陷

- **`loadMore` 只追加不动 idx**：用户停在第 20 题、按钮消失、无下一题入口 = **卡死无路**。
  教训：C32「降级/过渡≠死路」同样适用于**成功路径**——看似成功的动作也可能把用户留在原地。
- **生产读路径改错文件**：只改了 `adapters/tuxing.ts`，而 v9 后生产走 `server/poolTuxing.ts`
  → 单测绿、真机仍旧形状。**两层口径不一致时，单测绿不等于修好**。
- **API 层伪造 `requested`**：`parseInt(params.get('limit') || '10')` 把「未传」变成「要了 10 条」，
  而 `capped` 判据就建立在这个谎上。

### 被实测推翻的三个假设（本轮最有价值的部分）

| 假设 | 实测 | 教训 |
|---|---|---|
| `/api/tuxing/q` 是「详情更全」，只差接线 | 详情与列表**逐字段相同** → 冗余端点 | 注释里写「含完整字段」是**虚假声明**，会让人写出多余请求 |
| gk-tuxing 的 `acc`/`trap` 有内容 | 354 题 **100% 为空** | 字段存在 ≠ 有内容 |
| 单测全绿 = 已修好 | 沙箱真机抓到 2 个缺陷 | 跨层接线必须真机验证 |

### 验证

- 测试：**109 文件 / 937 断言**（轮次起点 105 / 890，+47）
- Loader 入口 21/21；`build` combo OK；`facts:check` / `docs:api:check` / `docs:check` 全绿
- **变异验证 12 轮**（每轮证明守卫真的会红，恢复后全绿）
- 沙箱 `sb-kaogong`（3181 / 独立端口 8401）六项端点复验
- 真机 `desktop` profile（8400）热重载后四项复验

## [1.51.0] - 2026-12-23

**资源泄漏修复 + 统一错误体系**（`feature/LIFE-02-resource-and-logging`）。

### 修复

- **图片流断连泄漏**：四个图片端点（`kg-img` / `naoku-img` / `tuxing-img` / `paper-img`）各自手写
  `createReadStream + pipe`，只处理读流出错、**不处理客户端提前断开** —— 实测客户端读 1 块即 abort 时
  服务端仍读走 **648.1 MB**；修后 **0.1 MB**（差 6480 倍）。收敛到 `shared/media.pipeFileToResponse`，
  先 `pause()` 立即止血再 `destroy()`
- **Worker 泄漏**：池重建 Worker 未 terminate
- **统一错误码体系**（BL-ERR-01）：`shared/errors.ts` 错误码表（route/data/repo/biz/internal 五层 +
  `retryable` 语义）；响应**追加** `code`/`retryable`/`hint` 三字段，既有 `error` 文案零改动；
  遥测新增 `errorCodes` 维度（业务错误刻意返回 200，状态码维度看不见它们）
- **路由级错误映射传输层状态码**：`statusForPayload` 读机器码优先、文案兜底
- **adopt 校验数据根**：防止 adopt 到错误实例

### 已知残留（由 1.52.0 修复）

- `errorCodes` 只在独立端口记账，宿主同源主通道漏传 → 见 1.52.0 BL-ERR-02
- `errorCodes` 无客户端消费 → 见 1.52.0

## [1.49.0] - 2026-12-22

**热重载生命周期补全**（本轮重点：热更新）。

判据取自 DSH 官方热更新语义：
> 热重载与模块 HMR 会重新求值模块并重新挂载；模块级可变状态不可作为可靠缓存，
> 持久状态应放入存储或宿主服务。重载期间应保证幂等：重复注册不产生重复监听
> 或重复待处理任务。

### 缺口

审计实测：全仓有 **9 个 `reset*` 函数**，而 host 的 cleanup effect 只接了 **2 个**
（`resetPoolDb` / `resetNaoku`）。逐个判断性质后补齐四个「有实际持有物」的：

| 函数 | 清什么 | 为什么必须接 |
|---|---|---|
| `resetPaperIndex` | 1683 套卷索引 | 内部 `prewarmRun++` **终止在途预热批次**；不重置则旧代预热可能在卸载后继续扫盘、把结果写进已丢弃的快照 |
| `resetDataEvents` | 订阅者列表（3 个闭包） | 虽有名同名幂等、正常 HMR 下随旧模块 GC，但若宿主保留模块实例，旧订阅者会继续被调用 |
| `resetGateState` | `inflight`/`lastAttempt` | 持有在途 Promise 引用 |
| `resetMethodologyIndex` | 336KB 语料 BM25 快照 | 接入成本为零 |

不接的（纯缓存/计数器，模块重新求值即失效）**在 host 注释里点名**，
以便后人区分「有意不接」与「忘了接」：`resetHuasheng13Cache` / `resetTuxing` /
`resetWriteQueueStats`。

### 真机验证（本轮最硬的证据）

- **卸载后 8400 端口已释放**；
- **`.kaogong.db` 可被独占打开**（无残留句柄）——`resetPoolDb` 生效的直接证据；
- **重新加载后是同一个 pid 39832**——证明是热重载而非进程重启；
- 连续 2 轮 `set_plugin false→true` 后：端点 **82 不变**、drift **0 不变**、
  orphan **0 不变**，pid 仍不变 → **幂等性成立**。

### 守卫 LIFE-01..07

- 必接清单（6 个）必须齐全；
- 每个 `reset*` 必须被归类（接入 or 在纯缓存清单里）——
  **防「漏接被当成有意不接」**，这是本轮最容易糊弄过去的地方；
- 订阅注册必须有同名幂等 + 提前 return；
- 关 server 必须有 `myAdopted` 守卫（adopt 归原主，不能误关别人的实例）；
- 负向自证：只接 2 个时必须报 4 个缺失。

### 验证

- 全量：**100 文件 / 825 断言绿**
- 四道文档门 + `tsc --noEmit` 全绿
- 变异测试：删掉 `resetPaperIndex` 那一行 → LIFE-01/02 双红

## [1.48.0] - 2026-12-22

**对账可信度与暗色一致性**（承接 v1.47.0 的两项遗留）。

### consumers 机械对账（先修判据，再修声明）

审计反复报「consumers 声明与真实消费方不符」，但每次判不准。这轮**先解决判据本身**：

| 版本 | 结论 | 为什么不可信 |
|---|---|---|
| 审计首轮 | 27 处不符 | 用完整路径 `/api/topics` 扫客户端，而实际写法是相对路径 `api('/topics')` → 全部误判 |
| 我的第一版 | 0 处 | 动态前缀规则太宽（`/api/pool/anything` 因「存在同首段拼接」也算有调用）→ 判据恒真 |
| 收紧后 | **9 处** | 只承认源码里**真实出现**的字面前缀（字面量 / 模板静态前缀 / 尾随拼接） |

那 9 处分两类，都不是漏写而是**写错了方向**：

- **被服务端内嵌**（新增 `server:embedded`，4 处）：`pool/health` 的快照嵌在
  `/pool/status` 里、`pool/relations` 嵌在 `/pool/question` 里、
  `repos/job(s)` 嵌在 `/repos` 的 `r.job` 里——数据确实到了用户眼前，
  但没人**直接调**这些端点。标 `ui:*` 会让能力面板显示「有人直接调用」的假绿。
- **真无消费方**（`client:unused`，5 处）：`tuxing/q`、`search/unified`、
  `search/providers`、`pool/analysis-versions`、`pool/graph`。

建图规则同步：`server:embedded` **建消费边**（数据真的到用户眼前），
`client:unused` **不建边**（如实显孤儿，让白盒能看见「当前没人用」）。

连带修正两处旧守卫的过强判据：
- `ORPHAN-04` 从「只允许 legacy-spa 成为孤儿」扩到「legacy-spa + unused」；
- `C70-CONS-01` 原本要求 `/api/repos/jobs` 必须声明 `ui:observability`
  ——而机械对账证明那是**假声明**。改为「凡 `ui:` 前缀的 id 必须在已注册视图或
  shell 清单内」，比原来只盯一个端点更彻底，且不会随声明语义演进而假红。

### 暗色一致性

先量化再动手：全仓扫「不透明浅色 background」（亮度 > 0.75）只有 **3 处**，
不是预估的 190 处——其余都是 rgba 半透明，暗色下自然融合。

三处里 `graph-view` 的 `#f8fafc` 是**已声明取舍**（画布内色板整体为浅底标定）；
另两处（`KgChips` 的 `KV_TAG` 与 `study-view` 的 `tagStyle`）用 `#eef2ff`（亮度 0.89）
是真问题：不透明浅底落在暗色面板上是刺眼亮矩形，而压在它上面的文字是暗色下的
`--text-brand`（浅紫 `#a5b4fc`）→ **浅底浅字**。

修法：新增 `--tag-bg` 变量（暗 `#1e1b4b` 亮度 0.016 / 亮 `#eef2ff`）。
实测暗色下 `#a5b4fc` on `#1e1b4b` = **8.02:1**。

### 验证

- 全量：**99 文件 / 818 断言绿**
- 真机：5/5（82 端点、零漂移、**孤儿端点归零**、16/16 仓库、SRS tier=db）
- 四道文档门 + `tsc --noEmit` 全绿
- 每个守卫都做了变异测试

## [1.47.0] - 2026-12-22

**剩余 4 项阻断闭环 + 对比度可访问性修复**（承接 v1.46.0 四域审计的遗留清单）。

### 业务闭环

- **按考点看卷点不开**（阻断）：用户按考点筛出「共 40 套卷含该考点」，一套都打不开，
  连 cursor 都不变——前端想跳也没有 id 可跳。
  补的过程实测出一个反直觉事实：`question.paper_id` 列**确实存在**，
  但填充率按源分裂——`gwy-zhenti` **100%**、**`naoku` 0%**（27,497 行只有 1 行有值）；
  且两源 `paper` 命名是两套体系（naoku「2016年重庆市选调…」vs gwy「国考/2008/行测-统考」），
  按卷名匹配实测**命中率 0%**。所以「补个 join 就有 id」是错的。
  正解按有无 id 分流：有 → 打开该卷；无 → 去统一题库按此考点检索（等价能力，同样能练这些题）。
- **模考历史 recent[] 零消费**：服务端一直返回 `{total, recent[], avgRate}`，
  客户端只用了两个聚合数字，逐场记录从没渲染过——用户问「这套卷我上周做过、多少分来着」界面无答案。
  补历史卡片（日期 / 卷名 / 答题数 / 得分率 / 重看入口），得分率与「答 N 题」并列
  （只答一半却显示高正确率会误导，教训㊼：一个数字一个事实源）。
- **错题详情只能看题干**：`srs.ts` 入本时快照了 `options / correctAnswer / analysis`，
  前端只渲染 `stem`。生产实测 **27 条错题全部有这三项，一个都没用上**。
  展开态补齐选项（标正确/你选的）+ 正确答案 + 解析（RichText 支持 `kgimg://` 题图）。

### 可访问性（WCAG AA 实测）

三类硬编码色值**绕过主题层**，用户在暗色/亮色下看不清字：

| 色值 | 场景 | 实测对比度 | 处数 |
|---|---|---|---|
| `#cbd5e1` | 亮底正文 | **1.48:1** | 13 |
| `#4338ca` | 暗底标签 | **1.99:1** | 15 |
| `#64748b` | 暗底次要 | **3.30:1** | 35 |

根因不是「颜色选错」，而是**内联字面量不走主题通路**——
`--text-*` 早已校准到双向达标，但硬编码的同一个语义在亮色合格、暗色不合格。

修法：30 处改用 `--text-secondary` / `--text-faint`；新增 `--text-brand`
（亮 `#4338ca` 7.90 / 暗 `#a5b4fc` 7.88，双达标且视觉延续）。
修后六个主题变量**双向全达标**：最低 4.75、最高 10.58。

一并澄清一处**有意取舍**：图谱画布固定浅底（`#f8fafc`）不随主题——
画布内十余类节点色 + 九类边色都是为浅底标定的，跟随暗色需整体重标定。
已在代码里写明，避免后人误判为「漏做暗色适配」。

### 守卫自身的一次纠错

`PAPERS-02` 首版用 `/onClick=/` 文本判据——变异测试把
`onClick={clickable ? go : undefined}` 改成 `onClick={undefined}` 后**仍然绿**
（文本还在、行为已死）。改为「绑定窗口内必须出现可执行 handler 或已知 handler 名」后才真正抓住。
这是教训㊲「守卫自己也要被验证」的又一次实证。

### 验证

- 全量：**98 文件 / 811 断言绿**
- 真机：**11/11**（按考点看卷 40 套且带 `paperId` 字段、模考历史 6 条字段完备、
  错题 27/27 三项详情齐全、82 端点、零漂移）
- 四道文档门 + `tsc --noEmit` 全绿
- 每个守卫都做了变异测试（改回缺陷形态必须变红）

## [1.46.0] - 2026-12-22

**第四轮四域深度审计与迭代：12 项闭环**（兼容性 / 数学模型 / 业务闭环 / UI 可访问性）。

起点是用户明确的核心诉求：**「能否不限制宿主版本上界」**。实测后得到反直觉的结论——
上界本来就**不存在**，真正的问题在别处。

### 兼容性（用户的直接诉求）

- **「不限制上界」原本已成立，但两条闸门口径不同**：宿主用 `includePrerelease` 判
  `engines.dsh`、npm 用默认语义判 peer。实测 6 个版本「npm 拒 / 宿主放行」
  （`0.3.2-rc.1`、`0.4.2-alpha.1`、`0.5.0-alpha.1`…），用户会在 npm 安装期撞 ERESOLVE
  而运行时其实完全放行。
  修法：`engines.dsh` 收敛为**单下界** `>=0.2.3-alpha.1`——在宿主口径下对**任意未来版本**
  恒真（实测含 `3.0.0-beta.2`），这是唯一能真正做到「零上界」的形态；
  逐段枚举 `|| >=0.4.0-0` 反而必然漏掉未来 minor。peer 补到 7 段（npm 拒绝数 6→2，
  剩余 2 个属 node-semver 固有性质）。
- **`engines.node` 比宿主宽松三代表**：原写 `>=22.19`，而宿主自身要求
  `^24.22.3 || >=26.13.1`。用户在 Node 22 上 `npm i` 通过、插件在宿主里**静默不可用**。
  **声明门槛比真实门槛宽松，比装不上更糟。** 已对齐宿主。
- **修正既有守卫的错误方向**：HOSTC-09/COMPAT-01 原断言「`engines` 与 peer 必须字面同源」。
  实测证明这条**方向错了**——两者求值口径不同、最优点天然不同，强行同源必让一方次优。
  改为行为断言（直接跑 semver 两种口径）。
- **文案误导**：3 处写「需 Node ≥ 22.19 内置 node:sqlite」——实际该版本**需
  `--experimental-sqlite`**，23.4.0 起才免 flag。用户按版本号对照会得出「我够了」的
  错误结论，然后面对查不到原因的降级界面。
- 移除未 import 的 `@deepseek-ai/cordis` peer；`dshReleases` 加语义说明
  （它是「已实测白名单」，不是「兼容范围」）。**我一度把 `0.4.0-rc.1` 加进白名单却没有
  任何真机实测——已撤回**（无依据声明比不写更糟）。

### 业务闭环（考生视角）

- **图形推理答题完全不进统计**（阻断）：图推提交只改本地 state，从不调 `/api/check`；
  而 `tuxingApi` 三个端点全是 GET，**服务端根本没有判分写口**。
  用户在图推页答 20 题、对 14 题，回仪表盘看到「累计答题 0、正确率 0%」，错题本也空着。
  根因是字段名不兼容（`/api/check` 要 `correctAnswer`，图推题用 `q.ans`）——
  一行映射即可复用同一个判分器，零新端点。
- **仪表盘 `st.repos` 裸解引用 → 整页崩溃**：`/api/status` 的 `repos` 一旦缺失，
  直接抛错被 ErrorBoundary 接管，**整个仪表盘变错误页**。同文件其它派生量都写了空值兜底，
  唯独这处漏了。
- **7 处静默失败**（`try/finally` 无 `catch`）：刷题判分、图推加载、模考开始/交卷、
  答题模式开始/交卷、申论评分。异常变成 unhandled rejection，busy 复位后页面毫无变化，
  用户唯一感受是「是不是没点上」于是反复点。申论那处最隐蔽——结果页判据是
  `if (result && !result.error)`，所以 `r.error` 时**既不显示错误也不显示结果**。
- **`onGo` 传导链 8 处死参数**（审计报 5 处，写守卫后实测 8 处）：
  父层注入、组件不声明，两边都以为对方有。最痛的是**装完必选包没有任何下一步**
  （只 `await load()`），而卡片文案承诺「装完即可用刷题」——承诺与实现的落差正是投诉源。
  另修复：数据域卡「到题库管理安装」是纯文本指路、计划「今日侧重」的模块名是死文本。

### 数学模型

- **`lapses` 计数器恒不增长**：SQL 为 `MAX(COALESCE(库,0), COALESCE(JSON,0))`，
  而 JSON 快照从来没有 `lapses` 字段 → `MAX(旧值, 0)` 恒等于旧值 → **写一次就冻结**。
  生产实证（185 行）：`Σwrong_count = 297` 而 `Σlapses = 7`——「错 1 次」与「错 8 次」
  在库侧无差别，而这一列本就是为了「漏一次 ≠ 只错一次」才加的。
  修法：定义为「遗忘次数 = 答错次数 − 1」，由真实累加的 `wrong_count` 推导。
  库副本实证：`Σlapses` 7 → 112，零倒退。

### 已验证健康（本轮确认无需改）

- **SRS 五箱**：间隔 `[1,2,3,7,15]` 严格单调；`mastered ⟺ (box≥3 ∧ consecutive≥2)`
  在 185 行真实数据上**零反例**；答错重置 mastered；到期边界闭区间；非法输入全归一。
- **图分析族**：`buildGraph`/`graphMetrics`/`pageRank` **两次结果深相等**（确定性达标），
  PageRank 和为 1.000000（正确归一）。
- **加权无放回抽样**：无重复、边界收敛、全 0 退化仍能抽满、负权/NaN 防御；
  零权项仅在「要抽的个数 > 正权项数」时被补进去（有意的兜底）。
- **`KgErr` 重试**：7/7 全部已接 `onRetry`。
- **部分失败语义**：obs 13 源中 11 个弱依赖、卡片级降级，从不整页崩。

### 验证

- 全量：**96 文件 / 801 断言绿**
- 真机：**7/7**（服务、16/16 仓库、必选无缺失、82 端点、零漂移、pool/health、SRS tier=db）
- 图推闭环真机实证：判分正确 → `mastery.判断推理.answered=1` → 错题入本且带 `srsDueAt`
- 四道文档门 + `tsc --noEmit` 全绿
- 每项守卫都做了变异测试（改回缺陷形态必须变红）

## [1.45.0] - 2026-12-21

**第三轮研究与迭代：8 项缺陷闭环**（含 2 项 P0 级真实故障）。

起点是「更新截图 + 授权复核 + 继续研究完善」。截图在**真实 DSH 宿主窗口**内完成，
过程中暴露了 3 个只有真机才看得见的问题；另 5 项来自深度审计与上一轮登记的遗留项。

### 真实故障（P0）

- **镜像配置指向保留域名 → 题库管理彻底不可用**：真机截图时发现镜像框显示
  `https://example-mirror.test/`。`applyMirror()` 会拼出
  `https://example-mirror.test//https://github.com/...`（双重协议头 + 域名不可解析）
  → **所有 clone/pull 必然失败**，而 UI 把它显示成「已配置」，用户完全看不出问题。
  旧校验只判 `http(s)://` 格式，放行 `.test`/`.invalid`/`.example` 这类
  **RFC 2606 保留域名**（永远不可能解析）。
  修法：写入侧拒绝保留域名 + 重复协议头；清理生产污染值。
- **删掉 SPA 后端口兜底仍 iframe 加载 `/`**：SPA 删除后该路径返回 `rootInfo()` JSON →
  降级页显示一坨 JSON，「在浏览器打开」也是同一坨。**「删掉一个资源」必须同时清掉
  它的所有消费方**，否则降级界面变降级故障。修法：兜底直接用原生 `KaogongTabHome`。

### 数据与算法

- **错题本淘汰方向反转**（首版判据写反）：`sort((a,b) => a.m - b.m || a.t - b.t)`
  + `slice(len - cap)` 取尾段 → 升序时「未掌握」在前、「已掌握」在后 →
  **优先保留已掌握**，与注释承诺相反。实测（cap=5，3 已掌握 + 4 未掌握）：
  保留 3 条已掌握、淘汰两条**未掌握**的 → 错题本满 300 后**已毕业的题永久占坑**，
  真正要回炉的题被挤出去且静默发生。这比收敛前更糟（`findIndex(w=>w.mastered)`
  至少方向对）。修法：`slice(0, cap)` + `b.t - a.t`；**此前该函数零单测**，本次补 10 条。
- **错题本容量三处写入口各自为政**：答错入本用「任意一个已掌握」、补录路径**完全无上限**
  （批量补录 500 条可绕过 300）。修法：内核 `kgTrimWrongBook` 统一。
- **LRU 淘汰把刚写入的条目自己淘汰**：新条目 `hits` 恒为 0、`ts` 最大 → 升序排最前 →
  被 `slice(0, len-cap)` 删掉。实测第 25 个工作区起 `/api/graph` **每次全量重算**。
  修法：按最后访问时刻 `last` 淘汰 + 显式保护刚写入键。

### 清理与一致性

- **旧独立 SPA 移除**：`src/ui/`（8 视图）与宿主原生面板（16 视图）功能不对等、
  双线维护成本高于降级价值。根路径改为 `rootInfo()` JSON 指引（不是 404——服务是活的，
  只是没有 HTML 界面）。
- **测试污染用户配置**：`SMOKE-RP-04` 备份/还原的是**包内** `data/repos-config.json`，
  而用户数据已外置到 `~/.dsh/kaogong/` → 假镜像永久残留（上面那个 P0 的根因）。
- **分组 tip 硬编码合计体积**：与同文件「不再写死体积」的注释自相矛盾；
  实测必选三条 ≈360MB 而非标注的 363MB。

### 截图

四张 `assets/screenshot-*.png` 全部替换为**真实宿主窗口**内容，三处失真消除：
v1.11.0 → v1.44.0、15/15 仓库 → 16/16、emoji 导航图标 → SVG 语义图标。

### 流程事故（记录）

**Harness 重启导致本地未合并提交丢失**：SPA 移除的提交 `7981639` 只在 feature 分支上，
重启后 `develop` 从远端重置，该提交不在 develop 祖先中 → 源码「回退」、`src/ui` 复活、
真机 `GET /` 仍返回旧 HTML。**教训：本地提交必须及时合并到主线，不能只在 feature 分支上过夜。**

另有一次 `git add -A` 误捕 Windows 系统缓存（`%SystemDrive%/…`，952KB），
已从提交移除并加 `.gitignore` 规则。

### 验证

- 全量：**90 文件 / 763 断言绿**
- 真机（主力 profile）：**8/8** —— 根路径 JSON、channel=host-native、镜像已清空、
  保留域名被拒、留空可写入、82 端点、对账零漂移
- 四道文档门 + `tsc --noEmit` 全绿
- 每条关键守卫都做了变异测试（改回缺陷形态必须变红）

## [1.44.0] - 2026-12-20

**全方面检查与迭代：12 项缺陷闭环**（六个只读审计并行取证 → 逐项修复 → 沙箱实证）。

本轮起点是「用户要求对插件做全方面检查」。六个域（宿主契约 / 能力闭环 / 算法边界 /
安全 / 性能 / 文档）并行只读审计后，按「可复现证据 → 修复 → 守卫 → 反向验证」收敛。
**没有一项是本轮凭空想出来的改进**，每一项都先在生产数据或沙箱上复现过。

### 数据完整性与安全（P0，可致用户数据损坏）

- **同路径迁移会把用户数据删空**（已复现）：`KG_DATA_DIR` 指向包内 `data/` 时
  `USER_DATA_ROOT === PKG_DATA_DIR`，迁移的「目标已存在」分支用
  `readFileSync(src).equals(readFileSync(dst))` 判「内容一致就删源」——
  比的是**同一个文件**，恒等 → `rmSync`。实测 4 个文件只剩 2 个，**返回值却是
  `{status:'migrated'}`**。修法：入口 `resolve()` 比较，相等即 `skipped-same-path`。
- **进度非原子写 + 损坏静默归零**：`writeFileSync(目标)` 中途被杀留半截 JSON，
  读侧 catch 返回空档 → 下一题判分把空档**写回覆盖** → 原数据永久消失。
  修法：tmp+rename 原子写；损坏文件重命名 `.corrupt-<ts>` 留证，只有 ENOENT 才走正常空档。
- **UTF-8 分块损坏**：`body += bufferChunk` 逐块隐式 `toString`，汉字跨 16KB 块边界
  被切成 U+FFFD。实测 120,000 汉字 → **120,021 字 + 35 个替换符**。
  而申论**按字数分档评分** → 用户没写错字却被自己的传输层扣分。
  修法：累积 Buffer + `Buffer.concat().toString('utf8')` 一次性解码。沙箱实证：
  提交 40,000 字，`chars` 从 **40002 → 40000** 精确一致。
- **DNS rebinding 可读全部数据**：全程不校验 Host，`Host: evil.com:8400` 返回 200
  且带 `ACAO: null`。修法：Host 白名单（回环三态 + 自身端口），非本机 403。
- **任意回环端口可读写**：Origin 正则 `…(:\d+)?$` 放行任意 localhost 端口。
  修法：绑定 `selfPort`。
- **遥测污染能力对账**：非 `/api/` 路径以全名进端点表（实测 8→38），
  `missingProducers` 冒出 30 条垃圾。修法：只有 `/api/` 前缀进表，其余落 unmatched 桶。

### 业务逻辑

- **SRS 间隔调度对存量用户完全失效**（生产数据实证）：回炉读 JSON 快照，
  而 cycle-72 只给「新写入」补了 `srsDueAt`，**存量快照没有该字段** →
  `kgSrsIsDue(undefined) === false` → 全部归入降级 FIFO，L1「到期优先」恒空。
  实测：库侧 **10 道已到期**，回炉读到 **0 道**。修法：`kgSrsDueAtOf` **读侧归一**
  （缺失则由 `(lastAt, box)` 用与三个写口同一公式推导），修复后 0 → **10 道**。
  取「读时惰性归一」而非批量迁移：信息可再生产，下次 `saveProgress` 自然写回，
  幂等收敛且不碰用户文件。
- **判分一次就重置 353ms 材料组索引**：`statsCache` 同一 Map 里住着轻量聚合与
  材料组索引，而失效钩子是「任何实体都清全部」→ 用户每答一题就重付 353ms。
  修法：按实体失效（`STATS_CACHE_DEPS`）。实证：连续判分 10 题重建次数 **11 → 1**。
- **onGo 传导链断裂**（3 处死链 + 1 张恒空卡 + 1 个不可见字段）：
  `NativeHuasheng13View` 函数体**已在调** `props.onGo` 但 Props 无该字段 →
  `try/catch` 吞成**静默无反应**；专题枢纽四个分区挂载点全部没传 `onGo`；
  图形推理降级卡只有灰字、**零按钮**；画像卡读 `profile.focus` 而服务端只有
  `profile.modules` → **有标题没内容的空卡**；`exam/submit` 的 `collected`
  客户端零命中 → **模考答错入本用户看不到**。
- **KgErr 的重试按钮从未渲染过**：`KgErr` 早就实现 `onRetry`，但 7 处调用点
  传参为 0，且两个取数 hook 不暴露重新取数入口。修法：hook 加 `reload` + 全部接线。

### 性能与传输

- **加 gzip + 修双重锁死的缓存**：`/api/papers` 单响应 692 KB、17 个只读端点
  合计 977 KB，全仓**零 gzip**；同时服务端无条件 `no-store` **且**客户端写死
  `?_=1` —— 只改一处等于白改。修法：两侧同波次（gzip 协商 + 按方法分流缓存）。
  实测 270,822 B → **5,387 B（省 98%）**。
- **请求体补上限**：两处 `req.on('data', c => body += c)` 无任何上限。
  修法：`readBody` 按**字节**判 1MB，超限 413 且不 `destroy`（避免断 keep-alive）。

### 文档

- **API 参考整篇过时，三道文档门却全绿**：文档停在「v1.15.0 · 60 端点」
  （真值 82），还列着 cycle-62 已物理删除的 **6 个 `/api/naoku/*` 端点**。
  三道门只校验「文档内数字自洽」与「facts.json 新鲜度」，**从不校验
  「文档是否描述当前代码」**。修法：端点清单改为从 manifest **生成**（受管区），
  `check-facts` 补 views/repos 两类规则，门禁三处同源。
- **`method` 字段补全至 100%**：原仅 19/82 声明，生成器兜底 `|| 'GET'`
  把 **11 条 POST 端点标成 GET**（照文档 `curl GET` 拿到 `Unknown API`）。
  修法：从服务端分发守卫实测补全（非猜测），并在 `handleApi` 加**声明式方法守卫**。

### 守卫与验证

新增 11 个断言文件 / 54 条断言：`srs-due`(+4)、`stats-cache-scope`(9)、
`http-transport`(12)、`error-retry`(5)、`ongo-chain`(6)、`data-integrity`(11)、
`security-guards`(7)、`cross-layer-emoji`(6，上一轮遗留)。

**每条关键守卫都做了变异测试**（改回缺陷形态 → 必须变红）。其中 `DATA-06` 首版
写成文本级断言，用 `if (false)` 变异后**仍然绿**——文本还在、逻辑已死；
改为行为级断言（必须真 `return` 且前置于任何 `rmSync`）后变异才变红。
这条记录进教训：**守卫自己也要被验证**（㊲）。

**沙箱回归 18/18**：UTF-8 字数精确、label 截断、SRS 到期、只读端点 8/8 拒 POST、
POST 端点仍可用、gzip + `Vary`、GET 可缓存、超大体 413、同源 401、恶意 Origin 403、
任意回环端口不回显 ACAO、82 端点、method 覆盖率 100%、对账零漂移、写队列健康。
另有全端点 GET 探针 **66/66 正常响应、0 误拦**（确认方法守卫没有误伤合法读）。

全量：**82 文件 / 708 断言绿**。

### 算法与数据模型（第二轮审计追加）

- **抽题缺口永远补不满**：`quotaPlan(n, [{cap:半},{cap:半},{cap:n},{cap:n}])`
  前两层上限之和 ≥ n → `plan[2]=plan[3]=0`，而消费侧把 0 当成「这层不许取」。
  实测 n=10 只发 5~9 题、n=50 只发 25~42、**申论直接报「无可用题」**（无材料组无图）。
  修法：兜底层改为「剩余全额」。真机实证：申论 10/20/50 三档全部发满。
- **整本镜像洗掉增强列**：`DELETE` 全删 + 全量 `INSERT`，而 JSON 快照没有
  `lapses/last_result/dims/first_at` → 重插写 0/空/NULL。生产库实证（185 行）：
  `lapses>0` = **0 行**、`last_result` 非空 = **0 行**、`first_at=last_at` = **184/185**，
  而 `box≥3` 有 15 行、`study_event` 有 promoted 5 / mastered 3 → 证明 upsert 写过、被抹平。
  修法：`ON CONFLICT` UPSERT + `COALESCE` 保库侧值 + 差集删除；`lapses` 用 `MAX` 单调不减。
- **SRS 双源分裂**：回炉只读 JSON、`/api/wrong` 读库。生产实证：库内 15 个 ws / 185 行，
  其中 **10 个 ws 无对应 progress.json**（`REAL_EXAMWB_170149` 库 5 行、JSON 无文件）
  → 错题本看得到、回炉判「无错题」并退化为随机抽题。修法：回炉改 `readWrongBook`（库优先）。
  真机实证：`srsDueBased: true`、`dueCount: 10`（修复前为 0），两端点 tier 均为 `db`。

### 宿主契约（第二轮审计追加）

- **可选能力被声明为必需注入**：`inject = ['tools','llm']`，而 `ai-bridge.ts` 本就用
  `ctx.get('llm')` 探测并诚实降级。官方语义：inject 里的服务缺失 → **插件不加载**。
  于是在任何未挂 `dsh-llm` 的组合上，**离线面板 + 82 端点 + 6 工具全部不可用**。
  现有 e2e 主动提供 llm 桩，掩盖了这条路径。修法：`inject = ['tools']`；
  loader e2e 新增「不装 llm 的独立 run」断言仍激活。
- **工作区键被 root keyed slot 冻结**：宿主 `cachedRootInject` 以注册项对象为键永久缓存
  inject 结果（机制内无失效路径），而 `main` 正是 root keyed slot。原 inject 返回
  `wsKey: lastWsKey`（模块级 `let`）→ 面板首帧拿到 `default` 后**永久冻结**。
  生产磁盘实证：27 个命名空间中唯一活跃用户命名空间是 `default-7505d64a.json`，
  而 workspace 派生的 `D_Projects_...-9c22330f.json` 存在（证明解析执行过）
  → **「按工作区隔离」标注了但从未生效**。修法：订阅式 store + `useSyncExternalStore`。
- **npm 安装态 SPA 404**：`renderUI()` 从 `<包根>/src/ui/index.html` 读，但 `files`
  白名单只列 `dist` → 安装态独立端口 `GET /` 恒 404。这是 R28 族的**反向形态**：
  不是「声明了但没打进」，而是「**代码读了但没声明**」。修法：`files` 补 `src/ui`。
- **peer 版本区间在 npm 侧静默排除未来 rc**：`>=0.3.0-rc.0` 在 npm 默认语义下
  排除 `0.3.1-rc.1` / `0.4.0-rc.1`（实测）→ 用户在新 rc 宿主上 `npm i` 撞 ERESOLVE。
  修法：逐 tuple 写 `-0` 后缀（`>=0.3.0-0 || >=0.3.1-0 || >=0.4.0-0`），两条通道都覆盖。
- **`Cache-Control` 覆盖到信标**：30s 私有缓存套在 `/api/status` 上，
  而客户端每 3s 轮询它判断服务是否就绪 → 服务刚崩/刚起时**状态与事实相反**（最多 30s）。
  修法：抽出 `cacheControlFor(path, method)` 纯函数（两通道共用），实时性端点强制 `no-store`。

### 已知边界（诚实登记，未在本轮做）

- `/api/pool/health` 冷启 1.5s：两条 `COUNT(*)` 无索引全表扫（403/453ms）。
  加部分索引需改 schema → 触发库重建（1.4GB / ~4 分钟），属用户授权事项。
- `/api/history/search` 的 2 字词（「浙江」）走 `LIKE '%…%'` 全表 108ms：
FTS5 trigram 最小 3 字符，2 字需另设前缀子索引，收益不抵复杂度。
- `consumers` 声明有 27 处与真实消费方不符（白盒只校验视图 id 存在，不校验
真消费）——已登记，修法需机械对账守卫先行。
- **LRU 淘汰把刚写入的条目自身淘汰**（`cache.ts`：新条目 `hits=0` 排最前被删）→
  第 25 个工作区起图谱缓存永不命中。修法简单（按最后访问时间排序），本轮未做。
- **`quotaPlan`/`weightedPickIndex` 全 0 退化**：注释自称「退化为均匀」，实现是
  「恒取第一个未用」。当前不可达（权重恒 ≥1.5），属潜在缺陷。
- **环形 300 淘汰判据不是「最旧」**（先找任意 mastered），且补录路径**完全无上限**。

## [1.43.0] - 2026-12-15

**路由准入显式化 + 宿主下界收紧**（响应 awesome-dsh-plugin PR #23115 的技术复核）。

### 背景

上游维护者（fkysly）复核 npm 包 `dist/server/http.js` 与仓库 `src/server/http.ts:916` 后指出：
本插件通过 `webServer.register({ kind:'prefix', path, handler })` 注册路由但**未声明准入策略**，
因此「移除 HTTP 路由风险披露」不被接受，并给出两条合规路径。

### 根因（官方文档取证）

`dsh-plugin-dev-kb` 两处口径合读才能得到完整事实：

- `site/reference/subsystems/web-server.md` L57：「`auth` 解析为 anonymous、**required（默认）** 或 deny」
- `extra/upgrade-guide/v0.2.2-rc.2/connection-page-peer`：「WebServer 注册**新增** `auth`…默认 required。
  **此前公开的 handler、resource、回退与 upgrade 需要显式声明匿名**」

反向读第二句 = **在 0.2.2-rc.2 之前，未声明 `auth` 的路由是公开（匿名）的**。而本插件原 `engines.dsh`
覆盖 `0.2.0-rc.2`～`0.3.x`，即：**在旧宿主上这条路由确实可被任意网页调用**——披露句在当时是准确的。

关键取舍：评审建议的第一选项（`connection.requestRejection` / `connection.admit`）**不可用**——
同一篇 upgrade-guide 明确它们已被移除（「Connection 移除 … `requestRejection`、`ConnectionRequestRejection`、
`ConnectionAdmission` 与 `admitConnection`」）。正解是 `auth`。

### 变更

- **显式声明 `auth: 'required'`**：`webServer.register({ kind, path, handler, auth: 'required' })`。
  让意图与宿主版本解耦，不再依赖某个版本的默认值（旧宿主忽略未知键，不破坏）。
- **宿主下界收紧（上界仍开放）**：`engines.dsh` 与 `peerDependencies` 统一改为
  `>=0.2.3-alpha.1 || >=0.3.0-rc.0`——不再声称支持「路由默认公开」的 0.2.0–0.2.2；
  **不写上界**（`0.4.0-rc.1` 仍判兼容，未验证≠不兼容）。
- **`dsh.compatibility.dshReleases` 校准**：原只写 `0.2.1-rc.5`（已过时）→ 改列实测兼容的
  `0.2.3-alpha.4` / `0.3.0-rc.1` / `0.3.0-rc.2`。

### 守卫与验证

- 新增 `AUTH-01`：① 注册必须显式 `auth: 'required'`；② `engines.dsh` 下界须含 `0.2.3-alpha.1`
  且**不得**覆盖 `0.2.0-rc.2`/`0.2.1-rc.5`/`0.2.2-rc.1`；③ 上界保持开放；④ 代码中不得出现
  已移除的 API 冒充修复（**先剥注释再判**——首版守卫因把解释性注释误判为使用而假红了一次）。
- 同步更新 `COMPAT-02` 的 mustPass/mustFail 以反映新下界。
- **负向验证**：移除 `auth: 'required'` → `AUTH-01` 变红（「未显式声明 auth: required」）。
- **沙箱真机（宿主 0.3.0-rc.1）四探针**：无凭证 GET → **401**；恶意 Origin GET → **403**；
  恶意 Origin POST → **403**；独立端口跨站 GET → 200 但**无 ACAO**（读不到）。
- **合法路径未破坏**：launch token 换 cookie 后 `/kaogong/api/status` → **200** `app=dsh-kaogong`；
  浏览器实测面板渲染 6 个导航项、仪表盘在、`role=alert` 计数 0。

### 关联
`BL-REL-03` · `BL-SEC-02` · 上游 [awesome-dsh-plugin#23115](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/23115)

## [1.42.0] - 2026-12-14

**全方面检查：能力空转修复 + 截断透明化**（宿主 0.3.0-rc.1 兼容性复核 + 算法边界审计）。

### 变更
- **能力空转修复（`/api/topics` 849ms → 0-6ms）**：逐条 SQL 归因确认 5 条全表扫描（87,434 行）——kadian 覆盖 186ms + module GROUP BY 218ms + catCounts UNION ALL 517ms = 849ms（生产首访 10.1s）。根因不是"没做缓存"，而是 `CACHE_DOMAINS.stats`（ttl=0 永不过期）与 `INVALIDATION_GRAPH` 上游**早已接好却无任何 get/set 消费方**——基础设施完备、无负载，比"没建"更隐蔽。修法：`poolBuildTopicTreeCached(cache, rootFp)` 接既有域，保留无缓存纯函数同源；键含 root 不含 ws（并把"若加 per-ws 字段须同步加 ws 进键"写成源码契约）；失效走既有事件链（poolTopics 内零 invalidate）。实测第 2 次起 **0-6ms**，响应字节级相同，命中率 75-83%。
- **抽题截断透明化（教训㊼ 同族）**：`count=999` 被 `Math.min(50,…)` 静默截断，而响应只给 `count`，前端**无法区分**"被上限截断"与"库里就这么多"——实测判断推理请求 999 返 42（capped）与请求 50 返 42（库里就 42）**响应完全同形**。新增三件套 `{requested, capped, available}`，`capped` 由同一常量 50 派生；保留 `count`/`quota` 向后兼容。
- **修中间层静默丢弃（本轮实测踩到的坑）**：第一版只在 `poolApi.sampleQuestions` 加字段，因 `repoData.getRandomQuestions` **逐字段重建对象**导致新字段被吞。已显式透传，且可空字段不臆造（上游没给就不写，不用默认值冒充事实）。
- **宿主兼容复核（0.3.0-rc.1）**：核 `tool-registry-roots` / `slot-class-name-props` / `theme-standard-prop` 三篇破坏性变更——本插件不调 `setExecutor`、不用 `renderFactorySlot`、不传 `className`；主题走 CSS 变量 + MutationObserver 三通道判据（color-scheme / matchMedia / 亮度守卫），与宿主 `useTheme` 并存不冲突。`engines.dsh` 保持纯下界（`>=0.2.0-rc.2 || >=0.2.1-rc.0 || >=0.2.2-rc.0 || >=0.3.0-rc.0`），**不限制上界**。
- **算法边界审计（结论：无缺陷）**：9 类退化图（空/单点/无边/自环/幽灵边/重复边/星形/长链/K6）× 8 算法——PageRank 概率归一性在所有输入上精确守恒（Σ=1，误差 <1e-6）、确定性成立、密度不超 1、连通分量正确、`buildGraph` 对 `{}`/`null`/畸形 telemetry 零抛错。`healthScore` 曾报 NaN，核查为**探针读错字段**（返回 `total` 非 `score`），用响应 factors 手算 `H=96.8` 与实现完全一致。

### 守卫与验证
- 新增 `PERF-TOPICS-01`（走缓存 / 键含 root / 不含 ws / 走既有失效链 / server 层真注入）+ `TRANSPARENT-01`（三字段 / 同一常量派生 / **中间层必须透传**）。
- **负向验证两条全过**：去掉 cache 注入 → `PERF-TOPICS-01` 红；删掉 repoData 透传 → `TRANSPARENT-01` 红。
- 修正 2 个耦合实现细节的旧守卫（`C60-08` 精确字面量 `makePaperApi({repoRoot,store,dataCtx})` → 语义断言"含三个必需注入、允许新增可选"；`C60-11` 固定调用形态 → 允许缓存变体）。
- `npm run test:all` **63 文件 / 556 断言**全绿；`docs:check` 75 篇六检绿；`facts:check` 绿。

### 关联
`BL-PERF-05` · `BL-API-08` · 研究 [32-能力空转与截断透明化](docs/research/32-能力空转与截断透明化.md)

## [1.41.0] - 2026-12-14

**剩余两项债务收口：BL-DATA-02 研究判定 + BL-PROC-09 演练 + 生产脏数据清理**。

### 变更
- **BL-DATA-02 研究判定（推翻原方案）**：原设想「用题干指纹把 gk-tuxing 整图对齐到通用库以恢复选项图」经六轮只读探针实测**判定不成立**，阻塞点不是准确率阈值而是信息论层面不可行——①两库无可判定一一对应（`question_source` 关联字段是 `canonical_id` 而非 `qid`）；②**题干高度同质**：300 抽样仅 109 个互异骨架、前 3 个骨架覆盖 43%，互信息 I(s;c)≈0，随机配对期望正确率 ≈0.11%；③gk-tuxing 提供的是整图，不是通用库缺失的那部分裁切。同时纠正失真数字：图推题实测 **1895 道**（非 2728），其中选项纯字母 1573 / ①②③组合 254 / 纯文字 56 / 已带图 12。
- **方案 A 落地（分类降级，消误报）**：选项图降级提示改按**题干语义**判定——文字类题干（选项本就是文字 ABCD）不再提示，图形类题干（四个选项/六个图形/问号处/规律性/下图为/展开图/多面体/视图）保留提示且措辞改为「本题选项为图形，题库数据源未收录选项图」。真实数据实测：**消除 357 道误报（22.7%）**，保留 1216 道真缺图提示。
- **生产脏数据清理（可回滚）**：`default-7505d64a.json` 的 `byModule` 脏键 `x` 归入「未分类」（计数守恒 115=115 已校验）；29 个测试残留命名空间文件移入 `progress-test-residue-*` 备份目录（非删除）；清理前已对真实进度文件做时间戳备份。
- **BL-PROC-09 hotfix 桌面演练**：推演假设 P0 场景，确立三条顺序不变式——**切出源必须 main / main 合并必须早于 develop / 回灌必须在 tag 之后**；发现 `release.yml` 的「tag 与 package 版本一致」门禁可复用为 hotfix 强制点；诚实标注真实 PR 合并、真 tag 触发、npm 回滚仍待首次实战验证。**演练首个产出是规范缺陷**：`CONTRIBUTING.md` §一 `hotfix/*` 重复列两行且内容矛盾 → 已删重复行。

### 守卫与验证
- 新增 `C37-01`（选项图提示分类）：源码级判据 + **行为断言**（图形类题干命中、文字类题干不命中）+ 反例断言（旧条件不得回归）。守卫首次运行即抓到判据遗漏——「把下面六个图形分为两类」这类题（实测占骨架频次第 2）未被覆盖，补全后通过。
- 负向验证：把提示条件回退为 `lettersOnly && (stemHasImg || isTuxingType)` → `C37-01` 变红（「提示条件未纳入题干语义」）。
- `npm run test:all` **63 文件 / 552 断言**全绿 + Loader 18/18；`docs:check` 与 `facts:check` 绿。

### 关联
`BL-DATA-02` · `BL-PROC-09` · 研究 [31-图形推理选项图可恢复性判定](docs/research/31-图形推理选项图可恢复性判定.md) · 演练记录 [2026-12-14-hotfix-drill](docs/agents/reviews/2026-12-14-hotfix-drill.md)

## [1.40.0] - 2026-12-14

**虚假承诺治理 + 可访问性对比度修复 + 发布自动化落地**（前置授权后首轮）。

### 变更
- **虚假承诺治理（4 处）**：`repos-view` / `huasheng13-view`（×2）/ `graph-view` 的错误态与空态文案都写着「服务可用时自动恢复」，但代码里**没有任何轮询或重试机制**——服务重启、端口切换、数据层按需入库期间页面永远停在错误态，用户只能切走再切回或刷新整个 GUI。四处此前全部通过既有 smoke/render 测试（测试测的是「能不能渲染」，不是「承诺是否兑现」）。新增 `hooks/useAutoRetry` 统一实现：指数退避（3→6→12→24→30s 封顶，**不做随机抖动**——单用户本地 host 不存在惊群，抖动只会让倒计时不可预测）+ 成功即停表 + 可见重试计数与倒计时 + 手动「立即重试」。
- **错误分类，不做无意义空转**：`huasheng13-view` 区分「通道缺失（`api` 不是函数，重试必然复现）」与「请求失败（重试可能成功）」——前者给去路、后者才承诺自动恢复。诚实降级的核心：不知道能不能恢复时，就不要说会恢复。
- **可访问性对比度（WCAG AA）**：亮色下 `--text-faint` 原为 `#94a3b8`，对白底对比度仅 **2.56:1**（AA 正文需 4.5:1），而它被大量用于说明文字/计数副标题/时间戳。重排四级文本色，亮/暗两套**每级均 ≥4.5:1** 且层级单调：亮 `#0f172a 17.85 / #475569 7.58 / #596a80 5.53 / #64748b 4.76`，暗 `#e2e8f0 12.74 / #cbd5e1 10.58 / #94a3b8 6.12 / #7d8fa6 4.75`；同时移除 3 处直接使用不合格 `C_MUTED(#94a3b8)` 作文字色的写法。
- **发布自动化（BL-REL-01 · 用户授权后落地）**：新增 `.github/workflows/release.yml`——tag `v*.*.*` 触发、`contents: write` 最小权限、两个 action 固定 commit SHA、concurrency 防双发布、timeout 5min、从 `CHANGELOG` 对应段落抽取生成 Release notes、tag 与 package+manifest 版本一致性门禁。**npm 发布明确不进入 workflow**（凭据只走本地 `vault_run`，安全边界）。
- **BL-PROC-15 验收关闭**：生产库实测 `freshness.ready=true / schema=9 / cf 污染 0 / 图推 1895=1895 / 6 域全就绪 / 87,434 题质量 8 项全 ok`——库已是新版，重建非必要（原条目假设「仍是旧版」已失效）。

### 守卫与验证
- 新增 `C36-01`（render 行为守卫：模拟端点首次失败后成功，断言失败态有重试入口 + 重试**真的发出请求** + 恢复后收敛 + 无 `role=alert`）。
- 新增 `REL-01`（workflow：tag 触发/最小权限/action SHA 固定/concurrency/timeout/禁 `npm publish` 与凭据字面量）。
- 新增 `A11Y-CONTRAST-01`（从源码解析四级文本色，按 WCAG 2.1 相对亮度实测对比度，亮暗均需 ≥4.5:1 且层级单调）。
- **同步修正 3 个既有守卫**：`C24-01`/`HOOK-02` 原硬编码 hook 名单（新增 hook 即变红）→ 改为「export 行派生名单 + 逐个必须先 import」的形态判据；`HOOK-04` 判断「是不是某个字面量」→ 升级为「亮色不得回落 `#94a3b8`」并交由 `A11Y-CONTRAST-01` 做对比度实测。另修一处守卫寻址缺陷：`find(l => l.includes('--text-faint'))` 会先命中**注释行**，必须锚定定义行 `--text-faint:\${`。
- **负向验证四条全过**：重试按钮 `onClick` 置空 → `C36-01` 红；`permissions: write-all` → `REL-01` 红；workflow 塞入 `npm publish` → `REL-01` 红；`--text-faint` 回落 `#94a3b8` → `A11Y-CONTRAST-01` 红（报错精确到 `2.56 < 4.5`）。

### 关联
`BL-PROC-15` · `BL-REL-01` · `BL-A11Y-01` · `BL-UI-12` · 研究文档 [30-虚假承诺治理](docs/research/30-虚假承诺治理.md)

## [1.39.0] - 2026-12-14

**宿主兼容上界策略 + 三项口径治理**（技术债清理与研究闭环迭代 cycle-35）。

### 变更
- **兼容范围改为只设下界（解除宿主版本上界）**：`engines.dsh` 与 `peerDependencies` 从 `>=0.2.0-rc.2 <0.2.1-0 || ... || >=0.3.0-rc.0 <0.4.0-0` 改为 `>=0.2.0-rc.2 || >=0.2.1-rc.0 || >=0.2.2-rc.0 || >=0.3.0-rc.0`。判据来自对宿主产物的源码级取证：`@deepseek-ai/dsh-app-boot` 的 `unmetRequirements()` 在 `engines.dsh` 存在时**只**用它判定，并以 `semver.satisfies(..., {includePrerelease:true})` 求值。旧上界 `<0.4.0-0` 在 `includePrerelease` 语义下排除整个 0.4 系列（含 rc），即把「未验证」硬编码成「不兼容」——宿主一升级插件即拒装。**同口径参考成熟插件** `dsh-context@0.94.1`（纯下界分段式）。
- **`/api/status` 判据修正**：`db` 不再探测 v9 前就退役的 `<数据根>/GongkaoNaoku/kaogong.db`（生产实测池 87,434 题就绪时它仍恒 `false`），改为 `poolDbReady()` 指向真实运行期连接，并补 `dbKind:'kaogong-pool'` + `dbPath`；遗留探测降级为只读字段 `legacyNaokuDb`（剥夺判据地位，保留可追溯事实）。
- **真题卷列表截断口径**：`/api/papers` 原 `LIMIT 2000` 且 `total = 返回条数`（卷数跨 2000 时 total 与真实总数脱钩且无任何截断信号）。改为三件套 `{total: COUNT(*) 派生, returned, truncated, limit}`；UI 仅在 `truncated` 时渲染「仅显示前 N 套（共 M 套）」，数字全取服务端字段。
- **能力健康度度量口径**：去掉「未消费率」的 0.30 权重（它是「本进程还没访问过」的时间/行为函数，冷启恒得 ≈71 分、对正常插件持续告警）。新公式 `H=100×(.40(1−孤儿)+.30(1−漂移)+.30(1−错误))`；未消费降级为独立「信息项（不计分）」行，如实显示百分比。

### 守卫与验证
- 新增 `COMPAT-01`（禁硬上界 / 每段须带 rc / engines 与 peer 逐字同源）+ `COMPAT-02`（真实 semver 求值：`0.2.1-rc.5`/`0.3.0-rc.1`/`0.4.0-rc.1` 必须为真，`0.2.0-rc.1` 必须为假）。
- 新增 `R29`（status.db 判据同源）、`R30`（截断三件套不变式）、`RENDER-P-33a/33b`（截断提示按 truncated 开关）、`RENDER-O-12b/12c`（健康度口径 + **数值断言**）。
- **负向验证三条全过**：加回 `<0.4.0-0` → COMPAT-01 红；`truncated` 置 false → P-33a 红；回退健康度公式 → O-12c 红。
- **守卫自身缺陷被修复**：首版 `RENDER-O-12b` 只断言文案，回退公式后仍全绿（假守卫）→ 补 `RENDER-O-12c` 数值断言（96.2 必须出现 / 82.5 不得出现）后才具备检测能力。
- **守卫实测抓到真 bug**：`R30` 首次运行即发现 COUNT 漏传 `...args` → 带筛选时 `total=0` 而 `returned=739`，不变式被破坏（`catch` 回退默认值 0 不在允许集内）。
- `npm run test:all` **63 文件 / 546 断言**全绿 + Loader 18/18；`docs:check`（70 篇 C1–C6）与 `facts:check` 绿。

### 关联
`BL-API-05` · `BL-API-06` · `BL-API-07` · `BL-UI-11` · 研究文档 [29-兼容性判定源与度量口径治理](docs/research/29-兼容性判定源与度量口径治理.md)

## [1.38.0] - 2026-11-30

**前端规范硬伤修复 + 组件树统一收敛**（基于研究文档 28 的分阶段落地闭环）。

### 变更
- **P0 规范硬伤修复**：`sidebarRight` service 句柄收窄为 `onOpenBrowser(url)` 回调（DSH `client-components` 规范：组件不持有 service）；统一 `:focus-visible` 键盘焦点环与 `prefers-reduced-motion` 减弱动效；移除两处 `outline:'none'`；`OptionRow` 从可点 `div` 改语义 `<button type="button" aria-pressed>`（键盘用户可作答）；16 视图 Props 统一 `api: ViewApi` 签名（恢复 R12 编译期防线；按用户裁决不引入泛型信封）。
- **组件树统一收敛**：新增 `src/client/components/{primitives,composites}/` 分层目录（7+2 个文件），基建/复合组件从 `ui-kit.tsx`（356→90 行）物理迁出；`ui-kit.tsx` 改为 import-then-export 门面（视图 import 路径零改动）；新增 `component-registry.ts` 惰性登记 47 个导出组件（key→module/exportName 纯数据，零 import 无环）；`views/` 与 `question/` 域组件保留原地（业务内聚）。`KaogongErrorBoundary` 因 `class extends React.Component` 的 TDZ 约束留守 ui-kit（见组件树设计 §3.6）。


- **P1 长函数拆分（小步）**：`NativeObsView` 的玻璃卡片/慢端点纯展示块外提到 `views/obs-parts.tsx`（主函数 481→474 行，如实记录；大块外提留 BL-UI-04）。
- **跨源检索打磨集成（BL-API-04，原 feat/pool-search-polish-v138 分支 4 提交 cherry-pick 后 squash 回 develop）**：图片搜题关联放开单组截断 + canonicalId 聚合出处 + 相关度排序；模型选择本地记忆（开关默认关）；分层抽题就地练习（抽到即作答/判分/看解析）并与抽题卡融合（同一批题只呈现一次）。新增 `tests/render/model-memory.test.mjs` / `pool-practice.test.mjs` 真实 UI 旅程。
### 守卫与验证
- 新增 `P0-G1..G5` + `TREE-01..04` 静态守卫（守卫前置，先红后绿）；render 选项行锚点兼容语义 button。
- `npm run build` combo 形态 OK；`npm run test:all` **60 文件 / 482 断言**全绿；沙箱 GUI 实证三项（焦点环 / 减弱动效 / 深色模式）见 `docs/agents/reviews/p0-gui-verification.md`。
- 回滚锚点：`384f6a9`（P0 squash）、`4773f7c`（组件树 squash），前一稳定版 `e179bd7`（v1.37.0）。

### 关联
`BL-UI-01` · `BL-UI-02` · `BL-PROC-12` · 用户 2026-11-29/30 前端现代化与组件树收敛需求

## [1.37.0] - 2026-11-28

**图片搜题入口整合 + 统一检索结果完整渲染**（用户反馈的三缺陷修复）。

### 变更
- **图片搜题并入「统一题库 → 跨源统一检索」**：删除独立 `imgsearch` 视图与路由，检索区新增「🖼 图片搜题」展开子区——与文本检索共用下方结果渲染。端点 consumers 从 `ui:imgsearch` 改为 `ui:pool`（视图 17→16）。
- **新增一等控件**：「是否使用模型」开关（默认关，离线优先）+ provider/model 切换入口（从 `ctx.llm` 清单派生）；未启用/未选模型时明确提示，不假装有 AI。
- **修复统一检索结果渲染不全**：`PoolDetail` 补齐七段——来源/题型/题号 → 材料 → 题干(RichText 支持题图) → 选项(RichText 支持选项图) → 答案 → 解析(3000 字) → 五维/出处/关系；选项对象/JSON 字符串/数组三种形状防御式归一。
- **修复无「加入错题本」**：`PoolAddWrongBtn` 走 `/api/history/entries` 真实补录契约（`result:'wrong'`），兼容 accepted 数字/数组两种口径，幂等冲突视为已加入。
- **命中形状对齐**：`/api/img-search/match` 命中补 `canonicalId`，前端映射后直接复用 `PoolSearchRow` + `PoolDetail` 完整详情，杜绝两套渲染漂移。

### 守卫与验证
- 新增 `SEARCHINT-01..05`（smoke）+ `ISINT-01..04`（render 真实 UI 旅程：入口/开关/七段渲染/加入错题本）+ render harness mock 对齐七段字段；负向验证（破坏答案渲染后 SEARCHINT-03 准确变红）通过。
- `npm run build` + `npm run test:all` 全绿（**60 文件 / 473 断言** + Loader 18/18）；`docs:check` / `facts:check` 绿。

### 关联
`BL-API-04` · 用户 2026-11-28 反馈 · 回滚锚点 v1.36.0

## [1.36.0] - 2026-11-28

**图片搜题（issue #4 阶段 4）** —— 从「手打关键词搜」升级为「上传题目图片 → 模型读图 → 匹配原题」。

### 新增（功能四件套）
- **上传图片 → 结构化抽取**：`POST /api/img-search/analyze` 把 base64 图片经 `ctx.attachments.admitPromptContent()` 持久化为不可变引用，构造 ImageBlock 交 `ctx.llm.stream()` 做结构化抽取（题干 / 图表数据 / 图形规律特征 / 模块 / 题型），JSON-only 提示词 + 容错解析（教训㉜ 只裁尾不臆造）。
- **统一检索匹配原题**：`POST /api/img-search/match` 把抽取结果拼成检索词（资料分析优先图表数据、图推优先规律特征），复用 `/api/search/unified` 的 `searchMany` 跨源 round-robin，零算法复制。
- **模型自选 UI**：`GET/POST /api/img-search/models` 从 `ctx.llm.listProviders()/listModels()` 派生 provider/model 下拉，走宿主路由零自建凭据；`imgsearch` 视图（专题枢纽入口，viaHub）提供上传/预览/识别/命中列表/加入错题本全流程，四态诚实降级（无模型/识别失败/无匹配/题库未装）。
- **加入错题本非假按钮**：命中题经 `/api/history/search` 定位完整题对象（含 contentSig）→ `POST /api/history/entries` 按补录形状入库；定位不到给「查看原题」出口，绝不造半题。
- **前置门（PR #15）**：`inject` 扩 `['tools','llm']`，R11b 三重验证（boot 图 dump + Loader 18/18 + 独立沙箱实测）。

### 架构（低耦合高内聚）
- 新增 `src/host/ai-bridge.ts`（唯一触碰宿主 AI 服务处，duck typing 零宿主包 import）+ `src/server/imageSearchApi.ts`（独立域，AI 能力经 options 注入，依赖反转）——server 层不 import 任何宿主包，保持零 npm 运行时依赖。
- provider/model 白名单校验（兑现安全契约）；finish 错误兼容 `reason` 权威形状 + 旧 `kind` 形态（不吞错）；不回显 OCR 原文防泄露。

### 守卫与验证
- 新增 `IMGSEARCH-01..05`（smoke）+ `IMGAPI-01..07`（单测）+ `BRIDGE-01..05`（单测）；combo 26 模块 assert-combo OK。
- `npm run build` + `npm run test:all` 全绿（**57 文件 / 459 断言** + Loader 18/18）；`docs:check` / `facts:check` 绿。
- **验证边界（诚实登记）**：链路端到端已测（沙箱 models 返回真实 provider `deepseek-official`/`deepseek-account`、analyze 走 attachments 真实校验），但**真实模型图片识别准确率未测**（沙箱无用户模型凭据）——需用户用真实截图验收。

### 关联
`BL-API-03` / `BL-PROC-11` · Closes #4

## [1.35.0] - 2026-11-27

**架构漂移治理（低耦合高内聚）** —— 消灭「声明 vs 运行态」不一致的三类漂移面，并修复 develop 血缘断裂。

### 重构（单一事实源）
- **图片 MIME 白名单收敛**：新增 `src/shared/media.ts`（`IMAGE_MIME` / `imageMime`，冻结常量 + 幂等归一），
  四处逐字重复的本地表（`server/http.ts` `KG_IMG_MIME`、`server/paperApi.ts`、`server/naokuApi.ts`、
  `adapters/tuxing.ts` 的 `MIME`）全部删除改为 import。杜绝「同一张图这个端点 200、那个端点 415」的分裂。
  行为等价：六键映射逐字一致、`toLowerCase` 幂等、403/404/415/500 判据与 Content-Type 值均未变。
- **能力对账 consumer 词表**：`manifest.ts` `/api/repos/jobs` 的 consumer `ui:obs` → `ui:observability`
  （全仓真实视图 id），消除对账恒判「消费方不存在」的假漂移（v1.8 遥测事故同族）。

### 修复（流程与文档）
- **develop 血缘回灌**：develop 曾落后 origin/main 4 个提交（v1.34.4 发布 bump 未回灌），违反
  `BRANCHING-STRATEGY §6.3`「发布后必须回灌」→ 下次 release PR 会再断裂。回灌冲突取 develop 功能超集，
  保留 tag 推送识别与 SEC-DIST-01 守卫。
- **文档历史快照标注**：`ARCH-CONVERGENCE-BASELINE.md` 的 cycle-49「现状」段与同文件 ✅ 完成记录自相矛盾，
  `ROADMAP.md` 表头仍写 v1.30.0 当前状态，README 自检示例写死 `1.34.0` → 均标注「历史快照 + 当前事实源指针」，
  版本号不再写死。

### 守卫与验证
- 新增 smoke `C70-CONS-01`（禁 `ui:obs` 复辟）/ `C70-MIME-01`（MIME 单一事实源，四端点必走 imageMime）；
  两者均做负向验证（注入违规 → 准确变红 → 恢复绿）。
- `typecheck` / `build`（25 模块 combo）/ `test:all`（55 文件 / 447 断言 + Loader 17/17）全绿。
- 四员评审 PASS（无 blocker/major），报告见 `docs/agents/reviews/2026-11-27-架构漂移治理.md`。

### 关联
- `BL-DOC-05` / `BL-API-02` / `BL-PROC-10`；issue #4（仅进度同步，未改 inject）/ issue #5（事实更正，待关闭）。

## [1.34.4] - 2026-11-27

**深度题库视图退役收尾 + 市场评审指出的安全缺陷修复。**

### 安全（市场评审反馈 · 真实缺陷）

上游 awesome-dsh-plugin 条目维护者追加评语：

> Its HTTP routes have no DSH access check, so a web page open in your browser could call them.

核实属实：独立端口（宿主 `webServer` 缺席时的兜底通道）无条件使用
`Access-Control-Allow-Origin: *` —— 配合「只绑 127.0.0.1」，看似仅本机可访问，
实际**用户浏览器里打开的任意网页**都能 `fetch('http://127.0.0.1:8400/api/…')`
读到本地题库数据、甚至 `POST /api/check` 写学习进度。

修法：

- **CORS 改为回环来源白名单**（`127.0.0.1` / `localhost` / `[::1]`），
  回显具体 Origin 而非 `*`（`*` 会让任何站点都能读响应）。
- **变更类请求（非 GET/HEAD/OPTIONS）来源非法直接 403** ——
  CORS 只防「读响应」，防不住「写副作用」，必须服务端拒绝。
- 宿主同源通道（主通道）不受影响：它本就继承宿主认证、无 CORS。

实测：跨站 GET 无 `Access-Control-Allow-Origin` 头（浏览器读不到）；跨站 POST 403；
同源读写正常。守卫 `SEC-CORS-01` 固化。

### 修复（深度题库视图退役后的残留）

- **细分题型落点改回刷题页**（用户报「点击没有跳转到对应细分题型的刷题页面」）：
  上一版落点误设为 `pool`（统一题库的检索/查看页）——用户点「片段阅读」被丢进数据浏览器。
  现落点 = `practice` + `category`，挂载即开一张该题型的卷；
  并补 `CAT_MODULE` 映射回填 module（否则会停在「选择练习模块」页）。
- **细分题型出题准确性**（用户报「细分题型有问题」）：
  ① 曾用 `pool/search?q=题型名` 全文检索 → 实测「定义判断」5 条仅 1 条真属该题型；
  ② 改按 `category` 等值后又漏 `qtype`（5.9 万题 `category` 为空）→ 题量腰斩；
  ③ 带图补足未 honour 题型过滤 → 插队杂题。
  现按 **`category` ∪ `qtype`** 精确过滤，带图补足谓词同步，实测 10/10 准确、
  题量回到真实值（逻辑判断 2478→5220、片段阅读 3319→6396）。
- **删除死代码** `src/server/topicTree.ts`（v9 迁池后零引用）。
- **manifest**：补登记 `pool` 视图（一级导航有它但声明缺失 → 能力对账假漂移）；
  清理 15 处指向已删视图的 `ui:deepbank` 消费者声明与 `deepbank` 视图登记。
- **README 文案校准**：5 处仍把深度题库当独立功能 → 改为「五维标注刷题（已并入统一题库）」。

### 变更（答题卷）

- **SRS 与随机抽题统一为「每次固定 10 题一张卷」**（用户要求）：
  进度显示 `第 x/N 题`；答完最后一题 → 「✅ 本卷已答完 · 再来一张」+ 完成横幅
  （`🎉 本卷（10 题）已完成：答对 7/10 题`）。不再答完一题自动续抽
  ——否则用户永远不知道这一轮有多少题、何时结束。

### 测试

- **55 文件 / 443 断言全绿**；`facts:check` + `docs:check` 绿。
- 新增守卫：`SEC-CORS-01`（禁通配 CORS + 写请求拦截）、
  `TC-01..03`（细分题型渲染与跳转刷题页）、`v1.34.4`（题型出题准确性）、
  `v1.34.4b`（落点静态守卫 —— render 用 mock 测不到服务端落点变化）。

## [1.34.3] - 2026-11-26

**深度题库收敛进统一池（端点 82 → 79）** —— 消除「同一能力两套端点」的漂移面。

### 背景（为什么退役）

深度题库视图原消费 `/api/naoku/*` 六个端点。v9 统一数据层改造后，这些端点的
**数据层已经完全是统一池**（`poolNaoku` 读层，源码级「只有一条读路径，绝不直读 `.naoku.db`」），
于是形成双端点冗余：能力对账要维护两份声明、消费方无从判断该走哪一套、
白盒面板出现两套同源指标的假漂移风险。

### 新增（3 个池端点 · 补齐池原本缺失的语义）

- **`GET /api/pool/kadians`**：考点清单 / 关键词检索
  （`?q=` 按词检索 → `{kadian,category,module,count}`；无 q → 分类清单，`k` 与 `kadian` 双写兼容旧形状）
- **`GET /api/pool/by-kadian`**：按考点反查题目（`?kadian=&count=`，支持模糊匹配）
- **`GET /api/pool/papers-by-kadian`**：考点→试卷反查（`?category=&limit=`）
- **`GET /api/pool/questions` 新增 `?has=` 过滤**：`mother|pitfalls|reasoning|fastest|analysis|kadian`
  逗号分隔表示「任一非空」（`LENGTH(col)>0`），列名走白名单防注入。
  替代原「取 20 题再客户端过滤」的浪费路径。

### 退役（6 个 `/api/naoku/*` 端点）

`status` / `questions` / `kadian` / `practice` / `papers` / `categories` 全部移除——
抽题与状态原语本就由 `/api/pool/questions`、`/api/pool/status` 覆盖，不重复造。

**保留 `/api/naoku-img`**：图片是**媒体引用**（L3 不做 BLOB 的既定决策，按 `rel_path` 取流），
不属于「题目事实直读」，与 I-DB-1（题目事实只走池）不冲突。

### 修复（顺带）

- **`poolRowToNaoku` 缺题号与材料字段**：原映射无 `no`/`number`/`groupMaterial`——
  深度题库/按考点刷题的题因此题号显示 `?`、材料整段丢失（与 cycle-62 七段修复同源）。
  补 `no`/`number`（取卷内 `seq`）、`groupMaterial`/`groupMaterialNo`。
- **`searchRegistry` 的 kadian provider** 端点改指 `/api/pool/kadians`
  （provider id 保留 `kadian`——对外检索源标识，改 id 会破坏既有消费与对账）。

### 消费面改动（客户端 8 处）

`study-view`（5 处）与 `papers-view`（3 处）全部改走池端点；UI 零功能变化
（`k`/`kadian` 双写 + `has` 过滤使改动对渲染层透明）。

### 守卫同步（7 处）

端点计数（82→79）、`C60-FRESH-03` 重写为「收敛后形态」（断言 handler 已删、
3 个下沉端点存在、图片服务保留）、`C60-02`/`C60-RT-01`/`SEARCH-04` 端点清单对齐、
`R-N-01` 改池端点口径、render harness mock（naoku mock 平移为 `pool?source=naoku` + `by-kadian`）。

### 测试

- **54 文件 / 435 断言全绿**；`facts:check` + `docs:check` 绿。

## [1.34.2] - 2026-11-26

**题目七段渲染字段错配根治（用户报「来源/题型/题号/材料/题干/选项/答案/解析 组件化显示有问题」）**

### 修复（三处字段名错配 · 同时静默生效）

服务端 `/api/questions`、`/api/pool/questions` 出站用的是**池原生字段名**，
而渲染层读的是另一套名字 —— 三处读错同时生效，每一处都让整段内容消失：

- **题号恒 `?`**：`QwNumberBadge`/`QwQuestionCard` 读 `q.no`，服务端出站发 `number`
  （且硬编码为 0）。修法 = 服务端出站 `no` 与 `number` **同取卷内序号**（`seq`，
  76,240 题有值）；**专题/模考/整卷一律用答题卡位置号 `current + 1`**（用户确认口径：
  以答题卡显示列表为准，避免与答题卡格子序号自相矛盾）；组件侧 0/空不臆造编号。
- **答案永不显示**：`QwAnswerDims` 读 `q.answer`，服务端发 `correctAnswer`。
  修法 = `correctAnswer` 优先 + `answer` 回落（兼容真题卷/旧快照），
  且 `hasPlain` 与答案行**同源判据**（`answerText` 收敛），避免「答案在但守卫说没有」。
- **材料永不显示**：`QwQuestionCard` 读 `q.material`，服务端发 `groupMaterial`。
  修法 = `groupMaterial` 优先 + `material` 回落。

### 修复（真题卷单卷七段）

- `QwPaperMode` 题目卡**只透传 `answer`** → 卷内答题（专题/模考同源路径）答案行不显示。
  修法 = `answer` 与 `correctAnswer` 双写透传。
- 真题卷单卷页原只给 `QwQuestionCard` 传 4 个字段（no/score/stem/requirement）
  → 选项/答案/解析/材料全不渲染；修法 = 传七段全集。
- 「你的作答」申论文本域原先**对行测选择题也显示**（误导用户「这题要写作文」）→
  新增 `hasEssayForm` 判据（有作答要求 或 无 A–D 选项才是主观题）。

### 修复（服务端字段完整性）

- `poolQuestionDetail`：SELECT 补 `seq`；`dims` 补 `analysis` 槽位（五维「解析」卡片
  与其它五维样式同构，不再走裸回落分支）。
- `sampleQuestions` 的 `SELECT_COLS` 补 `seq` 与 `material_ref`（题号/材料副标题的前置物）。
- 三条出站投影路径（toLegacyShape / 带图补足 / poolQuestionDetail 映射）全部发 `no + number`。

### 新增守卫（均经变异测试验证「回退修复必红」）

- `tests/smoke/question-render-fields.test.mjs`（8 断言）：服务端出站字段完整性、
  禁硬编码 `number: 0`、`SELECT_COLS` 必取 seq、`QwQuestion` 类型覆盖七段全字段、
  组件禁读未声明字段、答案/材料双写法兜底。**`QwQuestion` 类型补齐**是本次根治关键——
  类型没声明的字段，`strict` 编译期发现不了「读不存在的字段」。
- `tests/render/qw-seven-segments.test.mjs`（7 断言）：专题练习七段逐段断言（含防偷看图语义）。
- `tests/render/paper-single-question.test.mjs`（3 断言）：真题卷选卷 → 翻第 2 题 →
  编号/题型/题干/选项/答案/解析齐全。
- render harness 的 `/api/questions` 与 `/api/pool/questions` mock **升级为服务端出站同形**
  （七段全集）——原 mock 字段名恰好与组件读的一致，导致这类缺陷测试全绿。

### 测试

- **54 文件 / 435 断言全绿**（新增 3 守卫文件 / 18 断言）。

## [1.34.1] - 2026-11-26

**CI 长期红根治 + 2 个生产缺陷修复（BL-TEST-05）**：CI 自 2026-11-21 起持续红（25 个文件 /
54 个断言），根因是**测试断言的是环境而非被测行为**——CI runner 上没有题库数据。

### 修复（生产代码 · 影响运行时）

- **naoku 源可用判定自锁**：统一池摄入需要上游投影库 `.naoku.db`，但该库**只由
  `ensureNaokuDb` 合并分片产生**，而合并在 **ingest 阶段**才触发——`available` 探针只认
  投影库 → 「从未访问过深度题库端点」的用户/CI 在探测阶段就判定源不可用 → 压根走不到
  ingest → 永远合不出来（池少 27,506 题五维标注 + kadian 边）。
  修法 = 可用判定改为「投影库 **或** 上游分片任一存在」+ 摄入阶段自动合并
  （`ensureNaokuDb` 对外可见）。**实测**：池五维 0 → 27,497，kadian 边恢复。
- **数据根绝对路径判定跨平台错误**：`/api/repos/config` 的 root 校验原用
  `resolve(raw).startsWith('/')` 兜底——在 **Linux 上 `resolve('relative/path')` 返回
  cwd 下的绝对路径且以 `/` 开头** → 相对路径被误判为合法 → 配置落盘后数据根指向意外位置。
  修法 = 改用 `path.isAbsolute`（跨平台正确）。**守卫**：SMOKE-RM-05（CI 实测红）。

### 修复（测试基建 · 不改运行时行为）

- **render harness 硬编码开发机路径**：React 依赖原写死 `../_kgtest/node_modules` →
  CI runner 上不存在 → 7 个 render 旅程文件整体失败。修法 = React / react-test-renderer 进
  **devDependencies**（**不进运行时依赖面**，`dependencies` 仍为空），harness 改
  「本仓 node_modules 优先 · 开发机路径回退」。
- **rebuild-safety 测试离线自足**：原依赖开发机上级目录的真实题库仓 → CI 上基线库为空 →
  断言红。修法 = 测试自建 fixture 源（恒可用 + 自己写入题/边）注入 SOURCE_REGISTRY，
  走**生产的 `rebuildPool` 全路径**（含故障闸 + `rolledBack` 标记）——完全离线自足，
  且本地覆盖一字不减。
- **npm pack JSON 解析**：`npm pack --dry-run --json` 的输出前缀随 npm 版本变化
  （Node 22 + npm 10 与本机不同），原 `indexOf('[')` 截断会截到警告行里的方括号 →
  JSON.parse 失败 → 打包卫生断言假红。修法 = 定位**顶层数组起点**（`[` 后紧跟 `{`）。
- **占位图 403 判读**：服务端对绝对路径 / 越级引用返回 403 是**安全模型正确生效**，
  但测试随机抽题 → CI 与本机抽样不同 → 偶发假红。修法 = 区分 403（安全拒绝，降级）/
  404（实体缺失，降级）/ 200（实质断言）。

### CI（从「长期红」到「首次全绿」）

- **CI 装全量题库 + 一次性建池**：`scripts/ci/question-banks.txt`（题库清单单一事实源）
  + `scripts/ci/build-pool.mjs`（建池，须在 Build 之后跑——`dist/` 由 build 产出且不入库）。
  **测试代码零改动**（对比方案「给 12 个测试文件加环境降级守卫」被弃用：漏一处 CI 就红，
  且本地覆盖被悄悄削弱）。
- **并发克隆 + 稳定 cache key**：9 个题库仓并发克隆（串行数分钟 → 约 1 分钟）；
  cache key 用**题库清单文件哈希**（改 workflow 不会让 1.9GB 缓存失效）。
- **CI 实跑全绿**：建池 68.2s（题 87,768 · 关系 583,993 · 出处 230,871 · 五维 27,497 ·
  带图 5,960），**51 文件 / 417 断言全过**（此前 25 文件 / 54 断言红）。

### 新增

- `tests/smoke/market-entry.test.mjs`（6 断言）：市场条目规范守卫（字段集合 / 禁 `npm:` 键 /
  `description.en` 单行句号结尾 / icon GitHub 位图 / category 词表 / **描述数字与 manifest
  事实源一致**）——此前 `MARKETPLACE-ENTRY.md` 声称有守卫但实际没有（文档漂移）。
- `scripts/ci/question-banks.txt`（题库清单单一事实源）、`scripts/ci/build-pool.mjs`（CI 建池）。
  两者**均不进 npm 包**（`package.json files` 只白名单 3 个 scripts 文件）。

## [1.34.0] - 2026-11-26

**重建不阻塞宿主 + 真增量 + 原子回滚（cycle-61 v9-b）**：修复用户报告的
「重建时 dsh 宿主功能失效、能力崩溃」，并把「全量/增量重建」做成生产级：
worker 线程执行、整库单事务原子切换、逐源指纹真增量、进度可观测。

### 修复（核心，全部有压测实证）
- **重建冻结宿主 → worker 线程执行**：旧实现把「清库 + 1683 卷 + 27574 题 + 57 万边」
  放在宿主进程的 async 函数里跑，但内部全是**同步** `readFileSync`/`DatabaseSync` ——
  `await` 只让出微任务、让不出已进入的同步调用栈，于是整个 DSH 宿主（所有插件/会话/UI）
  被独占数分钟。改为 worker 线程（`poolRebuildWorker.ts`）+ 主线程只做作业状态机。
  **压测实证**：全量重建 145~155s 期间 1200~1300 次宿主探针**零失败**，
  主线程事件循环最大阻塞 **3ms**（旧实现为分钟级）。
- **半成品库 → 整库原子事务**：旧实现先 `DELETE` 并立即 COMMIT，再逐源各自 COMMIT，
  任一源失败就留下**残缺库**（实测故障注入后 question 从 11649 掉到 11295，gk-tuxing 354 题
  被静默删除且 `ok:true`）。改为「清空 + 全源 + FTS + 元信息」同一事务，失败整体回滚。
  **守卫 `REBUILD-01` 固化：源异常时 `ok:false` + 旧数据一条不少。**
- **源异常被静默吞掉 → 故障分类闸**：`ingestAll` 区分 `exception`（源实现抛错）与
  `unavailable`（未安装）。全量模式（已清表）遇 `exception` **整体回滚**；
  增量模式（未清表）跳过即安全。`failures[]` 随响应透出（「哪些源没进来、为什么」可回答）。
- **名为增量、实为全量 → 逐源指纹真增量**：新增 `SourceSpec.fingerprint` + `sourceFingerprints`，
  重建写入逐源指纹、增量按源比对跳过。实测：无变化时 9/11 源跳过（3.8s，旧实现每次全量
  重灌 ~15s+）；只改一个源时仅重灌该源。
- **重建后缓存/统计不更新 → 跨线程失效重放 + 分片预热**：worker 有独立模块实例，
  `invalidateStatsCache`/`emitDataChanged` 在 worker 里只清 worker 自己的缓存 →
  主线程仍显示重建前旧统计（实测 `q=0` 假象）。改为主线程在收到 done 后重放失效，
  并用**分片预热**代替「一次性清空后让 N 个请求各算一遍」。
- **重建期读被写锁阻塞 → 只读连接（WAL 快照）**：同一连接参与写锁等待，bm25+JOIN 的
  重查询实测被拖到 5086ms。重建期另开 `readOnly:true` 连接服务读请求，结束时关闭；
  首次失败自动回落主连接重试（不让瞬时错误变成 500）。
- **请求路径上的同步 I/O 全部移除**：
  · 用户态写入（错题 upsert / 进度镜像 / 学习流水 / 检索流水）→ **写队列**
    （`enqueueUserWrite`：入队即返回、`setImmediate` 分片执行、单飞、容量上限）；
  · 生命周期日志 → **内存环形 + 2s 节流刷盘**（旧实现每次请求 `appendFileSync` +
    读整文件 + 可能重写 → 重建期实测把 `/api/status` 卡到 2316ms，现 8ms）。
- **事件订阅者未按实体过滤 → 过度失效**：`methodology.idxSlot` 任何广播都清空
  25 篇方法论索引（秒级成本）→ 重建后首次检索现场重建索引。改为声明关心实体
  （仅 `knowledge` 变化才清）。
- **`/api/status` 缺 `version`**：与 `StatusResponse` 类型声明漂移（沙箱实测发现）。
- **测试 harness 会破坏用户数据根**：`ensurePoolReady` 只要 `ready=false` 就 POST
  **截断全量重建**（`maxFiles:30/maxPapers:30`），而测试与主 profile 共用 `~/.dsh/kaogong`
  → 实测跑了测试后生产库从 86534 掉到 84284、`gk-tuxing`=0、`kadian`=0。
  改为「**库里有题就绝不重建**」（ready 是「质量达基线」不是「数据在不在」）。

### 新增
- `adapters/poolRebuildWorker.ts`（worker 入口：进度上报 + 结构化失败收敛 + 动态 import）。
- `poolDb`：`withTxAsync`（异步事务）、**事务嵌套深度感知**（`withTx` 内层不再提交外层——
  旧实现的嵌套 COMMIT 让「整库原子」根本不可能成立）、`clearPoolTables`、
  `enqueueUserWrite`/`writeQueueDepth`、`withReadConnAsync`/`setRebuilding`、`busy_timeout`/`synchronous=NORMAL`。
- `poolSources`：`fingerprintOf`/`sourceFingerprints`/`IngestFailure`/`IngestProgress`。
- `/api/pool/rebuild/status` 透出 `progress{phase,source,index,total}`。
- 检索响应重建期带 `degraded:'busy'` + 可操作提示（诚实降级，非掩盖）。

### 测试
- **50 文件 / 411 断言 + Loader 17/17 全绿**。
- 新增 `tests/unit/rebuild-safety.test.mjs`（5 项：原子回滚/清库位置/真增量/事务嵌套/故障分类）
  + `C61-RB-01..04`（worker 执行/进度透出/只读连接/写队列与生命周期内存环形）。
- 重写 `SMOKE-KERNEL-10`（逐源指纹口径）。

### 沙箱与真机验证
- **沙箱重建压测**（独立 profile @3193，全量 145s）：1208 次宿主探针**零失败**，
  信标 8ms / 能力矩阵 13ms / 数据域 32ms / 缓存 4ms / 取题 618ms / 真题卷 47ms / 专题 733ms。
  逐阶段检索计时：**全程 2–13ms**（证明只读连接生效）。
- **沙箱用户旅程 27/27 通过**（取题/判分/错题本/回炉升箱/真题卷 1683/单卷详情/专题四类/
  申论/图推 354/方法论 25 篇/知识检索/方法参考/补录/统计/计划/排程/图谱/遥测/缓存/数据域/池健康/多版本）。
- **真机热更新**（`plugin_manager` 停用→启用，fiber 重挂载）：回归 **10/10 全通过**
  （信标 v1.34.0 / 数据域 6/6 / 缓存白盒 / 重建作业 / 取题 / 真题卷 1683 / 图推 354 / 统一检索 / 错题本 / 计划）。
- **真机增量重建**（79s）：1362 次探针**零失败**，统一检索最大 576ms，数据完好（87434 题）。

## [1.33.0] - 2026-11-26

**统一架构收敛（cycle-61 · 六层收口）**：把「数据 / 检索 / 缓存 / 取题 / 错题补录 / 前端」六层
写成同一组代数结构的不同投影，每条不变量都有机器守卫。设计与依据：`docs/research/26-统一架构数学模型v9.md`
+ `docs/research/27-数据层库表设计v9.md`。

### 破坏性变更（行为层）
- **运行期外源直读已物理删除**（不再是「门控回落」）：`.naoku.db` / 真题卷 md / 图推 data.js /
  三仓 md / 方法论语料目录**只在摄入期被读取**。域未就绪时由 `dataGate.ensureDomain` 按需摄入后重读，
  仍不可用则返回**结构化未就绪**（含可操作提示），不再回落到外源。
- **错题本权威方向反转**：库为权威读源，`progress` JSON 为兼容镜像（原为 JSON 权威 + 库影子）。
  响应新增 `tier`（db/json/none）标注来源。

### 新增
- **统一数据层（schema v9 / 26 表）**：管理域实体化 —— `practice_session`（刷题会话）/
  `import_batch` + `import_item`（补录台账）/ `ingest_job`（题库作业归档）/ `app_setting` /
  `migration`（迁移台账）/ `entity_attr`（零 DDL 扩展属性）/ `search_event`（检索流水）/
  `snapshot`（派生快照入表）/ `knowledge_fts`（方法论检索零外源直读）；`wrong_book` 补
  `canonical_id/kadian/dims/first_at/lapses/srs_due_at/last_result/origin_batch`（可 SQL 诊断）；
  `source` 补 `health/last_ingest_*/question_count`（状态机而非布尔）。
- **域注册表** `shared/domains.ts`：六域 × 摄入源 × 就绪谓词 × 归属视图 × 等待策略（sync/background）。
- **统一数据门** `server/dataGate.ts`：按域就绪判定 + single-flight 按需摄入 + 60s 冷却；
  重量级域（真题卷实测 149s / naoku 数十秒）走后台模式，前端轮询 `/api/data-domains`。
- **统一缓存层 v2**：快照（昂贵计算物化）+ 失效图（级联）+ 命中率/快照/策略白盒（`/api/cache`）；
  新增 `server/dataEvents.ts` 作为**写入路径的单一失效触发点**。
- **统一检索层 v2**：聚合检索（`providers=a,b,c`，round-robin 交替合并、保留各组原序、不跨源比分数）
  + 检索流水（provider 维度调用数/空命中率/耗时）+ provider 域归属白盒。
- **统一取题层**：`kernel.quotaPlan`（配额守恒 + 让渡）/ `weightedPickIndex`（加权无放回）/
  `moduleWeakness`（先验由调用方声明）；四层抽题配额与 SRS 模块选择全部收敛到内核。
- **统一错题与补录层** `server/reviewStore.ts`：库优先读 + JSON 降级、单条幂等 upsert、诊断分桶
  （按模块/考点）、撤销软删保审计痕迹。
- **前端视图注册表** `client/view-registry.ts`：视图元数据单一事实源（label/icon/group/order/domain/desc），
  导航由 `buildNavGroups()` 派生；白盒新增「数据域就绪矩阵」「统一缓存」两卡。
- 端点：`/api/data-domains`、`/api/cache`。

### 修复（本轮由不变量守卫抓出的真实缺陷）
- **新列索引写进建表脚本 → 整库降级**：`wrong_book` 的 v9 新列索引写在 `SCHEMA_SQL` 里，旧库
  `exec` 抛 `no such column` → `openPoolDb` 降级、所有域读不到数据（tsc/单测全绿也发现不了）。
- **pool provider 恒空**：registry 取 `ctx.pool` 而装配对象键名是 `poolApi` → 异常被 catch 静默收敛成
  空信封（直连 `/api/pool/search` 正常，`/api/search/unified?provider=pool` 恒 0）。
- **空结果被缓存**：数据未入库导致的空命中被缓存 30s → 用户装好题库后仍搜不到。
- **失效图漏两域**：`paperIndex` / `tuxing` 无人清 → 改数据后仍读旧值。
- **单查缺 `provider` 标注**：单查与聚合同形不成立，消费方需写两套渲染。
- **配额不守恒**：逐层手写 `Math.min`，`count=1` 可能返回 2 题。
- **单侧删除**：`/api/wrong/remove`、`/api/history/undo` 只改 JSON → 读路径库优先时「删了又回来」。
- **镜像列清单落后**：`mirrorProgressToDb` 整本替换洗掉 `origin_batch`/`historical` → 补录来源消失。
- **`/api/status` 缺 `version`**：与 `StatusResponse` 类型声明漂移（沙箱实测发现）。
- **`/api/methods` 主题清单漂移**：改由 `METHOD_MAP` 声明 + 库存在性判定（此前直接返回库里
  11 条 `kind='skill'` 节点，其中 `SOURCES.md` 不是主题）。

### 测试
- **49 文件 / 402 断言 + Loader 17/17 全绿**（重构前基线 46/355）。
- 新增：`taking-kernel`（10）、`review-store`（9）、`data-events`（5）、`cache` +4、
  检索运行时 +4、取题运行时 +3、错题补录运行时 +4、视图注册表 +5、渲染 +2、研究文档守卫 +1。
- 重写 9 条锚定「已删除回落分支」的旧断言；回归守卫统一「去注释后判定」，避免注释里的
  历史说明被误判为复辟证据。

### 沙箱验证（独立 profile，主 profile 全程未动）
- 独立 profile `sb-kg-v9`（junction link 到开发仓）+ 独立端口 3191，启动日志无插件错误。
- **用户旅程 27/27 通过**：取题/判分/错题本/回炉升箱/真题卷 1683/单卷详情/专题四类/申论列表/
  图推 354/方法论 25 篇/知识检索/方法参考/补录入账撤销/统计/计划/排程/图谱/遥测/缓存/数据域/池健康/解析多版本。
- 6/6 数据域就绪、82 端点、16 视图、能力对账 `consistent: true`；沙箱已清理，主 profile 8400 正常。

## [1.32.0] - 2026-11-21

### TS 严格化（测试体系与代码质量）
- **noUnusedLocals: true 开启**（档①）——69 死声明清零（未使用 import 36/interface 补注 9/局部变量 22 逐条核对）
- **strictNullChecks: true 开启**（档②）——218 错 13 批清零（null 初始化标注/never 数组 any[]/Map.get 非空断言/safeAll·safeGet·loadPaper 返回类型根因修）
- 两条 TS 控制流根因发现固化：return [] 字面量推断 never[]；params 默认 [] 推断 never[]
- React Props 类型化 29/29 全覆盖；ObsFlowChart key 警告根治；radiusBoost 冗余闭包态治理

### 测试体系（大单文件退役 → 分域体系）
- 4173 行双单文件退役 → tests/ 35 文件分域体系（276 vitest 断言）
- 目录：_harness（server/render 共享设施）/ unit / smoke 27 域 / render 7 旅程 / e2e loader
- strictNullChecks 渐进路线与 barrel 形态纪律固化进 UI-GUIDE.md 第七~九节

### UI 规范
- docs/agents/UI-GUIDE.md 固化（颜色 token/交互反馈/降级语义/组件复用/取数 hooks 六节）
- 文字色 token 化 253 处（暗色主题适配）；全局可点反馈 CSS 规则；取数 hooks（useApiData/useApiMany）

### 修复
- poolSourceKnowledge TS2783 展开顺序语义修正（skipped 覆盖真实 bug）
- ObsView 渲染 key 警告根治；radiusBoost 冗余闭包态治理

## [1.31.0] - 2026-11-20

### 修复

- **issue #6 · Windows 题库管理全功能失效**：`isInside()` 原用 `b + '\\\\'`（两字面反斜杠）判前缀，
  Windows `resolve()` 返回单 `\` → 安装/删除/浏览 100% 报「路径越界」。改用 `path.relative`
  语义判定（`rel === ''` 视为同一路径，兼容大小写不敏感），一处修复覆盖三调用点；
  `SMOKE-ISSUE6` 固化 13 组边界（子路径/自身/穿越/裸../兄弟/跨盘/混合/末尾/大小写/UNC）。
- **IMG-04 间歇假红**：池抽题带图优选从「概率补捞」升级为两级确定性配额（L1 带图层 ⌈n/2⌉ +
  L2 五维 + L3 兜底），`/api/pool/questions` 结果层顺序扫池必达 + 带图稳定分区截断；
  断言升级为「带图 ≥ ⌈n/2⌉」确定性下限（20 轮实测全 5）。
- **`source`/`kadian` 抽题过滤越界**：带图补足路径原只按 module 过滤（实测 `source=qiuzhao`
  10 条中 5 条主源是 xingce-app）。补 `imgPoolFilter` 谓词，三过滤维度统一 honour。
- **练习卡五维标注未透传**：`study-view` 组装练习卡时漏传 `dims` → 五维块不渲染。已补
  `dims: x.dims`（API 与共享卡早已支持，缺的只是这一处映射）。
- **孤儿出处**：cf 归并/覆盖后残留 `question_source` 指向不存在的 canonical（实测 1987 条）。
  rebuild 后自动清理，守卫 `SMOKE-POOL-02b` 保证不变量。

### 新增

- 统一存储主线（cycle-34~42 累积）：SQLite 统一池 `~/.dsh/kaogong/.kaogong.db`——跨源内容级
  去重（140465→86454 题）、出处全标记（229732 行）、解析多版本（141121 行，`/api/pool/analysis-versions`）。
- 端到端：gwy-zhenti 89254 出处入池、跨源检索源多样性轮转、客户端暗色/亮色主题适配。

### 工程 / 规范

- 新增 `CONTRIBUTING.md` / `.github/PULL_REQUEST_TEMPLATE.md` / `docs/agents/BRANCHING-STRATEGY.md`
  —— 确立 `develop` 为统一开发主线，`main` 为发布线。
- 仓库卫生：恢复 `.gitignore` 的 `.cycles/*` 排除规则（`config.yml` 除外）；`cordis.local.yml`
  与 `data/progress.json`（开发态数据）不入库，提供 `.example` 样例。
- 版本三锚点同步 1.30.0 → 1.31.0（`npm run version:bump`）。

## [1.30.0] - 2026-11-14

- issue #3 补录可用性根治（真题卷全文第三通道）+ 错题本工作台。（详见 git tag v1.30.0）
