// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    /** Stat 单指标卡 props */
    interface StatProps {
      v: any
      l: string
      color?: string
      /**
       * 可选的口径/说明（MA-12）：悬停可见，且作为 aria-label 的补充说明。
       * 为什么加在 Stat 而不是让调用方包一层 div：
       *   指标卡本身是「数字 + 标签」的叶子节点，口径说明与它是**同一件事**；
       *   调用方包 div 会让无鼠标用户（键盘/读屏）拿不到这层信息。
       * 向后兼容：不传 title 时渲染与旧版完全一致（title 属性不出现在 DOM 上）。
       */
      title?: string
    }
    export function Stat({ v, l, color, title }: StatProps) {
      return (
        <div
          title={title}
          /* aria-label 会把 div 里的可见文本从可访问名称里顶掉 —— 必须把它拼进去（数字 + 标签 + 口径） */
          aria-label={title ? `${String(v)} ${l}。${title}` : undefined}
          style={{ background: 'var(--surface-card,#fff)', borderRadius: 14, padding: '16px 8px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,.07)', border: '1px solid rgba(148,163,184,.12)' }}
        >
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
