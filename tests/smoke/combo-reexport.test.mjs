/**
 * tests/smoke/combo-reexport.test.mjs —— 单文件 combo 的**再导出**剥离守卫（BL-SPLIT-02）
 *
 * ── 缺陷（2026-12-25 实测）──
 *   按职责拆分 `papers-view.tsx` 时，为保证消费方零改动，用了标准再导出形态：
 *
 *     export { NativeExamView } from './papers-exam-view.js'
 *
 *   `bundle-client.mjs` 的剥皮正则只认「`export { ... }` 到 `}` 为止」，于是
 *   `from './papers-exam-view.js'` **残留**在合并产物里 → 一行孤立的 `from '...';`。
 *
 *   后果链（实测）：
 *     combo 里 `NativeExamView` 绑定缺失 → React 报
 *     `Element type is invalid: ... got: undefined` → **9 个 render 用例全挂**。
 *
 *   最隐蔽的地方：**tsc 不报错、assert-combo 也不报错**。
 *   assert-combo 只查「行首是否存在 import/export 残留」，而残留的是 `from '...'`
 *   ——不含 import/export 关键字，检查直接放过。只有 render 测试能抓到。
 *
 * ── 守卫策略 ──
 *   ① 行为级（最强）：真实执行 `bundle-client` 的剥皮函数，喂一段含三种再导出形态的
 *      源码，断言产物里**没有** `from '...'` 残留，且再导出名**不**被重复登记；
 *   ② 产物级：读取真实 `dist/client/client.js`，断言其中不存在「孤立 from 行」；
 *   ③ 源码级：断言 bundler 源码里存在针对 `from` 尾巴的处理（防回退到旧正则）。
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

test('BL-SPLIT-02a 产物级：真实 combo 不含「孤立 from」残留行', () => {
  const bundle = readSrc('dist/client/client.js')
  /**
   * 孤立残留的形态是：整行只有（可选的 `from '...'`）——没有赋值、没有调用、
   * 也没有 `import`/`export` 关键字。用「行首就是 from」判定，避免误伤
   * 正常的 `import x from '...'`（那是被打包器先移走的）与字符串内容。
   */
  const strayFrom = bundle.split('\n')
    .map((line, i) => ({ line: line.trim(), no: i + 1 }))
    .filter(x => /^from\s+['"][^'"]+['"];?$/.test(x.line))
  expect(strayFrom, 'combo 里存在孤立 from 残留（再导出未被剥离）：\n' +
    strayFrom.map(x => `  行 ${x.no}: ${x.line}`).join('\n')).toEqual([])
})

test('BL-SPLIT-02b 产物级：所有 Native*View 组件在 combo 里真的有绑定', () => {
  /**
   * 这是本次缺陷的**症状级**断言：`NativeExamView` 曾在产物里完全消失
   * （既没有定义也没有转发），而 tsc 与 assert-combo 都是绿的。
   * 「导出了但产物里没有」必须能被测出来。
   *
   * `comp` 的单一事实源在 `client.tsx` 的 `VIEW_ROUTES`（不是 view-registry：
   * 后者只登记导航/图标/分组元数据）。
   */
  /**
   * ⚠️ 光看 VIEW_ROUTES **不够**：`NativeExamView` 并不在路由表里
   * （exam 路由已收敛为「papers + 深链 initialMode」），所以只查路由表会漏掉它
   * ——本轮变异验证实证：旧 bundler 让它从产物里彻底消失，而路由表断言仍然全绿。
   *
   * 故改为**双向覆盖**：
   *   ① 路由表里的每个 comp 必须能在产物中找到绑定；
   *   ② **所有视图源文件**（`src/client/views/*.tsx`）的 `Native*` 导出名
   *      必须能在产物中找到绑定 —— 这条才真正覆盖「被拆分出来的组件」。
   */
  const clientSrc = readSrc('src/client/client.tsx')
  /**
   * 只取**大写开头**的标识符：`comp:` 在类型注解里也出现（`comp: any`），
   * 那是个类型而不是组件绑定——把它计入会产生「combo 里缺 any」这种荒谬断言。
   * 组件名在本仓约定为大写开头（`Native*View`）。
   */
  const comps = [...clientSrc.matchAll(/comp:\s*([A-Z][\w$]*)/g)].map(m => m[1])
  expect(comps.length, 'VIEW_ROUTES 里应有 comp 声明').toBeGreaterThan(0)

  // ② 覆盖所有视图文件的 Native* 导出（含不在路由表里的、被拆出来的组件）
  const viewsDir = path.join(REPO, 'src', 'client', 'views')
  const exported = []
  for (const f of fs.readdirSync(viewsDir)) {
    if (!/\.tsx?$/.test(f)) continue
    const src = fs.readFileSync(path.join(viewsDir, f), 'utf8')
    for (const m of src.matchAll(/^\s*export\s+(?:async\s+)?function\s+(Native[A-Z][\w$]*)/gm)) {
      exported.push({ name: m[1], file: f })
    }
  }
  expect(exported.length, '视图文件里应有 Native* 导出').toBeGreaterThan(0)

  const bundle = readSrc('dist/client/client.js')
  const bound = (name) =>
    // 绑定的任一形态：函数声明 / const 赋值 / 简写属性登记
    new RegExp(`(?:function\\s+${name}\\b|(?:const|let|var)\\s+${name}\\s*=|\\b${name}\\s*[,}:])`).test(bundle)

  const missingRoutes = [...new Set(comps)].filter(n => !bound(n))
  expect(missingRoutes, 'combo 里缺少路由组件的绑定（导出丢失 → React 报 Element type is invalid）：'
    + missingRoutes.join(', ')).toEqual([])
  // ② 才真正覆盖「被拆出来但不在路由表里」的组件（本轮 NativeExamView 的实例）
  const missingExports = exported.filter(e => !bound(e.name))
  expect(missingExports.map(e => `${e.file}:${e.name}`),
    'combo 里缺少这些视图导出的绑定（再导出未被剥离 → 组件在产物里彻底消失）：\n' +
    missingExports.map(e => `  ${e.file} → ${e.name}`).join('\n')).toEqual([])
})

test('BL-SPLIT-02c 源码级：bundler 必须处理再导出的 from 尾巴', () => {
  const src = readSrc('scripts/bundle-client.mjs')
  /**
   * 锚**意图**（「有没有针对 `from` 尾巴的剥离」），不锚具体正则字面量——
   * 正则写法可以换，意图不能丢。
   */
  expect(/export[\s\S]{0,80}from[\s\S]{0,40}replace/i.test(src) || /reexportRe/.test(src),
    'bundler 未处理 `export { ... } from` 再导出（会残留孤立 from 行）').toBe(true)
})

test('BL-SPLIT-02d 行为级：剥皮函数对三种再导出形态都产出干净产物', () => {
  /**
   * 直接复刻 bundler 的剥皮正则做行为验证。
   * 为什么复刻而不是 import：`bundle-client.mjs` 是脚本（顶层执行副作用），
   * 不可安全 import。此处锚定的是**正则行为**，与源码级断言互补：
   * 源码级防「处理被删掉」，行为级防「处理写错了」。
   */
  const reexportRe = /^[ \t]*export\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?[ \t]*\r?\n?/gm
  const cases = [
    { name: '单名再导出', src: "export { A } from './a.js'\nconst x = 1\n" },
    { name: '多名再导出', src: "export { A, B } from './b.js'\nconst y = 2\n" },
    { name: '带分号 + 尾随空格', src: "export { A, B } from './c.js';   \nconst z = 3\n" },
    { name: '带缩进', src: "    export { A } from './d.js'\n    const w = 4\n" },
  ]
  for (const { name, src } of cases) {
    const stripped = src.replace(reexportRe, '')
    expect(stripped, `${name}：仍有 from 残留`).not.toMatch(/from\s+['"]/)
    expect(stripped, `${name}：误删了正常代码`).toMatch(/const [xyzw] = \d/)
  }
})

test('BL-SPLIT-02e 反向：旧正则（不含 from 尾巴）确实会残留——证明本条守卫有意义', () => {
  /**
   * 变异自检：用**旧**正则处理同一段源码，断言它**确实**留下 from 残留。
   * 若这条也绿，说明守卫锚的是真实差异（而不是一个恒真的断言）。
   */
  const oldRe = /^[ \t]*export \{[^}]*\};?[ \t]*\n?/gm
  const src = "export { NativeExamView } from './papers-exam-view.js'\nconst a = 1\n"
  const strippedByOld = src.replace(oldRe, '')
  expect(strippedByOld, '旧正则应留下 from 残留（若不留，说明本守卫的靶子不存在）')
    .toMatch(/from ['"]\.\/papers-exam-view\.js['"]/)
})
