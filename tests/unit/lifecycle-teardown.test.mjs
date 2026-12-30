/**
 * tests/unit/lifecycle-teardown.test.mjs — BL-LIFE-03 有界生命周期行为回归。
 * 全部资源在系统临时目录与自有回环端口上创建，结束时等待并核对已释放；
 * 外部更新器只在正式发布后由客户端执行，本回归不尝试更新或重启宿主。
 */
import { describe, test, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { Worker } from 'node:worker_threads'
import { createHttpScope, closeNodeServer } from '../../dist/server/httpScope.js'
import { terminateProcessTree } from '../../dist/server/safeProcessTree.js'
import { drainWriteQueue, discardQueuedWrites, enqueueUserWrite, resetWriteQueueStats, writeQueueSnapshot, openPoolDb, poolDb, resetPoolDb, withTx, withTxAsync, flushAsyncTx, createWriteOwner, revokeWriteOwner, forgetWriteOwner, withWriteOwner, drainOwnedWrites, discardOwnedWrites, mirrorProgressToDb } from '../../dist/adapters/poolDb.js'
import { collectText, createAiBridge } from '../../dist/host/ai-bridge.js'

const dirs = []
const disposers = []
afterEach(async () => {
  resetWriteQueueStats()
  for (const dispose of disposers.splice(0).reverse()) { try { await dispose() } catch { /* 已收尾 */ } }
  for (const dir of dirs.splice(0)) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 句柄延迟 */ } }
})
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'kg-life03-')); dirs.push(d); return d }

describe('HTTP 收尾：在途可等待、挂起有截止线、KE有界', () => {
  test('scope.track 阻塞时 drain 在预算内返回 false，不提前 resolve 或遗留 timer', async () => {
    const scope = createHttpScope()
    const work = scope.track(new Promise(() => {}))
    void work
    const started = Date.now()
    expect(await scope.drain(45)).toBe(false)
    expect(Date.now() - started).toBeLessThan(300)
  })
  test('真实 Node HTTP：空闲 keep-alive 关闭后释放端口；活跃处理可在预算内收尾', async () => {
    const scope = createHttpScope()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const server = (await import('node:http')).createServer(async (_req, res) => {
      scope.hold(res)
      await scope.track(Promise.resolve(gate))
      res.end('ok')
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    const agent = new (await import('node:http')).Agent({ keepAlive: true, maxSockets: 1 })
    let responseDestroyed = false
    let responseDone = false
    const response = new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/', agent }, (res) => {
        res.once('close', () => { if (!responseDone) responseDestroyed = true })
        res.resume(); res.once('end', () => { responseDone = true; resolve() })
      })
      req.once('error', reject); req.end()
    })
    await new Promise(r => setTimeout(r, 35))
    const closing = closeNodeServer(server, scope, 850)
    await new Promise(r => setTimeout(r, 30))
    expect(responseDestroyed, '活跃任务宽限期内不应被强断').toBe(false)
    release()
    await response
    expect((await closing).closed).toBe(true)
    expect(scope.retiring).toBe(true)
    agent.destroy(); server.closeAllConnections?.()
  })
  test('真正阻塞的 handler 在预算后强制释放并把 timedOut 如实上报', async () => {
    const scope = createHttpScope()
    const server = (await import('node:http')).createServer((_req, res) => { scope.hold(res); scope.track(new Promise(() => {})) })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    const req = request({ host: '127.0.0.1', port, path: '/' }); req.on('error', () => {}); req.end()
    await new Promise(r => setTimeout(r, 35))
    const started = Date.now()
    const r = await closeNodeServer(server, scope, 100)
    expect(r.timedOut).toBe(true)
    expect(r.closed).toBe(true)
    expect(Date.now() - started).toBeLessThan(650)
  })
})

describe('真实任务取消与资源回收', () => {
  test('进程树：taskkill 以参数直跑，完全退出才收到 close（无黑窗/无 shell）', async () => {
    const sets = [false, true]
    for (const detached of sets) {
      const { spawn } = await import('node:child_process')
      const p = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true, detached })
      const exited = new Promise((resolve) => p.once('close', (code, signal) => resolve({ code, signal })))
      await new Promise((resolve, reject) => { p.once('error', reject); p.once('spawn', resolve) })
      await terminateProcessTree(p)
      const ended = await Promise.race([exited, new Promise((_, rej) => setTimeout(() => rej(new Error('close 未收敛')), 1500))])
      // POSIX 被信号终止时 exitCode 为 null、signal 有值；退出码 + 信号任一可证明已退出。
      expect(ended.code !== null || ended.signal !== null, 'close 时必须已退出').toBe(true)
      expect(p.exitCode !== null || p.signalCode !== null, '句柄退出状态应对齐 close').toBe(true)
    }
  })
  test('worker 硬终止：可中断无法观察取消的紧密同步工作，线程 exit 后可回收', async () => {
    const w = new Worker('while(true) {}', { eval: true })
    await new Promise(r => w.once('online', r))
    const started = Date.now()
    try {
      const code = await Promise.race([w.terminate(), new Promise((resolve) => setTimeout(() => resolve('timeout'), 1000))])
      expect(code).not.toBe('timeout')
      expect(Date.now() - started).toBeLessThan(850)
    } finally { await w.terminate() }
  })
  test('写队列：等待时新代仍正常入队；账目不丢；强制丢弃剩余只移除未执行任务', async () => {
    resetWriteQueueStats()
    let done = 0
    for (let i = 0; i < 8; i++) enqueueUserWrite(() => { done++ })
    const r = await drainWriteQueue(500)
    expect(r).toEqual({ drained: true, remaining: 0 })
    expect(done).toBe(8)
    expect(writeQueueSnapshot().enqueued).toBe(8)
    for (let i = 0; i < 6; i++) enqueueUserWrite(() => { done++ })
    const dropped = discardQueuedWrites()
    await drainWriteQueue(100)
    const s = writeQueueSnapshot()
    expect(dropped).toBeGreaterThan(0)
    expect(s.enqueued).toBe(s.done + s.failed + s.dropped + s.depth)
    expect(done).toBeLessThan(14)
  })
  test('数据库事务：COMMIT 被环境拒绝不得假成功，内层失败被外层吞掉也不得 COMMIT', async () => {
    const dir = temp()
    const { db } = await openPoolDb(dir)
    expect(db).toBeTruthy()
    disposers.push(() => resetPoolDb())
    db.exec('CREATE TABLE IF NOT EXISTS kg_tx_probe(k TEXT PRIMARY KEY, v TEXT)')
    const realExec = db.exec.bind(db)
    try {
      db.exec = (sql) => { if (sql === 'COMMIT') throw new Error('注入 COMMIT 失败'); return realExec(sql) }
      await expect(withTxAsync(db, async () => {
      try { db.prepare('INSERT OR REPLACE INTO kg_tx_probe VALUES (?,?)').run('t1', 'write') }
      finally { /* 成功回调返回后，提交门必须抛出注入错误 */ }
      })).rejects.toThrow('注入 COMMIT 失败')
    } finally { db.exec = realExec }
    const count = db.prepare('SELECT COUNT(*) c FROM kg_tx_probe').get().c
    expect(Number(count)).toBe(0)
    expect(() => withTx(db, () => {
      db.prepare('INSERT OR REPLACE INTO kg_tx_probe VALUES (?,?)').run('t2', 'partial')
      try { withTx(db, () => { db.prepare('INSERT OR REPLACE INTO kg_tx_probe VALUES (?,?)').run('t3', 'inner'); throw new Error('inner fail') }) } catch {}
      return 'should-not-succeed'
    })).toThrow('inner fail')
    expect(Number(db.prepare('SELECT COUNT(*) c FROM kg_tx_probe WHERE k IN (?,?)').get('t2', 't3').c)).toBe(0)
  })
  test('跨代所有权：旧代超时只丢弃自己的未执行 task，不动新代', async () => {
    resetWriteQueueStats()
    const old = createWriteOwner(), next = createWriteOwner(), late = createWriteOwner()
    let oldRan = 0, newRan = 0
    // 旧代正在一条同步长任务里（不可抢占的 SQLite/CPU 段），新代的任务先入队。
    // 写队列是同步短事务契约，不能把 async 函数误当成 extension 可代表 busy_timeout。
    withWriteOwner(old, () => enqueueUserWrite(() => {
      const until = Date.now() + 55
      while (Date.now() < until) { /* simulate synchronous busy timeout */ }
      oldRan++
    }))
    withWriteOwner(old, () => enqueueUserWrite(() => { oldRan++ }))
    const oldFlush = drainOwnedWrites(old, 35)
    withWriteOwner(next, () => { for (let i = 0; i < 4; i++) enqueueUserWrite(() => { newRan++ }) })
    const result = await oldFlush
    expect(result.drained).toBe(false)
    expect(discardOwnedWrites(old)).toBe(1) // 未执行旧代 job 丢弃；阻塞中的那一条等待真实结束
    await drainOwnedWrites(next, 800)
    await drainOwnedWrites(old, 200)
    expect(newRan).toBe(4)
    expect(oldRan).toBe(1)
    expect(writeQueueSnapshot().dropped).toBeGreaterThanOrEqual(1) // 旧代等待队列中的未执行项，按记账如实计入 dropped
    expect(writeQueueSnapshot().enqueued).toBe(writeQueueSnapshot().done + writeQueueSnapshot().failed + writeQueueSnapshot().dropped + writeQueueSnapshot().depth)
    // 迟到的旧代入队也必须只入旧桶，无法冒充新代或拖延新代排空。
    let lateRan = 0
    withWriteOwner(old, () => enqueueUserWrite(() => { lateRan++ }))
    expect(await drainOwnedWrites(next, 80)).toEqual({ drained: true, remaining: 0 })
    expect(lateRan).toBe(0)
    withWriteOwner(late, () => enqueueUserWrite(() => { lateRan += 10 }))
    expect(await drainOwnedWrites(late, 100)).toEqual({ drained: true, remaining: 0 })
    expect(lateRan).toBe(11) // 旧代 >55ms 同步 task 完成后累计自增一次，再 +10 来自新代
  })
  test('丢弃只统计未执行旧代任务；已经开始的同步写真实结束后只计 done', async () => {
    resetWriteQueueStats()
    const o = createWriteOwner()
    let observed = null, finished = false
    withWriteOwner(o, () => enqueueUserWrite(() => {
      // 同步 job 不可抢占：discard 只撤未执行队列，不把正在提交的它改写为已丢弃。
      observed = discardOwnedWrites(o)
      finished = true
    }))
    await drainOwnedWrites(o, 400)
    expect(finished).toBe(true)
    expect(observed).toBe(0)
    expect(writeQueueSnapshot()).toMatchObject({ enqueued: 1, done: 1, failed: 0, dropped: 0, depth: 0 })
  })
  test('两域同一数据库的异步事务严格串行，不共享根事务：前者回滚不拖掉后者', async () => {
    const dir = temp(); resetPoolDb()
    const { db } = await openPoolDb(dir)
    disposers.push(() => resetPoolDb())
    db.exec('CREATE TABLE kg_domain_probe(k TEXT PRIMARY KEY)')
    const order = []
    const first = withTxAsync(db, async () => {
      db.prepare('INSERT INTO kg_domain_probe VALUES(?)').run('a')
      order.push('a-start')
      await new Promise(r => setTimeout(r, 30))
      order.push('a-rollback'); throw new Error('injected gateway fail')
    }).catch(() => 'a-failed')
    const second = withTxAsync(db, async () => {
      order.push('b-start')
      db.prepare('INSERT INTO kg_domain_probe VALUES(?)').run('b')
      return 'b-ok'
    })
    expect(await first).toBe('a-failed')
    expect(await second).toBe('b-ok')
    expect(order).toEqual(['a-start', 'a-rollback', 'b-start'])
    expect(db.prepare('SELECT k FROM kg_domain_probe').all().map(x => x.k)).toEqual(['b'])
  })
  test('写队列超时：阻塞超过预算后才返回时不能以迟到静止报告 drained:true', async () => {
    resetWriteQueueStats()
    const owner = createWriteOwner()
    withWriteOwner(owner, () => enqueueUserWrite(() => {
      const until = Date.now() + 90
      while (Date.now() < until) { /* 同步 SQLite/磁盘段不能被中断 */ }
    }))
    const r = await drainOwnedWrites(owner, 20)
    expect(r.drained).toBe(false)
    expect(writeQueueSnapshot().done).toBe(1) // 实际完成应如实计 done，早先时钟到点不等于取消它
    forgetWriteOwner(owner)
  })
  test('旧 owner revoke 之后队列中未执行任务不得继续写；不误伤新一代', async () => {
    resetWriteQueueStats()
    const old = createWriteOwner(), fresh = createWriteOwner()
    let oldLate = 0, freshRan = 0
    withWriteOwner(old, () => {
      enqueueUserWrite(() => { /* pump 当前同步任务，下面立即排队 */ })
      for (let i = 0; i < 3; i++) enqueueUserWrite(() => { oldLate++ })
    })
    revokeWriteOwner(old) // 在 pump 下一个 setImmediate 前发退役
    withWriteOwner(fresh, () => enqueueUserWrite(() => { freshRan++ }))
    expect(await drainOwnedWrites(fresh, 400)).toEqual({ drained: true, remaining: 0 })
    expect(oldLate).toBe(0)
    expect(freshRan).toBe(1)
    expect(writeQueueSnapshot().dropped).toBeGreaterThanOrEqual(3)
    forgetWriteOwner(old)
  })
  test('数据库晚到 open：reset 后旧的 await import 不得回填新代句柄或漏 fd', async () => {
    const dir = temp()
    resetPoolDb()
    const first = openPoolDb(dir)
    resetPoolDb()
    const r = await first
    // 第一次被代际取消；只能返回 null/已关闭；重新打开只返回一个当前句柄
    if (r.db) expect(r.db === poolDb()).toBe(false)
    const second = await openPoolDb(dir)
    expect(Boolean(second.db)).toBe(true)
    expect(second.db === poolDb()).toBe(true)
    resetPoolDb()
    const third = await openPoolDb(dir)
    expect(Boolean(third.db)).toBe(true)
    expect(third.db === poolDb()).toBe(true)
    expect(third.db === second.db).toBe(false)
    resetPoolDb()
  })
  test('异步根事务租约：其他/同步写入不误加入或假成功；同根嵌套可回到同一事务', async () => {
    const dir = temp(); resetPoolDb()
    const { db } = await openPoolDb(dir); disposers.push(() => resetPoolDb()); db.exec('CREATE TABLE kg_lease_probe(k TEXT PRIMARY KEY)')
    let entered
    const openGate = new Promise(resolve => { entered = resolve })
    let release
    const waitGate = new Promise(resolve => { release = resolve })
    const outer = withTxAsync(db, async () => {
      db.prepare('INSERT INTO kg_lease_probe VALUES(?)').run('outer')
      entered()
      const nested = await withTxAsync(db, async () => { db.prepare('INSERT INTO kg_lease_probe VALUES(?)').run('nested'); return 'nested-ok' })
      expect(nested).toBe('nested-ok')
      await waitGate
      throw new Error('注入根回滚')
    })
    await openGate
    expect(() => withTx(db, () => db.prepare('INSERT INTO kg_lease_probe VALUES(?)').run('sync-busy'))).toThrow(/KG_TX_BUSY|进行中|占用/)
    // 同一事件循环外另一个请求不能把写入并入上面要回滚的事务。
    await expect(withTxAsync(db, async () => { db.prepare('INSERT INTO kg_lease_probe VALUES(?)').run('other') })).rejects.toMatchObject({ code: 'KG_TX_BUSY' })
    const mirror = mirrorProgressToDb(db, 'lease', { wrongBook: [] })
    expect(mirror.ok).toBe(false)
    release()
    await expect(outer).rejects.toThrow('注入根回滚'); await flushAsyncTx(db)
    expect(db.prepare('SELECT k FROM kg_lease_probe').all().map(x => x.k)).toEqual([])
    const after = await withTxAsync(db, async () => { db.prepare('INSERT INTO kg_lease_probe VALUES(?)').run('after'); return withTx(db, () => 'sync-read') })
    expect(after).toBe('sync-read')
    expect(db.prepare('SELECT k FROM kg_lease_probe').all().map(x => x.k)).toEqual(['after'])
  })
  test('根 ROLLBACK 失败必须留下不确定标记，不能伪装成已知旧数据未受影响', async () => {
    const dir = temp(); resetPoolDb()
    const { db } = await openPoolDb(dir); disposers.push(() => resetPoolDb())
    const realExec = db.exec.bind(db)
    db.exec = sql => { if (/^ROLLBACK/i.test(sql)) throw new Error('注入 rollback busy'); return realExec(sql) }
    let error
    try { await withTxAsync(db, async () => { realExec('CREATE TABLE IF NOT EXISTS probe2(k TEXT)'); throw new Error('提交前失败') }) } catch (e) { error = e }
    try { realExec('ROLLBACK') } catch {}
    db.exec = realExec
    expect(error).toMatchObject({ rollbackFailed: true, commitUnknown: true })
    try { realExec('ROLLBACK') } catch {}
  })
})

describe('AI 桥：取消与半途终态', () => {
  test('collectText 在错误 finish 后立刻停止，不等待生成器尾段无限挂起', async () => {
    let returned = false
    const stream = (async function* () {
      try {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA' } } }
        await new Promise(() => {}) // 终态后仍悬挂的流不得拖住调用方
      } finally { returned = true }
    })()
    const started = Date.now()
    await expect(collectText(stream)).rejects.toThrow('QUOTA')
    expect(returned).toBe(true)
    expect(Date.now() - started).toBeLessThan(100)
  })
  test('bridge.close 只中止本代分析的 signal 并等待生成器清理', async () => {
    let sawSignal = null
    const bridge = createAiBridge({
      get(name) {
        if (name === 'attachments') return { admitPromptContent: async () => [{ type: 'image', attachment: { id: 'fixture' } }] }
        return { stream(opts) { sawSignal = opts.signal; return (async function* () { await new Promise((resolve) => opts.signal.addEventListener('abort', resolve, { once: true })); opts.signal.throwIfAborted() })() } }
      },
    })
    expect(bridge).toBeTruthy()
    const p = bridge.analyze({ imageBase64: 'AA==', mediaType: 'image/png', kind: 'auto', provider: 'p', model: 'm' })
    for (let i = 0; i < 20 && !sawSignal; i++) await new Promise(r => setImmediate(r))
    expect(sawSignal?.aborted).toBe(false)
    const started = Date.now()
    const r = await bridge.close()
    expect(r.timedOut).toBe(false)
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(sawSignal.aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(400)
  })
})

describe('可观测生命周期：节流尾批不丢、时钟不越过代际', () => {
  test('一次尾事件在节流窗口后自动落盘；force flush 清理待写 timer', async () => {
    vi.useFakeTimers()
    try {
      const log = await import('../../dist/server/lifecycleLog.js')
      const dir = temp()
      const file = join(dir, 'lifecycle.jsonl')
      log.configureLifecycleLog(dir, file)
      const read = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : []
      // 此文件只用单例：别的用例/前轮可能已写；用唯一 marker 只断言本条尾事件。
      log.flushLifecycle(true)
      const a = 'tail-flush-a-' + process.pid, b = 'tail-flush-b-' + process.pid
      log.logLifecycle(a)
      expect(read().some(e => e.event === a), '首个事件应立即可见').toBe(true)
      log.logLifecycle(b)
      expect(read().some(e => e.event === b), '节流窗口内的尾条应先缓冲、稍后自动落盘').toBe(false)
      await vi.advanceTimersByTimeAsync(2001)
      expect(read().some(e => e.event === b), '节流尾事件永久滞留内存').toBe(true)
      // 清理本用例引入的配置与内存批，避免污染同文件的回归。
      log.logLifecycle('force-flush-probe'); log.flushLifecycle(true)
      expect(read().some(e => e.event === 'force-flush-probe')).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
      log.configureLifecycleLog('', '')
    } finally { vi.useRealTimers() }
  })
  test('挂载时钟：动态依赖在运行时读取，不冻结在模块装配时的时间', async () => {
    const dir = temp()
    const repo = join(dir, 'repos'); mkdirSync(repo)
    dirs.push(dir)
    Object.assign(process.env, { KG_DATA_DIR: dir, KG_REPOS_DIR: repo })
    vi.resetModules()
    const h = await import('../../dist/server/httpBootstrap.js')
    const cfg = {
      bootTs: () => now,
      dataDir: dir,
      runtimeFile: join(dir, 'runtime.json'),
      appName: 'dsh-kaogong',
      logLifecycle() {}, getRepoRoot: () => repo,
      handleApi: async () => ({ ok: true }), rootInfo: () => ({ channels: [] }),
      declaredEndpointSet: new Set(), telemetry: {},
    }
    h.configureHttpBootstrap(cfg)
    let now = 1_000_000
    const started = new Date(now).toISOString()
    h.writeRuntime({ port: 1, pid: process.pid })
    expect(JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')).startedAt).toBe(started)
    now += 10_000
    h.writeRuntime({ port: 1, pid: process.pid })
    expect(JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')).startedAt).toBe(new Date(now).toISOString())
    // 不发生实际绑定；只清理本用例独占的临时数据目录（由 afterEach 回收）。
  })
  test('重挂后的阶段快照不被上一代 cleanup 覆盖，历史事件仍可回看', async () => {
    const log = await import('../../dist/server/lifecycleLog.js')
    log.configureLifecycleLog('', '')
    log.logLifecycle('plugin-apply')
    log.logLifecycle('server-listen', { port: 20322 })
    log.logLifecycle('plugin-cleanup', { ok: true })
    log.logLifecycle('plugin-apply')
    log.logLifecycle('server-listen', { port: 20322 })
    log.logLifecycle('plugin-ready', { port: 20322 })
    const snap = log.lifecycleSnapshot()
    expect(snap.current).toBe('runtime-publish')
    expect(snap.stages.find(s => s.stage === 'cleanup').state).toBe('pending')
    expect(snap.events.some(e => e.event === 'plugin-cleanup')).toBe(true)
  })
})
