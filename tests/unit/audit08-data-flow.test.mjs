/**
 * AUDIT-08 数据流向闭环专项：投影原子校验、跨源指纹、悬空派生清理、
 * 补录身份/撤销不误删在线错题、显式移除写队列与不完整 POST 拒绝。
 * 全部只使用系统临时目录与自有 HTTP 端口，不触碰真实用户数据根。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { ensureNaokuDb, naokuSourceFingerprint } from '../../dist/adapters/naoku.js'
import { contentFingerprint } from '../../dist/adapters/poolDb.js'
import { pruneDanglingQuestionDerivatives } from '../../dist/adapters/poolMaintenance.js'
import { SCHEMA_SQL } from '../../dist/adapters/poolSchema.js'

const dirs = []
const tmp = (prefix = 'kg-a08-') => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch {} })

function makeSqlite(path, filler = 'hello') {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE t(v TEXT)')
  db.prepare('INSERT INTO t(v) VALUES(?)').run(filler)
  db.close()
  return readFileSync(path)
}

function seedParts(root, dataDir, filler = 'hello', split = 2) {
  const src = join(root, 'GongkaoNaoku'); mkdirSync(src, { recursive: true })
  const buf = makeSqlite(join(dataDir, '.seed.db'), filler)
  for (let i = 0; i < split; i++) {
    const start = Math.floor(buf.length * i / split), end = Math.floor(buf.length * (i + 1) / split)
    writeFileSync(join(src, `kaogong.db.part-${String(i).padStart(2, '0')}`), buf.subarray(start, end))
  }
  return buf
}

describe('AUDIT-08 摄入投影与指纹', () => {
  it('naoku 分片原子合并、来源指纹非空、损坏可恢复且上游更新会换指纹', () => {
    const work = tmp(), root = join(work, 'repos'), data = join(work, 'data'); mkdirSync(data, { recursive: true })
    const original = seedParts(root, data, 'first-content')
    const target = ensureNaokuDb(root, data)
    expect(target).toBe(join(data, '.naoku.db'))
    const merged = readFileSync(target)
    expect(Buffer.compare(merged, original)).toBe(0)
    const fp1 = naokuSourceFingerprint(root, data)
    expect(fp1).toMatch(/^parts:[a-f0-9]{64}$/)
    // 输入未变 + sidecar 匹配时复用同一投影
    expect(ensureNaokuDb(root, data)).toBe(target)
    // 目标损坏（同尺寸截断/覆写头）后再次 ensure 必须重建，不能复用坏投影
    truncateSync(target, 64)
    expect(ensureNaokuDb(root, data)).toBe(target)
    expect(Buffer.compare(readFileSync(target), original)).toBe(0)
    // 上游内容变化 → 指纹变化并重建投影
    writeFileSync(join(root, 'GongkaoNaoku', 'kaogong.db.part-00'), makeSqlite(join(work, 'new.db'), 'second-content'))
    const fp2 = naokuSourceFingerprint(root, data)
    expect(fp2).not.toBe(fp1)
    ensureNaokuDb(root, data)
    expect(readFileSync(target).includes(Buffer.from('second-content'))).toBe(true)
  })

  it('contentFingerprint：naoku 富数组/对象/xingce-app label+text 同题等价，不同图仍区分', () => {
    const stem = '请从所给四个选项中，选择最合适的一个填入问号处，使之呈现一定规律性'
    const naoku = [
      { key: 'A', label: '甲', html: '甲选项正文', is_answer: false },
      { key: 'B', label: '乙', html: '乙选项正文', is_answer: true },
    ]
    const xingceApp = [
      { label: 'A', text: '甲选项正文', is_correct: false },
      { label: 'B', text: '乙选项正文', is_correct: true },
    ]
    const object = { A: '甲选项正文', B: '乙选项正文' }
    const fpN = contentFingerprint(stem, naoku), fpX = contentFingerprint(stem, xingceApp), fpO = contentFingerprint(stem, object)
    expect(fpN).toHaveLength(24)
    expect(fpX).toBe(fpN)
    expect(fpO).toBe(fpN)
    const imgA = stem + '<p><img src="a/111.webp"></p>'
    const imgB = stem + '<p><img src="a/222.webp"></p>'
    const kgA = stem + '【图:kgimg://a/111.webp】'
    expect(contentFingerprint(imgA, naoku)).toBe(contentFingerprint(kgA, naoku))
    expect(contentFingerprint(imgA, naoku)).not.toBe(contentFingerprint(imgB, naoku))
    expect(contentFingerprint(imgA, naoku)).not.toBe(contentFingerprint(imgA, { ...object, B: '不同选项' }))
  })

  it('悬空派生引用清理只删不存在的题目标，合法引用与用户态不动，幂等', () => {
    const db = new DatabaseSync(':memory:'); db.exec(SCHEMA_SQL)
    db.prepare("INSERT INTO question(canonical_id,stem) VALUES('q:keep','有效题')").run()
    db.prepare("INSERT INTO relation(rel_type,src_kind,src_id,dst_kind,dst_id,weight,evidence) VALUES('RELATED_TO','question','q:keep','question','q:ghost',1,'')").run()
    db.prepare("INSERT INTO relation(rel_type,src_kind,src_id,dst_kind,dst_id,weight,evidence) VALUES('BELONGS_TO','question','q:keep','kadian','有效考点',1,'')").run()
    db.prepare("INSERT INTO question_source(canonical_id,source_id,local_key) VALUES('q:keep','naoku','k1'),('q:ghost','naoku','k2')").run()
    db.prepare("INSERT INTO question_analysis(canonical_id,source_id,local_key,analysis,answer,at) VALUES('q:keep','naoku','k1','ok','A',''),('q:ghost','naoku','k2','ghost','A','')").run()
    db.prepare("INSERT INTO wrong_book(ws,sig,stem) VALUES('u','s','用户态保留')").run()
    const first = pruneDanglingQuestionDerivatives(db)
    expect(first).toEqual({ relations: 1, sources: 1, analyses: 1 })
    expect(pruneDanglingQuestionDerivatives(db)).toEqual({ relations: 0, sources: 0, analyses: 0 })
    // 指向不存在题目的 RELATED_TO 已清；指向合法知识点词表的 BELONGS_TO 保留。
    expect(db.prepare("SELECT COUNT(*) c FROM relation WHERE src_kind='question' AND src_id='q:keep'").get().c).toBe(1)
    expect(db.prepare("SELECT COUNT(*) c FROM relation WHERE src_id='q:keep' AND dst_id='q:ghost'").get().c).toBe(0)
    expect(db.prepare("SELECT COUNT(*) c FROM relation WHERE src_id='q:keep' AND dst_id='有效考点'").get().c).toBe(1)
    expect(db.prepare("SELECT COUNT(*) c FROM question_source WHERE canonical_id='q:keep'").get().c).toBe(1)
    expect(db.prepare("SELECT COUNT(*) c FROM wrong_book WHERE ws='u'").get().c).toBe(1)
    db.close()
  })
})

describe('AUDIT-08 补录可撤销与身份', () => {
  it('服务端重算 contentSig 拒绝伪造/冲突，同前缀长题不误合并；撤销仅删历史，不删在线答错留下的错题', async () => {
    const work = tmp(), dir = join(work, 'data'); mkdirSync(dir, { recursive: true })
    const pool = await import('../../dist/adapters/poolDb.js')
    const ws = await import('../../dist/server/ws.js')
    const hist = await import('../../dist/server/historyApi.js')
    const srs = await import('../../dist/server/srs.js')
    const opened = await pool.openPoolDb(dir); expect(opened.db).toBeTruthy()
    const store = ws.makeWsStore(join(dir, 'progress'))
    const api = hist.makeHistoryApi({ store, repoRoot: work, dataCtx: { repoRoot: work, dataDir: dir } })
    const base = '请根据以下材料回答：' + '很长的相同模板前缀'.repeat(15)
    const q1 = { stem: base + '尾部甲', options: { A: '甲1', B: '乙1' }, correctAnswer: 'A', module: '判断推理', analysis: '解析' }
    const q2 = { stem: base + '尾部乙', options: { A: '甲2', B: '乙2' }, correctAnswer: 'B', module: '判断推理', analysis: '解析' }
    const sig1 = srs.questionSig(q1), sig2 = srs.questionSig(q2)
    expect(sig1).not.toBe(sig2)
    try {
      expect(api.addEntries({ entries: [{ contentSig: 'forged-signature', question: q1, result: 'right' }] }, 'ws-a').rejected).toHaveLength(1)
      const r = api.addEntries({ entries: [{ contentSig: sig1, question: q1, result: 'wrong' }, { contentSig: sig2, question: q2, result: 'right' }] }, 'ws-a')
      expect(r.accepted).toBe(2); expect(r.conflicts).toHaveLength(0)
      const batchId = r.batchId
      await pool.drainWriteQueue(1000)
      // 在线判分答错命中补录错题：同 v4 sig，转在线所有
      const p = store.loadProgress('ws-a')
      const wrong = p.wrongBook.find(w => w.sig === sig1); expect(wrong).toBeTruthy()
      const check = srs.srsHooks.upsertWrong(p, { ...q1, userAnswer: 'C' })
      expect(check).toBe(sig1)
      p.history.push({ date: '2027-01-01', module: '判断推理', userAnswer: 'C', correctAnswer: 'A', isCorrect: false, source: 'online' })
      store.saveProgress('ws-a', p)
      await pool.drainWriteQueue(1500)
      expect(pool.poolDb().prepare("SELECT origin_batch FROM wrong_book WHERE ws=? AND sig=?").get(store.wsKey('ws-a'), sig1).origin_batch).toBe(null)
      // 撤销历史批次：在线错题保留，纯补录错题（无）不变，历史条目移除
      const u = api.undo(batchId, 'ws-a')
      expect(u.undone).toBe(true); expect(u.removedHistory).toBe(2); expect(u.removedWrong).toBe(0)
      await pool.drainWriteQueue(1500)
      const after = store.loadProgress('ws-a')
      expect(after.wrongBook.some(w => w.sig === sig1)).toBe(true)
      expect(pool.poolDb().prepare("SELECT COUNT(*) c FROM wrong_book WHERE ws=? AND sig=?").get(store.wsKey('ws-a'), sig1).c).toBe(1)
      const ledger = pool.importedSigs(pool.poolDb(), store.wsKey('ws-a'))
      expect(ledger.has(sig1)).toBe(false); expect(ledger.has(sig2)).toBe(false)
      // 撤销后可重补（DB 台账同步不再屏蔽）
      const again = api.addEntries({ entries: [{ contentSig: sig2, question: q2, result: 'right' }] }, 'ws-a')
      expect(again.accepted).toBe(1)
    } finally { await pool.drainWriteQueue(1000); pool.resetPoolDb() }
  })
})

describe('AUDIT-08 HTTP 契约', () => {
  it('BAD_REQUEST → 400（业务未就绪仍 200）；不完整/截断请求体 400 且不触发重建', async () => {
    const work = tmp()
    process.env.KG_DATA_DIR = work
    const http = await import('../../dist/server/http.js')
    const { statusForPayload } = await import('../../dist/server/httpSupport.js')
    expect(statusForPayload({ code: 'BAD_REQUEST', error: 'x' })).toBe(400)
    expect(statusForPayload({ code: 'METHOD_NOT_ALLOWED', error: 'x' })).toBe(405)
    expect(statusForPayload({ code: 'UNKNOWN_API', error: 'x' })).toBe(404)
    expect(statusForPayload({ code: 'POOL_NOT_READY', error: '未就绪' })).toBe(200)
    const net = await import('node:net')
    const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
    const srv = await http.startServer(port, { publishRuntime: false, prewarm: false })
    try {
      const base = `http://127.0.0.1:${srv.port}`
      const r = await fetch(base + '/api/pool/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      expect(r.status).toBe(400); expect((await r.json()).code).toBe('BAD_REQUEST')
      const before = await (await fetch(base + '/api/pool/rebuild/status')).json()
      expect(before.running).toBeNull()
      // 只发送部分 Content-Length 请求体后强制断开，不能把断连当空 JSON 触发默认全量重建
      await new Promise((resolve) => {
        const req = net.connect(srv.port, '127.0.0.1', () => {
          req.write('POST /api/pool/rebuild HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{}')
          setTimeout(() => { req.destroy(); resolve(null) }, 30)
        })
      })
      await new Promise(r => setTimeout(r, 80))
      const after = await (await fetch(base + '/api/pool/rebuild/status')).json()
      expect(after.running).toBeNull()
      // 正常空 POST 仍保持兼容（非 400/500）
      const ok = await fetch(base + '/api/check', { method: 'POST' })
      expect(ok.status).toBe(200)
    } finally { await http.shutdown(1500) }
  })
})
