/**
 * tests/unit/http-cache-safety.test.mjs —— AUDIT-04：缓存安全（默认 no-store / 白名单 / Vary 合并）
 *
 * ── 为什么需要这个文件 ──
 * 旧策略默认给所有 GET `private, max-age=30`，只对少数实时端点做黑名单排除。
 * 用户态（progress/wrong/stats/essay/history/paper/exam/history/workspace/review）
 * 与可变状态（pool/*、repos）没有全部被排除：一次写后 30s 内的 GET 可能读到浏览器
 * 私有缓存里的旧值，用户会以为写入丢失或进度回落。修法是把默认值反转为 no-store，
 * 只对明确的纯内容只读端点白名单放行；同时修复压缩分支覆盖 `Vary: Origin` 的问题。
 *
 * ── 本文件锁什么 ──
 *   A. 策略纯函数：默认 no-store、白名单精确、HEAD/POST/写方法均 no-store
 *   B. Vary 合并纯函数：保留已有 Origin、大小写不敏感去重、数组/通配符
 *   C. 真实 node:http 行为：写后 GET 回源且 no-store；白名单 GET 保留私有缓存策略；
 *      gzip 与明文大 JSON 都保留既有 `Vary: Origin` 并追加 `Accept-Encoding`（单值不重复）
 *
 * 运行：npx vitest run tests/unit/http-cache-safety.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { createServer, request as httpRequest } from 'node:http'
import { gunzipSync } from 'node:zlib'
import {
  cacheControlFor, sendBody, mergeVaryHeader,
  KG_CACHEABLE_CONTENT_PATHS, KG_PRIVATE_CACHE_CONTROL,
  KG_NO_STORE_CACHE_CONTROL, KG_GZIP_MIN_BYTES,
} from '../../dist/server/httpTransport.js'

/* ══ A. 策略纯函数 ══ */

const CACHEABLE = ['/api/papers', '/api/paper', '/api/plan', '/api/essay/list']

test('CACHE-SAFE-01 白名单仅四条纯内容只读端点，GET 返回 private,max-age=30', () => {
  expect([...KG_CACHEABLE_CONTENT_PATHS].sort()).toEqual([...CACHEABLE].sort())
  expect(KG_PRIVATE_CACHE_CONTROL).toBe('private, max-age=30')
  expect(KG_NO_STORE_CACHE_CONTROL).toBe('no-store')
  for (const p of CACHEABLE) {
    expect(cacheControlFor(p, 'GET'), p + ' GET 应可私有缓存 30s').toBe('private, max-age=30')
    // 带查询串的同一路径仍属白名单（试卷筛选/单卷 id 参数）
    expect(cacheControlFor(p + '?subject=行测&ws=alice', 'GET'), p + '?query 应同策略').toBe('private, max-age=30')
    expect(cacheControlFor(p, 'get'), p + ' 方法大小写归一').toBe('private, max-age=30')
  }
})

test('CACHE-SAFE-02 默认 no-store：用户态 GET 全部不可缓存（含写后敏感查询）', () => {
  const noStorePaths = [
    '/api/progress', '/api/wrong', '/api/stats', '/api/pool/status',
    '/api/pool/health', '/api/pool/questions', '/api/pool/rebuild/status',
    '/api/repos', '/api/repos/jobs', '/api/repos/job', '/api/repos/batch',
    '/api/repos/browse', '/api/essay/history', '/api/paper/exam/history',
    '/api/paper/exam/start', '/api/workspaces', '/api/review', '/api/data-domains',
    '/api/status', '/api/capabilities', '/api/topics', '/api/methods',
    '/api/tuxing/cats', '/api/tuxing/list', '/api/plan/schedule',
    '/api/lifecycle', '/api/telemetry', '/api/cache', '/', '/index.html',
    '/api/unknown', '/api/paper/exam', '/api/pool', '/api/repos2',
  ]
  for (const p of noStorePaths) {
    expect(cacheControlFor(p, 'GET'), p + ' GET 必须 no-store（不在白名单=默认拒绝）').toBe('no-store')
  }
  // 缺省/异常路径不得意外进入缓存
  for (const p of ['', '/API/PAPERS', '/api/papers/', '/api/papers/extra', '/api/plan/../progress']) {
    expect(cacheControlFor(p, 'GET'), JSON.stringify(p) + ' 不做模糊匹配，必须 no-store').toBe('no-store')
  }
})

test('CACHE-SAFE-03 非 GET 一律 no-store：HEAD 及写方法打在白名单路径也不缓存', () => {
  for (const p of [...CACHEABLE, '/api/progress', '/api/wrong', '/api/pool/status', '/api/repos', '/api/status']) {
    expect(cacheControlFor(p, 'HEAD'), p + ' HEAD 保守 no-store').toBe('no-store')
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'post', 'TRACE']) {
      expect(cacheControlFor(p, m), p + ' ' + m + ' 必须 no-store').toBe('no-store')
    }
  }
})

/* ══ B. Vary 合并纯函数 ══ */

test('CACHE-SAFE-04 mergeVaryHeader 保留 Origin + Accept-Encoding 且大小写不敏感去重', () => {
  expect(mergeVaryHeader(undefined)).toBe('Accept-Encoding')
  expect(mergeVaryHeader('Origin')).toBe('Origin, Accept-Encoding')
  expect(mergeVaryHeader('Origin', 'Accept-Encoding')).toBe('Origin, Accept-Encoding')
  expect(mergeVaryHeader('origin, Cookie, ACCEPT-ENCODING')).toBe('origin, Cookie, ACCEPT-ENCODING')
  expect(mergeVaryHeader(['Origin', 'Cookie']), '数组形态也合并').toBe('Origin, Cookie, Accept-Encoding')
  expect(mergeVaryHeader('Origin, Origin,  Cookie ')).toBe('Origin, Cookie, Accept-Encoding')
  expect(mergeVaryHeader('Accept-Encoding, Origin', 'Accept-Encoding')).toBe('Accept-Encoding, Origin')
  expect(mergeVaryHeader('*'), 'Vary: * 覆盖全部维度，不再叠加').toBe('*')
  expect(mergeVaryHeader('Origin, *'), '通配符存在时保持 *').toBe('*')
})

/* ══ C. 真实 node:http 行为（不走浏览器缓存，仅核验实际发出的响应头与载荷）══ */

const JSON_TYPE = 'application/json; charset=utf-8'
/** 近似真实 /api/papers 的大载荷（>1KB，可触发 gzip 协商） */
const BIG_PAYLOAD = JSON.stringify({
  papers: Array.from({ length: 120 }, (_, i) => ({ id: '卷/' + i, subject: '行测', title: '测试卷' + i })),
})
const BIG_BYTES = Buffer.byteLength(BIG_PAYLOAD)
const SMALL_PAYLOAD = JSON.stringify({ ok: true })

/** 原始 HTTP 请求：返回状态、rawHeaders 与原始 Buffer（不自动解压，便于核验 gzip 真伪） */
function rawRequest(port, { method = 'GET', path = '/', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode, rawHeaders: res.rawHeaders, headers: res.headers, body: Buffer.concat(chunks),
      }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/** rawHeaders 中某头出现的所有值（Node headers 对象会把多个头折叠，rawHeaders 不会） */
function rawValues(rawHeaders, name) {
  const out = []
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (String(rawHeaders[i]).toLowerCase() === name.toLowerCase()) out.push(rawHeaders[i + 1])
  }
  return out
}

function varyTokens(response) {
  const vals = rawValues(response.rawHeaders, 'Vary')
  return vals.flatMap(v => String(v).split(',')).map(s => s.trim()).filter(Boolean)
}

let server
let port
let state = 0

beforeAll(async () => {
  server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    // 与两条真实通道入口同序：先按共享策略设置 Cache-Control，再模拟独立端口回环 CORS 的 Vary: Origin
    res.setHeader('Cache-Control', cacheControlFor(pathname, req.method))
    if (req.headers.origin) res.setHeader('Vary', 'Origin')
    const reply = (payload) => sendBody(res, 200, JSON_TYPE, payload, req)
    if (pathname === '/api/progress' && req.method === 'POST') {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        state += 1
        reply(JSON.stringify({ ok: true, answered: state }))
      })
      return
    }
    if (pathname === '/api/progress') { reply(JSON.stringify({ answered: state })); return }
    if (pathname === '/api/wrong') { reply(JSON.stringify({ wrong: state, items: [] })); return }
    if (pathname === '/api/pool/status') { reply(JSON.stringify({ available: true, state })); return }
    if (pathname === '/api/repos') { reply(JSON.stringify({ repos: {}, state })); return }
    if (pathname === '/api/papers' || pathname === '/api/paper') { reply(BIG_PAYLOAD); return }
    if (pathname === '/api/plan' || pathname === '/api/essay/list') { reply(SMALL_PAYLOAD); return }
    reply(JSON.stringify({ path: pathname, state }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

test('CACHE-SAFE-05 真实 HTTP：写后 GET 必回源，prog/wrong/pool/status/repos 的 GET 与 POST 均 no-store', async () => {
  const initial = await rawRequest(port, { path: '/api/progress' })
  expect(initial.status).toBe(200)
  expect(initial.headers['cache-control'], '初始 GET progress').toBe('no-store')
  const before = JSON.parse(initial.body.toString('utf8')).answered
  expect(before).toBe(state)

  const writeBody = JSON.stringify({ delta: 1 })
  const write = await rawRequest(port, {
    method: 'POST', path: '/api/progress', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(writeBody) },
    body: writeBody,
  })
  expect(write.status).toBe(200)
  expect(write.headers['cache-control'], 'POST 写响应不得缓存').toBe('no-store')

  const after = await rawRequest(port, { path: '/api/progress' })
  expect(JSON.parse(after.body.toString('utf8')).answered, '写后 GET 必须看到新值，不是旧缓存').toBe(before + 1)
  expect(after.headers['cache-control']).toBe('no-store')
  expect(state).toBe(before + 1)

  // 同族用户态/可变状态：GET 与写方法头均为 no-store
  for (const [method, path, payload] of [
    ['GET', '/api/wrong'], ['GET', '/api/pool/status'], ['GET', '/api/repos'],
    ['POST', '/api/wrong'], ['POST', '/api/wrong/remove'], ['POST', '/api/pool/rebuild'],
    ['POST', '/api/repos/install'], ['POST', '/api/repos/remove'], ['POST', '/api/repos/config'],
    ['POST', '/api/essay/grade'], ['POST', '/api/paper/exam/submit'], ['GET', '/api/essay/history'],
    ['GET', '/api/paper/exam/history'], ['GET', '/api/stats'], ['GET', '/api/status'],
  ]) {
    const body = method === 'POST' ? '{}' : ''
    const r = await rawRequest(port, { method, path, body, headers: body ? { 'content-length': Buffer.byteLength(body) } : {} })
    expect(r.headers['cache-control'], method + ' ' + path + ' 不得被缓存').toBe('no-store')
  }
})

test('CACHE-SAFE-06 真实 HTTP：白名单 GET 保留 private,max-age=30（gzip 与明文均不丢 Cache-Control）', async () => {
  // /api/papers 大 JSON + gzip：压缩分支通过 writeHead(headers) 写出，不得覆盖入口 Cache-Control
  const gz = await rawRequest(port, {
    path: '/api/papers?subject=' + encodeURIComponent('行测'), headers: { 'accept-encoding': 'gzip', origin: 'http://127.0.0.1:' + port },
  })
  expect(gz.status).toBe(200)
  expect(gz.headers['content-encoding']).toBe('gzip')
  expect(gz.headers['cache-control'], '压缩分支也必须保留私有缓存策略').toBe('private, max-age=30')
  expect(Number(gz.headers['content-length']), '压缩响应 Content-Length = 实际 gzip 字节数').toBe(gz.body.length)
  expect(gunzipSync(gz.body).toString('utf8')).toBe(BIG_PAYLOAD)

  // 同一大 JSON、客户端不接受 gzip → 明文分支同样保留 Cache-Control
  const plain = await rawRequest(port, { path: '/api/papers', headers: { 'accept-encoding': 'identity' } })
  expect(plain.headers['content-encoding']).toBeUndefined()
  expect(plain.headers['cache-control'], '明文分支也必须保留私有缓存策略').toBe('private, max-age=30')
  expect(plain.body.toString('utf8')).toBe(BIG_PAYLOAD)
  // Node 对未知长度的明文响应可自动加 Content-Length；若已给长度则必须等于真实字节数
  if (plain.headers['content-length'] !== undefined) expect(Number(plain.headers['content-length'])).toBe(BIG_BYTES)

  // 白名单小 JSON（明文、低于 gzip 阈值）：压缩分支之外的正常出口同样保留策略
  for (const p of ['/api/plan?day=1', '/api/essay/list?type=' + encodeURIComponent('概括') + '&limit=5', '/api/paper?id=' + encodeURIComponent('国考/2025/行测')]) {
    const r = await rawRequest(port, { path: p })
    expect(r.status).toBe(200)
    expect(r.headers['cache-control'], p + ' 白名单 GET').toBe('private, max-age=30')
  }
})

test('CACHE-SAFE-07 真实 HTTP：gzip 与大 JSON 明文都保留既有 Vary Origin 并合并 Accept-Encoding，不重复', async () => {
  const origin = 'http://127.0.0.1:' + port
  // 模拟独立端口入口 originOk 分支：res.setHeader('Vary', 'Origin')，随后 sendBody 压缩
  const gz = await rawRequest(port, { path: '/api/papers', headers: { 'accept-encoding': 'gzip', origin } })
  expect(gz.headers['content-encoding']).toBe('gzip')
  expect(rawValues(gz.rawHeaders, 'Vary'), '压缩分支只能有一个合并后的 Vary 头，不能覆盖 Origin').toEqual(['Origin, Accept-Encoding'])
  expect(varyTokens(gz)).toEqual(['Origin', 'Accept-Encoding'])

  // 大 JSON 明文（> 阈值，只协商未命中）：同样声明两个维度，避免缓存把明文表示错配给 gzip 客户端
  const plain = await rawRequest(port, { path: '/api/papers', headers: { 'accept-encoding': 'identity', origin } })
  expect(plain.headers['content-encoding']).toBeUndefined()
  expect(rawValues(plain.rawHeaders, 'Vary'), '大 JSON 明文也必须保留 Origin 并追加 Accept-Encoding').toEqual(['Origin, Accept-Encoding'])
  expect(varyTokens(plain)).toEqual(['Origin', 'Accept-Encoding'])

  // 小 JSON 明文：不压缩，既有 Vary Origin 原样保留，不擅自添加 Accept-Encoding
  const small = await rawRequest(port, { path: '/api/plan', headers: { origin } })
  expect(rawValues(small.rawHeaders, 'Vary')).toEqual(['Origin'])
  expect(small.headers['cache-control']).toBe('private, max-age=30')

  // 无 Origin（同源请求未带 Origin 头）：压缩仍带 Accept-Encoding
  const noOrigin = await rawRequest(port, { path: '/api/paper?id=x', headers: { 'accept-encoding': 'gzip' } })
  expect(rawValues(noOrigin.rawHeaders, 'Vary')).toEqual(['Accept-Encoding'])

  // no-store 端点：压缩与否都不改变缓存头
  const userState = await rawRequest(port, { path: '/api/progress', headers: { 'accept-encoding': 'gzip', origin } })
  expect(userState.headers['cache-control']).toBe('no-store')
  expect(rawValues(userState.rawHeaders, 'Vary')).toEqual(['Origin'])
})

test('CACHE-SAFE-08 sendBody 真实写头：已有 Vary Origin、大小写重复/数组也不产生重复值', async () => {
  // 额外起一个直接包裹 res 的小服务，验证 getHeader 真实读取 + writeHead 覆盖语义
  const probe = createServer((req, res) => {
    const mode = new URL(req.url, 'http://127.0.0.1').searchParams.get('mode')
    res.setHeader('Cache-Control', cacheControlFor('/api/paper', req.method))
    if (mode === 'array') res.setHeader('Vary', ['Origin', 'Accept-Encoding'])
    else if (mode === 'case') res.setHeader('Vary', 'origin, ACCEPT-ENCODING, Cookie')
    else if (mode === 'star') res.setHeader('Vary', '*')
    sendBody(res, 200, JSON_TYPE, BIG_PAYLOAD, req)
  })
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  try {
    const p = probe.address().port
    const arr = await rawRequest(p, { path: '/?mode=array', headers: { 'accept-encoding': 'gzip' } })
    expect(rawValues(arr.rawHeaders, 'Vary'), '已有数组 Vary 不重复追加').toEqual(['Origin, Accept-Encoding'])
    expect(arr.headers['cache-control']).toBe('private, max-age=30')
    const cased = await rawRequest(p, { path: '/?mode=case', headers: { 'accept-encoding': 'gzip' } })
    expect(rawValues(cased.rawHeaders, 'Vary'), '大小写不敏感去重，保留首次出现原样').toEqual(['origin, ACCEPT-ENCODING, Cookie'])
    expect(varyTokens(cased).map(t => t.toLowerCase()).filter(t => t === 'accept-encoding').length).toBe(1)
    const star = await rawRequest(p, { path: '/?mode=star', headers: { 'accept-encoding': 'gzip' } })
    expect(rawValues(star.rawHeaders, 'Vary')).toEqual(['*'])
    // HEAD 非白名单 GET 语义：请求方法 HEAD 时入口策略已 no-store，真实响应也不得缓存
    const head = await rawRequest(p, { method: 'HEAD', path: '/?mode=empty' })
    expect(head.headers['cache-control']).toBe('no-store')
  } finally {
    await new Promise((resolve) => probe.close(resolve))
  }
})
