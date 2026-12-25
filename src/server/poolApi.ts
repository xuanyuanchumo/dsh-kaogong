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
import { poolDb, poolDbStatus, poolStats, poolDbBytes, getMeta, getCachedStats, invalidateStatsCache, studyEventStats, POOL_TABLES, POOL_SCHEMA_VERSION, setRebuilding, withReadConnAsync, isRebuilding, migrationLog } from '../adapters/poolDb.js'
// v9：抽题配额与加权抽样收敛到内核（唯一事实源，srs 与本域共用）
// weaknessWeight 一并从内核取（cycle-50 起公式单一事实源，勿在此另起一行 import）
import { quotaPlan, weightedPickIndex, weaknessWeight } from '../shared/kernel.js'
// cycle-76 BL-ERR-01：统一错误码（rror/hint 文案不变，只追加可编程字段）
import { errFields } from '../shared/errors.js'
// v9-b：重建改由 worker 线程执行（主线程零阻塞）——本文件不再直接调用 rebuildPool/incrementalRebuild
import { registrySnapshot } from '../adapters/poolIngest.js'
import { poolHealth, REL_TYPE_META } from './poolObservability.js'
/**
 * 深度题库读层（cycle-62 收敛）：`/api/naoku/*` 退役后，其 3 个「池没有等价能力」
 * 的语义（考点清单 / 按考点反查 / 考点→试卷反查）在 poolApi 内直接复用本读层。
 * 读层是**无状态池查询**（每次调用现查 poolDb），实例化成本可忽略。
 */
import { makePoolNaokuReader } from './poolNaoku.js'
// 取题主查询面（按职责拆出，见 poolQuestions.ts 头注释）
import { handlePoolQuestions } from './poolQuestions.js'
import { handlePoolSearch } from './poolSearch.js'
// 重建作业编排 + Worker 执行 + 轮询（态与读写它的代码必须同文件，见 poolRebuild.ts 头注释）
import { handlePoolRebuild, handlePoolRebuildStatus } from './poolRebuild.js'


/**
 * 抽题权重：复用 kernel 弱点公式（cycle-50 收敛）。
 * 无数据先验 rate=0（新模块优先，与排程同）——由 moduleRate() 显式返回 0，此处不内置。
 */
function weaknessOf(rate: any): number {
  return weaknessWeight(rate)
}

/** 抽题策略：加权随机 + 无放回。
 *  v9：算法体收敛到内核 `weightedPickIndex`（与 SRS 模块选择共用同一实现）——
 *  此处只做「下标 → 元素」的搬运，不再有第二份转盘逻辑。 */
function weightedPick<T>(items: T[], weights: number[], n: number): T[] {
  const idx = weightedPickIndex(weights, n)
  return idx.map(i => items[i]).filter(x => x !== undefined)
}

/**
 * 出处链归一（cycle-64 · 用户要求「来源要细到具体外源题库」）。
 *
 * 池的 `question_source` 是「一题 × N 处出处」的明细表：同一外源库可能在多套卷里
 * 出现（实测某 gwy-zhenti 题有 8 处出处、某言语题达 16 处）。直接逐条透出会让
 * 来源徽章刷屏，且前端只关心「**来自哪几个外源题库**」。
 *
 * 归一规则：**按 `sourceId` 合并**，`papers[]` 保留该源的全部卷出处（供悬停看明细），
 * `paper/region/year/seq` 取首条（兼容旧消费面只读标量字段的形状）。
 */
function mergeSources(rows: any): any[] {
  const out: any[] = []
  const idx = new Map<string, number>()
  for (const x of (Array.isArray(rows) ? rows : [])) {
    const id = String((x && (x.source_id || x.source)) || '').trim()
    if (!id) continue
    const paper = String(x.paper || '')
    const at = idx.get(id)
    if (at === undefined) {
      idx.set(id, out.length)
      out.push({
        sourceId: id,
        paper, region: String(x.region || ''), year: String(x.year || ''), seq: Number(x.seq || 0),
        papers: paper ? [paper] : [],
        count: 1,
      })
    } else {
      const o = out[at]
      o.count += 1
      if (paper && !o.papers.includes(paper)) o.papers.push(paper)
    }
  }
  return out
}

/**
 * 池题（detail 形状）→ 练习链路题目对象（**唯一出站映射**）。
 *
 * ── cycle-64 架构收敛（用户指出：两个入口应共用同一数据层与同一形状）──
 * 此前同一条出站形状有**三份手写实现**：
 *   ① sampleQuestions 主路径（本函数前身）
 *   ② 带图补足路径（逐字段抄一遍）
 *   ③ srs.ts 错题回炉路径（自己构造 `number: 0`，连 sources 都没有）
 * → 三份必然漂移：cycle-62 修题号只改了 ①②、cycle-64 修来源又只改了 ①②，
 * 错题回炉卡片因此长期缺题号/缺出处链（用户感知「随机刷题单题渲染有问题」）。
 * 正解 = **本函数是唯一映射**，所有「取到池题 → 发给前端」的路径都调它；
 * 差异只允许存在于「选哪些题」（取题算法），不允许存在于「题目长什么样」。
 *
 * 归一铁律：可空字段不臆造（缺失即空串，不填占位）；`source` 必须是真实外源库 id。
 */
function questionToLegacyRow(d: any): any {
  const s0 = (d.sources && d.sources[0]) || {}
  const seq = Number(s0.seq || 0) || Number(d.seq || 0) || 0
  return {
    // 旧形状兼容字段（/api/check 与 question-kit 消费面）
    id: d.canonicalId,
    /**
     * 卷内题号（cycle-62 修复：用户报「题号显示 ?」）：`no` 与 `number` 双写同取卷内序号。
     * seq=0 或缺出处时回落 0（question-kit 对 0/空按「无编号」处理，不臆造）。
     */
    no: seq,
    number: seq,
    type: d.qtype || d.category || '',
    module: d.module,
    kadian: d.kadian || '',
    exam: s0.paper || '',
    region: d.region || '',
    year: d.year || '',
    /**
     * ⚠️ cycle-64 来源字段修复（用户报「来源要细到具体外源题库」）：
     * 原实现读 `d.sources[0].source`，而 `poolQuestionDetail` 的出处行用 **`source_id`**
     * ——读错字段 → 恒落 `'pool'` 兜底 → 徽章只说「统一题库」，看不出真实外源库。
     */
    source: (s0 && (s0.source_id || s0.source)) || d.source_id || '',
    /** 出处链：按 sourceId 去重合并（一题可能在多套卷/多源出现，逐条列会刷屏） */
    sources: mergeSources(d.sources),
    sourceCount: (d.sources || []).length,
    paperFile: d.paper || '',
    qid: d.qid || '',
    stem: d.stem || '',
    options: d.options || {},
    correctAnswer: String(d.answer || '').trim().toUpperCase(),
    analysis: d.analysis || '',
    dims: d.dims,
    groupMaterial: d.groupMaterial || '',
    groupMaterialNo: d.groupMaterialNo || 0,
    materialRef: d.materialRef || '',
    // 池富字段保留：canonicalId 供 study_event 双写
    canonicalId: d.canonicalId,
  }
}

export function makePoolApi({ repoRoot, dataDir, store, onDataChanged }: any) {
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
      // cycle-36 O1：统计走快照缓存（重建/写入时失效；二次查询 <5ms）
      const statsSnap = getCachedStats('poolStats', () => poolStats(db))
      const stats = statsSnap.data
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
        health: getCachedStats('poolHealth', () => poolHealth(db, { bytes: poolDbBytes(dataDir), path: poolDbStatus().path, builtAt })).data,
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
      // cycle-36 O1：健康快照缓存（与 status 共享同一失效钩子）
      const healthSnap = getCachedStats('poolHealth', () => poolHealth(db, { bytes: poolDbBytes(dataDir), path: poolDbStatus().path, builtAt }))
      return {
        ...healthSnap.data,
        cached: healthSnap.cached,
        snapshotBuiltAt: healthSnap.builtAt,
        relTypeMeta: REL_TYPE_META,
      }
    }

    /* ── GET /api/pool/questions（多源分层抽题）── */
    /* ── GET /api/pool/questions（拆到 poolQuestions.ts：268 行取题逻辑）── */
    if (path === '/api/pool/questions') {
      return handlePoolQuestions(
        { requireDb, loadProgress, getCachedStats, questionToLegacyRow, poolQuestionDetail, weaknessOf, weightedPick },
        { params, wsRaw },
      )
    }

    /* ── GET /api/pool/search（拆到 poolSearch.ts：131 行跨源检索 + 重建期降级）── */
    if (path === '/api/pool/search') {
      return await handlePoolSearch(
        { requireDb, isRebuilding, withReadConnAsync, errFields },
        { params },
      )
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
      return d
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
      // cycle-36 O1：relations 的 relTypes/total 与 status 共享同一快照（不再三处重复全算）
      const stats = getCachedStats('poolStats', () => poolStats(db)).data
      return { relations: rows, count: rows.length, relTypes: stats.relTypes, total: stats.relations }
    }

    /* ── GET /api/pool/graph（关系子图）── */
    if (path === '/api/pool/graph') {
      const db = requireDb()
      if (!db) return { nodes: [], edges: [], fallback: true }
      const node = params.get('node') || ''
      const depth = Math.min(3, Math.max(1, parseInt(params.get('depth') || '1')))
      const relType = params.get('rel_type') || ''
      const limit = Math.min(800, Math.max(10, parseInt(params.get('limit') || '200')))
      const nodes = new Map<string, any>()
      const edges: any[] = []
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
            const next: string[] = []
            for (const cur of frontier) {
              const rows = db.prepare(
                `SELECT rel_type, src_kind, src_id, dst_kind, dst_id, weight FROM relation
                 WHERE (src_id = ? OR dst_id = ?)${relType ? ' AND rel_type = ?' : ''} LIMIT 200`,
              ).all(cur, cur, ...(relType ? [relType] : []))
              for (const r of rows as any[]) {
                addNode(String(r.src_id), String(r.src_kind), String(r.src_id))
                addNode(String(r.dst_id), String(r.dst_kind), String(r.dst_id))
                edges.push({ type: r.rel_type, source: r.src_id, target: r.dst_id, weight: Number(r.weight || 1) })
                for (const nxt of [String(r.src_id), String(r.dst_id)]) {
                  if (!visited.has(nxt)) { visited.add(nxt); next.push(nxt) }
                }
              }
            }
            frontier = next
            if (!frontier.length) break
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
      return { nodes: [...nodes.values()], edges, nodeCount: nodes.size, edgeCount: edges.length, focus: node, depth }
    }

    /* ── POST /api/pool/rebuild（拆到 poolRebuild.ts：作业编排 + Worker + 轮询）── */
    if (path === '/api/pool/rebuild' && method === 'POST') {
      return await handlePoolRebuild(
        {
          poolDb, poolStats, getCachedStats, invalidateStatsCache, setRebuilding,
          errFields, broadcast, dataDir, repoRoot,
        },
        { post },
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
      const db = requireDb()
      if (!db) return { error: '统一池未就绪', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
      const q1 = (sql: string): any => { try { return db.prepare(sql).get() } catch { return null } }
      const all = (sql: string): any[] => { try { return db.prepare(sql).all() as any[] } catch { return [] } }
      const SIX = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析']
      const inSix = q1(`SELECT COUNT(*) c FROM question WHERE module IN (${SIX.map(m => "'" + m + "'").join(',')})`)
      const total = q1('SELECT COUNT(*) c FROM question')
      const stale = q1("SELECT COUNT(*) c FROM question WHERE module = '行测'")
      const byModule = all("SELECT module m, COUNT(*) c FROM question WHERE LENGTH(COALESCE(module,''))>0 GROUP BY module ORDER BY c DESC")
      const totalN = Number(total && total.c || 0)
      const sixN = Number(inSix && inSix.c || 0)
      return {
        ok: true,
        migration: migrationLog(db),
        moduleCoverage: {
          total: totalN,
          inSixModules: sixN,
          // 覆盖率 = 已归入考纲六模块的比例。分母是**全库**（含申论/其它科目），
          // 因为用户问的是「我的题库有多少可用」而不是「行测里有多少可用」。
          ratio: totalN ? Number((sixN / totalN).toFixed(4)) : 0,
          // stale = 仍是科目名「行测」的题数。>0 表示回填未完成（题库目录缺失或迁移未跑），
          // 这是**可执行**信号：装上题库后重启即自动修正。
          staleSubjectName: Number(stale && stale.c || 0),
          byModule: byModule.map((r: any) => ({ module: String(r.m), count: Number(r.c) })),
        },
      }
    }

    /* ── POST /api/pool/review（人工校验写入）── */
    if (path === '/api/pool/review' && method === 'POST') {
      const db = requireDb()
      if (!db) return { error: '统一池未就绪', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
      const canonicalId = String((post && post.canonicalId) || '').trim()
      const verifiedAnswer = String((post && post.verifiedAnswer) || '').trim()
      if (!canonicalId) return { error: '缺少 canonicalId', ...errFields('BAD_REQUEST', '从检索结果点开题目后再校验') }
      if (!verifiedAnswer) return { error: '缺少 verifiedAnswer', ...errFields('BAD_REQUEST', '请填写人工核对后的答案') }
      const at = new Date().toISOString()
      try {
        db.prepare(
          `INSERT INTO review(canonical_id,official_answer,verified_answer,status,at) VALUES(?,?,?,?,?)
           ON CONFLICT(canonical_id) DO UPDATE SET verified_answer=excluded.verified_answer, status=excluded.status, at=excluded.at`,
        ).run(canonicalId, String((post && post.officialAnswer) || ''), verifiedAnswer, String((post && post.status) || 'confirmed'), at)
        // cycle-36 O1：review 写入也变更数据 → 统计快照失效（口径新鲜）
        invalidateStatsCache('review-write')
        // v9：人工校验改变题目事实 → 广播（图谱/检索/统计等派生缓存级联失效）
        broadcast('question', 'review-write')
        return { ok: true, canonicalId, verifiedAnswer, at }
      } catch (e: any) {
        return { error: '写入失败: ' + (e && e.message ? e.message : String(e)), ...errFields('POOL_QUERY_FAILED', '稍后重试；校验记录不会丢失已有数据') }
      }
    }

    return undefined
  }

  /**
   * 供数给既有练习链路（`/api/questions`）。
   *
   * ── 形状契约（兼容硬约束：既有端点字段零删改）──
   * 返回的题目对象必须与目录解析路径**同形**，否则客户端
   * （`q.correctAnswer` / `q.options` / `q.stem` 的 kgimg:// 占位）会崩。
   *   · options：目录路径是 `{A:'文本', B:'文本'}`；naoku 存的是 JSON 数组 → 归一为同形
   *   · correctAnswer：目录路径字段名；naoku 存 `answer` → 映射同名字段
   *   · stem：naoku 的 img 已占位化为 `kgimg://`（归一铁律②）
   *   · id/number/type/module/exam/region/year/source/paperFile：全部对齐
   */
  function sampleQuestions({ module, count }: { module?: string, count?: number }): any {
    const db = requireDb()
    if (!db) return { error: '统一池未就绪（先 POST /api/pool/rebuild）', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
    const n = Math.min(50, Math.max(1, count || 1))
    const where: string[] = []
    const args: any[] = []
    if (module && module !== 'all') { where.push('module = ?'); args.push(module) }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const joinWhere = (extra: string): string => {
      // 条件拼接 SSOT：w 与 extra 统一处理（w 空时不能出现 'FROM question AND ...' 语法错）
      if (!extra) return w
      return where.length ? w + ' AND (' + extra + ')' : 'WHERE (' + extra + ')'
    }
    /**
     * cycle-75 BL-DATA-06：**占位题过滤**（唯一注入点）。
     *
     * ── 缺陷 ──
     *   上游有 250 道「题位保留」占位题（题干就是「粉笔暂未收录本题（来源缺题，题位保留）」，
     *   options/answer 全空）。它们被正常入库，而抽题 SQL 完全不看题干有效性
     *   → 用户抽到这种题：看到一行「暂未收录」，不能作答、不能判分、没有任何解释。
     *
     * ── 为什么不能「无选项即剔除」──
     *   另有 420 道申论**主观题**同样无选项，但 answer 非空、走文本评分——
     *   一刀切会把整个申论练掉。判据必须是三条**同时**成立：
     *   命中占位标记词 ∧ 无选项 ∧ 无答案（`shared/kernel.ts` 的 KG_PLACEHOLDER_POSITIVE_SQL，
     *   与 JS 侧 kgIsPlaceholderQuestion 同源，防漂移）。
     *
     * ── 为什么放在 joinWhere 而不是各层各写 ──
     *   四层（材料组/带图/五维/兜底）与「过滤条件」共用同一拼接 SSOT；
     *   若各层各写一遍，新增一层就会漏（教训：「新增消费方必须走同一事实源」）。
     *   且 L0 的 canonical_id 定向捞也要过滤——组里若有占位题，整组体验会被破坏。
     *
     * ── 为什么是 `is_placeholder = 0` 而不是 LIKE 判据（性能硬约束）──
     *   实测（真实库 86,668 题）：直接拼 LIKE 判据 → **439ms**（EXPLAIN: SCAN question）；
     *   物化列 + 部分索引 → **6.4ms**（快 68 倍，走 COVERING INDEX）。
     *   故请求路径**只允许**用物化列；LIKE 判据（`KG_PLACEHOLDER_SQL`）仅用于迁移回填。
     *   `COALESCE` 会破坏索引匹配，所以迁移必须先把 NULL 收敛（backfillPlaceholderFlags）。
     */
    const PH_WHERE = 'is_placeholder = 0 AND is_single_choice = 1'
    const joinWhereSafe = (extra: string): string => {
      const cond = extra ? '(' + extra + ')' : ''
      if (!cond) return joinWhere(PH_WHERE)
      return joinWhere(cond + ' AND ' + PH_WHERE)
    }
    let rows: any[] = []
    try {
      // cycle-38 阶段 2（研究 15 阶段 2）：SELECT 补五维列——练习卡片要贯通
      // 「解题思路/最快解法/易错陷阱/母题思维」（ROADMAP 阶段 2 缺口 ①）
      rows = db.prepare(
        `SELECT canonical_id, qid, source_id, local_key, module, category, kadian, qtype,
           stem, options, answer, analysis, reasoning, fastest, pitfalls, mother, doubt, ask_model,
           group_material, group_material_no,
           images, has_image, paper, region, year, freq
         FROM question ${w} ORDER BY RANDOM() LIMIT ?`,
      ).all(...args, n * 3)
    } catch { return { error: '统一池查询失败', ...errFields('POOL_QUERY_FAILED', '稍后重试；若持续失败可到「统一题库」查看健康度') } }
    if (!rows.length) return { error: '统一池内无匹配题（module=' + (module || 'all') + '）', ...errFields('QUESTION_MISSING', '换一个模块或先到「题库管理」确认题库已安装') }

    // ── cycle-42 根治（研究 22 §1）：两级**确定性**配额，替代概率性候选窗口 ──
    // 旧设计两层随机漏空：① 候选池 ORDER BY RANDOM() n*3 行——带图 15% 时 18 行候选
    // 可能 0 带图；② 补捞条件 richCount < n/2 又被「带五维但无图」题（5599 条，69%）
    // 占满 rich 名额而跳过——两层概率叠加 = IMG-04 假红 2/8 轮。
    // 正解 = **配额分层直接查**，不经随机窗口：
    //   L1 带图层：stem LIKE kgimg 定向捞 ⌈n/2⌉ 条（池内 1442 条判断推理带图，≥n/2 必有）
    //   L2 五维层：带五维定向捞补足 ⌈n/2⌉ 条
    //   L3 普通层：任意行补足到 n（题量充足）
    // 三层各自 ORDER BY RANDOM()（层内多样性），层间**确定性配额**——抽题结果分布
    // 可预期（带图必有），随机性保留在层内。
    const SELECT_COLS = `canonical_id, qid, source_id, local_key, module, category, kadian, qtype,
      stem, options, answer, analysis, reasoning, fastest, pitfalls, mother, doubt, ask_model,
      group_material, group_material_no, material_ref,
      images, has_image, paper, region, year, freq, seq`
    const picked: any[] = []
    const seen = new Set<string>()
    // ── cycle-43 性能优化：L0 材料组索引快照（架构优化·用户要求「时刻注意性能」）──
    // 裸 SQL 实测：种子 ORDER BY RANDOM() ~360ms/次 + 整组按文本等值捞 ~270ms/次
    // （无索引 TEXT 等值 = 全表扫描）→ 一次请求 ~630ms 不可接受。
    // 正解 = **一次建索引，请求路径内存选组**：
    //   索引 = Map<模块, Map<材料文本, canonical_id[]>>（单次全表扫描 ~百 ms 级，
    //   随池数据变更失效——复用既有 invalidateStatsCache 钩子：rebuild/review 写入自动失效，
    //   谁失效已有答案）；请求路径 = 内存按模块选组（O(组数)）→ canonical_id IN 定向查
    //   （走主键索引，毫秒级）。
    // ⚠️ 索引必须带模块维度（MAT-02 实证教训）：种子组若从全表选，module 过滤后
    // 整组捞齐返回空成员（gwy 行测组 6783 条淹没资料分析组的随机选取）。
    const matIdx = getCachedStats('materialGroups', () => {
      const byModule = new Map<string, Map<string, string[]>>()
      try {
        // cycle-45：过滤条件与部分索引 ix_q_mat 的 WHERE 对齐（group_material != ''）——
        // SQLite 部分索引只在查询条件蕴含索引条件时生效；LENGTH() 写法不等价于 != '' →
        // 旧写法全表行拆包 735ms，对齐后走部分索引 281ms（2.6 倍，且随索引不随全表成长）。
        // 排序不放 SQL（索引键序是 group_material 前缀，ORDER BY seq 用不上）→ 内存排序；
        // 组内排序语义由下方建组时的成员 push 序 + L0 捞组后的 seq 排序保证。
        // ⚠️ group_material 列**必须取**（MAT-02 教训：索引阶段建组需要组键——
        // 曾改窄列漏取该列 → 组键恒空 → L0 整层失效）。
        for (const r of db.prepare("SELECT group_material, canonical_id, module, seq FROM question WHERE group_material != ''").all() as any[]) {
          const k = String(r.group_material || '')
          if (!k) continue
          const mod = String(r.module || '')
          let inner = byModule.get(mod)
          if (!inner) { inner = new Map(); byModule.set(mod, inner) }
          const arr = inner.get(k)
          if (arr) arr.push(String(r.canonical_id || ''))
          else inner.set(k, [String(r.canonical_id || '')])
        }
      } catch { /* 索引构建失败 → 请求路径 L0 静默跳过（材料组是增强不是依赖） */ }
      return byModule
    }).data
    // cycle-43：layerQuery 支持携带额外绑定参数（canonical_id 定向查复用同一条 SQL 通道）
    const layerQuery = (extraWhere: string, limitN: number, extraArgs: any[] = []): any[] => {
      if (limitN <= 0) return []
      try {
        return db.prepare(
          `SELECT ${SELECT_COLS} FROM question ${joinWhereSafe(extraWhere)} ORDER BY RANDOM() LIMIT ?`,
        ).all(...args, ...extraArgs, limitN)
      } catch (e: any) {
        console.error('[pool-layer] 层查询失败:', (e && e.message || '').slice(0, 80))
        return []
      }
    }
    const half = Math.ceil(n / 2)
    /**
     * v9：配额由内核统一计算（守恒 + 让渡）——此前四处 `Math.min(...)` 手写配额，
     * 改一层规则要同步改四处（曾出现 L0 占满全配额导致五维层零名额的 MAT-02 假红）。
     * 现在层规则只在这里声明一次，循环里按 plan[i] 消费。
     *
     * 层序（优先级从高到低）：
     *   ① L0 材料组：cap = half（让出后半给带图/五维层——组整体性 vs 维度覆盖的取舍）
     *   ② L1 带图：  cap = half（IMG-04 确定性下限：⌈n/2⌉ 必带图）
     *   ③ L2 五维：  cap = n（补足到 n）
     *   ④ L3 兜底：  cap = n（任意题补足到 n）
     */
    const plan = quotaPlan(n, [
      { name: 'material', cap: half },
      { name: 'image', cap: half },
      { name: 'dims', cap: n },
      { name: 'fallback', cap: n },
    ])
    /**
     * ── BL-ALGO-01（2026-12-20 算法审计实测）：**L2/L3 必须能兜底补足** ──
     *
     * 收敛前用 `needOf(i) = min(plan[i], n - picked.length)`，而 `plan` 是「上限式」配额：
     * 前两层 cap 各为 `ceil(n/2)`，两者之和 **≥ n** → `plan[2] = plan[3] = 0`。
     * 于是只要 L0/L1 库存不足（材料组少、带图题少），缺口**永远补不满**：
     *   实测 n=10 抽到 5~9 题、n=50 抽到 25~42 题；申论（无材料组无图）**直接报「无可用题」**。
     * 用户体感是「题目越抽越少」，而 `quotaPlan` 本身没错——错在**调用方把兜底层也当成了有上限的层**。
     *
     * 修法：前两层仍按 plan 的确定性配额（保「⌈n/2⌉ 必带图」的 IMG-04 语义），
     * **后两层改为「剩余全额」**（不受 plan 约束），即兜底层一定能填满缺口。
     * 这样既保住确定性下限，又让「库存不足 → 用其它层补」成立。
     */
    const needOf = (i: number): number => Math.max(0, Math.min(
      i >= 2 ? n : plan[i],          // L2/L3：剩余全额（兜底不留缺口）
      n - picked.length,
    ))
    // ── L0 材料组层（cycle-43 材料保真·用户报修「抽到题目没有对应的材料」）──
    // 一个材料对应多个题目（资料分析 1 材料带 4-5 题；naoku 上游同 ref 组实测 703 组）。
    // 旧三层配额只看「带图/五维」，材料题与无材料题混抽 → 三个衍生缺陷：
    //   a) 抽到引用材料的题但材料为空（数据根因由摄入修复，此处是兜底配额）；
    //   b) 同组题零散入列 → question-kit 按 groupMaterial 相等数组内成员，组不完整；
    //   c) 材料文本随每题重复下发，组员越多响应越肥（组整取后 UI 可去重共享）。
    // 落法：内存随机选材料种子组，canonical_id 定向整组捞齐——「整卷」练习体验
    // （C28 教训：同卷资料分析题组连续抽取）在统一池供数侧成立。
    // ⚠️ cycle-43 复跑修正：L0 名额上限 = **half 而非 n**——L0 若占满全配额，
    // 带图/五维层零名额（S2-02 实证：判断推理 6 题全落 gwy 篇章组 → dims 0）。
    // 材料组让出后半配额，组整体性判据（同组 ≥2）仍成立。
    const modIdx = (module && module !== 'all') ? (matIdx.get(String(module)) || new Map()) : (() => {
      // 全模块口径：合并各模块的组视图（组键带模块前缀防跨模块文本撞名）
      const merged = new Map<string, string[]>()
      for (const [mod, inner] of matIdx.entries()) {
        for (const [k, ids] of inner.entries()) merged.set(mod + '|' + k, ids)
      }
      return merged
    })()
    const groupKeys = [...modIdx.keys()].filter(k => {
      // 真组判据：组员 ≥2 才值得整组抽取（单题组走 L1-L3 自然覆盖，无需 L0）
      const ids = modIdx.get(k) || []
      return ids.length >= 2 && ids.length <= 8
    })
    // L0 材料组层（配额 = plan[0]）
    const l0Need = needOf(0)
    if (groupKeys.length && l0Need > 0) {
      // 随机洗牌选 seedMax 个组（层内多样性；组上限由 l0Need 兜住）
      const seedMax = Math.min(Math.max(1, Math.ceil(half / 3)), groupKeys.length)
      for (let gi = groupKeys.length - 1; gi > 0; gi--) {
        const gj = Math.floor(Math.random() * (gi + 1))
        ;[groupKeys[gi], groupKeys[gj]] = [groupKeys[gj], groupKeys[gi]]
      }
      for (const matKey of groupKeys.slice(0, seedMax)) {
        if (picked.length >= l0Need) break
        const ids = modIdx.get(matKey) || []
        if (!ids.length) continue
        // 整组捞齐：canonical_id IN (…) 定向查（主键索引，毫秒级）——成员按 seq 排序
        const placeholders = ids.map(() => '?').join(',')
        const members = layerQuery(`canonical_id IN (${placeholders})`, ids.length, ids)
          .sort((a: any, b: any) => Number(a.seq || 0) - Number(b.seq || 0) || String(a.canonical_id).localeCompare(String(b.canonical_id)))
        for (const r of members) {
          if (picked.length >= l0Need) break
          const cid = String(r.canonical_id || '')
          const q = poolRowToQuestion(r)
          if (q && cid && !seen.has(cid)) { picked.push(q); seen.add(cid) }
        }
      }
    }
    // L1 带图层（带图题必有配额——IMG-04 断言的确定性保证）
    // ⚠️ R48：去重判据必须用**原始行的 canonical_id**——poolRowToQuestion 返回对象
    // 的字段名是 `id`（练习链路契约），没有 canonicalId 字段；用 q.canonicalId 判重
    // 全是 undefined → seen 集合把不同题当同一题 → L1 只留 1 条（实测 12 轮恒 1）。
    for (const r of layerQuery("stem LIKE '%kgimg://%'", needOf(1))) {
      const cid = String(r.canonical_id || '')
      const q = poolRowToQuestion(r)
      if (q && cid && !seen.has(cid)) { picked.push(q); seen.add(cid) }
    }
    // L2 五维层（补足到 n；与 L1 去重）
    for (const r of layerQuery('LENGTH(reasoning) > 0', needOf(2))) {
      const cid = String(r.canonical_id || '')
      const q = poolRowToQuestion(r)
      if (q && cid && !seen.has(cid) && picked.length < n) { picked.push(q); seen.add(cid) }
    }
    // L3 普通层（兜底到 n；与 L1/L2 去重）
    for (const r of layerQuery('', needOf(3))) {
      const cid = String(r.canonical_id || '')
      const q = poolRowToQuestion(r)
      if (q && cid && !seen.has(cid) && picked.length < n) { picked.push(q); seen.add(cid) }
    }
    if (!picked.length) return { error: '统一池内无可用题', ...errFields('QUESTION_MISSING', '到「题库管理」安装题库后在「统一题库」重建') }
    const file = picked[0] && picked[0].paperFile ? String(picked[0].paperFile) : 'pool'
    /**
     * cycle-38（参数一致性·教训㊼ 同族）：**请求量 / 采纳量 / 实际上限 / 是否被截断**四者分开透出。
     *
     * ── 问题（实测）──
     * 客户端请求 `count=999` → 服务端 `Math.min(50, …)` 静默截到 50，
     * 而该模块只有 42 题可选 → 实返 42。响应里只有 `count: 42`，
     * **没有任何字段能区分「被上限截断」与「库内就只有这么多」**：
     *   · 判断推理 请求 50 → 返回 42（库里就 42 题）→ 用户以为丢了 8 题
     *   · 任意模块 请求 999 → 返回 50（被上限截断）→ 用户以为库很小
     * 两者在响应上完全同形，前端只能瞎猜（教训㊼：截断两侧各写一个数字）。
     *
     * ── 修法 ──
     * 透出 `requested`（原始请求量，未清洗）、`capped`（是否被 50 上限截断）、
     * `available`（本次实际可选总量 = 采纳数，即「库内有的」），
     * 三者的关系可被前端与测试机器校验：
     *   requested → [1..50] 上限截断 → n → 受库内库存约束 → picked.length
     * 保留 `count` 与 `quota` 原字段（向后兼容，零破坏）。
     */
    const requestedRaw = Number(count)
    const requested = Number.isFinite(requestedRaw) ? requestedRaw : 1
    const capped = requested > 50
    return {
      file,
      count: picked.length,
      questions: picked,
      quota: { total: n, plan, layers: ['material', 'image', 'dims', 'fallback'] },
      // —— 透明化三件套（新增，向后兼容）——
      requested,
      capped,
      available: picked.length,
    }
  }

  return {
    handle: handlePoolApi,
    sampleQuestions,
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
      for (const id of (Array.isArray(ids) ? ids : [])) {
        const key = String(id || '').trim()
        if (!key) continue
        const d = poolQuestionDetail(db, key)
        if (d) out.push(questionToLegacyRow(d))
      }
      return out
    },
  }
}

/**
 * 池行 → 练习链路的题目对象（形状与目录解析路径同形）。
 * 归一铁律：可空字段不臆造（缺失即空串，不填 0/占位）。
 *
 * ⚠️ `source` 字段：必须回填**真实上游源名**（`xingcezhenti` / `gk-tuxing` …），
 * 不可用 'pool' 之类的中性地名——客户端 `KG_SOURCE_META` 按源名渲染出处徽章
 * （错题本/练习卡的「来源」标签），填错会让用户看到「未知来源」，
 * 且 smoke SMOKE-HIST-12 会假红。存储层是**聚合层**，不是新的数据来源。
 */
export function poolRowToQuestion(r: any): any {
  if (!r) return null
  // cycle-38 阶段 2：五维标注注入 dims（形状对齐客户端 QwAnswerDims 契约——
  // study-view 的 QwQuestionCard 已消费 q.dims，零客户端改动即贯通）
  const dims: any = {}
  const reasoning = String(r.reasoning || '').trim()
  const fastest = String(r.fastest || '').trim()
  const pitfalls = String(r.pitfalls || '').trim()
  const mother = String(r.mother || '').trim()
  const kadian = String(r.kadian || '').trim()
  const doubt = String(r.doubt || '').trim()
  if (reasoning) dims.reasoning = reasoning
  if (fastest) dims.fastest = fastest
  if (pitfalls) dims.pitfalls = pitfalls
  if (mother) dims.mother = mother
  if (kadian) dims.kadian = kadian
  if (doubt) dims.doubt = doubt
  let options: any = {}
  const rawOpt = String(r.options || '').trim()
  if (rawOpt) {
    try {
      const parsed = JSON.parse(rawOpt)
      if (Array.isArray(parsed)) {
        // naoku 形态：[{key,label,html,is_answer}] → {A:'文本', ...}
        for (const o of parsed) {
          const k = String((o && o.key) || '').trim()
          if (!k) continue
          const txt = String((o && o.html) || (o && o.label) || '').trim()
          options[k] = txt
        }
      } else if (parsed && typeof parsed === 'object') {
        options = parsed
      }
    } catch { options = { raw: rawOpt } }
  }
  const answer = String(r.answer || '').trim()
  // 源名回填：池内 source_id 是上游仓库名（naoku/xingcezhenti/gk-tuxing…）
  const srcId = String(r.source_id || '').trim()
  const source = srcId && srcId !== 'pool' ? srcId : 'xingcezhenti'
  /**
   * 卷内题号（cycle-62 修复：用户报「题号显示 ?」）——**这是 /api/questions 的主投影路径**
   * （sampleQuestions → toLegacyShape），原实现硬编码 `number: 0` 且不发 `no`，
   * 而 `QwNumberBadge` 读 `q.no` / `QwQuestionCard` 读 `q.no` → 练习/专题链路的题号整段失效。
   *
   * 数据来源优先级：
   *   ① `r.seq`：question 表卷内序号（摄入时由源写入，76,240 题有值）
   *   ② 无则 0 —— 前端对 0/空显示 `?`（**不臆造编号**，宁缺毋滥）
   * `no` 与 `number` 同值双写：`no` 是真题卷/模考的既有字段名，`number` 是池原生名。
   */
  const seqNo = Number(r.seq || 0) || 0
  return {
    id: String(r.canonical_id || ''),
    no: seqNo,
    number: seqNo,
    type: String(r.qtype || ''),
    module: String(r.module || ''),
    exam: '',
    region: String(r.region || ''),
    year: String(r.year || ''),
    source,
    paperFile: String(r.paper || ''),
    qid: String(r.qid || ''),
    stem: String(r.stem || ''),
    options,
    correctAnswer: answer,
    analysis: String(r.analysis || ''),
    dims: Object.keys(dims).length ? dims : undefined,
    groupMaterial: String(r.group_material || ''),
    groupMaterialNo: Number(r.group_material_no || 0),
    materialRef: String(r.material_ref || ''),
    canonicalId: String(r.canonical_id || ''),
  }
}

/**
 * 单题聚合视图（一份题干 + N 处出处 + 关系邻居）。
 * 跨源聚合的呈现核心——DoD §11.2：同一道题多源出现 → 1 条结果 + N 处出处。
 */
export function poolQuestionDetail(db: any, canonicalId: string): any {
  try {
    const q = db.prepare(
      `SELECT canonical_id, qid, fp, source_id, local_key, module, category, kadian, qtype, ask_model,
        stem, options, answer, analysis, reasoning, fastest, pitfalls, mother, doubt, related,
        group_material, group_material_no, material_ref, images, has_image, freq, paper, region, year, seq
       FROM question WHERE canonical_id = ?`,
    ).get(canonicalId)
    if (!q) return null
    const sources = db.prepare(
      'SELECT source_id, local_key, paper, region, year, seq FROM question_source WHERE canonical_id = ? ORDER BY source_id, paper',
    ).all(canonicalId)
    const relations = db.prepare(
      'SELECT rel_type, src_kind, src_id, dst_kind, dst_id, weight FROM relation WHERE src_id = ? OR dst_id = ? LIMIT 60',
    ).all(canonicalId, canonicalId)
    let images: any[] = []
    try { images = JSON.parse(String(q.images || '[]')) } catch { images = [] }
    let options: any = {}
    try { options = JSON.parse(String(q.options || '{}')) } catch { options = { raw: String(q.options || '') } }
    return {
      canonicalId: q.canonical_id, qid: q.qid, fp: q.fp,
      module: q.module, category: q.category, kadian: q.kadian, qtype: q.qtype,
      stem: q.stem, options, answer: q.answer, analysis: q.analysis,
      /**
       * 五维标注（cycle-62 修复）：原 dims 缺 `analysis` 槽位 —— 消费方
       * `QwAnswerDims` 先读 `d.analysis`，缺了才回落到平铺 `q.analysis`。
       * 语义上空槽 + 回落能出内容，但**五维面板的「解析」卡片样式与其它五维不一致**
       * （回落分支用的是裸「📖 解析」块，不是 DimBlock 色板）。补齐后六维同构。
       */
      dims: { analysis: q.analysis, reasoning: q.reasoning, fastest: q.fastest, pitfalls: q.pitfalls, mother: q.mother, doubt: q.doubt, askModel: q.ask_model },
      related: q.related, groupMaterial: q.group_material, groupMaterialNo: q.group_material_no,
      materialRef: q.material_ref, images, hasImage: Number(q.has_image || 0),
      freq: q.freq, paper: q.paper, region: q.region, year: q.year,
      /** 卷内序号（question.seq；出处侧 seq 更权威，见出站映射的 no/number） */
      seq: Number(q.seq || 0),
      sources, sourceCount: sources.length,
      relations,
    }
  } catch {
    return null
  }
}
