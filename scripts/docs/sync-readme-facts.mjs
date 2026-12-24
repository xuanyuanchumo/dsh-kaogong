#!/usr/bin/env node
/**
 * sync-readme-facts.mjs —— 把 docs/facts.json 的数字注入 README 受管区（BL-DOC-09）
 *
 * ── 为什么需要它（问题不是「文档写错了」，而是「写错了没人知道」）──
 *   `check-facts.mjs` 原本只覆盖四类正则（N 端点 / N 工具 / N 视图 / N 仓库），
 *   而 README 里出现频率最高的是**题量、卷数、关系边数、断言数**——它们
 *   **没有任何规则消费**。实测腐坏（2026-12-24）：
 *     · README 写 `86,454 题`   → 真值 86,668
 *     · README 写 `1,683 套`    → 真值 1,648
 *     · README 写 `229,732 处出处` → 真值 229,312
 *     · README 写 `508 断言 × 62 文件` → 真值 970 × 113
 *   四处全错，而 `docs:check` / `check-facts` / `gen-api-reference --check`
 *   三道门**全绿**。这就是「门禁只检查它认识的东西」的经典形态。
 *
 * ── 解法：受管区（与 `gen-api-reference.mjs` 同一模式）──
 *   README 里用显式标记包住「数字型事实」段落：
 *     <!-- gen:facts:begin -->  …  <!-- gen:facts:end -->
 *   本脚本只重写标记之间的内容，其余一个字不碰。`--check` 模式下检测漂移
 *   并以非零码退出（挂进 `docs:check` 与 pre-commit）。
 *
 *   **结构上不可能腐坏**：数字不再由人手输入，而是从 facts.json 渲染。
 *   比「加一条正则规则」更强——正则只能发现「写错了」，受管区让「写错」不发生。
 *
 * ── 降级纪律 ──
 *   `facts.corpus.*` 为 null（无题库环境 / CI）时渲染成 `—`，
 *   并保留一句「本机未检测到统一库」的说明——**不编数字**，
 *   也不因为没库就把整段删掉（读者需要知道这一维存在但当前不可测）。
 *
 * 用法：
 *   node scripts/docs/sync-readme-facts.mjs          # 写入
 *   node scripts/docs/sync-readme-facts.mjs --check  # 只检测漂移
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const README = path.join(ROOT, 'README.md')
const FACTS = path.join(ROOT, 'docs', 'facts.json')

const BEGIN = '<!-- gen:facts:begin -->'
const END = '<!-- gen:facts:end -->'
const CHECK_ONLY = process.argv.includes('--check')

const fail = (m) => { console.error('[sync-readme-facts] ❌ ' + m); process.exit(1) }

if (!fs.existsSync(FACTS)) fail('缺少 docs/facts.json（先运行 node scripts/docs/gen-facts.mjs）')
if (!fs.existsSync(README)) fail('缺少 README.md')
const facts = JSON.parse(fs.readFileSync(FACTS, 'utf8'))
const src = fs.readFileSync(README, 'utf8')

const i = src.indexOf(BEGIN)
const j = src.indexOf(END)
/**
 * 标记缺失是**致命**的，不是「跳过」：
 * 若 README 里没有受管区，本脚本就完全失去作用，而 docs:check 会误以为它跑过了。
 * 这正是「门禁假绿」的起点——必须响亮失败。
 */
if (i < 0 || j < 0 || j < i) {
  fail('README.md 缺少受管区标记（' + BEGIN + ' … ' + END + '）\n' +
    '  受管区用于把数字型事实从 docs/facts.json 渲染进来；缺失即本门禁失效。')
}

/** 千分位（中文习惯用逗号）；null → `—`（不可测，不是 0） */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US') : '—')
const c = facts.corpus || {}
const cap = facts.capabilities || {}
const hasCorpus = typeof c.questions === 'number'

/**
 * 受管区正文（唯一渲染源）。
 *
 * 每条都写成「**数字** + 中文单位 + 方括号说明」的形态，便于：
 *   · 人读：一眼看到规模；
 *   · 机器校验：`check-facts` 的正则能直接吃（`N 题` / `N 套` / `N 个上游仓库` 等）。
 * 说明文字里刻意带上「数据由 scripts/docs/gen-facts.mjs 从统一库实测派生」——
 * 让后来的人知道这个数字**不是拍脑袋写的**，不要手改。
 */
const body = [
  '',
  '<!-- 本节由 scripts/docs/sync-readme-facts.mjs 从 docs/facts.json 生成，勿手改。 -->',
  '',
  '| 规模项 | 数值 | 数据来源 |',
  '|---|---|---|',
  `| 统一题库池 | **${num(c.questions)} 题** | 本机 \`.kaogong.db\` 的 \`question\` 表实测 |`,
  `| 真题卷 | **${num(c.papers)} 套** | 本机 \`.kaogong.db\` 的 \`paper\` 表实测 |`,
  `| 知识关系边 | **${num(c.relations)} 条** | 本机 \`.kaogong.db\` 的 \`relation\` 表实测 |`,
  `| 上游数据仓库 | **${num(cap.repos)} 个上游仓库** | \`REPOS_META\`（manifest 单一事实源） |`,
  `| 服务端点 | **${num(cap.endpoints)} 个端点** | \`CAPABILITIES.endpoints\`（manifest 单一事实源） |`,
  `| 宿主 AI 工具 | **${num(cap.tools)} 个 AI 工具** | \`CAPABILITIES.tools\`（manifest 单一事实源） |`,
  `| 原生视图 | **${num(cap.views)} 个视图** | \`CAPABILITIES.views\`（manifest 单一事实源） |`,
  '',
  hasCorpus
    ? '> 题量/卷数/关系边数为**本机统一库实测值**，随安装的题库集合变化；不同机器的数值会不同。重新生成：`npm run facts:gen`。'
    : '> **本机未检测到统一库**（`~/.dsh/kaogong/.kaogong.db` 不存在），故题量/卷数/关系边数显示为 `—`。'
      + '装好题库并在「统一题库」重建后，重新运行 `npm run facts:gen` 即可得到真实数值——这里**不编造数字**。',
  '',
]
const next = src.slice(0, i + BEGIN.length) + '\n' + body.join('\n') + src.slice(j)

if (CHECK_ONLY) {
  if (next !== src) {
    console.error('[sync-readme-facts] ❌ README 受管区与 docs/facts.json 不一致（文档已漂移）')
    /**
     * 给出**首处差异的行号**而不是整段 diff：README 有 400+ 行，
     * 整段打印会把真正要看的那一行埋掉（这是 gen-api-reference 的既有做法）。
     */
    const a = src.split('\n'), b = next.split('\n')
    const n = Math.max(a.length, b.length)
    for (let k = 0; k < n; k++) {
      if (a[k] !== b[k]) {
        console.error(`  首处差异在 README 第 ${k + 1} 行：`)
        console.error(`    实际：${(a[k] ?? '(缺行)').trim()}`)
        console.error(`    应为：${(b[k] ?? '(缺行)').trim()}`)
        break
      }
    }
    console.error('\n  重新生成：node scripts/docs/sync-readme-facts.mjs')
    process.exit(1)
  }
  console.log('[sync-readme-facts] ✅ README 受管区与事实源一致')
  process.exit(0)
}

fs.writeFileSync(README, next, 'utf8')
console.log('[sync-readme-facts] ✅ 已更新 README 受管区')
console.log(`   questions   : ${num(c.questions)}`)
console.log(`   papers      : ${num(c.papers)}`)
console.log(`   relations   : ${num(c.relations)}`)
if (!hasCorpus) console.log('   （本机无统一库：题量类渲染为 —）')
