/**
 * graph/use-graph-engine-sync.ts — 图谱引擎的字段级同步（从 graph-view 的散落 effect 收拢）
 *
 * ── 为什么收拢成一个 hook ──
 *   引擎侧有七条**独立的字段级合并**同步：布局 / 过滤态 / 着色模型 / 掌握率 / 流动粒子 /
 *   路径高亮 / 聚焦。它们此前是七个并列的 `React.useEffect`，每条 3-6 行、入口完全同构
 *   （`const e = engineRef.current; if (!e || !e.ok) return; try { e.setX(...) } catch {}`）。
 *
 *   这个形态的代价不是行数，而是**读不出「引擎有哪些状态面」**：新增一个视觉开关时，
 *   得先翻完整段渲染代码才发现「哦，这里还有七条并列 effect」。
 *   收拢成 hook 后，调用点是一张**清单**：
 *     `useGraphEngineSync(engineRef, { layout, hiddenTypes, …, focusId })`
 *   —— 引擎的状态面在签名里一次看全。
 *
 * ── 语义零变化（逐条保留）──
 *   · 每条仍是独立 effect、独立依赖数组：一个字段变化不走其他字段的同步路径
 *     （合并成一个大 effect 会让「切布局」也重设着色模型，那是**行为变化**，不做）；
 *   · 引擎不可用（stub / 未装配）一律静默跳过，绝不在渲染期抛错；
 *   · 每条 setter 仍各自 try/catch（引擎内部异常不得冒泡到 React 渲染）。
 *
 * 纪律：hook 名 use* 前缀、只在组件顶层调用；顶层名 graph* 前缀（combo 单作用域）。
 */
import { React } from '../ui-kit.js'

/**
 * 把图谱引擎的七个字段面与 React 状态单向同步。
 * 每个字段一条独立 effect（依赖精确），任一引擎方法失败静默降级。
 */
export function useGraphEngineSync(engineRef: any, state: {
  layout: any
  hiddenTypes: any
  hiddenEdges: any
  showOrphans: any
  showLabels: any
  selected: any
  paint: any
  radiusBoost: any
  statsData: any
  flowOn: any
  pathState: any
  focusId: any
}, engineGeneration?: any) {
  const { layout, hiddenTypes, hiddenEdges, showOrphans, showLabels, selected, paint, radiusBoost, statsData, flowOn, pathState, focusId } = state
  const generation = engineGeneration && typeof engineGeneration.current === 'number' ? engineGeneration.current : 0
      // 布局模式同步
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        try { e.setLayout(layout) } catch {}
      }, [layout, generation])

      // 过滤/标签/选中同步
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        try { e.setView({ hiddenTypes, hiddenEdges, showOrphans, showLabels, selected }) } catch {}
      }, [hiddenTypes, hiddenEdges, showOrphans, showLabels, selected, generation])

      // W2b：着色模型 / 半径微调同步（引擎按字段级合并语义消费，不踩其他字段）
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        try { e.setView({ colorModel: paint, radiusBoost }) } catch {}
      }, [paint, radiusBoost, generation])

      // cycle-22 P1：掌握率表同步（tooltip 第三行；与「掌握度」着色模式同口径同数据源）
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        const mm = (statsData && statsData.mastery) || null
        try { e.setView({ masteryMap: mm }) } catch {}
      }, [statsData, generation])

      // cycle-15：流动粒子开关同步（字段级合并语义；关闭即恢复省电停帧）
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        try { e.setView({ flowParticles: flowOn }) } catch {}
      }, [flowOn, generation])

      // 路径高亮同步
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        try { e.setPath(pathState.path || null) } catch {}
      }, [pathState.path, generation])

      // 聚焦（1 跳邻域子图）同步
      React.useEffect(() => {
        const e = engineRef.current
        if (!e || !e.ok) return
        try { e.setFocus(focusId || null) } catch {}
      }, [focusId, generation])
}
