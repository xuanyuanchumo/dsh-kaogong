#!/usr/bin/env node
/**
 * scripts/bundle-client.mjs — 零依赖构建期 bundler（cycle-13 T-025 / AD-13.1）
 *
 * 背景：T-025 把 src/client/client.ts（原 3362 行、复杂度 677）拆成 8 个真 ESM 模块，
 * tsc 按 module:ESNext 产出多文件 dist/client/*.js；但宿主 Web 组合加载器只认
 * **单文件 combo factory**（window.__ModuleLoader__.load({ id, factory(require){…} })），
 * 裸 ESM import/export 会直接 SyntaxError（R11 事故）。本脚本在 tsc 之后把多文件产物
 * 按依赖拓扑序合并回 dist/client/client.js，宿主契约零变化。
 *
 * 算法：
 *   1. 扫描 dist/client/*.js，从 entry（client.js）递归解析 `import {…} from './x.js'`；
 *   2. DFS 拓扑排序（依赖在前）；检测到循环依赖 → 打印环并 process.exit(1)；
 *   3. 改写：`export function/const/class X` → 剥掉 export 关键字并收集导出名；
 *      `export { A, B }` 列表行删除并收集名；每个非 entry 模块尾部追加
 *      `__kgM('client/<name>', { … })` 登记进微模块注册表；entry 体内联不包裹；
 *   4. import 语句按名去重后改写为 `const { … } = __kgR('client/<dep>')`。关键正确性
 *      约束：合并后所有模块体共享 factory **单一作用域**，而导出名本身就是导出方的
 *      顶层声明（const/function/class）——拓扑序保证「导出方先于导入方」落位，导入名
 *      与既有声明同名时若再发 `const { X } = __kgR(…)` 会直接重复声明 SyntaxError。
 *      因此同名绑定以「先落位的声明」为准（先到先得），import 改写在单作用域合并下
 *      退化为按名去重；注册表保留为模块清单 + 防御性取用口（__kgR 对未登记 id 响亮抛错）；
 *   5. 产出形态：factory 内 = 注册表 → 拓扑序模块体 → entry 体内联（其 factory 外的
 *      import 一并移入体内改写）→ 原 return {inject, apply} → factory/load 收尾原样。
 *
 * 铁律：不重命名任何标识符；不压缩；不删注释（中文注释全保留）；模块体内的
 * require('react') 原样保留（factory 参数 require 经闭包可见，render.test 的
 * requireShim 只认 'react'）；绝不产生行首 `export `/`import `（smoke 组合格式守卫）。
 *
 * cycle-24（v1.19.0 客户端组件化 TSX 重构）：模块发现从「单层平铺」升级为
 * 「递归扫子目录」——src/client/views/（视图组件层）与 src/client/graph/（图谱引擎族）
 * 进入合并范围；模块 id 为相对 dist/client 的 posix 路径（如 client/views/graph-view），
 * 相对导入 `./x.js` / `./views/x.js` / `../graph/x.js` 统一经 resolveSpec 解析。
 * 拓扑序 / 重名防御 / 原子写 / combo 终检语义零变化。
 */
import { readFileSync, writeFileSync, readdirSync, renameSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = join(root, 'dist', 'client')
const distDir = join(root, 'dist')
const entryId = 'client'

/**
 * cycle-60 R5：跨目录值导入白名单。
 * 只把 shared/ 下的**零 IO 纯函数/常量模块**纳入客户端合并：
 *   · shared/kernel  —— L4 纯算法（PageRank 等），消除镜像漂移；
 *   · shared/modules —— 行测六模块名与归一函数（cycle-73 BL-API-13），
 *     消除客户端手抄模块清单导致的**顺序/内容漂移**（练习页与统计页顺序不一致的真实事故）；
 *   · shared/media   —— 图片 MIME 白名单（cycle-74 BL-API-14），客户端上传控件
 *     与服务端入模校验必须同源，否则前端放行的格式服务端会拒（或反之）。
 *   · shared/poolResponse —— 题库业务 HTTP 200 错误/降级/空集的纯投影（零 IO/React），
 *     视图与单测同源，避免靠空数组猜错误或重复响应解释。
 * 白名单而非全 dist 扫描：blast radius 可控，manifest/types/storage 不进客户端 bundle。
 * 模块 id 保持 posix 相对 dist 路径（shared/kernel），与 client/* 前缀天然隔离。
 *
 * ⚠️ 收编纪律：往这里加模块前先确认它**不 import 任何 node:***（否则 fs 会被打进浏览器
 * bundle，SMOKE-KERNEL-01 会红，且宿主里运行时才会崩）。
 */
const EXTRA_MODULES = ['shared/kernel', 'shared/modules', 'shared/media', 'shared/poolResponse']

const read = (p) => readFileSync(p, 'utf-8')
const fail = (msg) => { console.error('[bundle-client] ' + msg); process.exit(1) }

/**
 * 模块名 → 磁盘绝对路径。
 * 从 dist/client 递归发现的名字（含 entry 与依赖解析出的裸名如 graph-analytics）都在 dist/client；
 * 只有白名单 EXTRA_MODULES（shared/*）才在 dist 根。用集合判定而非前缀猜测——
 * cycle-60 R5 实证：按前缀猜会把 client 内的裸名误判到 dist 根（ENOENT）。
 */
function modulePath(name) {
  return EXTRA_MODULES.includes(name) ? join(distDir, name + '.js') : join(clientDir, name + '.js')
}

/* ── 模块发现与依赖解析 ── */

/** 相对导入 spec 正则（单一事实源）：'./x' | './views/x' | '../graph/x' | '../../shared/kernel'。
 *  cycle-60 R5：放宽为可重复 '../' 段，支持 client/graph/*.tsx 值导入 shared/kernel。 */
const IMPORT_RE = /^[ \t]*import \{([^}]*)\} from '((?:\.\.?\/)+[\w-]+(?:\/[\w-]+)*)\.js';?[ \t]*/gm

/** 以模块所在目录为根解析相对导入 spec，返回相对 dist 的 posix 路径（不含 .js）。
 *  手写解析避免 Windows 分隔符混入。 */
function resolveSpec(fromName, spec) {
  const parts = fromName.includes('/') ? fromName.slice(0, fromName.lastIndexOf('/')).split('/') : []
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

function parseModule(name) {
  const src = read(modulePath(name))
  const deps = []
  const importRe = new RegExp(IMPORT_RE.source, IMPORT_RE.flags)
  let m
  while ((m = importRe.exec(src)) !== null) {
    deps.push({ names: m[1].split(',').map(s => s.trim()).filter(Boolean), target: resolveSpec(name, m[2]) })
  }
  return { name, id: 'client/' + name, src, deps }
}

// 收集模块体顶层声明名（缩进恰好 4 空格 = factory 作用域顶层；6 空格及以上属于函数内部）
function topLevelDecls(src) {
  const names = []
  for (const line of src.split('\n')) {
    const indent = (line.match(/^ */) || [''])[0].length
    if (indent !== 0 && indent !== 4) continue
    const m = line.match(/^(?:export )?(?:async )?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/)
    if (m) names.push(m[1])
  }
  return names
}

// export 剥皮：内联前缀去掉 `export `；`export { A, B }` 整行删除；返回改写体 + 导出名
// cycle-29：同时剥 `export async function`（新形态——graph-subgraph 外提引入 async 导出）；
// 收集名用 lookahead 兼容 async：`export async function f` 与 `export function f` 同形。
function collectExports(src) {
  const names = new Set()
  /**
   * cycle-80 BL-SPLIT-02：**再导出（re-export）必须能被正确剥离**。
   *
   * ── 缺陷（2026-12-25 实测）──
   *   拆分 `papers-view.tsx` 时用了标准再导出形态以保证消费方零改动：
   *
   *     export { NativeExamView } from './papers-exam-view.js'
   *
   *   而旧的剥皮正则 `^[ \t]*export \{[^}]*\};?[ \t]*\n?` 只认「到 `}` 为止」，
   *   于是 `from './papers-exam-view.js'` **残留**在合并产物里，变成一行孤立的
   *   `from './papers-exam-view.js';` → 整个 combo 语法错误 / 组件 undefined
   *   → React 报 `Element type is invalid: ... got: undefined`，9 个 render 用例全挂。
   *
   *   更隐蔽的是：**tsc 不报错、assert-combo 也不报错**（它只查行首 import/export 残留），
   *   所以这个坑只有 render 测试能抓到。
   *
   * 修法：把剥皮锚点从 `\}` 扩展到可选的 `from '...'` 尾巴。
   * 同时**不把再导出名计入 names**——名称由被 re-export 的模块自己导出，
   * 这里再收一次会与 `__kgM` 的登记重复（虽然去重后无害，但语义上不对：
   * 本模块不产出该绑定，它只是转发）。
   */
  // ① 再导出：`export { A, B } from '...'` —— 整行删除，且**不**收名字
  const reexportRe = /^[ \t]*export\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?[ \t]*\r?\n?/gm
  const withoutReexport = src.replace(reexportRe, '')
  // ② 本地导出：声明式 + 本地 `export { A, B }`
  for (const m of withoutReexport.matchAll(/^[ \t]*export\s+(?:(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)|\{([^}]*)\})/gm)) {
    if (m[1]) names.add(m[1])
    else for (const n of m[2].split(',').map(s => s.trim()).filter(Boolean)) names.add(n)
  }
  const body = withoutReexport
    .replace(/^[ \t]*export (?=(?:async\s+)?(?:function|class|const|let|var)\s+[A-Za-z_$][\w$]*)/gm, '')
    .replace(/^[ \t]*export \{[^}]*\};?[ \t]*\n?/gm, '')
  return { body, names: [...names] }
}

/* ── 拓扑排序（依赖在前）+ 环检测 ── */
const modules = new Map()
// cycle-24：递归发现 dist/client/**/*.js（含 views/、graph/ 子目录），模块名统一 posix 分隔符
for (const rel of readdirSync(clientDir, { recursive: true })) {
  if (!rel.endsWith('.js')) continue
  const name = rel.split('\\').join('/').slice(0, -3)
  if (name.endsWith('.tmp-' + String(process.pid)) || name.includes('.tmp-')) continue  // 原子写 tmp 产物不参与合并
  modules.set(name, parseModule(name))
}
// cycle-60 R5：追加白名单跨目录模块（shared/kernel），与 client/** 一同参与拓扑排序
for (const name of EXTRA_MODULES) {
  if (!modules.has(name)) {
    try { statSync(modulePath(name)) } catch { fail(`缺少白名单模块 ${modulePath(name)}（先跑 tsc）`) }
    modules.set(name, parseModule(name))
  }
}
if (!modules.has(entryId)) fail('缺少 dist/client/client.js entry')

const order = []
const state = new Map() // 0 未访问 | 1 访问中 | 2 完成
function visit(name, path) {
  const st = state.get(name) || 0
  if (st === 1) {
    const cycle = [...path.slice(path.indexOf(name)), name].join(' → ')
    fail('循环依赖:\n  ' + cycle)
  }
  if (st === 2) return
  state.set(name, 1)
  for (const d of modules.get(name).deps) {
    if (!modules.has(d.target)) fail(`${name} 导入了不存在的模块 ./d.js`.replace('d', d.target))
    visit(d.target, [...path, name])
  }
  state.set(name, 2)
  order.push(name)
}
visit(entryId, [])
if (order[order.length - 1] !== entryId) fail('entry 不在拓扑序末位: ' + order.join(' → '))

/* ── 幂等守卫（cycle-25 缺陷根治）：bundler 的输入必须是 tsc 裸 ESM 产物。
 * 对「上一次合并后的 combo」二次运行会把 __kgM 注册表当模块体再包一层 → 尾部锚点失配。
 * 历史上 npm scripts 总是先 tsc（产物必被重写为裸 ESM）掩盖了此缺陷；
 * smoke 0a 自愈（检出裸 ESM 窗口后重跑 bundler）与手动重跑会踩中。判定依据：
 * 行首 import 是裸 ESM 必有（与 smoke 0a 同判据），combo 产物必无。 ── */
const rawEntrySrc = modules.get(entryId).src
if (!/^import /m.test(rawEntrySrc)) {
  console.log('[bundle-client] 检测到产物已是合并形态（无行首 import）——本次跳过重复合并（幂等）')
  // 终检 + 正常退出：形态守卫复用 assert 语义，保证「跳过」不代表「不验证」
  if (/^export /m.test(rawEntrySrc)) fail('产物含行首 export（异常形态，拒绝静默通过）')
  if (!/window\.__ModuleLoader__\.load\(\{/.test(rawEntrySrc)) fail('产物丢失 load 头（异常形态）')
  process.exit(0)
}

/* ── entry factory 头尾定位（以 entry 现有 factory 头尾为准包裹，不发明新结构） ── */
const entryMod = modules.get(entryId)
const openToken = 'factory(require) {'
const openIdx = entryMod.src.indexOf(openToken)
if (openIdx < 0) fail('entry 缺少 factory(require) { 头')
const tailMatch = /\n[ ]*\},\n\}\);?\n?$/.exec(entryMod.src)
if (!tailMatch) fail('entry 尾部不是预期的 "…},\\n});"（factory 闭合 + load 闭合）')
const head = entryMod.src.slice(0, openIdx + openToken.length)
const entryBody = entryMod.src.slice(openIdx + openToken.length, tailMatch.index)
const tail = entryMod.src.slice(tailMatch.index)

// entry 头部（factory 之外）的顶层 import：剥离并移入 factory 体内改写
const entryImports = []
const headOut = head.replace(new RegExp(IMPORT_RE.source, IMPORT_RE.flags), (_, list, spec) => {
  entryImports.push({ list: list.split(',').map(s => s.trim()).filter(Boolean), target: resolveSpec(entryId, spec) })
  return ''
})

/* ── 全局重名防御：不同模块顶层声明同名 → 合并后必然 SyntaxError，构建期响亮失败 ── */
const declOwner = new Map()
for (const name of order) {
  for (const n of topLevelDecls(collectExports(modules.get(name).src).body)) {
    if (declOwner.has(n) && declOwner.get(n) !== name) {
      fail(`顶层标识符重名: ${n} 同时声明于 ${declOwner.get(n)} 与 ${name}`)
    }
    declOwner.set(n, name)
  }
}

/* ── 组装 ── */
const bound = new Set() // factory 作用域内已落位的绑定名（声明优先，导入按名去重）
// cycle-60 R5：模块 id 不再硬编码 'client/' 前缀（shared/kernel 走白名单进合并）
const moduleId = (name) => EXTRA_MODULES.includes(name) ? name : 'client/' + name
const pick = (list, target) => {
  const need = list.filter(n => !bound.has(n))
  need.forEach(n => bound.add(n))
  return need.length ? `    const { ${need.join(', ')} } = __kgR('${moduleId(target)}')` : null
}
const out = []
out.push('    /* ═══ 微模块注册表（cycle-13 AD-13.1：tsc 多文件产物 → 单 combo 工厂的桥） ═══')
out.push('       __kgM 登记 / __kgR 取用；模块体按依赖拓扑序排列（依赖在前），')
out.push('       合并后共享 factory 单作用域：模块导出名即其顶层声明（同名绑定以声明为准，')
out.push('       import 改写按名去重），__kgR 对未登记 id 响亮抛错绝不静默降级。 ═══ */')
out.push('    const __kg_reg = Object.create(null)')
out.push('    function __kgM(id, ex) { __kg_reg[id] = ex }')
out.push("    function __kgR(id) { if (!(id in __kg_reg)) throw new Error('kaogong bundle 缺模块: ' + id); return __kg_reg[id] }")

for (const name of order) {
  if (name === entryId) continue
  const mod = modules.get(name)
  const collected = collectExports(mod.src)
  if (!collected.names.length) fail(`模块 ${name} 无导出（异常）`)
  let body = collected.body
  const importLines = []
  body = body.replace(new RegExp(IMPORT_RE.source, IMPORT_RE.flags), (_, list, spec) => {
    const line = pick(list.split(',').map(s => s.trim()).filter(Boolean), resolveSpec(name, spec))
    if (line) importLines.push(line)
    return ''
  })
  out.push('')
  out.push(`    /* ════════════ 模块 ${moduleId(name)}（拓扑序依赖在前） ════════════ */`)
  out.push(...importLines)
  out.push(body.replace(/^\n+/, ''))
  out.push(`    __kgM('${moduleId(name)}', { ${collected.names.join(', ')} })`)
  // 本模块顶层声明落位 → 后续模块的同名导入按名去重
  for (const n of topLevelDecls(body)) bound.add(n)
}

/* ── entry 体内联（import 移入体内改写；factory 头尾原样） ── */
out.push('')
out.push('    /* ════════════ 模块 client/client（entry，factory 体原样内联） ════════════ */')
for (const imp of entryImports) {
  const line = pick(imp.list, imp.target)
  if (line) out.push(line)
}
out.push(entryBody.replace(/^\n+/, ''))

const bundle = headOut.replace(/\n+$/, '\n') + '\n' + out.join('\n') + tail + '\n'

/* ── 终检：combo 形态硬约束 ── */
if (/^export /m.test(bundle) || /^import /m.test(bundle)) fail('产物含行首 export/import（combo 格式破坏）')
if (!/window\.__ModuleLoader__\.load\(\{/.test(bundle)) fail('产物丢失 window.__ModuleLoader__.load({ 头')
if (!/return \{\s*inject: \[[^\]]*\],\s*apply\(ctx\)/.test(bundle)) fail('产物丢失 return {inject, apply}')
for (const needle of ["getContext('2d')", 'function relax', 'function step', 'function draw', 'function fit', 'labelBoxes', 'focusNode']) {
  if (!bundle.includes(needle)) fail('产物丢失图谱关键文本: ' + needle)
}
// cycle-60 R5：shared/kernel 必须真合并进 combo（防止白名单失效却静默通过）
if (!bundle.includes("__kgM('shared/kernel'")) fail('shared/kernel 未登记进 combo（跨目录值导入失效）')
for (const needle of ['function pageRank', 'function percentile', 'function ringPush']) {
  if (!bundle.includes(needle)) fail('产物丢失内核关键函数: ' + needle)
}

/* 原子写（cycle-13 教训⑥）：eval-runner 并行预热会同时跑 test∥build，
 * smoke 可能在「tsc 已重写、bundler 未合并」的窗口读产物；tmp+rename 保证
 * 读者要么看到完整旧 combo、要么看到完整新 combo，绝不读到半截文件。
 * tmp 名带 pid：smoke 自愈与 build 子进程的 bundler 可能并发，防同名 tmp 互踩。 */
const tmpOut = join(clientDir, 'client.js.tmp-' + process.pid)
writeFileSync(tmpOut, bundle)
renameSync(tmpOut, join(clientDir, 'client.js'))
const kb = (Buffer.byteLength(bundle) / 1024).toFixed(1)
console.log(`[bundle-client] 已合并 ${order.length} 个模块 → dist/client/client.js（${kb} KB）`)
console.log('[bundle-client] 拓扑序: ' + order.join(' → '))
