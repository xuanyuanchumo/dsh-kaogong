/**
 * tests/unit/search-unified.test.mjs —— BL-API-25 统一检索信封投影层守卫
 *
 * ── 为什么这个纯模块值得一组单测 ──
 *   `/api/search/unified` + `/api/search/providers` 曾有 6 个 cycle 是 `client:unused`：
 *   服务端实现完整、甚至记了检索流水（生产实测 pool 367 次调用），客户端 grep 零命中。
 *   本次接线时最容易复发的缺陷不是「没渲染」，而是**渲染出错误的数字/错误的语义**：
 *     · 把「各源 total」写成「投影行数」→ 显示 2 条却说命中 5 条（教训㊼ 同族）；
 *     · 把跨源分数重新排序 → 用假的总分糊住用户（研究 26 §2.3 明确禁）；
 *     · 未知 provider 静默 → 「没有结果」与「源不存在」长得一样（诚实降级违背）；
 *     · 摘要截断切在代理对中间 → 渲染成乱码方块。
 *   这四个都是**纯函数可判定**的，故全部在此固化，不依赖渲染。
 */
import { describe, it, expect } from 'vitest'
import {
  unifiedRows, unifiedGroupStats, unifiedUnknownNote, unifiedProviderChoices, unifiedSnippet,
} from '../../dist/client/search-unified.js'

/** 与生产探针实测同形的信封（`/api/search/unified?providers=pool,huasheng13`） */
const env = {
  query: '图形推理',
  results: [
    { id: 'a', provider: 'pool', source: { source: 'gwy-zhenti', paper: '国考/2026/行测', year: '2026' }, title: '题干 A', snippet: '解析 A', meta: { module: '判断推理', kadian: '面数量' } },
    { id: 'b', provider: 'huasheng13', source: 'huasheng13', title: '文档 B', snippet: '方法 B', score: 10.2, meta: { moduleId: 'panduan' } },
    { id: 'c', provider: 'pool', source: { source: 'naoku' }, title: '题干 C', snippet: '解析 C', meta: { module: '判断推理' } },
  ],
  total: 8,
  took: 121,
  groups: [
    { provider: 'pool', label: '统一池跨源检索', total: 5, took: 110, hits: [] },
    { provider: 'huasheng13', label: '方法论 BM25', total: 3, took: 8, hits: [] },
  ],
  providers: ['pool', 'huasheng13'],
  unknown: [],
}

describe('BL-API-25 unifiedRows 投影', () => {
  it('保留 round-robin 原始顺序（不得按 score 重排）', () => {
    const rows = unifiedRows(env)
    // 原始顺序 a(pool) → b(hs13) → c(pool)；b 的 score 10.2 最高，若重排会跑到第一
    expect(rows.map(r => r.key)).toEqual(['pool|a', 'huasheng13|b', 'pool|c'])
  })

  it('source 用 manifest 端点 label（不是裸 provider id）', () => {
    const rows = unifiedRows(env)
    expect(rows[0].source, '未使用 groups[].label').toBe('统一池跨源检索')
    expect(rows[1].source).toBe('方法论 BM25')
  })

  it('score 缺省时不臆造 0（0 是合法分数，不能冒充「无分」）', () => {
    const rows = unifiedRows(env)
    expect(rows[0].score, '无分源被臆造成数值').toBeUndefined()
    expect(rows[1].score).toBe(10.2)
  })

  it('可解释标注：模块/考点/出处各自成句，无值不产空壳', () => {
    const rows = unifiedRows(env)
    expect(rows[0].note, '模块/考点未透出').toContain('模块 判断推理')
    expect(rows[0].note).toContain('考点 面数量')
    expect(rows[0].note).toContain('出处 国考/2026/行测')
    // c 只有 module，没有 kadian/paper → 不得出现「考点 」「出处 」空壳
    expect(rows[2].note, '产出了空标注壳').toBe('模块 判断推理')
  })

  it('字段缺失降级：非对象/空值不抛错，且不产出 "undefined" 字样', () => {
    expect(() => unifiedRows(null)).not.toThrow()
    expect(unifiedRows(null)).toEqual([])
    expect(unifiedRows({})).toEqual([])
    /**
     * 区分两种「空」——这是本项目反复出现的语义边界：
     *   · `null` → **不是条目**，跳过（服务端不该发，发了也不该渲染空卡）；
     *   · `{}`   → **是条目但字段全缺**，必须渲染成降级行（用户能看见「有这条但没内容」，
     *              而不是整条消失——消失了就无法判断是「没命中」还是「数据坏了」）。
     */
    const rows = unifiedRows({ results: [null, {}, { id: 'x', provider: 'p' }] })
    expect(rows.length, 'null 应跳过、{} 应降级渲染').toBe(2)
    expect(rows[0].title, '缺标题未降级').toBe('（无标题）')
    expect(rows[0].snippet, '缺摘要未降级').toBe('（该来源未提供摘要）')
    expect(rows[0].provider, '缺 provider 未给显式占位').toBe('unknown')
    expect(JSON.stringify(rows), '渲染出 undefined/NaN 字样').not.toMatch(/undefined|NaN/)
  })

  it('同一 provider 内重复 id 去重（跨 provider 同 id 保留——不同来源的证据）', () => {
    const rows = unifiedRows({
      results: [
        { id: 'dup', provider: 'pool', title: '1' },
        { id: 'dup', provider: 'pool', title: '2' },
        { id: 'dup', provider: 'huasheng13', title: '3' },
      ],
    })
    expect(rows.length, 'provider 内未去重 / 跨 provider 被误合并').toBe(2)
    expect(rows.map(r => r.provider)).toEqual(['pool', 'huasheng13'])
  })
})

describe('BL-API-25 unifiedGroupStats 计数口径', () => {
  it('total 必须取服务端 groups[].total，不得用投影行数冒充', () => {
    const rows = unifiedRows(env)     // pool 投影出 2 行
    const stats = unifiedGroupStats(env, rows)
    const pool = stats.find(s => s.provider === 'pool')
    expect(pool.total, 'total 被投影行数顶替（显示 2 条却说命中 2 条）').toBe(5)
    expect(pool.shown, 'shown 应为投影后实际显示数').toBe(2)
    expect(pool.total, 'total 必须 ≥ shown').toBeGreaterThanOrEqual(pool.shown)
  })

  it('took 透传（各源耗时不同，是可用性解释而非装饰）', () => {
    const stats = unifiedGroupStats(env, unifiedRows(env))
    expect(stats.find(s => s.provider === 'huasheng13').took).toBe(8)
  })

  it('信封无 groups（单 provider 退化路径）时按行聚合且不抛错', () => {
    const rows = unifiedRows({ results: [{ id: 'x', provider: 'pool' }, { id: 'y', provider: 'pool' }] })
    const stats = unifiedGroupStats({ results: [] }, rows)
    expect(stats.length).toBe(1)
    expect(stats[0]).toMatchObject({ provider: 'pool', total: 2, shown: 2 })
  })
})

describe('BL-API-25 unifiedUnknownNote 诚实降级', () => {
  it('unknown 非空必须提示（「源不存在」≠「该源没结果」）', () => {
    const note = unifiedUnknownNote({ unknown: ['__nope__'] })
    expect(note, '未知源未提示').toContain('__nope__')
    expect(note).toContain('不存在')
  })

  it('unknown 为空/缺失时返回空串（不产出「以下源不存在：」空壳）', () => {
    expect(unifiedUnknownNote({ unknown: [] })).toBe('')
    expect(unifiedUnknownNote({})).toBe('')
    expect(unifiedUnknownNote(null)).toBe('')
  })
})

describe('BL-API-25 unifiedProviderChoices 源清单三档降级', () => {
  it('有 list[] → 用 list（含 label/domain/requiresPool）', () => {
    const choices = unifiedProviderChoices({ list: [{ id: 'pool', label: '统一池', domain: 'pool', requiresPool: true }] })
    expect(choices).toEqual([{ id: 'pool', label: '统一池', domain: 'pool', requiresPool: true }])
  })

  it('只有 providers[] → id 兼作 label（不臆造中文名）', () => {
    const choices = unifiedProviderChoices({ providers: ['pool', 'docs'] })
    expect(choices).toEqual([{ id: 'pool', label: 'pool' }, { id: 'docs', label: 'docs' }])
  })

  it('端点不可用 → 空数组（调用方回落「全部源」，不阻断检索）', () => {
    expect(unifiedProviderChoices(null)).toEqual([])
    expect(unifiedProviderChoices({})).toEqual([])
    expect(unifiedProviderChoices({ error: '未就绪' })).toEqual([])
  })

  it('requiresPool 缺省视为 true（与 SearchProviderSpec 默认一致）', () => {
    const choices = unifiedProviderChoices({ list: [{ id: 'x' }] })
    expect(choices[0].requiresPool).toBe(true)
    // 显式 false 必须保留（纯派生源不依赖池）
    expect(unifiedProviderChoices({ list: [{ id: 'y', requiresPool: false }] })[0].requiresPool).toBe(false)
  })
})

describe('BL-API-25 unifiedSnippet 截断', () => {
  it('短文本原样（折叠空白但保留内容）', () => {
    expect(unifiedSnippet('  a   b\n c  ')).toBe('a b c')
  })

  it('超长截断加省略号，且长度受控', () => {
    const s = unifiedSnippet('字'.repeat(500), 100)
    expect(s.length).toBe(101)   // 100 + '…'
    expect(s.endsWith('…')).toBe(true)
  })

  it('不切在代理对中间（否则产出孤立代理项 → 渲染成方块）', () => {
    // 构造：前 9 个 ASCII + 1 个 emoji（代理对，占 2 个 UTF-16 单元），max=10 正好切在代理对中间
    const text = 'abcdefghi😀tail'
    const out = unifiedSnippet(text, 10)
    // 截断点回退 1 → 取前 9 个字符（不含半个 emoji）
    expect(out).toBe('abcdefghi…')
    // 反向断言：结果里不得出现孤立代理项
    for (let i = 0; i < out.length; i++) {
      const c = out.charCodeAt(i)
      if (c >= 0xd800 && c <= 0xdbff) {
        const n = out.charCodeAt(i + 1)
        expect(n >= 0xdc00 && n <= 0xdfff, '产出孤立高位代理项').toBe(true)
      }
    }
  })

  it('非字符串输入不抛错、不产出 "[object Object]"', () => {
    expect(() => unifiedSnippet({ a: 1 })).not.toThrow()
    expect(unifiedSnippet({ a: 1 })).toBe('')
    expect(unifiedSnippet(null)).toBe('')
    expect(unifiedSnippet(undefined)).toBe('')
    expect(unifiedSnippet(0)).toBe('0')
  })
})
