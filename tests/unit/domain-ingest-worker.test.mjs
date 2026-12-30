/**
 * 按需域摄入受管 worker 回归：首次 paper 入库不再同步独占宿主主线程；
 * 真实验证提交/FTS/广播、单飞、取消与代际回收，不接触真实用户数据。
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initPoolDb, poolDb, resetPoolDb } from '../../dist/adapters/poolDb.js'
import { ensureDomain, domainReady, isAnyIngesting, isIngesting, currentGateEpoch, resetGateState } from '../../dist/server/dataGate.js'
import { subscribeDataEvents, resetDataEvents } from '../../dist/server/dataEvents.js'

const delay = ms => new Promise(r => setTimeout(r, ms))
let tmp, repo, data, events

function makePaper(root) {
  const dir = path.join(root, 'gwy-zhenti', '省考', '新疆', '2026')
  fs.mkdirSync(dir, { recursive: true })
  const md = [
    '---', '考试: "省考"', '地区: "新疆"', '年份: 2026', '科目: "申论"', '卷型: "测试卷"', '校验状态: "正式入库"', '---',
    '# 测试卷', '<!-- gwy:overview:start -->', '> 1 题 · 图片 0 处 · 答案随题折叠', '<!-- gwy:overview:end -->',
    '## 给定材料', '### 材料 1', '这是仅用于验证 worker 摄入的测试材料。', '### 材料 2', '补充测试材料。',
    '## 题目', '### 第 1 题', '**请根据材料归纳测试要点。**',
    '<details><summary>第 1 题 · 答案与解析</summary>', '**参考答案（粉笔题库参考内容）**', '测试参考要点。', '**解析**', '测试解析。', '</details>',
  ].join('\n')
  fs.writeFileSync(path.join(dir, '申论-测试卷.md'), md)
}

async function waitStopped(epoch, timeout = 5000) {
  const start = Date.now()
  while (isAnyIngesting(epoch) && Date.now() - start < timeout) await delay(10)
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-domain-worker-'))
  repo = path.join(tmp, 'repo')
  data = path.join(tmp, 'data')
  makePaper(repo)
  events = []
  expect(await initPoolDb(data)).toBe(true)
  resetGateState()
  resetDataEvents()
  subscribeDataEvents({ name: 'domain-worker-test', clear: (entity, reason) => events.push([entity, reason]) })
})

afterEach(async () => {
  resetGateState()
  await waitStopped(currentGateEpoch())
  resetDataEvents()
  try { resetPoolDb() } catch { /* ignore */ }
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('按需域摄入：受管 worker 所有权与主线程响应', () => {
  test('paper 首次入库在 worker 内提交、FTS 同步、广播一次且事件循环保持响应', async () => {
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 2)
    const r = await ensureDomain('paper', { repoRoot: repo, dataDir: data }, { wait: true })
    clearInterval(timer)
    expect(r.ingest?.ok).toBe(true)
    expect(r.ready).toBe(true)
    expect(domainReady('paper').ready).toBe(true)
    const db = poolDb()
    const count = table => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c
    expect(count('paper')).toBe(1)
    expect(count('paper_material')).toBe(1)
    expect(count('question')).toBe(1)
    expect(count('question_fts')).toBe(1)
    expect(events).toEqual([['paper', 'domain-ingest:paper']])
    expect(ticks).toBeGreaterThan(0)
    expect(isIngesting('paper')).toBe(false)
  })

  test('background 模式立即返回 ingesting，单飞不重复起 worker', async () => {
    const epoch = currentGateEpoch()
    const a = await ensureDomain('paper', { repoRoot: repo, dataDir: data })
    expect(a.ingesting).toBe(true)
    expect(isIngesting('paper')).toBe(true)
    const b = await ensureDomain('paper', { repoRoot: repo, dataDir: data })
    expect(b.ingesting).toBe(true)
    await waitStopped(epoch)
    expect(isAnyIngesting(epoch)).toBe(false)
    expect(events.length).toBeLessThanOrEqual(1)
  })

  test('resetGateState 取消在途 worker；旧代结果不广播，线程真实回收后才清零', async () => {
    const epoch = currentGateEpoch()
    const started = await ensureDomain('paper', { repoRoot: repo, dataDir: data })
    expect(started.ingesting).toBe(true)
    resetGateState()
    expect(isIngesting('paper')).toBe(false)
    await waitStopped(epoch)
    expect(isAnyIngesting(epoch)).toBe(false)
    expect(events).toEqual([])
  })
})
