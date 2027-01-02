/**
 * server/poolReadWorker.ts —— 练题兼容链路的受管只读 worker 入口。
 *
 * 自己不缓存跨任务状态：每次任务独立打开只读 SQLite → 复用原业务函数 →
 * finally 关自己的连接 → postMessage。取题/SRS/投影逻辑仍只有原模块一份。
 */
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { errFields } from '../shared/errors.js'
import { getCachedStats, invalidateStatsCache } from '../adapters/poolStatsCache.js'
import { poolRowToQuestion, questionToLegacyRow, poolQuestionDetail } from './poolProjection.js'
import { makePoolSampler } from './poolSample.js'
import { readWrongBookWithDb } from './reviewStore.js'

let db: any = null
let terminal: any = null
try {
  const task = String(workerData?.task || '')
  const dbPath = String(workerData?.dbPath || '')
  if (!dbPath) throw new Error('只读 worker 缺少数据库路径')
  db = new DatabaseSync(dbPath, { readOnly: true })
  try { db.exec('PRAGMA busy_timeout=1500;') } catch { /* 尽力等待写提交 */ }
  // worker 是短命线程：本地 helper 缓存只随本线程回收，不回填主线程缓存。
  invalidateStatsCache('worker-readonly-start')
  const sampler = makePoolSampler({ requireDb: () => db, getCachedStats, errFields, rowToQuestion: poolRowToQuestion })
  const args = workerData?.args || {}
  const detailBatch = (ids: any[]) => {
    const out: any[] = []
    for (const id of (Array.isArray(ids) ? ids : [])) {
      const key = String(id || '').trim()
      if (!key) continue
      const d = poolQuestionDetail(db, key)
      if (d) out.push(questionToLegacyRow(d))
    }
    return out
  }
  if (task === 'sample') {
    terminal = { type: 'done', result: sampler({ module: args.module, count: Number(args.count) || 1 }) }
  } else if (task === 'detailBatch') {
    terminal = { type: 'done', result: detailBatch(args.ids) }
  } else if (task === 'poolMigration') {
    // 迁移台账+模块覆盖只读诊断：自有只读连接、不缓存、不写 DB。
    const { poolMigrationSnapshotWithDb } = await import('./poolMigration.js')
    terminal = { type: 'done', result: poolMigrationSnapshotWithDb(db) }
  } else if (task === 'poolSearch') {
    // LIKE/FTS 在自有只读快照上执行；同源 handlePoolSearch，避免主线程跑数百毫秒 LIKE。
    const { handlePoolSearch } = await import('./poolSearch.js')
    const paramsLike = { get: (key: string) => Object.prototype.hasOwnProperty.call(args.params || {}, key) && args.params[key] != null ? String(args.params[key]) : null }
    terminal = { type: 'done', result: await handlePoolSearch({ isRebuilding: () => false, withReadConnAsync: async (fn: any) => fn(db), errFields }, { params: paramsLike }) }
  } else if (task === 'historySearch') {
    // 补录候选三段式检索（FTS5 trigram + stem LIKE + analysis LIKE）在自有只读连接上复用同源函数。
    const { searchHistoryWithDb } = await import('./historyApi.js')
    terminal = { type: 'done', result: searchHistoryWithDb(db, String(args.q || ''), String(args.module || ''), Number(args.limit) || 12) }
  } else if (task === 'dataDomains') {
    // data-domains 全矩阵就绪查询（COUNT/谓词）与整库质量门在自有只读连接上做，不触碰运行态 gate。
    const { dataDomainsSnapshot } = await import('./dataGate.js')
    terminal = { type: 'done', result: dataDomainsSnapshot(db) }
  } else if (task === 'poolQuestions') {
    // 查询条件已由主线程从 URL 解析为普通对象；所有筛选/权重/投影在此独立只读连接完成。
    const { handlePoolQuestions, makePoolQuestionsReader } = await import('./poolQuestions.js')
    const ctx = makePoolQuestionsReader(db, args.progress)
    // 仅 spawn 到 worker 的参数是普通对象；不把主线程 URLSearchParams / DatabaseSync 跨线程传。
    const paramsLike = { get: (key: string) => Object.prototype.hasOwnProperty.call(args.params || {}, key) && args.params[key] != null ? String(args.params[key]) : null }
    terminal = { type: 'done', result: handlePoolQuestions(ctx, { params: paramsLike, wsRaw: String(args.wsKey || 'default') }) }
  } else if (task === 'srs') {
    // 主线程已读取本租户 progress 快照；worker 只选到期队列、读库侧错题与投影，不写进度。
    const progress = args.progress && typeof args.progress === 'object' ? args.progress : {}
    const { makeSrsApi } = await import('./srs.js')
    const api = makeSrsApi({
      repoRoot: '', dataCtx: { repoRoot: '', dataDir: '' },
      store: { loadProgress: () => progress, saveProgress: () => {}, wsKey: () => String(args.wsKey || 'default') },
      pool: { sampleQuestions: sampler, detailBatch },
      readWrong: (wsKey: string, fallback: any[]) => readWrongBookWithDb(db, wsKey, fallback),
    })
    // 主线程已按抓取计划归一 count；保留真实正数（不再二次 Math.min 或 || 1 改写低位）。
    const params = new URLSearchParams({ sort: 'srs', module: String(args.moduleName ?? 'all'), count: String(args.count ?? 1) })
    terminal = { type: 'done', result: await api('/api/questions', params, null, 'GET', String(args.wsKey || 'default')) }
  } else {
    throw new Error('未知只读 worker 任务: ' + task)
  }
} catch (error: any) {
  terminal = { type: 'failed', error: String(error?.message || error) }
} finally {
  try { db?.close() } catch { /* 已关闭 */ }
}
try { parentPort?.postMessage(terminal) } catch { /* 父线程已终止 */ }
