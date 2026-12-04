/**
 * client/components/primitives/ui-tokens.ts — 语义色 token（单一事实源）
 *
 * 来源：研究文档 28 §10 色值硬编码审计 / BL-UI-04。
 * 值 = 原字面量逐字节相同，收敛只为「调色改一处」，零行为变化。
 * 顶层名 C_* 前缀唯一（combo 单作用域纪律）；零 import、零副作用。
 */

/** 品牌主色 / 强调 */
export const C_BRAND = '#6366f1'
/** 成功 / 正向指标 */
export const C_SUCCESS = '#10b981'
/** 警告 / 需关注 */
export const C_WARN = '#f59e0b'
/** 错误 / 负向 */
export const C_DANGER = '#ef4444'
/** 琥珀 / 次级强调 */
export const C_AMBER = '#b45309'
/** 弱化文字 / 次要 */
export const C_MUTED = '#94a3b8'
