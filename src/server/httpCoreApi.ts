/**
 * server/httpCoreApi.ts —— 核心端点域（信标 / 抽题 / 判分 / 进度 / 检索 / 图 / 能力 / 白盒）
 *
 * ── 为什么整块独立成文件 ──
 *   域链（methodology→srs→history→pool→tuxing→paper→data→imgsearch）各自在自己的文件里，
 *   但域链**兜底之后**还挂着一大坨「本层自己的端点」：状态信标、抽题、判分、进度、
 *   统一检索、图谱、生命周期、能力对账、数据白盒。它们不是任何域，却占了 http.ts 的三分之一，
 *   把「装配与路由」这件真正的职责挤到了文件末尾。按职责边界切开后：
 *     http.ts         —— 装配（域工厂 / 换根重建 / 域链 / 路由装配）
 *     httpCoreApi.ts  —— 本层端点实现（本文件）
 *   改判分逻辑不再需要通读路由装配，改路由也不再经过判分代码。
 *
 * ── 依赖注入而不是 import ──
 *   本模块需要 `domains` / `kgCache` / `telemetry` 等**模块级单例**，它们随热重载换代重建。
 *   直接 import http.ts 会成循环依赖，并在 bundle 场景绑死旧代闭包
 *   （这正是 AGENTS.md「本代资源一律闭包局部变量」的同一条纪律）。
 *   故由装配点注入 getter，本模块不持有任何可变状态。
 *
 * ── 判分链路的三条写路径（不要在这里加第四条）──
 *   ① progress JSON（权威事实源，同步写 `domains.store.saveProgress`）；
 *   ② 错题本单条 upsert（库侧镜像，走 `enqueueUserWrite` 队列）；
 *   ③ study_event 流水（统计沉淀，同一队列）。
 *   ②③ 必须同队列，否则「进度镜像先跑、错题 upsert 后跑」会把行覆盖颠倒。
 */
import { join } from 'node:path'
import {
  CAPABILITIES, buildGraph, graphMetrics,
  // cycle-79 BL-API-17：consumer 词表分层的单一事实源（对账用，禁止按前缀自行解释）
  consumerLayer, SHELL_CONSUMERS,
} from '../shared/manifest.js'
import { exists, getRandomQuestions, repoStats } from '../adapters/repoData.js'
import { errFields } from '../shared/errors.js'
import { schedulePlan } from './planSchedule.js'
import { telemetrySnapshot, UNMATCHED_BUCKET } from './telemetry.js'
import {
  putStudyEvent, poolDb, poolDbReady, poolDbStatus,
  putSearchEvent, searchEventStats, enqueueUserWrite, writeQueueSnapshot,
  withWriteOwner,
} from '../adapters/poolDb.js'
import { kgSrsDueAt, kgDayKey, kgNormalizeAnswer } from '../shared/kernel.js'
import { normalizeModuleName } from '../shared/modules.js'
import { dataEventSubscribers } from './dataEvents.js'
import { upsertWrongEntry, removeWrongEntry, clearWrongBook } from './reviewStore.js'
import { allDomainStatus, ensureDomain } from './dataGate.js'
import { auditDomains } from '../shared/domains.js'
import { poolFresh } from './poolNaoku.js'
import { dataLocationReport } from './dataRoot.js'
import { makeImageSearchApi } from './imageSearchApi.js'
import { effectiveQuestionForReview } from '../adapters/questionReview.js'
import { clampInt } from './methodologySupport.js'

/** 装配期注入的依赖（一次性配置，避免模块级 import 造成循环） */
export interface CoreApiDeps {
  /** 当前代域对象（store / root / poolApi / searchRegistry / studyPlan …） */
  getDomains: () => any
  /** 统一缓存门面（domain=search 等） */
  cache: any
  /** 遥测实例 */
  telemetry: any
  /** 本代挂载起点（ms 或动态时钟）—— `uptimeSec`、遥测与 runtime 信标同口径 */
  bootTs: number | (() => number)
  /** 应用标识（信标自证身份，与 package.json name 同源） */
  appName: string
  /** 进程级迁移报告（启动执行一次，`/api/data-location` 透出） */
  migration: any
  /** 图谱快照（graphSnapshot.ts，5s TTL） */
  graphSnapshot: (wsRaw: any) => any
  /** 图查询（复用快照，纯函数查询） */
  graphQuery: (p: any, q: any, ws: any) => any
  /** 生命周期合成视图（lifecycleLog.ts） */
  lifecycleSnapshot: () => any
  /** 错题本闭环钩子（srs 域） */
  srsHooks: any
  /** 每代数据的真实状态，供 /api/status 展示后台任务与写队列健康。 */
  runtimeControl?: () => any
}

let deps: CoreApiDeps | null = null

/** 装配点调用一次（热重载新代会用自己的 domains/kgCache 重新配置） */
export function configureCoreApi(next: CoreApiDeps): void {
  deps = next
}

/** 取装配期依赖；未配置是**编程错误**（不静默降级成空响应） */
function needDeps(): CoreApiDeps {
  if (!deps) throw new Error('coreApi 未配置依赖（configureCoreApi 未调用）')
  return deps
}

/**
 * 核心端点（信标 / 抽题 / 判分 / 进度 / 图 / 能力 / 白盒）。
 *
 * v9：改为 async —— 抽题（/api/questions）与能力对账需要在池未就绪时
 * **按需摄入一次**（dataGate）。路由层统一 await，域链语义不受影响
 * （判断 undefined 前已解析，见 handleApi）。
 */
export async function coreApi(path: any, params: any, post: any, method: any, wsRaw: any, port: any) {
  // migration 经装配 getter 延迟读取：模块 mere import 不执行迁移，显式激活后 /api/data-location 才拿到真实报告。
  const { getDomains, cache: kgCache, telemetry, bootTs, appName, graphSnapshot, graphQuery, lifecycleSnapshot, srsHooks, runtimeControl } = needDeps()
  const domains = getDomains()
  const bootAt = () => typeof bootTs === 'function' ? bootTs() : bootTs
  // 每次请求进入时绑定当前数据根代；跨 await 后不读取/写入新代写队列。
  const writeLatest = (job: () => void) => {
    const owner = domains?.writeOwner
    if (owner === undefined) enqueueUserWrite(job)
    else withWriteOwner(owner, () => enqueueUserWrite(job))
  }
  if (path === '/api/status') {
    const rs = repoStats(domains.root)
    const p = domains.store.loadProgress(wsRaw || undefined)
    /**
     * v9 修正：`version` 必须透出（`StatusResponse` 类型声明它是必填，而实现此前没返回
     * → 类型与实现漂移，外部探针读到 undefined 只能当成「版本未知」）。
     * 版本号从 `CAPABILITIES.plugin.version` 取（版本三锚点守卫只认这一处事实源）。
     * `port`：同源路由下请求不带端口语义 → 传 0 表示「本次不是独立端口通道」，
     * 由独立端口的调用点传入真实端口（客户端只用 `app` 做通道识别，不依赖 port 判真伪）。
     */
    return {
      app: appName,
      version: CAPABILITIES.plugin.version,
      port: Number(port) || 0,
      pid: process.pid,
      uptimeSec: Math.max(0, Math.round((Date.now() - bootAt()) / 1000)),
      repos: rs,
      repoRoot: domains.root,
      /**
       * cycle-35（R29 陈旧判据）：`db` 曾探测 `<数据根>/GongkaoNaoku/kaogong.db`——那是 v9
       * 统一存储**之前**的遗留投影库，运行期早已不再读它。结果：池 87k 题已就绪时
       * `/api/status.db` 仍恒为 false（实测 port 8400 上 `db:false` 而 `/api/pool/health.available:true`），
       * 任何以它为「数据库可用」判据的消费方都会得到相反结论（v1.8 遥测假阳性同族）。
       * 正解 = 判据指向**真实运行期数据源**（统一池），并透出 `dbKind` 明示是哪一个库；
       * 遗留探测值保留在 `legacyNaokuDb` 字段里（只读事实，不再参与任何判据）。
       */
      db: poolDbReady(),
      dbKind: 'kaogong-pool',
      dbPath: poolDbStatus().path,
      legacyNaokuDb: exists(join(domains.root, 'GongkaoNaoku', 'kaogong.db')),
      /**
       * cycle-74 BL-PERF-06：用户态写队列运行态（白盒/探针可见）。
       *
       * 此前 `writeQueueDepth()` 存在但**全仓零消费方**，且三条静默路径
       * （单条写失败 / 队列溢出丢弃 / 入队失败）都没有计数 → 「错题写不进库」
       * 这类故障对用户和白盒都不可见（研究 33 §4.2 明确要求先补可观测）。
       * 现在透出 `{enqueued, done, failed, dropped, depth, healthy, degradedReason}`：
       * 判定语义集中在本字段，消费方（面板/工具/测试）只读不算。
       */
      writeQueue: writeQueueSnapshot(),
      maintenance: runtimeControl?.() || null,
      ws: domains.store.wsKey(wsRaw),
      progress: { day: p.day, answered: p.answered, correct: p.correct, wrong: p.wrong, rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0 },
    }
  }
  if (path === '/api/questions' && method === 'GET') {
    // v9：唯一取题入口（统一池）。池未就绪时**按需摄入一次**再重试——
    // 这是「装上题库即可用」的关键：用户不需要先手动点「重建」。
    // ⚠️ 兼容硬约束：响应形状零变化（options/correctAnswer/stem 的 kgimg:// 占位全保留）。
    const mod = params.get('module') || '判断推理'
    const cnt = parseInt(params.get('count') || params.get('limit') || '1')
    // HTTP 兼容练题路径经受管只读 worker；直调 getRandomQuestions 同步映射保留，不复制算法。
    const sampleFresh = async () => {
      if (domains.poolApi && typeof domains.poolApi.readSampleCompat === 'function') {
        return await domains.poolApi.readSampleCompat({ module: mod, count: cnt })
      }
      return getRandomQuestions(domains.root, mod, cnt, domains.poolApi)
    }
    let out = await sampleFresh()
    if (out && out.error) {
      const g = await ensureDomain('question', domains.dataCtx)
      if (g.ready) out = await sampleFresh()
      if (out && out.error) return { ...out, questions: [], ingesting: !!g.ingesting, hint: g.hint || out.error }
    }
    return out
  }
  if (path === '/api/check' && method === 'POST') {
    const rawQ = post && post.question
    if (!rawQ || typeof rawQ !== 'object') return { error: '缺少题目对象（需含 correctAnswer）', ...errFields('QUESTION_MISSING', '从刷题页或题库详情进入可自动带上题目') }
    // 判分权威优先：同一题的旧页面/JSON 快照或错题回放可能仍带旧答案。
    const q: any = effectiveQuestionForReview(poolDb(), rawQ)
    if (!q.correctAnswer) return { error: '缺少题目对象（需含 correctAnswer）', ...errFields('QUESTION_MISSING', '从刷题页或题库详情进入可自动带上题目') }
    const answer = kgNormalizeAnswer(post.answer)
    const isCorrect = answer !== '' && answer === kgNormalizeAnswer(q.correctAnswer)
    const progress = domains.store.loadProgress(wsRaw || undefined)
    // BL-DATA-04：label 有界（sec-audit 实测 900KB label 使 progress.json 91KB→1.09MB，
    // 而每次判分都整文件重写 → 写放大 + 环形/快照全部被拖累）。标签是短显示名，64 字符足够。
    if (post.label && !progress.label) progress.label = String(post.label).slice(0, 64)
    progress.answered++
    if (isCorrect) progress.correct++; else progress.wrong++
    progress.byModule = progress.byModule || {}
    /**
     * cycle-36（数据完整性修复）：模块名必须落白名单，否则任意字符串都会成为
     * `byModule` 的永久键。生产实测混入过脏键 `x`（1 题）——它会出现在掌握度面板、
     * 参与弱点加权抽样（`moduleWeakness`）、并被智能排程当作真实模块。
     * 成因：旧实现直接 `byModule[q.module]`，无任何校验；任何客户端构造的
     * `/api/check` 请求（含早期测试脚本）都能写入。
     * 修法：非法模块名归入显式 `未分类` 桶（可观测、可统计），绝不静默丢弃题目计数
     * ——丢弃会让「累计答题数」与「各模块之和」对不上（教训㊼ 同源：一个数字一个事实源）。
     */
    /**
     * cycle-73 BL-API-13：模块名归一改调 `shared/modules.normalizeModuleName`。
     * 此前判据是 `(XINGCE_MODULES as any)[q.module] ? q.module : '未分类'`——
     * 依赖 adapter 的「模块→目录」表作白名单，而读取侧（`ws.ts`）另有一份手写 Set。
     * 两份白名单一旦不同步就静默错位；现在两侧同一函数（单一事实源）。
     */
    const qModule = normalizeModuleName(q.module)
    const mb = (progress.byModule[qModule] = progress.byModule[qModule] || { answered: 0, correct: 0 })
    mb.answered++
    if (isCorrect) mb.correct++
    progress.history = progress.history || []
    progress.history.push({ date: kgDayKey(new Date()), module: qModule, type: q.type, userAnswer: answer, correctAnswer: q.correctAnswer, isCorrect })
    if (progress.history.length > 500) progress.history = progress.history.slice(-500)
    // 错题本闭环钩子（srs 域）：答错收集降箱；回炉答对升箱判掌握
    let wrongEvent: any = null
    if (!isCorrect) wrongEvent = { type: 'collected', sig: srsHooks.upsertWrong(progress, { ...q, userAnswer: answer }) }
    else if (q.fromWrongBook) {
      const item = srsHooks.resolveRetry(progress, q)
      if (item) wrongEvent = { type: item.mastered ? 'mastered' : 'promoted', sig: item.sig, box: item.box, consecutive: item.consecutive }
    }
    domains.store.saveProgress(wsRaw, progress)
    // 在线答错触发 300 容量淘汰时，被淘汰条目已离开 JSON 权威集合；显式删除库行，
    // 复用 writeLatest 排在本轮 saveProgress 镜像之后，避免库优先读让它“删了又回来”。
    try {
      const dropped = srsHooks.droppedSigsOf(progress)
      if (dropped.length) {
        const wsKey = domains.store.wsKey(wsRaw)
        const kept = srsHooks.keptSigsOf ? srsHooks.keptSigsOf(progress) : []
        writeLatest(() => {
          for (const s of dropped) removeWrongEntry(wsKey, s)
          if (kept.length) {
            try {
              const db = poolDb()
              if (db) {
                const rows = db.prepare('SELECT sig FROM wrong_book WHERE ws=?').all(wsKey)
                for (const row of rows) if (!kept.includes(String(row.sig))) removeWrongEntry(wsKey, String(row.sig))
              }
            } catch { /* 尽力而为；JSON 已是权威 */ }
          }
        })
      }
    } catch { /* 库侧清理尽力而为；JSON 已按权威裁剪 */ }
    /**
     * v9：错题本**库侧同步写**（单条 upsert）。
     *
     * 为什么必须在这里写：v9 起 `/api/wrong` 读路径**库优先**——若判分只改 JSON，
     * 用户答错后进错题本会看到「刚才那道错题不见了」（库里有旧行/无此行），
     * 这是比「读慢」严重得多的一致性问题。单条 upsert 而非整本替换，
     * 避免并发判分互相覆盖（SRS 真相是每题一行）。
     */
    try {
      const wsKey = domains.store.wsKey(wsRaw)
      if (wrongEvent && (wrongEvent.type === 'collected' || wrongEvent.type === 'promoted' || wrongEvent.type === 'mastered')) {
        const entry = (progress.wrongBook || []).find((w: any) => w.sig === wrongEvent.sig)
        if (entry) {
          /**
           * v9-b：改为**入队异步写**（不阻塞请求栈）。
           * 理由：重建时 worker 持写锁，同步 upsert 会让判分请求在 busy_timeout 里排队
           * （实测整条链被拖到秒级）。错题 upsert 是可重放的镜像写入，放后台安全。
           * ⚠️ 顺序保证：紧随其后的 saveProgress 镜像也在**同一队列**里，
           * 因此不会出现「进度镜像先跑、错题 upsert 后跑」导致的行覆盖颠倒。
           */
          writeLatest(() => {
            try {
              upsertWrongEntry(wsKey, {
                ...entry,
                canonicalId: String((q as any).id || '').startsWith('q:') ? String((q as any).id) : (entry.canonicalId || ''),
                kadian: (q as any).dims && (q as any).dims.kadian,
                dims: (q as any).dims,
                lastResult: isCorrect ? 'right' : 'wrong',
                /**
                 * cycle-72 BL-API-10：`srs_due_at` 必须按**箱位间隔**算，不能再恒等于 lastAt。
                 *
                 * 收敛前这里写的是 `Number(entry.lastAt || Date.now())`——零偏移。
                 * 后果链：五箱间隔（1/2/3/7/15 天）在库侧从未物化 →
                 * `ix_wb_srs(ws,mastered,srs_due_at)` 索引建好即空转 →
                 * 回炉只能靠 lastAt FIFO。也就是说「升箱」只改了 UI 上的一个数字，
                 * 用户答对到第 5 箱后，下一轮照样立刻见到这题。
                 *
                 * 间隔函数在内核（`kgSrsDueAt`），与 `srs.ts` 的两处箱位迁移同源：
                 * 快照（JSON）、单条 upsert（库）、整本镜像（库）三个写口**同一公式**，
                 * 消除研究 33 §4.2 指出的「两种语义混用、顺序依赖」隐患——
                 * 顺序无关且幂等收敛（同 (lastAt,box) 必得同一 due）。
                 */
                srsDueAt: kgSrsDueAt(Number(entry.lastAt || Date.now()), entry.box),
                firstAt: entry.firstAt || Number(entry.lastAt || Date.now()),
                lapses: isCorrect ? entry.lapses || 0 : Number(entry.lapses || 0) + 1,
              })
            } catch { /* 单次镜像失败静默 */ }
          })
        }
      }
    } catch { /* 库写失败不影响判分返回（JSON 仍是兼容写回） */ }
    // cycle-38 阶段 2（研究 15 C7）：学习事件**双写**——progress json 仍是统计/错题本
    // 的权威事实源（读路径零改动），study_event 只沉淀事件流水（阶段 3 按 kadian
    // 诊断的原料）。写失败静默（流水丢失不影响判分主链路）。
    try {
      const ev = {
        ws: domains.store.wsKey(wsRaw),
        qid: String((q as any).qid || ''),
        canonicalId: String((q as any).id || '').startsWith('q:') ? String((q as any).id) : '',
        module: String(q.module || ''),
        kadian: String((q as any).dims && (q as any).dims.kadian || ''),
        action: isCorrect ? (wrongEvent && wrongEvent.type === 'mastered' ? 'mastered' : wrongEvent && wrongEvent.type === 'promoted' ? 'promoted' : 'answer') : (wrongEvent ? 'collected' : 'wrong'),
        userAnswer: answer,
        correctAnswer: String(q.correctAnswer || ''),
        isCorrect,
        box: wrongEvent && wrongEvent.box != null ? Number(wrongEvent.box) : null,
        consecutive: wrongEvent && wrongEvent.consecutive != null ? Number(wrongEvent.consecutive) : null,
      }
      // v9-b：流水走写队列（判分是核心路径，不该为一条统计 INSERT 在写锁上排队）
      writeLatest(() => { try { putStudyEvent(poolDb(), ev) } catch { /* 单条静默 */ } })
    } catch { /* 流水写失败不影响判分返回 */ }
    return { isCorrect, correctAnswer: q.correctAnswer, analysis: q.analysis, wrongEvent, progress: { answered: progress.answered, correct: progress.correct, wrong: progress.wrong, rate: Math.round(progress.correct / progress.answered * 100) } }
  }
  if (path === '/api/progress' && method === 'GET') {
    const p = domains.store.loadProgress(wsRaw || undefined)
    return { ...p, ws: domains.store.wsKey(wsRaw), rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0 }
  }
  if (path === '/api/progress' && method === 'POST') {
    const p = domains.store.loadProgress(wsRaw || undefined)
    if (post.day) p.day = Math.max(1, Math.min(30, post.day))
    // BL-DATA-04：同 /api/check —— label 必须截断（见上方注释；此处是唯一另一条写入口）
    if (post.label) p.label = String(post.label).slice(0, 64)
    if (post.reset) { p.answered = 0; p.correct = 0; p.wrong = 0; p.history = []; p.byModule = {}; p.wrongBook = [] }
    domains.store.saveProgress(wsRaw, p)
    // reset 是显式清空（不是旧快照缺席）：库侧镜像现在纯增量，必须显式删掉被重置的错题，
    // 否则 /api/wrong 库优先仍会返回旧行，而 /api/stats 读取 JSON 却显示 0，两套读口径分裂。
    if (post.reset) {
      try {
        const wsKey = domains.store.wsKey(wsRaw)
        writeLatest(() => { clearWrongBook(wsKey) })
      } catch { /* JSON 已重置；库清理失败由写队列状态可观测 */ }
    }
    return { ...p, ws: domains.store.wsKey(wsRaw), rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0 }
  }
  // cycle-60 统一检索层：单一入口 + 统一信封；provider 从 manifest 声明派生，旧五端点零删改
  // v9：① 支持 providers=a,b,c 聚合检索（交替合并，保留各组原序，不跨源比分数）；
  //     ② 走统一缓存层（domain=search，键含 ws/root/query/provider/limit）；
  //     ③ 每次调用记检索流水（search_event 表）——「哪个 provider 常空/慢」是可观测事实。
  if (path === '/api/search/unified' && method === 'GET') {
    // BL-API-28：provider 列表去重并保持顺序；未指定 = 全部已注册源（不再静默回落只查 pool）。
    // 兼容既有单源扁平信封：仅一个有效 provider 时仍走 search()；多源走 searchMany 聚合去重。
    const rawIds = params.get('providers') || params.get('provider') || ''
    const requestedIds = String(rawIds).split(',').map((s: string) => s.trim()).filter(Boolean)
    const ids = [...new Set(requestedIds)]
    if (!ids.length) ids.push(...domains.searchRegistry.ids())
    const q = params.get('q') || ''
    // BL-API-28：limit 边界统一夹紧（默认 20，范围 1–50）；非法/NaN/0/负数/超大值不得透传。
    const limit = clampInt(params.get('limit'), 20, 1, 50)
    const wsKey = domains.store.wsKey(wsRaw)
    const cacheDims = { domain: 'search', ws: wsKey, root: domains.root, params: { ids: ids.join(','), q, limit, repo: params.get('repo') || '', module: params.get('module') || '' } }
    const hit = kgCache.get(cacheDims)
    if (hit) return { ...hit, cached: true }
    const t0 = Date.now()
    const out = ids.length > 1
      ? await domains.searchRegistry.searchMany(ids, q, { limit, ws: wsKey, repo: params.get('repo') || undefined, module: params.get('module') || undefined })
      : await domains.searchRegistry.search(ids[0] || 'pool', q, { limit, ws: wsKey, repo: params.get('repo') || undefined, module: params.get('module') || undefined })
    const tookMs = Date.now() - t0
    // 检索流水：按 provider 逐一记（聚合检索时每组都记一条，白盒才能按 provider 归因）
    try {
      for (const id of ids) {
        const grp = (out as any).groups && (out as any).groups.find((g: any) => g.provider === id)
        const rec = { ws: wsKey, provider: id, query: q, total: grp ? grp.total : (out as any).total, tookMs: grp && grp.took != null ? grp.took : tookMs }
        // v9-b：流水走写队列（检索是高频读路径，不应为一条统计 INSERT 阻塞）
        writeLatest(() => { try { putSearchEvent(poolDb(), rec) } catch { /* 单条静默 */ } })
      }
    } catch { /* 流水写失败不影响检索返回 */ }
    /**
     * ⚠️ v9 纪律：**空结果不缓存**。
     * 空结果有两种成因：① 确实没有命中；② 该域数据尚未入库（首次访问，正在按需摄入）。
     * 若把 ② 也缓存，用户装好题库后 30s 内仍然搜不到东西——「缓存了一个错误的前提」。
     * 正解：只缓存非空信封；空信封每次都实查（成本低：FTS 空表查询 <1ms）。
     */
    if ((out as any).total > 0) kgCache.set(cacheDims, out)
    return out
  }
  // cycle-60 检索注册表白盒：ids 必须与 manifest 声明检索端点同源（对账口径）
  // v9：+ 域归属 + 依赖池标记（前端选择器与「先装哪个题库」引导用）
  //     + 检索流水聚合（provider 维度调用数/空命中率/平均耗时）
  if (path === '/api/search/providers' && method === 'GET') {
    return {
      providers: domains.searchRegistry.ids(),
      list: domains.searchRegistry.list(),
      stats: (() => { try { return searchEventStats(poolDb()) } catch { return [] } })(),
    }
  }
  if (path === '/api/graph') return graphSnapshot(wsRaw)
  // cycle-30（T-027 清偿）：学习计划智能排程——计划结构 + 作答画像 + 错题积压 →
  // 每日侧重标注 + 题量分配（纯函数；错误收敛 {error} 200，不冒泡）
  if (path === '/api/plan/schedule') {
    const plan = domains.studyPlan('all')
    const p = domains.store.loadProgress(wsRaw || undefined)
    return schedulePlan(plan, p.byModule, p.wrongBook)
  }
  // v1.8 图查询三端点（未知节点 → {error} 且 200，不让异常冒泡）
  if (path === '/api/graph/neighborhood' || path === '/api/graph/path' || path === '/api/graph/impact') {
    return graphQuery(path, params, wsRaw)
  }
  if (path === '/api/lifecycle') return lifecycleSnapshot()
  if (path === '/api/telemetry') return telemetrySnapshot(telemetry, CAPABILITIES.endpoints.length, bootAt())
  /**
   * cycle-61 v9：统一缓存白盒——「缓存到底有没有用」的机器证据。
   * 透出每域命中率（未访问域为 null，不臆造 0%）、快照清单（含构建时刻）、
   * 失效级联图（改什么会连带清什么，架构事实可观测）与策略（TTL/槽位上限）。
   */
  if (path === '/api/cache') {
    // 订阅者清单也透出（「哪些模块有自己的本地快照」是架构事实，便于排查陈旧数据）
    const st = kgCache.stats()
    return { ...st, subscribers: dataEventSubscribers() }
  }
  if (path === '/api/capabilities') {
    const tel = telemetrySnapshot(telemetry, CAPABILITIES.endpoints.length, bootAt())
    // cycle-19 旅程修正：对账消费集排除 UI 壳路径与聚合桶——「/」「/index.html」是页面壳
    // 而非能力端点，混进对账会成假漂移（missingProducers 误报「/」，沙箱实证）。
    const consumed = new Set(Object.keys(tel.endpoints).filter((p: string) => p !== '/' && p !== '/index.html' && p !== UNMATCHED_BUCKET))
    const declared = new Set(CAPABILITIES.endpoints.map((e: any) => e.path))
    // 静态对账：以「不含运行时数据的纯声明图」求入度，孤儿=声明了却无人指向
    const staticGraph = buildGraph({ capabilities: CAPABILITIES })
    const sm = graphMetrics(staticGraph.nodes, staticGraph.edges)
    const reconciliation = {
      orphanEndpoints: sm.orphans.filter((id: string) => id.startsWith('endpoint:')).map((id: string) => id.slice(9)),
      orphanViews: sm.orphans.filter((id: string) => id.startsWith('view:')).map((id: string) => id.slice(5)),
      // 运行态对账：声明了但从未被触达 / 被触达但未声明（能力矩阵漂移信号）
      unconsumedEndpoints: CAPABILITIES.endpoints.filter((e: any) => !consumed.has(e.path)).map((e: any) => e.path),
      missingProducers: [...consumed].filter((p: any) => !declared.has(p)).sort(),
      /**
       * cycle-79 BL-API-17：**consumer 词表漂移对账**（此前无此维度）。
       *
       * ── 为什么需要 ──
       *   `consumers` 是自由字符串，判据若只按前缀猜就会得出相反结论：
       *   审计按「`ui:*` 必须在 views 里」一刀切 → 把 `ui:header` 判成
       *   「视图不存在」，报「9 处 consumers 假声明」；而真实语义是 shell 层
       *   （面板头渲染 app/version，不注册为视图）——`guards.test.mjs` 的
       *   C70-CONS-01 注释里其实写对了，但对账逻辑读不到注释。
       *
       *   现在走 `consumerLayer()`（`shared/manifest.ts` 的单一事实源）：
       *   view/shell/tool/client 四类合法，只有 `unknown` 才是真漂移。
       *   白盒据此能分辨「声明错」与「声明对但判据太粗」。
       */
      unknownConsumers: (() => {
        const bad: Array<{ path: string, consumer: string }> = []
        for (const e of CAPABILITIES.endpoints) {
          for (const c of (e.consumers || [])) {
            if (consumerLayer(c) === 'unknown') bad.push({ path: e.path, consumer: String(c) })
          }
        }
        return bad
      })(),
      /** shell 层 consumer 实清单（口径透明：这类 "ui:*" 有意不在 views 里） */
      shellConsumers: SHELL_CONSUMERS.slice(),
    }
    return {
      ...CAPABILITIES,
      runtime: { consumedEndpoints: [...consumed], coverage: tel.coverage, uptimeSec: tel.uptimeSec },
      orphans: CAPABILITIES.endpoints.filter((e: any) => !consumed.has(e.path)).map((e: any) => e.path),
      reconciliation,
      lifecycle: lifecycleSnapshot(),
    }
  }
  if (path === '/api/workspaces') return { workspaces: domains.store.listWorkspaces() }
  // cycle-21（issue #2）：数据位置白盒——位置/来源/迁移状态/包内残留一次透出
  if (path === '/api/data-location') return { ...dataLocationReport(), migration: needDeps().migration }
  /**
   * cycle-61 v9：统一数据层白盒——**域就绪矩阵**是「数据在哪、哪个域没入库」的唯一事实源。
   * 每个域透出：就绪谓词实测值（表/条件/行数）+ 缺哪个源 + 归属视图 + 可操作提示。
   * 纪律：只读、不触发摄入（白盒查询不得有副作用——否则打开面板会偷偷重建库）。
   */
  if (path === '/api/data-domains') {
    // HTTP 装配的 poolApi 提供受管快照：主线程不跑整库质量/域就绪 COUNT；运行态摄入标志实时叠加。
    // 直接构造 domains（没有 poolApi）的旧单元测试仍在同源函数上同步计算，不假报未就绪。
    const reader = domains && domains.poolApi
    if (reader && typeof reader.dataDomainsRead === 'function') return await reader.dataDomainsRead()
    const list = allDomainStatus()
    const problems = auditDomains()
    const quality = (() => { try { return poolFresh(poolDb()) } catch { return false } })()
    const pending = list.filter((d: any) => !d.ready)
    return {
      domains: list,
      contracts: { problems, consistent: problems.length === 0 },
      quality: { fresh: quality, hint: quality ? null : '统一池数据为旧版本（cf 污染/低 schema/图推覆盖不足）——建议在「🗄️ 统一题库」重建' },
      pending: pending.filter((d: any) => !d.ingesting).map((d: any) => ({ id: d.id, label: d.label, sources: d.sources })),
      ingesting: pending.filter((d: any) => d.ingesting).map((d: any) => ({ id: d.id, label: d.label, sources: d.sources })),
      ready: list.filter((d: any) => d.ready).length,
      total: list.length,
    }
  }
  // cycle-76 BL-ERR-01：追加错误码（可编程判定「路径不存在」）；error 文案保持不变
  return { error: `Unknown API: ${path}`, ...errFields('UNKNOWN_API', '检查端点路径是否在 manifest 中声明') }
}

/**
 * 图片搜题域工厂（阶段 4 / issue #4）。
 *
 * 为什么放在本模块而不在 http.ts：它需要 `aiBridge`（热重载换代清空的模块级单例）
 * 与 `domains.searchRegistry`，两者都是装配期上下文；放在端点实现旁边，
 * 「这个域依赖什么」就不用跨文件猜了。
 */
export function makeImgSearchDomain(aiBridge: any, domains: any, signal?: AbortSignal) {
  return makeImageSearchApi(aiBridge, {
    search: (query: any, opts: any) => domains.searchRegistry.searchMany(
      opts.provider ? [opts.provider] : [], query,
      { limit: opts.limit, ws: opts.ws },
    ),
    signal,
  })
}
