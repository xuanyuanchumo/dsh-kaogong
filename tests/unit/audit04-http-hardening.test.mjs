/**
 * AUDIT-04 行为回归：真实 dist/server/http.js（真实 handleApi）两通道错误契约。
 * 覆盖：只读 POST→405、未知 GET→404、非法 JSON→400、空体 {}、413、204/OPTIONS/DNS Host 403、
 * 缓存失败不缓存（no-store），并保留业务域错误 200。
 */
import { test, expect, afterAll } from 'vitest'
import http from 'node:http'
import net from 'node:net'

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})

const httpMod = await import('../../dist/server/http.js')
const standalone = await httpMod.startServer(await freePort(), { publishRuntime: false, prewarm: false })
const basePort = standalone.port
const base = `http://127.0.0.1:${basePort}`

// 同源通道：真实 attachWebRoute + 真实 handleApi，包进真实 node:http 服务器
let captured = null
httpMod.attachWebRoute({ register: (r) => { captured = r.handler; return () => {} } }, '/kaogong', {})
const sameSrv = http.createServer((req, res) => captured(req, res))
await new Promise((r) => sameSrv.listen(0, '127.0.0.1', r))
const sameBase = `http://127.0.0.1:${sameSrv.address().port}/kaogong`

afterAll(async () => {
  await new Promise((r) => { try { standalone.server?.close(r) } catch { r() } })
  await new Promise((r) => { try { sameSrv.close(r) } catch { r() } })
})

const json = async (r) => ({ status: r.status, cache: r.headers.get('cache-control'), body: await r.json() })

for (const [label, root] of [['standalone', base], ['same-origin', sameBase]]) {
  test(`${label}: POST 只读 → 405 METHOD_NOT_ALLOWED（不再假 200）`, async () => {
    const r = await fetch(`${root}/api/status`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    const out = await json(r)
    expect(out.status).toBe(405)
    expect(out.body.code).toBe('METHOD_NOT_ALLOWED')
    expect(out.body.retryable).toBe(false)
    expect(out.cache).toBe('no-store')
  })

  test(`${label}: GET 未知 API → 404 UNKNOWN_API 且错误不缓存`, async () => {
    const out = await json(await fetch(`${root}/api/__audit04_unknown__`))
    expect(out.status).toBe(404)
    expect(out.body.code).toBe('UNKNOWN_API')
    expect(out.cache).toBe('no-store')
  })

  test(`${label}: 非法/非对象 JSON → 400 BAD_REQUEST（统一错误体）`, async () => {
    for (const raw of ['{bad', 'null', '[]', '"str"', '123', '{"a":1}tail']) {
      const out = await json(await fetch(`${root}/api/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw }))
      expect(out.status, raw).toBe(400)
      expect(out.body).toMatchObject({ error: '请求体不是有效 JSON', code: 'BAD_REQUEST', retryable: false })
      expect(typeof out.body.hint).toBe('string')
      expect(out.body.hint.length).toBeGreaterThan(0)
      expect(out.cache).toBe('no-store')
    }
  })

  test(`${label}: 空体允许 → 视为 {} 进入业务域；合法对象透传`, async () => {
    const empty = await fetch(`${root}/api/check`, { method: 'POST' })
    expect(empty.status).not.toBe(400)
    expect(empty.status).not.toBe(500)
    const valid = await fetch(`${root}/api/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ws: 'audit04-invalid-answer' }) })
    const v = await valid.json()
    // 业务域捕获/校验错误仍是业务载荷（不应变成传输层 500）
    expect(valid.status).toBeLessThan(500)
    expect(v && typeof v === 'object').toBe(true)
  })

  test(`${label}: 超 1MB → 413 PAYLOAD_TOO_LARGE（不缓存）`, async () => {
    const big = JSON.stringify({ x: 'a'.repeat(httpMod.KG_MAX_BODY_BYTES + 10) })
    const out = await json(await fetch(`${root}/api/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: big }))
    expect(out.status).toBe(413)
    expect(out.body.error).toMatch(/上限/)
    expect(out.body.code).toBe('PAYLOAD_TOO_LARGE')
    expect(out.cache).toBe('no-store')
  })

  test(`${label}: OPTIONS 保留 204`, async () => {
    const r = await fetch(`${root}/api/status`, { method: 'OPTIONS' })
    expect(r.status).toBe(204)
    await r.text()
  })
}

test('独立端口保留 DNS rebinding Host → 403（no-store）', async () => {
  // undici fetch 禁止覆盖 Host 头 → 用原生 http.request 发送真实恶意 Host
  const got = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: basePort, path: '/api/status', headers: { Host: 'evil.example' } }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw }))
    })
    req.on('error', reject)
    req.end()
  })
  expect(got.status).toBe(403)
  expect(JSON.parse(got.raw).error).toMatch(/拒绝非本机 Host/)
  expect(got.headers['cache-control']).toBe('no-store')
})
