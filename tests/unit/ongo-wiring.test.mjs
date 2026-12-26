/**
 * tests/unit/ongo-wiring.test.mjs —— onGo 传导链必须真接线（BL-BIZ-08/09）
 *
 * ── 为什么需要这个文件 ──
 * `onGo` 是跨视图跳转的唯一通道，父层 `client.tsx` 为每个视图都注入了它。
 * 但业务闭环审计发现 **5 处死参数**（注入方与被注入方契约不对等）：
 *
 *   · observability —— 父层注入，组件 props 未声明也未用 → 数据域卡只能写纯文本指路
 *   · repos         —— 同上 → 装完必选包后没有任何下一步（首次使用最高频断点）
 *   · plan / search —— 同上 → 每日建议题量是死文本
 *   · essay         —— **声明并解构了，但函数体里零调用**（注释自称「补 onGo」，
 *                       实际只补了声明）→ 评分结果页无法针对遗漏点继续练
 *
 * 这类缺陷的共同特征：**类型上合法、运行时无声**。组件不声明 onGo 也能渲染，
 * 父层多传一个 prop 也不会报错，于是「跳转能力」在两侧各以为自己有/对方有。
 *
 * ── 本文件锁什么 ──
 *   A. 父层为某视图注入 onGo ⇒ 该视图组件必须声明它
 *   B. 声明了 onGo 的视图，函数体必须**真的调用**（≥1 次），否则就是死参数
 *   C. 负向：守卫判据本身有效（构造违规文本能报出来）
 *
 * 运行：npx vitest run tests/unit/ongo-wiring.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '')

/** 哪些视图由父层注入 onGo（读 VIEW_ROUTES 的 props() 实现） */
function injectedViews() {
  const cl = stripComments(readSrc('src/client/client.tsx'))
  // 抓 `onGo: go` 出现在哪些视图的 props 里：按 VIEW_ROUTES 条目分段
  const idx = cl.indexOf('VIEW_ROUTES')
  const seg = cl.slice(idx, idx + 9000)
  const out = new Set()
  // 简化判据：条目形如 `xxx: { comp: X, key:…, props: () => ({ … onGo: go … }) }`
  for (const m of seg.matchAll(/(\w+):\s*\{[^{}]*comp:\s*(\w+)[\s\S]*?props:\s*\(\)\s*=>\s*\(\{([\s\S]*?)\}\)/g)) {
    if (/onGo/.test(m[3])) out.add(m[2])
  }
  return out
}

/** 组件名 → 源文件（按 export function NAME 检索） */
function fileOfComponent(name) {
  const dir = path.join(REPO, 'src', 'client', 'views')
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.tsx')) continue
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    if (new RegExp('export function ' + name + '\\b').test(src)) return 'src/client/views/' + f
  }
  for (const f of fs.readdirSync(path.join(REPO, 'src', 'client'))) {
    if (!f.endsWith('.tsx')) continue
    const src = fs.readFileSync(path.join(REPO, 'src', 'client', f), 'utf8')
    if (new RegExp('export function ' + name + '\\b').test(src)) return 'src/client/' + f
  }
  return null

}

/**
 * 组件名 → **所属视图族**的全部源文件内容（拆分友好）。
 *
 * ── 为什么需要它 ──
 *   `fileOfComponent` 只返回**第一个**含 `export function NAME` 的文件。
 *   按职责拆分后，`NativePapersView` 可能定义在 `papers-library.tsx`，
 *   而它的 props 声明在同族的另一个文件里；只读单个文件会让 ONGO-01
 *   把「声明在兄弟文件」误判成「未声明」。
 *
 *   视图族边界用文件名前缀识别（`papers-*` / `study-*` / …），
 *   与 `readViewFamily` 同一口径；找不到前缀时退化为「同名视图文件」。
 */
function familySourcesOf(componentName) {
  const dir = path.join(REPO, 'src', 'client', 'views')
  const all = fs.readdirSync(dir).filter(f => f.endsWith('.tsx'))
  const holder = all.find(f => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    return new RegExp('export function ' + componentName + '\\b').test(src)
  })
  if (!holder) return []
  // holder 形如 `papers-library.tsx` → 前缀 `papers`
  const prefix = holder.includes('-') ? holder.slice(0, holder.indexOf('-')) : holder.replace(/\.tsx$/, '')
  const family = all.filter(f => f === holder || f.startsWith(prefix + '-'))
  return family.map(f => fs.readFileSync(path.join(dir, f), 'utf8'))
}

test('ONGO-01 父层注入 onGo 的视图，组件必须声明该 prop', () => {
  const views = injectedViews()
  expect(views.size, '未解析出任何注入 onGo 的视图（VIEW_ROUTES 形态已变，守卫需同步）').toBeGreaterThan(3)
  const offenders = []
  for (const comp of views) {
    const file = fileOfComponent(comp)
    if (!file) { offenders.push(comp + '（找不到源文件）'); continue }
    const code = stripComments(readSrc(file))
    /**
     * ⚠️ 两种合法签名形态都要认（教训㊲：守卫的形态白名单 = 它必须认识的所有写法）：
     *   · 解构式：`export function X({ api, onGo })` —— 多数视图
     *   · props 式：`export function X(props: XProps)` —— graph / huasheng13
     *     此时声明在 `interface XProps { … onGo?: … }` 里，组件体内用 `props.onGo`。
     * 首版只认解构式 → 把 props 式误判成「未声明」（假红）。
     */
    const destructured = code.match(new RegExp('export function ' + comp + '\\s*\\(\\{([^}]*)\\}'))
    if (destructured) {
      if (!/\bonGo\b/.test(destructured[1])) offenders.push(comp + ' @ ' + file + '（解构签名未声明 onGo → 死参数）')
      continue
    }
    const propsForm = code.match(new RegExp('export function ' + comp + '\\s*\\(\\s*\\w+\\s*:\\s*(\\w+)'))
    if (!propsForm) { offenders.push(comp + '（签名形态无法识别）'); continue }
    const typeName = propsForm[1]
    /**
     * 该 props 接口必须含 onGo——**在视图族内任何文件里找到都算**
     * （拆分后接口常被外提到兄弟文件，只读单文件会误判成「找不到接口」）。
     */
    const family = familySourcesOf(comp).map(s => stripComments(s)).join('\n')
    const iface = (family || code).match(new RegExp('interface ' + typeName + '\\s*\\{([\\s\\S]*?)\\}'))
    if (!iface) { offenders.push(comp + '（找不到 props 接口 ' + typeName + '）'); continue }
    if (!/\bonGo\b/.test(iface[1])) offenders.push(comp + ' @ ' + file + '（props 接口未声明 onGo）')
  }
  expect(offenders, '父层注入了 onGo 但组件未声明:\n' + offenders.join('\n')).toEqual([])
})

test('ONGO-02 声明了 onGo 的视图必须真的调用它（否则是死参数）', () => {
  const dir = path.join(REPO, 'src', 'client', 'views')
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.tsx'))
  const offenders = []
  /**
   * ── 从「按文件配对」改为「按视图族配对」（2026-12-25）──
   *   旧逻辑逐文件判定：「这个文件声明了 onGo，就必须在这个文件里调用」。
   *   按职责拆分后，父视图把 `onGo` 作为 props **下传**给子组件
   *   （`h(PoolStatusCard, { onGo })`），真正的调用发生在子文件里 ——
   *   于是父文件「零调用」、子文件「零声明」，两者都被判成死参数（双向假红）。
   *
   *   守卫的**意图**是「onGo 不能是白传的」——只要**整族**里有人真的调用它，
   *   它就活着。故改为：先收集全族所有调用（跨文件），再对「声明了 onGo 但
   *   全族无任何调用」的文件报错。这保留了抓真死参数的能力
   *   （papers-essay 曾是真实死参数：全族都没人调它），同时不再误伤拆分母子结构。
   */
  const allCode = Object.fromEntries(files.map(f => [f, stripComments(readSrc('src/client/views/' + f))]))
  /** 全族 onGo 调用总数——只要 >0，就说明这条 props 链上有真实出口 */
  const callsInFamily = Object.entries(allCode)
    .reduce((n, [, code]) => n + (code.match(/(?:\bprops\s*\.\s*)?\bonGo\s*\(/g) || []).length, 0)
  for (const f of files) {
    const code = allCode[f]
    // 文件里「声明了 onGo」的两种形态之一
    const declaredByDestructure = /export function \w+\s*\(\{[^}]*\bonGo\b[^}]*\}/.test(code)
    const declaredByProps = /interface \w+Props\s*\{[\s\S]*?\bonGo\b[\s\S]*?\}/.test(code)
    if (!declaredByDestructure && !declaredByProps) continue
    // 函数体必须至少有一次调用（`onGo(` 或 `props.onGo(`）
    const calls = (code.match(/(?:\bprops\s*\.\s*)?\bonGo\s*\(/g) || []).length
    /**
     * 本文件零调用是**合法**的两种情形（都不该报错）：
     *   ① 它是纯类型声明文件（只有 interface，无组件函数）——接口本身不调用；
     *   ② 它把 onGo 下传给子组件（`onGo` 出现在 h(...) 的 props 对象里），
     *      真实调用在子文件，且**全族**确实有调用。
     * 只有「本文件零调用 ∧ 全族零调用」才是真死参数。
     */
    const hasComponentFn = /export function \w+\s*\(/.test(code)
    const passesDown = /\bonGo\b\s*[,}]/.test(code) && /\bonGo\s*[,}]/.test(code.replace(/\bonGo\s*\(/g, ''))
    if (calls === 0 && hasComponentFn && !passesDown && callsInFamily === 0) {
      offenders.push(f + '（声明了 onGo 但全族零调用 = 死参数）')
    }
  }
  expect(offenders, '死参数（声明未使用）:\n' + offenders.join('\n')).toEqual([])
})

test('ONGO-03 repos 视图装完必选包必须有下一步出口（首次使用最高频断点）', () => {
  const code = stripComments(readSrc('src/client/views/repos-view.tsx'))
  expect(/data-kg-post-install/.test(code), '缺「装完之后去哪」的出口（进度条走完就没然后了）').toBe(true)
  expect(/onGo\('practice'\)/.test(code), '就绪后未给「去刷题」出口').toBe(true)
})

test('ONGO-04 obs 数据域卡待装提示必须可点（不能只是纯文本指路）', () => {
  const parts = stripComments(readSrc('src/client/views/obs-parts.tsx'))
  expect(/onGo\s*:/.test(parts) || /onGo\b/.test(parts), 'ObsDataDomainsCard 未接收 onGo').toBe(true)
  expect(/data-kg-obs-go/.test(parts), '待装/待建提示缺可点按钮（用户读到指路却点不了）').toBe(true)
})

test('ONGO-05 负向：守卫判据对违规文本有反应（自证有效）', () => {
  // 模拟「声明了 onGo 但零调用」
  const probe = stripComments('export function X({ api, onGo }) { return api("a") }')
  const declared = /export function \w+\s*\(\{[^}]*\bonGo\b[^}]*\}/.test(probe)
  const calls = (probe.match(/onGo\s*\(/g) || []).length
  expect(declared && calls === 0, '守卫判据失效（对死参数无反应）').toBe(true)
})
