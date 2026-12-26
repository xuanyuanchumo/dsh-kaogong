/**
 * client/ui-kit.ts — 无状态小组件与共享样式常量（cycle-13 T-025 从 client.ts 拆出）
 *
 * 内容：entries 守卫 · Stat/Bar/Card/RichText/Sparkline 纯组件 · KV_* 与 G_* 样式常量 ·
 *       optionStyle/OptionRow/DIM_META/DimBlock/TagRow 判分辅助 · KaogongErrorBoundary。
 * React 约定：全组合唯一一份 require('react') 在此发生（combo factory 的 require
 * 参数经闭包对模块体可见），其余模块一律 import { h, React } from './ui-kit.js'——
 * bundler 合并后所有模块体共享 factory 单作用域，require 只允许发生这一次。
 */

const React = require('react')
export const h: typeof React.createElement = React.createElement
export { React }

/**
 * P0-F4：视图标准 api 签名（唯一事实源，字段可选降级由服务端契约保证）
 *
 * 研究 28 P1-2：泛型重载——显式 `api<StatsEnvelope>('/stats')` 时下游得到类型；
 * 不标注时 T 默认 any，与旧签名逐字等价（现有 29 处消费零改动、零运行时产物变化）。
 * 信封类型定义在 shared/types.ts（client 用 `import type`，verbatimModuleSyntax 完全擦除）。
 */
export type ViewApi = {
  <T = any>(p: string, opts?: any): Promise<T>
}

/**
 * cycle-25：RichText 图片点击放大 context（question-kit 的 QwZoomHost Provider 写入 openZoom 函数）。
 * 宿主视图在题目区外包 QwZoomHost 时，RichText 内 <img> 点击即弹全屏 Lightbox；
 * 未包 Provider 时 _currentValue 为 null，img 保持纯静态（零破坏降级）。
 */
export const KgZoomCtx: any = (React as any).createContext(null)

/** combo 单作用域事实（cycle-25）：question-kit.tsx 顶层的 QwZoomCtx 是 QwZoomHost Provider
 *  实际写入的 context，合并 bundle 内对本模块可见；本文件独立类型检查时以 declare 占位
 *  （tsc 零产物、bundler 不产生新顶层名，无重名风险）。运行时经 typeof 守卫安全回落。 */
declare const QwZoomCtx: any

/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
export const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

/**
 * cycle-52 状态管理收敛：localStorage 唯一门面。
 *
 * 收敛前实测 6 处直读散落 2 文件（client.tsx 视图偏好 3 处 / papers-view.tsx 申论草稿 3 处），
 * 其中 client.tsx:95 初始化**无 try/catch**——隐私模式/禁用存储时会抛错击穿渲染。
 * 统一到此门面：所有读写静默降级（失败返回兜底值），调用方零分支。
 * 注意：仅收敛「UI 偏好/草稿」这类轻量本地态；用户学习数据仍走 progress（ws 命名空间隔离，
 * 见 INCIDENTS.md cycle-15 决策），不要把 progress 也塞进 localStorage。
 */
export const kgStorage = {
  get(key: string, fallback: string = ''): string {
    try { return localStorage.getItem(key) || fallback } catch { return fallback }
  },
  set(key: string, value: string): void {
    try { localStorage.setItem(key, value) } catch { /* 隐私模式/配额满：静默降级，不影响主流程 */ }
  },
  remove(key: string): void {
    try { localStorage.removeItem(key) } catch { /* 同上 */ }
  },
}

    export const MOUNT_PATH = '/kaogong'
    export const PORTS = [8400, 8401, 8402, 8403, 8404]
    export const APP_NAME = 'dsh-kaogong'

    /* ── 组件树门面：实现已迁至 components/{primitives,composites}，视图 import 路径零改动 ──
       形态纪律：import + 独立 export（禁 export-from，hooks/index.ts:8-12 已验证）；
       combo 单作用域按名去重，实现体只在分层文件落一次（scripts/bundle-client.mjs pick()）。 */
    import { Stat, Bar } from './components/primitives/Stat.js'
    import { Card } from './components/primitives/Card.js'
    import { RichText } from './components/primitives/RichText.js'
    import { Sparkline, stageColor, alertColor } from './components/primitives/Sparkline.js'
    import { KgLoad, KgErr, KgEmpty } from './components/primitives/KgState.js'
    import { KgChips, G_BTN, G_BTN_ON, G_TAG, G_CHIP, KV_TAG } from './components/primitives/KgChips.js'
    import { optionStyle, OptionRow, DIM_META, DimBlock, TagRow } from './components/composites/OptionRow.js'
    import { KG_SOURCE_META, SourceBadge } from './components/composites/SourceBadge.js'
    export { Stat, Bar, Card, RichText, Sparkline, stageColor, alertColor,
      KgLoad, KgErr, KgEmpty, KgChips, G_BTN, G_BTN_ON, G_TAG, G_CHIP, KV_TAG,
      optionStyle, OptionRow, DIM_META, DimBlock, TagRow,
      KG_SOURCE_META, SourceBadge }

    export const KV_BTN = { border: '1px solid rgba(148,163,184,.35)', background: 'transparent', color: 'var(--text-muted,#64748b)', borderRadius: 8, padding: '3px 10px', fontSize: 11.5, cursor: 'pointer', fontFamily: 'inherit' }
    export const KV_TH = { fontWeight: 700, fontSize: 13.5, marginBottom: 12 }

    /**
     * 渲染错误边界（R9 纵深）。
     *
     * ── BL-UI-24：「重试」按钮曾是死按钮（第三轮审计发现）──
     * 收敛前 `onClick={() => this.setState({ err: null })}` **只清错误态**，
     * 不重跑失败的渲染、不重置子树 state。若错误是确定性的（同样的 props/state 必再抛），
     * 重渲染立刻再次抛错 → 又进边界 → 用户看到「点了闪一下又回来」，
     * 也就是 **C24「清状态 ≠ 重取数」教训在边界层的同族形态**。
     *
     * 正解：重试 = **换 key 强制重挂载子树**（React 对 key 变化一定重建），
     * 让子组件从干净 state 重新 mount；这样「偶发错误（如首帧数据未就绪）」能真正恢复，
     * 「确定性错误」也会稳定地再失败（而不是假装重试成功）。
     * 同时把 `retryCount` 透出到错误文案，用户能看出「已经试过 N 次」。
     */
    export class KaogongErrorBoundary extends React.Component {
      constructor(props: any) { super(props); this.state = { err: null, retryKey: 0 } }
      static getDerivedStateFromError(e: any) { return { err: String((e && e.message) || e) } }
      componentDidCatch(e: any) { try { console.error('[kaogong] 渲染降级:', e) } catch {} }
      render() {
        if (this.state.err) {
          return h('div', { className: 'kg-load', role: 'alert' },
            '面板渲染降级（宿主 GUI 不受影响）: ' + this.state.err,
            this.state.retryKey > 0
              ? h('span', { style: { fontSize: 11, opacity: .7, marginLeft: 8 } }, '已重试 ' + this.state.retryKey + ' 次')
              : null,
            h('button', {
              className: 'kg-navbtn',
              style: { marginLeft: 8 },
              // 清错误 + 递增 key：key 变化强制子树重建（真正重试，而非只擦掉错误）
              onClick: () => this.setState((s: any) => ({ err: null, retryKey: s.retryKey + 1 })),
            }, '重试'))
        }
        // key 参与子树身份：每次重试都让 children 从干净 state 重新 mount
        return h('div', { key: 'kg-eb-' + this.state.retryKey, style: { display: 'contents' } }, this.props.children)
      }
    }
