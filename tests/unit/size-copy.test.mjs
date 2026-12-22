/**
 * tests/unit/size-copy.test.mjs —— 体积文案不得硬编码守卫（BL-UI-21）
 *
 * ── 为什么需要这个文件 ──
 * 本项目已有明确纪律（cycle-18 / R22）：「合计体积不得写死」，因为必选集随版本会变
 * （新增 huasheng13、kaogong-skill 降为推荐……），硬编码必然漂移成谎报。
 *
 * 但 2026-12-21 真机截图暴露**同一文件内两处口径自相矛盾**：
 *   · `repos-view.tsx:320` 的注释说「不再写死合计约 363MB，各仓库体积在分级卡片逐条显示」；
 *   · 而 `GROUP_META.required.tip`（同文件第 22 行）仍写着「（约 363MB）」。
 * 实测：必选三条实际是 336KB + 341MB + 19MB ≈ 360MB，且「约 363MB」与逐条相加对不上。
 *
 * ── 本文件锁什么 ──
 *   A. 客户端**不得**出现「合计体积」类硬编码文案（单仓体积来自 REPOS_META，可保留）
 *   B. 分组 tip 只描述依赖关系，不携带数字
 *   C. 负向：注释类说明（解释为什么改）不算违规——须先剥注释
 *
 * 运行：npx vitest run tests/unit/size-copy.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
/** 剥注释：解释「为什么不再写死」的注释本身含数字，不剥会假红（AUTH-01 同款纪律） */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '')

/** 收集某个视图文件里所有「字符串字面量中包含体积单位」的片段 */
function sizeLiterals(file) {
  const code = stripComments(readSrc(file))
  const out = []
  // 单引号 / 双引号 / 反引号字符串
  for (const m of code.matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/g)) {
    const s = m[1] ?? m[2] ?? m[3] ?? ''
    if (/\d+\s*(MB|GB|KB)/i.test(s)) out.push(s)
  }
  return out
}

test('SIZECOPY-01 客户端不得出现「合计体积」硬编码文案', () => {
  const files = [
    'src/client/views/repos-view.tsx',
    'src/client/views/pool-view.tsx',
    'src/client/views/obs-view.tsx',
    'src/client/views/study-view.tsx',
  ]
  const offenders = []
  for (const f of files) {
    for (const s of sizeLiterals(f)) {
      // 允许「约 X」出现在解释性语境？不允许——文案一律不得带硬编码体积
      offenders.push(f + ' → ' + s.slice(0, 90))
    }
  }
  expect(offenders, '客户端仍硬编码体积文案（会随版本漂移成谎报）:\n' + offenders.join('\n')).toEqual([])
})

test('SIZECOPY-02 分组 tip 只描述依赖关系，不携带数字', () => {
  const src = stripComments(readSrc('src/client/views/repos-view.tsx'))
  /**
   * 锚点说明：分组元数据是**内联对象字面量**（`required: { label, tip }`），
   * 不是具名常量 `GROUP_META`——首版守卫按后者找，恒找不到（守卫锚点必须对准真实形态）。
   * 判据改为直接取三条 `tier: { … tip: '…' }` 行。
   */
  const tipLines = [...src.matchAll(/^\s*(required|recommended|optional):\s*\{[^}]*tip:\s*'([^']*)'/gm)]
  expect(tipLines.length, '未找到分组 tip 定义（形态已变，守卫需同步）').toBeGreaterThanOrEqual(3)
  const withDigits = tipLines.filter(m => /\d/.test(m[2]))
  expect(withDigits.map(m => m[1] + ': ' + m[2]), '分组 tip 仍含数字（体积/数量硬编码）').toEqual([])
  // 但必须仍描述依赖（不能为了去掉数字把信息也删了）
  expect(tipLines.some(m => /依赖|硬依赖/.test(m[2])), '分组 tip 丢了依赖关系说明').toBe(true)
})

test('SIZECOPY-03 单仓体积仍来自 REPOS_META（单一事实源，不得在客户端复制）', () => {
  const manifest = readSrc('src/shared/manifest.ts')
  expect(/size:\s*'\d+MB'/.test(manifest), 'REPOS_META 缺 size 字段（单仓体积事实源）').toBe(true)
  const reposView = stripComments(readSrc('src/client/views/repos-view.tsx'))
  // 客户端不得自己维护 id→体积 映射
  expect(/size:\s*'\d+MB'/.test(reposView), '客户端复制了单仓体积（第二事实源）').toBe(false)
})

test('SIZECOPY-04 负向：剥注释后仍能抓到注入的违规文案（守卫自证有效）', () => {
  // 用同一套判据跑一段「含违规」的合成文本，证明守卫不是恒真
  const probe = stripComments(`const tip = '核心依赖（约 363MB）'`)
  const hit = [...probe.matchAll(/'([^']*)'/g)].map(m => m[1]).filter(s => /\d+\s*(MB|GB|KB)/i.test(s))
  expect(hit.length, '守卫判据失效（对违规文本无反应）').toBe(1)
})
