/**
 * LIFE-32：真实编译的 paperData 延时卷索引预热。仅在 mkdtemp 临时根/工作目录读写合成试卷，
 * 不读正式索引、不扫描真实题库；进程结束时还原 cwd 并清除这些临时文件。
 */
import { test, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const START_CWD = process.cwd()
const MODULE_URL = pathToFileURL(path.join(START_CWD, 'dist', 'adapters', 'paperData.js')).href
const nativeSetImmediate = globalThis.setImmediate
const nextLoop = () => new Promise(resolve => nativeSetImmediate(resolve))
let workDir = '', instanceSeq = 0

function doc(label, year) {
  return [
    '---',
    '考试: "国考"', '地区: "全国"', `年份: "${year}"`, '科目: "行测"',
    `卷型: "合成${label}卷"`, '真题性质: "合成生命周期用例"', '来源: "LIFE32"', '校验状态: "正式入库"',
    '---', '# 仅用于隔离卷索引测试的合成卷', '<!-- gwy:overview:start --> 2 题 · 图片 0 处 <!-- gwy:overview:end -->', '',
  ].join('\n')
}
function makeCorpus(label, count, year = 2024) {
  const root = path.join(workDir, 'repos-' + label)
  const dir = path.join(root, 'gwy-zhenti', '国考', String(year))
  fs.mkdirSync(dir, { recursive: true })
  const ids = []
  for (let i = 0; i < count; i++) {
    const stem = `行测-合成${label}${String(i + 1).padStart(2, '0')}卷`
    fs.writeFileSync(path.join(dir, stem + '.md'), doc(label + String(i + 1), year))
    ids.push(`国考/${year}/${stem}`)
  }
  return { root, ids }
}
const snapshotPath = () => path.join(workDir, 'data', '.paper-index.json')
const snapshotIds = () => JSON.parse(fs.readFileSync(snapshotPath(), 'utf8')).papers.map(p => p.id).sort()
async function freshPaperData() { return import(MODULE_URL + '?life32=' + (++instanceSeq)) }
async function settleLoops(n = 3) { for (let i = 0; i < n; i++) await nextLoop() }
async function prewarmAfterDelay(mod, root) {
  mod.prewarmPaperIndex(root)
  vi.advanceTimersByTime(600)
  await settleLoops()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-life32-prewarm-'))
  process.chdir(workDir)
})
afterEach(async () => {
  await settleLoops(4) // 令故意红测留下的真实 setImmediate 也完成后，再清定时/临时目录
  vi.clearAllTimers()
  vi.useRealTimers()
  process.chdir(START_CWD)
  fs.rmSync(workDir, { recursive: true, force: true })
})

test('LIFE32-01 reset 撤销尚未触发的延时预热；只建新根快照，不复活旧根回调', async () => {
  const mod = await freshPaperData()
  const a = makeCorpus('alpha', 1, 2023), b = makeCorpus('beta', 1, 2024)
  mod.prewarmPaperIndex(a.root)
  expect(vi.getTimerCount()).toBe(1)
  mod.resetPaperIndex()
  expect.soft(vi.getTimerCount(), 'reset 只换代却没撤销已排的 600ms 预热').toBe(0)
  mod.prewarmPaperIndex(b.root)
  expect.soft(vi.getTimerCount(), 'reset 未释放启动占用，新根无法重新排预热').toBe(1)
  vi.advanceTimersByTime(600)
  await settleLoops()
  expect(snapshotIds(), 'reset 后旧根回调仍写快照').toEqual(b.ids)
  vi.advanceTimersByTime(5000)
  await settleLoops()
  expect(snapshotIds(), '已取消旧根计划过一会儿又覆盖新根').toEqual(b.ids)
  expect(vi.getTimerCount()).toBe(0)
})

test('LIFE32-02 同步 buildPaperIndex 接管时撤回未触发预热，旧计划不能覆盖同步结果', async () => {
  const mod = await freshPaperData()
  const a = makeCorpus('alpha', 1, 2023), b = makeCorpus('beta', 1, 2024)
  mod.prewarmPaperIndex(a.root)
  expect(vi.getTimerCount()).toBe(1)
  const built = mod.buildPaperIndex(b.root, true)
  expect(built.papers.map(p => p.id)).toEqual(b.ids)
  expect(snapshotIds()).toEqual(b.ids)
  expect.soft(vi.getTimerCount(), '同步重建接管后旧预热定时器仍保留').toBe(0)
  vi.advanceTimersByTime(1000)
  await settleLoops()
  expect(snapshotIds(), '旧预热以新 run 号复活，覆盖了同步索引').toEqual(b.ids)
  expect(mod.buildPaperIndex(b.root).papers.map(p => p.id)).toEqual(b.ids)
})

test('LIFE32-03 分块预热中途 reset 清待跑批次，不落半成品；释放状态后新根预热完成', async () => {
  const mod = await freshPaperData()
  const a = makeCorpus('alpha', 45, 2023), b = makeCorpus('beta', 1, 2024)
  mod.prewarmPaperIndex(a.root)
  vi.advanceTimersByTime(600)
  expect(fs.existsSync(snapshotPath()), '尚未跑完的预热不应提前写快照').toBe(false)
  await nextLoop() // 仅第一批 40/45 完成；5 份留待下一个 setImmediate
  expect(fs.existsSync(snapshotPath()), '分块未完成不应发布部分索引').toBe(false)
  mod.resetPaperIndex()
  await settleLoops()
  expect(fs.existsSync(snapshotPath()), 'reset 后待跑旧批次仍聚合旧根').toBe(false)
  mod.prewarmPaperIndex(b.root)
  expect.soft(vi.getTimerCount(), '分块 reset 后不能重新排新根预热').toBe(1)
  vi.advanceTimersByTime(600)
  await settleLoops()
  expect.soft(vi.getTimerCount(), '新根预热完成后残留重排计时').toBe(0)
  expect.soft(fs.existsSync(snapshotPath()), '分块预热取消后缺新根索引').toBe(true)
  if (fs.existsSync(snapshotPath())) expect(snapshotIds()).toEqual(b.ids)
})

test('LIFE32-04 正常预热保持 40 一批、重复调用不叠计时，完成后可 reset 重排新根', async () => {
  const mod = await freshPaperData()
  const a = makeCorpus('alpha', 45, 2023), b = makeCorpus('beta', 1, 2024)
  mod.prewarmPaperIndex(a.root)
  mod.prewarmPaperIndex(a.root)
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(599)
  await settleLoops()
  expect(fs.existsSync(snapshotPath()), '延时保护期间不应开始落盘').toBe(false)
  vi.advanceTimersByTime(1)
  await settleLoops(4)
  expect(snapshotIds()).toEqual(a.ids)
  expect(mod.buildPaperIndex(a.root).papers.map(p => p.id)).toEqual(a.ids)
  expect(vi.getTimerCount()).toBe(0)
  const diskBeforeReset = fs.readFileSync(snapshotPath(), 'utf8')
  mod.resetPaperIndex()
  expect(fs.existsSync(snapshotPath()) && fs.readFileSync(snapshotPath(), 'utf8'), '清内存缓存不应擅删磁盘快照').toBe(diskBeforeReset)
  // 为了模拟下一数据根没有可复用快照，只移除本用例临时目录内的缓存快照。
  fs.rmSync(snapshotPath())
  mod.prewarmPaperIndex(b.root)
  expect.soft(vi.getTimerCount(), '正常完成后 reset 仍占着启动状态').toBe(1)
  vi.advanceTimersByTime(600)
  await settleLoops()
  expect.soft(vi.getTimerCount(), '新根预热完成后残留重排计时').toBe(0)
  expect.soft(fs.existsSync(snapshotPath()), '正常完成后 reset 未允许重新预热').toBe(true)
  if (fs.existsSync(snapshotPath())) expect(snapshotIds()).toEqual(b.ids)
})
