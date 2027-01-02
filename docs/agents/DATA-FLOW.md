---
title: dsh-kaogong 数据流向与交互业务图
status: current
updated: 2027-01-02
---
# dsh-kaogong 数据流向与交互业务图

> 现行基线：v1.58.0 开发线 + AUDIT-10（迭代 IX 修订闭环、日志尾部与前端请求归属收敛）。本文只描述当前实码；旧 v1.31 的“文件直读/保留直读面”矩阵已由现实现取代（I-DB-1）。

## 1. 全链路

```
上游只读仓库（16 个数据根：题库、真题卷、题图、方法论、考点素材）
      │ 适配器仅摄入期读取；上游目录永不写入（I5）
      ▼
适配层 L2（repoData / naoku / paperData / huasheng13 / poolSource*）
  · poolSources 注册表 + poolSourceImpls/Json/Knowledge 分源实现
  · naoku 分片 → dataDir/.naoku.db 原子投影（临时文件 + fsync + rename + SQLite 头校验 + 来源 sidecar）
  · 整理清洗：kgStripHtmlKeepImg（本地图转 kgimg 占位）、kgNormalizeOptions（富数组/对象/标签文本同源）、
    contentFingerprint（题干+归一选项+图内容因子）、canonical_id（qid > fp > 内容因子 > hash）
      ▼
统一库 L3（数据根 .kaogong.db，SQLite WAL；schema v10）
  · 派生域：question / question_source / relation / question_analysis / material / asset /
    knowledge(+knowledge_fts) / paper / paper_material / review / question_fts
  · 用户态：wrong_book / user_kv / question_review / study_event / practice_session / import_batch / import_item 等，重建不清
  · 原子重建：清空+全源写入+回填+清理+FTS 同一事务；任何源异常或部分失败 → 整轮回滚（全量与增量统一故障闸）
  · 合并映射：naoku qid→最终 canonical；related/appearances/review/question_analysis 只指向实际存在的题；
    mother 仅存文本不伪造母题边；派生悬空引用幂等清理
      ▼
服务端域 L4（src/server：poolApi / poolQuestions / poolSample / srs / historyApi / reviewStore /
  paperApi / methodologyApi / searchRegistry / dataApi / graphQuery / telemetry）
  · HTTP 同源 /kaogong/api/* 与独立端口 /api/*；校验→域→纯投影；重型只读/重建/按需摄入用受管 worker
  · 结构化错误 {error, code, retryable, hint}：业务失败通常 HTTP 200；路由层 BAD_REQUEST→400、
    405/404/413/403 同口径；不完整请求体 400 且绝不执行业务动作；默认 no-store
      ▼
前端 L5（src/client，单 combo factory；views 自治取数）
  视图/组件/图谱 → 同源 api('/…') → 错误/加载/空态、Abort+请求代次、状态与生命周期回收
```

### 1.1 数据权威边界（按域）

| 域 | 权威/读优先 | 写入与降级 |
|---|---|---|
| 题目/关系/出处/解析版本/试卷/知识节点 | `.kaogong.db` 派生域（重建可重灌） | 只经适配摄入；`/api/pool/rebuild` 受管 worker；域未就绪 `dataGate.ensureDomain` 按需摄入 |
| 人工答案裁决 | `question_review`（用户态，本机持久） | `/api/pool/review` 事务写 + 派生标记、错题答案快照同步；所有读/判分经 `applyEffectiveReview` 优先投影，不覆写上游题 |
| 错题本 | `wrong_book` 库优先；库空/旧 ws 才 JSON 兜底 | 在线判分/回炉/主动标记/模考写；整本镜像**纯增量 UPSERT**，绝不以 JSON 缺席删库；显式删除 `/api/wrong/remove`、撤销、`/api/progress reset` 与 300 容量淘汰的残留清理经统一写队列在旧镜像之后执行 |
| 标量进度/学习计划/记忆/统计快照 | `progress/<ws>.json`（per-ws，原子写）为主；学习事件流水 `study_event` 为辅 | `saveProgress` 原子写后同步入队镜像 `user_kv`/`wrong_book`，失败计数可查不阻断用户操作；统计/计划仍读 JSON，错题/补录库优先 |
| 补录台账 | JSON `importedSigs/importBatches` 兼容 + `import_batch/import_item` 库侧可审计 | 服务端用 `questionSig`（v4：stem前200字+归一选项）重算，拒绝伪造/不一致 contentSig；撤销释放批次指纹并仅移除纯补录错题，在线接管后的错题保留；库台账过滤 undone |
| 方法论 | `knowledge` SQL 表（`buildIndexFromRows` 读库，不再读磁盘语料）；BM25/覆盖/trace 同源 | 适配层在摄入时将方法论/技能/考点/文档写入 knowledge/asset/relation；素材媒体仍按路径引用由安全媒体端点流式读取 |
| 真题卷 | `paper/paper_material/question` 池表；浏览/模考/专题均 `poolLoadPaper`/池读层 | gwy-zhenti 适配快照隔离在显式 dataDir，并按 repoRoot+sourceHash 校验；域就绪后筛选空集为正常 `ready:true`，不存在卷结构化 `BAD_REQUEST`；媒体 `/api/paper-img` 仅 GET 读取上游文件，不属于题目事实直读 |
| 图片 | 内容寻址文件只引用不复制；题面 `stem/options/group_material` 转 `kgimg://`；`images` 资产清单仅题面/选项/材料/有效上游 `img_refs`，不含解析图 | 媒体端点（`/api/kg-img` 等）只读、路径归一+白名单扩展名；`has_image` 是候选证据聚合，不代表文件可读或可展示配额 |

## 2. 抽题与学习闭环

```
GET /api/questions（兼容/专项刷题） ─┐
GET /api/pool/questions（统一池）      ├─→ 受管只读 worker（自有只读 SQLite）
SRS /api/questions?sort=srs            ┘      │
                                               ├─ 分层配额：L0 材料组 / L1 带图 / L2 五维 / L3 普通
                                               ├─ count: kgTakingCount（缺省/非法默认、1–50 上限、requested/capped 可解释）
                                               ├─ 形状：options 统一 {A:文本}、correctAnswer 有效裁决、kgimg:// 保留
                                               └─ 空/未就绪 → 结构化 hint/ingesting，不伪装空题或静默回源目录

作答 POST /api/check ─→ 有效答案投影 → 判分 → progress(JSON) + 错题入本 + study_event 流水
    客户端仅 typeof isCorrect==='boolean' 且无 error 才显示对错/计本地分；反馈用服务端 correctAnswer；
    请求 Abort+代次绑定当前题，切题/卸载旧响应不落地；入本提示仅按确认 wrongEvent。
```

- 复习调度：`kgSrsIntervals=[1,2,3,7,15]`、`kgSrsDueAt`/`kgSrsDueAtOf` 读侧自愈、`kgSrsBox` 上下界、`kgTrimWrongBook(300)` 统一由共享 kernel。
- 模考 `/api/paper/exam/submit`：未答题只进分模块 total、不进 answered；答错且作答有有效答案才入错题；错题带 `canonicalId || id`，`lastResult='wrong'`，库/JSON 同步。
- 补录：搜索走只读 pool/history worker；候选返回 v4 `contentSig`；补录/撤销幂等；历史流水统计隔离（不计今日新刷），错题可复习。
- 计划/图谱算法：`moduleWeakness=w(1+b)`、Hamilton 最大余数 30 题预算等纯函数确定性算法在 `shared/kernel`/`planSchedule`；图谱 9 算法同输入深相等；写入只用确定性种子/稳定序。

## 3. 摄入编排与完整性（L2→L3）

- 注册表：`poolSources.SOURCE_REGISTRY`（naoku / xingcezhenti / xingce-app / gk-tuxing / qiuzhao-epi-bank / civil-exam-agent / gwy-zhenti / huasheng13 / kadian / doc-assets）。
- 指纹：`sourceFingerprints` 按源读取；naoku 由 `naokuSourceFingerprint(repoRoot,dataDir)` 对流式分片/单文件/旧投影内容哈希；**空指纹不可跳过**；历史指纹存在而当前 unavailable 也算变更。只有非空且逐字一致才进入增量 skip。
- 事务：`withTx`/`withTxAsync` 嵌套深度按连接记；根事务已成功或已确认回滚后不再二次 ROLLBACK，不误标 `commitUnknown`。
- 故障闸：任源抛异常或返回 `lastError/errorCount` → `failures[kind=exception]` → 整轮事务回滚（全量与增量一致）；部分失败绝不伪装成功。
- 收尾：`backfillContentFpFamilies` → `backfillQuestionImageFlags` → `reapplySavedQuestionReviews` → `rebuildFts` → `produceUsesMethodEdges`；重建尾 `pruneDanglingQuestionDerivatives` 清不存在的 relation/question_source/question_analysis（不碰用户态与合法 kadian/paper 等目标）。
- 空库有效性：所有写口调用 `materializeQuestionFlags`；`backfillPlaceholderFlags` 一次性修复 DEFAULT 0 错标；新 schema 默认值不再吞题。
- 上游投影：naoku 分片/单文件合成到独立临时文件、fsync、头校验后 rename；sidecar 记录来源分片名/大小/mtime 哈希与投影大小；输入变化或目标损坏会原子重建；损坏/形态不识别返回错误进入故障闸而非 skip。
- 重建运行：受管重建 worker 自有连接；每代资源归 fiber，取消真实终止/退出、超时如实报告，不阻塞宿主事件循环。

## 4. 端点 ↔ 视图消费矩阵（关键路径）

| 视图 | 主端点 | 数据落地 |
|---|---|---|
| 仪表盘 dashboard | `/api/status` `/api/stats` + 弱依赖论文/申论/模考历史 | progress JSON + 池状态 worker；弱依赖结构化错误只降级卡片 |
| 学习计划 plan | `/api/plan` `/api/plan/schedule` `/api/progress` | 模板 + 进度 JSON + 排程纯函数；弱依赖错误不拖垮整页 |
| 刷题 practice | `/api/questions`（或 `/pool/questions`）→ `/api/check` | 统一池 worker 供题；判分权威有效答案；错题/进度双写与队列 |
| 错题本 wrongbook | `/api/wrong` `/api/history/*` | 库优先错题 + 历史补录；JSON 兜底与镜像；显式删除队列一致 |
| 图形推理 tuxing | `/api/tuxing/cats` `/api/tuxing/list` `/api/check` | 池内 source_extras/图片引用；空/未就绪→可重试提示；判分仅确认后计分 |
| 统一题库 pool | `/api/pool/status` `/health` `/questions` `/search` `/question` `/graph` `/rebuild` `/review` | 池读/重建 worker；schema v10；错误分类显式；客户端请求槽 Abort+代次 |
| 真题卷 papers/exam/essay/topics | `/api/papers` `/paper` `/paper/exam/*` `/essay/*` `/topics` | 池表；列表错误与未安装空库分流；模考统计/错题闭环；图片安全流 |
| 方法论 huasheng13 | `/api/huasheng13/{catalog,doc,search,coverage,practice,trace}` | knowledge 表/索引；覆盖率错误不谎报齐全；trace 过期语料入口真按钮并透传 onGo |
| 知识检索 search / 方法 method | `/api/search` `/api/pool/search` `/api/huasheng13/search` `/api/search/unified` `/api/method(s)` | 统一池/方法论语料/兼容全文；请求槽防旧响应覆盖新源新词 |
| 图谱 graph / 白盒 obs / 题库管理 repos | `/api/graph*` `/api/telemetry` `/api/capabilities` `/api/lifecycle` `/api/repos*` | 池关系 + 遥测/能力；弱依赖卡片降级；配置同根刷新不重建域代次；HTTPS Git 受管作业 |

## 5. 守卫清单（机器证据）

| 守卫/测试 | 断言 |
|---|---|
| SMOKE-KERNEL-01 / 05 / 05b | 客户端禁 fs；抽题存储层优先；池路径零文件读 |
| SMOKE-KGDB-07 / 07b / 08 | node:sqlite 动态 import；上游只读；注册表驱动摄入 |
| tests/unit/audit08-data-flow.test.mjs | 投影原子/指纹变化与损坏恢复；富数组跨源指纹等价与图因子；悬空派生清理幂等；补录 v4/伪造拒绝/在线错题保留；400 与断连请求不触发重建 |
| tests/render/audit08-client-regressions.test.mjs | 图推空态/判分错误/权威答案；专项判分错误不计数；弱依赖隔离；papers 错误不误报未安装；检索旧响应隔离；方法论 onGo 可达与 coverage 错误 |
| tests/unit/worker-ownership-protocol.test.mjs / rebuild-safety / lifecycle-* | 线程真实退出才 stopped；全量/增量失败回滚；取消/关闭预算与代际 |
| docs:check / facts:check / docs:api:check / facts:sync:check | 文档 frontmatter/链接/索引/能力数字/API 表同源 |

## 6. 事实边界与未完成项

- 未发布 npm/tag、未升级主力桌面壳、未对主力 profile 或真实数据库执行写入；沙箱/自有隔离根实探见研究 75。
- 未做全 UI 可访问性矩阵、全宿主版本/大库重图压测、真实桌面升级 ack/NSIS 到达验证；仍保留 BACKLOG 相关条目（BL-AUDIT-07 / BL-LIFE-11 / BL-PERF-09 等）。
- 历史研究/基线里的题量、卷数与耗时是当时环境实测，随数据根变化；本文件不提交易漂移的规模数字。
