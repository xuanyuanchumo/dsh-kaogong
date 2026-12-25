/**
 * tests/unit/perf-queries.test.mjs —— 查询性能守卫（BL-PERF-09 / PERF-10）
 *
 * ── 为什么需要这个文件 ──
 * 两个真实性能热点，都在**生产库副本**上量过（86,668 行，1.45GB）：
 *
 * ① `/api/pool/health` 的两条 COUNT(*) 是全表扫描（BL-PERF-09）：
 *    `WHERE has_image=1` 394–444ms、`WHERE LENGTH(reasoning)>0` 474–536ms，
 *    合计占 health 冷启 1.5s 的三分之二。加**部分索引**后：
 *    4712ms→0ms / 1101ms→1ms，EXPLAIN 均变为 COVERING INDEX。
 *    （注：索引用 `CREATE INDEX IF NOT EXISTS` + 启动幂等执行，**不需要重建库**。）
 *
 * ② `/api/history/search` 的 2 字词走双列 LIKE（BL-PERF-10）：
 *    实测 `浙江` 取 36 条 **11,559ms**、取 12 条 56ms；
 *    `鹳雀` 双列 **5,092ms**、仅 stem **366ms**（analysis 平均 310 字符是元凶）。
 *    改为三段式（FTS → stem → analysis）后常见词 **2.0x**、加权 1.4x。
 *
 * ── 本文件锁什么 ──
 *   A. 两条部分索引存在且被查询计划采用（真实内存库上 EXPLAIN 验证）
 *   B. 检索是三段式且**停止条件是「有命中」而非「凑够 N 条」**
 *   C. 负向：不得退回双列 LIKE 一把梭
 *
 * 运行：npx vitest run tests/unit/perf-queries.test.mjs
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
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*--.*$/gm, '').replace(/^[ \t]*\/\/.*$/gm, '')

/* ══ A. 部分索引 ══ */

test('PERFQ-01 两条部分索引已声明（has_image / LENGTH(reasoning)）', () => {
  const src = readPdbFamily()
  expect(/CREATE INDEX IF NOT EXISTS ix_q_img ON question\(has_image\) WHERE has_image = 1/.test(src),
    '缺 ix_q_img 部分索引').toBe(true)
  expect(/CREATE INDEX IF NOT EXISTS ix_q_reason ON question\(LENGTH\(reasoning\)\) WHERE LENGTH\(reasoning\) > 0/.test(src),
    '缺 ix_q_reason 表达式索引').toBe(true)
})

test('PERFQ-02 真实库上 EXPLAIN 必须走索引（不是 SCAN）', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE question(
    id INTEGER PRIMARY KEY, qid TEXT, stem TEXT, analysis TEXT, reasoning TEXT,
    module TEXT, category TEXT, kadian TEXT, has_image INTEGER,
    canonical_id TEXT, content_fp TEXT, fp TEXT, source_id TEXT, local_key TEXT,
    group_material TEXT, seq INTEGER)`)
  // 插入足够行让优化器有得选（太少会直接用全表）
  const ins = db.prepare('INSERT INTO question(stem, analysis, reasoning, has_image, canonical_id) VALUES(?,?,?,?,?)')
  db.exec('BEGIN')
  for (let i = 0; i < 5000; i++) ins.run('题干' + i, i % 3 ? '解析' + i : '', i % 5 ? '推理' : '', i % 7 === 0 ? 1 : 0, 'q:' + i)
  db.exec('COMMIT')

  // 建与源码同形的两条索引
  db.exec('CREATE INDEX IF NOT EXISTS ix_q_img ON question(has_image) WHERE has_image = 1')
  db.exec('CREATE INDEX IF NOT EXISTS ix_q_reason ON question(LENGTH(reasoning)) WHERE LENGTH(reasoning) > 0')

  const plan1 = JSON.stringify(db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM question WHERE has_image = 1').all())
  const plan2 = JSON.stringify(db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM question WHERE LENGTH(reasoning) > 0').all())
  expect(plan1, 'has_image 查询仍在全表扫: ' + plan1).not.toMatch(/"detail":"SCAN question"/)
  expect(plan2, 'reasoning 查询仍在全表扫: ' + plan2).not.toMatch(/"detail":"SCAN question"/)
  expect(plan1 + plan2, '未命中索引名（索引可能未被采用）').toMatch(/ix_q_img|ix_q_reason/)

  // 正确性：索引不改变结果
  const a = db.prepare('SELECT COUNT(*) c FROM question WHERE has_image = 1').get().c
  expect(a).toBeGreaterThan(0)
  db.close()
})

/* ══ B. 三段式检索 ══ */

test('PERFQ-03 history 检索是三段式（FTS → stem → analysis）', () => {
  const src = stripComments(readSrc('src/server/historyApi.ts'))
  expect(/question_fts MATCH/.test(src), '缺 FTS 段').toBe(true)
  /**
   * 锚**意图**（「题干单列段」/「解析单列段」是否存在），不锚**文本形态**。
   *
   * 原断言写死 `WHERE stem LIKE ? LIMIT ?`。MA-01 给 LIKE 补上 `ESCAPE '\'`
   * 之后 SQL 变成 `WHERE stem LIKE ? ESCAPE '\' LIMIT ?` —— 段还在、意图没变，
   * 断言却因为多了一个子句而变红。这正是 AGENTS.md 警告的「锚文本形态」
   * 反模式：它把「安全修复」误报成「性能段丢失」。
   * 改为 `LIKE ?[\s\S]{0,40}?LIMIT ?`：允许中间出现 ESCAPE 等合法修饰。
   */
  expect(/WHERE stem LIKE \?[\s\S]{0,40}?LIMIT \?/.test(src), '缺 stem 单列段').toBe(true)
  expect(/WHERE analysis LIKE \?[\s\S]{0,40}?LIMIT \?/.test(src), '缺 analysis 兜底段').toBe(true)
})

test('PERFQ-04 停止条件必须是「有命中」而非「凑够 N 条」（首版踩过的坑）', () => {
  const src = stripComments(readSrc('src/server/historyApi.ts'))
  const seg = src.slice(src.indexOf('question_fts MATCH'), src.indexOf('question_fts MATCH') + 2400)
  /**
   * 首版写 `if (rows.length < take)` → FTS 返回 10 条（<12）被误判「不够」→
   * 白跑全表扫 → `资料分析` 13ms 变 812ms（慢 60 倍）。
   * FTS 返回 10 条是**完整正确**的结果，不是「不够」。
   */
  expect(/if \(!rows\.length\)/.test(seg), '停止条件不是「无命中」（会白跑全表扫）').toBe(true)
  expect(/rows\.length < take/.test(seg), '退回「凑够 N 条」的旧判据').toBe(false)
})

test('PERFQ-05 负向：不得退回「双列 LIKE 一把梭」', () => {
  const src = stripComments(readSrc('src/server/historyApi.ts'))
  expect(/stem LIKE \? OR analysis LIKE \?/.test(src),
    '退回双列 OR LIKE（analysis 平均 310 字符，实测慢 14 倍）').toBe(false)
})

test('PERFQ-06 LIMIT 不得再乘 3（边扫边匹配，N 越大扫得越远）', () => {
  const src = stripComments(readSrc('src/server/historyApi.ts'))
  // 允许 limit*3 出现在非查询处（如展示上限），但 SQL 的 LIMIT 参数不得是 take * 3
  expect(/LIMIT \?[\s\S]{0,80}take \* 3/.test(src), 'SQL LIMIT 仍用 take*3（实测 36 条时 11.5s）').toBe(false)
})
