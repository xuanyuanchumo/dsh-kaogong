/**
 * server/methodologyPractice.ts —— 配套练习抽取端点（BL-SPLIT-01 拆出）
 *
 *   GET /api/huasheng13/practice     ?file=&n= 配套练习抽取（「## 练习 N」分块）
 *
 * ── 两个容易误读的口径，都在这里有唯一实现 ──
 *   ① `n` 是「**本次抽取上限**」（默认 5，1..50），不是「文件里共几题」；
 *      题库总量是 `total`。两者一起返回 `returned` / `hasMore`，消费方不必自己
 *      拿 total 和 n 比——那正是把 `n` 误读成「返回不全」的来源。
 *   ② 截取是**确定性**的（前 n 条，不随机）：同输入必得同输出，测试与复盘可复现。
 *
 * ── 选项形状不能改 ──
 *   D1 的 options 是 `[{key,text}]`，client 判分要读 `key`。这里只做「缺失即空串」
 *   的归一，**不臆造 key**（A/B/C/D 由解析期给，猜出来的 key 会直接把判分算错）。
 *
 * ── 分类标题不是练习题 ──
 *   panduan-lianxi / yanyu-lianxi 用「## 一、图形推理」这类分类标题，按契约不构成
 *   练习题。故 total=0 时返回可读 note，而不是报错——「这段语料没有练习题」是
 *   合法答案，不是失败。
 */

import { kgNum as num, kgCanonicalAnswer } from '../shared/kernel.js'
import { parsePracticeText } from '../adapters/huasheng13.js'
import { errFields } from '../shared/errors.js'
import { normalizeFileId, docMapOf, qget, clampInt } from './methodologySupport.js'
import type { FileMeta } from './methodologySupport.js'
import { note } from './methodologyCounters.js'
import type { WsCounter } from './methodologyCounters.js'

/** 练习条目：保留 D1 的 options [{key,text}] 形状（client 判分需要 key） */
function slimPractice(it: any, i: number): any {
  if (!it || typeof it !== 'object') {
    return {
      index: i + 1, title: '', heading: '', level: 2, category: '', stem: '',
      options: [], analysis: '', answer: '', answerIsLetter: false, pitfalls: '',
      startLine: 0, endLine: 0,
    }
  }
  const options = Array.isArray(it.options)
    ? it.options.map((o: any) => (o && typeof o === 'object'
      ? { key: String(o.key || ''), text: String(o.text || '') }
      : { key: '', text: String(o) }))
    : []
  return {
    index: num(it.index) || i + 1,
    title: String(it.title || ''),
    heading: String(it.heading || ''),
    level: num(it.level) || 2,
    category: String(it.category || ''),
    stem: String(it.stem || ''),
    options,
    analysis: String(it.analysis || ''),
    answer: kgCanonicalAnswer(it.answer),
    // 自动判分可行性：仅 A-D 字母形态答案才可本地比对（否则只能看解析）
    answerIsLetter: typeof it.answerIsLetter === 'boolean' ? it.answerIsLetter : /^[A-D]$/i.test(String(it.answer || '').trim()),
    pitfalls: String(it.pitfalls || ''),
    startLine: num(it.startLine),
    endLine: num(it.endLine),
  }
}

export function apiPractice(ctx: any, params: any, c: WsCounter): any {
  const { ensureIndex, FILES, DECLARED_IDS } = ctx
  const raw = qget(params, 'file')
  if (!raw) {
    return {
      error: '缺少 file 参数', file: '', ...errFields('BAD_REQUEST', '从方法论目录点开一篇即可'),
      hint: '示例：/api/huasheng13/practice?file=ziliao-lianxi',
      known: DECLARED_IDS,
    }
  }
  const id = normalizeFileId(raw)
  const fm: FileMeta | undefined = FILES.get(id)
  if (!fm) return { error: `未知语料文件: ${raw}`, file: id, known: DECLARED_IDS }

  const n = clampInt(qget(params, 'n'), 5, 1, 50)
  // v9：练习正文来自库内索引（不再读磁盘 md）
  const slot = ensureIndex()
  const idxDoc = docMapOf(slot).get(id)
  if (!idxDoc) {
    note(c, 'practice', `${fm.file} (未入库)`, 0)
    return {
      error: `语料未入库：${fm.file}（请到「📦 题库管理」安装 huasheng13 后在「🗄️ 统一题库」重建）`, file: fm.file,
      title: fm.title, total: 0, n, returned: 0, hasMore: false, items: [], degraded: true,
    }
  }
  let all: any[] = []
  let err = ''
  try {
    const r = parsePracticeText(String(idxDoc.text || ''))
    all = Array.isArray(r) ? r : []
  } catch (e: any) {
    err = e && e.message ? e.message : String(e)
  }
  // 确定性截取（不随机）：同输入必得同输出，测试与复盘都可复现
  const items = all.slice(0, n).map(slimPractice)
  note(c, 'practice', `${fm.file} → ${items.length}/${all.length} 题`, 0)
  const out: any = {
    file: fm.file, title: fm.title, moduleId: fm.moduleId,
    total: all.length,
    // n 是「本次抽取上限」（默认 5），不是「文件里共几题」——total 才是题库总量。
    // 显式给 hasMore/returned，消费方不必自己拿 total 和 n 比（避免误读为「返回不全」）。
    n,
    returned: items.length,
    hasMore: all.length > items.length,
    items,
    degraded: false,
  }
  if (err) {
    out.error = `练习题解析失败：${err}`
    out.degraded = true
  } else if (!all.length) {
    // panduan-lianxi / yanyu-lianxi 用「## 一、图形推理」这类分类标题，按契约不构成练习题
    out.note = '该语料未包含「## 练习 N」形式的练习块（分类标题不计为单题）'
  }
  return out
}
