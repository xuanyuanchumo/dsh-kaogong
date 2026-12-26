/**
 * tests/unit/telemetry-thresholds.test.mjs —— MA-08 遥测告警阈值单一事实源
 *
 * ── 缺陷形态（P2 可读性/漂移风险，2026-12-25 审计）──
 *   收敛前 `telemetry.ts` 里同一份阈值散着四种表达：
 *     `0.01`（比例字面量）/ 文案里的「1%」/ 错误码告警的 `20`（绝对次数）
 *     / `errRate.toFixed(3)`（第三种精度口径）。
 *   它们**当前彼此一致**（0.01 就是 1%）——没有功能缺陷；
 *   但审计时曾把 `> 0.01` 一眼误读成「0.01%」。可读性风险本身就是缺陷：
 *   两处各写一个数字，改一处忘另一处 = 文案与判据静默漂移（本仓高频事故族）。
 *
 * ── 修法 ──
 *   阈值收敛为 `ALERT_THRESHOLDS` 常量对象（比例/绝对次数分别命名并注释选型理由），
 *   文案由 `alertPercentText()` 从**同一常量**插值生成，不再手写「1%」。
 *
 * ── 守卫 ──
 *   ① 纯函数层：常量与文案同源（0.01 → '1%'，不是 '0.01%' 也不是 '1.0%'）
 *   ② 行为层：真实驱动 telemetrySnapshot，验证 warn/error 两级阈值与文案
 *   ③ 静态层：telemetry.ts 源码里不得再出现裸 `> 0.01`（防退回字面量）
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALERT_THRESHOLDS, alertPercentText, createTelemetry, recordRequest, telemetrySnapshot,
} from '../../dist/server/telemetry.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, '')

test('MA-08a 阈值常量：比例与绝对次数分别命名，值符合契约', () => {
  expect(ALERT_THRESHOLDS.p95WarnMs).toBe(200)
  expect(ALERT_THRESHOLDS.p95ErrorMs).toBe(500)
  expect(ALERT_THRESHOLDS.errorRateWarn).toBe(0.01)
  expect(ALERT_THRESHOLDS.retryableCodeWarnCount).toBe(20)
  // 两级阈值必须有序（warn < error），否则 warn 分支永远不可达
  expect(ALERT_THRESHOLDS.p95WarnMs).toBeLessThan(ALERT_THRESHOLDS.p95ErrorMs)
})

test('MA-08b 文案与常量同源：0.01 → "1%"（不是 0.01% 也不是 1.0%）', () => {
  expect(alertPercentText(0.01)).toBe('1%')
  expect(alertPercentText(0.05)).toBe('5%')
  expect(alertPercentText(0.125)).toBe('12.5%')
  // 改常量 → 文案自动跟（同源证据：不写死 '1%' 在调用点）
  expect(alertPercentText(ALERT_THRESHOLDS.errorRateWarn)).toBe('1%')
})

test('MA-08c 行为层：p95 250→warn、600→error、错误率 20%→warn 且文案含「1%」', () => {
  const t = createTelemetry()
  recordRequest(t, '/api/status', 250, false, true)       // > 200 → warn
  recordRequest(t, '/api/pool/search', 600, false, true)  // > 500 → error
  for (let i = 0; i < 10; i++) recordRequest(t, '/api/questions', 10, i < 2, true)  // 2/10 = 20% > 1% → warn
  const snap = telemetrySnapshot(t, 10, Date.now() - 5000)
  const msgs = (snap.alerts || []).map((a) => a.level + '|' + a.msg)
  expect(msgs.some((m) => m.startsWith('warn|') && m.includes('/api/status') && m.includes('超过 200ms')),
    '200ms warn 阈值未触发或文案漂移：\n' + msgs.join('\n')).toBe(true)
  expect(msgs.some((m) => m.startsWith('error|') && m.includes('/api/pool/search') && m.includes('超过 500ms')),
    '500ms error 阈值未触发或文案漂移').toBe(true)
  expect(msgs.some((m) => m.includes('/api/questions') && m.includes('超过 1%')),
    '错误率告警文案应与常量同源显示 1%').toBe(true)
  // 恰在阈值（p95=200 / 错误率恰 1%）不告警：判据是严格大于，边界要一致
  const t2 = createTelemetry()
  recordRequest(t2, '/api/exact', 200, false, true)
  for (let i = 0; i < 100; i++) recordRequest(t2, '/api/exact2', 10, i === 0, true)  // 1/100 = 1% 恰等于阈值
  const s2 = telemetrySnapshot(t2, 10, Date.now() - 5000)
  expect((s2.alerts || []).some((a) => a.msg.includes('/api/exact p95')), 'p95 恰为 200 不应 warn（严格大于）').toBe(false)
  expect((s2.alerts || []).some((a) => a.msg.includes('/api/exact2 错误率')), '错误率恰 1% 不应 warn（严格大于）').toBe(false)
})

test('MA-08d 静态层：阈值不再以裸字面量出现在判据里（防退回旧形态）', () => {
  const code = stripComments(readSrc('src/server/telemetry.ts'))
  // 判据里的裸阈值：`> 0.01` / `> 500` / `> 200` / `> 20`（后接非数字字符）
  expect(/>\s*0\.01\b/.test(code), '仍存在裸比例字面量 > 0.01（应走 ALERT_THRESHOLDS.errorRateWarn）').toBe(false)
  // 常量定义自身会被剥注释后保留 —— 上面的 0.01 在常量对象里，属于合法定义，故换个判据：
  // 只统计「跨出常量定义」的裸字面量：在 snapshot 函数体内不得出现 > 500 / > 200 / > 20
  const snapStart = code.indexOf('export function telemetrySnapshot')
  expect(snapStart).toBeGreaterThan(-1)
  const snapBody = code.slice(snapStart)
  expect(/>\s*500\b/.test(snapBody), '快照函数内仍硬编码 500ms 阈值').toBe(false)
  expect(/>\s*200\b/.test(snapBody), '快照函数内仍硬编码 200ms 阈值').toBe(false)
  expect(/>\s*20\b/.test(snapBody), '快照函数内仍硬编码错误码次数阈值 20').toBe(false)
  // 正向：快照函数必须引用常量对象
  expect(/ALERT_THRESHOLDS\.errorRateWarn/.test(snapBody), '快照函数未引用阈值常量').toBe(true)
  expect(/alertPercentText\(/.test(snapBody), '告警文案未走同源百分比格式器').toBe(true)
})
