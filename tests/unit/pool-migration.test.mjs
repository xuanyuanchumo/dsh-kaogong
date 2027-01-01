/** /api/pool/migration 诊断聚合：真只读 worker 与原纯读函数同源、未就绪契约、统计边界。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SCHEMA_SQL } from '../../dist/adapters/poolSchema.js'
import { poolMigrationSnapshotWithDb } from '../../dist/server/poolMigration.js'
import { makePoolReadJobs } from '../../dist/server/poolReadJobs.js'

let dir, dbPath, seed = null
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'kg-pool-migration-')); dbPath = join(dir, '.kaogong.db')
  seed = new DatabaseSync(dbPath); seed.exec('PRAGMA journal_mode=WAL;'); seed.exec(SCHEMA_SQL)
  seed.exec('BEGIN')
  const ins = seed.prepare(`INSERT INTO question(canonical_id,qid,source_id,local_key,module,qtype,stem,options,answer,is_placeholder,is_single_choice,updated_at) VALUES(?,?,?,?,?,?,?,?,?,0,1,'t')`)
  const mods = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析', '行测', '申论', '', '综合']
  for (let i = 0; i < 190; i++) {
    const m = mods[i % mods.length]
    ins.run('q:mg:' + i, String(i), 'xingce-app', String(i), m, '单选', '临时诊断题 ' + i, '{"A":"甲","B":"乙"}', 'A')
  }
  seed.prepare('INSERT INTO migration(id,applied_at,ok,detail) VALUES(?,?,?,?)').run('fixture-v1', '2027-01-01T00:00:00.000Z', 1, '{"updated":3}')
  seed.exec('COMMIT')
})
afterAll(() => { try { seed?.close() } catch {}; try { rmSync(dir, { recursive: true, force: true }) } catch {} })

describe('pool migration diagnostics read model', () => {
  it('declares no duplicate module list; empty db returns structured zero coverage and empty ledger not throw', () => {
    const empty = new DatabaseSync(':memory:'); empty.exec(SCHEMA_SQL)
    const e = poolMigrationSnapshotWithDb(empty)
    expect(e.ok).toBe(true); expect(e.migration).toEqual([])
    expect(e.moduleCoverage).toMatchObject({ total: 0, inSixModules: 0, ratio: 0, staleSubjectName: 0, byModule: [] })
    empty.close()
    const src = poolMigrationSnapshotWithDb.toString()
    expect(src).not.toContain('政治理论')
    expect(src).not.toContain('资料分析')
  })

  it('real read-only worker returns same migration ledger & moduleCoverage as same-source snapshot; NOT cached and stop waits real exit', async () => {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const direct = poolMigrationSnapshotWithDb(db)
    expect(direct.migration).toEqual([{ id: 'fixture-v1', appliedAt: '2027-01-01T00:00:00.000Z', ok: true, detail: '{"updated":3}' }])
    const cov = direct.moduleCoverage
    expect(cov.total).toBe(190)
    expect(cov.inSixModules).toBe(114) // 19 each of six real modules; illegal buckets not counted
    expect(cov.ratio).toBeCloseTo(114 / 190, 4)
    expect(cov.staleSubjectName).toBe(19)
    expect(cov.byModule.reduce((s, x) => s + x.count, 0)).toBe(171) // nonempty 9 buckets ×19
    expect(cov.byModule.every(x => Number.isInteger(x.count) && x.count > 0)).toBe(true)
    const jobs = makePoolReadJobs({ getDb: () => db, getDbPath: () => dbPath })
    const r = await jobs.run('poolMigration', {}, { attempts: 1 })
    expect(r.ok).toBe(true)
    expect(r.result).toEqual(direct)
    // 更新仅在提交后可见（新连接事务）：诊断结果不缓存。
    const writer = new DatabaseSync(dbPath); writer.exec('PRAGMA busy_timeout=2000;')
    writer.prepare("INSERT INTO migration(id,applied_at,ok,detail) VALUES('fixture-v2','2027-01-01T00:01:00.000Z',1,'{}')").run()
    writer.close()
    const next = await jobs.run('poolMigration', {}, { attempts: 1 })
    expect(next.ok).toBe(true)
    expect(next.result.migration.map(m => m.id)).toEqual(['fixture-v1', 'fixture-v2'])
    expect((await jobs.close(2000))).toEqual({ timedOut: false, active: 0 })
    expect((await jobs.run('poolMigration', {})).aborted).toBe(true)
    db.close()
  })

  it('unavailable/closed DB is error, not zero-count success; worker failure after job route maps to retryable from API helper', async () => {
    const jobs = makePoolReadJobs({ getDb: () => null, getDbPath: () => '' })
    const missing = await jobs.run('poolMigration', {})
    expect(missing.ok).toBe(false); expect(missing.retryable).toBe(true)
    expect(missing.error).toContain('未就绪')
    await jobs.close(2000)
    // Runtime helper source should have explicit retryable error/未就绪 branches (not fabricate zero values in API).
    const src = poolMigrationSnapshotWithDb.toString()
    expect(src).not.toContain('poolDb(')
  })
})
