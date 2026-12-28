/**
 * RES-34：真实编译的 pipeFileToResponse（共享 chunk 流/响应生命周期）。
 * 只在临时 loopback server/内存流上验证；没有正式图片、DB 或宿主端口读写。
 */
import { test, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { pipeFileToResponse } from '../../dist/shared/media.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const events = ['close', 'error', 'end', 'data']
const counts = emitter => Object.fromEntries(events.map(ev => [ev, emitter.listenerCount(ev)]))
async function waitFor(predicate, label, limit = 1500) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > limit) throw new Error('RES34 timeout: ' + label)
    await pause(5)
  }
}
async function localServer(handler) {
  const server = createServer(handler)
  server.on('clientError', (_e, socket) => { try { socket.destroy() } catch { /* closed */ } })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return server
}
async function closeServer(server) {
  server.closeAllConnections?.()
  await new Promise(resolve => server.close(resolve))
}
function client(port, onData) {
  const socket = connect(port, '127.0.0.1')
  socket.on('error', () => { /* loopback abort 后客户端侧允许重置 */ })
  socket.on('data', onData || (() => {}))
  return socket
}

test('RES34-01 正常HTTP整段传输：字节与安全头照常，结束后响应/流上不留本函数的错误监听', async () => {
  const payload = Buffer.concat([Buffer.from([0, 1, 2, 7, 250, 255]), Buffer.from('合成图像字节')])
  let observed = null
  const server = await localServer((req, res) => {
    const before = counts(res)
    const st = new PassThrough()
    const out = pipeFileToResponse(() => st, 'image/png', payload.length, res)
    observed = { res, st, before, out }
    st.end(payload)
  })
  try {
    const received = []
    const socket = client(server.address().port, chunk => { received.push(chunk) })
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    socket.write('GET /image HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    await new Promise(resolve => socket.once('close', resolve))
    await waitFor(() => observed.st.writableEnded && observed.res.writableFinished, '完成流并收尾')
    await pause(20)
    const raw = Buffer.concat(received)
    const boundary = raw.indexOf('\r\n\r\n')
    expect(boundary).toBeGreaterThan(0)
    expect(raw.subarray(boundary + 4).equals(payload), '字节传输损坏').toBe(true)
    const headers = raw.subarray(0, boundary).toString('latin1')
    expect(headers).toContain('200 OK')
    expect(headers.toLowerCase()).toContain('content-length: ' + payload.length)
    expect(headers).toContain('image/png')
    expect(observed.st.destroyed).toBe(true)
    expect(counts(observed.res), '正常完成后仍残留响应监听/闭包').toEqual(observed.before)
    expect(counts(observed.st)).toEqual({ close: observed.st.listenerCount('close'), error: 0, end: 0, data: 0 })
    expect(observed.out.stopped).toBe(false)
  } finally { await closeServer(server) }
})

test('RES34-05 小字节直通：真实HTTP读完后源流/响应都无自有监听残留，字节无损', async () => {
  const payload = Buffer.from([0, 255, 128, 10, 13, 0])
  let observed = null
  const server = await localServer((_req, res) => {
    const before = counts(res)
    const st = new PassThrough()
    const out = pipeFileToResponse(() => st, 'image/png', payload.length, res)
    observed = { res, st, before, out }
    st.end(payload) // 此尺寸<内部高水位，HTTP可能需要等到流自然结束后才发完，不依赖单次背压。
  })
  try {
    const chunks = []
    const socket = client(server.address().port, c => { chunks.push(c) })
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    socket.write('GET /tiny HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    await new Promise(resolve => socket.once('close', resolve))
    await waitFor(() => observed.res.writableFinished && observed.st.destroyed, '小流自然读完')
    await pause(20)
    expect(Buffer.concat(chunks).subarray(-payload.length).equals(payload), '小文件数据受损').toBe(true)
    expect(counts(observed.res)).toEqual(observed.before)
    expect(observed.st.listenerCount('error')).toBe(0); expect(observed.st.listenerCount('end')).toBe(0)
    expect(observed.out.stopped).toBe(false)
  } finally { await closeServer(server) }
})

test('RES34-02 客户端中断真实HTTP流：立即pause+destroy源流，清干净响应处理监听且stopped在事后可读为true', async () => {
  let observed = null
  const server = await localServer((_req, res) => {
    const before = counts(res)
    const st = new PassThrough()
    const out = pipeFileToResponse(() => st, 'image/png', 512 * 1024, res)
    observed = { res, st, before, out }
    // 填写源端缓冲；HTTP 的真实 backpressure 与客户端断开决定服务器实际读取/发送多少。
    st.write(Buffer.alloc(192 * 1024, 7))
  })
  try {
    const socket = client(server.address().port)
    socket.once('data', () => { socket.destroy() })
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    socket.write('GET /image HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')
    await waitFor(() => observed && observed.st.destroyed, '响应断连销毁源流')
    await pause(30)
    expect(observed.before.error, '夹具应从不带error监听的响应开始').toBe(0)
    expect(observed.res.listenerCount('error'), '断连后旧响应 error 回调仍持有流').toBe(observed.before.error)
    expect(observed.res.listenerCount('close')).toBe(observed.before.close)
    expect(observed.st.listenerCount('error')).toBe(0); expect(observed.st.listenerCount('end')).toBe(0)
    expect(observed.out.stopped, '返回值仅是abort前的false快照；断连后无法观测实际结束').toBe(true)
  } finally { await closeServer(server) }
})

test('RES34-03 真实HTTP中源流错误：受控断开响应且拆除本函数在源/响应上的监听，不残留error回调', async () => {
  let observed = null
  const server = await localServer((_req, res) => {
    const before = counts(res)
    const st = new PassThrough()
    const out = pipeFileToResponse(() => st, 'image/png', 4096, res)
    observed = { res, st, before, out }
    st.write(Buffer.alloc(64, 3))
    queueMicrotask(() => { st.destroy(new Error('RES34 synthetic source failure')) })
  })
  try {
    const socket = client(server.address().port)
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    socket.write('GET /image HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')
    await waitFor(() => observed && observed.res.destroyed, '源流错误关闭响应')
    await pause(30)
    expect(counts(observed.res), '源错误收尾后响应error监听残留').toEqual(observed.before)
    expect(counts(observed.st)).toEqual({ close: observed.st.listenerCount('close'), error: 0, end: 0, data: 0 })
    expect(observed.out.stopped, '错误提前终止后停止状态仍为false').toBe(true)
  } finally { await closeServer(server) }
})

test('RES34-04 响应仅发error（客户端RST路径）：仍立刻暂停并销毁源流、仅撤自有监听，stopped反映已终止', async () => {
  const req = new PassThrough()
  const res = new PassThrough()
  res.writeHead = () => res
  const externalError = () => {} // 保护测试替身，不让没有内部监听时的手动emit被Node判为未捕获。
  res.on('error', externalError)
  const before = counts(res)
  const src = new PassThrough()
  const sourceBefore = counts(src)
  const out = pipeFileToResponse(() => src, 'image/png', 1024, res)
  expect(out.stopped).toBe(false)
  src.write('still streaming')
  // 响应中途的error：函数应仍然按 cleanup 路径销毁上游并恢复调用方原本的状态。
  res.emit('error', new Error('RES34 synthetic client reset'))
  expect(src.destroyed, '响应error未销毁待读流').toBe(true)
  expect(src.listenerCount('error')).toBe(sourceBefore.error)
  expect(src.listenerCount('end')).toBe(sourceBefore.end)
  expect(res.listenerCount('error'), '响应error回调未撤回，二次错误/同一响应后续流保留旧闭包').toBe(before.error)
  expect(res.listenerCount('close')).toBe(before.close)
  expect(out.stopped, '终止后实时stopped仍不可观测').toBe(true)
})
