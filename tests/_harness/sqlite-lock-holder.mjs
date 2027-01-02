import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
// 测试辅助：在独立线程持 WAL 写锁（模拟后台回填 worker），短暂延时后提交释放。
const db = new DatabaseSync(workerData.dbPath)
try {
  db.exec('PRAGMA busy_timeout=3000;')
  db.exec('BEGIN IMMEDIATE')
  db.prepare('INSERT OR REPLACE INTO kg_tx_probe(k,v) VALUES(?,?)').run('holder', '1')
  parentPort.postMessage('locked')
  setTimeout(() => {
    try {
      db.exec('COMMIT')
      parentPort.postMessage('released')
    } catch (e) {
      parentPort.postMessage('error:' + String(e && e.message || e))
    } finally {
      try { db.close() } catch {}
      process.exit(0)
    }
  }, Number(workerData.holdMs || 180))
} catch (e) {
  parentPort.postMessage('error:' + String(e && e.message || e))
  try { db.close() } catch {}
  process.exit(1)
}
