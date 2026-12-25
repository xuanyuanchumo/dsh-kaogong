/**
 * shared/graph-algorithms.ts — 图语义色板 + 九个图算法（BL-SPLIT-01，从 graph-manifest 再拆）
 *
 * ── 为什么与「图构建」分开 ──
 *   `graph-manifest.ts` 拆分后仍有 713 行，内含两类东西：
 *     · **图构建与指标**（buildGraph 把能力声明变成节点/边；components/graphMetrics/healthScore
 *       在此基础上算密度/连通分量/健康度）—— 依赖 CAPABILITIES（运行时注入）与遥测数据；
 *     · **图语义与算法**（NODE_META/EDGE_META 色板 + degreeAnalysis/labelPropagation/
 *       clusteringCoefficient/brandesBetweenness/topoLayers/最短路径/邻域/反向可达/layeredLayout）
 *       —— 全是 `(nodes, edges) → 结果` 的**纯函数**，不依赖能力声明、不依赖遥测。
 *
 *   后者的读者是「调图谱参数/加算法的人」，前者是「改能力面的人」。混在一起的代价：
 *   加一个算法要在 buildGraph 的 160 行里找到插入点，而调色板又要在算法之间翻。
 *
 * ── 分层契约 ──
 *   本模块**零本仓依赖**（不 import manifest / graph-manifest）——
 *   保证任何模块都能安全 import 它而不引入环。新增算法时保持这一点。
 *
 * ── 确定性纪律 ──
 *   全部算法确定性：初始化用 id 散列而非 Math.random，遍历顺序固定；
 *   同输入两次输出必须深相等（smoke 有断言，勿引入 Date.now/Math.random）。
 */

/**
 * 节点类型元数据：label 中文名 / color 画布色 / icon 图标 / layer 分层序（0..6）
 * layer 同时作为 layeredLayout 的兜底分层语义（拓扑分层失败时仍可排布）。
 */
export const NODE_META = {
  // icon 空串 = 图谱用「色点 + 文字」表达节点类型（与 client graph-analytics 降级副本同构）；
  // 历史曾用 emoji 作文本前缀，跨字体渲染漂移且屏幕阅读器会朗读图标名，故统一去字形。
  plugin:    { label: '插件',   color: '#6366f1', icon: '', layer: 0 },
  lifecycle: { label: '生命周期', color: '#0ea5e9', icon: '', layer: 1 },
  entry:     { label: '入口',   color: '#8b5cf6', icon: '', layer: 1 },
  channel:   { label: '通道',   color: '#14b8a6', icon: '', layer: 1 },
  view:      { label: '视图',   color: '#f59e0b', icon: '', layer: 2 },
  endpoint:  { label: '端点',   color: '#3b82f6', icon: '', layer: 2 },
  tool:      { label: '工具',   color: '#ec4899', icon: '', layer: 2 },
  domain:    { label: '数据域', color: '#10b981', icon: '', layer: 3 },
  repo:      { label: '仓库',   color: '#64748b', icon: '', layer: 4 },
  module:    { label: '模块',   color: '#84cc16', icon: '', layer: 5 },
  method:    { label: '方法论', color: '#a855f7', icon: '', layer: 5 },
  phase:     { label: '阶段',   color: '#f97316', icon: '', layer: 5 },
  day:       { label: '日',     color: '#94a3b8', icon: '·',  layer: 6 },
}

/** 边类型元数据：label 中文关系名 / color 连线色（图例直接由此渲染） */
export const EDGE_META = {
  contains:    { label: '包含', color: '#94a3b8' },
  produces:    { label: '生产', color: '#3b82f6' },
  consumes:    { label: '消费', color: '#10b981' },
  registers:   { label: '注册', color: '#6366f1' },
  serves:      { label: '服务', color: '#14b8a6' },
  hosts:       { label: '承载', color: '#8b5cf6' },
  next:        { label: '下一阶段', color: '#0ea5e9' },
  'consumed-by': { label: '被消费', color: '#f59e0b' },
  feeds:       { label: '喂给', color: '#84cc16' },
}

// ── 内部工具：无向邻接表（去自环、去重、邻居字典序）──────────────────────
// 确定性基石：所有依赖邻居遍历顺序的算法都走这张表，保证与 edges 的插入
// 顺序无关。复杂度 O(V+E)。不修改入参。
function undirectedAdj(nodes: any[], edges: any[]): Map<string, string[]> {
  const bags = new Map<string, Set<string>>()
  for (const n of nodes) if (n && n.id !== undefined && !bags.has(n.id)) bags.set(n.id, new Set())
  for (const e of edges) {
    if (!e) continue
    const s = e.source, t = e.target
    const a = bags.get(s), b = bags.get(t)
    if (!a || !b || s === t) continue
    a.add(t); b.add(s)
  }
  const adj = new Map<string, string[]>()
  for (const [id, bag] of bags) adj.set(id, [...bag].sort())
  return adj
}

/**
 * 出入度分析 —— O(V+E)。
 * @returns degree: { [id]: {in,out,total} }；stats: 极值/均值/中位数/次数直方图。
 * 直方图按 deg 升序，仅列出实际出现的度数（含 0），便于前端稀疏渲染。
 */
export function degreeAnalysis(nodes: any[] = [], edges: any[] = []) {
  const degree: any = {}
  for (const n of nodes) degree[n.id] = { in: 0, out: 0, total: 0 }
  for (const e of edges) {
    if (!e) continue
    if (degree[e.source]) degree[e.source].out++
    if (degree[e.target]) degree[e.target].in++
  }
  for (const n of nodes) { const d = degree[n.id]; d.total = d.in + d.out }
  const totals = nodes.map(n => degree[n.id].total).sort((a, b) => a - b)
  const sum = totals.reduce((s, x) => s + x, 0)
  const max = totals.length ? totals[totals.length - 1] : 0
  const avg = totals.length ? +(sum / totals.length).toFixed(2) : 0
  const median = !totals.length ? 0
    : totals.length % 2 ? totals[(totals.length - 1) / 2]
    : +((totals[totals.length / 2 - 1] + totals[totals.length / 2]) / 2).toFixed(2)
  const counts: any = {}
  for (const t of totals) counts[t] = (counts[t] || 0) + 1
  const histogram = Object.keys(counts).map(Number).sort((a, b) => a - b)
    .map(deg => ({ deg, count: counts[deg] }))
  return { degree, stats: { max, avg, median, histogram } }
}

/**
 * 标签传播社区发现（异步 LPA）—— 最坏 O(maxIter·E)，maxIter≤20。
 * 确定性：节点按 id 字典序扫描、邻居已排序、平票取字典序最小标签，
 * 无随机洗牌；迭代到无变化即提前退出。maxIter 兜底防振荡。
 * @returns [{id,size,members}] —— 按 size 降序、id 字典序；members 升序；
 *          社区 id 取「最小成员 id」，保证 id ∈ members 且全局唯一。
 */
export function labelPropagation(nodes: any[] = [], edges: any[] = [], { maxIter = 20 } = {}) {
  const ids = nodes.map(n => n.id).sort()
  const adj = undirectedAdj(nodes, edges)
  const label = new Map<string, string>()
  for (const id of ids) label.set(id, id)
  let iter = 0
  let changed = true
  while (changed && iter < maxIter) {
    changed = false; iter++
    for (const id of ids) {
      const counts = new Map<string, number>()
      for (const nb of adj.get(id) || []) {
        const lb = label.get(nb)
        counts.set(String(lb), (counts.get(String(lb)) || 0) + 1)
      }
      if (!counts.size) continue
      // 平票裁决：计数最大且标签字典序最小（排序后取首个达标项）
      let best: string | null = null, bestCount = 0
      for (const [lb, c] of [...counts].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0))) {
        if (c > bestCount) { best = lb; bestCount = c }
      }
      if (best && best !== label.get(id)) { label.set(id, best); changed = true }
    }
  }
  const groups = new Map<string, string[]>()
  for (const id of ids) {
    const lb = label.get(id)
    if (!groups.has(String(lb))) groups.set(String(lb), [])
    groups.get(String(lb))!.push(id)
  }
  const out = [...groups.values()].map(members => {
    const sorted = members.slice().sort()
    return { id: sorted[0], size: sorted.length, members: sorted }
  })
  out.sort((a, b) => b.size - a.size || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return out
}

/**
 * 无向集聚系数（Watts-Strogatz）—— O(V·k²)，k 为平均度（本图 ~5，很快）。
 * c(v) = 2·links(v) / (k·(k-1))，k<2 记 0；avg 只对 k≥2 的节点取平均。
 * @returns {avg, top:[{id,c}]} —— top 按 c 降序 / id 升序，取前 10。
 */
export function clusteringCoefficient(nodes: any[] = [], edges: any[] = []) {
  const adj = undirectedAdj(nodes, edges)
  const ids = [...adj.keys()].sort()
  const nbSets = new Map<string, Set<string>>()
  for (const id of ids) nbSets.set(id, new Set(adj.get(id)))
  const coef: any = {}
  let sum = 0, cnt = 0
  for (const id of ids) {
    const nb = adj.get(id)!
    const k = nb.length
    if (k < 2) { coef[id] = 0; continue }
    let links = 0
    for (let i = 0; i < k; i++) {
      const set = nbSets.get(nb[i]!)!
      for (let j = i + 1; j < k; j++) if (set.has(nb[j]!)) links++
    }
    const c = (2 * links) / (k * (k - 1))
    coef[id] = +c.toFixed(4)
    sum += c; cnt++
  }
  const avg = cnt ? +(sum / cnt).toFixed(4) : 0
  const top = ids.map(id => ({ id, c: coef[id] }))
    .sort((a, b) => b.c - a.c || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 10)
  return { avg, top }
}

/**
 * Brandes 介数中心性（无向、无权）—— O(V·E)，V=600/E=2k 实测 ~20ms。
 * 每源一次 BFS：sigma 记最短路条数、d 记层深；回推按 sigma 比例累加依赖量。
 * 实现细节：节点先映射为整数下标，σ/dist/delta 用 TypedArray，避免每源
 * 重建 O(V) 个 Map/数组（原 Map 版 600 节点实测 320ms，TypedArray 版 ~20ms）。
 * 归一化：无向图除以 ((V-1)(V-2)/2)，score 落在 0..1（极端稠密图 σ 溢出时
 * 该节点记 0，保证输出始终有限可 JSON 化）。
 * @returns [{id,score}] —— 按 score 降序 / id 升序，取前 20。
 */
export function brandesBetweenness(nodes: any[] = [], edges: any[] = []) {
  const adj = undirectedAdj(nodes, edges)
  const ids = [...adj.keys()].sort()
  const n = ids.length
  if (n < 3) return ids.map(id => ({ id, score: 0 }))
  const idx = new Map<string, number>()
  for (let i = 0; i < n; i++) idx.set(ids[i], i)
  const adjIdx: number[][] = ids.map(id => adj.get(id)!.map(x => idx.get(x)!))
  // 前驱表用「CSR 式链表」而非 Array<number[]>：每源零分配、零 GC 抖动。
  // 容量上界 = 邻接表条目总数（每源每条 BFS 边最多贡献 1 个前驱条目）。
  let cap = 0
  for (const a of adjIdx) cap += a.length
  const prevHead = new Int32Array(n)
  const prevFrom = new Int32Array(cap + 1)
  const prevNext = new Int32Array(cap + 1)
  const CB = new Float64Array(n)
  const sigma = new Float64Array(n)
  const delta = new Float64Array(n)
  const dist = new Int32Array(n)
  const stack = new Int32Array(n)
  const order = new Int32Array(n)
  for (let s = 0; s < n; s++) {
    sigma.fill(0); delta.fill(0); dist.fill(-1); prevHead.fill(-1)
    sigma[s] = 1; dist[s] = 0
    let qh = 0, qt = 0, sp = 0, pc = 0
    order[qt++] = s
    while (qh < qt) {
      const v = order[qh++]
      stack[sp++] = v
      const dv = dist[v] + 1
      for (const w of adjIdx[v]) {
        if (dist[w] < 0) { dist[w] = dv; order[qt++] = w }
        if (dist[w] === dv) {
          sigma[w] += sigma[v]
          if (!isFinite(sigma[w])) sigma[w] = 1e300 // 极端稠密图防溢出（保守截断）
          prevFrom[pc] = v; prevNext[pc] = prevHead[w]; prevHead[w] = pc; pc++
        }
      }
    }
    while (sp > 0) {
      const w = stack[--sp]
      const sw = sigma[w]
      let e = prevHead[w]
      while (e !== -1) {
        const v = prevFrom[e]
        if (sw > 0) delta[v] += (sigma[v] / sw) * (1 + delta[w])
        e = prevNext[e]
      }
      if (w !== s) CB[w] += delta[w]
    }
  }
  /**
   * 归一化因子（MA-01 修正，2026-12-25）。
   *
   * ── 缺陷 ──
   *   Brandes 的无向版本在 BFS 中对**每个源各跑一次**，边 (s,t) 与 (t,s) 各累加一次，
   *   故 `CB` 天然是「双计数」的两倍值。教科书给出的无向归一化是
   *   `1 / ((V-1)(V-2)/2)`——注意它**正是**要除以「双计数」后的分母：
   *   单源对数的最大值是 (V-1)(V-2)/2，双计数后变成 (V-1)(V-2)，故分母应为后者。
   *
   *   旧代码写 `1 / (((V-1)(V-2))/2)`，等价于**只除了单源分母**，
   *   于是归一化后的上限是 **2** 而不是注释承诺的 1。
   *   实测（路径图 a-b-c）：中间点得 **2**；修正后得 **1**。
   *
   * ── 为什么这条缺陷长期没被发现 ──
   *   既有守卫（`graph-analytics.test.mjs`）只断言 `score >= 0`——一个恒真的下界，
   *   上限错了也测不出来。**守卫断言必须覆盖量纲**（此处是 [0,1]），
   *   只测「存在且非负」等于没测。
   */
  const norm = n > 2 ? 1 / ((n - 1) * (n - 2)) : 0
  const out: any[] = []
  for (let i = 0; i < n; i++) {
    const score = CB[i] * norm
    out.push({ id: ids[i], score: isFinite(score) ? +score.toFixed(4) : 0 })
  }
  return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 20)
}

/**
 * Kahn 拓扑最长路径分层 —— O(V+E)。
 * layer(v) = max(layer(前驱)) + 1；入度为 0 的节点为第 0 层。
 * 环内剩余节点（Kahn 无法出队）统一置于 maxLayer+1，保证「分层覆盖全部节点」
 * 这一不变量恒成立（测绘场景覆盖率优先于环内精确深度）。
 * @returns {layer:{[id]:number}, maxLayer}
 */
export function topoLayers(nodes: any[] = [], edges: any[] = []) {
  const ids = nodes.map(n => n.id).sort()
  const inDeg = new Map<string, number>()
  const outAdj = new Map<string, string[]>()
  for (const id of ids) { inDeg.set(id, 0); outAdj.set(id, []) }
  for (const e of edges) {
    if (!e || !inDeg.has(e.source) || !inDeg.has(e.target)) continue
    outAdj.get(e.source)!.push(e.target)
    inDeg.set(e.target, inDeg.get(e.target)! + 1)
  }
  for (const id of ids) outAdj.get(id)!.sort()
  const layer = new Map<string, number>()
  for (const id of ids) layer.set(id, 0)
  // 初始队列即已按字典序（ids 有序），后续入队顺序由出邻表有序保证 → 确定性
  const queue = ids.filter(id => inDeg.get(id) === 0)
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi]
    for (const w of outAdj.get(v)!) {
      if (layer.get(w)! < layer.get(v)! + 1) layer.set(w, layer.get(v)! + 1)
      inDeg.set(w, inDeg.get(w)! - 1)
      if (inDeg.get(w)! === 0) queue.push(w)
    }
  }
  let maxLayer = 0
  for (const id of ids) maxLayer = Math.max(maxLayer, layer.get(id)!)
  const leftover = ids.filter(id => inDeg.get(id)! > 0)
  if (leftover.length) {
    const tail = maxLayer + 1
    for (const id of leftover) layer.set(id, tail)
    maxLayer = tail
  }
  const out: any = {}
  for (const id of ids) out[id] = layer.get(id)
  return { layer: out, maxLayer }
}

/**
 * 无向 BFS 最短路 —— O(V+E)。
 * @returns {found, path, length}：未找到时 path=[] / length=0；
 *          from===to 视为 found 且 length=0；未知节点直接 not-found。
 */
export function shortestPath(nodes: any[] = [], edges: any[] = [], from: string, to: string) {
  const adj = undirectedAdj(nodes, edges)
  if (!from || !to || !adj.has(from) || !adj.has(to)) return { found: false, path: [], length: 0 }
  if (from === to) return { found: true, path: [from], length: 0 }
  const prev = new Map<string, string>()
  const seen = new Set<string>([from])
  const queue: string[] = [from]
  let found = false
  for (let qi = 0; qi < queue.length && !found; qi++) {
    const v = queue[qi]
    for (const w of adj.get(v)!) {
      if (seen.has(w)) continue
      seen.add(w); prev.set(w, v)
      if (w === to) { found = true; break }
      queue.push(w)
    }
  }
  if (!found) return { found: false, path: [], length: 0 }
  const rev: string[] = [to]
  while (rev[rev.length - 1] !== from) rev.push(prev.get(rev[rev.length - 1])!)
  const path = rev.reverse()
  return { found: true, path, length: path.length - 1 }
}

/**
 * k 跳邻域（无向）—— O(V+E)。
 * depth 内部 clamp 到 1..3（HTTP 层同样 clamp，双保险）。
 * @returns {center, depth, nodes:[node], edges:[edge]}：nodes 按 id 升序，
 *          edges 为两端都在邻域内的原始边（source,target,rel 三级排序）。
 */
export function neighborhood(nodes: any[] = [], edges: any[] = [], id: string, depth = 1) {
  const d = Math.max(1, Math.min(3, Math.floor(Number(depth) || 1)))
  const adj = undirectedAdj(nodes, edges)
  if (!id || !adj.has(id)) return { center: id, depth: d, nodes: [], edges: [] }
  const seen = new Set<string>([id])
  let frontier: string[] = [id]
  for (let k = 0; k < d; k++) {
    const next: string[] = []
    for (const v of frontier) {
      for (const w of adj.get(v)!) {
        if (seen.has(w)) continue
        seen.add(w); next.push(w)
      }
    }
    if (!next.length) break
    frontier = next
  }
  const byId = new Map<string, any>()
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const ns = [...seen].sort().map(x => byId.get(x))
  const es = edges.filter(e => e && seen.has(e.source) && seen.has(e.target)).slice()
  es.sort((a, b) => {
    if (a.source !== b.source) return a.source < b.source ? -1 : 1
    if (a.target !== b.target) return a.target < b.target ? -1 : 1
    return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0
  })
  return { center: id, depth: d, nodes: ns, edges: es }
}

/**
 * 反向可达（影响面）—— O(V+E)。
 * 沿边反向 BFS：谁会因为 node 变化而受影响。dependents 含自身（自反性），
 * 按 id 升序返回，count = dependents.length。
 */
export function reverseReach(nodes: any[] = [], edges: any[] = [], id: string) {
  const ids = nodes.map(n => n.id)
  const known = new Set(ids)
  if (!id || !known.has(id)) return { node: id, dependents: [], count: 0 }
  const radj = new Map<string, string[]>()
  for (const x of ids) radj.set(x, [])
  for (const e of edges) {
    if (!e || !radj.has(e.target) || !radj.has(e.source)) continue
    radj.get(e.target)!.push(e.source)
  }
  for (const x of ids) radj.get(x)!.sort()
  const seen = new Set<string>([id])
  const queue: string[] = [id]
  for (let qi = 0; qi < queue.length; qi++) {
    for (const w of radj.get(queue[qi])!) {
      if (seen.has(w)) continue
      seen.add(w); queue.push(w)
    }
  }
  // 自反闭包：影响面必须包含被查节点自身（语义 = 「改动此节点会波及的集合」，
  // 该节点本身当然在其中）。原实现返回 strict 反向可达（不含自身），
  // 会让 UI 上的「影响面 count」比实际少 1，且自反性测试失败。
  const dependents = [...seen].sort()
  return { node: id, dependents, count: dependents.length }
}

/**
 * 确定性分层布局（canvas 用）—— O(V+E)。
 * y 轴 = 拓扑层号归一化（单层时 0.5）；x 轴 = 同层内按 id 字典序均匀铺开
 * （同层单节点时居中）。输出坐标全部落在 0..1，宽度/高度归一为 1。
 * @returns {id:{x,y}, width, height}
 */
export function layeredLayout(nodes: any[] = [], edges: any[] = []) {
  const ids = nodes.map(n => n.id).sort()
  if (!ids.length) return { id: {}, width: 1, height: 1 }
  const { layer, maxLayer } = topoLayers(nodes, edges)
  const cols = maxLayer + 1
  const byLayer: string[][] = []
  for (let l = 0; l < cols; l++) byLayer.push([])
  for (const id of ids) byLayer[layer[id]].push(id) // ids 已排序 → 层内天然有序
  const pos: any = {}
  for (let l = 0; l < cols; l++) {
    const arr = byLayer[l]
    const y = cols > 1 ? +(l / (cols - 1)).toFixed(4) : 0.5
    for (let i = 0; i < arr.length; i++) {
      const x = arr.length > 1 ? +(i / (arr.length - 1)).toFixed(4) : 0.5
      pos[arr[i]] = { x, y }
    }
  }
  return { id: pos, width: 1, height: 1 }
}
