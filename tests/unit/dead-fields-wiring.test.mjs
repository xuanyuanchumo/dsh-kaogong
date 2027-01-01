/**
 * tests/unit/dead-fields-wiring.test.mjs — 空转字段接线（cycle-80 · BL-UI-16）
 *
 * ── 本节针对的缺陷族 ──
 *   「生产端加了字段，消费端没接线 = 等于没加」。本项目已记录三例：
 *     · BL-PERF-05：stats 缓存建好但零消费方；
 *     · BL-API-08：透明化三件套 `{requested, capped, available}` 生产了但 UI 不读；
 *     · BL-API-15：`orphanBasis` 生产了但 `/api/graph` 没透出（真机实测抓到）。
 *   本轮又发现两处**由本会话自己的修复产生的**空转：
 *     · BL-API-10：`srsDueBased/srsDueCount/srsPendingCount` 服务端生产、客户端 0 引用；
 *     · BL-UI-16：`/api/papers` 未就绪响应 `{ready, fallback, ingesting, hint}`
 *       被 UI 的 `fallback:{papers:[],total:0}` 整体替换掉。
 *
 * ── 判据 ──
 *   1. 字段被**渲染**（不是只赋值给 state 就完）
 *   2. 有机器可锚定的 DOM 属性（render 旅程能断言）
 *   3. 缺失时优雅降级（不臆造 0、不崩）
 */
import { test, expect } from 'vitest'
import { readViewFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFamily, extractFunction } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

test('DEADFIELD-01 SRS 调度口径字段被 UI 渲染（不再服务端空转）', () => {
  const study = stripComments(readViewFamily('study'))
  // ① 必须读取三个字段（此前 client grep = 0）
  expect(study.includes('data.srsDueBased'), '未读 srsDueBased').toBe(true)
  expect(study.includes('data.srsDueCount'), '未读 srsDueCount').toBe(true)
  expect(study.includes('data.srsPendingCount'), '未读 srsPendingCount').toBe(true)
  // ② 必须进 state 并渲染（不是读了就丢）
  expect(/setSrsInfo\(/.test(study), '未存进 state').toBe(true)
  expect(study.includes('data-kg-srs-due'), '缺 DOM 锚点（render 无法断言）').toBe(true)
  // ③ 两态文案必须可区分（到期 vs 提前复习）
  expect(study.includes('到期回炉'), '缺「到期」文案').toBe(true)
  expect(study.includes('提前复习'), '缺「提前复习」文案').toBe(true)
  // ④ 仅在回炉卷显示（非回炉时必须清空，否则残留上一卷口径）
  expect(/data\.mode === 'retry' \? \{/.test(study), '未按「仅回炉」限制').toBe(true)
  expect(/setSrsInfo\(null\)/.test(study) || /: null\)/.test(study), '非回炉时未清空 srsInfo').toBe(true)
})

test('DEADFIELD-02 配额三件套被 UI 渲染（分辨「库存不足」vs「上限截断」）', () => {
  const study = stripComments(readViewFamily('study'))
  expect(study.includes('data.requested'), '未读 requested').toBe(true)
  expect(study.includes('data.capped'), '未读 capped').toBe(true)
  expect(study.includes('data.available'), '未读 available').toBe(true)
  expect(study.includes('data-kg-quota-capped'), '缺 DOM 锚点').toBe(true)
  // 两种原因必须文案可分辨（这是三件套存在的理由，教训㊼）
  expect(study.includes('上限截断'), '缺「上限截断」文案').toBe(true)
  expect(study.includes('库存不足'), '缺「库存不足」文案').toBe(true)
  // 只在真的不足时提示（否则每卷都挂一条噪音）
  expect(/reqN > gotN/.test(study), '未限制「仅在实得<请求时」提示').toBe(true)
})

test('DEADFIELD-03 真题卷未就绪保留 hint/ready/ingesting 并给去路', () => {
  const papers = stripComments(readViewFamily('papers'))
  // ① fallback 必须保留字段（缺陷形态是只给 papers/total）
  // BL-PERF-08 形态更新：`?_=1` 缓存破坏参数已删除，锚点跟随新形态（意图不变）。
  const i = papers.indexOf("useApiData(api, '/papers' + listQs")
  expect(i).toBeGreaterThan(-1)
  const block = papers.slice(i, i + 400)
  expect(block.includes('ready: false'), 'fallback 丢了 ready').toBe(true)
  expect(block.includes('ingesting: false'), 'fallback 丢了 ingesting').toBe(true)
  expect(block.includes('hint'), 'fallback 丢了 hint').toBe(true)
  // ② 必须渲染提示
  expect(papers.includes('data-kg-papers-notready'), '缺未就绪提示锚点').toBe(true)
  expect(papers.includes('去题库管理'), '缺「去题库管理」去路').toBe(true)
  expect(papers.includes('刷新重试'), '缺「刷新重试」去路').toBe(true)
  // ③ onGo 必须是真参数（父层早已注入，组件曾未解构）
  expect(/interface NativePapersViewProps \{[\s\S]*?onGo\?:/.test(papers), 'props 未声明 onGo').toBe(true)
  expect(/NativePapersView\(\{ api, onGo,/.test(papers), '组件未解构 onGo（死参数）').toBe(true)
  // ④ 两态文案可区分
  expect(papers.includes('正在后台入库'), '缺 ingesting 态文案').toBe(true)
  expect(papers.includes('尚未就绪'), '缺 not-ready 态文案').toBe(true)
})

test('DEADFIELD-04 负向：字段空转形态不得复辟', () => {
  const study = stripComments(readViewFamily('study'))
  const papers = stripComments(readViewFamily('papers'))
  // ① 只赋值不渲染（state 设了但没用）
  expect(/const \[srsInfo[^]*?\n/.test(study) && study.includes('data-kg-srs-due'), 'srsInfo 只赋值未渲染').toBe(true)
  // ② fallback 退化回「只给空数组」
  expect(/fallback: \{ papers: \[\], total: 0 \}/.test(papers), 'fallback 退回只给 papers/total（hint 再次被吞）').toBe(false)
  // ③ 不得再用 window.confirm 之类阻断式交互做去路
  expect(/window\.confirm/.test(study), '空态用了 window.confirm').toBe(false)
})

test('DEADFIELD-05 三处提示都禁用 role=alert（面板降级纪律）', () => {
  const study = stripComments(readViewFamily('study'))
  const papers = stripComments(readViewFamily('papers'))
  // 只检查新增锚点附近，避免误伤既有代码
  for (const [name, src, anchor] of [
    ['study/srs', study, 'data-kg-srs-due'],
    ['study/quota', study, 'data-kg-quota-capped'],
    ['papers/notready', papers, 'data-kg-papers-notready'],
  ]) {
    const i = src.indexOf(anchor)
    expect(i, name + ' 找不到锚点').toBeGreaterThan(-1)
    const near = src.slice(Math.max(0, i - 400), i + 400)
    expect(/role=["']alert["']/.test(near), name + ' 周边出现 role=alert').toBe(false)
  }
})

/**
 * DEADFIELD-06（**服务端侧的双重缺口**）：客户端接线前，先要确认服务端在
 * **实际被消费的那条路径上**真的生产了字段。
 *
 * 真机实测抓到的缺口：BL-API-08 把 `{requested, capped, available}` 加在
 * `sampleQuestions`（`GET /api/questions` 的供数路径）上，而**练习页实际走的是
 * `/api/pool/questions`** —— 它一直只返回 `{questions, count, candidates}`，
 * 三件套缺失。于是「客户端接线」与「服务端在某条路径上没生产」叠加成双重缺口：
 * 前端就算读了也永远拿到 undefined。
 *
 * 这也修正了 DEADFIELD-02 的自证盲区：只断言「客户端读了 data.requested」
 * 无法发现服务端根本没给。
 */
test('DEADFIELD-06 /api/pool/questions 也生产配额三件套（实际被消费的那条路径）', () => {
  /**
   * 读**职责族**而不是单个文件：取题分支已拆到 `poolQuestions.ts`。
   * 断言对象仍是「这个端点有没有生产三件套」，与文件边界无关。
   */
  const pool = stripComments(readFamily('poolApi'))
  /**
   * 端点实现可能以「分发 + 独立实现」两段出现（poolApi 转发 → poolQuestions 实现）。
   * 用**花括号配平**取出实现体，而不是从分支锚点向前切固定长度：
   * 固定长度切法在文件重排后会切不到判定行，是 AGENTS.md 明令禁止的守卫写法。
   */
  const impl = extractFunction(pool, 'export function handlePoolQuestions(')
    || extractFunction(pool, 'function handlePoolQuestions(')
  expect(impl, '找不到 /api/pool/questions 的实现体').toBeTruthy()
  const block = impl
  expect(block.includes('requested,'), 'pool/questions 未返回 requested').toBe(true)
  expect(block.includes('capped,'), 'pool/questions 未返回 capped').toBe(true)
  expect(block.includes('available:'), 'pool/questions 未返回 available').toBe(true)
  /**
   * `capped` 必须由**原始请求量**推导，不能从已夹紧的 count 反推——
   * 反推永远得 ≤50，判据恒 false（教训㊼ 的服务端形态：上限与请求量是两个量）。
   */
  // 请求量/夹紧/截断同源派生在 kgTakingCount；不能从已夹紧 count 反推 requested/capped。
  expect(block.includes('kgTakingCount(rawCountParam, 10)'), '端点未用统一入参计划').toBe(true)
  expect(/const requested = countPlan\.requested/.test(block) && /const capped = countPlan\.capped/.test(block),
    'requested/capped 未从原始请求量计划透出').toBe(true)
  const kernel = stripComments(readSrc('src/shared/kernel.ts'))
  expect(kernel.includes('export function kgTakingCount(') && /capped: requested > CORE_MAX/.test(kernel),
    'kgTakingCount 未保留原始请求量与 capped 判据').toBe(true)
})
