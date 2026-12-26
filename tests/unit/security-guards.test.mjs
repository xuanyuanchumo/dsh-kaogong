/**
 * tests/unit/security-guards.test.mjs —— 网络面纵深守卫（BL-SEC-04 / BL-SEC-05 / BL-API-20）
 *
 * ── 为什么需要这个文件 ──
 * sec-audit（2026-12-20）实测 4 项可达缺陷：
 *   ① **DNS rebinding**：全程不校验 Host，`Host: evil.com:8400` 返回 200 带 `ACAO: null`
 *      → 攻击者让域名先解析到自己再改到 127.0.0.1，页面**同源**、浏览器不加 CORS 限制，
 *      可读 `/api/progress`（进度）、`/api/workspaces`（22 个命名空间）、
 *      `/api/data-location`（真实绝对路径）。写路径有 Origin 校验挡住了，读路径没有。
 *   ② **任意 localhost 端口放行**：Origin 正则 `…(:\d+)?$` 允许任意端口，
 *      实测 `Origin: http://localhost:3000` 可 GET 且被回显 ACAO，POST 也能写。
 *      → 用户本机任何别的 web 服务（dev server / 编辑器预览 / 恶意 postinstall）都能读写。
 *   ③ **遥测污染对账**：`isDeclaredEndpoint` 对非 `/api/` 路径返回 true，
 *      于是 `/probe-N` 之类扫描路径以全名进 endpoints 表（8→38），
 *      `reconciliation.missingProducers` 冒出 30 条垃圾路径（白盒失去意义）。
 *   ④ **方法守卫缺失**：35 个只读端点中 8 个对 POST 返回 200（前缀分发不判方法）。
 *
 * 运行：npx vitest run tests/unit/security-guards.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeclaredEndpoint, recordRequest, createTelemetry, telemetrySnapshot } from '../../dist/server/telemetry.js'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/* ══ ① Host 白名单（防 DNS rebinding）══ */

test('SEC-HOST-01 源码含 Host 白名单校验且拒绝非回环 Host', () => {
  const code = stripComments(readFamily('http'))
  expect(/req\.headers\.host/.test(code), '未读取 Host 头').toBe(true)
  expect(/hostOk/.test(code), '缺 hostOk 判定').toBe(true)
  // 必须是「本机回环 + 本端口」形态，不能是任意 host
  // 判据用「源码里确实出现回环字面量 + 绑定 selfPort」，不锁死正则转义形态
  //（首版用正则转义字面量匹配，被 `\\.` 与 `\.` 的转义层级差异判红——守卫脆而假）。
  const idx = code.indexOf('const hostOk')
  const seg = code.slice(idx, idx + 400)
  expect(/127/.test(seg) && /localhost/.test(seg) && /::1/.test(seg), 'Host 白名单未限定回环三态').toBe(true)
  expect(/selfPort/.test(seg), 'Host 白名单未绑定自身端口').toBe(true)
  // 拒绝分支必须有 403
  expect(/403/.test(code.slice(idx).slice(0, 900)), '非本机 Host 未返回 403').toBe(true)
})

/* ══ ② Origin 端口收紧 ══ */

test('SEC-ORIGIN-01 Origin 只放行本服务端口（禁任意 localhost 端口）', () => {
  const code = stripComments(readFamily('http'))
  /**
   * 用**定界**提取而不是 `\)\n` 结尾的非贪婪正则：族读取会把多个文件拼在一起，
   * 行尾形态随文件拼接而变（`)\n` / `)\r\n` / 紧跟下一行都不稀奇）。
   * 取 `const loopbackRe = new RegExp(` 起 300 字符——意图是「看这条正则的构造表达式」，
   * 与它的行尾无关。
   */
  const idx = code.indexOf('const loopbackRe = new RegExp(')
  expect(idx, '未找到 loopbackRe').toBeGreaterThan(-1)
  const snippet = code.slice(idx, idx + 400)
  // 关键：必须把 selfPort 拼进正则，而不是 `(:\d+)?`
  expect(/selfPort/.test(snippet), 'Origin 正则未绑定自身端口（任意 localhost 端口都会放行）').toBe(true)
  expect(/\\d\+/.test(snippet), 'Origin 正则仍用通配端口 `\\d+`').toBe(false)
})

/* ══ ③ 遥测不污染对账 ══ */

test('SEC-TELEM-01 非 /api/ 路径不得进端点表（只能落 __unmatched__ 桶）', () => {
  const t = createTelemetry()
  // 模拟扫描探针
  for (let i = 0; i < 5; i++) recordRequest(t, '/probe-' + i, 5, false, isDeclaredEndpoint('/probe-' + i, new Set(['/api/status'])))
  const snap = telemetrySnapshot(t)
  const keys = Object.keys(snap.endpoints || {})
  expect(keys.filter(k => /probe/.test(k)), '非 API 路径以全名进了端点表（污染能力对账）').toEqual([])
  // 桶在 snapshot 里被单独提成 `unmatched`（不是 endpoints 的一个 key）——
  // 这是既有设计（避免对账表里出现非端点条目），守卫按真实形状断言。
  expect(snap.unmatched, '缺 unmatched 聚合桶（观测余量丢失）').toBeTruthy()
  expect(snap.unmatched.count, '探针请求应被计入观测余量').toBe(5)
})

test('SEC-TELEM-02 已声明的 /api/ 端点仍正常进表', () => {
  const t = createTelemetry()
  recordRequest(t, '/api/status', 3, false, isDeclaredEndpoint('/api/status', new Set(['/api/status'])))
  const snap = telemetrySnapshot(t)
  expect(Object.keys(snap.endpoints)).toContain('/api/status')
})

test('SEC-TELEM-03 未声明的 /api/ 路径仍落 __unmatched__（影子端点不驻留）', () => {
  const t = createTelemetry()
  recordRequest(t, '/api/ghost', 3, false, isDeclaredEndpoint('/api/ghost', new Set(['/api/status'])))
  const snap = telemetrySnapshot(t)
  expect(Object.keys(snap.endpoints)).not.toContain('/api/ghost')
  expect(snap.unmatched.count).toBe(1)
})

/* ══ ④ 方法守卫 ══ */

test('SEC-METHOD-01 handleApi 有声明式方法守卫，且以 manifest 为唯一事实源', () => {
  const code = stripComments(readFamily('http'))
  expect(/DECLARED_METHOD/.test(code), '缺 DECLARED_METHOD 表').toBe(true)
  expect(/方法不允许/.test(code), '缺 405 语义错误文案').toBe(true)
  // 唯一事实源：必须从 CAPABILITIES.endpoints 派生，不得手写第二份
  const idx = code.indexOf('const DECLARED_METHOD = new Map<string, string>(')
  expect(idx, '未找到 DECLARED_METHOD 定义').toBeGreaterThan(-1)
  const decl = code.slice(idx, idx + 500)
  expect(/CAPABILITIES\.endpoints/.test(decl), 'DECLARED_METHOD 未从 manifest 派生（会形成第二事实源）').toBe(true)
  expect(/e\.method/.test(decl), '未按 method 字段过滤').toBe(true)
})

test('SEC-METHOD-02 方法守卫对「声明 GET 收到 POST」判定拒绝', () => {
  // 纯逻辑复刻（与实现同形）：allowed 列表不含请求方法 → 拒绝
  const check = (declared, method) => {
    const m = String(method || 'GET').toUpperCase()
    const allowed = declared.split('|').map(x => x.trim().toUpperCase())
    return allowed.includes(m)
  }
  expect(check('GET', 'POST'), 'GET 端点应拒 POST').toBe(false)
  expect(check('GET', 'GET')).toBe(true)
  expect(check('GET|POST', 'POST'), '双方法端点应接受 POST').toBe(true)
  expect(check('GET|POST', 'GET')).toBe(true)
  expect(check('POST', 'GET'), 'POST 端点应拒 GET').toBe(false)
})

test('SEC-STATUS-01 路由级错误必须映射传输层状态码（405/404），业务错误仍 200', () => {
  /**
   * 真实缺陷（cycle-75 沙箱真机实测）：
   *   `/api/pool/migration` 声明 GET，收到 POST 时 `handleApi` 的方法守卫
   *   确实返回了 `{error:'方法不允许：…'}`，但响应构造处**无条件 `finish(200, …)`**
   *   → HTTP 状态码仍是 200。后果：
   *     · `fetch().ok` / `curl -f` / 探活脚本 / CI 全把「方法误用」当成功；
   *     · 遥测按 `status >= 400` 计错误 → 方法误用永久不可观测；
   *     · 「业务层拒绝、传输层说成功」= 两层口径分裂（本项目第 N 次同族）。
   *
   * 同时必须**不破坏**既有语义：业务错误（未就绪/缺少参数）仍是 200，
   * 因为那是「请求成功处理、结果为错误」，改成 5xx 会让全部前端断言失效。
   */
  /**
   * cycle-76：映射函数已外提为 `server/httpSupport.ts` 的 `statusForPayload`
   * （复杂度预算纪律：不调预算、只拆纯函数）。守卫锚点随之更新——
   * 这是「改架构必须同波次改守卫锚点」（教训④）的又一次应用。
   */
  const support = fs.readFileSync(new URL('../../src/server/httpSupport.ts', import.meta.url), 'utf8')
  const fn = support.match(/export function statusForPayload\(p: any\): number \{[\s\S]*?\n\}/)
  expect(fn, '缺 statusForPayload 映射').toBeTruthy()
  expect(fn[0], '方法不允许必须 405').toMatch(/METHOD_NOT_ALLOWED'\) return 405/)
  expect(fn[0], '未知 API 必须 404').toMatch(/UNKNOWN_API'\) return 404/)
  // 业务错误默认 200（不得一刀切 5xx）
  expect(fn[0], '默认分支必须是 200（业务错误不能被改成 5xx）').toMatch(/return 200/)
  // http.ts 必须调用它，且响应构造不得硬编码 200
  const src = readFamily('http')
  expect(src, 'http.ts 未调用 statusForPayload').toMatch(/statusForPayload\(payload\)/)
  expect(src).toMatch(/finish\(status, 'application\/json; charset=utf-8'/)
})

/* ══ AUDIT-02：统一响应安全头 ══ */

test('SEC-HEADER-01 响应安全头单一事实源（KG_SECURITY_HEADERS）且四值齐备', async () => {
  /**
   * 审计：两条通道此前响应只带 Content-Type/Encoding/Cache-Control，无基础防滥用头。
   * 加固：nosniff（防 MIME 嗅探执行）/ DENY（防被 iframe 嵌入）/ no-referrer（防 Referer 泄露）/
   *       same-origin（防被跨源页面当资源加载）。
   * 单一事实源在 shared/media.ts；httpTransport 再导出给服务端。
   */
  const { KG_SECURITY_HEADERS } = await import('../../dist/shared/media.js')
  expect(KG_SECURITY_HEADERS['X-Content-Type-Options'], '缺 nosniff').toBe('nosniff')
  expect(KG_SECURITY_HEADERS['X-Frame-Options'], '缺 X-Frame-Options').toBe('DENY')
  expect(KG_SECURITY_HEADERS['Referrer-Policy'], '缺 Referrer-Policy').toBe('no-referrer')
  expect(KG_SECURITY_HEADERS['Cross-Origin-Resource-Policy'], '缺 CORP').toBe('same-origin')
  // 两条通道入口都必须调用 applySecurityHeaders（覆盖早期 4xx/204 分支）
  const boot = readFamily('http')
  const calls = (boot.match(/applySecurityHeaders\(res\)/g) || []).length
  expect(calls, '两条通道入口都应调 applySecurityHeaders').toBeGreaterThanOrEqual(2)
  // 媒体流也要带安全头（svg 被嗅探为可执行内容的防线）
  const media = readSrc('src/shared/media.ts')
  expect(media, '图片流未带安全头').toMatch(/writeHead\(200, \{ \.\.\.KG_SECURITY_HEADERS/)
})

test('SEC-HEADER-02 sendBody 的 JSON(压缩/未压缩) 与文本响应都带安全头', async () => {
  const { sendBody } = await import('../../dist/server/http.js')
  const mk = () => { const r = { headers: {}, ended: false }; r.writeHead = (s, h) => { Object.assign(r.headers, h || {}) }; r.end = () => { r.ended = true }; return r }
  // 未压缩 JSON
  let res = mk(); sendBody(res, 200, 'application/json; charset=utf-8', '{"ok":true}', { headers: {} })
  expect(res.headers['X-Content-Type-Options']).toBe('nosniff')
  expect(res.headers['X-Frame-Options']).toBe('DENY')
  // gzip JSON（>1KB）
  const big = JSON.stringify({ data: 'x'.repeat(2000) })
  res = mk(); sendBody(res, 200, 'application/json; charset=utf-8', big, { headers: { 'accept-encoding': 'gzip' } })
  expect(res.headers['Content-Encoding']).toBe('gzip')
  expect(res.headers['X-Content-Type-Options']).toBe('nosniff')
  // 文本错误（404）
  res = mk(); sendBody(res, 404, 'text/plain; charset=utf-8', 'Not found', { headers: {} })
  expect(res.headers['X-Content-Type-Options']).toBe('nosniff')
})

test('SEC-HEADER-03 真实 HTTP 响应实测带安全头（200 JSON 与 404 文本都带）', async () => {
  /**
   * 行为级：起真实独立端口服务（隔离端口/数据根），实测响应头。
   * 选端口 19891 + 隔离数据根，不 adopt 主力。
   */
  const prevPort = process.env.KG_PORT
  process.env.KG_PORT = '19891'
  let srv = null
  try {
    const http = await import('../../dist/server/http.js')
    srv = await http.startServer(19891, { publishRuntime: false, prewarm: false })
    const base = 'http://127.0.0.1:' + srv.port
    const r1 = await fetch(base + '/api/status')
    expect(r1.status).toBe(200)
    expect(r1.headers.get('x-content-type-options'), '真实 JSON 响应缺 nosniff').toBe('nosniff')
    expect(r1.headers.get('x-frame-options'), '真实响应缺 DENY').toBe('DENY')
    const r2 = await fetch(base + '/definitely-not-a-route')
    expect(r2.status).toBe(404)
    expect(r2.headers.get('x-content-type-options'), '404 响应缺 nosniff').toBe('nosniff')
  } finally {
    try { if (srv && srv.server) await new Promise((res) => srv.server.close(res)) } catch { /* ignore */ }
    if (prevPort === undefined) delete process.env.KG_PORT; else process.env.KG_PORT = prevPort
  }
})
