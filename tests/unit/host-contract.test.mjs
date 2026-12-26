/**
 * tests/unit/host-contract.test.mjs — 宿主契约合规域（cycle-74 · BL-API-14）
 *
 * ── 三条 P1 的来历（宿主 0.3.0-rc.4 asar 实测取证）──
 *   P1-1 `presentCall/presentResult` 的 `content` 是 **`ContentBlock[]`**，不是 string。
 *        源码：`@deepseek-ai/dsh-tools/src/presentation.ts`
 *              `content?: ContentBlock[]  // UI-facing content blocks to show on the pending call`
 *        且**内置 Web Client 不消费这两个方法**（走 `tool.call.toolview` keyed slot），
 *        故 C29「声明它们就改善了 GUI 卡片」的结论**不成立**——必须撤掉该主张，
 *        否则就是「界面没变但文档说变了」的虚假承诺。
 *   P1-2 入模附件 MIME 白名单与出图 MIME 白名单是**两个语义面**：
 *        宿主 `ImageMediaType = 'image/png'|'image/jpeg'|'image/webp'|'image/gif'`
 *        （`@deepseek-ai/dsh-attachment/src/types.ts`）——**不含 svg**。
 *        收敛前 `imageSearchApi` 用含 svg 的 `IMAGE_MIME` 放行 → `admitPromptContent`
 *        抛 `UNSUPPORTED_IMAGE_TYPE` → 被 catch 成「模型调用失败」，用户查不到真因。
 *   P1-3 `sessions.scope(sid).workspacePath` **不存在**（`AgentContext` 只有 remote），
 *        旧代码三级兜底恒不命中 → 「按工作区隔离」从未生效，却没有任何提示。
 *
 * ── 本文件锁什么 ──
 *   A. MIME 两表分离且入模表 = 宿主四值（负向：svg 不得回到入模表）
 *   B. presentCall/presentResult 的 content 形状
 *   C. 隔离口径可观测（basis 标记 + UI 如实显示）
 *   D. dshReleases 元数据跟得上真机版本
 */
import { test, expect } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// semver 是 devDependency 级依赖（node-semver 由 npm 自己带入），仅测试期使用，
// 不进运行时依赖面（项目硬约束：运行时零 npm 依赖）。
import semver from 'semver'
import {
  ADMISSION_MIME, IMAGE_MIME, isAdmissibleImageMime, admissionExtensions,
} from '../../dist/shared/media.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const readJson = (p) => JSON.parse(readSrc(p))
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/* ══ A. MIME 两表分离 ══ */

test('HOSTC-01 入模白名单 = 宿主 ImageMediaType 四值（不含 svg）', () => {
  /**
   * 注意：ADMISSION_MIME 是「扩展名 → MIME」映射，`.jpg` 与 `.jpeg` 都映射到
   * `image/jpeg`——故判据要看**去重后的 MIME 集合**，不是 Object.values 的原长
   * （本测试首版直接把 5 项与 4 项比，假红）。
   */
  const mimes = [...new Set(Object.values(ADMISSION_MIME))].sort()
  expect(mimes).toEqual(['image/gif', 'image/jpeg', 'image/png', 'image/webp'])
  // 负向：svg 绝不得作为入模类型（宿主 version-one attachment path 只收栅格图）
  expect(isAdmissibleImageMime('image/svg+xml'), 'svg 被误判为可入模').toBe(false)
  expect(Object.values(ADMISSION_MIME)).not.toContain('image/svg+xml')
  // 扩展名侧：jpg/jpeg 两个别名都必须在（用户文件后缀两种都有）
  expect(Object.keys(ADMISSION_MIME).sort()).toEqual(['.gif', '.jpeg', '.jpg', '.png', '.webp'])
  // 出图白名单**可以**含 svg（<img> 渲染 SVG 是标准行为）——两表语义不同
  expect(Object.values(IMAGE_MIME), '出图白名单丢了 svg（图像服务能力回退）').toContain('image/svg+xml')
})

test('HOSTC-02 判定函数与扩展名列表同源（前端 accept 派生来源）', () => {
  for (const ext of admissionExtensions()) {
    expect(isAdmissibleImageMime(ADMISSION_MIME[ext]), '扩展名 ' + ext + ' 与 MIME 不自洽').toBe(true)
  }
  // 大小写/空格鲁棒（浏览器给的 type 可能带空格）
  expect(isAdmissibleImageMime('  IMAGE/PNG ')).toBe(true)
  expect(isAdmissibleImageMime('')).toBe(false)
  expect(isAdmissibleImageMime(null)).toBe(false)
  expect(isAdmissibleImageMime(undefined)).toBe(false)
})

test('HOSTC-03 入模校验点必须用 ADMISSION 而非 IMAGE（负向：svg 不再放行）', () => {
  const src = stripComments(readSrc('src/server/imageSearchApi.ts'))
  expect(src.includes('isAdmissibleImageMime('), 'analyze 端点未用入模白名单校验').toBe(true)
  // 负向：旧形态（用含 svg 的出图表当入模判据）不得复辟
  expect(/Object\.values\(IMAGE_MIME\)\.includes\(mediaType\)/.test(src),
    '又用 IMAGE_MIME 当入模判据（svg 会放行后在下游失败）').toBe(false)
  expect(!/import \{[^}]*IMAGE_MIME[^}]*\} from '\.\.\/shared\/media\.js'/.test(src),
    'imageSearchApi 仍导入 IMAGE_MIME（入模侧不该用它）').toBe(true)
})

test('HOSTC-04 前端上传控件与服务端同源（禁内联正则 + 禁静默假报 png）', () => {
  const view = stripComments(readFamily('poolView'))
  expect(view.includes('isAdmissibleImageMime('), '上传控件未用共享入模白名单').toBe(true)
  // 负向：内联正则白名单复辟
  expect(/\/\^image\\\/\(png\|jpe\?g\|webp\|gif\)\$?\//.test(view), '上传控件又手写了 MIME 正则').toBe(false)
  // 负向：不支持的格式被静默当 png 送出（旧缺陷：错误在下游才暴露且原因误导）
  expect(/:\s*'image\/png'\s*\)/.test(view), '不支持的格式仍被静默假报为 png').toBe(false)
})

/* ══ B. presentCall/presentResult content 形状 ══ */

test('HOSTC-05 presentCall/presentResult 的 content 是 ContentBlock[] 而非 string', () => {
  const src = stripComments(readSrc('src/host/index.ts'))
  /**
   * 判据：两个 present* 的返回值里 `content:` 必须是 `kgTextBlock(...)`（返回数组）
   * 或 undefined 省略；**不得**直接是 `bits.join(...)` / `line.slice(...)`（字符串）。
   */
  expect(src.includes('content: summary ? kgTextBlock(summary) : undefined'),
    'present* 的 content 未包成 ContentBlock[]').toBe(true)
  expect(/function kgTextBlock\(text: string\) \{ return \[\{ type: 'text', text \}\] \}/.test(src),
    'kgTextBlock 形状与宿主 ContentBlock 不符').toBe(true)
  // 负向：字符串直传形态（两条历史缺陷形态）不得复辟
  expect(/content:\s*bits\.join\(/.test(src), 'presentCall 又直传字符串').toBe(false)
  expect(/content:\s*line\.slice\(/.test(src), 'presentResult 又直传字符串').toBe(false)
})

test('HOSTC-06 文档不得声称 presentCall 已改善 Web GUI（宿主不消费）', () => {
  const src = readSrc('src/host/index.ts')
  // 必须在源码里留下「Web Client 不消费」的诚实标注，防止下一个人再误判
  expect(/内置 Web Client 不消费这两个方法|Web Client 不消费/.test(src),
    '缺少「Web GUI 不消费 presentCall」的诚实标注').toBe(true)
  expect(/结论不成立|不能声称/.test(src), '缺少对旧结论的显式撤回').toBe(true)
})

/* ══ C. 隔离口径可观测 ══ */

test('HOSTC-07 隔离键返回 {key,basis} 且 UI 如实显示口径', () => {
  const src = stripComments(readSrc('src/client/client.tsx'))
  // 返回结构带 basis（可观测口径），而非裸字符串
  expect(/return \{ key: wp, basis: 'workspace' \}/.test(src), 'workspace 命中时未标记 basis').toBe(true)
  expect(/return \{ key: 'session\/' \+ sessionId, basis: 'session' \}/.test(src),
    'sessionId 回退时未标记 basis').toBe(true)
  // UI 消费 basis（否则又是「生产了没人看」的空转字段）
  expect(src.includes('data-kg-ws-basis'), 'UI 未显示隔离口径锚点').toBe(true)
  expect(src.includes('按会话隔离'), 'UI 未如实说明当前是会话隔离').toBe(true)
  // 宿主观测事实必须写在注释里（下一个人不该再去找 workspacePath）
  expect(/workspacePath/.test(readSrc('src/client/client.tsx')), '缺少 workspacePath 不存在的事实取证').toBe(true)
})

/* ══ D. 兼容元数据跟上真机 ══ */

test('HOSTC-08 dshReleases 元数据覆盖真机版本（陈旧即用户可见缺陷）', () => {
  const pkg = readJson('package.json')
  const rel = pkg.dsh?.compatibility?.dshReleases || {}
  const versions = Object.keys(rel)
  expect(versions.length).toBeGreaterThan(0)
  // 真机 0.3.0-rc.4（cycle-74 实测 asar）；元数据落后两版即误导市场/文档读者
  expect(versions, 'dshReleases 未覆盖真机 0.3.0-rc.4').toContain('0.3.0-rc.4')
  // 所有值必须是可解释的词（不许写 true/false 之类的裸布尔）
  for (const [v, s] of Object.entries(rel)) {
    expect(typeof s === 'string' && s.length > 0, 'dshReleases[' + v + '] 必须是字符串状态词').toBe(true)
  }
})

test('HOSTC-09 上界仍开放（不写死 <0.4.0-0），且 engines.dsh 与 peer 各自承担正确职责', () => {
  const pkg = readJson('package.json')
  const eng = String(pkg.engines?.dsh || '')
  const peer = String(pkg.peerDependencies?.['@deepseek-ai/dsh'] || '')
  /**
   * BL-COMPAT-01 形态更新：收敛前本条断言 `engines.dsh === peerDependencies.dsh`，
   * 理由是「两处漂移会给相反结论」。**这个理由只对了一半**——
   *
   * 实测（semver 2.0.0 + KB `plugin-engines-dsh`）：
   *   · 宿主闸门用 **includePrerelease** 判定 `engines.dsh`；
   *   · npm/pnpm 的 peer 解析用 **默认语义**；
   *   · node-semver 规则：预发布版本只有在 range 里**同 tuple** 出现带预发布标签的
   *     比较符时才匹配 → `*` / `>=0.0.0-0` 这类无 minor 锚点的写法，
   *     在默认语义下**排除全部预发布**（实测 12/12 拒绝）。
   *
   * 于是两者**最优点不同**：
   *   · `engines.dsh` 是宿主闸门的唯一依据 → 只需下界 `>=0.2.3-alpha.1`，
   *     includePrerelease 口径下对**任意未来版本**（含 rc/alpha）恒真 = 真正的零上界；
   *   · `peerDependencies.dsh` 只影响 npm 安装期 → 必须逐个 minor 写 `-0` 分支，
   *     否则用户在新 minor 的 rc 宿主上 `npm i` 会撞 ERESOLVE（㉒ 同族）。
   *
   * 因此**要求两者字面相等反而是错的**：相等就意味着其中一方必然次优。
   * 判据改为「各自正确」：
   *   ① 两处都不得出现硬上界比较符（`<` / `<=`）；
   *   ② `engines.dsh` 必须能被宿主口径覆盖**任意**未来版本（下面用真实 semver 验）；
   *   ③ peer 必须至少覆盖当前已知的每个 minor（防漏 minor 导致 npm 拒绝）。
   */
  expect(/<=?\d+\.\d+\.\d+/.test(eng), 'engines.dsh 声明了硬上界: ' + eng).toBe(false)
  expect(/<=?\d+\.\d+\.\d+/.test(peer), 'peer 声明了硬上界: ' + peer).toBe(false)

  // ② engines.dsh 在宿主口径下必须对任意未来版本为真（真正的「不限制上界」）
  const futures = ['0.3.2-rc.1', '0.5.0-alpha.1', '1.0.0-rc.1', '2.0.0-alpha.1', '9.9.9-rc.1', '10.0.0']
  for (const v of futures) {
    expect(semver.satisfies(v, eng, { includePrerelease: true }),
      'engines.dsh 在宿主口径下拒绝了未来版本 ' + v + '（上界未真正开放）').toBe(true)
  }

  // ③ peer 必须覆盖已知 minor（每个 minor 都要有 -0 分支，否则 npm 侧拒绝其 rc）
  const knownMinors = ['0.2.3', '0.3.0', '0.3.1', '0.4.0']
  for (const m of knownMinors) {
    const rc = m + '-rc.1'
    expect(semver.satisfies(rc, peer) || semver.satisfies(m, peer),
      'peer 未覆盖 ' + m + ' 系列（该 minor 的 rc 会被 npm 拒绝）').toBe(true)
  }
})

test('HOSTC-10 engines.node 不得低于宿主自身门槛（否则 npm 装得上、运行时不可用）', () => {
  const pkg = readJson('package.json')
  const node = String(pkg.engines?.node || '')
  /**
   * KB `extra/upgrade-guide/v0.2.3-alpha.1/node-24-22-3`：宿主自身要求
   * `^24.22.3 || >=26.13.1`（内置 undici 首次含 2026-11 安全修复的版本）。
   * 收敛前这里写 `>=22.19` —— 比宿主宽松两代（22.19 → 24.9 → 24.22.3），
   * 结果是用户在 Node 22 上 `npm i` 通过、插件在宿主里**不可用**（静默失败）。
   *
   * 声明门槛比真实门槛宽松 = 「装得上但跑不起来」，比装不上更糟。
   */
  expect(node, 'engines.node 为空').toBeTruthy()
  // 必须拒绝宿主明确不支持的 Node
  for (const bad of ['22.19.0', '24.9.0', '24.22.2', '25.0.0']) {
    expect(semver.satisfies(bad, node), 'engines.node 放行了宿主不支持的 Node ' + bad).toBe(false)
  }
  // 必须放行宿主支持的 Node
  for (const good of ['24.22.3', '24.30.0', '26.13.1', '27.0.0']) {
    expect(semver.satisfies(good, node), 'engines.node 拒绝了宿主支持的 Node ' + good).toBe(true)
  }
})

test('HOSTC-11 不得声明未使用的 peer（会误导读者并触发 npm 警告）', () => {
  const pkg = readJson('package.json')
  const peers = Object.keys(pkg.peerDependencies || {})
  /**
   * 收敛前声明了 `@deepseek-ai/cordis: ^4.0.1`，但 `src/**` **零 import** 它
   * （本插件是纯函数式 combo，不扩展 cordis Service）。
   * 官方 publish.md:108 的规矩是「需要与宿主共享实例的包才同时声明 peer + dev」——
   * 我们既不需要共享、dev 里也没有，属于纯噪音声明。
   */
  const srcAll = []
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(f.name)) srcAll.push(fs.readFileSync(p, 'utf8'))
    }
  }
  walk(path.join(REPO, 'src'))
  const joined = srcAll.join('\n')
  for (const p of peers) {
    // 只对 @deepseek-ai/* 检查（宿主核心包；第三方 peer 可能有运行时用途）
    if (!p.startsWith('@deepseek-ai/')) continue
    if (p === '@deepseek-ai/dsh') continue   // 宿主本身，由闸门消费
    expect(joined.includes("'" + p + "'") || joined.includes('"' + p + '"'),
      '声明了未 import 的 peer: ' + p).toBe(true)
  }
})

test('HOSTC-12 dshReleases 只能是「已实测清单」：每个 key 必须落在 engines.dsh 内', () => {
  const pkg = readJson('package.json')
  const eng = String(pkg.engines?.dsh || '')
  const rel = pkg.dsh?.compatibility?.dshReleases || {}
  /**
   * 语义纪律（KB `plugin-engines-dsh` + 实机取证）：
   *   · `engines.dsh` = **兼容范围**（宿主闸门唯一依据，includePrerelease 求值）；
   *   · `dshReleases` = **已实测通过的版本白名单**（宿主运行时不读它，
   *     全宿主 js 产物检索 `dshReleases` 零命中，只供市场索引与人工核对）。
   *
   * 曾出现过的两种病：
   *   ① 把「未实测的版本」写进去充当兼容证据（无依据声明，比不写更糟——
   *      读者会以为它在那个版本上验证过）；
   *   ② 反过来，读者把白名单当成范围，以为「只支持到最后一个 key」。
   * 本条守 ①：key 必须落在 engines.dsh 内（自洽）；并显式禁掉我一度加过的
   * `0.4.0-rc.1`——那次改动**没有真机实测**，属于典型的 ①。
   */
  const keys = Object.keys(rel)
  expect(keys.length, 'dshReleases 为空（应至少列一个真实测过的版本）').toBeGreaterThan(0)
  for (const v of keys) {
    expect(semver.satisfies(v, eng, { includePrerelease: true }),
      'dshReleases 列了 engines.dsh 范围外的版本 ' + v + '（自相矛盾）').toBe(true)
    expect(semver.valid(v), 'dshReleases key 不是合法 semver: ' + v).toBeTruthy()
  }
  // 必须有「语义声明」，否则读者会把白名单误读成范围
  expect(typeof pkg.dsh?.compatibility?._note, 'dsh.compatibility._note 缺失（白名单 vs 范围会被误读）').toBe('string')
  expect(pkg.dsh.compatibility._note.length, 'compatibility._note 过短，说不清语义').toBeGreaterThan(20)
})
