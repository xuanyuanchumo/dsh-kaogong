// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    /** Card 通用卡片 props（title 可选；children 经显式声明传递——宿主 slots 契约的组件级等价物） */
    // 研究28 P0-1：title 放宽为 ReactNode（any）——允许 SVG 图标 + 文字数组替换结构性 emoji；
    // 字符串标题行为不变（渲染处直接输出），既有消费零影响。
    interface CardProps { title?: any; children?: any }
    export function Card({ title, children }: CardProps) {
      return (
        <div style={{ background: 'var(--surface-card,#fff)', borderRadius: 14, padding: 18, marginBottom: 14, boxShadow: '0 1px 3px rgba(0,0,0,.07)', border: '1px solid rgba(148,163,184,.12)' }}>
          {title ? <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 12 }}>{title}</div> : null}
          {children}
        </div>
      )
    }
