---
title: 01 · PageRank 幂迭代：从「被引用的权重」到「知识点的出题优先级」
status: current
updated: 2026-11-26
---
# 01 · PageRank 幂迭代：从「被引用的权重」到「知识点的出题优先级」

> dsh-kaogong 研究文档 · cycle-19 · 全部落地代码可在本仓库定位验证

## 1. 数学定义

PageRank 把「重要性」定义为**被指向量的不动点**：一个节点重要，当且仅当指向它的节点本身重要。幂迭代形式：

```
PR(v) = (1-d)/N + d · Σ_{u∈In(v)} PR(u)/Out(u)
```

- `N` 节点总数，`d=0.85` 阻尼系数（随机游走者以 0.15 概率跳到任意页面，保证收敛与防死循环）
- 收敛判据：两次迭代的最大变化量 < ε（本实现取 40 轮硬上限）

## 2. 本插件代码落地

| 落点 | 内容 |
|---|---|
| `src/shared/kernel.ts:67-92` `pageRank(nodes, edges)`（客户端 `src/client/graph-analytics.ts:88-92` re-export） | **共享全量 PageRank**：幂迭代 40 轮，d=0.85，初始 1/N。cycle-60 起服务端/客户端同源（旧文档落点 `graph-analytics.ts:80 graphLocalPageRank` 已漂移——实现体已外提 kernel，client 仅 re-export） |
| `src/server/http.ts`（图谱域，经 graphCache 按 wsKey 分槽） | 服务端 PageRank：健康度加权模型的一部分，输出 top12 概览 |
| `src/shared/manifest.ts` | `NODE_META` 声明 pagerank 着色档位（五停渐变 min-max 归一） |

**确定性纪律**：迭代顺序固定（按节点数组序），无 `Math.random` —— 同输入两次输出深相等，smoke 有断言。这是把数学算法搬进生产代码的第一守则：**可复现性优先于理论最优**。

## 3. 中文思维：语言/学习场景启发

- **知识点重要性排序**：考点 A 被 20 道题引用、且引用它的题目本身是高频考点 → A 的 PageRank 高 → 出题优先级高。这正是「抓主要矛盾」的量化表达：**矛盾的权重由矛盾网决定，不由单点计数决定**。
- **语言学习类比**：背单词时，出现在高频句型里的词先学——「被好句子指向的词是好词」。PageRank 把这种直觉变成可计算的传递闭包。

## 4. 工程实践价值

1. **零依赖幂迭代**：40 轮 × O(E) 在 V≈140、E≈300 的能力图上 <5ms，无需矩阵库。
2. **min-max 归一取色**：分数分布长尾时线性归一会把多数节点压到同一色阶——本实现按五停渐变（GRAPH_SEQ_STOPS）分段，视觉可分性更好。
3. **服务端 top12 + 客户端全量补全**：传输量与渲染需求的折中——「服务器算概览，客户端算细节」的分层计算模式。

## 5. 验证方式

```bash
node smoke.test.mjs   # 图指标含密度/分量/PR 断言（E3 域）
node render.test.mjs  # 图谱着色档位渲染断言
```

确定性断言：同一图数据调用 `graphLocalPageRank` 两次，结果深相等（smoke 固化）。
