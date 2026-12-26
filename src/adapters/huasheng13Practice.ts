/**
 * adapters/huasheng13Practice.ts — 覆盖矩阵（六模块 × 三维度）与配套练习解析
 *
 * 职责：把解析结果投影成两个**面向 UI 的派生视图**：
 *   1. coverageMatrix  模块覆盖度与缺口（覆盖率环形图 / 白盒 gaps[]）
 *   2. parsePractice*  「## 练习 N」分块 → 可判分的题目结构（练习视图）
 *   3. findDoc / catalogModules  按 id 取文档、目录树拼装（薄封装，纯函数）
 * 共同点：都是「已解析语料的下游投影」，与检索打分无关，故与 search 分家。
 *
 * 口径纪律（覆盖矩阵）：维度适用性由 META.modules[].dims 决定，**不适用 ≠ 缺失**——
 *   常识/申论不考公式，统一三维打分会让健康模块持续告警（假阴性，与 v1.8 假阳性同族）。
 */
import { readFileSync } from 'node:fs'
import { normalizeNewlines, META } from './huasheng13Parse.js'
import { type Huasheng13Doc, type Huasheng13Index } from './huasheng13Index.js'

/* ────────────────────────────────────────────────────────────────────────────
 * 7. coverageMatrix：六模块 × 三维度覆盖矩阵
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 模块维度适用性：决定「按什么维度考核这个模块」。
 * 未声明 = 三维度全考核（formula/table/example 都计入分母）。
 * 语义：某维度为 false = **不计入分母**，不是「缺了要扣分」。
 * 为什么必须有：常识/申论本来不考公式，用统一四维打分会让健康模块持续告警（假阴性，
 * 与 v1.8 遥测假阳性事故同族：度量口径错 → 结论错 → 面板失去可信度）。
 */
interface DimsSpec { formula: boolean; table: boolean; example: boolean }

/** 把 META 的 dims 字段规整成完整三维（缺省全 true；只认显式 false） */
function resolveDims(raw: any): DimsSpec {
  const on = (v: any) => v !== false          // 只有显式 false 才算「不适用」
  return {
    formula: raw ? on(raw.formula) : true,
    table: raw ? on(raw.table) : true,
    example: raw ? on(raw.example) : true,
  }
}

export interface CoverageModule {
  /** 模块 id（ziliao/shuliang/yanyu/panduan/changshi/shenlun） */
  id: string
  label: string
  /** 以下四个取自 META，供 UI 直接渲染（不硬编码色板） */
  icon: string
  color: string
  weight: number
  targetMinutes: number
  targetQuestions: number
  /** META 声明的期望篇数（资料分析=3） */
  docCount: number
  /** 实际可解析到的篇数（语料完整时 == docCount） */
  presentDocs: number
  /** 配套示例篇数（**数字**，不是数组；UI 直接显示「N 篇」） */
  examples: number
  /** 该模块文档的表格块总数 */
  tables: number
  /** 该模块文档的公式行总数 */
  formulas: number
  /** 该模块文档的去空白字符总数 */
  chars: number
  /** 覆盖度 0~1（保留 3 位小数）：已有维度数 / 期望维度数（分母只含**适用**维度） */
  coverage: number
  /** 该模块适用的维度（来自 META.dims；未声明则三维全 true） */
  dims: DimsSpec
  /** 期望维度数（= 适用维度数 × docCount） */
  expectedDims: number
  /** 已有维度数 */
  presentDims: number
  /** 缺口明细（中文短语，如 'ziliao-zonghe 缺公式'）；只列**适用**维度的缺口 */
  missing: string[]
  /** 该模块纳入统计的文档 id（META 顺序） */
  files: string[]
}

export interface CoverageMatrix {
  modules: CoverageModule[]
  /** 全局覆盖度 0~1 = Σ已有维度 / Σ期望维度（保留 4 位小数） */
  overall: number
  /** 缺口摘要（仅列有缺口的模块，中文可读；供 API gaps[] 直接返回） */
  gaps: string[]
  /** 索引是否降级（语料缺失时为 true，此时覆盖度会偏低属预期） */
  degraded: boolean
  /** 期望维度总数 / 实际已有维度总数（白盒核对用） */
  expectedDims: number
  presentDims: number
}

/**
 * 覆盖矩阵。
 *
 * 口径（写死定义，避免多方各算一套；**不是**「统一三维」）：
 *   1. 先由 META.modules[].dims 得出该模块的**适用维度集合**（未声明 = 三维全适用；
 *      显式 `false` = 该维度不计入分母，例如常识/申论不考公式）。
 *   2. 期望维度数 = 适用维度数 × docCount
 *      —— 示例维度只在「适用 且 该模块确有 examples 声明」时计入（没有配套练习的模块不因缺示例扣分）。
 *   3. 已有维度数 = 有表格的文档数 + 有公式的文档数 + 示例维度（有可解析示例 ? docCount : 0），
 *      只累加适用维度。
 *   4. coverage = 已有 / 期望，夹取 [0,1]；missing[] 只列**适用**维度的真实缺口，
 *      不适用的维度不产生任何 gap 文案（否则白盒面板会对健康模块持续告警 = 假阴性）。
 *
 * 复杂度：O(D)，D = 25 篇；纯函数。
 */
export function coverageMatrix(index: Huasheng13Index): CoverageMatrix {
  const byFile = new Map<string, Huasheng13Doc>()
  for (const d of (index && index.docs) || []) byFile.set(d.file, d)

  const modules: CoverageModule[] = []
  let presentTotal = 0
  let expectedTotal = 0
  const gaps: string[] = []

  for (const m of META.modules || []) {
    const docIds: string[] = (m.docs || []).map((d: any) => d.file)
    const exIds: string[] = (m.examples || []).map((e: any) => e.file)
    const present = docIds.filter((id) => byFile.has(id))
    const presentEx = exIds.filter((id) => byFile.has(id))

    // ① 适用维度：示例维度还要求「该模块确有 examples 声明」，否则不计入分母
    const declared = resolveDims(m.dims)
    const dims: DimsSpec = {
      formula: declared.formula,
      table: declared.table,
      example: declared.example && exIds.length > 0,
    }

    let tables = 0
    let formulas = 0
    let chars = 0
    let withTables = 0
    let withFormulas = 0
    const missing: string[] = []

    for (const id of present) {
      const d = byFile.get(id)!
      tables += d.tables || 0
      formulas += d.formulas || 0
      chars += d.chars || 0
      // 只对**适用**维度记录缺口（不适用维度的「缺」不是问题）
      if (dims.table) {
        if ((d.tables || 0) > 0) withTables++
        else missing.push(`${id} 缺表格`)
      }
      if (dims.formula) {
        if ((d.formulas || 0) > 0) withFormulas++
        else missing.push(`${id} 缺公式`)
      }
    }
    // 语料缺失是硬缺口（任何适用维度下都要报）
    for (const id of docIds) {
      if (!byFile.has(id)) missing.push(`${id} 语料缺失（应为 ${m.id} 模块文档）`)
    }

    const docCount = docIds.length
    const exDim = dims.example && presentEx.length > 0 ? docCount : 0
    if (dims.example && presentEx.length === 0) missing.push('配套示例语料缺失')

    const presentDims = withTables + withFormulas + exDim
    const dimCount = (dims.table ? 1 : 0) + (dims.formula ? 1 : 0) + (dims.example ? 1 : 0)
    const expectedDims = docCount * dimCount
    const coverage = expectedDims > 0 ? Math.min(1, Math.round((presentDims / expectedDims) * 1000) / 1000) : 0

    presentTotal += presentDims
    expectedTotal += expectedDims
    if (coverage < 1) gaps.push(`${m.label}（${m.id}）：覆盖 ${Math.round(coverage * 100)}%，${missing.slice(0, 3).join('；')}`)

    modules.push({
      id: m.id,
      label: m.label,
      icon: m.icon || '',
      color: m.color || '',
      weight: Number(m.weight) || 0,
      targetMinutes: Number(m.targetMinutes) || 0,
      targetQuestions: Number(m.targetQuestions) || 0,
      docCount,
      presentDocs: present.length,
      examples: presentEx.length,
      tables,
      formulas,
      chars,
      coverage,
      dims,
      expectedDims,
      presentDims,
      missing,
      files: docIds,
    })
  }

  const overall = expectedTotal > 0 ? Math.round((presentTotal / expectedTotal) * 10000) / 10000 : 0
  return {
    modules,
    overall,
    gaps,
    degraded: !!(index && index.degraded),
    expectedDims: expectedTotal,
    presentDims: presentTotal,
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * 8. parsePractice：练习题抽取（`^#{2,3} 练习 N` 分块，h2/h3 双形态）
 * ──────────────────────────────────────────────────────────────────────────── */

export interface PracticeOption { key: string; text: string }

export interface PracticeItem {
  /** 题号（来自标题「练习 N」的 N） */
  index: number
  /** 题目标题（标题里「练习 N：」之后的部分；无则 '练习 N'） */
  title: string
  /** 原始标题全文（便于定位） */
  heading: string
  /** 标题层级：2 或 3（上游语料两种形态并存，见 parsePractice 注释） */
  level: number
  /** 所属分类（最近的上级分类标题，如「一、逻辑填空」）；无分类为空串 */
  category: string
  /** 题干（材料 + 问题，已剔除选项行） */
  stem: string
  /** 选项数组（[{key:'A',text:'53870 亿元'}, ...]；无选项为 []） */
  options: PracticeOption[]
  /** 解析正文 */
  analysis: string
  /** 参考答案原文（'**答案**：' 之后的值；无则空串） */
  answer: string
  /** 答案是否可用于自动判分（A-D 字母形态） */
  answerIsLetter: boolean
  /** 易错点原文 */
  pitfalls: string
  /** 起始行（1-based，便于回跳全文） */
  startLine: number
  endLine: number
}

/** 选项行：以 A./A、/A．/A) 开头 */
const OPTION_START_RE = /^[ \t]*[A-D][.、．)）]/

/** 从若干行里解析选项（一行可含多个选项，用 2+ 空格分隔，本语料常见格式） */
function parseOptions(lines: string[]): PracticeOption[] {
  const out: PracticeOption[] = []
  for (const ln of lines) {
    const s = ln.trim()
    if (!OPTION_START_RE.test(s)) continue
    const re = /([A-D])[.、．)）]\s*([\s\S]*?)(?=\s{2,}[A-D][.、．)）]|$)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(s)) !== null) {
      const text = m[2].replace(/\s+/g, ' ').trim()
      if (text) out.push({ key: m[1], text })
      if (m.index === re.lastIndex) re.lastIndex++
    }
  }
  return out
}

/** 去掉标题行与 **加粗标记**，得到干净正文段 */
function tidy(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/^\s*\*\*[^*]+\*\*\s*[：:]\s*/gm, '')  // 去掉「**材料**：」这类行首标签
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^-{3,}$/gm, '')                        // 去掉分隔线
    .trim()
}

/** 练习题标题：`## 练习 1：xxx` 与 `### 练习 1：xxx` 两种层级并存（历史踩坑，必须同时兼容） */
const PRACTICE_HEAD_RE = /^(#{2,3})[ \t]+练习[ \t]*(\d+)[ \t]*[:：、.]?[ \t]*(.*)$/
/** 任意 Markdown 标题（用于判定分块边界与分类标题） */
const ANY_HEAD_RE = /^(#{1,6})[ \t]+(.*)$/

/**
 * 解析练习文件。
 *
 * 上游语料两种标题层级并存（同一份契约下必须都认，否则整文件 0 题）：
 *   A. h2 形态：`## 练习 1：基期计算`（ziliao-lianxi 10 题 / shuliang-lianxi 18 题）
 *   B. h3 形态：`## 一、逻辑填空` 为分类标题，其下 `### 练习 1：转折对应`
 *      （yanyu-lianxi 15 题 / panduan-lianxi 18 题 / shenlun-lianxi 13 题）
 * 这正是项目历史踩坑的复发点（AGENTS.md §2.3：解析器必须兼容 h3，paperData 踩过一次）。
 *
 * 分块规则：一题的结束 = **下一个同级或更高级标题**（h3 题块遇 `## 配套速记` 也结束），
 *   或文件末尾。这样 h3 题不会吞掉后面的分类标题内容。
 * 分类归属：记录最近一个「级别 < 当前题级别」的标题作为 category（h3 题 → 最近的 h2 分类）。
 *
 * 复杂度：O(n)，n = 文件行数（两次线性扫描，无嵌套循环）。
 */
export function parsePractice(absPath: string): PracticeItem[] {
  if (typeof absPath !== 'string' || !absPath) {
    throw new TypeError('parsePractice(absPath): absPath 必须是非空字符串')
  }
  return parsePracticeText(readFileSync(absPath, 'utf-8'))
}

/**
 * 解析练习**文本**（v9 新增：无 IO 版本）。
 * 与 parseDocText 同理由：运行期正文来自库（knowledge 表），不读磁盘 md；
 * 解析语义仍只有这一份实现。
 */
export function parsePracticeText(raw: string): PracticeItem[] {
  const text = normalizeNewlines(raw)
  const lines = text.split('\n')

  // 一次扫描：收集所有标题，同时为每个标题记录「最近的上级分类标题」
  interface HeadInfo { line: number; level: number; raw: string; rest: string; index: number | null; category: string }
  const heads: HeadInfo[] = []
  /** 各级别最近一次出现的标题文本（索引 = 级别 1..6） */
  const lastByLevel: string[] = new Array(7).fill('')
  for (let i = 0; i < lines.length; i++) {
    const any = ANY_HEAD_RE.exec(lines[i])
    if (!any) continue
    const level = any[1].length
    const raw = any[2].trim()
    // 分类 = 级别严格小于当前级别的、最近的上级标题（h1 标题不算分类，避免整篇标题当分类）
    let category = ''
    for (let lv = level - 1; lv >= 2; lv--) {
      if (lastByLevel[lv]) { category = lastByLevel[lv]; break }
    }
    const pm = PRACTICE_HEAD_RE.exec(lines[i])
    heads.push({ line: i, level, raw, rest: pm ? pm[3].trim() : '', index: pm ? Number(pm[2]) : null, category })
    lastByLevel[level] = raw
    for (let lv = level + 1; lv <= 6; lv++) lastByLevel[lv] = ''   // 更深级别归属重置
  }

  const items: PracticeItem[] = []
  for (let h = 0; h < heads.length; h++) {
    const head = heads[h]
    if (head.index === null) continue   // 非练习标题，跳过（但它已参与分类计算）

    const start = head.line + 1
    // 分块结束：下一个「级别 <= 当前级别」的标题行；无则到文件尾
    let end = lines.length
    for (let j = h + 1; j < heads.length; j++) {
      if (heads[j].level <= head.level) { end = heads[j].line; break }
    }
    const block = lines.slice(start, end)

    // 关键标记行定位。本语料有「标记单独成行」与「标记 + 内容同行」两种形态：
    //   **解析**：          ← 单独成行，内容在后续列表里
    //   **易错点**：增长用 1 + R  ← 标记与内容同一行
    //   - 答案：53870 亿元         ← 列表项内的答案
    const findMarker = (re: RegExp): number => {
      for (let j = 0; j < block.length; j++) if (re.test(block[j])) return j
      return -1
    }
    const analysisAt = findMarker(/^\s*\*\*解析\*\*/)
    const answerAt = findMarker(/^\s*\*\*答案\*\*\s*[：:]?/)
    // 易错点可能以 `**易错点**：…` 独立行出现，也可能不在（本语料部分题目无此栏）
    const pitfallAt = findMarker(/^\s*\*\*易错点\*\*/)
    // 列表项形式的「- 答案：xxx」（正文解析末尾，非独立 **答案** 行）
    const inlineAnswerAt = findMarker(/^\s*[-*>]\s*答案[：:]/)
    // 解析区内的「- 答案：xxx」不能当独立答案标记：它属于解析内容
    const answerLineAt = answerAt >= 0 ? answerAt : inlineAnswerAt

    const optLines = block.filter((s) => OPTION_START_RE.test(s))
    const options = parseOptions(optLines)

    // 题干：第一个「解析 / 答案 / 易错点」标记之前的行，去掉选项行
    const markers = [analysisAt, answerLineAt, pitfallAt].filter((n) => n >= 0)
    const stemEnd = markers.length > 0 ? Math.min(...markers) : block.length
    const stemLines = block.slice(0, stemEnd).filter((s) => !OPTION_START_RE.test(s))
    const stem = tidy(stemLines)

    /** 取标记行「冒号之后」的行内内容（无则空串）；`**解析**：` 这类空内容返回空串 */
    const inlineAfter = (at: number, label: RegExp): string => {
      if (at < 0) return ''
      const s = block[at].replace(label, '').replace(/^\s*[：:]\s*/, '').replace(/^\s*[-*>]\s*/, '').replace(/\*\*/g, '').trim()
      return s
    }

    // 解析：行内内容 + 标记之后到「答案 / 易错点」之前的正文
    let analysis = ''
    if (analysisAt >= 0) {
      const stops = [answerAt, pitfallAt, block.length].filter((n) => n > analysisAt).sort((a, b) => a - b)
      const stop = stops.length > 0 ? stops[0] : block.length
      // 注意：inlineAnswerAt 在解析区内部时属于解析内容，故不作为解析终止标记
      const head = inlineAfter(analysisAt, /^\s*\*\*解析\*\*\s*/)
      const rest = tidy(block.slice(analysisAt + 1, stop))
      analysis = [head, rest].filter(Boolean).join('\n').trim()
    }

    // 易错点：行内内容 + 标记之后到「答案」之前
    let pitfalls = ''
    if (pitfallAt >= 0) {
      const stops = [answerAt, block.length].filter((n) => n > pitfallAt).sort((a, b) => a - b)
      const stop = stops.length > 0 ? stops[0] : block.length
      const head = inlineAfter(pitfallAt, /^\s*\*\*易错点\*\*\s*/)
      const rest = tidy(block.slice(pitfallAt + 1, stop))
      pitfalls = [head, rest].filter(Boolean).join('\n').trim()
    }

    // 答案值：优先独立 `**答案**：X`；退化为解析末的 `- 答案：X`（该行是自由文本，不是选项字母）
    let answer = ''
    if (answerAt >= 0) {
      answer = block[answerAt]
        .replace(/^\s*\*\*答案\*\*\s*[：:]?\s*/, '')
        .replace(/^\s*[-*>]\s*/, '')
        .replace(/\*\*/g, '')
        .trim()
    }
    if (!answer && inlineAnswerAt >= 0) {
      answer = block[inlineAnswerAt].replace(/^\s*[-*>]\s*答案[：:]\s*/, '').replace(/\*\*/g, '').trim()
      // 「- 答案：53870 亿元」这类结果值只是解析结论，若与选项字母无关则视为无标准答案
      // （保留原文到 answer，但用 answerIsLetter 标明是否可用于自动判分）
    }
    const answerIsLetter = /^[A-Da-d](\s|$)/.test(answer)

    items.push({
      index: head.index,
      title: head.rest || `练习 ${head.index}`,
      heading: head.raw,
      level: head.level,
      category: head.category,
      stem,
      options,
      analysis,
      answer,
      answerIsLetter,
      pitfalls,
      startLine: start + 1,
      endLine: end,
    })
  }
  return items
}

/* ────────────────────────────────────────────────────────────────────────────
 * 9. 便捷查询（薄封装，纯函数）
 * ──────────────────────────────────────────────────────────────────────────── */

/** 按 id 找一篇索引文档；找不到返回 null（不抛错，供 API 未知 file 分支） */
export function findDoc(index: Huasheng13Index, file: string): Huasheng13Doc | null {
  if (!index || !Array.isArray(index.docs) || !file) return null
  for (const d of index.docs) if (d.file === file) return d
  return null
}

/** 模块概览（供 /catalog 直接拼装：模块 + 文档摘要，不读取盘） */
export function catalogModules(index: Huasheng13Index): Array<{
  id: string; label: string; icon: string; color: string
  weight: number; targetMinutes: number; targetQuestions: number
  docs: Array<{ file: string; title: string; desc: string; chars: number; tables: number; formulas: number; sectionCount: number; weight: number; present: boolean }>
  examples: Array<{ file: string; title: string; present: boolean; chars: number }>
}> {
  const byFile = new Map<string, Huasheng13Doc>()
  for (const d of (index && index.docs) || []) byFile.set(d.file, d)
  return (META.modules || []).map((m: any) => ({
    id: m.id,
    label: m.label,
    icon: m.icon || '',
    color: m.color || '',
    weight: Number(m.weight) || 0,
    targetMinutes: Number(m.targetMinutes) || 0,
    targetQuestions: Number(m.targetQuestions) || 0,
    docs: (m.docs || []).map((d: any) => {
      const hit = byFile.get(d.file)
      return {
        file: d.file,
        title: d.title || (hit && hit.title) || d.file,
        desc: d.desc || '',
        chars: hit ? hit.chars : 0,
        tables: hit ? hit.tables : 0,
        formulas: hit ? hit.formulas : 0,
        sectionCount: hit ? hit.sectionCount : 0,
        weight: hit ? hit.weight : 1,
        present: !!hit,
      }
    }),
    examples: (m.examples || []).map((e: any) => {
      const hit = byFile.get(e.file)
      return { file: e.file, title: e.title || (hit && hit.title) || e.file, present: !!hit, chars: hit ? hit.chars : 0 }
    }),
  }))
}
