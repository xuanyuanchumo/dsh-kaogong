---
title: 评审报告存放目录
status: current
updated: 2026-11-20
---

# 评审报告存放目录

> 每次开 PR 前的评审报告存到这里，命名：`YYYY-MM-DD-<主题>.md`
> 模板见 [../REVIEW.md](../REVIEW.md) §6

## 为什么报告要落盘

评审结论如果只存在于对话里，就无法被追溯——「上次为什么这么决定」在下一次改动时会重新变成争论。
本项目的既有传统是**事故簿落文件**（`INCIDENTS.md` R1–R28），评审报告是同一原则的延伸。

## 保留策略

- 报告**不删除**（历史靠 Git）
- 被后续报告取代时，在旧报告顶部加一行：`> 已由 <新报告文件名> 取代`
- 报告中的 minor 项必须同步登记到 [../BACKLOG.md](../BACKLOG.md)

## 清单

| 报告 | 主题 | 结论 | blocker 数 |
|---|---|---|---|
| [2026-11-20-workflow-governance.md](./2026-11-20-workflow-governance.md) | 工作流治理落地（四员独立评审） | CHANGES-REQUESTED → 11 项已修，2 项待用户决策 | 2（B1 分支迁移 / B2 版本不采纳） |
| [2026-11-27-架构漂移治理.md](./2026-11-27-架构漂移治理.md) | 架构漂移治理（MIME/consumer/血缘/文档） | PASS（无 blocker/major，3 minor 已处理） | 0 |
| [p0-gui-verification.md](./p0-gui-verification.md) | P0 修复沙箱 GUI 实证（焦点环/减弱动效/深色模式） | PASS（三项实证通过） | 0 |
| [2026-12-14-hotfix-drill.md](./2026-12-14-hotfix-drill.md) | hotfix 流程桌面演练（BL-PROC-09） | 演练通过 → 暴露规范重复行缺陷（已修）+ 确立三条顺序不变式；真实流程仍待实战验证 | 0 |
| [2026-12-31-domain-ingest-worker.md](./2026-12-31-domain-ingest-worker.md) | 按需域摄入迁入受管 worker（v1.56.2，BL-LIFE-10） | PASS（本地可验证范围；真实安装验收边界见发行说明） | 0 |

| [2026-12-31-data13-readonly-cleanup.md](./2026-12-31-data13-readonly-cleanup.md) | Windows 只读 Git pack 仓库删除修复（v1.56.3，BL-DATA-13） | PASS（本地与自有沙箱；真实 Host 1.56.3 发布后复验见发行说明） | 0 |

| [2026-12-31-ui24-graph-generation-replay.md](./2026-12-31-ui24-graph-generation-replay.md) | 图谱引擎重建受控状态重放（v1.56.4，BL-UI-24） | PASS（本地与全量可验证） | 0 |

| [2026-12-31-audit04-answer-normalize.md](./2026-12-31-audit04-answer-normalize.md) | 判分答案归一化单一事实源（v1.56.5，BL-AUDIT-04 子项） | PASS（本地与全量可验证） | 0 |

| [2026-12-31-api28-readme-facts-gate.md](./2026-12-31-api28-readme-facts-gate.md) | README 事实同步门禁与关系边数修正（v1.56.6，BL-API-28 子项） | PASS（本地与远端 verify） | 0 |

| [2026-12-31-api28-search-dedupe.md](./2026-12-31-api28-search-dedupe.md) | 统一检索 provider 去重与缺省全源（v1.56.7，BL-API-28 子项） | PASS（本地与远端 verify） | 0 |
| [2027-01-01-audit06-v1570-release.md](./2027-01-01-audit06-v1570-release.md) | 审计迭代发布候选 v1.57.0（BL-AUDIT-06 / BL-REL-04） | 本地候选PASS；远端verify与真实启用记录待完成，独立全矩阵不在本报告PASS范围 | 0（已知待关闭门禁不预填） |
| [2027-01-02-audit10-v1580-release.md](./2027-01-02-audit10-v1580-release.md) | 审计迭代 v1.58.0 发布候选（BL-REL-04 / BL-AUDIT-10） | 发布前四视角自查 PASS；桌面升级/全矩阵不在本报告认证范围 | 0（已知待关闭门禁不预填） |
| [2027-01-02-audit11-v1581-release.md](./2027-01-02-audit11-v1581-release.md) | v1.58.1 WAL 写事务补丁候选（BL-AUDIT-11） | 发布前自查 PASS；高并发压力/真实桌面升级/全矩阵不认证 | 0（已知待关闭门禁不预填） |
