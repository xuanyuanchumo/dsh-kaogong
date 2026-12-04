/** views/obs-parts.tsx — 白盒面板纯展示块（从 obs-view 外提，零 hook、单向依赖） */
import { h, Bar } from '../ui-kit.js'
import { C_BRAND, C_WARN } from '../components/primitives/ui-tokens.js'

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
  return h(ObsGlassCard, { title: '🐌 慢端点 TOP（p95 降序）', accent: C_WARN },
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
