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
import { buildGraph, graphMetrics, KG_EDGE_REL } from '../../dist/shared/manifest.js'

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
  const g = buildGraph({})
  const met = graphMetrics(g.nodes, g.edges)
  // 口径标记必须存在（否则「0 个孤儿」无法分辨真假）
  expect(met.orphanBasis, '孤儿口径未自证').toBe('consumption-by-role-direction')
  expect(met.orphanCount).toBe(met.orphans.length)
  // 真实 manifest 的 82 端点全部声明了 consumers → 端点孤儿应为 0（真实结果，非恒空）
  const epOrphans = met.orphans.filter(o => o.startsWith('endpoint:'))
  expect(epOrphans, '端点孤儿非 0：说明有端点无人消费（需修 consumers）或判据错').toEqual([])
  // 判据有效性由 ORPHAN-01..03 保证；此处只断言结果与声明一致
  expect(met.orphans.length).toBeGreaterThanOrEqual(0)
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
  const src = stripComments(readSrc('src/shared/manifest.ts'))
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
  const http = stripComments(readSrc('src/server/http.ts'))
  const i = http.indexOf('metrics: {')
  expect(i, '找不到 /api/graph 的 metrics 构造').toBeGreaterThan(-1)
  const block = http.slice(i, i + 600)
  expect(block.includes('orphanBasis'), '/api/graph 未透出 orphanBasis（口径字段空转）').toBe(true)
  expect(block.includes('orphanCount'), '/api/graph 未透出 orphanCount').toBe(true)
  // 保留既有字段（不得为了加口径而丢 orphans 本体）
  expect(block.includes('orphans: metrics.orphans'), 'metrics.orphans 本体被丢弃').toBe(true)
})
