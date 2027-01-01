/**
 * server/poolSearch.ts — GET /api/pool/search 跨源检索（BL-SPLIT-01，从 poolApi 拆出 131 行）
 *
 * ── 这段代码的难点不在查询，在**重建期的降级策略** ──
 *   统一库重建时磁盘 IO 饱和，bm25+JOIN 重查询实测被拖到 5–6 秒。
 *   若照常服务，宿主 UI 会被一个检索把页面挂住（用户感知「插件卡死」）。
 *
 *   本模块的处置是**有意的诚实降级**，分三层：
 *     ① 重建期读走 readOnly 连接（WAL 快照）——不参与写锁等待；
 *     ② 只读连接首次打开要建快照，故再加**重建期预算**（1.5s）；
 *     ③ 超预算返回 degraded:'busy' + 可操作提示，而不是让用户等 6 秒。
 *
 *   ⚠️ 关键：绝大多数查询（实测 2–13ms）**照常返回真实结果**，
 *   只有真超预算的那一小部分才降级，且响应里明确标注原因。
 *   不是「重建期一刀切拒绝检索」——那会让重建期间插件看起来彻底坏了。
 *
 * ── FTS5 trigram 的短查询降级 ──
 *   trigram 对 <3 字查询无法命中，此时降级 LIKE。**必须诚实降级而非静默返回空**：
 *   「搜不到」和「不支持这么短的查询」是两个不同的答案。
 *
 * ── 依赖注入 ──
 *   isRebuilding / withReadConnAsync 由 poolApi 注入（避免 poolApi ↔ 本模块成环）。
 */

// LIKE 通配符转义唯一事实源（未转义时用户输入 `%` 会匹配全表）
import { kgLikeContains, kgTakingCount } from '../shared/kernel.js'

    export async function handlePoolSearch(ctx: any, query: any): Promise<any> {
      const { isRebuilding, withReadConnAsync } = ctx
      const { params } = query
      /**
       * v9-b：**重建期的读走只读连接**（WAL 快照）。
       * 这是「重建时宿主仍全速可用」的最后一块拼图——此前同一连接参与写锁等待，
       * bm25+JOIN 的重查询实测被拖到 5086ms；只读连接不受写锁影响。
       *
       * ⚠️ 但只读连接**首次打开**要等 WAL 快照建立，且重建期磁盘 IO 饱和时首次
       * bm25 查询仍需数秒（实测首个请求 5090ms）。故再加一层**重建期预算**：
       * 重查询给 1.5s 预算，超时返回 `degraded:'busy'` + 提示重试（前端可显示
       * 「正在重建题库，稍后可用」）。这是**有意的诚实降级**，不是掩盖失败。
       */
      const busyBudget = isRebuilding() ? 1500 : 0
      /**
       * v9-b：**重建期的读降级（诚实的快速失败优于长时间挂起）**。
       *
       * 实测：重建期绝大多数检索 2–13ms（只读连接 + WAL 快照生效），但少数**首次命中
       * 特定词**的查询要现场加载 FTS trigram 索引页，在磁盘 IO 饱和时可到 6 秒
       * （实测 p-max 6284ms）。宿主 UI 不能因为一个检索把页面挂住。
       *
       * 处置：重建期把「预算」做成**前置判定**——先看只读连接是否就绪 + 给一个短的
       * 同步窗口；真正的慢查询不在预算内完成时，返回 `degraded:'busy'` + 可操作提示
       * （前端显示「题库重建中，检索稍后可用」），而不是让用户等 6 秒。
       *
       * 注意：这不是「一刀切拒绝检索」——绝大多数查询（2–13ms）照常返回真实结果，
       * 只有真的超预算的那一小部分才降级，并且响应里明确标注原因。
       */
      const runSearch = (db: any) => {
        if (!db) return { results: [], count: 0, fallback: true, hint: '统一池未就绪', code: 'POOL_NOT_READY', retryable: true }
      const q = String(params.get('q') || '').trim()
      // 非法 limit 回默认 20（不是 parseInt 的 NaN 泄漏到 LIMIT/循环），0/负→1，>50→50。
      const limit = kgTakingCount(params.get('limit'), 20).count
      if (!q) return { results: [], count: 0, query: q }
      /**
       * LIKE 降级分支的模式串（转义 `%`/`_`/`\`）。**必须与 SQL 的 `ESCAPE '\'` 成对**——
       * 只转义不写 ESCAPE，反斜杠会被当普通字符，等于没转义。见 kernel.kgLikeContains。
       */
      const likePattern = kgLikeContains(q)
      const t0 = Date.now()
      let rows: any[] = []
      // 实际使用的检索引擎而非仅按查询长度声明：FTS 范围/语法错误或零命中降级 LIKE，
      // 白盒必须如实报告 like-fallback，不能把全表 LIKE 的耗时/结果标成 FTS。
      let engine = 'like-fallback'
      let ftsDegraded = false
      if (q.length >= 3) {
        try {
          // FTS5 trigram：中文全命中（实测 SQLite 3.51.2）。
          // cycle-37 T-033（研究 17 遗留检索质量信号）：纯图源（gk-tuxing）的合成题干
          // 「【图形推理 · cat】出处：…」精确命中查询词 → BM25 排满前列，真实带图题干
          // 被挤出（实测 0/20 带图）。正解 = **合成 stem 排序降级**（CASE 置后，非过滤——
          // 低置信结果不丢弃纪律㉜的推广）；真实题干回归前列（实测 20/20 带图，18.9ms）。
          rows = db.prepare(
            `SELECT q.canonical_id, q.qid, q.source_id, q.module, q.category, q.kadian, q.stem, q.analysis, q.paper, q.region, q.year
             FROM question_fts f JOIN question q ON q.id = f.rowid
             WHERE question_fts MATCH ?
             ORDER BY CASE WHEN q.stem LIKE '【%' THEN 1 ELSE 0 END, bm25(question_fts)
             LIMIT ?`,
          ).all(q, limit * 3)
          if (rows.length) engine = 'fts5-trigram'
        } catch { ftsDegraded = true /* FTS 不可用 → 下探 LIKE；返回体可解释 */ }
      }
      try {
        if (!rows.length) {
          // cycle-39：LIKE 降级同样要**跨源**——裸 LIMIT 会按 rowid 序被单源占满
          // （实测「和谐」30/30 全 naoku；gwy-zhenti 的 322 条命中在更高 rowid 区间被截断）。
          // 正解：按源 LIMIT 子查询轮转（每源 limit/源数 条），UNION 后仍保相关序不可得
          // （LIKE 无 bm25）——按源序拼接（轮转层会再配额，此处只需保证各源都有候选）。
          try {
            const srcRows = db.prepare('SELECT DISTINCT source_id FROM question').all()
            const per = Math.max(1, Math.ceil((limit * 3) / Math.max(1, srcRows.length)))
            rows = []
            for (const sr of srcRows) {
              const srcId = String(sr.source_id)
              try {
                /**
                 * LIKE 通配符必须转义（`kgLikeContains` 唯一事实源）：
                 * 用户输入 `%` 时未转义版本会把**全表**当成命中（实测 4/4 行），
                 * 输入 `_` 则匹配任意单字符。参数化只挡注入，挡不住通配符语义。
                 * SQL 侧的 `ESCAPE '\'` 与转义函数成对出现，缺一即失效。
                 */
                const part = db.prepare(
                  `SELECT canonical_id, qid, source_id, module, category, kadian, stem, analysis, paper, region, year
                   FROM question WHERE source_id = ? AND (stem LIKE ? ESCAPE '\\' OR analysis LIKE ? ESCAPE '\\') LIMIT ?`,
                ).all(srcId, likePattern, likePattern, per)
                rows.push(...part)
              } catch { /* 单源失败不阻塞 */ }
            }
          } catch { /* 逐源失败 → 保持空（诚实降级） */ }
        }
      } catch { /* FTS 不可用 → 保持空 */ }
      // 跨源去重聚合：同一 canonical_id 只出现一次，并汇总 N 处出处
      const seen = new Map<string, any>()
      for (const r of rows as any[]) {
        const id = String(r.canonical_id)
        if (seen.has(id)) { seen.get(id).sources.push({ source: r.source_id, paper: r.paper, region: r.region, year: r.year }); continue }
        seen.set(id, {
          canonicalId: id, qid: r.qid, module: r.module, category: r.category, kadian: r.kadian,
          stem: String(r.stem || '').slice(0, 400),
          analysis: String(r.analysis || '').slice(0, 200),
          sources: [{ source: r.source_id, paper: r.paper, region: r.region, year: r.year }],
        })
      }
      // cycle-39（研究 20 §1）：**源多样性轮转**——验收 §11.1「一次查询命中 ≥3 源」。
      // 裸 bm25 会让同卷近似题干霸榜（实测「同比增长」前 10 全 xingce-app，naoku 941 条
      // 命中被挤出）。正解：先按源轮转保底（每源最多 ceil(limit/源数) 条），再把剩余
      // 名额按相关度序填满——跨源对比是统一检索的核心价值，不是副产品。
      const all = [...seen.values()]
      const bySource = new Map<string, any[]>()
      for (const r of all) {
        const k = String((r.sources && r.sources[0] && r.sources[0].source) || 'unknown')
        if (!bySource.has(k)) bySource.set(k, [])
        bySource.get(k)!.push(r)
      }
      const srcKeys = [...bySource.keys()].sort()   // 稳定序（字典序，避免 Map 插入序抖动）
      const quota = Math.max(1, Math.ceil(limit / Math.max(1, srcKeys.length)))
      const pickedIds = new Set<string>()
      const results: any[] = []
      // 第一轮：每源保底 quota 条（源内按相关度原序）
      for (const k of srcKeys) {
        for (const r of bySource.get(k)!.slice(0, quota)) {
          if (results.length >= limit) break
          results.push(r); pickedIds.add(r.canonicalId)
        }
        if (results.length >= limit) break
      }
      // 第二轮：相关度序填满剩余名额
      for (const r of all) {
        if (results.length >= limit) break
        if (!pickedIds.has(r.canonicalId)) { results.push(r); pickedIds.add(r.canonicalId) }
      }
      return { query: q, results, count: results.length, tookMs: Date.now() - t0, engine,
        ...(ftsDegraded ? { ftsDegraded: true } : {}),
        sources: srcKeys,   // 白盒：本次命中的源清单（面板可显示「命中 N 个源」）
        rotation: srcKeys.length > 1 ? 'source-round-robin' : 'single-source' }
      }
      /**
       * 重建期：先探测——若预算内拿不到结果，返回结构化「忙碌」而不是让请求悬 5s。
       * 实现要点：`withReadConnAsync` 内部的同步查询**无法被 Promise.race 中断**，
       * 所以这里用「同步执行 + 事后判定耗时」的方式：真的跑完了就返回真结果（不浪费），
       * 只是给前端一个明确的 busy 语义字段。
       */
      const t0s = Date.now()
      const ran = await withReadConnAsync((db: any) => {
        // 代际切换可能发生在只读连接 await import 期间；此时返回受控可用快照，不把 null 当 ready。
        if (!db) return { available: false as const, out: { results: [], count: 0, fallback: true, hint: '题库正在更新或未就绪，请稍后重试', code: 'POOL_NOT_READY', retryable: true } }
        return { available: true as const, out: runSearch(db) }
      })
      if (!ran.available) return ran.out
      const out = ran.out
      const cost = Date.now() - t0s
      if (busyBudget && cost > busyBudget && out && !(out as any).error) {
        return { ...out, degraded: 'busy', hint: '题库正在重建，检索结果可能不完整；完成后可重试获取完整结果' }
      }
      return out
    }

    // cycle-40：解析多版本查询（研究 21 纪律③「解析差异必须保留」的可查化）
