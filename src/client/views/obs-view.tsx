/**
 * obs-view.ts — NativeObsView 白盒管理/可观测面板
 * （cycle-13 T-025 从 client.ts 拆出；W2c 升级：能力流三列图 · 量化卡 · 三态灯对账 · 生命周期泳道）
 *
 * 设计原则（继承 + W2c 追加）：
 *  ① 所有接口字段都视为「可选」——端点未就绪/字段缺失一律卡片级降级（显示「暂无数据」），
 *     绝不抛错、绝不渲染 alert 角色降级条（render 测试断言任何视图不得出现该角色）；
 *  ② 三态判定口径 = 相对挂载点的逻辑路径（v1.8 假阳性事故教训：凡「声明 vs 运行态」对账，
 *     两侧口径必须同源——遥测记 /api/graph 而非 /kaogong/api/graph，否则对账 100% 失配）；
 *  ③ SVG 全部手绘（h('svg',…)），零运行时依赖；确定性排序（同输入同输出，无 Math.random）；
 *  ④ 事件一律 onClick 驼峰（R6 事故）；hook 全部在组件顶部、数量恒定（R9 事故）；
 *  ⑤ 本模块顶层声明一律 Obs/OBS 前缀——combo 合并后所有模块共享 factory 单作用域，
 *     顶层名与其他模块（graph 系 / study-view / papers-view）撞名会直接重复声明 SyntaxError。
 */
import { h, React, Stat, Sparkline, stageColor, alertColor, G_BTN, G_BTN_ON, G_TAG, KgLoad, KgErr } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { OBS_GLASS, ObsGlassCard, ObsSlowEndpoints, ObsDataDomainsCard, ObsCacheCard, ObsErrorCodesCard } from './obs-parts.js'
// 债务清理：13 源主取数迁统一 hook（cancelled 防御 + pathsKey 依赖由 hook 统一承担）
import { useApiMany } from '../hooks/index.js'

/* ═══════════════ W2c 共享样式：玻璃拟态（与图谱升级风格统一） ═══════════════
   沿用既有 CSS 变量（--surface-card 等）保持深浅色自适应；color-mix 把不透明
   卡面混出 76% 透明度，再叠 backdrop-filter 磨砂——宿主 webview 是 Chromium，
 color-mix/backdrop-filter 均可用（宿主面板与 CSS 变量体系一致，无独立样式表依赖）。 */

/** 渐变大数字（background-clip:text；Chromium 内渲染为渐变字，不支持时退化看下条） */
const obsGradNum = (from: any, to: any): any => ({
  fontSize: 26, fontWeight: 800, lineHeight: 1.2,
  background: 'linear-gradient(135deg,' + from + ',' + to + ')',
  WebkitBackgroundClip: 'text', backgroundClip: 'text',
  color: 'transparent',
})

/** 三态灯语义（注册→生产→消费 的判定结论色板，流动图与对账表共用） */
const OBS_STATE_META: any = {
  ok: { dot: C_SUCCESS, fg: '#059669', bg: 'rgba(16,185,129,.12)', border: C_SUCCESS, label: '正常（已声明 ∧ 已消费）' },
  amber: { dot: C_WARN, fg: C_AMBER, bg: 'rgba(245,158,11,.14)', border: C_WARN, label: '注册未消费（声明 ∧ ¬消费，= reconciliation.unconsumedEndpoints）' },
  red: { dot: C_DANGER, fg: '#dc2626', bg: 'rgba(239,68,68,.14)', border: C_DANGER, label: '未声明/漂移（消费 ∧ ¬声明，= reconciliation.missingProducers）' },
  gray: { dot: 'var(--text-faint)', fg: 'var(--text-muted)', bg: 'rgba(148,163,184,.14)', border: 'var(--text-faint)', label: '未生产（遥测请求数 = 0）' },
}

/** 生命周期阶段兜底顺序（life.stages 缺席时仍可画泳道；与 CAPABILITIES.lifecycle 一致） */
const OBS_STAGE_ORDER: string[] = ['load', 'apply', 'server-start', 'tools-register', 'runtime-publish', 'serve', 'cleanup']

/** cycle-19 R-OBS-1：毫秒人读化（<1s 显示 ms，<60s 显示 s，否则显示 m 分秒）——量化徽章用 */
function obsCumMs(ms: any): string {
  const v = Number(ms)
  if (!isFinite(v) || v < 0) return ''
  if (v < 1000) return Math.round(v) + 'ms'
  if (v < 60000) return (v / 1000).toFixed(1) + 's'
  const m = Math.floor(v / 60000), s = Math.round((v % 60000) / 1000)
  return m + 'm' + (s ? s + 's' : '')
}

/** 事件→阶段映射（客户端镜像 server 的 STAGE_EVENTS 反查表；无法映射归「其他」行）。
 *  注意 server 表里 server-listen 同时喂 server-start 与 runtime-publish 两阶段；
 *  泳道计数取**首个匹配阶段**，避免同一事件在两行被双计。 */
const OBS_EVENT_STAGE: any = {
  load: 'load', 'plugin-load': 'load',
  apply: 'apply', 'plugin-apply': 'apply',
  'server-listen': 'server-start', 'server-listen-probe': 'server-start', 'server-adopt': 'server-start',
  'tools-register': 'tools-register', 'tool-register': 'tools-register',
  'runtime-publish': 'runtime-publish',
  serve: 'serve',
  cleanup: 'cleanup', 'plugin-cleanup': 'cleanup',
}
const obsEventStage = (name: any): string => OBS_EVENT_STAGE[String(name || '')] || '其他'

/** 本地时区日期桶：ISO ts → 'YYYY-MM-DD'（确定性：同输入同输出；无效 ts → null 丢弃） */
function obsLocalDate(ts: any): string | null {
  try {
    const d = new Date(ts)
    if (!d || isNaN(d.getTime())) return null
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  } catch { return null }
}

/** 流动图聚合键：/api/<域> 前缀（如 /api/graph/neighborhood → /api/graph）；非 /api 路径原样成组 */
function obsFlowGroupKey(p: any): string {
  const s = String(p || '')
  const m = /^\/api\/[^/]+/.exec(s)
  return m ? m[0] : (s || '∅')
}
/** 胶囊显示文本：去掉 /api/ 前缀（列头已注明），如 /api/graph/neighborhood → graph/neighborhood */
function obsFlowLabel(p: any): string {
  return String(p || '').replace(/^\/api\//, '') || '∅'
}
/** SVG 文本定长截断（SVG 无自动省略号；9px monospace ≈ 5.4px/字符） */
const obsClip = (s: any, n: number): string => { const t = String(s || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t }

/** 玻璃拟态区块卡：左侧色条 + 标题行（可挂 extra 徽章/按钮）+ children */

/* ═══════════════ W2c 量化卡片区（面板顶部四指标卡） ═══════════════
   SLO 达成率 = p95<200ms 端点数 / 有样本端点数；
   错误预算   = 1 − 总错误/总请求（剩余预算百分比，截断 0..100）；
   遥测样本   = 总请求数 + 采样端点数；
   能力健康度 = capabilities 无现成 health 字段（healthScore 只挂在 /api/graph），
                由**静态度量 + 运行态质量**派生，**不含「未消费」**：
                   H=100×(.40×(1−孤儿率)+.30×(1−漂移率)+.30×(1−错误率))
   数值缺失 → '—' + 降级说明，绝不报错。

   ⚠️ cycle-35 R31（度量口径假阴性·教训㉖ 同族）：旧公式把「未消费率」按 0.30 权重计入健康度。
   但「未消费」= 本进程启动以来**还没被访问过**的端点，是时间与用户行为的函数，不是代码缺陷：
   冷启后打开面板即恒得 71 分左右（82 端点里 70+ 个尚未被点过），健康度面板因此对**完全正常**
   的插件持续告警。判据修正——健康度只回答「声明与运行态是否一致、有无错误」：
     · 孤儿端点（声明了但无任何消费方指向）= 真的没人用 → 计负分；
     · 漂移（运行态出现未声明端点）= 声明漏登记 → 计负分；
     · 错误率 = 运行质量 → 计负分。
   「未消费」降级为**信息项**：仍在上方能力流徽章与三态表里如实显示（观测余量），只是不再污染
   健康分。教训：给指标加权重前先问「这个维度反映的是缺陷还是观测时机」。 */
function ObsQuantCards(props: any) {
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
function ObsFlowChart(props: any) {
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
function ObsLaneHeat(props: any) {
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
function ObsQuantLadder(props: any) {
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
function ObsLifeRing(props: any) {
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
const OBS13_HEAT = (cov: any): string => {
  const v = typeof cov === 'number' && isFinite(cov) ? cov : 0
  return v >= 0.95 ? C_SUCCESS : v >= 0.85 ? C_WARN : v >= 0.6 ? '#f97316' : C_DANGER
}

/** 数值兜底（接口字段全部可选，绝不把 NaN 带进 style） */
const obs13Num = (v: any): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v))
  return isFinite(n) ? n : 0
}

/** 覆盖率百分比文案：0.9756 → 97.6% */
const obs13Pct = (v: any): string => (obs13Num(v) * 100).toFixed(1) + '%'

/** 毫秒文案：保留 1 位小数，0 → '0.0' */
const obs13Ms = (v: any): string => obs13Num(v).toFixed(1)

/** 六模块覆盖率热力条：横排等宽格，色阶取 OBS13_HEAT，缺失模块显示灰色占位 */
function Obs13HeatBar(props: any) {
  const mods: any[] = Array.isArray(props && props.modules) ? props.modules : []
  // 六模块契约（顺序固定，避免接口少给模块时布局塌陷）
  const IDS = ['ziliao', 'shuliang', 'yanyu', 'panduan', 'changshi', 'shenlun']
  const byId = new Map<string, any>()
  for (const m of mods) if (m && m.id) byId.set(String(m.id), m)
  return h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
    IDS.map(id => {
      const m = byId.get(id) || null
      const cov = m ? obs13Num(m.coverage) : 0
      const col = m ? OBS13_HEAT(cov) : '#cbd5e1'
      return h('div', {
        key: 'obs13h' + id,
        title: m ? `${m.label || id}：覆盖 ${obs13Pct(cov)}（文档 ${obs13Num(m.docCount)} 篇）` : `${id}：覆盖数据未就绪`,
        style: {
          flex: '1 1 72px', minWidth: 64, borderRadius: 8, padding: '6px 7px',
          background: 'color-mix(in srgb, ' + col + ' 14%, transparent)',
          border: '1px solid color-mix(in srgb, ' + col + ' 38%, transparent)',
        },
      },
      h('div', { style: { fontSize: 10, color: 'var(--text-secondary)', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
        String((m && m.label) || id)),
      h('div', { style: { height: 5, background: 'rgba(148,163,184,.25)', borderRadius: 3, overflow: 'hidden', marginTop: 4 } },
        h('i', { style: { display: 'block', height: '100%', width: Math.round(Math.max(0, Math.min(1, cov)) * 100) + '%', background: col, borderRadius: 3 } })),
      h('div', { style: { fontSize: 10, color: col, fontWeight: 800, marginTop: 3 } }, m ? obs13Pct(cov) : '—'))
    }))
}

/** 顶部三枚量化指标（覆盖率 / 检索命中率 / p95）——缺失即 '—'，不臆造 0 值 */
function Obs13Stat(props: any) {
  return h('div', {
    style: {
      background: 'var(--surface-card,#fff)', borderRadius: 10, padding: '9px 11px',
      border: '1px solid rgba(148,163,184,.18)', minWidth: 78,
    },
  },
  h('div', { style: { fontSize: 17, fontWeight: 800, color: props.color || 'var(--text-primary,#0f172a)', lineHeight: 1.2 } },
    props.v == null ? '—' : props.v),
  h('div', { style: { fontSize: 10, color: 'var(--text-muted)', marginTop: 2 } }, props.l))
}

/**
 * 「方法论链路」卡：六模块覆盖热力条 + 检索命中率 + 端点 p50/p95。
 * @param props.hs13 { trace, coverage, catalog } —— 三者可各自为 null
 */
function ObsMethodologyCard(props: any) {
  const hs: any = (props && props.hs13) || {}
  const trace: any = hs.trace || null
  const covRaw: any = hs.coverage || null
  const cat: any = hs.catalog || null

  const mods: any[] = covRaw && Array.isArray(covRaw.modules) ? covRaw.modules : []
  const overall = covRaw && typeof covRaw.overall === 'number' ? covRaw.overall : null
  const s: any = (trace && trace.searches) || null
  const hitRate = s && typeof s.hitRate === 'number' ? s.hitRate : null
  const eps: any = (trace && trace.endpoints) || {}
  // 方法论域平均 p50/p95：只统计「真实被调用过」的端点（hits>0），否则 0 值会把均值拉平到失真
  const called = Object.keys(eps).map(k => eps[k]).filter(e => e && (e.hits || 0) > 0)
  const avg = (pick: string): number | null => called.length
    ? called.reduce((acc, e) => acc + obs13Num(e[pick]), 0) / called.length
    : null
  const p50 = avg('p50'), p95 = avg('p95')
  const docCount = cat && cat.meta && typeof cat.meta.docCount === 'number' ? cat.meta.docCount : null
  const avail = cat && cat.meta && typeof cat.meta.available === 'number' ? cat.meta.available : null
  const degraded = !!(cat && cat.meta && cat.meta.degraded)

  // 三块独立降级提示（各自只影响自己那行）
  const miss = (what: string) => h('div', { style: { fontSize: 11, color: 'var(--text-faint)', padding: '6px 0' } },
    what + '未就绪（/api/huasheng13/' + (what === '覆盖矩阵' ? 'coverage' : what === '链路追踪' ? 'trace' : 'catalog') + ' 未返回）—— 服务可用，仅该块降级')

  return h('div', { style: OBS_GLASS },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
      h('div', { style: { fontWeight: 800, fontSize: 13.5 } }, '方法论链路'),
      h('span', { style: { ...G_TAG, fontSize: 10 } }, '消费端 /api/huasheng13/*'),
      docCount != null
        ? h('span', { style: { ...G_TAG, fontSize: 10 } }, `语料 ${avail == null ? docCount : avail}/${docCount} 篇`)
        : null,
      degraded ? h('span', { style: { ...G_TAG, fontSize: 10, background: 'rgba(245,158,11,.16)', color: C_AMBER } }, '语料降级') : null),

    // ① 量化三指标
    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 11 } },
      h(Obs13Stat, { v: overall == null ? null : obs13Pct(overall), l: '六模块覆盖率', color: overall == null ? undefined : OBS13_HEAT(overall) }),
      h(Obs13Stat, { v: hitRate == null ? null : obs13Pct(hitRate), l: '检索命中率', color: hitRate == null ? undefined : OBS13_HEAT(hitRate) }),
      h(Obs13Stat, { v: p95 == null ? null : obs13Ms(p95) + 'ms', l: '端点 p95 均值' }),
      h(Obs13Stat, { v: p50 == null ? null : obs13Ms(p50) + 'ms', l: '端点 p50 均值' }),
      h(Obs13Stat, { v: s ? String(obs13Num(s.total)) : null, l: '检索次数' })),

    // ② 六模块覆盖率热力条
    mods.length
      ? Obs13HeatBar({ modules: mods })
      : miss('覆盖矩阵'),

    // ③ 口径说明 + 缺口清单（真实缺口如实展示，不粉饰）
    (covRaw && Array.isArray(covRaw.gaps) && covRaw.gaps.length)
      ? h('div', { style: { fontSize: 10.5, color: C_AMBER, marginTop: 8, lineHeight: 1.7 } },
          '缺口 ' + covRaw.gaps.length + ' 项：' +
          covRaw.gaps.slice(0, 3).map((g: any) => String(g.label || g.module) + '·' + String(g.detail || '')).join('；'))
      : null,
    !mods.length && !trace ? h('div', {}, miss('链路追踪')) : null,
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.7 } },
      '覆盖率 = presentDims / expectedDims（常识/申论不考公式，不把不考公式的模块判缺失）· ' +
      '命中率 = hit/total（空查询不进分母）· p50/p95 仅统计真实被调用过的端点。'))
}

/** ③ 吞吐×延迟四象限散点（无 hook；rows=NativeObsView 对账行，按 path 字典序确定性渲染） */
function ObsScatter(props: any) {
  const rows: any[] = Array.isArray(props && props.rows) ? props.rows : []
  const pts = rows
    .filter((r: any) => r && (r.count || 0) > 0 && typeof r.p95 === 'number')
    .map((r: any) => ({
      path: String(r.path), count: r.count || 0, p95: r.p95 || 0, errors: r.errors || 0,
      x: Math.log10(1 + (r.count || 0)),
      color: (r.undeclared || r.orphan) ? C_DANGER : (r.p95 || 0) > 200 ? C_WARN : C_SUCCESS,
    }))
    .sort((a: any, b: any) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  if (!pts.length) return null
  const W = 560, Hh = 168, padL = 40, padB = 22, padT = 10
  const xMax = Math.max.apply(null, [1].concat(pts.map((p: any) => p.x)))
  const yMax = Math.min(1200, Math.max.apply(null, [240].concat(pts.map((p: any) => Math.min(p.p95, 1200)))))
  const xOf = (v: any) => padL + (v / xMax) * (W - padL - 10)
  const yOf = (v: any) => padT + (1 - Math.min(v, yMax) / yMax) * (Hh - padT - padB)
  // 象限线：竖=活跃端点中位吞吐（对数域），横=200ms SLO（与告警契约同阈值）
  const counts = pts.map((p: any) => p.count).sort((a: any, b: any) => a - b)
  const med = counts.length % 2 ? counts[(counts.length - 1) / 2] : (counts[counts.length / 2 - 1] + counts[counts.length / 2]) / 2
  const medX = Math.log10(1 + med)
  const items: any[] = []
  items.push(h('line', { key: 'ax1', x1: padL, y1: padT - 4, x2: padL, y2: Hh - padB, stroke: 'rgba(148,163,184,.5)', strokeWidth: 1 }))
  items.push(h('line', { key: 'ax2', x1: padL, y1: Hh - padB, x2: W - 8, y2: Hh - padB, stroke: 'rgba(148,163,184,.5)', strokeWidth: 1 }))
  // y 轴刻度（0 / 200 / yMax）+ x 轴刻度（1/10/100/… 数量级）
  for (const yv of [0, 200, yMax]) {
    if (yv > yMax) continue
    items.push(h('text', { key: 'yt' + yv, x: padL - 4, y: yOf(yv) + 3, fontSize: 8.5, fontFamily: 'monospace', fill: 'var(--text-faint)', textAnchor: 'end' }, String(yv)))
  }
  // x 轴数量级刻度：count=10^dec → 精确位置 log10(1+10^dec)（dec=0 即 count=1）
  for (let dec = 0; dec <= 6; dec++) {
    const xv = Math.log10(1 + Math.pow(10, dec))
    if (xv > xMax) break
    items.push(h('text', { key: 'xt' + dec, x: xOf(xv), y: Hh - padB + 12, fontSize: 8.5, fontFamily: 'monospace', fill: 'var(--text-faint)', textAnchor: 'middle' }, '10' + (dec ? supDigits(String(dec)) : '')))
  }
  items.push(h('line', { key: 'slo', x1: padL, y1: yOf(200), x2: W - 8, y2: yOf(200), stroke: C_WARN, strokeWidth: 1, strokeDasharray: '4 3', opacity: .8 }))
  items.push(h('text', { key: 'slol', x: W - 12, y: yOf(200) - 3, fontSize: 8, fill: C_AMBER, textAnchor: 'end' }, 'SLO 200ms'))
  items.push(h('line', { key: 'med', x1: xOf(medX), y1: padT - 2, x2: xOf(medX), y2: Hh - padB, stroke: 'var(--text-faint)', strokeWidth: 1, strokeDasharray: '2 3', opacity: .7 }))
  items.push(h('text', { key: 'medl', x: xOf(medX) + 3, y: padT + 8, fontSize: 8, fill: 'var(--text-muted)' }, '中位吞吐'))
  pts.forEach((p: any, i: number) => {
    const r2 = 2.5 + Math.sqrt(Math.min(p.errors, 50)) * 1.1
    items.push(h('circle', {
      key: 'p' + i, cx: xOf(p.x), cy: yOf(p.p95), r: Math.min(10, r2),
      fill: p.color, opacity: .78, stroke: '#fff', strokeWidth: .8,
    }, h('title', null, p.path + ' · ' + p.count + ' 次 · p95 ' + p.p95 + 'ms · 错 ' + p.errors)))
  })
  items.push(h('text', { key: 'xl', x: W - 8, y: Hh - 4, fontSize: 8.5, fill: 'var(--text-faint)', textAnchor: 'end' }, '请求数（log₁₀）'))
  items.push(h('text', { key: 'yl', x: padL - 26, y: padT + 2, fontSize: 8.5, fill: 'var(--text-faint)' }, 'p95 ms'))
  return h('div', null,
    h('div', { style: { fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 } }, '吞吐 延迟四象限（治理优先级直读）'),
    h('svg', { width: '100%', viewBox: '0 0 ' + W + ' ' + Hh, style: { display: 'block', maxWidth: W }, role: 'img', 'aria-label': '吞吐延迟四象限散点图' }, items),
    h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', marginTop: 4 } },
      'x=log₁₀(1+请求数) · y=p95（1200ms 截断）· 泡径∝√错误数 · 右上（高吞吐∧慢）= 治理优先 · 红=漂移/孤儿'))
}

/** 上标数字（x 轴数量级 10¹ 10² 用；确定性小工具） */
function supDigits(s: string): string {
  const M: any = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' }
  return String(s).split('').map((c: string) => M[c] || c).join('')
}

/* ═══════════════════════════════════════════════════════════════════════
   NativeObsView — 白盒管理/可观测面板（v1.8.0 重做 + W2c 流动可视化升级）
   区块：量化卡(W2c) · 能力流(W2c) · 告警 · 学习质量 · 运行态 · 生命周期 stepper
        + 事件泳道(W2c) · 能力对账×性能表(三态灯 W2c) · 慢端点 TOP · 命名空间
        + 延迟分位阶梯/吞吐象限/完成度环(cycle-15)
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * cycle-24 P0-1 取数下沉：白盒面板自治 fetch（原由父层拉 data/insight/hs13 三包下发）。
 * 窄 props = { api, onReload }。十个数据源并行拉齐（方法论三源独立分组：目录树首调可能
 * 触发索引构建，分开 await 让各卡片独立到达——cycle-18 教训保留，语义零变化）。
 * hook 链恒定：原 7 个 useState + 新增 data/err/loading 3 个 useState，全部顶部声明。
 */
/** 视图标准 props（cycle-48 Props 类型化补齐——api 宿主注入 + onReload 刷新令牌） */
/**
 * ── BL-BIZ-09：补 `onGo`（业务审计实测的死参数）──
 *
 * 父层 `client.tsx` 一直在注入 `onGo`，而这里既没声明也没用——
 * 结果是「数据域矩阵」卡只能写一句「到『题库管理』安装后重建即可」的**纯文本**，
 * 用户读到指路却点不了，得自己记住去哪、再手动切视图。
 * 补上后把这句话变成两个真按钮。
 */
interface ObsViewProps { api: (p: string, opts?: any) => Promise<any>, onReload: () => void, onGo?: (view: string, params?: any) => void }

export function NativeObsView({ api, onReload, onGo }: ObsViewProps) {
  /* ── hooks：全部在顶部声明，跨渲染数量恒定（R9） ── */
  // 债务清理：13 源手写 cancelled effect 迁 useApiMany —— 原三段 Promise.all（6 主源 /
  // 3 hs13 / 2 domains+cache）合并为一次并行取数；两主源 telemetry/capabilities 必达，
  // 其余 11 源弱依赖 fallbackNull（任一失败仅该卡片降级，绝不拖垮面板，与旧 .catch(()=>null) 等价）。
  // BL-UI-24：解构 reload（useApiMany 自 BL-UI-18 起就暴露它，此处此前未接 → 错误态无重试）
  const { data: rawData, loading, err: fetchErr, reload: reloadObs } = useApiMany(api, [
    { key: 'tel', path: '/telemetry' },
    { key: 'caps', path: '/capabilities' },
    { key: 'eh', path: '/essay/history', fallbackNull: true },
    { key: 'xh', path: '/paper/exam/history', fallbackNull: true },
    { key: 'life', path: '/lifecycle', fallbackNull: true },
    { key: 'wss', path: '/workspaces', fallbackNull: true },
    { key: 'trace', path: '/huasheng13/trace', fallbackNull: true },
    { key: 'coverage', path: '/huasheng13/coverage', fallbackNull: true },
    { key: 'catalog', path: '/huasheng13/catalog', fallbackNull: true },
    { key: 'domains', path: '/data-domains', fallbackNull: true },
    { key: 'cache', path: '/cache', fallbackNull: true },
    /**
     * cycle-75 BL-MOD-01：模块分类覆盖率与迁移台账（白盒诊断面）。
     * 为什么白盒必须看到它：`module` 回填是**尽力而为**的后台迁移，
     * 装题库目录缺失时会被跳过（`staleSubjectName > 0`）。
     * 没有这条数据，用户只会感觉「按模块抽不到真题卷」而找不到原因。
     */
    { key: 'mig', path: '/pool/migration', fallbackNull: true },
  ], [api])
  // 轮询对 domains 的覆写（BL-UI-06）：保持「仅覆盖 data.domains 单字段」语义，
  // 用独立 state 存轮询结果；渲染时优先取之（hook 数据仍是首取基线）。
  const [domainOverride, setDomainOverride] = React.useState(null)
  const data: any = rawData ? {
    tel: rawData.tel || {}, caps: rawData.caps || {},
    life: rawData.life || (rawData.caps && rawData.caps.lifecycle) || null,
    workspaces: (rawData.wss && rawData.wss.workspaces) || [],
    domains: domainOverride || rawData.domains || null,
    cache: rawData.cache || null,
  } : null
  const ins: any = { essay: rawData && rawData.eh, exam: rawData && rawData.xh }
  const hs: any = { trace: rawData && rawData.trace, coverage: rawData && rawData.coverage, catalog: rawData && rawData.catalog }
  const [sortKey, setSortKey] = React.useState('p95')     // p95 | count | p50 | errRate | path
  const [sortAsc, setSortAsc] = React.useState(false)
  const [filter, setFilter] = React.useState('')
  const [onlyProblems, setOnlyProblems] = React.useState(false)
  const [triFilter, setTriFilter] = React.useState('all') // W2c 三态筛选：all | abnormal | unconsumed
  const [busy, setBusy] = React.useState(false)
  const [lastAt, setLastAt] = React.useState(null)

  /* ── 自治取数：主面板十源并行 + 方法论三源独立分组（卡片级降级） ── */
  // 债务清理：把 /data-domains 单独抽成具名 fetcher，供主取数与后台轮询共用（同一口径，零第二份解析）。
  const fetchDomains = React.useCallback(async () => {
    try { return await api('/data-domains') } catch { return null }
  }, [api])
  /**
   * 债务清理（BL-UI-06）：后台摄入自动轮询——兑现 dataGate.hintOf 的「本页会自动刷新」承诺。
   * 后端 /api/data-domains 已如实透出 ingesting[]（http.ts:785，paper 域 ingestMode=background/+149s），
   * 此前前端只在挂载/手动刷新时取一次 提示语与实现不符（用户可见虚假承诺）。
   * 纪律：① deps 用内容签名（ingesting id 排序拼接）而非数组引用——路径/顺序变化必重取，
   *        内容不变不重启（C54-01 pathsKey 同款，避免 stale/无限重取）；
   *       ② ingesting 清空即停表（无后台任务时空转轮询=耗电，repos-view 同理念）；
   *       ③ 15 分钟上限 + cancelled/cleanup（热重载跨代竞态 R7 + 泄漏防线，pool-view:781 同款）；
   *       ④ 仅覆盖 data.domains 单字段（其余十源不动，卡片级降级语义不变）。
   */
  const ingestingSig = React.useMemo(() => {
    const list = (data && (data as any).domains && Array.isArray((data as any).domains.ingesting))
      ? (data as any).domains.ingesting.map((d: any) => String(d && d.id || '')).filter(Boolean).sort().join(',')
      : ''
    return list
  }, [data])
  React.useEffect(() => {
    if (!ingestingSig) return
    let cancelled = false
    const started = Date.now()
    let timer: any = null
    const stop = () => { if (timer) { clearInterval(timer); timer = null } }
    timer = setInterval(async () => {
      if (cancelled) { stop(); return }
      if (Date.now() - started > 15 * 60 * 1000) { stop(); return }
      const dd = await fetchDomains()
      if (cancelled) { stop(); return }
      if (dd) setDomainOverride(dd)
    }, 2000)
    return () => { cancelled = true; stop() }
  }, [ingestingSig, fetchDomains])

  const eps: any = (data && data.tel && data.tel.endpoints) || {}
  const tel: any = (data && data.tel) || {}
  const caps: any = (data && data.caps) || {}
  const life: any = (data && data.life) || null
  const wsList: any[] = data && Array.isArray(data.workspaces) ? data.workspaces : (data && Array.isArray(data.wsList) ? data.wsList : [])
  const consumed = new Set(Object.keys(eps))
  const declared: any[] = Array.isArray(caps.endpoints) ? caps.endpoints : []
  const recon: any = caps.reconciliation || {}
  const orphanEndpoints = new Set(Array.isArray(recon.orphanEndpoints) ? recon.orphanEndpoints : [])
  const unconsumedEndpoints = new Set(Array.isArray(recon.unconsumedEndpoints) ? recon.unconsumedEndpoints : [])
  const missingProducers = Array.isArray(recon.missingProducers) ? recon.missingProducers : []

  /* ── 行数据：声明端点 ∪ 运行态端点（并集，暴露「未声明」影子端点） ── */
  const rows: any[] = React.useMemo(() => {
    const out: any[] = []
    for (const d of declared) {
      const p = String(d.path || '')
      const r: any = eps[p] || {}
      out.push({
        path: p, label: String(d.label || ''), consumers: Array.isArray(d.consumers) ? d.consumers : [],
        count: r.count || 0, errors: r.errors || 0,
        errRate: typeof r.errRate === 'number' ? r.errRate : 0,
        p50: r.p50 || 0, p95: r.p95 || 0, series: r.series || [],
        active: consumed.has(p), orphan: orphanEndpoints.has(p), undeclared: false,
      })
    }
    // 运行态出现但 manifest 未登记的端点 = 绕过单一事实源的调用（白盒断裂证据）
    for (const p of Object.keys(eps)) {
      if (declared.some(d => String(d.path) === p)) continue
      const r: any = eps[p] || {}
      out.push({
        path: p, label: '未在 manifest 声明', consumers: [],
        count: r.count || 0, errors: r.errors || 0, errRate: r.errRate || 0,
        p50: r.p50 || 0, p95: r.p95 || 0, series: r.series || [],
        active: true, orphan: false, undeclared: true,
      })
    }
    return out
  }, [declared, eps, orphanEndpoints, consumed])

  /* ── 过滤（文本 + 仅问题 + W2c 三态）+ 排序（表格视图） ── */
  const viewRows: any[] = React.useMemo(() => {
    let list = rows
    const q = String(filter || '').trim().toLowerCase()
    if (q) list = list.filter(r => (r.path + ' ' + r.label).toLowerCase().includes(q))
    // 「问题」= 真实被调用过且慢/有错误，或绕过 manifest 的未声明端点。
    // 从未被调用的端点 p95=0 属于「未触达」，不是性能问题（否则 40+ 端点全算问题）。
    if (onlyProblems) list = list.filter(r => r.undeclared || (r.count > 0 && (r.p95 > 200 || r.errRate > 0.01)))
    // W2c 三态筛选：异常（漂移/孤儿/慢/错误）· 未消费（声明∧¬消费 的琥珀灯行）
    if (triFilter === 'abnormal') list = list.filter(r => r.undeclared || r.orphan || (r.count > 0 && (r.p95 > 200 || r.errRate > 0.01)))
    else if (triFilter === 'unconsumed') list = list.filter(r => !r.undeclared && !r.active)
    const dir = sortAsc ? 1 : -1
    const copy = [...list]
    copy.sort((a, b) => {
      if (sortKey === 'path') return (sortAsc ? 1 : 1) * (a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
      return dir * (((a[sortKey] || 0) - (b[sortKey] || 0)) || 0)
    })
    return copy
  }, [rows, filter, onlyProblems, triFilter, sortKey, sortAsc])

  const hist: any = tel.histogram || {}
  const alertsRows: any[] = Array.isArray(tel.alerts) ? tel.alerts : []
  const topSlow: any[] = Array.isArray(tel.topSlow) ? tel.topSlow : []
  const stages: any[] = Array.isArray(life && life.stages) ? life.stages : []
  const lifeEvents: any[] = Array.isArray(life && life.events) ? life.events.slice(0, 12) : []

  // cycle-24：ins 在取数完成前为 null，派生计算一律防御式读取（早退守卫在 hooks 之后才生效）
  const insSafe: any = ins || {}
  const essayAvg = (insSafe.essay && insSafe.essay.avgRatio) || 0
  const examAvg = (insSafe.exam && insSafe.exam.avgRate) || 0
  const essayN = (insSafe.essay && insSafe.essay.total) || 0
  const examN = (insSafe.exam && insSafe.exam.total) || 0

  const coverage = typeof tel.coverage === 'number' ? tel.coverage : (declared.length ? Object.keys(eps).length / declared.length : 0)
  const problemCount = rows.filter(r => r.undeclared || (r.count > 0 && (r.p95 > 200 || r.errRate > 0.01))).length
  const maxP95 = Math.max.apply(null, [1].concat(rows.map(r => r.p95 || 0)))

  const th: any = { textAlign: 'left', padding: '7px 8px', fontSize: 11, color: 'var(--text-muted)', fontWeight: 700, whiteSpace: 'nowrap', borderBottom: '1px solid rgba(148,163,184,.3)' }
  const thSort: any = { ...th, cursor: 'pointer', userSelect: 'none' }
  const td: any = { padding: '6px 8px', fontSize: 11.5, borderBottom: '1px solid rgba(148,163,184,.12)', verticalAlign: 'middle' }
  const doSort = (key: any) => {
    if (sortKey === key) setSortAsc((a: any) => !a)
    else { setSortKey(key); setSortAsc(false) }
  }
  const sortHead = (key: any, label: any) => h('th', {
    style: Object.assign({}, thSort, { color: sortKey === key ? '#4f46e5' : 'var(--text-muted)' }),
    onClick: () => doSort(key),
    title: '点击按「' + label + '」排序',
  }, label + (sortKey === key ? (sortAsc ? ' ' : ' ') : ''))

  /* ── W2c 三态灯：单行三枚判定点（注册 / 生产 / 消费），title 携带判定依据 ── */
  const lamp = (color: any, title: any, key: any) => h('span', { key, title, style: { color, fontSize: 10, lineHeight: 1 } }, '')
  const lamps = (r: any) => h('span', { style: { display: 'inline-flex', gap: 5, alignItems: 'center' } },
    lamp(r.undeclared ? C_DANGER : C_SUCCESS, r.undeclared ? '注册：漂移——遥测出现但 manifest 未声明（绕过单一事实源）' : '注册：manifest 已声明', 'lp'),
    lamp(r.count > 0 ? C_SUCCESS : 'var(--text-faint)', r.count > 0 ? '生产：遥测请求数 ' + r.count + ' > 0' : '生产：零请求（从未被调用）', 'pp'),
    lamp(r.active ? C_SUCCESS : (r.undeclared ? C_SUCCESS : C_WARN), r.active ? '消费：telemetry.endpoints 已触达' : (r.undeclared ? '消费：已触达（但未声明）' : '消费：注册未消费——遥测无样本'), 'cp'))

  /* ── 管理动作：刷新 / 导出诊断 / 复制摘要 ── */
  const doRefresh = () => {
    if (busy) return
    setBusy(true)
    try { if (typeof onReload === 'function') onReload() } catch {}
    setTimeout(() => { setBusy(false); setLastAt(new Date()) }, 500)
  }
  const doExport = () => {
    try {
      const payload = {
        exportedAt: new Date().toISOString(),
        plugin: { id: (caps.plugin && caps.plugin.id) || 'kaogong', version: (caps.plugin && caps.plugin.version) || '?' },
        telemetry: {
          uptimeSec: tel.uptimeSec || 0, totalRequests: tel.totalRequests || 0,
          qpsWindow: tel.qpsWindow || 0, coverage, histogram: hist, alerts: alertsRows,
        },
        endpoints: rows.map(r => ({
          path: r.path, label: r.label, count: r.count, errors: r.errors,
          errRate: r.errRate, p50: r.p50, p95: r.p95, active: r.active, orphan: r.orphan, undeclared: r.undeclared,
        })),
        reconciliation: recon,
        lifecycle: life,
        workspaces: wsList,
        insight: ins,
      }
      const text = JSON.stringify(payload, null, 2)
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof document !== 'undefined') {
        const blob = new Blob([text], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = 'dsh-kaogong-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        setTimeout(() => { try { URL.revokeObjectURL(url) } catch {} }, 800)
      }
    } catch {}
  }
  const doCopy = () => {
    try {
      const summary = rows
        .map(r => [r.path, r.count, 'p50=' + r.p50 + 'ms', 'p95=' + r.p95 + 'ms', 'err=' + (r.errRate * 100).toFixed(1) + '%', r.undeclared ? '未声明' : r.orphan ? '孤儿' : r.active ? '活跃' : '未触达'].join('\t'))
        .join('\n')
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(summary)
    } catch {}
  }
  const mgBtn = (label: any, fn: any, title: any) => h('button', {
    key: label, onClick: fn, title: title || label,
    style: { border: '1px solid rgba(148,163,184,.4)', background: 'rgba(255,255,255,.7)', color: 'var(--text-secondary)', borderRadius: 9, padding: '5px 11px', fontSize: 11.5, cursor: 'pointer', fontFamily: 'inherit' },
  }, label)

  /* ── R9 早退守卫：必须放在全部 hooks（含两个 useMemo）之后 —— 渲染期 hook 数量跨渲染恒定 ── */
  /* cycle-44：三态走 ui-kit 基建组件（样式口径单一事实源；早退位置不变，hook 数不变） */
  if (loading) return h(KgLoad, { flex: true })
  // 错误态必须给「重试」入口（KgErr 支持 onRetry；此前用 h() 形态调用、且未解构 reload → 漏接）
  if (fetchErr || !data) return h(KgErr, { msg: fetchErr || '无数据', label: '白盒面板加载失败', onRetry: reloadObs })

  return h('div', {},
    /* ── 行 hover 高亮样式（React 内联样式写不了 :hover，注入一次作用域样式） ── */
    h('style', { key: 'obs-tb-style' }, '.kgobs-tb tbody tr:hover td{background:rgba(99,102,241,.055)}.kgobs-node{cursor:pointer}.kgobs-node:hover rect{stroke-width:2}'),

    /* ── H 管理动作条 ── */
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12, padding: '8px 12px', borderRadius: 12, background: 'rgba(148,163,184,.08)', border: '1px solid rgba(148,163,184,.2)' } },
      h('span', { style: { fontWeight: 800, fontSize: 12.5, color: 'var(--text-primary)' } }, '白盒管理面板'),
      h('span', { style: { fontSize: 10.5, color: 'var(--text-faint)' } }, '覆盖 ' + (coverage * 100).toFixed(0) + '% · ' + (lastAt ? '刷新于 ' + lastAt.toLocaleTimeString() : '实时')),
      h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
        mgBtn(busy ? '刷新中…' : '刷新', doRefresh, '重新拉取遥测/能力/生命周期'),
        mgBtn('⤓ 导出诊断', doExport, '下载完整诊断 JSON（仅本机数据，无凭据）'),
        mgBtn('⧉ 复制摘要', doCopy, '复制端点性能表为 TSV，便于贴给模型分析'))),

    /* ── W2c 量化卡片区（面板顶部四指标卡，渐变数字） ── */
    h(ObsQuantCards, { tel, caps }),

    /* ── cycle-15：延迟分位阶梯 × 吞吐四象限（可观测性量化升级；任一无数据自动隐藏该半区） ── */
    h(ObsGlassCard, { title: '延迟分布 吞吐象限', accent: '#0ea5e9' },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 16 } },
        h(ObsQuantLadder, { hist }),
        h(ObsScatter, { rows }))),

    /* ── F 告警区（有告警才出现，避免视觉噪音）── */
    alertsRows.length
      ? h(ObsGlassCard, { title: '运行告警 · ' + alertsRows.length + ' 条', accent: C_DANGER },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            alertsRows.slice(0, 8).map((a, i) => {
              const c = alertColor(a.level)
              return h('div', { key: 'al' + i, style: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '7px 10px', borderRadius: 9, background: c.bg, border: '1px solid ' + c.border } },
                h('span', null, c.icon),
                h('span', { style: { fontSize: 11.5, color: c.fg, lineHeight: 1.6 } }, String(a.msg || '')))
            })))
      : null,

    /* ── W2c 能力流三列图（注册→生产→消费 流动可视化） ── */
    h(ObsGlassCard, {
      title: '能力流 · 注册生产消费',
      accent: C_BRAND,
      extra: h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center' } },
        h('span', { style: G_TAG }, '注册 ' + declared.length),
        h('span', { style: G_TAG }, '生产 ' + nodesFilteredCount(eps)),
        h('span', { style: G_TAG }, '消费 ' + Object.keys(eps).length),
        unconsumedEndpoints.size ? h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(245,158,11,.12)', color: C_AMBER }) }, '未消费 ' + unconsumedEndpoints.size) : null,
        missingProducers.length ? h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(239,68,68,.12)', color: '#dc2626' }) }, '漂移 ' + missingProducers.length) : null),
    }, h(ObsFlowChart, { declared, eps })),

    /* ── A 学习质量 ── */
    h(ObsGlassCard, { title: '我的学习质量', accent: C_SUCCESS },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 10 } },
        h(Stat, { v: essayN ? essayAvg + '%' : '—', l: '申论均分率 · ' + essayN + ' 次', color: essayAvg >= 60 ? C_SUCCESS : C_WARN }),
        h(Stat, { v: examN ? examAvg + '%' : '—', l: '模考均分率 · ' + examN + ' 场', color: examAvg >= 60 ? C_SUCCESS : C_WARN }),
        h(Stat, { v: (insSafe.essay && insSafe.essay.recent && insSafe.essay.recent.length) || 0, l: '近期申论记录' }),
        h(Stat, { v: (insSafe.exam && insSafe.exam.recent && insSafe.exam.recent.length) || 0, l: '近期模考记录' }))),

    /* ── B 运行态 ── */
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(104px,1fr))', gap: 8, marginBottom: 14 } },
      h(Stat, { v: (tel.uptimeSec || 0) + 's', l: '运行时长' }),
      h(Stat, { v: tel.totalRequests || 0, l: '总请求' }),
      h(Stat, { v: tel.qpsWindow || 0, l: 'QPS(60s)' }),
      h(Stat, { v: (coverage * 100).toFixed(0) + '%', l: '端点覆盖', color: coverage > .7 ? C_SUCCESS : C_WARN }),
      h(Stat, { v: (tel.activeEndpoints || Object.keys(eps).length) + '/' + (tel.declaredEndpoints || declared.length), l: '活跃/声明' }),
      h(Stat, { v: problemCount, l: '问题端点', color: problemCount ? C_DANGER : C_SUCCESS }),
      h(Stat, { v: (hist.p95 || 0) + 'ms', l: '全局 p95', color: (hist.p95 || 0) > 200 ? C_WARN : C_SUCCESS }),
      h(Stat, { v: (hist.max || 0) + 'ms', l: '最慢样本' })),

    /* ── C 生命周期状态机 + W2c 事件泳道 + cycle-15 完成度环 + cycle-19 启动耗时量化 ── */
    h(ObsGlassCard, {
      title: '生命周期状态机',
      accent: '#0ea5e9',
      extra: h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center' } },
        typeof life.bootMs === 'number'
          ? h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(14,165,233,.12)', color: '#0369a1', fontFamily: 'monospace' }) }, '启动 ' + obsCumMs(life.bootMs))
          : null,
        h(ObsLifeRing, { life })),
    },
      stages.length
        ? h('div', null,
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 0, flexWrap: 'wrap', marginBottom: 12 } },
              stages.map((s, i) => {
                const c = stageColor(s.state)
                const cum = obsCumMs(s.cumMs)   // cycle-19 R-OBS-1：阶段到达耗时徽章（缺字段即空串降级）
                return h('div', { key: String(s.stage), style: { display: 'flex', alignItems: 'center' } },
                  h('div', {
                    title: String(s.desc || '') + (s.at ? ' · ' + new Date(s.at).toLocaleTimeString() : '') + (cum ? ' · 启动后 ' + cum : ''),
                    style: { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 11px', borderRadius: 20, background: c.bg, color: c.fg, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' },
                  },
                    h('i', { style: { width: 7, height: 7, borderRadius: '50%', background: c.dot, display: 'inline-block' } }),
                    String(s.stage),
                    s.state === 'done' ? ' ' : s.state === 'current' ? ' ' : '',
                    cum ? h('span', { style: { fontWeight: 500, fontSize: 9.5, opacity: .75, fontFamily: 'monospace' } }, cum) : null),
                  i < stages.length - 1 ? h('span', { key: 'ar' + i, style: { color: 'var(--text-secondary)', margin: '0 3px', fontSize: 11 } }, '') : null)
              })),
            h(ObsLaneHeat, { life }),
            lifeEvents.length
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 190, overflowY: 'auto', marginTop: 8 } },
                  lifeEvents.map((e, i) => h('div', { key: 'ev' + i, style: { display: 'flex', gap: 8, fontSize: 10.5, color: 'var(--text-muted)', padding: '2px 0', borderBottom: '1px dashed rgba(148,163,184,.15)' } },
                    h('span', { style: { fontFamily: 'monospace', color: 'var(--text-faint)', flex: '0 0 62px' } }, String(e.ts || '').slice(11, 19)),
                    h('span', { style: { fontWeight: 700, color: 'var(--text-secondary)' } }, String(e.event || '')),
                    e.port ? h('span', null, ':' + e.port) : null,
                    e.pid ? h('span', null, 'pid ' + e.pid) : null)))
              : null)
        : h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '生命周期端点未就绪（/api/lifecycle 未返回 stages）—— 服务可用，仅该卡片降级')),

    /* ── C2 cycle-18 方法论链路（六模块覆盖热力条 + 检索命中率 + p50/p95） ── */
    h(ObsMethodologyCard, { hs13: hs }),

    /* ── D 能力对账 + E 端点性能表（共用一张表，一屏看全；W2c 三态灯列） ── */
    h(ObsGlassCard, { title: '能力对账 端点性能（注册 生产 消费）', accent: C_BRAND },
      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, fontSize: 10.5 } },
        h('span', { style: G_TAG }, '声明 ' + declared.length),
        h('span', { style: G_TAG }, '活跃 ' + consumed.size),
        h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(239,68,68,.12)', color: '#dc2626' }) }, '孤儿 ' + orphanEndpoints.size),
        h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(245,158,11,.12)', color: C_AMBER }) }, '未触达 ' + unconsumedEndpoints.size),
        h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(239,68,68,.12)', color: '#dc2626' }) }, '漂移 ' + missingProducers.length),
        h('span', { style: Object.assign({}, G_TAG, { background: 'rgba(16,185,129,.12)', color: '#059669' }) }, '无问题 ' + Math.max(0, declared.length - orphanEndpoints.size))),
      rows.length
        ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 9, alignItems: 'center' } },
            h('input', {
              value: filter, placeholder: '过滤端点路径 / 名称…',
              onChange: (e: any) => setFilter(e && e.target ? e.target.value : ''),
              'aria-label': '过滤端点',
              style: { flex: '1 1 180px', minWidth: 130, padding: '5px 10px', borderRadius: 8, border: '1px solid rgba(148,163,184,.35)', fontSize: 11.5, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'inherit' },
            }),
            h('button', { onClick: () => setOnlyProblems((v: any) => !v), style: Object.assign({}, G_BTN, onlyProblems ? G_BTN_ON : {}) }, onlyProblems ? '仅问题端点' : '仅问题端点'),
            /* W2c 三态筛选 chips（与三态灯列联动） */
            ['all', 'abnormal', 'unconsumed'].map(k => h('button', {
              key: 'tf' + k, onClick: () => setTriFilter(k),
              style: Object.assign({}, G_BTN, triFilter === k ? G_BTN_ON : {}),
              title: k === 'all' ? '显示全部端点' : k === 'abnormal' ? '漂移/孤儿/慢/错误 端点' : '注册未消费（琥珀灯）端点',
            }, (triFilter === k ? '· ' : '') + (k === 'all' ? '全部' : k === 'abnormal' ? '异常' : '未消费'))),
            h('span', { style: { fontSize: 10.5, color: 'var(--text-faint)' } }, viewRows.length + ' / ' + rows.length + ' 行'))
        : null,
      rows.length
        ? h('div', { style: { overflowX: 'auto' } },
            h('table', { className: 'kgobs-tb', style: { width: '100%', borderCollapse: 'collapse', minWidth: 700 } },
              h('thead', null, h('tr', null,
                sortHead('path', '端点'),
                h('th', { key: 'lamp', style: th, title: '三态灯：绿=通过 · 琥珀=注册未消费 · 红=漂移/未声明 · 灰=零请求未生产（悬停看点看判定依据）' }, '注册·生产·消费'),
                sortHead('count', '次数'),
                sortHead('p50', 'p50'),
                sortHead('p95', 'p95'),
                sortHead('errRate', '错误率'),
                h('th', { key: 'spark', style: th }, '延迟趋势'),
                h('th', { key: 'st', style: th }, '状态'))),
              h('tbody', null, viewRows.slice(0, 60).map(r => {
                const bad = r.p95 > 200 || r.errRate > 0.01
                const statusBg = r.undeclared ? 'rgba(245,158,11,.15)' : r.orphan ? 'rgba(239,68,68,.15)' : r.active ? 'rgba(16,185,129,.15)' : 'rgba(148,163,184,.15)'
                const statusFg = r.undeclared ? C_AMBER : r.orphan ? '#dc2626' : r.active ? '#059669' : 'var(--text-muted)'
                const statusText = r.undeclared ? '未声明' : r.orphan ? '孤儿' : r.active ? '活跃' : '未触达'
                return h('tr', { key: r.path, style: { background: bad ? 'rgba(245,158,11,.045)' : 'transparent' } },
                  h('td', { style: Object.assign({}, td, { fontFamily: 'monospace', fontSize: 10.5 }) },
                    h('div', null, r.path),
                    (r.label && r.label !== '未在 manifest 声明')
                      ? h('div', { style: { fontSize: 9.5, color: 'var(--text-faint)', marginTop: 1, fontFamily: 'inherit' } }, r.label + ' · ' + r.consumers.length + ' 消费者')
                      : null),
                  h('td', { style: td }, lamps(r)),
                  h('td', { style: td }, r.count),
                  h('td', { style: Object.assign({}, td, { color: r.p50 > 100 ? C_AMBER : 'inherit' }) }, r.p50 ? r.p50 + 'ms' : '—'),
                  h('td', { style: Object.assign({}, td, { fontWeight: bad ? 800 : 400, color: bad ? '#dc2626' : 'inherit' }) }, r.p95 ? r.p95 + 'ms' : '—'),
                  h('td', { style: Object.assign({}, td, { color: r.errRate > 0.01 ? '#dc2626' : 'var(--text-faint)' }) }, r.errRate ? (r.errRate * 100).toFixed(1) + '%' : '0%'),
                  h('td', { style: td }, h(Sparkline, { series: r.series, color: bad ? C_DANGER : C_BRAND })),
                  h('td', { style: td }, h('span', { style: { background: statusBg, color: statusFg, padding: '2px 8px', borderRadius: 20, fontSize: 9.5, fontWeight: 700, whiteSpace: 'nowrap' } }, statusText)))
              }))))
        : h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '能力矩阵未就绪（/api/capabilities 未返回 endpoints）—— 服务可用，仅该卡片降级')),

    /* ── E 慢端点 TOP（性能优先级直读，纯展示块已外提） ── */
    h(ObsSlowEndpoints, { topSlow, maxP95 }),

    /**
     * ── 业务错误分类（BL-ERR-02 消费端）──
     *
     * 服务端自 cycle-76 起就在算 errorCodes 聚合（含 retryable 高频告警），
     * 但客户端零消费 → 面板看不到「用户最常撞到哪类错」。
     * 为什么它不能由端点表代劳：业务错误刻意返回 200，端点 errRate 对它们恒 0，
     * 一个「抽题必撞池未就绪」的坏会话在端点表里看起来完全健康。
     */
    h(ObsErrorCodesCard, { errorCodes: tel.errorCodes || null }),

    /* ── G 命名空间清单 ── */
    h(ObsGlassCard, { title: '工作区命名空间 · ' + wsList.length + ' 个', accent: '#8b5cf6' },
      wsList.length
        ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 170, overflowY: 'auto' } },
            wsList.slice(0, 40).map((w, i) => h('span', {
              key: String(w.ns || w.label || i),
              title: '答题 ' + (w.answered || 0) + ' · 正确率 ' + (w.rate || 0) + '%',
              style: Object.assign({}, G_TAG, { fontFamily: 'monospace', fontSize: 10 }),
            }, String(w.ns || w.label || '?') + ' · D' + (w.day || 1) + ' · ' + (w.answered || 0) + '题')))
        : h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '命名空间端点未就绪（/api/workspaces）—— 服务可用，仅该卡片降级')),

    /* ── H 数据域就绪矩阵（cycle-61 v9：统一数据层的可见面；BL-UI-04 O-A 外提纯展示） ── */
    h(ObsDataDomainsCard, { domains: (data && data.domains) || null, onGo }),
    /* ── I 模块分类覆盖率（cycle-75 BL-MOD-01：按模块抽不到真题卷时能查到原因） ──
     *
     * 这张卡回答一个用户实际会遇到的问题：「为什么点『判断推理』抽不到真题卷的题？」
     * 答案是库里还有 N 题 module 停在科目名（`行测`），因为回填需要题库目录在场。
     * 三档展示：
     *   · 未就绪（端点缺失/池未就绪）→ 整卡不渲染（不制造噪声）
     *   · staleSubjectName > 0 → 琥珀提示 + 去题库管理（**可执行**，不是干瞪眼）
     *   · staleSubjectName === 0 → 绿：覆盖率 + 六模块分布
     */
    (() => {
      const mig = data && data.mig
      if (!mig || !mig.moduleCoverage) return null
      const mc = mig.moduleCoverage
      const stale = Number(mc.staleSubjectName || 0)
      const ratio = Math.round(Number(mc.ratio || 0) * 1000) / 10
      return h(ObsGlassCard, { key: 'obs-modcoverage', title: '模块分类覆盖率（按模块抽题的可用面）' },
        h('div', { 'data-kg-modcoverage': stale > 0 ? 'stale' : 'ok', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 } },
          h('span', { style: Object.assign({}, G_TAG, { fontSize: 10, background: stale > 0 ? 'rgba(245,158,11,.14)' : 'rgba(16,185,129,.14)', color: stale > 0 ? '#b45309' : '#059669' }) },
            '六模块覆盖 ' + ratio + '%（' + (mc.inSixModules || 0) + ' / ' + (mc.total || 0) + ' 题）'),
          stale > 0
            ? h('span', { style: Object.assign({}, G_TAG, { fontSize: 10, background: 'rgba(245,158,11,.14)', color: '#b45309' }) },
                '仍有 ' + stale + ' 题停留在科目名「行测」')
            : null,
          stale > 0 && onGo
            ? h('button', {
                key: 'modcov-go',
                'data-kg-modcoverage-go': '1',
                onClick: () => onGo('repos', {}),
                style: Object.assign({}, G_BTN, { fontSize: 10.5 }),
                title: '模块细分需要读取真题卷结构：装好题库后重启即自动回填',
              }, '去题库管理')
            : null),
        h('div', { style: { fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 5 } },
          stale > 0
            ? '原因：模块细分按真题卷「题型与作答说明」的题号区间回填，需要题库目录在场；未装题库时迁移会如实跳过（不假装成功）。'
            : '全部题目已归入考纲六模块或显式未分类；「未分类」是诚实缺省（非六模块考纲的卷型，如知觉速度与准确性）。'),
        Array.isArray(mc.byModule) && mc.byModule.length
          ? h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
              mc.byModule.slice(0, 12).map((r: any) => h('span', {
                key: 'mod' + r.module,
                title: (r.module || '') + ' · ' + r.count + ' 题',
                style: Object.assign({}, G_TAG, { fontFamily: 'monospace', fontSize: 10 }),
              }, String(r.module || '?') + ' · ' + r.count)))
          : null)
    })(),
    /**
     * BL-BIZ-09：本体也要有 onGo 出口——「数据域未就绪」时用户最该做的是去装题库，
     * 而顶部管理条此前只有「刷新 / 导出诊断 / 复制摘要」三个开发向动作。
     */
    (data && data.domains && Array.isArray(data.domains.pending) && data.domains.pending.length && onGo)
      ? h('div', { key: 'obs-go-bar', style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 } },
          h('button', {
            key: 'go-repos', 'data-kg-obs-bar-go': 'repos', onClick: () => onGo('repos'),
            style: { border: 0, borderRadius: 8, padding: '5px 14px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' },
          }, '数据域未齐，去题库管理'))
      : null,

    /* ── I 缓存白盒（cycle-61 v9：命中率/快照/失效图；BL-UI-04 O-A 外提纯展示） ── */
    h(ObsCacheCard, { cache: (data && data.cache) || null }),

    /* ── 白盒口径说明 ── */
    h('div', { style: { fontSize: 10.5, color: 'var(--text-faint)', lineHeight: 1.8, marginTop: 4 } },
      '口径：p50/p95 = 每端点最近 100 次请求的环形样本百分位；覆盖 = 运行态被触达端点数 / 声明端点数；',
      '孤儿 = 声明了但能力图上无人消费（矩阵断裂点）；「未声明」= 运行态出现但 manifest 未登记（绕过单一事实源的证据）；',
      '三态 = 声明集 遥测集 的集合运算（绿=声明∧消费 · 琥珀=声明∧¬消费 · 红=消费∧¬声明），与 reconciliation 口径一致；',
      '量化卡：SLO=p95<200ms 占比 · 错误预算=1−Σerr/Σreq · 健康度=对账四率加权派生（cap 无现成 health 字段时不读 /api/graph，保持单端点数据源）。'))
}

/** 生产列计数徽章辅助：遥测请求数 >0 的端点数（W2c「生产」判定口径） */
function nodesFilteredCount(eps: any): number {
  let n = 0
  for (const p of Object.keys(eps || {})) { const e: any = (eps || {})[p]; if (e && (e.count || 0) > 0) n++ }
  return n
}
