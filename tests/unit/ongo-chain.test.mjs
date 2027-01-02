/**
 * tests/unit/ongo-chain.test.mjs —— 跨视图出口的传导链守卫（BL-UI-19）
 *
 * ── 为什么需要这个文件 ──
 * cycle-49「消灭死胡同」给 `client.tsx` 加了统一 `go = (v, params) => setView(...)`，
 * 并把 `onGo` 注入每个一级视图。但三个缺口让「有出口设计」不等于「出口可达」：
 *   ① `NativeHuasheng13View` 的函数体**已经在调** `props.onGo('repos', {})`，
 *      而它的 Props 接口**没有这个字段**——`props` 逐字段读取 + try/catch 包裹
 *      → 死链**静默无反应**，控制台也不报错。
 *   ② 专题枢纽四个分区挂载点全部**没传 onGo**（枢纽自己有，只是没往下给）
 *      → 枢纽内「去题库管理」按钮因 `{onGo ? … : null}` 直接不渲染。
 *   ③ 图形推理降级卡只有两行灰字，**一个字都不是按钮**——纯死路（C32 违反）。
 *
 * ── 本文件锁什么 ──
 *   A. 凡调用 `props.onGo` 的组件，Props 接口必须声明 onGo
 *   B. 专题枢纽的每个分区挂载点必须透传 onGo
 *   C. 降级卡（`if (!x.ready) return <Card>`）内必须至少有一个可点去路
 *   D. 服务端返回的一次性统计字段（collected）必须在客户端被消费
 *
 * 运行：npx vitest run tests/unit/ongo-chain.test.mjs
 */
import { test, expect } from 'vitest'
import { readFamily, readViewFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

const VIEWS = ['study-view', 'papers-view', 'plan-view', 'huasheng13-view', 'pool-view', 'repos-view', 'obs-view', 'graph-view']

test('ONGO-01 调用 props.onGo 的组件，Props 接口必须声明 onGo', () => {
  const offenders = []
  for (const v of VIEWS) {
    const code = stripComments(readSrc('src/client/views/' + v + '.tsx'))
    if (!/props\.onGo/.test(code)) continue
    // 该文件至少有一个 interface 声明 onGo?
    const hasDecl = /interface \w*Props \{[^}]*onGo\?/s.test(code)
      || /onGo\?:\s*\(/.test(code)
    if (!hasDecl) offenders.push(v)
  }
  expect(offenders, '组件调用了 props.onGo 但 Props 未声明（死链会静默无反应）:\n' + offenders.join('\n')).toEqual([])
})

test('ONGO-02 专题枢纽的每个分区挂载点必须透传 onGo', () => {
  const pv = stripComments(readViewFamily('papers'))
  const mounts = [...pv.matchAll(/wrap\('(\w+)',\s*<(Native\w+|TopicMethodHub)[^>]*>/g)]
  expect(mounts.length, '未找到枢纽分区挂载点（正则失效？）').toBeGreaterThanOrEqual(4)
  const missing = mounts.filter(m => !/onGo=/.test(m[0])).map(m => m[1] + ' → ' + m[2])
  expect(missing, '枢纽分区未透传 onGo（枢纽内部所有跨视图出口失效）:\n' + missing.join('\n')).toEqual([])
})

test('ONGO-03 图形推理降级卡必须给可点去路（不得只有灰字）', () => {
  const sv = stripComments(readViewFamily('study'))
  // 定位图推未就绪/空分类降级分支（AUDIT-08：同时守卫 !Array.isArray(cats.cats)）
  const fallback = sv.match(/if \(!cats\.ready/)
  const start = fallback ? fallback.index : -1
  expect(start, '未找到图形推理降级分支').toBeGreaterThan(-1)
  const seg = sv.slice(start, start + 2400)
  expect(/onClick=/.test(seg), '图形推理降级卡没有任何可点按钮（纯死路）').toBe(true)
  expect(/data-kg-tuxing-go=/.test(seg), '降级去路缺稳定锚点').toBe(true)
  // 诊断文案不得再是 v9 之前的旧口径
  expect(seg.includes('assets/data.js 缺失'), '降级文案仍用 v9 之前的旧口径').toBe(false)
})

test('ONGO-04 模考报告的 collected 必须被客户端消费（服务端已生产）', () => {
  const pv = stripComments(readViewFamily('papers'))
  expect(/answerReport\.collected/.test(pv), 'collected 零消费（用户看不到「已入错题本」）').toBe(true)
  expect(/data-kg-exam-collected=/.test(pv), '缺可观测锚点').toBe(true)
  expect(/data-kg-exam-go=/.test(pv), '缺「去错题本」去路').toBe(true)
})

test('ONGO-05 画像卡读的字段必须在服务端 profile 形状内（禁读不存在的 focus）', () => {
  const plan = stripComments(readSrc('src/client/views/plan-view.tsx'))
  const sched = stripComments(readSrc('src/server/planSchedule.ts'))
  // 服务端 profile 形状
  const m = sched.match(/profile:\s*\{([\s\S]*?)\n\s{6}\}/)
  expect(m, '未找到服务端 profile 形状').toBeTruthy()
  const serverFields = new Set([...m[1].matchAll(/^\s*(\w+)[,:]/gm)].map(x => x[1]))
  expect(serverFields.has('modules'), '服务端 profile 缺 modules').toBe(true)
  // 客户端必须读 modules（有 focus 兜底可以，但不得只读 focus）
  expect(/profile\.modules/.test(plan), '客户端未读 profile.modules（画像卡恒空）').toBe(true)
})

test('ONGO-06 负向：TopicMethodHub 必须把 onGo 传给 NativeHuasheng13View', () => {
  const pv = stripComments(readViewFamily('papers'))
  const hub = pv.slice(pv.indexOf('function TopicMethodHub'))
  expect(hub.length).toBeGreaterThan(0)
  const mount = hub.match(/<NativeHuasheng13View[^>]*>/)
  expect(mount, '未找到枢纽内的 huasheng13 挂载').toBeTruthy()
  expect(/onGo=/.test(mount[0]), 'TopicMethodHub 未向下传 onGo（语料未装时「去题库管理」是死链）').toBe(true)
})
