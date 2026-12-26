/**
 * views/study-memory.tsx — 专项刷题记忆的展示层（从 study-view 外提）
 *
 * 承接：记忆恢复横幅 KgMemBanner + 三条纯函数辅助（kgMemAgo 相对时间 / kgSrsDay 本地日期 /
 * kgSrsDue 到期判定）。三者被练习页与图形推理页共用，故独立成模块而不是留在任一视图里。
 *
 * 纪律：
 *  · KgMemBanner **零 hook**（纯展示，data 为空即返回 null，卡片级降级，绝不 role="alert"）；
 *  · 客户端**不重算**间隔天数——kgSrsIntervalDays 来自 shared/kernel（单一事实源），
 *    这里只做「时间戳 → 本地日期串」的展示转换（时区纪律：展示用本地日历天，判定用绝对时长）；
 *  · 顶层名 kgMemAgo/kgSrsDay/kgSrsDue 保持原前缀（combo 单作用域，教训⑨）。
 */
import { React } from '../ui-kit.js'
import { kgSrsIsDue } from '../../shared/kernel.js'


/** 相对时间文案（确定性：同输入同输出；无效/未来时间戳回退为空 → 横幅自动隐藏该段） */
export function kgMemAgo(ts: any): string {
  const t = Number(ts)
  if (!isFinite(t) || t <= 0) return ''
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000))
  if (s < 60) return '刚刚'
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前'
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'
  return Math.floor(s / 86400) + ' 天前'
}

/** 记忆恢复横幅（无 hook 纯组件）：渐变玻璃条 + 「上次练到 …」+ 相对时间 + 继续跳回/从头开始。
 *  data 为空或调用方判定不展示时返回 null（卡片级降级，绝不 role="alert"）。 */
/**
 * cycle-72 BL-API-10：复习到期的两个**渲染辅助**（纯函数，无 hook）。
 *
 * 纪律：客户端**不重算**间隔天数（那会变成第二份事实源，改服务端必漏一处）——
 * `kgSrsIntervalDays` 直接 import 共享内核；这里只做「时间戳 → 本地日期串」的展示转换。
 * 展示用本地时区（用户看到的日期应是自己的日历天），判定用共享内核的绝对时长口径，
 * 两者职责分离（研究 33 §4.4「时区纪律」）。
 */
export function kgSrsDay(ts: any): string {
  const t = Number(ts)
  if (!isFinite(t) || t <= 0) return ''
  const d = new Date(t)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return mm + '-' + dd
}
/** 是否已到期（与服务端 kgSrsIsDue 同口径，仅用于配色/文案） */
export function kgSrsDue(ts: any): boolean { return kgSrsIsDue(ts) }

interface KgMemBannerProps { data: any; text?: any; onResume?: any; onDismiss?: any }
export function KgMemBanner(props: KgMemBannerProps) {
  const d = props && props.data
  if (!d) return null
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
      marginBottom: 12, padding: '9px 13px', borderRadius: 12,
      background: 'linear-gradient(135deg,rgba(99,102,241,.10),rgba(139,92,246,.08))',
      border: '1px solid rgba(99,102,241,.28)',
    }}>
      <span style={{ fontSize: 12.5, fontWeight: 700, color: '#4f46e5' }}>{'' + String(props.text || '上次练到这里')}</span>
      {d.at ? <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{kgMemAgo(d.at)}</span> : null}
      <button
        style={{ marginLeft: 'auto', border: 0, cursor: 'pointer', fontFamily: 'inherit', padding: '6px 14px', borderRadius: 9, fontSize: 12, fontWeight: 700, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' }}
        onClick={props.onResume}
      >{'继续上次'}</button>
      <button
        style={{ border: '1px solid rgba(148,163,184,.4)', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', padding: '6px 12px', borderRadius: 9, fontSize: 12, color: 'var(--text-muted)' }}
        onClick={props.onDismiss}
      >{'从头开始'}</button>
    </div>
  )
}

    /* ── 子视图：真组件（R9：一律经 h(Comp, props) 挂载）── */

    /**
     * cycle-24 P0-1 取数下沉：仪表盘视图自治 fetch（原由父层 Promise.all 拉取整包下发）。
     * 窄 props = { api }；五个数据源并行拉齐，任一失败就地降级（extra 卡隐藏，不拖垮首屏）。
     * hook 链恒定：useState×3 + useEffect×1。
     */