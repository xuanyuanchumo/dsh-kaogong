---
title: 评审报告 · 按需域摄入迁入受管 worker（v1.56.2）
status: current
updated: 2026-12-31
---

# 评审报告 · 按需域摄入迁入受管 worker（2026-12-31）

评审对象：`feature/LIFE-16-desktop-ack-repro` 上的 `src/server/dataGate.ts`、`src/adapters/domainIngestWorker.ts`、`tests/unit/domain-ingest-worker.test.mjs` 及发布文档/版本 `1.56.2`。

## 结论

**PASS（本地可验证范围）**。真实规模复验证明按需入库期间宿主控制请求不再被项目同步摄入阻塞；真实桌面安装器验收不在本次结论范围。

## 四视角

| 评审员 | 关注点与结果 |
|---|---|
| reviewer-code | 正确性：worker 独立 SQLite 连接与原子事务、先关连接后交付终态；主线程单飞/冷却/代际/广播保持；取消、工厂失败、worker 异常与正常退出均经 `startOwnedWorker` 归属，不伪造退出。无 blocker/major。 |
| reviewer-git | 仓库卫生：仅改源码、测试和发布文档；忽略目录中的运行副本/证据未跟踪；版本三锚点、lock、facts 同步；无凭据或用户数据入包。无 blocker。 |
| reviewer-issues | 需求闭环：已用真实规模 `gwy-zhenti` 首次摄入复现 70,598 ms 阻塞，并在修复后验证 `update-tasks` 1 ms、正常退出到安装前拦截；不把该结果写成 J 旧 Profile 5 秒强退全部修复或官方真装通过；遗留 BL-DATA-13 与真实 rc2 安装边界已在发行说明列明。 |
| reviewer-release | 发布完备：CHANGELOG 有 `[1.56.2]` 段，发行说明含测试说明、影响面、边界与回退；版本三锚点一致；`npm pack --dry-run` 与文档四门通过后走 release PR、tag、npm 发布与 GitHub Release 核验。 |

## 验证证据

- `npm run build` 通过；`npx vitest run tests/unit/domain-ingest-worker.test.mjs` 3/3 通过；相关 smoke/unit 共 46 项通过。
- `KG_REPOS_DIR=D:\Projects\TraeProjects\kaogong\data npm run test:all`：Loader 通过，Vitest 150 文件 / 1,212 测试通过。
- 真实规模自有副本修复前/后：`update-tasks` 70,598 ms → 1 ms；主线程探针最大 817 ms、p95 4 ms；官方确认后正常 `shutdown-complete → exit 0`（1,529 ms），到 NSIS 启动前拦截。真实安装/缓存/数据库未改。
