---
title: 统一题目池（`.kaogong.db`）· 开发规范与设计契约
status: current
updated: 2027-01-02
---
# 统一题目池（`.kaogong.db`）· 开发规范与设计契约

> cycle-34 阶段 1 · 存储层（L3）+ 适配层（L2）落地
> 研究依据：[../../docs/research/13-kaogong-db统一知识库.md](../../docs/research/13-kaogong-db统一知识库.md) ·
> [../../docs/research/14-内核边界契约.md](../../docs/research/14-内核边界契约.md) ·
> [../../docs/research/15-全局整合分析.md](../../docs/research/15-全局整合分析.md)
> 设计契约：[../../docs/design/unified-storage-architecture.md](../../docs/design/unified-storage-architecture.md) §9c

**当前基线**：v1.58.0 开发线（AUDIT-10 迭代 IX；schema v10；端点/工具/视图计数以 `docs/facts.json` 与 manifest 为准；摄入源 10 项含派生 kadian/doc-assets）。统一库规模随数据根变化，不在此写死易漂移数字。

---

## 0. 一句话

> 把「散落 16 个第三方仓库的题库」收敛成「**一张可查询、可重建、跨源去重的知识库**」。

---

## 1. 四层依赖（研究 14 · 只能向下，不得越级）

```
L4 内核层（Kernel）   SRS / 图谱算法族 / 判分闭环 / 抽题权重
   ↓ 只依赖 L3 接口契约；不认识文件系统与第三方格式
L3 存储层（Store）    .kaogong.db —— 唯一的题/关系/资产事实源
   ↓ 只依赖 L2 适配接口；不认识第三方目录结构
L2 适配层（Adapter）  poolSources 注册表 + poolSourceImpls + 既有 8 adapter
   ↓ 只依赖 L1 的只读引用
L1 数据源层（Source）  16 个第三方仓库（只读，永不修改）
```

**六条不变量（已机器化为 `SMOKE-KERNEL-01..06b`）**：

| # | 不变量 | 守卫 |
|---|---|---|
| I1 | 内核层禁 fs 读 | `SMOKE-KERNEL-02` |
| I2 | 内核层禁第三方目录名字面量 | `SMOKE-KERNEL-03` |
| I3 | 媒体不复制进库；题面/选项/材料只保留相对/内容寻址引用，服务端经安全媒体端点（路径归一 + 根内校验 + 扩展名白名单）流式读取，禁裸拼第三方路径 | `SMOKE-KERNEL-04`、媒体安全守卫 |
| I4 | 客户端禁 fs 读（取数只走端点） | `SMOKE-KERNEL-01` |
| I5 | 第三方仓库零写（只读整合） | `SMOKE-KERNEL-06` / `06b` |
| — | 抽题请求路径零文件读（存储层优先） | `SMOKE-KERNEL-05` / `05b` |

---

## 2. 文件清单（改动前先看这里）

| 文件 | 层 | 职责 | 行数级 |
|---|---|---|---|
| `src/adapters/poolDb.ts` | L3 | schema / 连接 / UPSERT / canonical_id / 事务 | ~380 |
| `src/adapters/poolSources.ts` | L2 | **源注册表**（可扩展性枢纽） | ~140 |
| `src/adapters/poolSourceImpls.ts` | L2 | 题目源实现（naoku / xingcezhenti） | ~420 |
| `src/adapters/poolSourceJson.ts` | L2 | JSON 题目源实现（xingce-app / gk-tuxing / qiuzhao / cea） | ~230 |
| `src/adapters/poolSourceKnowledge.ts` | L2 | 知识层实现（方法论 / kadian 考点 / 文档资产） | ~230 |
| `src/adapters/poolUpsert.ts` | L2 | 共享 UPSERT（只填空位合并语义单一事实源） | ~120 |
| `src/adapters/poolIngest.ts` | L2 | **编排器**（重建/增量重建） | ~120 |
| `src/server/poolApi.ts` | 服务端 | `/api/pool/*` 域工厂+路由分发 + 再导出投影族 | ~297 有效行（原 576） |
| `src/server/poolSample.ts` | 服务端 | 供数给练习链路的抽题器 `sampleQuestions`（四层配额/材料组索引） | ~142 有效行 |
| `src/server/poolProjection.ts` | 服务端 | 池纯投影族（`poolRowToQuestion`/`poolQuestionDetail`/`mergeSources`/`questionToLegacyRow`） | ~147 有效行 |
| `src/server/poolObservability.ts` | 服务端 | 白盒健康快照 + 摄入诊断 | ~190 |
| `src/client/views/pool-view.tsx` | 客户端 | 「🗄️ 统一题库」视图 | ~400 |

> **分工纪律**：`poolIngest.ts` **不含**任何源的具体逻辑（否则每加一个源都要改主流程）。
> 源清单在 `poolSources.ts`，源实现在 `poolSourceImpls.ts`。

---

## 3. Schema（`POOL_SCHEMA_VERSION = 10`）

> **AUDIT-04 校准**：下面保留 v1 最初设计的十张基座表作为结构示意；当前版本号与表清单的单一事实源为 `src/shared/storage.ts`（`POOL_TABLES` / `USER_TABLES` / `META_TABLES` 与 `src/adapters/poolSchema.ts`）。不要从本节示例推断当前迁移版本。

```text
meta(k,v)                       —— schema_version / built_at / source_fingerprint / ingest_stats / source_registry
source(id,tier,upstream_url,…)  —— 源目录（只读登记）
asset(id,source_id,rel_path,…)  —— L1 资产账本（文件级引用，不复制）
question(…)                     —— 统一题目池（canonical_id UNIQUE）
question_source(…)              —— 一题多出处（跨源聚合）
relation(rel_type,src_*,dst_*,weight,evidence)  —— 统一边表（10 种 rel_type）
material(mid UNIQUE,…)          —— 共享材料实体
question_fts                    —— FTS5 trigram（content='question' 外部内容表）
study_event(…)                  —— 用户态学习事件
review(canonical_id PK,…)       —— 上游派生参考（重建清空重灌，不承载个人裁决）
```

### 3.3 v10 用户态人工裁决

- `question_review(canonical_id PK, official_answer, verified_answer NOT NULL, status, at)`：本机用户人工校验答案。属于 `USER_TABLES`，`rebuildPool/clearPoolTables` **不清**；同一数据根按 canonical_id 在一台用户机器上全局生效，上游仓库继续只读。
- `review` 保持派生参考语义，上游 `review_verified` 重建只写该表；读路径统一经 `adapters/questionReview.applyEffectiveReview` 以个人裁决优先，不回写或覆盖上游 `question.answer`。
- 写口事务：裁决 upsert → 按有效答案重算 `is_placeholder` / `is_single_choice` → 同步各 `ws` 已有 `wrong_book.correct_answer`/规范化选项，缺失 `srs_due_at` 才补，不改既有排期；重建尾部 `reapplySavedQuestionReviews` 只重放派生标记，个人裁决不丢。
- 读取投影覆盖详情、练习出站、深度题库、图推、真题卷、错题搜索与回炉；`/api/check` 判分和 `/api/wrong` 主动标记先按 canonicalId 读有效答案，不信任旧页面/旧 JSON 的 `correctAnswer`；后台 `upsertWrongEntry` 执行时重读权威，整本进度镜像的新行/冲突更新同样保护人工答案，但保留派生增强列/SRS 语义。实际镜像库快照是兼容回退数据，不当作比 `question_review` 更高的权威。
- `readWrongBook`/`readProgressFromDb` 回读以人工答案覆盖返回视图而不改旧镜像原文；缺 `question_review` 的旧最小夹具沿用原 SQL，正式旧库打开由现有 v10 迁移建表。富选项数组统一由 `shared/kernel.kgNormalizeOptions` 投影到服务端/错题库/镜像/客户端，畸形 JSON 普通 UI 回 `{}`、服务端旧 `normalizeOptions` API 保留可解释截断兜底。

### 3.3b 题面图片证据 `has_image` 与写入归一（研究 70）

- **合同**：`question.has_image=1` 表示题面 `stem` / `options` / `group_material` 中有候选图片证据（`kgimg://` 占位、`<img` 片段或顺序成立的 Markdown `![…](…)`），或 `images` 是合法非空 JSON 数组资产清单（如 `gk-tuxing` 整题图）。`analysis` 中的解析图不是题面带图。判据纯函数/SQL 同源在 `adapters/questionImageEvidence.ts`；这只是粗粒度统计/分桶，不承诺图片文件可读、不代替 L1 真实题干 `kgimg://` 或图片窗口的内容条件。
- **生产者**：本地上游 `<img>` 选项经 `kgStripHtmlKeepImg` 转中立占位并剥其他 HTML（保留本地相对路径策略/SVG）；`xingce-app` 从归一后的题干、选项、材料提取资产清单，不用单个字段替代。写入、跨源合并/贡献与归并行经 `recomputeQuestionImageFlag` 以已合并题面重算，不让旧 `has_image=1` 阻止新证据进入，也不因无图来源把合并题误降为 0。
- **存量维护**：旧库仅由插件启动的受管维护 worker（`server/poolImageBackfill.ts` → `adapters/poolImageBackfillWorker.ts`）在自有写连接和事务中修复 `xingce-app-options-html-v1`（选项 HTML→占位）与 `question-image-evidence-v1`（按共同证据重算），成功后登记 migration、提交后失效 `question` 相关缓存。重建 worker 也在提交前执行同函数；不得把这些全表扫描/改写加在 Host 请求或 `initPoolDb` 同步路径。存量迁移修的是可展示正文与派生布尔，不重建其他源历史 `images` 清单/远端可达性或替代资源存在性检查。
- **观察口径**：不要把 `has_image=0` 当作无图的唯一判据（旧副本修复前 naoku flag0 有 4,005 行材料图、xingce-app flag0 有 198 行题干真图）；也不要只以题干 `kgimg` 判 flag1 错（材料/选项/整图资产清单是正当证据）。证据/回归详见[研究 70](../research/70-审计遗留异步只读闭环与题目图片证据.md)。

### 3.3c 统一池读查询 worker 与模型边界（研究 71）

- **HTTP 侧受管只读**：`/api/pool/questions`、`/api/pool/search`、`/api/data-domains` 在 HTTP 工厂主链上经受管只读 worker 执行，与 `/api/questions`、SRS、首次 `/api/topics` 共用**真实退出/取消/代次归属**（`ownedWorker` + 任务集），不复制算法：`poolQuestions` 用 `makePoolQuestionsReader(自有只读db, progressOnly)` 调原 `handlePoolQuestions`；检索经 `withReadConnAsync` 同源 fn 执行；数据域的数据库快照与运行态 `ingesting` 分开，主线程响应时实时叠加运行态。同步直调函数保留兼容单测，HTTP 首次请求也不能退到同步。worker 以 `resourceLimits` 与有限活跃数约束资源，自有关闭 DB 后交付。**AUDIT-08**：所有 worker spawn 回调同时检查 `owner.cancelRequested`，启动窗口取消不接管线程；`ownedWorker` 的 `active` 保留到真实退出，`stopped` 仅在真实 exit/terminate 后兑现。
- **统一入参**：抽题 `count/limit` 走 `shared/kernel.kgTakingCount`：空/非法按默认、0/负夹到1、上限50、`requested` 保留非负有限原始量、`capped` 仅对正需求>50为真。搜索 `limit` 非法回默认20、范围[1,50]；`engine` 报实际 FTS 或 LIKE 路由，异常/无索引的 LIKE 回退带 `ftsDegraded:true`；通配符转义由 `kgLikeContains` 同源。
- **画像与排程**：学习计划只基于六模块合法作答统计 `w=1/(rate+0.15)`、六模块未掌握错题占比 `b`、`W=w(1+b)`；无有效作答画像（含仅历史错题）采用六模块均匀先验，存在已作答合法模块时只给实际合法模块按 Hamilton 最大余数法分30题/日，未分类错题和坏计数独立可审计，不抢主攻/合法模块配额。原 profile 计数与历史 `correct>answered` 不被回读改写；展示与排程夹紧率而不抹掉用户原始数据。详见[研究 71](../research/71-统一池检索抽题异步化与排程模型健壮性.md)。

### 3.3d 诊断只读与题库 UI 响应合同（研究 72）

- `/api/pool/migration` 的台账+模块覆盖聚合在 `server/poolMigration.poolMigrationSnapshotWithDb(自有只读db)` 单源实现，由 `poolReadWorker` 的 `poolMigration` 任务调用（同 `ownedWorker`/任务集回收、不缓存、不写）；HTTP 经 `poolApi.migrationAsync`，只检查就绪后 await 有界任务，失败可重试不编造空成功。六模块清单来自 `shared/modules`；无连接/空库和台账成功分别可解释。启动分窗口与50ms `startServer`冷态峰与worker fs有别，见[研究72](../research/72-迭代IV启动阻塞归因、迁移诊断异步化与题库响应式错误处理.md)。**运维提醒（研究72 §0）**：导入编译后的 `server/http.js` 会装配模块并异步初始化库/维护，不能当作无副作用模块性能探针；裸跑未设 `KG_DATA_DIR/DSH_HOME` 曾误写真实库的2项migration。只允许用自有且显式的隔离根；对真实环境仅只读观察，回滚须用户决定。
- **HTTP 200 业务错误不是空结果**：题库客户端读取经 `shared/poolResponse.classifyPoolRead` 保留服务端 `error/hint/retryable`、`degraded:'busy'` 部分结果及正常空集；服务端 hint（如换模块/条件）优先于通用空文案，不编造 retryable。NativePoolView 的检索与抽题各有递增ticket/AbortController，清空/重发/卸载防旧结果复活或 late setState；视图中和可操作提示用 `aria-live="polite"` 显示，查询成功展示实际 engine/rotation（降级另标），不改正常判分/重建/详情槽。纯解释器零IO/React，通过 `bundle-client` `EXTRA_MODULES` 白名单合入（不放松 views 仅 TSX 或 client 根白名单）。

### 3.3e 惰性启动闸与清理边界（研究73）

- `server/http.ts` 导入不执行 `migratePkgData`/`buildDomains`/文件日志 sink 配置；仅在显式 `beginMount`、`startServer`、`attachWebRoute`、`getRepoRoot` 经 `ensureRuntimeInitialized` 激活一次（失败回退可重试）。启动包装保持原返回形状；`configureCoreApi` 迁移报告用 getter 供 `/api/data-location` 激活后读取，避免导入时候选 null 固化。普通纯导出/静态扫描不触碰数据根。
- `shutdown` 不调激活闸，却必须能回收直调 `initPoolDb/handlePoolRebuild` 已在同模块打开的句柄；无资源时只记内存，日志sink未配置不能创建默认真实根。正常隔离测试用独立进程/自有临时DB路径，不把“复制了可写文件”当作执行隔离；详见[研究73](../research/73-迭代V惰性启动副作用加固与隔离回归清理闭环.md)及[研究72 §0](../research/72-迭代IV启动阻塞归因、迁移诊断异步化与题库响应式错误处理.md)。`clearProgressNamespace` 库侧清理须等待异步开库，否则重复测试会残留旧命名空间。

### 3.3f 迭代 VII 数据流向与完整性收敛（研究75）

- **投影/指纹/增量**：`adapters/naoku.ensureNaokuDb` 分片合并写独立 `.naoku.db.tmp-*` → fsync → 校验 SQLite 头 → rename；`.naoku.db.source.json` sidecar 存分片名/大小/mtime 流式哈希与投影大小；输入变化或投影损坏重建。`naokuSourceFingerprint` 与注册表 `fingerprint` 单一来源；`sourceFingerprints` 返回空串时增量绝不跳过；增量将历史有而当前不可用的源计为变化。
- **故障闸**：各适配器（impls/json/knowledge）把逐条写入/解析失败计入 `lastError`/`errorCount`；`ingestAll` 对任何 `lastError|errorCount>0` 记入 `failures[kind='exception']`；`rebuildPool` 对全量/增量统一回滚整轮事务，不再仅全量回滚。naoku 形态/投影打开失败抛错而非 skip。事务 `poolWriteQueue` 成功/确认回滚不再二次 ROLLBACK；不误报 commitUnknown。
- **归一/合并**：`shared/kernel.kgNormalizeOptions` 兼容 naoku `[{key,label,html}]`、xingce-app `[{label,text}]`、qiuzhao `[{k,t,svg}]` 与对象；`contentFingerprint` 先归一再按键稳定序列化，并把 `<img>`/kgimg/Markdown 图统一为去扩展名内容因子；不同图仍不误并。naoku 维护 qid→最终 canonical 映射，related 在全部题入表后按映射解析；`mother` 仅保存方法说明文本，不再生成幽灵 DERIVED_FROM；appearances/review/analysis 使用合并目标 canonical；naoku images 资产清单汇总题面/选项/材料与仅题面相关 img_refs（排除解析图）。
- **派生引用与资产**：`poolMaintenance.pruneDanglingQuestionDerivatives(db)` 幂等删除指向不存在题的 question_source/question_analysis、question-kind relation，不触碰用户态和合法 kadian/paper 等目标；重建收尾执行；后台维护 worker 新增迁移 `question-derived-integrity-v1`（仅真实提交登记）。
- **用户态一致性**：`poolProgressMirror` 错题改为**纯增量 UPSERT**，不再按 JSON 快照差集删库（显式删除由领域命令负责）；`saveProgress` 同步入队（import + enqueue 不跨 await 时序）；`/api/wrong/remove` 与补录撤销删除也在同一写队列中排在镜像之后执行；在线答错命中旧补录错题清除 `origin_batch`、保留统计/箱位，撤销只删纯补录错题；`importedSigs` 过滤 `undone` 批次且撤销释放本批指纹以便重补。补录身份统一 `questionSig` v4（stem前200字+归一选项），服务端重算并拒绝不一致 `contentSig`；`/api/paper/exam/submit` 分模块只统计实际作答，模考错题写 `canonicalId||id`、`lastResult='wrong'` 并同步库/JSON；`question.analysis` 在任何来源都写到实际合并目标。
- **HTTP/生命周期**：`statusForPayload` 将路由层 `BAD_REQUEST` 映射 400（POOL_NOT_READY 等业务码仍 200）；`readBody` 标记 aborted/incomplete 与 Content-Length 不足，两侧通道 400 且不进 handleApi；`ownedWorker` 启动窗口取消不提前兑现 stopped（等迟到句柄真实 terminate/exit）；`shutdownPoolRebuild` 消费超时竞态、poolApi close 共享绝对预算；`rebuildDomains`/repoManager 同根 mirror 配置刷新不替换域代次；所有 spawn 工厂检查 `cancelRequested`。
- **客户端数据流**：`useApiMany` 弱依赖（fallbackNull）结构化 error 仅置该键 null、不拖垮整页；`useApiData` 结构化业务 error 保留 error/hint/retryable 不被 fallback 吞，papers-view 错误不误报“未安装”；`study-tuxing` 空/未就绪/分类错误安全态，`/api/check` 错误不计数且以服务端 correctAnswer 为准；`study-view` 仅布尔 isCorrect 且无 error 才计分/揭示，请求 Abort+代次；新增 `hooks/search-slot` 为统一检索/方法论文档检索/补录搜索提供请求槽+卸载取消；方法论 trace 过期语料入口变真 button 并透传 onGo，coverage 错误不再展示“齐全”；obs 弱项卡片级降级。回归见 `tests/unit/audit08-data-flow.test.mjs`、`tests/render/audit08-client-regressions.test.mjs` 及研究75。

### 3.3g 迭代 VIII 全链路质量审计与跨层守卫（研究76）

- **错题显式同步**：`POST /api/progress {reset:true}` 同队列显式 `clearWrongBook(ws)`；在线答错/补录/模考触发 300 容量淘汰时除逐条删被淘汰 sig 外，再按最终 JSON 保留集合清理该 ws 中不在保留集的镜像残留（幂等、仅该 ws）。普通 `mirrorProgressToDb` 仍纯增量不按快照差集删库。显式清理/移除/撤销走 `store.enqueueWrite`（携带本代写 owner）。
- **在线接管标记**：`upsertWrongEntry`/镜像对 `historicalOnline && !origin_batch` 显式 UPDATE `origin_batch=NULL, historical=0`，JSON 同为非历史在线条目；UPSERT 自身仍用保留旧 historical 的 CASE 防旧快照覆盖。
- **默认源指纹**：`poolSourceFingerprint.defaultSourceFingerprint` 递归记录文本/数据文件相对路径+size+mtime、媒体路径集合，跳过 `.git`/符号链接，输出 `tree-v1:<sha>:files:dirs`；`fingerprintOf` 优先源自定义（naoku 仍内容哈希），空串保守重跑。实测约 14 源总耗时约 1.4s（摄入 worker 内）。
- **跨源归并回填**：`poolUpsert.backfillMergedQuestion(db, canon, q)` 为 `upsertQuestionBundle`/naoku/xingcezhenti 归并分支共用，只填空位补齐富字段/材料/图片/卷级维度并重算 has_image；`backfillContentFpFamilies` 增 images 回填（非空数组，无图默认 `[]`），重复计数幂等。同源同 canonical 的可变字段修订与删题回收尚未改造（见 BACKLOG）。
- **秋招 SVG/材料**：`svgToSafeDataUri` 清洗 script/foreignObject/iframe/object/embed/style/on*/危险 URL 后转 `data:image/svg+xml`；顶层/选项 SVG 作为可显示图片与 `contentFingerprint` 的 `svg:<hash>` 因子；`materialHtml→group_material`、`materialTitle→material_ref`、`HAS_MATERIAL`、原字段 `source_extras`。
- **快照隔离**：`paperData.buildPaperIndex/prewarmPaperIndex` 接受显式 `dataDir`（HTTP/摄入传 `DATA_DIR`），快照含 `sourceHash=tree:<sha1(rel|size|mtime)>`，读取同时校验 schema/root/sourceHash；无 sourceHash 旧快照失效重建。`huasheng13` 摄入 `buildIndex(..., {dataDir})`，快照落隔离数据根；`methodologyTrace` 同根。
- **装配/重挂载/关闭**：`http.ts wireDataEvents()` 每代 `buildDomains` 幂等重绑 `bindCache(kgCache)` 与 3 个本地快照订阅；换根先显式 abort 旧 `AbortSignal`；`rebuild/bridge` 仅最终卸载（recycle=true）关闭 fiber 级 `aiBridge`；同步/异步重建成功且未 abort 时都由主线程 `broadcast('question','rebuild')`；`dataGate` task 先 `await Promise.resolve()` 再入 `inflight.set`，单飞等待/外层均检查 epoch/canceled，`poolDb` 未就绪快失败不再永久锁死；独立端口二次 shutdown 以 `confirmQuiet` 结果决定 timedOut。
- **API 语义**：200 业务软失败（含 error/ready:false/fallback:true）强制 `no-store`，不让 30s 内容缓存粘住失败；四媒体端点非 GET 在 `dispatchMediaEndpoint` 返回 405 `METHOD_NOT_ALLOWED`；paper 域就绪后空筛选返回 `ready:true`，不存在卷返回结构化 `BAD_REQUEST`，仅域未就绪发入库提示；统一检索信封/分组透传 `error/code/retryable/hint/degraded/aborted`，huasheng13 优先 `handleAsync`，catch 为结构化错误；`/api/pool/graph` BFS 受全局 `limit` 节点与 `maxEdges=min(2000,limit*2)` 约束并返回 `truncated`。
- **前端**：跨源检索 provider 清单错误保持 `choices=[]` 并显示错误/重试；学习计划写进度检查 error/catch 并 `aria-live` 提示，`loading && !dApi` 才整页加载；错题本补录/撤销 `onChanged` 刷新父级 `/wrong`，已有数据重取不卸载补录卡；repos 配置草稿 dirty 保护、`post` finally 清 busy、安装/更新/删除忙态禁用；判分错误提示改 `role=status aria-live=polite`。

### 3.3h 迭代 IX 修订闭环、日志尾部与前端请求归属（研究77）

- **同源修订 vs 跨源合并**：`poolUpsert.applySameSourceRevision(db, canonicalId, sourceId, q)` 是唯一同源修订写口。仅当既有行 `source_id === 本次 sourceId` 时，以**非空**入站值更新可变字段（`stem/options/answer/analysis/reasoning/fastest/pitfalls/mother/doubt/category/kadian/rule_type/qtype/ask_model/group_material/material_ref/paper/region/year/content_fp`、非空图片 JSON 与正数 `group_material_no/seq/n_paper`），更新 `updated_at` 并重算 `has_image`。空值/空数组不覆盖旧值，不碰人工裁决 `question_review` 与用户态；他源合并不走此更新，`upsertQuestionBundle`/`backfillMergedQuestion` 的跨源只填空位语义保留。共享 `upsertQuestionBundle` 与 naoku/xingcezhenti 直写 `insQ.run` 后均调用该函数（`sourceId` 与主行一致）；归并分支不回写主行。源删题/改名后的旧行/关系回收仍是后续边界。
- **生命周期日志尾部裁剪**：`server/lifecycleLog.ts` 新增 `readTailLines(file, maxLines)`（64KB 反向分块、整段 UTF-8 解码、丢弃前部半行）与 `trimLifecycleFile()`（尾部最多读 `RING_MAX*4` 行，滤除无法 `JSON.parse` 坏行；超过 `RING_MAX=300` 时只保留最后 300 条有效 JSON，经 `lifecycleFile + '.tmp-trim-<pid>-<t>'` 临时文件 + `renameSync` 原子替换，失败清理临时文件，不写回 `已截断` 哨兵）。`flushLifecycle` 每 100 次追加裁剪；`readLifecycleEvents` 冷读用尾读 300 行，内存环形上限仍为 `RING_MAX*2=600`。`configureLifecycleLog` 取消旧代节流定时器并重置 trim 计数。
- **前端申论请求归属**：`papers-essay` 用 `listSlot/paperSlot/gradeSlot` 三个 `useKgSearchSlot`：切题型取消旧列表/材料/评分与跳转，`load` 带 signal，结构化 error/catch 设 `listErr` 不再伪装空列表并显示可达重试；`openQuestion` 重置并带 signal 拉材料，`paperErr` 可见+重试，不误显示缺材料；`leaveQuestion` 统一写清当前草稿、取消材料/评分槽并复位；`submit` 快照题目/作答、带 signal，结构化错误显示 `评分失败：...` 不渲染结果，成功仅清题目快照 `essayDraftKey(question)` 草稿；`finally req.done(); if(req.live()) setBusy(false)`，回调先 `live()` 再落状态。
- **前端刷题抽题与统计**：`study-view` 增 `drawSlot`、`drawErr/drawBusy`、`answeredOutcomeRef`；`draw` 先取消旧判分/开新代次、清统计与队列、带 signal，live 才落响应/清忙态，异常与结构化错误进 `drawErr` 可见且空态不重复前缀；empty 状态「重新抽题」busy 禁用+「抽题中…」，换模块/模块按钮取消在途抽题并复位；判分按题键（`id||canonicalId||qid||stem`）去重统计，重答仅结果变化才修正 right，不重复累加 done；队列答案回写按对象/id 而非 stem；考点深链设 `paperTotal(dq?1:0)` 并重置统计/去重表。
- **回归**：新增 `tests/unit/audit10-iter9-closure.test.mjs`（2 项：真实 `upsertQuestionBundle` 同源/跨源/空值；>1.2MB 日志尾部裁剪、坏行、无临时文件）与 `tests/render/audit10-iter9-client.test.mjs`（5 项：申论列表/材料/评分迟到与错误重试、刷题抽题取消/异常/重试、重答去重与新卷归零、深链分母）。按行为意图更新 `question-image-evidence` 跨源 mock 源、`connectivity`/`client-arch` 草稿键守卫。详见研究 77 §3。

### 3.1 canonical_id 派生（统一口径）

```
q:<qid>   优先（跨仓 327/327 = 100% 一致，qid 是最强键）
fp:<fp>   次之（同 fp 多 qid 仅 3 例 / 28669）
h:<sha256前16>  兜底（二者皆缺时）
```

**实现**：`poolDb.ts` 的 `deriveCanonicalId(qid, fp, stem)`。
**注意**：上游 `fp` 实测是 **SHA-1 40-hex**（不是 SHA-256）——不要写错算法。

### 3.2 关系类型词表（10 种 · 统一边表）

| rel_type | 含义 | 权重语义 |
|---|---|---|
| `SAME_AS` | 同一道题的跨源等价 | qid 佐证权重更高 |
| `APPEARS_IN` | 题 → 试卷出处 | 1.0 |
| `BELONGS_TO` | 题 → 知识点(kadian) | 1.0 |
| `IN_MODULE` | 题 → 模块/题型 | 1.0 |
| `HAS_MATERIAL` | 题 → 共享材料 | 1.0 |
| `RELATED_TO` | 题 → 题（同类/衍生） | 1.0 |
| `HAS_DOUBT` | 题 → 疑点 | 1.0 |
| `DERIVED_FROM` | 题 → 母题 | 1.0 |
| `SAME_REGION` | 题 → 地区/年份 | 1.0 |
| `REVIEWED` | 题 → 人工校验 | 1.0 |

**新增关系类型的唯一动作**：① `poolDb.ts` 的 `REL_TYPES` 加一项；
② `poolObservability.ts` 的 `REL_TYPE_META` 加一项（label/color/desc）；
③ **零 DDL 迁移**（统一边表）。
未在 `REL_TYPE_META` 登记的类型会在白盒面板标 ⚠（`SMOKE-KGDB-06` 关系词表对账）。

---

## 4. 归一铁律（设计 §9c.3 · 三条）

1. **图片只引用不复制** —— `images` 存 `{source, relPath}`，二进制留在上游目录（L3 不做纪律）。
2. **HTML 剥除必须枚举字段** —— 剥 `<[^>]+>` 的调用点逐一判定业务语义，**img 必须占位保留**
   （`kgimg://<相对路径>`）。工具：`poolSourceImpls.ts` 的 `stripHtmlKeepImg`。
3. **可空字段不臆造** —— 五维标注缺即空，**不用 0 或空串冒充**（㊲ 纪律）。

---

## 5. 可扩展性：新增一个数据源

**三步，主流程零改动**：

```ts
// ① src/adapters/poolSourceImpls.ts
export function ingestXxxSource(ctx: any): any {
  const { repoRoot, db, opts } = ctx
  // …解析上游格式 → 写 question / question_source / relation
  return { questions: n, relations: m }
}

// ② src/adapters/poolSources.ts 注册表加一条
{
  id: 'xxx', tier: 'optional', label: '新题库（owner/repo）',
  upstream: 'https://github.com/owner/repo',
  available: (ctx) => existsSync(join(ctx.repoRoot, 'xxx')),
  ingest: (ctx) => ingestXxxSource(ctx),
}

// ③ 完成。自动生效：
//   · 摄入主流程（ingestAll 遍历注册表）
//   · /api/pool/status 的 registry 快照（面板自动列出）
//   · 白盒面板的「已注册源」区
//   · /api/pool/questions?source=xxx 过滤
```

**守卫**：`SMOKE-KGDB-08`（源清单在注册表，编排器零硬编码）· `SMOKE-KGDB-08b`（源规格字段齐备）。

> ⚠️ **注册表 `ingest` 必须 `await`**：`await spec.ingest(ctx)`。
> 漏 await 会展开 Promise 对象 → 计数全丢 → **静默少摄入**（cycle-34 实测踩坑）。

---

## 6. 可观测性：白盒健康快照

`GET /api/pool/health` → `poolObservability.ts` 的 `poolHealth(db)`。

| 区块 | 内容 | 用途 |
|---|---|---|
| `tables[]` | 10 表的行数 | 一眼看出哪个表空/爆 |
| `relTypes[]` | 关系类型分布（含 label/color/known） | 关系词表对账 |
| `modules[]` / `sources[]` | 模块分布 / 各源题数与出处数 | 覆盖度 |
| `quality[]` | 8 项数据质量指标（**每项附判据 SQL**） | 可解释的质量面板 |
| `topKadian[]` | Top 知识点（边数降序） | 弱项诊断入口 |

**8 项质量指标**：身份唯一 / 知识点覆盖 / 五维标注 / 配图覆盖 / 跨源聚合 / 出处完整 / 无自环边 / 关系词表齐备。

**纪律**：
- **只读**：观测绝不写库；失败一律降级为「不可用」而非抛错。
- **口径唯一**：数字全部来自同一查询源，客户端不二次裁剪、不自报数字（cycle-20 教训㊼）。
- **不臆造**：不可探测的量用 `null`（降级）而非 `0`（撒谎）（cycle-20 教训㊻）。

---

## 7. 性能纪律

| 事项 | 实测 | 纪律 |
|---|---|---|
| 全量摄入（历史基线：27506 题 + 22 万边） | **41s**（事务内） | **单源一个事务**；无事务时 421s（逐条 fsync）；当前规模以 `/api/pool/metrics` 与实跑为准 |
| FTS5 trigram 检索 | **19–38ms** | 候选集上限 500；`bm25()` 排序 |
| FTS5 rebuild（5 万行） | 311ms | 摄入后统一 rebuild |
| 库体积 | ~399MB | 媒体走引用不复制 |

**事务纪律**（`poolDb.ts` 的 `withTx`）：单源一个事务，失败回滚该源，不留半成品源。

---

## 8. 兼容硬约束（违反即回归）

1. **既有端点字段零删改** —— `/api/questions` 行为不变；新能力走 `/api/pool/*`。
2. **`/api/questions` 形状不变** —— 走存储层后仍返回 `{options:{A:文本}, correctAnswer, stem(含 kgimg://), paperFile, source, module, ...}`。
3. **`source` 字段回填真实上游源名**（`xingcezhenti`/`naoku`/`gk-tuxing`），**不可用 `'pool'` 之类中性地名**
   —— 客户端 `KG_SOURCE_META` 按源名渲染出处徽章。
4. **端点用查询参数而非路径参数**（`/api/pool/question?id=` 而非 `/api/pool/question/:id`）
   —— 能力对账以**精确路径**集合为准，路径参数端点会被判成「影子端点」制造假漂移。
5. **合并语义「只填空位」** —— 跨源命中同一 canonical_id 时，naoku 先入库的五维标注**不得**被后到的
   xingcezhenti 覆盖洗掉（UPSERT 用 `CASE WHEN LENGTH(现有) > 0 THEN 现有 ELSE 新值 END`）。

---

## 9. 存储层供数（I5/KERNEL-05 违规收敛）

```
/api/questions ──► getRandomQuestions(root, module, count, pool)
                        │
                        ├─ pool.sampleQuestions()  ← 存储层优先（请求路径零 fs 读）
                        │     · 优选带图题（kgimg:// 占位保留）
                        │     · options 归一 {A:文本}（naoku 数组形态 → 同形）
                        │     · answer → correctAnswer 映射
                        └─ 目录解析回落（池未就绪时的唯一数据源，受控降级）
```

**守卫**：`SMOKE-KERNEL-05`（存储层优先的代码形态）· `SMOKE-KERNEL-05b`（池供数路径零 fs 读）。

---

## 10. 常见坑速查

| 症状 | 根因 | 正解 |
|---|---|---|
| 摄入「成功」但题数为 0 | 注册表 `ingest` 漏 `await` | `await spec.ingest(ctx)` |
| 摄入 421s | 无事务（逐条 fsync） | 单源一个事务 |
| 只摄入 8 个文件 | `break` 只跳内层循环 | 标签 `break outer` |
| `distinctQid` 恒为 0 | SQL 用双引号空串（SQLite 视为标识符） | 用 `LENGTH(x) > 0` |
| 端点被判「影子端点」 | 路径参数端点与 manifest 精确路径不匹配 | 改用查询参数 |
| 出处徽章显示「未知来源」 | `source` 填了 `'pool'` | 回填真实上游源名 |
| 库打开失败 | 顶层 `import 'node:sqlite'`（旧 Node 整插件加载失败） | 动态 `await import('node:sqlite')` |
| 重建后孤儿题 | 上游 `appearances` 不覆盖全部题 | 用题自身 paper/region/year 兜底登记 |
| 五维标注被洗掉 | 后到的源覆盖了先到的富字段 | UPSERT 只填空位 |

---

## 11. 验证方式（可运行）

```bash
cd dsh-kaogong && npm run build && npm run test:all
# smoke 404/404 · render 66/66

# 重建 + 幂等验证（连续两次，池条目数与边数必须完全相等）
node -e "import('./dist/adapters/poolIngest.js').then(async m => {
  const a = await m.rebuildPool(process.cwd()+'/..', process.env.USERPROFILE+'/.dsh/kaogong', {rebuild:true})
  const b = await m.rebuildPool(process.cwd()+'/..', process.env.USERPROFILE+'/.dsh/kaogong', {rebuild:true})
  console.log('idempotent:', a.stats.questions===b.stats.questions && a.stats.relations===b.stats.relations)
})"
```

---

*本文结论基于 2026-11-18 实测：`.naoku.db` 真实 schema（questions 28 列 / appearances 10 列 / materials 4 列 / review_verified 9 列；27506 + 58890 + 1578 + 53 行）、qid 唯一性（27506 distinct = 27506 total）、fp 为 SHA-1 40-hex、摄入性能 421s→41s（事务）、检索 19–38ms、库 399MB。*
