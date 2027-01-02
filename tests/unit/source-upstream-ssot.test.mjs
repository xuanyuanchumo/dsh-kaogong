/**
 * tests/unit/source-upstream-ssot.test.mjs — 摄入源上游地址单一事实源回归
 *
 * 回归缺陷：poolSources.ts 曾为 naoku / xingcezhenti 硬编码与 REPOS_META 不一致的
 * 上游地址（Hongyy177/GongkaoNaoku、HuangJunJie/xingcezhenti），并原样进入
 * registrySnapshot（/api/pool/status.registry[].upstream）与 naoku_source_url 元数据。
 * 现统一从 REPOS_META 派生；本测试钉住「不再出现第二份上游地址字面量」。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { REPOS_META } from '../../dist/shared/manifest.js'
import { SOURCE_REGISTRY, registrySnapshot } from '../../dist/adapters/poolSources.js'

const read = (p) => readFileSync(resolve(p), 'utf8')

describe('poolSources upstream 与 REPOS_META 同源', () => {
  it('naoku/xingcezhenti 不再硬编码与 REPOS_META 不一致的上游地址', () => {
    for (const p of ['src/adapters/poolSources.ts', 'src/adapters/poolSourceImpls.ts']) {
      const src = read(p)
      expect(src, p + ' 仍保留失效上游字面量').not.toMatch(/Hongyy177|HuangJunJie/)
    }
  })

  it('registrySnapshot 的 naoku/xingcezhenti upstream 与 REPOS_META 逐字一致', () => {
    const snap = registrySnapshot({ repoRoot: '/nonexistent-repos', dataDir: '/nonexistent-data' })
    const byId = Object.fromEntries(snap.map((s) => [s.id, s]))
    expect(byId.naoku.upstream).toBe(REPOS_META.GongkaoNaoku.upstream)
    expect(byId.xingcezhenti.upstream).toBe(REPOS_META.xingcezhenti.upstream)
    expect(byId.huasheng13.upstream).toBe(REPOS_META.huasheng13.upstream)
    expect(byId.naoku.upstream.startsWith('https://github.com/')).toBe(true)
    expect(byId.xingcezhenti.upstream.startsWith('https://github.com/')).toBe(true)
  })

  it('naoku/xingcezhenti/huasheng13 的 registry upstream 均为 canonical GitHub HTTPS 仓库', () => {
    const snap = registrySnapshot({ repoRoot: '/nonexistent-repos', dataDir: '/nonexistent-data' })
    for (const id of ['naoku', 'xingcezhenti', 'huasheng13']) {
      const s = snap.find((x) => x.id === id)
      expect(s, id + ' 未注册').toBeTruthy()
      expect(s.upstream).toMatch(/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+$/)
    }
  })
})
