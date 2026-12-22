// 从 ui-kit 原样迁移；RichText 从 primitives 取用
declare const React: any
declare const h: any
import { RichText } from '../primitives/RichText.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../../components/primitives/ui-tokens.js'
import { KV_TAG } from '../primitives/KgChips.js'
import { KgIcon } from '../primitives/KgIcon.js'

    /**
     * R14：复杂度治理辅助——把「选项渲染 / 标注块 / 标签行」三处高频重复
     * 从各视图内联三元中提出来，既降分支密度也让样式口径统一。
     */
    export function optionStyle(state: any) {
      // state: 'idle' | 'chosen' | 'right' | 'wrong'
      if (state === 'right') return { border: C_SUCCESS, bg: 'rgba(16,185,129,.09)', badge: C_SUCCESS, color: '#fff' }
      if (state === 'wrong') return { border: C_DANGER, bg: 'rgba(239,68,68,.08)', badge: C_DANGER, color: '#fff' }
      if (state === 'chosen') return { border: C_BRAND, bg: 'rgba(99,102,241,.08)', badge: C_BRAND, color: '#fff' }
      return { border: 'rgba(148,163,184,.3)', bg: 'transparent', badge: 'rgba(148,163,184,.15)', color: 'inherit' }
    }
    export function OptionRow({ label, text, state, onClick, disabled }: any) {
      const st = optionStyle(state)
      // cycle-22：选项可携带配图占位（资料分析公式图/数学运算图/判断推理选项图）——
      // 含 kgimg:// 占位的选项文本走 RichText 渲染出图，纯文本走原链路（零变化）。
      const hasImg = typeof text === 'string' && text.includes('kgimg://')
      const body = hasImg ? h(RichText, { text, fontSize: 13 }) : text
      return h('button', {
        type: 'button',
        disabled: !!disabled,
        'aria-pressed': state === 'chosen' || state === 'right' || state === 'wrong',
        style: { display: 'flex', gap: 10, alignItems: 'flex-start', width: '100%', textAlign: 'left', font: 'inherit', padding: '10px 12px', border: '2px solid ' + st.border, background: st.bg, borderRadius: 10, marginTop: 8, cursor: disabled ? 'default' : 'pointer', fontSize: 13, lineHeight: 1.6 },
        onClick: disabled ? undefined : onClick,
      },
        h('div', { style: { width: 24, height: 24, borderRadius: '50%', background: st.badge, color: st.color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 12, flexShrink: 0 } }, label),
        h('div', { style: { flex: 1, minWidth: 0 } }, body))
    }
    /** 五维标注块：kind ∈ analysis/kadian/reasoning/fastest/pitfalls/mother
     *  icon 为 KgIcon 语义 key（全量 emoji 清理，no-emoji-icons）。 */
    export const DIM_META = {
      analysis: { icon: 'method', title: '解析', color: 'var(--text-faint)', border: 'rgba(148,163,184,.4)' },
      kadian: { icon: 'topics', title: '考点定位', color: C_BRAND, border: C_BRAND },
      reasoning: { icon: 'graph', title: '解题推理链', color: '#0ea5e9', border: '#0ea5e9' },
      fastest: { icon: 'alert', title: '最快解法（考场用）', color: C_WARN, border: C_WARN },
      pitfalls: { icon: 'alert', title: '易错点', color: C_DANGER, border: C_DANGER },
      mother: { icon: 'puzzle', title: '母题思维', color: '#8b5cf6', border: '#8b5cf6' },
    }
    export function DimBlock({ kind, text }: any) {
      const m = (DIM_META as Record<string, any>)[kind]
      if (!m || !text) return null
      return h('div', { style: { marginBottom: 10, padding: 12, background: 'rgba(148,163,184,.07)', borderRadius: 10, borderLeft: '3px solid ' + m.border } },
        h('div', { style: { fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: m.color } }, h(KgIcon, { name: m.icon, decorative: true }), ' ' + m.title),
        h(RichText, { text }))
    }
    /** 标签行 */
    export function TagRow({ items }: any) {
      const list = (items || []).filter(Boolean)
      if (!list.length) return null
      return h('div', { style: { display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' } },
        list.map((it: any, i: any) => h('span', { key: i, style: { ...KV_TAG, ...(it.style || {}) } }, it.text)))
    }
