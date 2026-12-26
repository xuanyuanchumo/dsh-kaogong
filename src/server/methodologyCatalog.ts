/**
 * server/methodologyCatalog.ts —— 目录树与单篇全文两个端点（BL-SPLIT-01 拆出）
 *
 *   GET /api/huasheng13/catalog    目录树（完全由 HUASHENG13_META 驱动 + 每篇语料统计）
 *   GET /api/huasheng13/doc        ?file=<id> 单篇全文（markdown + 章节树 + 信息密度权重）
 *
 * ── 为什么这两条在一起 ──
 *   catalog 是「25 篇的声明 + 实测统计」，doc 是「其中一篇的正文 + 统计」，两者共用
 *   同一套归一口径（normalizeFileId / docMapOf / statOf / slimSections）。它们回答的是
 *   同一件事的两个粒度：目录给你全局可用性，doc 给你单篇内容。合成一个模块后
 *   「统计字段怎么算」只有一份实现，不会出现「目录说 12 节、正文说 11 节」。
 *
 * ── 语料缺失语义（与 /api/method 的本质区别）──
 *   语料由「📦 题库管理」安装到**数据根**，所以「语料缺失」才是 degraded；
 *   「题库一个都没装」不是 degraded —— 题库为空时本域必须照常返回全部语料声明。
 *
 * ── 依赖注入（不 import 上层）──
 *   索引槽与按需入库由 methodologyApi 经 ctx 注入：本模块不持有 `idxSlot`，
 *   否则 catalog 缓存与实例重置会出现两个真值来源。
 */

import { CAPABILITIES, HUASHENG13_META } from '../shared/manifest.js'
import { kgNum as num, kgRound2 as round2 } from '../shared/kernel.js'
import { HUASHENG13_CORPUS_COUNT } from '../adapters/huasheng13.js'
import { errFields } from '../shared/errors.js'
// 通用纯函数与语料登记表（catalog 与 doc 共用同一归一口径）
import { normalizeFileId, docMapOf, qget, type FileMeta } from './methodologySupport.js'
// 白盒计数（读改写与状态同文件）
import { type WsCounter, note } from './methodologyCounters.js'

const META: any = HUASHENG13_META

/** 取单篇统计：索引命中即真实值；未命中（语料缺失）→ present:false + 全 0 */
function statOf(indexMap: Map<string, any>, file: string): DocStat {
  const d = indexMap.get(file)
  if (d) {
    return {
      chars: num(d.chars), tables: num(d.tables), formulas: num(d.formulas),
      sections: num(d.sectionCount) || (Array.isArray(d.sections) ? d.sections.length : 0),
      present: true,
    }
  }
  return { chars: 0, tables: 0, formulas: 0, sections: 0, present: false }
}

/** 章节瘦身：只回标题树（全文在 markdown / index 里，避免响应体翻倍） */
function slimSections(raw: any): any[] {
  if (!Array.isArray(raw)) return []
  return raw.map((s: any) => ({
    level: num(s && s.level),
    heading: String((s && s.heading) || ''),
    startLine: num(s && s.startLine),
    endLine: num(s && s.endLine),
    chars: String((s && s.body) || '').length,
  }))
}

interface DocStat { chars: number; tables: number; formulas: number; sections: number; present: boolean }

/**
 * 目录树构建（含「同代缓存」）。
 *
 * 缓存键 = `builtAt | degraded | 索引篇数`：索引重建或降级状态翻转即失效，
 * 不靠时间戳猜测。⚠️ 缓存命中也必须记链路事件——note 描述的是**本次调用**，
 * 不是**本次构建**；否则白盒面板会把缓存命中显示成「没有调用」。
 */
export function buildCatalog(ctx: any, force: boolean, c: WsCounter): any {
  const { ensureIndex, FILES, DECLARED_IDS } = ctx
  const { readCache, writeCache } = ctx
  const slot = ensureIndex(force)
  const indexMap = docMapOf(slot)
  const key = `${slot.idx ? slot.idx.builtAt : 0}|${slot.degraded ? 1 : 0}|${indexMap.size}`
  const cached = readCache()
  if (cached && cached.key === key) {
    const hit = cached.value
    note(c, 'catalog', `${hit.modules.length} 模块 / ${hit.meta.available}/${hit.meta.docCount} 篇可用（缓存）`, 0)
    return hit
  }

  const docNode = (d: any) => {
    const file = normalizeFileId(d.file)
    const fm = FILES.get(file) || { file, dir: 'references', kind: 'doc', title: file, desc: '', moduleId: '' }
    const st = statOf(indexMap, file)
    return {
      file,
      title: d.title || fm.title,
      desc: d.desc || '',
      chars: st.chars, tables: st.tables, formulas: st.formulas, sections: st.sections,
      present: st.present,
    }
  }

  const modules = (META.modules || []).map((m: any) => ({
    id: m.id, label: m.label, icon: m.icon, color: m.color,
    weight: num(m.weight), targetMinutes: num(m.targetMinutes), targetQuestions: num(m.targetQuestions),
    docs: (m.docs || []).map(docNode),
    examples: (m.examples || []).map(docNode),
  }))
  const strategy = (META.strategy || []).map(docNode)
  const examples = (META.examples || []).map(docNode)

  const presentCount = DECLARED_IDS.filter((id: string) => indexMap.has(id)).length
  const missing = DECLARED_IDS.filter((id: string) => !indexMap.has(id))

  const value = {
    meta: {
      id: META.id,
      label: META.label,
      version: CAPABILITIES.plugin.version,
      upstream: META.upstream,
      attestation: META.attestation,
      // docCount = META 声明篇数（契约硬要求 25）；磁盘可用性看 available/missing
      docCount: DECLARED_IDS.length,
      declaredByAdapter: HUASHENG13_CORPUS_COUNT,
      available: presentCount,
      missingCount: missing.length,
      missing,
      builtAt: slot.idx ? num(slot.idx.builtAt) : 0,
      indexedAt: slot.at,
      indexSource: slot.idx ? String(slot.idx.source || '') : 'none',
      buildMs: slot.idx ? num(slot.idx.buildMs) : 0,
      fixtureHash: slot.idx ? String(slot.idx.fixtureHash || '') : '',
      degraded: slot.degraded,
      error: slot.error || '',
      root: String(META.root || 'huasheng13'),
      // 白盒：声明目录与磁盘实际目录不一致的条目（zhenti-shili 落在 references 的已知偏差）
      dirMismatch: slot.idx && Array.isArray(slot.idx.dirMismatch) ? slot.idx.dirMismatch : [],
      orphans: slot.idx && Array.isArray(slot.idx.orphans) ? slot.idx.orphans : [],
    },
    modules,
    strategy,
    examples,
  }
  note(c, 'catalog', `${modules.length} 模块 / ${value.meta.available}/${value.meta.docCount} 篇可用`, 0)
  writeCache(key, value)
  return value
}

/**
 * 单篇全文。
 *
 * v9：正文来自库内索引（buildIndexFromRows）——不再从磁盘解析（I-DB-1）。
 * 索引里的 parsed.text / sections 与磁盘解析同源同语义（同一 parseDocText）。
 */
export function apiDoc(ctx: any, params: any, c: WsCounter): any {
  const { ensureIndex, FILES, DECLARED_IDS } = ctx
  const raw = qget(params, 'file')
  if (!raw) {
    return {
      error: '缺少 file 参数', file: '', ...errFields('BAD_REQUEST', '从方法论目录点开一篇即可'),
      hint: '示例：/api/huasheng13/doc?file=ziliao-fenxi',
      known: DECLARED_IDS,
    }
  }
  const id = normalizeFileId(raw)
  const fm: FileMeta | undefined = FILES.get(id)
  if (!fm) return { error: `未知语料文件: ${raw}`, file: id, known: DECLARED_IDS }

  const slot = ensureIndex()
  const idxDoc = docMapOf(slot).get(id)
  if (!idxDoc) {
    note(c, 'doc', `${fm.file} (未入库)`, 0)
    return {
      error: `语料未入库：${fm.file}（请到「📦 题库管理」安装 huasheng13 后在「🗄️ 统一题库」重建）`,
      file: fm.file, title: fm.title, moduleId: fm.moduleId, degraded: true,
    }
  }
  const parsed: any = idxDoc
  const absPath = String(idxDoc.path || '')

  c.docs[fm.file] = (c.docs[fm.file] || 0) + 1
  note(c, 'doc', fm.file, 0)
  const markdown = String(parsed.text || '')
  const sections = Array.isArray(parsed.sections) ? parsed.sections : []
  return {
    file: fm.file,
    title: parsed.title || fm.title,
    moduleId: fm.moduleId,
    kind: parsed.kind || fm.kind,
    desc: fm.desc,
    // html 字段留空由 client 用零依赖轻量渲染（不服务端注入 HTML，避免 XSS 面）
    markdown,
    chars: num(parsed.chars) || markdown.length,
    tables: num(parsed.tables),
    formulas: num(parsed.formulas),
    sections: slimSections(sections),
    sectionCount: num(parsed.sectionCount) || sections.length,
    weight: round2(num(parsed.weight) || 1),
    path: parsed.rel ? String(parsed.rel) : (absPath ? fm.dir + '/' + fm.file + '.md' : ''),
    degraded: false,
  }
}
