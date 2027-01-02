/**
 * tests/unit/paper-snapshot-root.test.mjs — 真题卷索引快照归属回归（BL-DATA-17）
 *
 * 根因（CI 实证）：paperData.INDEX_FILE() 固定为 process.cwd()/data/.paper-index.json，
 * 读取旧快照时只验 schemaVersion/total，不验快照属于哪个 repoRoot：
 *   · CI build-pool 写真实题库快照后，domain-ingest-worker 的 tmp 夹具仓库命中真实快照
 *     → loadPaper(临时根) 全失败 → 0 行入库（r.ready=false）。
 *   · 本地 tmp 夹具快照（total=1，root 缺失）反而污染真实题库根 → 全新建池缺 gwy-zhenti。
 * 修复：快照带 root 字段；读取时 root 必须等于 resolve(repoRoot)，否则重建。
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dirs = []
afterEach(() => {
  for (const d of dirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
})

function scratch(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d
}
function makePaperRepo(root, n) {
  const dir = path.join(root, 'gwy-zhenti', '省考', '测试省', '2026')
  fs.mkdirSync(dir, { recursive: true })
  const md = '---\n考试: 省考\n地区: 测试省\n年份: 2026\n科目: 申论\n卷型: 测试卷\n---\n# 测试卷\n<!-- gwy:overview:start -->1 题 · 图片 0 处<!-- gwy:overview:end -->\n## 给定材料\n### 材料 1\n材料。\n## 题目\n### 第 1 题\n**请归纳要点。**\n<details><summary>第 1 题 · 答案与解析</summary>\n**参考答案**\n要点。\n**解析**\n解析。\n</details>\n'
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(dir, `申论-测试卷${i}.md`), md)
}

describe('真题卷快照归属校验（BL-DATA-17）', () => {
  it('快照写入 root 归属；不同 repoRoot 不命中他人快照，必须现场重建', async () => {
    const oldCwd = process.cwd()
    const cwd = scratch('kg-paper-root-cwd-')
    const repoA = scratch('kg-paper-root-a-')
    const repoB = scratch('kg-paper-root-b-')
    makePaperRepo(repoA, 2)
    makePaperRepo(repoB, 3)
    const paper = await import('../../dist/adapters/paperData.js')
    try {
      process.chdir(cwd)
      // 引入新模块实例（query 击穿进程内缓存）
      const mA = await import('../../dist/adapters/paperData.js?rootA')
      const idxA = mA.buildPaperIndex(repoA)
      expect(idxA.total).toBe(2)
      expect(typeof idxA.root).toBe('string')
      expect(path.resolve(idxA.root)).toBe(path.resolve(repoA))
      // 同根二次构建走快照命中
      const mA2 = await import('../../dist/adapters/paperData.js?rootA2')
      expect(mA2.buildPaperIndex(repoA).total).toBe(2)
      // 不同根不得复用 A 的快照（旧实现返回 total=2 的 A 卷列表 → 临时夹具摄入全失败）
      const mB = await import('../../dist/adapters/paperData.js?rootB')
      const idxB = mB.buildPaperIndex(repoB)
      expect(idxB.total, 'B 根错误复用了 A 根快照').toBe(3)
      expect(path.resolve(idxB.root)).toBe(path.resolve(repoB))
      // 无 root 的旧快照必须视为失效并重建
      const snapFile = path.join(cwd, 'data', '.paper-index.json')
      const old = JSON.parse(fs.readFileSync(snapFile, 'utf8'))
      delete old.root
      fs.writeFileSync(snapFile, JSON.stringify(old))
      const mC = await import('../../dist/adapters/paperData.js?rootC')
      expect(mC.buildPaperIndex(repoB).total).toBe(3)
      expect(paper.stopPaperPrewarm).toBeTypeOf('function')
    } finally {
      process.chdir(oldCwd)
    }
  })
})
