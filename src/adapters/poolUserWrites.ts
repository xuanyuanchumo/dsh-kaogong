/**
 * adapters/poolUserWrites.ts — 用户态数据的写入/读取（BL-SPLIT-01，从 poolDb 拆出 396 行）
 *
 * ── 「用户态」与「派生库」的区别（本文件的存在理由）──
 *   poolDb 里有两类写入，语义完全不同：
 *     · **派生库**（question/relation/question_source/knowledge …）：
 *       由题库**自动重建**产生，丢了可以重灌；写入是幂等 upsert，按 canonical_id 聚合。
 *     · **用户态**（本文件）：练习会话、导入批次、检索流水、快照、设置、属性 ——
 *       由**用户行为**产生，**丢了不可恢复**（进度/打卡/补录记录）。
 *
 *   混在一个文件里的实际代价：改「用户态写入」时要在一堆题库 SQL 里找到自己那行，
 *   而「这段代码的数据丢了能不能重建」这个关键问题在 2000 行里没有答案。
 *   现在文件边界即答案：**本文件里的表，删了就真没了**。
 *
 * ── 租户隔离（每个函数都带 ws）──
 *   全部函数的第二个参数是 `ws`（工作区命名空间），这是跨项目隔离的唯一手段。
 *   新增函数若漏掉 ws，会让 A 项目的练习记录出现在 B 项目里（cycle-17 真实事故）。
 *
 * ── 与 progress.json 的关系 ──
 *   这些表是**镜像与分析流水**，不是权威（权威在 progress.json，见 poolProgressMirror）。
 *   因此写失败不阻断用户操作，但**必须计数可查**（白盒 writeQueue 面板）。
 */

/** 刷题会话 upsert（开始/心跳/提交共用；幂等：同 ws+session_id 覆盖头信息与累计） */
export function putPracticeSession(db: any, ws: string, s: any): boolean {
  if (!db || !ws || !s || !s.sessionId) return false
  try {
    db.prepare(
      `INSERT INTO practice_session(ws,session_id,mode,origin,module,kadian,paper_id,
         started_at,ended_at,elapsed_ms,total,answered,correct,wrong,status,meta)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(ws, session_id) DO UPDATE SET
         mode=excluded.mode, origin=excluded.origin, module=excluded.module, kadian=excluded.kadian,
         paper_id=excluded.paper_id,
         started_at=COALESCE(practice_session.started_at, excluded.started_at),
         ended_at=COALESCE(excluded.ended_at, practice_session.ended_at),
         elapsed_ms=COALESCE(excluded.elapsed_ms, practice_session.elapsed_ms),
         total=COALESCE(excluded.total, practice_session.total),
         answered=COALESCE(excluded.answered, practice_session.answered),
         correct=COALESCE(excluded.correct, practice_session.correct),
         wrong=COALESCE(excluded.wrong, practice_session.wrong),
         status=COALESCE(excluded.status, practice_session.status),
         meta=COALESCE(excluded.meta, practice_session.meta)`,
    ).run(
      String(ws), String(s.sessionId), String(s.mode || 'practice'), String(s.origin || ''),
      String(s.module || ''), String(s.kadian || ''), String(s.paperId || ''),
      s.startedAt == null ? null : Number(s.startedAt),
      s.endedAt == null ? null : Number(s.endedAt),
      s.elapsedMs == null ? null : Number(s.elapsedMs),
      s.total == null ? null : Number(s.total),
      s.answered == null ? null : Number(s.answered),
      s.correct == null ? null : Number(s.correct),
      s.wrong == null ? null : Number(s.wrong),
      s.status == null ? null : String(s.status),
      s.meta == null ? null : JSON.stringify(s.meta),
    )
    return true
  } catch { return false }
}

/** 会话列表（刷题管理面板：按 started_at 倒序，可过滤状态/模式） */
export function listPracticeSessions(db: any, ws: string, opts: { status?: string, limit?: number } = {}): any[] {
  if (!db || !ws) return []
  try {
    const where = ['ws = ?']
    const args: any[] = [String(ws)]
    if (opts.status) { where.push('status = ?'); args.push(String(opts.status)) }
    const rows = db.prepare(
      `SELECT session_id, mode, origin, module, kadian, paper_id, started_at, ended_at, elapsed_ms,
         total, answered, correct, wrong, status, meta
       FROM practice_session WHERE ${where.join(' AND ')} ORDER BY started_at DESC LIMIT ?`,
    ).all(...args, Math.max(1, Math.min(200, Number(opts.limit || 30)))) as any[]
    return rows.map(r => ({
      sessionId: r.session_id, mode: r.mode, origin: r.origin, module: r.module, kadian: r.kadian,
      paperId: r.paper_id, startedAt: r.started_at, endedAt: r.ended_at, elapsedMs: r.elapsed_ms,
      total: r.total, answered: r.answered, correct: r.correct, wrong: r.wrong, status: r.status,
      // rate 由真实判分量派生（answered=0 → null，不臆造 0%）
      rate: Number(r.answered) ? Math.round(Number(r.correct || 0) / Number(r.answered) * 100) : null,
      meta: (() => { try { return r.meta ? JSON.parse(String(r.meta)) : null } catch { return null } })(),
    }))
  } catch { return [] }
}

/** 刷题会话聚合统计（「今天刷了多少/各模式分布」的白盒口径） */
export function practiceSessionStats(db: any, ws: string): any {
  if (!db || !ws) return null
  try {
    const agg = db.prepare(
      `SELECT COUNT(*) sessions, COALESCE(SUM(answered),0) answered, COALESCE(SUM(correct),0) correct,
         COALESCE(SUM(elapsed_ms),0) elapsedMs,
         SUM(CASE WHEN status='submitted' THEN 1 ELSE 0 END) submitted,
         SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) active
       FROM practice_session WHERE ws=?`,
    ).get(String(ws)) as any
    const byMode = db.prepare(
      'SELECT mode, COUNT(*) c, COALESCE(SUM(answered),0) answered FROM practice_session WHERE ws=? GROUP BY mode ORDER BY c DESC',
    ).all(String(ws)) as any[]
    return {
      sessions: Number(agg?.sessions || 0),
      answered: Number(agg?.answered || 0),
      correct: Number(agg?.correct || 0),
      elapsedMs: Number(agg?.elapsedMs || 0),
      submitted: Number(agg?.submitted || 0),
      active: Number(agg?.active || 0),
      rate: Number(agg?.answered) ? Math.round(Number(agg.correct || 0) / Number(agg.answered) * 100) : null,
      byMode: byMode.map(r => ({ mode: String(r.mode || ''), sessions: Number(r.c || 0), answered: Number(r.answered || 0) })),
    }
  } catch { return null }
}

/** 补录批次 + 条目（同一事务；幂等 upsert） */
export function putImportBatch(db: any, ws: string, batch: any, items: any[] = []): boolean {
  if (!db || !ws || !batch || !batch.batchId) return false
  try {
    db.exec('BEGIN')
    db.prepare(
      `INSERT INTO import_batch(ws,batch_id,at,source,book,total,accepted,conflicts,rejected,imported_total,status,undone_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(ws, batch_id) DO UPDATE SET
         at=excluded.at, source=excluded.source, book=excluded.book, total=excluded.total,
         accepted=excluded.accepted, conflicts=excluded.conflicts, rejected=excluded.rejected,
         imported_total=excluded.imported_total, status=excluded.status, undone_at=excluded.undone_at`,
    ).run(
      String(ws), String(batch.batchId), Number(batch.at || Date.now()),
      String(batch.source || ''), String(batch.book || ''),
      Number(batch.total || 0), Number(batch.accepted || 0),
      Number(batch.conflicts || 0), Number(batch.rejected || 0),
      Number(batch.importedTotal || 0), String(batch.status || 'active'),
      batch.undoneAt == null ? null : Number(batch.undoneAt),
    )
    const ins = db.prepare(
      `INSERT INTO import_item(ws,batch_id,sig,module,stem,result,user_answer,correct_answer,is_correct,
         happened_at,source,canonical_id,at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(ws, batch_id, sig) DO UPDATE SET
         module=excluded.module, stem=excluded.stem, result=excluded.result,
         user_answer=excluded.user_answer, correct_answer=excluded.correct_answer,
         is_correct=excluded.is_correct, happened_at=excluded.happened_at,
         source=excluded.source, canonical_id=excluded.canonical_id, at=excluded.at`,
    )
    for (const it of items) {
      if (!it || !it.sig) continue
      ins.run(
        String(ws), String(batch.batchId), String(it.sig), String(it.module || ''),
        String(it.stem || '').slice(0, 2000), String(it.result || 'unknown'),
        String(it.userAnswer || ''), String(it.correctAnswer || ''),
        it.isCorrect === null || it.isCorrect === undefined ? null : (it.isCorrect ? 1 : 0),
        it.happenedAt == null ? null : String(it.happenedAt),
        String(it.source || ''), String(it.canonicalId || ''), Number(it.at || Date.now()),
      )
    }
    db.exec('COMMIT')
    return true
  } catch {
    try { db.exec('ROLLBACK') } catch { /* 回滚失败不掩盖原错 */ }
    return false
  }
}

/** 批次撤销（软删：status='undone'；条目保留供审计——「撤了什么」是可查事实） */
export function undoSImportBatch(db: any, ws: string, batchId: string): boolean {
  if (!db || !ws || !batchId) return false
  try {
    db.prepare("UPDATE import_batch SET status='undone', undone_at=? WHERE ws=? AND batch_id=?")
      .run(Date.now(), String(ws), String(batchId))
    return true
  } catch { return false }
}

export interface UndoImportDecision {
  deleted: Set<string>
  released: Set<string>
  absent: Set<string>
  /** 库中由其他批/已有在线行情拥有的行：不能沿用请求批次的 JSON 归属。 */
  otherOwner: Map<string, { origin_batch: string | null; historical: boolean }>
  /** 已在线行经真实库读取的最新错误次数；JSON 滞后时只保留最新数值，不回写其老值。 */
  onlineCounts: Map<string, number>
}

/**
 * DATA-27：批次软删、只删除纯纸质错题/解除在线错题归属、JSON 候选落盘，共用一个 SAVEPOINT。
 * DB 删除或 JSON 保存任何一步失败都回滚到保存点，调用者不会提前看到成功。
 * persist 的返回值决定 JSON 是否已可靠写出；抛错/返回 false 时数据库保持调用前版本。
 * snapshotHasOnline 对旧快照无书面标记但在线答过的题保守保留，避免基线坏数据修复时再丢进度。
 */
export function undoImportWrongRows(
  db: any, ws: string, batchId: string, sigs: string[],
  persist: (decision: UndoImportDecision) => boolean,
  snapshotHasOnline: (sig: string) => boolean = () => false,
  recoverBatch?: { at?: number; source?: string | null; count?: number; accepted?: number },
): { ok: boolean; removed: number; reason?: 'missing' | 'save' | 'db' } {
  if (!db || !ws || !batchId || typeof persist !== 'function') return { ok: false, removed: 0, reason: 'db' }
  const savepoint = 'kg_data27_undo_batch'
  let removed = 0
  let reason: 'missing' | 'save' | 'db' = 'db'
  try {
    db.exec('SAVEPOINT ' + savepoint)
    try {
      const exists = db.prepare('SELECT status FROM import_batch WHERE ws=? AND batch_id=?').get(String(ws), String(batchId)) as any
      if (!exists) {
        // 旧版本只写 JSON 或镜像失败时数据库还没有台账：补一条真实审计 tombstone，
        // 只有有效 JSON 中的批次会被恢复；缺失 JSON 的请求在调用方拒绝，不创建 tombstone。
        if (!recoverBatch) { reason = 'missing'; throw new Error('undo batch missing') }
        db.prepare(`INSERT INTO import_batch(ws,batch_id,at,source,book,total,accepted,conflicts,rejected,imported_total,status,undone_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,'undone',?)`).run(String(ws), String(batchId), Number(recoverBatch.at || Date.now()),
          String(recoverBatch.source || ''), '', Number(recoverBatch.count || 0),
          Number(recoverBatch.accepted || recoverBatch.count || 0), 0, 0, Number(recoverBatch.count || 0), Date.now())
      }
      if (exists && exists.status !== 'undone' && exists.status !== 'active') throw new Error('undo batch state invalid')
      if (exists && exists.status === 'active') {
        db.prepare("UPDATE import_batch SET status='undone', undone_at=? WHERE ws=? AND batch_id=?").run(Date.now(), String(ws), String(batchId))
      }
      const decision: UndoImportDecision = { deleted: new Set(), released: new Set(), absent: new Set(), otherOwner: new Map(), onlineCounts: new Map() }
      for (const sig of new Set(sigs.map(String))) {
        const row = db.prepare('SELECT sig, origin_batch, historical, box, consecutive, last_result, wrong_count FROM wrong_book WHERE ws=? AND sig=?').get(String(ws), sig) as any
        if (!row) { decision.absent.add(sig); continue }
        // 别的批次/在线新题的属主不是本批：不删不改，JSON 只可解除已撤销批次的残余归属。
        if (row.origin_batch !== batchId) {
          decision.otherOwner.set(sig, { origin_batch: row.origin_batch || null, historical: !!row.historical })
          continue
        }
        const online = row.historical === 0 || row.historical === false || Number(row.box || 0) > 1 || Number(row.consecutive || 0) > 0 || String(row.last_result || '').trim() !== '' || snapshotHasOnline(sig)
        if (online) {
          decision.onlineCounts.set(sig, Number(row.wrong_count || 0))
          db.prepare('UPDATE wrong_book SET origin_batch=NULL, historical=0 WHERE ws=? AND sig=?').run(String(ws), sig)
          decision.released.add(sig)
        } else {
          const deleted = db.prepare('DELETE FROM wrong_book WHERE ws=? AND sig=?').run(String(ws), sig)
          removed += Number(deleted.changes || 0)
          decision.deleted.add(sig)
        }
      }
      let persisted = false
      try { persisted = persist(decision) === true } catch { reason = 'save'; throw new Error('undo json persist failed') }
      if (!persisted) { reason = 'save'; throw new Error('undo json not persisted') }
      db.exec('RELEASE ' + savepoint)
    } catch (error) {
      try { db.exec('ROLLBACK TO ' + savepoint) } catch { /* 保留原错误 */ }
      try { db.exec('RELEASE ' + savepoint) } catch { /* 保留原错误 */ }
      throw error
    }
    return { ok: true, removed }
  } catch { return { ok: false, removed: 0, reason } }
}

/** 补录批次列表（倒序 + 条目数） */
export function listImportBatches(db: any, ws: string, limit = 30): any[] {
  if (!db || !ws) return []
  try {
    return (db.prepare(
      `SELECT b.batch_id, b.at, b.source, b.book, b.total, b.accepted, b.conflicts, b.rejected,
         b.imported_total, b.status, b.undone_at,
         (SELECT COUNT(*) FROM import_item i WHERE i.ws=b.ws AND i.batch_id=b.batch_id) items
       FROM import_batch b WHERE b.ws=? ORDER BY b.at DESC LIMIT ?`,
    ).all(String(ws), Math.max(1, Math.min(200, Number(limit || 30)))) as any[]).map(r => ({
      batchId: String(r.batch_id), at: Number(r.at || 0), source: r.source || null, book: r.book || null,
      total: Number(r.total || 0), accepted: Number(r.accepted || 0),
      conflicts: Number(r.conflicts || 0), rejected: Number(r.rejected || 0),
      importedTotal: Number(r.imported_total || 0), status: String(r.status || 'active'),
      undoneAt: r.undone_at == null ? null : Number(r.undone_at), items: Number(r.items || 0),
    }))
  } catch { return [] }
}

/** 已补录指纹集合（幂等判据——跨批次、跨进程稳定） */
export function importedSigs(db: any, ws: string): Set<string> {
  const out = new Set<string>()
  if (!db || !ws) return out
  try {
    for (const r of db.prepare(
      "SELECT DISTINCT i.sig FROM import_item i JOIN import_batch b ON b.ws=i.ws AND b.batch_id=i.batch_id WHERE i.ws=? AND i.result <> '' AND COALESCE(b.status,'active') <> 'undone'",
    ).all(String(ws)) as any[]) {
      out.add(String(r.sig))
    }
  } catch { /* 降级为空集（调用方回退 JSON 台账） */ }
  return out
}

/** 检索流水记录（白盒：哪个 provider 慢/常空） */
export function putSearchEvent(db: any, ev: { ws?: string, provider: string, query?: string, total?: number, tookMs?: number, tier?: string }): boolean {
  if (!db || !ev || !ev.provider) return false
  try {
    db.prepare(
      'INSERT INTO search_event(at, ws, provider, query, total, took_ms, tier) VALUES(?,?,?,?,?,?,?)',
    ).run(new Date().toISOString(), String(ev.ws || ''), String(ev.provider),
      String(ev.query || '').slice(0, 200), Number(ev.total || 0), Number(ev.tookMs || 0), String(ev.tier || ''))
    return true
  } catch { return false }
}

/** 检索流水聚合（白盒面板：provider 维度 p50 耗时 + 空命中率） */
export function searchEventStats(db: any, limit = 10): any[] {
  if (!db) return []
  try {
    const rows = db.prepare(
      `SELECT provider, COUNT(*) calls, SUM(total) hits, SUM(CASE WHEN total=0 THEN 1 ELSE 0 END) empty,
         AVG(took_ms) avgMs, MAX(took_ms) maxMs
       FROM search_event GROUP BY provider ORDER BY calls DESC LIMIT ?`,
    ).all(Math.max(1, Math.min(50, limit))) as any[]
    return rows.map(r => ({
      provider: String(r.provider), calls: Number(r.calls || 0), hits: Number(r.hits || 0),
      empty: Number(r.empty || 0),
      // 空命中率：调用数为 0 时 null（不臆造 0%）
      emptyRate: Number(r.calls) ? Math.round(Number(r.empty || 0) / Number(r.calls) * 100) : null,
      avgMs: r.avgMs == null ? null : Math.round(Number(r.avgMs) * 10) / 10,
      maxMs: r.maxMs == null ? null : Number(r.maxMs),
    }))
  } catch { return [] }
}

/* ══ 知识节点 / 资产登记（cycle-35 schema v2）══ */

/**
 * 登记一个知识节点（方法论文档 / 考点 MOC / 技能文档）。
 * 幂等 UPSERT（kn_id 唯一）。body 截断保护（方法论全文可能很大——
 * 库体积纪律：媒体/全文走引用，body 只存检索所需的正文摘要级内容，上限 64KB）。
 */
export function putKnowledge(
  db: any, knId: string, kind: string, module: string,
  title: string, body: string, path: string, sourceId: string, meta = '',
): boolean {
  if (!knId || !kind) return false
  try {
    db.prepare(
      `INSERT INTO knowledge(kn_id,kind,module,title,body,path,source_id,meta)
       VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(kn_id) DO UPDATE SET
         kind=excluded.kind, module=excluded.module, title=excluded.title,
         body=excluded.body, path=excluded.path, source_id=excluded.source_id, meta=excluded.meta`,
    ).run(knId, kind, String(module || ''), String(title || ''), String(body || '').slice(0, 65536),
      String(path || ''), String(sourceId || ''), String(meta || '').slice(0, 8192))
    return true
  } catch { return false }
}

/**
 * 登记一个资产（L1 资产账本——文件级**引用**而非复制：铁律①「图片只引用不复制」对文档同样适用）。
 * 幂等 UPSERT（source_id + rel_path 唯一）。
 */
export function putAsset(
  db: any, sourceId: string, relPath: string, kind: string,
  byteSize = 0, contentHash = '', mtimeMs = 0,
): boolean {
  if (!sourceId || !relPath) return false
  try {
    db.prepare(
      `INSERT INTO asset(source_id,rel_path,kind,byte_size,content_hash,mtime_ms)
       VALUES(?,?,?,?,?,?)
       ON CONFLICT(source_id, rel_path) DO UPDATE SET
         kind=excluded.kind, byte_size=excluded.byte_size,
         content_hash=excluded.content_hash, mtime_ms=excluded.mtime_ms`,
    ).run(sourceId, relPath, String(kind || 'doc'), Number(byteSize || 0), String(contentHash || ''), Number(mtimeMs || 0))
    return true
  } catch { return false }
}

/** 同步登记 source 目录行（注册表 → source 表——cycle-35：注册表与库内 source 表必须一致）
 *
 * cycle-61 v9：补 health / last_ingest_* / question_count 的**可选**写入路径。
 * health 词表（ok/empty/half-clone/no-git/absent/unknown）——布尔表达不了状态机（教训㊻）；
 * 不可探测的量保留 NULL（降级），绝不用 0 冒充。
 */
export function putSource(
  db: any, id: string, tier: string, upstreamUrl: string, localRoot: string,
  extra: { health?: string | null, questionCount?: number | null, lastIngestAt?: string | null, lastIngestMs?: number | null, note?: string | null } = {},
): boolean {
  if (!id) return false
  try {
    db.prepare(
      `INSERT INTO source(id,tier,upstream_url,local_root,head_sha,cloned_at,file_count,byte_size,content_hash,
         health,last_ingest_at,last_ingest_ms,question_count,note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         tier=excluded.tier, upstream_url=excluded.upstream_url, local_root=excluded.local_root,
         -- 健康/统计字段「有值才覆盖」（未探测时不得把既有事实洗成空）
         health=COALESCE(excluded.health, source.health),
         last_ingest_at=COALESCE(excluded.last_ingest_at, source.last_ingest_at),
         last_ingest_ms=COALESCE(excluded.last_ingest_ms, source.last_ingest_ms),
         question_count=COALESCE(excluded.question_count, source.question_count),
         note=COALESCE(excluded.note, source.note)`,
    ).run(id, String(tier || 'optional'), String(upstreamUrl || ''), String(localRoot || ''),
      '', new Date().toISOString(), 0, 0, '',
      extra.health ?? null, extra.lastIngestAt ?? null,
      extra.lastIngestMs == null ? null : Number(extra.lastIngestMs),
      extra.questionCount == null ? null : Number(extra.questionCount),
      extra.note ?? null)
    return true
  } catch { return false }
}

/** 更新源健康态（题库管理探测/安装/删除后调用；幂等） */
export function putSourceHealth(db: any, id: string, health: string, note?: string): boolean {
  if (!db || !id) return false
  try {
    db.prepare(
      `INSERT INTO source(id,tier,upstream_url,local_root,head_sha,cloned_at,file_count,byte_size,content_hash,health,note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET health=excluded.health, note=COALESCE(excluded.note, source.note)`,
    ).run(id, 'optional', '', '', '', new Date().toISOString(), 0, 0, '', String(health), note ?? null)
    return true
  } catch { return false }
}

/* ══ cycle-61 v9：派生快照（入库，取代 data/*.json 旁挂文件）══ */

/**
 * 写派生快照（幂等 upsert）。
 * @param fixtureHash 用于失效判定（与既有快照 fixtureHash 语义一致）
 */
export function putSnapshot(db: any, key: string, value: any, fixtureHash = ''): boolean {
  if (!db || !key) return false
  try {
    const json = JSON.stringify(value)
    db.prepare(
      `INSERT INTO snapshot(key,v,fixture_hash,built_at,bytes) VALUES(?,?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET v=excluded.v, fixture_hash=excluded.fixture_hash,
         built_at=excluded.built_at, bytes=excluded.bytes`,
    ).run(String(key), json, String(fixtureHash || ''), new Date().toISOString(), json.length)
    return true
  } catch { return false }
}

/** 读派生快照：不存在/损坏返回 null（诚实降级，调用方自行重建） */
export function getSnapshot(db: any, key: string): any {
  if (!db) return null
  try {
    const row = db.prepare('SELECT v, fixture_hash, built_at FROM snapshot WHERE key=?').get(String(key)) as any
    if (!row) return null
    return { value: JSON.parse(String(row.v || 'null')), fixtureHash: String(row.fixture_hash || ''), builtAt: String(row.built_at || '') }
  } catch { return null }
}

/* ══ cycle-61 v9：应用设置（单一事实源）══ */

/** 写设置（值 JSON 序列化；幂等） */
export function putSetting(db: any, k: string, v: any): boolean {
  if (!db || !k) return false
  try {
    db.prepare(
      `INSERT INTO app_setting(k,v,updated_at) VALUES(?,?,?)
       ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at`,
    ).run(String(k), JSON.stringify(v ?? null), new Date().toISOString())
    return true
  } catch { return false }
}

/** 读设置：缺失返回 undefined（区别于「显式 null」——调用方可判定默认值） */
export function getSetting(db: any, k: string): any {
  if (!db) return undefined
  try {
    const row = db.prepare('SELECT v FROM app_setting WHERE k=?').get(String(k)) as any
    if (!row) return undefined
    return JSON.parse(String(row.v || 'null'))
  } catch { return undefined }
}

/** 设置全量快照（白盒/端点透出） */
export function settingsSnapshot(db: any): Record<string, any> {
  if (!db) return {}
  try {
    const out: Record<string, any> = {}
    for (const r of db.prepare('SELECT k, v FROM app_setting ORDER BY k').all() as any[]) {
      try { out[String(r.k)] = JSON.parse(String(r.v || 'null')) } catch { out[String(r.k)] = null }
    }
    return out
  } catch { return {} }
}

/* ══ cycle-61 v9：实体扩展属性（零 DDL 扩展）══ */

/** 写实体属性（kind/ref/k 三元组；幂等） */
export function putAttr(db: any, kind: string, ref: string, k: string, v: any): boolean {
  if (!db || !kind || !ref || !k) return false
  try {
    db.prepare(
      `INSERT INTO entity_attr(kind,ref,k,v,updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(kind, ref, k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at`,
    ).run(String(kind), String(ref), String(k), JSON.stringify(v ?? null), new Date().toISOString())
    return true
  } catch { return false }
}

/** 读一个实体的全部扩展属性 */
export function getAttrs(db: any, kind: string, ref: string): Record<string, any> {
  if (!db) return {}
  try {
    const out: Record<string, any> = {}
    for (const r of db.prepare('SELECT k, v FROM entity_attr WHERE kind=? AND ref=?').all(String(kind), String(ref)) as any[]) {
      try { out[String(r.k)] = JSON.parse(String(r.v || 'null')) } catch { out[String(r.k)] = null }
    }
    return out
  } catch { return {} }
}

/* ══ cycle-61 v9：迁移台账 ══ */
