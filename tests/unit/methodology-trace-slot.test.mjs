/**
 * tests/unit/methodology-trace-slot.test.mjs — 方法论 trace 语料白盒投影回归
 *
 * 回归缺陷（v1.53 拆分引入）：methodologyTrace.ts 曾读取永不存在的 idx.raw，
 * 首次调用（idxSlot=null）直接抛 TypeError；索引非空时 indexed 恒 false、
 * source/buildMs/builtAt/degraded 恒失真。
 * 这里直接驱动同源 apiTrace，验证「未建索引走降级、已建索引如实投影」两种态。
 */
import { describe, it, expect } from 'vitest'
import { apiTrace } from '../../dist/server/methodologyTrace.js'
import { HS13_ENDPOINTS } from '../../dist/server/methodologyEndpoints.js'

function makeCounter() {
  const endpoints = {}
  for (const p of HS13_ENDPOINTS) endpoints[p] = { hits: 0, lat: [], lastAt: 0 }
  return { endpoints, searches: { total: 0, hit: 0, miss: 0, empty: 0 }, docs: {}, recent: [] }
}

function makeCtx(indexState) {
  return {
    corpusDir: 'C:/nonexistent-corpus',
    dataDir: 'C:/nonexistent-data',
    indexState: () => indexState,
  }
}

describe('methodology trace 语料白盒投影（回归 idx.raw 误读）', () => {
  it('索引槽为 null（尚未构建）时不抛错，且 indexed=false/degraded=null/source=none', () => {
    const out = apiTrace(makeCtx(null), makeCounter(), 'default')
    expect(out.corpus.indexed).toBe(false)
    expect(out.corpus.degraded).toBeNull()
    expect(out.corpus.builtAt).toBe(0)
    expect(out.corpus.source).toBe('none')
    expect(out.corpus.buildMs).toBe(0)
    expect(out.corpus.error).toBe('')
    expect(out.corpus.root).toBe('C:/nonexistent-corpus')
  })

  it('索引槽存在但 idx 未构建（库未就绪/语料全空）：indexed=false 且 degraded=true/error 透出', () => {
    const slot = { idx: null, at: 1, degraded: true, error: '统一库未就绪（node:sqlite 不可用）' }
    const out = apiTrace(makeCtx(slot), makeCounter(), 'default')
    expect(out.corpus.indexed).toBe(false)
    expect(out.corpus.degraded).toBe(true)
    expect(out.corpus.source).toBe('none')
    expect(out.corpus.builtAt).toBe(0)
    expect(out.corpus.error).toContain('统一库未就绪')
  })

  it('索引槽已构建时如实透出 indexed/source/buildMs/builtAt/degraded/error', () => {
    const slot = {
      idx: { builtAt: 1700000000123, source: 'db', buildMs: 27.5 },
      at: 1700000000000,
      degraded: false,
      error: '',
    }
    const out = apiTrace(makeCtx(slot), makeCounter(), 'default')
    expect(out.corpus.indexed).toBe(true)
    expect(out.corpus.degraded).toBe(false)
    expect(out.corpus.builtAt).toBe(1700000000123)
    expect(out.corpus.source).toBe('db')
    expect(out.corpus.buildMs).toBe(27.5)
  })

  it('索引槽降级态如实透出 degraded=true 与 error 文案', () => {
    const slot = {
      idx: { builtAt: 5, source: 'db', buildMs: 3 },
      at: 1,
      degraded: true,
      error: '库内语料缺失 2 篇',
    }
    const out = apiTrace(makeCtx(slot), makeCounter(), 'default')
    expect(out.corpus.indexed).toBe(true)
    expect(out.corpus.degraded).toBe(true)
    expect(out.corpus.error).toContain('缺失')
  })
})
