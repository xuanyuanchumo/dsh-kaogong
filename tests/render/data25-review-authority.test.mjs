/**
 * DATA-25 真实 React + 真实 client bundle；仅用状态化内存传输代表服务回读边界。
 * 后端落盘/事务/实际池投影已在数据层测试实证。本文件专注「点确认后页面与提交入口更新
 * 到已读回的权威」与「失败保存输入、不伪造成功」。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, act } from '../_harness/render.mjs'

let mp, tr
let originalFetch
let mode = 'normal'
let posts = []
let reads = []
let pending = 0
let release = null
const wait = async (ms = 25) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const txt = (c) => {
  if (c == null) return ''
  if (typeof c === 'string' || typeof c === 'number') return String(c)
  if (Array.isArray(c)) return c.map(txt).join('')
  return c.props ? txt(c.props.children) : ''
}
const btn = (mark) => tr.root.findAll(n => n.props && n.props[mark] === '1')[0]
const answerNode = () => tr.root.findAll(n => n.props && n.props['data-kg-effective-answer'] !== undefined)
const input = () => tr.root.findAllByType('input').find(x => x.props && x.props['data-kg-review-input'] === '1')

function authorityResponse(id, rev, answer = 'B') {
  return {
    canonicalId: id, stem: 'DATA25 合成真实 UI 题', module: '判断推理', qtype: '单选题', sourceCount: 2,
    options: { A: '甲', B: '乙', C: '丙', D: '丁' },
    answer, officialAnswer: 'C', answerAuthority: 'manual', decidedAt: '2026-12-27T20:00:00.000Z', analysis: '人工确认后的解析仍来自原文',
    dims: { reasoning: '合成推理' }, revision: rev,
    sources: [{ source_id: 'naoku', paper: '合成卷', year: '2024' }], relations: [],
  }
}

test('DATA25-UI 点击校验才更新题面与作答参数；失败保留输入；重建式刷新与切题不显示旧成功', async () => {
  originalFetch = globalThis.fetch
  const baseQuestion = {
    canonicalId: 'q:10204454', module: '判断推理', qtype: '单选题', sourceCount: 2,
    options: { A: '选项甲', B: '选项乙', C: '选项丙', D: '选项丁' }, answer: 'C', answerAuthority: 'official', officialAnswer: 'C',
    stem: '从所给的四个选项中，选择最合适的一个填入问号处', analysis: '合成原解析',
    dims: { reasoning: '原推理' }, sources: [{ source_id: 'naoku', paper: '2024年甘肃卷' }], relations: [],
  }
  let revision = 0
  let override = 'C'
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    if (u.includes('/api/pool/review')) {
      const post = JSON.parse(opts.body)
      posts.push(post)
      if (mode === 'reject') return { json: async () => ({ ok: false, error: '答案不在本题的有效选项中', code: 'BAD_REQUEST', retryable: false }) } // 服务拒绝，输入保留。
      if (mode === 'error-envelope') return { json: async () => ({ ok: true, error: '写入失败：合成故障', code: 'POOL_QUERY_FAILED' }) } // HTTP 200 假成功信封不得标记已确认。
      if (mode === 'lost-read') return { json: async () => ({ ok: true, canonicalId: post.canonicalId, verifiedAnswer: post.verifiedAnswer, answerAuthority: 'manual', at: '2026-12-27T20:00:00.000Z' }) }
      if (mode === 'race') { await new Promise(resolve => { release = resolve; pending = 1 }); return { json: async () => ({ ok: true, canonicalId: post.canonicalId, verifiedAnswer: post.verifiedAnswer, answerAuthority: 'manual', at: '2026-12-27T20:00:00.000Z' }) } }
      revision++; override = post.verifiedAnswer
      return { json: async () => ({ ok: true, canonicalId: post.canonicalId, verifiedAnswer: override, answerAuthority: 'manual', at: '2026-12-27T20:00:00.000Z', revision }) }
    }
    if (u.includes('/api/pool/question')) {
      const id = new URL(u, 'http://fixture.local').searchParams.get('id')
      reads.push(id)
      if (mode === 'lost-read') return { json: async () => baseQuestion }
      if (mode === 'race' && id === 'q:10204455') return { json: async () => ({ ...baseQuestion, canonicalId: id, stem: 'DATA25 另一合成题', answer: 'D', officialAnswer: 'D', answerAuthority: 'official' }) }
      if (override !== 'C' && id === 'q:10204454') return { json: async () => authorityResponse(id, revision, override) }
      return { json: async () => ({ ...baseQuestion, answerAuthority: override !== 'C' ? 'manual' : 'official', answer: override !== 'C' ? override : 'C' }) }
    }
    if (u.includes('/api/pool/search')) return { json: async () => ({ query: '图形推理', results: [
      { canonicalId: 'q:10204454', module: '判断推理', category: '图形推理', stem: baseQuestion.stem, sources: [] },
      { canonicalId: 'q:10204455', module: '判断推理', category: '图形推理', stem: 'DATA25 另一合成题', sources: [] },
    ], count: 2 }) }
    if (u.includes('/api/check')) return { json: async () => { posts.push({ checkQuestion: JSON.parse(opts.body).question }); return { isCorrect: true, correctAnswer: override } } }
    if (u.includes('/api/wrong')) {
      posts.push(JSON.parse(opts.body))
      return { json: async () => ({ ok: true, box: 1 }) }
    }
    return originalFetch(url, opts)
  }
  try {
    mp = await mountPanel(); tr = mp.tr; await wait(70)
    await act(async () => { tr.root.findAllByType('button').find(b => txt(b.props.children).includes('统一题库')).props.onClick() }); await wait(150)
    await act(async () => { tr.root.findAllByType('input').find(x => String(x.props.placeholder || '').includes('关键词')).props.onChange({ target: { value: '图形推理' } }) }); await wait(100)
    await act(async () => { tr.root.findAllByType('button').filter(x => txt(x.props.children).trim() === '检索').pop().props.onClick() }); await wait(220)
    const row = tr.root.findAll(n => n.props && typeof n.props.onClick === 'function' && txt(n.props.children).includes(baseQuestion.stem))[0]
    expect(row).toBeTruthy()
    await act(async () => row.props.onClick()); await wait(130)
    const plain = answerNode()[0]
    expect(plain.props['data-kg-effective-answer']).toBe('official')
    expect(txt(plain.props.children)).toBe('正确答案：C')
    // 只验证表单不是孤立标记：点开、改输入、提交后才进入已校验。
    await act(async () => btn('data-kg-review-open').props.onClick())
    expect(input().props.value).toBe('C')
    expect(posts.length).toBe(0)
    await act(async () => input().props.onChange({ target: { value: 'B' } }))
    // 拒绝 → 保留输入/未变题面/不带官方答案重写；随后重试可成功。
    mode = 'reject'
    await act(async () => btn('data-kg-review-submit').props.onClick()); await wait(35)
    expect(posts[0]).toEqual({ canonicalId: 'q:10204454', verifiedAnswer: 'B', status: 'confirmed' })
    expect(input().props.value).toBe('B')
    expect(answerNode()[0].props['data-kg-effective-answer']).toBe('official')
    expect(JSON.stringify(tr.toJSON())).toContain('答案不在本题的有效选项中')
    mode = 'error-envelope'
    await act(async () => btn('data-kg-review-submit').props.onClick()); await wait(35)
    expect(answerNode()[0].props['data-kg-effective-answer']).toBe('official')
    expect(input().props.value).toBe('B')
    expect(btn('data-kg-review-open')).toBeUndefined()
    mode = 'lost-read'
    await act(async () => btn('data-kg-review-submit').props.onClick()); await wait(45)
    expect(answerNode()[0].props['data-kg-effective-answer']).toBe('official')
    expect(input().props.value).toBe('B')
    expect(JSON.stringify(tr.toJSON())).toContain('答案已保存，但详情刷新失败')
    mode = 'normal'
    const beforeReads = reads.length
    await act(async () => btn('data-kg-review-submit').props.onClick()); await wait(75)
    expect(reads.length).toBe(beforeReads + 1)
    expect(reads.at(-1)).toBe('q:10204454')
    expect(answerNode()[0].props['data-kg-effective-answer']).toBe('manual')
    expect(txt(answerNode()[0].props.children)).toContain('正确答案：B（人工确认）')
    expect(JSON.stringify(tr.toJSON())).toContain('已校验为 B')
    expect(JSON.stringify(tr.toJSON())).not.toContain('已校验为 C')
    // 加入错题本只传人工有效值；而非组件初始的旧 C。
    const addBtn = tr.root.findAllByType('button').find(b => txt(b.props.children).includes('加入错题本'))
    await act(async () => addBtn.props.onClick()); await wait(35)
    const added = [...posts].reverse().find(x => x.question)
    expect(added && added.question.correctAnswer).toBe('B')
    // 已校验后允许再次校验，不困在一次性绿色徽章。
    await act(async () => btn('data-kg-review-open').props.onClick())
    expect(input().props.value).toBe('B')
    await act(async () => input().props.onChange({ target: { value: 'D' } }))
    mode = 'race'
    const staleAction = btn('data-kg-review-submit').props.onClick()
    await wait(20)
    expect(release).toBeTruthy()
    // 切至另一题（读回官方 D），让上一题迟到的 POST 与新题渲染竞争。
    const other = tr.root.findAll(n => n.props && typeof n.props.onClick === 'function' && txt(n.props.children).includes('DATA25 另一合成题')).find(n => n.type !== 'div')
    expect(other).toBeTruthy()
    await act(async () => other.props.onClick()); await wait(40)
    expect(txt(answerNode()[0].props.children)).toBe('正确答案：D')
    expect(btn('data-kg-review-open').props.children).toBe('校验答案')
    expect(input()).toBeUndefined()
    mode = 'normal'; release(); await act(async () => await staleAction); await wait(30)
    // 迟到的成功不再污染新题，且新题输入空/仍非旧的「已校验 B」。
    expect(answerNode()[0].props['data-kg-effective-answer']).toBe('official')
    expect(txt(answerNode()[0].props.children)).toBe('正确答案：D')
    expect(txt(btn('data-kg-review-open').props.children)).toBe('校验答案')
    expect(input()).toBeUndefined()
  } finally {
    globalThis.fetch = originalFetch
  }
}, 30000)

afterAll(() => { if (tr) { try { tr.unmount() } catch {} }; globalThis.fetch = originalFetch })
