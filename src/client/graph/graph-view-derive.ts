/**
 * graph/graph-view-derive.ts — 图谱视图的派生计算（从 graph-view 的 useMemo 下沉）
 *
 * ── 为什么下沉到这里 ──
 *   这四段是**纯计算**：输入 (raw / nodes / edges / local / colorMode / …)，输出派生对象，
 *   不碰 React、不碰 DOM、不读写组件状态。它们留在 graph-view 里的唯一原因是历史上写成
 *   `React.useMemo(() => {...})` —— 于是「着色模型的介数补齐规则」「直方图桶数上限」
 *   这些**算法口径**被埋在视图组件内，改口径要动视图、测口径要起渲染。
 *
 *   下沉后：graph/ 放算法（可被单测直接调用，同输入同输出），views/ 只负责
 *   `useMemo(() => graphViewPaint(...), [deps])` 这样的接线。与 graph-analytics /
 *   graph-lookup 的分界一致：那一族是**图算法**，本文件是**图谱视图的投影口径**。
 *
 * ── 纪律 ──
 *   · 全部函数确定性（无 Math.random / 无 Date.now）：同输入两次调用必深相等；
 *   · 全部函数**不抛错**：内部 try/catch 收敛为降级值（视图渲染期不得因派生失败而崩）；
 *   · 顶层名 graphView* 前缀（combo 单作用域，教训⑨）。
 */
import { graphPaintModel, graphDegreeHistogram, graphLocalBetweenness, graphFuzzyIndex } from './graph-analytics.js'

/**
 * 着色模型（服务端 analytics 优先、本地降级补齐）。
 * 介数表：服务端只下发 top20，不足以全量着色 ——「中介」模式下本地 Brandes 补齐（确定性）。
 * ⚠️ graphLocalBetweenness 返回的是映射对象，**不可** for...of 迭代（见原处 MA-02 注释）。
 */
export function graphViewPaint(raw: any, nodes: any[], edges: any[], local: any, colorMode: any, radiusBoost: boolean, stats: any): any {
        try {
          const an = raw.analytics || {}
          // 度数表：服务端 analytics.degree 优先，缺失用本地降级
          const degSrc = (an.degree && typeof an.degree === 'object') ? an.degree : local.degree
          const degMap: any = {}
          for (const k of Object.keys(degSrc || {})) {
            const d = degSrc[k]
            degMap[k] = (d && typeof d.total === 'number') ? d.total : (((d && d.in) || 0) + ((d && d.out) || 0))
          }
          /**
           * 介数表：服务端只下发 top20，不足以全量着色 ——「中介」模式下本地 Brandes 补齐（确定性）。
           *
           * ── MA-02 缺陷（2026-12-25）──
           *   `graphLocalBetweenness` 返回的是 **`{[id]: score}` 映射对象**，而这里曾写成
           *   `for (const it of graphLocalBetweenness(...))` —— 对普通对象 `for...of`
           *   会抛 `TypeError: not iterable`，被 `catch { btMap = {} }` 吞掉。
           *   后果：算法算了、导出接了、UI 也接了线，但**着色档恒空**
           *   （`min=max=0` → 全节点同色），控制台零报错。
           *   这是「空 catch 吞掉形状不匹配」的典型：错误不再可见，缺陷伪装成「没数据」。
           *
           *   修法：直接用映射对象（形状即契约）。同时把 catch 从「静默归空」改为
           *   「如实记录一次告警」——**静默降级只能用于「可选增强缺失」，
           *   不能用于「契约不匹配」**，否则下次再错还是看不见。
           */
          let btMap: any = null
          if (colorMode === 'betweenness') {
            try {
              btMap = graphLocalBetweenness(nodes, edges) || {}
            } catch (e: any) {
              // 不静默：中介着色是可选增强，失败可降级，但必须留下可查的痕迹
              btMap = {}
              try { console.warn('[kaogong] 介数着色降级（Brandes 计算失败）:', e && e.message ? e.message : e) } catch { /* 无控制台环境 */ }
            }
          }
          const communities = Array.isArray(an.communities) ? an.communities : local.communities
          // cycle-21 W2 学习画像：mastery 模式把 stats.mastery（模块正确率）传进着色模型
          const masteryMap = colorMode === 'mastery' ? ((stats && stats.mastery) || {}) : {}
          return graphPaintModel(nodes, colorMode, { communities, prMap: local.pagerank, btMap, degMap, boost: radiusBoost, masteryMap })
        } catch { return null }
}

/** 度分布直方图 bins（服务端 degreeStats.histogram 优先，本地兜底；展示前 26 桶） */
export function graphViewHist(raw: any, local: any): any[] {
        try {
          const an = raw.analytics
          if (an && an.degreeStats && Array.isArray(an.degreeStats.histogram) && an.degreeStats.histogram.length) {
            return an.degreeStats.histogram.slice(0, 26)
          }
          return graphDegreeHistogram(local.degree).slice(0, 26)
        } catch { return [] }
}

/** 搜索匹配（模糊索引打分，取前 8） */
export function graphViewSearchMatches(nodes: any[], searchQ: any): any[] {
        const q = String(searchQ || '').trim().toLowerCase()
        if (!q) return []
        const out: any[] = []
        for (const n of nodes) {
          if (!n) continue
          const label = String(n.label == null ? n.id : n.label)
          const hay = (label + ' ' + String(n.id == null ? '' : n.id)).toLowerCase()
          const score = graphFuzzyIndex(hay, q)
          if (score < 0) continue
          out.push({ id: String(n.id), label, score })
        }
        out.sort((a, b) => a.score - b.score || (a.label < b.label ? -1 : 1))
        return out.slice(0, 8)
}

/** 指标条数值（服务端 metrics 优先，本地降级） */
export function graphViewMetrics(raw: any, nodes: any[], edges: any[], local: any): any {
        try {
          const gm = raw.metrics || {}
          const an = raw.analytics || {}
          const num = (v: any, d: any) => (typeof v === 'number' && isFinite(v)) ? v : d
          return {
            V: num(gm.V, nodes.length),
            E: num(gm.E, edges.length),
            density: num(gm.density, local.density),
            components: num(gm.components, local.components),
            orphans: Array.isArray(gm.orphans) ? gm.orphans.length : local.orphans.length,
            /**
             * MA-12（BL-API-15 验收闭环）：**孤儿判据口径**必须能从白盒看出来。
             *
             * 服务端 `graphMetrics` 早就下发了 `orphanBasis`（取值
             * `'consumption-by-role-direction'`）与 `orphanCount`，但客户端**零读取** ——
             * 于是「孤儿 = 0」既可能是「真没人依赖」，也可能是「判据没在工作」，面板上看不出。
             * 这里把它透出给指标条（tooltip 显示），并在缺字段时如实标 `unknown`（不臆造）。
             */
            orphanBasis: (typeof gm.orphanBasis === 'string' && gm.orphanBasis) ? gm.orphanBasis : 'unknown',
            health: (raw.health && typeof raw.health.total === 'number') ? raw.health.total : null,
            communities: Array.isArray(an.communities) ? an.communities.length : local.communities.length,
            clustering: (an.clustering && typeof an.clustering.avg === 'number') ? an.clustering.avg : local.clustering.avg,
          }
        } catch { return { V: nodes.length, E: edges.length, density: 0, components: 0, orphans: 0, orphanBasis: 'unknown', health: null, communities: 0, clustering: 0 } }
}
