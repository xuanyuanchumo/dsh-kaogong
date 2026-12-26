/**
 * adapters/huasheng13.ts — 花生十三体系方法论语料适配层（稳定入口 / barrel）
 *
 * 职责：把「📦 题库管理」安装到数据根的 25 篇方法论 Markdown 语料（<数据根>/huasheng13/**）
 *      解析成「可检索、可统计、可覆盖度量」的服务端事实层。零 npm 依赖（只用 node 标准库）。
 *
 * 单一事实源：目录结构 100% 来自 src/shared/manifest.ts 的 HUASHENG13_META（已锁定契约），
 *   任何「有哪些文件、属于哪个模块、放在哪个子目录」的问题都问 META，本族不写第二份清单。
 *
 * ── 本文件是**内部结构治理后的稳定入口**（BL-SPLIT-01）──
 *   原先 926 有效行的五合一（解析 + 索引 + 检索 + 覆盖 + 练习）已按职责拆成 5 个领域模块：
 *
 *     huasheng13Model.ts     检索参数与版本号（BM25 k1/b、字段权重、单字折扣、短语加成）
 *     huasheng13Parse.ts     语料定位与 Markdown 解析（META → 条目 → sections/tables/formulas）
 *     huasheng13Index.ts     全量索引 + fixtureHash 失效 + 磁盘快照（原子写）+ 进程内缓存
 *     huasheng13Search.ts    BM25 字段加权检索（bigram + 单字双粒度 + 短语加成）
 *     huasheng13Practice.ts  覆盖矩阵（六模块 × 三维度）+ 练习解析 + 便捷查询
 *
 *   **对外导出面一字不变**：本文件只做 `export { x } from './新模块.js'` 再导出，
 *   消费方（methodologyApi / poolSourceKnowledge / 测试）的 import 路径无需跟随拆分改动。
 *   类型一律 `export type`（verbatimModuleSyntax 下类型不存在运行时绑定，混用会在加载期炸）。
 *
 * ── 设计纪律（对应项目历史事故）──
 *   - 语料缺失（用户尚未安装 huasheng13）→ 返回 degraded:true + missing[] 明确标记，
 *     **绝不 try-catch 吞异常后返回看起来正常的假数据**；只有参数非法才抛 TypeError。
 *   - 快照写盘一律「临时文件 + rename」原子替换，避免并发读者读到半个 JSON。
 *   - 快照失效靠 fixtureHash（25 个文件的 path+size+mtimeMs 的 sha1），不靠时间戳猜测。
 *   - 纯函数优先：解析/打分/矩阵都不碰 IO；只有 buildIndex / parsePractice 读盘。
 *
 * ── 模块级可变状态（拆分时逐个核对过，不能跨文件）──
 *   huasheng13Index.ts 的 `memCache`、huasheng13Search.ts 的 `invertedCache` 都与
 *   读写它们的函数同文件——状态与读者分离是热重载竞态的经典来源。
 */

/* ── 领域常量与检索参数（唯一事实源）── */
export {
  HUASHENG13_INDEX_VERSION,
  HUASHENG13_CORPUS_COUNT,
  BM25_K1,
  BM25_B,
  FIELD_WEIGHTS,
  UNIGRAM_WEIGHT,
  PHRASE_BOOST,
} from './huasheng13Model.js'

/* ── 语料定位与解析 ── */
export { candidateDirs, corpusEntries, normalizeNewlines, chapterWeight, parseDoc, parseDocText } from './huasheng13Parse.js'
export type { CorpusDir, CorpusEntry, DocSection, ParsedDoc } from './huasheng13Parse.js'

/* ── 索引构建（fixtureHash + 快照 + 进程内缓存）── */
export { resetHuasheng13Cache, buildIndex, buildIndexFromRows } from './huasheng13Index.js'
export type { Huasheng13Doc, Huasheng13Index, BuildIndexOptions } from './huasheng13Index.js'

/* ── BM25 检索 ── */
export { search } from './huasheng13Search.js'
export type { SearchOptions, SearchHit } from './huasheng13Search.js'

/* ── 覆盖矩阵与练习解析 ── */
export { coverageMatrix, parsePractice, parsePracticeText, findDoc, catalogModules } from './huasheng13Practice.js'
export type { CoverageModule, CoverageMatrix, PracticeOption, PracticeItem } from './huasheng13Practice.js'

/* ── 文本工具（原定义在本文件，现由文本模块提供；导出面保持不变）── */
export { tokenize, termKind } from './huasheng13-text.js'
