/**
 * AUDIT-10 迭代 IX 专项：
 * 1) 同源同 canonical 的修订更新答案/题面/解析/内容指纹，跨源仍只填空位，空字段不洗白；
 * 2) lifecycleLog 尾部裁剪（>900KB 大文件不丢最新事件、不写回坏行、行数≤300）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dirs = []
const tmp = (prefix = 'kg-a10-') => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch {} })

describe('AUDIT-10 同源修订与跨源合并', () => {
  it('同 source_id 的 canonical 修订覆盖非空可变字段；不同源不覆盖主行；空入站值保留旧值', async () => {
    const { SCHEMA_SQL } = await import('../../dist/adapters/poolSchema.js')
    const { prepareQuestionUpsert, upsertQuestionBundle, applySameSourceRevision } = await import('../../dist/adapters/poolUpsert.js')
    const DatabaseSync = (await import('node:sqlite')).DatabaseSync
    const db = new DatabaseSync(':memory:'); db.exec(SCHEMA_SQL)
    const ins = prepareQuestionUpsert(db)
    const row = (over) => {
      const base = {
        qid: 'q-test', fp: '', canonicalId: 'q:test', sourceId: 'xingce-app', localKey: '1',
        module: '判断推理', stem: '原始题干', options: '{"A":"甲","B":"乙"}', answer: 'A',
        analysis: '原始解析', contentFp: 'fp-old-0001', updatedAt: '2027-01-01T00:00:00.000Z',
      }
      return { ...base, ...over }
    }
    // 真实写入路径：首次 upsertQuestionBundle 插入，第二次同 source_id + 同 canonical 走修订更新。
    expect(upsertQuestionBundle(ins, row({}), {}, { db }).ok).toBe(true)
    expect(upsertQuestionBundle(ins, row({
      stem: '修订后题干', options: '{"A":"甲","B":"乙"}', answer: 'B', analysis: '修订后解析', contentFp: 'fp-new-0002',
    }), {}, { db }).ok).toBe(true)
    let got = db.prepare('SELECT stem,answer,analysis,content_fp,updated_at FROM question WHERE canonical_id=?').get('q:test')
    expect(got.stem).toBe('修订后题干'); expect(got.answer).toBe('B'); expect(got.analysis).toBe('修订后解析'); expect(got.content_fp).toBe('fp-new-0002')
    // 不同源合并：UPSERT 的只填空位与 applySameSourceRevision 的 source_id 门控都不改主行正文
    expect(upsertQuestionBundle(ins, row({ sourceId: 'gwy-zhenti', stem: '他源题干', answer: 'C', analysis: '他源解析', contentFp: 'fp-other-3' }), {}, { db }).ok).toBe(true)
    expect(applySameSourceRevision(db, 'q:test', 'gwy-zhenti', { stem: '他源题干', answer: 'C', analysis: '他源解析', contentFp: 'fp-other-3' })).toBe(false)
    got = db.prepare('SELECT stem,answer,analysis,source_id FROM question WHERE canonical_id=?').get('q:test')
    expect(got.stem).toBe('修订后题干'); expect(got.answer).toBe('B'); expect(got.source_id).toBe('xingce-app')
    // 同源修订发送空串：通过真实写入路径仍不把已有字段洗白
    expect(upsertQuestionBundle(ins, row({ stem: '', answer: '', analysis: '', contentFp: '' }), {}, { db }).ok).toBe(true)
    got = db.prepare('SELECT stem,answer,analysis,content_fp FROM question WHERE canonical_id=?').get('q:test')
    expect(got.stem).toBe('修订后题干'); expect(got.answer).toBe('B'); expect(got.analysis).toBe('修订后解析'); expect(got.content_fp).toBe('fp-new-0002')
    db.close()
  })
})

describe('AUDIT-10 生命周期日志尾部裁剪', () => {
  it('>900KB 旧日志尾部读取完整行：坏行跳过、保留最新 marker、裁剪后 ≤300 行、无临时文件', async () => {
    const work = tmp('kg-a10-log-'), dir = join(work, 'data'), file = join(dir, 'lifecycle.jsonl')
    mkdirSync(dir, { recursive: true })
    const log = await import('../../dist/server/lifecycleLog.js')
    log.configureLifecycleLog(dir, file)
    log.flushLifecycle(true) // 清掉先前内存 dirty，避免旧代事件混入本文件
    // 写入 2000 行、每行 ~650B 的旧事件（>1.2MB），并故意在尾部混入一条坏 JSON。
    const old = Array.from({ length: 2000 }, (_, i) => JSON.stringify({ ts: new Date(1_700_000_000_000 + i * 1000).toISOString(), event: 'old-event-' + i, pad: 'x'.repeat(560) })).join('\n') + '\n'
    writeFileSync(file, old)
    appendFileSync(file, '{broken json line\n')
    const marker = 'iter9-tail-marker-' + process.pid
    log.logLifecycle(marker)
    // 触发 100 次 append（含上面的 marker 首次 flush 后，再 99 次 force flush）
    for (let i = 0; i < 99; i++) { log.logLifecycle('iter9-trim-driver-' + i); log.flushLifecycle(true) }
    const text = readFileSync(file, 'utf8')
    const lines = text.trim().split('\n').filter(Boolean)
    const parsed = lines.map(l => JSON.parse(l)) // 任何坏行会抛错
    expect(parsed.length).toBeLessThanOrEqual(300)
    expect(parsed.some(e => e.event === marker), '裁剪误丢最新尾部 marker').toBe(true)
    expect(text).not.toContain('已截断')
    expect(existsSync(dir) ? readdirSafe(dir).filter(n => n.includes('.tmp-trim-')).length : 0).toBe(0)
    log.configureLifecycleLog('', '')
  })
})

function readdirSafe(d) { try { return requireFs().readdirSync(d) } catch { return [] } }
import * as nodeFs from 'node:fs'
function requireFs() { return nodeFs }
