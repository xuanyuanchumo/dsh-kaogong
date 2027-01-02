---
title: API 参考（端点清单由 manifest 自动生成，语义说明手写）
status: current
updated: 2027-01-02
---
# API 参考

> 所有端点前缀：宿主通道 `/kaogong/api/*`，独立端口通道 `/api/*`（两侧都接受带前缀路径）。
> 隔离参数：`?ws=<workspace>`（缺省为 `default`；服务端 slug+sha1-8 命名空间分文件）。
> 错误约定：业务性失败返回 `{error, code?, retryable?, hint?}` 且通常 **HTTP 200**（如 `POOL_NOT_READY`；UI 卡片级降级，不 5xx 冒泡）；**路由层** `BAD_REQUEST` → **400**（缺参/非法参数/非法 JSON/不完整请求体；AUDIT-09 起 `/api/paper` 等已就绪域的不存在卷 id 也返回结构化 `BAD_REQUEST`）、`METHOD_NOT_ALLOWED` → 405、`UNKNOWN_API` → 404、`PAYLOAD_TOO_LARGE` → 413、`FORBIDDEN_*` → 403；基础设施异常才 500。媒体端点仅接受 GET，非 GET 返回结构化 405；HTTP 200 的业务软失败/未就绪/fallback 响应强制 `Cache-Control: no-store`。统一检索信封与 groups 透传 `error/code/retryable/hint/degraded/aborted`。
> 路由准入：宿主同源通道显式 `auth: 'required'`（无凭证 401、恶意 Origin 403）；独立端口只绑 127.0.0.1，对可信本机来源/无 Origin 请求按需发 CORS 响应头，跨站写拒绝 403。请求体断开/Content-Length 不足一律 400 且不进入业务域。

## 〇、这份文档怎么保证不漂移

**端点清单是生成的，不是手写的。** 下面的「一、端点清单」整节位于受管区内，
两端由 `gen:endpoints:begin` / `gen:endpoints:end` 这对 HTML 注释标记圈定
（为避免本文档自身的示意文字被生成器误判为受管区，此处不贴完整标记字面量）。

| 命令 | 作用 |
|---|---|
| `npm run docs:api` | 重新生成受管区（改了 manifest 就跑） |
| `npm run docs:api:check` | 断言受管区与 manifest 完全一致；不一致 exit 1 |

**为什么改成生成**：2026-12-20 审计实测，本文件此前手写，头部停在「v1.15.0 · 60 端点」，
而运行时是 82 端点；§四「深度题库」整节还列着 **6 个已在 cycle-62 物理删除的 `/api/naoku/*` 端点**。
三道既有文档门（`check-docs` / `check-facts` / `gen-facts --check`）全绿——它们只校验「文档内数字自洽」
与「facts.json 是否随 manifest 更新」，**从不校验「文档是否描述当前代码」**（历史事故：v1.8 遥测口径假阳性、
cycle-18 影子端点、cycle-19 UI 壳混入对账，同一条纪律在文档侧的第三形态）。

手写部分保留在受管区**之外**：错误约定、SRS 语义、降级口径、三模式交互等「机器无法从 manifest 推出」的内容。

---

## 一、端点清单（自动生成）

<!-- gen:endpoints:begin 自动生成勿手改（npm run docs:api） -->
> 本节由 `npm run docs:api` 从 `dist/shared/manifest.js` **自动生成**，请勿手改。
> 真值来源与 `docs/facts.json` 同源；`npm run docs:api:check` 会断言本区与 manifest 完全一致。

**端点总数：83** · 工具：6 · 视图：16

### 核心信标与统计（7）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/status` | GET | 信标·状态 | ui:header · client:discovery · tool:kaogong_launch |
| `/api/banks` | GET | 题库清单(旧 SPA 已移除) | client:legacy-spa |
| `/api/modules` | GET | 模块索引(旧 SPA 已移除) | client:legacy-spa |
| `/api/stats` | GET | 学习统计 | ui:dashboard · ui:wrongbook |
| `/api/progress` | GET|POST | 进度 | ui:dashboard · ui:plan · tool:kaogong_ai_plan |
| `/api/capabilities` | GET | 能力矩阵 | ui:observability |
| `/api/workspaces` | GET | 命名空间清单 | ui:observability |

### 抽题 / 判分 / 错题本 SRS（5）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/questions` | GET | 抽题(含SRS) | ui:practice · ui:wrongbook |
| `/api/check` | POST | 判分+错题收集 | ui:practice · ui:wrongbook |
| `/api/wrong` | GET|POST | 错题清单/主动标记 | ui:wrongbook · ui:pool |
| `/api/wrong/remove` | POST | 错题移除 | ui:wrongbook |
| `/api/memory` | GET|POST | 专项刷题记忆 | ui:practice · ui:tuxing |

### 真题卷 / 专题 / 申论 / 配图（12）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/papers` | GET | 真题卷列表 | ui:papers |
| `/api/paper` | GET | 单卷详情(材料+题+答案) | ui:papers · ui:essay |
| `/api/topics` | GET | 专题聚合 | ui:topics |
| `/api/essay/list` | GET | 申论题目聚合 | ui:essay |
| `/api/essay/grade` | POST | 申论离线评分 | ui:essay · tool:kaogong_ai_essay_review |
| `/api/essay/history` | GET | 申论历史 | ui:essay · ui:dashboard |
| `/api/essay/article` | POST | 大作文分档评估 | ui:essay · tool:kaogong_ai_essay_review |
| `/api/paper-img` | GET | 题目配图服务 | media:papers · media:practice |
| `/api/kg-img` | GET | 题库占位配图服务(kgimg://) | media:richtext · media:practice · media:topics |
| `/api/paper/exam/start` | GET | 整卷模考开始 | ui:exam |
| `/api/paper/exam/submit` | POST | 整卷模考交卷 | ui:exam |
| `/api/paper/exam/history` | GET | 模考历史 | ui:exam · ui:dashboard |

### 深度题库（历史端点收敛后仅存配图）（1）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/naoku-img` | GET | 深度题库配图服务 | media:practice |

### 图形推理（4）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/tuxing/cats` | GET | 图形推理规律分类 | ui:tuxing |
| `/api/tuxing/list` | GET | 图形推理抽题 | ui:tuxing |
| `/api/tuxing/q` | GET | 图形推理单题详情 | client:unused |
| `/api/tuxing-img` | GET | 图形推理配图 | media:tuxing |

### 学习计划 / 检索 / 方法论入口（7）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/plan` | GET | 学习计划 | ui:plan |
| `/api/plan/schedule` | GET | 学习计划·智能排程 | ui:plan |
| `/api/search` | GET | 知识检索 | ui:search · tool:kaogong_ai_tutor |
| `/api/search/unified` | GET | 统一检索(provider注册表) | ui:search |
| `/api/search/providers` | GET | 检索provider白盒 | ui:search · ui:observability |
| `/api/method` | GET | 方法论 | ui:method · ui:topics · tool:kaogong_ai_tutor · tool:kaogong_ai_shenlun |
| `/api/methods` | GET | 方法论目录 | ui:method · ui:topics |

### 花生十三体系方法论（6）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/huasheng13/catalog` | GET | 方法论目录树 | ui:huasheng13 · ui:topics |
| `/api/huasheng13/doc` | GET | 单篇方法论全文 | ui:huasheng13 · tool:kaogong_ai_method |
| `/api/huasheng13/search` | GET | 方法论全文检索(BM25) | ui:huasheng13 · ui:search · tool:kaogong_ai_method |
| `/api/huasheng13/coverage` | GET | 六模块×体系覆盖矩阵 | ui:huasheng13 · ui:observability |
| `/api/huasheng13/practice` | GET | 方法论配套练习抽取 | ui:huasheng13 |
| `/api/huasheng13/trace` | GET | 方法论消费链路追踪 | ui:huasheng13 · ui:observability |

### 图谱与可观测（白盒链路）（8）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/graph` | GET | 图谱数据 | ui:graph |
| `/api/graph/neighborhood` | GET | 图谱·k跳邻域 | ui:graph |
| `/api/graph/path` | GET | 图谱·最短路 | ui:graph |
| `/api/graph/impact` | GET | 图谱·影响面 | ui:graph |
| `/api/lifecycle` | GET | 生命周期状态机 | ui:observability |
| `/api/telemetry` | GET | 遥测 | ui:observability |
| `/api/cache` | GET | 统一缓存白盒(命中率/快照/失效图) | ui:observability |
| `/api/data-domains` | GET | 数据域就绪矩阵(单一 .kaogong.db) | ui:observability · ui:repos |

### 题库管理（10）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/repos` | GET | 题库状态总览 | ui:repos |
| `/api/repos/install` | POST | 题库安装/更新 | ui:repos |
| `/api/repos/job` | GET | 题库作业查询 | server:embedded |
| `/api/repos/cancel` | POST | 题库作业取消 | ui:repos |
| `/api/repos/remove` | POST | 题库删除 | ui:repos |
| `/api/repos/browse` | GET | 题库目录浏览 | ui:repos |
| `/api/repos/config` | POST | 数据根与镜像配置 | ui:repos |
| `/api/repos/install-batch` | POST | 必选仓库一键批量安装 | ui:repos |
| `/api/repos/batch` | GET | 批量安装批次进度 | ui:repos |
| `/api/repos/jobs` | GET | 题库作业历史 | server:embedded |

### 数据位置白盒与纸质补录（5）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/data-location` | GET | 数据位置白盒 | ui:repos · ui:observability |
| `/api/history/search` | GET | 题干关键词搜索(补录候选) | ui:wrongbook |
| `/api/history/entries` | POST | 纸质补录(逐题/批量) | ui:wrongbook |
| `/api/history/undo` | POST | 补录批次撤销 | ui:wrongbook |
| `/api/history/batches` | GET | 补录批次台账 | ui:wrongbook |

### 统一题目池（`.kaogong.db` 存储层）（15）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/pool/status` | GET | 统一池状态(库/构建/覆盖) | ui:pool |
| `/api/pool/health` | GET | 统一池健康快照(白盒) | server:embedded |
| `/api/pool/questions` | GET | 统一池多源分层抽题 | ui:pool · ui:practice |
| `/api/pool/search` | GET | 统一池跨源检索(去重聚合) | ui:pool · ui:search |
| `/api/pool/question` | GET | 统一池单题聚合视图 | ui:pool |
| `/api/pool/kadians` | GET | 统一池考点清单/检索 | ui:papers · ui:pool |
| `/api/pool/by-kadian` | GET | 统一池按考点反查题目 | ui:practice · ui:topics |
| `/api/pool/papers-by-kadian` | GET | 统一池考点→试卷反查 | ui:papers · ui:topics |
| `/api/pool/analysis-versions` | GET | 解析多版本查询 | ui:pool |
| `/api/pool/relations` | GET | 统一池关系查询 | server:embedded |
| `/api/pool/graph` | GET | 统一池关系子图 | ui:pool |
| `/api/pool/rebuild` | POST | 统一池重建(异步作业) | ui:pool |
| `/api/pool/rebuild/status` | GET | 统一池重建作业轮询 | ui:pool |
| `/api/pool/migration` | GET | 迁移台账 + 模块分类覆盖率 | ui:observability |
| `/api/pool/review` | POST | 统一池人工校验 | ui:pool |

### 图片搜题（3）

| 端点 | 方法 | 说明 | 消费方 |
|---|---|---|---|
| `/api/img-search/models` | GET|POST | 图像搜题·provider清单 | ui:pool |
| `/api/img-search/analyze` | POST | 图像搜题·结构化抽取 | ui:pool |
| `/api/img-search/match` | POST | 图像搜题·原题匹配 | ui:pool |

<!-- gen:endpoints:end -->

---

## 二、语义说明（手写，机器无法派生）

### 2.1 抽题与 SRS（`/api/questions` · `/api/check` · `/api/wrong`）

| 端点 | 语义 |
|---|---|
| `GET /api/questions?module=&count=` | 随机抽题（统一池就绪时走池，未就绪返回结构化未就绪 + `hint`） |
| `GET /api/questions?module=&count=&sort=srs` | **两层语义**：① **到期优先**——`srsDueAt ≤ now` 的未掌握错题按逾期时长降序先回炉；② **降级 FIFO**——一道都没到期时退化为 `lastAt` 最久优先（不让用户空手而归）。两分支均强制 `!mastered`。无错题时按模块弱点加权 `1/(rate+0.15)`。响应附 `srsDueBased`/`srsDueCount`/`srsPendingCount` 供白盒与 UI 分辨「真到期 vs 提前复习」 |
| `POST /api/check` | 判分 + 落进度 + 错题钩子。体 `{question:<题对象>, answer:'A', label?}`；服务端按 canonicalId 读取本机有效答案投影优先于客户端 `correctAnswer` → `{isCorrect, correctAnswer, analysis, wrongEvent, progress}`；仅 `typeof isCorrect==='boolean'` 且无 `error` 才是判分成功 |
| `GET /api/wrong?module=` | 错题清单（五箱 1..5；`mastered = box≥3 ∧ 连对2`；300 环形淘汰）。每条带 `srsDueAt`/`lastAt`，UI 据此渲染「已到期 / 下次 MM-DD」。读路径**库优先**（`tier: 'db' \| 'json' \| 'none'` 可观测） |
| `POST /api/wrong` | 主动标记为错题（不写 history、不标 import——与补录通道语义分离） |
| `POST /api/wrong/remove` | 按 `{sig}` 移除（库侧同步删除，避免读时「删了又回来」） |
| `GET\|POST /api/memory` | 专项刷题记忆：`progress.memory[kind]`；`kind` 白名单 `^[a-z][a-z0-9-]{0,31}$`、`data ≤ 8KB`、12-kind LRU |

**五箱间隔（`shared/kernel.ts` 单一事实源）**：box 1–5 ↔ `[1, 2, 3, 7, 15]` 天；`due = lastAt + interval(box)`。
答错降箱、答对升箱，两处都按新箱位重算 `srsDueAt`。

> **BL-API-19（v1.44.0）**：三个**写口**（JSON 快照升降箱 / 单条 upsert / 整本镜像）自 cycle-72 起同公式；
> 但**存量 JSON 快照**没有 `srsDueAt` 字段（写口改造之前的条目）→ `kgSrsIsDue(undefined) === false`
> → 全部归入降级 FIFO，L1 主分支对老用户**恒空**。生产实测：库侧 10 道已到期、回炉 0 道。
> 修法 = `kgSrsDueAtOf(item, now)` **读侧归一**：已有合法值原样返回；缺失由 `(lastAt, box)` 同公式推导；
> `lastAt` 也非法则返回 `null`（绝不臆造到期）。惰性归一而非批量迁移——信息可再生产，下次 `saveProgress`
> 自然写回，幂等收敛且不改写用户文件。

### 2.2 真题卷三模式（`QwPaperMode`）

| 模式 | 判分来源 | 未作答时解析 | 说明 |
|---|---|---|---|
| `browse`（全卷浏览） | 自答对照（`browseSel`/`browseReveal`） | **完整显示** | 「看卷面答案」场景：解析/参考答案未对照也完整渲染，对照按钮只控制判色 |
| `answer`（答题模式） | `exam` 域三端点（start 剥答案 / submit 服务端判分） | 隐藏 | 防作弊：`start` 不下发答案 |
| `learn`（学习模式） | `practice` 同构（选中即揭示三态） | 隐藏 | 未作答不得提前看到解析（`hideBeforeAnswer`） |
| `single`（单题） | 即时判分 | 完整显示 | 浏览语义 |

**守卫**：`C30-01..05` / `C31-01` / `C32-01..04`；render 旅程 `RENDER-PP-30/31/31b/32` 固化「mode × reveal 态」矩阵。

### 2.3 降级口径（诚实降级 = 有去路，不是死路）

| 场景 | 服务端表达 | UI 必须给 |
|---|---|---|
| 池未就绪 | `{questions: [], hint, ingesting}` | 三条去路（换模块 / 重新抽题 / 去题库管理）+ 两态说明（`data-kg-empty-state=ingesting\|not-ready`） |
| 主观题遇在线判分 | 不支持判分 | 降级提示旁必须给「跳过此题 →」 |
| 端点/字段缺失 | 字段可选、缺失即卡片级降级 | 绝不 `role="alert"` 扩散为整页白屏 |

### 2.4 视图清单

视图 id 的唯一事实源是 `src/shared/manifest.ts` 的 `CAPABILITIES.views` 与 `src/client/view-registry.ts`
（`C61-VIEW-02` 双向对账）。**本文不复制该清单**——复制即漂移源（历史事故：本文曾列已删除的 `deepbank`、
漏掉 `pool`）。查当前清单：`GET /api/capabilities` 或 `node -e "import('./dist/shared/manifest.js').then(m=>console.log(m.CAPABILITIES.views))"`。

导航口径：一级导航**不新增**方法论入口；路径 = 「专题」→「方法论」分区（`data-kg-hub-tab="method"`）→ 分区主视图（`data-kg-hs13-root`）。

---

## 三、能力对账（白盒）

`/api/capabilities` 的 `reconciliation` 以 manifest 为声明源、以遥测为运行态源，双向判定：

- **missingProducers**：被消费且已声明、但运行态从未出现的端点
- **undeclared**：运行态出现但未声明的路径（已排除 UI 壳 `/`、`/index.html` 与 `__unmatched__` 聚合桶）
- **orphans**：声明了但无任何消费方

口径纪律（三次事故的共同教训）：**遥测「记什么」与「对账什么」是两个口径**——前者可宽（保留观测余量），
后者必须严（判定语义），漏斗每一层都要显式声明自己过滤什么。
