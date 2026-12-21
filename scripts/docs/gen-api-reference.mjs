#!/usr/bin/env node
/**
 * gen-api-reference.mjs —— 从构建产物派生「API 端点清单」受管区（BL-DOC-06）
 *
 * ── 为什么需要这个脚本 ──
 * `docs/agents/API-REFERENCE.md` 是「改/加 HTTP 端点」的第一必读（docs/README.md、agents/README.md
 * 双双指向它），但它的端点表是**手写**的：2026-12-20 审计实测，该文档头部仍写
 * 「v1.15.0 · 60 端点」，而运行时真值是 82 端点；更严重的是 §四「深度题库」整节列了
 * **6 个已在 cycle-62 物理删除的端点**（`/api/naoku/*`），维护者按文档改代码会对着 404 路径写。
 *
 * 三道既有文档门（check-docs / check-facts / gen-facts --check）全绿——因为它们检查的是
 * 「文档内的数字自洽」与「facts.json 是否随 manifest 更新」，**从不检查「文档是否描述当前代码」**。
 *
 * ── 本脚本的定位 ──
 * 不是「再写一份更长的文档」，而是把**可机器派生的部分**（端点路径 / 方法 / 标签 / 消费方）
 * 收进受管区，手写部分（语义说明、错误约定、SRS 契约）留在受管区外的正文里。
 * 这样「新增端点忘了改文档」在机制上不可能发生：`--check` 会直接红。
 *
 * ── 受管区协议 ──
 *   <!-- gen:endpoints:begin 自动生成勿手改（npm run docs:api）gen:endpoints:end -->
 *   …生成内容…
 *   <!-- gen:endpoints:end -->
 *
 * ── 零依赖 ──
 * 只用 node:fs / node:path / node:url。真值来源与 gen-facts.mjs 一致：`dist/shared/manifest.js`
 * （静态解析源码曾得到错误计数，教训见 gen-facts.mjs 头注释）。
 *
 * 用法：
 *   node scripts/docs/gen-api-reference.mjs            # 写入受管区
 *   node scripts/docs/gen-api-reference.mjs --check    # 只校验，不一致时 exit 1
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()
const DOC = path.join(ROOT, 'docs', 'agents', 'API-REFERENCE.md')
const CHECK_ONLY = process.argv.includes('--check')
const BEGIN = '<!-- gen:endpoints:begin 自动生成勿手改（npm run docs:api） -->'
const END = '<!-- gen:endpoints:end -->'

/**
 * 分组规则：**按端点路径前缀**声明「哪一组、组标题、组内顺序」。
 * 不写端点清单本身（那是 manifest 的事），只写「这些前缀归到哪一组」——
 * 新增端点只要前缀已登记就自动进组；未登记前缀会进「其他」，并在 --check 时报错提醒补分组。
 */
const GROUPS = [
  { id: 'core', title: '核心信标与统计', match: /^\/(api\/(status|stats|progress|workspaces|capabilities|banks|modules))$/ },
  { id: 'srs', title: '抽题 / 判分 / 错题本 SRS', match: /^\/api\/(questions|check|wrong|wrong\/remove|memory)$/ },
  { id: 'paper', title: '真题卷 / 专题 / 申论 / 配图', match: /^\/api\/(papers|paper|paper-img|kg-img|topics|essay\/|paper\/exam\/)/ },
  { id: 'naoku', title: '深度题库（历史端点收敛后仅存配图）', match: /^\/api\/naoku-img$/ },
  { id: 'tuxing', title: '图形推理', match: /^\/api\/(tuxing|tuxing-img)/ },
  { id: 'plan-search', title: '学习计划 / 检索 / 方法论入口', match: /^\/api\/(plan|search|method|methods)(\/|$)/ },
  { id: 'hs13', title: '花生十三体系方法论', match: /^\/api\/huasheng13\// },
  { id: 'graph-obs', title: '图谱与可观测（白盒链路）', match: /^\/api\/(graph|lifecycle|telemetry|cache|data-domains)(\/|$)/ },
  { id: 'repos', title: '题库管理', match: /^\/api\/repos(\/|$)/ },
  { id: 'history', title: '数据位置白盒与纸质补录', match: /^\/api\/(data-location|history\/)/ },
  { id: 'pool', title: '统一题目池（`.kaogong.db` 存储层）', match: /^\/api\/pool\// },
  { id: 'imgsearch', title: '图片搜题', match: /^\/api\/img-search\// },
]

function loadManifest() {
  const p = path.join(ROOT, 'dist', 'shared', 'manifest.js')
  if (!fs.existsSync(p)) {
    console.error('[gen-api] ❌ 缺少构建产物 dist/shared/manifest.js，先运行：npm run build')
    process.exit(1)
  }
  return import(pathToFileURL(p).href)
}

const { CAPABILITIES } = await loadManifest()
if (!CAPABILITIES || !Array.isArray(CAPABILITIES.endpoints)) {
  console.error('[gen-api] ❌ 产物中未导出 CAPABILITIES.endpoints')
  process.exit(1)
}

const endpoints = CAPABILITIES.endpoints
const buckets = new Map(GROUPS.map(g => [g.id, []]))
const ungrouped = []
for (const ep of endpoints) {
  const group = GROUPS.find(g => g.match.test(ep.path))
  if (group) buckets.get(group.id).push(ep)
  else ungrouped.push(ep)
}

/** 消费方渲染：manifest 的 consumers 是数组（如 ['ui:papers','tool:kaogong_launch']） */
const consumersText = (ep) => (Array.isArray(ep.consumers) && ep.consumers.length) ? ep.consumers.join(' · ') : '—'
const methodText = (ep) => ep.method || 'GET'

const lines = []
lines.push('> 本节由 `npm run docs:api` 从 `dist/shared/manifest.js` **自动生成**，请勿手改。')
lines.push('> 真值来源与 `docs/facts.json` 同源；`npm run docs:api:check` 会断言本区与 manifest 完全一致。')
lines.push('')
lines.push(`**端点总数：${endpoints.length}**` +
  ` · 工具：${Array.isArray(CAPABILITIES.tools) ? CAPABILITIES.tools.length : '—'}` +
  ` · 视图：${Array.isArray(CAPABILITIES.views) ? CAPABILITIES.views.length : '—'}`)
lines.push('')
for (const g of GROUPS) {
  const list = buckets.get(g.id)
  if (!list.length) continue
  lines.push(`### ${g.title}（${list.length}）`)
  lines.push('')
  lines.push('| 端点 | 方法 | 说明 | 消费方 |')
  lines.push('|---|---|---|---|')
  for (const ep of list) {
    lines.push(`| \`${ep.path}\` | ${methodText(ep)} | ${ep.label || '—'} | ${consumersText(ep)} |`)
  }
  lines.push('')
}
if (ungrouped.length) {
  lines.push(`### 未分组（${ungrouped.length}）——**需在此前登记分组规则**`)
  lines.push('')
  lines.push('| 端点 | 方法 | 说明 | 消费方 |')
  lines.push('|---|---|---|---|')
  for (const ep of ungrouped) lines.push(`| \`${ep.path}\` | ${methodText(ep)} | ${ep.label || '—'} | ${consumersText(ep)} |`)
  lines.push('')
}
const generated = lines.join('\n')

// ── 写入 / 校验 ─────────────────────────────────────────────
const doc = fs.readFileSync(DOC, 'utf-8')
// 只认**行首**精确标记：正文里的示意写法（`<!-- gen:endpoints:begin … -->`）不能被误判为受管区，
// 否则生成器会覆写错误区间（比"找不到标记"更危险）。
const markerRe = (tag) => new RegExp('^' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'm')
const beginMatch = doc.match(markerRe(BEGIN))
const endMatch = doc.match(markerRe(END))
const b = beginMatch ? doc.indexOf(beginMatch[0]) : -1
const e = endMatch ? doc.indexOf(endMatch[0]) : -1
if (b < 0 || e < 0 || e < b) {
  console.error('[gen-api] ❌ 文档缺少受管区标记：')
  console.error('  ' + BEGIN)
  console.error('  ' + END)
  process.exit(1)
}
const next = doc.slice(0, b + BEGIN.length) + '\n' + generated + '\n' + doc.slice(e)

if (CHECK_ONLY) {
  if (next !== doc) {
    console.error('[gen-api] ❌ API 参考受管区与 manifest 不一致（文档已漂移）')
    // 打印第一处差异，便于定位（不打印整篇）
    const a = doc.split('\n'), c = next.split('\n')
    for (let i = 0; i < Math.max(a.length, c.length); i++) {
      if (a[i] !== c[i]) {
        console.error(`  首处差异在文档第 ${i + 1} 行：`)
        console.error(`    实际：${(a[i] || '(缺行)').slice(0, 160)}`)
        console.error(`    应为：${(c[i] || '(缺行)').slice(0, 160)}`)
        break
      }
    }
    console.error('\n  重新生成：node scripts/docs/gen-api-reference.mjs')
    process.exit(1)
  }
  if (ungrouped.length) {
    console.error(`[gen-api] ❌ 有 ${ungrouped.length} 个端点未登记分组规则：` + ungrouped.map(x => x.path).join(', '))
    process.exit(1)
  }
  console.log(`[gen-api] ✅ API 参考受管区与 manifest 一致（${endpoints.length} 端点）`)
  process.exit(0)
}

fs.writeFileSync(DOC, next, 'utf-8')
console.log(`[gen-api] ✅ 已更新 docs/agents/API-REFERENCE.md 受管区（${endpoints.length} 端点 / ${GROUPS.filter(g => buckets.get(g.id).length).length} 组）`)
if (ungrouped.length) console.warn(`[gen-api] ⚠️ 未分组端点 ${ungrouped.length} 个：` + ungrouped.map(x => x.path).join(', '))
