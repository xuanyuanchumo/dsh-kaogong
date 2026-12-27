/**
 * tests/unit/answer-day-kernel.test.mjs — DATA-24 纯边界与共享消费守卫。
 * 所有日历期望由历法计算独立给出，不依赖运行机器的当前日期/时钟。
 */
import { test, expect, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kgCanonicalAnswer, kgAnswerIncludesOption, kgLocalDay, kgLocalDayShift, kgStudyStreak, kgSrsDueAt } from '../../dist/shared/kernel.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')
const origTZ = process.env.TZ
afterAll(() => { if (origTZ === undefined) delete process.env.TZ; else process.env.TZ = origTZ })

test('DATA24-K-01 客观选项：大小写/边缘空白、多选排序去重和分隔一致', () => {
  for (const input of [' a ', '\tc\n', '\u3000B\u3000']) expect(kgCanonicalAnswer(input)).toBe(input.trim().toUpperCase())
  const opts = { A: '甲', B: '乙', C: '丙', D: '丁' }
  for (const [input, want] of [[' c, a ', 'AC'], ['ca', 'ca'], ['c、a', 'AC'], ['C a', 'AC'], ['a;c', 'AC'], ['A，C', 'AC'], ['ACD', 'ACD'], ['DCBA', 'ABCD'], [' CA ', 'AC'], [' c a ', 'AC'], ['ac', 'AC']]) {
    expect(kgCanonicalAnswer(input, opts)).toBe(want)
  }
  expect(kgCanonicalAnswer('AA, A', { A: '甲', B: '乙' })).toBe('A')
  expect(kgCanonicalAnswer(' d，b，a ', { A: '1', B: '2', C: '3', D: '4' })).toBe('ABD')
  expect(kgCanonicalAnswer('ca', opts)).toBe('ca') // 无分隔且小写乱序：保留原文；带分隔列表且全部命中选项才归一
  expect(kgCanonicalAnswer(' c、a ', opts)).toBe('AC')
  expect(kgCanonicalAnswer('ca', ['A', 'B', 'C', 'D'])).toBe('ca')
  expect(kgCanonicalAnswer('ac', { key: 'A', label: '甲' })).toBe('ac') // 非选项上下文：不退化成猜答案
  expect(kgCanonicalAnswer('abcd', [{ key: 'A' }, { key: 'B' }, { key: 'C' }, { key: 'D' }])).toBe('ABCD')
  expect(kgCanonicalAnswer('BA', opts)).toBe('AB')
  expect(kgCanonicalAnswer('ba', opts)).toBe('ba') // 小写乱序不贸然当多选题
  expect(kgCanonicalAnswer('ab', [{ key: 'A' }, { key: 'C' }, { key: 'D' }])).toBe('ab') // 有上下文但 B 不在真实选项中
  expect(kgCanonicalAnswer('bah', { A: '1', B: '2' })).toBe('bah') // 有上下文缺 H：不清理成 BA
  expect(kgCanonicalAnswer('DCBA')).toBe('DCBA') // 无上下文大写乱序：不猜测成选项
  expect(kgCanonicalAnswer('DCBA', opts)).toBe('ABCD')
  expect(kgCanonicalAnswer('ABCDEFGHI')).toBe('ABCDEFGHI') // 超过合理短组合：保持文字
  expect(kgCanonicalAnswer('bad', opts)).toBe('bad') // 乱序小写不是选项列表
  expect(kgCanonicalAnswer('A B', opts)).toBe('AB')
  expect(kgCanonicalAnswer(' c, a ')).toBe('c, a') // 无上下文的小写词组不改写
  expect(kgCanonicalAnswer(' C, A ')).toBe('AC') // 已有大写选择题标记可整理
  expect(kgCanonicalAnswer('ABCD')).toBe('ABCD')
})

test('DATA24-K-02 文字答案：不改内容大小写/内部空白；nil/非字符串/NaN 安全', () => {
  expect(kgCanonicalAnswer(' pH ')).toBe('pH')
  expect(kgCanonicalAnswer('pH', { A: '甲', B: '乙' })).toBe('pH')
  expect(kgCanonicalAnswer('a p', { A: '甲', B: '乙', C: '丙', D: '丁' })).toBe('a p')
  expect(kgCanonicalAnswer('bad', { A: '甲', B: '乙', D: '丁' })).toBe('bad')
  expect(kgCanonicalAnswer(' 两个  空格 ')).toBe('两个  空格')
  expect(kgCanonicalAnswer('café', { A: '甲', B: '乙', C: '丙', D: '丁' })).toBe('café')
  expect(kgCanonicalAnswer('N/A', { A: '甲' })).toBe('N/A')
  expect(kgCanonicalAnswer('A', null)).toBe('A')
  expect(kgCanonicalAnswer(0)).toBe('0')
  expect(kgCanonicalAnswer(Number.NaN)).toBe('')
  expect(kgCanonicalAnswer(null)).toBe('')
  expect(kgCanonicalAnswer(false)).toBe('')
  expect(kgCanonicalAnswer({ toString: () => 'A' })).toBe('')
  const options = { A: '甲', B: '乙' }
  expect(kgCanonicalAnswer('b，a', options)).toBe('AB')
  expect(options).toEqual({ A: '甲', B: '乙' })
})

test('DATA24-K-03 本地日历日真实 TZ 切换（东八区清晨与西区傍晚）且非法/时钟零读', () => {
  try {
    process.env.TZ = 'Asia/Shanghai'
    expect(kgLocalDay(Date.parse('2026-12-27T15:59:59Z'))).toBe('2026-12-27')
    expect(kgLocalDay(Date.parse('2026-12-27T16:00:00Z'))).toBe('2026-12-28')
    expect(kgLocalDay(Date.parse('2026-12-27T23:30:00Z'))).toBe('2026-12-28')
    expect(kgLocalDay(new Date('2026-12-28T04:00:00Z'))).toBe('2026-12-28')
    process.env.TZ = 'America/Los_Angeles'
    expect(kgLocalDay(Date.parse('2026-12-28T07:59:59Z'))).toBe('2026-12-27')
    expect(kgLocalDay(Date.parse('2026-12-28T08:00:00Z'))).toBe('2026-12-28')
    expect(kgLocalDay(undefined)).toBe('')
    expect(kgLocalDay('2026-12-28')).toBe('')
    expect(kgLocalDay(NaN)).toBe('')
    expect(kgLocalDay(Number.POSITIVE_INFINITY)).toBe('')
  } finally {
    if (origTZ === undefined) delete process.env.TZ; else process.env.TZ = origTZ
  }
})

test('DATA24-K-04 真实 DST 春季少一小时/秋季多一小时仍逐日历日连续（America/New_York）', () => {
  try {
    process.env.TZ = 'America/New_York'
    const spring = ['2026-03-09T03:30:00Z', '2026-03-08T05:00:00Z', '2026-03-07T05:00:00Z']
    expect(spring.map(t => kgLocalDay(Date.parse(t)))).toEqual(['2026-03-08', '2026-03-08', '2026-03-07'])
    const fall = ['2026-11-02T04:30:00Z', '2026-11-01T04:30:00Z', '2026-11-01T03:30:00Z']
    expect(fall.map(t => kgLocalDay(Date.parse(t)))).toEqual(['2026-11-01', '2026-11-01', '2026-10-31'])
    expect(kgLocalDayShift('2026-03-07', 2)).toBe('2026-03-09')
    expect(kgLocalDayShift('2026-10-31', 2)).toBe('2026-11-02')
    expect(kgStudyStreak(['2026-11-01', '2026-10-31', '2026-10-30'], '2026-11-01')).toBe(3)
  } finally {
    if (origTZ === undefined) delete process.env.TZ; else process.env.TZ = origTZ
  }
})

test('DATA24-K-05 纯历法前后移位跨月/闰年/世纪与错误输入', () => {
  expect(kgLocalDayShift('2024-02-28', 1)).toBe('2024-02-29')
  expect(kgLocalDayShift('2024-03-01', -1)).toBe('2024-02-29')
  expect(kgLocalDayShift('2023-03-01', -1)).toBe('2023-02-28')
  expect(kgLocalDayShift('2000-02-28', 2)).toBe('2000-03-01')
  expect(kgLocalDayShift('1900-02-28', 1)).toBe('1900-03-01')
  expect(kgLocalDayShift('2026-12-31', 1)).toBe('2027-01-01')
  expect(kgLocalDayShift('2027-01-01', -2)).toBe('2026-12-30')
  for (const day of ['', '2026-02-30', '2026-13-01', '2026-00-10', '2026-1-01', '2026-01-01T00:00', '126-01-01']) {
    expect(kgLocalDayShift(day, 0)).toBe('')
  }
  for (const delta of [0.5, NaN, Infinity, '1', null, undefined]) {
    // delta 缺省为 0；显式非法 delta 返回空串，绝不生成 Invalid Date。
    if (delta !== undefined) expect(kgLocalDayShift('2026-01-01', delta)).toBe('')
  }
  expect(kgLocalDayShift('2026-01-02', undefined)).toBe('2026-01-02')
  expect(kgLocalDayShift('2026-01-02', 9007199254740991)).toBe('')
})

test('DATA24-K-06 连击：61/400 天非封顶、去重、缺档归零、未来纪录不计入', () => {
  const list = []
  for (let d = new Date(Date.UTC(2026, 0, 1)); d <= new Date(Date.UTC(2027, 1, 4)); d.setUTCDate(d.getUTCDate() + 1)) list.push(d.toISOString().slice(0, 10))
  expect(list.length).toBe(400)
  expect(kgStudyStreak(list, '2027-02-04')).toBe(400)
  expect(kgStudyStreak(list, '2027-02-05')).toBe(400)
  expect(kgStudyStreak(list, '2027-02-06')).toBe(0)
  expect(kgStudyStreak(list.slice(0, 61), '2026-03-01')).toBe(60)
  expect(kgStudyStreak(list.slice(0, 61), '2026-03-02')).toBe(61) // 今日已学，61 天全部连续
  expect(kgStudyStreak(list.slice(0, 61), '2026-03-03')).toBe(61) // 今日没学：从昨天起算
  expect(kgStudyStreak(list.slice(0, 61), '2026-03-04')).toBe(0) // 昨日也缺档才归零
  expect(kgStudyStreak(['2026-03-01', '2026-03-01', '2025-01-01'], '2026-03-01')).toBe(1)
  expect(kgStudyStreak(['2026-03-02', '2026-02-28'], '2026-03-01')).toBe(1) // 今日未学 → 昨天 02-28 单日，未来和缺档不计入
  expect(kgStudyStreak(['2026-03-01', '2027-03-01'], '2026-03-01')).toBe(1)
  expect(kgStudyStreak(null, '2026-03-01')).toBe(0)
  expect(kgStudyStreak(['2026-03-01'], '2026-02-30')).toBe(0)
  expect(kgStudyStreak([], '2026-03-01')).toBe(0)
})

test('DATA24-K-07 间隔到期（绝对毫秒）与打卡（本地日历）语义隔离', () => {
  const beforeDst = Date.parse('2026-03-08T05:00:00Z') // America/New_York 00:00 EST
  const due = kgSrsDueAt(beforeDst, 1)
  expect(due - beforeDst).toBe(86_400_000)
  try {
    process.env.TZ = 'America/New_York'
    expect(kgLocalDay(due)).toBe('2026-03-09') // 跨 DST 后比始发本地时间晚 1 小时，不是 23 小时墙钟
    expect(kgLocalDayShift(kgLocalDay(beforeDst), 1)).toBe('2026-03-09')
  } finally {
    if (origTZ === undefined) delete process.env.TZ; else process.env.TZ = origTZ
  }
})

test('DATA24-K-08 单一事实源与迁移兼容：无写盘的老记录、判分/补录/回炉/读库共用同一投影', () => {
  const kernel = stripComments(readSrc('src/shared/kernel.ts'))
  expect(kernel).not.toMatch(/toISOString\(\)\.slice\(0,\s*10\)|getTimezoneOffset\(|for \(; streak < 60/)
  const http = stripComments(readSrc('src/server/httpCoreApi.ts'))
  expect(http).toContain('kgLocalDay(Date.now())')
  expect(http).toContain('kgCanonicalAnswer(post.answer, q && q.options)')
  expect(http).not.toMatch(/answer\s*===\s*q\.correctAnswer/)
  for (const file of ['src/server/historyApi.ts', 'src/server/srs.ts', 'src/server/reviewStore.ts']) {
    expect(stripComments(readSrc(file)).includes('kgCanonicalAnswer('), file + ' 读/写标准答案未归一到共享投影').toBe(true)
  }
  const srs = stripComments(readSrc('src/server/srs.ts'))
  expect(srs).not.toMatch(/for \(; streak < 60|const localDay =/)
  expect(srs).toContain('kgStudyStreak([...set], kgLocalDay(Date.now()))')
  const history = stripComments(readSrc('src/server/historyApi.ts'))
  expect(history).toContain('function today(): string { return kgLocalDay(Date.now()) }')
  expect(history).not.toMatch(/new Date\(\)\.toISOString\(\)\.slice\(0,\s*10\)/)
  expect(history).not.toMatch(/\.toUpperCase\(\)\.trim\(\)/)
  for (const file of ['src/client/question/question-kit.tsx', 'src/client/views/papers-detail.tsx', 'src/client/views/study-wrongbook.tsx', 'src/client/views/study-tuxing.tsx', 'src/client/views/pool-detail.tsx']) {
    expect(stripComments(readSrc(file)).includes('kgCanonicalAnswer('), file + ' 客户端答案展示/判色未共享').toBe(true)
  }
})

test('DATA24-K-09 同批分隔输入归一后稳定（幂等）、无 Unicode 区域化偏置', () => {
  const cases = ['i', ' a ', 'AC', 'c, a', 'D b c a', ' pH ', 'bad', ' 8 ', 'N/A', '']
  for (const input of cases) {
    const once = kgCanonicalAnswer(input, { A: '1', B: '2', C: '3', D: '4' })
    expect(kgCanonicalAnswer(once, { A: '1', B: '2', C: '3', D: '4' })).toBe(once)
  }
  expect(kgCanonicalAnswer('ı')).toBe('ı') // 土耳其无点 i 不因区域大小写映射被误当 I
})

test('DATA24-K-10 JSON 降级只投影标准答案，不破坏旧数据、不误改 pH 等文字大小写', async () => {
  const { readWrongBook } = await import('../../dist/server/reviewStore.js')
  // 此分支没有活数据库连接；强制造就「库空时读 JSON」的明确降级条件。
  const { poolDb } = await import('../../dist/adapters/poolDb.js')
  expect(poolDb()).toBeNull()
  const legacy = [{ sig: 'legacy-pH', options: { A: '甲', B: '乙' }, correctAnswer: ' pH ', userAnswer: 'PH', box: 1 }]
  const read = readWrongBook('data24-k10-absent', legacy)
  expect(read.tier).toBe('json')
  expect(read.list[0].correctAnswer).toBe('pH')
  expect(read.list[0].sig).toBe('legacy-pH')
  expect(legacy[0].correctAnswer).toBe(' pH ') // 读取无副作用
  expect(read.list).not.toBe(legacy)
})

test('DATA24-K-11 选项判色按真实选项集合展开多选，文字答案不误标含相同字母的选项', () => {
  const options = { A: '甲', B: '乙', C: '丙', D: '丁' }
  const hits = (right) => ['A', 'B', 'C', 'D'].filter(k => kgAnswerIncludesOption(right, k, options))
  for (const [right, want] of [[' c, a ', ['A', 'C']], ['AB', ['A', 'B']], [' a ', ['A']], ['acd', ['A', 'C', 'D']], [' b，d ', ['B', 'D']], [' DCBA ', ['A', 'B', 'C', 'D']]]) {
    expect(hits(right)).toEqual(want)
  }
  for (const text of ['pH', 'bad', 'N/A', '', null, false, '0']) expect(hits(text)).toEqual([])
  expect(kgAnswerIncludesOption('AB', 'H', options)).toBe(false)
  expect(kgAnswerIncludesOption('A', 'A')).toBe(true)
  expect(kgAnswerIncludesOption('AB', 'A')).toBe(false) // 无选项上下文：只作精确比较
  expect(kgAnswerIncludesOption('a, c', 'a', options)).toBe(true)
  expect(kgAnswerIncludesOption('A', 'a', ['a', 'c'])).toBe(true)
})
