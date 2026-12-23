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

const ROOT = process.cwd()
const POOL_API = path.join(ROOT, 'src/server/poolApi.ts')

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
    const src = fs.readFileSync(POOL_API, 'utf8')
    expect(src).toMatch(/PH_WHERE = 'is_placeholder = 0'/)
    // 反向：请求路径不得直接拼 LIKE 判据（实测 439ms，慢 68 倍）
    expect(src).not.toMatch(/joinWhere\(KG_PLACEHOLDER_SQL\)/)
    expect(src).not.toMatch(/WHERE has_image = 1 AND \$\{KG_PLACEHOLDER_SQL\}/)
  })

  it('物化列有部分索引（否则 6.4ms 收益不成立）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/adapters/poolDb.ts'), 'utf8')
    expect(src).toMatch(/CREATE INDEX IF NOT EXISTS ix_q_notph ON question\(id\) WHERE is_placeholder = 0/)
  })

  it('迁移先把 NULL 收敛（COALESCE 会破坏索引匹配）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/adapters/poolDb.ts'), 'utf8')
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
    const fn = src.match(/UPDATE question SET is_placeholder = \? WHERE canonical_id = \?/)
    expect(fn).toBeTruthy()
    const bundle = src.match(/export function upsertQuestionBundle[\s\S]*?\n\}/)
    expect(bundle).toBeTruthy()
    expect(bundle[0]).toMatch(/kgIsPlaceholderQuestion/)
  })
})

describe('BL-DATA-06 两个抽题入口均接入过滤', () => {
  it('sampleQuestions 的四层查询走 joinWhereSafe（含占位过滤）', () => {
    const src = fs.readFileSync(POOL_API, 'utf8')
    // 四层共用 layerQuery 一个 SQL 通道——必须用 safe 版本
    expect(src).toMatch(/joinWhereSafe/)
    const layer = src.match(/const layerQuery = [\s\S]*?\n    \}/)
    expect(layer).toBeTruthy()
    expect(layer[0]).toMatch(/joinWhereSafe\(extraWhere\)/)
    // 反向：不得残留裸 joinWhere(extraWhere) 在层查询里
    expect(layer[0]).not.toMatch(/joinWhere\(extraWhere\)/)
  })

  it('/api/pool/questions 候选查询用 wSafe（含占位过滤）', () => {
    const src = fs.readFileSync(POOL_API, 'utf8')
    expect(src).toMatch(/const wSafe = /)
    expect(src).toMatch(/FROM question \$\{wSafe\} ORDER BY RANDOM\(\)/)
  })

  it('rowid 采样分支用 JS 同源判据剔除（该分支拿不到 WHERE）', () => {
    const src = fs.readFileSync(POOL_API, 'utf8')
    const branch = src.match(/while \(cand\.length < want[\s\S]*?\n        \}/)
    expect(branch).toBeTruthy()
    expect(branch[0]).toMatch(/kgIsPlaceholderQuestion/)
  })

  it('imgPool 带图补足通道也过滤（防后门塞回）', () => {
    const src = fs.readFileSync(POOL_API, 'utf8')
    const img = src.match(/getCachedStats\('imgPool'[\s\S]*?\}\)\.data/)
    expect(img).toBeTruthy()
    expect(img[0]).toMatch(/is_placeholder = 0/)
  })
})
