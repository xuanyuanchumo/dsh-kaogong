/**
 * views/pool-status.tsx — 统一题库的库状态卡（从 pool-view 外提）
 *
 * 承接：PoolStatusCard（字节/计数/概念口径 + 重建入口）与 PoolMetric（单指标格）。
 * 与主视图的分界是**职责**：状态卡只回答「库现在什么样、要不要重建」，
 * 不参与检索/抽题/详情任何交互状态。
 *
 * 纪律：零 hook 纯展示；所有字段视为可选，缺失即降级（绝不 role="alert"）；
 * 数字口径一律服务端给（面板不二次裁剪、不自报数字——cycle-20 教训㊼）。
 */
import { React, Stat, Card, KV_TAG, KV_BTN } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'
import { poolSize, poolTime } from './pool-shared.js'


/** 指标条（value/total；total 缺失时只显 value） */
export function PoolMetric({ label, value, total, ok, desc }: any) {
  const pct = (Number(total) > 0) ? Math.round((Number(value) / Number(total)) * 100) : null
  const color = ok === false ? '#dc2626' : '#059669'
  return (
    <div style={{ minWidth: 132 }}>
      <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)' }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 700, color: ok === false ? '#dc2626' : 'var(--text-primary)' }}>
        {String(value ?? '—')}{Number(total) > 0 ? <span style={{ fontSize: 10, color: 'var(--text-faint,#94a3b8)', fontWeight: 400 }}> / {String(total)}</span> : null}
      </div>
      {pct !== null ? (
        <div style={{ height: 3, background: 'rgba(148,163,184,.25)', borderRadius: 2, marginTop: 3, overflow: 'hidden' }}>
          <div style={{ width: Math.min(100, pct) + '%', height: '100%', background: color }} />
        </div>
      ) : null}
      {desc ? <div style={{ fontSize: 9, color: 'var(--text-faint,#94a3b8)', marginTop: 2 }}>{desc}</div> : null}
    </div>
  )
}

/** 库状态卡（观测性核心：状态 + 健康指标 + 源注册表） */

export function PoolStatusCard({ st, onRebuild, busy, onGo }: any) {
  if (!st) return null
  const health = st.health || null
  const stats = st.stats || null
  const registry = st.registry || []
  return (
    <Card title="统一库状态">
      {!st.ready ? (
        <div style={{ fontSize: 11, color: C_AMBER, lineHeight: 1.7 }}>
          {st.hint || '统一池未就绪'}
          <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button style={KV_BTN} disabled={busy} onClick={onRebuild}>{busy ? '⏳ 重建中…' : '立即重建'}</button>
            {/* cycle-49：数据链打通——库空的根因常是「仓库未安装」，一键去题库管理而非让用户猜 */}
            {onGo ? <button style={KV_BTN} onClick={() => onGo('repos')}>去题库管理安装数据 ›</button> : null}
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 8 }}>
            <Stat l="题目" v={stats ? stats.questions : '—'} />
            <Stat l="关系边" v={stats ? stats.relations : '—'} />
            <Stat l="出处" v={stats ? stats.questionSources : '—'} />
            <Stat l="知识点覆盖" v={stats ? stats.withKadian : '—'} />
            <Stat l="库体积" v={poolSize(st.bytes) || '—'} />
          </div>
          <div style={{ fontSize: 10, color: 'var(--text-faint,#94a3b8)', marginBottom: 8 }}>
            构建于 {poolTime(st.builtAt) || '—'} · schema v{st.schemaVersion ?? '—'} · 快照 {health && health.snapshotMs != null ? health.snapshotMs + 'ms' : '—'}
            <button style={{ ...KV_BTN, marginLeft: 8 }} disabled={busy} onClick={onRebuild}>{busy ? '⏳ 重建中…' : '重建'}</button>
          </div>
          {/* 源注册表（可扩展性的可见面：新增源自动出现，本视图零改动） */}
          {registry.length ? (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 4 }}>已注册源（新增源自动出现在此，无需改前端）</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {registry.map((r: any) => (
                  <span key={r.id} style={{ ...KV_TAG, background: r.available ? 'rgba(16,185,129,.12)' : 'rgba(148,163,184,.14)', color: r.available ? '#059669' : 'var(--text-muted)' }}>
                    {/**
                     * cycle-75 BL-UI-23：此处原为 `{r.available ? '✅' : '⏸'}`，emoji 清理后
                     * 变成 `{r.available ? '' : ''}` —— 源可用性标记彻底消失，
                     * 用户无法分辨「这个源已就绪」还是「源没装所以聚合里没有它」。
                     * 改为 SVG 状态点（可用=实心圆，不可用=空心圆）+ 文字说明，
                     * 状态不再只靠颜色表达（色盲可辨）。
                     */}
                    <span aria-hidden="true" style={{
                      display: 'inline-block', width: 7, height: 7, borderRadius: '50%', marginRight: 5, verticalAlign: 'middle',
                      background: r.available ? 'currentColor' : 'transparent',
                      border: r.available ? 'none' : '1.5px solid currentColor',
                    }} />
                    {r.label || r.id}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {/* 数据质量指标（每条附判据来源——可解释） */}
          {health && health.quality && health.quality.length ? (
            <div>
              <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 5 }}>数据质量（判据来自服务端 SQL，口径唯一）</div>
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                {health.quality.map((q: any) => (
                  <PoolMetric key={q.key} label={q.label} value={q.value} total={q.total} ok={q.ok} desc={q.desc} />
                ))}
              </div>
            </div>
          ) : null}
          {/* 关系类型分布（词表在服务端；未登记类型显式标出——可扩展性守卫的可见面） */}
          {health && health.relTypes && health.relTypes.length ? (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 4 }}>关系类型分布</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {health.relTypes.map((r: any) => (
                  <span key={r.type} style={{ ...KV_TAG, background: (r.color || 'var(--text-faint)') + '18', color: r.color || 'var(--text-muted)' }}
                    title={r.desc + (r.known ? '' : '（未在词表登记——新增关系类型请先在服务端 REL_TYPE_META 登记）')}>
                    {r.label || r.type} {r.count}{r.known ? '' : ' '}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </Card>
  )
}

/** 搜索结果行（跨源聚合：一条 canonical_id 一行，出处列全） */