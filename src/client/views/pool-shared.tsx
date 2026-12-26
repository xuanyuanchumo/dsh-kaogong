/**
 * views/pool-shared.tsx — 统一题库视图的共享常量与纯函数（从 pool-view 外提）
 *
 * 承接：props 契约（NativePoolViewProps）、关系类型降级副本（POOL_REL_FALLBACK）、
 * 字节/时间人读化（poolSize/poolTime）、选项归一（poolOptionsOf）。
 *
 * 定位：**零 JSX、零 React、零 hook** 的纯层——被 pool-status / pool-image / pool-detail /
 * pool-practice 与主视图四方共用。留在任一组件文件里都会让其余三方反向依赖组件模块（层级倒置）。
 *
 * 命名纪律（combo 单作用域，教训⑨）：全部 pool/Pool 前缀。
 *
 * 为何是 .tsx 而不是 .ts：client/views/ 只收 .tsx（client-arch C24-04 守卫：
 * 「views/ 只放组件」）——本文件虽零 JSX，但 props 契约属于视图层，与视图同族同目录。
 */
/** props（窄口径——父层只给 api 与可选初始模块） */
export interface NativePoolViewProps {
  api: (p: string, opts?: any) => Promise<any>
  initialModule?: string
  /** cycle-65：「行测频道 → 某题型」深链——挂载即按该题型检索并展示结果 */
  /** cycle-65：行测频道细分题型深链——挂载即按 category 精确过滤取题 */
  initialCategory?: string
  initialQuery?: string
  /** cycle-49：统一跳转出口——未就绪引导去题库管理、单题详情一键开练 */
  onGo?: (v: string, params?: any) => void
}

/** 关系类型标签（服务端 REL_TYPE_META 的**降级副本**——服务端缺失时用它兜底；
 *  服务端给了就以服务端为准（单一事实源在服务端，客户端只做兜底不造事实）） */

export const POOL_REL_FALLBACK: any = {
  SAME_AS: '同题', APPEARS_IN: '出处', BELONGS_TO: '知识点', IN_MODULE: '模块',
  HAS_MATERIAL: '材料', RELATED_TO: '相关', HAS_DOUBT: '疑点', DERIVED_FROM: '母题',
  SAME_REGION: '地域', REVIEWED: '已校验',
}

/** 字节数人读化（null 降级为 ''——不臆造 0） */

export function poolSize(bytes: any): string {
  const v = Number(bytes)
  if (!isFinite(v) || v <= 0) return ''
  return v >= 1024 * 1024 * 1024 ? (v / 1024 / 1024 / 1024).toFixed(2) + ' GB'
    : v >= 1024 * 1024 ? (v / 1024 / 1024).toFixed(1) + ' MB'
    : Math.round(v) + ' B'
}

/** 时间戳人读化（ISO → 本地；无效 → ''） */

export function poolTime(iso: any): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    return d.toLocaleString('zh-CN', { hour12: false })
  } catch { return '' }
}

/** 指标条（value/total；total 缺失时只显 value） */


/** 选项防御式归一：d.options 可能是对象 / JSON 字符串 / 数组，统一成 {A:文本,...} */
export function poolOptionsOf(raw: any): Record<string, string> {
  if (!raw) return {}
  let o = raw
  if (typeof raw === 'string') { try { o = JSON.parse(raw) } catch { return { raw: String(raw).slice(0, 600) } } }
  if (Array.isArray(o)) {
    const out: Record<string, string> = {}
    o.forEach((x: any, i: number) => {
      const k = String((x && (x.key || x.label)) || String.fromCharCode(65 + i))
      out[k] = String((x && (x.text || x.label || x.html)) || '')
    })
    return out
  }
  if (typeof o === 'object') {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(o)) out[k] = String(v ?? '')
    return out
  }
  return {}
}

/** 加入错题本按钮（真组件化：hook 在本组件内，走 /api/history/entries 真实补录契约） */
