/**
 * views/obs-charts.ts — 白盒面板的 SVG 图表纯展示块（从 obs-view 外提）
 *
 * 承接：延迟分位阶梯 / 吞吐延迟四象限 / 生命周期完成度环 / 事件泳道热力 / 能力流三列图 /
 * 量化指标四卡。全部**零 hook、零取数**——数据由 NativeObsView 自治取数后按下发 props 展示，
 * 与 obs-parts.tsx 同一纪律（纯展示块外提，单向依赖：charts → shared，绝不反向）。
 *
 * 为什么用 .ts 而不是 .tsx：这些块历史上就是 `h()` 手写（不写 JSX），保持逐字搬迁可零风险验证；
 * 唯一的 JSX 消费者是 NativeObsView 的编排体。
 */
import { h, React, G_BTN, G_BTN_ON, G_TAG } from '../ui-kit.js'
import { C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { OBS_GLASS } from './obs-parts.js'
import { OBS_STAGE_ORDER, OBS_STATE_META, obsClip, obsEventStage, obsGradNum, obsLocalDate, obsFlowGroupKey, obsFlowLabel } from './obs-shared.js'

export function ObsQuantCards(props: any) {
  const tel: any = props.tel || {}
  const caps: any = props.caps || {}
  const eps: any = tel.endpoints || {}
  const list: any[] = Object.keys(eps).map(p => Object.assign({ path: p }, eps[p] || {}))
  const telReady = tel.totalRequests !== undefined || list.length > 0

  const sampled = list.filter(e => (e.count || 0) > 0)
  const sloOk = sampled.filter(e => (e.p95 || 0) < 200)
  const sloPct = telReady && sampled.length ? Math.round((sloOk.length / sampled.length) * 1000) / 10 : null

  const totReq = sampled.reduce((s, e) => s + (e.count || 0), 0)
  const totErr = sampled.reduce((s, e) => s + (e.errors || 0), 0)
  const budget = telReady && totReq > 0 ? Math.round(Math.max(0, Math.min(100, (1 - totErr / totReq) * 100)) * 10) / 10 : null

  const recon: any = caps.reconciliation || {}
  const declaredN = Array.isArray(caps.endpoints) ? caps.endpoints.length : 0
  const consumedN = list.length
  const orphanRate = declaredN ? (Array.isArray(recon.orphanEndpoints) ? recon.orphanEndpoints.length : 0) / declaredN : 0
  const uncRate = declaredN ? (Array.isArray(recon.unconsumedEndpoints) ? recon.unconsumedEndpoints.length : 0) / declaredN : 0
  const driftRate = consumedN ? (Array.isArray(recon.missingProducers) ? recon.missingProducers.length : 0) / consumedN : 0
  const errRateAll = totReq ? totErr / totReq : 0
  const health = declaredN
    ? Math.round(100 * (0.40 * (1 - orphanRate) + 0.30 * (1 - driftRate) + 0.30 * (1 - errRateAll)) * 10) / 10
    : null

  const cards: any[] = [
    {
      label: 'SLO 达成率', v: sloPct === null ? '—' : sloPct + '%',
      sub: sloPct === null ? '暂无数据（遥测未就绪）' : 'p95<200ms 达标 ' + sloOk.length + ' / 有样本 ' + sampled.length + ' 端点',
      grad: ['#4f46e5', '#8b5cf6'],
    },
    {
      label: '错误预算', v: budget === null ? '—' : budget + '%',
      sub: budget === null ? '暂无数据（遥测未就绪）' : '剩余预算 = 1−错误 ' + totErr + ' / 请求 ' + totReq,
      grad: ['#059669', '#14b8a6'],
    },
    {
      label: '遥测样本', v: !telReady ? '—' : String(tel.totalRequests !== undefined ? tel.totalRequests : totReq),
      sub: !telReady ? '暂无数据（遥测未就绪）' : '采样端点 ' + sampled.length + ' 个 · QPS ' + (tel.qpsWindow || 0),
      grad: ['#0284c7', '#22d3ee'],
    },
    {
      label: '能力健康度', v: health === null ? '—' : String(health),
      sub: health === null ? '暂无数据（/api/capabilities 未就绪）'
        : '孤儿 ' + Math.round(orphanRate * 100) + '% · 漂移 ' + Math.round(driftRate * 100) + '% · 错误 ' + Math.round(errRateAll * 100) + '%',
      grad: ['#c026d3', '#8b5cf6'],
    },
  ]

  return h('div', null,
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(158px,1fr))', gap: 10, marginBottom: 4 } },
      cards.map((c, i) => h('div', {
        key: 'q' + i,
        style: Object.assign({}, OBS_GLASS, { padding: '12px 14px', marginBottom: 0 }),
      },
        h('div', { style: { fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '.4px' } }, c.label),
        h('div', { style: obsGradNum(c.grad[0], c.grad[1]) }, c.v),
        h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', marginTop: 2, lineHeight: 1.5 } }, c.sub)))),
    h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', margin: '2px 2px 12px', lineHeight: 1.6 } },
      '算法标注：对账图 V/E（O(V+E)）· 密度 ρ=|E|/(V·(V−1)) · PageRank 幂迭代 d=0.85（O(40·E)）· 孤儿=零入度（Union-Find O(V·α)）· ',
      '健康度 H=Σwᵢ·mᵢ（连通.25/活跃.2/延迟.2/错误.15/数据.2，/api/graph 输出）· 量化卡健康度由静态度量+运行质量派生（孤儿.40/漂移.30/错误.30；未消费不计分，仅作信息项）'),
    // 未消费是「本次进程还没访问过」的时间函数，不是缺陷 —— 如实透出但明确标注不计分
    // （教训㉖：度量口径先问「该维度对这个对象是否成立」，否则面板对健康模块持续告警）
    uncRate > 0 ? h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', margin: '0 2px 12px', lineHeight: 1.6 } },
      '信息项（不计分）：本进程尚未访问的端点 ' + Math.round(uncRate * 100) + '%（' + (Array.isArray(recon.unconsumedEndpoints) ? recon.unconsumedEndpoints.length : 0) + ' / ' + declaredN + '）——随使用逐步收敛，不代表缺陷') : null)
}

/* ═══════════════ W2c 能力流三列图（注册 → 生产 → 消费） ═══════════════
   左=注册（manifest 声明端点；漂移端点画成红色虚线幽灵胶囊，对齐三列）；
   中=生产（服务端活跃：遥测请求数>0）；右=消费（遥测触达：telemetry.endpoints 有该路径）。
   三态：绿=声明∧消费；琥珀=声明∧¬消费；红=消费∧¬声明。列间三次贝塞尔链接。
   >40 节点自动折叠为按 /api/<域> 前缀聚合（推荐形态，更现代），点胶囊在明细条展开成员。 */

export function ObsFlowChart(props: any) {
  const declared: any[] = Array.isArray(props.declared) ? props.declared : []
  const eps: any = props.eps || {}

  /* ── 节点模型（声明序 + 漂移按字典序追加 → 确定性） ── */
  const declaredSet = new Set(declared.map(d => String(d.path || '')))
  const consumedPaths = Object.keys(eps).sort()
  const consumedSet = new Set(consumedPaths)
  const nodes: any[] = []
  for (const d of declared) {
    const p = String(d.path || '')
    const consumed = consumedSet.has(p)
    nodes.push({ path: p, label: String(d.label || ''), consumers: Array.isArray(d.consumers) ? d.consumers : [], declared: true, produced: consumed, consumed, state: consumed ? 'ok' : 'amber', r: eps[p] || {} })
  }
  for (const p of consumedPaths) {
    if (declaredSet.has(p)) continue
    nodes.push({ path: p, label: '未在 manifest 声明', consumers: [], declared: false, produced: true, consumed: true, state: 'red', r: eps[p] || {} })
  }

  /* ── hooks：全部在顶部、数量恒定（R9）——空数据也先过 hooks 再降级返回 ── */
  const [selKey, setSelKey] = React.useState(null)     // 点击钉选（节点 path 或聚合组 key）
  const [hoverKey, setHoverKey] = React.useState(null) // 悬停瞬态高亮
  const [grouped, setGrouped] = React.useState(null)   // null=自动（>40 折叠聚合）
  const active = hoverKey || selKey

  const amberN = nodes.filter(n => n.state === 'amber').length
  const redN = nodes.filter(n => n.state === 'red').length
  const producedN = nodes.filter(n => n.produced).length
  const consumedN = nodes.filter(n => n.consumed).length

  /* ── 聚合模型（grouped 模式）：/api/<域> 前缀成组，组色取组内最差态 ── */
  const isGrouped = grouped === null ? nodes.length > 40 : grouped
  const groups: any = {}
  const gOrder: string[] = []
  for (const n of nodes) {
    const g = obsFlowGroupKey(n.path)
    if (!groups[g]) { groups[g] = { key: g, members: [], ok: 0, amber: 0, red: 0, produced: 0, consumed: 0, count: 0, p95: 0 }; gOrder.push(g) }
    const G: any = groups[g]
    G.members.push(n)
    if (n.state === 'ok') G.ok++; else if (n.state === 'amber') G.amber++; else G.red++
    if (n.produced) G.produced++
    if (n.consumed) G.consumed++
    G.count += n.r.count || 0
    G.p95 = Math.max(G.p95, n.r.p95 || 0)
  }
  gOrder.sort()
  for (const g of gOrder) { const G: any = groups[g]; G.state = G.red ? 'red' : G.amber ? 'amber' : 'ok' }

  const nodeByPath: any = {}
  for (const n of nodes) nodeByPath[n.path] = n

  /* ── 空数据降级：三列空框架 + 说明文字（不报错） ── */
  if (!nodes.length) {
    return h('div', null,
      h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 } },
        ['注册（manifest）', '生产（服务端活跃）', '消费（遥测触达）'].map((t, i) => h('div', {
          key: 'ef' + i,
          style: { border: '1.5px dashed rgba(148,163,184,.4)', borderRadius: 12, padding: '26px 8px', textAlign: 'center', fontSize: 11, color: 'var(--text-faint)', background: 'rgba(148,163,184,.05)' },
        }, h('div', { style: { fontWeight: 700, marginBottom: 6 } }, t), h('div', null, '—')))),
      h('div', { style: { fontSize: 11, color: 'var(--text-faint)', marginTop: 10 } },
        '能力/遥测数据不可用（/api/capabilities 或 /api/telemetry 未就绪）—— 服务可用，仅该卡片降级'))
  }

  /* ── 几何布局 ── */
  const colX = [10, 262, 514], nodeW = 190, rowH = 24, capH = 18, topPad = 34
  const leftRows: any[] = isGrouped ? gOrder.map(g => groups[g]) : nodes
  const midRows: any[] = leftRows.filter((x: any) => isGrouped ? x.produced > 0 : x.produced)
  const rightRows: any[] = leftRows.filter((x: any) => isGrouped ? x.consumed > 0 : x.consumed)
  const rowOf = (arr: any[], keyOf: any): any => { const m: any = {}; arr.forEach((x, i) => { m[keyOf(x)] = i }); return m }
  const leftIdx = rowOf(leftRows, (x: any) => x.key || x.path)
  const midIdx = rowOf(midRows, (x: any) => x.key || x.path)
  const rightIdx = rowOf(rightRows, (x: any) => x.key || x.path)
  const yAt = (idx: any) => topPad + idx * rowH + capH / 2
  const svgH = topPad + leftRows.length * rowH + 10
  const midX = colX[1], rightX = colX[2], leftOut = colX[0] + nodeW, midOut = colX[1] + nodeW

  const meta = (s: any) => OBS_STATE_META[s] || OBS_STATE_META.gray
  const isDim = (k: any) => !!active && active !== k   // 有高亮目标时压暗无关节点

  /* 贝塞尔链接（生产链路：左列→中列→右列；漂移链路红色虚线） */
  const link = (x1: any, y1: any, x2: any, y2: any, color: any, dashed: any, emph: any, title: any, lk?: any) => h('path', {
    // cycle-48：links 数组元素补 key（React 警告——vitest render 旅程实测暴露）
    key: lk || ('lk' + x1 + '_' + y1 + '_' + x2 + '_' + y2),
    d: 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + (x2 - x1) * 0.45) + ' ' + y1 + ', ' + (x2 - (x2 - x1) * 0.45) + ' ' + y2 + ', ' + x2 + ' ' + y2,
    fill: 'none', stroke: emph ? '#4f46e5' : color, strokeWidth: emph ? 2.4 : 1.4,
    strokeDasharray: dashed ? '4 3' : undefined, opacity: emph ? 1 : (active ? 0.12 : 0.55),
  }, title ? h('title', null, title) : null)

  /* 胶囊节点（g 包装交互；SVG :hover 描边由注入样式接管） */
  const capsule = (key: any, x: any, y: any, state: any, main: any, tail: any, onClick: any, ghost: any) => {
    const m = meta(state)
    return h('g', {
      key, className: 'kgobs-node', onClick: (e: any) => { try { e.stopPropagation() } catch {} ; onClick() },
      onMouseEnter: () => setHoverKey(key), onMouseLeave: () => setHoverKey(null),
      opacity: isDim(key) ? 0.3 : 1,
    },
      h('rect', {
        x, y, width: nodeW, height: capH, rx: 9,
        fill: m.bg, stroke: m.border, strokeWidth: active === key ? 2.2 : 1.2,
        strokeDasharray: ghost ? '4 3' : undefined,
      }),
      h('circle', { cx: x + 10, cy: y + capH / 2, r: 3, fill: m.dot }),
      h('text', { x: x + 18, y: y + 13, fontSize: 9, fontFamily: 'monospace', fill: m.fg }, obsClip(main, 22)),
      tail ? h('text', { x: x + nodeW - 6, y: y + 13, fontSize: 8.5, fontFamily: 'monospace', fill: 'var(--text-faint)', textAnchor: 'end' }, obsClip(tail, 10)) : null)
  }

  /* 列头（计数徽章 + 漂移/未消费醒目点） */
  const colHead = (x: any, label: any, n: any, warnAmber: any, warnRed: any, key: any) => h('g', { key },
    h('text', { x: x + 2, y: 16, fontSize: 10.5, fontWeight: 800, fill: 'var(--text-secondary)' }, label + ' ' + n),
    warnAmber ? h('circle', { cx: x + label.length * 7 + 24, cy: 12, r: 4, fill: C_WARN }, h('title', null, '注册未消费 ' + warnAmber + ' 个')) : null,
    warnRed ? h('circle', { cx: x + label.length * 7 + (warnAmber ? 36 : 24), cy: 12, r: 4, fill: C_DANGER }, h('title', null, '未声明/漂移 ' + warnRed + ' 个')) : null)

  const items: any[] = []
  items.push(h('style', { key: 'flow-style' },
    '.kgobs-tb tbody tr:hover td{background:rgba(99,102,241,.055)}' +
    '.kgobs-node{cursor:pointer}.kgobs-node:hover rect{stroke-width:2}'))

  /* 底层透明点击板：点击空白清除高亮（节点 onClick 已 stopPropagation） */
  items.push(h('rect', { key: 'bg', x: 0, y: 0, width: colX[2] + nodeW + 10, height: Math.max(svgH, 120), fill: 'transparent', onClick: () => { setSelKey(null); setHoverKey(null) } }))

  items.push(colHead(colX[0], '注册', declared.length, amberN, redN, 'h0'))
  items.push(colHead(colX[1], '生产', producedN, 0, 0, 'h1'))
  items.push(colHead(colX[2], '消费', consumedN, 0, 0, 'h2'))
  items.push(h('text', { key: 'cap', x: colX[2] + nodeW, y: 16, fontSize: 8, fill: '#cbd5e1', textAnchor: 'end' }, '/api/* 逻辑路径'))

  /* 链接层（先画线，节点后画盖在线上） */
  const links: any[] = []
  for (const n of nodes) {
    if (isGrouped) continue
    if (!n.produced) continue
    const emph = !!active && (active === n.path)
    links.push(link(leftOut, yAt(leftIdx[n.path]), midX, yAt(midIdx[n.path]), meta(n.state).dot, n.state === 'red', emph, n.path + ' · ' + meta(n.state).label, 'p2m-' + n.path))
  }
  for (const n of nodes) {
    if (isGrouped) continue
    if (!n.consumed) continue
    const emph = !!active && (active === n.path)
    links.push(link(midOut, yAt(midIdx[n.path]), rightX, yAt(rightRows.length ? rightIdx[n.path] : 0), meta(n.state).dot, n.state === 'red', emph, n.path + ' · 消费触达', 'm2c-' + n.path))
  }
  for (const g of gOrder) {
    if (!isGrouped) continue
    const G: any = groups[g]
    if (G.produced > 0) {
      const emph = !!active && (active === g)
      links.push(link(leftOut, yAt(leftIdx[g]), midX, yAt(midIdx[g]), meta(G.state).dot, G.state === 'red', emph,
        G.key + ' 生产 · ' + G.produced + '/' + G.members.length + ' 端点活跃', 'gp2m-' + g))
      links.push(link(midOut, yAt(midIdx[g]), rightX, yAt(rightIdx[g]), meta(G.state).dot, G.state === 'red', emph,
        G.key + ' 消费 · ' + G.consumed + '/' + G.members.length + ' 端点触达', 'gm2c-' + g))
    }
  }
  items.push(h('g', { key: 'links' }, links))

  /* 节点层：左列（含漂移幽灵）→ 中列（生产）→ 右列（消费） */
  leftRows.forEach((x: any, i: number) => {
    if (isGrouped) {
      const G: any = groups[x.key]
      items.push(capsule('L' + x.key, colX[0], topPad + i * rowH, G.state, obsFlowLabel(x.key) + ' ·' + G.members.length, (G.amber ? '琥珀' + G.amber + ' ' : '') + (G.red ? '漂移' + G.red : ''), () => setSelKey((k: any) => (k === x.key ? null : x.key)), G.state === 'red' && !G.ok && !G.amber))
    } else {
      items.push(capsule('L' + x.path, colX[0], topPad + i * rowH, x.state, obsFlowLabel(x.path), x.label && x.label !== '未在 manifest 声明' ? x.label : '', () => setSelKey((k: any) => (k === x.path ? null : x.path)), x.state === 'red'))
    }
  })
  midRows.forEach((x: any, i: number) => {
    if (isGrouped) {
      const G: any = groups[x.key]
      items.push(capsule('M' + x.key, colX[1], topPad + i * rowH, G.state, obsFlowLabel(x.key), G.count + '次', () => setSelKey((k: any) => (k === x.key ? null : x.key)), false))
    } else {
      items.push(capsule('M' + x.path, colX[1], topPad + i * rowH, x.state, obsFlowLabel(x.path), (x.r.count || 0) + '次', () => setSelKey((k: any) => (k === x.path ? null : x.path)), false))
    }
  })
  rightRows.forEach((x: any, i: number) => {
    if (isGrouped) {
      const G: any = groups[x.key]
      items.push(capsule('R' + x.key, colX[2], topPad + i * rowH, G.state, obsFlowLabel(x.key), 'p95 ' + G.p95 + 'ms', () => setSelKey((k: any) => (k === x.key ? null : x.key)), false))
    } else {
      items.push(capsule('R' + x.path, colX[2], topPad + i * rowH, x.state, obsFlowLabel(x.path), 'p95 ' + (x.r.p95 || 0) + 'ms', () => setSelKey((k: any) => (k === x.path ? null : x.path)), false))
    }
  })

  /* ── 底部明细条：激活节点/聚合组的端点明细（缺失字段显示 '—'） ── */
  const activeNode = active ? nodeByPath[active] : null
  const activeGroup = !activeNode && active && groups[active] ? groups[active] : null
  const detail: any[] = []
  if (activeNode) {
    const m = meta(activeNode.state)
    const r = activeNode.r || {}
    detail.push(h('div', { key: 'd0', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 11 } },
      h('span', { style: { background: m.bg, color: m.fg, padding: '2px 8px', borderRadius: 20, fontSize: 9.5, fontWeight: 700 } }, m.label.split('（')[0]),
      h('span', { style: { fontFamily: 'monospace', fontSize: 10.5, color: 'var(--text-primary)' } }, activeNode.path),
      h('span', { style: G_TAG }, '请求 ' + (r.count || 0)),
      h('span', { style: G_TAG }, 'p50 ' + (r.p50 !== undefined ? r.p50 : '—') + 'ms'),
      h('span', { style: G_TAG }, 'p95 ' + (r.p95 !== undefined ? r.p95 : '—') + 'ms'),
      h('span', { style: G_TAG }, '错误率 ' + (r.errRate !== undefined ? (r.errRate * 100).toFixed(1) + '%' : '—')),
      activeNode.consumers.length ? h('span', { style: G_TAG }, '消费者 ' + activeNode.consumers.join(' · ')) : null))
  } else if (activeGroup) {
    const G = activeGroup
    detail.push(h('div', { key: 'g0', style: { fontSize: 10.5, color: 'var(--text-secondary)', marginBottom: 4 } },
      h('span', { style: { fontFamily: 'monospace', fontWeight: 700 } }, G.key + '/*'),
      '　' + G.members.length + ' 端点 · 正常 ' + G.ok + ' · 未消费 ' + G.amber + ' · 漂移 ' + G.red))
    detail.push(h('div', { key: 'g1', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
      G.members.slice(0, 10).map((n: any) => {
        const m = meta(n.state)
        return h('div', { key: n.path, style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 10.5, fontFamily: 'monospace' } },
          h('i', { style: { width: 7, height: 7, borderRadius: '50%', background: m.dot, flex: '0 0 auto' }, title: m.label }),
          h('span', { style: { color: 'var(--text-primary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, n.path),
          h('span', { style: { color: 'var(--text-faint)' } }, (n.r.count || 0) + '次 · p95 ' + (n.r.p95 || 0) + 'ms'))
      }),
      G.members.length > 10 ? h('div', { key: 'more', style: { fontSize: 10, color: 'var(--text-faint)' } }, '… 其余 ' + (G.members.length - 10) + ' 个见下方对账表') : null))
  }

  return h('div', null,
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
      h('button', {
        onClick: () => setGrouped((v: any) => (v === null ? !(nodes.length > 40) : !v)),
        style: Object.assign({}, G_BTN, (grouped === null ? nodes.length > 40 : grouped) ? G_BTN_ON : {}),
        title: '按 /api/<域> 前缀聚合端点（>40 节点自动启用；点胶囊展开成员）',
      }, '聚合', (grouped === null ? nodes.length > 40 : grouped) ? ' ' : ''),
      h('span', { style: { fontSize: 10, color: 'var(--text-faint)' } }, '悬停/点击节点高亮链路并看明细 · 点击空白清除')),
    h('div', { style: { maxHeight: 330, overflowY: 'auto', overflowX: 'auto', borderRadius: 10, background: 'rgba(148,163,184,.05)', border: '1px solid rgba(148,163,184,.14)' } },
      h('svg', { width: '100%', viewBox: '0 0 ' + (colX[2] + nodeW + 10) + ' ' + Math.max(svgH, 120), style: { display: 'block', minWidth: 620 } }, items)),
    detail.length
      ? h('div', { style: { marginTop: 8, padding: '8px 10px', borderRadius: 10, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' } }, detail)
      : null,
    h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', marginTop: 6 } },
      '正常（声明∧已消费）　注册未消费　未声明/漂移　· 三态=声明集遥测集集合运算（口径=相对挂载点逻辑路径）'))
}

/* ═══════════════ W2c 生命周期事件泳道（阶段 × 近 14 天热力） ═══════════════
   行=阶段（无法映射的事件归「其他」行），列=最近 14 天（本地时区 YYYY-MM-DD），
   色深=事件数；当前阶段行高亮描边；hover 经 SVG <title> 显示 阶段+日期+次数。
   events 为空 → 整块隐藏（降级）。纯组件零 hook。 */

export function ObsLaneHeat(props: any) {
  const life: any = props && props.life
  const events: any[] = Array.isArray(life && life.events) ? life.events : []
  if (!events.length) return null

  const stageOrder: string[] = (Array.isArray(life && life.stages) ? life.stages : [])
    .map((s: any) => String(s.stage || '')).filter(Boolean)
  if (!stageOrder.length) stageOrder.push(...OBS_STAGE_ORDER)

  /* 14 天日期桶：今天为最后一天，向前 13 天（本地时区，确定性） */
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const days: string[] = []
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000)
    days.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'))
  }
  const dayIdx: any = {}; days.forEach((d, i) => { dayIdx[d] = i })

  const counts: any = {}; let hasOther = false
  for (const ev of events) {
    const st = obsEventStage(ev && ev.event)
    if (st === '其他') hasOther = true
    const d = obsLocalDate(ev && ev.ts)
    if (!d || dayIdx[d] === undefined) continue
    const k = st + '|' + d
    counts[k] = (counts[k] || 0) + 1
  }
  const rows: string[] = stageOrder.slice()
  if (hasOther && rows.indexOf('其他') < 0) rows.push('其他')
  const maxC = Math.max.apply(null, [1].concat(Object.keys(counts).map(k => counts[k])))
  const currentStage = String((life && life.current) || '')

  const cell = 16, gap = 3, labelW = 96, topH = 16
  const gridW = labelW + 14 * (cell + gap) + 12
  const gridH = topH + rows.length * (cell + gap) + 8
  const cells: any[] = []
  rows.forEach((st, r) => {
    const isCur = st === currentStage
    cells.push(h('text', {
      key: 'lb' + st, x: 4, y: topH + r * (cell + gap) + 12,
      fontSize: 9.5, fontWeight: isCur ? 800 : 500, fill: isCur ? '#4f46e5' : 'var(--text-muted)',
    }, obsClip(st, 11) + (isCur ? ' ' : '')))
    if (isCur) cells.push(h('rect', { key: 'cur' + st, x: 0, y: topH + r * (cell + gap) - 2, width: gridW - 6, height: cell + 4, rx: 5, fill: 'none', stroke: 'rgba(99,102,241,.4)', strokeWidth: 1 }))
    days.forEach((d, c) => {
      const n = counts[st + '|' + d] || 0
      cells.push(h('rect', {
        key: st + '|' + d, x: labelW + c * (cell + gap), y: topH + r * (cell + gap),
        width: cell, height: cell, rx: 3.5,
        fill: n ? 'rgba(99,102,241,' + (0.24 + 0.66 * (n / maxC)).toFixed(3) + ')' : 'rgba(148,163,184,.10)',
        stroke: n ? 'rgba(99,102,241,.35)' : 'rgba(148,163,184,.14)', strokeWidth: 0.8,
      }, h('title', null, st + ' · ' + d + ' · ' + n + ' 次')))
    })
  })

  return h('div', { style: { marginTop: 4, paddingTop: 10, borderTop: '1px dashed rgba(148,163,184,.25)' } },
    h('div', { style: { fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 } },
      '事件泳道 · 阶段 近 14 天',
      h('span', { style: { fontWeight: 400, fontSize: 9.5, color: 'var(--text-faint)', marginLeft: 8 } },
        days[0] + ' ~ ' + days[13] + '（本地时区，色深=事件数）')),
    h('svg', { width: '100%', viewBox: '0 0 ' + gridW + ' ' + gridH, style: { display: 'block', maxWidth: gridW } }, cells))
}

/* ═══════════════ cycle-15 可观测性升级三件套（零依赖手绘 SVG，全部确定性） ═══════════════
   ① ObsQuantLadder 延迟分位阶梯图：tel.histogram {p50,p90,p95,p99,max} 有序统计量 → 水平
      阶梯条 + 200ms SLO / 500ms 硬顶两条竖直阈值虚线（与 server 告警契约同阈值）；
   ② ObsLifeRing 生命周期完成度环：done/total 阶段 → SVG 圆环（stroke-dasharray 圆周占比）
      + 中心百分比（完成度 = 已完成阶段数 / 总阶段数，round）；
   ③ ObsScatter 吞吐×延迟四象限散点：每端点 x=log10(1+count)（对数轴压缩长尾）、y=p95
      （1200ms 截断到可视域）、泡径 ∝ √(1+errors)（面积∝错误量级）；横线=200ms SLO、
      竖线=活跃端点中位吞吐 → 「高吞吐 ∧ 慢」右上象限即治理优先级（四象限分析）。 */

/** ① 延迟分位阶梯（无 hook 纯组件；hist 缺失/为空 → null 整块隐藏，卡片级降级） */

export function ObsQuantLadder(props: any) {
  const hist: any = (props && props.hist) || {}
  const rows: any[] = [['p50', hist.p50], ['p90', hist.p90], ['p95', hist.p95], ['p99', hist.p99], ['max', hist.max]]
    .filter((r: any) => typeof r[1] === 'number' && isFinite(r[1]))
  if (!rows.length) return null
  const cap = Math.max(400, hist.max || 0, hist.p99 || 0)   // 条长上限（保证 500ms 阈值线有头部空间）
  const W = 560, barH = 16, gap = 7, labelW = 34, topPad = 6
  const Hh = topPad + rows.length * (barH + gap) + 4
  const xOf = (v: any) => labelW + (Math.min(Number(v), cap) / cap) * (W - labelW - 8)
  const items: any[] = []
  for (const th of [[200, C_WARN, 'SLO 200ms'], [500, C_DANGER, '500ms']] as any[]) {
    if (th[0] > cap) continue
    items.push(h('line', { key: 'th' + th[0], x1: xOf(th[0]), y1: 2, x2: xOf(th[0]), y2: Hh - 2, stroke: th[1], strokeWidth: 1, strokeDasharray: '3 3', opacity: .75 }))
    items.push(h('text', { key: 'thl' + th[0], x: xOf(th[0]) + 3, y: 10, fontSize: 8, fill: th[1] }, th[2]))
  }
  rows.forEach((r: any, i: number) => {
    const y = topPad + i * (barH + gap)
    const col = r[1] > 500 ? C_DANGER : r[1] > 200 ? C_WARN : C_SUCCESS
    items.push(h('text', { key: 'k' + i, x: 2, y: y + 12, fontSize: 9.5, fontFamily: 'monospace', fill: 'var(--text-muted)' }, r[0]))
    items.push(h('rect', { key: 'b' + i, x: labelW, y, width: Math.max(2, xOf(r[1]) - labelW), height: barH, rx: 4, fill: col, opacity: .82 }))
    items.push(h('text', { key: 'v' + i, x: xOf(r[1]) + 5, y: y + 12, fontSize: 9, fontFamily: 'monospace', fill: 'var(--text-secondary)' }, r[1] + 'ms'))
  })
  return h('div', null,
    h('div', { style: { fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 } }, '⏱ 延迟分位阶梯（全局合并样本）'),
    h('svg', { width: '100%', viewBox: '0 0 ' + W + ' ' + Hh, style: { display: 'block', maxWidth: W }, role: 'img', 'aria-label': '延迟分位阶梯图' }, items),
    h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', marginTop: 4 } },
      'p50/p90/p95/p99/max = 各端点环形样本合并后的有序统计量 · 绿<200ms ≤ 琥珀<500ms ≤ 红'))
}

/** ② 生命周期完成度环（无 hook；stages 缺失 → null） */

export function ObsLifeRing(props: any) {
  const life: any = (props && props.life) || null
  const stages: any[] = Array.isArray(life && life.stages) ? life.stages : []
  if (!stages.length) return null
  const done = stages.filter((s: any) => s && s.state === 'done').length
  const total = stages.length
  const pct = total ? Math.round((done / total) * 100) : 0
  const R = 15, C = 2 * Math.PI * R
  const col = pct >= 100 ? C_SUCCESS : pct >= 50 ? '#0ea5e9' : C_WARN
  return h('span', {
    title: '生命周期完成度：' + done + '/' + total + ' 阶段已完成（' + pct + '%）',
    style: { display: 'inline-flex', alignItems: 'center', gap: 5 },
  },
    h('svg', { width: 38, height: 38, viewBox: '0 0 38 38', role: 'img', 'aria-label': '生命周期完成度环' },
      h('circle', { cx: 19, cy: 19, r: R, fill: 'none', stroke: 'rgba(148,163,184,.25)', strokeWidth: 4 }),
      h('circle', { cx: 19, cy: 19, r: R, fill: 'none', stroke: col, strokeWidth: 4, strokeLinecap: 'round',
        strokeDasharray: (C * pct / 100).toFixed(2) + ' ' + C.toFixed(2),
        transform: 'rotate(-90 19 19)' }),
      h('text', { x: 19, y: 23, textAnchor: 'middle', fontSize: 9.5, fontWeight: 800, fill: 'var(--text-secondary)' }, pct + '%')),
    h('span', { style: { fontSize: 10, color: 'var(--text-muted)' } }, done + '/' + total + ' 阶段'))
}

/* ═══ cycle-18 方法论链路卡（消费 /api/huasheng13/* 三源；无 hook、纯渲染） ═══
   数据形状由 client.ts 的 obs 分支透传：data.hs13 = { trace, coverage, catalog }，
   三者**各自可独立为 null**（父层每个请求单独 .catch）→ 本卡按块级降级，
   任一缺失只让对应子块显示「未就绪」，绝不整卡消失、绝不 role="alert"。

   为什么不在本组件内自己 fetch：obs-view 拿不到 api 闭包里的 channel.base 与 wsKey，
   自取只能落 default 命名空间 → 会把「default 的检索命中率」当成当前工作区展示，
   正是 cycle-17 ㉙ 跨项目污染事故的同族错误（见 client.ts L166-170 注释）。
   ⚠ 顶层命名一律 Obs13* 前缀（combo 单作用域，教训⑨）。 */

/** 覆盖率热力条配色：绿≥95% / 琥珀≥85% / 橙≥60% / 红<60%（与全站 SLO 语义一致） */
