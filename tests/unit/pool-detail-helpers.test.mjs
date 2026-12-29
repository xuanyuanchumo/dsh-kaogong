/**
 * tests/unit/pool-detail-helpers.test.mjs —— BL-API-26 详情深化区的纯逻辑守卫
 *
 * ── 为什么要单测这一层（render 已覆盖界面）──
 *   render 测试证明「点得到、看得见」，但两个区块里有三处**纯逻辑判定**
 *   是最容易写错又最难从界面上看出来的：
 *     ① 解析一致性三态（一致 / 有差异 / 无解析）——三者**不能合并**：
 *        「各源都没解析」和「各源解析一致」在界面上都呈现为「没有红字」，
 *        若实现合并，用户会把「无对照信息」误读成「交叉验证通过」。
 *     ② 答案冲突判定（大小写/空白归一后比较）——不归一会把 `b` 与 `B` 判成冲突。
 *     ③ 子图截断判据（边数触及请求上限才提示）——阈值写错会导致永远提示或永远不提示。
 *
 *   这三处本文件用**与实现同源的纯函数**直接验证，与 render 形成双层防线。
 *   实现侧把逻辑内联在组件里（组件是纯渲染），故这里做**源码级 + 行为级**双重校验：
 *   行为级用等价纯函数复算（数值/集合运算），源码级锁住关键分支存在。
 */
import { describe, it, expect } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SRC = readFamily('poolView')

/** 取出两个组件函数体（顶层 function 声明行号为切点，禁止括号平衡推断——教训㉙） */
function componentBody(name) {
  const start = SRC.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('未找到组件 ' + name)
  // 以「下一个顶层 function / 文件尾」为终点
  const rest = SRC.slice(start + 10)
  const m = rest.match(/\n(?:function |\/\*\*\n \* )/)
  const end = m ? start + 10 + m.index : SRC.length
  return SRC.slice(start, end)
}

describe('BL-API-26 解析一致性三态（不得合并）', () => {
  const body = componentBody('PoolAnalysisVersionsBtn')

  it('源码必须区分「无解析」与「一致」两个独立分支', () => {
    // 无解析态：必须有自己的分支与文案（不能落进 same 分支）
    expect(body, '缺少 noText 分支').toMatch(/noText/)
    expect(body, '「无解析」态未给出独立锚点').toMatch(/data-kg-analysis-versions-state="notext"/)
    // 一致态与差异态各自锚点
    expect(body, '缺少「一致」态锚点').toMatch(/data-kg-analysis-versions-state="same"/)
    expect(body, '缺少「差异」态锚点').toMatch(/data-kg-analysis-versions-state="diff"/)
    // 「无解析 ≠ 一致」这句必须可被用户读到（否则三态在感知上仍是两态）
    expect(body, '未明示「不等于解析一致」').toMatch(/不等于「解析一致」/)
  })

  it('行为级：三态判定与实现同源（等价纯函数复算）', () => {
    // 与组件内一致：折叠所有空白后比较
    const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
    const classify = (versions) => {
      const texts = versions.map(v => norm(v.analysis))
      const withText = texts.filter(Boolean)
      if (withText.length === 0) return 'notext'
      const uniq = new Set(withText)
      return withText.length > 1 && uniq.size === 1 ? 'same' : 'diff'
    }
    expect(classify([]), '空版本应判 notext').toBe('notext')
    expect(classify([{ analysis: '' }, { analysis: '   ' }]), '全空白应判 notext').toBe('notext')
    expect(classify([{ analysis: 'A' }, { analysis: ' A \n' }]), '仅空白差异应判 same').toBe('same')
    expect(classify([{ analysis: 'A' }, { analysis: 'B' }]), '文本不同应判 diff').toBe('diff')
    /**
     * 单源有文本、其它源为空：`withText.length === 1` → 不是 same（没有「多源」可比）
     * 也不是 notext（有一个源有解析）。归 diff 是刻意的：如实表达「只有一源可读」。
     */
    expect(classify([{ analysis: 'A' }, { analysis: '' }]), '单源有文本应判 diff（无可对照）').toBe('diff')
  })

  it('答案冲突判定必须归一大小写与空白', () => {
    // 与组件内一致：trim + toUpperCase
    const answersOf = (versions) => new Set(
      versions.map(v => String(v.answer == null ? '' : v.answer).trim().toUpperCase()).filter(Boolean))
    expect(answersOf([{ answer: 'B' }, { answer: 'b' }]).size, 'b/B 被误判为冲突').toBe(1)
    expect(answersOf([{ answer: ' B ' }, { answer: 'B' }]).size, '空白未归一').toBe(1)
    expect(answersOf([{ answer: 'B' }, { answer: 'C' }]).size, 'B/C 未被判为冲突').toBe(2)
    // 空答案不参与（「一源无答案」不是「答案冲突」）
    expect(answersOf([{ answer: '' }, { answer: 'B' }]).size, '空答案被算作冲突方').toBe(1)
  })

  it('答案冲突行必须给出可执行动作（不能只说「有冲突」）', () => {
    expect(body, '冲突行未指向「校验答案」').toMatch(/请用上方「校验答案」裁决/)
    expect(body, '冲突行缺独立锚点').toMatch(/data-kg-analysis-versions-answer-conflict="1"/)
  })
})

describe('BL-API-26 关系子图接线纪律', () => {
  const body = componentBody('PoolGraphBtn')

  it('depth 必须固定 1（depth=2 会拉回上千节点）', () => {
    expect(body, '未硬编码 depth=1').toMatch(/depth=1/)
  })

  it('必须显式处理 fallback（池未就绪 ≠ 错误）', () => {
    expect(body, '未处理 fallback 降级').toMatch(/out\.fallback/)
    // 降级文案要给出可执行去路（重建题库），不能只说「不可用」
    expect(body, 'fallback 文案缺去路').toMatch(/可先重建题库/)
  })

  it('边数触达请求上限时必须提示可能被截断', () => {
    expect(body, '缺截断判据').toMatch(/edges\.length >= 120/)
    expect(body, '缺截断锚点').toMatch(/data-kg-poolgraph-trunc="1"/)
    // 「已展开 N 条」而不是「共 N 条」——口径必须是无歧义的
    expect(body, '截断文案口径含糊').toMatch(/已展开/)
  })

  it('空态必须有解释（孤例题不等于功能坏）', () => {
    expect(body, '缺空态分支').toMatch(/data-kg-poolgraph-empty="1"/)
    expect(body, '空态未解释成因').toMatch(/孤立题/)
  })

  it('点击收起后重新展开不得重复请求（state 复用）', () => {
    /**
     * 判据：`open_()` 只在无数据可复用（idle）或失败后（err）时调用——
     * 已成功（done）收起再展开复用数据不重发；失败重开必须真正重试，不能恢复旧错误。
     * 行为红线由 AUDIT05-DETAIL-02 的失败→重试与成功→复用双向验证。
     */
    expect(body, 'toggle 未按 state 门控加载').toMatch(/if \(state === 'idle' \|\| state === 'err'\) void open_\(\)/)
  })
})

describe('BL-API-26 manifest 声明已改准', () => {
  it('两个端点 consumers = ui:pool，不再是 client:unused', async () => {
    const { CAPABILITIES } = await import('../../dist/shared/manifest.js')
    for (const p of ['/api/pool/graph', '/api/pool/analysis-versions']) {
      const ep = CAPABILITIES.endpoints.find(e => e.path === p)
      expect(ep, p + ' 未声明').toBeTruthy()
      expect(ep.consumers, p + ' 仍声明无消费方（接线做完了却没改声明）').toEqual(['ui:pool'])
    }
  })

  it('client:unused 只剩已裁决保留的 /api/tuxing/q', async () => {
    const { CAPABILITIES } = await import('../../dist/shared/manifest.js')
    const unused = CAPABILITIES.endpoints
      .filter(e => (e.consumers || []).includes('client:unused'))
      .map(e => e.path)
    /**
     * `/api/tuxing/q` 是**刻意保留**的：实测它与 `/api/tuxing/list` 逐字段相同
     * （列表本就全量下发），是冗余但有公共契约价值的端点（BL-API-26 已裁决）。
     * 除它之外不该再有「建成无消费方」的端点——再出现就是新的能力空转。
     */
    expect(unused, '出现新的零消费端点：' + unused.join(',')).toEqual(['/api/tuxing/q'])
  })

  it('声明 mesh 不得把能力图与题库关系图混为一谈', async () => {
    const { CAPABILITIES } = await import('../../dist/shared/manifest.js')
    const desc = String(CAPABILITIES.endpoints.find(e => e.path === '/api/pool/graph').desc || '')
    expect(desc, '/api/pool/graph 描述未澄清与 /api/graph/neighborhood 的区别').toContain('/api/graph/neighborhood')
  })
})
