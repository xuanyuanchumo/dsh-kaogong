#!/usr/bin/env node
/**
 * gen-facts.mjs —— 从**构建产物**派生文档事实源 docs/facts.json（BL-DOC-01）
 *
 * 设计原则：facts.json 只放**可从代码机器派生、可复核**的事实：
 *   - version：package.json
 *   - capabilities.{endpoints,tools,views,repos}：dist/shared/manifest.js 的运行时真值
 *
 * ★ 2026-11-20 反模式清理（用户决策）：
 *   旧版本曾把「测试断言数」也塞进 facts.json，并用 facts.run.json / facts.baseline.json
 *   做「断言数只增不减」门禁——那是**自我声明式假门禁**：CI 比对的是提交进仓库的数字，
 *   不是测试真实跑出的数；删断言且不改数字照样绿，改数字也照样绿。
 *   断言数已从 facts 中移除。测试质量只由 `npm run test:all` 的退出码保证。
 *
 * 为什么读 dist 而不是解析源码文本：
 *   静态解析曾得到「79 端点 / 10 仓库」，运行时真值是「78 / 16」——嵌套结构、展开、
 *   条件构造会让正则错判。「声明 vs 运行态必须同源可核」，唯一正确来源是构建产物。
 *
 * 前置：必须先 `npm run build`。
 * 用法：node scripts/docs/gen-facts.mjs [--check]
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

/** ESM 里没有 require；node:sqlite 是内置模块，用 createRequire 拿最稳 */
const require = createRequire(import.meta.url)

const ROOT = process.cwd()
const OUT = path.join(ROOT, 'docs', 'facts.json')
const CHECK_ONLY = process.argv.includes('--check')

function read(rel) {
  const p = path.join(ROOT, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null
}

// ── 1. 版本 ────────────────────────────────────────────────
let version = null
try {
  version = JSON.parse(read('package.json')).version
} catch { /* 忽略 */ }

// ── 2. 能力计数（从构建产物 import 运行时真值）──────────────
const manifestPath = path.join(ROOT, 'dist', 'shared', 'manifest.js')
if (!fs.existsSync(manifestPath)) {
  console.error('[gen-facts] ❌ 缺少构建产物 dist/shared/manifest.js')
  console.error('  先运行：npm run build')
  process.exit(1)
}

let CAPABILITIES, REPOS_META
try {
  const mod = await import(pathToFileURL(manifestPath).href)
  CAPABILITIES = mod.CAPABILITIES
  REPOS_META = mod.REPOS_META
} catch (e) {
  console.error('[gen-facts] ❌ 加载 dist/shared/manifest.js 失败：', e.message)
  process.exit(1)
}
if (!CAPABILITIES) {
  console.error('[gen-facts] ❌ 产物中未导出 CAPABILITIES')
  process.exit(1)
}

const facts = {
  _comment: '文档事实源（自动生成，勿手改）。生成：node scripts/docs/gen-facts.mjs',
  _source: 'dist/shared/manifest.js（运行时真值）+ package.json',
  _generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  version,
  capabilities: {
    endpoints: Array.isArray(CAPABILITIES.endpoints) ? CAPABILITIES.endpoints.length : null,
    tools: Array.isArray(CAPABILITIES.tools) ? CAPABILITIES.tools.length : null,
    views: Array.isArray(CAPABILITIES.views) ? CAPABILITIES.views.length : null,
    repos: REPOS_META ? Object.keys(REPOS_META).length : null,
  },
  /**
   * ── 语料规模（BL-DOC-09）──
   *
   * 为什么这一类此前缺失：`check-facts.mjs` 的四条规则只覆盖
   * 「N 端点 / N 工具 / N 视图 / N 仓库」，而 README 里出现频率最高的
   * 却是**题量、卷数、关系边数、出处数**——它们没有任何规则消费，
   * 于是可以无限腐坏而全部门禁保持绿色（实测：README 写 86,454 题时
   * 真值已是 86,668；写 1,683 套时真值 1,648；写 508 断言时真值 937）。
   *
   * ⚠️ 环境相关性：这些数来自**本机统一库**（`~/.dsh/kaogong/.kaogong.db`），
   * 不同机器装的题库集合不同 → 数值必然不同。故：
   *   · 读不到库时**置 null**（不是 0）——「不可用」与「真的 0 题」必须可区分；
   *   · `check-facts` 遇到 null 就**跳过该规则**（不假红，CI 无库也能过）；
   *   · README 受管区遇到 null 渲染成「—」而不是编一个数字。
   */
  corpus: corpusFacts(),
  _note: '测试质量不由本文件保证——唯一质量门是 npm run test:all 的退出码。',
}

/**
 * 从统一库读取语料规模（只读、失败即 null）。
 *
 * 用 `node:sqlite` 的 readOnly 连接——与 smoke 测试同一手法。
 * 不 import `dist/server/dataRoot.js` 是为了让本脚本**不依赖 server 产物**
 * （gen-facts 只需要 manifest 与 package.json，少一个耦合面就少一处构建顺序问题）。
 * 数据根按 DSH 惯例推导：`KG_DATA_DIR` > `$DSH_HOME/kaogong` > `~/.dsh/kaogong`。
 */
function corpusFacts() {
  const out = { questions: null, papers: null, relations: null }
  try {
    const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')
    const root = process.env.KG_DATA_DIR || path.join(home, 'kaogong')
    const dbPath = path.join(root, '.kaogong.db')
    if (!fs.existsSync(dbPath)) return out
    // 动态 import：node:sqlite 在旧 Node 上不存在，顶层 import 会让脚本整体加载失败
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const q = (sql) => { try { return Number(db.prepare(sql).get().c || 0) } catch { return null } }
      out.questions = q('SELECT COUNT(*) c FROM question')
      out.papers = q('SELECT COUNT(*) c FROM paper')
      out.relations = q('SELECT COUNT(*) c FROM relation')
    } finally { db.close() }
  } catch { /* 库不可用 → 保持 null（不假造 0） */ }
  return out
}

const json = JSON.stringify(facts, null, 2) + '\n'

if (CHECK_ONLY) {
  if (!fs.existsSync(OUT)) {
    console.error('[gen-facts] ❌ 缺少 docs/facts.json，请先运行 gen-facts.mjs（无 --check）')
    process.exit(1)
  }
  const old = JSON.parse(fs.readFileSync(OUT, 'utf-8'))
  const flat = (o, p = '') => {
    const out = {}
    for (const [k, v] of Object.entries(o)) {
      if (k.startsWith('_')) continue
      if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flat(v, p + k + '.'))
      else out[p + k] = v
    }
    return out
  }
  const a = flat(old), b = flat(facts)
  /**
   * ── BL-DOC-09b：区分「派生型事实」与「环境型事实」（CI 实测抓到的设计缺陷）──
   *
   * 首版把 `corpus.*`（题量/卷数/关系边）也纳入了严格相等比对。CI 立刻红：
   *
   *     corpus.questions: 86668 → 87767
   *     corpus.papers:    1648  → 1669
   *     corpus.relations: 578731 → 571213
   *
   * 这不是「事实源过期」，而是**我把一个环境相关的量当成了代码派生的常量**。
   * `corpus` 来自**本机统一库**，CI 用 `scripts/ci/build-pool.mjs` 从另一组源建池
   * （同一份 question-banks.txt，但上游仓库在不同克隆时刻的卷数/题量本就不同），
   * 两台机器的数值**必然不同**。要求它们相等 = 要求两个环境的题库完全一致，
   * 这是不可能也不需要满足的条件。
   *
   * 这与 `market-entry.test.mjs` 里早就写过的结论同源（cycle-68 两轮才修对）：
   * 「这个数字本质上是环境相关的，不该拿来做跨环境的精确断言」。
   * 我在 A3 只想了「无库 → null 跳过」，**漏了「两地都有库但数值不同」**这一情形——
   * 而后者恰恰是 CI 的常态。
   *
   * 正解 = 按**事实的性质**分两类校验：
   *   · **派生型**（version / capabilities.*）：由源码决定，任何环境跑出来必须逐字相等
   *     —— 严格比对，不等即失败（这才是这道门真正要防的「改了 manifest 没重生成」）。
   *   · **环境型**（corpus.*）：由「本机装了哪些题库」决定，跨环境天然不同
   *     —— 只校验**形态**（三类键齐全、值为正整数或 null），不比数值。
   *     数值的**一致性**由 `sync-readme-facts` 在**同一环境内**保证
   *     （README 受管区 vs facts.json 逐字对齐，两者都在本机生成）。
   *
   * 教训：给门禁加一类新事实前，先回答「这个量是代码属性还是环境属性」——
   * 把环境量塞进严格比对，等于让门禁在别人机器上必然假红。
   */
  const ENV_FACTS = /^corpus\./
  const diff = []
  for (const k of Object.keys(b)) {
    if (ENV_FACTS.test(k)) continue          // 环境型：不比数值（下面单独校验形态）
    if (a[k] !== b[k]) diff.push(`${k}: ${a[k]} → ${b[k]}`)
  }
  // 环境型事实的**形态**校验（两种环境都必须满足，且与数值无关）
  const corpusShapeErrors = []
  for (const k of ['questions', 'papers', 'relations']) {
    if (!(k in (old.corpus || {}))) { corpusShapeErrors.push(`corpus.${k} 缺失`); continue }
    const v = old.corpus[k]
    if (v !== null && !(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      corpusShapeErrors.push(`corpus.${k} = ${JSON.stringify(v)}（应为正整数或 null）`)
    }
  }
  if (diff.length || corpusShapeErrors.length) {
    console.error('[gen-facts] ❌ 事实源已过期：')
    for (const d of diff) console.error(`  · ${d}`)
    for (const d of corpusShapeErrors) console.error(`  · ${d}`)
    if (diff.length) console.error('\n  重新生成：node scripts/docs/gen-facts.mjs')
    process.exit(1)
  }
  /**
   * 环境型事实只**报告**不判失败：打印「本机 vs 已提交」的差异，
   * 让维护者知道「这份 facts.json 的 corpus 不是本机实测」——
   * 信息透明，但不阻断（跨环境差异是正常的，不是缺陷）。
   */
  const envDrift = Object.keys(b)
    .filter(k => ENV_FACTS.test(k) && a[k] !== b[k])
    .map(k => `${k}: 已提交 ${a[k]} / 本机 ${b[k]}`)
  if (envDrift.length) {
    console.log('[gen-facts] ℹ 环境型事实与本机不同（正常，不判失败）：')
    for (const d of envDrift) console.log(`   · ${d}`)
  }
  console.log('[gen-facts] ✅ 事实源与源码一致（派生型严格比对；环境型只校验形态）')
  process.exit(0)
}

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, json, 'utf-8')

console.log('[gen-facts] ✅ 已生成 docs/facts.json（仅机器可派生事实）')
console.log(`   version     : ${facts.version}`)
console.log(`   endpoints   : ${facts.capabilities.endpoints}`)
console.log(`   tools       : ${facts.capabilities.tools}`)
console.log(`   views       : ${facts.capabilities.views}`)
console.log(`   repos       : ${facts.capabilities.repos}`)
