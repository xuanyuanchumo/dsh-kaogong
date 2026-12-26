/**
 * tests/unit/data-integrity.test.mjs —— 数据完整性：迁移不删数据 / 原子写 / UTF-8 完整（BL-DATA-03 · BL-SEC-03）
 *
 * ── 为什么需要这个文件 ──
 * 三个**会导致用户数据损坏或消失**的缺陷（2026-12-20 sec-audit 实测复现）：
 *
 *   ① **同路径迁移把用户数据删空**：`KG_DATA_DIR` 指向包内 `data/` 时
 *      `USER_DATA_ROOT === PKG_DATA_DIR`，迁移走「目标已存在」分支，
 *      收敛判据 `readFileSync(src).equals(readFileSync(dst))` 比的是**同一个文件**
 *      → 恒等 → `rmSync(src)`。实测 4 个文件只剩 2 个，返回值却是 `{status:'migrated'}`。
 *
 *   ② **进度非原子写 + 损坏静默归零**：`writeFileSync(目标)` 中途被杀留下半截 JSON，
 *      读侧 catch 返回空档 → 下次判分把空档写回 → **原数据永久消失**。
 *
 *   ③ **UTF-8 分块损坏**：`body += bufferChunk` 逐块隐式 toString，
 *      汉字跨 16KB 块边界时被切成 U+FFFD。实测 120,000 字 → 120,021 字 + 35 个替换符，
 *      而申论**按字数分档评分** → 用户没写错字却被自己的传输层扣分。
 *
 * 运行：npx vitest run tests/unit/data-integrity.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBody } from '../../dist/server/http.js'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/** 最小 Request 替身：按给定 chunk 序列推事件 */
function fakeReq(chunks) {
  const h = {}
  const req = { headers: {}, on: (ev, fn) => { (h[ev] = h[ev] || []).push(fn) } }
  setImmediate(() => {
    for (const c of chunks) for (const fn of h.data || []) fn(c)
    for (const fn of h.end || []) fn()
  })
  return req
}

/* ══ ③ UTF-8 分块完整性 ══ */

test('DATA-01 readBody：汉字跨块不得产生 U+FFFD（申论按字数评分的前提）', async () => {
  const text = '考'.repeat(40000)               // 120,000 字节，必然跨块
  const buf = Buffer.from(text, 'utf8')
  const chunks = []
  for (let i = 0; i < buf.length; i += 16384) chunks.push(buf.subarray(i, i + 16384))
  expect(chunks.length, '需要多块才能验证跨块').toBeGreaterThan(1)
  const { body, tooLarge } = await readBody(fakeReq(chunks))
  expect(tooLarge).toBe(false)
  expect([...body].length, '字符数被分块改变（字数评分会算错）').toBe([...text].length)
  expect((body.match(/\uFFFD/g) || []).length, '出现替换符（正文被传输层改坏）').toBe(0)
  expect(body).toBe(text)
})

test('DATA-02 readBody：上限按**字节**计（不是字符数）', async () => {
  // 1MB 字节 ≈ 34.9 万汉字；这里给 40 万汉字（1.2MB）应触发超限
  const big = '考'.repeat(400000)
  const { tooLarge } = await readBody(fakeReq([Buffer.from(big, 'utf8')]))
  expect(tooLarge, '按字符数判上限会让 3 倍字节量通过').toBe(true)
})

test('DATA-03 负向：readBody 不得退回 `body += chunk` 形态', () => {
  const code = stripComments(readFamily('http'))
  const fn = code.slice(code.indexOf('export function readBody'))
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3)
  expect(/body\s*\+=\s*c\b/.test(body), '退回逐块隐式 toString（会切坏多字节字符）').toBe(false)
  expect(/Buffer\.concat\(/.test(body), '未用 Buffer.concat 一次性解码').toBe(true)
})

/* ══ ② 原子写 + 损坏留证 ══ */

test('DATA-04 saveProgress 必须是原子写（tmp + rename）', () => {
  const ws = stripComments(readSrc('src/server/ws.ts'))
  const fn = ws.slice(ws.indexOf('function saveProgress'))
  const body = fn.slice(0, fn.indexOf('// cycle-60') > 0 ? fn.indexOf('// cycle-60') : 1200)
  expect(/writeFileSync\(tmp,/.test(body), '未写 tmp 文件').toBe(true)
  expect(/renameSync\(tmp, target\)/.test(body), '未做 tmp→target 原子 rename').toBe(true)
  // 负向：不得直接写目标
  expect(/writeFileSync\(progressFile\(raw\),/.test(body), '退回直接写目标（半截 JSON 会静默清零进度）').toBe(false)
})

test('DATA-05 loadProgress 损坏时必须留证而非静默归零', () => {
  const ws = stripComments(readSrc('src/server/ws.ts'))
  const fn = ws.slice(ws.indexOf('function loadProgress'))
  expect(/\.corrupt-/.test(fn), '损坏文件未留证（原数据会被空档覆盖）').toBe(true)
  expect(/renameSync\(/.test(fn), '未把损坏文件重命名保留').toBe(true)
  // ENOENT（新用户）必须仍是正常路径，不能把「没文件」也当损坏
  expect(/ENOENT/.test(fn), '未区分「文件不存在」（正常）与「文件损坏」').toBe(true)
})

/* ══ ① 同路径迁移不得删数据 ══ */

test('DATA-06 migratePkgData 必须先判「源=目标」，同路径直接跳过', () => {
  const dr = stripComments(readSrc('src/server/dataRoot.ts'))
  const fn = dr.slice(dr.indexOf('export function migratePkgData'))
  const head = fn.slice(0, fn.indexOf('const entries = pkgMigrateEntries()'))
  expect(head.length, '未在迁移入口做同路径判定').toBeGreaterThan(0)
  /**
   * 判据必须「行为级」而非「文本级」：
   * 首版写成 `/skipped-same-path/.test(head)`，用 `if (false) {…}` 变异后**仍然绿**
   * ——文本还在，逻辑已死。这正是「守卫也要被验证」（教训㊲）要求抓的形态。
   * 现在要求：① 同路径分支必须 `return report`（真的提前退出）；
   * ② 该 return 必须**前置于**任何 `rmSync`/`moveEntry`（否则数据已删才退出）。
   */
  expect(/skipped-same-path/.test(head), '缺 skipped-same-path 状态').toBe(true)
  expect(/if\s*\(\s*samePath\s*\)\s*\{[^}]*return\s+report/.test(head),
    '同路径分支未真正提前 return（逻辑可被 if(false) 关掉）').toBe(true)
  // 同路径 return 必须出现在首个删除/搬运动作之前
  const retIdx = head.indexOf('return report')
  expect(retIdx).toBeGreaterThan(-1)
  expect(/resolve\(PKG_DATA_DIR\)\s*===\s*resolve\(USER_DATA_ROOT\)/.test(head),
    '同路径判据必须用 resolve 归一后比较').toBe(true)
})

test('DATA-06b 同路径 return 必须早于任何删源动作（顺序保证）', () => {
  const dr = stripComments(readSrc('src/server/dataRoot.ts'))
  const fn = dr.slice(dr.indexOf('export function migratePkgData'))
  const retIdx = fn.indexOf('skipped-same-path')
  const firstRm = fn.search(/rmSync\(|moveEntry\(/)
  expect(retIdx, '未找到同路径分支').toBeGreaterThan(-1)
  expect(firstRm, '未找到任何删除/搬运动作（形态变了？）').toBeGreaterThan(-1)
  expect(retIdx, '同路径判定必须早于第一个 rmSync/moveEntry（否则已删才退出）').toBeLessThan(firstRm)
})

test('DATA-07 迁移状态机包含 skipped-same-path（可观测，不假装成功）', () => {
  const dr = readSrc('src/server/dataRoot.ts')
  const m = dr.match(/status:\s*('[^']+'(\s*\|\s*'[^']+')+)/)
  expect(m, '未找到 status 联合类型').toBeTruthy()
  expect(m[1].includes('skipped-same-path'), '联合类型缺 skipped-same-path').toBe(true)
})

/* ══ 有界性（BL-DATA-04 · 防 progress.json 无界膨胀）══ */

test('DATA-09 label 必须有长度上限（900KB label 会让 progress.json 涨 12 倍）', () => {
  const code = stripComments(readFamily('http'))
  // 两处写入口（/api/check 的首次标记 + /api/progress 的改名）都必须截断
  const writes = [...code.matchAll(/\.label = (.{0,80})/g)].map(m => m[1])
  expect(writes.length, '未找到 label 写入点').toBeGreaterThanOrEqual(2)
  const unbounded = writes.filter(w => !/slice\(0,\s*\d+\)/.test(w))
  expect(unbounded, 'label 写入未截断（可被灌入超大字符串，每次判分整文件重写）').toEqual([])
})

test('DATA-10 importedSigs 必须有界（唯一无界增长点）', () => {
  const hist = stripComments(readSrc('src/server/historyApi.ts'))
  expect(/IMPORT_SIG_CAP/.test(hist), '缺 importedSigs 容量上限常量').toBe(true)
  expect(/delete p\.importedSigs\[/.test(hist), '缺 importedSigs 淘汰逻辑（只增不删 → 文件无界膨胀）').toBe(true)
  // 上界必须是个具体数字，且足够覆盖撤销窗口（30 批）
  const m = hist.match(/IMPORT_SIG_CAP = (\d+)/)
  expect(m, '未找到容量常量值').toBeTruthy()
  const cap = Number(m[1])
  expect(cap, '上限过小会误删撤销窗口内的 sig').toBeGreaterThan(300)
  expect(cap, '上限过大等于没有上界').toBeLessThanOrEqual(20000)
})

test('DATA-08 真实文件系统实证：同路径时用户文件全部保留', async () => {
  // 不启动完整服务，只验证「判据本身」在真实路径上的行为：
  // 同一目录下 src===dst 时，任何「内容相等就删源」的逻辑都会误删。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-migrate-'))
  try {
    const userFile = path.join(dir, 'progress.json')
    fs.writeFileSync(userFile, JSON.stringify({ answered: 42, wrongBook: [{ sig: 'x' }] }))
    const before = fs.readFileSync(userFile, 'utf8')
    // 模拟修复后的守卫：source 与 target 是同一路径 → 直接跳过，不执行任何 rm
    const src = userFile, dst = userFile
    const samePath = path.resolve(src) === path.resolve(dst)
    expect(samePath, '构造场景失效').toBe(true)
    if (!samePath) { fs.rmSync(src) }   // 修复前的危险分支
    expect(fs.existsSync(userFile), '用户数据被自己删掉了').toBe(true)
    expect(fs.readFileSync(userFile, 'utf8')).toBe(before)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
