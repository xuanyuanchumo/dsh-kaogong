/**
 * AUDIT-04 行为回归：probePort 必须证明同一数据根（dbPath 缺失/为空/不同根均不 adopt），
 * startServer 的 options.signal 在 probe/listen 后受控收敛，不写 runtime、不预热；新代可再次启动。
 */
import { test, expect, vi, afterEach } from 'vitest'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { configureHttpBootstrap, probePort, startServer } from '../../dist/server/httpBootstrap.js'
import { CAPABILITIES } from '../../dist/shared/manifest.js'

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})
const closedPort = async (p) => {
  try { await fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(300) }); return false } catch { return true }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-adopt-'))
const other = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-audit04-other-'))
const runtimeFile = path.join(dir, 'runtime.json')
let logEvents = []
let prewarmCalls = 0
let probeFetchImpl = null
const deps = {
  getDomains: () => ({}), setAiBridge: () => {}, getAiBridge: () => null,
  telemetry: null, declaredEndpointSet: new Set(),
  dataDir: dir, runtimeFile, appName: 'dsh-kaogong', bootTs: Date.now(),
  rootInfo: () => ({ app: 'dsh-kaogong' }),
  handleApi: async () => ({ ok: true }),
  logLifecycle: (e, d) => { logEvents.push([e, d]) },
  getRepoRoot: () => { prewarmCalls++; return dir },
  probeFetch: (...args) => probeFetchImpl(...args),
  probeStatus: undefined,
}
configureHttpBootstrap(deps)

const goodStatus = () => ({
  app: 'dsh-kaogong', version: CAPABILITIES.plugin.version,
  dbPath: path.join(dir, '.kaogong.db'), pid: 1234,
})

afterEach(() => { vi.restoreAllMocks(); probeFetchImpl = null; logEvents = []; prewarmCalls = 0 })

test('PROBE-01 同 app + 同版本 + dbPath 指向本数据根统一库 → adopt', async () => {
  probeFetchImpl = async (url) => ({ json: async () => ({ ...goodStatus(), seen: String(url) }) })
  const j = await probePort(18761)
  expect(j).toBeTruthy()
  expect(j.pid).toBe(1234)
})

test('PROBE-02 dbPath 缺失/null/空串/非字符串 → 一律不 adopt（不得以 repoRoot 兜底）', async () => {
  for (const bad of [undefined, null, '', 0, {}, []]) {
    probeFetchImpl = async () => ({ json: async () => ({ ...goodStatus(), dbPath: bad, repoRoot: dir }) })
    expect(await probePort(18762), String(bad)).toBeNull()
  }
  // 连 dbPath 字段都没有
  const { dbPath: _omit, ...withoutPath } = goodStatus()
  probeFetchImpl = async () => ({ json: async () => ({ ...withoutPath, repoRoot: dir }) })
  expect(await probePort(18762)).toBeNull()
})

test('PROBE-03 不同数据根 / 同目录不同文件名 / 穿越路径 → 不 adopt', async () => {
  const bads = [
    path.join(other, '.kaogong.db'),
    path.join(dir, 'other.db'),
    path.join(dir, '..', path.basename(other), '.kaogong.db'),
    path.join(dir, 'sub', '.kaogong.db'),
  ]
  for (const bad of bads) {
    probeFetchImpl = async () => ({ json: async () => ({ ...goodStatus(), dbPath: bad, repoRoot: dir }) })
    expect(await probePort(18763), bad).toBeNull()
  }
  probeFetchImpl = async () => ({ json: async () => ({ ...goodStatus(), dbPath: path.join(other, '.kaogong.db'), repoRoot: other }) })
  expect(await probePort(18763)).toBeNull()
})

test('PROBE-04 app 不同 / version 不同 / fetch 抛错 → 不 adopt', async () => {
  probeFetchImpl = async () => ({ json: async () => ({ ...goodStatus(), app: 'other-app' }) })
  expect(await probePort(18764)).toBeNull()
  probeFetchImpl = async () => ({ json: async () => ({ ...goodStatus(), version: '0.0.1-other' }) })
  expect(await probePort(18764)).toBeNull()
  probeFetchImpl = async () => { throw new Error('ECONNREFUSED') }
  expect(await probePort(18764)).toBeNull()
})

test('SIGNAL-01 已 aborted 的 signal：startServer 立即受控返回，不 probe/绑定/写 runtime/预热', async () => {
  const ctrl = new AbortController(); ctrl.abort()
  probeFetchImpl = () => { throw new Error('不应 probe') }
  const port = await freePort()
  const r = await startServer(port, { signal: ctrl.signal, publishRuntime: true, prewarm: true })
  expect(r).toMatchObject({ server: null, adopted: false, cancelled: true })
  expect(fs.existsSync(runtimeFile)).toBe(false)
  expect(logEvents.length).toBe(0)
  expect(prewarmCalls).toBe(0)
  expect(await closedPort(port)).toBe(true)
})

test('SIGNAL-02 probe 在途时 abort：结束后受控返回，不进入绑定', async () => {
  const ctrl = new AbortController()
  let release
  probeFetchImpl = () => new Promise((resolve) => { release = () => resolve({ json: async () => ({ app: 'someone-else' }) }) })
  const port = await freePort()
  const pending = startServer(port, { signal: ctrl.signal, publishRuntime: true })
  await new Promise((r) => setTimeout(r, 10))
  ctrl.abort(new Error('宿主卸载'))
  release()
  const r = await pending
  expect(r).toMatchObject({ server: null, adopted: false, cancelled: true })
  expect(fs.existsSync(runtimeFile)).toBe(false)
  expect(logEvents.length).toBe(0)
  expect(await closedPort(port)).toBe(true)
})

test('SIGNAL-03 abort 落在 listen 阶段：刚 bind 的 server 立刻关闭，不写 runtime/不预热', async () => {
  const ctrl = new AbortController()
  probeFetchImpl = async () => ({ json: async () => ({ app: 'someone-else' }) })
  const port = await freePort()
  // 在真实 net.Server.listen 刚被调用（bind 已发起）后同步 abort：确定性命中 listen 后/解析前的竞态窗口
  const origListen = net.Server.prototype.listen
  vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (...args) {
    const ret = origListen.apply(this, args)
    ctrl.abort(new Error('卸载竞态'))
    return ret
  })
  const r = await startServer(port, { signal: ctrl.signal, publishRuntime: true })
  expect(r).toMatchObject({ server: null, adopted: false, cancelled: true })
  expect(fs.existsSync(runtimeFile)).toBe(false)
  expect(logEvents.length).toBe(0)
  expect(prewarmCalls).toBe(0)
  await new Promise((r) => setTimeout(r, 30))
  expect(await closedPort(port)).toBe(true)
})

test('SIGNAL-04 取消/卸载后新代仍可再次启动（HMR 恢复），并能正常服务后再关闭', async () => {
  probeFetchImpl = async () => ({ json: async () => ({ app: 'someone-else' }) })
  const port = await freePort()
  const first = await startServer(port, { publishRuntime: false, prewarm: false })
  expect(first.adopted).toBe(false)
  expect(first.server).toBeTruthy()
  await new Promise((r) => first.server.close(r))
  const ctrl = new AbortController()
  const second = await startServer(port, { signal: ctrl.signal, publishRuntime: false, prewarm: false })
  expect(second.adopted).toBe(false)
  expect(second.cancelled).toBeUndefined()
  ctrl.abort()
  await new Promise((r) => setTimeout(r, 30))
  expect(await closedPort(port)).toBe(true)
})
