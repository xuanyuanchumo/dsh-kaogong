/**
 * views/graph-panel.tsx — 图谱工具条与图例卡（从 graph-view 外提）
 *
 * 承接：① 工具条（重置/适配/布局轮换/流动粒子/标签/聚焦/着色模式胶囊/半径微调/导出 PNG）
 * + 子图模式面包屑与子图失败提示（cycle-29 P1）+ ③ 图例与过滤卡
 * （节点类型显隐 · 孤儿开关 · 边类型显隐 · 着色模式图例）。
 *
 * 为什么这两块同文件：它们是同一条控制带的上下两段——工具条决定「怎么画」，图例决定「画什么」，
 * 共享同一份过滤/着色上下文（hiddenTypes / hiddenEdges / colorMode / radiusBoost / legendOpen）。
 * 拆成两个文件会让这套上下文在两模块间来回穿线。
 *
 * 与 graph-drawer 的分界：panel 控制**全图视角**，drawer 呈现**单个节点**。
 * 纪律：零 hook（状态与 setter 全部由编排层注入）；事件驼峰 onClick；不制造 role="alert"。
 */
import { h, G_BTN, G_BTN_ON, KgChips } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'
import { GRAPH_COLOR_MODES } from '../graph/graph-analytics.js'

/** 图谱工具条：视图动作 + 着色模式 + 子图面包屑（受控组件） */
export function GraphToolbar(props: any) {
  const {
    KG_LAYOUT_LABEL, kgNextLayout, layout, setLayout, flowOn, setFlowOn, showLabels, setShowLabels,
    selected, focusId, setFocusId, colorMode, setColorMode, isContinuous, radiusBoost, setRadiusBoost,
    exportPNG, engineRef, subData, setSubData, setSubErr, subErr,
  } = props
  const gbtn = (label: string, on: boolean, fn: any) => h('button', { key: label, style: Object.assign({}, G_BTN, on ? G_BTN_ON : {}), onClick: fn }, label)

  return h('div', null,
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8,
            padding: '6px 10px', borderRadius: 12,
            // 玻璃拟态：先给不透明度兜底色（旧 WebView 不识别 color-mix 时仍可读），
            // 支持时由 backgroundColor 覆盖为「表面色 72% 透明」实现深浅色自适应
            background: 'rgba(255,255,255,.72)',
            backgroundColor: 'color-mix(in srgb, var(--surface-card,#fff) 72%, transparent)',
            backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)',
            border: '1px solid rgba(148,163,184,.28)', boxShadow: '0 2px 10px rgba(15,23,42,.06)',
          },
        },
          h('span', { style: { fontSize: 12.5, fontWeight: 800, marginRight: 2 } }, '交互图谱'),
          gbtn('重置视图', false, () => { setFocusId(null); try { if (engineRef.current && engineRef.current.ok) engineRef.current.reset() } catch {} }),
          gbtn('适配画布', false, () => { try { if (engineRef.current && engineRef.current.ok) engineRef.current.fit() } catch {} }),
          gbtn(KG_LAYOUT_LABEL[layout] || '布局：力导向', true, () => setLayout((v: any) => kgNextLayout(v))),
          gbtn(flowOn ? '流动粒子：开' : '流动粒子：关', !!flowOn, () => setFlowOn((v: any) => !v)),
          gbtn(showLabels ? '标签：开' : '标签：关', !!showLabels, () => setShowLabels((v: any) => !v)),
          gbtn(focusId ? '退出聚焦' : '聚焦选中', !!focusId, () => { if (selected) setFocusId(focusId ? null : selected) }),
          // W2b：着色模式胶囊组（type 默认 / community / pagerank / betweenness / degree）
          h('span', {
            title: '着色模式：连续指标走五停渐变，社区走 12 色定性循环',
            style: { display: 'inline-flex', gap: 2, alignItems: 'center', background: 'rgba(148,163,184,.14)', borderRadius: 10, padding: 2 },
          },
            GRAPH_COLOR_MODES.map((m: any) => h('button', {
              key: m.id,
              onClick: () => setColorMode(m.id),
              title: m.tip,
              style: Object.assign({}, G_BTN, { border: 'none', padding: '3px 8px', borderRadius: 8 }, colorMode === m.id ? G_BTN_ON : {}),
            }, m.label))),
          // W2b：连续模式下的半径微调开关（+10%~30%，纯视觉）
          isContinuous
            ? gbtn('半径：随指标', !!radiusBoost, () => setRadiusBoost((v: any) => !v))
            : null,
          // W2b：导出 PNG（主 canvas 原生分辨率；失败静默）
          gbtn('导出 PNG', false, exportPNG),
          h('span', { style: { marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-faint)' } },
            '滚轮缩放 · 拖空白平移 · 拖节点钉住 · 双击聚焦 · Shift+点击路径 · 快捷键 +/−/0/f/l/Esc')),
        // cycle-29 P1：子图模式面包屑（engine 装配的是 activeNodes/activeEdges；此处仅状态提示与返回全图）
        subData ? h('div', {
          key: 'g-sub-crumb',
          style: {
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8,
            padding: '6px 10px', borderRadius: 10, fontSize: 11.5,
            background: 'rgba(16,185,129,.08)', border: '1px solid rgba(16,185,129,.35)',
          },
        },
          h('span', { style: { fontWeight: 800, color: '#059669' } }, '子图模式'),
          h('span', { style: { color: 'var(--text-secondary)' } },
            subData.label + ' · ' + subData.nodes.length + ' 节点 / ' + subData.edges.length + ' 边' +
            (subData.kind === 'impact' ? '（反向可达 · 含自身）' : '')),
          h('span', { style: { fontSize: 10, color: 'var(--text-faint)' } }, '统计面板/图例仍按全图口径；分析完成后回到全图继续探索'),
          h('button', {
            style: Object.assign({}, G_BTN, { marginLeft: 'auto', background: 'rgba(16,185,129,.12)', borderColor: 'rgba(16,185,129,.5)', color: '#059669', fontWeight: 700 }),
            onClick: () => { setSubData(null); setSubErr(null) },
          }, '返回全图'))
          : null,
        subErr ? h('div', { key: 'g-sub-err', style: { marginBottom: 8, fontSize: 10.5, color: C_AMBER } }, '子图加载失败（已静默降级，可返回全图继续）：' + subErr) : null,
  )
}

/** 图例与过滤卡：节点/边类型显隐 + 孤儿开关 + 着色模式图例（受控组件） */
export function GraphLegendCard(props: any) {
  const {
    legendOpen, setLegendOpen, typeChips, edgeChips, typeCounts, edgeCounts, hiddenTypes, hiddenEdges,
    showOrphans, setShowOrphans, allTypesHidden, toggleType, toggleEdge, renderColorLegend,
  } = props

  return h('div', null,
        //    边类型过滤（色点+label+计数+点击显隐）+ 孤儿开关 + 着色模式图例联动
        h('div', {
          style: {
            marginBottom: 8, borderRadius: 12, padding: legendOpen ? '8px 10px' : '6px 10px',
            background: 'rgba(255,255,255,.72)',
            backgroundColor: 'color-mix(in srgb, var(--surface-card,#fff) 72%, transparent)',
            backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)',
            border: '1px solid rgba(148,163,184,.28)', boxShadow: '0 2px 10px rgba(15,23,42,.06)',
          },
        },
          h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' },
            onClick: () => setLegendOpen((v: any) => !v),
            title: '点击折叠/展开图例与过滤',
          },
            h('span', { style: { fontSize: 11.5, fontWeight: 800 } }, '图例与过滤'),
            h('span', { style: { fontSize: 10, color: 'var(--text-faint)' } },
              typeChips.length + ' 类节点 · ' + edgeChips.length + ' 类边' + (allTypesHidden ? ' · 全部节点类型已被过滤' : '')),
            h('button', {
              'aria-label': '折叠或展开图例',
              style: Object.assign({}, G_BTN, { marginLeft: 'auto', padding: '1px 8px' }),
              onClick: (ev: any) => { try { ev.stopPropagation() } catch {}; setLegendOpen((v: any) => !v) },
            }, legendOpen ? '收起' : '展开')),
          legendOpen ? h('div', { style: { marginTop: 7 } },
            // 节点类型行（保留 button 形态：点击显隐 = 过滤；计数与色点增强）
            // cycle-44b：chips 走 ui-kit 基建 KgChips（icon=色点 ReactNode；显隐态由调用方 style 声明）
            h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginBottom: 4 } }, '节点类型（点击显隐）'),
            h(KgChips, {
              gap: 4,
              items: typeChips.map((c: any) => {
                const hid = hiddenTypes.has(c.type)
                return {
                  key: c.type,
                  text: (c.meta.icon || '•') + ' ' + (c.meta.label || c.type) + ' ' + (typeCounts[c.type] || 0),
                  icon: h('i', { style: { width: 8, height: 8, borderRadius: '50%', background: c.meta.color, display: 'inline-block', flexShrink: 0 } }),
                  title: '点击显示/隐藏「' + (c.meta.label || c.type) + '」节点（' + (typeCounts[c.type] || 0) + ' 个）',
                  style: {
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    borderColor: c.meta.color + '66',
                    background: hid ? 'transparent' : c.meta.color + '1f',
                    color: hid ? 'var(--text-faint)' : c.meta.color,
                    opacity: hid ? 0.55 : 1,
                    textDecoration: hid ? 'line-through' : 'none',
                  },
                }
              }),
              onPick: (k: any) => toggleType(k),
            }),
            h(KgChips, {
              gap: 4,
              items: [{ key: '__orphans__', text: '孤儿：' + (showOrphans ? '显示' : '隐藏'),
                title: '孤儿 = 度数为 0 的节点', style: { opacity: showOrphans ? 1 : 0.55 } }],
              onPick: () => setShowOrphans((v: any) => !v),
            }),
            // 边类型过滤行（engine setView 的 hiddenEdges 消费端）
            h('div', { style: { fontSize: 10, color: 'var(--text-faint)', margin: '8px 0 4px' } }, '边类型（点击显隐）'),
            h(KgChips, {
              gap: 4,
              items: edgeChips.map((ec: any) => {
                const hid = hiddenEdges.has(ec.rel)
                return {
                  key: ec.rel,
                  text: (ec.meta.label || ec.rel) + ' ' + (edgeCounts[ec.rel] || 0),
                  icon: h('i', { style: { width: 12, height: 2, background: ec.meta.color, display: 'inline-block', borderRadius: 2, flexShrink: 0 } }),
                  title: '点击显示/隐藏「' + (ec.meta.label || ec.rel) + '」边（' + (edgeCounts[ec.rel] || 0) + ' 条）',
                  style: {
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    borderColor: (ec.meta.color || 'var(--text-faint)') + '55',
                    opacity: hid ? 0.45 : 1,
                    textDecoration: hid ? 'line-through' : 'none',
                  },
                }
              }),
              onPick: (k: any) => toggleEdge(k),
            }),
            // 着色模式图例（连续模式=渐变条+min/max；社区模式=色块+计数）
            renderColorLegend())
            : null),
  )
}
