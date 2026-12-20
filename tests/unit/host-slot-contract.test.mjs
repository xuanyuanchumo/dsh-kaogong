/**
 * tests/unit/host-slot-contract.test.mjs —— 宿主 slot 契约与可选能力守卫（BL-HOST-01/02/03/04）
 *
 * ── 为什么需要这个文件 ──
 * 2026-12-20 宿主契约审计的四项发现，其中两项是**生产可感知**的：
 *
 * ① **可选能力被声明成必需注入**：`export const inject = ['tools','llm']`，
 *    而 `ai-bridge.ts` 本来就用 `ctx.get('llm')` 探测并在缺失时诚实降级。
 *    官方语义：`inject` 里的服务缺失 → **插件不加载**。于是任何未挂 dsh-llm 的组合
 *    （精简 profile / CI 最小组合）上，**离线面板 + 82 端点 + 6 工具全部不可用**，
 *    与本插件「离线核心与模型解耦」的定位直接矛盾。
 *    现有 e2e 掩盖了它：`loader.test.mjs` 主动提供 llm 桩 → 「缺 llm 仍激活」从未被测。
 *
 * ② **工作区键被 root keyed slot 的 inject 缓存冻结**：`main` 是
 *    `{kind:'keyed', scope:'root'}`，宿主用 `cachedRootInject(entry)` 以**注册项对象**
 *    为键永久缓存 inject 结果（机制内无失效路径）。收敛前 inject 返回 `wsKey: lastWsKey`
 *    （模块级 `let`）→ 面板首帧拿到 'default' 后**永久冻结**。
 *    生产磁盘实证：`progress/` 有 27 个命名空间，唯一活跃用户命名空间是
 *    `default-7505d64a.json`，而 workspace 派生的 `D_Projects_...-9c22330f.json` 存在
 *    （证明 resolve 执行过）→ 即「按工作区隔离」**标注了但从未生效**。
 *
 * 运行：npx vitest run tests/unit/host-slot-contract.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/* ══ ① 可选能力不得进必需 inject ══ */

test('HOSTC-10 宿主 inject 恰为 [tools]（llm 是可选能力，必须走 ctx.get 探测）', () => {
  const src = stripComments(readSrc('src/host/index.ts'))
  const m = src.match(/export const inject = (\[[^\]]*\])/)
  expect(m, '未找到 inject 声明').toBeTruthy()
  const list = m[1].match(/'([^']+)'/g).map(s => s.replace(/'/g, ''))
  expect(list, 'inject 含可选服务（缺该服务的组合上整插件不加载）').toEqual(['tools'])
  expect(list.includes('llm'), 'llm 不得出现在必需 inject 里').toBe(false)
})

test('HOSTC-11 ai-bridge 仍以 ctx.get 探测 llm/attachments（可选语义未被破坏）', () => {
  const br = stripComments(readSrc('src/host/ai-bridge.ts'))
  expect(/ctx\.get\('llm'\)/.test(br), 'llm 未经 ctx.get 探测（变成硬依赖）').toBe(true)
  expect(/ctx\.get\('attachments'\)/.test(br), 'attachments 未经 ctx.get 探测').toBe(true)
  // 缺失时必须诚实降级（返回 null 而非抛错）
  expect(/typeof llm\.stream !== 'function'/.test(br), '缺 stream 时未判空（会运行期崩）').toBe(true)
})

/* ══ ② root keyed slot 的 inject 只允许稳定值 ══ */

test('HOSTC-12 main slot 的 inject 不得返回可变工作区键（宿主会永久缓存）', () => {
  const c = stripComments(readSrc('src/client/client.tsx'))
  // 定位 main 的注册项
  const m = c.match(/\{ name: 'main', key: PANEL_ID, inject: \(\) => \(\{[^}]*\}\) \}/)
  expect(m, '未找到 main slot 注册').toBeTruthy()
  expect(/wsKey/.test(m[0]), 'main 的 inject 返回了 wsKey（会被 root keyed slot 永久缓存 → 隔离失效）').toBe(false)
  expect(/wsBasis/.test(m[0]), 'main 的 inject 返回了 wsBasis（同上）').toBe(false)
  // 负向：不得退回读模块级 let 的旧形态
  expect(/wsKey:\s*lastWsKey/.test(c), '旧形态 wsKey: lastWsKey 复辟').toBe(false)
})

test('HOSTC-13 主面板用订阅式 store 获取工作区键（不是 props 快照）', () => {
  const c = stripComments(readSrc('src/client/client.tsx'))
  expect(/useSyncExternalStore\(kgWsStore\.subscribe/.test(c), '主面板未订阅工作区 store').toBe(true)
  // store 必须有 set 且真变化才通知（防每次 inject 触发重渲染）
  expect(/if \(nextKey === key && nextBasis === basis\) return/.test(c), 'store.set 缺「无变化不通知」判据').toBe(true)
  // 右下 tab 的 inject 必须写入 store（而不是只改局部变量）
  expect(/kgWsStore\.set\(resolved\.key, resolved\.basis\)/.test(c), '右栏 tab 未把解析结果写入 store').toBe(true)
})

test('HOSTC-14 store 订阅是幂等的：重复 set 同值不触发通知（纯逻辑验证）', () => {
  // 复刻 store 实现（与源码同形），验证行为
  const make = () => {
    let key = 'default', basis = 'default'
    const subs = new Set()
    return {
      getKey: () => key,
      set(k, b) { if (k === key && b === basis) return; key = k; basis = b; for (const f of subs) f() },
      sub(f) { subs.add(f); return () => subs.delete(f) },
      count: () => subs.size,
      _notifyCount: 0,
      track(f) { subs.add(f) },
    }
  }
  const s = make()
  let n = 0
  s.track(() => { n++ })
  s.set('default', 'default')
  expect(n, '同值 set 不该通知（否则每次 inject 都重渲染）').toBe(0)
  s.set('session/abc', 'session')
  expect(n, '真变化必须通知').toBe(1)
  s.set('session/abc', 'session')
  expect(n, '二次同值仍不该通知').toBe(1)
})

/* ══ ③ 缺 sidebar-right 要可见（不得静默）══ */

test('HOSTC-15 sidebarRightTabs 缺席必须有可见告警（ctx.inject 回调不跑就静默了）', () => {
  const c = stripComments(readSrc('src/client/client.tsx'))
  expect(/sidebarRightTabs 未就绪/.test(c), '缺一次性延迟探测告警（右侧入口会静默消失）').toBe(true)
  // 定时器必须挂在 effect 上（卸载即清，R7 纪律）
  expect(/clearTimeout\(timer\)/.test(c), '探测定时器未清理（卸载后仍会触发）').toBe(true)
})

/* ══ ④ locale 注册必须走 effect（热重载重复注册会抛错）══ */

test('HOSTC-16 locale.register 在 effect 内（热重载新代 apply 早于旧代 cleanup）', () => {
  const c = stripComments(readSrc('src/client/client.tsx'))
  const idx = c.indexOf('ctx.locale.register')
  expect(idx, '未找到 locale 注册').toBeGreaterThan(-1)
  // 注册必须被 ctx.effect 包裹：向前找最近的 ctx.effect(...)
  const before = c.slice(Math.max(0, idx - 600), idx)
  expect(/ctx\.effect\(\(\)\s*=>\s*\{/.test(before), 'locale.register 未包在 ctx.effect 内（热重载重复注册抛错被吞）').toBe(true)
})
