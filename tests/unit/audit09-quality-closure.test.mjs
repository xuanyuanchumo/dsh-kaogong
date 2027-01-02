/**
 * AUDIT-09 迭代 VIII 闭环专项：
 *  1) 错题本容量淘汰与 /api/progress reset 必须显式清库（JSON/库/stats 三处一致）；
 *  2) 在线接管补录旧错题后库里 historical/origin_batch 均清，在线错题不被撤销误删；
 *  3) 默认增量指纹不再只看 source 根目录 mtime，深层子文件内容变更可检出。
 * 全部使用临时数据根与自有端口，不触碰真实库/真实宿主。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import net from 'node:net'

const dirs = []
const tmp = (prefix = 'kg-a09-') => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch {} })
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})

describe('AUDIT-09 错题本镜像一致性', () => {
  it('reset 清 JSON 后必须显式清库，/api/wrong 与 /api/stats 不再自相矛盾', async () => {
    const work = tmp()
    const port = await freePort()
    process.env.KG_DATA_DIR = work
    const http = await import('../../dist/server/http.js')
    const srv = await http.startServer(port, { publishRuntime: false, prewarm: false })
    const base = `http://127.0.0.1:${srv.port}`
    const J = async (p) => (await fetch(base + p)).json()
    const P = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })).json()
    try {
      for (let i = 0; i < 60; i++) { const st = await J('/api/status?ws=A09_RESET'); if (st?.app === 'dsh-kaogong') break; await new Promise(r => setTimeout(r, 100)) }
      const ws = 'A09_RESET_' + Date.now().toString(36)
      const q = { id: 'q:a09-reset', stem: '迭代八重置回归题 ' + ws, options: { A: '甲', B: '乙' }, correctAnswer: 'A', analysis: '解析', module: '判断推理' }
      await P('/api/check?ws=' + ws, { question: q, answer: 'B' })
      await new Promise(r => setTimeout(r, 320))
      let w = await J('/api/wrong?ws=' + ws)
      expect(w.tier).toBe('db'); expect(w.wrong.length).toBe(1); expect(w.dbRows).toBe(1)
      const reset = await P('/api/progress?ws=' + ws, { reset: true })
      expect(reset.wrongBook.length).toBe(0); expect(reset.answered).toBe(0)
      await new Promise(r => setTimeout(r, 320))
      w = await J('/api/wrong?ws=' + ws)
      expect(w.tier).toBe('db'); expect(w.wrong.length).toBe(0); expect(w.dbRows).toBe(0); expect(w.summary.total).toBe(0)
      const st = await J('/api/stats?ws=' + ws)
      expect(st.answered).toBe(0); expect(st.wrong.total).toBe(0)
      const status = await J('/api/status?ws=' + ws)
      expect(status.writeQueue.healthy).toBe(true); expect(status.writeQueue.failed).toBe(0)
    } finally { await http.shutdown(2000) }
  })

  it('错题容量裁剪（300）显式清库，库优先读不会复活被淘汰行', async () => {
    const work = tmp(), dir = join(work, 'data'); mkdirSync(dir, { recursive: true })
    const pool = await import('../../dist/adapters/poolDb.js')
    const ws = await import('../../dist/server/ws.js')
    const srs = await import('../../dist/server/srs.js')
    const { kgTrimWrongBook, kgDroppedWrongSigs } = await import('../../dist/shared/kernel.js')
    const opened = await pool.openPoolDb(dir); expect(opened.db).toBeTruthy()
    try {
      const p = ws.makeWsStore(join(dir, 'progress'))
      const q0 = { stem: '迭代八容量淘汰初始题', options: { A: '甲', B: '乙' }, correctAnswer: 'A', module: '判断推理' }
      const seeded = p.loadProgress('cap')
      const firstSig = srs.srsHooks.upsertWrong(seeded, q0)
      p.saveProgress('cap', seeded)
      await pool.drainWriteQueue(1200)
      expect(pool.poolDb().prepare('SELECT COUNT(*) c FROM wrong_book WHERE ws=? AND sig=?').get(p.wsKey('cap'), firstSig).c).toBe(1)
      // 构造 300 条历史错题快照（超限前先入 JSON/库），再答错第 301 条触发淘汰。
      const list = Array.from({ length: 300 }, (_, i) => ({
        sig: 'hist-' + i, module: '判断推理', stem: '容量回归历史题 ' + i, options: { A: '1' },
        correctAnswer: 'A', wrongCount: 1, box: 1, consecutive: 0, mastered: i === 0, lastAt: 1000 + i,
      }))
      p.saveProgress('cap', { ...seeded, wrongBook: list })
      await pool.drainWriteQueue(1500)
      // 通过真实 SRS 路由 POST /api/wrong 触发第 301 条入本 → 300 上限淘汰已掌握的 hist-0。
      const api = srs.makeSrsApi({ repoRoot: work, store: p, pool: null, dataCtx: { repoRoot: work, dataDir: dir } })
      const added = api('/api/wrong', new URLSearchParams(), { question: { ...q0, stem: '第 301 条容量淘汰回归题 ' + Date.now() } }, 'POST', 'cap')
      expect(added.ok).toBe(true); expect(added.total).toBe(300)
      await pool.drainWriteQueue(1500)
      const key = p.wsKey('cap')
      const rows = pool.poolDb().prepare('SELECT sig FROM wrong_book WHERE ws=?').all(key).map(r => String(r.sig))
      expect(rows.includes('hist-0'), '被 JSON 淘汰的旧错题仍留在库中').toBe(false)
      expect(rows.includes(String(added.sig)), '新增错题未写入库').toBe(true)
      expect(rows.length).toBe(300)
      const after = api('/api/wrong', new URLSearchParams(), {}, 'GET', 'cap')
      expect(after.tier).toBe('db'); expect(after.wrong.length).toBe(300)
      expect(after.wrong.some(w => w.sig === 'hist-0')).toBe(false)
    } finally { await pool.drainWriteQueue(1000); pool.resetPoolDb() }
    expect(typeof kgTrimWrongBook).toBe('function')
    expect(kgDroppedWrongSigs([{ sig: 'a' }, { sig: 'b' }], [{ sig: 'b' }])).toEqual(['a'])
  })

  it('在线答错命中补录旧错题：库侧 origin_batch 与 historical 同步清除，保留为在线错题', async () => {
    const work = tmp(), dir = join(work, 'data'); mkdirSync(dir, { recursive: true })
    const pool = await import('../../dist/adapters/poolDb.js')
    const ws = await import('../../dist/server/ws.js')
    const hist = await import('../../dist/server/historyApi.js')
    const srs = await import('../../dist/server/srs.js')
    const opened = await pool.openPoolDb(dir); expect(opened.db).toBeTruthy()
    const store = ws.makeWsStore(join(dir, 'progress'))
    const api = hist.makeHistoryApi({ store, repoRoot: work, dataCtx: { repoRoot: work, dataDir: dir } })
    const q = { stem: '迭代八在线接管回归题 ' + Date.now(), options: { A: '甲', B: '乙' }, correctAnswer: 'A', module: '判断推理', analysis: '解析' }
    try {
      const r = api.addEntries({ entries: [{ question: q, result: 'wrong' }] }, 'ws-a09-online')
      expect(r.accepted).toBe(1)
      const sig = r.acceptedItems[0].sig
      await pool.drainWriteQueue(1200)
      const key = store.wsKey('ws-a09-online')
      let row = pool.poolDb().prepare('SELECT origin_batch, historical FROM wrong_book WHERE ws=? AND sig=?').get(key, sig)
      expect(row.origin_batch).toBe(r.batchId); expect(Number(row.historical)).toBe(1)
      const p = store.loadProgress('ws-a09-online')
      srs.srsHooks.upsertWrong(p, { ...q, userAnswer: 'C' })
      store.saveProgress('ws-a09-online', p)
      await pool.drainWriteQueue(1500)
      row = pool.poolDb().prepare('SELECT origin_batch, historical FROM wrong_book WHERE ws=? AND sig=?').get(key, sig)
      expect(row.origin_batch).toBe(null); expect(Number(row.historical)).toBe(0)
      const after = store.loadProgress('ws-a09-online')
      const item = after.wrongBook.find(w => w.sig === sig)
      expect(item.historical).toBe(false); expect(item.fromImport == null).toBe(true); expect(item.historicalOnline).toBe(true)
    } finally { await pool.drainWriteQueue(1000); pool.resetPoolDb() }
  })

  it('默认源指纹递归覆盖深层文件修改：即使源根目录/nested 目录 mtime 不变也能检出；媒体路径与 .git 噪声隔离', async () => {
    const root = tmp('kg-a09-fp-root-'), dataDir = tmp('kg-a09-fp-data-')
    const src = join(root, 'xingce-app'); mkdirSync(join(src, 'nested'), { recursive: true }); mkdirSync(join(src, 'img'), { recursive: true })
    const nested = join(src, 'nested')
    writeFileSync(join(nested, 'data.json'), '{"v":1}')
    writeFileSync(join(nested, 'note.md'), '# one')
    writeFileSync(join(src, 'img', 'pic.png'), 'not-real-png-but-path-matters')
    const { fingerprintOf } = await import('../../dist/adapters/poolSources.js')
    const spec = { id: 'xingce-app', tier: 'recommended', label: 'fp', available: () => true, ingest: () => ({ questions: 0, relations: 0 }) }
    const ctx = { repoRoot: root, dataDir, db: null, opts: {} }
    const fp1 = fingerprintOf(spec, ctx)
    expect(fp1).toMatch(/^tree-v1:[a-f0-9]{24}:\d+:\d+$/)
    // 同内容重复计算稳定
    expect(fingerprintOf(spec, ctx)).toBe(fp1)
    // 固定根与 nested 目录 mtime 后原地改深层子文件：旧根目录 mtime 方案不会变，树指纹必须变。
    const rootM = statSync(src).mtime, nestedM = statSync(nested).mtime
    writeFileSync(join(nested, 'data.json'), '{"v":2,"longer":"content"}')
    utimesSync(nested, nestedM, nestedM); utimesSync(src, rootM, rootM)
    expect(statSync(src).mtimeMs).toBe(rootM.getTime())
    expect(statSync(nested).mtimeMs).toBe(nestedM.getTime())
    const fp2 = fingerprintOf(spec, ctx)
    expect(fp2, '深层数据文件修改后指纹必须变化').not.toBe(fp1)
    // .git 内部变化不影响树指纹
    mkdirSync(join(src, '.git'), { recursive: true })
    writeFileSync(join(src, '.git', 'index'), 'git-metadata-v1')
    const fp3 = fingerprintOf(spec, ctx)
    writeFileSync(join(src, '.git', 'index'), 'git-metadata-v2')
    expect(fingerprintOf(spec, ctx)).toBe(fp3)
    // 媒体增删（路径集合变化）可检出
    writeFileSync(join(src, 'img', 'pic2.png'), 'x')
    const fp4 = fingerprintOf(spec, ctx)
    expect(fp4).not.toBe(fp3)
    // 显式自定义指纹优先于默认目录树
    expect(fingerprintOf({ ...spec, fingerprint: () => 'custom-v1' }, ctx)).toBe('custom-v1')
  })
})

describe('AUDIT-09 媒体端点与安全契约', () => {
  it('四个媒体端点只接受 GET/HEAD：POST/DELETE 返回结构化 405，不进入图片流/读文件逻辑', async () => {
    const work = tmp('kg-a09-media-')
    const port = await freePort()
    process.env.KG_DATA_DIR = work
    const http = await import('../../dist/server/http.js')
    const srv = await http.startServer(port, { publishRuntime: false, prewarm: false })
    const base = `http://127.0.0.1:${srv.port}`
    try {
      for (const path of ['/api/kg-img?p=no-such.png', '/api/naoku-img?p=no-such.png', '/api/tuxing-img?p=no-such.png', '/api/paper-img?id=x&p=no-such.png']) {
        const g = await fetch(base + path)
        expect(g.status, 'GET 仍走原图片链路（不存在文件 404）').toBe(404)
        for (const method of ['POST', 'DELETE']) {
          const r = await fetch(base + path, { method })
          expect(r.status, `${method} ${path}`).toBe(405)
          const j = await r.json()
          expect(j.code).toBe('METHOD_NOT_ALLOWED'); expect(j.retryable).toBe(false); expect(j.error).toContain('方法不允许')
        }
      }
    } finally { await http.shutdown(1500) }
  })
})

describe('AUDIT-09 跨源合并的字段保真', () => {
  it('内容指纹归并只填空位：后到源的材料/图片/富字段不丢，不覆盖主行正文字段', async () => {
    const work = tmp('kg-a09-merge-'), dataDir = join(work, 'data'); mkdirSync(dataDir, { recursive: true })
    const pool = await import('../../dist/adapters/poolDb.js')
    const { SCHEMA_SQL } = await import('../../dist/adapters/poolSchema.js')
    const { prepareQuestionUpsert, upsertQuestionBundle } = await import('../../dist/adapters/poolUpsert.js')
    const DatabaseSync = (await import('node:sqlite')).DatabaseSync
    const db = new DatabaseSync(':memory:'); db.exec(SCHEMA_SQL)
    const ins = prepareQuestionUpsert(db)
    const fp = 'merge-fp-0001'
    // 第一个源：纯文字无材料、无图。
    const a = upsertQuestionBundle(ins, {
      qid: 'a1', canonicalId: 'q:first:a1', sourceId: 'xingce-app', stem: '跨源合并题干', options: '{"A":"甲","B":"乙"}',
      answer: 'A', analysis: '主解析', contentFp: fp, groupMaterial: '', images: '[]',
    }, {}, { db, localKey: 'a1' })
    expect(a.ok).toBe(true)
    // 第二个源：同内容、带材料正文+图资产（来自后到源）。
    const b = upsertQuestionBundle(ins, {
      qid: 'b2', canonicalId: 'q:second:b2', sourceId: 'xingce-app', stem: '跨源合并题干', options: '{"A":"甲","B":"乙"}',
      answer: 'A', analysis: '另一解析', contentFp: fp, groupMaterial: '看材料【图:kgimg://90-图片/材料图/m.png】',
      images: JSON.stringify([{ source: 'xingce-app', relPath: '90-图片/材料图/m.png' }]), hasImage: 0, kadian: '图形推理',
    }, {}, { db, localKey: 'b2' })
    expect(b.ok).toBe(true); expect(b.mergedInto).toBe('q:first:a1')
    const row = db.prepare('SELECT canonical_id, group_material, images, has_image, kadian, analysis FROM question WHERE canonical_id=?').get('q:first:a1')
    expect(row.canonical_id).toBe('q:first:a1')
    expect(row.group_material).toContain('看材料'); expect(row.images).toContain('90-图片/材料图/m.png')
    expect(Number(row.has_image), '后到源材料图必须重算 has_image').toBe(1)
    expect(row.kadian).toBe('图形推理'); expect(row.analysis).toBe('主解析')
    // 两张出处都保留，且只有一行 canonical
    expect(db.prepare('SELECT COUNT(*) c FROM question WHERE content_fp=?').get(fp).c).toBe(1)
    expect(db.prepare('SELECT COUNT(*) c FROM question_source WHERE canonical_id=?').get('q:first:a1').c).toBe(2)
    db.close()
  })

  it('content_fp 家族回填补齐空图片清单与富字段但不覆盖已有值，重复调用计数为 0（幂等）', async () => {
    const { SCHEMA_SQL } = await import('../../dist/adapters/poolSchema.js')
    const { backfillContentFpFamilies } = await import('../../dist/adapters/poolUpsert.js')
    const DatabaseSync = (await import('node:sqlite')).DatabaseSync
    const db = new DatabaseSync(':memory:'); db.exec(SCHEMA_SQL)
    const ins = db.prepare(`INSERT INTO question(canonical_id,stem,content_fp,images,has_image,kadian,reasoning,is_placeholder,is_single_choice)
      VALUES(?,?,?,?,?,?,?,0,1)`)
    // 同家族两行：a 空材料/空图，b 带图片与富字段（images 只填空位时应从 b 回填到 a）。
    ins.run('q:a', '同题', 'fam-1', '[]', 0, '', '')
    ins.run('q:b', '同题', 'fam-1', JSON.stringify([{ source: 'xingce-app', relPath: '90-图片/a.png' }]), 1, '图形推理', '推理链')
    const n1 = backfillContentFpFamilies(db)
    expect(n1).toBeGreaterThanOrEqual(1)
    const a = db.prepare('SELECT images, has_image, kadian, reasoning FROM question WHERE canonical_id=?').get('q:a')
    expect(a.images).toContain('90-图片/a.png'); expect(Number(a.has_image)).toBe(1)
    expect(a.kadian).toBe('图形推理'); expect(a.reasoning).toBe('推理链')
    const n2 = backfillContentFpFamilies(db)
    expect(n2, '家族回填必须幂等（第二次无空位可补则 0）').toBe(0)
    // 没有任何图片的家族：回填其他富字段时不得把 '[]' 写成空串（会破坏图片证据 JSON 口径）。
    ins.run('q:c', '无图题', 'fam-2', '[]', 0, '', '')
    ins.run('q:d', '无图题', 'fam-2', '[]', 0, '言语理解', '另一推理链')
    backfillContentFpFamilies(db)
    const c = db.prepare('SELECT images, kadian, reasoning FROM question WHERE canonical_id=?').get('q:c')
    expect(c.images).toBe('[]'); expect(c.kadian).toBe('言语理解'); expect(c.reasoning).toBe('另一推理链')
    db.close()
  })
})

describe('AUDIT-09 秋招 SVG/材料与快照隔离', () => {
  it('秋招顶层 SVG→安全 data 图入题面/证据/指纹，材料入 group_material，原字段进 source_extras；只顶层图不同的两题不碰撞', async () => {
    const work = tmp('kg-a09-qz-'), repo = join(work, 'repos'), dir = join(work, 'data'); mkdirSync(dir, { recursive: true })
    const qz = join(repo, 'qiuzhao-epi-bank', 'data'); mkdirSync(qz, { recursive: true })
    const svg1 = '<svg viewBox="0 0 10 10"><rect width="8" height="8" fill="red"/></svg>'
    const svg2 = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="blue"/></svg>'
    const evil = '<svg viewBox="0 0 10 10"><script>alert(1)</script><rect onclick="x()" width="1" height="1"/></svg>'
    const base = { module: '判断推理', topic: '图形推理', stem: '选出符合规律的图形', options: [{ k: 'A', t: '甲', svg: '<svg viewBox="0 0 2 2"><path d="M0 0"/></svg>' }, { k: 'B', t: '乙' }], answer: 'A', analysis: '解析' }
    const qs = [
      { ...base, id: '1', svg: svg1, tip: '顶层图一' },
      { ...base, id: '2', svg: svg2, tip: '顶层图二' },
      { ...base, id: '3', svg: evil },
      { ...base, id: '4', materialTitle: '材料一', materialHtml: '<p>某市 GDP 数据。</p>' },
    ]
    for (const n of ['bankfacts', 'finance', 'graphics', 'questions', 'strategy']) writeFileSync(join(qz, n + '.json'), JSON.stringify(n === 'graphics' ? qs : []))
    const pool = await import('../../dist/adapters/poolDb.js')
    const { SCHEMA_SQL } = await import('../../dist/adapters/poolSchema.js')
    const { ingestQiuzhaoSource, svgToSafeDataUri } = await import('../../dist/adapters/poolSourceJson.js')
    const DatabaseSync = (await import('node:sqlite')).DatabaseSync
    const db = new DatabaseSync(':memory:'); db.exec(SCHEMA_SQL)
    const out = ingestQiuzhaoSource({ repoRoot: repo, db })
    expect(out.questions).toBe(4); expect(out.errorCount).toBe(0)
    const rows = db.prepare("SELECT canonical_id, stem, options, has_image, group_material, material_ref, source_extras FROM question WHERE source_id='qiuzhao-epi-bank' ORDER BY qid").all()
    expect(rows.length).toBe(4)
    // 两题仅顶层 SVG 不同 → 各自独立行（指纹含 SVG 内容因子）
    expect(rows[0].canonical_id).not.toBe(rows[1].canonical_id)
    expect(rows[0].stem).toContain('data:image/svg+xml')
    expect(String(rows[0].options)).toContain('data:image/svg+xml')
    expect(Number(rows[0].has_image)).toBe(1)
    expect(rows[0].source_extras).toContain('顶层图一')
    // 恶意 SVG 被清洗：无 script/onclick/javascript；有效 SVG 才转 data URI
    expect(svgToSafeDataUri(evil)).not.toMatch(/script|onclick/i); expect(svgToSafeDataUri('<img src=x onerror=alert(1)>')).toBe('')
    expect(rows[2].stem).not.toMatch(/<script|onclick/i)
    // 材料题：正文入 group_material，标题入 material_ref
    expect(rows[3].group_material).toContain('某市 GDP 数据'); expect(rows[3].material_ref).toBe('材料一')
    db.close()
  })

  it('paperData 快照显式隔离到 dataDir；同 root 内容变化使旧 sourceHash 快照失效重建', async () => {
    const work = tmp('kg-a09-paper-'), cwd = join(work, 'cwd'), dataDir = join(work, 'data'), repo = join(work, 'repo')
    mkdirSync(cwd, { recursive: true }); mkdirSync(dataDir, { recursive: true })
    const pd = join(repo, 'gwy-zhenti', '省考', '测试省', '2026'); mkdirSync(pd, { recursive: true })
    const md = (n) => '---\n考试: 省考\n地区: 测试省\n年份: 2026\n科目: 申论\n卷型: 测试卷\n---\n# 测试卷\n<!-- gwy:overview:start -->1 题 · 图片 0 处<!-- gwy:overview:end -->\n## 给定材料\n### 材料 1\n' + n + '\n## 题目\n### 第 1 题\n**请归纳要点。**\n'
    writeFileSync(join(pd, '申论-测试卷A.md'), md('材料一'))
    const paper = await import('../../dist/adapters/paperData.js')
    const oldCwd = process.cwd(); process.chdir(cwd)
    try {
      const idx1 = paper.buildPaperIndex(repo, false, dataDir)
      expect(idx1.total).toBe(1)
      const snapFile = join(dataDir, '.paper-index.json')
      expect(existsSync(snapFile), '快照必须写到传入 dataDir，不是 cwd/data').toBe(true)
      expect(existsSync(join(cwd, 'data', '.paper-index.json')), '快照不得污染 cwd/data').toBe(false)
      const snap1 = JSON.parse(readFileSync(snapFile, 'utf8'))
      expect(snap1.sourceHash).toMatch(/^tree:[a-f0-9]{40}$/)
      // 同 root 新增一卷（目录 mtime 会变，但关键校验 sourceHash）→ 不返回旧 total=1 快照，重建 total=2
      writeFileSync(join(pd, '申论-测试卷B.md'), md('材料二'))
      paper.resetPaperIndex() // 清进程内缓存，逼真走磁盘快照校验路径
      const idx2 = paper.buildPaperIndex(repo, false, dataDir)
      expect(idx2.total, '同 root 新增卷后旧快照未失效').toBe(2)
      expect(JSON.parse(readFileSync(snapFile, 'utf8')).sourceHash).not.toBe(snap1.sourceHash)
    } finally { process.chdir(oldCwd); paper.resetPaperIndex() }
  })
})
