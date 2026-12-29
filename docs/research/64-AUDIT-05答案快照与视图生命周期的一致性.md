---
title: 64 · AUDIT-05 答案快照与视图生命周期的一致性
status: current
updated: 2026-12-29
---

# 64 · AUDIT-05 答案快照与视图生命周期的一致性

> 基线：`feature/AUDIT-04-closure-hardening` @ `2ecf98e`（v1.54.1，AUDIT-04 已落地）。本轮只收口同一数据根内「人工答案已写入，但某个读写口仍按旧快照工作」与「同一组件换了题/换了卷，却保留上一代状态」两类缺口。实现未 push、未发版。
> 证据口径：源码与真实内存 SQLite／隔离临时库／真实编译 React 组件的可控 API 行为回归；本轮未重复做浏览器实机旅程，不把组件测试称作浏览器实测。

## 1. 基线与复现方法

- AUDIT-04 已建立 `question_review`（schema v10，用户态）与统一答案投影，并让 `saveQuestionReview` 同事务改写题目标记和已有错题的答案/选项。因此本轮不再新建表、不再调整迁移版本，不触碰只读上游。
- 修复前定向验证发现：镜像/迟到错题入队仍能写回上游旧答案；旧错题快照的富数组在列表/错题页呈现为异形；两个真实编译组件旅程（新短卷、切换单题）出现整卡消失、上一题的人工结论/展开数据串题、关闭后又因迟到详情出现。
- 复现以隔离夹具为准；不把任何测试指向主力数据的非空池，不调用其写端点或清表。

## 2. 发现、修复与边界

| ID | 证据与根因 | 用户后果 | 本轮修复 |
|---|---|---|---|
| BL-DATA-10 | 进度镜像每次用旧 `progress.wrongBook` UPSERT；后台判分错题队列 `/api/check` 实际执行时也照旧入参；错题本库路径和 JSON fallback 只返回 `correct_answer`；回炉快照透出同样可能过时 | 已校验的题在错题本/回炉又显示旧答案；旧页面/迟到队列可能按旧答案继续判错或把错答案写回来 | `effectiveQuestionForReview` 按 canonicalId（含缺省 id）读已保存裁决，在 `/api/check` 判分前与 `/api/wrong` 主动标记前使用；`upsertWrongEntry` 执行时重读权威再写（只覆盖入参副本）；镜像新行与冲突更新以已保存裁决为准；`readWrongBook` 仅覆盖返回视图，保留数据库/JSON 旧快照，不改排期字段。缺 `question_review` 的旧夹具仍沿原有镜像 SQL，不因缺表回滚 |
| BL-DATA-11 | 统一富选项归一原先只有服务端 `normalizeOptions`；`poolRowToNaoku`、错题读写、进度回读、回炉快照与客户端各自复制或遗漏规范化；旧富数组直接到达 React；畸形 JSON 的兜底口径也不一致 | 富数组可能渲染键 `0/1/2/3` 或 `[object Object]`；错题/回炉/深度题库同一题文本不同；畸形 JSON 原文泄漏到普通不可用选项 | `shared/kernel.kgNormalizeOptions` 统一数组别名/对象文本/JSON 字符串；`poolProjection.normalizeOptions` 保留服务端旧 API 的可解释 `{raw:截断}` 兜底，其他投影按不可用选项 `{}` 降级且不抛出；`poolOptionsOf` 是本地显式转发函数（combo 只把本地声明写回合并产物，独立 `export { … } from` 会在真实渲染时报 `poolOptionsOf is not a function`）；服务端、错题库、回炉、进度镜像读写、客户端均同源 |
| BL-UI-40 | `PoolDetail` 单题子组件（校验、关系子图、解析对照、加入错题）按位置复用；上一题的已成功答案、完成文案、已展开数据/请求代次未按单题隔离；校验成功父层仍等网络；子图/版本加载中收起再开可能复现忙态，失败后再展开仍显示旧错误 | 切题携带旧判定/旧搜索；同题校验出现假成功但答案没变；失败后无法驱动真正重试；迟到响应在原视图写旧数据 | 父层按 canonicalId/题 id 挂 key 卸载重建单题详情；详情内按实际题键单列已成功确认、同步合并人工答案（归一为大写）；校验按钮同步忙态闸升级为代次 token，切题/卸载令旧回包不可写、失败不回滚显示；父 `refresh` 同题保留当前详情与子状态，成功后后台重取；图谱/版本带 AbortController + 代次；成功收起再开复用；加载中收起取消回可重试态；错误重开真正请求；折叠按钮 `aria-expanded=false`，无旧数据面板 |
| BL-UI-41 | 分层练习 `idx` 不随新 `questions` 批重置；父 `NativePoolView` 没有为详情关闭统一取消归属；`PoolReviewBtn` 同实例切题旧 finally 可能清掉新请求锁或锁死 | 在 3 题卷第 3 题时抽到 1 题新卷，`qs[2]` 为空整卡消失；旧卷判分迟到还会揭示/计分到新卷；关闭详情后迟到详情响应重新打开；新题校验被旧锁牵连 | 新 `qs` 引用到达即回第 1 题、清选择/结果/统计/忙态并使在途判分失效；缺省题集用稳定空引用避免 effect 抖动；父 `cancelPick` 统一 gen++/仅 abort 自己请求并置空，卸载 cleanup 用稳定引用；`closeDetail` 先取消再清详情；晚到回包 `live()` 拒写，同题刷新保留子状态；校验按钮切题/卸载拒旧写，token 不清新锁 |

### 边界与取舍

- **个人答案是持久权威，历史快照不是第二权威**：不改写 `progress.json` 的旧文字（下一次正常写入或回读投影生效），不把个人裁决当上游官方答案；只同步个人错题视图/快照。没有 canonicalId 的历史行不臆造归属。
- **缺表兼容与升级分开**：真实旧 v9 池由现有打开流程创建 `question_review`，不触发本轮测试的建表；无该表的仅是最小化旧夹具，其镜像退化到原语义，不尝试修改其 DDL。写入所需的其它列同属真实 schema。
- **不泄漏 SQL 细节**：所有回读投影读失败回退为空或原视图，不把库异常原文返回到客户端；不新增端点或运行时依赖。
- **不混称验证**：`audit05-review-coherence` 使用内存 SQLite 与独立临时池库，后者验证真实 v10 `saveQuestionReview`→错题读写/JSON fallback/镜像/迟到单条入队；REVIEWAPI-10 在既有 harness 的隔离形式上走真实 HTTP。新增 render 用真实构建后的客户端子组件和可控 API，不给浏览器体验背书。

## 3. 可运行的验证

先 `npm run build`（`tsc` + `bundle-client` + `assert-combo`），再逐条下列命令。最终单车道实跑（2026-12-29）：

- `npm run build`：无 `error TS`，`bundle-client` 合并 73 个模块（979.0 KB），`assert-combo` 通过。
- `npm run test:all`：退出码 0；Loader 入口 **21/21** 通过；Vitest **143 个文件 / 1161 个测试全部通过**（基线 141/1151；时长 180.09s）。新增 `audit05-detail-and-practice` 5、`audit05-review-coherence` 3、`pool-naoku` 的 NAOKU-MAP-03 1、`pool-review` 的 REVIEWAPI-10 1。`file-size.test.mjs` 4/4；有效行 >600 为 0。
- 文档四闸：`docs:check` 89 篇 C1–C7 通过；`facts:check` 7 类可派生事实通过；`docs:api:check` 83 端点一致；`facts:sync:check` README 受管区与事实源一致；`git diff --check` 通过。

本轮新增/更新的回归明细：

- `npx vitest run tests/unit/audit05-review-coherence.test.mjs`：3 条，覆盖旧表兼容、富数组规范化/不可变输入、各 ws 保存/回读、上游旧 JSON/迟到入队、重建保留、判分投影的 canonicalId/id 别名。
- `npx vitest run tests/render/audit05-detail-and-practice.test.mjs`：5 条，覆盖校验成功先于刷新、失败/旧详情不回退；同实例切题清零、图谱失败重试与成功复用；取消旧代后仍 loading、迟到回包/卸载拒写、token 防锁死；换短卷显首题且旧判分不污染；父层旧详情不覆盖、校验后即时显示、关闭后迟到不复活。
- `npx vitest run tests/smoke/pool-review.test.mjs tests/smoke/review-projection.test.mjs tests/unit/pool-naoku.test.mjs tests/unit/pool-tuxing.test.mjs tests/unit/review-store.test.mjs tests/unit/mirror-columns.test.mjs`：主回归与此前投影/回读及人工校验；新增 REVIEWAPI-10 真实 HTTP 旧客户端错误答案不能按旧值判对、主动错题/回炉一致。
- 静态守卫按意图同步：C49-B3 接受规范化投影 `view.kadian/module`（真实深链行为不变）；BL-API-26 的单测允许 idle/err 门控，新旧行为由实际图谱失败重试与成功复用回归锁住；SEARCHINT-08 保留 `onPickDetail={pick}` 原生契约；不删弱旧门禁断言来换取绿。
- 迭代记录：最终实跑之前一次全量用于发现两处需同步的静态守卫（C49-B3 / BL-API-26），以及真实组件旅程中暴露的 `poolOptionsOf` 独立 re-export 不被 combo 合并导致的运行时错误；修正为显式本地转发函数后，最终全量 0 失败。最初并行另跑定向 smoke 时撞占同一 8495 测试端口（`ECONNREFUSED`），全量结束后单车道重跑 12 个定向文件 106/106 通过，未把并发端口冲突算作产品失败或行为证据。

## 4. 影响面与保留项

- 影响：人工校验/错题/回炉/深度题库列表和客户端单题/分层练习生命周期；不修改题库摄入、上游、版本、API schema 或发布包。`package.json` 仍 1.54.1、未打 tag/push/npm 发布。
- `BL-DATA-07` 上游漂移复核、`BL-UI-04` Obs/Papers 拆分、`BL-UI-13` 判别联合/虚拟化、`BL-REL-03` 发布与市场更新仍未纳入本轮；图片自有长期缓存继续是独立媒体例外。
- 本轮未对主力运行实例写库或热重载，没有声称新构建已在主力桌面包长期运行或浏览器全旅程通过。AUDIT-04 的隔离 Cordis/浏览器证据保留在研究 63，不与本轮组件夹具证据混用。
