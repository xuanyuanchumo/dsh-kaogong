/** 真实 client bundle + React：人工校验答案即时显示/失败保留输入/考点深链直达题目/分层练习失败与旧响应拒写/快速切题。 */
import { test, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { mountPanel, act, React as RenderReact, TestRenderer } from '../_harness/render.mjs'
import { createRequire } from 'node:module'
const req = createRequire(import.meta.url)
const React = RenderReact
globalThis.React = React
globalThis.h = React.createElement
globalThis.require = req
const ro = await import('../../dist/client/views/pool-view.js')
const sv = await import('../../dist/client/views/study-view.js')
const pk = await import('../../dist/client/views/pool-practice.js')
const pd = await import('../../dist/client/views/pool-detail.js')
delete globalThis.require
const flush = async (ms = 25) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const txt = n => !n ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(txt).join('') : txt(n.children)
const btnText = b => txt(b.props.children)
const deepTxt = n => !n ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(deepTxt).join('') : typeof n === 'object' ? deepTxt(n.children) + deepTxt(n.props && n.props.children) : ''
const click = async b => { await act(async () => { await b.props.onClick() }); await flush() }
const buttons = r => r.root.findAllByType('button')
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }
const respond = value => ({ json: async () => value })
const before = globalThis.__kgFetchHook
let mp = null

beforeAll(async () => {
  // after-hook 绑定到 harness 模块本身，不受 globalThis.fetch 生命周期影响。
  globalThis.__kgFetchHook = null
  mp = await mountPanel()
  await flush(80)
})
afterAll(() => { try { mp?.tr.unmount() } catch {} })
afterEach(() => { globalThis.__kgFetchHook = null })

const QUESTION = {
  canonicalId: 'q:closure', stem: '人工校验投影测试题', options: { A: '甲', B: '乙', C: '丙', D: '丁' },
  answer: 'A', module: '判断推理', type: '逻辑判断', category: '逻辑判断', kadian: '翻译推理',
  analysis: '原始解析', sources: [{ source_id: 'xingcezhenti' }], sourceCount: 1,
}

test('CLOSURE-01 人工校验：忙态双击只发一次，失败保留输入，成功可重新打开带新值', async () => {
  const gateA = deferred()
  let calls = []
  let mode = 'defer'
  const api = async (p, opts) => {
    if (p !== '/pool/review') throw new Error('意外请求 ' + p)
    calls.push(JSON.parse(opts.body))
    if (mode === 'defer') return gateA.promise
    if (mode === 'error') return { error: '写入失败：磁盘满' }
    return { ok: true, canonicalId: 'q:closure', verifiedAnswer: 'B', at: new Date().toISOString() }
  }
  let view, d = { ...QUESTION }
  try {
    await act(async () => { view = TestRenderer.create(React.createElement(pd.PoolDetail, { d, api, onClose() {} })) })
    const open = () => view.root.findAll(n => n.type === 'button' && n.props['data-kg-review-open'] === '1')[0]
    await click(open())
    const input = () => view.root.findAllByType('input').find(x => x.props['data-kg-review-input'] === '1')
    await act(async () => { input().props.onChange({ target: { value: 'b' } }) })
    const confirm = () => view.root.findAllByType('button').find(b => b.props['data-kg-review-submit'] === '1')
    await act(async () => { confirm().props.onClick(); confirm().props.onClick() })
    expect(calls.length, '忙态双击产生重复 POST').toBe(1)
    mode = 'ok'; gateA.resolve({ ok: true, canonicalId: 'q:closure', verifiedAnswer: 'B', at: new Date().toISOString() })
    await flush(80)
    expect(txt(view.toJSON())).toContain('已校验为 B')
    expect(open()).toBeTruthy()
    // 成功→可重新校验（可修改按钮）；服务端 200 业务错误保留输入与错误锚点。
    await click(open()); mode = 'error'
    await act(async () => { input().props.onChange({ target: { value: 'C' } }) })
    await click(confirm())
    expect(input().props.value, '失败清空用户已填新值').toBe('C')
    expect(view.root.findAll(n => n.props['data-kg-review-err'] === '1').length).toBe(1)
  } finally { try { view?.unmount() } catch {} }
})

test('CLOSURE-02 分层抽题练习：HTTP 200 业务错误/拒绝不伪装「回答错误」也不计分，保留选择可重试', async () => {
  let mode = 'error'
  let calls = 0
  const api = async (p) => {
    if (p !== '/check') throw new Error('意外请求 ' + p)
    calls++
    if (mode === 'error') return { error: '缺少题目对象', code: 'QUESTION_MISSING' }
    if (mode === 'reject') throw new Error('服务中断')
    return { isCorrect: false, correctAnswer: 'B' }
  }
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(pk.PoolSamplePractice, { api, questions: [{ ...QUESTION, correctAnswer: 'B' }] })) })
  const optionsOf = () => view.root.findAll(n => n.props && typeof n.props.onClick === 'function' && (deepTxt(n).includes('A') && deepTxt(n).includes('甲')))
  const opt = () => optionsOf()[0]
  await click(opt())
  await click(buttons(view).find(b => btnText(b).includes('提交判分')))
  expect(txt(view.toJSON())).not.toContain('回答错误')
  expect(view.root.findAll(n => n.props['data-kg-practice-error'] === '1').length, '错误看不见').toBe(1)
  expect(txt(view.toJSON())).toContain('缺少题目对象')
  expect(txt(view.toJSON())).toContain('已答 0')
  expect(txt(view.toJSON())).toContain('提交判分')
  mode = 'reject'
  await click(buttons(view).find(b => btnText(b).includes('重试判分')))
  expect(txt(view.toJSON())).toContain('服务中断')
  expect(txt(view.toJSON())).toContain('已答 0')
  mode = 'ok'
  await click(buttons(view).find(b => btnText(b).includes('重试判分')))
  expect(txt(view.toJSON())).toContain('回答错误')
  expect(txt(view.toJSON())).toContain('已答 1')
  await act(async () => { view.unmount() })
})

test('CLOSURE-03 分层抽题练习：判分在途重练或跳题迟到回包不能写当前题/旧统计', async () => {
  const d = deferred()
  const api = async () => d.promise
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(pk.PoolSamplePractice, { api, questions: [
    { ...QUESTION, stem: '第一题', correctAnswer: 'B' }, { ...QUESTION, canonicalId: 'q:second', stem: '第二题', correctAnswer: 'B' },
  ] })) })
  const firstOption = () => view.root.findAll(n => n.props && typeof n.props.onClick === 'function' && (deepTxt(n).includes('A') && deepTxt(n).includes('甲')))[0]
  await click(firstOption())
  const submit = buttons(view).find(b => btnText(b).includes('提交判分'))
  await act(async () => { submit.props.onClick() })
  await click(buttons(view).find(b => btnText(b).includes('重练本轮')))
  // 重练已撤掉请求归属；稍后的响应即便被拿到也绝不能再显示上轮结果/加深统计。
  d.resolve({ isCorrect: true, correctAnswer: 'A' })
  await flush()
  expect(txt(view.toJSON())).not.toContain('回答正确')
  expect(txt(view.toJSON())).toContain('已答 0')
  // 迟到 success 包绝不能写回当前题/结果。
  const afterLate = txt(view.toJSON())
  expect(afterLate).not.toContain('回答正确')
  expect(trHas(view, '你为什么迟到的结果没出现')).toBe(false)
  expect(trHas(view, '已答 1')).toBe(false)
  // 重练 cleanly 保留了可作答起点（重选后能提交），不残留 busy。
  const retryBtn = buttons(view).find(b => btnText(b).includes('提交判分'))
  if (retryBtn) expect(retryBtn.props.disabled, '迟到回包把 busy 写回 true').toBe(false)
  else {
    await click(firstOption())
    const again = buttons(view).find(b => btnText(b).includes('提交判分'))
    expect(again, '重练后无法重新提交判分').toBeTruthy()
    expect(again.props.disabled).toBe(false)
  }
  await act(async () => { view.unmount() })
})

function trHas(view, needle) { return txt(view.toJSON()).includes(needle) }

test('CLOSURE-04 练此知识点深链：直接显示题目而非模块选择器；无命中时给空态去路', async () => {
  const list = deferred(), empty = deferred()
  const mkApi = gate => async () => gate.promise
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(sv.NativePracticeView, { api: mkApi(list), initialKadian: '比重的计算', onGoWrongbook() {}, onGo() {} })) })
  list.resolve({ questions: [{ ...QUESTION, module: '', correctAnswer: 'A' }] })
  await flush()
  expect(txt(view.toJSON()), '深链命中题却显示模块选择器').toContain('人工校验投影测试题')
  expect(txt(view.toJSON())).not.toContain('选择练习模块')
  await act(async () => { view.unmount() })
  await act(async () => { view = TestRenderer.create(React.createElement(sv.NativePracticeView, { api: mkApi(empty), initialKadian: '不存在考点', onGoWrongbook() {}, onGo() {} })) })
  empty.resolve({ questions: [], hint: '没有匹配考点的题' })
  await flush()
  expect(txt(view.toJSON())).toContain('没有匹配考点的题')
  expect(buttons(view).some(b => btnText(b).includes('换模块'))).toBe(true)
  await act(async () => { view.unmount() })
})
