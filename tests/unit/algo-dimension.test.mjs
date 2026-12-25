/**
 * tests/unit/algo-dimension.test.mjs —— 算法量纲守卫（MA-01/02/05/06）
 *
 * ── 为什么需要「量纲」这一层守卫 ──
 *   既有图算法守卫（`graph-analytics.test.mjs`）绝大多数断言形如
 *   `expect(score).toBeGreaterThanOrEqual(0)`——这是个**恒真的下界**。
 *   于是 Brandes 归一化多除一个 2（上限变 2 而非 1）在仓里存活了很久：
 *   分数永远是正数，断言永远绿。
 *
 *   教训：**只测「存在且非负」等于没测**。归一化后的量必须有明确值域，
 *   而值域是可以用数学构造的极值图**精确验证**的（不是「看起来差不多」）。
 *
 * ── 判据 ──
 *   对每个归一化算法，构造一个**已知解析解**的图：
 *     · 路径图 P3（a-b-c）：中间点介数 = 1（端点 = 0）
 *     · 星形图 S4：中心点介数 = 1
 *     · 完全图 Kn：所有点集聚系数 = 1
 *     · 三角 + 孤立点：平均集聚（Watts-Strogatz 口径）= 1（孤立点不计入分母）
 *   断言「恰好等于解析解」，而不是「大于 0」。
 */
import { test, expect } from 'vitest'
import { brandesBetweenness, clusteringCoefficient, degreeAnalysis } from '../../dist/shared/graph-algorithms.js'
// graphMetrics 在图语义层（manifest 族），不在算法族——两者是不同职责，勿混
import { graphMetrics } from '../../dist/shared/manifest.js'

/** 造节点（id 决定确定性排序） */
const mk = (ids) => ids.map(id => ({ id, type: 'view' }))
/** 造无向边（本仓图语义里 source/target 只是端点，算法按无向处理） */
const edge = (a, b) => ({ source: a, target: b, type: 'consumed-by' })

test('MA-01a Brandes 归一化上界 = 1（路径图 P3 中间点解析解为 1）', () => {
  const nodes = mk(['a', 'b', 'c'])
  const edges = [edge('a', 'b'), edge('b', 'c')]
  const out = brandesBetweenness(nodes, edges)
  const b = out.find(x => x.id === 'b')
  expect(b, '中间点应出现在结果里').toBeTruthy()
  /**
   * 归一化无向介数的解析解：唯一最短路对 (a,c) 的最短路经过 b →
   * `CB(b) = 1`（双计数后用 (V-1)(V-2) 归一）。
   * 旧缺陷下这里是 2 —— 上限错了但「≥0」永远成立，所以旧守卫测不出。
   */
  expect(b.score, '路径图中间点归一化介数应为 1（上界错误会让它是 2）').toBeCloseTo(1, 3)
  // 端点介数必然为 0
  expect(out.find(x => x.id === 'a')?.score ?? 0).toBe(0)
  expect(out.find(x => x.id === 'c')?.score ?? 0).toBe(0)
})

test('MA-01b Brandes 归一化上界 = 1（星形图 S4 中心点解析解为 1）', () => {
  const nodes = mk(['hub', 'x', 'y', 'z'])
  const edges = [edge('hub', 'x'), edge('hub', 'y'), edge('hub', 'z')]
  const out = brandesBetweenness(nodes, edges)
  const hub = out.find(x => x.id === 'hub')
  expect(hub, '中心点应出现在结果里').toBeTruthy()
  // 星形图中心位于全部 3 对叶子的最短路上，且是归一化满值
  expect(hub.score, '星形图中心归一化介数应为 1').toBeCloseTo(1, 3)
  for (const leaf of ['x', 'y', 'z']) {
    expect(out.find(i => i.id === leaf)?.score ?? 0, `叶 ${leaf} 介数应为 0`).toBe(0)
  }
})

test('MA-01c Brandes 所有分数落在 [0,1]（量纲不变量）', () => {
  /**
   * 归一化函数的定义域就是 [0,1]。这条是**通用不变量**，
   * 覆盖上面两个具体构造之外的形态（含不连通图）。
   */
  const cases = [
    { nodes: mk(['a', 'b', 'c']), edges: [edge('a', 'b'), edge('b', 'c')] },
    { nodes: mk(['h', 'x', 'y', 'z']), edges: [edge('h', 'x'), edge('h', 'y'), edge('h', 'z')] },
    // 不连通：两个独立三角
    {
      nodes: mk(['a1', 'a2', 'a3', 'b1', 'b2', 'b3']),
      edges: [
        edge('a1', 'a2'), edge('a2', 'a3'), edge('a1', 'a3'),
        edge('b1', 'b2'), edge('b2', 'b3'), edge('b1', 'b3'),
      ],
    },
    // 完全图 K4
    {
      nodes: mk(['1', '2', '3', '4']),
      edges: [edge('1', '2'), edge('1', '3'), edge('1', '4'), edge('2', '3'), edge('2', '4'), edge('3', '4')],
    },
  ]
  for (const { nodes, edges } of cases) {
    for (const it of brandesBetweenness(nodes, edges)) {
      expect(it.score, `${it.id} 介数越界（应 ∈ [0,1]）`).toBeGreaterThanOrEqual(0)
      expect(it.score, `${it.id} 介数越界（应 ∈ [0,1]，>1 说明归一化分母少了双计数因子）`).toBeLessThanOrEqual(1.0001)
    }
  }
})

test('MA-05 平均集聚系数：孤立点不计入分母（三角 + 孤立点 = 1.0）', () => {
  const nodes = mk(['a', 'b', 'c', 'lonely'])
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')]
  const { avg } = clusteringCoefficient(nodes, edges)
  /**
   * Watts-Strogatz 定义域是「有邻居的节点」（k≥2）。
   * 三角内三点 c=1；孤立点 k=0 → 公式分母为 0，**无定义**，不计入平均。
   * 故解析解是 1.0。
   * 错误口径（把孤立点当 0 混入、分母用 V）会给出 0.75——
   * 这正是客户端与服务端曾各自算出的两个不同答案（MA-05）。
   */
  expect(avg, '三角 + 孤立点的平均集聚应为 1.0（0.75 = 把无定义点当 0 混入）').toBeCloseTo(1, 3)
})

test('MA-05b 完全图 Kn 的集聚系数 = 1（每个节点邻居全互连）', () => {
  const nodes = mk(['1', '2', '3', '4', '5'])
  const edges = []
  const ids = ['1', '2', '3', '4', '5']
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) edges.push(edge(ids[i], ids[j]))
  }
  const { avg, top } = clusteringCoefficient(nodes, edges)
  expect(avg, '完全图平均集聚应为 1').toBeCloseTo(1, 3)
  // 每个节点都是 1
  for (const t of top) expect(t.c, `${t.id} 在完全图里集聚应为 1`).toBeCloseTo(1, 3)
})

test('MA-06 密度在平行边下不得 > 1（无向分母 V(V-1)/2）', () => {
  /**
   * ── 缺陷 ──
   *   `graphMetrics` 的 density 若用有向公式 `E/(V(V-1))`，在**平行边/双向边**场景
   *   （本仓 `buildGraph` 会同时产出 produces 与 consumed-by 两条方向相反的边！）
   *   E 可能超过 V(V-1)/2 → 无向密度 ρ > 1，而被 `healthScore` ×10 放大后截断
   *   → 连通性项**饱和**，永远满分。
   *
   * 本条断言：密度在「每对节点都有正反两条边」的极端图上仍 ≤ 1。
   */
  const nodes = mk(['a', 'b', 'c'])
  const edges = [
    edge('a', 'b'), edge('b', 'a'),
    edge('b', 'c'), edge('c', 'b'),
    edge('a', 'c'), edge('c', 'a'),
  ]
  const m = graphMetrics(nodes, edges)
  expect(m.density, '双向边把 E 翻倍，密度不得越界 > 1').toBeLessThanOrEqual(1.0001)
  expect(m.density, '密度不得为负').toBeGreaterThanOrEqual(0)
})

test('MA-DIM-01 度分析：total = in + out，极值图解析解', () => {
  /**
   * 度分析是着色/直方图/孤儿判据的输入，量纲错了会连带一片。
   * 星形图：中心 total=3（3 条边各贡献 1 入或出），叶 total=1。
   */
  const nodes = mk(['h', 'x', 'y', 'z'])
  const edges = [edge('h', 'x'), edge('h', 'y'), edge('h', 'z')]
  const deg = degreeAnalysis(nodes, edges)
  expect(deg.degree['h'].total, '星形中心度应为 3').toBe(3)
  expect(deg.degree['x'].total, '叶节点度应为 1').toBe(1)
  // 不变量：所有节点的 total 之和 = 2E（无向图握手定理）
  const sum = Object.values(deg.degree).reduce((s, d) => s + (d.total || 0), 0)
  expect(sum, '握手定理：Σdeg = 2E').toBe(2 * edges.length)
})
