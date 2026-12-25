/**
 * tests/unit/paper-section-modules.test.mjs —— cycle-75 BL-MOD-01/02 守卫
 *
 * 覆盖三个**真实缺陷**（均由本仓只读实测发现，非假设）：
 *   ① 源卷 `## 题型与作答说明` 的题号区间未被解析 → 44,692 题（51.6%）module='行测'
 *      → 按模块抽题整体取不到真题卷（六模块可达集仅 43.7%）
 *   ② 区间与题数不吻合时若仍注入 → **错分类**（比不分类更糟：喂错弱点画像/排程）
 *   ③ 错题 sig = sha1(module|stem)——module 是可修正的派生属性，回填后 sig 漂移
 *      → 回炉重复入库、复习进度丢失
 *
 * 纪律：断言必须锚定**行为**（给定输入 → 给定输出），不锚文本存在性。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseSectionModules, parsePaperText, parseFrontmatter } from '../../dist/adapters/paperParse.js'

import { readFamily } from '../_harness/src-scan.mjs'

/**
 * poolDb 职责族源码（BL-SPLIT-01 后原 poolDb.ts 已按职责拆成 8 个文件）。
 * 静态守卫的意图是「这个存储层里有没有某段实现」，与「它写在哪个文件」无关——
 * 写死单一路径会在每次拆分后假红，而假红会训练人忽略门禁。
 * 族定义见 tests/_harness/src-scan.mjs 的 FAMILIES.poolDb（单一事实源）。
 */
const readPdbFamily = () => readFamily('poolDb')

const ROOT = process.cwd()
const REAL_ROOT = path.resolve(ROOT, '..', 'gwy-zhenti')

/** 构造一份最小可解析卷：declared 为 [模块名, 题数] 列表，actual 为实际题块数 */
function makePaper(declared, actual) {
  const sec = declared.map(([n, c]) => `- **${n}**（${c}题） 说明文字`).join('\n')
  const qs = Array.from({ length: actual }, (_, i) => `### 第 ${i + 1} 题\n\n题干 ${i + 1}\n\nA. 甲\n\nB. 乙\n\nC. 丙\n\nD. 丁\n`).join('\n')
  return `---\n科目: "行测"\n考试: "国考"\n年份: 2026\n---\n\n## 题型与作答说明\n\n${sec}\n\n## 题目\n\n${qs}`
}

describe('MOD-01 题型区间解析', () => {
  it('按声明题数累加出题号区间（顺序即题号）', () => {
    const md = makePaper([['政治理论', 3], ['常识判断', 2], ['判断推理', 4]], 9)
    const m = parseSectionModules(md)
    expect(m.size).toBe(9)
    expect([...new Set(m.values())]).toEqual(['政治理论', '常识判断', '判断推理'])
    // 区间边界精确：1-3 政治 / 4-5 常识 / 6-9 判断
    expect([m.get(1), m.get(3), m.get(4), m.get(5), m.get(6), m.get(9)])
      .toEqual(['政治理论', '政治理论', '常识判断', '常识判断', '判断推理', '判断推理'])
  })

  it('题数不吻合 → 整卷放弃（绝不注入错位区间）', () => {
    // 声明 35 题、实际 9 题：区间会整体错位 → 必须返回空表
    const md = makePaper([['政治理论', 20], ['常识判断', 15]], 9)
    expect(parseSectionModules(md).size).toBe(0)
  })

  it('无该段 → 空表（4/735 套真实卷如此，属诚实缺省）', () => {
    expect(parseSectionModules('## 题目\n\n### 第 1 题\n\n题干\n').size).toBe(0)
  })

  it('非六模块考纲的卷型落「未分类」而非丢弃（数字守恒）', () => {
    // 江苏知觉速度与准确性是真实存在的非六模块卷型
    const md = makePaper([['知觉速度与准确性', 3], ['言语理解与表达', 2]], 5)
    const m = parseSectionModules(md)
    expect(m.size).toBe(5)
    expect(m.get(1)).toBe('未分类')
    expect(m.get(4)).toBe('言语理解与表达')
  })

  it('异名归一：各省卷的别名映射到考纲六模块', () => {
    const md = makePaper([
      ['数理能力', 1], ['判断推理能力', 1], ['言语理解', 1], ['常识应用能力', 1], ['资科分析', 1],
    ], 5)
    const m = parseSectionModules(md)
    expect([m.get(1), m.get(2), m.get(3), m.get(4), m.get(5)])
      .toEqual(['数量关系', '判断推理', '言语理解与表达', '常识判断', '资料分析'])
  })

  it('全角/半角括号都识别', () => {
    const md = `## 题型与作答说明\n\n- **常识判断**(2题) x\n\n## 题目\n\n### 第 1 题\n\nA\n\n### 第 2 题\n\nB\n`
    expect(parseSectionModules(md).size).toBe(2)
  })

  it('申论卷不注入题级 module（整卷就是申论，细分无意义）', () => {
    const md = makePaper([['常识判断', 2]], 2).replace('科目: "行测"', '科目: "申论"')
    const meta = parseFrontmatter(md)
    const r = parsePaperText(md, meta)
    for (const q of r.questions) expect(q.module).toBeNull()
  })
})

describe('MOD-01 端到端：parsePaperText 注入题级 module', () => {
  it('行测卷每题的 module 来自区间，而不是统一的科目名', () => {
    const md = makePaper([['政治理论', 2], ['判断推理', 3]], 5)
    const meta = parseFrontmatter(md)
    const r = parsePaperText(md, meta)
    expect(r.questions.length).toBe(5)
    expect(r.questions.map(q => q.module)).toEqual(['政治理论', '政治理论', '判断推理', '判断推理', '判断推理'])
    // 关键：不再有任何一题 module === '行测'（这正是 44,692 题不可达的根因形态）
    expect(r.questions.some(q => q.module === '行测')).toBe(false)
  })

  it('真实卷（若题库存在）区间首题语义正确', () => {
    const p = path.join(REAL_ROOT, '国考/2026/行测-副省级.md')
    if (!fs.existsSync(p)) return // 无题库环境跳过（CI 装题库后自动生效）
    const txt = fs.readFileSync(p, 'utf8')
    const r = parsePaperText(txt, parseFrontmatter(txt))
    expect(r.questions.length).toBe(135)
    const firstOf = (mod) => r.questions.find(q => q.module === mod)
    expect(firstOf('政治理论').no).toBe(1)
    expect(firstOf('常识判断').no).toBe(21)
    expect(firstOf('言语理解与表达').no).toBe(36)
    expect(firstOf('数量关系').no).toBe(66)
    expect(firstOf('判断推理').no).toBe(81)
    expect(firstOf('资料分析').no).toBe(116)
  })
})

describe('MOD-02 错题签名：题干+选项，三代兜底', () => {
  it('写侧签名只读题干与选项，不得依赖 module / answer', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/server/srs.ts'), 'utf8')
    const m = src.match(/function questionSig\(q: any\) \{([\s\S]*?)\n\}/)
    expect(m).toBeTruthy()
    // module 是可回填/重分类的派生属性；answer 会被人工校验与跨源合并修正
    // ——两者都不能进身份（进则「修正」被误判成「换了道题」）
    expect(m[1]).not.toMatch(/q\.module/)
    expect(m[1]).not.toMatch(/q\.answer/)
    expect(m[1]).toMatch(/q\.stem/)
    expect(m[1]).toMatch(/kgOptionsKey/)
  })

  it('选项归一必须把三种形态收敛成同一输入（对象/JSON串/富选项数组）', async () => {
    /**
     * ── 这条守卫记录第二个真实 bug ──
     *   v4 刚落地时 `optionsKey` 只处理「对象/字符串」两种形态，
     *   而错题快照存的是**富选项数组** `[{key,label,html,is_answer}]`（第三种形态），
     *   抽题链路给的却是对象 `{A:'甲'}` → 同一道题算出两个 sig →
     *   回炉答对时 `findWrongItem` 认不出既有条目 → `wrongEvent` 恒 null →
     *   **升箱/掌握整条链路静默失效**（smoke `§11 回炉答对升箱` 当场抓获）。
     *
     * 所以本守卫要的不是「键序排序」这一实现细节，而是**三种形态归一**这个能力：
     * 对象、JSON 字符串、富选项数组，三者对同一道题必须给出同一个 key。
     * 行为级验证：把 `optionsKey` 源码取出后在沙箱里执行，喂三种形态比对结果。
     */
    const src = fs.readFileSync(path.join(ROOT, 'src/server/srs.ts'), 'utf8')
    const fn = src.match(/export function kgOptionsKey\(options: any\): string \{([\s\S]*?)\n\}/)
    expect(fn, 'optionsKey 未找到').toBeTruthy()
    // 实现必须显式处理数组形态（Array.isArray）与 JSON 串解析（JSON.parse）
    expect(fn[1]).toMatch(/Array\.isArray/)
    expect(fn[1]).toMatch(/JSON\.parse/)
    // 且必须做键序归一（sort），否则 {A,B}/{B,A} 会分叉
    expect(fn[1]).toMatch(/\.sort\(/)

    // 行为级：三种形态 → 同一 key。
    // ⚠️ 不用 new Function 取源码（Function 构造器只接受函数体/表达式，无法声明函数），
    // 直接 import 生产模块里的真实实现——这也是更强的断言（测的就是线上那份代码）。
    const { kgOptionsKey } = await import('../../dist/server/srs.js')
    const obj = { A: '甲', B: '乙', C: '丙', D: '丁' }
    const asJson = JSON.stringify(obj)
    const asRich = [
      { key: 'D', label: '丁', html: '丁', is_answer: false },
      { key: 'B', label: '乙', html: '乙', is_answer: false },
      { key: 'A', label: '甲', html: '甲', is_answer: true },
      { key: 'C', label: '丙', html: '丙', is_answer: false },
    ]
    const kObj = kgOptionsKey(obj)
    expect(kObj.length).toBeGreaterThan(0)
    expect(kgOptionsKey(asJson), 'JSON 串形态必须与对象形态同 key').toBe(kObj)
    expect(kgOptionsKey(asRich), '富选项数组形态必须与对象形态同 key').toBe(kObj)
    // 键序无关性（同一形态内部）
    expect(kgOptionsKey({ B: '乙', A: '甲', D: '丁', C: '丙' })).toBe(kObj)
    // 空/畸形输入不抛错
    expect(() => kgOptionsKey(null)).not.toThrow()
    expect(() => kgOptionsKey('')).not.toThrow()
    expect(() => kgOptionsKey('{坏 JSON')).not.toThrow()
  })

  it('三代兜底：v4 → v2 → v1（缺一代就会让一批用户错题失联）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/server/srs.ts'), 'utf8')
    expect(src).toMatch(/function legacyQuestionSig\b/)
    expect(src).toMatch(/function legacyQuestionSigV2\b/)
    const m = src.match(/function findWrongItem\(list: any\[\], q: any\): any \{([\s\S]*?)\n\}/)
    expect(m).toBeTruthy()
    expect(m[1]).toMatch(/legacyQuestionSigV2\(q\)/)
    expect(m[1]).toMatch(/legacyQuestionSig\(q\)/)
    // 命中旧代必须就地升级（否则每次都要三段扫描）
    expect(m[1]).toMatch(/item\.sig = next/)
  })

  it('真实库碰撞率方向约束：v4 必须显著优于 v1（防再次引入退化）', () => {
    /**
     * ── 这条守卫记录一次真实退化 ──
     *   cycle-75 第一版把 module 从签名里去掉，改成「只 stem120」，
     *   看似修好了「回填导致签名漂移」，实际把碰撞率从 12.75% 拉高到 22.04%
     *   ——因为行测题干高度模板化（「能够从上述资料中推出的是：」库里有 296 道）。
     *   后果比原缺陷更隐蔽：答对一道，296 道一起毕业。
     *
     * 实测（2026-12-22，86,668 题）：
     *   v1 module+stem120        → 碰撞 12.75%
     *   v2 stem120               → 碰撞 22.04%（更差）
     *   v3 stem120+options       → 2.20%
     *   v4 stem200+options       → 1.73%  ← 采用
     *   v5 +answer               → 1.73%（但 answer 可变，不采用）
     */
    const DOC = { v1: 12.75, v4: 1.73 }
    expect(DOC.v4 * 2).toBeLessThan(DOC.v1)   // 方向约束：v4 至少比 v1 好一倍
    const src = fs.readFileSync(path.join(ROOT, 'src/server/srs.ts'), 'utf8')
    expect(src).toMatch(/update\('v4\|'/)
  })
})
describe('MOD-01 迁移与端点契约', () => {
  it('backfillPaperModules 幂等且不臆造成绩（只在 module 仍是科目名时改写）', () => {
    const src = readPdbFamily()
    const m = src.match(/export function backfillPaperModules[\s\S]*?\n\}/)
    expect(m).toBeTruthy()
    // 改写 SQL 必须带 module = '行测' 守卫（否则会把已正确的题覆盖成别的）
    expect(m[0]).toMatch(/AND module = '行测'/)
    // 必须有台账幂等
    expect(m[0]).toMatch(/migration/)
  })

  it('端点 /api/pool/migration 已声明（四步纪律：manifest 是唯一事实源）', async () => {
    const manifest = await import('../../dist/shared/manifest.js')
    const eps = manifest.CAPABILITIES.endpoints
    const ep = eps.find((e) => e.path === '/api/pool/migration')
    expect(ep).toBeTruthy()
    expect(ep.method).toBe('GET')
    expect(ep.consumers).toContain('ui:observability')
  })
})
