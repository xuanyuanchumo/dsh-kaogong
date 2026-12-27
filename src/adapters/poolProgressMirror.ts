/**
 * adapters/poolProgressMirror.ts — JSON 权威进度 ↔ 库内镜像的**双向同步**（BL-SPLIT-01）
 *
 * ── 这份代码回答一个问题：「用户进度到底存在哪」──
 *   v9 架构的明确决策：**progress.json 是权威**，库内表只是镜像，用于分析流水与
 *   跨设备一致性。因此本模块的两个方向语义完全不同，不能对称理解：
 *     · mirrorProgressToDb（写方向）：尽力而为。失败不阻断用户作答——
 *       写不进库只是少了分析数据，写不进 JSON 才是丢失进度。
 *     · readProgressFromDb（读方向）：**仅用于 round-trip 校验与白盒**，
 *       不参与业务读路径。切换读侧是独立决策，不在重构里偷做。
 *
 * ── 为什么单独成模块 ──
 *   它是 poolDb 里唯一「跨两个事实源」的部分（JSON 文件 vs SQLite 表），
 *   而其余函数都只操作 SQLite。把它和单源的 CRUD 混在一起，
 *   读者会误以为「库就是权威」——那正好是架构上被否决的方案。
 *   文件边界本身就是这条架构决策的载体。
 *
 * ── 映射一致性（守卫 MGMT-05 固化）──
 *   DOMAIN_TO_FIELD 与反向映射必须严格互逆；round-trip 测试（写→读→深相等）
 *   是这对映射的唯一有效验证方式，改动任一侧都要跑它。
 */

import { kgSrsDueAt } from '../shared/kernel.js'
import { enqueueUserWrite } from './poolWriteQueue.js'
import { latestProgressRevision, progressSnapshotForRevision, finishProgressMirror } from '../shared/progressRevision.js'

/**
 * saveProgress 在确认文件 rename 后领取进程修订；镜像经异步 import 入队。
 * 入队与执行都对照同一工作区已成功落盘的最新修订。已被取代的任务无副作用；
 * 最后一次保存的真实镜像失败必须上抛给队列计数，不能在任务内吞掉。
 */
export function enqueueProgressMirror(wsKey: string, revision: number, openDb: () => any): boolean {
  const key = String(wsKey || 'default')
  if (!Number.isSafeInteger(revision) || revision !== latestProgressRevision(key) || progressSnapshotForRevision(key, revision) === undefined) return false
  enqueueUserWrite(() => {
    // 同工作区更新的保存已接管：旧任务无需重复写库，也不能回滚为旧快照。
    if (latestProgressRevision(key) !== revision) return
    // 取执行时当前池句柄（而不是入队前旧句柄）；未就绪/写失败必须抛给队列计数。
    const db = openDb()
    if (!db) throw new Error('镜像未就绪')
    const canonical = progressSnapshotForRevision(key, revision)
    if (canonical === undefined) return
    const result = mirrorProgressToDb(db, key, canonical)
    if (!result.ok) throw new Error(result.error || '镜像写入失败')
    finishProgressMirror(key, revision)
  })
  return true
}

function savepoint<T>(db: any, fn: () => T): T {
  const name = 'kg_progress_mirror_atomic'
  db.exec('SAVEPOINT ' + name)
  try {
    const result = fn()
    db.exec('RELEASE ' + name)
    return result
  } catch (e) {
    try { db.exec('ROLLBACK TO ' + name) } catch { /* 保留原错误 */ }
    try { db.exec('RELEASE ' + name) } catch { /* 保留原错误 */ }
    throw e
  }
}

function stringOrThrow(v: any, path: string): string {
  let serialized: string | undefined
  try { serialized = JSON.stringify(v) } catch { throw new Error(path + ' 无法序列化') }
  if (serialized === undefined) throw new Error(path + ' 无法序列化')
  return serialized
}

/**
 * ══ cycle-60 管理数据镜像写（双写期：progress.json 仍是读侧权威）══
 *
 * 把 per-ws progress 对象的管理域镜像进 .kaogong.db：
 *   · wrongBook[] → wrong_book 表（错题管理：SRS 五箱/掌握态/出处快照全字段）；
 *   · 其余域（统计快照 with byModule/day/answered、memory、examRecords、essayRecords、
 *     importBatches、importedSigs…）→ user_kv 表按 (domain,key) JSON 存放，零 DDL 扩展。
 *
 * 设计要点：
 *   ① **ws 必填且为第一隔离维度**——所有主键/索引以 ws 开头（R20 跨租户污染防线）；
 *   ② 幂等 UPSERT——saveProgress 每次调用都过这里，重复写不产生重复行；
 *   ③ 崩溃安全——整快照一个事务；失败回滚、返回 ok:false，队列不得当作成功。JSON 成功落盘才是镜像排程前提。
 *   ④ 不进 POOL_TABLES——rebuild「原地清库」不碰用户态数据。
 *
 * @returns { ok:boolean, wrongRows:number, kvRows:number, error?:string }；非 ok 不计成功行数
 */
export function mirrorProgressToDb(db: any, ws: string, progress: any): { ok: boolean; wrongRows: number; kvRows: number; error?: string } {
  const out: { ok: boolean; wrongRows: number; kvRows: number; error?: string } = { ok: false, wrongRows: 0, kvRows: 0 }
  if (!db || !progress || typeof progress !== 'object') { out.error = '镜像未就绪'; return out }
  const key = String(ws || 'default')
  const now = new Date().toISOString()
  try {
    const run = (fn: () => any) => savepoint(db, fn)
    return run(() => {
    const next = { wrongRows: 0, kvRows: 0 }
    /**
     * ① 错题管理：**逐行 UPSERT + 差集删除**（BL-ALGO-02）。
     *
     * ── 收敛前是「DELETE 全删 + 全量 INSERT」 ──
     * 那套语义会把**只有库侧才有的增强列**洗掉：JSON 快照里没有
     * `lapses / last_result / dims / first_at`，重插时一律写 `0 / '' / NULL / lastAt`。
     * 生产库实证（2026-12-20，185 行）：`lapses > 0` = **0 行**、`last_result` 非空 = **0 行**、
     * `dims` 非空 = **0 行**、`first_at = last_at` = **184/185**；
     * 而 `study_event` 里 `promoted` 5 条、`mastered` 3 条、`box≥3` 有 15 行
     * —— 证明单条 upsert **确实写过**这些字段，随后被下一次 `saveProgress` 的整本替换抹平。
     *
     * 后果：白盒的遗忘曲线 / 漏了几次 / 首次入本时间 / 按考点诊断全部恒为 0；
     * 同一题的 `lapses` 永远回到 0，**无法区分「错 1 次」与「错 8 次」**。
     *
     * ── 新语义 ──
     *   · UPSERT 保留 JSON 权威的字段（wrong_count/box/mastered/last_at…）；
     *   · **增强列用 COALESCE 保住库侧现值**（JSON 没有 → 不覆盖）；
     *   · 删除只针对「JSON 里已不存在的 sig」（差集），不再整本清空。
     */
    if (progress.wrongBook !== undefined && !Array.isArray(progress.wrongBook)) throw new Error('wrongBook 不是数组')
    if (Array.isArray(progress.wrongBook)) {
      const keepSigs: string[] = []
      const ins = db.prepare(
        // cycle-61 v9：镜像也必须带 origin_batch / historical / 增强字段——
        // 否则「saveProgress 整本替换」会把补录标记与考点信息洗成 NULL
        //（实测：补录错题进本后 fromImport 立刻消失，历史旅程断言假红；
        //  这与 cycle-43「整本替换会丢字段」是同一条纪律）。
        `INSERT INTO wrong_book(ws, sig, module, type, stem, options, correct_answer, analysis,
           wrong_count, box, consecutive, mastered, last_at, source, exam, year, paper_file,
           group_material, group_material_no, updated_at,
           canonical_id, kadian, dims, first_at, lapses, srs_due_at, last_result, historical, origin_batch)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(ws, sig) DO UPDATE SET
           module=excluded.module, type=excluded.type, stem=excluded.stem, options=excluded.options,
           correct_answer=excluded.correct_answer, analysis=excluded.analysis,
           wrong_count=excluded.wrong_count, box=excluded.box, consecutive=excluded.consecutive,
           mastered=excluded.mastered, last_at=excluded.last_at, source=excluded.source,
           exam=excluded.exam, year=excluded.year, paper_file=excluded.paper_file,
           group_material=excluded.group_material, group_material_no=excluded.group_material_no,
           updated_at=excluded.updated_at,
           canonical_id=COALESCE(excluded.canonical_id, wrong_book.canonical_id),
           kadian=COALESCE(excluded.kadian, wrong_book.kadian),
           dims=COALESCE(excluded.dims, wrong_book.dims),
           first_at=COALESCE(wrong_book.first_at, excluded.first_at),
            lapses=MAX(
              COALESCE(wrong_book.lapses,0),
              MAX(0, COALESCE(excluded.wrong_count,1) - 1)
            ),
           srs_due_at=COALESCE(excluded.srs_due_at, wrong_book.srs_due_at),
           last_result=COALESCE(NULLIF(excluded.last_result,''), wrong_book.last_result),
           historical=MAX(COALESCE(wrong_book.historical,0), COALESCE(excluded.historical,0)),
           origin_batch=COALESCE(excluded.origin_batch, wrong_book.origin_batch)`,
      )
      for (const [index, w] of progress.wrongBook.entries()) {
        if (!w || typeof w !== 'object') throw new Error('wrongBook[' + index + '] 不是对象')
        if (typeof w.sig !== 'string' || !w.sig.trim()) throw new Error('wrongBook[' + index + '] 缺少有效 sig')
        try {
          ins.run(
            key, String(w.sig || ''), String(w.module || ''), String(w.type || ''),
            String(w.stem || ''), stringOrThrow(w.options ?? {}, 'wrongBook[' + index + '].options'), String(w.correctAnswer || ''), String(w.analysis || ''),
            Number(w.wrongCount || 0), Number(w.box || 0), Number(w.consecutive || 0), w.mastered ? 1 : 0,
            Number(w.lastAt || 0), String(w.source || ''), String(w.exam || ''), String(w.year || ''),
            String(w.paperFile || ''), String(w.groupMaterial || ''), Number(w.groupMaterialNo || 0), now,
            w.canonicalId || null, w.kadian || (w.dims && w.dims.kadian) || null,
            w.dims ? stringOrThrow(w.dims, 'wrongBook[' + index + '].dims') : null,
            Number(w.firstAt || w.lastAt || 0), Number(w.lapses || 0),
            /**
             * cycle-72 BL-API-10：整本镜像也按间隔函数算 `srs_due_at`（不再原样搬运可能为 null 的字段）。
             *
             * 收敛前这里是 `w.srsDueAt == null ? null : Number(w.srsDueAt)`：
             * 旧 JSON 快照根本没有 `srsDueAt` 字段 → 镜像写 NULL → 该题在库侧永不到期。
             * 两个写口（整本替换 / 单条 upsert）各写各的，顺序依赖一旦颠倒字段互相覆盖
             * （研究 33 §4.2 明确点名的隐患）。
             *
             * 现在两边都调 `kgSrsDueAt(lastAt, box)` —— **同一公式、顺序无关、幂等收敛**：
             * 无论哪个写口先跑，同 (lastAt,box) 必得同一 due。这正是 §4.2 建议的
             * 「让 srs_due_at 只有一个计算入口」。
             */
            kgSrsDueAt(Number(w.lastAt || 0) || Date.now(), w.box), String(w.lastResult || ''),
            w.historical ? 1 : 0, w.fromImport || null,
          )
          keepSigs.push(String(w.sig || ''))
          next.wrongRows++
    } catch (e: any) { throw new Error('wrongBook[' + index + '] 无法镜像: ' + String((e && e.message) || e).slice(0, 120)) }
      }
      /**
       * 差集删除：只删「JSON 里已不存在」的行（用户移除错题）。
       * 这是整本替换语义里**唯一必要**的那一半——保留它、删掉「先全删」。
       */
      {
        if (keepSigs.length) {
          const placeholders = keepSigs.map(() => '?').join(',')
          db.prepare(`DELETE FROM wrong_book WHERE ws=? AND sig NOT IN (${placeholders})`).run(key, ...keepSigs)
        } else {
          db.prepare('DELETE FROM wrong_book WHERE ws=?').run(key)
        }
      }
    }
    // ② 刷题管理/进度快照/补录台账等域对象 → user_kv（JSON 原样，新增域零 DDL）
    // 域清单：progress(byModule 随 stats 原子写)/memory/exam(examRecords)/essay(essayRecords)/import(importBatches)/band
    // ⚠️ 与 readProgressFromDb 的 DOMAIN_TO_FIELD 反向映射必须一致（守卫 MGMT-05 round-trip 固化）
    const KV_DOMAINS = ['memory', 'exam', 'essay', 'import', 'band']
    const kv = db.prepare(
      `INSERT INTO user_kv(ws, domain, k, v, updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(ws, domain, k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at`,
    )
    for (const domain of KV_DOMAINS) {
      const obj = (progress as any)[domain === 'progress' ? 'byModule' : domain === 'import' ? 'importBatches' : domain === 'exam' ? 'examRecords' : domain === 'essay' ? 'essayRecords' : domain]
      if (obj === undefined || obj === null) continue
      {
        const rawKv = stringOrThrow(obj, 'user_kv.' + domain)
        kv.run(key, domain, 'main', rawKv, now)
        next.kvRows++
      }
    }
    // 旧整本镜像曾把 byModule 另写到 progress/main；现在与 stats 同事务更新。
    // 成功镜像时移除同工作区的历史重复行，避免读回出现两套 byModule。
    db.prepare("DELETE FROM user_kv WHERE ws=? AND domain='progress' AND k='main'").run(key)
    // 标量 + byModule 同一行，保证读回不会产生「有 byModule 空字段 / 有统计无模块」的半快照。
    const scalars = stringOrThrow({
      day: progress.day, answered: progress.answered, correct: progress.correct,
      wrong: progress.wrong, label: progress.label, byModule: progress.byModule ?? {},
    }, 'progress.stats')
    kv.run(key, 'progress', 'stats', scalars, now)
    next.kvRows++
    return { ok: true, ...next }
    })
  } catch (e: any) {
    // 返回安全错误类别，不带用户题干/原始选项或堆栈到接口响应。
    const msg = String((e && e.message) || e)
    const summary = /^wrongBook\[\d+\]/.test(msg) ? msg.replace(/^wrongBook\[(\d+)\] 无法镜像:.*/, 'wrongBook[$1] 含有无法保存的数据').replace(/ 无法序列化.*/, ' 含有无法保存的数据') : (/^(user_kv\.|progress\.stats)/.test(msg) ? msg.replace(/ 无法序列化.*/, ' 含有无法保存的数据').slice(0, 48) : '镜像写入失败，已回滚')
    return { ...out, error: summary }
  }
}

/**
 * cycle-60 R12：管理数据**读回**（mirrorProgressToDb 的逆运算）。
 *
 * ── 为什么现在才加 ──
 *   写侧镜像早已存在（saveProgress → wrong_book/user_kv），但没有读回函数 →
 *   「库里的管理数据是否忠实反映 progress」无法机器验证，也就无法安全切换读侧。
 *   本函数只做**重建**，不做切换：调用方（白盒/测试）用它做 round-trip 等价性校验。
 *   切换读侧是独立决策（需全 6 个 server 域改调用点 + 数据迁移），不在本轮偷做。
 *
 * @returns 与 loadProgress 同形的对象；库不可用/该 ws 无数据时返回 null（诚实降级）
 */
export function readProgressFromDb(db: any, ws: string): any {
  if (!db) return null
  const key = String(ws || 'default')
  try {
    // 标量进度（day/answered/correct/wrong/label）
    const statsRow = db.prepare("SELECT v FROM user_kv WHERE ws=? AND domain='progress' AND k='stats'").get(key)
    if (!statsRow) return null  // 从未镜像过 → 让调用方回落 JSON
    const out: any = { history: [], byModule: {}, wrongBook: [] }
    try { Object.assign(out, JSON.parse(String(statsRow.v || '{}'))) } catch { /* 损坏走默认 */ }
    // 域 JSON（memory/exam/essay/import…）——读回时还原为 progress 的原字段名
    // （写侧把 examRecords→domain 'exam'、importBatches→'import'，读回必须反向映射，
    //  否则 round-trip 不等价——MGMT-05 实测暴露。）
    const DOMAIN_TO_FIELD: Record<string, string> = { exam: 'examRecords', essay: 'essayRecords', import: 'importBatches' }
    const kvRows = db.prepare("SELECT domain, k, v FROM user_kv WHERE ws=? AND NOT (domain='progress' AND k='stats')").all(key) as any[]
    for (const r of kvRows) {
      try {
        const parsed = JSON.parse(String(r.v || 'null'))
        const field = DOMAIN_TO_FIELD[String(r.domain)] || String(r.domain)
        if (r.k === 'main') out[field] = parsed
        else (out[field] = out[field] || {})[r.k] = parsed
      } catch { /* 单条损坏跳过 */ }
    }
    // 错题本（wrong_book 全字段还原为 progress.wrongBook 形态）
    const wb = db.prepare(
      `SELECT sig, module, type, stem, options, correct_answer, analysis, wrong_count, box,
        consecutive, mastered, last_at, source, exam, year, paper_file, group_material, group_material_no,
        canonical_id, kadian, dims, first_at, lapses, srs_due_at, last_result, historical, origin_batch
       FROM wrong_book WHERE ws=? ORDER BY last_at`,
    ).all(key) as any[]
    out.wrongBook = wb.map(w => {
      let options: any = {}
      try { if (w.options) options = JSON.parse(String(w.options)) } catch { options = {} }
      return {
        sig: w.sig, module: w.module, type: w.type, stem: w.stem, options,
        correctAnswer: w.correct_answer, analysis: w.analysis,
        wrongCount: Number(w.wrong_count || 0), box: Number(w.box || 0),
        consecutive: Number(w.consecutive || 0), mastered: !!w.mastered,
        lastAt: Number(w.last_at || 0), source: w.source || null, exam: w.exam || null,
        year: w.year || null, paperFile: w.paper_file || null,
        groupMaterial: w.group_material || '', groupMaterialNo: Number(w.group_material_no || 0),
        canonicalId: w.canonical_id || undefined, kadian: w.kadian || undefined,
        dims: (() => { try { return w.dims ? JSON.parse(String(w.dims)) : undefined } catch { return undefined } })(),
        firstAt: w.first_at == null ? undefined : Number(w.first_at),
        lapses: w.lapses == null ? undefined : Number(w.lapses),
        srsDueAt: w.srs_due_at == null ? undefined : Number(w.srs_due_at),
        lastResult: w.last_result || undefined, historical: !!w.historical,
        fromImport: w.origin_batch || undefined,
      }
    })
    return out
  } catch { return null }
}

/** 管理数据白盒读（只读；口径与 mirror 对称，供 /api/pool/health 与测试消费） */
