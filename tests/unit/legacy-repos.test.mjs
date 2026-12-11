/**
 * tests/unit/legacy-repos.test.mjs — R-A 遗留包内题库探测单测（纯函数，隔离临时目录）
 *
 * 覆盖：无目录/空壳/未知目录不误报 · 已登记仓库计数 · sizeHint 量级 ·
 * 去路文案 · 零迁移副作用（探测前后目录内容深相等）。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let dir = null
let probeLegacyRepos = null

beforeAll(async () => {
  const mod = await import('../../dist/server/dataRoot.js')
  probeLegacyRepos = mod.probeLegacyRepos
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-legacy-repos-'))
})

afterAll(() => {
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }) } catch {}
})

test('RA-01 无目录/空壳/未知目录均不误报（exists=false）', () => {
  const absent = path.join(dir, 'absent')
  expect(probeLegacyRepos(absent, ['gwy-zhenti']).exists).toBe(false)
  fs.mkdirSync(path.join(dir, 'empty'), { recursive: true })
  expect(probeLegacyRepos(path.join(dir, 'empty'), ['gwy-zhenti']).exists).toBe(false)
  fs.mkdirSync(path.join(dir, 'unknown-dir', 'random-repo'), { recursive: true })
  expect(probeLegacyRepos(path.join(dir, 'unknown-dir'), ['gwy-zhenti']).exists).toBe(false)
})

test('RA-02 已登记仓库命中：计数/排序/量级提示/去路文案齐备', () => {
  const root = path.join(dir, 'legacy')
  // gwy-zhenti=626MB / xingcezhenti=341MB（REPOS_META 登记值）
  fs.mkdirSync(path.join(root, 'xingcezhenti'), { recursive: true })
  fs.mkdirSync(path.join(root, 'gwy-zhenti'), { recursive: true })
  fs.mkdirSync(path.join(root, 'not-a-repo'), { recursive: true }) // 未知目录不计数
  const before = fs.readdirSync(root).sort()
  const r = probeLegacyRepos(root, ['gwy-zhenti', 'xingcezhenti', 'huasheng13'])
  expect(r.exists).toBe(true)
  expect(r.count).toBe(2)
  expect(r.repoKeys).toEqual(['gwy-zhenti', 'xingcezhenti'])
  expect(r.sizeHint).toBe('约 967MB')
  expect(r.hint.includes('升级替换包目录会丢失') && r.hint.includes('题库管理')).toBe(true)
  // 零迁移副作用：探测前后目录内容不变
  expect(fs.readdirSync(root).sort()).toEqual(before)
})
