/** views/obs-parts.tsx — 白盒面板纯展示块（从 obs-view 外提，零 hook、单向依赖） */
import { h, Bar } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_WARN } from '../components/primitives/ui-tokens.js'

export const OBS_GLASS: any = {
  position: 'relative',
  background: 'color-mix(in srgb, var(--surface-card,#fff) 76%, transparent)',
  backdropFilter: 'blur(10px) saturate(1.35)',
  WebkitBackdropFilter: 'blur(10px) saturate(1.35)',
  borderRadius: 16,
  padding: 18,
  marginBottom: 14,
  border: '1px solid rgba(148,163,184,.22)',
  boxShadow: '0 2px 12px rgba(15,23,42,.07)',
  overflow: 'hidden',
}

export function ObsGlassCard(props: any) {
  const accent = props.accent || C_BRAND
  return h('div', { style: Object.assign({}, OBS_GLASS) },
    h('i', { style: { position: 'absolute', left: 0, top: 14, bottom: 14, width: 3, borderRadius: 3, background: 'linear-gradient(180deg,' + accent + ' 10%,transparent 95%)' } }),
    props.title
      ? h('div', { style: { fontWeight: 800, fontSize: 13.5, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          props.title, props.extra || null)
      : null,
    props.children)
}

/** 慢端点 TOP 卡片（p95 降序，纯展示；从 NativeObsView 外提，行为零变化） */
export function ObsSlowEndpoints({ topSlow, maxP95 }: any) {
  if (!Array.isArray(topSlow) || topSlow.length === 0) return null
  return h(ObsGlassCard, { title: '慢端点 TOP（p95 降序）', accent: C_WARN },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
      topSlow.slice(0, 6).map((r: any) => h('div', {
        key: String(r.path),
        style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 },
      },
        h('span', { style: { flex: '0 0 auto', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 10.5 } }, String(r.path)),
        h('div', { style: { flex: 1 } }, h(Bar, {
          pct: Math.min(100, Math.round(((r.p95 || 0) / maxP95) * 100)),
          color: (r.p95 || 0) > 200 ? 'linear-gradient(135deg,#ef4444,#f87171)' : undefined,
        })),
        h('span', { style: { flex: '0 0 66px', textAlign: 'right', color: 'var(--text-muted)', fontSize: 10.5 } },
          (r.p95 || 0) + 'ms · ' + (r.count || 0) + '次')))))
}

/**
 * 数据域就绪矩阵卡（BL-UI-04 长函数拆分 O-A：从 NativeObsView 外提，零 hook 纯展示）。
 * 参数穿线即逐字等价——状态词表/降级文案/质量提示全部原样保留（render O-16/O-17 锚定文本）。
 */
/**
 * 数据域就绪矩阵。
 *
 * ── BL-BIZ-09：`onGo` 让「纯文本指路」变成真按钮 ──
 * 收敛前待装/待建那行只能写「到『题库管理』安装后在『统一题库』重建即可」——
 * 用户读到指路却点不了，得自己记住去哪、再手动切视图。
 * （业务审计：这是「告诉你怎么办，但没给你手」的典型形态。）
 */
export function ObsDataDomainsCard({ domains: dd, onGo }: any) {
  if (!dd || !Array.isArray(dd.domains) || !dd.domains.length) {
    return h(ObsGlassCard, { title: '数据域就绪矩阵', accent: '#0ea5e9' },
      h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '数据域端点未就绪（/api/data-domains）—— 服务可用，仅该卡片降级'))
  }
  const readyN = dd.domains.filter((d: any) => d.ready).length
  return h(ObsGlassCard, { title: '数据域就绪矩阵 · ' + readyN + '/' + dd.domains.length + ' 就绪（单一 .kaogong.db）', accent: '#0ea5e9' },
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8, marginBottom: 10 } },
      dd.domains.map((d: any) => h('div', {
        key: String(d.id),
        style: {
          background: 'rgba(148,163,184,.08)', borderRadius: 10, padding: '8px 10px',
          border: '1px solid ' + (d.ready ? 'rgba(16,185,129,.35)' : (d.ingesting ? 'rgba(245,158,11,.4)' : 'rgba(148,163,184,.2)')),
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          h('span', { style: { fontWeight: 700, fontSize: 12 } }, String(d.label || d.id)),
          h('span', {
            style: {
              marginLeft: 'auto', fontSize: 9.5, fontWeight: 700, padding: '1px 6px', borderRadius: 10,
              background: d.ready ? 'rgba(16,185,129,.15)' : (d.ingesting ? 'rgba(245,158,11,.18)' : 'rgba(148,163,184,.18)'),
              color: d.ready ? '#047857' : (d.ingesting ? C_AMBER : 'var(--text-muted)'),
            },
          }, d.ready ? '就绪' : (d.ingesting ? '入库中' : '未入库'))),
        h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 4, lineHeight: 1.6 } }, String(d.desc || '')),
        (d.details || []).length
          ? h('div', { style: { fontSize: 9.5, color: 'var(--text-muted)', marginTop: 3, fontFamily: 'monospace' } },
              d.details.map((x: any) => `${x.table}=${x.rows}`).join(' · '))
          : null))
    ),
    dd.pending && dd.pending.length
      ? h('div', { style: { fontSize: 10.5, color: C_AMBER, lineHeight: 1.7 } },
          '待装/待建：' + dd.pending.map((p: any) => `${p.label}（${(p.sources || []).join('/')}）`).join('；') +
          ' —— 到「题库管理」安装后在「统一题库」重建即可',
          onGo ? h('span', { style: { marginLeft: 8, display: 'inline-flex', gap: 6 } },
            h('button', {
              key: 'go-repos', 'data-kg-obs-go': 'repos',
              onClick: () => onGo('repos'),
              style: { border: '1px solid rgba(148,163,184,.4)', background: 'transparent', color: 'inherit', borderRadius: 6, padding: '1px 8px', fontSize: 10.5, cursor: 'pointer', fontFamily: 'inherit' },
            }, '去题库管理'),
            h('button', {
              key: 'go-pool', 'data-kg-obs-go': 'pool',
              onClick: () => onGo('pool'),
              style: { border: '1px solid rgba(148,163,184,.4)', background: 'transparent', color: 'inherit', borderRadius: 6, padding: '1px 8px', fontSize: 10.5, cursor: 'pointer', fontFamily: 'inherit' },
            }, '去统一题库')) : null)
      : null,
    dd.quality && dd.quality.hint
      ? h('div', { style: { fontSize: 10.5, color: 'var(--text-muted)', marginTop: 6 } }, String(dd.quality.hint))
      : null)
}

/** 统一缓存白盒卡（BL-UI-04 O-A，零 hook 纯展示；命中率/快照/失效图/订阅者） */
export function ObsCacheCard({ cache: ck }: any) {
  if (!ck || !Array.isArray(ck.domains)) {
    return h(ObsGlassCard, { title: '统一缓存', accent: C_BRAND },
      h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '缓存端点未就绪（/api/cache）—— 服务可用，仅该卡片降级'))
  }
  const active = ck.domains.filter((d: any) => (d.hits + d.misses) > 0)
  return h(ObsGlassCard, { title: '统一缓存 · ' + active.length + ' 域活跃 / ' + ck.slots + ' 槽', accent: C_BRAND },
    active.length
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
          active.slice(0, 10).map((d: any) => h('div', { key: String(d.domain), style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 } },
            h('span', { style: { flex: '0 0 92px', fontFamily: 'monospace', fontSize: 10.5 } }, String(d.domain)),
            h('div', { style: { flex: 1 } }, h(Bar, { pct: d.hitRate == null ? 0 : d.hitRate })),
            h('span', { style: { flex: '0 0 128px', textAlign: 'right', color: 'var(--text-muted)', fontSize: 10 } },
              (d.hitRate == null ? '—' : d.hitRate + '%') + ' · ' + d.hits + '/' + (d.hits + d.misses) +
              (d.snapshot ? ' · 快照' : '') + ' · ' + d.entries + ' 槽'))))
      : h('div', { style: { fontSize: 11.5, color: 'var(--text-faint)' } }, '尚无缓存访问（未访问过的域不臆造命中率——hits/misses 均为 0）'),
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.7 } },
      '失效图：' + Object.keys(ck.invalidationGraph || {}).map(k => k + '' + (ck.invalidationGraph[k] || []).join('/')).join('；')),
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 2, lineHeight: 1.7 } },
      '本地快照订阅者：' + ((ck.subscribers || []).join(' · ') || '无')))
}
