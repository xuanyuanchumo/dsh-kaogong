/**
 * tests/smoke/srs.test.mjs — 错题本 SRS 闭环域（cycle-47 阶段 5 迁移）
 *
 * 从 smoke.test.mjs §11 迁移：收集→回炉→升箱→掌握→移除→统计
 * （独立 PROJ_VTEST_SRS 命名空间 + 测前清理——重复题残留是旧文件标注的 flaky 根因）。
 * 断言判定逐字等价；「干净错题」抽取循环保留（同 stem 撞签名计数 flaky 防线）。
 *
 * 运行：npx vitest run tests/smoke/srs.test.mjs
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { setupDomain } from '../_harness/server.mjs'

let h = null

beforeAll(async () => {
  h = await setupDomain({ ws: 'PROJ_VTEST_SRS' })
}, 60_000)

afterAll(async () => {
  if (h) await h.close()
})

test('§4 工作区隔离 + 判分记录（PROJ_A 记录 · PROJ_B 零污染）', async () => {
  const qA = await h.J(`/api/questions?module=判断推理&count=1&ws=PROJ_A2`)
  expect(qA.questions?.length).toBe(1)
  const checkRes = await h.P(`/api/check?ws=PROJ_A2`, {
    question: qA.questions[0],
    answer: qA.questions[0].correctAnswer,
    label: 'PROJ_A',
  })
  expect(checkRes.isCorrect).toBe(true)
  const pa = await h.J(`/api/progress?ws=PROJ_A2`)
  const pb = await h.J(`/api/progress?ws=PROJ_B2`)
  expect(pa.answered).toBeGreaterThanOrEqual(1)
  expect(pb.answered || 0).toBe(0)
})

test('§11 SRS 闭环：答错入本(box=1) 回炉 升箱 掌握 移除 统计', async () => {
  const W = ''    // h.JW/PW 自动带 ws=PROJ_VTEST_SRS
  // 取一道"干净"错题：循环抽题直到 stem 不在错题本（同文件重复题会致签名计数>1，flaky 根因）
  // cycle-29 加固：空响应/错误响应防御——抽题器偶发 {error} 时跳过本轮而非裸崩
  let q1 = null
  for (let i = 0; i < 6; i++) {
    const qr = await h.J(`/api/questions?module=常识判断&count=1`)
    const cand = qr && Array.isArray(qr.questions) && qr.questions.length ? qr.questions[0] : null
    if (!cand) continue
    const existing = (await h.JW(`/api/wrong${W}`)).wrong.find(w => w.stem === cand.stem)
    if (!existing || existing.wrongCount === 0) { q1 = cand; break }
    if (existing) await h.PW(`/api/wrong/remove${W}`, { sig: existing.sig })
  }
  // cycle-29：6 轮全部空响应 = 服务端抽题不可用（真实缺陷），响亮失败而非裸崩
  if (!q1) throw new Error('SRS 前置抽题 6 轮均空响应（/api/questions 常识判断）——检查数据根与题库文件')
  const wrongAns = 'A' === q1.correctAnswer ? 'B' : 'A'
  await h.PW(`/api/check${W}`, { question: q1, answer: wrongAns })  // 故意答错
  const wb1 = await h.JW(`/api/wrong${W}`)
  const item = wb1.wrong.find(w => w.stem === q1.stem)
  expect(!!item && item.box === 1 && item.wrongCount === 1, '答错自动入错题本(box=1)').toBe(true)
  const srs = await h.JW(`/api/questions?module=all&count=1&sort=srs${W.startsWith('?') ? '' : ''}`)
  expect(srs.mode === 'retry' && srs.questions[0]?.fromWrongBook === true, 'SRS 回炉优先未掌握错题').toBe(true)
  const rq = srs.questions[0]
  const r1 = await h.PW(`/api/check${W}`, { question: rq, answer: rq.correctAnswer })
  expect(r1.wrongEvent?.type === 'promoted' && r1.wrongEvent.box === 2, '回炉答对升箱').toBe(true)
  const r2 = await h.PW(`/api/check${W}`, { question: rq, answer: rq.correctAnswer })
  expect(r2.wrongEvent?.type === 'mastered', '连对2次+箱≥3 掌握').toBe(true)
  const rm = await h.PW(`/api/wrong/remove${W}`, { sig: rq.sig })
  expect(rm.removed === 1, '错题可移除').toBe(true)
  const stats = await h.JW(`/api/stats${W}`)
  expect(Array.isArray(stats.days) && typeof stats.streak === 'number' && stats.wrong && typeof stats.wrong.open === 'number',
    '统计端点结构(days/streak/mastery/wrong)').toBe(true)
})

test('§5-§6 计划结构化 + 检索/方法论（server 运行时面抽验）', async () => {
  const plan = await h.J(`/api/plan`)
  expect(plan.phases?.length).toBe(4)
  expect(plan.days?.length).toBe(30)
  expect(plan.days?.[0]?.title && Array.isArray(plan.days?.[0]?.tasks)).toBe(true)
  const se = await h.J(`/api/search?q=增长率`)
  expect(se.results?.length).toBeGreaterThan(0)
  const me = await h.J(`/api/methods`)
  expect(me.topics?.length).toBe(10)
  const m1 = await h.J(`/api/method?topic=行测`)
  expect((m1.content || '').length).toBeGreaterThan(100)
})

test('§7-§9 图谱 + 遥测 + 能力矩阵 + 命名空间（server 运行时面抽验）', async () => {
  const g = await h.J(`/api/graph`)
  expect(g.nodes?.length).toBeGreaterThan(30)
  expect(g.edges?.length).toBeGreaterThan(30)
  expect(typeof g.metrics?.density === 'number' && g.metrics?.components >= 1 && Array.isArray(g.rank)).toBe(true)
  expect(g.nodes.filter(n => n.type === 'entry').length).toBe(2)
  expect(g.health?.total >= 0 && g.health?.total <= 100).toBe(true)
  const tel = await h.J(`/api/telemetry`)
  expect(tel.totalRequests).toBeGreaterThan(5)
  expect(Object.values(tel.endpoints).some(e => typeof e.p50 === 'number')).toBe(true)
  expect(typeof tel.coverage === 'number').toBe(true)
  const caps = await h.J(`/api/capabilities`)
  expect(caps.endpoints?.length).toBeGreaterThanOrEqual(14)
  expect(caps.entries?.length === 2 && caps.entries.some(e => e.kind === 'left-immersive') && caps.entries.some(e => e.kind === 'right-docked')).toBe(true)
  expect(caps.channels?.length === 2 && caps.channels.find(c => c.id === 'same-origin')?.preferred === true).toBe(true)
  const wss = await h.J(`/api/workspaces`)
  expect((wss.workspaces || []).some(w => w.ns.includes('PROJ_A2'))).toBe(true)
})

/**
 * §12 脏模块名防线（cycle-36 数据完整性修复）
 *
 * ── 缺陷背景 ──
 * `/api/check` 原实现直接 `progress.byModule[q.module]`，**无任何白名单校验**：
 * 任意客户端构造的模块名都会成为 `byModule` 的永久键。生产实测混入过脏键 `x`（1 题）——
 * 它会出现在「模块掌握度」面板、参与弱点加权抽样（`moduleWeakness`）、
 * 并被智能排程当作真实模块参与 quota 分配。
 *
 * ── 修法语义 ──
 * 非法模块名归入显式 `未分类` 桶，**不丢弃**题目计数——
 * 丢弃会让「累计答题数」与「各模块之和」对不上（教训㊼：一个数字一个事实源）。
 *
 * 断言三件事：① 脏名不得成为 byModule 键；② 计数守恒（answered 与各模块之和相等）；
 * ③ 归入可观测的 `未分类` 桶而非消失。
 * 负向验证：把白名单判据改回直取 `q.module`，本断言必须变红。
 */
test('§12 脏模块名不污染 byModule（归入未分类且计数守恒）', async () => {
  /**
   * ⚠️ 命名空间必须**每次运行都全新**：进度是按 wsKey 持久化到用户数据根的，
   * 固定 ws 名会让上一轮遗留的脏键（正是本测试第一版踩到的坑——断言读到历史 `x`）污染本轮。
   * 用时间戳派生 ws 名，测试自洽、可重复，且不依赖清理段时序。
   */
  const ws = 'PROJ_VTEST_DIRTYMOD_' + Date.now().toString(36)
  const q = await h.J(`/api/questions?module=判断推理&count=1&ws=${ws}`)
  expect(q.questions?.length).toBe(1)
  const dirty = Object.assign({}, q.questions[0], { module: 'x', stem: '脏模块名防线探针 ' + Date.now() })
  const r1 = await h.P(`/api/check?ws=${ws}`, { question: dirty, answer: dirty.correctAnswer })
  expect(r1.isCorrect).toBe(true)
  const p = await h.J(`/api/progress?ws=${ws}`)
  expect(p.byModule, 'byModule 缺失').toBeTruthy()
  expect(Object.keys(p.byModule), '脏模块名进入了 byModule').not.toContain('x')
  // 计数守恒：answered 必须等于各模块之和（否则就是静默丢弃）
  const sum = Object.values(p.byModule).reduce((s, v) => s + (v.answered || 0), 0)
  expect(sum, 'answered 与各模块之和不一致（计数被吞）').toBe(p.answered)
  expect(p.byModule['未分类'], '未归入「未分类」可观测桶').toBeTruthy()
  expect(p.byModule['未分类'].answered).toBeGreaterThanOrEqual(1)
})

/**
 * §13 历史脏数据在读取侧归一（惰性迁移，不写盘）
 *
 * 与 §12 互补：§12 管「新数据不再写脏键」，本条管「已落盘的历史脏键怎么办」。
 * 生产实测 `default-7505d64a.json` 的 byModule 含脏键 `x`（1 题），
 * 只修写入侧则老用户永远看到脏模块，且它持续参与弱点加权与智能排程。
 *
 * 断言：① 读取含脏键的进度文件后，byModule 键全部在白名单内；
 *      ② 计数守恒（融入未分类，未丢弃）；③ 读取本身不产生写盘副作用。
 */
test('§13 历史脏键在读取侧归一为未分类且计数守恒（不写盘）', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const os = await import('node:os')
  const { makeWsStore } = await import('../../dist/server/ws.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-wsnorm-'))
  const store = makeWsStore(dir)
  const ws = 'NORM_PROBE'
  // 直接构造「历史脏数据」落盘（模拟旧版本写入的结果）
  const dirty = {
    day: 1, answered: 10, correct: 6, wrong: 4, history: [],
    byModule: {
      判断推理: { answered: 8, correct: 5 },
      x: { answered: 2, correct: 1 },          // 脏键
      '随便什么': { answered: 0, correct: 1 },  // 脏键（仅 correct）
    },
  }
  const file = path.join(dir, store.wsKey(ws) + '.json')
  fs.writeFileSync(file, JSON.stringify(dirty))
  const mtimeBefore = fs.statSync(file).mtimeMs

  const p = store.loadProgress(ws)
  expect(Object.keys(p.byModule), '脏键未被归一').toEqual(expect.arrayContaining(['判断推理']))
  expect(Object.keys(p.byModule).some(k => !['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析', '未分类'].includes(k)),
    '归一后仍有白名单外的键: ' + Object.keys(p.byModule).join(',')).toBe(false)
  // 计数守恒：并入而非丢弃
  const sumA = Object.values(p.byModule).reduce((s, v) => s + (v.answered || 0), 0)
  expect(sumA, 'answered 计数被吞（未并入未分类）').toBe(10)
  expect(p.byModule['未分类'].answered).toBe(2)
  expect(p.byModule['未分类'].correct).toBe(2)
  // 读取无写盘副作用（惰性迁移：等下一次真实 save 才落盘）
  expect(fs.statSync(file).mtimeMs, '读取路径产生了写盘副作用').toBe(mtimeBefore)
  fs.rmSync(dir, { recursive: true, force: true })
})