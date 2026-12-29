/**
 * tests/unit/http-transport.test.mjs —— 传输层：gzip 协商 + 请求体上限 + 缓存分流（BL-PERF-08）
 *
 * ── 为什么需要这个文件 ──
 * 2026-12-20 实测：`/api/papers` 单响应 **692,246 B**（`/api/pool/health` 数十 KB，
 * 17 个只读端点合计 977 KB），而全仓 grep `gzip|zlib|brotli|Content-Encoding` = **0 命中**。
 * 同时服务端两处 `finish` 无条件 `Cache-Control: no-store`、客户端又写死 `?_=1`——
 * **双重锁死**让 HTTP 缓存层完全失效：一次页面内切两次视图就重传 1.4 MB。
 * 另有 `req.on('data', c => body += c)` 两处**无任何上限**，畸形请求可读到 OOM。
 *
 * ── 本文件锁什么 ──
 *   A. `sendBody` 协商语义（有/无 Accept-Encoding、阈值、只压 JSON、Vary 头）
 *   B. `readBody` 上限语义（超限标记、不 destroy 连接、正常体透传）
 *   C. 静态守卫：两条通道共用 cacheControlFor，默认 no-store、仅白名单 GET 可缓存，
 *      客户端不得再用 `_=1` 破坏缓存
 *
 * 运行：npx vitest run tests/unit/http-transport.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
// 只 import 纯导出（不触发服务启动）：这些是模块级常量与纯函数
import { sendBody, readBody, KG_GZIP_MIN_BYTES, KG_MAX_BODY_BYTES } from '../../dist/server/http.js'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/** 最小 Response 替身：只实现 sendBody 用到的 writeHead/end */
function fakeRes() {
  const r = { headers: {}, buf: null, ended: false, status: 0 }
  r.writeHead = (s, h) => { r.status = s; Object.assign(r.headers, h || {}) }
  r.end = (b) => { r.buf = b; r.ended = true }
  return r
}
const reqWith = (ae) => ({ headers: ae ? { 'accept-encoding': ae } : {} })

const BIG = JSON.stringify({ papers: Array.from({ length: 800 }, (_, i) => ({ id: 'p/' + i, year: 2024, subject: '行测' })) })

/* ══ A. sendBody 协商 ══ */

test('TRANSPORT-01 客户端声明 gzip 且响应 > 阈值 → 压缩 + 正确长度 + Vary', () => {
  expect(Buffer.byteLength(BIG)).toBeGreaterThan(KG_GZIP_MIN_BYTES)
  const res = fakeRes()
  sendBody(res, 200, 'application/json; charset=utf-8', BIG, reqWith('gzip, deflate, br'))
  expect(res.headers['Content-Encoding']).toBe('gzip')
  expect(res.headers['Content-Length']).toBe(gzipSync(Buffer.from(BIG)).length)
  expect(res.headers.Vary, '缺 Vary 会让中间缓存混用两种编码').toBe('Accept-Encoding')
  expect(res.ended).toBe(true)
})

test('TRANSPORT-02 客户端未声明 gzip → 原样明文（HTTP 协商，不猜）', () => {
  const res = fakeRes()
  sendBody(res, 200, 'application/json; charset=utf-8', BIG, reqWith(''))
  expect(res.headers['Content-Encoding']).toBeUndefined()
  expect(Buffer.byteLength(res.buf)).toBe(Buffer.byteLength(BIG))
})

test('TRANSPORT-03 小响应不压缩（阈值生效；压缩反而增大字节量）', () => {
  const small = '{"ok":true}'
  expect(Buffer.byteLength(small)).toBeLessThan(KG_GZIP_MIN_BYTES)
  const res = fakeRes()
  sendBody(res, 200, 'application/json; charset=utf-8', small, reqWith('gzip'))
  expect(res.headers['Content-Encoding']).toBeUndefined()
})

test('TRANSPORT-04 只压 JSON（text/html、text/plain 不压）', () => {
  for (const type of ['text/plain; charset=utf-8', 'text/html; charset=utf-8']) {
    const res = fakeRes()
    sendBody(res, 200, type, BIG, reqWith('gzip'))
    expect(res.headers['Content-Encoding'], type + ' 不该被压缩').toBeUndefined()
  }
})

test('TRANSPORT-05 压缩收益实证：大 JSON 体积至少降到 30% 以下', () => {
  const raw = Buffer.byteLength(BIG)
  const gz = gzipSync(Buffer.from(BIG)).length
  expect(gz / raw, 'gzip 收益异常（<' + raw + 'B）').toBeLessThan(0.3)
})

test('TRANSPORT-06 sendBody 是 total 的：res 抛错不向外冒泡', () => {
  const bad = { writeHead: () => { throw new Error('headers already sent') }, end: () => { throw new Error('x') } }
  expect(() => sendBody(bad, 200, 'application/json', BIG, reqWith('gzip'))).not.toThrow()
  // req 缺失也不崩（降级为不压缩）
  const res = fakeRes()
  expect(() => sendBody(res, 200, 'application/json; charset=utf-8', BIG, undefined)).not.toThrow()
  expect(res.headers['Content-Encoding']).toBeUndefined()
})

/* ══ B. readBody 上限 ══ */

/** 最小 Request 替身：手动推送 data/end 事件 */
function fakeReq(chunks) {
  const handlers = { data: [], end: [], error: [] }
  const req = {
    headers: {},
    on: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn) },
  }
  setImmediate(() => {
    for (const c of chunks) for (const fn of handlers.data) fn(Buffer.from(c))
    for (const fn of handlers.end) fn()
  })
  return req
}

test('TRANSPORT-07 readBody：正常体透传', async () => {
  const { body, tooLarge } = await readBody(fakeReq(['{"a":', '1}']))
  expect(body).toBe('{"a":1}')
  expect(tooLarge).toBe(false)
})

test('TRANSPORT-08 readBody：超限标记 tooLarge 且丢弃内容（不 OOM）', async () => {
  const chunk = 'x'.repeat(Math.ceil(KG_MAX_BODY_BYTES / 2))
  const { body, tooLarge } = await readBody(fakeReq([chunk, chunk, chunk]))
  expect(tooLarge).toBe(true)
  expect(body, '超限后必须丢弃累积内容').toBe('')
})

test('TRANSPORT-09 readBody 上限是 1MB 量级（够判分/补录，挡得住灌内存）', () => {
  expect(KG_MAX_BODY_BYTES).toBeGreaterThanOrEqual(64 * 1024)
  expect(KG_MAX_BODY_BYTES).toBeLessThanOrEqual(8 * 1024 * 1024)
})

/* ══ C. 静态守卫（防回退）══ */

test('TRANSPORT-10 两条通道共用 cacheControlFor：默认 no-store，仅白名单 GET 可缓存', () => {
  // BL-SPLIT-01 形态同步：意图是「两条通道共用同一缓存策略函数」，与文件位置无关
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  const src = readFamily('http')
  const code = strip(src)
  // ① 两条通道入口都必须由同一事实源派生，禁止各自写死 max-age 或直接关缓存
  const sharedCalls = code.match(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*cacheControlFor\(/g) || []
  expect(sharedCalls.length, '两条通道入口都应调用 cacheControlFor 派生 Cache-Control').toBeGreaterThanOrEqual(2)
  expect(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"][^'"]*max-age/.test(code),
    '禁止绕过 cacheControlFor 手写 max-age').toBe(false)
  // ② 正常响应路径不得直接退回裸 no-store。唯一合法的裸 no-store 是 Host 白名单拒绝分支
  //（BL-SEC-04 403 早退：安全错误响应必须不缓存）；其它正常出口一律走共用函数。
  const lines = src.split(/\r?\n/)
  const offenders = []
  for (let i = 0; i < lines.length; i++) {
    if (!/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]no-store['"]\s*\)/.test(lines[i])) continue
    const near = lines.slice(Math.max(0, i - 8), i + 2).join('\n')
    if (/403/.test(near)) continue          // 安全拒绝分支：允许
    offenders.push('line ' + (i + 1) + ': ' + lines[i].trim())
  }
  expect(offenders, '正常响应不得绕过共用策略直接关缓存（否则白名单内容永远不可缓存）').toEqual([])
  // ③ 策略语义（文件拆分后仍在 http 职责族内）：白名单精确且仅含纯内容只读端点；
  //    默认分支必须 no-store、仅白名单 GET 返回 private max-age=30。
  const transport = strip(readSrc('src/server/httpTransport.ts'))
  const allowBlock = /export const KG_CACHEABLE_CONTENT_PATHS[^=]*=\s*Object\.freeze\(new Set\(\[([\s\S]*?)\]\)\)/.exec(transport)
  expect(allowBlock, '缺少可缓存端点的显式白名单（不能退回黑名单 no-store）').not.toBeNull()
  const allowPaths = [...allowBlock[1].matchAll(/'([^']+)'/g)].map(m => m[1])
  expect(allowPaths, '白名单只能是纯内容只读端点，不得混入用户态/状态/作业端点').toEqual([
    '/api/papers', '/api/paper', '/api/plan', '/api/essay/list',
  ])
  const fn = /\bexport function cacheControlFor\([\s\S]*?\n\}/.exec(transport)
  expect(fn, '缺少共用缓存策略函数').not.toBeNull()
  expect(fn[0], '非 GET 必须 no-store').toMatch(/if\s*\(\s*m\s*!==\s*'GET'\s*\)\s*return\s+KG_NO_STORE_CACHE_CONTROL/)
  expect(fn[0], '默认分支必须 no-store（白名单外一律拒绝）').toMatch(/if\s*\(\s*!KG_CACHEABLE_CONTENT_PATHS\.has\(pathname\)\s*\)\s*return\s+KG_NO_STORE_CACHE_CONTROL/)
  expect(fn[0], '仅白名单 GET 允许 30s 私有缓存').toMatch(/return\s+KG_PRIVATE_CACHE_CONTROL/)
  expect(transport, '缺 private max-age=30 策略常量').toMatch(/KG_PRIVATE_CACHE_CONTROL\s*=\s*'private,\s*max-age=30'/)
  expect(transport, '缺默认 no-store 策略常量').toMatch(/KG_NO_STORE_CACHE_CONTROL\s*=\s*'no-store'/)
})

test('TRANSPORT-11 负向：客户端不得再用 `_=1` 伪参数破坏缓存', () => {
  const pv = readSrc('src/client/views/papers-view.tsx')
  // 先剥注释：本项目注释会引用缺陷原文说明修复动机（AUTH-01 同款纪律），
  // 不剥会让负向守卫对「解释为什么删掉 _=1」的注释假红。
  const code = pv.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/^[ \t]*\*.*$/gm, '')
  expect(/_=1/.test(code), '客户端缓存破坏参数复辟（服务端 gzip+缓存白做）').toBe(false)
  expect(code.includes("'/papers' + listQs") || code.includes("'/papers'"), 'papers 列表 URL 未回到稳定形态').toBe(true)
})

test('TRANSPORT-12 负向：两处 body 读取都不得退回无上限累积', () => {
  // BL-SPLIT-01 形态同步：意图是「两处请求路径都走带上限的 readBody」
  const src = readFamily('http')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  expect(/req\.on\('data',\s*\(?c:?\s*any\)?\s*=>\s*body\s*\+=/.test(code),
    '无上限 body 累积复辟（畸形请求可读到 OOM）').toBe(false)
  // 必须走带上限的 readBody
  expect((code.match(/readBody\(req\)/g) || []).length, '两处请求路径都应走 readBody').toBeGreaterThanOrEqual(2)
  expect(code.includes('413'), '超限未回 413').toBe(true)
})
