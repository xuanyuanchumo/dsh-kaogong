/**
 * adapters/poolConnection.ts — 统一库的**连接生命周期**（惰性打开 / 只读降级 / 重建期只读快照）
 *
 * ── 职责边界（与 poolDb 其余部分的分界）──
 *   本模块拥有「库句柄」这一**进程级单例**，回答四件事：
 *     ① 什么时候打开（惰性：首次访问才开，启动不扫盘）；
 *     ② 用什么模式打开（正常读写 / 重建期 readOnly 快照 —— 见下）；
 *     ③ 打不开怎么办（failed 标记 + 原因，不反复重试刷日志）；
 *     ④ 什么时候关（resetPoolDb：热重载/换根时必须释放句柄）。
 *   它**不含任何业务 SQL** —— 建表靠 poolSchema、读写实体靠 poolDb 的 CRUD。
 *
 * ── 为什么 readConn 与主连接分开（实测教训）──
 *   同一连接上的读会**参与写锁等待**：重建期 bm25+JOIN 查询实测 5086ms。
 *   正解是重建期另开 `readOnly: true` 连接（WAL 快照，读到的是一个稳定视图），
 *   重建结束后关闭。**WAL 的价值只有「读写分连接」才能兑现**——单连接共享时它帮不上忙。
 *
 * ── 句柄泄漏（cycle-35 真实事故）──
 *   插件卸载不关库 → Windows 上 .kaogong.db / -wal / -shm 三句柄随宿主进程存活，
 *   任何其它进程的重建（先删后建）都会 EPERM。所以 `resetPoolDb` 是**卸载路径的硬要求**，
 *   不是可选的清理。
 */

import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { POOL_DB_NAME, POOL_SCHEMA_VERSION } from '../shared/storage.js'
import { SCHEMA_SQL, applyPoolMigrations } from './poolSchema.js'
import { invalidateStatsCache } from './poolStatsCache.js'
// 建库/迁移后的存量修复（单向依赖：connection → maintenance，无环）
import { clearPoolTables, backfillPlaceholderFlags, backfillPaperModules } from './poolMaintenance.js'

/* ══ 连接管理（惰性 + 只读降级）══ */

interface PoolDbState {
  db: any | null
  failed: boolean
  path: string | null
  schemaOk: boolean
}

const state: PoolDbState = { db: null, failed: false, path: null, schemaOk: false }
/** 连接代际：reset 后，尚在 await import 的旧 open 不得回填句柄。 */
let openEpoch = 0
let openInFlight: Promise<{ db: any | null, locked?: boolean, lockPath?: string }> | null = null

/** 库文件绝对路径（用户数据根下） */
export function poolDbPath(dataDir: string): string {
  return join(dataDir, POOL_DB_NAME)
}

/**
 * **只读连接**（cycle-61 v9-b）：重建期的读路径专用。
 *
 * ── 问题（重建压测实测）──
 *   重建是 worker 里的长写事务（整库原子重建，~150s）。主线程的**同一个**连接做读时，
 *   `prepare().all()` 会参与连接级的写锁等待（`busy_timeout`），于是 bm25+JOIN 的重查询
 *   排队到数秒（实测 5086ms），把「重建期间宿主仍可用」从 100% 可靠变成「大部分快、偶尔卡 5s」。
 *
 * ── 正解 ──
 *   WAL 模式下**只读连接**能看到写事务开始前的快照，完全不受写锁影响。
 *   重建期另开一个 `readOnly:true` 连接服务读请求；重建结束即关闭（回到主连接，避免长期双连接）。
 *
 *   调用方式：`withReadConnAsync(fn)` —— 重建期用只读连接，其余时间用主连接（零行为变化）。
 */
let readConn: any = null
let readConnPath: string | null = null
let rebuildingFlag = false

/** 标记「正在重建」（由 poolApi 作业状态机驱动；影响读连接选择） */
export function setRebuilding(on: boolean): void {
  rebuildingFlag = !!on
  if (!on) closeReadConn()
}
export function isRebuilding(): boolean { return rebuildingFlag }

function closeReadConn(): void {
  try { if (readConn && readConn.close) readConn.close() } catch { /* 已关闭 */ }
  readConn = null
  readConnPath = null
}

/**
 * 用一个「重建期不受写锁影响」的连接执行读。
 * · 非重建期 → 直接用主连接（零开销）；
 * · 重建期 → 惰性打开只读连接（同 WAL 快照）；
 * · 只读连接打不开（旧 Node / 权限）→ 降级回主连接（诚实降级，不假装更快）。
 */
export async function withReadConnAsync<T>(fn: (db: any) => T): Promise<T> {
  const main = poolDb()
  if (!rebuildingFlag || !main) return fn(main)
  const epoch = openEpoch
  if (!readConn || readConnPath !== state.path) {
    closeReadConn()
    try {
      const mod = await import('node:sqlite')
      if (epoch !== openEpoch || !rebuildingFlag || poolDb() !== main) {
        const current = poolDb()
        return current ? fn(current) : fn(null)
      }
      const DatabaseSync = mod.DatabaseSync || (mod.default && mod.default.DatabaseSync)
      if (DatabaseSync && state.path) {
        readConn = new DatabaseSync(state.path, { readOnly: true })
        readConn.exec('PRAGMA busy_timeout=500;')   // 只读连接不需要长等
        readConnPath = state.path
      }
    } catch { readConn = null }
  }
  try { return fn(readConn || main) }
  catch (e) {
    /**
     * 只读连接失败（重建提交瞬间 WAL 换代 / 句柄失效）→ 关掉重建一次主连接。
     *
     * 为什么要重试而不是直接抛：重建**提交那一刻**，只读连接持有的旧 WAL 快照可能
     * 与新的 checkpoint 交错，极少数请求会拿到「无法读取」的错误（压测里表现为
     * 152 次中 1 次失败）。这类失败是**瞬时**的（下一次请求就好了），
     * 让用户看到 500 是不可接受的——重试一次主连接即可稳妥收敛。
     */
    closeReadConn()
    const current = epoch === openEpoch && poolDb() === main ? main : poolDb()
    try { return fn(current || null) }
    catch (e2) {
      // 主连接也失败 → 让调用方以 null 走「未就绪」降级分支（结构化，不冒泡成 500）
      void e; void e2
      return fn(null)
    }
  }
}

/**
 * 惰性打开（动态 import node:sqlite）。
 * 失败只降级一次（dbFailed 闸），不反复重试拖慢请求——与 naoku.ts 同纪律。
 *
 * ⚠️ 重建模式语义（cycle-35 v2 修正：「原地清库」替代「删文件重建」）：
 *   原 v1 设计是「先删库文件再新建」，但 Windows 上**同一进程持有连接时也锁文件**
 *   （宿主 fallback server 的连接 + WAL/SHM 句柄）→ EPERM → 重建语义不可达。
 *   v2 正解 = **原地重建**：连接保持打开，`DELETE FROM` 清空全部业务表 +
 *   重跑 SCHEMA（幂等 IF NOT EXISTS）。效果等价（库回到空白态），且：
 *   · 同进程安全（不碰文件锁）；
 *   · 跨进程仍受保护（若**其它**进程持有连接，本进程 DELETE 会遇到 SQLITE_BUSY →
 *     降级报错，语义仍响亮）。
 *   库文件损坏（真正需要删文件）的场景交给显式运维动作，不归 rebuild。
 */
export async function openPoolDb(dataDir: string, opts: { rebuild?: boolean } = {}): Promise<{ db: any | null, locked?: boolean, lockPath?: string }> {
  // 首访并发仅打开一次；初始化期间若遇 reset，由代际令牌拒绝回填并关闭半开句柄。
  while (openInFlight) {
    try { await openInFlight } catch { /* 打开任务自己降级，下面按当前状态重试或返回 */ }
  }
  if (state.db && !opts.rebuild) return { db: state.db }
  if (state.failed && !opts.rebuild) return { db: null }
  const epoch = openEpoch
  const opening = (async (): Promise<{ db: any | null, locked?: boolean, lockPath?: string }> => {
  try {
    const path = poolDbPath(dataDir)
    mkdirSync(dataDir, { recursive: true })
    const mod = await import('node:sqlite')
    if (epoch !== openEpoch) return { db: null }
    const DatabaseSync = mod.DatabaseSync || (mod.default && mod.default.DatabaseSync)
    if (!DatabaseSync) { if (epoch === openEpoch) state.failed = true; return { db: null } }
    const db = new DatabaseSync(path)
    try {
    db.exec('PRAGMA journal_mode=WAL;')
    /**
     * cycle-61 v9-b：忙等超时（毫秒）。
     *
     * 背景：重建改为 worker 线程里的**长事务**（整库原子重建），期间主线程的用户态写入
     * （saveProgress 镜像 / 错题 upsert）可能撞上写锁。旧实现没有 busy_timeout →
     * 立即抛 SQLITE_BUSY → 镜像静默丢失。设 5s 忙等：让短写入排队等重建提交，
     * 而不是直接失败（WAL 下读者不受影响，只有写者互斥）。
     */
    db.exec('PRAGMA busy_timeout=5000;')
    /**
     * cycle-61 v9-b：**读连接与写连接分离的 WAL 快照**。
     *
     * 背景（重建压测实测）：全量重建是 worker 里一个 160 秒级长事务（整库原子重建）。
     * WAL 语义下读者本不该被阻塞——但同一连接的读会看到未提交事务的**自身**视图，
     * 且 `bm25()` + JOIN 的重查询在写事务持锁期间会排队（实测统一检索 p-max 5085ms）。
     *
     * 关键 pragma：
     *   · `journal_mode=WAL`（已有）：读写并发的基础；
     *   · `synchronous=NORMAL`：WAL 下的推荐值——崩溃只丢最后一个事务，换来数倍写入吞吐
     *     （重建 16 万行时差异显著；本库是可重建派生物，丢失一个重建事务可接受）；
     *   · `wal_autocheckpoint` 保持默认（1000 页）：checkpoint 太频繁会与长事务抢锁。
     */
    db.exec('PRAGMA synchronous=NORMAL;')
    db.exec(SCHEMA_SQL)
    applyPoolMigrations(db)
    if (epoch !== openEpoch) { try { db.close() } catch { /* 旧代遇 reset：释放半开句柄 */ } return { db: null } }
    state.db = db
    state.path = path
    state.failed = false
    state.schemaOk = true
    // ⚠️ 旧「打开即清库」语义（保留仅供独立脚本/迁移工具使用）：
    // 运行期重建**不再**走这里——它会把清空立即提交，一旦后续摄入失败就留下空库
    // （真实事故：截断重建把生产库清空）。`rebuildPool` 现在用 clearPoolTables()
    // 在**事务内**清空，失败整体回滚 → 旧数据完好。
    if (opts.rebuild) {
      try {
        db.exec('BEGIN IMMEDIATE') // 写锁从开头取得，避免升级写锁时绕过 busy_timeout
        clearPoolTables(db)
        db.exec('COMMIT')
      } catch (e: any) {
        // SQLITE_BUSY = 其它进程持有写锁 → 响亮失败（重建语义不可达）
        try { db.exec('ROLLBACK') } catch { /* 回滚失败不掩盖原错 */ }
        state.db = null
        state.path = null
        try { if (db && db.close) db.close() } catch { /* 已关闭 */ }
        return { db: null, locked: true, lockPath: path }
      }
    }
    return { db }
    } catch {
      try { db.close() } catch { /* 初始化失败不保留半开句柄 */ }
      if (epoch === openEpoch) state.failed = true
      return { db: null }
    }
  } catch {
    if (epoch === openEpoch) state.failed = true
    return { db: null }
  }
  })()
  openInFlight = opening
  try { return await opening } finally { if (openInFlight === opening) openInFlight = null }
}

/** 当前连接（同步取；未打开返回 null） */
export function poolDb(): any | null { return state.db }
export function poolDbReady(): boolean { return !!state.db }
export function poolDbStatus(): any {
  return { ready: !!state.db, failed: state.failed, path: state.path, schemaVersion: POOL_SCHEMA_VERSION }
}

/** 关闭连接（数据根热变更/卸载时；换根重建纪律——cycle-16 教训⑬） */
export function resetPoolDb(): void {
  openEpoch++
  rebuildingFlag = false
  closeReadConn()
  try { if (state.db && state.db.close) state.db.close() } catch { /* 已关闭 */ }
  state.db = null
  state.path = null
  state.failed = false
  state.schemaOk = false
}

/**
 * 启动期打开统一库（幂等；失败只降级不抛）。
 * 与 initNaoku 同纪律：模块加载期不因数据缺失而崩，域内诚实降级。
 */
export async function initPoolDb(dataDir: string): Promise<boolean> {
  const opened = await openPoolDb(dataDir)
  return !!opened.db
}

/**
 * 启动期触发存量 module 回填（cycle-75 BL-MOD-01）。
 *
 * 设计要点（为什么单独成一个函数而不是塞进 initPoolDb）：
 *   · `initPoolDb` 的语义是「打开连接」，**不能**隐式做重活——它有 2 处调用点，
 *     其中一处是同步 boot 路径；把分钟级迁移塞进去会让启动变慢且难排查。
 *   · 本函数**尽力而为**：任何失败只返回报告，绝不抛错（宿主编排期崩一次代价极高）。
 *   · 需要 `loadPaper` 才能读卷首——安装态若题库目录不存在，`failedPapers` 会等于
 *     卷数、`updated=0` → 状态 `skipped / papers-unreadable`，白盒可据此提示用户
 *     「装题库后重建即可修正」（不假装成功，教训㊽ 同族）。
 *   · 有实际写入才广播失效（提交后广播纪律：提交前广播会让读者重算不可见数据）。
 */
export async function runModuleBackfill(dataDir: string, hooks: { onDataChanged?: (entity: string, reason: string) => void, repoRoot?: string, signal?: AbortSignal } = {}): Promise<any> {
  try {
    const opened = await openPoolDb(dataDir, { rebuild: false })
    const db = opened && opened.db
    if (!db) return { status: 'skipped', reason: 'no-db' }
    if (hooks.signal?.aborted) return { status: 'skipped', reason: 'aborted' }
    /**
     * 先跑占位题物化回填（BL-DATA-06）——它必须**先于任何抽题请求**完成，
     * 否则 `is_placeholder = 0` 在 NULL 列上恒假 → 抽不到任何题（比不过滤更糟）。
     * 两者都是幂等快路径（第二遍命中 0 行），成本可忽略。
     */
    let phReport: any = null
    try { phReport = backfillPlaceholderFlags(db) } catch (e: any) { phReport = { status: 'failed', reason: String((e && e.message) || e) } }
    if (hooks.signal?.aborted) return { status: 'skipped', reason: 'aborted', placeholder: phReport }
    // 快路径：库里没有「行测」桶就没必要加载卷解析器（避免无谓 import 与扫盘）
    // has_image 存量重算不在主线程：由 server/poolImageBackfill.ts 启独立受管维护 worker，
    // 它自开写连接、以 migration 幂等提交；本函数只保留既有占位/模块回填，不增加主线程负担。
    // 快路径：库里没有「行测」桶就没必要加载卷解析器（避免无谓 import 与扫盘）
    let stale = 0
    try { stale = Number((db.prepare("SELECT COUNT(*) c FROM question WHERE module = '行测'").get() || {}).c || 0) } catch { stale = 0 }
    if (!stale) return { status: 'already-done', staleBefore: 0, placeholder: phReport }
    let loadPaper: any = null
    try { ;({ loadPaper } = await import('./paperData.js')) } catch { loadPaper = null }
    if (typeof loadPaper !== 'function') return { status: 'skipped', reason: 'no-loader', staleBefore: stale, placeholder: phReport }
    const report = backfillPaperModules(db, { loadPaper, repoRoot: hooks.repoRoot || '' })
    report.placeholder = phReport
    // 写入已经同步完成，但旧代在卸载后不得继续广播/改缓存；代际守卫只约束后续副作用。
    if (hooks.signal?.aborted) return { ...report, canceledAfterCommit: true }
    if ((report && report.updated > 0) || (phReport && phReport.updated > 0)) {
      // 派生缓存失效：module 变了 → 模块分布/考点树/材料组索引/能力对账全部要重算
      try { invalidateStatsCache('module-backfill') } catch { /* 失效失败降级为下次重算 */ }
      try { hooks.onDataChanged && hooks.onDataChanged('question', 'module-backfill') } catch { /* 钩子失败不影响迁移 */ }
    }
    return report
  } catch (e: any) {
    return { status: 'failed', reason: String((e && e.message) || e).slice(0, 200) }
  }
}
