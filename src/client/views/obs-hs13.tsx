/**
 * views/obs-hs13.ts — 白盒面板的「方法论链路」卡（从 obs-view 外提）
 *
 * 承接：花生十三体系在白盒面板的可见面——六模块覆盖热力条 + 检索命中率 + 端点 p50/p95。
 * 单独成文件而不是并进 obs-charts 的理由：它的数据口径（hs13 三端点 trace/coverage/catalog）
 * 与白盒自身的遥测口径**不同源**，改 hs13 契约时不应触碰遥测图表；反之亦然。
 * 零 hook、零取数：三源由编排层下发，任一为 null 只降级对应子块（绝不整卡消失）。
 */
import { h, G_TAG } from '../ui-kit.js'
import { C_AMBER, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { OBS_GLASS } from './obs-parts.js'

/** 覆盖率热力条配色：绿≥95% / 琥珀≥85% / 橙≥60% / 红<60%（与全站 SLO 语义一致） */
const OBS13_HEAT = (cov: any): string => {
  const v = typeof cov === 'number' && isFinite(cov) ? cov : 0
  return v >= 0.95 ? C_SUCCESS : v >= 0.85 ? C_WARN : v >= 0.6 ? '#f97316' : C_DANGER
}

/** 数值兜底（接口字段全部可选，绝不把 NaN 带进 style） */
const obs13Num = (v: any): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v))
  return isFinite(n) ? n : 0
}

/** 覆盖率百分比文案：0.9756 → 97.6% */
const obs13Pct = (v: any): string => (obs13Num(v) * 100).toFixed(1) + '%'

/** 毫秒文案：保留 1 位小数，0 → '0.0' */
const obs13Ms = (v: any): string => obs13Num(v).toFixed(1)

/** 六模块覆盖率热力条：横排等宽格，色阶取 OBS13_HEAT，缺失模块显示灰色占位 */
export function Obs13HeatBar(props: any) {
  const mods: any[] = Array.isArray(props && props.modules) ? props.modules : []
  // 六模块契约（顺序固定，避免接口少给模块时布局塌陷）
  const IDS = ['ziliao', 'shuliang', 'yanyu', 'panduan', 'changshi', 'shenlun']
  const byId = new Map<string, any>()
  for (const m of mods) if (m && m.id) byId.set(String(m.id), m)
  return h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
    IDS.map(id => {
      const m = byId.get(id) || null
      const cov = m ? obs13Num(m.coverage) : 0
      const col = m ? OBS13_HEAT(cov) : '#cbd5e1'
      return h('div', {
        key: 'obs13h' + id,
        title: m ? `${m.label || id}：覆盖 ${obs13Pct(cov)}（文档 ${obs13Num(m.docCount)} 篇）` : `${id}：覆盖数据未就绪`,
        style: {
          flex: '1 1 72px', minWidth: 64, borderRadius: 8, padding: '6px 7px',
          background: 'color-mix(in srgb, ' + col + ' 14%, transparent)',
          border: '1px solid color-mix(in srgb, ' + col + ' 38%, transparent)',
        },
      },
      h('div', { style: { fontSize: 10, color: 'var(--text-secondary)', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
        String((m && m.label) || id)),
      h('div', { style: { height: 5, background: 'rgba(148,163,184,.25)', borderRadius: 3, overflow: 'hidden', marginTop: 4 } },
        h('i', { style: { display: 'block', height: '100%', width: Math.round(Math.max(0, Math.min(1, cov)) * 100) + '%', background: col, borderRadius: 3 } })),
      h('div', { style: { fontSize: 10, color: col, fontWeight: 800, marginTop: 3 } }, m ? obs13Pct(cov) : '—'))
    }))
}

/** 顶部三枚量化指标（覆盖率 / 检索命中率 / p95）——缺失即 '—'，不臆造 0 值 */
export function Obs13Stat(props: any) {
  return h('div', {
    style: {
      background: 'var(--surface-card,#fff)', borderRadius: 10, padding: '9px 11px',
      border: '1px solid rgba(148,163,184,.18)', minWidth: 78,
    },
  },
  h('div', { style: { fontSize: 17, fontWeight: 800, color: props.color || 'var(--text-primary,#0f172a)', lineHeight: 1.2 } },
    props.v == null ? '—' : props.v),
  h('div', { style: { fontSize: 10, color: 'var(--text-muted)', marginTop: 2 } }, props.l))
}

/**
 * 「方法论链路」卡：六模块覆盖热力条 + 检索命中率 + 端点 p50/p95。
 * @param props.hs13 { trace, coverage, catalog } —— 三者可各自为 null
 */

export function ObsMethodologyCard(props: any) {
  const hs: any = (props && props.hs13) || {}
  const traceRaw: any = hs.trace || null
  const covSource: any = hs.coverage || null
  const catSource: any = hs.catalog || null
  const traceErr = traceRaw && traceRaw.error ? String(traceRaw.hint || traceRaw.error) : ''
  const covErr = covSource && covSource.error ? String(covSource.hint || covSource.error) : ''
  const catErr = catSource && catSource.error ? String(catSource.hint || catSource.error) : ''
  const trace: any = traceErr ? null : traceRaw
  const covRaw: any = covErr ? null : covSource
  const cat: any = catErr ? null : catSource
  const onGo = props && props.onGo

  const mods: any[] = covRaw && Array.isArray(covRaw.modules) ? covRaw.modules : []
  const overall = covRaw && typeof covRaw.overall === 'number' ? covRaw.overall : null
  const s: any = (trace && trace.searches) || null
  const hitRate = s && typeof s.hitRate === 'number' ? s.hitRate : null
  const eps: any = (trace && trace.endpoints) || {}
  // 方法论域平均 p50/p95：只统计「真实被调用过」的端点（hits>0），否则 0 值会把均值拉平到失真
  const called = Object.keys(eps).map(k => eps[k]).filter(e => e && (e.hits || 0) > 0)
  const avg = (pick: string): number | null => called.length
    ? called.reduce((acc, e) => acc + obs13Num(e[pick]), 0) / called.length
    : null
  const p50 = avg('p50'), p95 = avg('p95')
  const docCount = cat && cat.meta && typeof cat.meta.docCount === 'number' ? cat.meta.docCount : null
  const avail = cat && cat.meta && typeof cat.meta.available === 'number' ? cat.meta.available : null
  const degraded = !!(cat && cat.meta && cat.meta.degraded)

  // 三块独立降级提示（各自只影响自己那行）
  const miss = (what: string) => h('div', { style: { fontSize: 11, color: 'var(--text-faint)', padding: '6px 0' } },
    what + (what === '覆盖矩阵' ? covErr : what === '链路追踪' ? traceErr : catErr || '未就绪')
    + '（/api/huasheng13/' + (what === '覆盖矩阵' ? 'coverage' : what === '链路追踪' ? 'trace' : 'catalog') + '）')

  return h('div', { style: OBS_GLASS },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
      h('div', { style: { fontWeight: 800, fontSize: 13.5 } }, '方法论链路'),
      h('span', { style: { ...G_TAG, fontSize: 10 } }, '消费端 /api/huasheng13/*'),
      docCount != null
        ? h('span', { style: { ...G_TAG, fontSize: 10 } }, `语料 ${avail == null ? docCount : avail}/${docCount} 篇`)
        : null,
      degraded ? h('span', { style: { ...G_TAG, fontSize: 10, background: 'rgba(245,158,11,.16)', color: C_AMBER } }, '语料降级') : null,
      covSource && covSource.degraded ? h('span', { key: 'covdeg', style: { ...G_TAG, fontSize: 10, background: 'rgba(245,158,11,.16)', color: C_AMBER } }, '覆盖矩阵降级：' + String(covSource.error || '索引未就绪')) : null),

    // ① 量化三指标
    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 11 } },
      h(Obs13Stat, { v: overall == null ? null : obs13Pct(overall), l: '六模块覆盖率', color: overall == null ? undefined : OBS13_HEAT(overall) }),
      h(Obs13Stat, { v: hitRate == null ? null : obs13Pct(hitRate), l: '检索命中率', color: hitRate == null ? undefined : OBS13_HEAT(hitRate) }),
      h(Obs13Stat, { v: p95 == null ? null : obs13Ms(p95) + 'ms', l: '端点 p95 均值' }),
      h(Obs13Stat, { v: p50 == null ? null : obs13Ms(p50) + 'ms', l: '端点 p50 均值' }),
      h(Obs13Stat, { v: s ? String(obs13Num(s.total)) : null, l: '检索次数' })),

    // ② 六模块覆盖率热力条
    mods.length
      ? Obs13HeatBar({ modules: mods })
      : miss('覆盖矩阵'),

    // ③ 口径说明 + 缺口清单（真实缺口如实展示，不粉饰）
    (covRaw && Array.isArray(covRaw.gaps) && covRaw.gaps.length)
      ? h('div', { style: { fontSize: 10.5, color: C_AMBER, marginTop: 8, lineHeight: 1.7 } },
          '缺口 ' + covRaw.gaps.length + ' 项：' +
          covRaw.gaps.slice(0, 3).map((g: any) => String(g.label || g.module) + '·' + String(g.detail || '')).join('；'))
      : null,
    !mods.length && !trace ? h('div', {}, miss('链路追踪')) : null,
    covRaw && covRaw.updateHint && covRaw.updateHint.stale
      ? h('div', { key: 'm-update', style: { fontSize: 10.5, color: C_AMBER, marginTop: 6 } },
          '语料超期未更新',
          onGo ? h('button', { type: 'button', onClick: () => onGo('repos', {}), style: { marginLeft: 8, cursor: 'pointer' } }, '去题库管理更新') : null)
      : null,
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.7 } },
      '覆盖率 = presentDims / expectedDims（常识/申论不考公式，不把不考公式的模块判缺失）· ' +
      '命中率 = hit/total（空查询不进分母）· p50/p95 仅统计真实被调用过的端点。'))
}

/** ③ 吞吐×延迟四象限散点（无 hook；rows=NativeObsView 对账行，按 path 字典序确定性渲染） */
