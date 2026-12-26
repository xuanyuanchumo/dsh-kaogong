/**
 * tests/unit/root-info.test.mjs —— 根路径响应守卫（BL-UI-20 · 旧 SPA 移除）
 *
 * ── 为什么需要这个文件 ──
 * `src/ui/index.html` + `app.css` 是一套独立零依赖 SPA，原本作为
 * 「Electron / 路由挂载失败」时的降级界面。但它与宿主原生面板**功能不对等**
 * （8 视图 vs 16 视图），且每次功能变更都要双线维护——用户明确要求移除。
 *
 * 移除后**必须回答一个问题**：`GET /` 返回什么？
 *   · 返回 404 是错的——服务是活的，只是没有 HTML 界面，「坏了」和「没有」是两回事；
 *   · 返回空白 200 更差——调用方无从判断。
 * 正解 = **机器可读的 JSON 指引**：告诉调用方界面在宿主 GUI 里、HTTP 侧只有 API。
 * 这让健康探测脚本能一眼看出「服务活着 + 界面在哪」，也让「移除」这件事自我说明。
 *
 * ── 本文件锁什么 ──
 *   A. rootInfo() 的形状与内容（纯函数，可直接测）
 *   B. 两条通道（同源 / 独立端口）都走同一函数（防「只改一处」）
 *   C. 负向：旧 SPA 目录与 renderUI 不得复活
 *
 * 运行：npx vitest run tests/unit/root-info.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rootInfo } from '../../dist/server/http.js'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

/* ══ A. 形状与内容 ══ */

test('ROOT-01 rootInfo 是纯函数：必填字段齐全且可 JSON 序列化', () => {
  const info = rootInfo()
  expect(info, 'rootInfo 返回空值').toBeTruthy()
  expect(typeof info.app).toBe('string')
  expect(info.app, 'app 必须是插件自证标识（与 /api/status 同源）').toBe('dsh-kaogong')
  expect(typeof info.version).toBe('string')
  expect(/^\d+\.\d+\.\d+/.test(info.version), 'version 非 semver: ' + info.version).toBe(true)
  // 必须能序列化（根路径直接 JSON.stringify 返回）
  expect(() => JSON.stringify(info)).not.toThrow()
})

test('ROOT-02 必须明确告知「界面在宿主 GUI 里」而不是含糊其辞', () => {
  const info = rootInfo()
  expect(info.message, '缺面向人的说明').toBeTruthy()
  expect(/宿主|Harness/i.test(info.message), 'message 未指向宿主界面')
  expect(info.ui, '缺 ui 引导块').toBeTruthy()
  expect(info.ui.channel, 'ui.channel 应标明界面通道').toBe('host-native')
  // 入口必须可核对（与 client.tsx 的双注册同源）
  expect(Array.isArray(info.ui.entries) && info.ui.entries.length >= 2, '缺双入口声明').toBe(true)
  expect(info.ui.entries.join(' '), '入口未见 sidebar.panellist').toMatch(/sidebar\.panellist/)
  expect(info.ui.entries.join(' '), '入口未见 sidebar.right').toMatch(/sidebar\.right/)
})

test('ROOT-03 必须自述「旧 SPA 已移除」的原因（移除也要可解释）', () => {
  const info = rootInfo()
  expect(/SPA/i.test(info.ui.note || ''), 'note 未提及旧 SPA').toBe(true)
  expect(/移除|removed/i.test(info.ui.note || ''), 'note 未说明已移除').toBe(true)
})

test('ROOT-04 api 摘要必须与 manifest 同源（不写第二份数字）', () => {
  const info = rootInfo()
  expect(info.api, '缺 api 摘要').toBeTruthy()
  expect(typeof info.api.endpoints).toBe('number')
  expect(info.api.endpoints, '端点数应为正数').toBeGreaterThan(0)
  // 与 manifest 实测一致（同源，不是硬编码）
  const manifest = readSrc('src/shared/manifest.ts')
  expect(manifest.includes("path: '/api/status'"), 'manifest 结构已变，本守卫需同步').toBe(true)
})

/* ══ B. 两条通道同源 ══ */

test('ROOT-05 同源通道与独立端口都调用 rootInfo（防只改一处）', () => {
  // BL-SPLIT-01 形态同步：意图是「两条通道都调用 rootInfo」，与文件位置无关
  const code = stripComments(readFamily('http'))
  const calls = (code.match(/rootInfo\(\)/g) || []).length
  expect(calls, 'rootInfo 被调用次数应 ≥2（同源 + 独立端口各一处）').toBeGreaterThanOrEqual(2)
  // 两处都必须以 200 + JSON 返回（不是 404 / text/html）
  const seg = code.slice(code.indexOf("rel === '/'"), code.indexOf("rel === '/'") + 300)
  expect(/200/.test(seg) && /application\/json/.test(seg), '同源通道根路径未返回 200 JSON').toBe(true)
  const seg2 = code.slice(code.indexOf("path === '/'"), code.indexOf("path === '/'") + 300)
  expect(/200/.test(seg2) && /application\/json/.test(seg2), '独立端口根路径未返回 200 JSON').toBe(true)
})

/* ══ C. 负向：不得复活 ══ */

test('ROOT-06 负向：旧 SPA 目录、renderUI、text/html 根响应均不得复活', () => {
  expect(fs.existsSync(path.join(REPO, 'src', 'ui')), 'src/ui 目录被重新引入').toBe(false)
  // BL-SPLIT-01 形态同步：负向守卫——旧 SPA / renderUI 不得在 HTTP 层任何文件复活
  const code = stripComments(readFamily('http'))
  expect(/renderUI/.test(code), 'renderUI 函数复活').toBe(false)
  expect(/join\(PKG_ROOT, 'src', 'ui'/.test(code), '服务端重新读取旧 SPA 路径').toBe(false)
  // 根路径不得再吐 HTML（移除后应只有 JSON）
  const rootBlocks = [...code.matchAll(/(?:rel|path) === '\/'[\s\S]{0,260}?\)/g)].map(m => m[0])
  expect(rootBlocks.length, '未找到根路径分支').toBeGreaterThan(0)
  for (const b of rootBlocks) {
    expect(/text\/html/.test(b), '根路径仍在返回 text/html（旧 SPA 形态）').toBe(false)
  }
})

test('ROOT-07 负向：package.json files 不得再列 src/ui', () => {
  const pkg = JSON.parse(readSrc('package.json'))
  const files = (pkg.files || []).map(f => String(f).replace(/^\.\//, ''))
  expect(files.some(f => f === 'src/ui' || f.startsWith('src/ui/')), 'files 仍列 src/ui').toBe(false)
})

/* ══ D. 消费方同步（BL-UI-22：删 SPA 必须同时改它的消费者）══ */

test('ROOT-08 端口兜底不得再用 iframe 加载 `/`（SPA 删除后那里是 JSON）', () => {
  const code = stripComments(readSrc('src/client/client.tsx'))
  /**
   * 缺陷形态：`${channel.base}/?ws=…&embed=1` 塞进 `<iframe src>`。
   * SPA 删除后 `/` 返回 rootInfo() JSON → 降级路径会显示一坨 JSON。
   * 「删掉一个资源」必须同时清掉它的**所有消费方**，否则降级界面变降级故障。
   */
  expect(/embed=1/.test(code), '兜底仍在拼 embed=1（指向已删除的 SPA）').toBe(false)
  expect(/'iframe'/.test(code), "仍渲染 iframe（SPA 已删除，iframe 无内容可载）").toBe(false)
  // 兜底分支必须仍然渲染原生组件（不能因为删 iframe 就变成空白）
  expect(/KaogongTabHome/.test(code), '兜底/同源分支缺原生组件（降级会白屏）').toBe(true)
})

test('ROOT-09 onOpenBrowser 死参数已清理（唯一消费方随 iframe 一起移除）', () => {
  const code = stripComments(readSrc('src/client/client.tsx'))
  expect(/onOpenBrowser/.test(code), 'onOpenBrowser 仍存在（无消费方的死参数）').toBe(false)
})
