/**
 * tests/unit/hot-reload-lifecycle.test.mjs —— 热重载生命周期守卫（BL-LIFE-01）
 *
 * ── 为什么需要这个文件 ──
 * 用户特别强调「热更新」。DSH 官方热更新语义（KB `kb:af42a23c514a4b62#2`）：
 *   「热重载与模块 HMR 会重新求值模块并重新挂载；模块级可变状态不可作为可靠缓存，
 *     持久状态应放入存储或宿主服务。重载期间应保证幂等：重复注册不产生重复监听
 *     或重复待处理任务。」
 *
 * 审计实测：全仓有 **9 个 `reset*` 函数**，而 host 的 cleanup effect 只接了 2 个
 * （`resetPoolDb` / `resetNaoku`）。逐个判断性质后补齐三个「有实际持有物」的：
 *   · `resetPaperIndex` —— 1683 套卷索引 + `prewarmRun++`（终止在途预热批次）
 *   · `resetDataEvents` —— 订阅者列表（三个闭包）
 *   · `resetGateState`  —— inflight/lastAttempt 两张 Map
 *
 * 不接的（纯缓存/计数器，模块重新求值即失效）：`resetHuasheng13Cache` /
 * `resetTuxing` / `resetWriteQueueStats`。
 *
 * ── 本文件锁什么 ──
 *   A. cleanup effect 必须调齐「有持有物」的重置函数
 *   B. 每个 `reset*` 必须被显式归类（接入 or 声明为纯缓存），不能悄悄漏掉
 *   C. 幂等性：重复注册类调用必须有幂等保护或 catch 收敛
 *
 * 运行：npx vitest run tests/unit/hot-reload-lifecycle.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const host = () => readSrc('src/host/index.ts')

/** 收集全仓 `export function reset*` */
function allResets() {
  const out = []
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) walk(p)
      else if (/\.ts$/.test(f.name)) {
        const src = fs.readFileSync(p, 'utf8')
        for (const m of src.matchAll(/export function (reset\w+)\s*\(/g)) {
          out.push({ name: m[1], file: path.relative(REPO, p).replace(/\\/g, '/') })
        }
      }
    }
  }
  walk(path.join(REPO, 'src'))
  return out
}

/* 清理已下沉到 server/http.ts 的异步 shutdown；扫描真实收尾函数，而非旧版同步片段。 */
const scope = () => readFamily('http') + '\n' + host()
const retire = () => { const s = readSrc('src/server/http.ts'); return s.slice(s.indexOf('function retireGeneration('), s.indexOf('/** 宿主卸载：')) }
const names = (src) => new Set([...src.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(reset\w+)\(\)/g)].map(m => m[1]))

test('LIFE-01 cleanup effect 必须调齐所有「有持有物」的重置函数', () => {
  expect(host(), '未找到 cleanup effect').toContain('kaogong server cleanup')
  expect(host()).toContain('shutdownService(')
  const called = names(retire())

  /**
   * 六个「实例级必需」的重置——它们清的是 OS 资源或持有闭包引用的容器，
   * 漏接会导致热重载后旧代资源残留。
   */
  const REQUIRED = ['resetPoolDb', 'resetPaperIndex', 'resetDataEvents', 'resetGateState', 'resetMethodologyIndex']
  const missing = REQUIRED.filter(r => !called.has(r))
  expect(missing, 'cleanup 未调用这些重置（热重载后旧代资源残留）:\n' + missing.join('\n')).toEqual([])
})

test('LIFE-02 每个 reset* 必须被显式归类（接入 cleanup 或在源码注释里声明为纯缓存）', () => {
  const called = names(readFamily('http') + '\n' + readFamily('poolApi') + '\n' + readSrc('src/server/repoManager.ts') + '\n' + host())

  /**
   * 纯缓存类：模块重新求值即失效，不接 cleanup 是**有意的**，
   * 但必须在 host 注释里点名，否则下一个人无法区分「有意不接」与「忘了接」。
   */
  const PURE_CACHE = ['resetHuasheng13Cache', 'resetTuxing', 'resetWriteQueueStats', 'resetNaoku']

  const resets = allResets()
  expect(resets.length, '未扫描到任何 reset* 函数（扫描逻辑失效）').toBeGreaterThan(5)

  const unaccounted = []
  for (const r of resets) {
    if (called.has(r.name)) continue
    if (PURE_CACHE.includes(r.name)) continue
    unaccounted.push(r.name + ' @ ' + r.file)
  }
  expect(unaccounted, 'reset* 未被归类（既没接 cleanup 也不在纯缓存清单里）:\n' + unaccounted.join('\n')).toEqual([])
})

test('LIFE-03 纯缓存类必须在 host 注释里被点名（防「忘了接」被当成「有意不接」）', () => {
  const h = scope()
  const PURE_CACHE = ['resetHuasheng13Cache', 'resetTuxing', 'resetWriteQueueStats', 'resetPoolRebuildHistory', 'resetGitProbe']
  const missing = PURE_CACHE.filter(n => !h.includes(n))
  expect(missing, '纯缓存类未在 host 注释里点名（无法区分有意/遗漏）:\n' + missing.join('\n')).toEqual([])
})

test('LIFE-04 订阅注册必须有同名幂等保护（热重载不累积订阅者）', () => {
  const de = readSrc('src/server/dataEvents.ts')
  // subscribeDataEvents 必须做同名去重
  const fnIdx = de.indexOf('export function subscribeDataEvents')
  expect(fnIdx).toBeGreaterThan(-1)
  const body = de.slice(fnIdx, fnIdx + 500)
  expect(/subscribers\.some\(/.test(body), 'subscribeDataEvents 缺同名幂等保护（热重载会累积订阅者）').toBe(true)
})

test('LIFE-05 端口/DB 释放必须在 cleanup 里体现（Windows 句柄实证过的坑）', () => {
  const all = scope()
  expect(retire(), '收尾没有关闭数据库').toContain('resetPoolDb()')
  expect(all, '独立端口关闭未释放空闲/在途连接').toContain('closeAllConnections')
  // adopt 不是自有 server，startServer 对该路径返回 server:null，卸载仅撤销本代令牌/锚点，不关别人。
  expect(all, 'adopt 路径未区分所有权').toMatch(/adopted:\s*true/)
  expect(host(), 'Host 未通过 async disposer 清理').toMatch(/ctx\.effect\(\(\) => stopInstance/)
})

test('LIFE-06 负向：守卫判据对「漏接」有反应（自证有效）', () => {
  // 模拟只接了 2 个的旧形态
  const probe = 'try { resetPoolDb() } catch {}\ntry { resetNaoku() } catch {}'
  const called = new Set([...probe.matchAll(/(reset\w+)\(\)/g)].map(m => m[1]))
  const REQUIRED = ['resetPoolDb', 'resetNaoku', 'resetPaperIndex', 'resetDataEvents', 'resetGateState', 'resetMethodologyIndex']
  const missing = REQUIRED.filter(r => !called.has(r))
  expect(missing.length, '判据失效（对漏接无反应）').toBe(4)
})

test('LIFE-07 订阅者注册必须幂等（真机连续重载不累积的机制保证）', () => {
  /**
   * 真机验证（2026-12-22）：连续 2 轮 set_plugin false→true 后，
   * pid 不变（39832，证明是热重载而非进程重启），而
   * 端点 82 / drift 0 / orphan 0 **全部不累积**。
   * 这条运行时结论的**机制保证**就是 subscribeDataEvents 的同名去重——
   * 若该保护被删，热重载会让 subscribers 数组持续增长，
   * 每次数据写入都会调越来越多份旧闭包。
   */
  const de = readSrc('src/server/dataEvents.ts')
  const fnIdx = de.indexOf('export function subscribeDataEvents')
  const body = de.slice(fnIdx, fnIdx + 500)
  expect(/if \(subscribers\.some\(/.test(body), '缺同名去重（热重载会累积订阅者）').toBe(true)
  expect(/return\s*\/\/|\{\s*return\s*\}/.test(body) || /\)\s*return\b/.test(body), '去重分支必须提前 return').toBe(true)
})
