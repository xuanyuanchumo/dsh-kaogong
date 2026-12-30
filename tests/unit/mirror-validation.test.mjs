/**
 * tests/unit/mirror-validation.test.mjs —— 镜像前缀校验 + 测试污染守卫（BL-SEC-06 / BL-TEST-05）
 *
 * ── 为什么需要这个文件（真实事故）──
 * 2026-12-21 在真机截图时发现：题库管理的镜像输入框显示 `https://example-mirror.test/`，
 * 而 `applyMirror()` 会拼出
 *     `https://example-mirror.test//https://github.com/jangviktor-web/GongkaoNaoku.git`
 * ——双重协议头 + 域名不可解析 → **所有 clone / pull 必然失败**，
 * 而 UI 把它显示成「已配置」，用户完全看不出问题。
 *
 * ── 根因是测试污染 ──
 * `tests/smoke/repos.test.mjs` 的 SMOKE-RP-04 备份/还原的是**包内** `data/repos-config.json`，
 * 而 cycle-21 起用户数据已外置到 `~/.dsh/kaogong/`。于是测试写入落到真实用户配置、
 * finally 去还原另一个（通常不存在的）文件 → 假镜像**永久残留**。
 * 这是「改了数据位置却漏改测试写路径」的典型（教训⑫的同族，发生在测试侧）。
 *
 * ── 本文件锁什么 ──
 *   A. 保留域名（.test/.invalid/.example/.localhost/.local）必须在写入侧被拒
 *   B. 双重协议头必须被拒
 *   C. 合法镜像仍可写入、留空仍可清空
 *   D. 静态守卫：测试不得再硬编码包内配置路径
 *
 * 运行：npx vitest run tests/unit/mirror-validation.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/** 复刻写入侧的校验逻辑（与 repoManager 同形），验证判据本身 */
function validateMirror(input) {
  const m = String(input || '').trim().slice(0, 200)
  if (m && !/^https?:\/\/[^\s]+$/.test(m)) return { ok: false, error: 'format' }
  if (m) {
    let host = ''
    try { host = new URL(m).hostname.toLowerCase() } catch { host = '' }
    if (!host) return { ok: false, error: 'unparsable' }
    const RESERVED = ['.test', '.invalid', '.example', '.localhost', '.local']
    if (RESERVED.some(s => host === s.slice(1) || host.endsWith(s))) return { ok: false, error: 'reserved' }
    if (/\/https?:\/\//i.test(m)) return { ok: false, error: 'double-scheme' }
  }
  return { ok: true, value: m }
}

/* ══ A/B. 拒绝非法值 ══ */

test('MIRROR-01 保留域名一律拒绝（.test/.invalid/.example/.localhost/.local）', () => {
  const bad = [
    'https://example-mirror.test/',
    'https://foo.invalid/',
    'https://example.example/',
    'https://example.com.example/',
    'http://mirror.localhost/',
    'https://proxy.local/',
  ]
  for (const u of bad) {
    expect(validateMirror(u).ok, '应拒绝但放行了: ' + u).toBe(false)
  }
})

test('MIRROR-02 双重协议头拒绝（applyMirror 结果被再次传入的征兆）', () => {
  expect(validateMirror('https://gh-proxy.com//https://github.com/a/b.git').ok).toBe(false)
  expect(validateMirror('https://gh-proxy.com/https://github.com/a/b').ok, '单斜杠拼接也应视为畸形').toBe(false)
})

test('MIRROR-03 非 http(s) / 空协议 / 含空白一律拒绝', () => {
  for (const u of ['ftp://x.com/', 'gh-proxy.com/', 'https://', 'https://a b.com/', 'javascript:alert(1)']) {
    expect(validateMirror(u).ok, '应拒绝但放行了: ' + u).toBe(false)
  }
})

/* ══ C. 合法路径不被误伤 ══ */

test('MIRROR-04 合法镜像通过（真实代理域名 + 末尾斜杠可选）', () => {
  for (const u of ['https://gh-proxy.com/', 'https://gh-proxy.com', 'http://127.0.0.1:8080/', 'https://cdn.jsdelivr.net/gh/']) {
    expect(validateMirror(u).ok, '误拒合法值: ' + u).toBe(true)
  }
})

test('MIRROR-05 空值表示直连（必须允许清空）', () => {
  const r = validateMirror('')
  expect(r.ok).toBe(true)
  expect(r.value).toBe('')
})

/* ══ D. 静态守卫 ══ */

test('MIRROR-06 正式镜像验证在独立领域模块，实际调用同样拒绝保留域名/双协议头', async () => {
  const { validateMirrorPrefix } = await import('../../dist/server/githubTransport.js')
  const rvSrc = readSrc('src/server/repoManager.ts')
  expect(rvSrc).toMatch(/validateMirrorPrefix\(/)
  for (const bad of ['https://example-mirror.test/', 'https://foo.invalid/', 'https://proxy.local/']) expect(validateMirrorPrefix(bad).ok, bad).toBe(false)
  for (const bad of ['https://proxy.example/https://github.com/a/b.git', 'https://proxy.example//https://github.com/a/b']) expect(validateMirrorPrefix(bad).ok, bad).toBe(false)
})

test('MIRROR-07 测试不得再硬编码包内 repos-config 路径（污染根因）', () => {
  const t = readSrc('tests/smoke/repos.test.mjs')
  // 负向：不得用包内数据路径做备份/还原目标
  expect(/new URL\('\.\.\/\.\.\/data\/repos-config\.json'/.test(t), '测试仍备份包内路径（会污染真实用户配置）').toBe(false)
  // 正向：必须从 dataRoot 解析真实路径
  expect(/USER_DATA_ROOT/.test(t), '测试未从 dataRoot 取真实配置路径').toBe(true)
})
