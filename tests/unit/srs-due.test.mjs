/**
 * tests/unit/srs-due.test.mjs — 五箱间隔调度域（cycle-72 · BL-API-10）
 *
 * ── 为什么需要这个文件 ──
 *   五箱模型的间隔档（1/2/3/7/15 天）自 v1.3 起写在研究 03 与文档里，
 *   但**从未被任何代码消费**：`srs.ts` 回炉按 lastAt FIFO、
 *   `http.ts:649` 把 `srsDueAt` 写成 `lastAt`（零偏移）、
 *   库侧 `ix_wb_srs(ws,mastered,srs_due_at)` 从建好起就空转。
 *   用户答对升箱后并不会「下次晚一点再见到这题」——间隔模型名存实亡。
 *
 * ── 本文件锁什么 ──
 *   A. 纯函数值域/单调/确定性（研究 33 §5 断言 1–2）
 *   B. 三个写口同源幂等（§5 断言 10）：快照 / 单条 upsert / 整本镜像同一公式
 *   C. 静态守卫：负偏移复辟检测（§5 断言 14 的静态形态）
 *
 * 运行：npx vitest run tests/unit/srs-due.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {

  KG_DAY_MS, KG_SRS_INTERVALS, kgSrsBox, kgSrsIntervalDays, kgSrsDueAt, kgSrsIsDue, kgSrsDueAtOf,
} from '../../dist/shared/kernel.js'

import { readFamily } from '../_harness/src-scan.mjs'

/** poolDb 职责族（BL-SPLIT-01 后已拆 8 文件；族定义见 src-scan.mjs 的 FAMILIES） */
const readPdbFamily = () => readFamily('poolDb')

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
/**
 * 剥注释再判（项目既有纪律：AUTH-01 等守卫「先剥注释再判」——
 * 本项目注释里会**引用缺陷原文**说明修复动机，不剥注释会让负向守卫对注释假红）。
 */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/* ══ A. 纯函数层 ══ */

test('SRS-DUE-01 间隔表是单调递增的 1/2/3/7/15 天（数学定义唯一事实源）', () => {
  expect([...KG_SRS_INTERVALS]).toEqual([1, 2, 3, 7, 15])
  // 单调性：box↑ ⇒ 间隔严格↑（五箱语义成立的前提）
  for (let i = 1; i < KG_SRS_INTERVALS.length; i++) {
    expect(KG_SRS_INTERVALS[i], `箱 ${i + 1} 的间隔未大于箱 ${i}`).toBeGreaterThan(KG_SRS_INTERVALS[i - 1])
  }
  // 查表与表同源（不是第二份字面量）
  for (let box = 1; box <= 5; box++) expect(kgSrsIntervalDays(box)).toBe(KG_SRS_INTERVALS[box - 1])
})

test('SRS-DUE-02 箱位归一：越界/小数/NaN 全部落到 [1,5]（全函数，不抛错）', () => {
  expect(kgSrsBox(1)).toBe(1)
  expect(kgSrsBox(5)).toBe(5)
  expect(kgSrsBox(0), 'box=0 应归一为 1（旧数据）').toBe(1)
  expect(kgSrsBox(-3)).toBe(1)
  expect(kgSrsBox(9), 'box=9 应归一为 5').toBe(5)
  expect(kgSrsBox(2.7), '小数向下取整').toBe(2)
  expect(kgSrsBox(NaN)).toBe(1)
  expect(kgSrsBox(undefined)).toBe(1)
  expect(kgSrsBox('3'), '字符串数字也应可解析').toBe(3)
  // 归一结果喂给间隔表永远不越界
  for (const v of [0, -1, 9, NaN, undefined, null, 'x', 1e9]) {
    const days = kgSrsIntervalDays(v)
    expect(Number.isFinite(days) && days >= 1 && days <= 15, '间隔越界: ' + String(v)).toBe(true)
  }
})

test('SRS-DUE-03 dueAt 按箱位加偏移（研究 33 §5 断言 1：box 1=+1d · box 5=+15d）', () => {
  const t = 1_700_000_000_000
  expect(kgSrsDueAt(t, 1)).toBe(t + 1 * KG_DAY_MS)
  expect(kgSrsDueAt(t, 2)).toBe(t + 2 * KG_DAY_MS)
  expect(kgSrsDueAt(t, 3)).toBe(t + 3 * KG_DAY_MS)
  expect(kgSrsDueAt(t, 4)).toBe(t + 7 * KG_DAY_MS)
  expect(kgSrsDueAt(t, 5)).toBe(t + 15 * KG_DAY_MS)
  // 越界箱位不抛错（clamp 后取值）
  expect(kgSrsDueAt(t, 0)).toBe(t + 1 * KG_DAY_MS)
  expect(kgSrsDueAt(t, 9)).toBe(t + 15 * KG_DAY_MS)
})

test('SRS-DUE-04 dueAt 确定性 + 无随机/时钟依赖（同输入深相等）', () => {
  const t = 1_700_000_000_000
  const a = kgSrsDueAt(t, 3)
  const b = kgSrsDueAt(t, 3)
  expect(a).toBe(b)
  // 源码级：内核间隔族不得出现 Math.random（确定性纪律）
  const kernel = stripComments(readSrc('src/shared/kernel.ts'))
  const srsSeg = kernel.slice(kernel.indexOf('SRS 五箱间隔调度内核'))
  expect(/Math\.random/.test(srsSeg), 'SRS 间隔族引入了随机源').toBe(false)
  // now 必须是**显式参数**（缺省才回退 Date.now）——保证可测
  expect(/export function kgSrsDueAt\(lastAt: any, box: any, now: number = Date\.now\(\)\)/.test(kernel),
    'kgSrsDueAt 的 now 必须是显式可注入参数').toBe(true)
})

test('SRS-DUE-05 dueAt 对非法 lastAt 回退 now（绝不产生 NaN→null 静默丢失）', () => {
  const now = 1_800_000_000_000
  for (const bad of [NaN, undefined, null, 0, -5, 'abc', Infinity]) {
    const d = kgSrsDueAt(bad, 2, now)
    expect(Number.isFinite(d), '非法 lastAt 产生了非有限值: ' + String(bad)).toBe(true)
    expect(d, '非法 lastAt 应回退 now 起算').toBe(now + 2 * KG_DAY_MS)
  }
})

test('SRS-DUE-06 到期判定取闭区间（正好到期那一秒必须可复习）', () => {
  const now = 1_800_000_000_000
  expect(kgSrsIsDue(now - 1, now), '已过期应算到期').toBe(true)
  expect(kgSrsIsDue(now, now), '恰好到期应算到期（闭区间）').toBe(true)
  expect(kgSrsIsDue(now + 1, now), '未到期不应算到期').toBe(false)
  // 旧数据无 dueAt（null/undefined/NaN）→ 不算到期，交给降级 FIFO，绝不臆造
  for (const missing of [null, undefined, NaN, 'x']) {
    expect(kgSrsIsDue(missing, now), '无 dueAt 被误判为到期: ' + String(missing)).toBe(false)
  }
})

/* ══ B. 三写口同源幂等（研究 33 §5 断言 10） ══ */

test('SRS-DUE-07 三个写口调用同一间隔函数（快照/单条 upsert/整本镜像）', () => {
  const srs = readSrc('src/server/srs.ts')
  // BL-SPLIT-01 形态同步：判分链路已迁到 httpCoreApi.ts（同职责族），
  // 意图是「单条 upsert 也按箱位间隔算 dueAt」，与文件位置无关
  const http = readFamily('http')
  const poolDb = readPdbFamily()
  const history = readSrc('src/server/historyApi.ts')
  // ① 快照两个箱位迁移点（答错降箱 / 答对升箱）都必须算 dueAt
  expect((srs.match(/item\.srsDueAt = kgSrsDueAt\(/g) || []).length,
    'srs.ts 应有两处（降箱/升箱）写 srsDueAt').toBe(2)
  // ② 单条 upsert（http.ts 判分链路）
  expect(http.includes('srsDueAt: kgSrsDueAt('), 'http.ts 判分链路未按间隔写 srsDueAt').toBe(true)
  expect(srs.includes("import { kgSrsDueAt, kgSrsIsDue, kgSrsIntervalDays } from '../shared/kernel.js'")
    || srs.includes('kgSrsDueAt,'), 'srs.ts 未从内核导入间隔函数').toBe(true)
  // ③ 整本镜像（poolDb.ts）
  expect(poolDb.includes('kgSrsDueAt('), 'poolDb.ts 整本镜像未按间隔写 srs_due_at').toBe(true)
  // ④ 补录路径（历史错题也要到期，研究 33 §4.4）
  expect(history.includes('kgSrsDueAt('), 'historyApi.ts 补录错题未写 srsDueAt（永不到期）').toBe(true)
})

test('SRS-DUE-08 负向守卫：零偏移写法不得复辟（研究 33 §5 断言 14 静态形态）', () => {
  // 先剥注释：本项目注释会引用缺陷原文说明修复动机，不剥会导致对注释假红
  const http = stripComments(readFamily('http'))
  const poolDb = stripComments(readPdbFamily())
  /**
   * 缺陷本体的精确形态：
   *   http.ts   曾写 `srsDueAt: Number(entry.lastAt || Date.now())`（零偏移）
   *   poolDb.ts 曾写 `w.srsDueAt == null ? null : Number(w.srsDueAt)`（原样搬运，旧快照即 null）
   * 两条都必须消失——它们分别是「间隔从未生效」与「镜像写 NULL 永不到期」的根因。
   */
  expect(/srsDueAt:\s*Number\(entry\.lastAt/.test(http), 'http.ts 零偏移写法复辟（间隔将再次失效）').toBe(false)
  expect(/w\.srsDueAt == null \? null : Number\(w\.srsDueAt\)/.test(poolDb), 'poolDb.ts 原样搬运 srs_due_at 复辟').toBe(false)
})

/* ══ C. 回炉队列两层语义（研究 33 §1.3） ══ */

test('SRS-DUE-09 回炉队列有「到期优先 + 降级 FIFO」两层且都强制 !mastered', () => {
  const srs = readSrc('src/server/srs.ts')
  const fn = srs.slice(srs.indexOf('function srsQuestions'))
  const body = fn.slice(0, fn.indexOf('\n  function statsSnapshot'))
  // L1 到期优先：必须按 srsDueAt 判定并排序
  expect(body.includes('kgSrsIsDue('), '回炉缺到期判定（L1 主分支）').toBe(true)
  expect(/dueList[\s\S]{0,220}srsDueAt/.test(body), '到期集未按 srsDueAt 排序').toBe(true)
  // L2 降级 FIFO：到期集为空时才启用
  expect(body.includes('dueList.length ? dueList : fallback'), '缺「到期优先 → FIFO 降级」二选一').toBe(true)
  // 两分支都必须过滤 mastered（毕业题不再点名）
  // BL-API-19/ALGO-03：open 已改为「readWrongBook 取源 → filter → 归一 dueAt」的链式形态，
  // 判据跟随形态但语义不变：必须是 !w.mastered 过滤。
  expect(/\.filter\(\(w: any\) => !w\.mastered/.test(body),
    '回炉缺 !mastered 过滤（毕业题会回潮）').toBe(true)
  // 调度口径可观测（诚实降级要可解释）
  expect(body.includes('srsDueBased:'), '回炉未透出 srsDueBased（用户无从分辨到期/提前）').toBe(true)
})

test('SRS-DUE-10 回炉出站形状带间隔透明化字段（UI 可显示「箱 N · 每 X 天」）', () => {
  const srs = readSrc('src/server/srs.ts')
  expect(srs.includes('srsIntervalDays: kgSrsIntervalDays(w.box)'), '回炉未透出 srsIntervalDays').toBe(true)
  expect(srs.includes('srsDueAt: w.srsDueAt == null ? null : Number(w.srsDueAt)'), '回炉未透出 srsDueAt').toBe(true)
  // 客户端消费（不是生产了没人看的空转字段）
  const view = readFamily('studyView')
  expect(view.includes('srsIntervalDays') || view.includes('kgSrsIntervalDays'), '客户端未消费间隔档（空转字段）').toBe(true)
  expect(view.includes('kgSrsDay(w.srsDueAt)'), '错题本未展示下次复习日期').toBe(true)
})

/* ══ D. 存量数据自愈（BL-API-19：读侧归一） ══ */

test('SRS-DUE-11 kgSrsDueAtOf：合法 dueAt 原样返回，缺失则由 (lastAt,box) 推导', () => {
  const t = 1_700_000_000_000
  // ① 已物化且合法 → 原样（写口是权威，读侧不得覆盖）
  expect(kgSrsDueAtOf({ srsDueAt: t, lastAt: t - 999, box: 5 })).toBe(t)
  expect(kgSrsDueAtOf({ srsDueAt: '1700000000000', lastAt: 0, box: 1 })).toBe(t)
  // ② 缺失 → 由 (lastAt, box) 推导（与写口同一公式）
  expect(kgSrsDueAtOf({ lastAt: t, box: 1 })).toBe(t + 1 * KG_DAY_MS)
  expect(kgSrsDueAtOf({ lastAt: t, box: 5 })).toBe(t + 15 * KG_DAY_MS)
  expect(kgSrsDueAtOf({ lastAt: t }), '缺 box 应归一为箱 1').toBe(t + 1 * KG_DAY_MS)
  // ③ 非法 dueAt 视同缺失（不信任脏值，但也不臆造到期）
  expect(kgSrsDueAtOf({ srsDueAt: null, lastAt: t, box: 2 })).toBe(t + 2 * KG_DAY_MS)
  expect(kgSrsDueAtOf({ srsDueAt: 0, lastAt: t, box: 2 })).toBe(t + 2 * KG_DAY_MS)
  expect(kgSrsDueAtOf({ srsDueAt: NaN, lastAt: t, box: 2 })).toBe(t + 2 * KG_DAY_MS)
  expect(kgSrsDueAtOf({ srsDueAt: -5, lastAt: t, box: 2 })).toBe(t + 2 * KG_DAY_MS)
})

test('SRS-DUE-12 kgSrsDueAtOf：无 lastAt 时返回 null（绝不臆造到期，交给降级 FIFO）', () => {
  for (const bad of [null, undefined, {}, { lastAt: null }, { lastAt: 0 }, { lastAt: NaN },
    { lastAt: -1 }, { lastAt: 'x' }, { lastAt: Infinity }, 'not-an-object', 42]) {
    expect(kgSrsDueAtOf(bad), '无法推导时不得返回时间戳: ' + JSON.stringify(bad)).toBeNull()
  }
  // null 经 kgSrsIsDue 不算到期（与空值纪律一致）
  expect(kgSrsIsDue(kgSrsDueAtOf({}), 1_800_000_000_000)).toBe(false)
})

test('SRS-DUE-13 kgSrsDueAtOf：幂等收敛（同输入两次深相等，写回后再读不变）', () => {
  const now = 1_800_000_000_000
  const item = { lastAt: 1_700_000_000_000, box: 3 }
  const once = kgSrsDueAtOf(item, now)
  expect(kgSrsDueAtOf(item, now)).toBe(once)
  // 模拟「下次 saveProgress 写回新字段」后重读：必须仍是同一个 due（写口/读口同源）
  const persisted = { ...item, srsDueAt: once }
  expect(kgSrsDueAtOf(persisted, now)).toBe(once)
})

test('SRS-DUE-14 回炉必须经读侧归一（负向：直接读 w.srsDueAt 会让存量永不到期）', () => {
  const srs = stripComments(readSrc('src/server/srs.ts'))
  const fn = srs.slice(srs.indexOf('function srsQuestions'))
  const body = fn.slice(0, fn.indexOf('\nfunction statsSnapshot') >= 0 ? fn.indexOf('\nfunction statsSnapshot') : fn.length)
  // ① 必须调用归一函数（存量自愈的唯一入口）
  expect(body.includes('kgSrsDueAtOf('), '回炉未做读侧归一（存量错题将永不到期）').toBe(true)
  // ② 归一必须发生在到期判定之前（否则过滤用的还是旧值）
  expect(body.indexOf('kgSrsDueAtOf('), 'kgSrsDueAtOf 必须在 dueList 计算前调用')
    .toBeLessThan(body.indexOf('const dueList'))
  // ③ 负向：open 不得再直接读裸 wrongBook 而不映射（旧形态）
  expect(/const open = \(p\.wrongBook \|\| \[\]\)\.filter\(/.test(body), '回炉退回裸读 wrongBook 形态').toBe(false)
})

/* ══ E. 双源统一（BL-ALGO-03） ══ */

test('SRS-DUE-15 回炉读源必须与 /api/wrong 同源（库优先 + JSON 降级）', () => {
  const srs = stripComments(readSrc('src/server/srs.ts'))
  const fn = srs.slice(srs.indexOf('function srsQuestions'))
  const body = fn.slice(0, fn.indexOf('function statsSnapshot') >= 0 ? fn.indexOf('function statsSnapshot') : fn.length)
  /**
   * 缺陷形态：回炉只读 `loadProgress(ws).wrongBook`（JSON），而 `/api/wrong` 走
   * `readWrongBook`（库优先）→ 生产实测 10 个 ws「库有行、JSON 无文件」时，
   * 错题本页看得到、回炉判「无错题」。
   */
  // 经 readWrongFor 注入选择器调用：主线程用 readWrongBook，worker 用 readWrongBookWithDb；
  // 两者都在 reviewStore 共用同一查询/裁决/降级实现，禁止在 srsQuestions 内另写库 SQL 或裸 JSON。
  expect(/readWrongFor\(wsKeyOf\(wsRaw\), p\.wrongBook\)/.test(body), '回炉未复用统一错题读源（双源分裂）').toBe(true)
  expect(/readWrongOverride\(String\(wsKey\), fallback\)\s*:\s*readWrongBook\(String\(wsKey\), fallback\)/.test(srs),
    '主线程读源未委托 readWrongBook').toBe(true)
  const rs = stripComments(readSrc('src/server/reviewStore.ts'))
  expect(rs.includes('return readWrongBookWithDb(poolDb(), wsKey, jsonFallback)') && rs.includes('readWrongBookWithDb(db: any, wsKey: string'),
    'reviewStore 库/JSON/裁决核心未单源').toBe(true)
  // 负向：不得退回裸读 JSON 快照作为唯一来源
  expect(/const open = \(p\.wrongBook \|\| \[\]\)/.test(body), '回炉退回只读 JSON 快照').toBe(false)
  // 数据来源必须可观测（白盒/UI 能分辨库 vs 降级）
  expect(/srsTier:/.test(body), '回炉未透出数据来源 tier（无法分辨库/JSON）').toBe(true)
})
