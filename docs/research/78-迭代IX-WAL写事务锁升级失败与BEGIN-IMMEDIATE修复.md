---
title: 78 · WAL 写事务锁升级失败与 BEGIN IMMEDIATE 修复（BL-AUDIT-11）
status: current
updated: 2027-01-02
---

# 78 · WAL 写事务锁升级失败与 BEGIN IMMEDIATE 修复（BL-AUDIT-11）

> 基线：v1.58.0 已发布（main `c1fb1ce`、tag `v1.58.0`、npm `1.58.0`），回灌 `develop @ ddccd50` 后的 push CI 暴露；补丁按 v1.58.1 前滚，不改写已发布 v1.58.0 及其 tag。真实宿主、真实库只读未动。

## 1. 现象与复现

- 回灌 PR #121 合并到 develop（merge `ddccd50`）后，develop push CI run `53262062521` 在 `tests/unit/audit09-quality-closure.test.mjs` 的「reset 清 JSON 后必须显式清库，/api/wrong 与 /api/stats 不再自相矛盾」失败：`status.writeQueue.healthy === false`；其余 173 文件 / 1317 测试通过。
- 同提交的 PR #121 verify run `53261491760` 与前一版 1.58.0 候选隔离全量均通过；本轮在本地循环复跑该用例（隔离 `KG_DATA_DIR=_tmp/iter19-fresh-root`、固定上游只读 `../data`）5 次内复现 2 次，不是纯 CI 偶发。
- 仅在测试断言补充队列快照（`enqueued:5, done:4, failed:1, dropped:0, depth:0`）与临时捕获被队列吞掉的异常后定位：失败任务是 `saveProgress` 入队的进度镜像，`mirrorProgressToDb` 抛出 `SQLITE_BUSY/database is locked`（code `ERR_SQLITE_ERROR`, errcode 5）。失败连接快照 `PRAGMA busy_timeout=5000`、`journal_mode=wal`、`isTransaction=false`。
- 最小真实双连接 WAL 演示：连接 A `BEGIN` + `SELECT`（建立读快照），连接 B `UPDATE` 并提交；A 再首次 `INSERT` 立即在 **0ms** 抛 `SQLITE_BUSY_SNAPSHOT`（errcode 517），完全不受 `busy_timeout=5000` 约束。`BEGIN IMMEDIATE` 则在事务开始先取得写锁，另写者持锁时按 busy_timeout 等待。
- 触发链：启动期后台 `poolImageBackfillWorker` 已使用 `BEGIN IMMEDIATE` 写同一 WAL 库；主连接 `mirrorProgressToDb` 根事务用 deferred `BEGIN`，先读 `question_review`（及 wrong_book 查询）后写 `user_kv`；若期间回填 worker 提交，写锁升级必败，镜像失败并让写队列 failed=1、health=false。队列本身是可靠的（真实异常被计数可查）。

## 2. 修复

- `src/adapters/poolWriteQueue.ts` 的 `beginGate(db)` 改 `db.exec('BEGIN IMMEDIATE')`，统一覆盖 `withTx`、`withTxAsync` 的同步/异步根事务（嵌套深度、COMMIT/ROLLBACK 错误传播、owner 与租约语义保持不变）。`withTxAsync` 的根排队 lease 确保同一连接只有一个根写事务。
- 同步修改直接写事务的四个路径：`poolConnection.openPoolDb` 可选 `opts.rebuild` 清库事务、`poolMaintenance` 的 `backfillPlaceholderFlags` 与 `repairPaperModules` 回填事务、`poolUserWrites.putImportBatch`。只读快照事务（`poolSnapshotWorker`/`poolTopicsWorker`）保持 deferred `BEGIN`，避免不必要写锁。
- 新增 `tests/unit/audit11-begin-immediate.test.mjs`（3 项）与 `tests/_harness/sqlite-lock-holder.mjs`：独立 worker 线程先 `BEGIN IMMEDIATE` 持写锁 260ms；主连接 `withTx`、`withTxAsync` 先读后写，验证等待 ≥120ms 后成功提交且嵌套事务结果完整；失败回滚后无残留事务。旧 deferred 代码在持锁时会在 0ms 立即 SQLITE_BUSY。
- 版本策略：v1.58.0 已 tag/Release/npm 发布且下游可安装，不可原地改写；按 semver 补丁 **v1.58.1** 前滚，v1.58.0 证据保留。完整证据在最终 CI/发布后回填。

## 3. 验证

- 补丁后定向：`audit11-begin-immediate` 3/3；`write-queue` 8/8、`lifecycle-teardown` 20/20、`rebuild-safety` 5/5、`audit04-rebuild-cancel` 5/5、`audit09-quality-closure` 9/9，合计 6 文件 **50/50**（`_tmp/iter21-begin-immediate-target.log`）。
- `audit09-quality-closure` 连续复跑 **12/12 通过**（修复前 5 次内 2 次失败）；相关数据/回归 `pool-review`、`history`、`review-projection`、`review-store`、`field-shape-regressions`、`audit08-data-flow`、`materialized-flags-fresh`、`pool-migration`、`data-integrity` 等 10 文件 **70/70**（`_tmp/iter21-tx-related-target.log`）。
- **变异验证**：临时把编译产物 `dist/adapters/poolWriteQueue.js` 的 `BEGIN IMMEDIATE` 改回旧 `BEGIN` → `audit11-begin-immediate` 的 sync/async 持锁两项**立刻 database is locked 失败**（2 failed | 1 passed，`_tmp/iter21-audit11-mutation.log`）；恢复并由 `npm run build` 重新构建通过，证明回归真实守护锁升级语义而非只测当前成功。
- **PR #122 CI**：head `288b0c5`（代码 `c1f62eb` + 研究78/索引/BACKLOG 文档），verify run **53265881061 SUCCESS（4m47s）**；随后 squash 合并 develop `81a545b`（2027-01-02 07:30:18Z）。版本三锚点/package-lock/CHANGELOG 正式 [1.58.1]/发行说明 v1.58.1/facts/README 受管区 → 1.58.1；**1.58.1 候选最终隔离全量** `_tmp/iter21-test-all-v1581.log`（KG_DATA_DIR=_tmp/iter19-fresh-root）：构建通过、Loader 21/21、Vitest **175/175 文件 / 1321/1321 测试**、EXIT=0、272.07s；docs:check 127 篇 C1–C7、facts:check 7 类、facts:sync:check、docs:api:check 83 端点、git diff --check 通过。**v1.58.1 发布实绩**：release/v1.58.1 PR **#123** verify run **53267488525 SUCCESS（3m48s，head 17caa7a）**，以 merge commit 合并 main **b55d722516085abac55d2b8cbc406842b6b123fa**（父 c1fb1ce + 17caa7a，2027-01-02 07:45:11Z）；main push CI **53267935566 SUCCESS**；annotated tag **v1.58.1**（对象 2c32a9d611199ba183a763b5b8fd9ba3e72c11f1，指向 b55d722）；tag Release workflow **53268032018 SUCCESS**，GitHub Release v1.58.1 非 draft/非 prerelease（publishedAt 2027-01-02T07:46:16Z）。npm 官方源 vault_run 发布回执 + dsh-kaogong@1.58.1，即时复验 404 异步延迟未重发；随后版本端点 HTTP200、packument time 2027-01-02T07:49:37.760Z、latest=1.58.1、gitHead b55d722、shasum 5748737450a615e8dcf7d131fcd0ec64d7abf905、integrity sha512-66Yo8OKQstID2zt7jGI++tEi+xEWT9yuT8lQpdrkDecm+WjGJ3vheu7FLcjaKihXoRPMVdlRNq9rB0WzJu/PTA==；官方 tarball 2,670,659B 本地重算 SHA-1/SHA-512 均匹配（_tmp/iter22-npm-verify.log，NPM_VERIFY_OK true），316 文件、package/manifest 1.58.1/83 端点、client 1,042,130B combo、8 worker、含发行说明与研究78、data 仅 study-plan.md、无 DB/凭据。v1.58.0 的 main/tag/npm 1.58.0 未改写。回灌分支 feature/REL-31-backmerge-v1581 从 main b55d722 切出，提交发布证据 1d806f1，经回灌 PR #124（verify run 53268909820 SUCCESS 4m38s）以 merge commit **a6df6d416ceefd0bfc2c4304dff74cab6cb2fbeb** 合入 develop（2027-01-02 08:00:40Z）；回灌后 develop push CI **53269444536 SUCCESS**（head a6df6d4）；真实宿主只读仍 1.57.0 pid71000 port8400 HTTP200，真实库 1,519,247,360B mtime 2027-01-01 14:17:52 +08:00 未变；未部署 1.58.1/未桌面升级，BL-LIFE-11/PERF-09/AUDIT-07 保留。
- 真实宿主只读保持 1.57.0（8400 pid71000）与真实库元数据未变；不向真实宿主部署 1.58.1、未做桌面升级/NSIS；BL-LIFE-11/BL-PERF-09/BL-AUDIT-07 不认证。
