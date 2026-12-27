/**
 * tests/unit/tool-cancellation.test.mjs —— 工具取消信号转发守卫（HOSTC-12 / AUDIT-02）
 *
 * ── 官方契约（dsh-plugin-dev-kb · site/reference/subsystems/tools.md）──
 *   `execute(args: unknown, exec: ToolRunContext): Promise<unknown>`
 *   「Async work must observe or forward `exec.signal` and settle only after its
 *    owned work reaches quiescence.」
 *   `exec.signal: AbortSignal` —— 调用方取消（用户停止 / 回合中止）的信号。
 *   还规定：已开始的工具主体在取消后抛出 signal reason 或 name 为 AbortError 的 Error，
 *   宿主将其记为 `AbortError / ABORTED`；**若主体把取消吞掉**，宿主会一直等它到本地超时。
 *
 * ── 收敛前的缺陷（2026-12-26 审计）──
 *   6 个工具全部写成 `async execute(args)`，既不接 exec、也不转发 signal；
 *   内部 `callApi` 固定 `AbortSignal.timeout(8000)`（essay_review 15s）——
 *   用户点停止后调用仍等满 8s/15s 才返回，且返回的是「服务未就绪」样子的正常结果
 *   （假降级：取消被当成服务故障）。
 *
 * ── 修法 ──
 *   ① 每个 execute 声明 `(args, exec?)`，把 `exec` 传入 `callApi` / `fetch`；
 *   ② `kgSignal(exec, ms)` 用 `AbortSignal.any([exec.signal, AbortSignal.timeout(ms)])` 合并
 *      —— 任一触发即中止；老宿主/测试不传 exec 时退回纯超时（向后兼容）；
 *   ③ catch 里 `kgRethrowIfCancelled(exec, e)`：调用方已取消则**原样抛出**（AbortError）。
 *
 * ── 守卫分层 ──
 *   A. 静态：6 个 execute 全部接收 exec 且把 exec 传进 callApi/fetch；catch 必须放行取消
 *   B. 行为：真加载 dist/host/index.js，慢网络 + 80ms 后 abort → 必须 ~ms 级以 AbortError 收敛
 *      （对照：旧实现会等 8s）
 *   C. 兼容：不传 exec 时工具仍正常工作（不破坏老宿主/旧测试）
 *   D. 防御：/api/repos 返回无 summary 的降级形状时，kaogong_launch 不得抛 TypeError
 */
import { describe, test, expect, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const hostSrc = () => fs.readFileSync(path.join(REPO, 'src/host/index.ts'), 'utf8')

/* ══ A. 静态守卫 ══ */

test('HOSTC-12a 6 个工具的 execute 全部接收 exec 并转发取消信号', () => {
  const src = hostSrc()
  const route = src.slice(src.indexOf('async function callApi('), src.indexOf('cycle.ready = startServer'))
  const signatures = [...src.matchAll(/async execute\(args: any(?:,\s*exec\?: any)?\)/g)].map(m => m[0])
  expect(signatures.length, '工具数量变了？应与 manifest 的 6 个一致').toBe(6)
  const withExec = signatures.filter(s => s.includes('exec'))
  expect(withExec.length, '仍有工具 execute 不接收 exec（无法 observe/forward 取消信号）').toBe(6)
  // callApi 必须接受 exec 并把合并后的 signal 交给 fetch
  expect(/async function callApi\(path: any, ws\?: any, exec\?: any\)/.test(route), 'callApi 未接 exec').toBe(true)
  expect(/fetch\(url, \{ signal: kgSignal\(exec, 8000, cycle\.abort\.signal\) \}\)/.test(route), 'callApi 未把调用方/超时/卸载合并信号交给 fetch').toBe(true)
  // kgSignal 必须合并调用方信号 + 超时（AbortSignal.any），且无 exec 时退回超时
  expect(/function kgSignal\(exec: any, timeoutMs = 8000, scope\?: AbortSignal\): AbortSignal/.test(src), '缺 kgSignal').toBe(true)
  expect(/AbortSignal\.any\(\[callSignal, timeout\]\)/.test(src), 'kgSignal 未合并调用方信号与超时').toBe(true)
  /**
   * 负向：不得出现「未转发 exec 的 callApi 调用」。
   * ⚠️ 不能用 `/callApi\([^)]*\)/` —— 参数里有 `encodeURIComponent(...)` 嵌套括号，
   * 正则会在内层 `)` 截断，把已转发的调用误判成裸调用（本轮实测假红）。
   * 改为**按行判定**：定义行除外，凡含 `callApi(` 的行必须以 `exec)` 收尾。
   */
  const bareLines = src.split('\n').filter(l =>
    l.includes('callApi(') && !/async function callApi\(/.test(l) && !/,\s*exec\)/.test(l) && !/cycle\.port \|\| PREFERRED_PORT/.test(l))
  expect(bareLines.map(l => l.trim().slice(0, 90)), '有 callApi 调用未转发 exec').toEqual([])
  expect(/async execute\(args: any\)/.test(src), '仍有 execute(args) 不带 exec').toBe(false)
  // catch 必须放行取消（否则取消被吞成假降级）
  const rethrow = (src.match(/kgRethrowIfCancelled\(exec, e\)/g) || []).length
  expect(rethrow, 'catch 缺少取消放行（kgRethrowIfCancelled）').toBeGreaterThanOrEqual(10)
})

test('HOSTC-12b kgRethrowIfCancelled 只在调用方 signal 已中止时抛，不误伤超时', () => {
  const src = hostSrc()
  // 判据是 exec.signal.aborted —— 不是「任何异常都抛」（超时仍须走降级空结果）
  const fn = src.match(/function kgRethrowIfCancelled\(exec: any, e: any\): void \{[\s\S]*?\n\}/)
  expect(fn, '缺 kgRethrowIfCancelled').toBeTruthy()
  expect(/exec\.signal && exec\.signal\.aborted/.test(fn[0]), '放行判据未锚 exec.signal.aborted').toBe(true)
})

/* ══ B/C/D. 行为守卫（真加载 dist/host/index.js）══ */

const PORT = 19876
process.env.KG_PORT = String(PORT)

/** 加载真实产物并收集注册的工具定义（最小 fake ctx，不起宿主） */
async function loadTools() {
  const mod = await import('../../dist/host/index.js')
  const defs = []
  const cleanups = []
  const fakeCtx = {
    tools: { register(d) { defs.push(d); return () => {} } },
    inject(_deps, cb) { try { cb({ get: () => ({ register() { return () => {} } }) }) } catch { /* 桩 */ } ; return () => {} },
    get() { return null },
    effect(fn) { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
  }
  try { mod.apply(fakeCtx) } catch { /* startServer 异步，失败不影响工具注册 */ }
  await new Promise(r => setTimeout(r, 1200))
  return { defs, cleanup: async () => { for (const c of cleanups) { try { c() } catch { /* */ } } await new Promise(r => setTimeout(r, 200)) } }
}

const origFetch = globalThis.fetch

describe('HOSTC-12 工具取消协作（行为级）', () => {
  let loaded
  afterAll(async () => { globalThis.fetch = origFetch; if (loaded) await loaded.cleanup() })

  test('HOSTC-12c 调用方取消后 ~ms 级以 AbortError 收敛（不等 8s 超时）', async () => {
    loaded = await loadTools()
    expect(loaded.defs.length, '应有 6 个工具').toBe(6)
    // 慢网络：只有 abort 才会拒绝（模拟对端迟迟不响应）
    globalThis.fetch = (_url, opts = {}) => new Promise((_resolve, reject) => {
      const sig = opts.signal
      const fail = () => reject(sig.reason || new DOMException('Aborted', 'AbortError'))
      if (sig) { if (sig.aborted) return fail(); sig.addEventListener('abort', fail, { once: true }) }
    })
    const launch = loaded.defs.find(d => d.name === 'kaogong_launch')
    const ac = new AbortController()
    setTimeout(() => ac.abort(new DOMException('caller cancelled', 'AbortError')), 80)
    const t0 = Date.now()
    let err = null
    try { await launch.execute({}, { signal: ac.signal }) } catch (e) { err = e }
    const elapsed = Date.now() - t0
    expect(err, '取消后工具必须抛出（不得把取消吞成正常结果）').toBeTruthy()
    expect(err && err.name, '应为 AbortError').toBe('AbortError')
    // 旧实现要等 8s 超时；新实现应在 abort 后几十 ms 内收敛（阈值给宽：<1500ms）
    expect(elapsed, `取消响应太慢（${elapsed}ms）——信号未真正转发`).toBeLessThan(1500)
  })

  test('HOSTC-12d 不传 exec 时工具仍正常完成（向后兼容老宿主/旧测试）', async () => {
    loaded = loaded || await loadTools()
    globalThis.fetch = async () => ({ json: async () => ({ app: 'dsh-kaogong', version: 'x', views: [], endpoints: [], tools: [] }) })
    const launch = loaded.defs.find(d => d.name === 'kaogong_launch')
    const r = await launch.execute({}, undefined)
    expect(typeof r.text === 'string' && r.text.length > 20, '不传 exec 时工具应正常工作').toBe(true)
  })

  test('HOSTC-12e 降级形状防御：/api/repos 无 summary 时 kaogong_launch 不抛 TypeError', async () => {
    loaded = loaded || await loadTools()
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/api/status')) return { json: async () => ({ app: 'dsh-kaogong', version: 'x', uptimeSec: 1, pid: 1, repoRoot: '/tmp' }) }
      if (u.includes('/api/capabilities')) return { json: async () => ({ plugin: { version: 'x' }, views: [], endpoints: [], tools: [] }) }
      if (u.includes('/api/repos')) return { json: async () => ({ error: '仓库状态暂不可用' }) }   // ← 无 summary
      return { json: async () => ({}) }
    }
    const launch = loaded.defs.find(d => d.name === 'kaogong_launch')
    const r = await launch.execute({}, undefined)
    expect(typeof r.text, '无 summary 的 /api/repos 不得让 kaogong_launch 抛错').toBe('string')
    expect(/状态不可用|summary/.test(r.text), '应如实显示题库状态不可用（不臆造 0/0 为就绪）').toBe(true)
  })
})
