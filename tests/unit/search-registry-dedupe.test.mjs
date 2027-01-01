/**
 * BL-API-28：统一检索 provider 去重与缺省语义。
 * 重复 provider 不得重复执行/重复合计；空数组 = 全部已注册源；顺序保持；单源也返回统一信封。
 */
import { describe, it, expect } from 'vitest'
import { createSearchRegistry, kgClampSearchLimit } from '../../dist/server/searchRegistry.js'

const DECL = [
  { path: '/api/pool/search', label: '统一池跨源检索' },
  { path: '/api/huasheng13/search', label: '方法论全文检索' },
  { path: '/api/search', label: '知识检索' },
]

function makeRegistry(calls) {
  const r = createSearchRegistry(DECL, {})
  r.register({ id: 'pool', endpoint: '/api/pool/search', search: async (q) => { calls.push('pool'); return { query: q, results: [{ id: 'p1', title: '池题' }], total: 5 } } })
  r.register({ id: 'huasheng13', endpoint: '/api/huasheng13/search', search: async (q) => { calls.push('hs13'); return { query: q, results: [{ id: 'h1', title: '方法' }], total: 3 } } })
  r.register({ id: 'docs', endpoint: '/api/search', search: async (q) => { calls.push('docs'); return { query: q, results: [], total: 0 } } })
  return r
}

describe('统一检索 limit 归一化（BL-API-28）', () => {
  it('默认 20、夹紧 [1,50]：0/负数/NaN/超大/小数不越界', () => {
    expect(kgClampSearchLimit(undefined)).toBe(20)
    expect(kgClampSearchLimit('')).toBe(20)
    expect(kgClampSearchLimit('abc')).toBe(20)
    expect(kgClampSearchLimit('0')).toBe(1)
    expect(kgClampSearchLimit('-5')).toBe(1)
    expect(kgClampSearchLimit('9999')).toBe(50)
    expect(kgClampSearchLimit('3')).toBe(3)
    expect(kgClampSearchLimit(3.9)).toBe(3)
  })
  it('provider 收到 clamp 后的 limit，0/NaN/超大值不透传', async () => {
    const seen = []
    const r = createSearchRegistry(DECL, {})
    r.register({ id: 'pool', endpoint: '/api/pool/search', search: async (q, o) => { seen.push(o.limit); return { query: q, results: [], total: 0 } } })
    await r.search('pool', 'x', { limit: 0 })
    await r.search('pool', 'x', { limit: 9999 })
    await r.search('pool', 'x', { limit: NaN })
    expect(seen).toEqual([20, 50, 20])
  })
})

describe('统一检索 provider 去重与缺省（BL-API-28）', () => {
  it('重复 id 只执行一次且合计不翻倍，顺序保持', async () => {
    const calls = []
    const r = makeRegistry(calls)
    const out = await r.searchMany(['pool', 'pool', 'huasheng13', 'pool'], '图推')
    expect(calls.filter(x => x === 'pool')).toHaveLength(1)
    expect(calls.filter(x => x === 'hs13')).toHaveLength(1)
    expect(out.providers).toEqual(['pool', 'huasheng13'])
    expect(out.groups.map(g => g.provider)).toEqual(['pool', 'huasheng13'])
    expect(out.total).toBe(8) // 5 + 3，不是 5*3 + 3
    expect(out.unknown).toEqual([])
  })
  it('空数组 = 全部已注册源（不再只查 pool）', async () => {
    const calls = []
    const r = makeRegistry(calls)
    const out = await r.searchMany([], 'x')
    expect(calls.sort()).toEqual(['docs', 'hs13', 'pool'])
    expect(out.providers).toEqual(['docs', 'huasheng13', 'pool'])
    expect(out.groups).toHaveLength(3)
  })
  it('未知 provider 显式进 unknown，不执行也不进入 groups', async () => {
    const calls = []
    const r = makeRegistry(calls)
    const out = await r.searchMany(['pool', 'nope'], 'x')
    expect(calls).toEqual(['pool'])
    expect(out.providers).toEqual(['pool'])
    expect(out.unknown).toEqual(['nope'])
    expect(out.groups.map(g => g.provider)).toEqual(['pool'])
  })
  it('单源 searchMany 仍返回 groups/providers/unknown 统一信封', async () => {
    const calls = []
    const r = makeRegistry(calls)
    const out = await r.searchMany(['huasheng13'], 'x')
    expect(out.groups).toHaveLength(1)
    expect(out.groups[0].provider).toBe('huasheng13')
    expect(out.providers).toEqual(['huasheng13'])
    expect(out.total).toBe(3)
  })
})
