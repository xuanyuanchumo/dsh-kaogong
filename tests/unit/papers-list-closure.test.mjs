/**
 * tests/unit/papers-list-closure.test.mjs —— 试卷列表可点性守卫（BL-BIZ-13）
 *
 * ── 为什么需要这个文件 ──
 * 业务闭环审计的阻断项：「按考点看卷」的试卷行**没有 onClick**——
 * 用户按考点筛出「共 12 套卷含该考点」，一套都打不开，鼠标点上去连 cursor 都不变。
 * 前端想跳也没有 id 可跳，这是**服务端契约缺失**导致的死路。
 *
 * 修的过程里实测出两个反直觉事实（写进注释免得后人重踩）：
 *   · `question.paper_id` 列**存在**，但填充率按源分裂：gwy-zhenti 100%、**naoku 0%**；
 *   · 两源的 `paper` 命名是两套体系（naoku「2016年重庆市选调…」对比 gwy「国考/2008/行测-统考」），
 *     按卷名匹配实测**命中率 0%**——所以「补个 join 就有 id」是错的。
 *
 * 正解是按有无 id 分流：有 → 打开该卷；无 → 去统一题库按此考点检索（C32「降级≠死路」）。
 *
 * ── 本文件锁什么 ──
 *   A. 服务端响应必须带 paperId 字段（显式 null 而非缺字段——缺字段前端无法区分）
 *   B. 前端行必须可点（onClick / role=button），且两种分支都有去路
 *   C. 负向：不得退回「纯 div 死行」
 *
 * 运行：npx vitest run tests/unit/papers-list-closure.test.mjs
 */
import { test, expect } from 'vitest'
import { readFamily, readViewFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '')

test('PAPERS-01 服务端 papers() 必须返回 paperId 字段（显式 null 而非缺失）', () => {
  const code = stripComments(readSrc('src/server/poolNaoku.ts'))
  const idx = code.indexOf('function papers(')
  expect(idx, '未找到 papers() 实现').toBeGreaterThan(-1)
  const body = code.slice(idx, idx + 2600)
  expect(/paperId:/.test(body), '响应缺 paperId 字段（前端无法判断能否跳转）').toBe(true)
  // 必须是显式 null 语义：r.pid ? String(...) : null —— undefined 会被 JSON 丢掉
  expect(/:\s*null/.test(body), 'paperId 未做「无值为 null」处理（undefined 会被 JSON 丢弃）').toBe(true)
})

test('PAPERS-02 前端按考点看卷的行必须可点（onClick + 键盘可达）', () => {
  const code = stripComments(readViewFamily('papers'))
  const idx = code.indexOf('catPapers.map')
  expect(idx, '未找到 catPapers 渲染').toBeGreaterThan(-1)
  const seg = code.slice(idx, idx + 2600)
  /**
   * ⚠️ 判据必须是「绑了**真函数**」而不是「出现了 onClick 这个词」。
   *
   * 首版写 `/onClick=/`，变异测试（把 `onClick={clickable ? go : undefined}`
   * 改成 `onClick={undefined}`）**仍然绿**——文本还在、行为已死。
   * 这正是教训㊲「守卫自己也要被验证」与 BL-UI-18「文本级断言抓不住行为缺陷」的同族。
   * 改为：onClick 的值里必须出现调用表达式（`go()`/`setOpenId(`/`onGo(`）。
   */
  /**
   * 判据分两步，避免正则被嵌套花括号截断（`onClick={clickable ? go : undefined}` 里
   * 没有嵌套，但三元/短路写法的其它形态会有）：
   *   ① 必须存在 `onClick={` 且其后 80 字符内出现调用表达式；
   *   ② 负向：不得是 `onClick={undefined}` / `onClick={null}` 这类空接线。
   */
  const clickAt = seg.indexOf('onClick={')
  expect(clickAt, '试卷行没有 onClick（用户点不开 = 死路）').toBeGreaterThan(-1)
  const clickWin = seg.slice(clickAt, clickAt + 120)
  /**
   * 两种合法接线形态：
   *   · 直接调用：`onClick={() => setOpenId(pid)}`
   *   · 传递引用：`onClick={clickable ? go : undefined}`（go 是上面定义的函数）
   * 判据取「窗口内出现调用表达式或已知 handler 名」。
   */
  expect(/\b(go\b|setOpenId\(|onGo\()/.test(clickWin), 'onClick 附近没有可执行 handler（假接线）').toBe(true)
  expect(/onClick=\{\s*(undefined|null)\s*\}/.test(seg), 'onClick 绑了 undefined/null').toBe(false)
  expect(/role=\{?.*button/.test(seg) || /tabIndex=/.test(seg), '缺键盘可达性（role/tabIndex）').toBe(true)
  expect(/cursor:\s*clickable\s*\?/.test(seg), 'cursor 未随可点性变化（用户看不出能不能点）').toBe(true)
})

test('PAPERS-03 两种分支都有去路：有 id 打开该卷、无 id 去统一题库检索', () => {
  const code = stripComments(readViewFamily('papers'))
  const idx = code.indexOf('catPapers.map')
  const seg = code.slice(idx, idx + 2600)
  expect(/setOpenId\(/.test(seg), '有 paperId 时未打开该卷').toBe(true)
  expect(/onGo\('pool'/.test(seg), '无 paperId 时未降级去统一题库检索（死路）').toBe(true)
})

test('PAPERS-04 负向：不得退回「纯 div 死行」', () => {
  const code = stripComments(readViewFamily('papers'))
  const idx = code.indexOf('catPapers.map')
  const seg = code.slice(idx, idx + 2600)
  // 必须同时有 onClick 与分流，缺任一即为旧缺陷形态
  const hasClick = /onClick=/.test(seg)
  const hasFallback = /onGo\('pool'/.test(seg)
  expect(hasClick && hasFallback, '退回「点不动的死行」（有行无 onClick 或有 id 无兜底）').toBe(true)
})

test('PAPERS-05 paper_id 的数据现实必须记录在案（防后人误以为漏 join）', () => {
  const code = readSrc('src/server/poolNaoku.ts')
  // 注释里必须写明「naoku 源填充率 0%」这一事实，否则下一个人会以为是漏了 join
  expect(/naoku/.test(code) && /0%|填充率/.test(code), '服务端未记录 paper_id 按源分裂的事实（易被误判为漏 join）').toBe(true)
})
