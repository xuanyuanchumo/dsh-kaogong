/**
 * tests/smoke/pool-review.test.mjs — 人工校验答案写端点（cycle-81 · BL-API-18）
 *
 * ── 背景：审计标记的 P0-3「唯一写库端点，零消费零守卫」──
 *   `POST /api/pool/review` 写入人工确认权威（DATA-25 起是 manual_review，原 review 仅上游镜像），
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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// DATA-25：人工答案是持久权威，旧用例往共享测试沙箱写入「人工 B/C/D」会污染其他题链。
// 在任何 dist 模块求值前设本次进程自己的数据根（文件结束释放），从共享根改为临时短命库。
const reviewTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-data25-smoke-review-'))
process.env.KG_DATA_DIR = reviewTmp
const { setupDomain } = await import('../_harness/server.mjs')

let h = null
let sampleId = null

beforeAll(async () => {
  const { openPoolDb, resetPoolDb } = await import('../../dist/adapters/poolDb.js')
  const { prepareQuestionUpsert, upsertQuestionBundle } = await import('../../dist/adapters/poolUpsert.js')
  const opened = await openPoolDb(reviewTmp)
  expect(!!opened.db).toBe(true)
  upsertQuestionBundle(prepareQuestionUpsert(opened.db), {
    canonicalId: 'q:data25-smoke-target', qid: 'data25-smoke-target', sourceId: 'naoku', localKey: 'data25-smoke-target',
    module: '判断推理', stem: 'DATA25 人工校验隔离冒烟题', options: JSON.stringify({ A: '甲', B: '乙', C: '丙', D: '丁' }), answer: 'A',
  }, {}, { db: opened.db, localKey: 'data25-smoke-target' })
  h = await setupDomain({ ws: 'PROJ_VTEST_REVIEW' })
  // 实际 HTTP 从本进程的临时池取题；不依赖或写入用户沙箱里的题目答案。
  try {
    const r = await h.JW('/api/pool/questions?module=' + encodeURIComponent('判断推理') + '&count=1')
    sampleId = (r && r.questions && r.questions[0] && (r.questions[0].canonicalId || r.questions[0].id)) || null
  } catch { sampleId = null }
}, 60_000)

afterAll(async () => {
  if (h) await h.close()
  try { const { resetPoolDb } = await import('../../dist/adapters/poolDb.js'); resetPoolDb() } catch { /* 已关闭 */ }
  try { fs.rmSync(reviewTmp, { recursive: true, force: true }) } catch { /* 已清理 */ }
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
  // DATA-25 把写入实现下沉持久权威层；锚意图：事务提交后才能失效缓存与广播。
  const i = src.indexOf("if (path === '/api/pool/review' && method === 'POST')")
  expect(i).toBeGreaterThan(-1)
  const start = src.indexOf('{', i)
  let depth = 0, end = start
  for (let j = start; j < src.length; j++) {
    if (src[j] === '{') depth++
    if (src[j] === '}' && --depth === 0) { end = j; break }
  }
  const block = src.slice(start, end)
  const savedAt = block.indexOf('saveManualReview(')
  const invAt = block.indexOf("invalidateStatsCache('review-write')", savedAt + 1)
  const bcAt = block.indexOf("broadcast('question', 'review-write')", savedAt + 1)
  expect(savedAt >= 0 && invAt > savedAt && bcAt > invAt, '成功写入后必须失效统计再广播').toBe(true)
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
