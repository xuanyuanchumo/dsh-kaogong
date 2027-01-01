/**
 * tests/unit/pool-query-optimizations.test.mjs — 抽题热路径有界查询的语义回归
 *
 * 覆盖 `loadQuestionImageWindow`（/api/pool/questions 的带图补足窗口）：
 *   · 只返回 has_image=1、非占位、单选的题；占位与多选不能从补足后门混入。
 *   · module/source/category/kadian/has 过滤与主候选查询同口径（category ∪ qtype、kadian 模糊、has 任一）。
 *   · 多探针去重后有界（≤limit），canonical_id 不重复；确定性伪随机种子保证可重复。
 *   · 空/未就绪 db 防御，非法 limit 返回空。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { loadQuestionImageWindow } from '../../dist/server/poolQuestions.js'
import { makePoolSampler } from '../../dist/server/poolSample.js'
import { poolRowToQuestion } from '../../dist/server/poolProjection.js'
import { getCachedStats, invalidateStatsCache, statsCacheStatus } from '../../dist/adapters/poolStatsCache.js'
import { errFields } from '../../dist/shared/errors.js'

/** 可重复的 Math.random（LCG）；每个用例结束后恢复全局。 */
function seedRandom(seed = 123456789) {
  let s = seed >>> 0
  return vi.spyOn(Math, 'random').mockImplementation(() => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  })
}

function makeDb() {
  const db = new DatabaseSync(':memory:')
  // 字段名与真实库的读列一致（seedRows 只插用到的列，其余用 NULL/默认值，不伪造生产写入路径）。
  db.exec(`CREATE TABLE question (
    id INTEGER PRIMARY KEY, canonical_id TEXT, qid TEXT, source_id TEXT, local_key TEXT,
    module TEXT, category TEXT, kadian TEXT, qtype TEXT, stem TEXT, options TEXT, answer TEXT,
    analysis TEXT, reasoning TEXT, fastest TEXT, pitfalls TEXT, mother TEXT, doubt TEXT, ask_model TEXT,
    group_material TEXT DEFAULT '', group_material_no INTEGER DEFAULT 0, material_ref TEXT DEFAULT '',
    images TEXT DEFAULT '', has_image INTEGER, paper TEXT, paper_id TEXT, region TEXT, year INTEGER,
    freq INTEGER, seq INTEGER, is_placeholder INTEGER, is_single_choice INTEGER, n_paper INTEGER DEFAULT 0
  )`)
  return db
}

/** 固定小型题库：每个字段分布都可预测，同时含必须被排除的行。 */
function seedRows(db) {
  const ins = db.prepare(`INSERT INTO question
    (id, canonical_id, module, source_id, kadian, category, qtype, has_image, is_placeholder, is_single_choice, reasoning, analysis, stem)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (let i = 1; i <= 300; i++) {
    const image = i % 3 === 0 ? 1 : 0
    // 真实存在 has_image=1 但题干不含 kgimg 的行（旧副本 1,526 条）；补足窗口必须排除。
    // 也给非图片行一个不带占位的普通文本，避免误判为带图。
    const placeholder = i % 29 === 0 ? 1 : 0
    const multi = i % 31 === 0 ? 0 : 1
    const mod = i % 2 === 0 ? '判断推理' : '资料分析'
    const src = i % 5 === 0 ? 'xingce-app' : (i % 7 === 0 ? 'gk-tuxing' : 'naoku')
    // 只有部分题有 category；另一些把题型写在 qtype（与真实池的 category/qtype 并集口径一致）。
    const category = i % 4 === 0 ? '片段阅读' : (i % 4 === 1 ? '' : '逻辑判断')
    const qtype = i % 4 === 1 ? '片段阅读' : (i % 3 === 0 ? 'single' : '逻辑判断')
    let kadian = '逻辑判断-加强削弱'
    if (i % 11 === 0) kadian = '图形推理'
    if (i % 13 === 0) kadian = '图形推理_100%特殊'
    if (i % 17 === 0) kadian = '推理X100Y干扰'
    // 每 5 道 has_image=1 的题里放 1 道无 kgimg 占位（如实际标志错配），验证窗口只返回可展示图片题。
    const stem = image ? (i % 5 === 0 ? '有图标志但题干无占位' : `题干带图【图:kgimg://img-${i}.png】`) : '普通单选题'
    ins.run(i, `q:${i}`, mod, src, kadian, category, qtype, image, placeholder, multi,
      i % 6 === 0 ? '有推理链' : '', i % 8 === 0 ? '有解析' : '', stem)
  }
  // 同题多源版本：canonical_id 重复也必须只出现一次。
  ins.run(301, 'q:3', '判断推理', 'gk-tuxing', '图形推理', '片段阅读', 'single', 1, 0, 1, '', '', '题干带图【图:kgimg://img-3.png】')
  ins.run(302, 'q:6', '判断推理', 'xingce-app', '逻辑判断-加强削弱', '片段阅读', 'single', 1, 0, 1, '有推理链', '', '题干带图【图:kgimg://img-6.png】')
}

afterEach(() => vi.restoreAllMocks())

describe('loadQuestionImageWindow 有界带图补足窗口', () => {
  it('无过滤时返回 ≤limit 条、canonical_id 唯一，且全部是 has_image=1 的非占位单选题', () => {
    const db = makeDb(); seedRows(db)
    seedRandom()
    const rows = loadQuestionImageWindow(db, {}, 25)
    expect(rows.length).toBe(25)
    expect(new Set(rows.map(r => r.canonical_id)).size).toBe(rows.length)
    for (const r of rows) {
      expect(['判断推理', '资料分析']).toContain(r.module)
      expect(r.source_id).not.toBe('')
      // 不以 has_image 标志单独放行：每行都必须实际带可显示 kgimg 占位。
      expect(r.canonical_id).not.toBe('q:15') // i%3=0 且有 has_image=1，但 i%5=0 无 kgimg（保留单源种子用于反例）
      const srcRow = db.prepare('SELECT stem FROM question WHERE canonical_id = ? LIMIT 1').get(r.canonical_id)
      expect(String(srcRow?.stem || '')).toContain('kgimg://')
    }
    // 样本来自多个来源（旧版单一连续 id 窗口会全部落在同一聚簇来源）。
    expect(new Set(rows.map(r => r.source_id)).size).toBeGreaterThanOrEqual(2)
    db.close()
  })

  it('module/source/category(qtype 并集)/kadian(模糊) 条件在 SQL 侧全部 honour', () => {
    const db = makeDb(); seedRows(db)
    seedRandom(7)
    const byMod = loadQuestionImageWindow(db, { moduleName: '判断推理' }, 40)
    expect(byMod.length).toBeGreaterThan(5)
    expect(byMod.every(r => r.module === '判断推理')).toBe(true)

    const bySource = loadQuestionImageWindow(db, { source: 'xingce-app' }, 20)
    expect(bySource.length).toBeGreaterThan(0)
    expect(bySource.every(r => r.source_id === 'xingce-app')).toBe(true)

    const byCat = loadQuestionImageWindow(db, { category: '片段阅读' }, 250)
    expect(byCat.length).toBeGreaterThan(0)
    expect(byCat.every(r => r.category === '片段阅读' || r.qtype === '片段阅读')).toBe(true)

    const fuzzy = loadQuestionImageWindow(db, { kadian: '图形推理' }, 250)
    expect(fuzzy.length).toBeGreaterThan(0)
    expect(fuzzy.every(r => String(r.kadian).includes('图形推理'))).toBe(true)

    const escaped = loadQuestionImageWindow(db, { kadian: '推理_100%' }, 250)
    expect(escaped.length).toBeGreaterThan(0)
    // 下划线与百分号被转义成字面量：不能把 '推理X100Y干扰' 之类当通配命中。
    expect(escaped.every(r => String(r.kadian).includes('推理_100%'))).toBe(true)
    expect(escaped.some(r => String(r.kadian).includes('推理X100Y干扰'))).toBe(false)

    const has = loadQuestionImageWindow(db, { hasCols: ['reasoning'] }, 250)
    expect(has.length).toBeGreaterThan(0)
    // 窗口仅投影补足所需字段（不携带 reasoning 大列）；用独立查询核对 SQL 过滤确实命中有推理行的题。
    const reasoningStmt = db.prepare('SELECT 1 AS ok FROM question WHERE canonical_id = ? AND LENGTH(reasoning) > 0 LIMIT 1')
    expect(has.every(r => !!reasoningStmt.get(r.canonical_id))).toBe(true)
    expect(has.every(r => r.reasoning === undefined)).toBe(true)
    const hasAnalysis = loadQuestionImageWindow(db, { hasCols: ['analysis'] }, 250)
    const analysisStmt = db.prepare('SELECT 1 AS ok FROM question WHERE canonical_id = ? AND LENGTH(analysis) > 0 LIMIT 1')
    expect(hasAnalysis.length).toBeGreaterThan(0)
    expect(hasAnalysis.every(r => !!analysisStmt.get(r.canonical_id))).toBe(true)
    db.close()
  })

  it('命中量不足 probeSize 时返回该过滤域的完整可用集（∪ qtype/category），不静默丢题', () => {
    const db = makeDb(); seedRows(db)
    seedRandom(42)
    const expected = []
    for (let i = 1; i <= 300; i++) {
      // has_image=1 之外必须同时有题干 kgimg 占位（排除 i%5===0 的有标志无占位反例）与非占位单选。
      if (i % 3 !== 0 || i % 5 === 0 || i % 29 === 0 || i % 31 === 0) continue
      if (i % 4 !== 0 && i % 4 !== 1) continue
      expected.push(`q:${i}`)
    }
    // 加一条语义反例：有 has_image 标志但题干无 kgimg 的行不得出现在窗口。
    const badId = 'q:15'
    db.prepare("INSERT OR IGNORE INTO question (id, canonical_id, module, source_id, kadian, category, qtype, has_image, is_placeholder, is_single_choice, stem, options, answer, reasoning, analysis) VALUES (999, ?, '判断推理', 'gk-tuxing', '逻辑判断', '片段阅读', '逻辑判断', 1, 0, 1, '有图标记但没有可显示图', '', '', '', '')").run(badId)
    expect(expected).not.toContain(badId)
    // 原始行里 q:3/q:6 有跨源重复 canonical_id；按 canonical_id 去重后仍应齐全。
    // （seedRows 的 q:3/q:6 分别带 has_image=1；若原始行被排除（非 3 倍数等），见下方以实际 SQL 结果为准。）
    const rows = loadQuestionImageWindow(db, { category: '片段阅读' }, 256)
    const ids = rows.map(r => r.canonical_id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.length).toBeLessThan(256)
    expect(rows.every(r => r.category === '片段阅读' || r.qtype === '片段阅读')).toBe(true)
    expect(ids).not.toContain(badId)
    // 期望集合至少包含所有非重复目标（按规范 SQL 口径），且被排除的反例不出现。
    for (const id of expected) expect(ids).toContain(id)
    db.close()
  })

  it('输入边界：limit<=0 / 无 db / 未知来源 返回空；不会抛出', () => {
    const db = makeDb(); seedRows(db)
    expect(loadQuestionImageWindow(db, {}, 0)).toEqual([])
    expect(loadQuestionImageWindow(db, {}, -5)).toEqual([])
    expect(loadQuestionImageWindow(null, {}, 10)).toEqual([])
    expect(loadQuestionImageWindow(db, { source: 'no-such-source' }, 10)).toEqual([])
    expect(loadQuestionImageWindow(db, { moduleName: '不存在的模块' }, 10)).toEqual([])
    db.close()
  })
})

describe('poolSample 材料组按模块懒建/有界缓存（不新增统计 key）', () => {
  afterEach(() => invalidateStatsCache('pool-sample-test-cleanup'))

  it('只在静态 materialGroups key 中按请求模块建立有界子索引；空模块不驻留；用户写不清空', async () => {
    const db = makeDb(); seedRows(db)
    // 真实题库的题干与选项是普通文本/A-D 选项集合；最小夹具用合法单选取文本，只有选中的行必须可作答。
    db.prepare('UPDATE question SET options = ?, answer = ?, stem = ?').run(JSON.stringify({ A: '甲', B: '乙', C: '丙', D: '丁' }), 'A', '某道正常单选题')
    // 只标记实际有组员的行；i%5===0 的行在真实窗口不返回，不影响材料组索引断言。
    db.prepare("UPDATE question SET group_material = '共享材料甲', group_material_no = 1 WHERE id IN (6, 12, 18, 24, 36, 42, 48, 54)").run()
    db.prepare("UPDATE question SET id = id + 1000, canonical_id = canonical_id || '-b', group_material = '共享材料B', group_material_no = 2 WHERE id IN (102, 204)").run()
    const sampler = makePoolSampler({ requireDb: () => db, getCachedStats, errFields, rowToQuestion: poolRowToQuestion })
    invalidateStatsCache('test-baseline')
    const first = sampler({ module: '判断推理', count: 3 })
    expect(first.error).toBeUndefined()
    expect(first.count).toBeGreaterThan(0)
    // 静态 key 名保持 materialGroups，不产生未登记的动态缓存 key。
    expect(statsCacheStatus().keys).toEqual(['materialGroups'])
    const root = getCachedStats('materialGroups', () => ({ scopes: new Map() })).data
    // matIdx 仅保留真实有组数据的模块作用域；重复调用不产生重复作用域。
    expect([...root.scopes.keys()]).toContain('判断推理')
    sampler({ module: '判断推理', count: 3 })
    expect([...root.scopes.keys()].filter(k => k === '判断推理')).toHaveLength(1)

    // 未知 module 只返回业务空集，不能给嵌套 Map 留下任意键。
    const missing = sampler({ module: '任意未知模块', count: 3 })
    expect(missing.error).toBeTruthy()
    expect(root.scopes.has('任意未知模块')).toBe(false)

    // 用户写 user 不清空该作用域；题目变更则由既有依赖表清掉整个 materialGroups 缓存。
    const { invalidateStatsCacheFor } = await import('../../dist/adapters/poolStatsCache.js')
    invalidateStatsCacheFor('user')
    expect([...getCachedStats('materialGroups', () => ({ scopes: new Map() })).data.scopes.keys()]).toContain('判断推理')
    invalidateStatsCacheFor('question')
    expect(statsCacheStatus().keys).not.toContain('materialGroups')
    db.close()
  })
})
