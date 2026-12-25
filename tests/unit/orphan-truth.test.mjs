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
import { readFamily } from '../_harness/src-scan.mjs'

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
  const http = stripComments(readSrc('src/server/http.ts'))
  const i = http.indexOf('metrics: {')
  expect(i, '找不到 /api/graph 的 metrics 构造').toBeGreaterThan(-1)
  const block = http.slice(i, i + 600)
  expect(block.includes('orphanBasis'), '/api/graph 未透出 orphanBasis（口径字段空转）').toBe(true)
  expect(block.includes('orphanCount'), '/api/graph 未透出 orphanCount').toBe(true)
  // 保留既有字段（不得为了加口径而丢 orphans 本体）
  expect(block.includes('orphans: metrics.orphans'), 'metrics.orphans 本体被丢弃').toBe(true)
})
