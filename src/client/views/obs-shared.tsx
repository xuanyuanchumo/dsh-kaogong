/**
 * views/obs-shared.ts — 白盒面板的共享常量与格式化辅助（从 obs-view 外提）
 *
 * 定位：**零 React、零 hook** 的纯数据/纯函数层——三态灯色板、生命周期阶段顺序、
 * 事件到阶段的映射、毫秒/日期/路径的展示转换、SVG 文本截断。
 *
 * 为什么单独成文件而不是留在 obs-view：
 *  · 它们被「编排层（obs-view）」与「图表层（obs-charts）」与「hs13 卡层（obs-hs13）」三方共用，
 *    留在任一组件文件里都会让另外两个反向依赖组件模块（层级倒置）；
 *  · 本文件不含 JSX，可被单测直接调用（纯函数：同输入同输出）。
 *
 * 命名纪律（AGENTS 2.4 单作用域）：全部 obs/OBS 前缀，combo 合并后不与其他模块撞名。
 */
import { C_AMBER, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'

/** 渐变大数字（background-clip:text；Chromium 内渲染为渐变字，不支持时退化看下条） */
export const obsGradNum = (from: any, to: any): any => ({
  fontSize: 26, fontWeight: 800, lineHeight: 1.2,
  background: 'linear-gradient(135deg,' + from + ',' + to + ')',
  WebkitBackgroundClip: 'text', backgroundClip: 'text',
  color: 'transparent',
})

/** 三态灯语义（注册→生产→消费 的判定结论色板，流动图与对账表共用） */
export const OBS_STATE_META: any = {
  ok: { dot: C_SUCCESS, fg: '#059669', bg: 'rgba(16,185,129,.12)', border: C_SUCCESS, label: '正常（已声明 ∧ 已消费）' },
  amber: { dot: C_WARN, fg: C_AMBER, bg: 'rgba(245,158,11,.14)', border: C_WARN, label: '注册未消费（声明 ∧ ¬消费，= reconciliation.unconsumedEndpoints）' },
  red: { dot: C_DANGER, fg: '#dc2626', bg: 'rgba(239,68,68,.14)', border: C_DANGER, label: '未声明/漂移（消费 ∧ ¬声明，= reconciliation.missingProducers）' },
  gray: { dot: 'var(--text-faint)', fg: 'var(--text-muted)', bg: 'rgba(148,163,184,.14)', border: 'var(--text-faint)', label: '未生产（遥测请求数 = 0）' },
}

/** 生命周期阶段兜底顺序（life.stages 缺席时仍可画泳道；与 CAPABILITIES.lifecycle 一致） */
export const OBS_STAGE_ORDER: string[] = ['load', 'apply', 'server-start', 'tools-register', 'runtime-publish', 'serve', 'cleanup']

/** cycle-19 R-OBS-1：毫秒人读化（<1s 显示 ms，<60s 显示 s，否则显示 m 分秒）——量化徽章用 */
export function obsCumMs(ms: any): string {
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
export const OBS_EVENT_STAGE: any = {
  load: 'load', 'plugin-load': 'load',
  apply: 'apply', 'plugin-apply': 'apply',
  'server-listen': 'server-start', 'server-listen-probe': 'server-start', 'server-adopt': 'server-start',
  'tools-register': 'tools-register', 'tool-register': 'tools-register',
  'runtime-publish': 'runtime-publish',
  serve: 'serve',
  cleanup: 'cleanup', 'plugin-cleanup': 'cleanup',
}
export const obsEventStage = (name: any): string => OBS_EVENT_STAGE[String(name || '')] || '其他'

/** 本地时区日期桶：ISO ts → 'YYYY-MM-DD'（确定性：同输入同输出；无效 ts → null 丢弃） */
export function obsLocalDate(ts: any): string | null {
  try {
    const d = new Date(ts)
    if (!d || isNaN(d.getTime())) return null
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  } catch { return null }
}

/** 流动图聚合键：/api/<域> 前缀（如 /api/graph/neighborhood → /api/graph）；非 /api 路径原样成组 */
export function obsFlowGroupKey(p: any): string {
  const s = String(p || '')
  const m = /^\/api\/[^/]+/.exec(s)
  return m ? m[0] : (s || '∅')
}
/** 胶囊显示文本：去掉 /api/ 前缀（列头已注明），如 /api/graph/neighborhood → graph/neighborhood */
export function obsFlowLabel(p: any): string {
  return String(p || '').replace(/^\/api\//, '') || '∅'
}
/** SVG 文本定长截断（SVG 无自动省略号；9px monospace ≈ 5.4px/字符） */
export const obsClip = (s: any, n: number): string => { const t = String(s || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t }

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
