/**
 * server/methodologySupport.ts —— 方法论域的通用纯函数与语料登记表（BL-SPLIT-01 拆出）
 *
 * 本模块**零实例状态**：不碰索引槽、不碰计数器、不读语料正文。它只回答两类问题：
 *   · 入参怎么归一（clampInt / qget / normalizeFileId / docsOf / docMapOf）——
 *     六端点共用同一口径；放宽或收紧一处，六条路径同时生效，不会各写一份；
 *   · 25 篇语料声明成什么（FileMeta / buildFileRegistry）——由 HUASHENG13_META 派生，
 *     禁止再写字面量清单（写死必与 META 漂移，且漂移只会在运行时表现为「missing」）。
 *
 * ── 为什么单独成模块 ──
 *   这些函数被 catalog / doc / search / practice 四个端点模块共用。留在任一端点
 *   文件里，其它端点就得 import 那个文件（语义上把「工具」当成「端点」的从属），
 *   端点文件之间很快会互相引用成环。抽成叶子模块后依赖方向单向：
 *     methodologyApi → {catalog, search, coverage, practice, trace} → support
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { HUASHENG13_META } from '../shared/manifest.js'
import { candidateDirs } from '../adapters/huasheng13.js'

const META: any = HUASHENG13_META

/** 整数参数解析 + 夹紧：[非法 → 默认值]，超界 → 边界（未知参数不抛错，一律 200） */
export function clampInt(raw: any, dft: number, lo: number, hi: number): number {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return dft
  const n = parseInt(s, 10)
  if (!Number.isFinite(n)) return dft
  return Math.max(lo, Math.min(hi, n))
}

/** 安全取 query 参数：URLSearchParams / 普通对象 / 空值 三种形态都不抛 */
export function qget(params: any, name: string): string {
  try {
    if (!params) return ''
    if (typeof params.get === 'function') {
      const v = params.get(name)
      return v == null ? '' : String(v)
    }
    if (typeof params === 'object') {
      const v = params[name]
      return v == null ? '' : String(v)
    }
  } catch { /* 畸形参数表：当作缺省，绝不抛 */ }
  return ''
}

/** 文件 id 归一：去目录、去 .md、trim。取 basename 天然阻断路径穿越 */
export function normalizeFileId(raw: any): string {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return ''
  const base = s.split(/[\\/]/).pop() || s
  return base.replace(/\.md$/i, '').trim()
}

/** 索引文档数组（D1 契约字段是 docs） */
export function docsOf(idx: any): any[] {
  if (!idx || typeof idx !== 'object') return []
  return Array.isArray(idx.docs) ? idx.docs : []
}

/**
 * 文档 id → 索引文档（实测路径/统计的唯一来源）。
 *
 * 纯函数：只读传入的索引槽，不写任何缓存。同槽两次调用必得深相等的 Map
 * （排序由索引 docs 顺序决定，无散列遍历）。doc / catalog / practice 三条路径
 * 共用它——三处各写一份映射就是三份归一口径，迟早有一处忘改。
 */
export function docMapOf(slot: any): Map<string, any> {
  const map = new Map<string, any>()
  for (const d of docsOf(slot && slot.idx)) {
    const id = normalizeFileId(d.file ?? d.id)
    if (id) map.set(id, d)
  }
  return map
}

/** 声明目录优先、另一目录兜底的磁盘路径解析（仅用于白盒「语料目录是否存在」诊断） */
export function resolveCorpusPath(corpusDir: string, fm: FileMeta): string | null {
  for (const dir of candidateDirs(fm.dir)) {
    const p = join(corpusDir, dir, fm.file + '.md')
    if (existsSync(p)) return p
  }
  return null
}

export interface FileMeta {
  file: string                 // 逻辑 id（= ?file= 的取值）
  dir: 'references' | 'examples'
  kind: 'doc' | 'example' | 'strategy'
  title: string
  desc: string
  moduleId: string             // 'strategy' / 'examples' 表示跨模块层
}

/** 由 META 构建 25 个文件的登记表：file id → 声明位置/标题/归属模块 */
export function buildFileRegistry(): Map<string, FileMeta> {
  const map = new Map<string, FileMeta>()
  const put = (rawFile: any, dir: 'references' | 'examples', kind: 'doc' | 'example' | 'strategy',
    title: string, desc: string, moduleId: string) => {
    const file = normalizeFileId(rawFile)
    if (!file || map.has(file)) return
    map.set(file, { file, dir, kind, title: title || file, desc: desc || '', moduleId })
  }
  for (const m of (META.modules || [])) {
    for (const d of (m.docs || [])) put(d.file, 'references', 'doc', d.title, d.desc, m.id)
    for (const e of (m.examples || [])) put(e.file, 'examples', 'example', e.title, '', m.id)
  }
  for (const s of (META.strategy || [])) put(s.file, 'references', 'strategy', s.title, s.desc, 'strategy')
  for (const e of (META.examples || [])) put(e.file, 'references', 'strategy', e.title, '', 'examples')
  return map
}
