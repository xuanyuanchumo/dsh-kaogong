/** views/obs-parts.tsx — 白盒面板纯展示块（从 obs-view 外提，零 hook、单向依赖） */
import { h, Bar } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_WARN, C_SUCCESS } from '../components/primitives/ui-tokens.js'

/**
 * 卡片降级态用的中性强调色。
 *
 * 为什么不直接用 `C_MUTED`：它是**文字色**令牌（对比度按正文校准），
 * 直接当装饰竖条用会让「降级卡」与「正常卡」在视觉上难以区分；
 * 这里取同一色系但更浅的一档，语义是「卡片在，内容缺」。
 */
const C_MUTED_SUB = 'rgba(148,163,184,.75)'

export const OBS_GLASS: any = {
  position: 'relative',
  background: 'color-mix(in srgb, var(--surface-card,#fff) 76%, transparent)',
  backdropFilter: 'blur(10px) saturate(1.35)',
  WebkitBackdropFilter: 'blur(10px) saturate(1.35)',
  borderRadius: 16,
  padding: 18,
  marginBottom: 14,
  border: '1px solid rgba(148,163,184,.22)',
  boxShadow: '0 2px 12px rgba(15,23,42,.07)',
  overflow: 'hidden',
}

export function ObsGlassCard(props: any) {
  const accent = props.accent || C_BRAND
  return h('div', { style: Object.assign({}, OBS_GLASS) },
    h('i', { style: { position: 'absolute', left: 0, top: 14, bottom: 14, width: 3, borderRadius: 3, background: 'linear-gradient(180deg,' + accent + ' 10%,transparent 95%)' } }),
    props.title
      ? h('div', { style: { fontWeight: 800, fontSize: 13.5, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          props.title, props.extra || null)
      : null,
    props.children)
}

/** 慢端点 TOP 卡片（p95 降序，纯展示；从 NativeObsView 外提，行为零变化） */
export function ObsSlowEndpoints({ topSlow, maxP95 }: any) {
  if (!Array.isArray(topSlow) || topSlow.length === 0) return null
  return h(ObsGlassCard, { title: '慢端点 TOP（p95 降序）', accent: C_WARN },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
      topSlow.slice(0, 6).map((r: any) => h('div', {
        key: String(r.path),
        style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 },
      },
        h('span', { style: { flex: '0 0 auto', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 10.5 } }, String(r.path)),
        h('div', { style: { flex: 1 } }, h(Bar, {
          pct: Math.min(100, Math.round(((r.p95 || 0) / maxP95) * 100)),
          color: (r.p95 || 0) > 200 ? 'linear-gradient(135deg,#ef4444,#f87171)' : undefined,
        })),
        h('span', { style: { flex: '0 0 66px', textAlign: 'right', color: 'var(--text-muted)', fontSize: 10.5 } },
          (r.p95 || 0) + 'ms · ' + (r.count || 0) + '次')))))
}

/**
 * 数据域就绪矩阵卡（BL-UI-04 长函数拆分 O-A：从 NativeObsView 外提，零 hook 纯展示）。
 * 参数穿线即逐字等价——状态词表/降级文案/质量提示全部原样保留（render O-16/O-17 锚定文本）。
 */
/**
 * 数据域就绪矩阵。
 *
 * ── BL-BIZ-09：`onGo` 让「纯文本指路」变成真按钮 ──
 * 收敛前待装/待建那行只能写「到『题库管理』安装后在『统一题库』重建即可」——
 * 用户读到指路却点不了，得自己记住去哪、再手动切视图。
 * （业务审计：这是「告诉你怎么办，但没给你手」的典型形态。）
 */
export function ObsDataDomainsCard({ domains: dd, onGo }: any) {
  if (!dd || !Array.isArray(dd.domains) || !dd.domains.length) {
    return h(ObsGlassCard, { title: '数据域就绪矩阵', accent: '#0ea5e9' },
      h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '数据域端点未就绪（/api/data-domains）—— 服务可用，仅该卡片降级'))
  }
  const readyN = dd.domains.filter((d: any) => d.ready).length
  return h(ObsGlassCard, { title: '数据域就绪矩阵 · ' + readyN + '/' + dd.domains.length + ' 就绪（单一 .kaogong.db）', accent: '#0ea5e9' },
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8, marginBottom: 10 } },
      dd.domains.map((d: any) => h('div', {
        key: String(d.id),
        style: {
          background: 'rgba(148,163,184,.08)', borderRadius: 10, padding: '8px 10px',
          border: '1px solid ' + (d.ready ? 'rgba(16,185,129,.35)' : (d.ingesting ? 'rgba(245,158,11,.4)' : 'rgba(148,163,184,.2)')),
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          h('span', { style: { fontWeight: 700, fontSize: 12 } }, String(d.label || d.id)),
          h('span', {
            style: {
              marginLeft: 'auto', fontSize: 9.5, fontWeight: 700, padding: '1px 6px', borderRadius: 10,
              background: d.ready ? 'rgba(16,185,129,.15)' : (d.ingesting ? 'rgba(245,158,11,.18)' : 'rgba(148,163,184,.18)'),
              color: d.ready ? '#047857' : (d.ingesting ? C_AMBER : 'var(--text-muted)'),
            },
          }, d.ready ? '就绪' : (d.ingesting ? '入库中' : '未入库'))),
        h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 4, lineHeight: 1.6 } }, String(d.desc || '')),
        (d.details || []).length
          ? h('div', { style: { fontSize: 9.5, color: 'var(--text-muted)', marginTop: 3, fontFamily: 'monospace' } },
              d.details.map((x: any) => `${x.table}=${x.rows}`).join(' · '))
          : null))
    ),
    dd.pending && dd.pending.length
      ? h('div', { style: { fontSize: 10.5, color: C_AMBER, lineHeight: 1.7 } },
          '待装/待建：' + dd.pending.map((p: any) => `${p.label}（${(p.sources || []).join('/')}）`).join('；') +
          ' —— 到「题库管理」安装后在「统一题库」重建即可',
          onGo ? h('span', { style: { marginLeft: 8, display: 'inline-flex', gap: 6 } },
            h('button', {
              key: 'go-repos', 'data-kg-obs-go': 'repos',
              onClick: () => onGo('repos'),
              style: { border: '1px solid rgba(148,163,184,.4)', background: 'transparent', color: 'inherit', borderRadius: 6, padding: '1px 8px', fontSize: 10.5, cursor: 'pointer', fontFamily: 'inherit' },
            }, '去题库管理'),
            h('button', {
              key: 'go-pool', 'data-kg-obs-go': 'pool',
              onClick: () => onGo('pool'),
              style: { border: '1px solid rgba(148,163,184,.4)', background: 'transparent', color: 'inherit', borderRadius: 6, padding: '1px 8px', fontSize: 10.5, cursor: 'pointer', fontFamily: 'inherit' },
            }, '去统一题库')) : null)
      : null,
    dd.quality && dd.quality.hint
      ? h('div', { style: { fontSize: 10.5, color: 'var(--text-muted)', marginTop: 6 } }, String(dd.quality.hint))
      : null)
}

/** 统一缓存白盒卡（BL-UI-04 O-A，零 hook 纯展示；命中率/快照/失效图/订阅者） */
export function ObsCacheCard({ cache: ck }: any) {
  if (!ck || !Array.isArray(ck.domains)) {
    return h(ObsGlassCard, { title: '统一缓存', accent: C_BRAND },
      h('div', { style: { fontSize: 12, color: 'var(--text-faint)' } }, '缓存端点未就绪（/api/cache）—— 服务可用，仅该卡片降级'))
  }
  const active = ck.domains.filter((d: any) => (d.hits + d.misses) > 0)
  return h(ObsGlassCard, { title: '统一缓存 · ' + active.length + ' 域活跃 / ' + ck.slots + ' 槽', accent: C_BRAND },
    active.length
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
          active.slice(0, 10).map((d: any) => h('div', { key: String(d.domain), style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 } },
            h('span', { style: { flex: '0 0 92px', fontFamily: 'monospace', fontSize: 10.5 } }, String(d.domain)),
            h('div', { style: { flex: 1 } }, h(Bar, { pct: d.hitRate == null ? 0 : d.hitRate })),
            h('span', { style: { flex: '0 0 128px', textAlign: 'right', color: 'var(--text-muted)', fontSize: 10 } },
              (d.hitRate == null ? '—' : d.hitRate + '%') + ' · ' + d.hits + '/' + (d.hits + d.misses) +
              (d.snapshot ? ' · 快照' : '') + ' · ' + d.entries + ' 槽'))))
      : h('div', { style: { fontSize: 11.5, color: 'var(--text-faint)' } }, '尚无缓存访问（未访问过的域不臆造命中率——hits/misses 均为 0）'),
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.7 } },
      '失效图：' + Object.keys(ck.invalidationGraph || {}).map(k => k + '' + (ck.invalidationGraph[k] || []).join('/')).join('；')),
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 2, lineHeight: 1.7 } },
      '本地快照订阅者：' + ((ck.subscribers || []).join(' · ') || '无')))
}

/**
 * 错误码聚合卡（BL-ERR-02 的消费端）。
 *
 * ── 为什么必须有这张卡 ──
 *   服务端从 cycle-76 起就把「业务错误按码聚合」算出来了
 *   （`/api/telemetry.errorCodes = {total, top[], all{}}`），并且 snapshot 里
 *   已经实现「可重试码出现 >20 次 → warn 告警」。但**客户端零消费**——
 *   面板上只有端点维度的 errRate，看不到「用户到底最常撞到哪类错」。
 *
 *   这是本仓库第七次「生产端加了字段、消费端没接线」（前六例见 BL-UI-16 /
 *   BL-API-18 的台账）。它比前几例更隐蔽：数据一直在算、告警一直在跑，
 *   只是没人看——**能力空转**（BL-PERF-05 的 stats 缓存空转同族）。
 *
 * ── 为什么这张卡值得单独存在（而不是塞进端点表）──
 *   业务错误**刻意返回 200**（不破坏既有前端契约），所以端点表的
 *   `errRate` 对它们恒为 0：一个用户「点一次抽题撞一次池未就绪」的会话，
 *   在端点表里看起来**完全健康**。错误码是唯一能看到这类问题的维度。
 *
 * ── 降级纪律（与其它卡片一致）──
 *   字段缺失即卡片级降级，绝不 `role="alert"`；`total===0` 时如实说明
 *   「尚无业务错误」而不是渲染一张空表（空表会被读成「面板坏了」）。
 */
export function ObsErrorCodesCard({ errorCodes: ec }: any) {
  const total = ec && typeof ec.total === 'number' ? ec.total : null
  const top: any[] = ec && Array.isArray(ec.top) ? ec.top : []
  // 三态：未就绪（字段缺失）/ 无数据（total=0）/ 有数据
  if (total === null) {
    return h(ObsGlassCard, { title: '业务错误分类', accent: C_MUTED_SUB },
      h('div', { 'data-kg-errcodes': 'missing', style: { fontSize: 12, color: 'var(--text-faint)' } },
        '遥测端点未透出错误码聚合（/api/telemetry.errorCodes）—— 服务可用，仅该卡片降级'))
  }
  if (!top.length) {
    return h(ObsGlassCard, { title: '业务错误分类 · 无', accent: C_SUCCESS },
      h('div', { 'data-kg-errcodes': 'empty', style: { fontSize: 11.5, color: 'var(--text-faint)', lineHeight: 1.7 } },
        '本进程尚未发生带错误码的失败（`total=0`）。'),
      h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 4, lineHeight: 1.7 } },
        '注：业务错误刻意返回 HTTP 200，端点表的错误率看不到它们——这里为空即真的没有，不是没测。'))
  }
  /**
   * 取最大值做条宽基准。`total` 与 `top` 的关系：`top` 是 all 的前 12 名，
   * 所以「前 N 名合计 / total」能诚实地告诉用户这张表覆盖了多少（教训㊼：
   * 截断必须两边同源，不能让用户以为看到的就是全部）。
   */
  const shownSum = top.reduce((s: number, e: any) => s + (Number(e.count) || 0), 0)
  const maxCount = Math.max(1, ...top.map((e: any) => Number(e.count) || 0))
  return h(ObsGlassCard, {
    title: '业务错误分类 · 共 ' + total + ' 次',
    accent: top.some((e: any) => e.retryable && Number(e.count) > 20) ? C_WARN : C_BRAND,
  },
    h('div', { 'data-kg-errcodes': 'data', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
      top.map((e: any) => {
        const n = Number(e.count) || 0
        const retryable = !!e.retryable
        const hot = retryable && n > 20
        return h('div', { key: String(e.code), 'data-kg-errcode': String(e.code), style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 } },
          h('span', {
            style: {
              flex: '0 0 auto', fontFamily: 'monospace', fontSize: 10.5, fontWeight: 700,
              color: hot ? C_AMBER : 'var(--text-muted)',
            },
            title: '层：' + String(e.layer || 'internal') + ' · ' + (retryable ? '可重试' : '不可重试'),
          }, String(e.code)),
          h('div', { style: { flex: 1 } }, h(Bar, {
            pct: Math.round((n / maxCount) * 100),
            color: hot ? 'linear-gradient(135deg,#f59e0b,#fbbf24)' : undefined,
          })),
          /**
           * ⚠️ 收敛前这里写的是 `(retryable ? ' · 可重试' : '')`——不可重试的码
           * **行内什么都不显示**，用户必须把鼠标悬停到码名上（title）才能看到区别。
           * 但「可重试 / 不可重试」恰恰是本卡最重要的可操作信息：
           *   · 可重试 → 稍后再点一次就好（数据在入库 / 服务刚启）
           *   · 不可重试 → 再点多少次都一样，得改做法（少请求几题、换个模块）
           * 只标一半 = 让用户对另一半**无从判断**（而这半边正是「重试无用」的那半边，
           * 代价更高：用户会反复点）。两支都必须显式标注。
           */
          h('span', {
            style: {
              flex: '0 0 108px', textAlign: 'right', fontSize: 10,
              color: retryable ? 'var(--text-muted)' : C_AMBER,
              fontWeight: retryable ? 400 : 700,
            },
          }, n + ' 次 · ' + (retryable ? '可重试' : '不可重试')))
      })),
    // 截断透明（教训㊼）：只有真被截了才说，且数字全来自服务端
    /**
     * 截断透明（教训㊼）：判据必须是「**服务端真的截了**」，而不是「客户端还能数出几个」。
     *
     * ⚠️ 收敛前判据是 `top.length < Object.keys(ec.all).length`——它假定 `all` 是
     * 全量码表。但 `telemetrySnapshot` 里 `all` 就是 `telemetry.errorCodes` 原对象
     * （全量），`top` 是 `all` 的前 12 名，所以这个比较**在语义上是对的**；
     * 问题在于它没覆盖「服务端只给了 top、没给 all」的降级形状——
     * 那种情况下 `Object.keys({}).length === 0` → 条件恒假 → 用户看到 3 行
     * 却以为那就是全部（静默截断，教训㊼ 的原形态）。
     *
     * 现在判据改成「`all` 有值且 top 确实短于 all」，并对「有 top 但没 all」的
     * 形状**明确告知无法核对完整性**（诚实：不知道就是不知道，不假装完整）。
     */
    (() => {
      const allKeys = Object.keys((ec && ec.all) || {})
      if (!allKeys.length) {
        // 服务端只给了 top（无全量表）→ 无法核对是否截断，如实说明
        return h('div', { 'data-kg-errcodes-trunc': 'unknown', style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 7 } },
          '已展示 ' + top.length + ' 个码（' + shownSum + ' 次）；服务端未透出全量码表，无法核对是否还有其它码。')
      }
      if (top.length >= allKeys.length) return null
      return h('div', { 'data-kg-errcodes-trunc': '1', style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 7 } },
        '仅显示前 ' + top.length + ' 个码（前 ' + top.length + ' 名合计 ' + shownSum + ' 次，共 ' + total + ' 次；全量 ' + allKeys.length + ' 个码）')
    })(),
    h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 7, lineHeight: 1.7 } },
      '口径：业务错误刻意返回 HTTP 200，故端点表错误率看不到它们；本卡按错误码独立聚合。',
      '「可重试」= 同一请求稍后重试可能成功（数据在入库/服务刚启）；不可重试=请求本身有问题，重试只是浪费。'))
}
