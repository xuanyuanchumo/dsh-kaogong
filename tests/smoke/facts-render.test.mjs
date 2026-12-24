/**
 * tests/smoke/facts-render.test.mjs —— BL-DOC-09 文档事实渲染门禁的守卫
 *
 * ── 缺陷（本轮修复前）──
 *   `check-facts` 只覆盖四类正则（N 端点 / N 工具 / N 视图 / N 仓库）。
 *   README 里出现频率最高的**题量 / 卷数 / 关系边 / 断言数**没有任何规则消费，
 *   于是可以无限腐坏而三道文档门（docs:check / check-facts / api:check）全绿。
 *   实测：README 写 86,454 题（真值 86,668）、1,683 套（真值 1,648）、
 *   508 断言 × 62 文件（真值 970 × 113）——**四处全错，门禁全绿**。
 *
 * ── 修法（比「加规则」更强）──
 *   受管区 + 派生渲染：数字不再由人手输入，`sync-readme-facts.mjs` 从
 *   `docs/facts.json` 渲染进 `<!-- gen:facts:begin/end -->`。
 *   **结构上不可能腐坏**，而不是「腐坏了能被发现」。
 *
 * ── 本文件的守卫 ──
 *   FR-01 facts.json 必须含 corpus 三类且与库实测一致（有库时）
 *   FR-02 README 受管区必须存在且非空
 *   FR-03 受管区数字必须与 facts.json 一致（渲染结果没被手改）
 *   FR-04 无库环境必须降级为 `—` 而不是编造 0
 *   FR-05 check-facts 的语料规则必须 scope=managed（禁全文匹配——会产生真误报）
 *
 * 运行：npx vitest run tests/smoke/facts-render.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const facts = JSON.parse(read('docs/facts.json'))
const readme = read('README.md')
const B = '<!-- gen:facts:begin -->'
const E = '<!-- gen:facts:end -->'

const managed = (() => {
  const i = readme.indexOf(B)
  const j = readme.indexOf(E)
  return (i < 0 || j < 0 || j < i) ? '' : readme.slice(i + B.length, j)
})()

test('FR-01 facts.json 含 corpus 三类，且非空时为正整数', () => {
  expect(facts.corpus, 'facts.json 缺 corpus 段').toBeTruthy()
  for (const k of ['questions', 'papers', 'relations']) {
    expect(Object.prototype.hasOwnProperty.call(facts.corpus, k), 'corpus 缺键 ' + k).toBe(true)
    const v = facts.corpus[k]
    // 允许 null（无库环境），但不允许 0 / 负数冒充「真实值」
    if (v !== null) {
      expect(typeof v, k + ' 应为 number 或 null').toBe('number')
      expect(v, k + ' 非空时必须为正整数（0 会掩盖「库没读到」）').toBeGreaterThan(0)
    }
  }
})

test('FR-02 README 受管区存在且非空', () => {
  expect(managed.length, 'README 缺受管区标记 ' + B + ' … ' + E).toBeGreaterThan(100)
  expect(managed.includes('统一题库池'), '受管区未渲染题量行').toBe(true)
  expect(managed.includes('真题卷'), '受管区未渲染卷数行').toBe(true)
  expect(managed.includes('知识关系边'), '受管区未渲染关系边行').toBe(true)
})

test('FR-03 受管区数字必须与 facts.json 一致（渲染结果未被人手改）', () => {
  const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('en-US') : '—')
  const c = facts.corpus || {}
  const cap = facts.capabilities || {}
  /**
   * 逐项断言「受管区里出现了 facts 渲染出的那个数字」。
   * 这比「重跑 sync 再 diff」更直接：diff 只能证明「不一样」，
   * 本断言能指名道姓说「题量对不上」——报错信息本身就是修复指引。
   */
  expect(managed.includes(fmt(c.questions) + ' 题'), '题量与 facts 不一致（应为 ' + fmt(c.questions) + '）').toBe(true)
  expect(managed.includes(fmt(c.papers) + ' 套'), '卷数与 facts 不一致（应为 ' + fmt(c.papers) + '）').toBe(true)
  expect(managed.includes(fmt(c.relations) + ' 条'), '关系边与 facts 不一致（应为 ' + fmt(c.relations) + '）').toBe(true)
  expect(managed.includes(String(cap.endpoints) + ' 个端点'), '端点数与 facts 不一致').toBe(true)
  expect(managed.includes(String(cap.tools) + ' 个 AI 工具'), '工具数与 facts 不一致').toBe(true)
  expect(managed.includes(String(cap.views) + ' 个视图'), '视图数与 facts 不一致').toBe(true)
  expect(managed.includes(String(cap.repos) + ' 个上游仓库'), '仓库数与 facts 不一致').toBe(true)
})

test('FR-04 无库环境必须降级为「—」而不是编造 0（口径不可混淆）', () => {
  const c = facts.corpus || {}
  if (typeof c.questions === 'number') {
    // 有库：不应出现占位符
    expect(managed.includes('| 统一题库池 | **— 题**'), '有库却渲染了占位符').toBe(false)
    return
  }
  /**
   * 无库：三个语料数字都必须渲染 `—`，并说明原因。
   * 为什么不用 0：「本机没装题库」与「库里真的一题都没有」是两种完全不同的处境，
   * 用 0 会把后者伪装成前者（与 `null` 表示「不可探测」的纪律同源）。
   */
  for (const unit of ['题', '套', '条']) {
    expect(managed.includes('— ' + unit), '无库时未降级为 — ' + unit).toBe(true)
  }
  expect(managed.includes('未检测到统一库'), '无库时未说明原因').toBe(true)
})

test('FR-05 check-facts 的语料规则必须 scope=managed（禁全文匹配）', () => {
  const src = read('scripts/docs/check-facts.mjs')
  /**
   * 为什么必须限定作用域：README 里有大量**上游仓库自报规模**的客观描述——
   * 「SM-2 引擎 27,506 题五维标注」「515 套卷 58,890 题」「离线行测 App 22,298 题」。
   * 这些数字与「本仓池子多大」是**两个不同口径**，拿去和 corpus.questions 比
   * 必然全红，而它们本身完全正确。
   *
   * 首版就是这么写的，实测产生 4 个真误报。教训与 ㉖ 覆盖矩阵假阴性同族：
   * **度量前先问「这个维度对该对象是否成立」**。
   */
  const corpusRules = src.match(/name: '[^']*计数',[\s\S]{0,200}?fact: 'corpus\.[a-z]+'/g) || []
  expect(corpusRules.length, '未找到 corpus 类规则（应至少 3 条）').toBeGreaterThanOrEqual(3)
  for (const r of corpusRules) {
    expect(r.includes("scope: 'managed'"), 'corpus 规则未限定受管区（会对上游自报数字误报）').toBe(true)
  }
  // 反向：非 corpus 规则**不应**限定作用域（端点/工具/视图/仓库全文中无歧义）
  const epRule = src.match(/name: '端点计数',[\s\S]{0,120}?fact: 'capabilities\.endpoints'/)
  expect(epRule && epRule[0].includes("scope: 'managed'"), '端点规则被误加 scope（会漏检正文手写处）').toBeFalsy()
})

test('FR-06 渲染脚本与门禁脚本都已接入 npm scripts（否则等于没做）', () => {
  const pkg = JSON.parse(read('package.json'))
  const s = pkg.scripts || {}
  expect(s['facts:sync'], '缺 facts:sync 脚本').toBeTruthy()
  expect(s['facts:sync:check'], '缺 facts:sync:check 脚本').toBeTruthy()
  /**
   * `facts:gen` 必须**连带渲染 README**——否则「生成了 facts 但没同步文档」
   * 成为一个可发生的中间态，而 next 步没人记得跑 sync。
   * 一个命令做完一件事（到这里是「把事实同步到所有消费者」）。
   */
  expect(s['facts:gen'].includes('sync-readme-facts'), 'facts:gen 未连带渲染 README').toBe(true)
})

test('FR-07 README 正文不得再出现已知的过时数字（回归锚）', () => {
  /**
   * 这四个数是本轮修复前 README 里的实际值，全部错误。
   * 保留为**回归锚**：若有人回退受管区、重新手写数字，
   * 只要写成这四个历史值之一就会被逮住（比「期望完美」现实）。
   *
   * 注意 `1,683` 刻意**不在**锚里：它是 gwy-zhenti 上游仓库的自报卷数，
   * README 里有一处合法引用（已注明「上游仓库自报」）。
   */
  for (const stale of ['86,454 题', '229,732 处出处', '570,187 条关系边', '508 断言', '62 分域文件']) {
    expect(readme.includes(stale), 'README 仍含过时数字「' + stale + '」').toBe(false)
  }
})

/**
 * FR-08 — 本轮 CI 抓到的**设计缺陷**（BL-DOC-09b）。
 *
 * 首版把 `corpus.*`（题量/卷数/关系边）也塞进了 `gen-facts --check` 的**严格相等**比对，
 * CI 立刻红：
 *
 *     corpus.questions: 86668 → 87767
 *     corpus.papers:    1648  → 1669
 *     corpus.relations: 578731 → 571213
 *
 * 这不是「事实源过期」，而是**把一个环境相关的量当成了代码派生的常量**：
 * `corpus` 来自本机统一库，CI 用 `scripts/ci/build-pool.mjs` 从另一组源建池
 * （同一份 question-banks.txt，但上游仓库在不同克隆时刻的卷数本就不同）。
 * 要求两地相等 = 要求两个环境装完全相同的题库 —— 不可能也不需要。
 *
 * 这与 `market-entry.test.mjs` 早就写过的结论同源（cycle-68 两轮才修对）：
 * 「这个数字本质上是环境相关的，不该拿来做跨环境的精确断言」。
 * 我在 A3 只想了「无库 → null 跳过」，**漏了「两地都有库但数值不同」**——
 * 而后者恰恰是 CI 的常态。
 */
test('FR-08 gen-facts --check 必须区分派生型与环境型事实（否则 CI 必然假红）', () => {
  const src = read('scripts/docs/gen-facts.mjs')
  /**
   * 判据三条（缺一即说明退化回「所有事实严格比对」）：
   *   ① 有 `ENV_FACTS` 正则把 corpus 划为环境型；
   *   ② 严格比对循环里**跳过**环境型（`continue`）；
   *   ③ 环境型有独立的**形态**校验（值为正整数或 null），
   *      即「不比值」不等于「不校验」——退化成一个都不查同样是缺陷。
   */
  expect(src, '缺 ENV_FACTS 分类（环境型事实未与派生型区分）').toMatch(/ENV_FACTS/)
  expect(src, '严格比对未跳过环境型（CI 会在数值不同的机器上假红）').toMatch(/if \(ENV_FACTS\.test\(k\)\) continue/)
  expect(src, '环境型缺形态校验（不比值 ≠ 不校验）').toMatch(/corpusShapeErrors/)
  // 派生型必须仍严格比对（这是这道门真正要防的「改了 manifest 没重生成」）
  expect(src, '派生型未严格比对（门禁失去意义）').toMatch(/if \(a\[k\] !== b\[k\]\) diff\.push/)
})

test('FR-09 环境型差异只报告不判失败（跨环境差异是正常现象）', () => {
  const src = read('scripts/docs/gen-facts.mjs')
  // 必须显式告知维护者「这份 facts 的 corpus 不是本机实测」——信息透明但不阻断
  expect(src, '环境型差异未报告给维护者').toMatch(/环境型事实与本机不同/)
  expect(src, '环境型差异被误判为失败').toMatch(/环境型只校验形态/)
})
