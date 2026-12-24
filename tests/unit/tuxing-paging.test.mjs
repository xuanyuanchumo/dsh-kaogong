/**
 * tests/unit/tuxing-paging.test.mjs —— BL-API-26 图推分页截断透明守卫
 *
 * ── 缺陷实测（2026-12-24 生产 8400）──
 *   `GET /api/tuxing/list?limit=200` → `{total:354, offset:0, count:50, questions:[…50]}`。
 *   `Math.min(50, …)` 静默截断，响应里 `total` 与 `count` 并存却**没有任何
 *   「被上限截了」的信号** —— 消费方只能自己拿两个数字去猜。
 *
 *   这与 BL-API-08（抽题 count=999 静默截到 50）、BL-API-07（真题卷 LIMIT 2000
 *   且 total 不可信）是同一族的又一次：凡「有上限的分页」，响应必须能区分
 *   ①要求超上限 ②上限内取完 ③数据本身不足。
 *
 * ── 同时固化的第二条（更隐蔽）──
 *   `tuxingQuestion` 的注释原写「含完整 exp/acc/trap」，而实测详情与列表**逐字段相同**
 *   （list 本就全量下发）→ 它是冗余端点，不是「详情更全」。
 *   把「含完整字段」写成事实是**虚假声明**：会让人误以为列表缺字段，从而写出多余的
 *   详情请求（多一跳网络、多一次 SQLite 读）。本测试锁住「注释不得再自称更全」。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { tuxingQuestions, resetTuxing, TUXING_PAGE_MAX } from '../../dist/adapters/tuxing.js'

const ROOT = process.cwd()

/**
 * 构造一个只有 n 题的临时数据根（离线自足，不依赖真实题库）。
 *
 * 必须精确对齐 `loadAll` 的读取契约（`src/adapters/tuxing.ts:66-90`）：
 *   · 路径 `<root>/gk-tuxing/assets/data.js`
 *   · 内容形如 `window.QDATA = [ … ]`（正则 `window\.QDATA\s*=\s*(\[[\s\S]*\])`）
 *   · 字段是**上游短键**：`g/n/img/src/cat/fmt/ans/exp/acc/trap`（不是 long key）
 * 我第一版按 `data.json` + long key 写，结果 count 恒 0 —— 这正说明
 * 「fixture 必须按真实读契约构造，否则测的是自己想象的数据」（教训⑱ 同族）。
 */
function fixtureRoot(n) {
  const dir = path.join(ROOT, '.local', 'tuxing-fixture-' + process.pid + '-' + n)
  const assets = path.join(dir, 'gk-tuxing', 'assets')
  fs.mkdirSync(assets, { recursive: true })
  const list = Array.from({ length: n }, (_, i) => ({
    id: 'position_' + i, g: 'position', n: i + 1, img: 'img/' + i + '.png',
    src: 'fixture', cat: 'position', fmt: 'AB', ans: 'B',
    exp: '解题思路示例 ' + i, acc: '', trap: '',
  }))
  fs.writeFileSync(path.join(assets, 'data.js'), 'window.QDATA = ' + JSON.stringify(list) + ';', 'utf8')
  /**
   * ⚠️ 必须清模块级缓存：`loadAll` 用 `let cache` 记住首根解析结果，
   * 不清就会让第二个 fixture 读到第一个 fixture 的题（跨用例污染，测试假绿）。
   * 这也是「模块级可变状态不可作可靠缓存」的现场例证（anic-wiki 热更新语义同条）。
   */
  resetTuxing()
  return dir
}

describe('BL-API-26 图推分页三件套', () => {
  it('要求量 ≤ 上限：capped=false，count 是真实返回量', () => {
    const root = fixtureRoot(30)
    try {
      const r = tuxingQuestions(root, { limit: 20 })
      expect(r.capped, '未超上限却标 capped').toBe(false)
      expect(r.count).toBe(20)
      expect(r.requested).toBe(20)
      expect(r.available).toBe(30)
      expect(r.total, 'total 必须保持既有语义（后端总量）').toBe(30)
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })

  it('要求量 > 上限：capped=true 且 count=TUXING_PAGE_MAX（由同一常量派生）', () => {
    const root = fixtureRoot(200)
    try {
      const r = tuxingQuestions(root, { limit: 200 })
      expect(r.capped, '超上限未标 capped（静默截断复发）').toBe(true)
      expect(r.count, 'count 与上限常量不同源').toBe(TUXING_PAGE_MAX)
      expect(r.requested, 'requested 未透出要求量').toBe(200)
      expect(r.available, 'available 未透出真实总量').toBe(200)
      // 反向：capped 必须由常量派生，不是写死 50 的比较
      expect(TUXING_PAGE_MAX).toBe(50)
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })

  it('数据本身不足（总量 < 要求量）：不得误报 capped', () => {
    const root = fixtureRoot(3)
    try {
      const r = tuxingQuestions(root, { limit: 20 })
      expect(r.capped, '「库里就 3 题」被误报成「被上限截断」').toBe(false)
      expect(r.count).toBe(3)
      expect(r.total).toBe(3)
      expect(r.available).toBe(3)
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })

  it('未传 limit：不出现 requested 字段（「没提要求」≠「要了 0 条」）', () => {
    const root = fixtureRoot(30)
    try {
      const r = tuxingQuestions(root, {})
      expect('requested' in r, '未传 limit 却给了 requested（会被读成要了具体数量）').toBe(false)
      expect(r.capped).toBe(false)
      expect(r.count, '缺省页量应为 10').toBe(10)
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })

  it('非法 limit（0/负数/NaN）：按缺省处理，不得读成「要 0 条」', () => {
    const root = fixtureRoot(30)
    try {
      for (const bad of [0, -5, NaN, 'abc']) {
        const r = tuxingQuestions(root, { limit: bad })
        expect(r.count, 'limit=' + String(bad) + ' 被当成 0 条').toBe(10)
        expect(r.capped, 'limit=' + String(bad) + ' 误标 capped').toBe(false)
        expect('requested' in r, 'limit=' + String(bad) + ' 透出了非法 requested').toBe(false)
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })

  it('offset 分页：offset 超过总量返回空页且不抛错', () => {
    const root = fixtureRoot(5)
    try {
      const r = tuxingQuestions(root, { limit: 10, offset: 99 })
      expect(r.count).toBe(0)
      expect(r.questions).toEqual([])
      expect(r.offset).toBe(99)
      expect(r.available).toBe(5)
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })

  it('向后兼容：既有四字段（total/offset/count/questions）零改动', () => {
    const root = fixtureRoot(12)
    try {
      const r = tuxingQuestions(root, { limit: 5, offset: 2 })
      for (const k of ['total', 'offset', 'count', 'questions']) {
        expect(k in r, '既有字段 ' + k + ' 被删除（破坏性变更）').toBe(true)
      }
      expect(r.questions.length).toBe(5)
      // 新字段只做追加
      for (const k of ['capped', 'available']) expect(k in r).toBe(true)
    } finally { fs.rmSync(root, { recursive: true, force: true }); resetTuxing() }
  })
})

describe('BL-API-26 注释不得虚假声明', () => {
  it('tuxingQuestion 注释不得再自称「含完整 exp/acc/trap」', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/adapters/tuxing.ts'), 'utf8')
    /**
     * 首版注释是 `/** 单题详情（含完整 exp/acc/trap） *\/` —— 实测不成立
     * （详情与列表逐字段相同）。这里锁住「不得复辟该表述」，
     * 并同时要求出现实测结论（冗余端点 / 与列表等价），防止只删不写。
     */
    expect(src, '「含完整 exp/acc/trap」虚假声明复辟').not.toMatch(/单题详情（含完整/)
    expect(src, '缺少实测结论（冗余端点）').toMatch(/冗余端点/)
    expect(src, '缺少 acc\/trap 上游全空的实测标注').toMatch(/100% 为空|100%为空/)
  })

  it('列表端点的 capped 必须由 TUXING_PAGE_MAX 派生（禁第二处字面量 50）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/adapters/tuxing.ts'), 'utf8')
    const body = src.slice(src.indexOf('export function tuxingQuestions'))
    const fn = body.slice(0, body.indexOf('\n}\n') + 3)
    expect(fn, 'capped 未由常量派生').toMatch(/asked\s*>\s*TUXING_PAGE_MAX/)
    expect(fn, '出现第二个写死的 50（与常量可能漂移）').not.toMatch(/Math\.min\(50,/)
  })
})
