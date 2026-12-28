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
const writeDropHandlers = new WeakMap<QueuedWrite, (reason: Error) => void>()
const writeQueue: QueuedWrite[] = []
let pumping = false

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
    const job = writeQueue.shift()
    if (!job) { pumping = false; return }
    // 单条失败不影响队列（纪律不变），但**必须计数**——否则「错题写不进库」无人可知
    try { job(); writeQueueStats.done++ } catch { writeQueueStats.failed++ }
    // 让出事件循环再取下一条（关键：否则队列本身成了一次新阻塞）
    setImmediate(step)
  }
  setImmediate(step)
}

/** 异步执行一次用户态写入（不阻塞调用方）；需要结果的可等待任务失败会 count=failed。 */
export function enqueueUserWrite(job: QueuedWrite): void {
  try {
    if (typeof job !== 'function') return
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
      const removed = writeQueue.splice(0, overflow)
      // 仅撤销类用户写入持拒绝句柄；普通镜像/流水仍不保留 Promise。
      for (const dropped of removed) {
        const reject = writeDropHandlers.get(dropped)
        if (reject) {
          writeDropHandlers.delete(dropped)
          reject(new Error('写队列已满，本次用户写入未执行，可重试'))
        }
      }
      // 丢弃必须计数：可重放是**设计假设**，「丢了多少」必须可查（否则假设从没被验证）
      writeQueueStats.dropped += overflow
    }
    writeQueue.push(job)
    writeQueueStats.enqueued++
    pumpWrites()
  } catch { /* 入队失败不影响主链路 */ }
}

/**
 * 需要知道结果的用户态写入：与镜像共用同一串行队列，resolved 只表示任务完成，
 * 真实抛错由泵计 failed 并拒绝调用者；溢出丢弃时也会拒绝，不让调用者等待落空。
 */
export function enqueueUserWriteResult<T>(job: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (typeof job !== 'function') { reject(new Error('写入任务无效')); return }
    const wrapped: QueuedWrite = () => {
      // 已从队列取出并执行：之后不可能再因溢出丢弃；失败只由泵计 failed 和这里 reject。
      writeDropHandlers.delete(wrapped)
      try {
        const value = job()
        resolve(value)
      } catch (error) {
        reject(error)
        throw error
      }
    }
    writeDropHandlers.set(wrapped, reject)
    enqueueUserWrite(wrapped)
    // 入队失败不能留下永远 pending 的 Promise；泵可能已同步启动，但不会在本栈执行。
    if (!writeQueue.includes(wrapped)) {
      writeDropHandlers.delete(wrapped)
      reject(new Error('写入未能进入队列，可重试'))
    }
  })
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

export function withTx<T>(db: any, fn: () => T): T {
  const depth = txDepth.get(db) || 0
  if (depth === 0) { try { db.exec('BEGIN') } catch { /* 已在外部事务（非本门面） */ } }
  txDepth.set(db, depth + 1)
  try {
    const out = fn()
    if (depth === 0) { try { db.exec('COMMIT') } catch { /* 自动提交模式 */ } }
    return out
  } catch (e) {
    if (depth === 0) { try { db.exec('ROLLBACK') } catch { /* 回滚失败不掩盖原错 */ } }
    throw e
  } finally {
    txDepth.set(db, depth)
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
export async function withTxAsync<T>(db: any, fn: () => Promise<T>): Promise<T> {
  const depth = txDepth.get(db) || 0
  if (depth === 0) { try { db.exec('BEGIN') } catch { /* 已在外部事务 */ } }
  txDepth.set(db, depth + 1)
  try {
    const out = await fn()
    if (depth === 0) { try { db.exec('COMMIT') } catch { /* 自动提交模式 */ } }
    return out
  } catch (e) {
    if (depth === 0) { try { db.exec('ROLLBACK') } catch { /* 回滚失败不掩盖原错 */ } }
    throw e
  } finally {
    txDepth.set(db, depth)
  }
}
