/**
 * client/component-registry.ts — 组件树单一事实源（2026-11-30 统一收敛）
 * 与 view-registry 分工：view-registry 管「页面路由」，本表管「组件复用目录」。
 * 惰性纪律：只登记 module + exportName 描述，**不 import 任何组件模块**——
 *   ① 无环风险（不碰 entry client.js）；② 改视图不触发注册表重编译；
 *   ③ 与 view-registry「运行时引用与元数据分离」同款架构纪律。
 * 纯数据 + 纯函数，零 hook、零 IO、零 import。
 */
export type ComponentLayer = 'primitive' | 'composite' | 'domain'

export interface ComponentEntry {
  key: string
  layer: ComponentLayer
  module: string
  exportName: string
  desc: string
}

/** 全部可复用组件（47 条：按导出符号自动盘点，排除内部子组件与纯样式/工具函数） */
export const COMPONENT_REGISTRY: ComponentEntry[] = [
  { key: 'ui.stat', layer: 'primitive', module: './components/primitives/Stat.js', exportName: 'Stat', desc: 'Stat 组件' },
  { key: 'ui.bar', layer: 'primitive', module: './components/primitives/Stat.js', exportName: 'Bar', desc: 'Bar 组件' },
  { key: 'ui.card', layer: 'primitive', module: './components/primitives/Card.js', exportName: 'Card', desc: 'Card 组件' },
  { key: 'ui.rich-text', layer: 'primitive', module: './components/primitives/RichText.js', exportName: 'RichText', desc: 'RichText 组件' },
  { key: 'ui.sparkline', layer: 'primitive', module: './components/primitives/Sparkline.js', exportName: 'Sparkline', desc: 'Sparkline 组件' },
  { key: 'ui.kg-load', layer: 'primitive', module: './components/primitives/KgState.js', exportName: 'KgLoad', desc: 'KgLoad 组件' },
  { key: 'ui.kg-err', layer: 'primitive', module: './components/primitives/KgState.js', exportName: 'KgErr', desc: 'KgErr 组件' },
  { key: 'ui.kg-empty', layer: 'primitive', module: './components/primitives/KgState.js', exportName: 'KgEmpty', desc: 'KgEmpty 组件' },
  { key: 'ui.kg-chips', layer: 'primitive', module: './components/primitives/KgChips.js', exportName: 'KgChips', desc: 'KgChips 组件' },
  { key: 'ui.kaogong-error-boundary', layer: 'primitive', module: './ui-kit.js', exportName: 'KaogongErrorBoundary', desc: '渲染降级边界（class extends React.Component，留 ui-kit 避免 TDZ）' },
  { key: 'ui.option-row', layer: 'composite', module: './components/composites/OptionRow.js', exportName: 'OptionRow', desc: 'OptionRow 组件' },
  { key: 'ui.dim-block', layer: 'composite', module: './components/composites/OptionRow.js', exportName: 'DimBlock', desc: 'DimBlock 组件' },
  { key: 'ui.tag-row', layer: 'composite', module: './components/composites/OptionRow.js', exportName: 'TagRow', desc: 'TagRow 组件' },
  { key: 'ui.source-badge', layer: 'composite', module: './components/composites/SourceBadge.js', exportName: 'SourceBadge', desc: 'SourceBadge 组件' },
  { key: 'question.qw-zoom-host', layer: 'composite', module: './question/question-kit.js', exportName: 'QwZoomHost', desc: 'QwZoomHost 组件' },
  { key: 'question.qw-number-badge', layer: 'composite', module: './question/question-kit.js', exportName: 'QwNumberBadge', desc: 'QwNumberBadge 组件' },
  { key: 'question.qw-source-meta', layer: 'composite', module: './question/question-kit.js', exportName: 'QwSourceMeta', desc: 'QwSourceMeta 组件' },
  { key: 'question.qw-type-tag', layer: 'composite', module: './question/question-kit.js', exportName: 'QwTypeTag', desc: 'QwTypeTag 组件' },
  { key: 'question.qw-material', layer: 'composite', module: './question/question-kit.js', exportName: 'QwMaterial', desc: 'QwMaterial 组件' },
  { key: 'question.qw-stem', layer: 'composite', module: './question/question-kit.js', exportName: 'QwStem', desc: 'QwStem 组件' },
  { key: 'question.qw-options', layer: 'composite', module: './question/question-kit.js', exportName: 'QwOptions', desc: 'QwOptions 组件' },
  { key: 'question.qw-answer-dims', layer: 'composite', module: './question/question-kit.js', exportName: 'QwAnswerDims', desc: 'QwAnswerDims 组件' },
  { key: 'question.qw-exam-navigator', layer: 'composite', module: './question/question-kit.js', exportName: 'QwExamNavigator', desc: 'QwExamNavigator 组件' },
  { key: 'question.qw-question-card', layer: 'composite', module: './question/question-kit.js', exportName: 'QwQuestionCard', desc: 'QwQuestionCard 组件' },
  { key: 'question.qw-paper-mode', layer: 'composite', module: './question/question-kit.js', exportName: 'QwPaperMode', desc: 'QwPaperMode 组件' },
  { key: 'question.qw-lightbox', layer: 'composite', module: './question/question-lightbox.js', exportName: 'QwLightbox', desc: 'QwLightbox 组件' },
  { key: 'question.qw-zoom-img', layer: 'composite', module: './question/question-lightbox.js', exportName: 'QwZoomImg', desc: 'QwZoomImg 组件' },
  { key: 'view.native-dashboard-view', layer: 'domain', module: './views/study-view.js', exportName: 'NativeDashboardView', desc: 'NativeDashboardView 组件' },
  { key: 'view.native-practice-view', layer: 'domain', module: './views/study-view.js', exportName: 'NativePracticeView', desc: 'NativePracticeView 组件' },
  { key: 'view.native-wrongbook-view', layer: 'domain', module: './views/study-view.js', exportName: 'NativeWrongbookView', desc: 'NativeWrongbookView 组件' },
  { key: 'view.native-tuxing-view', layer: 'domain', module: './views/study-view.js', exportName: 'NativeTuxingView', desc: 'NativeTuxingView 组件' },
  { key: 'view.native-exam-view', layer: 'domain', module: './views/papers-view.js', exportName: 'NativeExamView', desc: 'NativeExamView 组件' },
  { key: 'view.native-papers-view', layer: 'domain', module: './views/papers-view.js', exportName: 'NativePapersView', desc: 'NativePapersView 组件' },
  { key: 'view.native-topics-view', layer: 'domain', module: './views/papers-view.js', exportName: 'NativeTopicsView', desc: 'NativeTopicsView 组件' },
  { key: 'view.topic-method-view', layer: 'domain', module: './views/papers-view.js', exportName: 'TopicMethodView', desc: 'TopicMethodView 组件' },
  { key: 'view.topic-method-hub', layer: 'domain', module: './views/papers-view.js', exportName: 'TopicMethodHub', desc: 'TopicMethodHub 组件' },
  { key: 'view.native-essay-view', layer: 'domain', module: './views/papers-view.js', exportName: 'NativeEssayView', desc: 'NativeEssayView 组件' },
  { key: 'view.native-graph-view', layer: 'domain', module: './views/graph-view.js', exportName: 'NativeGraphView', desc: 'NativeGraphView 组件' },
  { key: 'obs.native-obs-view', layer: 'domain', module: './views/obs-view.js', exportName: 'NativeObsView', desc: 'NativeObsView 组件' },
  { key: 'repos.native-repos-view', layer: 'domain', module: './views/repos-view.js', exportName: 'NativeReposView', desc: 'NativeReposView 组件' },
  { key: 'pool.native-pool-view', layer: 'domain', module: './views/pool-view.js', exportName: 'NativePoolView', desc: 'NativePoolView 组件' },
  { key: 'hs13.native-huasheng13-view', layer: 'domain', module: './views/huasheng13-view.js', exportName: 'NativeHuasheng13View', desc: 'NativeHuasheng13View 组件' },
  { key: 'hs13.hs13-markdown', layer: 'domain', module: './views/huasheng13-md.js', exportName: 'Hs13Markdown', desc: 'Hs13Markdown 组件' },
  { key: 'hs13.hs13-snippet', layer: 'domain', module: './views/huasheng13-md.js', exportName: 'Hs13Snippet', desc: 'Hs13Snippet 组件' },
  { key: 'view.native-plan-view', layer: 'domain', module: './views/plan-view.js', exportName: 'NativePlanView', desc: 'NativePlanView 组件' },
  { key: 'view.native-search-view', layer: 'domain', module: './views/plan-view.js', exportName: 'NativeSearchView', desc: 'NativeSearchView 组件' },
  { key: 'view.native-method-view', layer: 'domain', module: './views/plan-view.js', exportName: 'NativeMethodView', desc: 'NativeMethodView 组件' },

]

const MAP = new Map<string, ComponentEntry>(COMPONENT_REGISTRY.map(e => [e.key, e]))

/** 按 key 取组件描述（惰性，非组件实例）；未知返回 null，与 viewMeta 同纪律。 */
export function resolveComponent(key: string): ComponentEntry | null {
  return MAP.get(String(key || '')) || null
}
export function componentsByLayer(layer: ComponentLayer): ComponentEntry[] {
  return COMPONENT_REGISTRY.filter(e => e.layer === layer)
}
export function auditComponentRegistry(): string[] {
  const problems: string[] = []
  const keys = new Set<string>()
  for (const e of COMPONENT_REGISTRY) {
    if (!e.key || keys.has(e.key)) problems.push('组件 key 重复或为空: ' + e.key)
    keys.add(e.key)
    if (!['primitive', 'composite', 'domain'].includes(e.layer)) problems.push(e.key + ' layer 非法')
    if (!e.module || !e.exportName || !e.desc) problems.push(e.key + ' 缺 module/exportName/desc')
  }
  return problems
}
