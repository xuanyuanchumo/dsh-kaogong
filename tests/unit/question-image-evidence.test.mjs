/**
 * 题目图片证据（has_image）与上游 HTML 归一回归。
 * 只用临时 SQLite fixture 与系统临时目录，不读取/写入真实数据根。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { kgStripHtmlKeepImg, questionHasImageEvidence, QUESTION_IMAGE_EVIDENCE_SQL, recomputeQuestionImageFlag } from '../../dist/adapters/questionImageEvidence.js'
import { prepareQuestionUpsert, upsertQuestionBundle, questionRow, QUESTION_COLS } from '../../dist/adapters/poolUpsert.js'
import { backfillQuestionImageFlags } from '../../dist/adapters/poolMaintenance.js'
import { ingestXingceAppSource } from '../../dist/adapters/poolSourceJson.js'
import { makePoolSampler } from '../../dist/server/poolSample.js'
import { poolRowToQuestion } from '../../dist/server/poolProjection.js'
import { getCachedStats, invalidateStatsCache } from '../../dist/adapters/poolStatsCache.js'
import { errFields } from '../../dist/shared/errors.js'

const MIN = `CREATE TABLE question(id INTEGER PRIMARY KEY AUTOINCREMENT, canonical_id TEXT UNIQUE, qid TEXT DEFAULT '', fp TEXT DEFAULT '', source_id TEXT DEFAULT '', local_key TEXT DEFAULT '', module TEXT DEFAULT '', category TEXT DEFAULT '', kadian TEXT DEFAULT '', rule_type TEXT DEFAULT '', qtype TEXT DEFAULT '', ask_model TEXT DEFAULT '', stem TEXT DEFAULT '', options TEXT DEFAULT '', answer TEXT DEFAULT '', analysis TEXT DEFAULT '', reasoning TEXT DEFAULT '', fastest TEXT DEFAULT '', pitfalls TEXT DEFAULT '', mother TEXT DEFAULT '', doubt TEXT DEFAULT '', related TEXT DEFAULT '', group_material TEXT DEFAULT '', group_material_no INTEGER DEFAULT 0, material_ref TEXT DEFAULT '', images TEXT DEFAULT '[]', has_image INTEGER DEFAULT 0, freq REAL DEFAULT 0, paper TEXT DEFAULT '', region TEXT DEFAULT '', year TEXT DEFAULT '', seq INTEGER DEFAULT 0, n_paper INTEGER DEFAULT 0, updated_at TEXT DEFAULT '', content_fp TEXT DEFAULT '', is_placeholder INTEGER DEFAULT 0, is_single_choice INTEGER DEFAULT 0);
CREATE TABLE question_source(canonical_id TEXT, source_id TEXT, local_key TEXT, paper TEXT, region TEXT, year TEXT, seq INTEGER, path TEXT DEFAULT '', PRIMARY KEY(canonical_id, source_id, local_key));
CREATE TABLE relation(src_id TEXT, dst_id TEXT, rel_type TEXT, src_kind TEXT, dst_kind TEXT, weight REAL, evidence TEXT DEFAULT '', PRIMARY KEY(src_id,dst_id,rel_type));
CREATE TABLE question_analysis(canonical_id TEXT, source_id TEXT, local_key TEXT, analysis TEXT, answer TEXT, at TEXT DEFAULT '', PRIMARY KEY(canonical_id, source_id, local_key));
CREATE TABLE migration(id TEXT PRIMARY KEY, applied_at TEXT, ok INTEGER, detail TEXT);
`
const dirs = []
afterEach(() => {
  invalidateStatsCache('image-evidence-test-cleanup')
  for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true }) } catch { /* 已清理 */ }
})

/** 与生产 SQL 常量同一条表达式；不另写第二个判据。 */
function dbSqlCase(q) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE question(stem TEXT, options TEXT, group_material TEXT, images TEXT, analysis TEXT)')
  db.prepare('INSERT INTO question(stem,options,group_material,images,analysis) VALUES(?,?,?,?,?)').run(q.stem, q.options, q.groupMaterial, q.images, q.analysis ?? '')
  const v = db.prepare(`SELECT CASE WHEN ${QUESTION_IMAGE_EVIDENCE_SQL} THEN 1 ELSE 0 END AS e FROM question`).get().e
  db.close()
  return Number(v)
}

describe('question image evidence contract', () => {
  it('归一选项 HTML：本地图片转 kgimg，其他标签剥离，保留 svg 选项', () => {
    expect(kgStripHtmlKeepImg('<p>电阻<img flag="tex" src="../90-图片/公式图/a.png" />变小</p><br><span>x</span>'))
      .toBe('电阻【图:kgimg://90-图片/公式图/a.png】变小x')
    // 与既有 stripHtmlKeepImg 同口径：仅本地图占位化；外链 HTML 标签不作已落盘图证据。
    expect(kgStripHtmlKeepImg('<p>外链<img src="https://example.invalid/a.png" /></p>')).toBe('外链')
    expect(kgStripHtmlKeepImg('')).toBe('')
    expect(kgStripHtmlKeepImg('<p>A&nbsp;B</p>')).toBe('A B')
    // 上游转义后的属性必须也能还原为占位（不是只修入库前裸 HTML）。
    expect(kgStripHtmlKeepImg('<p>电阻<img flag="tex" src="../90-图片/a.png" /></p>')).toBe('电阻【图:kgimg://90-图片/a.png】')
  })

  it('证据只认题面/选项/材料与 images 资产；解析图、空清单、坏 JSON、HTML 属性文本均不误判', () => {
    const base = { stem: '纯文本', options: '{"A":"甲","B":"乙"}', groupMaterial: '', images: '[]', analysis: '解析有【图:kgimg://90-图片/a.png】' }
    expect(questionHasImageEvidence(base)).toBe(false)
    expect(questionHasImageEvidence({ ...base, stem: '【图:kgimg://90-图片/公式/a.webp】' })).toBe(true)
    expect(questionHasImageEvidence({ ...base, options: '{"A":"【图:kgimg://90-图片/公式/a.webp】"}' })).toBe(true)
    expect(questionHasImageEvidence({ ...base, groupMaterial: '材料![](图片/a.png)' })).toBe(true)
    expect(questionHasImageEvidence({ ...base, stem: '题目![](图片/assets-fenbi/x.png)' })).toBe(true)
    expect(questionHasImageEvidence({ ...base, images: JSON.stringify([{ source: 'gk-tuxing', relPath: 'assets/q/a.png' }]) })).toBe(true)
    // 判据是「候选证据」：孤立 ! / [ 或顺序不成立不算；SQL 与纯函数对同一组边界样本结果一致。
    const cases = [
      [{ stem: '选项含 ! 与 [注释](不是图)', options: '{}', groupMaterial: '', images: '[]', analysis: '' }, false],
      [{ stem: '题面有 <IMG src="local.png">', options: '{}', groupMaterial: '', images: '[]', analysis: '' }, true],
      [{ stem: '题面有 <imgx 前缀仅作候选，不证明资产存在', options: '{}', groupMaterial: '', images: '[]', analysis: '' }, true],
      [{ stem: '空目标 ![]() 仍是 Markdown 图语法候选', options: '{}', groupMaterial: '', images: '[]', analysis: '' }, true],
      [{ stem: '普通纯文字题面', options: '{}', groupMaterial: '', images: '[]', analysis: '解析有 ![图](解析图.png)' }, false],
      [{ stem: '文字 ](x) 在 ![图] 之前，顺序不成立', options: '{}', groupMaterial: '', images: '[]', analysis: '' }, false],
      [{ stem: '正常文字 ![](a.png)', options: '{}', groupMaterial: '', images: '[]', analysis: '' }, true],
    ]
    for (const [row, expected] of cases) {
      expect(questionHasImageEvidence(row), JSON.stringify(row)).toBe(expected)
      expect(dbSqlCase(row), JSON.stringify(row)).toBe(expected ? 1 : 0)
    }
    expect(questionHasImageEvidence({ ...base, images: '{not-json' })).toBe(false)
    expect(questionHasImageEvidence({ ...base, images: '{"a":1}' })).toBe(false)
    expect(questionHasImageEvidence(null)).toBe(false)
  })

  it('写入/合并/重算与 SQL 判据单一来源：分析图不升标志，合并后不丢已有标志，可按需翻 0→1', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(MIN)
    const ins = prepareQuestionUpsert(db)
    expect(QUESTION_COLS.split(',').length).toBe(questionRow({ canonicalId: 'x' }).length)
    upsertQuestionBundle(ins, {
      canonicalId: 'q:formula', sourceId: 'xingce-app', stem: '咖啡机利润为【图:kgimg://90-图片/公式图/a.png】，求原价', options: '{"A":"1","B":"2"}',
      answer: 'A', analysis: '解析有![解析图](图片/x.png)', hasImage: 0, contentFp: '',
    }, {}, { db })
    expect(db.prepare('SELECT has_image FROM question WHERE canonical_id=?').get('q:formula').has_image).toBe(1)
    // 已合并的主行已有题面图，后续跨源解释文本无图不得被重算洗成 0。
    // AUDIT-10：同 source_id 是「同源修订」（允许更新题面），这里模拟跨源合并必须用他源 id。
    db.prepare("UPDATE question SET has_image=1, stem='![](图片/assets/g.png)' WHERE canonical_id='q:formula'").run()
    upsertQuestionBundle(ins, { canonicalId: 'q:formula', sourceId: 'gk-tuxing', stem: '其他来源贡献', hasImage: 1, contentFp: '' }, {}, { db })
    recomputeQuestionImageFlag(db, 'q:formula')
    expect(db.prepare('SELECT has_image FROM question WHERE canonical_id=?').get('q:formula').has_image).toBe(1)
    // malformed/object JSON 不把行误标为有图，也不抛错中断批量。
    db.prepare("INSERT INTO question(canonical_id, stem, images, has_image, is_placeholder, is_single_choice) VALUES('q:bad','文字','{bad',1,0,1)").run()
    expect(questionHasImageEvidence({ stem: '文字', images: '{bad' })).toBe(false)
    expect(db.prepare(`SELECT CASE WHEN ${QUESTION_IMAGE_EVIDENCE_SQL} THEN 1 ELSE 0 END AS e FROM question WHERE canonical_id='q:bad'`).get().e).toBe(0)
    const r = backfillQuestionImageFlags(db)
    expect(r.updated).toBe(1)
    expect(backfillQuestionImageFlags(db).updated).toBe(0)
    db.close()
  })

  it('xingce-app producer：HTML 选项归一并转 kgimg；解析图、空资产不升标志；多字段图片清单不丢；重跑幂等', () => {
    const repo = mkdtempSync(join(tmpdir(), 'kg-img-ingest-')); dirs.push(repo)
    const dataDir = join(repo, 'xingce-app', 'web', 'public', 'data'); mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'manifest.json'), JSON.stringify({ modules: { '常识判断': { file: '常识.json' } } }))
    writeFileSync(join(dataDir, '常识.json'), JSON.stringify([
      { id: '1', module: '常识判断', qtype: '常识', stem: '<p>这是一道带公式选项的单选题</p>', options: [
        { label: 'A', text: '<p>电阻<img flag="tex" src="../90-图片/公式图/a.png" />变小</p>', is_correct: false },
        { label: 'B', text: '<p>灯泡变暗</p>', is_correct: true }, { label: 'C', text: '电流变大' }, { label: 'D', text: '总电阻变大' }],
        answer: 'B', analysis: '<p>解析可用<img src="../90-图片/解析图/ana.png" /></p>' },
      { id: '2', module: '常识判断', qtype: '常识', stem: '<p>这是一道题面含图片的单选题</p>', options: [{ label: 'A', text: '甲', is_correct: true }, { label: 'B', text: '乙' }],
        answer: 'A', analysis: '纯文解析', material_content: '<p>看题图<img src="../90-图片/题目图/stem.png" /></p>', material: '材料 1' },
      { id: '3', module: '常识判断', qtype: '常识', stem: '无图题（仅svg选项）', options: [{ label: 'A', text: '甲', svg: '<svg></svg>', is_correct: true }, { label: 'B', text: '乙' }], answer: 'A', analysis: '文字' },
    ]))
    const db = new DatabaseSync(':memory:'); db.exec(MIN)
    const out = ingestXingceAppSource({ repoRoot: repo, db })
    expect(out.questions).toBe(3)
    const r1 = db.prepare("SELECT options, has_image, images FROM question WHERE canonical_id='q:xingce-app:1'").get()
    expect(r1.has_image).toBe(1)
    expect(JSON.parse(r1.options).A).toBe('电阻【图:kgimg://90-图片/公式图/a.png】变小')
    expect(JSON.parse(r1.options).B).toBe('灯泡变暗')
    expect(r1.options).not.toContain('<p')
    expect(r1.options).not.toContain('flag=')
    const refs = JSON.parse(r1.images).map(x => x.relPath)
    expect(refs).toContain('90-图片/公式图/a.png'); expect(refs).not.toContain('90-图片/解析图/ana.png')
    const r2 = db.prepare("SELECT options, has_image, images, group_material FROM question WHERE canonical_id='q:xingce-app:2'").get()
    expect(r2.has_image).toBe(1); expect(r2.group_material).toContain('【图:kgimg://90-图片/题目图/stem.png】')
    expect(JSON.parse(r2.images).map(x => x.relPath)).toContain('90-图片/题目图/stem.png')
    // AUDIT-09：SVG 选项已转为安全 data:image/svg+xml 并作为可渲染配图，计入图片证据；
    // 只有纯文本题（无图/无 SVG）才 has_image=0。
    expect(db.prepare("SELECT has_image FROM question WHERE canonical_id='q:xingce-app:3'").get().has_image).toBe(1)
    expect(String(db.prepare("SELECT options FROM question WHERE canonical_id='q:xingce-app:3'").get().options)).toContain('data:image/svg+xml')
    expect(backfillQuestionImageFlags(db).updated).toBe(0)
    // 模拟修复前旧库：第一行被旧提取丢失选项公式图 -> flag=0；随后后台回填只重算该派生列。
    db.prepare("UPDATE question SET has_image=0 WHERE canonical_id='q:xingce-app:1'").run()
    expect(backfillQuestionImageFlags(db).updated).toBe(1)
    expect(db.prepare("SELECT has_image FROM question WHERE canonical_id='q:xingce-app:1'").get().has_image).toBe(1)
    // 同一源重复摄入不应重复图片清单或改变核心题面。
    const again = ingestXingceAppSource({ repoRoot: repo, db })
    expect(again.questions).toBe(3)
    expect(JSON.parse(db.prepare("SELECT images FROM question WHERE canonical_id='q:xingce-app:1'").get().images).length).toBe(refs.length)
    db.close()
  })

  it('抽样 L1 不因旧库 has_image=0 丢真实题面 kgimg（最终仍按题面可展示图筛）', () => {
    const db = new DatabaseSync(':memory:'); db.exec(MIN)
    const sel = { A: '甲', B: '乙', C: '丙', D: '丁' }
    const add = db.prepare("INSERT INTO question(canonical_id,source_id,module,stem,options,answer,has_image,is_placeholder,is_single_choice) VALUES(?,?,?,?,?,?,?,0,1)")
    for (let i = 0; i < 6; i++) add.run('q:good:' + i, 'xingce-app', '判断推理', `题面带公式【图:kgimg://90-图片/公式图/g${i}.png】测试`, JSON.stringify(sel), 'A', 0)
    for (let i = 0; i < 10; i++) add.run('q:no:' + i, 'xingce-app', '判断推理', `普通纯文本题 ${i}`, JSON.stringify(sel), 'A', 1)
    invalidateStatsCache('image-evidence-test-seed')
    const sampler = makePoolSampler({ requireDb: () => db, getCachedStats, errFields, rowToQuestion: poolRowToQuestion })
    const r = sampler({ module: '判断推理', count: 4 })
    expect(r.error).toBeUndefined()
    expect(r.questions.filter(q => String(q.stem).includes('kgimg://')).length).toBeGreaterThanOrEqual(2)
    expect(r.questions.every(q => !q.stem.includes('<img') && typeof q.options === 'object')).toBe(true)
    db.close()
  })
})
