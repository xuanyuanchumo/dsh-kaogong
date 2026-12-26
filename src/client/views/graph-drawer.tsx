/**
 * views/graph-drawer.ts — 图谱节点详情抽屉（从 graph-view 外提）
 *
 * 承接：⑨ 详情抽屉——宽屏右栏 / 窄屏底部面板**共用同一份内容**：节点标签与类型徽章、
 * 度数/PageRank/社区三指标、邻接关系列表、以及全部节点级动作（直达业务视图 · 设为起点/终点 ·
 * 路径分析 · 居中 · 聚焦 1 跳 · 1/2 跳邻域 · 影响面）。
 *
 * 为什么外提：它是一块自洽的展示面（输入=一个节点 + 只读查询原语，输出=DOM），
 * 与 graph-view 的编排（取数/引擎装配/过滤态）没有状态耦合——抽屉从不持有自己的 state，
 * 全部动作都由编排层注入。这条边界使得「改抽屉布局」不必触碰引擎装配代码。
 *
 * 与 graph/ 目录的分界：graph/ 放算法与引擎，本文件只做可见面。
 * 纪律：零 hook；只读 props；事件驼峰 onClick；不制造 role="alert"；字段缺失即不渲染入口。
 */
import { h, G_BTN, G_TAG } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'
import { GRAPH_NODE_META } from '../graph/graph-analytics.js'

/** 节点详情抽屉（受控：选中节点、路径态、聚焦态与全部动作回调由编排层注入） */
export function GraphDetailDrawer(props: any) {
  const {
    selectedNode, nodeMeta, locate, prOf, communityOf, degreeOf, neighborRows,
    narrow, graphH, setSelected, pathState, setPathState, requestPath, focusId, setFocusId,
    subLoading, loadSubgraph, onGo,
  } = props

        const n = selectedNode
        if (!n) return null
        const m = nodeMeta[n.type] || GRAPH_NODE_META[n.type] || { label: String(n.type || '未知'), color: 'var(--text-faint)', icon: '•' }
        const deg = degreeOf(String(n.id))
        const rows = neighborRows(String(n.id))
        // cycle-22 P1（图谱直达业务）：节点 id 形如 `type:id`——view:/module:/method: 三类
        // 可映射到具体业务视图（view→setView(id)；module→practice?module=；method→专题方法论分区）。
        // 无 onGo（右栏引导页等父层未接线）或类型不可跳 → 按钮不渲染（不臆造入口）。
        const rawId = String(n.id || '')
        const sepAt = rawId.indexOf(':')
        const nType = sepAt > 0 ? rawId.slice(0, sepAt) : String(n.type || '')
        const nKey = sepAt > 0 ? rawId.slice(sepAt + 1) : rawId
        const goItems: any[] = []
        if (typeof onGo === 'function') {
          if (nType === 'view' && nKey) goItems.push({ label: '打开该视图', v: nKey, p: {} })
          else if (nType === 'module' && nKey) goItems.push({ label: '去刷该模块', v: 'practice', p: { module: nKey } })
          // cycle-49 修复（B3 死链）：method 节点的 key 来自 CAPABILITIES.methodTopics
          // （行测/申论/职测… 见 manifest.ts:396），语义对应 /api/method?topic=<key>，
          // 而不是 huasheng13 的 section（overview/catalog/search/practice/trace）。
          // 旧实现把 topic 当 section 传给 huasheng13 → sec 落在不存在的分区 → 全部
          // display:none → 空白页（用户可见缺陷）。改跳 method 视图并带 initialTopic。
          else if (nType === 'method' && nKey) goItems.push({ label: '读方法论', v: 'method', p: { topic: nKey } })
        }
        return h('div', {
          key: 'g-drawer',
          style: {
            width: narrow ? '100%' : 292, flexShrink: 0, boxSizing: 'border-box',
            background: 'var(--surface-card,#fff)', border: '1px solid rgba(148,163,184,.25)',
            borderRadius: 12, padding: 12, fontSize: 12,
            maxHeight: narrow ? 260 : graphH, overflowY: 'auto',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
            h('i', { style: { width: 10, height: 10, borderRadius: '50%', background: m.color, display: 'inline-block', flexShrink: 0 } }),
            h('span', { style: { fontWeight: 700, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(n.label == null ? n.id : n.label)),
            h('button', { style: Object.assign({}, G_BTN, { padding: '0 6px', fontSize: 14, lineHeight: 1.2 }), onClick: () => setSelected(null), 'aria-label': '关闭详情抽屉' }, '')),
          h('div', { style: { fontFamily: 'monospace', fontSize: 10, color: 'var(--text-faint)', wordBreak: 'break-all', marginBottom: 8 } }, String(n.id)),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 } },
            h('span', { style: Object.assign({}, G_TAG, { background: m.color + '1a', color: m.color }) }, (m.icon || '•') + ' ' + (m.label || n.type)),
            h('span', { style: G_TAG }, '入 ' + deg.in + ' · 出 ' + deg.out),
            h('span', { style: G_TAG }, 'PageRank ' + prOf(String(n.id))),
            h('span', { style: G_TAG }, '社区 ' + communityOf(String(n.id)))),
          h('div', { style: { fontWeight: 700, fontSize: 11.5, margin: '4px 0 4px' } }, '邻接关系（' + rows.length + (rows.length >= 16 ? '+' : '') + '）'),
          rows.length
            ? rows.map((r: any) => h('div', {
                key: r.key,
                style: { display: 'flex', gap: 6, padding: '3px 0', borderBottom: '1px solid rgba(148,163,184,.12)', cursor: 'pointer', alignItems: 'baseline' },
                onClick: () => locate(r.other),
                title: r.other,
              },
                h('span', { style: { color: 'var(--text-faint)', fontSize: 10, width: 30, flexShrink: 0 } }, r.dir),
                h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.label),
                h('span', { style: { fontSize: 10, color: 'var(--text-faint)', flexShrink: 0 } }, r.relLabel)))
            : h('div', { style: { fontSize: 11, color: 'var(--text-faint)' } }, '无邻接边（可能是孤儿节点）'),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 } },
            // cycle-22 P1：直达业务按钮（图谱节点 → 业务视图的连通性闭环）
            goItems.length ? goItems.map(it => h('button', {
              key: it.label,
              style: Object.assign({}, G_BTN, { background: 'rgba(99,102,241,.1)', borderColor: 'rgba(99,102,241,.4)', color: '#4f46e5', fontWeight: 700 }),
              onClick: () => { try { onGo(it.v, it.p) } catch {} },
            }, it.label)) : null,
            h('button', { style: G_BTN, onClick: () => setPathState({ from: String(n.id), to: pathState.to || null, path: null, loading: false, error: null }) }, '设为起点'),
            h('button', {
              style: G_BTN,
              onClick: () => {
                if (pathState.from && pathState.from !== String(n.id)) requestPath(pathState.from, String(n.id))
                else setPathState((s: any) => Object.assign({}, s, { to: String(n.id), path: null, error: null }))
              },
            }, pathState.from ? '设为终点并分析' : '设为终点'),
            h('button', { style: G_BTN, onClick: () => locate(String(n.id)) }, '居中'),
            h('button', { style: G_BTN, onClick: () => setFocusId(focusId ? null : String(n.id)) }, focusId ? '退出聚焦' : '聚焦 1 跳'),
            // cycle-29 P1：子图按需加载（neighborhood k跳邻域 / impact 影响面——服务端已声明端点的 UI 消费闭环）
            h('button', {
              style: Object.assign({}, G_BTN, { background: 'rgba(16,185,129,.1)', borderColor: 'rgba(16,185,129,.4)', color: '#059669', fontWeight: 700 }),
              disabled: subLoading,
              title: '只渲染该节点 k 跳邻域子图（按需加载，大图提速）',
              onClick: () => { try { loadSubgraph('neighborhood', n.id, 1) } catch {} },
            }, subLoading ? '⏳ 子图加载中' : '1跳邻域'),
            h('button', {
              style: Object.assign({}, G_BTN, { background: 'rgba(16,185,129,.1)', borderColor: 'rgba(16,185,129,.4)', color: '#059669', fontWeight: 700 }),
              disabled: subLoading,
              title: '只渲染该节点 2 跳邻域子图',
              onClick: () => { try { loadSubgraph('neighborhood', n.id, 2) } catch {} },
            }, '2跳邻域'),
            h('button', {
              style: Object.assign({}, G_BTN, { background: 'rgba(245,158,11,.1)', borderColor: 'rgba(245,158,11,.4)', color: C_AMBER, fontWeight: 700 }),
              disabled: subLoading,
              title: '反向可达：谁会因该节点变化受影响（影响面量化）',
              onClick: () => { try { loadSubgraph('impact', n.id, null) } catch {} },
            }, '影响面')),
          h('div', { style: { fontSize: 10.5, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.6 } },
            '提示：Shift+点击另一节点可直接做路径分析'))
}
