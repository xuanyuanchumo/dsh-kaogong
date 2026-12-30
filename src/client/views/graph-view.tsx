/**
 * graph-view.ts — NativeGraphView 原生交互图谱视图（cycle-13 T-025 从 client.ts 拆出）
 * 契约 §3：Canvas 2D 力导向 + 搜索/类型过滤/布局切换/路径分析；引擎见 ./graph-engine.ts。
 * W2b 功能升级包：着色模式（类型/社区/PageRank/中介/度）+ 图例卡（节点/边过滤）+
 * 小地图 + 导出 PNG + 布局过渡动画（引擎侧）+ 键盘快捷键 + 度分布直方图 +
 * 空态/加载骨架 + 视觉现代化（精灵渐变/脉冲环/弧线/玻璃拟态）。
 */

import { h, React, entries, Stat, Bar, Card, MOUNT_PATH } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { graphFetchSubgraph, graphNormalizeNeighborhood, graphDeriveImpact } from '../graph/graph-subgraph.js'
import { graphLocalAnalytics, graphLocalBetweenness, GRAPH_NODE_META, GRAPH_EDGE_META } from '../graph/graph-analytics.js'
// cycle-60 R13：四个只读查询原语外提（复杂度治理，cycle-13 固定拆法）
import { graphDegreeOf, graphPrOf, graphCommunityOf, graphNeighborRows } from '../graph/graph-lookup.js'
// 债务清理：双源取数迁统一 hook（cancelled 防御 + pathsKey 依赖由 hook 统一承担）
import { useApiMany, useAutoRetry } from '../hooks/index.js'
import { GraphDetailDrawer } from './graph-drawer.js'
import { GraphToolbar, GraphLegendCard } from './graph-panel.js'
import { graphViewPaint, graphViewHist, graphViewSearchMatches, graphViewMetrics } from '../graph/graph-view-derive.js'
import { useGraphEngineSync } from '../graph/use-graph-engine-sync.js'
import { useGraphEngineMount } from '../graph/use-graph-engine-mount.js'
import { GraphCanvasOverlays, GraphPathStatus } from './graph-status.js'
import { useGraphNarrow, graphViewHandlers, graphExportSession } from './graph-interactions.js'

    /* ── cycle-15：布局三态序列 + 文案（工具条按钮与键盘 l 键共用同一序列，单一事实源）──
       force=FR 力导向 · layered=Kahn 拓扑分层 · circular=语义环形（NODE_META.layer 层序圆周）。 */
    const KG_LAYOUTS = ['force', 'layered', 'circular']
    const KG_LAYOUT_LABEL: any = { force: '布局：力导向', layered: '布局：分层', circular: '布局：环形' }
    const kgNextLayout = (v: any) => KG_LAYOUTS[(KG_LAYOUTS.indexOf(String(v)) + 1) % KG_LAYOUTS.length]

    /**
     * NativeGraphView — 契约 §3 的原生交互图谱（真组件；hook 数量恒定）。
     * cycle-24 P0-1 取数下沉：props 收窄为 { api, wsKey, statsApi?, onGo? }，
     * /api/graph 与 /api/stats 由视图自治拉取（原 data.g 由父层 Promise.all 下发）。
     * api 必传；statsApi 缺省复用 api；onGo 供节点直达业务视图。
     */
    interface GraphViewProps {
      api: ViewApi
      wsKey?: string
      statsApi?: ViewApi
      onGo?: (v: string, params?: Record<string, unknown>) => void
    }


    export function NativeGraphView(props: GraphViewProps) {
      const liveRef = React.useRef({})
      liveRef.current = { api: props && props.api, wsKey: props && props.wsKey }   // 每次渲染刷新最新 props（供异步回调用）

      /* ── 自治取数（R9：hooks 全部在组件顶部，跨渲染数量恒定） ── */
      // 债务清理：双源手写 cancelled effect 迁 useApiMany（5 源仪表盘同款）。
      // 旧形态：apiFn = props.api || props.statsApi，/graph 主源 + /stats 弱源（statsApi||apiFn）。
      // 路由注册（client.tsx:119）恒传 statsApi=api，故单一 fetcher 与旧语义等价；stats 弱依赖
      // fallbackNull=true（失败不阻塞图谱，派生 stats=null 与旧 .catch(()=>null) 一致）。
      const apiFn: any = (props && props.api) || (props && (props as any).statsApi)
      /**
       * cycle-36（业务闭环修复）：图谱空态文案承诺「数据层就绪后自动恢复」，
       * 但此前 graph 视图只在挂载时取一次 —→ 用户装好题库/等完入库后图谱仍是空的，
       * 必须切走再切回。这里用刷新令牌（tick）参与 useApiMany 的 deps：
       * 空态（无节点）时按退避自动重取，拿到节点即停表。
       * 与教训「永久 spinner」同源纪律：任何『空态 + 承诺自动恢复』都必须有显式令牌参与依赖。
       */
      const [graphTick, setGraphTick] = React.useState(0)
      const { data: gData, loading: graphLoading } = useApiMany(apiFn, [
        { key: 'graph', path: '/graph' },
        { key: 'stats', path: '/stats', fallbackNull: true },
      ], [graphTick])
      const graphData: any = (gData && gData.graph) || {}
      const statsData: any = gData && gData.stats

      const raw: any = graphData || {}
      const nodes: any[] = Array.isArray(raw.nodes) ? raw.nodes : []
      const edges: any[] = Array.isArray(raw.edges) ? raw.edges : []
      // 空态自动恢复：仅在「非加载、无节点」时排程重取（加载中不抢跑，有节点不空转）
      const graphEmpty = !graphLoading && nodes.length === 0
      const graphAuto = useAutoRetry(graphEmpty, () => setGraphTick((t: any) => t + 1))
      React.useEffect(() => {
        // stats 弱依赖可失败；拿到节点即确认空态恢复，清零退避。
        if (!graphLoading && nodes.length > 0) graphAuto.reset()
      }, [graphLoading, gData, graphAuto.reset])
      const nodeMeta: any = (raw.nodeMeta && typeof raw.nodeMeta === 'object') ? raw.nodeMeta : GRAPH_NODE_META
      const edgeMeta: any = (raw.edgeMeta && typeof raw.edgeMeta === 'object') ? raw.edgeMeta : GRAPH_EDGE_META
      const stats: any = statsData

      /* ── hooks：全部在组件顶部，跨渲染数量恒定（R9） ── */
      const canvasRef = React.useRef(null)
      const wrapRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const engineGeneration = React.useRef(0)
      const searchRef = React.useRef(null)
      const miniRef = React.useRef(null)   // W2b：小地图 canvas（150100，DPR 感知由引擎负责）
      const aliveRef = React.useRef(true)
      const pathRequestRef = React.useRef(null)
      const [graphExportScope] = React.useState(() => graphExportSession())
      React.useEffect(() => {
        graphExportScope.activate()
        return () => { graphExportScope.dispose() }
      }, [graphExportScope])

      const [selected, setSelected] = React.useState(null)
      const [layout, setLayout] = React.useState('force')
      const [showLabels, setShowLabels] = React.useState(true)
      const [hiddenTypes, setHiddenTypes] = React.useState(() => new Set())
      const [hiddenEdges, setHiddenEdges] = React.useState(() => new Set())
      const [showOrphans, setShowOrphans] = React.useState(true)
      const [searchQ, setSearchQ] = React.useState('')
      const [searchHit, setSearchHit] = React.useState(0)
      const [pathState, setPathState] = React.useState({ from: null, to: null, path: null, loading: false, error: null })
      const [narrow, setNarrow] = React.useState(false)
      const [canvasOk, setCanvasOk] = React.useState(true)
      const [focusId, setFocusId] = React.useState(null)
      // cycle-29 P1：子图模式（图谱节点按需加载）——服务端 /api/graph/neighborhood（k 跳邻域）
      // 与 /api/graph/impact（反向可达影响面）端点早已声明并实现，但 UI 一直未消费。
      // subData = { kind:'neighborhood'|'impact', center, depth?, label, nodes, edges, idSet }
      // 非空时引擎只渲染子图（全图分析面板/图例保持全图口径；面包屑一键返回全图）。
      const [subData, setSubData] = React.useState(null)
      const [subLoading, setSubLoading] = React.useState(false)
      const [subErr, setSubErr] = React.useState(null)
      // W2b 新增：着色模式 / 半径随指标 / 图例折叠
      const [colorMode, setColorMode] = React.useState('type')
      const [radiusBoost, setRadiusBoost] = React.useState(false)
      const [legendOpen, setLegendOpen] = React.useState(true)
      const [flowOn, setFlowOn] = React.useState(false)   // cycle-15：边流动粒子开关（opt-in，开启期间引擎保持 rAF）

      // 本地降级分析（analytics 缺失时作为唯一事实源；也用于抽屉的任意节点 PageRank）
      const local: any = React.useMemo(() => graphLocalAnalytics(nodes, edges), [nodes, edges])
      const nodeIndex: any = React.useMemo(() => {
        const m: any = {}
        for (const n of nodes) if (n && n.id != null) m[String(n.id)] = n
        return m
      }, [nodes])
      const typeChips: any[] = React.useMemo(() => {
        const seen: any = {}
        for (const n of nodes) if (n && n.type) seen[String(n.type)] = true
        return Object.keys(seen).map(t => ({ type: t, meta: nodeMeta[t] || GRAPH_NODE_META[t] || { label: t, color: 'var(--text-faint)', icon: '•', layer: 0 } }))
          .sort((a, b) => (a.meta.layer || 0) - (b.meta.layer || 0) || String(a.meta.label).localeCompare(String(b.meta.label)))
      }, [nodes, nodeMeta])
      const edgeChips: any[] = React.useMemo(() => {
        const seen: any = {}
        for (const e of edges) if (e && e.rel) seen[String(e.rel)] = true
        return Object.keys(seen).map(r => ({ rel: r, meta: edgeMeta[r] || GRAPH_EDGE_META[r] || { label: r, color: 'var(--text-faint)' } }))
      }, [edges, edgeMeta])
      // W2b：节点/边类型计数（图例卡显示；确定性）
      const typeCounts: any = React.useMemo(() => {
        const m: any = {}
        for (const n of nodes) if (n && n.type) m[String(n.type)] = (m[String(n.type)] || 0) + 1
        return m
      }, [nodes])
      const edgeCounts: any = React.useMemo(() => {
        const m: any = {}
        for (const e of edges) if (e && e.rel) m[String(e.rel)] = (m[String(e.rel)] || 0) + 1
        return m
      }, [edges])
      /* ── 派生计算已下沉 graph/graph-view-derive.ts（纯函数，可单测；此处只接线） ── */
      const paint: any = React.useMemo(
        () => graphViewPaint(raw, nodes, edges, local, colorMode, radiusBoost, stats),
        [raw, nodes, edges, local, colorMode, radiusBoost],
      )
      const hist: any[] = React.useMemo(() => graphViewHist(raw, local), [raw, local])
      const searchMatches: any[] = React.useMemo(() => graphViewSearchMatches(nodes, searchQ), [searchQ, nodes])
      const metrics: any = React.useMemo(
        () => graphViewMetrics(raw, nodes, edges, local),
        [raw, nodes, edges, local],
      )

      /* ── 异步回调（组件卸载后不再 setState） ── */
      const requestPath = React.useCallback(async (from: any, to: any) => {
        if (!from || !to || from === to) return
        setPathState({ from, to, path: null, loading: true, error: null })
        try {
          let d: any = null
          const api = liveRef.current && liveRef.current.api
          const qs = '?from=' + encodeURIComponent(String(from)) + '&to=' + encodeURIComponent(String(to))
          if (typeof api === 'function') d = await api('/graph/path' + qs)
          else if (typeof fetch === 'function') {
            const ws = liveRef.current && liveRef.current.wsKey
            const r = await fetch(MOUNT_PATH + '/api/graph/path' + qs + (ws ? '&ws=' + encodeURIComponent(String(ws)) : ''))
            d = await r.json()
          }
          if (!aliveRef.current) return
          if (d && d.found && Array.isArray(d.path) && d.path.length) setPathState({ from, to, path: d.path, loading: false, error: null })
          else setPathState({ from, to, path: null, loading: false, error: '两节点之间暂无无向可达路径' })
        } catch {
          // 静默降级：端点未就绪/网络失败不抛到渲染期，仅给一行灰字提示
          if (aliveRef.current) setPathState({ from, to, path: null, loading: false, error: '路径服务未就绪（已静默降级）' })
        }
      }, [])
      pathRequestRef.current = requestPath

      const locate = React.useCallback((id: any) => {
        setSelected(id == null ? null : String(id))
        try {
          const e = engineRef.current
          if (e && e.ok) e.focusNode(String(id))
        } catch {}
      }, [])

      /* ── cycle-29 P1：子图取数（按需加载；崩溃安全：任何失败收敛为灰字提示）──
         纯函数族外提到 graph-subgraph.ts（cycle-13 教训①拆法：只读外提+参数穿线），
         本处只保留状态编排（setState），O(V+E) 归一化在模块层。 */
      const loadSubgraph = React.useCallback(async (kind: any, id: any, depth: any) => {
        const nid = String(id == null ? '' : id)
        if (!nid || !nid.includes(':')) return   // 节点 id 形如 type:key，防御性只对合规 id 提供
        setSubLoading(true); setSubErr(null)
        try {
          const api = liveRef.current && liveRef.current.api
          const wsKey = liveRef.current && liveRef.current.wsKey
          const d = await graphFetchSubgraph(String(kind), nid, Number(depth) || 1, api, wsKey)
          const norm = String(kind) === 'impact'
            ? graphDeriveImpact(d, nodeIndex, edges)
            : graphNormalizeNeighborhood(d, nodeIndex, Number(depth) || 1)
          if (!aliveRef.current) return
          if (!norm.nodes || !norm.nodes.length) { setSubErr('子图为空（可能是孤儿节点或未知节点）'); setSubLoading(false); return }
          setSubData(norm); setSelected(null); setFocusId(null)
          setSubLoading(false)
        } catch (e: any) {
          if (aliveRef.current) { setSubErr(String((e && e.message) || e)); setSubLoading(false) }
        }
      }, [nodes, edges, nodeIndex])
      /* ── 引擎装配/拆卸已收进 useGraphEngineMount（graph/use-graph-engine-mount.ts） ── */
      const { activeNodes, activeEdges } = useGraphEngineMount(
        { canvasRef, wrapRef, miniRef, engineRef, aliveRef, pathRequestRef, engineGeneration },
        { raw, subData, nodes, edges, nodeMeta, edgeMeta, setSelected, setCanvasOk },
      )

      /* ── 引擎字段级同步收拢为 useGraphEngineSync（七条独立 effect 的清单式入口，见 graph/use-graph-engine-sync.ts） ── */
      useGraphEngineSync(engineRef, {
        layout, hiddenTypes, hiddenEdges, showOrphans, showLabels, selected, paint, radiusBoost,
        statsData, flowOn, pathState, focusId,
      }, engineGeneration)

      /* ── 窄屏测量 + 交互处理器已外提 graph-interactions.ts（命令式逻辑与渲染结构分离） ── */
      useGraphNarrow(wrapRef, setNarrow)
      const handlers = graphViewHandlers({
        setHiddenTypes, setHiddenEdges, setSearchQ, setSearchHit, locate, searchHit, searchMatches,
        canvasRef, metrics, engineRef, setLayout, setSelected, setFocusId, paint, colorMode, radiusBoost,
        kgNextLayout, exportSession: graphExportScope,
      })
      const { toggleType, toggleEdge, pickSearchResult, onSearchKey, exportPNG, onCanvasKey, renderColorLegend } = handlers
      // cycle-60 R13：四个只读查询原语外提到 graph-lookup.ts（复杂度 208→预算内）；
      // 闭包值按同义形参传入，读取语义逐字等价（cycle-13 固定拆法）。
      function degreeOf(id: any) { return graphDegreeOf(id, raw, local) }
      function prOf(id: any) { return graphPrOf(id, raw, local) }
      function communityOf(id: any) { return graphCommunityOf(id, raw, local) }
      function neighborRows(id: any) { return graphNeighborRows(id, edges, nodeIndex, edgeMeta) }


      // 考点掌握（既有 T-020 卡片，移到图谱下方；逻辑保持不变）
      const mastery: any = (stats && stats.mastery) || {}
      // cycle-29（沙箱视觉验证实证）：stats.mastery 真实形状是 { rate, confidence, mastery, answered }
      // ——没有 correct 字段（rate 由服务端按 check 记录预计算），旧 v.correct||0 恒 0 →
      // 显示「0/54 · NaN%」（0/0 未定义率）+ Bar pct=NaN。双形状兼容：correct 缺失时用
      // rate 派生 correct = round(rate×answered/100)；rate 也缺失才走旧本地口径。
      const mRows: any[] = entries(mastery)
        .map(([m, v]: any) => {
          const answered = v.answered || 0
          const rate = (typeof v.rate === 'number') ? v.rate : (answered ? Math.round(((v.correct || 0) / answered) * 100) : 0)
          const correct = (typeof v.correct === 'number') ? v.correct : Math.round((rate * answered) / 100)
          return { m, answered, correct, rate }
        })
        .filter((r: any) => r.answered > 0)
        .sort((a: any, b: any) => a.rate - b.rate)

      const hasNodes = nodes.length > 0
      // W2b：加载态（父层 data 未到达）/ 成因提示 / 全类型被过滤 / 连续着色模式判定
      const loading = graphLoading || !graphData
      const banksNotReady = !!(raw.banks && raw.banks.ready === false)
      const allTypesHidden = hasNodes && typeChips.length > 0 && typeChips.every((c: any) => hiddenTypes.has(c.type))
      const isContinuous = colorMode === 'pagerank' || colorMode === 'betweenness' || colorMode === 'degree'
      const histMax = hist.reduce((mx: number, b: any) => Math.max(mx, b.count || 0), 0) || 1
      // 画布高度响应式：窄屏 320 / 常规 520 / 宽屏（≥1100px）600
      // 桌面端全屏面板可用高度充裕，460 会让 141 节点图过度拥挤。
      const wide = typeof window !== 'undefined' && (window as any).innerWidth >= 1100
      const graphH = narrow ? 320 : (wide ? 600 : 520)
      const selectedNode: any = selected ? nodeIndex[selected] : null
      const shortId = (id: any) => {
        const s = String(id == null ? '' : id)
        return s.length > 22 ? '…' + s.slice(-21) : s
      }
      /* ── 详情抽屉已外提 graph-drawer.tsx（零 hook 纯展示）：闭包值按同名形参注入 ── */
      const drawerProps: any = {
        selectedNode, nodeMeta, locate, prOf, communityOf, degreeOf, neighborRows,
        narrow, graphH, setSelected, pathState, setPathState, requestPath, focusId, setFocusId,
        subLoading, loadSubgraph, onGo: props && (props as any).onGo,
      }

      /** 详情抽屉（宽屏右栏 / 窄屏底部面板同一份内容） */
      return h('div', {},
        // ⓪ 骨架动画 keyframes（零依赖；加载中给脉冲条，绝不 role="alert"）
        h('style', { key: 'g-style' },
          '@keyframes kgGraphSk{0%,100%{opacity:.4}50%{opacity:1}}' +
          '@keyframes kgGraphGlow{0%,100%{box-shadow:0 0 0 0 rgba(99,102,241,.18)}50%{box-shadow:0 0 14px 2px rgba(99,102,241,.28)}}'),
        loading ? h('div', { key: 'g-sk', style: { marginBottom: 8 } },
          [92, 74, 84].map((w: number, i: number) => h('div', {
            key: 'sk' + i,
            style: {
              height: 10, width: w + '%', borderRadius: 6, marginBottom: 6,
              background: 'linear-gradient(90deg,rgba(148,163,184,.28),rgba(148,163,184,.16))',
              animation: 'kgGraphSk 1.2s ease-in-out ' + (i * 0.15) + 's infinite',
            },
          }))) : null,
        /* ── ① 工具条已外提 graph-panel.tsx（受控，状态经 props 注入） ── */
        h(GraphToolbar, {
          KG_LAYOUT_LABEL, kgNextLayout, layout, setLayout, flowOn, setFlowOn, showLabels, setShowLabels,
          selected, focusId, setFocusId, colorMode, setColorMode, isContinuous, radiusBoost, setRadiusBoost,
          exportPNG, engineRef, subData, setSubData, setSubErr, subErr,
        }),
        // ② 搜索
        h('div', { style: { position: 'relative', marginBottom: 8, maxWidth: 420 } },
          h('input', {
            ref: searchRef,
            value: searchQ,
            placeholder: '搜索节点标签（回车定位并选中）',
            onChange: (ev: any) => { setSearchQ(ev.target.value); setSearchHit(0) },
            onKeyDown: onSearchKey,
            style: { width: '100%', boxSizing: 'border-box', border: '1px solid rgba(148,163,184,.35)', borderRadius: 10, padding: '6px 10px', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'inherit' },
          }),
          searchQ && searchMatches.length
            ? h('div', {
                style: { position: 'absolute', zIndex: 8, top: '100%', left: 0, right: 0, marginTop: 4, background: 'var(--surface-card,#fff)', border: '1px solid rgba(148,163,184,.35)', borderRadius: 10, boxShadow: '0 10px 26px rgba(15,23,42,.14)', maxHeight: 236, overflowY: 'auto' },
              },
                searchMatches.map((mm: any, i: number) => h('div', {
                  key: mm.id,
                  style: { padding: '6px 10px', fontSize: 11.5, cursor: 'pointer', display: 'flex', gap: 8, alignItems: 'baseline', background: i === searchHit ? 'rgba(99,102,241,.1)' : 'transparent' },
                  onClick: () => pickSearchResult(mm.id),
                },
                  h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, mm.label),
                  h('span', { style: { fontFamily: 'monospace', fontSize: 9.5, color: 'var(--text-faint)' } }, shortId(mm.id)))),
                // R-GRAPH-1 循环提示行：回车循环命中数（≥2 时才显示，避免噪音）
                searchMatches.length > 1
                  ? h('div', { style: { padding: '4px 10px', fontSize: 9.5, color: 'var(--text-faint)', borderTop: '1px dashed rgba(148,163,184,.2)' } },
                      '回车循环定位 ' + (searchHit + 1) + '/' + searchMatches.length + ' · Esc 收起')
                  : null)
            : searchQ ? h('div', { style: { fontSize: 11, color: 'var(--text-faint)', marginTop: 4 } }, '无匹配节点') : null),
        /* ── ③ 图例与过滤卡已外提 graph-panel.tsx（受控） ── */
        h(GraphLegendCard, {
          legendOpen, setLegendOpen, typeChips, edgeChips, typeCounts, edgeCounts, hiddenTypes, hiddenEdges,
          showOrphans, setShowOrphans, allTypesHidden, toggleType, toggleEdge, renderColorLegend,
        }),
        // ⑤ 画布 + 小地图 + 详情抽屉（画布容器 tabIndex=0 承接键盘快捷键）
        h('div', { style: { display: 'flex', gap: 10, flexDirection: 'row', alignItems: 'stretch' } },
          h('div', {
            ref: wrapRef,
            tabIndex: 0,
            onKeyDown: onCanvasKey,
            'aria-label': '知识图谱（获得焦点后可用键盘：+ 放大、− 缩小、0 适配、l 切布局、Esc 清除）',
            style: { position: 'relative', flex: '1 1 420px', minWidth: 0, height: graphH, borderRadius: 14, overflow: 'hidden', border: '1px solid rgba(148,163,184,.25)', background: '#f8fafc' },
          },
            h('canvas', {
              ref: canvasRef,
              role: 'img',
              'aria-label': '知识图谱交互画布：' + activeNodes.length + ' 个节点、' + activeEdges.length + ' 条边' + (subData ? '（子图模式）' : ''),
              style: { display: 'block', width: '100%', height: '100%', touchAction: 'none', cursor: hasNodes ? 'grab' : 'default' },
            }),
            // W2b 小地图覆盖层（右下角 150×100；点击/拖拽平移视口，绘制由引擎驱动）
            hasNodes && canvasOk
              ? h('div', {
                  title: '小地图：点击/拖拽平移视口',
                  style: {
                    position: 'absolute', right: 10, bottom: 10, width: 150, height: 100, zIndex: 6,
                    borderRadius: 10, overflow: 'hidden',
                    border: '1px solid rgba(148,163,184,.4)',
                    background: 'rgba(255,255,255,.66)', backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)',
                    boxShadow: '0 6px 18px rgba(15,23,42,.14)', cursor: 'crosshair',
                  },
                },
                  h('canvas', { ref: miniRef, style: { width: '100%', height: '100%', display: 'block', touchAction: 'none' } }))
              : null,
            /* ⑨ 空态 / 全类型过滤 / Canvas 降级三块叠加提示已外提 graph-status.tsx */
            h(GraphCanvasOverlays, { hasNodes, loading, banksNotReady, allTypesHidden, canvasOk, graphAuto }),
          ),  // ← 闭合「画布容器」h('div', {ref:wrapRef...})（2026-12-27 修：此前漏了这个 `),`，导致后续卡片全被塞进横向 flex 行压成窄条）
          !narrow && selectedNode
            ? h('div', { style: { flex: '0 0 auto' } }, h(GraphDetailDrawer, drawerProps))
            : null),
        // ⑥ 窄屏底部抽屉（<520px）
        narrow && selectedNode ? h('div', { style: { marginTop: 8 } }, h(GraphDetailDrawer, drawerProps)) : null,
        // ⑦ 路径分析状态行（失败只给灰字，不 role=alert）
        /* ── ⑦ 路径分析状态行已外提 graph-status.tsx ── */
        h(GraphPathStatus, { pathState, setPathState, shortId }),
        // ⑧ 指标条（现代卡片风格统一由 Stat 承担；直方图卡片紧随其后）
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(104px,1fr))', gap: 8, marginTop: 12, marginBottom: 12 } },
          h(Stat, { v: metrics.V, l: '节点 |V|', color: C_BRAND }),
          h(Stat, { v: metrics.E, l: '边 |E|', color: '#8b5cf6' }),
          h(Stat, { v: metrics.density, l: '密度 ρ' }),
          h(Stat, { v: metrics.components, l: '连通分量' }),
          /**
           * MA-12：孤儿数旁透出**判据口径**（hover 可见）。
           * 「孤儿 = 0」若是判据没在工作会静默伪装成健康；口径可见才能分辨真假。
           */
          h(Stat, {
            v: metrics.orphans,
            l: '孤儿',
            color: metrics.orphans ? C_DANGER : C_SUCCESS,
            ...(metrics.orphanBasis && metrics.orphanBasis !== 'unknown'
              ? { title: '判据口径：' + metrics.orphanBasis + '（按节点角色分方向的消费证据；0 = 无任何消费方）' }
              : { title: '判据口径未知（服务端未下发 orphanBasis）——「0」不代表真没人用' }),
          }),
          h(Stat, { v: metrics.health == null ? '—' : metrics.health, l: '健康度', color: metrics.health == null ? 'var(--text-muted)' : (metrics.health >= 80 ? C_SUCCESS : C_WARN) }),
          h(Stat, { v: metrics.communities, l: '社区数', color: '#8b5cf6' }),
          h(Stat, { v: metrics.clustering, l: '平均集聚系数' })),
        // ⑧b W2b：度分布直方图（迷你条形图；bins 来自服务端 degreeStats 或本地确定性兜底）
        hist.length
          ? h(Card, { title: '度分布（节点度数 数量）' },
              h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 2, height: 64, padding: '0 2px' } },
                hist.map((b: any, i: number) => h('div', {
                  key: i,
                  title: '度 ' + b.deg + '：' + b.count + ' 个节点',
                  style: {
                    flex: 1, minWidth: 3, height: Math.max(4, Math.round((b.count / histMax) * 100)) + '%',
                    borderRadius: 2, background: 'linear-gradient(180deg,#6366f1,#8b5cf6)', opacity: 0.9,
                  },
                }))),
              h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-faint)', marginTop: 4 } },
                h('span', null, '度 ' + hist[0].deg),
                h('span', null, '峰值 ' + histMax + ' 个'),
                h('span', null, '度 ' + hist[hist.length - 1].deg + (hist.length >= 26 ? '+' : ''))))
          : null,
        // ⑨ 保留：PageRank 中心节点（服务端 rank 缺失时用本地幂迭代兜底）
        h(Card, { title: '中心节点 top8（PageRank 幂迭代 d=0.85）' },
          (() => {
            const rk: any[] = Array.isArray(raw.rank) && raw.rank.length
              ? raw.rank.slice(0, 8)
              : entries(local.pagerank).sort((a: any, b: any) => b[1] - a[1]).slice(0, 8).map(([id, v]: any) => ({ id, pr: v }))
            const maxPr = rk.reduce((mx: number, r: any) => Math.max(mx, Number(r.pr) || 0), 0) || 1
            return rk.length
              ? rk.map((r: any) => h('div', { key: r.id, style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, fontSize: 12 } },
                  h('span', { title: String(r.id), style: { width: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 10.5, cursor: 'pointer' }, onClick: () => locate(String(r.id)) }, String(r.id)),
                  h('div', { style: { flex: 1 } }, h(Bar, { pct: Math.min(100, (Number(r.pr) || 0) / maxPr * 100) })),
                  h('span', { style: { width: 62, textAlign: 'right', color: 'var(--text-muted)' } }, Number(r.pr || 0).toFixed(4))))
              : h('div', { style: { fontSize: 11.5, color: 'var(--text-muted)' } }, '暂无中心性数据')
          })()),
        /**
         * ⑨b 中介中心性 top8（MA-11 闭环：**服务端 `analytics.betweenness` 的消费者**）。
         *
         * 背景：服务端每次 `/api/graph` 缓存未命中都算一遍全量 Brandes（O(V·E) ~20ms），
         * 结果 `analytics.betweenness` 以 top20 数组下发 —— 但客户端此前**零读取**（能力空转）。
         * 客户端「中介」着色必须用全量分数（top20 不足），故本地 `graphLocalBetweenness`
         * 仍需保留；服务端这份 top20 恰好是**排行榜**的最佳数据源（已按 score 降序）。
         * 这里把它渲染成「中介中心性 top8」卡：服务端值优先、缺失时用本地全量取前 8 兜底。
         */
        h(Card, { title: '中介中心性 top8（Brandes 无向归一 0..1）' },
          (() => {
            const srvBt: any[] = Array.isArray(raw.analytics && raw.analytics.betweenness) ? raw.analytics.betweenness : []
            const btRows: any[] = srvBt.length
              ? srvBt.slice(0, 8)
              : (() => {
                  try {
                    const localBt = entries(graphLocalBetweenness(nodes, edges)).map(([id, v]: any) => ({ id, score: Number(v) || 0 }))
                    return localBt.sort((a: any, b: any) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, 8)
                  } catch { return [] }
                })()
            const maxBt = btRows.reduce((mx: number, r: any) => Math.max(mx, Number(r.score) || 0), 0) || 1
            return btRows.length
              ? btRows.map((r: any) => h('div', { key: r.id, style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, fontSize: 12 } },
                  h('span', { title: String(r.id), style: { width: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 10.5, cursor: 'pointer' }, onClick: () => locate(String(r.id)) }, String(r.id)),
                  h('div', { style: { flex: 1 } }, h(Bar, { pct: Math.min(100, (Number(r.score) || 0) / maxBt * 100), color: 'linear-gradient(135deg,#f59e0b,#f97316)' })),
                  h('span', { style: { width: 62, textAlign: 'right', color: 'var(--text-muted)' } }, Number(r.score || 0).toFixed(4))))
              : h('div', { style: { fontSize: 11.5, color: 'var(--text-muted)' } }, '暂无中介中心性数据')
          })()),
        // ⑩ 既有「我的考点掌握」卡片（数据来自自治 statsData.mastery，逻辑保持原样）
        h(Card, { title: '我的考点掌握（弱 强）' },
          mRows.length === 0
            ? h('div', { style: { fontSize: 12, color: 'var(--text-muted)' } }, '暂无作答数据 —— 去「刷题」或「模考」后再看')
            : mRows.map((r: any) => h('div', { key: r.m, style: { marginBottom: 9 } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 } },
                  h('span', null, r.m),
                  h('span', { style: { color: 'var(--text-muted)' } }, r.correct + '/' + r.answered + ' · ' + r.rate + '%')),
                h(Bar, { pct: r.rate, color: r.rate >= 75 ? 'linear-gradient(135deg,#10b981,#34d399)' : r.rate >= 50 ? undefined : 'linear-gradient(135deg,#ef4444,#f87171)' })))))
}
