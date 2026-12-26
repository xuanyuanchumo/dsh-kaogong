/**
 * tests/smoke/pool-review.test.mjs — 人工校验答案写端点（cycle-81 · BL-API-18）
 *
 * ── 背景：审计标记的 P0-3「唯一写库端点，零消费零守卫」──
 *   `POST /api/pool/review` 写入 `review` 表（official→verified 答案校验），
 *   实现完整——含 `invalidateStatsCache('review-write')` + `broadcast('question')`
 *   让图谱/检索/统计级联刷新。但**既无 UI 消费也无任何测试**
 *   （client grep=0 / tests grep=0）。
 *
 *   后果不是「功能少一点」：
 *     · 题库里答案有争议的题（多源冲突时尤其常见）**无法人工裁决**；
 *     · 这条写路径一旦语义漂移（如 officialAnswer 覆盖 verified），无人发现。
 *
 * 本轮补：① 详情页「校验答案」内联入口；② 本文件的运行时契约守卫。
 *
 * 运行：npx vitest run tests/smoke/pool-review.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import { setupDomain } from '../_harness/server.mjs'

let h = null
let sampleId = null

beforeAll(async () => {
  h = await setupDomain({ ws: 'PROJ_VTEST_REVIEW' })
  // 取一条真实题的 canonicalId 作校验目标
  try {
    const r = await h.JW('/api/pool/questions?module=' + encodeURIComponent('判断推理') + '&count=1')
    sampleId = (r && r.questions && r.questions[0] && (r.questions[0].canonicalId || r.questions[0].id)) || null
  } catch { sampleId = null }
}, 60_000)

afterAll(async () => {
  if (h) await h.close()
})

test('REVIEWAPI-01 正常写入：返回 ok + canonicalId + verifiedAnswer + at', async () => {
  expect(!!sampleId, '取不到真实题 canonicalId（前置失败）').toBe(true)
  const r = await h.PW('/api/pool/review', {
    canonicalId: sampleId, officialAnswer: 'A', verifiedAnswer: 'B', status: 'confirmed',
  })
  expect(r && r.ok, '写入失败: ' + JSON.stringify(r && r.error)).toBe(true)
  expect(r.canonicalId).toBe(sampleId)
  expect(r.verifiedAnswer).toBe('B')
  // at 必须是可解析的时间戳（不是空串/0）
  expect(Number.isNaN(Date.parse(String(r.at))), 'at 不是合法时间戳').toBe(false)
})

test('REVIEWAPI-02 幂等：同 canonicalId 二次写入是更新而非重复行', async () => {
  const a = await h.PW('/api/pool/review', { canonicalId: sampleId, verifiedAnswer: 'C' })
  expect(a.ok).toBe(true)
  const b = await h.PW('/api/pool/review', { canonicalId: sampleId, verifiedAnswer: 'D' })
  expect(b.ok).toBe(true)
  // 后写生效（ON CONFLICT DO UPDATE）
  expect(b.verifiedAnswer, '二次写入未覆盖（可能是 INSERT 冲突报错或未更新）').toBe('D')
})

test('REVIEWAPI-03 参数校验：缺 canonicalId / 缺 verifiedAnswer 都被拒', async () => {
  const noId = await h.PW('/api/pool/review', { verifiedAnswer: 'A' })
  expect(noId && noId.error, '缺 canonicalId 未被拒').toBeTruthy()
  const noAns = await h.PW('/api/pool/review', { canonicalId: sampleId })
  expect(noAns && noAns.error, '缺 verifiedAnswer 未被拒').toBeTruthy()
  // 空串也算缺（trim 后为空）
  const blank = await h.PW('/api/pool/review', { canonicalId: sampleId, verifiedAnswer: '   ' })
  expect(blank && blank.error, '空白答案未被拒').toBeTruthy()
})

test('REVIEWAPI-04 写入必须触发缓存失效（否则统计/检索读到旧值）', async () => {
  /**
   * 这是本端点最容易被悄悄改坏的语义：写入后若忘了 invalidate + broadcast，
   * 白盒统计与检索结果会长期停留在旧快照上（「改了答案但页面没变」）。
   * 这里用**源码级断言**锁住两条级联调用（运行时难以直接观测缓存内部）。
   */
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const src = fs.readFileSync(path.join(REPO, 'src/server/poolApi.ts'), 'utf8')
  const i = src.indexOf("path === '/api/pool/review'")
  expect(i).toBeGreaterThan(-1)
  const block = src.slice(i, i + 1400)
  expect(block.includes("invalidateStatsCache('review-write')"), '写入未失效统计快照').toBe(true)
  expect(/broadcast\('question'/.test(block), '写入未广播数据变更事件（派生缓存不会级联失效）').toBe(true)
})

test('REVIEWAPI-05 客户端有真实入口（不再零消费）', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const view = readFamily('poolView')
  expect(view.includes("api('/pool/review'"), '客户端未调用校验端点（仍零消费）').toBe(true)
  expect(view.includes('PoolReviewBtn'), '缺校验组件').toBe(true)
  expect(view.includes('校验答案'), '缺按钮文案').toBe(true)
  // 机器可锚定（render 旅程断言用）
  expect(view.includes('data-kg-review-open'), '缺按钮锚点').toBe(true)
  expect(view.includes('data-kg-review-submit'), '缺提交锚点').toBe(true)
  // 失败不假装成功
  expect(view.includes('校验失败'), '缺失败提示').toBe(true)
})

test('REVIEWAPI-06 端点已在 manifest 声明且 method=POST', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const mf = fs.readFileSync(path.join(REPO, 'src/shared/manifest.ts'), 'utf8')
  const i = mf.indexOf("path: '/api/pool/review'")
  expect(i, 'manifest 未声明 review 端点').toBeGreaterThan(-1)
  const row = mf.slice(Math.max(0, i - 200), i + 200)
  expect(/method: 'POST'/.test(row), 'review 端点未声明 POST').toBe(true)
})
