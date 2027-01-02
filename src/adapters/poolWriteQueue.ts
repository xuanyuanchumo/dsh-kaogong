/**
 * adapters/poolWriteQueue.ts — 用户态写入的**串行队列**与**嵌套事务**（BL-SPLIT-01）
 *
 * ── 两件事为什么放在一起 ──
 *   它们都在解决同一个问题：**SQLite 单写者语义下的并发安全**。
 *     · writeQueue：把高频小写入（错题/进度镜像/检索流水）串行化并合并，
 *       避免每个请求都抢写锁；溢出时**丢弃并计数**（可重放是假设，「丢了多少」必须可查）。
 *     · withTx：按连接记录嵌套深度，只有 depth 0 才真正 BEGIN/COMMIT/ROLLBACK ——
 *       否则内层 COMMIT 会把外层提前提交，「整库原子」根本不可能成立。
 *
 * ── 为什么必须单独成模块（真实事故）──
 *   此前它与 CRUD 混在 2000 行的 poolDb 里，导致两个问题都难以被发现：
 *     ① 「写队列的深度/溢出计数」被白盒面板消费，但持有者在一堆 SQL 中间，
 *        热重载时「谁负责清空」需要通读全文才能确认；
 *     ② 嵌套事务的深度计数曾用「BEGIN 会不会抛错」来猜（错误做法），
 *        而正确实现（WeakMap 按连接记 depth）在长文件里不显眼，容易被后人改回。
 *
 * ── 契约 ──
 *   · 本模块**零本仓 import**（只操作传入的 db 句柄），可在任意层安全引用；
 *   · `enqueueUserWrite` 永不抛错、永不阻塞调用方（失败只进 failed 计数）；
 *   · `withTx` 的回滚必须覆盖「内层抛错 → 外层仍能整体回滚」，靠 depth 而非异常类型判定。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * 写队列（cycle-61 v9-b）：把「用户态小写入」从请求线程的同步栈里挪出去。
 *
 * ── 为什么（重建压测实测）──
 *   重建时 worker 持写锁 + WAL checkpoint 繁忙，主线程里任何同步 `INSERT/UPDATE`
 *   都会在 busy_timeout 里排队，**整条请求链**（含 `/api/status` 这种轻量信标）被拖到
 *   数秒（实测 2316ms）。而这些用户态写入（错题 upsert / 进度镜像）**不需要同步完成**：
 *   它们写的是「镜像/账本」，业务结果已经在 JSON 主链路里返回给用户了。
 *
 * 正解 = 单槽串行队列：
 *   · 入队立即返回（调用方零等待）；
 *   · 用 `setImmediate` 分片执行，每条之间让出事件循环（长队列不会变成新的一次阻塞）；
 *   · 单飞（同一时刻只有一条写），避免 SQLite 同连接写竞争；
 *   · 任何异常静默丢弃（镜像失败不影响主链路——既有纪律）。
 */
type QueuedWrite = () => void
interface WriteEntry { owner: symbol | null, run: QueuedWrite }
/** null owner 是模块公共测试入队；带 owner 的任务只由本代排空/丢弃。 */
const writeQueue: WriteEntry[] = []
let currentOwner: symbol | null = null
const revokedOwners = new Set<symbol>()
export type WriteOwner = symbol | null
export function createWriteOwner(): symbol { return Symbol('kaogong-write-owner') }
/** 代际退役后关闭写入口；旧闭包中迟到的反传/流水只计 dropped，不得写到下一代数据库。 */
export function revokeWriteOwner(owner: WriteOwner): void { if (owner != null) revokedOwners.add(owner) }
/** 调用方在创建代的同一栈内选 owner，并直接入队；跨 await 后不切换 owner，避免误写其它代。 */
export function withWriteOwner<T>(owner: WriteOwner, run: () => T): T {
  const previous = currentOwner
  currentOwner = owner
  try { return run() } finally { currentOwner = previous }
}
let pumping = false
let activeWrite: WriteEntry | null = null
/** 等待排空的通知（仅卸载/测试使用；settle 即清理定时器，非常驻轮询）。 */
const drainWaiters = new Set<() => void>()

function notifyDrained(): void {
  for (const notify of [...drainWaiters]) {
    try { notify() } catch { /* 观察者失败不影响队列状态 */ }
  }
}

/**
 * 写队列运行态计数（cycle-74 · BL-PERF-06）。
 *
 * ── 为什么必须有计数而不是只有深度 ──
 *   收敛前本模块只有 `writeQueueDepth()` 一个函数，且**全仓零消费方**——
 *   典型的「能力建成无负载」（与 BL-PERF-05 的 stats 缓存空转同族）。
 *   更要命的是三条**静默**路径全都不可观测：
 *     ① `try { job() } catch {}`     —— 单条写失败静默（研究 33 §4.3 点名：
 *        「库写失败而用户无感」= 错题凭空消失，且没人能查）；
 *     ② `if (length > 500) splice`   —— 队列溢出**丢弃最旧**静默（可重放是设计前提，
 *        但「丢了 N 条」这件事本身必须可查，否则重放假设没人验证过）；
 *     ③ `enqueueUserWrite` 自身 try/catch —— 入队失败静默。
 *   三条合起来的后果：**用户态数据（错题/进度镜像）可能长期写不进去而无人知晓**。
 *   研究 33 §4.2 明确要求「完全池化前必须补失败计数可观测」——本条即清偿。
 *
 * ── 口径定义（面板数字必须可解释）──
 *   · enqueued   进程启动以来入队总数
 *   · done       成功执行数
 *   · failed     执行抛错数（job 内部 catch 掉的不算——那是 job 自己的事）
 *   · dropped    队列溢出被丢弃的最旧任务数
 *   · depth      当前积压深度
 *   不变式：`enqueued === done + failed + dropped + depth`（守卫固化）。
 *   它是「一条写入要么成功、要么失败、要么还在队列里、要么被丢弃」的记账恒等式。
 */
const writeQueueStats = { enqueued: 0, done: 0, failed: 0, dropped: 0 }

/** 队列深度（白盒：能看出「有没有积压」） */
export function writeQueueDepth(): number { return writeQueue.length }

/**
 * 写队列运行态快照（白盒/`/api/status` 消费）。
 *
 * 返回 `healthy` 与 `degradedReason` 而不是只给裸数字：
 * 面板要回答的是「现在能不能相信库里的用户态数据」，不是「队列里排了几个」。
 * 判定（阈值均为实测取值，非魔数）：
 *   · failed > 0 且失败率 > 1% → 库写入系统性失败（磁盘满/权限/库损坏）；
 *   · dropped > 0              → 曾溢出（宿主长时间重建或写入洪峰）；
 *   · depth > 200              → 持续积压（写锁长期被占，重建/ingest 未让出）。
 */
export function writeQueueSnapshot(): {
  enqueued: number, done: number, failed: number, dropped: number, depth: number,
  healthy: boolean, degradedReason: string | null,
} {
  const depth = writeQueue.length
  const { enqueued, done, failed, dropped } = writeQueueStats
  const attempted = done + failed
  const failRate = attempted > 0 ? failed / attempted : 0
  let degradedReason: string | null = null
  if (dropped > 0) degradedReason = `队列曾溢出，丢弃 ${dropped} 条用户态镜像写入（数据可能未落库）`
  else if (attempted > 0 && failRate > 0.01) degradedReason = `库写入失败率 ${(failRate * 100).toFixed(1)}%（${failed}/${attempted}）`
  else if (depth > 200) degradedReason = `写队列积压 ${depth} 条（写锁可能被重建/ingest 长期占用）`
  return {
    enqueued, done, failed, dropped, depth,
    healthy: degradedReason === null,
    degradedReason,
  }
}

/** 测试用重置（仅测试 harness 调用；生产路径无消费方） */
export function resetWriteQueueStats(): void {
  writeQueueStats.enqueued = 0
  writeQueueStats.done = 0
  writeQueueStats.failed = 0
  writeQueueStats.dropped = 0
}

function pumpWrites(): void {
  if (pumping) return
  pumping = true
  const step = () => {
    const entry = writeQueue.shift()
    if (!entry) { pumping = false; activeWrite = null; notifyDrained(); return }
    activeWrite = entry
    // 退役 owner 的未执行兼容任务在真正运行前也必须失效，避免旧根镜像在新根已启用后提交。
    if (entry.owner != null && revokedOwners.has(entry.owner)) {
      writeQueueStats.dropped++
      if (activeWrite === entry) activeWrite = null
      notifyDrained()
      setImmediate(step)
      return
    }
    // 单条失败不影响队列（纪律不变），但**必须计数**——否则「错题写不进库」无人可知。
    // 已开始的同步 job 不属于未执行丢弃；只有入口的终止事件才会计 done/failed。
    try { entry.run(); writeQueueStats.done++ }
    catch { writeQueueStats.failed++ }
    finally {
      if (activeWrite === entry) activeWrite = null
    }
    notifyDrained()
    // 让出事件循环再取下一条（关键：否则队列本身成了一次新阻塞）
    setImmediate(step)
  }
  setImmediate(step)
}

/**
 * 有界排空写队列。每个 job 应是短同步事务；逐条让出，避免卸载本身制造长阻塞。
 * 超时不假装成功：返回 remaining，由调用方丢弃剩余旧代任务后再关库。
 * 正在同步执行的那一条无法被 JS 抢占；等待其返回后，调用方才可关闭连接。
 */
export function drainWriteQueue(timeoutMs = 1500): Promise<{ drained: boolean, remaining: number }> {
  if (!pumping && !writeQueue.length) return Promise.resolve({ drained: true, remaining: 0 })
  const deadlineAt = Date.now() + Math.max(0, timeoutMs)
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (!drainWaiters.delete(notify)) return
      if (timer) clearTimeout(timer)
      const remaining = writeQueue.length
      const drained = remaining === 0 && !pumping && Date.now() <= deadlineAt
      timer = null
      if (drained) return resolve({ drained, remaining })
      // 有积压不等同于超时：持续等 pump 推进到空或截止线，不误报未完成排空。
      if (deadlineAt > Date.now()) {
        drainWaiters.add(notify)
        timer = setTimeout(finish, Math.max(1, deadlineAt - Date.now()))
        return
      }
      resolve({ drained, remaining })
    }
    const notify = () => finish()
    drainWaiters.add(notify)
    timer = setTimeout(finish, Math.max(0, timeoutMs))
  })
}

/** 只等待/丢弃某代自有未执行任务；模块公共入队仅由无 owner 的收尾等待。 */
export function pendingWritesFor(owner: WriteOwner): number {
  if (owner == null) return writeQueue.length
  let n = 0
  // 无 owner 的公共入队是兼容/测试通道；正式装配的任务都带有自己代的 owner。
  for (const e of writeQueue) if (e.owner === owner || e.owner === null) n++
  return n
}
export function drainOwnedWrites(owner: WriteOwner, timeoutMs = 500): Promise<{ drained: boolean, remaining: number }> {
  const busy = () => pumping && (owner == null ? activeWrite !== null : activeWrite?.owner === owner)
  if (!pendingWritesFor(owner) && !busy()) return Promise.resolve({ drained: true, remaining: 0 })
  const deadline = Date.now() + Math.max(0, timeoutMs)
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const check = () => {
      if (settled) return
      const n = pendingWritesFor(owner)
      // 旧代自己的同步任务若仍在栈中，即使尚未执行队列为空也不等于已收敛。
      // 若等待跨过预算才被同步段唤醒，迟到的静止不是预算内 drain；必须如实失败。
      if (n === 0 && !busy() && Date.now() <= deadline) {
        settled = true
        if (timer) clearTimeout(timer)
        drainWaiters.delete(check)
        resolve({ drained: true, remaining: 0 })
      }
    }
    drainWaiters.add(check)
    timer = setTimeout(() => {
      if (settled) return
      settled = true
      drainWaiters.delete(check)
      resolve({ drained: false, remaining: pendingWritesFor(owner) })
    }, Math.max(0, timeoutMs))
  })
}
export function discardOwnedWrites(owner: WriteOwner): number {
  let dropped = 0
  for (let i = writeQueue.length - 1; i >= 0; i--) {
    if (owner == null || writeQueue[i].owner === owner) { writeQueue.splice(i, 1); dropped++ }
  }
  if (dropped) writeQueueStats.dropped += dropped
  notifyDrained()
  return dropped
}

/** 仅供测试隔离清理 owner 墓碑；生产不删除，迟到的旧闭包永远不能重新成为有效写入者。 */
export function forgetWriteOwner(owner: WriteOwner): void {
  if (owner != null) revokedOwners.delete(owner)
}

/** 卸载超时后的受控丢弃：旧代剩余 job 不再执行，按既有记账口径计入 dropped。 */
export function discardQueuedWrites(): number {
  const dropped = writeQueue.length
  if (dropped) {
    writeQueue.splice(0, dropped)
    writeQueueStats.dropped += dropped
  }
  notifyDrained()
  return dropped
}

/** 异步执行一次用户态写入（不阻塞调用方；失败静默） */
export function enqueueUserWrite(job: QueuedWrite): void {
  try {
    if (typeof job !== 'function') return
    if (currentOwner != null && revokedOwners.has(currentOwner)) {
      writeQueueStats.enqueued++
      writeQueueStats.dropped++
      return
    }
    /**
     * 队列上限：防止宿主长时间运行后积压无界（丢弃最旧——用户态写入是可重放的镜像）。
     *
     * ⚠️ 边界差一（cycle-74 由守卫 WRITEQ-03 实测捕获）：
     * 旧写法 `if (length > 500) splice(0, length - 500)` 是「先超了再裁到 500」，
     * 但裁剪发生在 push **之前**，于是 push 之后深度变成 **501**——
     * 上限声明是 500、实际稳态是 501，面板与断言各说各话。
     * 正解 = 为待入队这条预留一个位置：`>= MAX` 时裁到 `MAX-1`，push 后恰为 MAX。
     */
    const MAX_QUEUE = 500
    if (writeQueue.length >= MAX_QUEUE) {
      const overflow = writeQueue.length - (MAX_QUEUE - 1)
      writeQueue.splice(0, overflow)
      // 丢弃必须计数：可重放是**设计假设**，「丢了多少」必须可查（否则假设从没被验证）
      writeQueueStats.dropped += overflow
    }
    writeQueue.push({ owner: currentOwner, run: job })
    writeQueueStats.enqueued++
    pumpWrites()
  } catch { /* 入队失败不影响主链路 */ }
}


/**
 * 在事务中执行（性能关键路径）。
 *
 * 教训（cycle-34 实测）：逐条 `INSERT` 无事务时，27506 题 + 22 万关系边
 * 耗时 **421 秒**（每条语句各自 fsync）。包进单个事务后降到**秒级**。
 *
 * ── cycle-61 v9-b：**嵌套深度感知**（原子重建的前置条件）──
 *   旧实现用 `try { BEGIN } catch { /* 已在事务中 *\/ }` 判断嵌套，然后在函数末尾
 *   `COMMIT` —— 嵌套时内层 COMMIT 会把**外层事务提前提交**，于是「整库原子重建」
 *   根本不可能成立（每个源各自提交，中途失败就留下半成品库）。
 *   正解 = 按连接记录深度：只有最外层（depth 0）才 BEGIN/COMMIT/ROLLBACK，
 *   内层只递增深度并透传异常。这样 `rebuildPool` 可以用一个外层事务包住全部源。
 */
const txDepth = new WeakMap<any, number>()
/** 内层已失败而外层又 catch 吞掉时，不得提交半成事务；外层仍须收到失败。 */
const txFailure = new WeakMap<any, unknown>()
/** 已由根事务成功回滚的连接：同一错误向上冒泡时不得二次 ROLLBACK 并误标 commitUnknown。 */
const txRolledBack = new WeakSet<any>()
/** 根 ROLLBACK 失败或嵌套失败需留机器可读标记，领域层不得仍称已确定回滚。 */
function rollbackOrMark(db: any, cause: any): void {
  if (txRolledBack.has(db)) {
    if (cause && typeof cause === 'object') (cause as any).rolledBack = true
    return
  }
  // SQLite 在部分错误下会自动回滚；isTransaction===false 或明确的“无活动事务”
  // 都证明当前已不在事务中，不能把二次 ROLLBACK 的报错误判为提交结果未知。
  const markKnownRollback = () => {
    markRolledBack(db)
    if (cause && typeof cause === 'object') (cause as any).rolledBack = true
  }
  if (db && typeof db === 'object' && (db as any).isTransaction === false) {
    markKnownRollback(); return
  }
  try {
    db.exec('ROLLBACK')
    markKnownRollback()
  } catch (rollbackError) {
    const message = String((rollbackError as any)?.message || rollbackError)
    if ((db && typeof db === 'object' && (db as any).isTransaction === false) || /no transaction is active|cannot rollback/i.test(message)) {
      markKnownRollback(); return
    }
    if (cause && typeof cause === 'object') {
      cause.rollbackFailed = true
      cause.commitUnknown = true
      cause.rollbackCause = message
    }
  }
}
function markRolledBack(db: any): void {
  if (db && typeof db === 'object') txRolledBack.add(db)
}
/** 不误报确定回滚：COMMIT 失败时尝试 ROLLBACK，仍失败附在异常上由领域层检视。 */
/**
 * 写事务根用 BEGIN IMMEDIATE 在开头取得写锁（AUDIT-11）。
 * WAL 下普通 BEGIN 是 deferred：事务内先 SELECT 建立读快照，若期间另一写者提交，
 * 后续首次写会立即抛 SQLITE_BUSY_SNAPSHOT，不遵守 busy_timeout，导致进度镜像偶发失败。
 * BEGIN IMMEDIATE 会在开启时按 busy_timeout 等待写锁，避免读快照升级失败。
 */
function beginGate(db: any): void { db.exec('BEGIN IMMEDIATE'); txFailure.delete(db) }
function commitGate(db: any): void {
  const nested = txFailure.get(db)
  if (nested !== undefined) {
    txFailure.delete(db)
    try { db.exec('ROLLBACK') } catch (rollbackError) {
      if (nested && typeof nested === 'object') {
        (nested as any).rollbackFailed = true
        ;(nested as any).commitUnknown = true
        ;(nested as any).rollbackCause = String((rollbackError as any)?.message || rollbackError)
      }
      throw Object.assign(new Error('内层事务已失败且 ROLLBACK 失败：' + String((rollbackError as any)?.message || rollbackError)), { cause: nested, commitUnknown: true, rollbackFailed: true })
    }
    markRolledBack(db)
    if (nested && typeof nested === 'object') (nested as any).rolledBack = true
    throw nested
  }
  try { db.exec('COMMIT') } catch (e) {
    let outcomeUnknown = false
    try { db.exec('ROLLBACK') } catch { outcomeUnknown = true }
    const wrapped = new Error(String((e as any)?.message || e), { cause: e }) as any
    if (outcomeUnknown) { wrapped.rollbackFailed = true; wrapped.commitUnknown = true }
    else { markRolledBack(db); wrapped.rolledBack = true }
    throw wrapped
  }
}

export function withTx<T>(db: any, fn: () => T): T {
  const depth = txDepth.get(db) || 0
  const lease = txLease.get(db)
  if (lease && lease.ctx !== asyncContext.getStore()) {
    throw Object.assign(new Error('同一数据库连接已有进行中的异步事务'), { code: 'KG_TX_BUSY' })
  }
  if (depth === 0) { beginGate(db); txRolledBack.delete(db) }
  txDepth.set(db, depth + 1)
  try {
    const out = fn()
    if (depth === 0) commitGate(db)
    return out
  } catch (e) {
    if (depth > 0) txFailure.set(db, e)
    if (depth === 0) rollbackOrMark(db, e)
    throw e
  } finally {
    txDepth.set(db, depth)
    if (depth === 0) txFailure.delete(db)
  }
}

/**
 * 异步事务（cycle-61 v9-b）：与 `withTx` 同语义，但允许回调内部 `await`
 * （摄入某些源需要 `await import('node:sqlite')`）。
 *
 * ⚠️ 纪律：同一连接上**不得并发**调用本函数（SQLite 单连接单事务）。
 * 本项目的重建是单飞作业（poolApi 的 rebuildJobs 单槽 + worker 单实例），
 * 已在编排层保证串行；写入路径的 withTx 都很短，不会与重建的长事务并发。
 */
export function withTxAsync<T>(db: any, fn: () => Promise<T>): Promise<T> {
  const depth = txDepth.get(db) || 0
  const lease = txLease.get(db)
  const store = asyncContext.getStore()
  // 只有同一异步根事务上下文可嵌套；其他请求/旧 owner 不可加入别人的根事务。
  if (lease && lease.ctx !== store) return Promise.reject(Object.assign(new Error('同一数据库连接已有进行中的事务'), { code: 'KG_TX_BUSY' }))
  if (depth > 0) {
    if (!lease) return Promise.reject(Object.assign(new Error('同步事务占用连接，不能嵌套异步根事务'), { code: 'KG_TX_BUSY' }))
    return runNestedAsync(db, fn)
  }
  if (lease) return Promise.reject(Object.assign(new Error('同一数据库连接已有进行中的事务'), { code: 'KG_TX_BUSY' }))
  const tail = asyncTxTails.get(db) || Promise.resolve()
  const task = tail.catch(() => {}).then(() => runLeasedRoot(db, fn))
  asyncTxTails.set(db, task)
  const forget = () => { if (asyncTxTails.get(db) === task) asyncTxTails.delete(db) }
  task.then(forget, forget)
  return task
}
const asyncTxTails = new WeakMap<any, Promise<any>>()
const txLease = new WeakMap<any, { ctx: symbol }>()
const asyncContext = new AsyncLocalStorage<symbol>()
function runNestedAsync<T>(db: any, fn: () => Promise<T>): Promise<T> {
  const depth = txDepth.get(db) || 0
  txDepth.set(db, depth + 1)
  return (async () => {
    try {
      return await fn()
    } catch (error) {
      txFailure.set(db, error)
      throw error
    } finally { txDepth.set(db, depth) }
  })()
}
function runLeasedRoot<T>(db: any, fn: () => Promise<T>): Promise<T> {
  return asyncContext.run(Symbol('kg-tx'), async () => {
    const own = asyncContext.getStore()!
    if (txDepth.get(db) || txLease.has(db)) throw Object.assign(new Error('同一数据库连接已有进行中的事务'), { code: 'KG_TX_BUSY' })
    txLease.set(db, { ctx: own })
    txRolledBack.delete(db)
    try { return await runRootTx(db, fn) }
    finally { txLease.delete(db) }
  })
}
export async function flushAsyncTx(db: any): Promise<void> {
  await (asyncTxTails.get(db) || Promise.resolve())
}
async function runRootTx<T>(db: any, fn: () => Promise<T>): Promise<T> {
  const depth = 0
  beginGate(db)
  txDepth.set(db, depth + 1)
  try {
    const out = await fn()
    commitGate(db)
    return out
  } catch (e) {
    rollbackOrMark(db, e)
    throw e
  } finally {
    txDepth.set(db, depth)
    txFailure.delete(db)
  }
}
