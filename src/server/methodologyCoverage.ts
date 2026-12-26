/**
 * server/methodologyCoverage.ts —— 六模块 × 体系覆盖矩阵端点（BL-SPLIT-01 拆出）
 *
 *   GET /api/huasheng13/coverage   六模块 × 体系覆盖矩阵 + 缺口清单
 *
 * ── 本模块的判据：「adapter 少算的东西不许消失」──
 *   覆盖矩阵由适配层 `coverageMatrix()` 算，而适配层只认它**扫到的**模块。
 *   若某个模块一篇语料都没解析出来，它就不会出现在返回值里 —— 直接透传的后果是
 *   「六模块」在 UI 上只剩五格，用户以为体系只有五个模块（契约要求恒六格）。
 *   故本模块以 **META 的六个模块为骨架**，缺的补零；再按骨架逐项算缺口清单。
 *   缺口是**可执行信号**（哪个模块缺练习、哪篇缺公式维度），不是装饰字段。
 *
 * ── 分母口径 ──
 *   `dims` 决定分母是否计入某维度：常识/申论不考公式，把它们按「有公式维度」算
 *   会让覆盖率永远达不到 1（永久性假缺口）。故维度口径由适配层透传、本模块不重算；
 *   `expectedDims/presentDims` 同样是 adapter 真实值，只做透出（白盒可复算）。
 */

import { HUASHENG13_META } from '../shared/manifest.js'
import {
  kgNum as num, kgRound4 as round4, kgClamp01 as clamp01,
} from '../shared/kernel.js'
import { coverageMatrix } from '../adapters/huasheng13.js'
import { normalizeFileId } from './methodologySupport.js'
import { note } from './methodologyCounters.js'
import type { WsCounter } from './methodologyCounters.js'

const META: any = HUASHENG13_META

export function apiCoverage(ctx: any, force: boolean, c: WsCounter): any {
  const { ensureIndex } = ctx
  const slot = ensureIndex(force)
  let raw: any = null
  let err = slot.error
  if (slot.idx) {
    try {
      raw = coverageMatrix(slot.idx)
    } catch (e: any) {
      err = `覆盖矩阵计算失败：${e && e.message ? e.message : String(e)}`
    }
  }
  const provided: any[] = Array.isArray(raw && raw.modules) ? raw.modules : []
  const byId = new Map<string, any>()
  for (const m of provided) if (m && m.id) byId.set(String(m.id), m)

  // 以 META 六模块为骨架：D1 漏算的模块补零而不是消失（六模块全覆盖是契约）
  const modules = (META.modules || []).map((m: any) => {
    const s = byId.get(m.id) || {}
    return {
      id: m.id,
      label: m.label,
      icon: m.icon,
      color: m.color,
      weight: num(m.weight),
      targetMinutes: num(m.targetMinutes),
      targetQuestions: num(m.targetQuestions),
      docCount: num(s.docCount) || (m.docs || []).length,
      presentDocs: num(s.presentDocs),
      examples: num(s.examples),
      tables: num(s.tables),
      formulas: num(s.formulas),
      chars: num(s.chars),
      coverage: round4(clamp01(s.coverage)),
      // 维度口径透传（D1 的 dims 决定分母是否计入某维度：常识/申论不考公式）
      dims: s.dims && typeof s.dims === 'object'
        ? { formula: !!s.dims.formula, table: !!s.dims.table, example: !!s.dims.example }
        : { formula: true, table: true, example: true },
      expectedDims: num(s.expectedDims),
      presentDims: num(s.presentDims),
      missing: Array.isArray(s.missing) ? s.missing.map((x: any) => String(x)) : [],
      files: Array.isArray(s.files) ? s.files : (m.docs || []).map((d: any) => normalizeFileId(d.file)),
    }
  })

  const mean = modules.length ? modules.reduce((a: number, x: any) => a + x.coverage, 0) / modules.length : 0
  const overall = round4(clamp01(raw && raw.overall != null ? raw.overall : mean))

  // 缺口：结构化 + 中文可读（D1 的 module.missing 已是「文件 缺什么」粒度，直接抬升成 gaps[]）
  const gaps: any[] = []
  for (const m of modules) {
    const src = byId.get(m.id)
    const miss: string[] = src && Array.isArray(src.missing) ? src.missing.map((x: any) => String(x)) : []
    for (const detail of miss) gaps.push({ module: m.id, label: m.label, kind: 'dimension', detail })
    if (!m.presentDocs) {
      gaps.push({ module: m.id, label: m.label, kind: 'no-corpus', detail: '该模块语料全部缺失（磁盘未命中任何一篇）' })
    }
    if (!m.examples) {
      gaps.push({ module: m.id, label: m.label, kind: 'no-example', detail: '缺配套练习文件（覆盖维度 −1）' })
    }
  }

  note(c, 'coverage', `overall=${overall} gaps=${gaps.length}`, 0)
  const out: any = {
    modules,
    overall,
    gaps,
    // 白盒核对字段：期望维度 vs 实际维度（口径 = docCount × 3）
    expectedDims: num(raw && raw.expectedDims),
    presentDims: num(raw && raw.presentDims),
    adapterGaps: Array.isArray(raw && raw.gaps) ? raw.gaps : [],
    degraded: slot.degraded,
  }
  if (err) out.error = err
  return out
}
