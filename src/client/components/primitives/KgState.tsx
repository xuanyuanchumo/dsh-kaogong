import { C_DANGER } from '../../components/primitives/ui-tokens.js'
// 从 ui-kit 原样迁移（combo 单作用域共享 React/h）
declare const React: any
declare const h: any

    interface KgLoadProps { label?: string; pad?: number | string; flex?: boolean }
    export function KgLoad({ label, pad, flex }: KgLoadProps) {
      return <div className="kg-load" style={pad ? { padding: pad } : flex ? { flex: 1 } : undefined}><div className="kg-spin" role="status" />{label || null}</div>
    }
    /**
     * 错误展示组件。
     *
     * ── BL-ERR-03：按 `retryable` 分流动作（不是所有错都该给「重试」）──
     *
     * 收敛前只有一个「重试」按钮，只要调用方传了 `onRetry` 就渲染——
     * 于是**不可重试**的错（缺参数、路径不存在、数据根非法）也显示「重试」。
     * 用户点下去必然同样失败，反复点几次后开始怀疑是插件坏了。
     * 这是「给用户一个注定无效的动作」，比不给动作更消耗信任。
     *
     * 语义分层（与 `shared/errors.ts` 的 `retryable` 定义同源）：
     *   · `retryable: true`  → 显示「重试」（稍后可能成功：数据在入库/服务刚启）
     *   · `retryable: false` → **不显示重试**，改为显示 `hint`（下一步该做什么）
     *   · `code` 缺省（旧端点未迁移）→ 保持旧行为（有 onRetry 就给重试）——
     *     渐进迁移期不能因为「没码」就剥夺已有能力。
     *
     * ⚠️ 向后兼容是硬要求：`msg`/`label`/`onRetry` 三参语义零变化，
     * 既有的 7 处 `<KgErr>` 调用点与 render 断言全部不受影响。
     */
    interface KgErrProps {
      msg: any
      label?: string
      onRetry?: () => void
      /** 错误码（来自 `shared/errors.ERROR_CODES`；缺省 = 旧端点未迁移） */
      code?: string
      /** 是否可重试（缺省按「有 onRetry 即可重试」处理，保持旧行为） */
      retryable?: boolean
      /** 下一步指引（不可重试时替代「重试」显示；**必须有可执行动作**） */
      hint?: string
    }
    export function KgErr({ msg, label, onRetry, code, retryable, hint }: KgErrProps) {
      /**
       * 动作分流判据：
       *   · 显式 `retryable === false` → 一定不给重试（即使调用方传了 onRetry——
       *     调用方通常无条件传，不给的话就无法统一接线）；
       *   · 其余 → 有 onRetry 就给重试（含 retryable=true 与未声明两种）。
       */
      const canRetry = retryable === false ? false : !!onRetry
      return <div style={{ color: C_DANGER, fontSize: 13 }} data-kg-err={code || undefined}>
        {(label || '加载失败') + ': ' + String(msg || '无数据')}
        {/**
         * 错误码以小字灰体显示在文案后——它**不是给普通用户看的**，
         * 而是让用户报障时能直接说出这个码（否则「池未就绪」四个字在不同上下文里
         * 可能指三种不同情况，客服/开发者无法定位）。可选缺失时完全不渲染。
         */}
        {code ? <span data-kg-err-code={code} style={{ marginLeft: 6, fontSize: 10, color: 'var(--text-faint,#94a3b8)', fontFamily: 'monospace' }}>{code}</span> : null}
        {canRetry ? <button className="kg-navbtn" style={{ marginLeft: 8 }} onClick={onRetry}>重试</button> : null}
        {/* 不可重试时给去路（hint 由调用方提供，含具体动作）；没有 hint 就不渲染空壳 */}
        {!canRetry && hint ? <span data-kg-err-hint="1" style={{ marginLeft: 8, fontSize: 11.5, color: 'var(--text-muted,#64748b)' }}>{hint}</span> : null}
      </div>
    }
    interface KgEmptyProps { text: any; fontSize?: number; color?: string; pad?: number }
    export function KgEmpty({ text, fontSize, color, pad }: KgEmptyProps) {
      return <div style={{ fontSize: fontSize || 12, color: color || '#64748b', padding: pad ? pad + 'px 0' : undefined }}>{text}</div>
    }
