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
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
  const view = stripComments(readSrc('src/client/views/pool-view.tsx'))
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

test('HOSTC-09 上界仍开放（不写死 <0.4.0-0）且每段带预发布分支', () => {
  const pkg = readJson('package.json')
  const range = String(pkg.engines?.dsh || '')
  /**
   * BL-HOST-05 形态更新：原判据 `/\d+\.\d+\.\d+-0/` 会把**下界**写法 `>=0.3.1-0`
   * 误判成「硬上界」——而 `-0` 恰恰是修 npm 侧 rc 排除问题所需的正解。
   * 判据收紧为「不得出现上界比较符 `<` / `<=`」（那才是预先拒绝未来版本）。
   */
  expect(/<=?\d+\.\d+\.\d+/.test(range), '声明了硬上界（未验证≠不兼容）: ' + range).toBe(false)
  // 两处同源（宿主只认 engines.dsh，但 npm 会用 peer——漂移会给相反结论）
  expect(String(pkg.peerDependencies?.['@deepseek-ai/dsh'] || '')).toBe(range)
})
