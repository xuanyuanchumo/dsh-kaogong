/**
 * 受管只读线程行为回归：真实 worker 线程 + 临时 SQLite fixture（非桌面、非真实库）。
 * 验证 SRS/兼容抽题的等价字段、主线程不被重活阻塞、真实退出所有权、代次不回填与缓存失效。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SCHEMA_SQL } from '../../dist/adapters/poolSchema.js'
import { makePoolReadJobs } from '../../dist/server/poolReadJobs.js'
import { kgTakingCount } from '../../dist/shared/kernel.js'
import { dataDomainsSnapshot, withDomainRuntime, allDomainStatus, domainReady, resetGateState, ensureDomain, currentGateEpoch, isAnyIngesting } from '../../dist/server/dataGate.js'
import { makePoolApi } from '../../dist/server/poolApi.js'
import { saveQuestionReview } from '../../dist/adapters/questionReview.js'
import { makeTopicsReadJobs } from '../../dist/server/topicsReadJobs.js'
import { makeImageBackfill } from '../../dist/server/poolImageBackfill.js'
import { createCache } from '../../dist/server/cache.js'
import { makeSrsApi } from '../../dist/server/srs.js'
import { projectSampleQuestions } from '../../dist/adapters/repoData.js'
import { poolTopicsPayloadWithDb } from '../../dist/server/poolTopics.js'
import { searchHistoryWithDb } from '../../dist/server/historyApi.js'

const dirs = []
let dbPath = ''
let db = null

/** 构造有意义规模但不巨大的自有临时库（schema 来自真实 DDL，防止测试自造第二套表）。 */
function setupFixture(rows = 1700) {
  const dir = mkdtempSync(join(tmpdir(), 'kg-read-worker-')); dirs.push(dir)
  dbPath = join(dir, '.kaogong.db')
  db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;')
  // 真实 schema 的脚本集合（字符串/对象两种导出形态兼容）。
  db.exec(SCHEMA_SQL)
  const ins = db.prepare(`INSERT INTO question(canonical_id,qid,source_id,local_key,module,stem,options,answer,analysis,group_material,images,has_image,is_placeholder,is_single_choice,kadian,reasoning,paper,region,year,seq,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const insSource = db.prepare('INSERT INTO question_source(canonical_id,source_id,local_key,paper,region,year,seq) VALUES(?,?,?,?,?,?,?)')
  db.exec('BEGIN')
  for (let i = 0; i < rows; i++) {
    const mod = ['判断推理', '资料分析', '言语理解与表达'][i % 3]
    const stem = `临时回归题 ${i}${i % 5 === 0 ? '【图:kgimg://90-图片/公式图/f.png】' : ''}`
    ins.run('q:fixture:' + i, String(i), 'xingce-app', String(i), mod, stem, JSON.stringify({ A: '甲', B: '乙', C: '丙', D: '丁' }), 'A', '公开解析', i % 5 === 0 ? '共享材料组【图:kgimg://90-图片/公式图/g.png】' : '', '[]', i % 5 === 0 ? 1 : 0, 0, 1, i % 7 === 0 ? '图形推理' : '逻辑判断', i % 4 === 0 ? '五维思路' : '', 'fixture', '国考', '2026', i + 1, 't')
    insSource.run('q:fixture:' + i, 'xingce-app', String(i), 'fixture', '国考', '2026', i + 1)
  }
  db.prepare("INSERT INTO paper(paper_id,exam,region,province,year,subject,paper_type,question_count,parsed_question_count,image_count,verified,source,nature,rel_path,material_count,built_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run('fixture-paper', '国考', '国考', '国考', 2026, '行测', '统考', 1, 1, 0, 0, 'fixture', '', 'fixture.md', 0, 't')
  db.prepare("INSERT INTO paper_material(mid,paper_id,kind,no,title,body,path,at) VALUES(?,?,?,?,?,?,?,?)").run('fixture-material', 'fixture-paper', 'm', 1, '材料', '临时夹具材料', 'fixture.md', 't')
  db.prepare("INSERT INTO wrong_book(ws,sig,module,type,stem,options,correct_answer,analysis,wrong_count,box,consecutive,mastered,last_at,canonical_id,srs_due_at,origin_batch,first_at,lapses) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run('WS1', 'sig-due', '判断推理', '单选', '到期题', '{"A":"甲"}', 'A', '', 1, 2, 1, 0, 1000, 'q:fixture:0', 1000, '', 1000, 1)
  db.prepare("INSERT INTO wrong_book(ws,sig,module,type,stem,options,correct_answer,analysis,wrong_count,box,consecutive,mastered,last_at,canonical_id,srs_due_at,origin_batch,first_at,lapses) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run('WS1', 'sig-future', '判断推理', '单选', '未来题', '{"A":"甲"}', 'A', '', 1, 5, 1, 0, Date.now(), 'q:fixture:1', Date.now() + 100000000, '', Date.now(), 0)
  db.exec('COMMIT')
}

afterEach(async () => {
  try { db?.close() } catch { /* 已关闭 */ }
  db = null
  for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch { /* 已清理 */ }
})

describe('read workers behavior & lifecycle', () => {
  it('sample worker returns same shapes as sync sampler; close waits for real exit; closed refuses new jobs', async () => {
    setupFixture(800)
    const jobs = makePoolReadJobs({ getDb: () => db, getDbPath: () => dbPath })
    const r = await jobs.run('sample', { module: '判断推理', count: 6 })
    expect(r.ok).toBe(true)
    expect(r.result.count).toBeGreaterThan(0)
    expect(r.result.count).toBeLessThanOrEqual(6)
    expect(projectSampleQuestions(r.result)).toMatchObject({ source: 'pool', count: r.result.count })
    expect(Array.isArray(r.result.quota.plan)).toBe(true)
    expect(r.result.quota.layers).toEqual(['material', 'image', 'dims', 'fallback'])
    expect(r.result.questions.every(q => typeof q.options === 'object' && q.module === '判断推理')).toBe(true)
    const closed = await jobs.close(2000)
    expect(closed).toEqual({ timedOut: false, active: 0 })
    const refused = await jobs.run('sample', { module: '判断推理', count: 1 })
    expect(refused.ok).toBe(false); expect(refused.aborted).toBe(true)
  })

  it('SRS worker keeps due before FIFO, wrong module/owner isolation, effective review, no writeback', async () => {
    setupFixture(100)
    // 独立写入一条人工答案投影：worker 的只读连接必须能看到提交后的裁决。
    db.prepare("INSERT INTO question_review(canonical_id,official_answer,verified_answer,status,at) VALUES(?,?,?,?,?)").run('q:fixture:0', 'A', 'B', 'confirmed', 't')
    const store = { loadProgress: () => ({ wrongBook: [] }), saveProgress: () => { throw new Error('worker read must not write progress') }, wsKey: (ws) => String(ws || 'default') }
    const pool = { srsQuestionsAsync: null }
    const jobs = makePoolReadJobs({ getDb: () => db, getDbPath: () => dbPath })
    pool.srsQuestionsAsync = (args) => jobs.run('srs', args).then(r => { if (!r.ok) throw new Error(r.error); return r.result })
    const api = makeSrsApi({ repoRoot: '', store, pool, dataCtx: { repoRoot: '', dataDir: '' } })
    const res = await api('/api/questions', new URLSearchParams({ sort: 'srs', module: '判断推理', count: '3' }), null, 'GET', 'WS1')
    expect(res.error).toBeUndefined()
    expect(res.questions.length).toBeGreaterThan(0)
    // 到期队列先选库里的 sig-due，再用同池主行水合（回炉覆盖 id/sig，而不是把错题快照覆盖到题干）。
    expect(res.questions[0].id).toBe('wrong-sig-due')
    expect(res.questions[0].fromWrongBook).toBe(true)
    expect(res.questions[0].srsDueBased).toBeUndefined()
    expect(res.questions[0].stem).toBe('临时回归题 0【图:kgimg://90-图片/公式图/f.png】')
    expect(res.questions[0].srsIntervalDays).toBeGreaterThan(0)
    // 题面里公式图的展示与人工裁决 B 都来自 worker 自己的只读连接；原 wrong_book 的 A 不能覆盖人工答案。
    expect(res.questions[0].correctAnswer).toBe('B')
    expect(res.srsDueBased).toBe(true)
    expect(res.srsTier).toBe('db')
    expect(res.mode).toBe('retry')
    expect(res.source).toBeUndefined()
    expect(res.count).toBe(res.questions.length)
    expect(await jobs.close(2000)).toEqual({ timedOut: false, active: 0 })
  })

  it('heavy worker task does not stall main-thread timer; close mid-task reports real completion or timeout honestly', async () => {
    setupFixture(30000)
    const jobs = makePoolReadJobs({ getDb: () => db, getDbPath: () => dbPath })
    const pending = jobs.run('sample', { module: '判断推理', count: 3 })
    let maxLag = 0; let prev = performance.now()
    const ticker = setInterval(() => { const now = performance.now(); maxLag = Math.max(maxLag, now - prev - 10); prev = now }, 10)
    const result = await pending
    clearInterval(ticker)
    expect(result.ok).toBe(true)
    // 任务本身应该足够重以证明收益，但断言只锚主线程 lag 很小（受 CI 调度影响，给宽松上限）。
    expect(maxLag).toBeLessThan(80)
    const closed = await jobs.close(2500)
    expect(closed.timedOut).toBe(false)
    expect(closed.active).toBe(0)
  })

  it('cache invalidation epoch changes stale async result: topics worker cannot backfill old generation', async () => {
    setupFixture(1200)
    const cache = createCache({ ttlMs: 0 })
    const jobs = makeTopicsReadJobs({ cache, getDb: () => db, getDbPath: () => dbPath })
    const dims = { domain: 'stats', params: { k: 'topics' }, root: '-' }
    // 失效先发生 -> 返回结果不能写回共享缓存，必须报告 stale 供上层重试。
    const stalePromise = jobs.getPayload('-')
    cache.invalidateDomain('question')
    const stale = await stalePromise
    expect(stale.ok).toBe(false); expect(stale.stale).toBe(true)
    expect(cache.get(dims)).toBeUndefined()

    const result = await jobs.getPayload('-')
    expect(result.ok).toBe(true)
    expect(result.payload.channels.length).toBeGreaterThan(0)
    expect(result.payload.subjects.length).toBeGreaterThan(0)
    expect(cache.get(dims)).toEqual(result.payload)
    // 与调用方传入连接直接同步计算的同一负载字段一致（同源，无第二份口径）。
    const direct = poolTopicsPayloadWithDb(db)
    expect(result.payload.channels).toEqual(direct.channels)
    expect(result.payload.topics).toEqual(direct.topics)
    expect(result.payload.subjects).toEqual(direct.subjects)
    expect(result.payload.stats).toEqual(direct.stats)
    // 缓存命中后无需再启 worker；先前交付了结果的线程可能仍在真实退出途中（所有权不伪报释放）。
    const cached = await jobs.getPayload('-')
    expect(cached.ok).toBe(true); expect(cached.payload).toBe(result.payload)
    // 既有 INVALIDATION_GRAPH 把 user 写入级联到 stats；不能改变缓存政策或代次语义。
    const beforeUser = cache.domainEpoch('stats')
    cache.invalidateDomain('user')
    expect(cache.get(dims)).toBeUndefined()
    expect(cache.domainEpoch('stats')).toBeGreaterThan(beforeUser)
    // 恢复后精确到 question 的 key 失效（带 ws/root 的局部失效）也必须阻止旧结果回填。
    const second = await jobs.getPayload('-'); expect(second.ok).toBe(true)
    const beforeKey = cache.domainEpoch('stats')
    cache.invalidate({ domain: 'question', ws: 'x', root: '-', params: { k: 'topics' } })
    expect(cache.domainEpoch('stats')).toBeGreaterThan(beforeKey)
    expect((await jobs.close(2000))).toEqual({ timedOut: false, active: 0 })
  })

  it('topics jobs coalesce concurrent cold requests on one snapshot and return error never cached on failed read', async () => {
    setupFixture(300)
    const cache = createCache({ ttlMs: 0 })
    const jobs = makeTopicsReadJobs({ cache, getDb: () => db, getDbPath: () => dbPath })
    const dims = { domain: 'stats', params: { k: 'topics' }, root: '-' }
    const [a, b, c] = await Promise.all([jobs.getPayload('-'), jobs.getPayload('-'), jobs.getPayload('-')])
    expect(a.ok && b.ok && c.ok).toBe(true)
    expect(b.payload).toEqual(a.payload); expect(c.payload).toEqual(a.payload)
    // 只回收一份线程（单飞），close 等到真实 exit 后才报告 active=0。
    expect((await jobs.close(2000))).toEqual({ timedOut: false, active: 0 })
    // 数据文件不存在/不可读时不把空数据当作成功缓存。
    const bad = makeTopicsReadJobs({ cache: createCache({ ttlMs: 0 }), getDb: () => db, getDbPath: () => join(tmpdir(), 'does-not-exist-kg-dir', '.kaogong.db') })
    // 不实际依赖 SQLite 在缺失目录的报错文本，只要求不成功且未缓存。
    const fail = await bad.getPayload('-')
    expect(fail.payload).toBeUndefined()
    expect(fail.ok === false).toBe(true)
    await bad.close(2000)
    void dims
  })

  it('image evidence maintenance worker: repairs legacy HTML options and flags in one tx, records migration only on success, stop waits real exit', async () => {
    setupFixture(10)
    // 模拟旧库产物：旧 optionsArrayToMap 未转占位、旧 naoku/gwy flag=0；另有 analysis 示意不应当证据。
    const html = JSON.stringify({ A: '<p>选项<img flag="tex" src="../90-图片/公式图/x.png" />文字</p>', B: '<p>纯文字</p>', C: '无标签', D: '丁' })
    db.prepare("UPDATE question SET options=?, source_id='xingce-app', has_image=0 WHERE canonical_id='q:fixture:0'").run(html)
    db.prepare("UPDATE question SET has_image=0, stem='![](图片/assets-fenbi/x.png)', group_material='', options='{\"A\":\"甲\",\"B\":\"乙\",\"C\":\"丙\",\"D\":\"丁\"}' WHERE canonical_id='q:fixture:1'").run()
    db.prepare("UPDATE question SET has_image=1, stem='纯文字无图', options='{\"A\":\"甲\",\"B\":\"乙\",\"C\":\"丙\",\"D\":\"丁\"}', group_material='', images='[]', analysis='解析示意 ![](图片/assets/explain.png)' WHERE canonical_id='q:fixture:2'").run()
    db.prepare("INSERT INTO question(canonical_id, source_id, stem, options, analysis, images, has_image, is_placeholder, is_single_choice) VALUES('q:corrupt','naoku','纯文本','{}','', '{bad', 1, 0, 1)").run()
    // setupFixture 已在结束时提交；这里只修改已提交自有 SQLite 副本，主线程不执行修复，独立 worker 自己打开。
    db.close(); db = null
    const committed = []
    const jobs = makeImageBackfill({ getDb: () => ({}), getDbPath: () => dbPath, onCommitted: (result) => committed.push(result) })
    const first = await jobs.start()
    expect(first.ok).toBe(true)
    expect(first.result.status).toBe('applied')
    expect(first.result.optionsUpdated).toBe(1)
    expect(first.result.updated).toBeGreaterThanOrEqual(3)
    expect(committed).toHaveLength(1)
    expect(await jobs.stop(2000)).toEqual({ timedOut: false, active: 0 })
    db = new DatabaseSync(dbPath, { readOnly: true })
    const fixed = db.prepare("SELECT options, has_image, images FROM question WHERE canonical_id='q:fixture:0'").get()
    expect(JSON.parse(fixed.options).A).toBe('选项【图:kgimg://90-图片/公式图/x.png】文字')
    expect(JSON.parse(fixed.options).B).toBe('纯文字')
    expect(JSON.parse(fixed.options).C).toBe('无标签')
    expect(fixed.has_image).toBe(1)
    // 存量迁移修复的是可展示正文与派生布尔；旧库 images 资产清单的历史缺口不伪称已全量补齐。
    expect(db.prepare("SELECT has_image FROM question WHERE canonical_id='q:fixture:1'").get().has_image).toBe(1)
    expect(db.prepare("SELECT has_image FROM question WHERE canonical_id='q:fixture:2'").get().has_image).toBe(0)
    expect(db.prepare("SELECT has_image FROM question WHERE canonical_id='q:corrupt'").get().has_image).toBe(0)
    // 迁移只在提交后登记；第二遍同库已应用，不重复改/覆盖记录。
    const mig = db.prepare("SELECT id, ok, detail FROM migration ORDER BY id").all()
    expect(mig.map(x => x.id)).toEqual(['question-derived-integrity-v1', 'question-image-evidence-v1', 'xingce-app-options-html-v1'])
    expect(mig.every(x => Number(x.ok) === 1)).toBe(true)
    expect(db.prepare("SELECT options FROM question WHERE canonical_id='q:fixture:0'").get().options).toBe(fixed.options)
    db.close(); db = null
    const committed2 = []
    const again = makeImageBackfill({ getDb: () => ({}), getDbPath: () => dbPath, onCommitted: (result) => committed2.push(result) })
    const second = await again.start()
    expect(second.ok).toBe(true)
    expect(second.result.status).toBe('already-applied')
    expect(second.result.updated).toBe(0)
    expect(committed2).toHaveLength(0)
    expect(await again.stop(2000)).toEqual({ timedOut: false, active: 0 })
  })

  it('kgTakingCount: missing/invalid/zero/negative/fraction/overflow have bounded count and separate requested/capped', () => {
    expect(kgTakingCount(undefined, 10)).toEqual({ requested: 10, count: 10, capped: false })
    expect(kgTakingCount('', 1)).toEqual({ requested: 1, count: 1, capped: false })
    expect(kgTakingCount('abc', 10)).toEqual({ requested: 10, count: 10, capped: false })
    expect(kgTakingCount('NaN', 10)).toEqual({ requested: 10, count: 10, capped: false })
    expect(kgTakingCount('Infinity', 10)).toEqual({ requested: 10, count: 10, capped: false })
    for (const [raw, req, n, cap] of [[0, 0, 1, false], ['0', 0, 1, false], [-1, 0, 1, false], ['-99', 0, 1, false], [2.9, 2, 2, false], [1, 1, 1, false], [50, 50, 50, false], [51, 51, 50, true], [1e9, 1e9, 50, true]]) {
      expect(kgTakingCount(raw, 10), String(raw)).toEqual({ requested: req, count: n, capped: cap })
    }
    expect(kgTakingCount(null, 999)).toEqual({ requested: 50, count: 50, capped: false })
    expect(kgTakingCount(null, -5)).toEqual({ requested: 1, count: 1, capped: false })
  })

  it('poolQuestions worker executes all filters and count normalization on its own read-only SQL snapshot; sync handler still works', async () => {
    setupFixture(1200)
    // 人工裁决与延时进度只读正值：未掌握/已作答模块权重可影响分布；不得用主线程 DB 对象。
    db.prepare("UPDATE question SET stem = ? WHERE canonical_id = 'q:fixture:0'").run('纯英文 alpha【图:kgimg://90-图片/公式图/f.png】')
    // 模拟物化列更新前先真实写入多选答案并同步标记为不可抽（管理员 API 会重算二列，此处夹具同步二者）。
    db.prepare("UPDATE question SET source_id = 'xingce-app', answer = 'ABCD', is_single_choice = 0, kadian = '人工复核考点' WHERE canonical_id = 'q:fixture:1'").run()
    // 通过唯一生产写入 API 改多选为有效单选：同步更新 is_placeholder/is_single_choice，不手写旁路状态。
    expect(db.prepare("SELECT is_single_choice FROM question WHERE canonical_id='q:fixture:1'").get().is_single_choice).toBe(0)
    const saved = saveQuestionReview(db, { canonicalId: 'q:fixture:1', verifiedAnswer: 'B' })
    expect(saved.ok).toBe(true)
    expect(db.prepare("SELECT is_single_choice FROM question WHERE canonical_id='q:fixture:1'").get().is_single_choice).toBe(1)
    // 提交后再只读打开来自 worker 的同一文件；主线程句柄传给 jobs 仅用于就绪门与路径，不用于查询。
    db.close(); db = null
    const check = new DatabaseSync(dbPath, { readOnly: true })
    const progress = { byModule: { '判断推理': { answered: 20, correct: 20 }, '资料分析': { answered: 5, correct: 0 } } }
    const jobs = makePoolReadJobs({ getDb: () => check, getDbPath: () => dbPath })
    const caps = kgTakingCount('0', 10)
    const r0 = await jobs.run('poolQuestions', { params: { module: '判断推理', count: '0' }, wsKey: 'WS1', progress }, { attempts: 1 })
    expect(r0.ok).toBe(true)
    expect(r0.result.count).toBe(1)
    expect(r0.result.requested).toBe(caps.requested); expect(r0.result.capped).toBe(false)
    expect(r0.result.strategy).toBe('模块弱点（SRS 1/(rate+0.15)）× 多出处加成')
    expect(r0.result.questions[0].module).toBe('判断推理')
    expect(r0.result.questions[0].correctAnswer).toBe('A')
    const rBad = await jobs.run('poolQuestions', { params: { module: '判断推理', count: 'abc' }, wsKey: 'WS1', progress }, { attempts: 1 })
    expect(rBad.result.count).toBe(10); expect(rBad.result.requested).toBe(10)
    expect(rBad.result.questions.every(q => q.module === '判断推理')).toBe(true)
    const rSrc = await jobs.run('poolQuestions', { params: { source: 'xingce-app', count: '9' }, wsKey: 'WS1', progress }, { attempts: 1 })
    // 保留关键行为：source 过滤非空，题目应与来源匹配；先诊断数量/字段，不用宽松无界断言掩盖越界。
    expect(rSrc.result.count).toBeGreaterThan(0)
    expect(rSrc.result.count).toBeLessThanOrEqual(9)
    expect(rSrc.result.questions.length).toBeGreaterThan(0)
    const srcBad = rSrc.result.questions.filter(q => q.source !== 'xingce-app')
    expect(srcBad.length, 'source越界=' + JSON.stringify(srcBad.slice(0, 2))).toBe(0)
    const rK = await jobs.run('poolQuestions', { params: { module: '资料分析', kadian: '图形推理', count: '4' }, wsKey: 'WS1', progress }, { attempts: 1 })
    expect(rK.ok).toBe(true)
    expect(rK.result.questions.length).toBeGreaterThan(0)
    expect(rK.result.questions.every(q => q.module === '资料分析' && String(q.kadian || '').includes('图形推理'))).toBe(true)
    // 通配符 kadian 必须转义：% 不能当全表模糊匹配；无命中保持业务空集不抛错。
    const rWild = await jobs.run('poolQuestions', { params: { module: '资料分析', kadian: '%', count: '4' }, wsKey: 'WS1', progress }, { attempts: 1 })
    expect(rWild.ok).toBe(true); expect(rWild.result.count).toBe(0); expect(rWild.result.code).toBe('QUESTION_MISSING'); expect(rWild.result.retryable).toBe(false)
    // 人工把多选改为有效单选 B：该行（source=xingce-app, module 资料分析）可被返回并投影新答案。
    // q:fixture:1 使用唯一 Kadian，避免随机加权抽 50 中约 400 候选导致概率性漏检；
    // 过滤器精确命中它并断言真实投影答案 B（不是只断言没有报错）。
    const rRev = await jobs.run('poolQuestions', { params: { module: '资料分析', kadian: '人工复核考点', source: 'xingce-app', count: '1' }, wsKey: 'WS1', progress }, { attempts: 1 })
    expect(rRev.ok).toBe(true)
    expect(rRev.result.count).toBe(1)
    expect(rRev.result.questions.length).toBe(1)
    expect(rRev.result.questions[0].canonicalId).toBe('q:fixture:1')
    expect(rRev.result.questions[0].correctAnswer).toBe('B')
    expect(rRev.result.questions[0].module).toBe('资料分析')
    for (const q of [...r0.result.questions, ...rBad.result.questions, ...rSrc.result.questions, ...rK.result.questions, ...rRev.result.questions]) {
      expect([...String(q.stem || '')].length).toBeGreaterThan(0)
      expect(q.options && typeof q.options === 'object' && !Array.isArray(q.options)).toBe(true)
      expect(Number.isFinite(q.no)).toBe(true)
      expect(q.correctAnswer === 'A' || q.correctAnswer === 'B').toBe(true)
    }
    await jobs.close(2000)
    check.close()
  })

  it('dataDomains worker snapshot equals sync status on explicit DB, never resolves old db held by global gate; ingestion flags overlaid on main thread', async () => {
    setupFixture(40)
    resetGateState()
    // 与主线程 currentGate 模型分离：worker 自有连接读同一文件，运行态 ingesting 由主线程叠加。
    const check = new DatabaseSync(dbPath, { readOnly: true })
    const jobs = makePoolReadJobs({ getDb: () => check, getDbPath: () => dbPath })
    const a = await jobs.run('dataDomains', {}, { attempts: 1 })
    expect(a.ok).toBe(true)
    expect(a.result.domains.length).toBe(6)
    expect(a.result.domains.map(x => x.id)).toEqual(['question', 'paper', 'tuxing', 'method', 'knowledge', 'pool'])
    expect(a.result.domains.find(x => x.id === 'paper').ready).toBe(true)
    expect(a.result.domains.find(x => x.id === 'question').ready).toBe(true) // xingce-app fixture
    expect(a.result.domains.every(x => x.ingesting === false)).toBe(true)
    expect(a.result.contracts.consistent).toBe(true)
    expect(a.result.quality.fresh).toBe(false) // tuxing/kadian 基线未达，不能臆造 fresh
    expect(typeof a.result.ready).toBe('number'); expect(a.result.total).toBe(6)
    // 相同显式连接的同步函数与 worker 结果逐字段一致，除运行态标志/路径无关。
    const direct = dataDomainsSnapshot(check)
    expect(a.result.domains.map(x => ({ id: x.id, ready: x.ready, details: x.details }))).toEqual(direct.domains.map(x => ({ id: x.id, ready: x.ready, details: x.details })))
    expect(allDomainStatus(check).find(x => x.id === 'paper').ready).toBe(true)
    expect(allDomainStatus(null).every(x => x.ready === false && x.available === false)).toBe(true)
    expect(domainReady('paper', check).ready).toBe(true)
    // 运行态叠加由主线程在此刻给出：快照即使上次 ingesting=false，raw overlay 后也进入 ingesting 列表。
    const overlaid = withDomainRuntime(a.result, a.result.domains.map((x) => ({ ...x, ingesting: x.id === 'method' })))
    expect(overlaid.ingesting.map((x) => x.id)).toEqual(['method'])
    expect(overlaid.domains.find((x) => x.id === 'method').ingesting).toBe(true)
    expect(a.result.domains.every((x) => x.ingesting === false)).toBe(true) // 未修改快照，无跨请求共享污染
    await jobs.close(2000)
    check.close()
    resetGateState()
    await new Promise(r => setTimeout(r, 10))
    expect(isAnyIngesting(currentGateEpoch())).toBe(false)
  })

  it('historySearch worker returns same candidates as sync searchHistoryWithDb; never touches main-thread DB; close refuses new jobs', async () => {
    setupFixture(600)
    db.prepare("UPDATE question SET stem=?, analysis=? WHERE canonical_id='q:fixture:5'").run('临时补录检索命中题 浙江 材料', '解析')
    db.prepare("UPDATE question SET stem=?, analysis=? WHERE canonical_id='q:fixture:6'").run('普通题干里含补录检索关键词', '解析')
    const jobs = makePoolReadJobs({ getDb: () => db, getDbPath: () => dbPath })
    const [byStem, byAnalysis] = await Promise.all([
      jobs.run('historySearch', { q: '浙江', module: '', limit: 12 }),
      jobs.run('historySearch', { q: '补录检索', module: '', limit: 12 }),
    ])
    expect(byStem.ok).toBe(true)
    expect(byAnalysis.ok).toBe(true)
    const hitStem = (byStem.result.list || []).find((x) => x.contentSig && String(x.stem).includes('浙江'))
    expect(hitStem, '题干 LIKE 命中未返回').toBeTruthy()
    expect(byStem.result.sourceTier).toBe('pool')
    // ≥3 字查询走 FTS5 trigram 路径命中题干；2 字走题干 LIKE 路径
    const hitFts = (byAnalysis.result.list || []).find((x) => String(x.stem).includes('普通题干'))
    expect(hitFts, 'FTS/题干命中未返回').toBeTruthy()
    // 与同步同源函数结果一致（相同库同一查询，排除 worker 自带只读连接开销）
    const direct = searchHistoryWithDb(db, '浙江', '', 12)
    expect((byStem.result.list || []).map((x) => x.contentSig).sort()).toEqual((direct.list || []).map((x) => x.contentSig).sort())
    // 空查询/缺库防御
    const empty = await jobs.run('historySearch', { q: '   ', module: '', limit: 12 })
    expect(empty.ok).toBe(true)
    expect(empty.result.list).toEqual([])
    await jobs.close(2000)
    const refused = await jobs.run('historySearch', { q: '浙江', module: '', limit: 12 })
    expect(refused.ok).toBe(false)
    expect(refused.aborted).toBe(true)
  })
})
