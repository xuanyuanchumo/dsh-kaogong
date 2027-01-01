/**
 * 统一池统计/健康快照 worker：冷查询在大库上需扫描数十万行，放主线程会阻塞
 * 桌面更新控制通道（update-tasks / shutdown）。worker 用只读连接计算后一次回传，
 * 主线程只做缓存与投影，零同步重查询。
 */
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { poolStats, getMeta, poolDbBytes } from '../adapters/poolDb.js'
import { poolHealth } from './poolObservability.js'

function main(): void {
  let db: any = null
  let terminal: any = null
  try {
    const dataDir = String(workerData?.dataDir || '')
    const dbPath = String(workerData?.dbPath || '')
    db = new DatabaseSync(dbPath, { readOnly: true })
    try { db.exec('PRAGMA busy_timeout=1000;') } catch { /* 只读快照尽力等锁 */ }
    // 同一只读事务内取统计与健康，保证两份投影来自同一个 WAL 快照（写入不会夹在两组查询之间）。
    try { db.exec('BEGIN') } catch { /* 极旧引擎/只读限制：仍尽力返回两份独立查询 */ }
    const builtAt = getMeta(db, 'built_at')
    const stats = poolStats(db)
    const health = poolHealth(db, { bytes: poolDbBytes(dataDir), path: dbPath, builtAt })
    try { db.exec('ROLLBACK') } catch { /* 读事务结束/无活动事务 */ }
    terminal = { type: 'done', stats, health, builtAt }
  } catch (error: any) {
    terminal = { type: 'failed', error: String(error?.message || error) }
  } finally {
    // 先关自己的只读连接，再交付结果；主线程收到 done 发起 terminate 时不再有未关闭句柄。
    try { db?.close() } catch { /* 已关闭 */ }
  }
  try { parentPort?.postMessage(terminal) } catch { /* 父线程已退出 */ }
}

main()
