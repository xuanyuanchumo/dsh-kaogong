/**
 * poolTopicsWorker.ts —— /api/topics 首次全库聚合的只读 worker 入口。
 * 独立只读连接上执行既有 poolTopicsPayloadWithDb（不复制 SQL/文案），先关连接再交付结果。
 */
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { poolTopicsPayloadWithDb } from './poolTopics.js'

let db: any = null
let terminal: any = null
try {
  db = new DatabaseSync(String(workerData?.dbPath || ''), { readOnly: true })
  try { db.exec('PRAGMA busy_timeout=1500;') } catch { /* 尽力等待 */ }
  try { db.exec('BEGIN') } catch { /* 尽力只读快照 */ }
  const payload = poolTopicsPayloadWithDb(db)
  try { db.exec('ROLLBACK') } catch { /* 只读事务结束 */ }
  terminal = { type: 'done', payload }
} catch (e: any) {
  terminal = { type: 'failed', error: String((e && e.message) || e) }
} finally {
  try { db?.close() } catch { /* 已关闭 */ }
}
try { parentPort?.postMessage(terminal) } catch { /* 父线程已关闭 */ }
