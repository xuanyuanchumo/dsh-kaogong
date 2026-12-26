/**
 * tests/unit/kgimg-path-normalize.test.mjs —— /api/kg-img 路径归一守卫（AUDIT-03 · CI 暴露的 POSIX 真缺陷）
 *
 * ── 缺陷（CI run 51938653751 实测：SMOKE-IMG22-04 收到 403）──
 *   池库中 naoku 的内联图占位存的是 `【图:kgimg:///90-图片/公式图/x.webp】`（相对路径带前导 `/`）。
 *   `serveKgImage` 旧判据 `resolve(rel) === rel` 用来拒绝绝对路径；在 **Linux/macOS** 上
 *   `path.resolve('/90-图片/…') === '/90-图片/…'` → 判绝对路径 → **403**；
 *   在 Windows 上 resolve 会补盘符所以不等 → 放行 → 本地全绿、CI 红。
 *   实测池库受影响行：stem 3548 / options 1406 / analysis 8289 / group_material 4068（全为 naoku 源）。
 *
 * ── 修法 ──
 *   httpMedia.ts 新增纯函数 `normalizeKgImageRel(raw)`：
 *     · 剥全部前导 `/`（上游占位风格，归一为相对路径）；
 *     · 拒绝 http(s): 外链、盘符 `C:`、UNC/反斜杠、任何含 `..` 的路径、空串；
 *     · 越界防线不降级：真正包含性校验仍由 `safeImagePath(repoRoot, rel)` 承担（必须仍在 xingcezhenti 内）。
 *
 * 运行：npx vitest run tests/unit/kgimg-path-normalize.test.mjs
 */
import { test, expect } from 'vitest'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { normalizeKgImageRel } from '../../dist/server/http.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/* ══ A. 行为：合法占位形态归一为相对路径 ══ */

test('KGPATH-01 前导斜杠占位（kgimg:///90-图片/…）归一为相对路径，不再被误判绝对路径', () => {
  // 上游真实形态（池库实测）
  expect(normalizeKgImageRel('/90-图片/公式图/formula-1ec85decbc4b2bcd.webp'))
    .toBe('90-图片/公式图/formula-1ec85decbc4b2bcd.webp')
  expect(normalizeKgImageRel('90-图片/题目图/x.png')).toBe('90-图片/题目图/x.png')
  expect(normalizeKgImageRel('///90-图片/题目图/x.png')).toBe('90-图片/题目图/x.png')
})

test('KGPATH-01b 负向：越级/外链/盘符/反斜杠/空值一律拒绝（null）', () => {
  for (const bad of [
    '../../etc/passwd', '90-图片/../../etc/passwd', '..\\..\\windows\\win.ini',
    'http://evil.com/a.png', 'https://evil.com/a.png',
    'C:\\Windows\\win.ini', 'C:/Windows/win.ini',
    '\\\\server\\share\\a.png', '90-图片\\题目图\\x.png',
    '/', '///', '', null, undefined,
  ]) expect(normalizeKgImageRel(bad), '必须拒绝: ' + String(bad)).toBeNull()
})

test('KGPATH-02 旧判据在 POSIX 上必错（回归取证）：posix.resolve(leadingSlash) === 自身', () => {
  // 证明缺陷机制：path.posix.resolve 对前导斜杠返回自身 → 旧 `resolve(rel) === rel` 在 Linux 上 403
  const rel = '/90-图片/公式图/x.webp'
  expect(path.posix.resolve(rel)).toBe(rel)
  // 新判据不再依赖平台语义：归一后永不是绝对路径
  const norm = normalizeKgImageRel(rel)
  expect(norm).toBe('90-图片/公式图/x.webp')
  expect(path.posix.resolve(norm)).not.toBe(norm)
  expect(path.win32.isAbsolute(norm)).toBe(false)
})

/* ══ C. 静态：serveKgImage 不得复活 resolve(rel) === rel 形态 ══ */

test('KGPATH-03 serveKgImage 使用 normalizeKgImageRel，不再用 resolve(rel) === rel 判绝对路径', () => {
  const src = readSrc('src/server/httpMedia.ts')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  expect(/const norm = normalizeKgImageRel\(rawRel\)/.test(code), '未调用 normalizeKgImageRel').toBe(true)
  expect(/resolve\(rel\)\s*===\s*rel/.test(code), 'POSIX 脆弱判据 resolve(rel) === rel 复辟').toBe(false)
  // 越界防线仍在：safeImagePath 包含性校验未丢
  expect(/safeImagePath\(repoRoot, rel\)/.test(code), 'safeImagePath 包含性校验丢失').toBe(true)
  // http.ts 对外再导出（守卫可直测；同源唯一实现）
  expect(readSrc('src/server/http.ts').includes('export { normalizeKgImageRel }')).toBe(true)
})
