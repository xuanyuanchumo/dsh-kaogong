/**
 * adapters/huasheng13Model.ts — 方法论检索模型的**参数单一事实源**
 *
 * ── 为什么单独成文件（BL-SPLIT-01 拆分纪律）──
 *   huasheng13.ts 曾是 926 有效行的「解析 + 索引 + 检索 + 覆盖 + 练习」五合一：改一个 BM25
 *   超参要通读全文，评审者看不清「这一次改动碰了哪些职责」。本模块只留**参数与版本号**
 *   一个职责——而且必须是唯一一处：参数出现第二份字面量，检索结论就会随「改的是哪一份」
 *   而漂移（本仓 v1.8 白盒假阳性的同族缺陷：同一事实两个来源）。
 *
 * ── 与 huasheng13.ts 的关系 ──
 *   huasheng13.ts 是**稳定入口（barrel）**：`export { x } from './新模块.js'` 再导出，
 *   40+ 处消费方的 import 路径一字不改；本文件不是对外 API 的一部分。
 *
 * ── 为什么 CORPUS_COUNT 要「算」不要「写」──
 *   它是 META 的派生量（25 这个数字只允许出现在「算出来的结果」里）。写字面量的话，
 *   META 新增一篇语料时它会静默说谎——派生事实必须派生。
 */
import { corpusEntries } from './huasheng13Parse.js'

/** 快照 schema 版本：结构不兼容变更时 +1，旧快照自动失效重建 */
export const HUASHENG13_INDEX_VERSION = 1

/** 语料篇数上限（META 声明值，D4-HS13-01/docCount 断言的基准；真实值由 META 推导，不写字面量） */
export const HUASHENG13_CORPUS_COUNT: number = (() => {
  const ids = new Set<string>()
  for (const e of corpusEntries()) ids.add(e.id)
  return ids.size
})()

/** BM25 超参：k1 控制词频饱和、b 控制文档长度归一强度（业界标准取值，公考语料短文档占多，b 取 0.75 偏中） */
export const BM25_K1 = 1.2
export const BM25_B = 0.75

/** 字段加权：标题最能代表主题 → 3.0；小标题（section heading）→ 2.0；正文 → 1.0 */
export const FIELD_WEIGHTS = { title: 3.0, heading: 2.0, body: 1.0 } as const

/** 中文单字在查询侧的权重折扣：bigram 精度高、单字噪声大（「位/直/除」到处都有），故压低 */
export const UNIGRAM_WEIGHT = 0.35

/** 整串短语命中加成：查询原文（去空白）在文档中出现时乘此系数，提升 top-1 准确率 */
export const PHRASE_BOOST = 1.35
