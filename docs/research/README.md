---
title: dsh-kaogong 研究文档索引（docs/research/）
status: current
updated: 2027-01-02
---
# dsh-kaogong 研究文档索引（docs/research/）

> 中文思维 · 数学模型/数据结构/算法 → 语言/学习场景启发 → 代码落地 → 验证方式
> 全部研究均有本仓库真实代码落地（文件:行号可定位），杜绝空谈；与 `.cycles/cycles/cycle-19/` 的任务清单联动闭环。

## 阅读矩阵（按需求选路）

> 更新日志：**[44 · LIFE-03 有界生命周期与资源收尾](44-LIFE-03有界生命周期与资源收尾.md)** 记录插件卸载/升级、多代写队列与事务、端口/worker/子进程和取消边界。AUDIT-04/05 及后续 v1.55.1 已发布；LIFE-03 当前仅合入开发线，验收与未认证范围见研究 44。未完成项登记于 [BACKLOG](../agents/BACKLOG.md)。
>
> **v1.58.1 补丁 · WAL 写事务锁升级修复**：[78 · WAL 写事务锁升级失败与 BEGIN IMMEDIATE 修复（BL-AUDIT-11）](78-迭代IX-WAL写事务锁升级失败与BEGIN-IMMEDIATE修复.md) 回灌 develop push CI 暴露 `audit09` reset 用例写队列偶发失败；定位 SQLite WAL 下 deferred `BEGIN` 先读后写升级锁立即 SQLITE_BUSY（不遵守 busy_timeout），写事务根统一 `BEGIN IMMEDIATE`（含 withTx/withTxAsync/rebuild 清库/回填/补录批次），补真实双连接并发回归 3 项；已发布 v1.58.0 不改写，按 v1.58.1 前滚。
>
> **迭代 IX：修订闭环、日志尾部与前端请求归属**：[77 · 迭代 IX 修订闭环、日志尾部与前端请求归属](77-迭代IX修订闭环、日志尾部与前端请求归属.md) 共享 UPSERT 后仅同 `source_id` 用非空入站值修订可变题面/答案/解析/指纹、跨源仍只填空位（直写源同口径）；生命周期日志改从文件尾读完整行、过滤损坏 JSON、临时文件+rename 原子保留最新 300 条；申论列表/材料/评分独立请求槽+Abort/卸载取消/结构化错误与重试；专项刷题抽题 Abort+代次+异常可见、重答按题键去重不重复累加 done、考点深链卷分母修正；同源删题回收、写入失败门控、方法论截断/孤儿与全矩阵认证保留 BACKLOG。
>
> **迭代 VIII：全链路质量审计与跨层守卫闭环**：[76 · 迭代 VIII 全链路质量审计与跨层守卫闭环](76-迭代VIII全链路质量审计与守卫闭环.md) 四条只读审计（数据/算法、服务端/安全、前端/可访问性、生命周期/性能）加主线隔离实证：修复错题重置/300 淘汰/在线接管的 JSON↔库↔统计一致、默认源递归指纹、媒体端点 405、跨源归并统一回填、秋招顶层 SVG/材料/指纹、paper/huasheng13 快照数据根隔离与 sourceHash 失效、同模块重挂载缓存订阅重绑、换根旧 token abort、异步重建广播、dataGate 早失败 inflight、paper 空筛选/404 语义、统一检索错误透传、pool graph BFS 预算、补录父级刷新、repos 草稿保护等；跨源/同源更新边界、错误注入门控与全矩阵保留 BACKLOG。
>
> **迭代 VII：数据流向、完整性与用户体验闭环**：[75 · 迭代 VII 数据流向、完整性与用户体验闭环](75-迭代VII数据流向完整性与用户体验闭环.md) 系统梳理外源→适配→清洗→统一库→后端→接口→前端；补齐 naoku 原子投影/指纹/增量不跳空、跨源指纹归一、关系/出处/解析版本合并目标与幂等悬空清理、事务单回滚、镜像纯增量与删除队列、补录撤销/身份、模考统计/错题、HTTP 断连 400、生命周期超时/线程启动窗/同根刷新、以及图推/判分/弱依赖/检索竞态/方法论视图回归。
>
> **迭代 VI：方法论白盒、字段形状与上游漂移治理**：[74 · 迭代 VI 全仓闭环审计与方法论白盒修复](74-迭代VI全仓闭环审计与方法论白盒修复.md) 修复 `methodology/trace` 拆分遗留的 `idx.raw` 误读（首调抛错/白盒字段恒失真），统一 `poolSources` 上游地址到 `REPOS_META`，为 `BL-DATA-07` 落地 CI 固定 commit SHA 检出与 huasheng13 漂移容错断言；续篇把 `/api/history/search` 迁受管只读 worker，并修 7 处字段错位（考点芯片/补录台账/知识检索摘要/工具 gaps/单题题号/大作文维度/图谱预置布局）与错题最近作答 `last_user_answer` 持久化，附自有 rc2 CLI 沙箱实测。
>
> **升级退出专题**：[65 · 升级退出异常与真实收尾闭环](65-升级退出异常与真实收尾闭环.md) 分开核对桌面外壳 `requireGraceful` 三条件、Host 5 s 硬退出、插件预算与大小库/WAL 实测；给出 `setImmediate` 延迟关库不安全的依据及 `ownedWorker` 结果/退出分离约束。
>
> **GitHub HTTPS 专题**：[66 · GitHub HTTPS 连接与克隆传输治理](66-GitHub-HTTPS连接与克隆传输治理.md) 复现 github.com:443 超时与 HTTPS 镜像可达差异，以项目内隔离 HTTPS Git 策略、预算、错误码与 staging 提升贯穿题库下载；开发者 SSH remote 不进入下载子进程。
>
> **rc5→rc2 升级沙箱专题**：[67 · rc5→rc2 沙箱退出对照与包级升级验证](67-rc5到rc2沙箱退出与包级升级验证.md) 以官方 rc5 Host 同款 IPC 做无/有考公项目三组成对退出对照，并在独立 CLI 包沙箱核对 rc2 实际启动和考公 1.56.1 加载；不替代桌面 GUI 升级验收。
>
> **桌面升级主线程阻塞专题**：[68 · 桌面升级停机主线程阻塞取证与修复边界](68-桌面升级停机主线程阻塞取证与修复边界.md) 把启动真题卷预热与统一池统计/健康快照迁出 Host 主线程，给出前后隔离实测、真机报错证据边界与仍待迁移的抽题/topics 阻塞清单。
>
> **全仓质量与抽题热路径专题**：[69 · 全仓质量审计与抽题热路径有界查询](69-全仓质量审计与抽题热路径有界查询.md) 记录本轮抽题带图窗口/多源权重/材料组懒缓存/rowid 单选物化过滤与回归修复，保留真实桌面升级、SRS/topics 同步剩余与 has_image/kgimg 口径不一致等边界。
>
> **审计遗留闭环 II 专题**：[70 · 审计遗留异步只读闭环与题目图片证据](70-审计遗留异步只读闭环与题目图片证据.md) 接续研究 69，把兼容练题/SRS/首次专题聚合并入受管只读 worker 与缓存代次，追溯并修复选项 HTML 与通用 `has_image` 题面证据/存量后台回填；保留其余同步冷查询、真实桌面升级（BL-LIFE-11）与全矩阵认证（BL-AUDIT-07）边界。
>
> **池查询异步化与模型健壮性专题**：[71 · 统一池检索抽题异步化与排程模型健壮性](71-统一池检索抽题异步化与排程模型健壮性.md) 接续研究 70，把统一池 `/api/pool/questions`、`/api/pool/search`、`/api/data-domains` 迁至受管只读 worker，修入参 count/requested/capped、搜索真实引擎/降级标记与排程脏画像/错题审计隔离，并保留真实桌面升级、轻查询/启动残余与未认证范围。
>
> **迭代 V：惰性激活与隔离回归专题**：[73 · 迭代 V 惰性启动副作用加固与隔离回归清理闭环](73-迭代V惰性启动副作用加固与隔离回归清理闭环.md) 针对研究72误导入事故将 http装配的迁移/建域/日志sink延后到显式 beginMount/start/attach 激活，保留 idle shutdown 释放已有DB/worker资源，新增带自有临时根的子进程行为回归；修复测试夹具异步清理漏 await 的错题残留，最终全量绿。只读发布门槛显示真实升级/全矩阵/残余性能未闭环且未提交，**未执行 PR/合并/发布**。
>
> **迭代 IV：启动归因与题库响应式反馈专题**：[72 · 迭代 IV 启动阻塞归因、迁移诊断异步化与题库响应式错误处理](72-迭代IV启动阻塞归因、迁移诊断异步化与题库响应式错误处理.md) 分段量度启动并纠正 worker fs 采样误读，`/api/pool/migration` 诊断迁受管只读 worker；题库检索/抽题把 HTTP 200 结构化错误、可重试降级及服务端空集 hint 作为可见 `aria-live` 反馈，请求槽取消防迟到旧结果并附真实引擎信息；**§0 重要更正**：一次未设 `KG_DATA_DIR` 的模块导入探针误触发真实库2项迁移写入；该探针的教训、只读影响证据与未擅自回滚处置见报告。保留部分冷查询、启动冷态峰、真实桌面升级与全矩阵认证边界。
>
> **生命周期前序**：[44 · LIFE-03 有界生命周期与资源收尾](44-LIFE-03有界生命周期与资源收尾.md) 记录 worker 结果与真实退出分离、同步/异步取消与关闭账本；其当前状态与升级专用验收以研究 65/68 为准。

| 你想理解… | 读 | 核心模型 | 代码落点 | 终态 |
|---|---|---|---|---|
| 出题优先级/重要性怎么算 | [01-PageRank幂迭代与知识点优先级.md](01-PageRank幂迭代与知识点优先级.md) | PageRank d=0.85 幂迭代 | `graph-analytics.ts:80` | ✅ 已落地 |
| 方法论检索为什么准 | [02-BM25与中文双粒度检索.md](02-BM25与中文双粒度检索.md) | BM25 k1=1.2 b=0.75 + bigram | `huasheng13.ts:56` | 🟡 部分落地 |
| 错题怎么排下次复习 | [03-五箱SRS与遗忘曲线.md](03-五箱SRS与遗忘曲线.md) | 五箱 SRS + 遗忘曲线 | `srs.ts` | ✅ 已落地 |
| 知识地图为什么好看 | [04-力导向布局与知识地图.md](04-力导向布局与知识地图.md) | FR 力导向 k=√(area/V) | `graph-physics.ts` | 🟡 部分落地 |
| 缓存/并发怎么不失控 | [05-LRU环形缓冲与代际令牌.md](05-LRU环形缓冲与代际令牌.md) | LRU/环形/代际令牌 | `http.ts:326` `paperData.ts` | 🟡 部分落地 |
| 哪些能力牵一发动全身 | [06-中介中心性与社区发现.md](06-中介中心性与社区发现.md) | Brandes/标签传播/并查集 | `graph-analytics.ts:106` | 🟡 部分落地 |
| 数据为什么不会写坏 | [07-内容寻址与原子写与Merkle.md](07-内容寻址与原子写与Merkle.md) | sha1 寻址/tmp+rename/Merkle | `dataRoot.ts:42` | ✅ 已落地 |
| 白盒面板的数字怎么读 | [08-遥测分位数与控制带.md](08-遥测分位数与控制带.md) | p50/p95/WE 规则 | `http.ts` 遥测域 | ✅ 已落地 |
| 参考插件学到了什么 | [09-参考插件技巧实证清单.md](09-参考插件技巧实证清单.md) | dsh-ops 12 条 + dsh-context 7 条 | 各处（表内✅） | ✅ 已落地 |
| 图上的粒子在表达什么 | [10-流动语义与桑基思维.md](10-流动语义与桑基思维.md) | 流网络守恒律 | `graph-physics.ts:18` | 🟡 部分落地 |
| 多库题怎么统一检索/选模型 | [11-统一存储与模型自选架构.md](11-统一存储与模型自选架构.md) | canonical_id + FTS5 trigram + provider/model 路由 | `adapters/naoku.ts` `adapters/tuxing.ts` | 🟡 部分落地 |
| 刷题能不能跨题库/怎么不偏斜 | [12-统一题目池与多源抽题.md](12-统一题目池与多源抽题.md) | 跨仓 qid 身份 + 分层加权采样 | `adapters/repoData.ts` `adapters/naoku.ts` | ✅ 已落地 |
| 题库和关系怎么统一入库 | [13-kaogong-db统一知识库.md](13-kaogong-db统一知识库.md) | 统一边表关系 + 可重建派生库 | `adapters/naoku.ts` `server/http.ts` | ⚠️ 历史快照 |
| 什么算本项目内核/边界在哪 | [14-内核边界契约.md](14-内核边界契约.md) | 四层依赖 + 六条不变量 | `adapters/repoData.ts` `server/http.ts` | ⚠️ 历史快照 |
| **四篇怎么合起来做** | [15-全局整合分析.md](15-全局整合分析.md) | 统一口径 + 单条主线 + 一致性核对 | 全部 `src/**` | ⚠️ 历史快照 |
| 题库覆盖到底全不全 | [16-题库覆盖审计.md](16-题库覆盖审计.md) | 16 仓库 × 摄入矩阵 | `adapters/poolSources.ts` | 🟡 部分落地 |
| 白盒面板的性能数字归因 | [17-性能研究白盒面板.md](17-性能研究白盒面板.md) | 分位数归因 + 优化路径 | `server/poolObservability.ts` | ✅ 已落地 |
| 研究怎么闭环回代码 | [18-研究迭代闭环T032T033.md](18-研究迭代闭环T032T033.md) | T-033 检索降权 + T-032 重建作业化 | `server/poolApi.ts` | ✅ 已落地 |
| 取题层怎么升级的 | [19-阶段2取题层升级.md](19-阶段2取题层升级.md) | 五维贯通 + 学习事件双写 | `server/srs.ts` `src/client/views/study-view.tsx` | ✅ 已落地 |
| 外源题库最后一公里 | [20-端到端打通与主题适配.md](20-端到端打通与主题适配.md) | 端到端链路 + 主题适配 | `src/client/views/**` | ✅ 已落地 |
| 跨源重复题怎么合并 | [21-跨源去重治理.md](21-跨源去重治理.md) | 内容指纹 + 来源全标记 + 解析多版本 | `adapters/poolUpsert.ts` `adapters/poolDb.ts` | ✅ 已落地 |
| 间歇假红怎么根治 | [22-IMG04间歇假红根治.md](22-IMG04间歇假红根治.md) | 概率补捞 → 确定性两级配额 | `adapters/poolDb.ts` `src/server/dataApi.ts` | ✅ 已落地 |
| issue 与分支治理怎么落地 | [23-GitHub开放issue分析与分支治理.md](23-GitHub开放issue分析与分支治理.md) | gitflow 血缘嫁接 + PR #7 | `docs/agents/BRANCHING-STRATEGY.md` | 🟡 部分落地 |
| 纸质补录为何「好像没实现」 | [2026-11-14-issue3-history-import-gap.md](2026-11-14-issue3-history-import-gap.md) | 搜索三通道 + 随机抽样失效根因 | `adapters/paperData.ts` `src/server/historyApi.ts`  | ✅ 已落地 |
| issue #1/#2/#3 关闭核对 | [2026-11-14-issues-1-2-3-implementation-audit.md](2026-11-14-issues-1-2-3-implementation-audit.md) | 实现全量核对审计 | 全部 `src/**`  | ✅ 已落地 |
| **统一架构的数学模型总纲** | [25-统一架构的数学模型与数据结构.md](25-统一架构的数学模型与数据结构.md) | canonical 身份 + 统一边图 + 租户分区 + 新鲜度单调闸门 + 四维缓存键 | `poolDb.ts` `kernel.ts` `cache.ts` `poolObservability.ts` | 🟡 部分落地 |
| **v9 统一架构（六层收敛）** | [26-统一架构数学模型v9.md](26-统一架构数学模型v9.md) | 域五元组 + 检索信封 + 键空间·失效图 + 配额函数 + 权威库·镜像 + 视图注册表 | `shared/domains.ts` `server/dataGate.ts` `server/cache.ts` `server/dataEvents.ts` `shared/kernel.ts` `server/reviewStore.ts` `client/view-registry.ts` | ✅ 已落地 |
| **v9 数据层库表设计** | [27-数据层库表设计v9.md](27-数据层库表设计v9.md) | 派生/用户/控制三分组 + 26 表设计依据 + 7 条迁移纪律 + 3 条扩展路径 | `shared/storage.ts` `adapters/poolDb.ts` `server/reviewStore.ts` | ✅ 已落地 |
| **架构收敛实施账本** | [24-架构收敛实施账本.md](24-架构收敛实施账本.md) | cycle-49~59 收敛任务逐条账本（做什么/落点/验证） | 全部 `src/**` | ⚠️ 历史快照 |
| **前端现代化与组件架构重构研究** | [28-前端现代化与组件架构重构研究.md](28-前端现代化与组件架构重构研究.md) | emoji 三口径 + 规范审计（React/TS/DSH）+ 质量属性 + P0/P1/P2 优先级 | `src/client/**` | ⬜ 方案型研究 |
| **兼容性判定源与度量口径治理** | [29-兼容性判定源与度量口径治理.md](29-兼容性判定源与度量口径治理.md) | 判定源唯一性 + 只设下界策略 + 截断三件套不变式 + 健康度去时间维度 | `package.json` `server/http.ts` `server/poolPaper.ts` `client/views/obs-view.tsx` | ✅ 已落地 |
| **虚假承诺治理** | [30-虚假承诺治理.md](30-虚假承诺治理.md) | 承诺可证伪判据（retry∧visible∧manual）+ 指数退避无抖动 + 错误分类不空转 | `client/hooks/useAutoRetry.ts` `views/{repos,graph,huasheng13}-view.tsx` | ✅ 已落地 |
| **图推选项图可恢复性判定** | [31-图形推理选项图可恢复性判定.md](31-图形推理选项图可恢复性判定.md) | 互信息 I(s;c)≈0 证明题干不可作对齐键 + 分类降级消误报 | `client/views/study-view.tsx` `adapters/poolDb.ts` | ✅ 已落地 |
| **SRS 统一池化研究** | [33-SRS统一池化研究.md](33-SRS统一池化研究.md) | 五箱间隔数学模型 dueAt + 三读路径双源分裂取证 + 四期池化方案 + 16 条验收断言 | `server/srs.ts` `server/reviewStore.ts` `server/http.ts` `adapters/poolDb.ts` `shared/kernel.ts` | 🟡 部分落地（cycle-72：§1.1 间隔函数 + §4.1 P1 写侧同源 + 到期优先回炉已落地；P2/P3 切库读路径待办） |
| **分层子系统架构构想** | [34-分层子系统架构构想.md](34-分层子系统架构构想.md) | 五层职责映射（域/应用/基础设施/宿主适配/UI）+ 依赖 DAG + 耦合/内聚/影响半径 + 对账同源不变量 + 过拟合判据 | `shared/kernel.ts` `server/cache.ts` `client/view-registry.ts` `client/component-registry.ts` | 🟡 部分落地 |
| **研究落地审计与子系统协同架构** | [35-研究落地审计与子系统协同架构.md](35-研究落地审计与子系统协同架构.md) | 01–34 兑现度矩阵（16落地/11部分/2未落地/4漂移）+ 5 类漂移模式 + 15 子系统协同链路 + 功能性/非功能性质量属性评分 | `docs/research/**` `src/**` | ✅ 已落地 |
| **研究与落地闭环总览** | [36-研究与落地闭环总览.md](36-研究与落地闭环总览.md) | 终态四分类 + 4 类悬空断点治理 + 3 条新 BL 登记 | docs/agents/BACKLOG.md docs/agents/ROADMAP.md | ✅ 已落地 |
| **跨平台假红审计与 BL 实测决策** | [37-跨平台假红审计与BL实测决策.md](37-跨平台假红审计与BL实测决策.md) | 外部命令跨平台判据 + 图谱 6 档规模实测（stride 降级有效）+ 列表 739 行渲染 13.4ms | graph-physics.ts paperApi.ts 	ests/smoke/* | ✅ 已落地 |
| **性能实测基线** | [38-性能实测基线.md](38-性能实测基线.md) | 真机 9 端点 p50/max 取样（稳态全 ≤51ms）+ 长尾归因（topics 缓存命中 226→3ms、questions 冷路径 604ms 非稳态）+ 三条未测项诚实标注 | `server/poolTopics.ts` `server/cache.ts` `server/poolApi.ts` | ✅ 已落地（只记录实测，未测项显式标注） |
| **能力空转与截断透明化** | [32-能力空转与截断透明化.md](32-能力空转与截断透明化.md) | 空转机制识别（建成无消费方）+ 截断三件套（requested/capped/available）+ 中间层静默丢弃点 | `server/poolTopics.ts` `server/poolApi.ts` `adapters/repoData.ts` | ✅ 已落地 |
| **全栈审计与四项闭环修复（v1.52）** | [39-全栈审计与四项闭环修复.md](39-全栈审计与四项闭环修复.md) | 机器化三方对账（83 端点）+ 同源主通道漏记错误码 + 三处能力空转接线 + 图推分页可达性 + **被测试推翻的三个假设** | `server/telemetry.ts` `client/views/obs-parts.tsx` `client/search-unified.ts` `server/poolTuxing.ts` `server/tuxingApi.ts` | ✅ 已落地 |
| **阶段 A 闭环修复（v1.53）** | [40-阶段A闭环修复.md](40-阶段A闭环修复.md) | 三方对账接线（client:unused 3→1）+ 错误码可编程化（85→12，前端首次消费）+ 文档受管区渲染（数字不再手输）+ 元数据校准 | `client/views/pool-view.tsx` `client/components/primitives/KgState.tsx` `client/hooks/useApiData.ts` `shared/errors.ts` `scripts/docs/sync-readme-facts.mjs` | ✅ 已落地 |
| **数模/算法闭环审计** | [41-数模算法闭环审计.md](41-数模算法闭环审计.md) | 43 项数学核验（33 正确 / 6 真缺陷）+ 14 条缺口（P0×2 P1×4 P2×8）+ 能力空转 3 处 + 撤回 2 条被并发修复的误报 + 9 项诚实边界 | `shared/graph-algorithms.ts` `client/graph/graph-analytics.ts` `client/views/graph-view.tsx` `server/srs.ts` `server/poolApi.ts` `server/cache.ts` | ✅ 已落地（只读审计，未改源码） |
| **全栈闭环与 DSH 官方规范对齐（AUDIT-02）** | [42-AUDIT-02全栈对齐审计.md](42-AUDIT-02全栈对齐审计.md) | DSH 0.4 升级指南逐条核对（3 项 Cordis 变更零命中；tools.md exec.signal 真实缺口）+ 工具取消转发 82ms 收敛 + 4 个统一响应安全头 + UI-GUIDE 文档损伤修复 + 3 条恒真假绿守卫根治 | `src/host/index.ts` `src/server/httpTransport.ts` `src/shared/media.ts` `docs/agents/UI-GUIDE.md` | ✅ 已落地 |
| **AUDIT-03 深度闭环与发布对齐** | [43-AUDIT-03深度闭环与发布对齐.md](43-AUDIT-03深度闭环与发布对齐.md) | BL-SPLIT-03 naoku.ts 死代码清理（260→24 有效行）+ poolApi.ts 职责拆分（576→297，外提 poolProjection/poolSample）+ CI/Release workflow Node 22→24 对齐 engines.node（EBADENGINE 根治） | `src/adapters/naoku.ts` `src/server/poolProjection.ts` `src/server/poolSample.ts` `.github/workflows/ci.yml` | ✅ 已落地 |

| **UI-37 仓库管理目录浏览的代次与关闭归属** | [62-UI-37仓库管理目录浏览的代次与关闭归属.md](62-UI-37仓库管理目录浏览的代次与关闭归属.md) | 旧目录/错误回包重开已关闭抽屉或覆盖新仓目录；实例内代次+可取消signal绑定，关闭/切仓/重入/卸载拒旧写，保留正常下钻/上级 | `client/views/repos-view.tsx` | ✅ 已合入集成分支（AUDIT-04） |
| **AUDIT-04 全量闭环审计：答案裁决、数据投影与生命周期** | [63-AUDIT-04全量闭环审计.md](63-AUDIT-04全量闭环审计.md) | 人工裁决写用户态并统一生效；富选项归一；日历日同源；HTTP 默认拒绝缓存/严格状态；沙箱/热重载代次释放；非法回包拒写 | `adapters/questionReview.ts` `server/poolProjection.ts` `shared/kernel.ts` `server/httpTransport.ts` `host/index.ts` `client/views/pool-practice.tsx` | ✅ 已落地（集成分支） |
| **AUDIT-05 答案快照与视图生命周期的一致性** | [64-AUDIT-05答案快照与视图生命周期的一致性.md](64-AUDIT-05答案快照与视图生命周期的一致性.md) | 人工答案覆盖镜像/迟到入队/回读/判分，富选项跨端归一；单题/短卷/关闭取消生命周期与旧回包拒写 | `adapters/questionReview.ts` `adapters/poolProgressMirror.ts` `shared/kernel.ts` `server/reviewStore.ts` `server/httpCoreApi.ts` `client/views/pool-detail.tsx` `client/views/pool-view.tsx` `client/views/pool-practice.tsx` | ✅ 已落地（集成分支） |
| **升级退出异常与真实收尾闭环** | [65-升级退出异常与真实收尾闭环.md](65-升级退出异常与真实收尾闭环.md) | 安装包 `requireGraceful` 三条件 + dispose/退出/ack 分离 + worker 归属协议 + 隔离 SQLite/WAL 实测 | `server/ownedWorker.ts` `server/poolRebuild.ts` `adapters/poolWriteQueue.ts` `host/index.ts` | 🟡 开发线验证中 |
| **GitHub HTTPS 连接与克隆传输治理** | [66-GitHub-HTTPS连接与克隆传输治理.md](66-GitHub-HTTPS连接与克隆传输治理.md) | Canonical HTTPS + 镜像单次 url.* 重写 + 最小环境/预算/错误分类 + staging 提升与回收 | `server/githubTransport.ts` `server/gitHttpsRunner.ts` `server/repoManager.ts` `.github/workflows/ci.yml` | 🟡 开发线验证中 |
| **rc5→rc2 沙箱退出对照与按需域摄入 worker 修复** | [67-rc5到rc2沙箱退出与包级升级验证.md](67-rc5到rc2沙箱退出与包级升级验证.md) | 官方 rc5/rc2 收尾对照 + J 5s forceExit 实证 + 九轮原生采样 + 混版存储警告排除 + 真实规模首次入库 70,598 ms 阻塞与受管 worker 修复验证（1 ms） | `adapters/domainIngestWorker.ts` `server/dataGate.ts` `server/ownedWorker.ts` | 🟢 项目侧按需摄入阻塞已修；官方真装验收边界见文 |
| **桌面升级停机主线程阻塞取证与修复边界** | [68-桌面升级停机主线程阻塞取证与修复边界.md](68-桌面升级停机主线程阻塞取证与修复边界.md) | Host 宽限/ack 协议核对 + 预热 13,423→86ms 实测 + 池统计/健康迁只读 worker + 残余抽题/topics 同步路径审计 | `adapters/paperData.ts` `adapters/paperIndexWorker.ts` `server/poolSnapshot.ts` `server/poolSnapshotWorker.ts` | 🟡 开发线隔离通过；真机升级/残余同步路径待收尾 |
| **全仓质量审计与抽题热路径有界查询** | [69-全仓质量审计与抽题热路径有界查询.md](69-全仓质量审计与抽题热路径有界查询.md) | 带图补足有界随机窗口（要求真实 kgimg 占位）+ 局部多源权重 + 模块懒建有界材料缓存 + 无过滤 rowid 物化列过滤 + DTRAN-07 时序去抖 + rc2 CLI 打包运行与全量实跑 |
| **审计遗留异步只读闭环与题目图片证据** | [70-审计遗留异步只读闭环与题目图片证据.md](70-审计遗留异步只读闭环与题目图片证据.md) | SRS/兼容练题/首次 topics 受管 worker + 缓存代次 + 共用错题读源 + 选项 HTML 转 kgimg + has_image 题面证据与后台回填 + 隔离实测残余边界 |
| **统一池检索抽题异步化与排程模型健壮性** | [71-统一池检索抽题异步化与排程模型健壮性.md](71-统一池检索抽题异步化与排程模型健壮性.md) | poolQuestions/search/dataDomains 受管只读 worker + 统一 count 与搜索实际引擎/降级 + 脏画像/未分类错题审计隔离 + Hamilton 日配额守恒 + 真机只读边界 |
| **迭代 V 惰性启动副作用加固与隔离回归清理闭环** | [73-迭代V惰性启动副作用加固与隔离回归清理闭环.md](73-迭代V惰性启动副作用加固与隔离回归清理闭环.md) | http 导入不求值迁移/建域/日志；显式激活入口与 idle 清理不泄漏；自有临时根子进程回归；测试夹具 await 修复；发布门槛只读阻断 |
| **迭代 VI 全仓闭环审计与方法论白盒修复** | [74-迭代VI全仓闭环审计与方法论白盒修复.md](74-迭代VI全仓闭环审计与方法论白盒修复.md) | 方法论 trace `idx.raw` 字段错位修复；poolSources 上游地址 SSOT；BL-DATA-07 CI 固定 SHA + huasheng13 漂移容错 |
| **迭代 VII 数据流向、完整性与用户体验闭环** | [75-迭代VII数据流向完整性与用户体验闭环.md](75-迭代VII数据流向完整性与用户体验闭环.md) | 外源→适配→清洗→统一库→后端→接口→前端全链路审计与修复：原子投影/专属指纹/跨源指纹归一/关系与派生清理/事务单回滚/镜像与删除队列/补录身份撤销/模考闭环/HTTP 400/生命周期/前端竞态与错误透出 |
| **迭代 VIII 全链路质量审计与跨层守卫闭环** | [76-迭代VIII全链路质量审计与守卫闭环.md](76-迭代VIII全链路质量审计与守卫闭环.md) | 错题重置/淘汰/接管库一致；默认递归指纹；媒体 405；跨源归并回填；秋招 SVG/材料；paper/huasheng13 快照数据根隔离与内容失效；重挂载订阅/换根 abort/异步重建广播/dataGate inflight；paper 空筛选语义/统一检索错误/graph BFS 预算；补录父级刷新/repos 草稿与 busy/计划写失败反馈 |
| **v1.58.1 WAL 写事务补丁（BL-AUDIT-11）** | [78-迭代IX-WAL写事务锁升级失败与BEGIN-IMMEDIATE修复.md](78-迭代IX-WAL写事务锁升级失败与BEGIN-IMMEDIATE修复.md) | 回灌 develop push CI audit09 reset 写队列偶发失败（database is locked）；WAL deferred BEGIN 读后写锁升级绕过 busy_timeout；写事务根改 BEGIN IMMEDIATE + 真实双连接并发回归 3/3 + audit09 12 连绿 + 70/70 定向；v1.58.1 前滚 |
| **迭代 IX 修订闭环、日志尾部与前端请求归属** | [77-迭代IX修订闭环、日志尾部与前端请求归属.md](77-迭代IX修订闭环、日志尾部与前端请求归属.md) | 同源 canonical 非空修订/跨源只填空位/空值保护；lifecycleLog 尾部完整行+坏行过滤+tmp+rename 裁剪；申论列表/材料/评分请求槽与结构化错误/重试；刷题抽题取消与异常可见、重答去重统计、深链分母修正；保留边界见研究 77 |
| **迭代 IV 启动阻塞归因、迁移诊断异步化与题库响应式错误处理** | [72-迭代IV启动阻塞归因、迁移诊断异步化与题库响应式错误处理.md](72-迭代IV启动阻塞归因、迁移诊断异步化与题库响应式错误处理.md) | 分段量度启动与worker/main fs采样鉴别 + poolMigration只读worker同源 + HTTP200业务错误/忙碌降级/空集hint可见 + 客户端请求槽取消防倒灌 + 真实渲染/全量/清理证据 | `server/poolQuestions.ts` `server/poolSample.ts` `server/searchRegistry.ts` `tests/unit/pool-query-optimizations.test.mjs` | 🟡 开发线验证；真机升级、SRS/topics worker 与 has_image 回填未完成 | `adapters/paperData.ts` `adapters/paperIndexWorker.ts` `server/poolSnapshot.ts` `server/poolSnapshotWorker.ts` `server/poolApi.ts` `server/poolRebuild.ts` | 🟡 开发线修复与隔离验证；真机升级验收待复验 |

## 🏗 架构升级总纲（cycle-35 · 11~15 五篇合读）

**这五篇不是五个独立课题，是同一件事的五个面。读任何一篇之前，先读总纲。**

```
研究 14（分层原则）── 边界在哪
      ↓ 约束
研究 13（存储载体）── 事实源放哪、长什么样
      ↓ 支撑
研究 12（取题算法）── 怎么从事实源取题
      ↓ 复用
研究 11（模型接入）── AI 增强怎么用宿主模型
      ↑ 全部受
研究 15（整合分析）── 统一口径 + 单条主线 + 与真实代码的一致性核对
```

**统一口径（2026-11-18 统一，此前各篇自定、现已作废）**：

| 项 | 口径 |
|---|---|
| canonical_id 主键 | **qid 优先**（跨仓实测 327/327 一致）→ fp → sha256 兜底 |
| 存储层名 | **`.kaogong.db`**（`data/` 下，项目自有派生库） |
| 载体边界 | `.naoku.db` = **上游投影**（禁写自有表）；`.kaogong.db` = **自有派生物**（可全量重建） |
| 阶段编号 | **阶段 0-4**（统一主线，见研究 15 §1.2；各篇自定的 S/P/K 编号作废） |

**实施主线**：

| 阶段 | 内容 | 服务 |
|---|---|---|
| **0** | 基线固化（修既有失败 + 内核边界守卫先行） | 质量基线 |
| **1** | 存储层落地（schema + 摄入 + 关系 + 端点 + 视图） | 底座 |
| **2** | 取题层升级（多源分层抽题 + 五维标注贯通） | issue #5 |
| **3** | 检索层升级（统一检索 + 图推桥接） | issue #4 |
| **4** | 模型接入（ctx.llm 直连 + 模型自选 UI） | AI 增强 |

## 方法论约定（本目录所有文章共同遵守）

1. **五段式**：数学定义 → 本插件代码落地（文件:行号）→ 中文思维/语言场景启发 → 工程实践价值 → 验证方式（可运行的命令）。
2. **只写有落地的**：每个模型必须有仓库内真实代码位置与测试断言支撑——「方便验证与工程实践」是硬门槛。
3. **历史事故即教材**：v1.8 魔数塌缩 / cycle-14 争抢 / cycle-17 跨项目污染等事故在各篇「落地」段如实引用——**失败案例比成功案例更有教学价值**。
4. **语言场景启发服务于功能设计**：每篇的「场景启发」段必须能反推到某个 UI/算法决策，否则删。

## 更新流程

新增研究 = 本目录加一篇 + 本 README 阅读矩阵加一行 + smoke RDOC 守卫覆盖（`.cycles/cycles/cycle-19/任务清单.md` R-TEST-1）。
