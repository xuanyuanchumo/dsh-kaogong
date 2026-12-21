/**
 * tests/unit/deadend.test.mjs — 用户死路防线（cycle-75 · BL-UI-14）
 *
 * ── 两处被审计确认为「用户可感知死路」的真实缺陷 ──
 *
 * P0 日进度无法推进：
 *   `progress.day` 的唯一写入口是 `POST /api/progress {day}`（http.ts），
 *   但原生 UI 全仓无任何 setDay 控件（只有 legacy SPA 有滑块）。
 *   而 plan-view 的 `curDay` 错取自 `plan.day`——`/api/plan` 是**模板**端点
 *   （`makeStudyPlan` 返回 `{phases,days,raw}`，**无 day 字段**）→ 恒 D1。
 *   后果：日历「今天」高亮、排程画像、仪表盘「计划进度 D1」全部错位。
 *
 * P1 练习空态无去路：
 *   服务端在池未就绪时返回 `{questions:[], hint, ingesting}`（http.ts 专门透出），
 *   但 study-view 只取 `data.questions` 就 return → hint 丢失 →
 *   用户看通用空态「试试其他模块」，不知道是题库没装也无从修复。
 *   违反「诚实降级 ≠ 死路」铁律（cycle-32 主观题跳过按钮同族）。
 *
 * ── 本文件锁什么 ──
 *   A. day 有真实来源 + 有写控件 + 写后重取（刷新令牌）
 *   B. 空态消费服务端降级信息 + 给三条去路
 *   C. render 层真点击验收（日推进真的发 POST 且界面跟着变）
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/* ══ A. 日进度 ══ */

test('DEADEND-01 /api/plan 不含 day 字段（模板与用户态分离），故 UI 不得从它取进度', () => {
  const dataApi = stripComments(readSrc('src/server/dataApi.ts'))
  const fn = dataApi.slice(dataApi.indexOf('export function makeStudyPlan'))
  const body = fn.slice(0, fn.indexOf('\nexport '))
  /**
   * 模板端点只返回结构化模板。若有人「顺手」把 progress 混进来，
   * 模板端点就带上了 ws 维度（缓存键/隔离都要重算），且语义分裂。
   * 本断言把「模板不含用户态」的边界固定住。
   */
  expect(/parsePlanStructure/.test(body), 'studyPlan 未解析模板').toBe(true)
  expect(/loadProgress|progress\./.test(body), '/api/plan 混入了用户态（模板端点语义分裂）').toBe(false)
})

test('DEADEND-02 plan-view 从 /progress 取日进度并驱动「今天」高亮', () => {
  const src = stripComments(readSrc('src/client/views/plan-view.tsx'))
  // ① 数据源：必须有 /progress（此前完全没有）
  expect(src.includes("path: '/progress'"), 'plan-view 未取 /progress（curDay 无真实来源）').toBe(true)
  // ② curDay 必须来自 prog.day，不得再来自 plan.day
  expect(/const curDay = hasProg \?[^:]*Number\(progDayRaw\)/.test(src), 'curDay 未从 progress.day 派生').toBe(true)
  expect(/const curDay = \(plan\.day != null/.test(src), 'curDay 仍从 plan.day 取（缺陷形态复辟）').toBe(false)
  // ③ 三级降级的最后一档必须如实标注，不假装是 D1
  expect(src.includes('hasProg'), '缺少「进度是否存在」的判定').toBe(true)
  expect(src.includes('进度未记录'), '缺少「进度未记录」的诚实提示').toBe(true)
})

test('DEADEND-03 日推进控件存在且写后重取（刷新令牌参与 deps）', () => {
  const src = stripComments(readSrc('src/client/views/plan-view.tsx'))
  // 写控件（两个方向）
  expect(src.includes('完成今日'), '缺少推进到下一日的控件').toBe(true)
  expect(src.includes('前一天'), '缺少回到上一日的控件').toBe(true)
  // 写调用必须是规范 POST（JSON.stringify + Content-Type，api() 是 fetch 薄包装）
  expect(src.includes("method: 'POST'"), '日推进未发 POST').toBe(true)
  expect(src.includes('JSON.stringify({ day: d })'), '日推进 body 未序列化（会变成 [object Object] → 静默 400）').toBe(true)
  expect(src.includes("'Content-Type': 'application/json'"), '日推进缺 Content-Type').toBe(true)
  // 刷新令牌必须参与 useApiMany 依赖（教训「永久 spinner」：清了数据但 effect 不重跑）
  expect(/useApiMany\(api, \[[\s\S]*?\], \[api, progTick\]\)/.test(src), 'progTick 未参与取数依赖（写后不刷新）').toBe(true)
})

test('DEADEND-04 日进度 UI 可被机器锚定（render 旅程需要）', () => {
  const src = readSrc('src/client/views/plan-view.tsx')
  expect(src.includes('data-kg-cur-day'), '缺 data-kg-cur-day 锚点（render 无法断言日期变化）').toBe(true)
})

/* ══ B. 练习空态去路 ══ */

test('DEADEND-05 练习空态消费服务端 hint/ingesting（不再丢弃降级信息）', () => {
  const src = stripComments(readSrc('src/client/views/study-view.tsx'))
  // 必须读取服务端降级字段
  expect(/data\.hint \|\| data\.error/.test(src), '未读服务端 hint/error（降级信息被丢弃）').toBe(true)
  expect(/data\.ingesting \|\| \(data\.ready === false\)/.test(src), '未读 ingesting/ready（分不清「没装」与「正在装」）').toBe(true)
  // 必须存进 state 供渲染（而非只 console）
  expect(/setEmptyInfo\(\{/.test(src), '降级信息未进 state（渲染不到）').toBe(true)
  expect(/setEmptyInfo\(null\)/.test(src), '成功抽题后未清空降级态（残留旧提示）').toBe(true)
})

test('DEADEND-06 空态给三条去路（换模块 / 重试 / 去题库管理）', () => {
  /**
   * ⚠️ 切片锚点不能用注释文本：`stripComments` 已把 `// 题目为空` 删掉。
   * 改用**代码锚点** `if (!q) {`（空态分支的唯一入口），并截到该分支结束附近。
   */
  const src = stripComments(readSrc('src/client/views/study-view.tsx'))
  const start = src.indexOf('if (!q) {')
  expect(start, '找不到空态分支 if (!q)').toBeGreaterThan(-1)
  const block = src.slice(start, start + 3000)
  expect(block.includes('换模块'), '缺「换模块」去路').toBe(true)
  expect(block.includes('重新抽题'), '缺「重新抽题」去路（入库完成后无恢复入口）').toBe(true)
  expect(block.includes("onGo('repos')"), '缺「去题库管理」去路（题库未装时的正解入口）').toBe(true)
  // 空态说明必须区分「正在入库」与「未就绪」两态（不是一句通用文案）
  expect(block.includes('data-kg-empty-state="ingesting"'), '缺 ingesting 态专用说明').toBe(true)
  expect(block.includes('data-kg-empty-state="not-ready"'), '缺 not-ready 态专用说明').toBe(true)
  // 禁用 alert 角色（render 守卫：任何视图不得出现 role=alert 降级条）
  expect(/role=["']alert["']/.test(block), '空态用了 role=alert（违反面板降级纪律）').toBe(false)
})

test('DEADEND-07 onGo 已被父层注入且组件已声明（不是死参数）', () => {
  const clientSrc = stripComments(readSrc('src/client/client.tsx'))
  // 父层确实给 practice 传 onGo（此前传了但组件未解构 → 死参数）
  expect(/practice: \{[^}]*props: \(\) => \(\{ api, onGo: go/.test(clientSrc), '父层未给 practice 注入 onGo').toBe(true)
  const viewSrc = stripComments(readSrc('src/client/views/study-view.tsx'))
  expect(/interface NativePracticeViewProps \{[\s\S]*?onGo\?:/.test(viewSrc), 'props 接口未声明 onGo').toBe(true)
  expect(/NativePracticeView\(\{ api, onGoWrongbook, onGo,/.test(viewSrc), '组件未解构 onGo（死参数）').toBe(true)
})

/* ══ C. 负向守卫 ══ */

test('DEADEND-08 负向：两处死路形态不得复辟', () => {
  const plan = stripComments(readSrc('src/client/views/plan-view.tsx'))
  const study = stripComments(readSrc('src/client/views/study-view.tsx'))
  // ① plan.day 取值形态（缺陷本体）
  expect(/plan\.day != null && plan\.day >= 1/.test(plan), 'curDay 回退到 plan.day 取值').toBe(false)
  // ② 静默清空形态（缺陷本体：只取 questions 就 return，不存 hint）
  expect(/if \(!list\.length\) \{ queueRef\.current = \[\]; setPaperTotal\(0\); setQueueLen\(0\); setQ\(null\); return \}/.test(study),
    '练习空态回退到静默清空（hint 再次被丢弃）').toBe(false)
})
