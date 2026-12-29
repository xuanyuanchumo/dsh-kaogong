/**
 * AUDIT-05 行为回归：单题详情子控件按题隔离、人工校验结果先决、图谱/版本收起重试与迟到回包拒写；
 * 分层练习换短卷回第一题且旧判分回包失效；父题库连接关闭与待决新题列表、同题刷新保留及关闭取消。
 * 全部使用真实编译的 React 组件 + 可控 API/时钟；不启动服务、不访问真实题库。
 */
import { test, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'

const req = createRequire(import.meta.url)
const React = req('react')
const TestRenderer = req('react-test-renderer')
const { act } = TestRenderer
globalThis.React = React
globalThis.h = React.createElement
globalThis.require = req
const { PoolGraphBtn, PoolReviewBtn, PoolAnalysisVersionsBtn, PoolDetail } = await import('../../dist/client/views/pool-detail.js')
const { PoolSamplePractice } = await import('../../dist/client/views/pool-practice.js')
const { NativePoolView } = await import('../../dist/client/views/pool-view.js')
delete globalThis.require

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const wait = async (ms = 20) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); await flush() }) }
const txt = n => n == null ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(txt).join('') : txt(n.children)
const deepTxt = n => n == null ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(deepTxt).join('') : typeof n === 'object' ? deepTxt(n.children) + deepTxt(n.props && n.props.children) : ''
const buttons = v => v.root.findAllByType('button')
const buttonText = (v, needle) => buttons(v).find(b => txt(b.props.children).includes(needle))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((r, j) => { resolve = r; reject = j })
  return { promise, resolve, reject }
}
const click = async (b) => { expect(b, '缺少可点击控件').toBeTruthy(); await act(async () => { b.props.onClick(); await flush() }) }
const q = (id, extra = {}) => ({
  canonicalId: id, id, stem: '题目-' + id, options: { A: '甲', B: '乙', C: '丙', D: '丁' },
  answer: 'A', correctAnswer: 'A', module: '判断推理', type: '逻辑判断', category: '逻辑判断',
  sourceCount: 2, dims: {}, sources: [], relations: [], ...extra,
})
let view = null
const mount = async (Comp, props) => { await act(async () => { view = TestRenderer.create(React.createElement(Comp, props)); await flush() }) }
const rerender = async (Comp, props) => { await act(async () => { view.update(React.createElement(Comp, props)); await flush() }) }
const unmount = async () => { if (!view) return; const v = view; view = null; await act(async () => { v.unmount() }) }
const typeReview = async (value) => {
  await click(buttonText(view, '校验答案'))
  const input = view.root.findAllByType('input').find(x => x.props['data-kg-review-input'] === '1')
  expect(input, '缺少校验输入').toBeTruthy()
  await act(async () => { input.props.onChange({ target: { value } }) })
  await click(view.root.findAllByType('button').find(b => b.props['data-kg-review-submit'] === '1'))
}

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
beforeEach(() => {
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, val) => store.set(key, String(val)), removeItem: key => store.delete(key), clear: () => store.clear(),
  }
})
afterEach(async () => { await unmount() })

test('AUDIT05-DETAIL-01 校验结果显示先于同题重取；旧详情/失败重取不得抹掉已成功确认', async () => {
  const refresh = deferred(); const saved = deferred()
  const d = { ...q('q:a'), refresh: () => { void refresh.promise.catch(() => {}) } }
  const api = async () => saved.promise
  await mount(PoolDetail, { d, api, onClose() {} })
  await typeReview('c')
  saved.resolve({ ok: true, canonicalId: 'q:a', verifiedAnswer: 'C' })
  await wait(50)
  expect(txt(view.toJSON())).toContain('正确答案：C（人工校验）')
  const stale = { ...d, answer: 'A', correctAnswer: 'A' }
  await rerender(PoolDetail, { d: stale, api, onClose() {} })
  expect(txt(view.toJSON()), '旧详情覆盖人工结果').toContain('正确答案：C（人工校验）')
  expect(view.root.findAll(n => n.props['data-kg-review-done'] === '1').length).toBe(1)
  refresh.reject(new Error('刷新暂时失败'))
  await wait(40)
  expect(txt(view.toJSON())).toContain('正确答案：C（人工校验）')
})

test('AUDIT05-DETAIL-02 同实例切题不继承旧校验/展开；图谱失败重开真正重试，收起后复用成功数据', async () => {
  let fail = true; let graphCalls = 0
  const api = async (p) => {
    if (p.startsWith('/pool/graph')) {
      graphCalls++
      if (fail) return { error: '图谱暂时不可用' }
      return { nodes: [{ id: 'q:g1', kind: 'question' }], edges: [] }
    }
    if (p.startsWith('/pool/analysis-versions')) return { id: 'q:g1', versions: [{ sourceId: 'x', analysis: '原始', answer: 'B' }, { sourceId: 'y', analysis: '对照', answer: 'C' }], count: 2 }
    if (p === '/pool/review') return { ok: true, canonicalId: 'q:g1', verifiedAnswer: 'b' }
    throw new Error('unexpected ' + p)
  }
  await mount(PoolDetail, { d: q('q:g1'), api, onClose() {} })
  await click(buttonText(view, '关系子图'))
  expect(txt(view.toJSON())).toContain('图谱暂时不可用')
  await click(buttonText(view, '收起')); fail = false
  await click(buttonText(view, '关系子图')); await wait(25)
  expect(graphCalls).toBe(2); expect(txt(view.toJSON())).toContain('1 节点 · 0 边')
  await click(buttonText(view, '收起')); await click(buttonText(view, '关系子图'))
  expect(graphCalls, '成功视图收起再开重复请求').toBe(2)
  await typeReview('B'); await wait(30)
  expect(txt(view.toJSON())).toContain('正确答案：B（人工校验）')
  await rerender(PoolDetail, { d: q('q:g2', { answer: 'A', correctAnswer: 'A' }), api, onClose() {} })
  await wait(20)
  expect(txt(view.toJSON()), '旧题已校验标签带入新题').not.toContain('人工校验')
  expect(txt(view.toJSON())).toContain('题目-q:g2'); expect(txt(view.toJSON())).toContain('正确答案：A')
  // 按钮保留 aria-expanded=false 的折叠态；不能出现展开面板，也不能显示旧题数据。
  expect(view.root.findAll(n => n.props['data-kg-poolgraph-open'] === '1' && n.type === 'button').length, '旧图谱展开状态带入新题').toBe(1)
  expect(view.root.findAll(n => n.props['data-kg-poolgraph'] === '1').length).toBe(0)
  expect(view.root.findAll(n => n.props['data-kg-analysis-versions-open'] === '1' && n.type === 'button').every(n => n.props['aria-expanded'] === false)).toBe(true)
  expect(view.root.findAll(n => n.props['data-kg-analysis-versions'] === '1').length).toBe(0)
  expect(view.root.findAll(n => n.props['data-kg-review-done'] === '1').length).toBe(0)
})

test('AUDIT05-DETAIL-03 子控件取消旧代后重开不卡在 loading，迟到回包/卸载不更新成功或触发回调', async () => {
  const graphs = []; const versionCalls = []; const review = deferred(); const delivered = []
  const api = (p) => {
    if (p.startsWith('/pool/graph')) { const d = deferred(); graphs.push(d); return d.promise }
    if (p.startsWith('/pool/analysis-versions')) { const d = deferred(); versionCalls.push(d); return d.promise }
    if (p === '/pool/review') return review.promise
    return Promise.resolve({})
  }
  await mount(PoolDetail, { d: q('q:g1'), api, onClose() {} })
  await click(buttonText(view, '关系子图'))
  await click(buttonText(view, '收起')); await click(buttonText(view, '关系子图'))
  expect(graphs.length).toBe(2)
  graphs[0].resolve({ nodes: [{ id: 'old', kind: 'question' }], edges: [] }); await wait(15)
  expect(txt(view.toJSON())).toContain('加载中…'); expect(txt(view.toJSON())).not.toContain('1 节点')
  await click(buttonText(view, '收起'))
  // 版本对照：首次请求挂起时关闭并重开，旧代不得污染当前控件。
  await click(buttonText(view, '跨源解析对照'))
  expect(versionCalls.length).toBe(1)
  await click(buttonText(view, '收起'))
  await click(buttonText(view, '跨源解析对照'))
  expect(versionCalls.length).toBe(2)
  versionCalls[0].resolve({ versions: [{ sourceId: 'old', analysis: '旧解析数据', answer: 'D' }], count: 1 }); await wait(15)
  expect(txt(view.toJSON())).toContain('加载中…'); expect(txt(view.toJSON())).not.toContain('旧解析数据')
  // 单个 review 按钮在后代挂载：卸载后迟到 ok 不能调用 onReviewed。
  await unmount()
  await mount(PoolReviewBtn, { d: { ...q('q:r1'), onReviewed: (o) => delivered.push(o) }, api })
  await click(buttonText(view, '校验答案'))
  await act(async () => { view.root.findAllByType('input')[0].props.onChange({ target: { value: 'C' } }) })
  await act(async () => { buttonText(view, '确认').props.onClick(); await flush() })
  await unmount()
  review.resolve({ ok: true, canonicalId: 'q:r1', verifiedAnswer: 'C' }); await wait(15)
  expect(delivered).toEqual([])
  // 再挂载：成功回包已绑定到具体 cid；新题 start 不预填旧题答案。
  const saved = deferred()
  let calls = 0
  const api2 = async () => { calls++; return calls === 1 ? saved.promise : { ok: false, error: '未保存' } }
  const onReviewed = out => delivered.push(out)
  await mount(PoolReviewBtn, { d: { ...q('q:r1'), onReviewed }, api: api2 })
  await typeReview('D'); saved.resolve({ ok: true, canonicalId: 'q:r1', verifiedAnswer: 'D' }); await wait(20)
  expect(delivered.length).toBe(1); expect(delivered[0].verifiedAnswer).toBe('D')
  await rerender(PoolReviewBtn, { d: { ...q('q:r2'), onReviewed }, api: api2 })
  await click(buttonText(view, '校验答案'))
  expect(view.root.findAllByType('input')[0].props.value).toBe('A')
  // 再切题并提交新请求：旧题的在途回调已失效，不得把新题卡在 busy 或拒绝新提交。
  const pending = deferred(); let attempts = 0
  const api3 = async () => { attempts++; return attempts === 1 ? pending.promise : { ok: true, canonicalId: 'q:r4', verifiedAnswer: 'D' } }
  await rerender(PoolReviewBtn, { d: { ...q('q:r3'), onReviewed }, api: api3 })
  await typeReview('B')
  await rerender(PoolReviewBtn, { d: { ...q('q:r4'), onReviewed }, api: api3 })
  await typeReview('D'); await wait(20)
  expect(attempts).toBe(2); expect(txt(view.toJSON())).toContain('已校验为 D')
  expect(txt(view.toJSON()), '旧题结果混入新题的成功提示').not.toContain('已校验为 B')
  pending.resolve({ ok: true, canonicalId: 'q:r3', verifiedAnswer: 'B' }); await wait(20)
  expect(txt(view.toJSON())).toContain('已校验为 D'); expect(txt(view.toJSON())).not.toContain('已校验为 B')
})

test('AUDIT05-PRACTICE-01 新题集已到第3题时换成1题卷回第一题并清空，旧轮在途判分不污染新卷', async () => {
  const gate = deferred(); let calls = 0
  const api = async () => { calls++; return calls === 1 ? gate.promise : { isCorrect: true, correctAnswer: 'A' } }
  await mount(PoolSamplePractice, { api, questions: [q('q:1'), q('q:2'), q('q:3')] })
  for (let i = 0; i < 2; i++) {
    const next = buttons(view).find(b => txt(b.props.children).includes('下一题'))
    await click(next)
  }
  expect(txt(view.toJSON())).toContain('第 3/3 题')
  const opt = view.root.findAll(n => n.props && typeof n.props.onClick === 'function' && deepTxt(n).includes('甲'))[0]
  await click(opt)
  await act(async () => { buttonText(view, '提交判分').props.onClick(); await flush() })
  expect(calls).toBe(1)
  await rerender(PoolSamplePractice, { api, questions: [q('q:new', { stem: '短卷新题' })] })
  expect(txt(view.toJSON())).toContain('第 1/1 题')
  expect(txt(view.toJSON())).toContain('短卷新题'); expect(txt(view.toJSON())).not.toContain('第 3/3 题')
  expect(txt(view.toJSON())).toContain('已答 0')
  gate.resolve({ isCorrect: true, correctAnswer: 'A' }); await wait(40)
  expect(txt(view.toJSON())).not.toContain('回答正确'); expect(txt(view.toJSON())).not.toContain('已答 1')
  expect(txt(view.toJSON())).toContain('第 1/1 题')
})

test('AUDIT05-PARENT-01 题库父层：修改刷新前旧题详情迟到不覆盖；关闭/卸载后迟到刷新绝不复活', async () => {
  const a = deferred(), afterClose = deferred()
  const bCalls = []
  const apiActual = async (p) => {
    if (p === '/pool/status') return { ready: true, schemaVersion: 10, stats: {}, health: {}, registry: [] }
    if (p.startsWith('/pool/search')) return { query: 'a', count: 3, tookMs: 1, results: [
      { canonicalId: 'q:a', stem: 'A 唯一标记题干', sources: [], module: '判断推理' },
      { canonicalId: 'q:b', stem: 'B 唯一标记题干', sources: [], module: '判断推理' },
      { canonicalId: 'q:c', stem: 'C 唯一标记题干', sources: [], module: '判断推理' },
    ] }
    if (p.startsWith('/pool/question?')) {
      const id = decodeURIComponent(p.split('id=')[1])
      if (id === 'q:a') return a.promise
      if (id === 'q:b') { const t = deferred(); bCalls.push(t); return t.promise }
      if (id === 'q:c') return afterClose.promise
    }
    if (p === '/pool/review') return { ok: true, canonicalId: 'q:b', verifiedAnswer: 'C' }
    throw new Error('unexpected ' + p)
  }
  await mount(NativePoolView, { api: apiActual })
  const search = view.root.findAllByType('input').find(i => String(i.props.placeholder || '').includes('关键词'))
  await act(async () => { search.props.onChange({ target: { value: 'a' } }) })
  await click(buttonText(view, '检索')); await wait(25)
  const hit = (needle) => view.root.findAll(n => n.props && typeof n.props.onClick === 'function' && txt(n.props.children).includes(needle))[0]
  await click(hit('A 唯一标记题干')); await click(hit('B 唯一标记题干'))
  bCalls[0].resolve(q('q:b', { answer: 'B', correctAnswer: 'B' })); await wait(20)
  expect(txt(view.toJSON())).toContain('题目-q:b')
  a.resolve(q('q:a')); await wait(25)
  expect(txt(view.toJSON()), 'A 的迟到详情覆盖 B').toContain('题目-q:b'); expect(txt(view.toJSON())).toContain('正确答案：B')
  // 人工校验 B→C 后立即显示，父层后台取详情挂起也不回退 B；放行的重取结果可以更新。
  await typeReview('c'); await wait(30)
  expect(txt(view.toJSON())).toContain('正确答案：C（人工校验）')
  expect(bCalls.length).toBeGreaterThanOrEqual(2)
  bCalls.at(-1).resolve(q('q:b', { answer: 'C', correctAnswer: 'C', reviewed: true, stem: '题目-q:b-远端已更新' })); await wait(20)
  expect(txt(view.toJSON())).toContain('远端已更新'); expect(txt(view.toJSON())).toContain('正确答案：C')
  // 选C，然后关闭：C 的详情返回后绝不能展示。
  await click(hit('C 唯一标记题干'))
  await click(buttonText(view, '关闭'))
  afterClose.resolve(q('q:c')); await wait(20)
  expect(txt(view.toJSON()), '关闭后旧响应把详情复活').not.toContain('题目-q:c')
  expect(txt(view.toJSON())).toContain('跨源统一检索')
  await unmount()
  // a/b/c pending 的其它请求没有未决异常；在卸载后 late resolve 同样无副作用。
  bCalls.at(-1)?.resolve?.(q('q:b')); await wait(10)
})
