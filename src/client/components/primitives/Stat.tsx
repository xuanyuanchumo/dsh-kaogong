// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    /** Stat 单指标卡 props */
    interface StatProps { v: any; l: string; color?: string }
    export function Stat({ v, l, color }: StatProps) {
      return (
        <div style={{ background: 'var(--surface-card,#fff)', borderRadius: 14, padding: '16px 8px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,.07)', border: '1px solid rgba(148,163,184,.12)' }}>
          <div style={{ fontSize: 24, fontWeight: 800, color: color || 'var(--text-primary,#0f172a)' }}>{String(v)}</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginTop: 3 }}>{l}</div>
        </div>
      )
    }

    /** Bar 进度条 props（pct ∈ [0,100]，越界钳制在渲染处） */
    interface BarProps { pct: number; color?: string }
    export function Bar({ pct, color }: BarProps) {
      return (
        <div style={{ height: 7, background: 'rgba(148,163,184,.25)', borderRadius: 4, overflow: 'hidden' }}>
          <i style={{ display: 'block', height: '100%', width: Math.max(0, Math.min(100, pct)) + '%', background: color || 'linear-gradient(135deg,#6366f1,#8b5cf6)', borderRadius: 4, transition: 'width .5s' }} />
        </div>
      )
    }
