/** 统一池检索契约：limit 有界默认、实际引擎/降级可解释、FTS 异常安全、只读 worker 同源。 */
import { describe, it, expect, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SCHEMA_SQL } from '../../dist/adapters/poolSchema.js'
import { handlePoolSearch } from '../../dist/server/poolSearch.js'
import { errFields } from '../../dist/shared/errors.js'
import { makePoolReadJobs } from '../../dist/server/poolReadJobs.js'

const dirs = []
let db = null
let dbPath = ''
function setup(n = 12) {
  const dir = mkdtempSync(join(tmpdir(), 'kg-pool-search-')); dirs.push(dir); dbPath = join(dir, '.kaogong.db')
  db = new DatabaseSync(dbPath); db.exec('PRAGMA journal_mode=WAL;'); db.exec(SCHEMA_SQL)
  const ins = db.prepare(`INSERT INTO question(canonical_id,qid,source_id,local_key,module,stem,options,answer,analysis,paper,region,year,is_placeholder,is_single_choice,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,1,'t')`)
  for (let i = 0; i < n; i++) {
    const src = i % 3 === 0 ? 'naoku' : i % 3 === 1 ? 'xingce-app' : 'gwy-zhenti'
    ins.run('q:s:' + i, String(i), src, String(i), '资料分析', `临时增长率检索样本 ${i}${i === 2 ? ' 含百分号 % 和下滑 _ 明示' : ''}`, '{"A":"甲","B":"乙"}', 'A', '解析样本', 'fixture', '国考', '2026')
  }
  // FTS5 external-content 表由真实 DDL 建好；测试夹具用 FTS5 官方 rebuild 指令同步索引（同生产重建）。
  db.exec("INSERT INTO question_fts(question_fts) VALUES('rebuild')")
}
const search = (params, conn = db, rebuilding = false) => handlePoolSearch({ isRebuilding: () => rebuilding, withReadConnAsync: async fn => fn(conn), errFields }, { params: new URLSearchParams(params) })
afterEach(() => { try { db?.close() } catch {} ; db = null; for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch {} })

describe('pool search bounded honest retrieval', () => {
  it('limit sanitizes invalid/zero/negative/overflow without NaN/throws; empty query returns empty structured response', async () => {
    setup(12)
    const bad = await search({ q: '增长率', limit: 'bad' })
    expect(bad.error).toBeUndefined()
    expect(bad.count).toBe(12)
    expect(bad.results.length).toBeLessThanOrEqual(20) // default 20, seed fewer
    expect(bad.results.every(r => r.canonicalId && r.sources.length === 1)).toBe(true)
    expect((await search({ q: '增长率', limit: '0' })).results).toHaveLength(1)
    expect((await search({ q: '增长率', limit: '-3' })).results).toHaveLength(1)
    expect((await search({ q: '增长率' })).count).toBe(12)
    // 超过 50: only count bound visible with 12 seed, ensure parsing doesn't pass arbitrary huge param.
    expect((await search({ q: '增长率', limit: '9999999999999999999999' })).results).toHaveLength(12)
    expect(await search({ q: '   ', limit: '3' })).toEqual({ results: [], count: 0, query: '' })
  })

  it('reports actual engine: FTS on hits; LIKE fallback on short/zero hits; no false FTS claim for longer query', async () => {
    setup(12)
    const hit = await search({ q: '增长率', limit: '5' })
    expect(hit.results.length).toBeGreaterThan(0)
    expect(hit.engine).toBe('fts5-trigram')
    expect(hit.ftsDegraded).toBeUndefined()
    const short = await search({ q: '增长', limit: '5' })
    expect(short.count).toBeGreaterThan(0)
    expect(short.engine).toBe('like-fallback')
    const zero = await search({ q: '绝不存在xyz', limit: '5' })
    expect(zero.count).toBe(0); expect(zero.engine).toBe('like-fallback'); expect(zero.ftsDegraded).toBeUndefined()
    expect(hit.results.every(r => String(r.stem).includes('增长率'))).toBe(true)
  })

  it('FTS syntax error or unavailable index degrades to escaped LIKE with ftsDegraded flag; wildcard %/_ not full-table match', async () => {
    setup(12)
    const badSyntax = await search({ q: '增长率 OR', limit: '5' })
    // No literal "增长率 OR" in any seed so LIKE returns empty; still a truthful degraded result, not 500.
    expect(badSyntax.count).toBe(0); expect(badSyntax.engine).toBe('like-fallback'); expect(badSyntax.ftsDegraded).toBe(true)
    const ftsMissing = new DatabaseSync(':memory:')
    ftsMissing.exec("CREATE TABLE question(canonical_id TEXT,qid TEXT,source_id TEXT,module TEXT,category TEXT,kadian TEXT,stem TEXT,analysis TEXT,paper TEXT,region TEXT,year TEXT)")
    ftsMissing.prepare('INSERT INTO question(canonical_id,source_id,stem,analysis) VALUES(?,?,?,?)').run('q:x', 'naoku', '短词 增长率 OR 明示', '')
    const deg = await search({ q: '增长率 OR', limit: '5' }, ftsMissing)
    expect(deg.ftsDegraded).toBe(true); expect(deg.engine).toBe('like-fallback'); expect(deg.results).toHaveLength(1)
    ftsMissing.close()
    const percent = await search({ q: '%', limit: '12' })
    expect(percent.engine).toBe('like-fallback')
    expect(percent.results.map(r => r.canonicalId)).toEqual(['q:s:2']) // only literal % row, not all 12 rows.
    const underscore = await search({ q: '_', limit: '12' })
    expect(underscore.results.map(r => r.canonicalId)).toEqual(['q:s:2'])
  })

  it('poolSearch worker is real read-only with same result as direct handler, close reclaims owner; unavailable db not worker success', async () => {
    setup(30)
    db.close(); db = null
    const ro = new DatabaseSync(dbPath, { readOnly: true })
    const jobs = makePoolReadJobs({ getDb: () => ro, getDbPath: () => dbPath })
    const direct = await search({ q: '增长率', limit: '7' }, ro)
    const via = await jobs.run('poolSearch', { params: { q: '增长率', limit: '7' } }, { attempts: 1 })
    expect(via.ok).toBe(true)
    expect(via.result.results).toEqual(direct.results)
    expect(via.result.count).toBe(7); expect(via.result.engine).toBe(direct.engine)
    expect(via.result.sources).toEqual(direct.sources)
    const malformed = await jobs.run('poolSearch', { params: { q: '增长率', limit: 'bad' } }, { attempts: 1 })
    expect(malformed.ok).toBe(true); expect(malformed.result.results).toHaveLength(20)
    expect((await jobs.close(2000))).toEqual({ timedOut: false, active: 0 })
    expect((await jobs.run('poolSearch', { params: { q: '增长率' } })).aborted).toBe(true)
    ro.close()
  })
})
