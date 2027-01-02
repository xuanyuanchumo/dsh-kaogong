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
 *
 * ── 按职责拆分（BL-SPLIT-01 收口）──
 *   本文件只保留**编排**：自治取数（useApiMany 13 源）→ 派生行/排序/筛选 → 卡片装配 → 早退守卫。
 *   展示块按职责分居四文件，依赖方向单向（view → charts/hs13/analysis → parts/shared）：
 *     · obs-shared.ts   零 React 的常量与格式化纯函数（三方共用）
 *     · obs-parts.tsx   通用卡壳与数据域/缓存/错误码卡（先于本轮已存在）
 *     · obs-charts.ts   运行态形状图表（量化卡/能力流/泳道/阶梯/完成度环）
 *     · obs-analysis.ts 治理优先级解读（吞吐延迟四象限 + 上标数字）
 *     · obs-hs13.ts     花生十三方法论链路卡（口径与遥测异源，故独立）
 *   拆分纪律：不改文案、不改样式、不改取数；子组件一律 h(Comp, props) 真挂载（R9）。
 */
import { h, React, Stat, stageColor, alertColor, G_BTN, G_TAG, KgLoad, KgErr } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { ObsGlassCard, ObsSlowEndpoints, ObsDataDomainsCard, ObsCacheCard, ObsErrorCodesCard } from './obs-parts.js'
// 展示块按职责外提（本轮拆分）：图表 / 治理解读 / 方法论链路；辅助函数在 obs-shared
import { ObsQuantCards, ObsFlowChart, ObsLaneHeat, ObsQuantLadder, ObsLifeRing } from './obs-charts.js'
import { ObsScatter } from './obs-analysis.js'
import { ObsMethodologyCard } from './obs-hs13.js'
import { obsCumMs } from './obs-shared.js'
import { ObsEndpointTable } from './obs-table.js'
// 债务清理：13 源主取数迁统一 hook（cancelled 防御 + pathsKey 依赖由 hook 统一承担）
import { useApiMany } from '../hooks/index.js'

interface ObsViewProps { api: (p: string, opts?: any) => Promise<any>, onGo?: (view: string, params?: any) => void }

export function NativeObsView({ api, onGo }: ObsViewProps) {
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
  const hs: any = { trace: rawData && rawData.trace, coverage: rawData && rawData.coverage, catalog: rawData && rawData.catalog, onGo }
  const [sortKey, setSortKey] = React.useState('p95')     // p95 | count | p50 | errRate | path
  const [sortAsc, setSortAsc] = React.useState(false)
  const [filter, setFilter] = React.useState('')
  const [onlyProblems, setOnlyProblems] = React.useState(false)
  const [triFilter, setTriFilter] = React.useState('all') // W2c 三态筛选：all | abnormal | unconsumed
  const [busy, setBusy] = React.useState(false)
  const [lastAt, setLastAt] = React.useState(null)
  // 手动刷新只重取本实例，不借父路由换 key；锁与完成计时归本挂载观察者，卸载统一清理。
  const refreshOwner: any = React.useRef({ active: true, busy: false, timer: null })
  React.useEffect(() => {
    const owner = refreshOwner.current
    owner.active = true
    return () => {
      owner.active = false
      owner.busy = false
      if (owner.timer != null) { try { clearTimeout(owner.timer) } catch { /* 已到期 */ } }
      owner.timer = null
    }
  }, [])

  /* ── 自治取数：主面板十源并行 + 方法论三源独立分组（卡片级降级） ── */
  // 债务清理：把 /data-domains 单独抽成具名 fetcher，供主取数与后台轮询共用（同一口径，零第二份解析）。
  const fetchDomains = React.useCallback(async (signal?: AbortSignal) => {
    try { return await api('/data-domains', signal ? { signal } : undefined) } catch { return null }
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
    const budgetMs = 15 * 60 * 1000
    let timer: any = null
    let deadline: any = null
    let controller: AbortController | null = null
    let inFlight = false
    const stop = () => {
      if (timer) { clearInterval(timer); timer = null }
      if (deadline) { clearTimeout(deadline); deadline = null }
      const running = controller
      controller = null
      try { running?.abort() } catch { /* 中断失败：代次仍拒旧，定时已清 */ }
    }
    deadline = setTimeout(() => { stop() }, Math.max(0, started + budgetMs - Date.now()))
    timer = setInterval(async () => {
      if (cancelled) { stop(); return }
      if (Date.now() - started >= budgetMs) { stop(); return }
      // 前一轮尚未落地时不再增发；慢盘/挂起只能保留一路观察，避免耗尽连接或旧包倒灌。
      if (inFlight) return
      inFlight = true
      const own = new AbortController()
      controller = own
      try {
        const dd = await fetchDomains(own.signal)
        // abort/卸载失效后，即使底层忽略 signal 迟到返回，也不能覆盖当前面板或复活旧代。
        if (cancelled || controller !== own || own.signal.aborted) return
        if (dd) setDomainOverride(dd)
      } finally {
        if (controller === own) controller = null
        if (!cancelled) inFlight = false
      }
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

  /* ── 端点性能表的样式/排序/三态灯已随整卡外提到 obs-table.tsx（零 hook 纯展示） ── */

  /* ── 管理动作：刷新 / 导出诊断 / 复制摘要 ── */
  const doRefresh = () => {
    const owner = refreshOwner.current
    if (!owner.active || owner.busy) return
    owner.busy = true
    setBusy(true)
    try {
      // 复用手动重试已验证的重取令牌：同一观察者重新拉取，不清当前筛选和排序。
      reloadObs()
    } catch {
      owner.busy = false
      setBusy(false)
      return
    }
    owner.timer = setTimeout(() => {
      owner.timer = null
      if (!owner.active) return
      owner.busy = false
      setBusy(false)
      setLastAt(new Date())
    }, 500)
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
    h(ObsMethodologyCard, { hs13: hs, onGo }),

    /* ── D 能力对账 + E 端点性能表（共用一张表，一屏看全；W2c 三态灯列） ── */
    h(ObsEndpointTable, {
      rows, viewRows, declared, consumed, orphanEndpoints, unconsumedEndpoints, missingProducers,
      filter, setFilter, onlyProblems, setOnlyProblems, triFilter, setTriFilter,
      sortKey, sortAsc, setSortAsc, setSortKey,
    }),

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
