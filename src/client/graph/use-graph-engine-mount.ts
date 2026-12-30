/**
 * graph/use-graph-engine-mount.ts — 图谱引擎的装配与拆卸（从 graph-view 的 effect 外提）
 *
 * 承接：activeNodes/activeEdges 派生（子图模式换源）+ 引擎创建/销毁 effect。
 *
 * 为什么外提：这段是**引擎生命周期**——创建（含 stub 降级）→ 写入 engineRef → 记录 canvasOk
 * → 卸载时 destroy。它与「渲染什么」无关，只与「引擎在不在」有关。留在视图里会让人
 * 误以为改布局/样式需要动它。
 *
 * 语义零变化（逐条保留）：
 *   · 依赖仍是 [raw, activeNodes, activeEdges]：数据或子图换源即重建；
 *   · canvas/wrap 缺失（未挂载/被条件移除）静默不装配；
 *   · 构造抛错 → 降级 graphEngineStub（面板仍能显示统计），并 console.warn 留痕；
 *   · cleanup 里 aliveRef=false 防跨代 setState，并 destroy 引擎、清 engineRef。
 *
 * 纪律：hook 名 use* 前缀；顶层名 graph* 前缀（combo 单作用域）。
 */
import { React } from '../ui-kit.js'
import { createGraphEngine } from './graph-engine.js'
import { graphEngineStub, graphReadPresetLayout, graphReadLayers } from './graph-analytics.js'

/**
 * 装配/拆卸图谱引擎，返回实际渲染的节点与边（子图模式下换成子图源）。
 * 引擎句柄写回 engineRef，可用性写回 canvasOk。
 */
export function useGraphEngineMount(refs: any, deps: any) {
  const { canvasRef, wrapRef, miniRef, engineRef, aliveRef, pathRequestRef, engineGeneration } = refs
  const { raw, subData, nodes, edges, nodeMeta, edgeMeta, setSelected, setCanvasOk } = deps

      /* ── 引擎装配（数据变化即重建；canvas/wrap 缺失时静默降级） ──
         cycle-29 P1：子图模式优先——subData 非空时引擎装配子图（nodes/edges 换源，
         其余配置同构）；返回全图 = subData 置空 → effect 依 [activeNodes, activeEdges] 自动重建。 */
      const activeNodes: any[] = (subData && Array.isArray(subData.nodes) && subData.nodes.length) ? subData.nodes : nodes
      const activeEdges: any[] = (subData && Array.isArray(subData.edges)) ? subData.edges : edges
      React.useEffect(() => {
        aliveRef.current = true
        const canvas = canvasRef.current
        const wrap = wrapRef.current
        if (!canvas || !wrap) return
        let eng: any = null
        try {
          eng = createGraphEngine({
            canvas, wrap, nodes: activeNodes, edges: activeEdges,
            presetLayout: graphReadPresetLayout(raw),
            layers: graphReadLayers(raw),
            nodeMeta, edgeMeta,
            miniCanvas: miniRef.current,   // W2b：小地图 canvas（可能为 null，引擎自行降级）
            onSelect: (id: any) => { try { setSelected(id == null ? null : String(id)) } catch {} },
            onRequestPath: (from: any, to: any) => { try { pathRequestRef.current && pathRequestRef.current(from, to) } catch {} },
          })
        } catch (e) {
          try { console.warn('[kaogong] 图谱引擎初始化失败（已降级为统计视图）:', e) } catch {}
          eng = graphEngineStub()
        }
        engineRef.current = eng
        // 代次只增不减：数据/子图换源重建后，同步层据此把当前受控视图重放到新引擎。
        if (engineGeneration) engineGeneration.current = (engineGeneration.current || 0) + 1
        setCanvasOk(!!(eng && eng.ok))
        return () => {
          aliveRef.current = false
          try { if (eng && eng.destroy) eng.destroy() } catch {}
          engineRef.current = null
        }
      }, [raw, activeNodes, activeEdges])
  return { activeNodes, activeEdges }
}
