import { C_DANGER } from '../../components/primitives/ui-tokens.js'
// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    interface KgLoadProps { label?: string; pad?: number | string; flex?: boolean }
    export function KgLoad({ label, pad, flex }: KgLoadProps) {
      return <div className="kg-load" style={pad ? { padding: pad } : flex ? { flex: 1 } : undefined}><div className="kg-spin" role="status" />{label || null}</div>
    }
    interface KgErrProps { msg: any; label?: string; onRetry?: () => void }
    export function KgErr({ msg, label, onRetry }: KgErrProps) {
      return <div style={{ color: C_DANGER, fontSize: 13 }}>
        {(label || '加载失败') + ': ' + String(msg || '无数据')}
        {onRetry ? <button className="kg-navbtn" style={{ marginLeft: 8 }} onClick={onRetry}>↻ 重试</button> : null}
      </div>
    }
    interface KgEmptyProps { text: any; fontSize?: number; color?: string; pad?: number }
    export function KgEmpty({ text, fontSize, color, pad }: KgEmptyProps) {
      return <div style={{ fontSize: fontSize || 12, color: color || '#64748b', padding: pad ? pad + 'px 0' : undefined }}>{text}</div>
    }
