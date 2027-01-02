/**
 * adapters/poolImageBackfillWorker.ts —— 旧库 has_image 存量一次性收敛（在维护 worker 内）。
 *
 * 不复用主线程的 poolDb 单例；自己打开指定数据根 .kaogong.db。migration 幂等记录
 * 只在事务提交成功后才写入，回滚/取消不记已应用。不读取/修改任何上游数据。
 */
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { backfillQuestionImageFlags, recordMigration, pruneDanglingQuestionDerivatives } from './poolMaintenance.js'
import { backfillLegacyXingceOptions } from './questionImageEvidence.js'

const MIG_ID = 'question-image-evidence-v1'
let db: any = null
let terminal: any = null
try {
  const dataDir = String(workerData?.dataDir || '')
  if (!dataDir) throw new Error('缺少数据根')
  db = new DatabaseSync(join(dataDir, '.kaogong.db'))
  try { db.exec('PRAGMA busy_timeout=2500;') } catch { /* 尽力等待 */ }
  let result: any
  db.exec('BEGIN IMMEDIATE')
  try {
    // 两项派生修复同事务：旧库先修复 HTML 选项为 kgimg 占位，再重算 has_image。
    // 分别登记 migration；若第一步已完成第二步失败仍回滚并保留未应用，由下次重跑收敛。
    let optionsUpdated = 0
    const optPrev = db.prepare('SELECT ok FROM migration WHERE id=? LIMIT 1').get('xingce-app-options-html-v1') as any
    if (!(optPrev && Number(optPrev.ok))) {
      optionsUpdated = backfillLegacyXingceOptions(db).updated
      recordMigration(db, 'xingce-app-options-html-v1', true, JSON.stringify({ updated: optionsUpdated }))
    }
    let updated = 0
    const prev = db.prepare('SELECT ok FROM migration WHERE id=? LIMIT 1').get(MIG_ID) as any
    if (!(prev && Number(prev.ok))) {
      updated = backfillQuestionImageFlags(db).updated
      recordMigration(db, MIG_ID, true, JSON.stringify({ updated }))
    }
    let danglingPruned = { relations: 0, sources: 0, analyses: 0 }
    const DERIVED_MIG_ID = 'question-derived-integrity-v1'
    const derivedPrev = db.prepare('SELECT ok FROM migration WHERE id=? LIMIT 1').get(DERIVED_MIG_ID) as any
    if (!(derivedPrev && Number(derivedPrev.ok))) {
      danglingPruned = pruneDanglingQuestionDerivatives(db)
      recordMigration(db, DERIVED_MIG_ID, true, JSON.stringify({ status: 'applied', ...danglingPruned }))
    }
    const changed = !!(updated || optionsUpdated || danglingPruned.analyses || danglingPruned.sources || danglingPruned.relations)
    result = { status: changed ? 'applied' : 'already-applied', updated, optionsUpdated, danglingPruned }
    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  }
  terminal = { type: 'done', result }
} catch (e: any) {
  terminal = { type: 'failed', error: String(e?.message || e) }
} finally {
  try { db?.close() } catch { /* 已关闭 */ }
}
try { parentPort?.postMessage(terminal) } catch { /* 父线程已关闭 */ }
