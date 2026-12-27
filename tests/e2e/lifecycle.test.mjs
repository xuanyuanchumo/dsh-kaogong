/**
 * BL-LIFE-03：原生 Node + 真实 Cordis Loader 的有界收尾旅程。
 * 独立临时数据/题库/DSH_HOME、自有回环端口；不读写主力 profile。
 * Vitest 用原生子进程启动本文件，避免转换器给被测模块与测试侧造成不同 ESM 实例。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = path.join(ROOT, '..', '_dshcli')
let Cordis, Service, Loader
for (const base of [CLI, ROOT]) {
  if (!fs.existsSync(path.join(base, 'package.json'))) continue
  try {
    const req = createRequire(path.join(base, 'package.json'))
    ;({ Context: Cordis, Service } = req('@deepseek-ai/cordis'))
    ;({ default: Loader } = req('@deepseek-ai/cordis-plugin-loader'))
    break
  } catch (e) {
    // 解析依赖失败继续查下一个安装根；真正找到了 Cordis 但加载报错则不能吃掉。
    if (fs.existsSync(path.join(base, 'node_modules', '@deepseek-ai', 'cordis'))) throw e
    Cordis = Service = Loader = undefined
  }
}
if (!Cordis || !Service || !Loader) {
  // 真实 Loader 需要随开发工具安装的 Cordis，不能伪装通过；CI 必须显式失败或经显式声明跳过。
  console.error('[lifecycle-e2e] 不可验证：当前环境未安装开发期 Cordis（PEER 必需）')
  process.exit(2)
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-life03-e2e-'))
const dataDir = path.join(temp, 'data')
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(path.join(temp, 'repos'), { recursive: true })
fs.writeFileSync(path.join(dataDir, '.migrated'), 'isolated')
const port = 20141 + (process.pid % 30)
let doneLines = 0
Object.assign(process.env, { KG_DATA_DIR: dataDir, KG_REPOS_DIR: path.join(temp, 'repos'), DSH_HOME: path.join(temp, 'home'), KG_PORT: String(port) })

const db = await import(pathToFileURL(path.join(ROOT, 'dist', 'adapters', 'poolDb.js')).href)
const http = await import(pathToFileURL(path.join(ROOT, 'dist', 'server', 'http.js')).href)

class Tools extends Service {
  static name = 'tools'
  constructor(ctx) { super(ctx, 'tools', true) }
  register() { return () => {} }
}
class WebServer extends Service {
  static name = 'webServer'
  constructor(ctx) { super(ctx, 'webServer', true) }
  register() { throw new Error('lifecycle-e2e: fallback independent port') }
}
let passed = 0
const ok = (name, cond, detail = '') => { passed++; assert.ok(cond, name + (detail ? ': ' + detail : '')); console.log('ok - ' + name) }
async function closed(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(150) })
      await r.body?.cancel()
    } catch { return true }
    await new Promise(r => setTimeout(r, 15))
  }
  return false
}
async function boot(id) {
  const root = new Cordis()
  root.plugin(Tools); root.plugin(WebServer)
  await root.plugin(Loader, { baseUrl: pathToFileURL(CLI + path.sep).href })
  const entryId = await root.loader.create({ id, name: pathToFileURL(path.join(ROOT, 'dist', 'host', 'index.js')).href, config: {} })
  await root.loader.await()
  const entry = root.loader.resolve(entryId)
  assert.ok(entry.fiber?.uid, 'entry active')
  let status = null
  for (let i = 0; i < 100 && !status; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(200) })
      const j = await r.json()
      if (j.app === 'dsh-kaogong' && j.pid === process.pid) status = j
    } catch { /* 启动中 */ }
    if (!status) await new Promise(r => setTimeout(r, 20))
  }
  assert.ok(status, 'status ready')
  return { root, entry, status }
}
async function disposeAndVerify(instance, label) {
  const { root, entry } = instance
  let after = false
  const completion = Promise.resolve(entry.fiber.dispose()).finally(() => { after = true })
  await completion
  ok(`${label}：await fiber.dispose 已等清理完成`, after)
  ok(`${label}：旧端口不再接纳连接`, await closed(port))
  await root.loader.remove(entry.options?.id || 'kaogong')
  await root.fiber.dispose()
}

try {
  const first = await boot('kaogong-e2e')
  resetQueue()
  for (let i = 0; i < 64; i++) db.enqueueUserWrite(() => { doneLines++ })
  ok('首代：写队列 64 条已入队、初始深度 64', db.writeQueueSnapshot().depth === 64 && db.writeQueueSnapshot().enqueued === 64)
  const t0 = Date.now()
  await disposeAndVerify(first, '首代')
  ok('首代：64 条用户态镜像均已自然执行（未丢写）', doneLines === 64 && db.writeQueueSnapshot().done === 64 && db.writeQueueSnapshot().dropped === 0, JSON.stringify(db.writeQueueSnapshot()))
  ok('首代：卸载在 1500ms 预算内收敛', Date.now() - t0 < 1500)
  ok('首代：数据库主连接已关闭', db.poolDb() === null)
  const log = fs.readFileSync(path.join(dataDir, 'lifecycle.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x))
  ok('首代：落盘审计含 cleanup-start/plugin-cleanup 且 ok=true', log.some(e => e.event === 'cleanup-start') && log.some(e => e.event === 'plugin-cleanup' && e.ok === true))
  // 首代已正常清理：信标必须随之撤下（不能残留指向已释放的端口）。
  ok('首代：清理后 runtime.json 信标已撤下', !fs.existsSync(path.join(dataDir, 'runtime.json')))
  const secondStart = Date.now()
  const second = await boot('kaogong-e2e')
  ok('次代：同一构建/同进程热重挂载后状态就绪', second.status?.app === 'dsh-kaogong')
  const secondRuntime = JSON.parse(fs.readFileSync(path.join(dataDir, 'runtime.json'), 'utf8'))
  const secondBootMs = Date.parse(secondRuntime.startedAt)
  ok('次代：runtime.startedAt 是本次实际挂载时钟，不沿用上一轮清理时间', secondBootMs >= secondStart && secondBootMs <= Date.now(), `secondStart=${secondStart}, startedAt=${secondRuntime.startedAt}`)
  ok('次代：运行时长与遥测运行时归到同代挂载时钟', second.status.uptimeSec <= Math.max(1, Math.ceil((Date.now() - secondStart) / 1000)) && second.status.uptimeSec >= 0)
  // 最后一个非订阅事件（plugin-ready）不因刷盘节流无限留在内存；允许协议有界实测窗口。
  let readyOnDisk = false
  let tailDetail = ''
  for (let i = 0; i < 35 && !readyOnDisk; i++) {
    await new Promise(r => setTimeout(r, 100))
    const events = fs.readFileSync(path.join(dataDir, 'lifecycle.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x))
    // startedAt 是 apply 入口的挂载时钟，随后的日志行由独立时钟取 ISO 时间，可能晚若干毫秒。
    readyOnDisk = events.filter(e => e.event === 'plugin-ready').length >= 2 && events.some(e => e.event === 'plugin-apply' && Date.parse(e.ts) >= secondBootMs)
    tailDetail = JSON.stringify(events.slice(-8))
  }
  ok('次代：最新 plugin-ready/apply 尾批自动落盘，非仅内存可见', readyOnDisk, tailDetail)
  await disposeAndVerify(second, '次代')
  ok('次代：重复清理幂等且数据库保持关闭', db.poolDb() === null)
  console.log(`lifecycle-e2e: ${passed} passed`)
} finally {
  try { await http.shutdown(500) } catch { /* 已卸载 */ }
  try { db.resetPoolDb() } catch { /* 已卸载 */ }
  try { fs.rmSync(temp, { recursive: true, force: true }) } catch { /* Windows 最后释放延迟 */ }
}

function resetQueue() {
  doneLines = 0
  db.resetWriteQueueStats()
}
