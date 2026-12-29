/**
 * AUDIT-04 行为回归：内部异常脱敏、业务域捕获错误不被误改、两通道统一严格解析与状态码。
 * 直接调用构建后的 buildHttpServer / attachWebRoute（注入假 handleApi，真实 HTTP 往返）。
 */
import { test, expect, vi, afterAll } from 'vitest'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { configureHttpBootstrap, buildHttpServer, attachWebRoute, parseJsonObjectBody } from '../../dist/server/httpBootstrap.js'
import { createTelemetry } from '../../dist/server/telemetry.js'

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})

const SECRET = 'SQLITE_CANTOPEN: unable to open C:\\Users\\secret\\kaogong.db (stack: at DatabaseSync.open /src/adapters/poolDb.ts:42)'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-'))
let calls = 0
configureHttpBootstrap({
  getDomains: () => ({}), setAiBridge: () => {}, getAiBridge: () => null,
  telemetry: createTelemetry(), declaredEndpointSet: new Set(),
  dataDir: dir, runtimeFile: path.join(dir, 'runtime.json'), appName: 'dsh-kaogong', bootTs: Date.now(),
  rootInfo: () => ({ app: 'dsh-kaogong' }),
  handleApi: async (p, _q, post, method) => {
    calls++
    if (p === '/api/__boom') throw new Error(SECRET)
    if (p === '/api/__boom_sql') throw Object.assign(new Error(SECRET), { code: 'ERR_SQLITE_ERROR' })
    if (p === '/api/__biz') return { error: '统一池未就绪', code: 'POOL_NOT_READY', retryable: true, hint: '等摄入完成' }
    if (p === '/api/__echo') return { ok: true, post, method }
    if (p === '/api/status' && method === 'POST') return { error: '方法不允许', code: 'METHOD_NOT_ALLOWED', retryable: false }
    if (p === '/api/status') return { ok: true }
    return { error: 'Unknown API: ' + p, code: 'UNKNOWN_API', retryable: false }
  },
  logLifecycle: () => {}, getRepoRoot: () => dir,
})

const port = await freePort()
const server = buildHttpServer(port)
await new Promise((r) => server.listen(port, '127.0.0.1', r))
const base = `http://127.0.0.1:${port}`
let handler = null
attachWebRoute({ register: (r) => { handler = r.handler; return () => {} } }, '/kaogong', {})
const sameSrv = http.createServer((req, res) => handler(req, res))
await new Promise((r) => sameSrv.listen(0, '127.0.0.1', r))
const sameBase = `http://127.0.0.1:${sameSrv.address().port}/kaogong`

afterAll(async () => {
  await new Promise((r) => { try { server.close(r) } catch { r() } })
  await new Promise((r) => { try { sameSrv.close(r) } catch { r() } })
  vi.restoreAllMocks()
})

test('parseJsonObjectBody：空体由调用层转 {}；仅普通对象通过（尾随垃圾/数组/null/标量拒绝）', () => {
  expect(parseJsonObjectBody('{"a":1}')).toEqual({ a: 1 })
  for (const bad of ['{bad', 'null', '[]', '[1]', '"x"', '1', 'true', '{"a":1}{"b":2}', 'undefined', '']) {
    expect(parseJsonObjectBody(bad), bad).toBeNull()
  }
})

for (const [label, root] of [['standalone', base], ['same-origin', sameBase]]) {
  test(`${label}: 未知内部异常 → 500 INTERNAL 脱敏错误体，原文只进 server console.error`, async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await fetch(`${root}/api/__boom_sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const text = await r.text()
    expect(r.status).toBe(500)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(text).not.toContain('SQLITE')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('poolDb.ts')
    expect(text).not.toMatch(/at DatabaseSync/)
    const body = JSON.parse(text)
    expect(body).toMatchObject({ error: '服务内部错误（未捕获异常）', code: 'INTERNAL' })
    expect(typeof body.hint).toBe('string')
    expect(spy).toHaveBeenCalled()
    const logged = spy.mock.calls.flat().map((x) => x instanceof Error ? x.message + '\n' + x.stack : String(x)).join('\n')
    expect(logged).toContain('SQLITE_CANTOPEN')
    spy.mockRestore()
  })

  test(`${label}: 业务域已捕获的 {error, code:POOL_NOT_READY} 不被误改成 500/脱敏`, async () => {
    const r = await fetch(`${root}/api/__biz`, { method: 'GET' })
    const b = await r.json()
    expect(r.status).toBe(200)
    expect(b).toEqual({ error: '统一池未就绪', code: 'POOL_NOT_READY', retryable: true, hint: '等摄入完成' })
  })

  test(`${label}: 业务域自身返回的 METHOD_NOT_ALLOWED→405、UNKNOWN_API→404 两通道一致`, async () => {
    const m = await fetch(`${root}/api/status`, { method: 'POST' })
    expect(m.status).toBe(405)
    expect((await m.json()).code).toBe('METHOD_NOT_ALLOWED')
    const u = await fetch(`${root}/api/__no_such__`)
    expect(u.status).toBe(404)
    expect((await u.json()).code).toBe('UNKNOWN_API')
  })

  test(`${label}: 合法对象/空体均到达业务域`, async () => {
    const r = await fetch(`${root}/api/__echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"n":7}' })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, post: { n: 7 }, method: 'POST' })
    const e = await fetch(`${root}/api/__echo`, { method: 'POST' })
    expect(await e.json()).toEqual({ ok: true, post: {}, method: 'POST' })
  })

  test(`${label}: 非对象 JSON 在到达业务域前被 400 拦截（不产生调用）`, async () => {
    const before = calls
    const r = await fetch(`${root}/api/__echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[{"evil":1}]' })
    expect(r.status).toBe(400)
    expect((await r.json()).code).toBe('BAD_REQUEST')
    expect(calls).toBe(before)
  })
}
