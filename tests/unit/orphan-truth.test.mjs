/**
 * tests/unit/orphan-truth.test.mjs — 孤儿判据真实性（cycle-76 · BL-API-15）
 *
 * ── 收敛前的缺陷（P0：判据恒假 = 假绿）──
 *   `graphMetrics` 的孤儿判据是「入度为 0」：
 *     `nodes.filter(x => degree[x.id].in === 0)`
 *   而 `buildGraph` 给**每个端点**都加了 `plugin --produces--> endpoint` 边（82 条），
 *   于是每个端点入度恒 ≥ 1 → **`orphans` 永远是空数组**。
 *
 *   三重后果：
 *     · 白盒「孤儿端点」面板永远 0，对真实无消费端点视而不见；
 *     · `healthScore` 的连通性项 `1 - orphans/V` 恒为 100%，健康分永久虚高；
 *     · smoke 只断言 `Array.isArray(orphans)` → 测不出恒空。
 *
 * ── 修了两处（第一处不够）──
 *   ① **边的语义**：`produces/registers/contains/hosts/serves/next` 是生产者视角，
 *      不构成消费证据；只有 `consumed-by`/`consumes` 才是。
 *   ② **边的方向**（更隐蔽）：`addEdge(endpoint, view, 'consumed-by')` 与
 *      `addEdge(tool, endpoint, 'consumes')` 的**消费方是 target**。所以端点的消费证据
 *      是它的 **`consumed-by` 出边**，视图/工具的是**入边**。
 *      只修 ① 不清方向时实测得 73 端点 + 6 工具「孤儿」，其中 `/api/questions`
 *      这种高频端点在列——方向搞反的直接证据。
 *
 * ── 本文件锁什么 ──
 *   A. 判据在**合成图**上真的能抓到孤儿（防「恒空」复辟）
 *   B. 判据在**真实 manifest** 上给出可信结果 + 口径可自证
 *   C. 负向守卫：`produces` 不得重新污染消费判据
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildGraph, graphMetrics, KG_EDGE_REL, CAPABILITIES } from '../../dist/shared/manifest.js'
import { readFamily, readViewFamily } from '../_harness/src-scan.mjs'
import { graphViewMetrics } from '../../dist/client/graph/graph-view-derive.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/* ══ A. 判据必须真的能工作（合成图，防恒空） ══ */

test('ORPHAN-01 合成图：无消费端点为孤儿，有消费端点不是', () => {
  const nodes = [
    { id: 'plugin:p', type: 'plugin' },
    { id: 'endpoint:used', type: 'endpoint' },
    { id: 'endpoint:orphan', type: 'endpoint' },
    { id: 'view:v', type: 'view' },
    { id: 'tool:t', type: 'tool' },
  ]
  const edges = [
    // produces 不是消费证据——两个端点都「被插件产出」，但不代表有人在用
    { source: 'plugin:p', target: 'endpoint:used', rel: 'produces' },
    { source: 'plugin:p', target: 'endpoint:orphan', rel: 'produces' },
    // used 被视图消费（端点是 source）→ 不是孤儿
    { source: 'endpoint:used', target: 'view:v', rel: 'consumed-by' },
    { source: 'plugin:p', target: 'tool:t', rel: 'registers' },
  ]
  const met = graphMetrics(nodes, edges)
  expect(met.orphans, '合成图未抓到无消费端点/工具（判据恒空复辟）')
    .toEqual(expect.arrayContaining(['endpoint:orphan', 'tool:t']))
  expect(met.orphans, '有消费的端点被误判为孤儿（方向搞反）').not.toContain('endpoint:used')
})

test('ORPHAN-02 合成图：工具消费端点时该工具不算孤儿，被吃端点也不算', () => {
  const nodes = [
    { id: 'plugin:p', type: 'plugin' },
    { id: 'endpoint:e', type: 'endpoint' },
    { id: 'tool:t', type: 'tool' },
  ]
  const edges = [
    { source: 'plugin:p', target: 'endpoint:e', rel: 'produces' },
    { source: 'plugin:p', target: 'tool:t', rel: 'registers' },
    { source: 'tool:t', target: 'endpoint:e', rel: 'consumes' },
  ]
  const met = graphMetrics(nodes, edges)
  expect(met.orphans, '被工具消费的端点仍被判孤儿（consumes 未计入）').not.toContain('endpoint:e')
  expect(met.orphans, '在消费端点的工具仍被判孤儿（consumesOut 未计入）').not.toContain('tool:t')
})

test('ORPHAN-03 合成图：视图只有被指向才不算孤儿', () => {
  const nodes = [
    { id: 'view:used', type: 'view' },
    { id: 'view:lonely', type: 'view' },
    { id: 'endpoint:e', type: 'endpoint' },
  ]
  const edges = [{ source: 'endpoint:e', target: 'view:used', rel: 'consumed-by' }]
  const met = graphMetrics(nodes, edges)
  expect(met.orphans).toContain('view:lonely')
  expect(met.orphans).not.toContain('view:used')
})

/* ══ B. 真实 manifest 结果可信 + 口径可自证 ══ */

test('ORPHAN-04 真实 manifest：孤儿数可信且口径可自证', () => {
  const g = buildGraph({ capabilities: CAPABILITIES })
  const met = graphMetrics(g.nodes, g.edges)
  // 口径标记必须存在（否则「0 个孤儿」无法分辨真假）
  expect(met.orphanBasis, '孤儿口径未自证').toBe('consumption-by-role-direction')
  expect(met.orphanCount).toBe(met.orphans.length)
  /**
   * ── BL-API-23 形态更新：孤儿集从「必须为空」改为「只允许**如实声明**的孤儿 ──
   *
   * 收敛前这条断言写死「端点孤儿必须为 0」，而当时的 0 是**假绿**：
   * `/api/banks`、`/api/modules` 等 6 个端点的 consumers 被标成 `ui:dashboard` / `ui:practice`，
   * 而那两个视图**根本不调用它们**（第三轮审计逐路径扫描实测）——
   * 图表上「有人消费」，实际零调用。这正是 v1.8 白名单假阳性在能力图上的同族形态。
   *
   * 现在这些端点的 consumers 已如实改为 `client:legacy-spa`（旧 SPA 已随 BL-UI-20 移除），
   * 于是它们**正确地**出现在孤儿集里。判据应改为：
   *   · 允许的孤儿 = consumers 只有 `client:legacy-spa` 的端点（已无活跃消费方，声明如实）；
   *   · 任何**其他**端点成为孤儿 = 真漂移，仍必须为红。
   */
  /**
   * BL-API-24 形态扩展：**允许成为孤儿的端点 = 如实声明为「无活跃消费方」的两类**：
   *   · `client:legacy-spa` —— 消费者随旧 SPA 一起消失（v1.45.0 移除）；
   *   · `client:unused`     —— 客户端从不直接调用（当前无消费方，如 tuxing/q、
   *                            pool/analysis-versions、pool/graph）。
   *                            BL-API-25 起 search/unified 与 search/providers
   *                            已被「知识检索 · 跨源聚合」档消费，声明转 ui:search。
   * 这两类**本就该出现在孤儿集里**——它们如实反映「没人用」。
   * 任何**其它**端点成为孤儿 = 真漂移，仍必须为红。
   *
   * 注意 `server:embedded` **不算孤儿**：它的数据确实随父端点到了用户眼前，
   * 只是消费方是「另一个端点的响应体」而非某个视图。
   */
  const HONEST_NO_CONSUMER = new Set(['client:legacy-spa', 'client:unused'])
  const LEGACY_ONLY = new Set(
    (CAPABILITIES.endpoints || [])
      .filter(ep => (ep.consumers || []).length > 0 && (ep.consumers || []).every(c => HONEST_NO_CONSUMER.has(String(c))))
      .map(ep => 'endpoint:' + ep.path),
  )
  expect(LEGACY_ONLY.size, '未找到任何「如实声明无消费方」的端点（本断言将退化为恒真）').toBeGreaterThan(0)
  const epOrphans = met.orphans.filter(o => o.startsWith('endpoint:'))
  const unexpected = epOrphans.filter(o => !LEGACY_ONLY.has(o))
  expect(unexpected, '非 legacy 端点成为孤儿（真漂移，需修 consumers）:\n' + unexpected.join('\n')).toEqual([])
  // 反向：legacy 端点必须**确实**被识别为孤儿（否则说明对账没生效）
  const missingFromOrphans = [...LEGACY_ONLY].filter(o => !epOrphans.includes(o))
  expect(missingFromOrphans, '如实声明无消费方的端点未被识别为孤儿（对账未生效）').toEqual([])
})

test('ORPHAN-05 生产类边词表里不得出现消费类边（口径不可混）', () => {
  const prod = KG_EDGE_REL.production
  const cons = KG_EDGE_REL.consumption
  expect(prod).not.toContain('consumed-by')
  expect(prod).not.toContain('consumes')
  expect(cons).toEqual(['consumed-by', 'consumes'])
  // produces 必须在生产类里（它是「系统拥有」，不是「有人用」）
  expect(prod).toContain('produces')
})

/* ══ C. 负向守卫 ══ */

test('ORPHAN-06 负向：孤儿判据不得退回「总入度为 0」（被 produces 污染）', () => {
  /**
   * ⚠️ BL-SPLIT-01 形态同步：`graphMetrics` 已从 `manifest.ts` 拆到 `graph-manifest.ts`。
   *   守卫意图是「孤儿判据用按角色分方向的消费边」，与函数写在哪个文件无关——
   *   故改读 **manifest 职责族**（族定义见 tests/_harness/src-scan.mjs 的 FAMILIES.manifest），
   *   以后再细分也不会假红。
   */
  const src = stripComments(readFamily('manifest'))
  const fn = src.slice(src.indexOf('export function graphMetrics'))
  const body = fn.slice(0, fn.indexOf('\n}') + 2)
  // 缺陷本体形态：用 degree.in 判孤儿
  expect(/degree\[x\.id\]\?\.in \|\| 0\) === 0/.test(body),
    '孤儿判据回退到总入度（produces 会给每端点 1 条入边 → 恒空）').toBe(false)
  // 正解形态：按角色分方向
  expect(/consumedOut\[x\.id\]/.test(body), '端点侧消费出边未计入').toBe(true)
  expect(/consumedIn\[x\.id\]/.test(body), '消费入边未计入').toBe(true)
  expect(/consumesOut\[x\.id\]/.test(body), '工具消费出边未计入').toBe(true)
})

test('ORPHAN-07 负向：produces 不得被当作消费证据', () => {
  const nodes = [
    { id: 'plugin:p', type: 'plugin' },
    { id: 'endpoint:e', type: 'endpoint' },
  ]
  // 只有 produces 边 → 必须判为孤儿
  const met = graphMetrics(nodes, [{ source: 'plugin:p', target: 'endpoint:e', rel: 'produces' }])
  expect(met.orphans, 'produces 被当成消费证据（孤儿恒空的另一种形态）').toContain('endpoint:e')
})

/**
 * ORPHAN-08（**空转防线**）：口径字段必须真的能到客户端。
 *
 * 事故背景：`/api/graph` 的 metrics 是**显式挑字段**构造的
 * （`http.ts` 只挑 V/E/density/orphans/components），
 * 于是 `graphMetrics` 新增的 `orphanBasis`/`orphanCount` **永远到不了前端**——
 * 白盒面板看不到口径，就仍然无法分辨「孤儿 = 0」是真没人用还是判据没工作。
 * 这与 BL-PERF-05（stats 缓存建好无消费方）、BL-API-08（三件套生产了但 UI 不读）
 * 是同一族缺陷：**生产端加了字段，消费端没接线 = 等于没加**。
 *
 * 真机实测抓到本缺陷：热重载后 `/api/graph` 返回 `orphanBasis=''`（空）。
 */
test('ORPHAN-08 /api/graph 必须透出孤儿口径字段（防生产了没人消费）', () => {
  const http = stripComments(readFamily('http'))
  const i = http.indexOf('metrics: {')
  expect(i, '找不到 /api/graph 的 metrics 构造').toBeGreaterThan(-1)
  const block = http.slice(i, i + 600)
  expect(block.includes('orphanBasis'), '/api/graph 未透出 orphanBasis（口径字段空转）').toBe(true)
  expect(block.includes('orphanCount'), '/api/graph 未透出 orphanCount').toBe(true)
  // 保留既有字段（不得为了加口径而丢 orphans 本体）
  expect(block.includes('orphans: metrics.orphans'), 'metrics.orphans 本体被丢弃').toBe(true)
})

/**
 * ORPHAN-09（**闭环防线 · MA-12**）：下发了还不够，**客户端必须真的读**。
 *
 * ORPHAN-08 只验证了服务端 `/api/graph` 把 `orphanBasis` 透出到响应里；
 * 但 2026-12-25 审计实测：`src/client/**` 对 `orphanBasis` **零读取** ——
 * 字段到了前端却没有任何代码消费，白盒仍然看不出「孤儿 = 0」是真没人用还是判据没工作。
 * 这正是本仓反复出现的「生产端加了字段，消费端没接线 = 等于没加」（BL-API-08 同族）。
 */
test('ORPHAN-09 客户端必须消费孤儿口径字段（MA-12：生产了没人读 = 等于没加）', () => {
  const derive = readSrc('src/client/graph/graph-view-derive.ts')
  expect(/orphanBasis/.test(derive), '客户端派生层未读取 orphanBasis').toBe(true)
  // 缺字段时不得臆造一个看起来像真口径的值：必须如实标 unknown
  expect(/'unknown'/.test(derive), '缺字段时未如实降级为 unknown').toBe(true)
  // 真实行为：服务端下发的值能被读出来
  const raw = {
    metrics: { V: 3, E: 2, density: 0.6667, components: 1, orphans: [], orphanBasis: 'consumption-by-role-direction', orphanCount: 0 },
    analytics: { communities: [], clustering: { avg: 1 } }, health: { total: 80 },
  }
  const m = graphViewMetrics(raw, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ source: 'a', target: 'b' }],
    { density: 0, components: 1, orphans: [], communities: [], clustering: { avg: 0 } })
  expect(m.orphanBasis, '服务端的 orphanBasis 必须被客户端读出').toBe('consumption-by-role-direction')
  // 服务端缺字段 → unknown（不臆造）
  const m2 = graphViewMetrics({ metrics: { V: 1, E: 0 }, analytics: {} }, [{ id: 'a' }], [],
    { density: 0, components: 1, orphans: [], communities: [], clustering: { avg: 0 } })
  expect(m2.orphanBasis, '缺字段应如实 unknown').toBe('unknown')
  // 视图层必须把口径透出到指标卡（Stat 的 title/aria）
  const graphView = readViewFamily('graph')
  expect(/orphanBasis/.test(graphView), 'graph-view 未把 orphanBasis 透出到指标卡').toBe(true)
})

/**
 * MA-11（**能力空转防线**）：服务端 `analytics.betweenness` 算了没人读。
 *
 * 背景：`src/server/graphSnapshot.ts` 每次缓存未命中都跑一遍全量 Brandes（O(V·E) ~20ms），
 * 产出以 `analytics.betweenness`（top20 数组）下发 —— 2026-12-25 审计实测客户端**零读取**。
 * 修法：在 graph-view 新增「中介中心性 top8」卡，服务端 top20 优先、缺失时用本地全量兜底。
 * 客户端「中介」着色仍需本地全量分数（top20 不足以给全节点着色），故本地函数保留。
 */
test('MA-11 客户端必须消费服务端 analytics.betweenness（避免 O(V·E) 白算）', () => {
  const graphView = readViewFamily('graph')
  expect(/analytics[^\n]*betweenness|betweenness[^\n]*analytics|srvBt/.test(graphView),
    'graph-view 未读取服务端 analytics.betweenness（服务端 O(V·E) 白算）').toBe(true)
  // 必须走「服务端优先、本地兜底」两级，而不是只用本地
  expect(/raw\.analytics\s*&&\s*raw\.analytics\.betweenness|an\.betweenness/.test(graphView),
    '未从 /api/graph 响应读取 betweenness').toBe(true)
  // 产出的卡片要有可见标题锚点（防「读取了但没渲染」的空转第二层）
  expect(/中介中心性/.test(graphView), '缺中介中心性展示卡').toBe(true)
  // 本地兜底仍应保留（top20 不足全量着色）
  expect(/graphLocalBetweenness\(/.test(readSrc('src/client/graph/graph-view-derive.ts')) || /graphLocalBetweenness\(/.test(graphView),
    '本地 Brandes 兜底被误删（top20 不足给全节点着色）').toBe(true)
})
