import { C_AMBER, C_BRAND, C_MUTED, C_SUCCESS } from '../../components/primitives/ui-tokens.js'
// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    /** 迷你折线（纯 SVG，无 canvas/无 hook；样本不足 2 个返回占位） */
    export function Sparkline({ series, color, width = 84, height: hh = 20 }: any) {
      const arr = Array.isArray(series) ? series.filter(v => typeof v === 'number' && isFinite(v)) : []
      if (arr.length < 2) return h('span', { style: { color: 'var(--text-secondary)', fontSize: 10 } }, '—')
      const max = Math.max.apply(null, arr) || 1
      const min = Math.min.apply(null, arr)
      const span = Math.max(1, max - min)
      const stepX = width / Math.max(1, arr.length - 1)
      const pts = arr.map((v, i) => (i * stepX).toFixed(1) + ',' + (hh - ((v - min) / span) * (hh - 3) - 1.5).toFixed(1)).join(' ')
      return h('svg', { width, height: hh, viewBox: '0 0 ' + width + ' ' + hh, style: { display: 'block' }, 'aria-hidden': 'true' },
        h('polyline', { points: pts, fill: 'none', stroke: color || C_BRAND, strokeWidth: 1.6, strokeLinejoin: 'round' }))
    }

    /** 生命周期阶段配色（done / current / pending 三态） */
    export function stageColor(state: any) {
      if (state === 'done') return { bg: 'rgba(16,185,129,.12)', fg: '#059669', dot: C_SUCCESS }
      if (state === 'current') return { bg: 'rgba(99,102,241,.14)', fg: '#4f46e5', dot: C_BRAND }
      return { bg: 'rgba(148,163,184,.14)', fg: C_MUTED, dot: '#cbd5e1' }
    }
    /** 告警分级配色 */
    export function alertColor(level: any) {
      if (level === 'error') return { bg: 'rgba(239,68,68,.1)', fg: '#dc2626', border: 'rgba(239,68,68,.35)', icon: '' }
      if (level === 'warn') return { bg: 'rgba(245,158,11,.1)', fg: C_AMBER, border: 'rgba(245,158,11,.35)', icon: '' }
      return { bg: 'rgba(148,163,184,.1)', fg: '#64748b', border: 'rgba(148,163,184,.3)', icon: 'ℹ' }
    }
