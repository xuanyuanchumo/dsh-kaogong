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
// graphMetrics/graphDensity/healthScore 在图语义层（graph-manifest），不在算法族——两者是不同职责，勿混
import { graphMetrics, graphDensity, healthScore } from '../../dist/shared/graph-manifest.js'
// 客户端本地兜底必须与服务端**同口径**（MA-05/MA-06 都栽在「两份实现不一致」）
import { graphLocalAnalytics } from '../../dist/client/graph/graph-analytics.js'
// MA-09：percentile 的「输入须已排序」从文字契约升级为机器契约
import { percentile } from '../../dist/shared/kernel.js'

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
   * ── 缺陷（MA-06，2026-12-25 加固）──
   *   旧式 `density = E/(V(V-1))` 是**有向**公式；若平行边/双向边出现，
   *   E 可能超过 V(V-1)/2 → ρ > 1 → 被 `healthScore` ×10 放大后 Math.min(1,…) 截断
   *   → 连通性项**饱和**，健康分虚高、失去诊断意义。
   *
   * 实测（当前真实图谱 V=124/E=228）：无平行边/双向边 —— 尚未触发；但公式
   * 在合法输入下不满足值域不变量，属于定义层缺口。
   *
   * 修法：改**无序节点对**口径（`graphDensity`）—— 任意平行边/反向边只计一次，
   * 值域恒 ∈[0,1]；`healthScore` 的 activeRate 先 clamp 再放大。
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
  // 解析解：三对无序对全连 → 无向密度恰为 1（不是 2，也不是 0.5）
  expect(m.density, '双向三角形（6 条有向边 / 3 个无序对）无向密度解析解 = 1').toBeCloseTo(1, 4)
  // 平行边不改变密度（同一对只计一次）
  const parallel = []
  for (let i = 0; i < 5; i++) parallel.push(edge('a', 'b'), edge('b', 'c'))
  expect(graphDensity(nodes, parallel), '平行边 ×5 的密度应等于路径图 P3 的 2/3').toBeCloseTo(2 / 3, 6)
  // 自环不计入（a!=b 才构成对）
  expect(graphDensity(nodes, [edge('a', 'b'), edge('a', 'a'), edge('b', 'b')]), '自环不应虚增密度').toBeCloseTo(1 / 3, 6)
  /**
   * ── 变异探针（必须走 **graphMetrics** 而不是只调 graphDensity）──
   *   第一版守卫只断言「≤1 / ≥0」与「双向三角形 = 1」，实测**旧有向公式给出的
   *   双向三角形值恰好也是 1**（E=6/(3·2)=1）→ 变异根本没被抓到（守卫假绿）。
   *   换成「旧式必不等于新口径」的两张图：
   *     · P3（2 条边）：旧 2/6=0.3333 · 新 2/3=0.6667
   *     · 4 条平行边：旧 4/6=0.6667 · 新 1/3=0.3333
   *   只要 graphMetrics 退回有向式，这两条必红。
   */
  const p3 = graphMetrics(nodes, [edge('a', 'b'), edge('b', 'c')])
  expect(p3.density, 'P3 无向密度解析解 2/3（旧有向式会得 0.3333 → 变异被抓）').toBeCloseTo(2 / 3, 4)
  const fourParallel = [edge('a', 'b'), edge('a', 'b'), edge('a', 'b'), edge('a', 'b')]
  expect(graphMetrics(nodes, fourParallel).density, '4 条平行边只算 1 个无序对 → 1/3（旧有向式会得 0.6667）').toBeCloseTo(1 / 3, 4)
})

test('MA-06b 密度两端同口径：服务端 graphDensity 与客户端 graphLocalAnalytics 一致', () => {
  /**
   * 「同一指标两份实现」是本仓反复栽跟头的地方（MA-05 集聚系数、MA-01 Brandes）。
   * 两端都改完后必须锁死：对同一张图给出相同密度，否则 UI 兜底切换时数字会跳。
   */
  const cases = [
    { name: '路径图 P3', nodes: mk(['a', 'b', 'c']), edges: [edge('a', 'b'), edge('b', 'c')], expect: 2 / 3 },
    { name: '双向三角形', nodes: mk(['a', 'b']), edges: [edge('a', 'b'), edge('b', 'a')], expect: 1 },
    { name: '空图', nodes: [], edges: [], expect: 0 },
    { name: '单节点', nodes: mk(['a']), edges: [], expect: 0 },
  ]
  for (const c of cases) {
    const srv = graphDensity(c.nodes, c.edges)
    const cli = graphLocalAnalytics(c.nodes, c.edges).density
    expect(srv, `${c.name}：服务端密度解析解`).toBeCloseTo(c.expect, 4)
    expect(cli, `${c.name}：客户端密度应与服务端同值，实得 ${cli} vs ${srv}`).toBeCloseTo(srv, 4)
  }
})

test('MA-06c 越界密度不得让健康分连通性项饱和（防旧快照/异常输入污染）', () => {
  /**
   * 即使调用方传入 density=5（旧有向快照 / 脏数据），healthScore 也必须先 clamp：
   * 连通性项 = connectivity + activeRate = 0.9 + 1 → min(1,…)=1 会饱和。
   * 本断言只要求「函数不抛错且 total ∈ [0,100]」+「factors 里的 connectivity 仍如实反映孤儿数」，
   * 防止把异常输入变成 NaN 或负分。
   */
  const h = healthScore({
    metrics: { V: 100, density: 5, orphans: new Array(10).fill('x') },
    telemetry: { endpoints: {} }, banks: { ready: 1, total: 2 },
  })
  expect(Number.isFinite(h.total), '健康分必须有限（不得 NaN/Infinity）').toBe(true)
  expect(h.total).toBeGreaterThanOrEqual(0)
  expect(h.total).toBeLessThanOrEqual(100)
  expect(h.factors.connectivity, '连通性因子应如实反映孤儿数（0.9），不被密度放大掩盖').toBeCloseTo(0.9, 3)
  // 负密度 / NaN 也不得破坏值域
  for (const bad of [-3, NaN, 'abc', undefined]) {
    const hb = healthScore({ metrics: { V: 10, density: bad, orphans: [] }, telemetry: { endpoints: {} }, banks: { ready: 0, total: 0 } })
    expect(Number.isFinite(hb.total), `density=${String(bad)} 时健康分不得非有限`).toBe(true)
    expect(hb.total).toBeLessThanOrEqual(100)
  }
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

test('MA-09 percentile：乱序输入不再静默给出错数（乱序 = 已排序结果）', () => {
  /**
   * ── 缺陷 ──
   *   `percentile(sorted, p)` 的「输入须已排序」只是**文字契约**——签名与实现都不检查。
   *   传未排序数组时：p95 取到「第 ⌈0.95n⌉ 个**位置**上的值」，它可能大于 max、小于 p50，
   *   但**看起来就是一个合法的 p95**。本仓「诚实降级优于静默错误」在此适用。
   *
   * 修法：加 O(n) 单调非降检测，乱序时取副本排序后再算（不抛错——热路径不能因脏入参崩）；
   *       `assumeSorted: true` 可跳过检测。
   */
  const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  const shuffled = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5]
  for (const p of [0, 25, 50, 90, 95, 99, 100]) {
    expect(percentile(shuffled, p), `乱序数组的 p${p} 必须等于已排序后的结果`).toBe(percentile(sorted, p))
  }
  // 正解对照：最近秩法 p95(1..100)=95、p50(1..10)=5
  expect(percentile(sorted, 95)).toBe(10)   // n=10 → ceil(0.95*10)=10 → idx 9 → 10
  expect(percentile(sorted, 50)).toBe(5)
  // 不修改入参数组（纯函数契约）
  expect(shuffled[0], '入参不得被就地排序改动').toBe(10)
  // 乱序结果不得越出样本值域（旧缺陷会给出越界"分位"）
  const valley = [100, -1, 50]
  const p95 = percentile(valley, 95)
  expect(p95).toBeGreaterThanOrEqual(Math.min(...valley))
  expect(p95).toBeLessThanOrEqual(Math.max(...valley))
  expect(p95, '排序后 p95 应取最大值 100（旧实现会取位置值 50）').toBe(100)
  // assumeSorted 跳过检测：已排序输入下结果一致
  expect(percentile(sorted, 95, { assumeSorted: true })).toBe(10)
  // 边界：空/非数组/NaN p/越界 p 一律收敛，不返回 undefined（原 BL-KERNEL-01 契约不变）
  expect(percentile([], 50)).toBe(0)
  expect(percentile(null, 50)).toBe(0)
  expect(percentile([3, 1, 2], NaN)).toBe(1)
  expect(percentile([3, 1, 2], 999)).toBe(3)
  expect(percentile([3, 1, 2], -5)).toBe(1)
})
