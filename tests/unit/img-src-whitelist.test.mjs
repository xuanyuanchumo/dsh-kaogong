/**
 * tests/unit/img-src-whitelist.test.mjs —— 图片 src 协议白名单守卫（BL-SEC-07 · AUDIT-02）
 *
 * ── 缺口 ──
 *   客户端两处 Markdown 渲染器把 `![alt](src)` 的 src 原样放进 `<img src>`：
 *     · src/client/components/primitives/RichText.tsx（题目富文本）
 *     · src/client/views/huasheng13-md.tsx（方法论 Markdown）
 *   React 不会执行 javascript: 伪协议（不是 innerHTML，无 XSS），但未受约束的 src
 *   仍可让页面加载任意外部 URL（追踪像素 / 外部资源），与「纯本地离线」定位不符。
 *
 * ── 修法 ──
 *   shared/media.ts 新增 `kgIsSafeImageSrc`（跨端唯一事实源，与 IMAGE_MIME 同处）：
 *   允许 kgimg:// · http(s):// · data:image/<位图或 svg> · 相对/同源路径；
 *   拒绝 javascript:/vbscript:/data:text/html/blob/file、协议相对外链 //evil、反斜杠伪装，
 *   判据先剥空白与控制字符（防 `java\tscript:` 绕过）。
 *   RichText 与 hs13Inline 对拒绝的 src 不生成 <img>，原样当文本保留。
 *
 * 运行：npx vitest run tests/unit/img-src-whitelist.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kgIsSafeImageSrc } from '../../dist/shared/media.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/* ══ A. 行为：白名单判定 ══ */

test('SEC-IMGSRC-01 允许真实出站形态：kgimg://、http(s)、data:image、同源/相对路径', () => {
  for (const ok of [
    'kgimg://90-图片/题目图/x.png',
    'http://127.0.0.1:8400/api/paper-img?id=1&p=a.png',
    'https://example.com/a.png',
    '/kaogong/api/kg-img?p=90-%E9%A2%98.png',
    '/api/paper-img?id=1&p=a.png',
    'assets-229/x.png',
    './img/a.png',
    '../img/a.png',
    'data:image/png;base64,iVBORw0KGgo=',
    'data:image/svg+xml;base64,PHN2Zz4=',
    '  https://example.com/a.png  ',
  ]) expect(kgIsSafeImageSrc(ok), '应放行: ' + ok).toBe(true)
})

test('SEC-IMGSRC-02 拒绝伪协议 / 外链协议相对 / 反斜杠伪装 / 非图片 data:', () => {
  for (const bad of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '  javascript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml<script>',
    'blob:https://evil.com/123',
    'file:///etc/passwd',
    '//evil.com/a.png',
    '///evil.com/a.png',
    '\\\\evil.com\\a.png',
    '/\\evil.com/a.png',
    '\\/evil.com/a.png',
    '',
    null,
    undefined,
  ]) expect(kgIsSafeImageSrc(bad), '必须拒绝: ' + String(bad)).toBe(false)
})

/* ══ B. 静态：两处渲染器都消费唯一事实源 ══ */

test('SEC-IMGSRC-03 RichText 与 hs13Inline 都必须调用 kgIsSafeImageSrc（不得各自手写判据）', () => {
  const rich = readSrc('src/client/components/primitives/RichText.tsx')
  expect(/import \{ kgIsSafeImageSrc \} from '\.\.\/\.\.\/\.\.\/shared\/media\.js'/.test(rich), 'RichText 未从 shared/media 引入白名单').toBe(true)
  expect(/if \(!kgIsSafeImageSrc\(m\[2\]\)\)/.test(rich), 'RichText 未在生成 <img> 前判白名单').toBe(true)
  const md = readSrc('src/client/views/huasheng13-md.tsx')
  expect(/import \{ kgIsSafeImageSrc \} from '\.\.\/\.\.\/shared\/media\.js'/.test(md), 'huasheng13-md 未从 shared/media 引入白名单').toBe(true)
  expect(/if \(!kgIsSafeImageSrc\(m\[2\]\)\)/.test(md), 'hs13Inline 未在生成 <img> 前判白名单').toBe(true)
  // 单一事实源：函数定义只在 shared/media.ts
  const defs = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name) && readSrc(path.relative(REPO, p).replace(/\\/g, '/')).includes('export function kgIsSafeImageSrc')) defs.push(p) } }
  walk(path.join(REPO, 'src'))
  expect(defs.length, 'kgIsSafeImageSrc 应有且仅有一处定义').toBe(1)
})
