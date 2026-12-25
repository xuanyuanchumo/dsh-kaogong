/**
 * tests/smoke/question-render-fields.test.mjs — 七段渲染字段零遗漏守卫（cycle-62）
 *
 * ── 为什么需要（真实事故）──
 * 用户报「题目的来源/题型/题号/材料/题干/选项/答案/解析 组件化显示有问题」。
 * 实测三处**字段名错配**同时静默生效（无一被既有测试抓到）：
 *   ① 题号：前端读 `q.no`，服务端出站发 `number` → 恒显 `?`
 *   ② 答案：前端读 `q.answer`，服务端出站发 `correctAnswer` → 答案行永不渲染
 *   ③ 材料：前端读 `q.material`，服务端出站发 `groupMaterial` → 材料段永不渲染
 *
 * 为什么既有测试没抓到：render 测试用 **mock 数据**，mock 的字段名恰好与组件读的一致
 * ——「mock 形状即契约」的纪律在这里失效：**mock 与真实出站不一致时，测试测的是 mock**。
 *
 * ── 本守卫的两条判据（都必须机器可验）──
 *   A. **服务端出站字段完整性**：`poolApi` 的三条出站投影路径（toLegacyShape /
 *      sampleQuestions 补足 / poolQuestionDetail）必须包含七段所需字段；
 *      且 `number`/`no` 不得再被硬编码为 0（那是「题号恒 ?」的直接根因）。
 *   B. **前端类型覆盖**：`QwQuestion` 接口必须声明七段消费的**全部**字段
 *      （含双写法 correctAnswer/answer、groupMaterial/material、number/no）——
 *      类型没声明的字段，strict 编译期发现不了「读不存在的字段」。
 *
 * 运行：npx vitest run tests/smoke/question-render-fields.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

// poolApi 职责族（拆分后读族）
const poolApiSrc = readFamily('poolApi')
const kitSrc = readSrc('src/client/question/question-kit.tsx')

/** 七段所需的服务端出站字段（单一事实源：与 question-kit 的七段组件一一对应） */
const SEGMENT_FIELDS = {
  '0 编号': ['number', 'no'],
  '1 来源': ['source', 'paperFile', 'region', 'year'],
  '2 题型': ['type', 'module'],
  '3 材料': ['groupMaterial', 'groupMaterialNo'],
  '4 题干': ['stem'],
  '5 选项': ['options'],
  '6 答案': ['correctAnswer'],
  '7 解析': ['analysis', 'dims'],
}

test('QRF-01 服务端出站投影含七段全部字段（toLegacyShape 主路径）', () => {
  // toLegacyShape 是 /api/questions 的主出口（sampleQuestions → toLegacyShape）
  const at = poolApiSrc.indexOf('const seqNo = Number(r.seq')
  expect(at > 0, 'toLegacyShape 的题号计算段缺失（cycle-62 修复被回退？）').toBe(true)
  const body = poolApiSrc.slice(at, at + 1400)
  for (const fields of Object.values(SEGMENT_FIELDS)) {
    for (const f of fields) {
      // 兼容两种写法：`field: value` 或对象简写 `field,`
      const declared = new RegExp('\\b' + f + '\\s*[,:]').test(body)
      expect(declared, `toLegacyShape 缺字段 ${f}（七段渲染会整段丢失）`).toBe(true)
    }
  }
})

test('QRF-02 题号不得再硬编码为 0（题号恒 ? 的直接根因）', () => {
  // 全文件范围：`number: 0` 只允许出现在注释里，不允许出现在投影对象字面量中
  const codeLines = poolApiSrc.split(/\r?\n/).filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l))
  const hardcoded = codeLines
    .map((l, i) => ({ l, n: i + 1 }))
    .filter(x => /\bnumber\s*:\s*0\b/.test(x.l))
  expect(hardcoded, '仍有硬编码 number: 0（应为卷内序号 seq）：\n' + hardcoded.map(x => x.n + ': ' + x.l.trim()).join('\n')).toEqual([])
})

test('QRF-03 出站形状**唯一映射**（cycle-64 架构收敛：禁止第二份手写构造）', () => {
  /**
   * 历史：同一出站形状曾有三份手写实现（抽题主路径 / 带图补足 / srs 错题回炉），
   * 每修一处必漏另外两处（cycle-62 修题号、cycle-64 修来源都踩过）。
   * 现收敛为**唯一映射函数** `questionToLegacyRow`，所有路径都调它。
   * 本守卫反向锁死：题号/来源/sources 的计算**只能出现在该函数内**。
   */
  const defAt = poolApiSrc.indexOf('function questionToLegacyRow')
  expect(defAt > 0, '唯一映射函数 questionToLegacyRow 缺失（架构收敛被回退？）').toBe(true)
  const noWrites = (poolApiSrc.match(/\bno:\s*seq\b/g) || []).length
  const numberWrites = (poolApiSrc.match(/\bnumber:\s*seq\b/g) || []).length
  expect(noWrites, 'no: seq 应只在唯一映射里出现一次，实际 ' + noWrites).toBe(1)
  expect(numberWrites, 'number: seq 应只在唯一映射里出现一次，实际 ' + numberWrites).toBe(1)
  // 三处调用点（主路径 / 带图补足 / detailBatch）
  const calls = (poolApiSrc.match(/questionToLegacyRow\(/g) || []).length
  expect(calls, 'questionToLegacyRow 调用点应 ≥3（主路径 / 带图补足 / detailBatch），实际 ' + calls).toBeGreaterThanOrEqual(3)
  // 禁止再出现「手写 number: 0」
  const codeLines = poolApiSrc.split(/\r?\n/).filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l))
  const hardcoded = codeLines.filter(l => /\bnumber\s*:\s*0\b/.test(l))
  expect(hardcoded, '仍有硬编码 number: 0').toEqual([])
})

test('QRF-03b 来源必须细到具体外源题库（禁读错字段落到 pool 泛值）', () => {
  // poolQuestionDetail 的出处行字段名是 source_id；读 .source 会恒落 'pool'
  expect(/s0\.source_id \|\| s0\.source/.test(poolApiSrc), '来源读取未用 source_id 优先（会落到 pool 泛值）').toBe(true)
  // 出处链必须归一去重（一题可能多卷多源）
  expect(poolApiSrc.includes('function mergeSources'), '缺 mergeSources 归一（多源会刷屏）').toBe(true)
  // 前端徽章必须消费 sources[]（逐个列出外源库）
  expect(kitSrc.includes('sources: q.sources'), 'QwQuestionCard 未透传 sources[] 给徽章').toBe(true)
  const badgeSrc = fs.readFileSync(path.join(REPO, 'src/client/components/composites/SourceBadge.tsx'), 'utf8')
  expect(badgeSrc.includes('sources') && badgeSrc.includes("s !== 'pool'"), 'SourceBadge 未消费 sources[] / 未剥 pool 泛值').toBe(true)
})

test('QRF-04 sampleQuestions 的 SELECT 必须取 seq（否则题号无从透出）', () => {
  const at = poolApiSrc.indexOf('const SELECT_COLS =')
  expect(at > 0, 'SELECT_COLS 常量缺失').toBe(true)
  const cols = poolApiSrc.slice(at, at + 600)
  expect(/\bseq\b/.test(cols), 'SELECT_COLS 未取 seq —— 题号永远拿不到（cycle-62 根因之一）').toBe(true)
  expect(/\bmaterial_ref\b/.test(cols), 'SELECT_COLS 未取 material_ref —— 材料副标题拿不到').toBe(true)
})

test('QRF-05 前端 QwQuestion 类型声明覆盖七段全部字段（含双写法）', () => {
  const at = kitSrc.indexOf('interface QwQuestion')
  expect(at > 0, 'QwQuestion 接口缺失').toBe(true)
  // 接口体：从 interface 到下一个顶层 }
  const end = kitSrc.indexOf('\n}', at)
  const body = kitSrc.slice(at, end)
  // 七段字段 + 双写法兼容列（服务端名 / 真题卷名）
  const required = [
    'no', 'number',                       // 0 编号双写法
    'source', 'paperFile', 'region', 'year', // 1 来源
    'type', 'module',                     // 2 题型
    'groupMaterial', 'material',          // 3 材料双写法
    'stem', 'options',                    // 4/5 题干与选项
    'correctAnswer', 'answer',            // 6 答案双写法
    'analysis', 'dims', 'reference',      // 7 解析/五维/参考答案
  ]
  const missing = required.filter(f => !new RegExp('\\b' + f + '\\??:').test(body))
  expect(missing, 'QwQuestion 类型缺字段（strict 编译期将发现不了字段错配）：' + missing.join(', ')).toEqual([])
})

test('QRF-06 组件消费的字段名必须与类型声明一致（禁读未声明字段）', () => {
  // 提取 question-kit 里 `q.<field>` 的读取点，逐个核对是否在 QwQuestion 声明内
  const at = kitSrc.indexOf('interface QwQuestion')
  const end = kitSrc.indexOf('\n}', at)
  const declared = new Set(
    (kitSrc.slice(at, end).match(/\b([A-Za-z_]\w*)\??:/g) || [])
      .map(s => s.replace(/[?:]/g, '').trim()),
  )
  const reads = new Set(
    (kitSrc.match(/\bq\.([A-Za-z_]\w*)/g) || []).map(s => s.replace('q.', '')),
  )
  // 允许的例外：q.dims 的子字段、以及已知外部形状（q.requirement 等已声明）
  const undeclared = [...reads].filter(f => !declared.has(f))
  expect(undeclared, '组件读取了 QwQuestion 未声明的字段（字段名错配温床）：' + undeclared.join(', ')).toEqual([])
})

test('QRF-07 答案行同时兼容 correctAnswer 与 answer（双源兜底）', () => {
  expect(/q\.correctAnswer/.test(kitSrc), 'QwAnswerDims 未读取 correctAnswer（答案永不显示）').toBe(true)
  expect(/q\.answer/.test(kitSrc), '需保留 answer 回落（真题卷/旧快照形态）').toBe(true)
  // 判据同源：hasPlain 必须与答案行用同一个 answerText（否则「答案在但守卫说没有」）
  expect(/const answerText =/.test(kitSrc), '缺 answerText 收敛（答案与 hasPlain 判据应同源）').toBe(true)
})

test('QRF-08 材料段同时兼容 groupMaterial 与 material（双源兜底）', () => {
  const at = kitSrc.indexOf('<QwMaterial text=')
  expect(at > 0, 'QwMaterial 调用点缺失').toBe(true)
  const call = kitSrc.slice(at, at + 180)
  expect(call.includes('groupMaterial'), 'QwMaterial 未读 groupMaterial（单题卡材料永不显示）').toBe(true)
  expect(call.includes('material'), '需保留 material 回落（真题卷/旧快照形态）').toBe(true)
})

/**
 * C37-01（BL-DATA-02 研究 31 §5 方案 A）：选项图降级提示必须按题干语义分类。
 *
 * ── 背景（实测）──
 * 1895 道图推题里「选项=纯字母」有 1573 道，但其中约 **44% 的题干根本没有描述图形**
 * （文字类题，选项本就是文字 ABCD）。对这些题提示「选项配图未收录」是假告警——
 * 让用户以为数据损坏，实际一切正常（教训㉖：不适用维度不该产生告警文案）。
 *
 * ── 为什么用源码级判据而非 UI 旅程 ──
 * 本判据是**纯分类逻辑**，挂在练习视图的内部渲染里；用 UI 旅程测它需要穿过
 * 「专题枢纽 → 分区 → 模块卡 → 抽题」四跳，任一跳的 UI 重构都会让守卫假红
 * （教训④：形态守卫必须跟导航重构同步）。改为直接对判据正则做行为断言：
 * 同一函数对两类题干的判定必须不同——这才是缺陷的本质。
 *
 * 负向验证：把判据改回 `lettersOnly && (stemHasImg || isTuxingType)`（无题干语义项），
 * 则文字类题干会被判为"需提示"，本断言变红。
 */
test('C37-01: 选项图提示按题干语义分类（文字题干不误报）', () => {
  const src = readSrc('src/client/views/study-view.tsx')
  // ① 判据必须存在且包含题干语义项
  const m = src.match(/const stemDescribesFigure\s*=\s*(\/.*?\/[a-z]*)\.test\(/)
  expect(!!m, '未找到 stemDescribesFigure 判据').toBe(true)
  const re = eval(m[1])   // 取出正则字面量本身
  // ② 行为断言：图形类题干命中，文字类题干不命中
  const figStems = [
    '请从所给的四个选项中，选择最合适的一个填入问号处，使之呈现一定的规律性：',
    '从所给四个选项中，选择最合适的一个填入问号处，使之呈现一定规律性：',
    '把下面的六个图形分为两类，使每一类图形都有各自的共同特征或规律，分类正确的一项是：',
  ]
  const textStems = [
    '下列词语中，没有错别字的一项是（　　）',
    '根据材料，下列说法正确的是（　　）',
    '这段文字意在说明（　　）',
  ]
  for (const s of figStems) expect(re.test(s), '图形类题干未被识别: ' + s.slice(0, 20)).toBe(true)
  for (const s of textStems) expect(re.test(s), '文字类题干被误判为图形题: ' + s.slice(0, 20)).toBe(false)
  // ③ 渲染必须用合成判据（不得回退到只看 lettersOnly + 图片/题型）
  expect(/needOptImgHint\s*=\s*lettersOnly\s*&&\s*\([^)]*stemDescribesFigure/.test(src),
    '提示条件未纳入题干语义（假告警会复发）').toBe(true)
  // ④ 旧的原始条件不得回归
  expect(/\{\(lettersOnly && \(stemHasImg \|\| isTuxingType\)\)/.test(src), '渲染回退到无题干语义的旧条件').toBe(false)
})