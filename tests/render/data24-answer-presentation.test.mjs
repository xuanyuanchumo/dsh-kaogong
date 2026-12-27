/**
 * DATA-24 真实组合客户端 + React：插入带首尾空白/小写标准答案与未规范快照，
 * 走真实导航、选项点击和答案区渲染，断言展示/判色/错题本展开不误判或吞答案。
 * 服务端 HTTP 与统计由并行 smoke 文件覆盖，本处不写入数据根。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, React, TestRenderer, act } from '../_harness/render.mjs'

let mp, tr
let originalFetch, originalMem
let fetchLogOffset = 0
let checkCalls = 0
const wait = (ms = 100) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const txt = (c) => c == null ? '' : typeof c === 'string' || typeof c === 'number' ? String(c) : Array.isArray(c) ? c.map(txt).join('') : typeof c === 'object' ? (Array.isArray(c.children) && c.children.length ? txt(c.children) : txt(c.props && c.props.children)) : ''
const btns = () => tr.root.findAllByType('button')
const btn = (label) => btns().find(b => txt(b.props.children).includes(label))
const click = async (b, ms = 120) => { expect(!!b, '按钮不存在: ' + String(b)).toBe(true); await act(async () => { b.props.onClick && b.props.onClick() }); await wait(ms) }
const snap = () => JSON.stringify(tr.toJSON())
const colorState = (name) => btn(name)?.props.style?.background

beforeAll(async () => {
  originalFetch = globalThis.fetch
  originalMem = globalThis.__kgMemStore
  globalThis.__kgMemStore = {
    practice: { module: '判断推理', at: Date.now() - 60e3, question: {
      id: 'q:data24#render', canonicalId: 'q:data24#render', number: 1, no: 1, type: '单选题', module: '判断推理', source: 'naoku',
      stem: 'DATA24答案展示真实旅程', options: { A: '甲', B: '乙', C: '丙', D: '丁' }, correctAnswer: ' b ', analysis: '大小写不影响客观选项展示',
      dims: { reasoning: '文字答案 pH 与 PH 保留字母大小写' },
    } },
    tuxing: originalMem.tuxing, deep: originalMem.deep,
  }
  globalThis.fetch = async (url, opts) => {
    const u = String(url)
    if (u.includes('/api/wrong') && (!opts || String(opts.method || 'GET').toUpperCase() === 'GET')) {
      return { json: async () => ({ wrong: [
        { sig: 'data24-multi', module: '判断推理', stem: 'DATA24多选错题展开', options: { A: '甲', B: '乙', C: '丙', D: '丁' }, correctAnswer: ' c, a ', wrongCount: 1, box: 1, mastered: false },
        { sig: 'data24-text', module: '判断推理', stem: 'DATA24文字标准展开', options: { A: '甲', B: '乙' }, correctAnswer: ' pH ', wrongCount: 1, box: 1, mastered: false },
      ], summary: { open: 2, mastered: 0, total: 2 }, tier: 'db' }) }
    }
    // 只用于本轮内存中的答案规范化旅程；不触达磁盘、不替真实服务实现判分。
    if (u.includes('/api/check') && opts && String(opts.method).toUpperCase() === 'POST') {
      checkCalls++
      const post = JSON.parse(opts.body)
      const norm = (v, options) => {
        const text = typeof v === 'string' ? v.trim() : ''
        if (/^[a-z,]+$/i.test(text) && options) {
          const letters = text.replaceAll(',', '').toUpperCase()
          if ([...letters].every(ch => ch in options)) return [...new Set([...letters])].sort().join('')
        }
        return text
      }
      const right = norm(post.question.correctAnswer, post.question.options)
      return { json: async () => ({ isCorrect: norm(post.answer, post.question.options) === right, correctAnswer: right, analysis: post.question.analysis, wrongEvent: null }) }
    }
    if (u.includes('/api/paper?')) return { json: async () => ({ id: 'DATA24-paper', exam: '合成', year: 2026, subject: '行测', questions: [
      { no: 1, stem: 'DATA24申论', score: 20, requirement: '不超过300字', reference: '参考' },
      { no: 2, type: '单选题', module: '判断推理', stem: 'DATA24纸面字母', options: { A: '甲', B: '乙', C: '丙', D: '丁' }, correctAnswer: ' b ', analysis: '合成解析' },
      { no: 3, type: '多选题', module: '判断推理', stem: 'DATA24纸面多选', options: { A: '甲', B: '乙', C: '丙', D: '丁' }, correctAnswer: ' c, a ', analysis: '合成多选解析' },
    ] }) }
    return originalFetch(url, opts)
  }
  mp = await mountPanel(); tr = mp.tr
  await wait(90)
}, 60_000)

afterAll(() => {
  try { if (tr) tr.unmount() } catch { /* 已卸载 */ }
  try { if (globalThis.fetch !== originalFetch) globalThis.fetch = originalFetch; globalThis.__kgMemStore = originalMem } catch { /* 无全局 */ }
})

test('DATA24-UI-01 统一练习页低代码标准保留答案、选 B 判色正确，答案与解析可读', async () => {
  globalThis.__kgFetchLog.length = 0
  checkCalls = 0
  await mp.enterHubTab('practice')
  const resume = btn('继续上次')
  expect(!!resume, '未能进入练习恢复状态').toBe(true)
  await click(resume, 120)
  expect(snap()).toContain('DATA24答案展示真实旅程')
  expect(snap()).not.toMatch(/答案[：:]\s*b\s*</)
  await click(btn('乙'), 50)
  expect(colorState('乙')).toBe('rgba(99,102,241,.08)') // 选择态：紫
  expect(colorState('丙')).toBe('transparent')
  await click(btn('提交判分'), 140)
  expect(checkCalls, '练习页未通过 wrapper 提交 /check').toBe(1)
  expect(colorState('乙')).toBe('rgba(16,185,129,.09)') // 提交判分后：正确态变绿
  expect(colorState('丙')).toBe('transparent')
  expect(snap()).toContain('DATA24答案展示真实旅程')
  // 判分后的结果由通用 QwAnswerDims 显示共享投影；防偷看占位不残留。
  expect(snap()).not.toContain('提交作答后显示答案与解析')
  expect(snap()).toContain('答案：B')
  const submitError = tr.root.findAll(n => n.props && n.props['data-kg-submit-err'] === '1')
  expect(submitError.length).toBe(0)
}, 30_000)

test('DATA24-UI-02 错题本展开：标准未归一快照仍高亮正确选项并展示规范答案', async () => {
  await click(btn('错题本'), 200)
  expect(snap()).toContain('DATA24多选错题展开')
  const clickableByText = (name) => tr.root.findAll(n => n.props && typeof n.props.onClick === 'function' && txt(n.props.children).includes(name))[0]
  expect(!!clickableByText('DATA24多选错题展开'), '错题题干应有展开点击面').toBe(true)
  await click(clickableByText('DATA24多选错题展开'), 70)
  const detail = tr.root.findByProps({ 'data-kg-wb-detail': 'data24-multi' })
  const dt = txt(detail.props.children)
  expect(dt).toContain('正确答案 AC')
  expect(dt).not.toMatch(/正确答案.*c, a/)
  // 两列选项标签由子组件渲染；直接用 DOM 样式判色，避免把文本拼接误当状态。
  const optionNode = (key) => tr.root.findByProps({ 'data-kg-wb-opt': key })
  expect(optionNode('A').props.style.background).toContain('16,185,129')
  expect(optionNode('C').props.style.background).toContain('16,185,129')
  expect(optionNode('B').props.style.background).toBe('transparent')
  const textRow = clickableByText('DATA24文字标准展开')
  await click(textRow, 80)
  const textDetail = tr.root.findByProps({ 'data-kg-wb-detail': 'data24-text' })
  expect(txt(textDetail.props.children)).toContain('正确答案 pH')
  expect(txt(textDetail.props.children)).not.toContain('正确答案 PH')
}, 30_000)

test('DATA24-UI-03 真题学习模式：汉字选项与多选归一后同一判分口径，展示不丢标准', async () => {
  await click(btn('真题卷'), 180)
  const rows = tr.root.findAll(n => n.type === 'div' && typeof n.props?.onClick === 'function'
    && n.findAll(c => c.type === 'span' && txt(c.props.children).includes('申论 · 副省级')).length > 0)
  expect(rows.length, '未找到已打开的行测卷').toBeGreaterThan(0)
  await click(rows[0], 220)
  const learn = tr.root.findAll(n => n.props && n.props['data-kg-paper-mode'] === 'learn')[0]
  expect(!!learn, '未进入学习模式').toBe(true)
  await click(learn, 120)
  await click(btn('跳过此题'), 100)
  await click(btn('乙'), 70)
  // 学习模式反馈是可点击 span，不是按钮；直接断言呈现的结果和规范卷面值。
  expect(snap(), '学习模式未按真实归一判对').toContain('回答正确（卷面：B）')
  expect(snap()).not.toContain('回答错误 · 卷面答案：')
  expect(snap()).toMatch(/答案[：:]\s*B/)
  // 下一题多选不会因 A/B/C/D 归序而误把单选判为正确：显示不得停留在“卷面答案：CA”。
  expect(snap()).not.toContain('卷面答案：CA')
}, 30_000)
