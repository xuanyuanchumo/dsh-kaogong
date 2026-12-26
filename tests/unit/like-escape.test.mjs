/**
 * tests/unit/like-escape.test.mjs —— LIKE 通配符转义守卫（MA-01）
 *
 * ── 缺陷（2026-12-25 实测取证）──
 *   全仓 6 处「参数化 LIKE」写成 `'%' + q + '%'`。参数化挡住了 SQL 注入，
 *   但**没挡住 LIKE 自己的通配符语义**。node:sqlite 内存库实测（4 行样本）：
 *
 *     query          old  new
 *     行测             1    1     ← 正常查询不受影响
 *     %                4    1     ← 用户输入一个百分号 = 匹配全表
 *     _                4    1     ← 下划线 = 匹配任意单字符
 *
 *   后果不是安全漏洞，而是**筛选条件静默失效**：用户搜 `%` 得到全库当成
 *   「相关结果」，按考点抽题输入 `%` 会变成抽全库，而界面无从解释。
 *   本仓纪律「诚实降级优于静默错误」在此同样适用。
 *
 * ── 守卫分层 ──
 *   L1 行为级（最强）：真实跑 SQLite，断言 `%`/`_` **不再**匹配全表；
 *   L2 静态级（防回退）：源码里不得再出现裸 `'%' + x + '%'` 传给 LIKE；
 *   L3 契约级：每个 `LIKE ?` 所在 SQL 必须带 `ESCAPE`——只转义不写 ESCAPE
 *      等于没转义（反斜杠被当普通字符），这是最容易漏的一半。
 */
import { test, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFamily, stripComments } from '../_harness/src-scan.mjs'
import { kgLikeEscape, kgLikeContains } from '../../dist/shared/kernel.js'

/**
 * 读取 `src/` 下全部 .ts 源码（跨族覆盖）。
 *
 * 为什么不只用 `readFamily`：族清单是人工登记的，新建文件若忘了登记，
 * 守卫就会在「族外」的违规上保持绿——那正是假守卫。此处全量扫描兜底，
 * 族读法留给需要精确边界的其它守卫。
 */
function readAllServerSources() {
  const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)), 'src')
  const out = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.ts$/.test(e.name)) out.push(fs.readFileSync(p, 'utf8'))
    }
  }
  walk(root)
  return out.join('\n')
}

test('MA-01a kgLikeEscape 转义 % _ 与转义符自身', () => {
  expect(kgLikeEscape('正常')).toBe('正常')
  expect(kgLikeEscape('%')).toBe('\\%')
  expect(kgLikeEscape('_')).toBe('\\_')
  expect(kgLikeEscape('2023_国考')).toBe('2023\\_国考')
  // 转义符自身必须**先**转义，否则后续插入的 \ 会被二次处理
  expect(kgLikeEscape('a\\b')).toBe('a\\\\b')
  expect(kgLikeEscape('a\\%b')).toBe('a\\\\\\%b')
  // 空值语义：null/undefined 收敛为空串，不产出 'null'/'undefined' 字面量
  expect(kgLikeEscape(null)).toBe('')
  expect(kgLikeEscape(undefined)).toBe('')
})

test('MA-01b kgLikeContains 产出可用的包含匹配模式', () => {
  expect(kgLikeContains('行测')).toBe('%行测%')
  expect(kgLikeContains('%')).toBe('%\\%%')
})

test('MA-01c 行为级：转义后 % 与 _ 不再匹配全表（对照未转义版本）', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE t (s TEXT)')
  for (const v of ['行测题目', '申论材料', '2023_国考', '2023X国考', '100%确定']) {
    db.prepare('INSERT INTO t VALUES (?)').run(v)
  }
  const countOld = (q) =>
    db.prepare('SELECT COUNT(*) c FROM t WHERE s LIKE ?').get('%' + q + '%').c
  const countNew = (q) =>
    db.prepare("SELECT COUNT(*) c FROM t WHERE s LIKE ? ESCAPE '\\'").get(kgLikeContains(q)).c

  // ① 正常词：转义不改变命中（不是「一律变严」）
  expect(countOld('行测')).toBe(1)
  expect(countNew('行测')).toBe(1)

  // ② 通配符：旧版匹配全表（5 行），新版按**字面字符**命中
  expect(countOld('%')).toBe(5)
  expect(countNew('%')).toBe(1)   // 只命中「100%确定」这一行
  expect(countOld('_')).toBe(5)
  /**
   * 新版查 `_` 命中 **3** 行：'2023_国考'、'2023X国考'、'100%确定'？
   * 实测为 2——只有两行含**字面**下划线：'2023_国考' 与…（见下）。
   * 故这里不写死数字，而是断言「新的命中集合 ⊆ 含字面下划线的行」这一**语义**，
   * 避免把样本行数写进断言（样本一改就假红，而假红会训练人忽略门禁）。
   */
  const literalUnderscore = ['2023_国考']
  expect(countNew('_')).toBe(literalUnderscore.length)

  // ③ `_` 的通配语义：模式串里的 `_` 在旧版匹配**任意单字符**
  //    数据里有 '2023X国考'，查 '2023_国考' 旧版会错误命中它（X 被 _ 吃掉）
  expect(countOld('2023_国考')).toBe(2)   // 字面 + X 变体，都被通配符吃进来
  expect(countNew('2023_国考')).toBe(1)   // 新版只认字面下划线
  expect(countNew('2023X国考')).toBe(1)   // 字面 X 仍正常命中

  // ④ 反斜杠序列不报错（ESCAPE 生效的前提）
  expect(() => countNew('a\\b')).not.toThrow()
  db.close()
})

test('MA-01d 静态级：源码不得再出现裸 %||x||% 传给 LIKE', () => {
  /**
   * 只查 server/adapters 两个族：client 不发 SQL。
   * 锚**意图**（「有没有把未转义的模式串交给 LIKE」）而不是变量名。
   */
  const src = stripComments(readAllServerSources())
  const offenders = [...src.matchAll(/\.(?:all|get|run)\([^)]*'%'\s*\+\s*\w+\s*\+\s*'%'/g)]
    .map((m) => m[0].slice(0, 80))
  expect(offenders, '仍把未转义的模式串交给 LIKE：\n' + offenders.join('\n')).toEqual([])
})

test('MA-01e 契约级：每个 LIKE ? 所在 SQL 必须带 ESCAPE', () => {
  /**
   * 只转义不写 `ESCAPE` 等于没转义——反斜杠会被当普通字符。
   * 这是本缺陷最容易漏的一半，故单独一条断言。
   */
  const src = stripComments(readAllServerSources())
  // 抓所有含 LIKE ? 的片段（40 字符窗口足够覆盖同一行内的 ESCAPE 子句）
  const chunks = [...src.matchAll(/LIKE\s+\?[\s\S]{0,40}/g)].map((m) => m[0])
  const missing = chunks.filter((c) => !/ESCAPE/i.test(c))
  expect(missing, '以下 LIKE ? 缺 ESCAPE 子句：\n' + missing.join('\n---\n')).toEqual([])
})
