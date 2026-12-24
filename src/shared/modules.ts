/**
 * shared/modules.ts — 行测六模块的**唯一定义处**（cycle-73 · BL-API-13）
 *
 * ── 为什么必须单独成文件 ──
 *   收敛前「六大模块」在**六个地方各写一份字面量**，且顺序还不一样：
 *     · `adapters/repoData.ts`     XINGCE_MODULES 的键（唯一「有名字→目录」映射的地方）
 *     · `server/planSchedule.ts`   allModules = ['判断推理','言语理解与表达',…]
 *     · `server/poolTopics.ts`     MODULES = ['判断推理','言语理解与表达',…]
 *     · `server/ws.ts`             MODULE_WHITELIST = Set([...])（多一个「未分类」）
 *     · `shared/manifest.ts`       CAPABILITIES.modules
 *     · `client/views/study-view.tsx` MODULES = [...]
 *
 *   六份字面量的**直接危害**已经发生（不是理论风险）：
 *     1. 客户端无法 import `repoData.ts`（它 import 了 `node:fs`，会把 fs 拉进浏览器
 *        bundle，且 smoke SMOKE-KERNEL-01 明令客户端禁 fs）→ 只能自己再抄一份；
 *     2. 抄的那份**顺序不同**（客户端把「判断推理」排第一，服务端把「政治理论」排第一），
 *        于是练习页的模块卡片顺序与统计面板的模块顺序长期不一致；
 *     3. 新增/改名模块时必漏几处 —— 这正是 v1.8 遥测假阳性、R25 陈旧文案、
 *        cycle-22「漏声明」同一条纪律（**同一语义只能有一个事实源**）的又一次复刻。
 *
 * ── 分层纪律 ──
 *   本文件与 `kernel.ts` 同属 L4 共享层：**零 IO、零 node:* 依赖**。
 *   这样 server / client / 守卫三方都能 import，才可能真正消除重复字面量。
 *   目录名映射（`01-政治理论` 之类）是**适配器内部细节**，留在 `adapters/repoData.ts`，
 *   由本文件的模块名派生——不在这里出现（客户端不需要知道磁盘目录叫什么）。
 *
 * ── 顺序即语义 ──
 *   `XINGCE_MODULE_NAMES` 的顺序 = 考纲顺序 = UI 展示顺序 = 统计面板顺序。
 *   曾因两处顺序不同导致界面不一致，故顺序在此固化一次，任何消费方不得重排。
 */

/**
 * 行测六大模块（考纲顺序：政治理论 → 常识判断 → 言语理解与表达 → 数量关系 → 判断推理 → 资料分析）。
 *
 * **顺序即展示顺序**——消费方直接 `map`，不要 sort/重排（历史事故：客户端按
 * 「判断推理优先」排过一次，导致练习页与统计页模块顺序不一致）。
 */
export const XINGCE_MODULE_NAMES = [
  '政治理论',
  '常识判断',
  '言语理解与表达',
  '数量关系',
  '判断推理',
  '资料分析',
] as const

/** 模块名联合类型（编译期防拼写错误——此前全是裸字符串，写错也不报错） */
export type XingceModule = typeof XINGCE_MODULE_NAMES[number]

/**
 * 非法/未知模块名的收敛桶。
 *
 * 为什么不丢弃：`/api/check` 收到脏模块名时若直接丢弃，会让
 * 「累计答题数」与「各模块之和」对不上（教训㊼：一个数字一个事实源）。
 * 归入显式可观测桶，计数守恒且用户/白盒都能看见「有 N 题没分类」。
 */
export const UNCLASSIFIED_MODULE = '未分类'

/** 合法模块名集合（含「未分类」——它也是合法的 byModule 键） */
export const XINGCE_MODULE_SET: ReadonlySet<string> = new Set([...XINGCE_MODULE_NAMES, UNCLASSIFIED_MODULE])

/**
 * 模块名归一：合法名原样返回，其余一律收敛为「未分类」。
 *
 * 唯一调用点纪律：写入侧（`/api/check`）与读取侧（`ws.ts` 历史脏键归一）
 * 必须调**同一个**函数——两侧各写一份白名单就是本次要消灭的缺陷形态。
 *
 * ── cycle-75 BL-MOD-04：「行测」这个值要特别处理 ──
 *   `行测` 是**科目名**，不是模块名。历史数据里 44,692 题（51.6%）的 module
 *   就是这个值（真题卷解析器曾整卷取 `paper.subject`）。
 *   它有两种出现语境，语义完全不同：
 *     · **写入侧**（用户作答时客户端传来的 module）：`行测` 说明客户端没给模块，
 *       归「未分类」是对的（我们无法凭空推断，不臆造）。
 *     · **读取侧**（归一历史 byModule 脏键）：同样是「未分类」，语义也成立。
 *   所以本函数保持「归一为未分类」不变——**这不是 bug**（曾一度被审计判为 bug）。
 *   真正的修法不在这里，而在**数据侧**：cycle-75 的回填把 44,692 题的 module
 *   从 `行测` 修正为考纲六模块之一（`backfillPaperModules`），
 *   修完后再走本函数就是合法名直通。
 */
export function normalizeModuleName(name: any): string {
  const n = String(name == null ? '' : name).trim()
  return XINGCE_MODULE_SET.has(n) ? n : UNCLASSIFIED_MODULE
}

/** 科目名（非模块名）——出现这些值说明数据未经模块细分 */
export const SUBJECT_LEVEL_NAMES: ReadonlySet<string> = new Set(['行测', '申论', '公共科目'])

/**
 * 该 module 值是否属「科目级」而非「模块级」（用于白盒诊断：还剩多少题未细分）。
 * 与 `isXingceModule` 的区别：本函数回答「这是不是细分前的粗粒度值」，
 * 后者回答「这是不是合法模块名」。
 */
export function isSubjectLevelModule(name: any): boolean {
  return SUBJECT_LEVEL_NAMES.has(String(name == null ? '' : name).trim())
}

/** 是否合法模块名（含「未分类」；不含则视为脏名） */
export function isXingceModule(name: any): boolean {
  return XINGCE_MODULE_SET.has(String(name == null ? '' : name).trim())
}

/**
 * 考纲六模块（**不含**「未分类」——它不是一个要学习的模块，
 * 只是脏数据的收敛桶，绝不能出现在练习页模块选择卡或排程的模块列表里）。
 */
export function xingceModules(): string[] { return [...XINGCE_MODULE_NAMES] }
