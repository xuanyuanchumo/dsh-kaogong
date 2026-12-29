/**
 * views/graph-interactions.ts — 图谱的交互处理器与窄屏测量（从 graph-view 外提）
 *
 * 承接两族**非渲染逻辑**：
 *  ① 交互处理器：类型/边显隐切换 · 搜索结果选择 · 搜索框键盘规划 · 导出 PNG ·
 *     画布键盘快捷键 · 着色模式图例（连续/社区/学习画像三种形态）。
 *  ② 窄屏测量：ResizeObserver（或 window resize 兜底）→ narrow 阈值 520px。
 *
 * ── 为什么外提 ──
 *   这些是**命令式副作用 + 纯决策**的混合体，与「画什么」无关：处理器不认识 JSX 结构，
 *   只需要拿得到 setter 与引擎句柄。留在视图里让 500 行的组件里混着 120 行命令式代码，
 *   读渲染结构时必须反复跳过它们。
 *
 * ── 语义零变化 ──
 *   全部函数逐字搬迁，只把闭包引用改成**显式入参**（同名形参，读取语义逐字等价——
 *   这是本仓 cycle-13 起的固定拆法）。
 *
 * 纪律：本文件不定义组件、不含 hook 调用（窄屏测量以 hook 形式提供）；
 * 顶层名 graph* 前缀（combo 单作用域，教训⑨）。
 */
import { React } from '../ui-kit.js'
import { h } from '../ui-kit.js'
import { GRAPH_COLOR_MODES, GRAPH_SEQ_STOPS, graphSeqColor } from '../graph/graph-analytics.js'
import { graphKeyCommand } from '../graph/graph-transition.js'
import { graphSearchKeyPlan, graphLegendFmt, graphColorModeLabel } from '../graph/graph-lookup.js'

/** 窄屏测量：容器宽度 < 520px 时切窄屏形态（抽屉改底部面板、画布高度降档） */
export function useGraphNarrow(wrapRef: any, setNarrow: any) {
      // 窄屏检测（<520px：详情抽屉改底部面板，容器高度降到 320）
      React.useEffect(() => {
        const wrap = wrapRef.current
        if (!wrap) return
        let ro: any = null
        const measure = () => {
          try {
            const w = wrap.getBoundingClientRect ? wrap.getBoundingClientRect().width : (wrap.clientWidth || 0)
            if (w > 0) setNarrow(w < 520)
          } catch {}
        }
        try {
          if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(measure); ro.observe(wrap) }
          else if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', measure)
          measure()
        } catch {}
        return () => {
          try { if (ro && ro.disconnect) ro.disconnect() } catch {}
          try { if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('resize', measure) } catch {}
        }
      }, [])
}

/**
 * 每个已挂载图谱的导出会话。toBlob 的完成回调是异步的，不能把「点击那一刻还存在」
 * 当作可以写下载链接的依据；URL 的延迟释放也只归发起它的会话，由卸载统一提前归还。
 */
export function graphExportSession() {
  let disposed = false
  let seq = 0
  const jobs = new Map<number, any>()
  const release = (job: any) => {
    const url = job.url
    job.url = null
    if (url) { try { URL.revokeObjectURL(url) } catch { /* 已释放或不可用 */ } }
  }
  const drop = (job: any) => {
    if (job.timer != null) { try { clearTimeout(job.timer) } catch { /* 已触发 */ }; job.timer = null }
    release(job)
    jobs.delete(job.id)
  }
  return {
    activate() { disposed = false },
    dispose() {
      disposed = true
      for (const job of [...jobs.values()]) drop(job)
    },
    begin() {
      if (disposed) return null
      const job: any = { id: ++seq, url: null, timer: null }
      jobs.set(job.id, job)
      return job
    },
    owns(job: any) { return !disposed && !!job && jobs.get(job.id) === job },
    // 正常下载后保留3秒；只有仍然属于本挂载会话的URL才会被延迟释放，重挂载不得接管旧回调。
    later(job: any) {
      if (!this.owns(job)) return
      job.timer = setTimeout(() => {
        job.timer = null
        if (this.owns(job)) drop(job)
      }, 3000)
    },
    drop(job: any) { if (job) drop(job) },
  }
}

/**
 * 交互处理器工厂：返回 { toggleType, toggleEdge, pickSearchResult, onSearchKey, exportPNG,
 * onCanvasKey, renderColorLegend }。全部只依赖传入的 setter / ref / 派生值。
 */
export function graphViewHandlers(ctx: any) {
  const {
    setHiddenTypes, setHiddenEdges, setSearchQ, setSearchHit, locate, searchHit, searchMatches,
    canvasRef, metrics, engineRef, setLayout, setSelected, setFocusId, paint, colorMode, radiusBoost, exportSession,
  } = ctx
  const kgNextLayout = ctx.kgNextLayout

      /* ── 交互处理器（普通函数，非组件，无 hook） ── */
      function toggleType(type: any) {
        setHiddenTypes((prev: any) => { const next = new Set(prev); if (next.has(type)) next.delete(type); else next.add(type); return next })
      }
      function toggleEdge(rel: any) {
        setHiddenEdges((prev: any) => { const next = new Set(prev); if (next.has(rel)) next.delete(rel); else next.add(rel); return next })
      }
      function pickSearchResult(id: any, keepQuery?: boolean) {
        // cycle-19 R-GRAPH-1：keepQuery=true 时保留搜索词——「回车循环」体验：
        // 连按 Enter 逐个命中循环定位（searchHit 推进），Esc 或点结果项才收起面板。
        if (!keepQuery) { setSearchQ(''); setSearchHit(0) }
        locate(id)
      }
      function onSearchKey(ev: any) {
        // cycle-60 R13：决策外提到 graphSearchKeyPlan（纯函数），此处只执行副作用。
        const plan = graphSearchKeyPlan(ev && ev.key, searchHit, searchMatches.length)
        if (plan.kind === 'none') return
        if (ev && ev.preventDefault) ev.preventDefault()
        if (plan.kind === 'locate') {
          setSearchHit(plan.nextIdx)
          pickSearchResult(searchMatches[plan.nextIdx!].id, true)
        } else if (plan.kind === 'down' || plan.kind === 'up') {
          setSearchHit(plan.nextIdx)
        } else if (plan.kind === 'clear') {
          setSearchQ('')
          setSearchHit(0)
        }
      }
      /* ── W2b：导出 PNG（主 canvas 原生分辨率 + 已含白底 → 直接 toBlob；
            失败静默降级：不抛错、不 role=alert） ── */
      function exportPNG() {
        let job: any = null
        try {
          const cv = canvasRef.current
          if (!exportSession || !cv || typeof cv.toBlob !== 'function') return
          job = exportSession.begin()
          if (!job) return
          cv.toBlob((blob: any) => {
            try {
              if (!exportSession.owns(job)) return
              if (!blob || typeof document === 'undefined') { exportSession.drop(job); return }
              const url = URL.createObjectURL(blob)
              job.url = url
              const a = document.createElement('a')
              let attached = false
              try {
                a.href = url
                a.download = 'kaogong-graph-' + metrics.V + 'x' + metrics.E + '.png'
                document.body.appendChild(a)
                attached = true
                a.click()
              } finally {
                if (attached) { try { a.remove() } catch { /* 清理由会话负责 */ } }
              }
              exportSession.later(job)
            } catch { exportSession.drop(job) }
          }, 'image/png')
        } catch { if (exportSession) exportSession.drop(job) }
      }
      /* ── W2b：键盘快捷键（容器 tabIndex=0；目标不是输入控件时才生效）──
         +/= 放大 · − 缩小 · 0/f 适配画布 · l 切换布局 · Esc 清除选中/退出聚焦。
         key→命令判定已外提为 graph-transition.ts 的纯表 graphKeyCommand；本函数只执行命令。 */
      function onCanvasKey(ev: any) {
        try {
          const t = ev && ev.target
          const tag = t && t.tagName ? String(t.tagName).toLowerCase() : ''
          if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return
          const cmd = graphKeyCommand(ev && ev.key)
          if (!cmd) return
          const e = engineRef.current
          if (cmd === 'zoom-in') {
            if (e && e.ok) { e.zoomBy(1.25); if (ev.preventDefault) ev.preventDefault() }
          } else if (cmd === 'zoom-out') {
            if (e && e.ok) { e.zoomBy(1 / 1.25); if (ev.preventDefault) ev.preventDefault() }
          } else if (cmd === 'fit') {
            if (e && e.ok) { e.fit(); if (ev.preventDefault) ev.preventDefault() }
          } else if (cmd === 'toggle-layout') {
            // cycle-15：l 键在 力导向→分层→环形 三态间轮换（与工具条按钮同一序列）
            setLayout((v: any) => kgNextLayout(v))
            if (ev.preventDefault) ev.preventDefault()
          } else if (cmd === 'clear') {
            setSelected(null)
            setFocusId(null)
          }
        } catch {}
      }
      /* ── W2b：着色模式图例（随模式联动；连续=渐变条+min/max，离散=色块+社区计数）── */
      function renderColorLegend() {
        const lg = paint && paint.legend
        if (!lg) return null
        const fmt = graphLegendFmt
        if (lg.kind === 'seq') {
          const modeLabel = graphColorModeLabel(GRAPH_COLOR_MODES as any[], colorMode)
          return h('div', { key: 'g-legend-seq', style: { marginTop: 8, fontSize: 10, color: 'var(--text-muted)' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, fmt(lg.min)),
              h('i', { style: { flex: 1, height: 8, borderRadius: 4, display: 'inline-block', border: '1px solid rgba(148,163,184,.25)', background: 'linear-gradient(90deg,' + GRAPH_SEQ_STOPS.join(',') + ')' } }),
              h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, fmt(lg.max))),
            h('div', { style: { marginTop: 3, color: 'var(--text-faint)' } },
              modeLabel + ' 低 高（min-max 归一化着色' + (radiusBoost ? '，半径 +10%~30%' : '') + '）'))
        }
        if (lg.kind === 'community') {
          return h('div', { key: 'g-legend-com', style: { marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 10 } },
            lg.items.map((it: any) => h('span', {
              key: it.idx,
              title: '社区 ' + (it.idx + 1) + '：' + it.count + ' 个节点',
              style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 9, background: it.color + '1a', color: it.color, fontWeight: 700 },
            },
              h('i', { style: { width: 7, height: 7, borderRadius: '50%', background: it.color, display: 'inline-block' } }),
              '社区' + (it.idx + 1) + ' · ' + it.count)),
            lg.rest > 0 ? h('span', { style: { color: 'var(--text-faint)', alignSelf: 'center' } }, '其余 ' + lg.rest + ' 个社区（色板循环）') : null)
        }
        // cycle-21 W2 学习画像图例：模块掌握率 chips（红=弱区→绿=强区，与 graphSeqColor 反向语义一致）
        if (lg.kind === 'mastery') {
          return h('div', { key: 'g-legend-mastery', style: { marginTop: 8, fontSize: 10, color: 'var(--text-muted)' } },
            h('div', { style: { marginBottom: 4 } }, '学习画像 · 我的模块掌握率（' + (lg.covered || 0) + ' 个模块有数据）· 红色=弱区'),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
              (lg.items || []).slice().sort((a: any, b: any) => a.rate - b.rate).map((it: any) => h('span', {
                key: it.name,
                title: it.name + ' 正确率 ' + it.rate + '%',
                style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 9, background: graphSeqColor(1 - it.rate / 100) + '1a', color: graphSeqColor(1 - it.rate / 100), fontWeight: 700 },
              },
                h('i', { style: { width: 7, height: 7, borderRadius: '50%', background: graphSeqColor(1 - it.rate / 100), display: 'inline-block' } }),
                it.name + ' ' + it.rate + '%'))))
        }
        return null
      }
  return { toggleType, toggleEdge, pickSearchResult, onSearchKey, exportPNG, onCanvasKey, renderColorLegend }
}
