/**
 * views/obs-table.tsx — 能力对账 / 端点性能表（从 obs-view 外提）
 *
 * 承接：D 能力对账 + E 端点性能**共用的一张表**（一屏看全）：声明/活跃/孤儿/未触达/漂移徽章行、
 * 过滤框、仅问题开关、W2c 三态筛选 chips、排序表头、三态灯列（注册·生产·消费）、
 * 延迟趋势缩略图、状态徽章、空态降级文案。表格样式（th/td/thSort）与灯辅助（lamp/lamps）
 * 一并留作本文件私有——它们只服务这张表。
 *
 * 为什么整卡外提而不是只提表格：这张表与它的**筛选/排序/三态灯**是一套完整交互
 * （筛掉的行不该只剩半张表），筛选条留在编排层会让「筛选态」与「渲染态」跨文件分裂。
 *
 * 纪律：零 hook（排序/筛选状态与 setter 全部由编排层经 props 注入）；
 * 单向依赖 table → parts，被外提文件不反向 import obs-view；绝不 role="alert"；字段缺失即降级。
 */
import { h, Sparkline, G_BTN, G_BTN_ON, G_TAG } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { ObsGlassCard } from './obs-parts.js'

/** 能力对账 × 端点性能卡（三态灯 + 排序 + 过滤；数据与状态全部由编排层下发） */
export function ObsEndpointTable(props: any) {
  const {
    rows, viewRows, declared, consumed, orphanEndpoints, unconsumedEndpoints, missingProducers,
    filter, setFilter, onlyProblems, setOnlyProblems, triFilter, setTriFilter,
    sortKey, sortAsc, setSortAsc, setSortKey,
  } = props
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

  return     h(ObsGlassCard, { title: '能力对账 端点性能（注册 生产 消费）', accent: C_BRAND },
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
              h('tbody', null, viewRows.slice(0, 60).map((r: any) => {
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
        : h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '能力矩阵未就绪（/api/capabilities 未返回 endpoints）—— 服务可用，仅该卡片降级'))
}
