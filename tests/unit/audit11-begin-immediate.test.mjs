/**
 * AUDIT-11（v1.58.1）回归：WAL 写事务根使用 BEGIN IMMEDIATE，避免读快照升级失败。
 * 真实双连接场景：独立 worker 线程先持写锁（模拟后台回填），主连接进入同步/异步写事务，
 * 读一行后再写。旧 deferred BEGIN 会立即 SQLITE_BUSY；IMMEDIATE 按 busy_timeout 等持锁方
 * 提交后成功，且读改写结果完整。只用临时目录，不触碰真实数据根。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'

const dirs = []
afterEach(() => { for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch {} })

function holdLockInWorker(dbPath, holdMs) {
  const w = new Worker(new URL('../_harness/sqlite-lock-holder.mjs', import.meta.url), { workerData: { dbPath, holdMs } })
  const messages = []
  const locked = new Promise((resolve, reject) => {
    w.once('message', (m) => { messages.push(String(m)); if (m === 'locked') resolve(); else reject(new Error('worker did not lock: ' + String(m))) })
    w.once('error', reject)
    w.once('exit', (code) => { if (!messages.includes('locked')) reject(new Error('lock worker exited early code=' + code)) })
  })
  const done = new Promise((resolve, reject) => {
    w.on('message', (m) => { messages.push(String(m)); if (m === 'released') resolve(messages); if (String(m).startsWith('error:')) reject(new Error(String(m))) })
    w.once('error', reject)
    w.once('exit', (code) => { if (messages.includes('released')) resolve(messages); else if (code !== 0) reject(new Error('lock worker exit code=' + code)) })
  })
  return { locked, done, worker: w }
}

function prepareDb() {
  const dir = mkdtempSync(join(tmpdir(), 'kg-a11-tx-')); dirs.push(dir)
  const dbPath = join(dir, '.kaogong.db')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
  db.exec('CREATE TABLE kg_tx_probe(k TEXT PRIMARY KEY, v TEXT)')
  db.prepare('INSERT INTO kg_tx_probe(k,v) VALUES(?,?)').run('base', 'seed')
  return { db, dbPath }
}

describe('AUDIT-11 WAL 写事务根使用 BEGIN IMMEDIATE', () => {
  it('sync withTx：另一写者持锁时先读后写应等待提交并成功（旧 deferred BEGIN 会立即 SQLITE_BUSY）', async () => {
    const { withTx } = await import('../../dist/adapters/poolWriteQueue.js')
    const { db, dbPath } = prepareDb()
    try {
      const holder = holdLockInWorker(dbPath, 260)
      await holder.locked
      const t0 = Date.now()
      const out = withTx(db, () => {
        // 先读建立读快照，再写；若根事务是 deferred，一旦持锁方提交，此写会立即失败。
        const row = db.prepare('SELECT v FROM kg_tx_probe WHERE k=?').get('base')
        db.prepare('INSERT OR REPLACE INTO kg_tx_probe(k,v) VALUES(?,?)').run('after-read', String(row && row.v || '') + '-updated')
        return String(row && row.v || '')
      })
      const waited = Date.now() - t0
      expect(out).toBe('seed')
      expect(waited).toBeGreaterThanOrEqual(120) // IMMEDIATE 在 BEGIN 处等待持锁方提交
      expect(db.prepare('SELECT v FROM kg_tx_probe WHERE k=?').get('after-read').v).toBe('seed-updated')
      expect(db.prepare('SELECT v FROM kg_tx_probe WHERE k=?').get('holder').v).toBe('1')
      await holder.done
      expect(db.isTransaction).toBe(false)
    } finally { try { db.close() } catch {} }
  })

  it('async withTxAsync：另一写者持锁时先读后写应等待提交并成功，内外嵌套仍原子', async () => {
    const { withTx, withTxAsync } = await import('../../dist/adapters/poolWriteQueue.js')
    const { db, dbPath } = prepareDb()
    try {
      const holder = holdLockInWorker(dbPath, 260)
      await holder.locked
      const t0 = Date.now()
      const out = await withTxAsync(db, async () => {
        const row = db.prepare('SELECT v FROM kg_tx_probe WHERE k=?').get('base')
        await Promise.resolve()
        const inner = withTx(db, () => {
          db.prepare('INSERT OR REPLACE INTO kg_tx_probe(k,v) VALUES(?,?)').run('async-after-read', String(row && row.v || '') + '-nested')
          return 'inner-ok'
        })
        return inner
      })
      const waited = Date.now() - t0
      expect(out).toBe('inner-ok')
      expect(waited).toBeGreaterThanOrEqual(120)
      expect(db.prepare('SELECT v FROM kg_tx_probe WHERE k=?').get('async-after-read').v).toBe('seed-nested')
      await holder.done
      expect(db.isTransaction).toBe(false)
    } finally { try { db.close() } catch {} }
  })

  it('withTx 失败时仍回滚且连接不再残留事务', async () => {
    const { withTx } = await import('../../dist/adapters/poolWriteQueue.js')
    const { db } = prepareDb()
    try {
      expect(() => withTx(db, () => {
        db.prepare('INSERT OR REPLACE INTO kg_tx_probe(k,v) VALUES(?,?)').run('rolled', 'x')
        throw new Error('forced rollback')
      })).toThrow('forced rollback')
      expect(db.prepare('SELECT COUNT(*) c FROM kg_tx_probe WHERE k=?').get('rolled').c).toBe(0)
      expect(db.isTransaction).toBe(false)
      expect(withTx(db, () => db.prepare('SELECT COUNT(*) c FROM kg_tx_probe').get().c)).toBeGreaterThan(0)
    } finally { try { db.close() } catch {} }
  })
})
