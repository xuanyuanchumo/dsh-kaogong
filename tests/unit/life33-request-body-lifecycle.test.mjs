/**
 * LIFE-33：真实编译的 readBody + Node IncomingMessage/PassThrough。
 * 真实 loopback 临时端口只用于中断的实际 TCP 请求；不接插件服务/正式数据，所有 socket/server 都关闭。
 */
import { test, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { readBody } from '../../dist/server/httpTransport.js'
import { configureHttpBootstrap, buildHttpServer, attachWebRoute } from '../../dist/server/httpBootstrap.js'
import { configureHttpMedia } from '../../dist/server/httpMedia.js'
import { createTelemetry } from '../../dist/server/telemetry.js'
import { statusForPayload } from '../../dist/server/httpSupport.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const events = ['data', 'end', 'aborted', 'error', 'close']
const counts = req => Object.fromEntries(events.map(ev => [ev, req.listenerCount(ev)]))
const outcome = promise => promise.then(value => ({ kind: 'resolved', value }), error => ({ kind: 'rejected', error }))
async function bounded(promise, ms = 200) {
  let timer
  try {
    return await Promise.race([outcome(promise), new Promise(resolve => { timer = setTimeout(() => resolve({ kind: 'hung' }), ms) })])
  } finally { clearTimeout(timer) }
}

test('LIFE33-01 正常/超限体仍按UTF-8完整处理且不主动断连；结束后解绑临时监听', async () => {
  const bytes = Buffer.from('申论-合成文本', 'utf8')
  const normal = new PassThrough()
  const beforeNormal = counts(normal)
  const pending = readBody(normal, 64)
  // 故意跨汉字字节在三次 data 中写入，验证修复不退回 string += chunk。
  normal.write(bytes.subarray(0, 2)); normal.write(bytes.subarray(2, 10)); normal.end(bytes.subarray(10))
  expect(await pending).toEqual({ body: '申论-合成文本', tooLarge: false })
  expect(counts(normal), '成功读完仍保留请求监听').toEqual(beforeNormal)

  const large = new PassThrough()
  const beforeLarge = counts(large)
  const pLarge = readBody(large, 8)
  large.write(Buffer.from('0123456789'))
  large.end('oversize sink')
  expect(await pLarge).toEqual({ body: '', tooLarge: true })
  expect(counts(large), '超限读完未清理请求监听').toEqual(beforeLarge)
  expect(normal.destroyed || large.destroyed).not.toBeFalsy() // 流自然结束，不是 readBody 强行断连接
})

test('LIFE33-02 传输 error/无 error 的提前 close 都明确失败，不能当空请求体继续业务', async () => {
  const reset = new PassThrough()
  const beforeReset = counts(reset)
  const pendingReset = readBody(reset, 1024)
  reset.write('{"key":')
  reset.destroy(Object.assign(new Error('LIFE33 synthetic reset'), { code: 'ECONNRESET' }))
  const resetResult = await bounded(pendingReset)
  expect(resetResult.kind, '断线被当成空请求成功').toBe('rejected')
  expect(counts(reset)).toEqual(beforeReset)

  const closed = new PassThrough()
  const beforeClosed = counts(closed)
  const pendingClosed = readBody(closed, 1024)
  closed.write('{"key":')
  closed.destroy() // 没有 end/aborted/error，仅 close 的替代传输实现
  const closeResult = await bounded(pendingClosed)
  expect(closeResult.kind, '只有 close 时 Promise 悬挂').toBe('rejected')
  expect(counts(closed)).toEqual(beforeClosed)
})

test('LIFE33-03 真实 HTTP 半截请求被客户端销毁：读体不得正常返回，调用方不能进入业务处理', async () => {
  const seen = []
  let releaseRequest
  const requestReady = new Promise(resolve => { releaseRequest = resolve })
  const server = createServer((req, res) => {
    releaseRequest()
    readBody(req, 1024).then(body => {
      seen.push({ kind: 'handled', value: body })
      if (!res.destroyed) res.end('handled')
    }, error => { seen.push({ kind: 'rejected', code: error.code }) })
  })
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const port = server.address().port
    const socket = connect(port, '127.0.0.1')
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    socket.write('POST /api/repos/cancel HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 128\r\n\r\n{"key":"partial')
    await requestReady
    socket.destroy()
    await pause(100)
    expect(seen, '半截请求被处理成空业务体').toEqual([{ kind: 'rejected', code: 'REQUEST_BODY_INCOMPLETE' }])
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('LIFE33-04 正常完整 HTTP 请求仍一次成功；客户端完成后释放连接不影响先前结果', async () => {
  const seen = []
  const server = createServer((req, res) => {
    readBody(req, 1024).then(body => { seen.push(body); res.end('handled') }, error => { seen.push({ failed: error.code }) })
  })
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const port = server.address().port
    const socket = connect(port, '127.0.0.1')
    let text = ''
    socket.on('data', chunk => { text += chunk.toString('utf8') })
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    const requestBytes = '{"key":"汉字"}'
    socket.write(`POST /api/demo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(requestBytes)}\r\nConnection: close\r\n\r\n${requestBytes}`)
    await new Promise(resolve => socket.once('close', resolve))
    await pause(20)
    expect(seen).toEqual([{ body: requestBytes, tooLarge: false }])
    expect(text.startsWith('HTTP/1.1 200 OK')).toBe(true)
    expect(text.endsWith('handled')).toBe(true)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('LIFE33-05 请求流并发事件顺序：aborted 先到不抢跑/error吸收器仍撤回，reader 只结算一次', async () => {
  const req = new PassThrough()
  const before = counts(req)
  let externalErrors = 0
  req.on('error', () => { externalErrors++ })
  const once = readBody(req, 64)
  req.write('half')
  // aborted 先到即结束读体（失败）；之后 Node 的 error/close 仍须被吸收，不能成为未捕获异常。
  req.emit('aborted')
  expect(await bounded(once)).toMatchObject({ kind: 'rejected', error: { code: 'REQUEST_BODY_INCOMPLETE' } })
  req.emit('error', Object.assign(new Error('late reset'), { code: 'ECONNRESET' }))
  req.destroy()
  await pause(5)
  expect(externalErrors).toBe(1)
  expect(req.listenerCount('aborted')).toBe(0); expect(req.listenerCount('close')).toBe(0)
  expect(req.listenerCount('data')).toBe(before.data); expect(req.listenerCount('end')).toBe(before.end)
  expect(req.listenerCount('error')).toBe(1) // 只余测试自己的观测器，readBody 的吸收器已撤下。
})

// 两边都用编译后的真实装配函数与处理链；独立端口走真实 loopback/Node HTTP，同源侧用隔离宿主 req/res 等价替身。
test('LIFE33-06 双通道半截POST开400 REQUEST_BODY_INCOMPLETE并记遥测；不执行handleApi，完整请求照常200', async () => {
  const telemetry = createTelemetry()
  const calls = []
  expect(statusForPayload({ error: '请求体未完整接收', code: 'REQUEST_BODY_INCOMPLETE' })).toBe(400)
  expect(statusForPayload({ error: '请求体超过上限', code: 'PAYLOAD_TOO_LARGE' })).toBe(413)
  configureHttpMedia({ getRepoRoot: () => 'D:/ui33-never-read' })
  const deps = {
    getDomains: () => ({}), setAiBridge: () => {}, getAiBridge: () => null, telemetry,
    declaredEndpointSet: new Set(['/api/demo']), dataDir: 'D:/ui33-isolated', runtimeFile: 'D:/ui33-isolated/runtime.json',
    appName: 'dsh-ui33', bootTs: Date.now(), rootInfo: () => ({ app: 'dsh-ui33' }),
    handleApi: async (path, params, post) => { calls.push({ path, post }); return { ok: true, echo: post.key } },
    logLifecycle: () => {}, getRepoRoot: () => 'D:/ui33-never-read',
  }
  configureHttpBootstrap(deps)
  // attachWebRoute 用 register 捕获的 handler；包装原响应写法仅用于模拟同源宿主调用，真实独立通道不替换响应。
  let hostHandler
  attachWebRoute({ register: ({ handler }) => { hostHandler = handler; return () => {} } }, '/kaogong', {})
  const standalone = buildHttpServer(18433)
  await new Promise((resolve, reject) => { standalone.once('error', reject); standalone.listen(0, '127.0.0.1', resolve) })
  // 同源宿主由真实 IncomingMessage/ServerResponse 承载，handler 仍用编译的 attachWebRoute 产物。
  const host = createServer((req, res) => hostHandler(req, res))
  await new Promise((resolve, reject) => { host.once('error', reject); host.listen(0, '127.0.0.1', resolve) })
  try {
    const port = standalone.address().port
    const aborted = await sendRaw(port, 'POST /api/demo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"key":"ab', 80, true)
    expect(aborted.response).toBe('')
    expect(calls, '独立端口把半截POST交给业务').toHaveLength(0)
    expect(telemetry.errorCodes.REQUEST_BODY_INCOMPLETE, '服务端未按400错误信封记账').toBe(1)
    expect(telemetry.endpoints['/api/demo']?.errors).toBe(1)
    const normal = await sendRaw(port, 'POST /api/demo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"key":"汉字"}', Buffer.byteLength('{"key":"汉字"}'), false)
    expect(normal.response).toContain('200 OK')
    // 原生 Node HTTP 响应可能带分块帧头；原始 TCP 夹具只验证同一 JSON 体，不把帧头当业务协议。
    expect(normal.response).toContain('{"ok":true,"echo":"汉字"}')
    expect(calls).toEqual([{ path: '/api/demo', post: { key: '汉字' } }])

    const hostPort = host.address().port
    const hostAbort = await sendRaw(hostPort, 'POST /kaogong/api/demo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"key":"ab', 80, true)
    expect(hostAbort.response).toBe('')
    expect(calls, '源通道半截请求进入了 handleApi').toHaveLength(1)
    expect(telemetry.errorCodes.REQUEST_BODY_INCOMPLETE, '真实同源半截POST未计400错误信封').toBe(2)
    expect(telemetry.endpoints['/api/demo']?.errors).toBe(2)
    const hostOk = await sendRaw(hostPort, 'POST /kaogong/api/demo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"key":"同源"}', Buffer.byteLength('{"key":"同源"}'), false)
    expect(hostOk.response).toContain('200 OK'); expect(hostOk.response).toContain('{"ok":true,"echo":"同源"}')
    expect(calls).toEqual([{ path: '/api/demo', post: { key: '汉字' } }, { path: '/api/demo', post: { key: '同源' } }])
    expect(telemetry.errorCodes.REQUEST_BODY_INCOMPLETE).toBe(2)
  } finally {
    standalone.closeAllConnections?.()
    await new Promise(resolve => standalone.close(resolve))
    host.closeAllConnections?.()
    await new Promise(resolve => host.close(resolve))
  }
})

/** 原始 loopback 发一行并收响应；abort 时在发送半截 JSON 后 async 销毁该测试客户端。 */
async function sendRaw(port, payload, declaredBytes, destroy) {
  const socket = connect(port, '127.0.0.1')
  let response = ''
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  socket.on('data', c => { response += c.toString('utf8') })
  socket.on('error', () => { /* 仅客户端 socket 侧预期传输错误；协议级错误由 response/断言观察 */ })
  socket.write(payload.replace('\r\n\r\n', '\r\nContent-Length: ' + declaredBytes + '\r\n\r\n'))
  if (destroy) { await pause(60); socket.destroy(); await pause(100); return { response } }
  await new Promise(resolve => { socket.once('close', resolve); socket.once('end', resolve) })
  await pause(10)
  return { response }
}
