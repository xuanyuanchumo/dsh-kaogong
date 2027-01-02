/**
 * server/poolApi.ts — 统一题目池 API（cycle-34 阶段 1 · K-3）
 *
 * 端点（设计 §9c.4 八端点）：
 *   GET  /api/pool/status          库状态/构建时间/各源覆盖/关系边数
 *   GET  /api/pool/questions       多源分层抽题（source/module/kadian/count）
 *   GET  /api/pool/search          跨源统一检索（FTS5 trigram + 跨源聚合去重）
 *   GET  /api/pool/question/:id    单题聚合视图（一份题干 + N 处出处 + 关系邻居）
 *   GET  /api/pool/relations       关系查询（rel_type/src/dst 过滤）
 *   GET  /api/pool/graph           关系子图（知识点/同题/同材料的邻域）
 *   POST /api/pool/rebuild         增量重建（按 source content_hash 判定）
 *   POST /api/pool/review          人工校验写入（承接 review 语义）
 *
 * ── 域链位置（研究 15 §2.3）──
 *   插在 `historyApi` 之后、`tuxingApi` 之前——`/api/pool/*` 前缀独立无冲突风险，
 *   但排在前面可让「统一池」在语义上先于各专项域被命中（改朝不加夕）。
 *
 * ── 兼容硬约束 ──
 *   既有端点字段零删改；新能力全部走 `/api/pool/*`。
 *   任何异常收敛为 `{ error }`（HTTP 200），绝不向路由层冒泡（崩溃安全纪律）。
 */
import { poolDb, poolDbStatus, poolStats, poolDbBytes, getMeta, getCachedStats, invalidateStatsCache, studyEventStats, POOL_TABLES, POOL_SCHEMA_VERSION, setRebuilding, withReadConnAsync, isRebuilding } from '../adapters/poolDb.js'
// v9：抽题配额与加权抽样收敛到内核（唯一事实源，srs 与本域共用）
// cycle-76 BL-ERR-01：统一错误码（rror/hint 文案不变，只追加可编程字段）
import { errFields } from '../shared/errors.js'
import { saveQuestionReview, normalizeReviewedAnswer } from '../adapters/questionReview.js'
// v9-b：重建改由 worker 线程执行（主线程零阻塞）——本文件不再直接调用 rebuildPool/incrementalRebuild
import { registrySnapshot } from '../adapters/poolIngest.js'
import { poolHealth, REL_TYPE_META } from './poolObservability.js'
import { getPoolSnapshot } from './poolSnapshot.js'
/**
 * 深度题库读层（cycle-62 收敛）：`/api/naoku/*` 退役后，其 3 个「池没有等价能力」
 * 的语义（考点清单 / 按考点反查 / 考点→试卷反查）在 poolApi 内直接复用本读层。
 * 读层是**无状态池查询**（每次调用现查 poolDb），实例化成本可忽略。
 */
import { makePoolNaokuReader } from './poolNaoku.js'
// 取题主查询面（按职责拆出，见 poolQuestions.ts 头注释）
import { handlePoolQuestions, weaknessOf, weightedPick } from './poolQuestions.js'
import { allDomainStatus, withDomainRuntime } from './dataGate.js'
import { handlePoolSearch } from './poolSearch.js'
// 重建作业编排 + Worker 执行 + 轮询（态与读写它的代码必须同文件，见 poolRebuild.ts 头注释）
import { handlePoolRebuild, handlePoolRebuildStatus, shutdownPoolRebuild, resetPoolRebuildHistory, rebuildStatusSnapshot } from './poolRebuild.js'
// ── BL-SPLIT-03（AUDIT-03）：纯投影族与抽题器已外提，本文件保留同名再导出（消费方零改动）──
import { questionToLegacyRow, poolRowToQuestion, poolQuestionDetail, normalizeOptions } from './poolProjection.js'
import { makePoolSampler } from './poolSample.js'
import { makePoolReadJobs } from './poolReadJobs.js'
import { projectSampleQuestions } from '../adapters/repoData.js'
export { poolRowToQuestion, poolQuestionDetail, normalizeOptions }


/**
 * 抽题权重：复用 kernel 弱点公式（cycle-50 收敛）。
 * 无数据先验 rate=0（新模块优先，与排程同）——由 moduleRate() 显式返回 0，此处不内置。
 */
export function makePoolApi({ repoRoot, dataDir, store, onDataChanged }: any) {
  const shutdown = new AbortController()
  let disposed = false
  let closing: Promise<{ timedOut: boolean }> | null = null
  // 本代受管只读任务：每请求自有 worker/只读SQLite，关闭时取消并等待真实退出。
  let readJobs: ReturnType<typeof makePoolReadJobs> | null = null
  const jobsOf = () => (readJobs ??= makePoolReadJobs({ getDb: poolDb, getDbPath: () => String(poolDbStatus().path || '') }))
  /**
   * v9：数据变更广播（唯一失效触发点）。
   * 重建 / 人工校验写入后调用——缓存门面会沿失效图级联清掉图谱/检索/域矩阵等派生缓存，
   * 各模块本地快照（统计/材料组索引）经订阅者一并清理。
   * 缺失钩子时静默降级（独立构造/单测场景不需要缓存联动）。
   */
  const broadcast = (entity: string, reason: string) => {
    try { if (typeof onDataChanged === 'function') onDataChanged(entity, reason) } catch { /* 失效失败降级为下次重算 */ }
  }
  const { loadProgress } = store

  /** 深度题库读层实例（3 个 kadian 语义端点用；无状态，见顶部 import 注释） */
  const poolNaokuReader = makePoolNaokuReader()

  /**
   * 给 /api/questions（兼容练题/SRS）使用的异步只读入口。
   * 结果投影复用 repoData.projectSampleQuestions，worker 内部复用同一 makePoolSampler 与 makeSrsApi，
   * 不建立第二套算法；同步 sampleQuestions/detailBatch 保留给直调与旧单测。
   */
  const readSampleCompat = async (args: { module?: string, count?: number }): Promise<any> => {
    const r = await jobsOf().run('sample', { module: args.module ?? 'all', count: Number(args.count) || 1 })
    if (!r.ok) return { error: r.error || '统一池只读任务失败', ready: false, ...(r.retryable ? { retryable: true } : {}) }
    return projectSampleQuestions(r.result)
  }
  /**
   * 统一池抽题：URL 参数在主线程解析，权重/SQL/投影在受管只读 worker 执行。
   * 未就绪/无匹配仍走原 handlePoolQuestions 返回码和业务空集，不将业务响应误报成线程故障。
   */
  const poolQuestionsAsync = async (params: URLSearchParams, wsRaw: any): Promise<any> => {
    const db = requireDb()
    if (!db) {
      return handlePoolQuestions({ requireDb, loadProgress, questionToLegacyRow, poolQuestionDetail, weaknessOf, weightedPick }, { params, wsRaw })
    }
    const names = ['source', 'module', 'kadian', 'category', 'has', 'count', 'limit']
    const plain: Record<string, string> = {}
    for (const key of names) { const value = params.get(key); if (value != null) plain[key] = value }
    // 权重只读 progress.byModule；DB 已由 worker 自带连接打开，不需要传任何写能力或句柄。
    const prog = loadProgress(wsRaw)
    const r = await jobsOf().run('poolQuestions', { params: plain, wsKey: String(wsRaw ?? 'default'), progress: { byModule: (prog && prog.byModule) || {} } })
    if (!r.ok) return { questions: [], count: 0, fallback: true, error: r.error || '统一池抽题只读任务失败', retryable: true, ...(r.aborted ? { aborted: true } : {}) }
    return r.result
  }
  /** 迁移诊断聚合（模块 GROUP BY/COUNT + 台账）在受管只读 worker；不缓存、非写路径。 */
  const migrationAsync = async (): Promise<any> => {
    if (!requireDb()) return { error: '统一池未就绪', code: 'POOL_NOT_READY', retryable: true, hint: '在「统一题库」视图点「重建」' }
    const r = await jobsOf().run('poolMigration', {})
    if (!r.ok) return { error: '迁移只读快照暂不可用：' + (r.error || '读取线程未返回结果'), retryable: true, ...(r.aborted ? { aborted: true } : {}) }
    return r.result
  }
  /** 统一池关键词检索（FTS/LIKE）在受管只读 worker；直调 handlePoolSearch 仍可用作同步旧入口。 */
  const searchAsync = async (params: URLSearchParams): Promise<any> => {
    const db = requireDb()
    if (!db) return handlePoolSearch({ requireDb, isRebuilding, withReadConnAsync, errFields }, { params })
    const plain: Record<string, string> = {}
    for (const key of ['q', 'limit']) { const value = params.get(key); if (value != null) plain[key] = value }
    const r = await jobsOf().run('poolSearch', { params: plain })
    if (!r.ok) return { results: [], count: 0, error: '检索只读快照暂不可用：' + (r.error || '读取线程未返回结果'), degraded: 'unavailable', retryable: true, ...(r.aborted ? { aborted: true } : {}) }
    return r.result
  }
  /** 补录搜索在受管只读 worker 内执行（三段式 FTS/LIKE 不再阻塞主线程）。 */
  const historySearchAsync = async (args: { q: string, module: string, limit: number }): Promise<any> => {
    if (!requireDb()) return { ok: false, notReady: true }
    const r = await jobsOf().run('historySearch', { q: String(args.q || ''), module: String(args.module || ''), limit: Number(args.limit) || 12 })
    if (!r.ok) return { ok: false, error: r.error || '补录检索只读任务失败', retryable: true, ...(r.aborted ? { aborted: true } : {}) }
    return { ok: true, result: r.result }
  }
  /** 数据域白盒的数据库快照在受管只读 worker；主线程只叠加此刻 ingestion gate/冷却状态。 */
  const dataDomainsRead = async (): Promise<any> => {
    if (!requireDb()) return { error: '统一池未就绪', ready: false, stats: null }
    const r = await jobsOf().run('dataDomains', {})
    if (!r.ok) return { error: '数据域只读快照暂不可用：' + (r.error || '读取线程未返回结果'), retryable: true, ...(r.aborted ? { aborted: true } : {}) }
    // 运行态在响应前叠加，不能让已交付的快照锁住 ingesting=true/false。
    const runtime = new Map(allDomainStatus(null, true).map((d: any) => [d.id, d.ingesting]))
    const list = (r.result.domains || []).map((d: any) => ({ ...d, ingesting: runtime.get(d.id) === true }))
    return withDomainRuntime(r.result, list)
  }
  /** SRS 队列在 worker 选到期题；错题写状态仍由既有 saveProgress 在 check/答对答错路径完成。 */
  const srsQuestionsAsync = async (args: { wsKey?: string, progress?: any, moduleName?: string, count?: number }): Promise<any> => {
    const r = await jobsOf().run('srs', args)
    if (!r.ok) return { error: r.error || '错题回炉只读任务失败', ready: false, ...(r.retryable ? { retryable: true } : {}) }
    return r.result
  }

  // 注：重建作业状态（进行中单槽 + 归档环形 10）已随职责迁到 poolRebuild.ts。
  // 状态必须与读写它的代码同文件——这是本仓「模块级状态 + cleanup 竞态」事故的处置纪律。
  /** 库就绪门（未重建时诚实降级，不臆造数据） */
  function requireDb(): any {
    const db = poolDb()
    if (!db) return null
    return db
  }

  // 异步：POST /api/pool/rebuild 需要 await 摄入（研究 15 §2.3 的 handleApi 链已支持 async 域）
  async function handlePoolApi(path: string, params: URLSearchParams, post: any, method: string, wsRaw: any): Promise<any> {
    if (!path.startsWith('/api/pool/')) return undefined
    if (disposed) return { error: '插件正在更新，请稍后重试', retryable: true }

    /* ── GET /api/pool/status ── */
    if (path === '/api/pool/status') {
      const db = requireDb()
      const base = { ...poolDbStatus(), schemaVersion: POOL_SCHEMA_VERSION, tables: POOL_TABLES, bytes: poolDbBytes(dataDir) }
      if (!db) {
        return {
          ...base, ready: false, built: false,
          hint: '统一池未就绪——在「统一题库」视图点「重建」或调用 POST /api/pool/rebuild', code: 'POOL_NOT_READY', retryable: true,
          stats: null,
          health: poolHealth(null, { bytes: poolDbBytes(dataDir) }),
        }
      }
      // 大库的 poolStats/poolHealth 冷查询实测数秒（1.5GB 副本 pool/status 6.9s、poolStats 2.7s）；
      // 主线程只读缓存或等待只读 worker，避免持有桌面更新控制消息的事件循环被同步扫描挂住。
      const snap = await getPoolSnapshot(dataDir, { signal: shutdown.signal })
      const stats = snap?.stats ?? null
      const builtAt = getMeta(db, 'built_at')
      const sourceFingerprint = getMeta(db, 'source_fingerprint')
      // cycle-50：源指纹改存 mtime（供增量判定），原「题数:边数」口径另存 poolSize 供白盒展示
      const poolSize = getMeta(db, 'pool_size')
      let ingestStats: any = null
      try { const s = getMeta(db, 'ingest_stats'); ingestStats = s ? JSON.parse(s) : null } catch { /* 损坏即空 */ }
      return {
        ...base, ready: true, built: true,
        builtAt, sourceFingerprint, poolSize, ingestStats,
        stats,
        // 白盒健康快照（可观测）：表行数/关系分布/数据质量指标/源覆盖
        health: snap?.health ?? null,
        // 源注册表快照（可扩展性）：已注册哪些源、各自可用性——新增源无需改本文件
        registry: registrySnapshot({ repoRoot, dataDir }),
        // cycle-38 阶段 2：学习事件流水概览（双写期白盒观测——读侧尚未切，透明）
        studyEvents: studyEventStats(db),
        upstream: { naokuDb: poolDbStatus().path, repoRoot },
      }
    }

    /* ── GET /api/pool/health（独立观测端点：白盒面板消费，不与 status 混装）── */
    if (path === '/api/pool/health') {
      const db = requireDb()
      const builtAt = db ? getMeta(db, 'built_at') : null
      // 健康快照与 status 共用同一异步快照（只读 worker + 缓存）；不可用时保留原降级形状。
      const snap = db ? await getPoolSnapshot(dataDir, { signal: shutdown.signal }) : null
      if (!snap) {
        const health = poolHealth(null, { bytes: poolDbBytes(dataDir), path: poolDbStatus().path, builtAt })
        return { ...health, reason: '统一池统计快照暂不可用（只读线程未返回结果）', cached: false, snapshotBuiltAt: 0, relTypeMeta: REL_TYPE_META }
      }
      return {
        ...snap.health,
        cached: snap.cached,
        snapshotBuiltAt: snap.healthBuiltAt,
        relTypeMeta: REL_TYPE_META,
      }
    }

    /* ── GET /api/pool/questions（多源分层抽题）── */
    /* ── GET /api/pool/questions（拆到 poolQuestions.ts：268 行取题逻辑）── */
    if (path === '/api/pool/questions') {
      // handlePoolApi 本身总是 async；首次请求也必须经 jobsOf() 初始化 worker 归属，不能因懒缓存尚空回退主线程。
      // 统一池未就绪时 poolQuestionsAsync 复用原 handlePoolQuestions 的提示/错误码；同步直调保留。
      return await poolQuestionsAsync(params, wsRaw)
    }

    /* ── GET /api/pool/search（拆到 poolSearch.ts：131 行跨源检索 + 重建期降级）── */
    if (path === '/api/pool/search') {
      // handlePoolApi 已是 async；首请求即由受管只读任务执行，未就绪由同源旧入口返回原提示。
      return await searchAsync(params)
    }

    if (path === '/api/pool/analysis-versions') {
      const id = params.get('id') || ''
      if (!id) return { error: '缺 id 参数（canonical_id）', ...errFields('BAD_REQUEST', '请从检索结果点开题目，或补 ?id=<canonical_id>') }
      const db = requireDb()
      if (!db) return { error: '统一池未就绪（先 POST /api/pool/rebuild）', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
      try {
        const rows = db.prepare(
          `SELECT source_id AS sourceId, local_key AS localKey, analysis, answer, at
           FROM question_analysis WHERE canonical_id = ? ORDER BY at DESC`,
        ).all(id)
        // 展示聚合：同 source+analysis 内容只保留一行（同源不同卷出处的重复解析合并展示，
        // localKeys[] 汇总全部出处——研究 21 纪律②来源全标记在展示层不丢）
        const byContent = new Map<string, any>()
        for (const r of rows) {
          const key = String(r.sourceId) + '|' + String(r.analysis || '')
          if (byContent.has(key)) {
            byContent.get(key).localKeys.push(r.localKey)
          } else {
            byContent.set(key, { sourceId: r.sourceId, localKey: r.localKey, localKeys: [r.localKey], analysis: r.analysis, answer: r.answer, at: r.at })
          }
        }
        const versions = [...byContent.values()]
        return { id, versions, count: versions.length, rawCount: rows.length }
      } catch (e: any) {
        return { error: '查询失败: ' + (e && e.message), ...errFields('POOL_QUERY_FAILED', '稍后重试；若持续失败可到「统一题库」查看健康度') }
      }
    }

    /* ══════════ 深度题库语义（cycle-62 收敛：原 /api/naoku/* 下沉到池）══════════
     *
     * 背景：深度题库视图原先消费 `/api/naoku/*` 六个端点。v9 改造后这些端点的
     * **数据层已完全是统一池**（poolNaoku 读层，绝不直读 `.naoku.db`），
     * 于是形成「同一能力两套端点」的漂移面：能力对账要维护两份声明，
     * 消费方也无从判断该走哪一套。
     *
     * 收敛方案（用户确认）：**把 3 个池没有等价能力的语义直接暴露为池端点**，
     * 深度题库视图改消费这些端点，`/api/naoku/*` 整套退役（82 → 79 端点）。
     *
     * 只下沉 3 个「池确实缺」的：
     *   · kadians    考点清单/检索（原 /api/naoku/kadian + /api/naoku/categories）
     *   · by-kadian  按考点反查题目（原 /api/naoku/practice）
     *   · papers-by-kadian 考点→试卷反查（原 /api/naoku/papers）
     * 抽题/状态原语已由 /api/pool/questions + /api/pool/status 覆盖，不重复造。
     *
     * 数据口径：深度题库在池内 = `source_id='naoku'`（poolNaoku 读层按此过滤）。
     * 响应保留 `sourceTier:'pool'` 兼容字段（既有消费方按它做白盒展示）。
     */

    /* ── GET /api/pool/kadians（考点清单 / 关键词检索）──
     * ?q=<关键词>  关键词过滤（空=分类清单，对齐原 /api/naoku/categories）
     * ?limit=N     默认 40，上限 200
     * 返回 { keyword, list:[{kadian,category,module,count}], total, sourceTier }
     *
     * ⚠️ 字段双写：分类清单原形状是 `{k, count}`（papers-view 消费），
     * 关键词检索原形状是 `{kadian,category,module,count}`（study-view 消费）。
     * 两种消费方同时存在 → 统一输出**同时含 `k` 与 `kadian`**（值相同），
     * 让两个旧消费点在改端点后零改动。 */
    if (path === '/api/pool/kadians') {
      const db = requireDb()
      if (!db) return { keyword: '', list: [], total: 0, sourceTier: 'pool', fallback: true }
      const q = String(params.get('q') || '').trim()
      const limit = Math.min(200, Math.max(1, parseInt(params.get('limit') || '40')))
      const raw = q ? poolNaokuReader.kadian(q, limit) : poolNaokuReader.categories(limit)
      // 归一：两类形状合并为超集（k/kadian 同值；无 category/module 时给空串）
      const list = raw.map((r: any) => {
        const kad = String(r.kadian || r.k || r.category || '')
        return {
          k: kad, kadian: kad,
          category: String(r.category || ''),
          module: String(r.module || ''),
          count: Number(r.count || 0),
        }
      })
      return { keyword: q, list, total: list.length, sourceTier: 'pool' }
    }

    /* ── GET /api/pool/by-kadian（按考点反查题目）──
     * ?kadian=<考点> 必填（支持模糊匹配） ?count=N 默认 5，上限 50
     * 返回 { kadian, questions:[...], count, sourceTier } */
    if (path === '/api/pool/by-kadian') {
      const db = requireDb()
      if (!db) return { kadian: '', questions: [], count: 0, sourceTier: 'pool', fallback: true }
      const kadian = String(params.get('kadian') || '').trim()
      if (!kadian) return { error: '缺少考点（?kadian=考点名）', ...errFields('BAD_REQUEST', '先到「统一题库」检索并选定考点') }
      const count = Math.min(50, Math.max(1, parseInt(params.get('count') || '5')))
      const questions = poolNaokuReader.questions({ kadian, count })
      return { kadian, questions, count: questions.length, sourceTier: 'pool' }
    }

    /* ── GET /api/pool/papers-by-kadian（考点→试卷反查）──
     * ?category=<考点分类> 必填 ?limit=N 默认 40，上限 100
     * 返回 { category, papers:[{paper,region,year,count}], count, sourceTier } */
    if (path === '/api/pool/papers-by-kadian') {
      const db = requireDb()
      if (!db) return { category: '', papers: [], count: 0, sourceTier: 'pool', fallback: true }
      const category = String(params.get('category') || '').trim()
      if (!category) return { error: '缺少考点分类（?category=分类名）', ...errFields('BAD_REQUEST', '先选择一个考点分类') }
      const limit = Math.min(100, Math.max(1, parseInt(params.get('limit') || '40')))
      const papers = poolNaokuReader.papers(category, limit)
      return { category, papers, count: papers.length, sourceTier: 'pool' }
    }

    /* ── GET /api/pool/question（单题聚合视图）──
     * 端点用**查询参数**而非路径参数（`?id=`）：能力对账以 `CAPABILITIES.endpoints`
     * 的**精确路径**集合为准（`DECLARED_ENDPOINT_SET.has(path)`），
     * 路径参数端点（`/api/pool/question/:id`）会因字面量不匹配而被判成
     * 「影子端点」（消费 ∧ ¬声明）→ 制造假漂移。
     * 教训同源：声明口径必须与运行态口径由同一常量派生。 */
    if (path === '/api/pool/question') {
      const db = requireDb()
      if (!db) return { error: '统一池未就绪', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
      const id = String(params.get('id') || '').trim()
      if (!id) return { error: '缺少题目 id（?id=canonical_id）', ...errFields('BAD_REQUEST', '从检索结果点开题目即可') }
      const d = poolQuestionDetail(db, id)
      if (!d) return { error: '题目不存在: ' + id, ...errFields('QUESTION_MISSING', '该题可能已随题库更新移除，请重新检索') }
      return { ...d, answerSource: d.reviewed ? 'manual' : 'upstream' }
    }

    /* ── GET /api/pool/relations ── */
    if (path === '/api/pool/relations') {
      const db = requireDb()
      if (!db) return { relations: [], count: 0, fallback: true }
      const relType = params.get('rel_type') || ''
      const src = params.get('src') || ''
      const dst = params.get('dst') || ''
      const limit = Math.min(500, Math.max(1, parseInt(params.get('limit') || '100')))
      const where: string[] = []
      const args: any[] = []
      if (relType) { where.push('rel_type = ?'); args.push(relType) }
      if (src) { where.push('(src_id = ? OR src_kind = ?)'); args.push(src); args.push(src) }
      if (dst) { where.push('(dst_id = ? OR dst_kind = ?)'); args.push(dst); args.push(dst) }
      const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
      let rows: any[] = []
      try { rows = db.prepare(`SELECT rel_type, src_kind, src_id, dst_kind, dst_id, weight, evidence FROM relation ${w} LIMIT ?`).all(...args, limit) } catch { /* 忽略 */ }
      // cycle-36 O1：relations 的 relTypes/total 与 status 共享同一异步快照（主线程不重跑全表聚合）
      const snap = await getPoolSnapshot(dataDir, { signal: shutdown.signal })
      return { relations: rows, count: rows.length, relTypes: snap?.stats?.relTypes || [], total: snap?.stats?.relations ?? null }
    }

    /* ── GET /api/pool/graph（关系子图）── */
    if (path === '/api/pool/graph') {
      const db = requireDb()
      if (!db) return { nodes: [], edges: [], fallback: true }
      const node = params.get('node') || ''
      const depth = Math.min(3, Math.max(1, parseInt(params.get('depth') || '1')))
      const relType = params.get('rel_type') || ''
      const limit = Math.min(800, Math.max(1, parseInt(params.get('limit') || '200')))
      const nodes = new Map<string, any>()
      const edges: any[] = []
      let truncated = false
      const maxEdges = Math.min(2000, Math.max(1, limit * 2))
      const addNode = (id: string, kind: string, label: string) => {
        if (!id || nodes.has(id)) return
        nodes.set(id, { id, kind, label: String(label || id).slice(0, 80) })
      }
      try {
        if (node) {
          addNode(node, 'question', node)
          // BFS 展开关系邻域（深度受限，防爆炸）
          let frontier = [node]
          const visited = new Set<string>([node])
          for (let d = 0; d < depth; d++) {
            if (nodes.size >= limit) { truncated = true; break }
            const next: string[] = []
            for (const cur of frontier) {
              if (nodes.size >= limit) { truncated = true; break }
              const remaining = Math.max(1, limit - nodes.size + 1)
              const rows = db.prepare(
                `SELECT rel_type, src_kind, src_id, dst_kind, dst_id, weight FROM relation
                 WHERE (src_id = ? OR dst_id = ?)${relType ? ' AND rel_type = ?' : ''} LIMIT ?`,
              ).all(cur, cur, ...(relType ? [relType] : []), Math.min(200, remaining))
              for (const r of rows as any[]) {
                if (nodes.size >= limit || edges.length >= maxEdges) { truncated = true; break }
                const sid = String(r.src_id), did = String(r.dst_id)
                const nextCount = (nodes.has(sid) ? 0 : 1) + (did !== sid && !nodes.has(did) ? 1 : 0)
                if (nodes.size + nextCount > limit) { truncated = true; break }
                addNode(sid, String(r.src_kind), sid)
                addNode(did, String(r.dst_kind), did)
                edges.push({ type: r.rel_type, source: r.src_id, target: r.dst_id, weight: Number(r.weight || 1) })
                for (const nxt of [String(r.src_id), String(r.dst_id)]) {
                  if (!visited.has(nxt)) { visited.add(nxt); next.push(nxt) }
                }
              }
              if (truncated) break
            }
            frontier = next
            if (!frontier.length || truncated) break
          }
        } else {
          // 无指定节点 → 全局子图（按边数降序取前 N 条，保证有信息量）
          const rows = db.prepare(
            `SELECT rel_type, src_kind, src_id, dst_kind, dst_id, weight FROM relation
             ${relType ? 'WHERE rel_type = ?' : ''} ORDER BY weight DESC, id ASC LIMIT ?`,
          ).all(...(relType ? [relType] : []), limit)
          for (const r of rows as any[]) {
            addNode(String(r.src_id), String(r.src_kind), String(r.src_id))
            addNode(String(r.dst_id), String(r.dst_kind), String(r.dst_id))
            edges.push({ type: r.rel_type, source: r.src_id, target: r.dst_id, weight: Number(r.weight || 1) })
          }
        }
      } catch { /* 忽略 */ }
      return { nodes: [...nodes.values()], edges, nodeCount: nodes.size, edgeCount: edges.length, focus: node, depth, limit, maxEdges, truncated: node ? truncated : false }
    }

    /* ── POST /api/pool/rebuild（拆到 poolRebuild.ts：作业编排 + Worker + 轮询）── */
    if (path === '/api/pool/rebuild' && method === 'POST') {
      if (disposed) return { error: '插件正在更新，请稍后重试', retryable: true }
      return await handlePoolRebuild(
        {
          poolDb, poolStats, getCachedStats, invalidateStatsCache, setRebuilding,
          errFields, broadcast, dataDir, repoRoot,
        },
        { post, signal: shutdown.signal },
      )
    }

    /* ── GET /api/pool/rebuild/status（拆到 poolRebuild.ts）── */
    if (path === '/api/pool/rebuild/status') {
      return handlePoolRebuildStatus({ errFields, params }, { params })
    }

    /* ── GET /api/pool/migration（迁移台账 + 模块分类覆盖率，cycle-75 BL-MOD-01）──
     *
     * 为什么需要这个端点：`runModuleBackfill` 是**尽力而为**的后台迁移，失败或被跳过
     * （安装态没装题库目录）时用户看不到任何信号。白盒必须能回答两个问题：
     *   ① 迁移跑过吗？结果如何？（migration 台账）
     *   ② 现在还有多少题没有归入考纲六模块？（stale 计数 — 这是可执行的诊断）
     * 两者都取运行期真实值，不缓存（诊断端点读陈旧数据等于撒谎）。
     */
    if (path === '/api/pool/migration') {
      // HTTP 始终 async：主线程只检查就绪，同源聚合由受管只读 worker 跑自有只读连接。
      // 未就绪返回既有错误码/提示；旧同步 helper 保留供直接构造/测试。
      return await migrationAsync()
    }

    /* ── POST /api/pool/review（人工校验写入）── */
    if (path === '/api/pool/review' && method === 'POST') {
      const db = requireDb()
      if (!db) return { error: '统一池未就绪', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
      const canonicalId = String((post && post.canonicalId) || '').trim()
      const verifiedAnswer = normalizeReviewedAnswer(post && post.verifiedAnswer)
      if (!canonicalId) return { error: '缺少 canonicalId', ...errFields('BAD_REQUEST', '从检索结果点开题目后再校验') }
      if (!verifiedAnswer) return { error: '缺少 verifiedAnswer', ...errFields('BAD_REQUEST', '请填写人工核对后的答案') }
      // v10：本机用户裁决写 question_review（跨 rebuild 持久），不再写会被重建重灌的上游参考表。
      const saved = saveQuestionReview(db, { canonicalId, verifiedAnswer, status: post && post.status })
      if (!saved.ok) {
        if (saved.code === 'BAD_REQUEST') return { error: saved.error, ...errFields('BAD_REQUEST', '请填写人工核对后的答案') }
        if (saved.code === 'POOL_NOT_READY') return { error: saved.error, ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
        if (saved.code === 'QUESTION_MISSING') return { error: saved.error, ...errFields('QUESTION_MISSING', '该题可能已随题库更新移除，请重新检索') }
        return { error: saved.error, ...errFields('POOL_QUERY_FAILED', '检查数据根写入权限或磁盘空间后重试；若持续失败可查看「可观测」存储状态') }
      }
      // cycle-36 O1：review 写入也变更数据 → 统计快照失效（口径新鲜）
      invalidateStatsCache('review-write')
      // v9：人工校验改变题目事实 → 广播（图谱/检索/统计等派生缓存级联失效）
      broadcast('question', 'review-write')
      return { ok: true, ...saved.record }
    }

    return undefined
  }


  /**
   * 抽题器（供数给练习链路 /api/questions）：实现已外提 poolSample.ts（BL-SPLIT-03）。
   * 依赖以 ctx 注入（同 poolQuestions.ts 的 handlePoolQuestions 模式）——
   * 纯函数式、无模块级状态，闭包能力（requireDb/getCachedStats/errFields）由本域工厂供给。
   */
  const sampleQuestions = makePoolSampler({ requireDb, getCachedStats, errFields, rowToQuestion: poolRowToQuestion })

  return {
    handle: handlePoolApi,
    sampleQuestions,
    readSampleCompat,
    poolQuestionsAsync,
    searchAsync,
    historySearchAsync,
    dataDomainsRead,
    migrationAsync,
    srsQuestionsAsync,
    /** 受管只读任务状态（白盒/测试）；不是对外 HTTP 契约。 */
    poolReadPending: () => jobsOf().pending(),
    /**
     * 按 canonicalId 批量取「练习链路出站形状」（cycle-64 架构收敛）。
     *
     * 用途：**错题回炉（srs.ts）** 不该自己手写题目对象——它和抽题只是「选哪些题」
     * 的算法不同，题目长什么样必须同源。错题快照里存了 canonicalId 的条目，
     * 回炉时经本方法回池补全（题号/出处链/材料/dims 全部按同一映射给出）。
     *
     * 找不到的 id 直接跳过（该题可能在池重建后不存在）——调用方按需降级到快照字段。
     */
    detailBatch(ids: string[]): any[] {
      const db = poolDb()
      if (!db) return []
      const out: any[] = []
      // 卷级批量一次取，避免逐题重复查询；顺序保持与传入 ids 一致。
      for (const id of (Array.isArray(ids) ? ids : [])) {
        const key = String(id || '').trim()
        if (!key) continue
        const d = poolQuestionDetail(db, key)
        if (d) out.push(questionToLegacyRow(d))
      }
      return out
    },
    shutdown,
    cancelActive() {
      const s = rebuildStatusSnapshot()
      return s.running ? { active: true, jobId: s.jobId, state: s.state } : { active: false, jobId: null, state: s.state }
    },
    async close() {
      if (closing) return closing
      disposed = true
      shutdown.abort(new DOMException('插件卸载', 'AbortError'))
      closing = (async () => {
        const startedAt = Date.now()
        const budgetMs = 900
        const remaining = () => Math.max(0, budgetMs - (Date.now() - startedAt))
        // 先取消只读抽题/回炉/SRS 任务并等真实退出（同一预算），再等重建回收，避免旧 worker 在新代/关库后继续跑。
        const readReport = readJobs ? await readJobs.close(Math.min(250, remaining())) : { timedOut: false, active: 0 }
        // 从同一绝对预算扣实际已耗时（不是只按是否超时估算），避免慢退出拖过宿主总宽限。
        const rebuild = await shutdownPoolRebuild(remaining(), shutdown.signal)
        resetPoolRebuildHistory()
        return { ...rebuild, timedOut: !!(readReport.timedOut || rebuild.timedOut), readTimedOut: readReport.timedOut }
      })()
      return closing
    },
  }
}
