---
title: 76 · 迭代 VIII 全链路质量审计与跨层守卫闭环
status: current
updated: 2027-01-02
---

# 76 · 迭代 VIII 全链路质量审计与跨层守卫闭环

> 基线：`develop @ 7adb9b4` 之后，分支 `feature/AUDIT-09-iter8-quality`（从上一轮 `feature/AUDIT-08-ingest-closure` 继续切出；未推送、未发版）。
> 边界：主力 profile、真实数据库、真实宿主只读；持续采用自有隔离 `KG_DATA_DIR`、自有 `DSH_HOME` 与自有回环端口；本轮继续以实跑和隔离复现为准，不把单测等同真机升级验证。
> 实现提交：`a884bc2`（本地提交，未推送/未发版）。

## 1. 轮廓：四条只读审计线与主线复核

本轮以研究 75、文档集（DATA-FLOW / STORAGE-LAYER / ARCHITECTURE / BACKLOG / API-REFERENCE）和纯源码/隔离实证为起点，分四条只读线独立审计：适配与数模算法、服务端与安全、前端与可访问性、生命周期与性能；主线同时进行只读探查与隔离复现，优先修复可验证、低耦合、不破坏旧契约的高价值缺口。

### 1.1 数据/适配与数模算法发现

- 索引快照脱离数据根：`huasheng13Index` 默认写入 `process.cwd()/data`，生产摄入调用未传 `dataDir`；`paperData` 快照也固定 `cwd/data`，且只校验 `repoRoot`、不校验源内容变化。工作区 `data/.paper-index.json` 实测已是临时测试根的 `total=1` 残留，印证跨根污染/旧快照永久命中风险。
- 秋招适配器只读取 options 数组的 `text/t/html`，丢失顶层 `q.svg`（graphics 89 题、questions 11 题）、`materialHtml/materialTitle` 与 tip/diff/source 等原字段；上游实证 graphics 117 题全有选项 SVG、89 题另有独立顶层 SVG；旧池该源 924 行 `has_image=0`、`group_material` 全空，且内容指纹不含顶层图因子。
- 同 canonical 的同源修订被共享 UPSERT「只填空位」语义保留旧值；上游答案/解析勘误、题面更正不生效；源删题/换 canonical 没有按源回收。本轮以共享归并回填修跨源丢失，但完整同源修订/回收仍是后续较大设计项（见 §4）。
- 出处/关系写入（`putRelation` / `putQuestionSource` / `putAnalysis`）多处吞错且调用方仍累加成功计数；xingce 自环 SAME_AS 被 DB 丢弃却计数；naoku 孤儿出处按「整卷是否出现」兜底而非逐题。
- 方法论入库 `doc.text.slice(0,65536)` 的截断与完整性（errors/missing/orphans）未随知识元信息进入运行期 `buildIndexFromRows`。
- 内核极值边界：`kgSrsDueAt` 非数值时间戳/布尔会被当时间戳；`kgTakingCount(0/负/小数)` 的 `requested` 与 `count` 不自洽（历史契约需明确）；计划排程极端大数权重溢出可能产生 NaN 建议；图谱物理 step 对非有限 alpha 无防护。

### 1.2 服务端与安全发现

- 同模块实例 `shutdown()` 成功后再次挂载：模块顶层一次性执行的 `bindCache`/`subscribeDataEvents` 已被 `resetDataEvents()` 清空且未重新武装，重挂载后缓存失效订阅永久丢失；默认 prewarm 再挂载时 `/api/status` 先请求还可能因 `domains=null` 而 500。
- `dataGate.ensureDomain` 的 `inflight.set()` 在异步任务首个 await 之后：`poolDb` 未就绪时的同步快失败会在 `finally` 删除不到尚未发布的 inflight，随后已 settled 的 promise 被写入并永久锁死该域为 ingesting。
- `/api/papers` 筛选无结果、缺卷 id、`/api/essay/list` 空题型在 paper 域实际已就绪时仍被 `notReady()` 误标 `ready:false/fallback:true/hint=尚未入库`，且被 30s 内容缓存白名单缓存（HTTP 200 软失败）。
- 统一检索 `/api/search/unified` 与 `searchRegistry`：huasheng13 provider 调同步 `handle` 而非主链 `handleAsync`（不触发按需摄入）；`envelope()` 与 `searchMany` 的 groups 丢弃 provider 的 error/code/retryable/degraded/hint；`search()` catch 将异常伪装为 total:0 空结果。
- `/api/pool/graph?node=...&depth=3` 的邻域 BFS 只在每节点 per-query LIMIT 200，`limit` 未用于该分支，也无全局节点/边/查询预算；合成 40 叉树关系 65,640 条可返回 65,641 节点/67,280 边，序列化与主线程 BFS 风险。
- `httpBootstrap` 二次 `shutdown()` 在 `confirmQuiet` 超时返回 false 时仍承诺 `timedOut:false`；`retireGeneration` 换根时未 abort 旧 `AbortSignal`，旧代派发集合强引用与旧根回填取消缺失；换根误调用 fiber 级共享 `aiBridge.close()` 会中止正在进行的图片识别；后台（默认异步）重建完成后缺主线程 `broadcast('question','rebuild')`。
- `lifecycleLog` 裁剪以 `safeReadFile` 读到的头部截断内容当尾部，超 900k 字符的遗留日志会丢最新事件并写回坏哨兵行；`dataGate` 单飞等待者未检查取消/代次；`confirmQuiet` 二次关闭返回值语义不一致。

### 1.3 前端发现

- 跨源检索 `/search/providers` 结构化错误分支 `setChoices(null)`，随后 `choices.length` 使整个面板进 ErrorBoundary；provider 清单加载失败无可见重试。
- 错题本内嵌补录/撤销只刷新本地批次台账，不刷新父级 `/wrong` 列表与统计；错误/成功消息无 `aria-live`/status 语义；`pool-practice` 判分错误使用 `role="alert"`，与 UI-GUIDE 的「role=alert 仅 ErrorBoundary」契约不符。
- 题库管理配置草稿被 2s 轮询/动作后 `load()` 覆写；`post()` 开头即清空 `busyKey`，安装/更新/删除按钮无禁用加载态，可重复发包。
- 学习计划 `POST /progress` 无结构化错误检查与失败反馈；`loading` 守卫每次重取都把整页日历闪回 `<KgLoad/>`；弱依赖 `/progress` 请求失败会显示成「进度未记录，按第1天」。
- 申论列表/材料/评分请求无代次/Abort/卸载守卫与结构化错误分流（审计线新发现，本轮未完成完整修复，保留 BACKLOG）。
- 图谱物理退化/若干可点 div 键盘可达性、Lightbox 焦点治理、非致命错误提示的无障碍通告覆盖不完整（既有 BL-UI-13/BL-AUDIT-07 边界）。

### 1.4 生命周期/性能发现

- 同模块重挂载订阅丢失、换根旧信号不 abort、异步重建漏广播、`aiBridge` 跨根误关、`dataGate` `inflight` 早失败锁死、`lifecycleLog` 头部截断误当尾部、`confirmQuiet` 超时语义不一致；均已小范围修复或补测。
- 大库/重图冷查询、启动峰、真实 Host 热重载压力与桌面升级仍属 BL-PERF-09 / BL-LIFE-11 保留边界，未把静态审计当压力认证。

## 2. 本轮实际落地修复

### 2.1 数据一致性：错题 JSON↔库↔统计

1. `POST /api/progress {reset:true}` 在清 JSON 错题本后，同队列显式 `clearWrongBook(wsKey)` 清该 ws 错题库镜像，避免 `/api/wrong` 库优先仍返回旧行而 `/api/stats` 读取 JSON 显示 0 的分裂。隔离真实 HTTP 复现：修复前重置后 `/api/wrong` 仍 `tier=db dbRows=1`；修复后 `tier=db 0 条`、writeQueue `healthy:true`。
2. 在线答错、补录、模考三类入本触发 300 容量淘汰时，除逐条删除被淘汰 sig 外，再按最终 JSON 保留集合清理该 ws 库中不在保留集的残留错题镜像（幂等、只该 ws）；`kgTrimWrongBook`/新增 `kgDroppedWrongSigs`/每 progress 的 `keptWrongSigs`、`droppedWrongSigs` 统一承载显式语义，普通镜像仍保持纯增量不按快照差集删库。
3. 补录、在线、显式移除与 reset 的库侧清理均经 `store.enqueueWrite`（或 core 的 `writeLatest`）携带当前域写 owner 入队，保持与旧镜像同队列且在镜像之后执行。
4. 在线接管补录旧错题时，UPSERT 仍保留历史标记防旧快照洗掉；仅显式在线接管触发的 UPDATE 同时清 `origin_batch=NULL, historical=0`，使库行与 JSON 的 `historicalOnline/fromJson` 一致。

### 2.2 增量指纹与跨源/同源合并

1. 新增 `adapters/poolSourceFingerprint.ts`：默认源指纹改为递归目录树元数据指纹（`tree-v1:<hash>:files:dirs`，文本/数据文件记录相对路径+size+mtime，媒体记录路径集合，跳过 `.git`/符号链接），修复「只读源根目录 mtime」在 NTFS 原地修改深层子文件不刷新的漏判。实测真实上游约 14 个源总耗时约 1.4s（worker 内摄入期），并保持源自定义指纹优先。
2. 统一跨源归并回填：新增共享 `backfillMergedQuestion(db, canonicalId, q)`，`upsertQuestionBundle`、naoku、xingcezhenti 三个内容指纹归并入口统一调用；只填空位，补齐主行缺失的 `fp/kadian/reasoning/fastest/pitfalls/mother/doubt/group_material/group_material_no/material_ref/images/paper/region/year/seq/n_paper` 并重算 `has_image`。避免后到源材料/图片丢失，也不覆盖主行已有正文。
3. `backfillContentFpFamilies` 增补 `images` 家族回填（JSON 数组非空；空家族默认 `[]` 不回写空串），两次调用幂等。naoku 主行插入后/归并后均保持只投共享实现；移除 naoku 内联重复 SQL 后旧 `SMOKE-MAT-04` 改按共享函数与调用意图更新。
4. 补录/归并/撤销相关 9 项 `audit09-quality-closure` 回归通过；`kgNormalizeOptions`/图片证据/旧静态守卫均绿。

### 2.3 快照与数据根隔离

1. `paperData.buildPaperIndex(repoRoot, force, dataDir?)`、`prewarmPaperIndex(repoRoot, dataDir?)` 支持显式 dataDir；HTTP bootstrap prewarm 与域摄入均传 `DATA_DIR`；workerData 携带真实 dataDir。`aggregateIndex` 写入 `sourceHash = tree:<sha1(相对路径|size|mtime)>`，读取快照时同时校验 schema、root 归属与 sourceHash；旧无 sourceHash 快照失效重建（首次重建后加指纹）。
2. `huasheng13` 索引摄入调用 `buildIndex(corpusDir, { dataDir })`，不再让生产快照默认落到 `cwd/data`；运行时 `methodologyTrace` 的 snapshot 路径与写入隔离数据根一致。旧 `paper-snapshot-root` 与 `huasheng13-runtime` 在有知识/题库数据的自有隔离副本上通过。
3. 说明：工作区 `data/.paper-index.json` 被历史测试以临时 root 污染的旧快照不属于包提交（`data/` 下快照在 gitignore），本轮未清理现有工作区数据文件，只保证新构建/新快照不再写错根；清理留给受控维护/测试环境。

### 2.4 HTTP/装配/生命周期

1. `http.ts` 抽出幂等 `wireDataEvents()`，`buildDomains()` 每代开始时重新 `bindCache(kgCache)` 并注册三个本地快照订阅者（`subscribeDataEvents` 按 name 幂等），修复同模块 `shutdown()` 后重挂载订阅永久丢失；换根时显式 `oldScope.abort('数据根更新')`，避免旧 signal 永不中止与 `liveDispatchers` 强引用泄漏。
2. `retireGeneration` 的 `rebuild/bridge` 仅在最终卸载（`recycle=true`）时关闭共享 `aiBridge`，换根仅关闭旧域 poolApi；后台异步重建完成且未取消、未 abort 后补发主线程 `broadcast('question','rebuild')`，并保留同步分支的 aborted 守卫；与 `invalidateMain` 同源。
3. `dataGate.ensureDomain` 任务 IIFE 先 `await Promise.resolve()` 再开始同步快路径，确保 `inflight.set` 先于任何 settle，修复 `poolDb` 未就绪快失败遗留已 settled promise 永久锁死；单飞等待分支与外层 await 分支均检查 epoch/canceled 并返回 ingested:false。
4. `httpBootstrap` 独立端口 `owned.retired` 二次 shutdown 以 `confirmQuiet` 结果返回 `timedOut: !closed`，不再 false 成功；软失败响应（含 error/ready:false/fallback:true 的 200 JSON）强制 `Cache-Control: no-store`，避免错误/未就绪缓存 30s。
5. `httpMedia.dispatchMediaEndpoint` 新增可选 `method` 参数与 GET-only 守卫（HEAD 也不作为媒体执行），四个媒体端点非 GET 返回结构化 405 `METHOD_NOT_ALLOWED`；两条 Bootstrap 通道传入 `req.method`。

### 2.5 业务/检索/图预算/适配

1. `paperApi`：域已就绪（`domainReady('paper').ready`）时 `/api/papers` 筛选无结果与 `/api/essay/list` 空题型返回 `ready:true` 正常空集，不触发重复 ensurePaper；`/api/paper`、`/api/paper/exam/start|submit`、`/api/essay/grade|article` 引用的 id 在已就绪域不存在时返回结构化 `BAD_REQUEST` `notFoundPaper`，不伪装「未入库」；真正未就绪仍保留 notReady/hint/ingesting。
2. `searchRegistry` 信封保留 error/code/retryable/hint/degraded/aborted；huasheng13 provider 优先 `handleAsync`（同主链按需摄入）；`search()` catch 返回结构化内部错误而不静默空结果；`searchMany` groups 透传失败/降级元数据；`SearchEnvelope` 类型补可选字段；前端 `unifiedGroupStats` 与 `renderUniStats` 对错误组显示「暂不可用」和提示。未知 provider 既有空信封契约保留。
3. `poolApi /api/pool/graph`：`limit` 统一夹到 [1,800]，有 `node` 的 BFS 也受全局节点上限与 `maxEdges=min(2000,limit*2)` 约束；查询先把每父剩余额度传入 SQL LIMIT；节点数预估超限时停止并置 `truncated:true`；返回 `limit/maxEdges` 供解释。
4. 秋招适配器：新增 `svgToSafeDataUri`（拒 script/foreignObject/iframe/object/embed/style、on* 属性、javascript:/data:text/html/外链、超长 SVG）；选项 SVG 转 safe data 图，并在有文本时与文本拼接保留二者；顶层 `q.svg` 作为可渲染图加入题面 Markdown 图因子；`materialHtml→group_material`、`materialTitle→material_ref` 与 HAS_MATERIAL 关系；原字段整对象写 `source_extras`；`contentFingerprint` 为 `data:image/svg+xml` 引入基于内容哈希的 `svg:` 因子，使仅顶层 SVG 不同的题不误并。

### 2.6 前端体验与契约

1. `plan-view`：跨源检索 provider 清单加载失败保持 `choices=[]` 数组不变量并显示错误 + 重试，且明确仍可检索全部源；`run` 保护不变。
2. 学习计划：明增加 `dayErr/dayOk` 状态与 `role=status aria-live=polite` 提示，`POST /progress` 检查 `r.error`/catch 并可见重试；`loading && !dApi` 才整页 `<KgLoad/>`，刷新进度保留已有页面。
3. `study-wrongbook`：`KgHistoryImport` 新增 `onChanged` 回调，补录/撤销成功通知父级 `setWbTick` 重取 `/wrong`；消息区 `role=status aria-live=polite`。
4. `repos-view`：新增 `cfgDirtyRef`，仅非 dirty 时才由 `load()` 同步配置草稿，防止轮询/动作覆写用户输入；成功保存 `/repos/config` 清 dirty；`post()` 改 finally 清 `busyKey`，安装/更新/删除在同一请求中禁用并防重复，批量安装也参与 busy。
5. `pool-practice`：判分错误提示改 `role=status aria-live=polite`，不违反 UI-GUIDE 的 alert 仅 ErrorBoundary 契约。
6. `client.tsx` TabHome：`/api/stats` 响应用 `r.json().catch(()=>null)` 并排除 error 对象，避免非 JSON/错误对象崩渲染。

## 3. 回归与测试边界

- 新增 `tests/unit/audit09-quality-closure.test.mjs`（9 项）：重置/裁剪/在线接管的库一致性；默认源指纹深层文件变更/.git 噪声隔离/自定义优先；四个媒体端点 GET 200 失败 404 vs POST/DELETE 405；跨源归并回填只填空位与图片标志/家族回填幂等（含空图 `[]`）；秋招顶层 SVG/安全清洗/材料/原字段/指纹不碰撞；paper 快照 dataDir 隔离与同 root 内容变更失效重建。
- 双向更新旧静态守卫：`SMOKE-MAT-04` 改锚共享 `backfillMergedQuestion`；`client-arch` 的预热接线断言改为显式 `needDeps().dataDir`。
- 定向实跑（隔离数据根/上游只读）：服务端生命周期 4 文件 43/43；HTTP/安全/客户端架构/UI 回归 7 文件 112/112；paper/search/graph 定向 40/40；`kgdb-runtime`+审计 09 于自有全量副本 18/18；另有 `client-arch` 58/58、`domain-ingest-worker` 3/3、`unified-layers-runtime` 15/15 等。
- 全量与沙箱最终输出见 §4（以本轮收尾实际日志为准）。

## 4. 实跑证据与边界

### 4.1 构建与全量回归

- 构建：`tsc` 0 error；`bundle-client` 75 模块 → 1011.9 KB；`assert-combo` OK。
- 全量：`npm run test:all`（隔离 `KG_DATA_DIR=_tmp\data12-verify\iter6-testroot`、只读 `KG_REPOS_DIR=...\data`、自有 `DSH_HOME`）退出码 **EXIT=0**：构建 + Loader 入口 **21/21** + Vitest **172 passed (172)** 文件 / **1310 passed (1310)** 测试，耗时 **214.93s**；日志 `_tmp\iter17-test-all.log`。此前一轮 `iter16-test-all.log` 的 3 项失败（补录成功提示被父级刷新 loading 吞、旧静态插槽断言、SVG 选项 has_image 期望）均已修复/按新语义更新并回归（`iter16-3fail-fix.log` 25/25）。
- 专项回归：`tests/unit/audit09-quality-closure.test.mjs` 9/9（错题 reset 清库、300 容量淘汰库一致、在线接管双清、默认递归指纹深层敏感与 .git 噪声隔离、媒体端点 405、跨源归并只填空位、家族回填幂等且空图保持 `[]`、秋招 SVG/材料/原字段与指纹不碰撞、paper 快照 dataDir 隔离与 sourceHash 失效重建）；`tests/render/memory-repos` 10/10（补录成功反馈与不闪 loading）、`cycle-guards` 10/10、`question-image-evidence` 5/5、`kgdb` 14/14、`client-arch` 58/58、`http-cache-safety`/`http-transport`/`security-guards` 等 112/112；服务端生命周期 `audit04-rebuild-cancel`/`domain-ingest-worker`/`lifecycle-teardown`/`unified-layers-runtime` 43/43、`kgdb-runtime`+audit09 在预置副本 18/18、paper/search/graph 定向 40/40。
- 说明：第一次全量运行在空自有隔离库下 70 项失败来自未预置题库/知识语料（非代码回归）；随后用自有全量副本 + 只读上游重跑。最后一轮全量曾暴露 3 项（补录成功提示被父级刷新 loading 吞、旧静态插槽断言、SVG 选项 has_image 期望），均已修源码/按新意图更新并单测 25/25 回归，最终结果以 `_tmp\iter17-test-all.log` 为准。

### 4.2 隔离沙箱与真机只读核验

- 自有 rc2 CLI 沙箱（复用 `_tmp/data12-verify/iter6-sandbox/home`、profile `sb-kaogong-iter6` link 当前工作区、自有 `KG_DATA_DIR=_tmp/iter14-sandbox-data` 隔离副本、Web 19421/API 19422、只读上游 `..\data`）：探针 `ok:true`，pid 79732，首次就绪 37224 ms（新代码冷加载，较上轮 5.6s 慢，仅记录不隐藏），83 端点/6 工具/16 视图；history/search 91ms 2 条；pool/search 73ms 3 条 fts5-trigram；unified 346ms 30 条（5 组）；huasheng13/trace indexed true/source db/degraded false/allDeclared true；tuxing/cats 354 题 13 类；POST /api/pool/review {}→400 BAD_REQUEST；缺参 /api/huasheng13/doc→400 有 error+hint；跨站写→403；自有 PID/端口/副本；无 skipping/did not activate/uncaught；SIGTERM 后 101ms 进程消失、19421/19422 端口释放。证据 `_tmp/data12-verify/iter6-sandbox/evidence/iter08-sandbox-probe.json`、日志 `_tmp/iter17-sandbox-probe.log`。
- 真实宿主只读复核：`127.0.0.1:8400/api/status` 仍返回 `app=dsh-kaogong version=1.57.0 pid=71000`，capabilities 83/6/16；其 `trace` 仍返回旧构建 `Cannot read properties of null (reading 'raw')` 错误，说明本轮开发修复只在隔离沙箱/开发构建生效，**未部署到主力、未升级真实宿主/桌面壳**。真实库 `C:\Users\86156\.dsh\kaogong\.kaogong.db` `Length=1519247360`、`LastWriteTime=2027/1/1 14:17:52` 未变。
- 说明：本轮未清理工作区旧测试污染的 `data/.paper-index.json`（非包内受跟踪文件）；新构建写入自身 `DATA_DIR` 的 dataDir 路径，不再落 `cwd/data`。当前源码目录的 `src/adapters/poolSourceFingerprint.ts` 为新增，全量测试已计入 172 文件。

### 4.3 保留未闭环项（如实）

- 同源同 canonical 的上游修订更新（答案/题面/解析勘误）与删题/改名源级回收、派生遗漏：本轮未改共享 UPSERT 跨源合并语义中的同源更新策略，避免误清用户态/破跨源合并；后续需设计明确版本策略与事务对账。
- `putRelation`/`putQuestionSource`/`putAnalysis`/`putAsset` 失败的显式计数与错误注入门控、naoku 逐题孤儿出处兜底：仍待下轮系统性整改（本轮只修直接影响且可隔离验证的部分）。
- 方法论 >64KB 文档截断透明化与运行期 orphan/errors 完整性：保留。
- 申论列表/材料/评分请求竞态与结构化错误、若干键盘可达点/Lightbox 焦点/暗色硬编码色/全 UI 可访问性矩阵、部分内核/排程极端数值边界（非有限权重、布尔时间戳）：保留并按 BACKLOG 管理。
- 换根/同模块重挂载的订阅、异步重建广播、dataGate 早失败锁死、paper readiness、search 错误、graph BFS 预算等本轮已修并有定向回归，但**真实桌面升级/NSIS/全宿主矩阵/大库压力/重图渲染**仍未认证，BL-LIFE-11/BL-PERF-09/BL-AUDIT-07 边界不变。
