---
title: 路线图与技术债
status: current
updated: 2026-11-26
---
# 路线图与技术债

> 债务清单同步 `.cycles/tech-debt/backlog.md`。每轮迭代收口时更新状态。

## 里程碑状态（cycle-34 统一题目池存储层 · 数字为该期快照）

> ⚠️ 本表是 **cycle-34 里程碑快照**，其中的题量/端点/断言数为当时实测值，非当前值。
> 当前事实源：`docs/facts.json`（能力计数，自动生成）、`/api/pool/health`（池实时统计）、
> `npm run test:all` 输出（测试文件/断言数）。不要用本表数字做发布或文档计数依据。

| 维度 | 数据 |
|---|---|
| **统一题目池** | **`.kaogong.db`：27506 题 / 222894 关系边 / 59093 出处 / 1578 材料 / 53 人工校验**（10 表 + FTS5 trigram；库 399MB；用户数据根，不入包） |
| **统一身份** | `canonical_id` = qid 优先 → fp 次之 → sha256 兜底；跨源 qid 100% 一致（327/327 实证）；一题多出处（`multiSource` 可查） |
| **跨源检索** | FTS5 trigram 中文全命中；实测 **19–38ms**；短词（<3 字）自动降级 LIKE |
| **分层抽题** | 权重复用 SRS 同源模型 `1/(rate+0.15)` × 多出处加成；`/api/questions` 走存储层优先（请求路径零 fs 读） |
| **内核边界** | 六不变量**已机器化**：`SMOKE-KERNEL-01..06b`（客户端/内核禁 fs 读 · 内核禁第三方字面量 · 媒体走 media_ref · 上游零写） |
| **可扩展性** | **源注册表**（`poolSources.ts`）：新增源 = 写一个 ingest + 注册表加一条 → 主流程/面板/守卫零改动（`SMOKE-KGDB-08/08b`） |
| **可观测性** | 白盒健康快照（`/api/pool/health`）：表行数 / 关系分布 / **8 项质量指标（每项附判据 SQL）** / 源覆盖 / Top 知识点 |
| 端点/工具/视图 | cycle-34 快照（端点数量以 `docs/facts.json` 为准，不在此复述）；6 工具（**全部接入 presentCall/presentResult**）/ 16 视图（图片搜题能力并入统一检索区，已删除独立 imgsearch 视图） |
| 测试 | smoke **437**（+29）/ render **66**（+3 RENDER-POOL 旅程）；band-detector WARNING（零超预算文件） |
| 真题卷 | 1683 套（申论 944 / 行测 739，2008–2026）；**v1.29 三模式**（📝答题 / 🎓学习 / 📖全卷） |
| 深度题库 | 27506 题（知识点覆盖 100%，含图 3548；五维标注 11282 题） |
| 方法论覆盖 | 六模块 overall **0.9756**（40/41；yanyu 0.889 为真实缺公式缺口） |
| 仓库 | 16（必选 3：huasheng13 / xingcezhenti / gk-tuxing；推荐 3：kaogong-skill / gwy-zhenti / GongkaoNaoku；可选 10） |
| 研究文档 | `docs/research/` **15 篇**（新增 11 统一存储 / 12 统一题目池 / 13 `.kaogong.db` / 14 内核边界 / 15 全局整合） |
| 发布 | GitHub（SSH）+ npm + 市场合规齐备（条目草案见 [MARKETPLACE-ENTRY.md](./MARKETPLACE-ENTRY.md)） |

> **存储层设计契约**：[STORAGE-LAYER.md](./STORAGE-LAYER.md) · **研究依据**：`docs/research/13` `14` `15`


## cycle-18 已交付（v1.13.0）

| 交付项 | 证据 |
|---|---|
| 花生十三体系适配引擎（解析/索引快照/BM25/覆盖矩阵/练习解析/信息密度权重） | `src/adapters/huasheng13.ts`（1423 行；`buildIndex` / `search` / `coverageMatrix` / `parsePractice`） |
| 方法论 HTTP 域 6 端点（catalog/doc/search/coverage/practice/trace） | `src/server/methodologyApi.ts`；`src/server/http.ts:392-399` 域链前置 |
| 语料统一走数据根（必选 huasheng13 336KB；无 builtin 旁路） | `src/shared/manifest.ts:279`（REPOS_META 16）；smoke `SMOKE-RP-01c` / `HS13-10` |
| 方法论主视图（五分区） | `src/client/huasheng13-view.ts`（1262 行）；专题枢纽 `src/client/papers-view.ts:553-566` |
| 白盒链路（trace + 覆盖率热力条 + p50/p95） | `src/server/methodologyApi.ts:799-853`；`src/client/obs-view.ts:602-633,985` |
| 覆盖矩阵口径（dims 维度适用性，常识/申论不考公式） | `src/adapters/huasheng13.ts:991-1160`；`src/shared/manifest.ts:220-233` |
| 74 题配套练习 + `answerIsLetter` 自评分支 | `src/server/methodologyApi.ts:712-786`；`src/client/huasheng13-view.ts:16-25` |
| 测试与反向旅程 | `smoke.test.mjs:394-791`（HS13-01..10，55 条）；`render.test.mjs:874-1008`（C18-01..08）；`_tmp/journey-notinstalled.mjs`（15 条） |
| AI 工具 `kaogong_ai_method` | `src/host/index.ts:260-261`；`src/shared/manifest.ts:126` |
| 文档闭环（方法论规范 / API / 架构 / 测试 / 规范 / 路线图 / 市场条目） | `docs/agents/METHODOLOGY.md` + 本目录 9 篇同步 |

## cycle-21 已交付（v1.16.0 数据安全 + 用户旅程修复）

| 交付项 | 证据 |
|---|---|
| 用户数据外置（issue #2 根治）：progress/配置/计划 → `~/.dsh/kaogong/`（KG_DATA_DIR/DSH_HOME 感知），包内旧数据启动时原子迁移（跨卷 cp 回退删源 / lifecycle 环形日志保留新根删源 / 失败只读降级绝不删源） | `src/server/dataRoot.ts`（migratePkgData + dataLocationReport）；`src/server/http.ts`（DATA_DIR=USER_DATA_ROOT） |
| 数据位置白盒端点 + 面板「🛡 数据安全」卡 | `/api/data-location`；`src/client/repos-view.ts`（W1 卡） |
| 练习链路图片修复（issue #1）：`<img>` 剥除 → `kgimg://` 中立占位（落盘与挂载/端口无关）；`/api/kg-img` 二进制端点；RichText 渲染改写 | `src/adapters/repoData.ts`（neutralizeImages）；`src/server/http.ts`（serveKgImage）；`src/client/ui-kit.ts`（RichText kgimg 分支） |
| 材料图归属：「根据上图」题的图在材料块（1479 个含图材料块）→ 按「最近前置材料段」附给题干 | `src/adapters/repoData.ts`（matImgTable + qOffsets 偏移归属） |
| 选项纯字母图形题诚实降级提示（上游数据缺选项图 2728 题） | `src/client/study-view.ts`（lettersOnly 提示条） |
| 纸质补录第一阶段（issue #3）：搜索（naoku DB LIKE 全量 + 目录兜底）/逐题批量补录/幂等/统计隔离/批次撤销 | `src/server/historyApi.ts`；`src/adapters/naoku.ts`（searchQuestionsByStem）；UI KgHistoryImport 四步旅程 |
| 统计隔离：import 条目不进今日新刷/趋势/打卡，错题本照常回炉 | `src/server/srs.ts`（statsSnapshot online 过滤 + importedTotal） |
| 图谱「掌握度」学习画像着色（T-026 前半）：模块正确率弱→强 + 弱区红语义图例 | `src/client/graph-analytics.ts`（mastery 模式）；`src/client/graph-view.ts`（masteryMap + 图例） |
| 沙箱用户旅程：图片端到端渲染（img[kg-img] 200+加载）/补录四步交互/数据安全卡/掌握度图例 全过 | Playwright 实测（3181 沙箱）；smoke SMOKE-DX/IMG/HIST 22 断言 + render C22-01..03 + G-11b |

## cycle-22 已交付（v1.17.0 专题-判断推理图片全链路修复）

| 交付项 | 证据 |
|---|---|
| 深度题库内联图占位化（专题-判断推理无图根治）：选项（1406 题）/解析（8294 题）/五维标注的内联 `<img>` → `kgimg://` 中立占位（与 repoData 同模板；旧 stripHtml 一刀切剥图根因） | `src/adapters/naoku.ts`（stripHtmlKeepImg/neutralizeImages；options/analysis/reasoning/fastest/pitfalls/mother 全字段） |
| `/api/kg-img` 扩展名探测回退：原样未命中 → basename 换扩展名重探（DB 记 .webp 磁盘是 .png） | `src/server/http.ts`（serveKgImage + resolveNaokuImage 兜底） |
| 客户端统一出图：OptionRow / 深度题库内联选项行 / 模考选项行检测占位 → RichText 渲染 | `src/client/ui-kit.ts`；`src/client/study-view.ts`；`src/client/papers-view.ts` |
| manifest 补登记 `/api/kg-img`（cycle-21 漏声明 → 能力对账假漂移缺口闭环） | `src/shared/manifest.ts`；smoke SMOKE-IMG22-02 |
| 图谱直达业务：详情抽屉 view:/module:/method: 三类节点 → setView（打开该视图/去刷该模块/读方法论） | `src/client/graph-view.ts`（goItems）；`src/client/client.ts`（onGo 接线）；render G-17 |
| hover tooltip 掌握率第三行：masteryMap 穿线 engine setView → draw 选项（红黄绿分档，与「掌握度」着色同口径） | `src/client/graph-physics.ts`（tooltip line3）；`src/client/graph-engine.ts`（masteryMap） |
| TDD 断言：SMOKE-IMG22-01..04 + C22-IMG + RENDER-G-17 | `smoke.test.mjs`（321 全绿）；`render.test.mjs`（57 全绿） |

## 待办（按价值排序）

### T-030 · awesome-dsh-plugin 收录 PR（**用户指示暂缓**——2026-11-19「暂不T30，继续其他开发完善」）
- 现状：合规项已全部就绪；条目 YAML 草案已写入 `docs/agents/MARKETPLACE-ENTRY.md`（category `tools`，无 `npm:` 键）。
- 目标：向 awesome-dsh-plugin 提 `data/plugins/xuanyuanchumo__dsh-kaogong.yml`（一个 PR 一个文件；描述数字以 `docs/facts.json` 为准——端点/工具/视图/仓库数量均从该事实源取，不在此复述）。
- 前置：仓库创建满 1 天（CI 自动查）、GitHub topic `dsh-plugin`、按 PR 当日复核。

### T-026 · 图谱「学习画像」叠加层
- 现状：cycle-21 交付掌握度着色；cycle-22 补 hover tooltip 掌握率 + 详情抽屉直达业务（view/module/method → setView）；**cycle-29 交付子图按需加载（1/2 跳邻域 + 影响面）与掌握卡双形状兼容修复**。
- 剩余：弱区高亮开关（一键只显示 rate<50% 的模块子图——可与子图模式组合）与考点级（非模块级）掌握率映射。

### T-028 · 题库增量更新与断点续传
- 现状：pull --ff-only 全量；大仓库（626MB）弱网失败需手动重来。
- 目标：作业失败自动重试 + `git fetch --depth 1` 增量；镜像不可用自动回落直连。

### T-029 · 设置面板接入宿主 settings
- 现状：主题/倒计时/每日目标等无用户可调面（README 能力矩阵登记为 ⏸）。
- 目标：`ctx.settings` 配置表单（宿主能力矩阵「未用缝」的正当启用场景）。

### T-033 · 统一池检索：合成 stem 降权 ✅（cycle-37 清偿）
- 落地：检索 ORDER BY 对合成 stem（【 开头）排序置后（非过滤——纪律㉜推广）；实测首条回归真实带图题干（naoku 20/20，18.9ms）。守卫 SMOKE-PERF-05/05b。详见 docs/research/18。

### T-032 · pool/rebuild 异步作业化 ✅（cycle-37 清偿）
- 落地：POST /api/pool/rebuild 立即返回 jobId（单槽防并发），GET /api/pool/rebuild/status 轮询 + 归档环形 10；async:false 同步兼容；客户端 pool-view 轮询接线。守卫 SMOKE-PERF-06/06b/06c。详见 docs/research/18。

## 统一存储主线 · 后续阶段（研究 15 §1.2 单条主线 · 阶段 2-4）

> 阶段 0（基线固化）与阶段 1（存储层落地）已于 **cycle-34** 完成。以下按研究 15 的统一主线推进。
> 详细设计：[../design/unified-storage-architecture.md](../design/unified-storage-architecture.md) §9b/§9c

| 阶段 | 内容 | 状态 | 前置 |
|---|---|---|---|
| **阶段 2 · 取题层升级** | ① 多源分层抽题 · ② 五维标注贯通练习卡片 · ③ study_event 双写 | ✅ **cycle-38/39 完成**（dims 注入零客户端改动 + rich 优选 + 双写显式口径 S2 守卫 + 按源轮转；配额策略留后续微调） | 阶段 1 ✅ |
| **阶段 3 · 检索层升级** | ① 统一检索 + **跨源内容级去重** · ② 图推桥接（服务 issue #4 P0/P1） | ✅ **cycle-39/40 完成**（源多样性轮转「和谐」4 源 + 内容指纹合并 140465→86454 行 + 来源全标记 231719 + 解析多版本 141121——研究 20/21；图推桥接已在阶段 4（v1.36）完成：模型读图 → 规律类型+特征描述 → 匹配解析列，无需图像 embedding） | 阶段 2 ✅ |
| **阶段 4 · 模型接入** | ① `ctx.llm` 直连 + ImageBlock · ② 模型自选 UI（provider/model 下拉） · ③ 图推桥接（阶段 3 ②） | ✅ **v1.36 完成**（issue #4）：C5 inject 扩 `['tools','llm']`（PR #15，R11b 三重验证）→ `ai-bridge` 桥接 `ctx.attachments.admitPromptContent` + `ctx.llm.stream`（duck typing 零宿主包依赖）→ 三端点 `/api/img-search/{models,analyze,match}` → `imgsearch` 视图（上传/识别/匹配/加入错题本）。provider/model 下拉走宿主路由（零自建凭据），图推规律特征进 `extractionQuery`。**验证边界**：链路端到端已测（沙箱 models 返回真实 provider、analyze 走 attachments 校验）；真实识别准确率依赖用户模型配置，诚实登记为待用户验收 | 阶段 3 ✅ |

**阶段 2 的具体缺口（历史快照 · cycle-35 时点，非当前待办）**：
> 🕰️ 本节由研究36 闭环核对标注：三项均已在后续 cycle 收口或转登记，**不再是「可立即开工」待办**；现状以本节标注与 [ARCH-CONVERGENCE-BASELINE.md](./ARCH-CONVERGENCE-BASELINE.md) 为准。
- ~~`/api/questions` 未带五维标注（`dims`）~~ → ✅ **已落地**：cycle-38/39 dims 注入（练习卡片已显示解题思路/最快解法/易错陷阱，零客户端改动）。
- ~~抽题未做「按源分层配额」~~ → ✅ **已落地**：cycle-38/39 源多样性轮转（4 源「和谐」分配）；固定百分比配额未采用——轮转策略已满足防偏斜目标，见研究20/32。
- ~~`study_event` 只写不读~~ → 🟡 **已转登记**：读侧切库涉及双事实源风险，终态待决策，见 **BL-API-12**（研究36 §2.2 G3）。


## 已清偿

| 编号 | 内容 | 完成于 |
|---|---|---|
| T-013 | 宿主级完整加载验证 | cycle-5 |
| T-014 | 主力 profile 回装 | cycle-5 |
| T-016 | 整卷模考 | cycle-7 |
| T-017 | 大作文分档 | cycle-7 |
| T-018 | 题目配图渲染 | cycle-7 |
| T-022 | TypeScript 迁移（tsc 镜像编译 + 新鲜度门） | cycle-9 |
| T-019 | 考点→试卷反查（papersByCategory + 按考点模式） | cycle-10 |
| T-020 | 学习洞察（考点掌握热力 + 学习质量） | cycle-10 |
| T-021 | 材料-题目联动高亮 | cycle-10 |
| T-023 | 图形推理专项（354 题 / 13 规律 / 原创思路，gk-tuxing 全量） | cycle-11 |
| T-024 | 会话内练题（conversation.input.left 控件） | cycle-11 |
| T-025 | client 多模块真 ESM 拆分 + 构建期 bundler（combo 契约不变） | cycle-13 |
| — | 专项刷题记忆 /api/memory + 三视图跳回原题 | cycle-15 |
| — | 图谱环形布局 + 边流动粒子 + 白盒三件套 | cycle-15 |
| — | 一键式题库管理（数据根四级/域重建/分级克隆/镜像代理/管理面板） | cycle-16 |
| — | GitHub + npm 发布；市场合规（topic/icon/screenshots/peer 预发布分支） | cycle-16/17 |
| — | 图谱缓存按 wsKey 分槽（跨项目隔离，R20） | cycle-17 |
| — | spawn windowsHide 控制台闪现修复（R21）+ 工具输出实时化（R22） | cycle-17 |
| — | 花生十三体系方法论适配库（6 端点 / BM25 / 覆盖矩阵 / 74 题 / 专题入口） | cycle-18 |
| — | 方法论语料统一走数据根（必选 huasheng13，REPOS_META 16，kaogong-skill 降推荐） | cycle-18 |
| — | 研究文档体系 docs/research 10 篇 + 工具输出标记行 + 生命周期量化 + UI 壳对账修复 | cycle-19 |
| — | P0 根治：门禁裸 tsc 覆写 combo（R11 第三次复发）+ assert-combo 产物守卫 | cycle-20 |
| — | 题库管理流程优化（半成品死锁解除 / 批量安装队列 / 作业历史 / 健康巡检 / 旧根提示 / 配置校验 / 浏览口径） | cycle-20 |

## 演进原则

1. **数据优先**：先把存量数据吃透（16 仓库里还有 gk-tuxing / qiuzhao-epi-bank 未充分利用），再谈新交互。
2. **离线优先**：规则引擎能做的绝不依赖模型；模型只做「锦上添花」（如 `ai_essay_review`）。
3. **不破坏纪律**：每加一个视图/端点，同步加断言 + 更新 docs/agents。
4. **沙箱先行**：任何宿主交互改动，先沙箱跑通再动主力。
5. **数据/代码分离**：语料与题库一律走数据根，包内不携带内容数据（v1.13 方法论语料同此）。
| T-022b | 工具展示契约 presentCall/presentResult 全接线（R29 命令窗口根治三案收官） | cycle-29 |
| T-023b | 图谱子图按需加载（neighborhood/impact UI 消费闭环） | cycle-29 |
| T-024b | bundler 支持 export async 形态 + SRS 抽题过滤 README（R30/R31 flaky 双根治愈） | cycle-29 |
| T-025b | 掌握卡 NaN 修复（R32 沙箱视觉验证捕捉的形状漂移） | cycle-29 |
| T-026b | 真题卷 browse 态答案选择交互恢复（自答对照：点选→揭示判色→重做；C30-01..05 + RENDER-PP-30） | cycle-30 |
| T-027 | 学习计划智能排程（/api/plan/schedule：弱度 1/(rate+0.15)×积压放大，每日侧重+题量 softmax 守恒，SMOKE-SCHED-01..05） | cycle-30 |
| T-031 | 方法论语料更新提示（trace.corpus.updateHint：mtime 探测+30 天陈旧告警+跳题库管理入口） | cycle-30 |

---

## cycle-75 已交付（v1.50.0 · 数据可用性 + 测试卫生 + UI 空壳）

> 全部条目由**只读实测**发现（真实 1.4GB 库 86,668 题 / 735 套行测卷 / 生产 ws 分布），
> 非代码审查推断。验证：103 文件 / 863 断言全绿 + 真实库迁移实证 + 沙箱真机端点 200。

| 交付项 | 证据 |
|---|---|
| **真题卷题型分段回填六模块**（P0）：`parseSectionModules` 按卷首「题型与作答说明」题号区间注入题级 module；`backfillPaperModules` 存量幂等回填 | `src/adapters/paperParse.ts`；`src/adapters/poolDb.ts`；`src/adapters/poolSourceImpls.ts`；实测**六模块可达 43.7%→93.9%**、`staleSubjectName` 44,692→0、731/735 卷可解析且声明题数 731/731 零不吻合 |
| **占位题过滤**（P0）：250 道上游占位题（「粉笔暂未收录本题」）不再进入抽题；判据=标记词∧无选项∧无答案 | `shared/kernel.ts`（`KG_PLACEHOLDER_*`）；物化列 `is_placeholder` + 部分索引 `ix_q_notph` + 复合索引 `ix_q_mod_ph`；实测 **439ms→9.2ms（44 倍）/ 按模块 52.4→2.4ms**；误杀率 0（申论 3422 + 主观题 420 全保留） |
| **错题签名 v4 + 三形态归一**（P0）：`stem200+options`，碰撞 12.75%→**1.73%**；options 对象/JSON串/富选项数组统一；三代兜底 v4→v2→v1 | `src/server/srs.ts`（`questionSig`/`kgOptionsKey`/`findWrongItem`/`legacyQuestionSigV2`）；smoke `§11 回炉答对升箱` 实证 capture |
| **错题本 module 口径**（P0）：`poolPaper` 补取 module/canonical_id；`paperApi` 不再用 qtype 冒充模块；`reviewStore` 读侧归一分层（`moduleLegacy` 保留原值） | 实测 188 行中 141 行 module 是题型值（筛选命中率 25%）→ 修正 |
| **测试数据根隔离**（P0）：`vitest setupFiles` 设 `KG_DATA_DIR` + 隔离根 `~/.dsh/kaogong-test/` + `prune-test-residue.mjs` | 实测用户库曾累积 1695 行测试残留 → 已清理、真实 27 条错题保留、复核零残留；`tests/unit/test-data-isolation.test.mjs` 7 条守卫 |
| **UI 空壳修复**（P0）：标记本题按钮 0×0 不可见等 9 处同族 | `KgIcon` 补 flag/chevron/bookmark；`question-kit` 24×24 热区+键盘可达+`data-kg-flag`；`ICON-09/10` 守卫 |
| **白盒模块覆盖率卡**：`/api/pool/migration` + obs 卡片（stale 时给「去题库管理」可执行去路） | `src/server/poolApi.ts`；`src/client/views/obs-view.tsx`；沙箱 `/api/pool/migration` 200 且返回真实 ratio |
| **内核边界修复**：`percentile` 最近秩 + total；`kgTrimWrongBook` 非法 cap 退化为安全默认 300（原会清空错题本） | `src/shared/kernel.ts`；`tests/unit/wrongbook-trim.test.mjs` TRIM-08 重写 |
| **守卫质量治理**：数量快照型断言改语义断言（MKT-06 / HOOK-12） | 增端点不再假红；新增弱依赖源忘标 `fallbackNull` 仍会红 |

### 待后续（诚实登记，未做）
- `poolTopics.ts:76` 只查 `source_id='naoku'` → 面板模块数与真实库存差 2-3 倍（本轮未动，属独立口径问题）
- 3 套卷整卷丢失（上海2017 / 江苏2024C / 北京2025，题头用 `## 第 N 题` H2 而解析器只认 `###`）
- schedulePlan 零直测；`percentile` 秩定义、`pageRank` Σ=1（重复 id 时实测 0.787）无断言
- A11Y 三类盲区（`var(--x,#hex)` fallback 58 处 / 三元内联 79 处 / CSS 模板串 12 处 → 17 种色不达 AA）；可点 div 29 处仅 1 处键盘可达
- 44,692 题中 6,374 题（14.3%）多出处，module 单值列只能取最后写入卷（建议显式 `module_basis='last-paper'`）

> 追加（同日）：占位题过滤上线后 `§11` 仍约 1/4 概率失败 → 追查出**第二个抽题池缺口**：
> 多选题 405 道（`answer='ABCD'`，常识判断 327 + 政治理论 75）+ 行测空答案约 995 道被当作单选题下发，
> 用户恒判错或直接 `{error}`，而错题本仍记录「答错」污染 SRS。已加第二道门 `is_single_choice`
> （单字母 A-D ∧ 非占位）+ 双索引（按模块 2.0ms / 无模块 9.6ms；缺第二个索引时 281.7ms）。
> 实测 8 连跑稳定通过；全量 **103 文件 / 871 断言**全绿。

---

## cycle-76 已交付（v1.51.0 · 资源泄漏 + 统一错误体系）

> 主题来自用户点名：**资源泄漏 / 统一日志与错误体系 / 完整生命周期 / 不限制宿主上界**。
> 全部结论有实测取证（`_tmp/audit2/`），非代码审查推断。
> 验证：105 文件 / 890 断言全绿 + 沙箱真机（8401）三项修复实测 + 双向负向验证。

| 交付项 | 证据与实测数字 |
|---|---|
| **图片流断连泄漏**（P0）：四个端点收敛到 `shared/media.ts` 的 `pipeFileToResponse` | 实测 1449MB 文件、客户端读 1 块即 abort：**close 后仍读 299.44MB → 0.00MB**；关键修复是 `pause()`（同步止血）**加** `destroy()`——只 destroy 实测无效 |
| **重建 Worker 泄漏**（P0）：所有终止路径统一 `settle()` → `terminate()` | 实测 5 个各持 32MB worker：不 terminate 时 rss **+41MB 不回落**，terminate 释放 22MB；补 `await import` 期间被取消的竞态回收 |
| **统一错误码体系**（P1）：`shared/errors.ts` 27 码（域_情形）+ `retryable`/`layer` + `errFields`/`readErrorCode`/`errSummary` | 现状 96 处 `{error:'中文串'}`，前端只能字符串匹配；采用**只追加不替换**（`error` 文案一字不改 → 零破坏） |
| **遥测 errorCodes 维度**（P1）：按码聚合 + 可重试码高频告警 | 补上「业务错误返回 200 → 对监控永久不可见」的洞（度量口径假阴性第四次） |
| **状态码映射改读机器码**（P1）：`statusForPayload` 外提到 `server/httpSupport.ts` | 不再是「改文案就改行为」；`METHOD_NOT_ALLOWED`→405 / `UNKNOWN_API`→404 / `PAYLOAD_TOO_LARGE`→413 / `FORBIDDEN_*`→403 |
| **高频业务错误接码**：9 处「池未就绪」→ `POOL_NOT_READY` | 沙箱实测：`POST /api/pool/migration` → 405 + `code=METHOD_NOT_ALLOWED` + `retryable=false` + `hint` |

### 本轮审计确认「已经良好、无需改」的项（诚实登记）
- **热重载安全**：客户端 `src/client/**` **零模块级 `let/var`**（41 模块 combo 单作用域下仍无跨代残留）；
  样式注入有 `PREV` 守卫；`MutationObserver`/`matchMedia`/`ResizeObserver` 全部配对 disconnect/removeEventListener。
- **定时器/监听器**：`setInterval` 5 处创建 / 6 处清理；`addEventListener` 16 处 / `removeEventListener` 18 处（清理数≥创建数）；`requestAnimationFrame` 有 `cafFn` 配对，且 alpha 稳定后自动停帧（省电设计）。
- **生命周期清理**：`ctx.effect` disposer 已接 6 个 `reset*`（LIFE-01）+ `myServer.close()`；naoku/poolDb 幂等。
- **下载类临时资源**：两处 `<a download>` 均 `a.remove()`/`removeChild` + `revokeObjectURL`（带定时兜底）。
- **宿主兼容上界**：`engines.dsh: >=0.2.3-alpha.1`（单左界，无 `<`）；实测 semver 对 0.2.3-alpha.1 / 0.3.0-rc.4 / 0.4.0-rc.1 / 1.0.0 / 3.0.0-beta.2 **全部放行**。

### 待后续（诚实登记，未做）
- 96 处 `{error}` 中仅 11 处接入错误码（9×POOL_NOT_READY + 2 路由）——**渐进迁移中**，
  其余 85 处靠 `readErrorCode` 保守推断；建议按「用户可见高频」排序分批接入。
- `console.*` 仅 15 处（Host 5 / Client 6 / Server 4），未做统一 logger——当前靠
  `lifecycle.jsonl`（环形）+ `telemetry`（环形+错误码）已能覆盖排障；
  引入独立 logger 模块的收益不抵「多一层抽象」的成本，暂不做（诚实说明而非遗漏）。
- 8 处 `catch {}` 完全静默（graph-view 27 处中多为 DOM 探测防御，属合理静默）；
  已逐条判定，无「吞掉用户可感知失败」的形态。
