/**
 * tests/smoke/wrong-manual-mark.test.mjs — 主动标记错题语义（cycle-79 · BL-API-17）
 *
 * ── 收敛前的语义错配 ──
 *   统一题库详情的「加入错题本」按钮走的是 `/api/history/entries`（**历史补录**通道），
 *   于是条目被标成 `source:'import'` + `historical:true`：
 *     · 不计入「今日新刷/趋势/打卡」（统计隔离按 source 判定）；
 *     · 错题本显示「纸质补录」标签。
 *   可用户是**今天在题库里看了题、主动标为错题**，与「翻出纸质错题册补录」是两回事。
 *   原通道语义没错，错的是**复用它**。
 *
 * ── 新语义（与练习中答错同等对待）──
 *   · 进错题本、箱位=1、按五箱间隔算 srsDueAt；
 *   · **不写 history**（用户没作答；伪造答题记录会污染正确率统计——
 *     比标错 source 更严重）；
 *   · **不**标 historical/import（它是今天发生的动作）。
 *
 * 运行：npx vitest run tests/smoke/wrong-manual-mark.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import { setupDomain } from '../_harness/server.mjs'

let h = null

beforeAll(async () => {
  h = await setupDomain({ ws: 'PROJ_VTEST_MARK' })
}, 60_000)

afterAll(async () => {
  if (h) await h.close()
})

const mkQ = (n) => ({
  stem: '手动标记探针 ' + n,
  module: '判断推理',
  type: '图形推理',
  options: { A: '甲', B: '乙', C: '丙', D: '丁' },
  correctAnswer: 'A',
  analysis: '这是解析',
  canonicalId: 'q:probe' + n,
  kadian: '位置规律-平移',
  no: 7,
  seq: 7,
})

test('MARK-01 POST /api/wrong 主动标记：入本 + 箱位1 + 间隔到期时刻', async () => {
  const ws = 'PROJ_VTEST_MARK'
  const r = await h.PW(`/api/wrong?ws=${ws}`, { question: mkQ('A1') })
  expect(r && r.ok, '标记失败: ' + JSON.stringify(r && r.error)).toBe(true)
  expect(r.box, '标记后箱位应为 1').toBe(1)
  expect(r.srsDueAt, '标记后应有 srsDueAt（进入 SRS 调度）').toBeGreaterThan(0)
  // 间隔应为 1 天（box=1）
  const wb = await h.JW(`/api/wrong?ws=${ws}`)
  const it = (wb.wrong || []).find(w => w.stem === '手动标记探针 A1')
  expect(!!it, '标记后错题本里找不到该题').toBe(true)
  expect(it.box).toBe(1)
  const offDays = (Number(it.srsDueAt) - Number(it.lastAt)) / 86400000
  expect(Math.abs(offDays - 1) < 0.01, `间隔应≈1 天，实测 ${offDays.toFixed(3)}`).toBe(true)
})

test('MARK-02 语义正确：source=手动标记，不是 import/historical', async () => {
  const ws = 'PROJ_VTEST_MARK'
  const wb = await h.JW(`/api/wrong?ws=${ws}`)
  const it = (wb.wrong || []).find(w => w.stem === '手动标记探针 A1')
  expect(it.source, 'source 应为「手动标记」（不是 import——那是补录语义）').toBe('手动标记')
  expect(it.historical, '标记被误标为 historical（用户是今天操作的）').toBeFalsy()
  expect(it.fromImport, '标记被误挂补录批次（走错了通道）').toBeFalsy()
})

test('MARK-03 不写 history（不伪造答题记录，避免污染正确率）', async () => {
  const ws = 'PROJ_VTEST_MARK'
  const before = await h.JW(`/api/stats?ws=${ws}`)
  const beforeAnswered = Number(before.answered || 0)
  await h.PW(`/api/wrong?ws=${ws}`, { question: mkQ('A2') })
  const after = await h.JW(`/api/stats?ws=${ws}`)
  // 标记错题不是「作答」：answered 不得增加
  expect(Number(after.answered || 0), '标记错题被算成一次作答（污染正确率）').toBe(beforeAnswered)
  // importedTotal 也不得增加（不是补录）
  expect(Number(after.importedTotal || 0), '标记被计入补录台账').toBe(Number(before.importedTotal || 0))
})

test('MARK-04 与练习链路同源去重（同题不产生两条）', async () => {
  const ws = 'PROJ_VTEST_MARK'
  const q = mkQ('D1')
  // ① 手动标记
  const r1 = await h.PW(`/api/wrong?ws=${ws}`, { question: q })
  expect(r1.ok).toBe(true)
  // ② 练习链路答错同一题（同 module+stem → 同签名）
  await h.PW(`/api/check?ws=${ws}`, { question: q, answer: 'B' })
  const wb = await h.JW(`/api/wrong?ws=${ws}`)
  const same = (wb.wrong || []).filter(w => String(w.stem || '') === '手动标记探针 D1')
  expect(same.length, `同一题出现 ${same.length} 条（签名去重失效，入了两套逻辑）`).toBe(1)
  // 两次记录 → wrongCount 累计
  expect(same[0].wrongCount, '两次记录未累计到同一条').toBeGreaterThanOrEqual(2)
})

test('MARK-05 缺少题干的请求被拒（不写脏数据）', async () => {
  const ws = 'PROJ_VTEST_MARK'
  const r = await h.PW(`/api/wrong?ws=${ws}`, { question: { module: '判断推理' } })
  expect(r && r.error, '缺 stem 的请求未被拒绝').toBeTruthy()
  // 也不得写入
  const wb = await h.JW(`/api/wrong?ws=${ws}`)
  const bad = (wb.wrong || []).filter(w => !String(w.stem || '').trim())
  expect(bad.length, '空题干被写进错题本').toBe(0)
})

test('MARK-06 客户端不再走补录通道（负向：禁止语义错配复辟）', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const src = readFamily('poolView')
  // 找 PoolAddWrongBtn 段
  const i = src.indexOf('function PoolAddWrongBtn')
  const seg = src.slice(i, src.indexOf('function PoolDetail', i))
  expect(seg.includes("api('/wrong'"), '加入错题本未走主动标记通道').toBe(true)
  expect(seg.includes("api('/history/entries'"), '加入错题本仍走补录通道（语义错配复辟）').toBe(false)
  // 不得伪造历史补录字段
  expect(seg.includes("source: '统一检索'"), '仍在伪造补录 source').toBe(false)
})
