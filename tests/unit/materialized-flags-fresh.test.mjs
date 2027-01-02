/**
 * tests/unit/materialized-flags-fresh.test.mjs — 全新库直写源的抽题有效性物化回归（BL-DATA-07）
 *
 * 根因（CI 实证）：新库 DDL 的 is_placeholder / is_single_choice 默认 0；naoku / xingcezhenti
 * 走直接 insQ.run 不写这两列，旧回填只修 IS NULL → 全新库 naoku 27,497 题全部被抽题过滤
 *（source=naoku 返回 0）。修复：直写路径调用 materializeQuestionFlags；已建出的新库由
 * backfillPlaceholderFlags 的一次性迁移 materialized-flags-repair-v1 纠正 DEFAULT 0 错标。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SCHEMA_SQL } from '../../dist/adapters/poolSchema.js'
import { materializeQuestionFlags } from '../../dist/adapters/poolUpsert.js'
import { backfillPlaceholderFlags } from '../../dist/adapters/poolMaintenance.js'

let dir = null
let db = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kg-flags-fresh-'))
  db = new DatabaseSync(join(dir, '.kaogong.db'))
  db.exec(SCHEMA_SQL)
})
afterEach(() => {
  try { db?.close() } catch {}
  db = null
  try { dir && rmSync(dir, { recursive: true, force: true }) } catch {}
})

const ins = (canon, answer, stem = '普通单选题干', options = '{"A":"甲","B":"乙","C":"丙","D":"丁"}') => db.prepare(
  `INSERT INTO question(canonical_id,qid,source_id,local_key,module,stem,options,answer,is_placeholder,is_single_choice)
   VALUES(?,?,?,?,?,?,?,?,0,0)`,
).run(canon, canon, 'naoku', canon, '资料分析', stem, options, answer)

describe('全新库抽题有效性物化（BL-DATA-07）', () => {
  it('materializeQuestionFlags 给直写源补写两列：单字母 A-D 置 is_single_choice=1，多选/空答案/占位保持 0', () => {
    ins('q:single', 'A')
    ins('q:multi', 'ABCD')
    ins('q:empty', '')
    ins('q:ph', '', '粉笔暂未收录本题', '{}')
    materializeQuestionFlags(db, 'q:single', { stem: '普通单选题干', options: '{"A":"甲"}', answer: 'A' })
    materializeQuestionFlags(db, 'q:multi', { stem: '普通单选题干', options: '{"A":"甲"}', answer: 'ABCD' })
    materializeQuestionFlags(db, 'q:empty', { stem: '普通单选题干', options: '{"A":"甲"}', answer: '' })
    materializeQuestionFlags(db, 'q:ph', { stem: '粉笔暂未收录本题', options: '{}', answer: '' })
    const row = (id) => db.prepare('SELECT is_placeholder ph, is_single_choice sc FROM question WHERE canonical_id=?').get(id)
    expect(row('q:single')).toEqual({ ph: 0, sc: 1 })
    expect(row('q:multi')).toEqual({ ph: 0, sc: 0 })
    expect(row('q:empty')).toEqual({ ph: 0, sc: 0 })
    expect(row('q:ph')).toEqual({ ph: 1, sc: 0 })
  })

  it('已有新库错标修复：DEFAULT 0 的可作答行被一次性迁移纠正，二次调用幂等', () => {
    // 模拟「旧代码建出的新库」：全部行默认 0（未经 materialize）
    ins('q:a', 'A'); ins('q:b', 'C'); ins('q:multi', 'ABCD'); ins('q:empty', '')
    const before = db.prepare("SELECT COUNT(*) c FROM question WHERE is_single_choice=1").get().c
    expect(before).toBe(0)
    const rep = backfillPlaceholderFlags(db)
    expect(rep.status).toBe('migrated')
    expect(rep.repaired).toBe(2)
    const after = db.prepare('SELECT canonical_id FROM question WHERE is_single_choice=1 ORDER BY canonical_id').all().map(r => r.canonical_id)
    expect(after).toEqual(['q:a', 'q:b'])
    // 多选/空答案不得被误置 1
    expect(db.prepare("SELECT is_single_choice sc FROM question WHERE canonical_id='q:multi'").get().sc).toBe(0)
    expect(db.prepare("SELECT is_single_choice sc FROM question WHERE canonical_id='q:empty'").get().sc).toBe(0)
    // 幂等：第二次直接 already-done
    const rep2 = backfillPlaceholderFlags(db)
    expect(rep2.status).toBe('already-done')
    expect(rep2.repaired).toBeUndefined()
  })
})
