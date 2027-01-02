/**
 * tests/unit/mirror-columns.test.mjs —— 整本镜像不得洗掉增强列（BL-ALGO-02）
 *
 * ── 为什么需要这个文件 ──
 * `mirrorProgressToDb` 原是「`DELETE` 全删 + 全量 `INSERT`」。而 JSON 快照里**没有**
 * `lapses / last_result / dims / first_at` 这些「只有库侧写口（单条 upsert）才产生」的列，
 * 重插时一律写成 `0 / '' / NULL / lastAt` → **增强列被下一次 saveProgress 抹平**。
 *
 * 生产库实证（2026-12-20，185 行）：
 *   · `lapses > 0` = **0 行**、`last_result` 非空 = **0 行**、`dims` 非空 = **0 行**
 *   · `first_at = last_at` = **184/185**
 *   · 但 `box≥3` 有 15 行、`study_event` 里 `promoted` 5 条 / `mastered` 3 条
 *     → 证明 upsert **确实写过**这些字段，随后被镜像洗掉。
 *
 * 用户后果：白盒的遗忘曲线 / 漏了几次 / 首次入本时间 / 按考点诊断**全部恒为 0**，
 * 同一题的 `lapses` 永远回到 0——无法区分「错 1 次」与「错 8 次」。
 *
 * ── 本文件用真实内存 SQLite 做 round-trip 验证（不是文本断言）──
 *
 * 运行：npx vitest run tests/unit/mirror-columns.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readFamily } from '../_harness/src-scan.mjs'

/**
 * poolDb 职责族源码（BL-SPLIT-01 后原 poolDb.ts 已按职责拆成 8 个文件）。
 * 静态守卫的意图是「这个存储层里有没有某段实现」，与「它写在哪个文件」无关——
 * 写死单一路径会在每次拆分后假红，而假红会训练人忽略门禁。
 * 族定义见 tests/_harness/src-scan.mjs 的 FAMILIES.poolDb（单一事实源）。
 */
const readPdbFamily = () => readFamily('poolDb')

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/* ══ 静态：镜像必须是纯增量 UPSERT，不得按快照缺席删除 ══ */

test('MIRROR-01 镜像用 ON CONFLICT UPSERT（不是 DELETE 全删 + 全量 INSERT）', () => {
  const src = stripComments(readPdbFamily())
  const idx = src.indexOf('export function mirrorProgressToDb')
  expect(idx).toBeGreaterThan(-1)
  const body = src.slice(idx, idx + 6000)
  expect(/ON CONFLICT\(ws,\s*sig\) DO UPDATE SET/.test(body), '镜像未用 UPSERT（增强列会被洗掉）').toBe(true)
  // 负向：不得在插入前无条件全删（那会把库侧独有列一起删掉）
  expect(/DELETE FROM wrong_book WHERE ws=\?`\)\s*\n\s*del\.run/.test(body), '仍先整本全删（增强列必被冲掉）').toBe(false)
  // JSON 快照缺席不能证明用户删除（库优先读，后台/旧快照可能不含库独有行）。
  // 显式删除走 /api/wrong/remove，镜像不得按差集删除。
  expect(/NOT IN \(\$\{placeholders\}\)/.test(body), '镜像按快照差集删除会抹掉库内独有错题').toBe(false)
})

test('MIRROR-02 UPSERT 必须用 COALESCE 保住库侧增强列', () => {
  const src = stripComments(readPdbFamily())
  const idx = src.indexOf('ON CONFLICT(ws, sig) DO UPDATE SET')
  const seg = src.slice(idx, idx + 1600)
  // 这些列只能来自库侧单条 upsert，JSON 没有 → 必须 COALESCE(新值, 旧值) 或保留旧值
  for (const col of ['canonical_id', 'kadian', 'dims', 'last_result', 'origin_batch']) {
    expect(new RegExp(col + '=COALESCE\\(').test(seg), col + ' 未用 COALESCE（会被 JSON 的空值覆盖）').toBe(true)
  }
  // first_at 必须保留旧值优先（首次入本时间不可被后写覆盖）
  expect(/first_at=COALESCE\(wrong_book\.first_at/.test(seg), 'first_at 未优先保留旧值').toBe(true)
  // lapses 必须取最大值（单调不减，绝不能被回退成 0）
  expect(/lapses=MAX\(/.test(seg), 'lapses 未取 MAX（会被回退成 0，无法区分错 1 次与错 8 次）').toBe(true)
})

/* ══ 行为：真实 SQLite round-trip ══ */

/** 建与生产同形的内存库（wrong_book + user_kv —— 镜像后半段也写 user_kv，
 *  缺表会让整个事务 ROLLBACK，导致「wrongRows 有值但 rows=0」的假象） */
async function makeDb() {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE wrong_book(
    ws TEXT NOT NULL, sig TEXT NOT NULL, module TEXT, type TEXT, stem TEXT, options TEXT,
    correct_answer TEXT, analysis TEXT, wrong_count INTEGER, box INTEGER, consecutive INTEGER,
    mastered INTEGER, last_at INTEGER, source TEXT, exam TEXT, year TEXT, paper_file TEXT,
    group_material TEXT, group_material_no INTEGER, updated_at TEXT,
    canonical_id TEXT, kadian TEXT, dims TEXT, first_at INTEGER, lapses INTEGER,
    srs_due_at INTEGER, last_result TEXT, historical INTEGER, origin_batch TEXT,
    PRIMARY KEY(ws, sig))`)
  db.exec(`CREATE TABLE user_kv(
    ws TEXT NOT NULL, domain TEXT NOT NULL, k TEXT NOT NULL, v TEXT, updated_at TEXT,
    PRIMARY KEY(ws, domain, k))`)
  return db
}

test('MIRROR-03 真实 round-trip：镜像后 lapses/last_result/dims/first_at 不丢', async () => {
  const db = await makeDb()
  const M = await import('../../dist/adapters/poolDb.js')
  // ① 先由「单条 upsert 风格」写入带增强列的行（模拟答过错题后的库侧状态）
  db.prepare(`INSERT INTO wrong_book(ws,sig,module,stem,box,consecutive,mastered,last_at,
      canonical_id,kadian,dims,first_at,lapses,srs_due_at,last_result,historical)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'ws1', 'sig1', '判断推理', '题干', 3, 1, 0, 1000,
    'q:abc', '图形推理', '{"kadian":"图形推理"}', 500, 7, 2000, 'wrong', 0)

  // ② 再走整本镜像：JSON 快照里**没有**增强列（真实形态）
  const progress = {
    wrongBook: [{ sig: 'sig1', module: '判断推理', stem: '题干', box: 3, consecutive: 1, mastered: false, lastAt: 1000, wrongCount: 2 }],
  }
  M.mirrorProgressToDb(db, 'ws1', progress)

  const row = db.prepare('SELECT * FROM wrong_book WHERE ws=? AND sig=?').get('ws1', 'sig1')
  expect(row, '镜像后行丢失').toBeTruthy()
  expect(row.lapses, 'lapses 被镜像洗掉（应保留 7）').toBe(7)
  expect(row.last_result, 'last_result 被洗掉').toBe('wrong')
  expect(row.dims, 'dims 被洗掉').toBe('{"kadian":"图形推理"}')
  expect(row.first_at, 'first_at 被洗掉（应保留 500）').toBe(500)
  expect(row.canonical_id, 'canonical_id 被洗掉').toBe('q:abc')
  expect(row.kadian, 'kadian 被洗掉').toBe('图形推理')
  // JSON 权威的字段仍要更新
  expect(row.wrong_count).toBe(2)
  expect(row.box).toBe(3)
})

test('MIRROR-04 真实 round-trip：快照缺席不删库内独有错题；显式删除只删目标', async () => {
  const db = await makeDb()
  const M = await import('../../dist/adapters/poolDb.js')
  M.mirrorProgressToDb(db, 'ws1', { wrongBook: [
    { sig: 'a', module: 'm', stem: 'A', box: 1, lastAt: 1 },
    { sig: 'b', module: 'm', stem: 'B', box: 1, lastAt: 1 },
  ] })
  expect(db.prepare('SELECT COUNT(*) c FROM wrong_book WHERE ws=?').get('ws1').c).toBe(2)
  // 旧/缩减 JSON 快照未包含 b：镜像只能增量，不得删除库内独有行
  M.mirrorProgressToDb(db, 'ws1', { wrongBook: [{ sig: 'a', module: 'm', stem: 'A', box: 1, lastAt: 1 }] })
  const sigs = db.prepare('SELECT sig FROM wrong_book WHERE ws=? ORDER BY sig').all('ws1').map(r => r.sig)
  expect(sigs, '未在 JSON 出现的库内独有错题被误删').toEqual(['a', 'b'])
  // 显式移除（API 路径）才删除目标，其它行不动。
  // 显式移除（单位级等价 DB 语句；HTTP 端点同语义经写队列顺序执行）
  db.prepare('DELETE FROM wrong_book WHERE ws=? AND sig=?').run('ws1', 'b')
  expect(db.prepare('SELECT sig FROM wrong_book WHERE ws=? ORDER BY sig').all('ws1').map(r => r.sig)).toEqual(['a'])
})

test('MIRROR-05 其他工作区的行不受影响（ws 隔离）', async () => {
  const db = await makeDb()
  const M = await import('../../dist/adapters/poolDb.js')
  M.mirrorProgressToDb(db, 'wsA', { wrongBook: [{ sig: 'x', module: 'm', stem: 'X', box: 1, lastAt: 1 }] })
  M.mirrorProgressToDb(db, 'wsB', { wrongBook: [{ sig: 'y', module: 'm', stem: 'Y', box: 1, lastAt: 1 }] })
  M.mirrorProgressToDb(db, 'wsA', { wrongBook: [] })   // wsA 快照为空：镜像不推断删除
  expect(db.prepare('SELECT COUNT(*) c FROM wrong_book WHERE ws=?').get('wsA').c).toBe(1)
  expect(db.prepare('SELECT COUNT(*) c FROM wrong_book WHERE ws=?').get('wsB').c, 'wsB 被误删').toBe(1)
})
