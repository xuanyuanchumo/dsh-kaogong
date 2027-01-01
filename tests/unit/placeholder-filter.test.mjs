/**
 * tests/unit/placeholder-filter.test.mjs —— cycle-75 BL-DATA-06 守卫
 *
 * 真实库实测（2026-12-22）：250 道占位题（题干「粉笔暂未收录本题（来源缺题，题位保留）」，
 * options/answer 全空）被正常入库，而抽题 SQL 完全不看题干有效性 →
 * 用户抽到这种题：看到一行「暂未收录」，不能作答、不能判分、没有解释。
 *
 * 本守卫锁定三件事：
 *   ① 判据本身正确（真占位必中；申论主观题与正常题绝不误杀）
 *   ② 两个抽题入口都接入（sampleQuestions + /api/pool/questions）——含「后门」通道
 *   ③ SQL 与 JS 两侧判据同源（改一处必须改另一处，防漂移）
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { KG_PLACEHOLDER_MARKERS, KG_PLACEHOLDER_SQL, KG_PLACEHOLDER_POSITIVE_SQL, kgIsPlaceholderQuestion } from '../../dist/shared/kernel.js'

import { readFamily } from '../_harness/src-scan.mjs'

/**
 * poolDb 职责族源码（BL-SPLIT-01 后原 poolDb.ts 已按职责拆成 8 个文件）。
 * 静态守卫的意图是「这个存储层里有没有某段实现」，与「它写在哪个文件」无关——
 * 写死单一路径会在每次拆分后假红，而假红会训练人忽略门禁。
 * 族定义见 tests/_harness/src-scan.mjs 的 FAMILIES.poolDb（单一事实源）。
 */
const readPdbFamily = () => readFamily('poolDb')

const ROOT = process.cwd()
// 抽题/检索/重建已按职责拆分到 poolApi 族，读族而不是读单文件
const POOL_API_SRC = () => readFamily('poolApi')

describe('BL-DATA-06 占位题判据', () => {
  it('真占位题（标记词 + 无选项 + 无答案）必须判为占位', () => {
    const q = { stem: '粉笔暂未收录本题（来源缺题，题位保留）', options: {}, answer: '' }
    expect(kgIsPlaceholderQuestion(q)).toBe(true)
  })

  it('申论主观题（无选项但**有答案**）绝不能被误杀', () => {
    // 真实库有 420 道这种题，一刀切「无选项即剔除」会把整个申论练掉
    const q = { stem: '请根据给定材料，概括当前基层治理面临的主要问题。', options: {}, answer: '一是…二是…' }
    expect(kgIsPlaceholderQuestion(q)).toBe(false)
  })

  it('正常选择题（有选项无标记词）不能被误杀', () => {
    const q = { stem: '下列说法正确的是：', options: { A: '甲', B: '乙' }, answer: 'A' }
    expect(kgIsPlaceholderQuestion(q)).toBe(false)
  })

  it('题干提到标记词但内容是真题（有选项有答案）不能误杀', () => {
    // 有些解析会提到「本题暂未收录解析」——只满足标记词一条，不是占位题
    const q = { stem: '本题暂未收录解析，以下推断正确的是：', options: { A: '甲', B: '乙' }, answer: 'B' }
    expect(kgIsPlaceholderQuestion(q)).toBe(false)
  })

  it('null/畸形输入不抛错（total 函数纪律）', () => {
    expect(kgIsPlaceholderQuestion(null)).toBe(false)
    expect(kgIsPlaceholderQuestion(undefined)).toBe(false)
    expect(kgIsPlaceholderQuestion({})).toBe(false)
    expect(kgIsPlaceholderQuestion({ stem: 123 })).toBe(false)
    expect(kgIsPlaceholderQuestion({ stem: '暂未收录', options: '{}', answer: '' })).toBe(true)
  })

  it('SQL 片段与 JS 判据共用同一组标记词（同源防漂移）', () => {
    for (const m of KG_PLACEHOLDER_MARKERS) {
      expect(KG_PLACEHOLDER_SQL).toContain(m)
      expect(KG_PLACEHOLDER_POSITIVE_SQL).toContain(m)
    }
    // 排除片段必须以 ( 开头（可安全拼进 WHERE），且是 NOT 语义
    expect(KG_PLACEHOLDER_SQL.trimStart().startsWith('(')).toBe(true)
    expect(KG_PLACEHOLDER_SQL).toMatch(/^\(NOT /)
    /**
     * 正向片段必须是排除片段的**谓词取反**（迁移用它 `SET is_placeholder = 1`）。
     * 不比较字符串形态（括号层数会随作者写法变化，是脆弱断言），
     * 而是比较**核心谓词体**：把两边的括号与空白全部剥掉后，
     * 排除侧去掉开头的 NOT 必须与正向侧完全一致。
     */
    const core = (s) => s.replace(/[()\s]/g, '')
    const negCore = core(KG_PLACEHOLDER_SQL).replace(/^NOT/, '')
    expect(negCore).toBe(core(KG_PLACEHOLDER_POSITIVE_SQL))
  })
})

describe('BL-DATA-06 性能：请求路径必须用物化列，不得用 LIKE 判据', () => {
  it('请求路径用 is_placeholder = 0（走部分索引，实测 6.4ms）', () => {
    const src = POOL_API_SRC()
    expect(src).toMatch(/PH_WHERE = 'is_placeholder = 0 AND is_single_choice = 1'/)
    // 反向：请求路径不得直接拼 LIKE 判据（实测 439ms，慢 68 倍）
    expect(src).not.toMatch(/joinWhere\(KG_PLACEHOLDER_SQL\)/)
    expect(src).not.toMatch(/WHERE has_image = 1 AND \$\{KG_PLACEHOLDER_SQL\}/)
  })

  it('物化列有部分索引（否则 6.4ms 收益不成立）', () => {
    const src = readPdbFamily()
    expect(src).toMatch(/CREATE INDEX IF NOT EXISTS ix_q_notph ON question\(id\) WHERE is_placeholder = 0/)
  })

  it('迁移先把 NULL 收敛（COALESCE 会破坏索引匹配）', () => {
    const src = readPdbFamily()
    expect(src).toMatch(/export function backfillPlaceholderFlags/)
    const fn = src.match(/export function backfillPlaceholderFlags[\s\S]*?\n\}/)
    expect(fn).toBeTruthy()
    // 必须同时写 1（正向判据）和 0（其余），且都以 IS NULL 为条件（幂等）
    expect(fn[0]).toMatch(/SET is_placeholder = 1 WHERE is_placeholder IS NULL/)
    expect(fn[0]).toMatch(/SET is_placeholder = 0 WHERE is_placeholder IS NULL/)
    expect(fn[0]).toMatch(/KG_PLACEHOLDER_POSITIVE_SQL/)
  })

  it('写侧也写 is_placeholder（否则重建后新行 NULL → 抽不到题）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/adapters/poolUpsert.ts'), 'utf8')
    const fn = src.match(/UPDATE question SET is_placeholder = \?, is_single_choice = \? WHERE canonical_id = \?/)
    expect(fn).toBeTruthy()
    const bundle = src.match(/export function upsertQuestionBundle[\s\S]*?\n\}/)
    expect(bundle).toBeTruthy()
    expect(bundle[0]).toMatch(/kgIsPlaceholderQuestion/)
  })
})

describe('BL-DATA-06 两个抽题入口均接入过滤', () => {
  it('sampleQuestions 的四层查询走 joinWhereSafe（含占位过滤）', () => {
    const src = POOL_API_SRC()
    // 四层共用 layerQuery 一个 SQL 通道——必须用 safe 版本
    expect(src).toMatch(/joinWhereSafe/)
    const layer = src.match(/const layerQuery = [\s\S]*?\n    \}/)
    expect(layer).toBeTruthy()
    expect(layer[0]).toMatch(/joinWhereSafe\(extraWhere\)/)
    // 反向：不得残留裸 joinWhere(extraWhere) 在层查询里
    expect(layer[0]).not.toMatch(/joinWhere\(extraWhere\)/)
  })

  it('/api/pool/questions 候选查询用 wSafe（含占位过滤）；随机 id 子查询也带同一 wSafe', () => {
    const src = POOL_API_SRC()
    expect(src).toMatch(/const wSafe = /)
    // 先取有界随机 id 再回表读宽列；全表/整域 ORDER BY RANDOM 的旧形态不再作为候选读取。
    expect(src).toMatch(/FROM question WHERE id IN \(SELECT id FROM question \$\{wSafe\} ORDER BY RANDOM\(\) LIMIT 500\)/)
  })

  it('rowid 采样分支必须用物化列过滤单选/占位，JS 同源判据仅作二次兜底', () => {
    const src = POOL_API_SRC()
    const at = src.indexOf('  if (where.length === 0) {')
    expect(at).toBeGreaterThan(-1)
    const branch = src.slice(at, src.indexOf('\n  } else {', at))
    expect(branch).toMatch(/kgIsPlaceholderQuestion/)
    expect(branch).toContain('WHERE is_placeholder = 0 AND is_single_choice = 1')
    expect(branch).toContain('WHERE id >= ? AND is_placeholder = 0 AND is_single_choice = 1 LIMIT 1')
  })

  it('带图补足按请求条件在 SQL 侧过滤（占位/单选/kadian/has 均不能从后门塞回）', () => {
    const src = POOL_API_SRC()
    const at = src.indexOf('export function loadQuestionImageWindow(')
    expect(at, '带图有界窗口实现缺失').toBeGreaterThan(-1)
    // 取函数体直到下一个 export 声明，避免只锚单行文本；补足两处都经 imagePool/getQuestionImageWindow 同源。
    const end = src.indexOf('\nexport function handlePoolQuestions(', at)
    const fn = src.slice(at, end)
    expect(fn).toMatch(/has_image = 1/)
    // 结果层以 kgimg:// 占位判断真正可显示图；窗口必须同时要求真实占位，否则 has_image 与题干不一致时抽样缺图。
    expect(fn).toContain("stem LIKE '%kgimg://%'")
    expect(fn).toMatch(/is_placeholder = 0/)
    expect(fn).toMatch(/is_single_choice = 1/)
    expect(fn).toMatch(/if \(filter\.kadian\)/)
    expect(fn).toMatch(/if \(filter\.category\)/)
    expect(src).toMatch(/const imagePool = \(\): any\[\] => \(imgRows \?\?= loadQuestionImageWindow\(db, \{ moduleName, source, kadian, category, hasCols \}\)\)/)
    expect(src).not.toMatch(/getCachedStats\('imgPool'/)
  })
})

describe('BL-DATA-07 单选题可作答过滤（多选/空答案题不进单选题池）', () => {
  it('多选答案（ABCD/ABD/AC）必须判为不可作答', async () => {
    const { kgIsSingleChoiceAnswerable } = await import('../../dist/shared/kernel.js')
    for (const ans of ['ABCD', 'ABD', 'AC', 'BD', 'BCD']) {
      expect(kgIsSingleChoiceAnswerable({ stem: '下列说法正确的有：', options: { A: '1', B: '2' }, answer: ans }),
        `多选 ${ans} 不应进单选题池（用户只能点一个 → 恒判错、污染 SRS）`).toBe(false)
    }
  })

  it('空答案（无正确答案可判）必须判为不可作答', async () => {
    const { kgIsSingleChoiceAnswerable } = await import('../../dist/shared/kernel.js')
    expect(kgIsSingleChoiceAnswerable({ stem: '行测客观题但上游缺答案', options: { A: '1' }, answer: '' })).toBe(false)
    expect(kgIsSingleChoiceAnswerable({ stem: 'x', options: { A: '1' }, answer: null })).toBe(false)
    expect(kgIsSingleChoiceAnswerable({ stem: 'x', options: { A: '1' }, answer: undefined })).toBe(false)
  })

  it('正常单选 A-D 必须保留（含小写与空格）', async () => {
    const { kgIsSingleChoiceAnswerable } = await import('../../dist/shared/kernel.js')
    for (const ans of ['A', 'B', 'C', 'D', 'a', 'b', ' d ']) {
      expect(kgIsSingleChoiceAnswerable({ stem: '单选题', options: { A: '1', B: '2' }, answer: ans }),
        `单选 ${JSON.stringify(ans)} 应可作答`).toBe(true)
    }
  })

  it('占位题即使答案形态合法也不进池（两维度都要过）', async () => {
    const { kgIsSingleChoiceAnswerable } = await import('../../dist/shared/kernel.js')
    expect(kgIsSingleChoiceAnswerable({ stem: '粉笔暂未收录本题（来源缺题，题位保留）', options: {}, answer: '' })).toBe(false)
  })

  it('SQL 正片段与 JS 判据同义（单字母 A-D + 非占位）', async () => {
    const { KG_SINGLE_CHOICE_POSITIVE_SQL, KG_PLACEHOLDER_SQL } = await import('../../dist/shared/kernel.js')
    expect(KG_SINGLE_CHOICE_POSITIVE_SQL).toMatch(/LENGTH\(TRIM\(COALESCE\(answer,''\)\)\)\s*=\s*1/)
    expect(KG_SINGLE_CHOICE_POSITIVE_SQL).toContain("'A','B','C','D'")
    // 必须内嵌占位判据（两维度是「与」不是「或」）
    expect(KG_SINGLE_CHOICE_POSITIVE_SQL).toContain(KG_PLACEHOLDER_SQL)
  })

  it('请求路径双列过滤 + 两个索引（两条分支各一个，缺一则慢 29 倍）', () => {
    const poolApi = POOL_API_SRC()
    expect(poolApi).toMatch(/is_placeholder = 0 AND is_single_choice = 1/)
    const poolDb = readPdbFamily()
    // 按模块分支（主链路）
    expect(poolDb).toMatch(/ix_q_pool_mod ON question\(module, is_placeholder, is_single_choice\)/)
    // 无模块分支（实测缺它时 281ms vs 9.9ms）
    expect(poolDb).toMatch(/ix_q_pool_all ON question\(is_placeholder, is_single_choice, id\)/)
  })

  it('写侧同步写 is_single_choice（否则重建后新行 NULL → 抽不到题）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/adapters/poolUpsert.ts'), 'utf8')
    expect(src).toMatch(/is_placeholder = \?, is_single_choice = \?/)
    expect(src).toMatch(/kgIsSingleChoiceAnswerable/)
  })

  it('迁移同时回填两列（一次全表扫，两个标记都收敛）', () => {
    const src = readPdbFamily()
    const fn = src.match(/export function backfillPlaceholderFlags[\s\S]*?\n\}/)
    expect(fn).toBeTruthy()
    expect(fn[0]).toMatch(/SET is_single_choice = 1 WHERE is_single_choice IS NULL/)
    expect(fn[0]).toMatch(/KG_SINGLE_CHOICE_POSITIVE_SQL/)
  })
})
