// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    /** 图谱区通用样式（纯对象，无 hook） */
    export const G_BTN = { border: '1px solid rgba(148,163,184,.35)', background: 'transparent', color: 'var(--text-muted,#64748b)', borderRadius: 8, padding: '3px 9px', fontSize: 11, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }
    export const G_BTN_ON = { background: 'rgba(99,102,241,.12)', borderColor: 'rgba(99,102,241,.5)', color: '#4f46e5', fontWeight: 700 }
    export const G_TAG = { background: 'rgba(148,163,184,.15)', color: '#475569', padding: '2px 8px', borderRadius: 20, fontSize: 10.5, fontWeight: 600, whiteSpace: 'nowrap' }
    export const G_CHIP = { border: '1px solid rgba(148,163,184,.35)', background: 'transparent', color: 'var(--text-faint)', borderRadius: 20, padding: '2px 9px', fontSize: 10.5, cursor: 'pointer', fontFamily: 'inherit', lineHeight: 1.6 }
    export const KV_TAG = { background: 'var(--tag-bg,#eef2ff)', color: 'var(--text-brand,#4338ca)', padding: '2px 9px', borderRadius: 20, fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }
    /**
     * cycle-44（chips 组件化）：KgChips —— 五套手写 chip 行（graph/obs/papers/study/
     * question-kit 各自 Object.assign(G_CHIP, …)）收敛为单一事实源。
     * 全 props 可选缺失降级（R4 纪律）；active 态由调用方声明，组件不做场景推断。
     * cycle-44b：icon 支持任意 ReactNode（graph-view 节点色点/边色条形态）——
     * 字符串走文本 chip，ReactNode 直接渲染（调用方负责形状）。
     */
    interface KgChipItem { key: string; text: string; icon?: any; active?: boolean; style?: any; title?: string }
    interface KgChipsProps { items: KgChipItem[]; onPick?: (key: string) => void; gap?: number }
    export function KgChips({ items, onPick, gap }: KgChipsProps) {
      const list = Array.isArray(items) ? items.filter(Boolean) : []
      if (!list.length) return null
      return <div style={{ display: 'flex', gap: gap != null ? gap : 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {list.map(it => {
          const base = Object.assign({}, G_CHIP, it.active ? G_BTN_ON : {}, it.style || {})
          return <button key={it.key} title={it.title || undefined} style={base}
            onClick={onPick ? () => onPick(it.key) : undefined}>
            {it.icon != null ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{it.icon}{it.text}</span> : it.text}
          </button>
        })}
      </div>
    }
