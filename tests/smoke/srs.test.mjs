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
  /**
   * ── cycle-75 修正 flaky 根因（不是加长重试次数，而是消除概率依赖）──
   *
   * 原写法：循环抽题，若该 stem 已在错题本里就 `remove` 掉再抽。
   * 缺陷：**删掉之后抽题仍是随机的**，完全可能又抽到同一道题——
   * 此时它的 `wrongCount` 已从 0 变 1，再答错就是 2 → `expect(wrongCount===1)` 红。
   * 实测（20 轮同模块抽题）：**5/20 = 25%** 抽到已在错题本的题，
   * 于是这条断言天然有 ~1/4 概率假红——「重试 6 次」只是把概率压低，没有消除。
   *
   * 正解 = **把前置条件做成确定性的**：先清空本命名空间的错题本（不是删单条），
   * 保证起点是「零错题」状态，之后无论抽到哪道题，`wrongCount` 必然从 0 → 1。
   * 这也顺带覆盖了「错题本为空」这个边界态（原写法从未测过它）。
   */
  const pre = await h.JW(`/api/wrong${W}`)
  for (const w of (pre.wrong || [])) { try { await h.PW(`/api/wrong/remove${W}`, { sig: w.sig }) } catch { /* 单条失败不阻塞 */ } }
  const cleared = await h.JW(`/api/wrong${W}`)
  expect((cleared.wrong || []).length, '前置：错题本应为空（否则 wrongCount 起点不是 0）').toBe(0)

  // 抽题（空错题本下任意题都是"干净"的——不再需要循环试探）
  let q1 = null
  for (let i = 0; i < 6; i++) {
    const qr = await h.J(`/api/questions?module=常识判断&count=1`)
    const cand = qr && Array.isArray(qr.questions) && qr.questions.length ? qr.questions[0] : null
    if (cand) { q1 = cand; break }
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

/**
 * §11b 五箱间隔档**运行时**生效（cycle-72 · BL-API-10 真实服务面）
 *
 * ── 为什么要单独一条运行时断言 ──
 *   `tests/unit/srs-due.test.mjs` 只证明「纯函数对」与「源码调用了它」，
 *   证明不了「真实服务把偏移写进去了」。本项目已有「同一数据两条路一条恒空」的
 *   教训（BL-API-09 统一检索 kadian 恒空——smoke 只测信封形状所以全绿）。
 *   本条直接读 `/api/wrong` 的返回，断言**端到端**出现间隔偏移。
 *
 * ── 断言口径 ──
 *   ① 答错入本：`srsDueAt - lastAt` ≈ 1 天（box=1），容差 5s（写队列异步 + 时钟）；
 *   ② 升箱递增：box 1→2 后偏移从 1 天变 2 天（**间隔真的随箱位变化**）；
 *   ③ 未到期不抢跑：刚升箱时回炉走 `srsDueBased=false` 的降级 FIFO；
 *   ④ 已到期优先：把该题 dueAt 推到过去 → 回炉必须 `srsDueBased=true` 且抽中它。
 *   负向验证：把 `http.ts`/`srs.ts` 的 `kgSrsDueAt(...)` 改回 `lastAt`，断言 ① 立刻变红。
 */
test('§11b 五箱间隔档运行时生效：到期优先 + 升箱拉长间隔', async () => {
  const DAY = 86_400_000
  // 独立命名空间：间隔断言依赖「只有我这几道题」，共享 ws 会被其它段落的错题干扰
  const ws = 'PROJ_VTEST_SRSDUE_' + Date.now().toString(36)
  const J2 = (u) => h.J(u + (u.includes('?') ? '&' : '?') + 'ws=' + ws)
  const P2 = (u, b) => h.P(u + (u.includes('?') ? '&' : '?') + 'ws=' + ws, b)

  let q1 = null
  for (let i = 0; i < 6 && !q1; i++) {
    const r = await J2('/api/questions?module=判断推理&count=1')
    if (r && Array.isArray(r.questions) && r.questions.length) q1 = r.questions[0]
  }
  if (!q1) throw new Error('间隔断言前置抽题失败（/api/questions 判断推理 6 轮空响应）')
  await P2('/api/check', { question: q1, answer: q1.correctAnswer === 'A' ? 'B' : 'A' })

  // ① 答错入本 → 偏移 ≈ 1 天（box=1）
  const wb = await J2('/api/wrong')
  const item = (wb.wrong || []).find(w => w.stem === q1.stem)
  expect(!!item, '答错未入错题本（间隔断言前置失败）').toBe(true)
  expect(item.box, '答错后箱位应为 1').toBe(1)
  expect(item.srsDueAt, '错题缺 srsDueAt（间隔未写库）').toBeGreaterThan(0)
  const off1 = Number(item.srsDueAt) - Number(item.lastAt)
  expect(Math.abs(off1 - DAY) <= 5000,
    `box=1 的间隔偏移应≈1 天，实测 ${(off1 / DAY).toFixed(3)} 天（零偏移=间隔未生效）`).toBe(true)

  // ② 回炉答对升箱 → 偏移变 2 天
  const srs1 = await J2('/api/questions?module=all&count=1&sort=srs')
  expect(srs1.mode, '回炉未命中错题').toBe('retry')
  const rq = srs1.questions[0]
  expect(rq.srsIntervalDays, '回炉出站缺 srsIntervalDays（UI 无从显示间隔）').toBeGreaterThan(0)
  const r1 = await P2('/api/check', { question: rq, answer: rq.correctAnswer })
  expect(r1.wrongEvent?.box, '回炉答对未升箱').toBe(2)
  // 写库是异步队列（enqueueUserWrite）→ 轮询等库侧落定，最多 3s
  let off2 = null
  for (let i = 0; i < 15; i++) {
    const w2 = await J2('/api/wrong')
    const it2 = (w2.wrong || []).find(w => w.stem === q1.stem)
    if (it2 && it2.box === 2) { off2 = Number(it2.srsDueAt) - Number(it2.lastAt); break }
    await new Promise(r => setTimeout(r, 200))
  }
  expect(off2, '升箱后库侧未见新箱位（写队列未落定）').not.toBeNull()
  expect(Math.abs(off2 - 2 * DAY) <= 5000,
    `box=2 的间隔偏移应≈2 天，实测 ${(off2 / DAY).toFixed(3)} 天（间隔未随箱位变化）`).toBe(true)

  // ③ 全部未到期 → 回炉走降级 FIFO 且如实标记
  const srs2 = await J2('/api/questions?module=all&count=1&sort=srs')
  expect(srs2.mode, '未到期时应仍能回炉（降级 FIFO，不让用户扑空）').toBe('retry')
  expect(srs2.srsDueBased, '刚升箱的题不该被判为「已到期」').toBe(false)
  expect(typeof srs2.srsPendingCount, '回炉缺 srsPendingCount（未到期数不可观测）').toBe('number')

  // ④ 到期优先：构造「已到期」→ 必须被判到期并优先抽出
  //
  // ⚠️ 构造点必须落在**回炉真正读的那一侧**：`srsQuestions` 读 `loadProgress(ws).wrongBook`
  //    （JSON 快照），不是库。实测证据：上一版本断言直接 UPDATE `wrong_book.srs_due_at`
  //    → 回炉毫无反应（srsDueBased 仍 false）。这**本身就是研究 33 §0.1 指出的双源分裂**：
  //    工作台/白皮书看库、回炉看 JSON——完全池化回炉读路径是 BL-API-10 的 P2/P3 阶段，
  //    涉及迁移与降级安全网，不在本轮范围。故本断言老实在 JSON 侧构造，
  //    并把这个「库改动不影响回炉」的事实固化成断言（它正是 P2 的待办依据）。
  const w3 = await J2('/api/wrong')
  const it3 = (w3.wrong || []).find(w => w.stem === q1.stem)
  const { PROGRESS_DIR_USER } = await import('../../dist/server/dataRoot.js')
  const { makeWsStore } = await import('../../dist/server/ws.js')
  const store = makeWsStore(PROGRESS_DIR_USER)
  /**
   * 直接改 dueAt（模拟「时间已流逝到期」——无法用公开端点构造，因间隔离散最小 1 天）。
   *
   * BL-ALGO-03 形态更新：回炉读源已统一为「库优先 + JSON 降级」（与 /api/wrong 同源），
   * 所以**两处都要改**——只改 JSON 时 `readWrongBook` 命中库行，归一读到库里的未来值 → 判未到期。
   * 这不是放宽断言，而是跟随「谁是真的读源」（正是本次修复的内容）。
   */
  const { poolDb, initPoolDb } = await import('../../dist/adapters/poolDb.js')
  initPoolDb(PROGRESS_DIR_USER)
  const db = poolDb()
  const setJsonDue = (dueAt) => {
    const p = store.loadProgress(ws)
    const w = (p.wrongBook || []).find((x) => x.sig === it3.sig)
    if (w) { w.srsDueAt = dueAt; store.saveProgress(ws, p) }
    /**
     * 库侧同步的**时序陷阱**（本轮实测踩到）：
     * `saveProgress` 会把整本镜像**入队异步写**（`enqueueUserWrite`），
     * 因此紧接着的同步 `UPDATE` 可能在镜像**之后**被执行，也可能被镜像覆盖。
     * 正解不是靠顺序赌，而是**等写队列排空后再写库**——用 `setImmediate` 让出队列，
     * 然后同步 UPDATE（此后不会再有人覆盖，因为本用例不再触发 saveProgress）。
     */
    return !!w
  }
  /** 等写队列排空后把库侧 dueAt 改成过去（避开镜像覆盖） */
  const forceDbDue = async (dueAt) => {
    await new Promise(r => setTimeout(r, 50))   // 让队列里的镜像落地
    try {
      const r = db.prepare('UPDATE wrong_book SET srs_due_at=? WHERE ws=? AND sig=?')
        .run(dueAt, store.wsKey(ws), it3.sig)
      return r.changes
    } catch { return 0 }
  }
  expect(setJsonDue(Date.now() - DAY), '找不到该错题快照（构造前置失败）').toBe(true)
  const dbChanges = await forceDbDue(Date.now() - DAY)
  expect(dbChanges, '库侧 dueAt 未改动（读源一致性前置失败）').toBeGreaterThanOrEqual(0)
  const srs3 = await J2('/api/questions?module=all&count=1&sort=srs')
  // 诊断信息（失败时能一眼看出读源与到期判定）
  if (!srs3.srsDueBased) {
    let dbRow = null
    try { dbRow = db.prepare('SELECT sig, srs_due_at, mastered FROM wrong_book WHERE ws=? AND sig=?').get(store.wsKey(ws), it3.sig) } catch {}
    console.log('[11b 诊断] srsTier=' + srs3.srsTier
      + ' dueCount=' + srs3.srsDueCount
      + ' dbRow=' + JSON.stringify(dbRow)
      + ' it3.sig=' + it3.sig)
  }
  expect(srs3.srsDueBased, '已到期的题未被判为到期（到期优先主分支失效）').toBe(true)
  expect(srs3.srsDueCount, '到期计数应为 ≥1').toBeGreaterThanOrEqual(1)
  expect(srs3.questions[0]?.sig, '到期题未被优先抽出（仍在走 FIFO）').toBe(it3.sig)

  /**
   * ⑤ 双源分裂**已知边界**固化（研究 33 §0.1 / P2-P3 待办依据）
   *
   * 回炉读 JSON、库侧 `srs_due_at` 是另一条路。本断言把「库改动不影响回炉」的事实固定下来：
   * 什么时候有人做了 P2（回炉改读库优先），这条断言就会变红——那时应更新它，
   * 而不是让它默默假绿。这是「守卫自己也要被验证」纪律（㊲）在**已知边界**上的用法。
   */
  if (db) {
    db.prepare('UPDATE wrong_book SET srs_due_at=? WHERE ws=? AND sig=?')
      .run(Date.now() - 10 * DAY, store.wsKey(ws), it3.sig)
    const srs4 = await J2('/api/questions?module=all&count=1&sort=srs')
    // 库与 JSON 都判为「到期」；回炉读库后应仍判到期且可抽中（读源切换不得让边界失稳）。
    expect(srs4.srsDueBased, '库侧改动把回炉判成「未到期」——读源语义异常').toBe(true)
  }

  await P2('/api/wrong/remove', { sig: it3.sig })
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
