/** 真实 NativePoolView（构建后 client 模块）异步检索/抽题响应状态与迟到隔离。无真实网络/DB。 */
import { describe, test, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'
import { NativePoolView } from '../../dist/client/views/pool-view.js'
import { classifyPoolRead } from '../../dist/shared/poolResponse.js'

beforeEach(() => { globalThis.React = React; globalThis.h = React.createElement })
afterEach(() => { delete globalThis.React; delete globalThis.h; vi.restoreAllMocks() })
afterAll(() => { vi.restoreAllMocks() })
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }) }
const mount = async (Comp, props) => { let tr; await act(async () => { tr = TestRenderer.create(React.createElement(Comp, props)) }); return tr }
const status = { ready: true, built: true, schemaVersion: 10, health: { modules: [] }, stats: { questions: 12 } }
const btn = (tr, label) => tr.root.findAllByType('button').find(b => typeof b.props.children === 'string' && b.props.children.includes(label))
const input = tr => tr.root.findAllByType('input').find(x => typeof x.props.onChange === 'function')
const json = tr => JSON.stringify(tr.toJSON())
// ReactTestInstance 本身不是可序列化 JSON；取真实渲染子文本/子元素 props。
const nodeText = n => [...n.findAllByType('div')].flatMap(d => d.children.filter(c => typeof c === 'string')).join('')

describe('pool response classifier', () => {
  test('structured errors/degraded retained, normal empty distinct from failed, retryable tri-state not invented', () => {
    expect(classifyPoolRead({ error: '忙碌', retryable: true, hint: '请稍后' })).toEqual({ ok: false, retryable: true, message: '请稍后', data: { error: '忙碌', retryable: true, hint: '请稍后' } })
    expect(classifyPoolRead({ error: '无匹配', retryable: false }).message).toBe('无匹配')
    expect(classifyPoolRead({ error: '旧端点' }).retryable).toBeNull()
    expect(classifyPoolRead({ results: [], degraded: 'busy', hint: '重建中' })).toMatchObject({ ok: false, retryable: true, message: '重建中' })
    expect(classifyPoolRead({ results: [] }, '暂无可用单选题')).toEqual({ ok: true, retryable: null, message: '暂无可用单选题', data: { results: [] } })
    expect(classifyPoolRead({ questions: [], hint: '换一个模块试试', retryable: false }, '兜底文案')).toEqual({ ok: true, retryable: false, message: '换一个模块试试', data: { questions: [], hint: '换一个模块试试', retryable: false } })
    expect(classifyPoolRead({ results: [{ canonicalId: 'q' }] }).ok).toBe(true)
  })
})

describe('NativePoolView API error and response ownership', () => {
  test('HTTP 200 structured search/sampling errors are visible not silently shown as empty; retryable wording and normal partial results remain', async () => {
    const api = vi.fn(async (p) => {
      if (p === '/pool/status') return status
      if (p.startsWith('/pool/search')) {
        if (p.includes('busy')) return { results: [{ canonicalId: 'q:busy', stem: '部分检索结果仍展示', analysis: '', sources: [] }], count: 1, query: 'busy', engine: 'fts5-trigram', degraded: 'busy', hint: '题库重建中稍后重试' }
        return { results: [], count: 0, error: '检索只读快照暂不可用：线程未返回', retryable: true }
      }
      if (p.startsWith('/pool/questions')) return { questions: [], count: 0, code: 'QUESTION_MISSING', hint: '换一个模块试试', retryable: false }
      return {}
    })
    const tr = await mount(NativePoolView, { api })
    await flush()
    expect(json(tr)).toContain('统一库状态')
    await act(async () => { input(tr).props.onChange({ target: { value: 'abc' } }) })
    await act(async () => { btn(tr, '检索').props.onClick() })
    await flush()
    expect(json(tr)).toContain('线程未返回'); expect(json(tr)).toContain('可重试')
    await act(async () => { btn(tr, '分层抽题').props.onClick() })
    await flush()
    const sampleNotices = tr.root.findAll(n => n.props && n.props['data-kg-pool-sample-notice'] === '1')
    expect(sampleNotices.length).toBe(1)
    expect(nodeText(sampleNotices[0])).toContain('换一个模块试试'); expect(nodeText(sampleNotices[0])).toContain('不可重试')
    // degraded busy returns partial results, but notice still tells rebuild in progress, CTA usable after busy false.
    await act(async () => { input(tr).props.onChange({ target: { value: 'busy' } }) })
    await act(async () => { btn(tr, '检索').props.onClick() })
    await flush()
    expect(json(tr)).toContain('题库重建中稍后重试'); expect(json(tr)).toContain('部分检索结果仍展示')
    expect(btn(tr, '检索').props.disabled).toBeFalsy()
    expect(btn(tr, '分层抽题').props.disabled).toBeFalsy()
    await act(async () => { tr.unmount() })
  })

  test('stale search/sample response cannot overwrite newer query; abort controllers released and empty query resets busy', async () => {
    const pending = new Map()
    const signals = []
    const api = vi.fn((p, opt) => {
      if (p === '/pool/status') return Promise.resolve(status)
      if (p.startsWith('/pool/search')) {
        if (opt && opt.signal) signals.push(opt.signal)
        return new Promise(resolve => pending.set('search:' + decodeURIComponent(p), resolve))
      }
      if (p.startsWith('/pool/questions')) return Promise.resolve({ questions: [], count: 0, hint: '当前筛选无题', retryable: false })
      return Promise.resolve({})
    })
    const tr = await mount(NativePoolView, { api })
    await flush()
    await act(async () => { input(tr).props.onChange({ target: { value: 'first' } }) })
    await act(async () => { btn(tr, '检索').props.onClick() })
    const first = tr.root.findAllByType('button').find(b => String(b.props.children).includes('检索中'))
    await act(async () => { input(tr).props.onChange({ target: { value: 'second' } }) })
    // even while old request in-flight, another search must be possible via clickable button? It is disabled while searching.
    // Trigger empty query should abort old search and reset searching without needing a second network race.
    await act(async () => { input(tr).props.onChange({ target: { value: '' } }) })
    await act(async () => { btn(tr, '检索').props.onClick() })
    expect(signals[0]?.aborted).toBe(true)
    expect(btn(tr, '检索').props.disabled).toBeFalsy()
    expect(json(tr)).not.toContain('线程未返回')
    // late answer to cleared first query can't resurrect rows or error
    await act(async () => { pending.get('search:q=first&limit=20')?.({ results: [{ canonicalId: 'q:stale' }], query: 'first', engine: 'fts5-trib' }); await Promise.resolve() })
    expect(json(tr)).not.toContain('q:stale')
    // a new valid request in flight: unmount aborts it, late resolve ignored, no setState errors.
    await act(async () => { input(tr).props.onChange({ target: { value: 'live' } }) })
    await act(async () => { btn(tr, '检索').props.onClick() })
    expect(signals.length).toBe(2)
    await act(async () => { tr.unmount() })
    expect(signals[1]?.aborted).toBe(true)
    await act(async () => { pending.get('search:q=live&limit=20')?.({ results: [{ canonicalId: 'q:after-unmount' }], query: 'live', engine: 'fts5-trigram' }); await Promise.resolve() })
    expect(signals[0]?.aborted).toBe(true)
  })

  test('initialCategory boot failures show actionable message and clear busy; initialQuery success shows engine and round robin info', async () => {
    const api = vi.fn(async p => {
      if (p === '/pool/status') return status
      // 初始分类深链的业务空集（hint 不带 error 字段），应直接显示服务端说明，不等用户再点。
      if (p.startsWith('/pool/questions')) return { questions: [], count: 0, hint: '当前分类为空，请在其他分类抽题', retryable: false }
      if (p.startsWith('/pool/search')) return { query: '图形推理', results: [{ canonicalId: 'q:one', stem: '图形推理题', sources: [] }], count: 1, engine: 'like-fallback', ftsDegraded: true, rotation: 'source-round-robin' }
      return {}
    })
    const tr = await mount(NativePoolView, { api, initialCategory: '逻辑判断' })
    await flush()
    const bootNotice = tr.root.findAll(n => n.props && n.props['data-kg-pool-sample-notice'] === '1')
    expect(bootNotice.length).toBe(1)
    expect(nodeText(bootNotice[0])).toContain('当前分类为空')
    expect(btn(tr, '分层抽题').props.disabled).toBeFalsy()
    await act(async () => { tr.unmount() })
    const tr2 = await mount(NativePoolView, { api, initialQuery: '图形推理' })
    await flush()
    expect(json(tr2)).toContain('like-fallback'); expect(json(tr2)).toContain('FTS 降级已由 LIKE 兜底'); expect(json(tr2)).toContain('跨源轮转')
    await act(async () => { tr2.unmount() })
  })
})
