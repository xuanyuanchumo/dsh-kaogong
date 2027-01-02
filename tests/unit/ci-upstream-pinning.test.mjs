/**
 * tests/unit/ci-upstream-pinning.test.mjs — BL-DATA-07 上游漂移治理回归
 *
 * 背景：CI 曾按 HEAD 克隆外部题库仓，上游推送即令数据形状断言变红
 * （huasheng13 25→32 篇、naoku 形态变化）。治理：
 *   · question-banks.txt 每行第三列固定已实测 commit SHA；
 *   · CI 按该 SHA 浅取检出（不静默退回 HEAD）；
 *   · huasheng13 测试断言从 META 派生篇数，不再硬编码 25。
 * 本测试钉住三者形态，防回退。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p) => readFileSync(resolve(p), 'utf8')

describe('BL-DATA-07 CI 上游固定与漂移容错', () => {
  it('question-banks.txt 每条有效行均为「目录 HTTPS URL 40位SHA」', () => {
    const rows = read('scripts/ci/question-banks.txt').split(/\r?\n/)
      .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(rows.length).toBe(9)
    for (const row of rows) {
      const parts = row.split(/\s+/)
      expect(parts.length, row + ' 缺固定 SHA 列').toBe(3)
      expect(parts[1], row + ' URL 非 GitHub HTTPS').toMatch(/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+$/)
      expect(parts[2], row + ' SHA 非法').toMatch(/^[0-9a-f]{40}$/)
    }
  })

  it('ci.yml 按固定 SHA fetch 检出且校验 SHA 形状（缺 SHA 才退回 HEAD 克隆）', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci).toMatch(/while read -r dir url sha; do/)
    expect(ci).toMatch(/if \[ -n "\$sha" \]; then/)
    expect(ci).toMatch(/fetch --depth 1 --no-tags --quiet -- "\$url" "\$sha"/)
    expect(ci).toMatch(/case "\$sha" in \*\[!0-9a-fA-F\]\*\)/)
  })

  it('huasheng13 断言不再硬编码 25 篇（改用 META 派生 HUASHENG13_CORPUS_COUNT）', () => {
    for (const f of ['tests/smoke/huasheng13.test.mjs', 'tests/smoke/huasheng13-runtime.test.mjs', 'tests/smoke/huasheng13-runtime2.test.mjs']) {
      const src = read(f)
      expect(src, f + ' 仍硬编码 25').not.toMatch(/\.toBe\(25\)|\.length === 25/)
      expect(src, f + ' 未从 META 派生篇数').toContain('HUASHENG13_CORPUS_COUNT')
    }
  })
})
