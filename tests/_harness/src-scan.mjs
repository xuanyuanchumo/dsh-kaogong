/**
 * tests/_harness/src-scan.mjs —— 源码扫描的**族级读取**（BL-SPLIT-01）
 *
 * ── 为什么需要它（拆分暴露的测试基建缺陷）──
 *   v1.53.0 按职责拆分大文件后，**14 个 smoke/unit 守卫同时假红**。
 *   原因不是守卫的逻辑错了，而是它们都写死了文件路径：
 *
 *     const src = readSrc('src/adapters/poolDb.ts')
 *     expect(src.includes('CREATE INDEX ... ix_rel_src_id')).toBe(true)
 *
 *   而这条索引定义已经搬到 `poolSchema.ts`。守卫的**意图**是
 *   「schema 里有这条索引」，与「它写在哪个文件」完全无关。
 *
 *   这类假红最伤的地方是：它们看起来像「重构搞坏了功能」，
 *   于是人会去怀疑真正没问题的代码；修完一处，下一次再拆分又红一片。
 *   根治 = **让守卫声明「扫哪个职责族」而不是「读哪个文件」**。
 *
 * ── 用法 ──
 *   ```js
 *   import { readFamily, readFamilyOf } from '../_harness/src-scan.mjs'
 *   // 该职责族当前的全部实现文件合并后的源码（顺序稳定，便于断言）
 *   const src = readFamily('poolDb')
 *   // 或显式列族成员（新增文件时改这里一处）
 *   const src = readFiles(['src/adapters/poolDb.ts', 'src/adapters/poolSchema.ts'])
 *   ```
 *
 * ── 纪律 ──
 *   · 族成员以**职责**为准，不是「所有含某关键词的文件」——
 *     后者会把无关文件拉进来，让守卫变成「哪儿有都算过」的橡皮图章；
 *   · 族定义集中在本文件（单一事实源）：拆分/合并时只改这里的 FAMILIES；
 *   · 读取顺序固定（按路径排序），保证断言可复现。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

/**
 * 职责族定义 —— **新增拆分文件时改这里，改一处全局生效**。
 *
 * 命名用「业务职责」而不是「目录」：`poolDb` 族包含 schema/连接/队列/CRUD 等
 * 多个文件，它们共同实现「统一库存储层」这一个职责。
 */
export const FAMILIES = {
  /** 统一库存储层（原 poolDb.ts 单一文件，现已按职责拆分） */
  poolDb: [
    'src/adapters/poolDb.ts',
    'src/adapters/poolSchema.ts',
    'src/adapters/poolConnection.ts',
    'src/adapters/poolWriteQueue.ts',
    'src/adapters/poolStatsCache.ts',
    'src/adapters/poolProgressMirror.ts',
    'src/adapters/poolMaintenance.ts',
    'src/adapters/poolUserWrites.ts',
  ],
  /** 能力声明与图语义（原 manifest.ts 单一文件） */
  manifest: [
    'src/shared/manifest.ts',
    'src/shared/graph-manifest.ts',
    'src/shared/graph-algorithms.ts',
    'src/shared/consumer-vocab.ts',
  ],
  /** 统一题库 HTTP 域 */
  poolApi: ['src/server/poolApi.ts'],
}

/** 读取单个文件（相对仓库根） */
export function readSrc(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

/**
 * 读取「职责族」内全部文件的源码并合并。
 *
 * @param {keyof typeof FAMILIES} name
 * @returns {string} 合并后的源码（文件间以换行分隔，顺序按路径排序保证稳定）
 */
export function readFamily(name) {
  const files = FAMILIES[name]
  if (!files) throw new Error('未知职责族：' + name + '（可用：' + Object.keys(FAMILIES).join(', ') + '）')
  return readFiles(files)
}

/** 读取一组文件并合并（显式列成员时用） */
export function readFiles(list) {
  return [...list].sort().map(f => readSrc(f)).join('\n')
}

/**
 * 去掉注释后的族源码（静态守卫绝大多数应基于此判断——注释里出现的关键词不算实现）。
 *
 * 为什么统一提供：本项目注释密度极高（大量「为什么这么改」的事故说明），
 * 不剥注释的守卫会把「注释里提到某函数」误判成「该函数存在」——
 * 本仓已因此踩过坑（教训㊲：断言与源码漂移同罪）。
 */
export function readFamilyCode(name) {
  return stripComments(readFamily(name))
}

/** 剥离 // 与 /* *\/ 注释（保留行号：块注释整体抹成空白） */
export function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, '')
}

/**
 * 断言辅助：在族源码里找某个符号**真的被实现**（不是仅在注释/字符串里出现）。
 *
 * 用法：`expect(hasImpl('poolDb', 'export function poolStats'), '说明').toBe(true)`
 */
export function hasImpl(familyOrFiles, needle) {
  const src = Array.isArray(familyOrFiles) ? stripComments(readFiles(familyOrFiles)) : readFamilyCode(familyOrFiles)
  return src.includes(needle)
}
