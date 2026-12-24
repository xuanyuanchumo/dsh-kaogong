#!/usr/bin/env node
/**
 * check-facts.mjs —— 文档事实同源校验（BL-DOC-01）
 *
 * 只校验**能从 manifest 运行时真值机器派生**的计数：
 *   - 端点数（CAPABILITIES.endpoints.length，机器派生，勿写死具体数字）
 *   - 工具数（CAPABILITIES.tools.length）
 *
 * ★ 2026-11-20 反模式清理（用户决策）：
 *   不再校验「测试断言数」。旧实现把 smoke/render/loader 通过数塞进事实源并做「只增不减」门禁，
 *   但 CI 比对的是提交进仓库的 json，不是测试真实跑出的数——删断言不改 json 照样绿，
 *   是典型的自我声明式假门禁。测试质量只由 `npm run test:all` 的退出码保证。
 *
 * 覆盖误判防护：
 *   - 只匹配明确带单位「N 端点」「N 工具」的当前事实，历史写法「N 个」等不误伤
 *   - 声明型 vs 历史型：端点行如「78 端点（+9 /api/pool/*）」的 +9 是增量，不参与
 *
 * 用法：node scripts/docs/check-facts.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { DOC_FILES } from './doc-files.mjs'

const ROOT = process.cwd()
const FACTS_PATH = path.join(ROOT, 'docs', 'facts.json')

if (!fs.existsSync(FACTS_PATH)) {
  console.error('[check-facts] ❌ 缺少事实源 docs/facts.json')
  console.error('  生成：node scripts/docs/gen-facts.mjs')
  process.exit(1)
}
const facts = JSON.parse(fs.readFileSync(FACTS_PATH, 'utf-8'))

const RULES = [
  {
    name: '端点计数',
    files: DOC_FILES.endpoints,
    pattern: /\*{0,2}(\d{2,3})\*{0,2}\s*个?\s*(?:HTTP\s*)?端点/g,
    fact: 'capabilities.endpoints',
  },
  {
    name: '工具计数',
    files: DOC_FILES.tools,
    pattern: /\*{0,2}(\d{1,2})\*{0,2}\s*个?\s*(?:宿主\s*)?(?:AI\s*)?工具/g,
    fact: 'capabilities.tools',
  },
  /**
   * BL-DOC-06：views / repos 两类事实一直存在于 facts.json，却**没有任何规则消费**
   * （2026-12-20 审计：`README.md` 与 `docs/agents/README.md` 都写「17 个视图」而真值 16，
   * 而这两个文件恰在 endpoint/tool 规则的受检面内——数字在受检文件里，规则却不查它，所以门恒绿）。
   * 补齐这两类，并把受检面扩到「描述架构规模」的文档。
   */
  {
    name: '视图计数',
    files: DOC_FILES.views,
    pattern: /\*{0,2}(\d{1,2})\*{0,2}\s*个?\s*视图/g,
    fact: 'capabilities.views',
  },
  {
    name: '仓库计数',
    files: DOC_FILES.repos,
    pattern: /\*{0,2}(\d{1,2})\*{0,2}\s*个?\s*(?:上游\s*)?(?:数据\s*)?仓库/g,
    fact: 'capabilities.repos',
  },
  /**
   * ── BL-DOC-09：语料规模三类（此前**完全没有规则消费**）──
   *
   * 实测腐坏（2026-12-24）：README 写 `86,454 题` / `1,683 套` / `229,732 处出处`，
   * 真值分别是 86,668 / 1,648 / 229,312 —— 四处全错，而三道文档门全绿。
   * 根因不是「忘了改文档」，是**规则只覆盖它认识的四类计数**：
   * 端点/工具/视图/仓库有规则，题量/卷数/边数没有。
   *
   * 现在补上，并遵守两条边界：
   *   ① **只在 facts 有值时才校验**：无题库环境 `corpus.*` 为 null →
   *      `getFact` 返回 null → 本循环 `continue` 跳过（不假红，CI 无库也能过）。
   *   ② 千分位必须精确匹配：题量是**可精确核对**的事实（`SELECT COUNT(*)`），
   *      不像「卷数随上游补卷变化」那样需要容差。若未来源集合变动导致频繁红，
   *      正确做法是重跑 `npm run facts:gen` 同步，而不是放宽成模糊匹配。
   */
  {
    name: '题量计数',
    files: DOC_FILES.corpus,
    scope: 'managed',
    pattern: /\*{0,2}([\d,]{5,9})\*{0,2}\s*题/g,
    fact: 'corpus.questions',
  },
  {
    name: '真题卷计数',
    files: DOC_FILES.corpus,
    scope: 'managed',
    pattern: /\*{0,2}([\d,]{4,7})\*{0,2}\s*套/g,
    fact: 'corpus.papers',
  },
  {
    name: '关系边计数',
    files: DOC_FILES.corpus,
    scope: 'managed',
    pattern: /\*{0,2}([\d,]{5,9})\*{0,2}\s*条关系边/g,
    fact: 'corpus.relations',
  },
]

function getFact(dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? o : o[k]), facts)
}

/** 千分位字符串 → 数字（`86,668` → 86668）；非法返回 NaN */
function parseNum(s) {
  return Number(String(s).replace(/,/g, ''))
}

/**
 * 取出 `<!-- gen:facts:begin -->` 与 `<!-- gen:facts:end -->` 之间的内容。
 *
 * @returns 受管区正文；标记缺失或顺序颠倒时返回 `''`（调用方 `continue` 跳过）。
 *   ⚠️ 缺失**不报错**是本函数的刻意选择：受管区是否存在由
 *   `sync-readme-facts.mjs --check` 负责（它会响亮失败），
 *   本函数只负责「有就校验、没有就跳过」——两个门禁各回答一个问题，不重复判定。
 */
function managedRegion(text) {
  const B = '<!-- gen:facts:begin -->'
  const E = '<!-- gen:facts:end -->'
  const i = text.indexOf(B)
  const j = text.indexOf(E)
  if (i < 0 || j < 0 || j < i) return ''
  return text.slice(i + B.length, j)
}

const errors = []
for (const rule of RULES) {
  const expected = getFact(rule.fact)
  if (expected == null) continue
  for (const relFile of rule.files) {
    const file = path.join(ROOT, relFile)
    if (!fs.existsSync(file)) continue
    let text = fs.readFileSync(file, 'utf-8')
    /**
     * ── BL-DOC-09：语料类规则只校验**受管区**，不校验全文 ──
     *
     * 首版把 `corpus` 规则的作用域设为整个 README，立刻产生 1 个**真·误报**：
     *
     *   README 第 336 行写「SM-2 引擎 · 27,506 题五维深度标注」——
     *   这是**上游仓库自己有多少题**的客观描述（GongkaoNaoku 确实 27,506 题），
     *   不是「本仓池子当前多大」。同理「515 套卷 58,890 题」「离线行测 App 22,298 题」
     *   都是上游事实。
     *
     * 把这类数字拿去和本仓 `corpus.questions`（86,668）比，是**把两个不同口径混成一个**——
     * 与 v1.8 遥测路径口径事故、㉖ 覆盖矩阵假阴性同族：**度量必须先问「这个维度对该对象是否成立」**。
     *
     * 正解：语料类规则只在**受管区标记内**生效（那里写的就是「本仓当前规模」），
     * 受管区由 `sync-readme-facts.mjs` 从 facts.json 渲染 → 双重保证：
     *   ① 渲染保证「写不错」；② 本规则保证「渲染后没被人手改」。
     *
     * 端点/工具/视图/仓库四类**不受此限制**：它们在全文中只以「本插件能力」的含义出现，
     * 没有「上游仓库有几个端点」这种歧义写法。
     */
    if (rule.scope === 'managed') {
      text = managedRegion(text)
      if (!text) continue
    }
    rule.pattern.lastIndex = 0
    let m
    while ((m = rule.pattern.exec(text)) !== null) {
      const found = parseNum(m[1])
      if (found !== expected) {
        const line = text.slice(0, m.index).split('\n').length
        errors.push(
          `${relFile}:${line} 「${rule.name}」= ${found}，事实源 = ${expected}\n` +
          `      上下文: …${text.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\n/g, ' ')}…`
        )
      }
    }
  }
}

if (errors.length) {
  console.error(`\n[check-facts] ❌ ${errors.length} 处数字与事实源不一致：\n`)
  for (const e of errors) console.error(`  · ${e}\n`)
  console.error('修法：事实变了 → node scripts/docs/gen-facts.mjs；文档写错 → 改文档')
  process.exit(1)
}

console.log(`[check-facts] ✅ 通过（${RULES.length} 类可派生事实；测试质量由 test:all 保证）`)
