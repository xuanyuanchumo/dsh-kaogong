/**
 * adapters/huasheng13Parse.ts — 语料定位与 Markdown 解析（纯函数 + 只读 IO）
 *
 * 职责：manifest 的语料目录契约（HUASHENG13_META）→ 语料条目 → 单篇结构化
 *      （sections / tables / formulas / chars / weight）。
 * 边界：**只回答「语料在哪、这篇长什么样」**。索引、检索打分、覆盖矩阵、练习抽取都在下游，
 *      它们消费本模块的结果，本模块不反向依赖任何下游（依赖方向单一，才不会有环）。
 *
 * ── META 视图为什么在这里 ──
 *   `export const META` 是 manifest 语料契约的**唯一读入口**（any 视图的成因见下方注释）。
 *   语料条目、覆盖矩阵、目录树三处共用它；把它放进 model（参数模块）会让「参数」
 *   反向依赖语料契约，而 model 里 CORPUS_COUNT 的推导又依赖语料条目 → 两者成环。
 *   barrel **不**再导出它，对外 API 面保持不变。
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { countBlocks } from './huasheng13-text.js'
import { HUASHENG13_META } from '../shared/manifest.js'

/**
 * META 用 any 视图读取：manifest 里各模块 `examples: [...]` 与 `examples: []` 并存，
 * tsc 会推成字面量联合类型（`never[]` ∩ `{file,title}[]`），直接访问 `ex.file` 会报错。
 * 这里显式降级为 any，形状正确性由 D4 的静态守卫（HS13-10）在测试层保证。
 */
export const META: any = HUASHENG13_META

/* ────────────────────────────────────────────────────────────────────────────
 * 1. 目录契约 → 语料条目（META 是唯一事实源）
 * ──────────────────────────────────────────────────────────────────────────── */

/** 语料子目录名 */
export type CorpusDir = 'references' | 'examples'

/** 语料条目：META 里的一条 file 引用 + 它声明的物理子目录 */
export interface CorpusEntry {
  /** 文档 id（= META 的 file 字段，如 'ziliao-fenxi'；也是 API 的 ?file= 取值） */
  id: string
  /** META 声明的子目录（references=方法论 / examples=练习示例） */
  dir: CorpusDir
  /** 声明目录下的相对路径，如 'references/ziliao-fenxi.md' */
  rel: string
  /** 所属模块 id（ziliao/shuliang/...；策略层与真题示例为 null） */
  moduleId: string | null
  moduleLabel: string | null
  /** 语义分类：doc=模块方法论 / example=配套练习 / strategy=跨模块策略层 */
  kind: 'doc' | 'example' | 'strategy'
  /** 干净标题（来自 META，UI 展示优先级高于文档内 H1） */
  title: string
}

/**
 * 目录探测顺序：声明目录优先，另一目录兜底。
 *
 * 背景（已由 Lead 在 manifest 侧修正契约）：
 *   `zhenti-shili` 语义上是「真题示例库」，但磁盘上实际落在 references/。
 *   Lead 已在 HUASHENG13_META.examples 里按磁盘事实声明 `dir: 'references'`，
 *   所以 corpusEntries() 读到的 dir 与磁盘一致，dirMismatch 应为空数组（声明 ≡ 运行态）。
 *
 * 本兜底仍保留，但定位为**纵深防御**而非正常路径：
 *   - 万一未来新增语料时 META 漏写 dir，兜底能避免「语料被误判缺失 → 假 degraded」；
 *   - 一旦兜底真正生效，该条目会出现在 index.dirMismatch 里被白盒看见，
 *     提醒维护者把声明改回与磁盘一致（而不是让偏差永久隐形）。
 */
export function candidateDirs(dir: CorpusDir): CorpusDir[] {
  return dir === 'references' ? ['references', 'examples'] : ['examples', 'references']
}


/** 把 META 条目自带的 dir 字段规整成联合类型；非法/缺省时回落 defaultDir */
function pickDir(raw: any, defaultDir: CorpusDir): CorpusDir {
  return raw === 'references' || raw === 'examples' ? raw : defaultDir
}

/**
 * 把 HUASHENG13_META 展平成「25 条语料条目」。
 *
 * dir 取值优先级：**条目自带的 dir 字段 > 语义默认值**（模块 docs→references、examples→examples）。
 * 为什么允许条目覆盖：`zhenti-shili` 这类语义上是「真题示例」但物理上落在 references/ 的条目，
 * 契约里必须能如实声明实际位置（Lead 已在 HUASHENG13_META 按磁盘事实标注 `dir: 'references'`）。
 * 这样「声明 vs 运行态」同源，dirMismatch 才可能为空——v1.8 白盒假阳性事故的根因就是两侧口径不同源。
 *
 * 复杂度：O(n)，n = 模块数 × 每模块条目数（本语料 ~25），纯函数、结果按 META 声明顺序确定性稳定。
 */
export function corpusEntries(): CorpusEntry[] {
  const out: CorpusEntry[] = []
  const seen = new Set<string>()
  const push = (item: any, defaultDir: CorpusDir, moduleId: string | null, moduleLabel: string | null, kind: CorpusEntry['kind']) => {
    const file = item && item.file
    if (!file || seen.has(file)) return
    seen.add(file)
    const dir = pickDir(item.dir, defaultDir)
    out.push({
      id: file,
      dir,
      rel: `${dir}/${file}.md`,
      moduleId,
      moduleLabel,
      kind,
      title: (item && item.title) || file,
    })
  }
  for (const m of META.modules || []) {
    for (const d of m.docs || []) push(d, 'references', m.id, m.label, 'doc')
    for (const e of m.examples || []) push(e, 'examples', m.id, m.label, 'example')
  }
  for (const s of META.strategy || []) push(s, 'references', null, null, 'strategy')
  for (const e of META.examples || []) push(e, 'examples', null, null, 'example')
  return out
}

/* ────────────────────────────────────────────────────────────────────────────
 * 2. 文本归一与 Markdown 解析（纯函数）
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 换行归一：CRLF / 裸 CR → LF。
 * 历史踩坑：上游语料在不同平台落盘可能是 CRLF，`$` 锚点与 `split('\n')` 会带 `\r`，
 * 导致标题正则、表格行判定、行号统计全部错位，所以**所有读入文本第一时间归一**。
 * 复杂度：O(n) 字符串扫描。
 */
export function normalizeNewlines(text: string): string {
  return String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/** 一个结构化小节 */
export interface DocSection {
  /** 标题级别 1..4；0 表示文首无标题的前置段落 */
  level: number
  /** 标题文本（不含 # 前缀）；level=0 时为空串 */
  heading: string
  /** 1-based 起始行（含标题行本身） */
  startLine: number
  /** 1-based 结束行（含），到下一个标题前一行为止 */
  endLine: number
  /** 小节正文（不含标题行），已去尾随空行 */
  body: string
}

/** parseDoc 的返回结构（前 6 个字段是契约要求，其余为服务端/检索层附加只读信息） */
export interface ParsedDoc {
  /** 文档 id（文件名去 .md） */
  file: string
  title: string
  sections: DocSection[]
  /** 表格块数（连续 `^|` 行算 1 张表，见 countBlocks 注释） */
  tables: number
  /** 公式行数（含 = / ≈ / × / ÷ 的非代码块行） */
  formulas: number
  /** 去空白后的字符数（中文口径：不含空格与换行） */
  chars: number
  /* —— 附加字段（不改变上面的契约，只为下游省一次读盘） —— */
  /** 绝对路径 */
  path: string
  /** 相对 root 的路径；parseDoc 单独调用时等于文件名 */
  rel: string
  /** 归一后的全文 Markdown（服务端 /doc 端点直接返回它） */
  text: string
  /** 行数（归一后 split('\n') 的长度） */
  lines: number
  /** 信息密度权重 = 1 + ln(1+公式数) + ln(1+表格数) */
  weight: number
}

const HEADING_RE = /^(#{1,4})[ \t]+(.*)$/
const TABLE_ROW_RE = /^[ \t]*\|/
const FENCE_RE = /^[ \t]*(```|~~~)/
const FORMULA_CHARS = ['=', '≈', '×', '÷']






/* ────────────────────────────────────────────────────────────────────────────
 * 3. chapterWeight：信息密度权重（纯函数）
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 章节权重 = 1 + ln(1 + 公式数) + ln(1 + 表格数)。
 * 直觉：公式与表格越多，说明该篇是「可操作的方法论」而非纯叙述，学习时给的注意力权重应更高。
 * 用 log 而非线性，是为了抑制暴长文档（如 300 行表格）把权重拉到极端。
 * 复杂度 O(1)。
 */
export function chapterWeight(doc: { formulas?: number; tables?: number } | null | undefined): number {
  const f = Math.max(0, Number(doc && doc.formulas) || 0)
  const t = Math.max(0, Number(doc && doc.tables) || 0)
  return 1 + Math.log(1 + f) + Math.log(1 + t)
}

/* ────────────────────────────────────────────────────────────────────────────
 * 4. parseDoc：单篇 Markdown → 结构化（只读 IO，抛错交给调用方）
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 解析单篇语料。
 *
 * 步骤（单次线性扫描）：
 *   1. 读文件 + CRLF 归一
 *   2. 按 `^#{1,4}\s+` 切小节（记录 1-based 起止行）
 *   3. 表格：跳过代码块后，连续 `^\s*\|` 行算 1 张表
 *   4. 公式：跳过代码块后，含 `=`/`≈`/`×`/`÷` 的行计数
 *   5. chars = 去空白字符数
 *
 * 复杂度：O(n)，n = 文件字节数（约 6~25KB/篇，25 篇全量 < 1ms 量级）。
 * IO 异常（文件不存在/无权限）**不吞**：直接抛给上层，由 buildIndex 记入 errors[] 并置 degraded。
 */
export function parseDoc(absPath: string): ParsedDoc {
  if (typeof absPath !== 'string' || !absPath) {
    throw new TypeError('parseDoc(absPath): absPath 必须是非空字符串')
  }
  return parseDocText(readFileSync(absPath, 'utf-8'), absPath)
}

/**
 * 解析单篇语料**文本**（v9 新增：无 IO 版本）。
 *
 * 为什么需要它：v9 起方法论正文已入库（knowledge 表），运行期不应再读磁盘 md
 * （I-DB-1）。把「解析」与「读盘」拆开后，同一份解析逻辑既能服务摄入期（读文件），
 * 也能服务运行期（读库里的 body）——**解析语义只有一份**，不会出现「入库的解析
 * 与直读的解析不一致」的漂移（这正是 v9 要消除的漂移形态）。
 *
 * @param raw 原文（CRLF 会归一）
 * @param absPath 仅用于取文件名/标题兜底与 path 字段（可为伪路径，如库内 kn_id）
 */
export function parseDocText(raw: string, absPath = ''): ParsedDoc {
  const text = normalizeNewlines(raw)
  const lines = text.split('\n')

  // —— 标题与小节切分 ——
  const sections: DocSection[] = []
  const headingRows: Array<{ line: number; level: number; heading: string }> = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    if (FENCE_RE.test(ln)) { inFence = !inFence; continue }   // 代码块内的 # 不是标题
    if (inFence) continue
    const m = HEADING_RE.exec(ln)
    if (m) headingRows.push({ line: i, level: m[1].length, heading: m[2].trim() })
  }

  if (headingRows.length === 0) {
    // 无标题文件：整篇作为 level=0 的单一小节（不伪造标题）
    sections.push({ level: 0, heading: '', startLine: 1, endLine: lines.length, body: text.trim() })
  } else {
    // 文首前置段落（首个标题之前的内容）单独成节，level=0
    if (headingRows[0].line > 0) {
      const body = lines.slice(0, headingRows[0].line).join('\n').trim()
      if (body) sections.push({ level: 0, heading: '', startLine: 1, endLine: headingRows[0].line, body })
    }
    for (let k = 0; k < headingRows.length; k++) {
      const cur = headingRows[k]
      const nextLine = k + 1 < headingRows.length ? headingRows[k + 1].line : lines.length
      const body = lines.slice(cur.line + 1, nextLine).join('\n').replace(/\s+$/, '')
      sections.push({
        level: cur.level,
        heading: cur.heading,
        startLine: cur.line + 1,          // 1-based
        endLine: nextLine,                // 下一个标题前一行（1-based 行号即 nextLine）
        body,
      })
    }
  }

  // —— 表格 / 公式（跳过代码块，避免把代码示例里的 = 当公式）——
  const plainLines: string[] = []
  inFence = false
  for (const ln of lines) {
    if (FENCE_RE.test(ln)) { inFence = !inFence; continue }
    if (!inFence) plainLines.push(ln)
  }
  const tables = countBlocks(plainLines, (s) => TABLE_ROW_RE.test(s))
  const formulas = plainLines.reduce((acc, s) => {
    if (!s) return acc
    return FORMULA_CHARS.some((c) => s.includes(c)) ? acc + 1 : acc
  }, 0)

  // 标题：优先 H1，退化为第一个标题，再退化为文件名
  const h1 = headingRows.find((h) => h.level === 1)
  const title = (h1 && h1.heading) || (headingRows[0] && headingRows[0].heading) || basename(absPath, '.md')
  const chars = text.replace(/\s+/g, '').length
  const file = basename(absPath, '.md')

  return {
    file,
    title,
    sections,
    tables,
    formulas,
    chars,
    path: absPath,
    rel: `${basename(absPath, '.md')}.md`,
    text,
    lines: lines.length,
    weight: chapterWeight({ formulas, tables }),
  }
}
