/**
 * views/obs-analysis.ts — 白盒面板的「量化解读」区块（从 obs-view 外提）
 *
 * 承接：吞吐延迟四象限散点（ObsScatter）+ 上标数字工具（supDigits）。
 * 与 obs-charts 的分界是**职责**而不是体量：charts 画「运行态形状」（延迟/生命周期/流动），
 * analysis 画「治理优先级解读」（把端点性能表投射成可决策的象限图）。
 * 两者都由 charts 侧的卡片挂载——依赖方向 analysis → charts 单向，无环。
 */
import { h } from '../ui-kit.js'
import { C_AMBER, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'


/** ③ 吞吐×延迟四象限散点（无 hook；rows=NativeObsView 对账行，按 path 字典序确定性渲染） */
export function ObsScatter(props: any) {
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