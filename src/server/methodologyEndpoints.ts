/**
 * server/methodologyEndpoints.ts —— 方法论域六端点的路径常量（BL-SPLIT-01 拆出）
 *
 * ⚠ v1.8「白盒假阳性」事故根因：遥测若记 mountPath+rel（/kaogong/api/...），
 *   与 manifest 声明口径（/api/...）永不相等 → 全部端点被判「未声明」。本域所有键
 *   （路由表、trace 计数键、声明对账）一律用下面**同一组字面量**，禁止拼接前缀。
 *
 * ── 为什么单独成模块 ──
 *   路由层（methodologyApi）与白盒层（methodologyTrace）都要用这组常量：
 *   前者拿它做路径分派，后者拿它做计数分槽与「路由表 ↔ CAPABILITIES」声明对账。
 *   常量若留在任一实现文件里，另一侧就只能 import **实现** → 与 trace 被路由层
 *   import 的事实叠加成环。抽成零依赖常量模块后两侧都只依赖它，
 *   而口径仍然是**一处**：改端点只改这里，路由与对账同时跟着变。
 */

export const EP_CATALOG = '/api/huasheng13/catalog'
export const EP_DOC = '/api/huasheng13/doc'
export const EP_SEARCH = '/api/huasheng13/search'
export const EP_COVERAGE = '/api/huasheng13/coverage'
export const EP_PRACTICE = '/api/huasheng13/practice'
export const EP_TRACE = '/api/huasheng13/trace'

/** 导出给测试/文档做静态守卫（不含任何前缀拼接，口径即 manifest 声明口径） */
export const HS13_ENDPOINTS: string[] = [EP_CATALOG, EP_DOC, EP_SEARCH, EP_COVERAGE, EP_PRACTICE, EP_TRACE]
