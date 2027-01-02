/**
 * adapters/poolDb.ts — `.kaogong.db` 存储层（L3 Store）
 *
 * cycle-34 阶段 1 · 依据 docs/research/13-kaogong-db统一知识库.md + 15-全局整合分析.md
 *
 * ── 定位（研究 13 §1.4 / 设计 §9c.1）──
 *   上游仓库（只读）→ 适配层（poolIngest）→ **.kaogong.db（项目自有派生物）** → 服务端域
 *   `.naoku.db` = 上游投影（整库重建，自有表会被静默冲掉）——**禁写自有表**
 *   `.kaogong.db` = 项目自有派生物（可全量重建，承载统一池 + 关系 + 资产 + 索引 + 用户态）
 *
 * ── 铁律 ──
 *   ① `node:sqlite` **必须动态 import**（顶层 import 会让旧 Node 整插件加载失败——cycle-16 教训）
 *   ② 库文件**原子写**（tmp + rename——cycle-18 内容寻址/原子写纪律）
 *   ③ WAL 模式（并发读 + 崩溃安全）
 *   ④ UPSERT 幂等（连续两次重建结果必须完全相等——研究 13 §2.5）
 *   ⑤ 零 npm 运行时依赖（仅 Node 标准库）
 *
 * ── 位置纪律 ──
 *   库文件位于**用户数据根**（`~/.dsh/kaogong/`），不入包——
 *   cycle-21 issue#2 教训：市场升级 = 包目录整目录替换，包内数据必然丢失。
 */
import { statSync } from 'node:fs'
import { createHash } from 'node:crypto'

// cycle-61 v9：库名/schema 版本/表分组常量外提到 shared/storage（零依赖，client 侧也能引用）——
// 本文件 re-export 保持既有 import 点零改动，且杜绝「版本号/库名」第二处字面量。
import { POOL_DB_NAME, POOL_SCHEMA_VERSION, POOL_TABLES, USER_TABLES, META_TABLES, ALL_TABLES } from '../shared/storage.js'
import { kgNormalizeOptions } from '../shared/kernel.js'

/* ══ schema 契约再导出（BL-SPLIT-01：拆分到 poolSchema.ts，对外 API 不变）══
 *
 * poolDb 是统一库的稳定入口（摄入/服务端/测试都从它取），拆分是内部结构治理，
 * 不改变调用路径——再导出让「结构可继续细化、API 保持稳定」两件事解耦。
 */
export {
  REL_TYPES,
  applyPoolMigrations,
} from './poolSchema.js'
// 内部使用（不只是再导出）：建库需要 SCHEMA_SQL，迁移需要 applyPoolMigrations，
// 关系写入的签名需要 RelType —— 这些是 poolDb 运行时逻辑的真实依赖。
import { type RelType } from './poolSchema.js'

/* ══ 统计缓存再导出（BL-SPLIT-01：拆分到 poolStatsCache.ts，对外 API 不变）══ */
export {
  getCachedStats,
  peekCachedStats,
  putCachedStats,
  statsCacheEpochNow,
  invalidateStatsCache,
  STATS_CACHE_DEPS,
  invalidateStatsCacheFor,
  statsCacheStatus,
} from './poolStatsCache.js'
// 内部使用：写路径（实体变更）要主动失效缓存——这是缓存正确性的唯一保证点

/* ══ 连接管理再导出（BL-SPLIT-01：拆分到 poolConnection.ts，对外 API 不变）══
 * poolDb 是稳定入口（服务端/摄入/测试都从它取句柄），结构治理不改调用路径。
 */
export {
  poolDbPath,
  setRebuilding,
  isRebuilding,
  poolDb,
  poolDbReady,
  poolDbStatus,
  resetPoolDb,
  openPoolDb,
  initPoolDb,
  withReadConnAsync,
  runModuleBackfill,
} from './poolConnection.js'
// 内部使用：CRUD 函数都要拿句柄 / 路径
import { poolDbPath } from './poolConnection.js'

/* ══ 用户态写入再导出（BL-SPLIT-01：拆分到 poolUserWrites.ts，对外 API 不变）══
 * 这些表的数据由用户行为产生、**丢了不可恢复**（与派生库相反）。
 */
export {
  putPracticeSession,
  listPracticeSessions,
  practiceSessionStats,
  putImportBatch,
  undoSImportBatch,
  listImportBatches,
  importedSigs,
  putSearchEvent,
  searchEventStats,
  putKnowledge,
  putAsset,
  putSource,
  putSourceHealth,
  putSnapshot,
  getSnapshot,
  putSetting,
  getSetting,
  settingsSnapshot,
  putAttr,
  getAttrs,
} from './poolUserWrites.js'

/* ══ 写队列与事务再导出（BL-SPLIT-01：拆分到 poolWriteQueue.ts，对外 API 不变）══ */
export {
  writeQueueDepth,
  writeQueueSnapshot,
  resetWriteQueueStats,
  enqueueUserWrite,
  drainWriteQueue,
  discardQueuedWrites,
  createWriteOwner,
  revokeWriteOwner,
  forgetWriteOwner,
  withWriteOwner,
  drainOwnedWrites,
  discardOwnedWrites,
  flushAsyncTx,
  pendingWritesFor,
  withTx,
  withTxAsync,
} from './poolWriteQueue.js'

/* ══ 库维护再导出（BL-SPLIT-01：拆分到 poolMaintenance.ts，对外 API 不变）══ */
export {
  clearPoolTables,
  backfillPlaceholderFlags,
  backfillPaperModules,
  rebuildFts,
  recordMigration,
} from './poolMaintenance.js'

/* ══ 进度镜像再导出（BL-SPLIT-01：拆分到 poolProgressMirror.ts，对外 API 不变）══ */
export { mirrorProgressToDb, readProgressFromDb } from './poolProgressMirror.js'
export { POOL_DB_NAME, POOL_SCHEMA_VERSION, POOL_TABLES, USER_TABLES, META_TABLES, ALL_TABLES }

/** 存储层 schema 版本 / 库名 / 表分组 —— 定义在 shared/storage.ts（零依赖常量，client 侧亦引用），
 *  本文件 re-export 以保持既有 import 点零改动。版本史见 shared/storage.ts 注释。
 *  ⚠️ 纪律：版本号只允许在 shared/storage.ts 出现一次（守卫 SMOKE-KGDB-01 对账）。 */

/** 关系类型词表（研究 13 §1.2：10 种，统一边表，新增类型零 DDL 迁移） */

/** 写 meta（UPSERT） */
export function setMeta(db: any, k: string, v: string): void {
  try { db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)) } catch { /* 元信息写不进不阻塞业务 */ }
}

/** 读 meta */
export function getMeta(db: any, k: string): string | null {
  try { const r = db.prepare('SELECT v FROM meta WHERE k=?').get(k); return r ? r.v : null } catch { return null }
}

/* ══ canonical_id 派生（研究 15 §1.1 统一口径：qid 优先 > fp 次之 > sha256 兜底）══ */

/**
 * 统一题目身份（v2 · cycle-35 研究 16 §2.2）。
 *
 * 优先级：**qid > fp > sha256(normalize(stem))**——
 * qid 跨仓匹配 327/327 = 100%（实测），是最强键；
 * fp 冲突仅 3 例 / 28669（可作合并键但次之）；
 * sha256 是最后兜底（仅当二者皆缺）。
 *
 * ⚠️ **命名空间纪律（v2 新增）**：
 *   `qid` 不是天然全局唯一——粉笔系三仓（naoku/xingcezhenti/kaogongzhentizhengliu）
 *   **共享同一个 qid 命名空间**（跨仓 327/327 一致，这正是合并键）；
 *   但 xingce-app（id=44152）、qiuzhao（id=1001）、civil-exam-agent（id=Q_01）
 *   是**独立 id 空间**。若不同命名空间的 id 撞库，两道不同的题会被合并成一个
 *   canonical_id = **跨源身份污染**（比漏摄入严重得多）。
 *
 *   修正：独立命名空间的源，canonical_id 带源前缀（`q:<sourceId>:<qid>`）；
 *   共享命名空间（粉笔系）保持 `q:<qid>`（向后兼容，已入库数据不变）。
 *   跨源等价（独立源 ↔ 粉笔系同题）走 **SAME_AS 边**（带 evidence）——合并靠认亲，不靠重名。
 *
 * 前缀标识来源种类，便于人工排查：`q:` / `fp:` / `h:`。
 */
export function deriveCanonicalId(qid: any, fp: any, stem: any, opts: { namespace?: string, contentFp?: string } = {}): string {
  const q = String(qid ?? '').trim()
  if (q) {
    // 独立命名空间：带源前缀（永不与其它源撞库）；共享命名空间（namespace 为空）：裸 qid
    return opts.namespace ? 'q:' + opts.namespace + ':' + q : 'q:' + q
  }
  // cycle-40（研究 21）：内容指纹强合并键——**跨源同题去重**（qid 不同源天然不合并，
  // 但内容完全相同就是同一道题）。优先级仍按统一口径：qid > fp > 内容指纹 > stem 哈希。
  const cf = String(opts.contentFp ?? '').trim()
  if (cf) return 'cf:' + cf
  const f = String(fp ?? '').trim()
  if (f) return 'fp:' + f
  const s = String(stem ?? '').trim()
  return 'h:' + hash32(s)
}

/**
 * 内容指纹（cycle-40 跨源去重合并键）：sha1(normalize(stem) + '|' + normalize(options 规范序))。
 * normalize = 去 HTML 标签与 kgimg 占位、去空白差异、小写拉丁——内容等价性判断，不是格式判断。
 *
 * ⚠️ 使用纪律（三原则，对应研究 21 §2）：
 *   ① 只对「实质内容足够长」的题启用（stem 归一后 ≥ 40 字符）——短题干碰撞率高，
 *      图推合成行禁用（'【图形推理 · cat】' 同类题干天然同文，合并会吞掉不同图）。
 *   ② 合并 = canonical 归一 + **出处全保留**（question_source 每源一行——来源标记绝不丢）。
 *   ③ 解析差异不覆盖：富字段合并只填空位；**解析不同版本走 analysis 多版本表**
 *      （question_analysis，带 source 溯源——「解析有差异必须保留」是用户硬要求）。
 */
export function contentFingerprint(stem: any, options: any): string {
  /**
   * cycle-56 修复（cf 过度合并吞掉不同考点图推题）：
   * 原 norm 用 `<[^>]+>` 把 `<img src="...">` 整标签剥掉 → 图推题「从所给四个选项…」
   * 通用题干 + 不同图（内容寻址文件名不同）剥完后文本完全相同 → 不同考点的题被
   * 误判同题合并（实测 naoku 1895 图形推理题仅 545 唯一题干，1350 行冗余被吞成 925）。
   *
   * 正解沿用项目「剥 HTML 必须保留 img 语义」纪律（INCIDENTS.md cycle-22）：
   * 先把 img 的 src 提取为**稳定区分因子**（取内容寻址文件名/路径，不含尺寸等表现属性），
   * 再剥 HTML。图片是内容寻址（sha256 文件名）——同图跨源 src 文件名一致，仍能正常合并；
   * 不同图文件名不同 → 指纹不同 → 保住不同考点的题为独立题。
   */
  const imgRefs = (t: any): string => {
    const srcs: string[] = []
    const raw = String(t ?? '')
    const collect = (re: RegExp) => {
      let m: RegExpExecArray | null
      while ((m = re.exec(raw)) !== null) {
        // 取 basename 去扩展名（内容寻址文件名主体）：kgimg:///path 形态统一取末段；
        // 去扩展名规避「DB 记 .webp / 磁盘 .png」差异（cycle-21 实测）破坏跨源合并。
        const rawSrc = String(m[1] || '')
        // data:image/svg+xml 内联图没有文件名，取内容哈希作为稳定因子（不同顶层 SVG 不误并，同 SVG 同因子）。
        if (/^data:image\/svg\+xml/i.test(rawSrc)) {
          const h = createHash('sha1').update(rawSrc).digest('hex').slice(0, 16)
          if (h) srcs.push('svg:' + h)
          return
        }
        const src = rawSrc.split(/[\\/]/).pop() || ''
        const stemName = src.replace(/\.[a-z0-9]+$/i, '')
        if (stemName) srcs.push(stemName.toLowerCase())
      }
    }
    // 同一题在 HTML 源、已转 kgimg 占位源、Markdown 源之间图片写法不同；
    // 三种写法必须归成同一内容因子（naoku 是 kgimg 占位，xingce-app 是原始 <img>）。
    collect(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)
    collect(/【图:kgimg:\/\/([^】]+)】/g)
    collect(/!\[[^\]]*\]\(([^)]+)\)/g)
    return srcs.sort().join(',')
  }
  const norm = (t: any) => String(t ?? '')
    .replace(/<[^>]+>/g, '')                    // 剥 HTML（图片引用已在 imgRefs 中提取）
    .replace(/【图:kgimg:\/\/[^】]*】/g, '')     // 占位文本不参与正文等价，仅由 imgRefs 表示
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')       // Markdown 图同理只进内容因子
    .replace(/\s+/g, '')                        // 去全部空白（含全角空格差异）
    .toLowerCase()
  // 图区分因子附在 stem 后：同图→同因子（跨源可并）；不同图→不同因子（不误并）
  const stemN = norm(stem) + '|img:' + imgRefs(stem)
  // options 规范序：按 key 排序后拼值（A-D 选项顺序天然稳定，但 source 间可能有空值差异）
  let optN = ''
  try {
    const parsed = typeof options === 'string' ? JSON.parse(options || '{}') : (options || {})
    // 富数组 `[{key,label,html}]` 与对象 `{A:text}` 必须先走同一 options 归一（kgNormalizeOptions）。
    // 旧数组分支把 `label` 当选项键、把 `html` 当文本，naoku 与 xingce-app 同题指纹交集为 0；
    // 这里统一按键排序后归一文本，防止跨源去重与富字段回填继续打偏。
    const normalized = kgNormalizeOptions(parsed)
    optN = Object.keys(normalized).sort()
      .map(k => {
        const refs = imgRefs(normalized[k])
        return norm(k) + ':' + norm(normalized[k]) + (refs ? '|i:' + refs : '')
      })
      .join('|')
  } catch { optN = norm(options) + (imgRefs(options) ? '|i:' + imgRefs(options) : '') }
  // cycle-40b：长度判据放**组合后**而非仅 stem——资料分析「材料+公式图+短问」剥图后
  // stem 只剩 9 字（实测），但 options 内容足够区分 → 组合指纹照样唯一。
  // 仅当组合后仍过短（<40）才放弃指纹（真·退化行：空题干/纯占位）。
  const combined = stemN + '|' + optN
  if (combined.replace(/\|/g, '').length < 40) return ''
  return createHash('sha1').update(combined, 'utf-8').digest('hex').slice(0, 24)
}

/** 稳定 32-hex 哈希（sha256 前 16 位；用 node:crypto 标准库，零依赖） */
export function hash32(s: string): string {
  return createHash('sha256').update(s, 'utf-8').digest('hex').slice(0, 16)
}

/* ══ 关系边写入（统一边表；UPSERT 幂等）══ */

/**
 * 写一条关系边。
 * @param weight 证据强度（SAME_AS 由 qid 佐证权重更高——研究 13 §1.2）
 * @param evidence JSON 字符串（来源端点/规则/置信度——审计友好）
 */
export function putRelation(
  db: any, relType: RelType, srcKind: string, srcId: string, dstKind: string, dstId: string,
  weight = 1.0, evidence = '',
): void {
  if (!srcId || !dstId) return
  // 自环禁止（SMOKE-KGDB-02）
  if (srcKind === dstKind && srcId === dstId) return
  try {
    db.prepare(
      `INSERT INTO relation(rel_type,src_kind,src_id,dst_kind,dst_id,weight,evidence)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(rel_type,src_kind,src_id,dst_kind,dst_id)
       DO UPDATE SET weight=MAX(weight, excluded.weight), evidence=excluded.evidence`,
    ).run(relType, srcKind, srcId, dstKind, dstId, weight, evidence)
  } catch { /* 单条边失败不阻塞整轮摄入 */ }
}

/* ══ 出处登记（一题多出处——跨源聚合）══ */

/**
 * 登记一道题的一处出处（幂等 UPSERT）。
 * 题目本体只存一份（canonical_id 唯一），出处在此表多行 → 「N 处出处」。
 */
export function putQuestionSource(
  db: any, canonicalId: string, sourceId: string, localKey: string,
  paper = '', region = '', year = '', seq = 0, path = '',
): void {
  if (!canonicalId || !sourceId) return
  try {
    db.prepare(
      `INSERT INTO question_source(canonical_id,source_id,local_key,paper,region,year,seq,path)
       VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(canonical_id,source_id,local_key) DO UPDATE SET
         paper=excluded.paper, region=excluded.region, year=excluded.year,
         seq=excluded.seq, path=excluded.path`,
    ).run(canonicalId, sourceId, String(localKey || ''), paper, region, year, Number(seq || 0), path)
  } catch { /* 出处登记失败不阻塞整轮摄入 */ }
}

/* ══ 解析多版本（cycle-40 · 研究 21 纪律③）══ */

/**
 * 登记一条解析版本（幂等：canonical_id+source_id+local_key 唯一）。
 * 主版本（question.analysis）由合并语义管理；本表是**全量留痕**——
 * 不同来源的解析各存一行，删除/重建不丢（可追溯「谁说的」）。
 */
export function putAnalysis(
  db: any, canonicalId: string, sourceId: string, localKey: string,
  analysis: string, answer: string,
): boolean {
  if (!canonicalId || !sourceId) return false
  const a = String(analysis ?? '').trim()
  if (!a) return false   // 空解析不留版本（可空字段不臆造——㊲ 纪律）
  try {
    db.prepare(
      `INSERT INTO question_analysis(canonical_id,source_id,local_key,analysis,answer,at)
       VALUES(?,?,?,?,?,?)
       ON CONFLICT(canonical_id,source_id,local_key) DO UPDATE SET
         analysis=excluded.analysis, answer=excluded.answer, at=excluded.at`,
    ).run(canonicalId, sourceId, String(localKey || ''), a.slice(0, 65536), String(answer || ''), new Date().toISOString())
    return true
  } catch { return false }
}

/* ══ 学习事件写入（cycle-38 阶段 2 · 研究 15 C7）══ */

/**
 * 记录一次学习事件（答题/错题/掌握/升箱/补录）到 `study_event` 表。
 *
 * ── 双写期语义（研究 15 C7 阶段 2 口径）──
 *   **只写表，不改读路径**：progress json 仍是统计/错题本的事实源（阶段 1 起作用），
 *   study_event 是为阶段 3 的「按知识点诊断」沉淀流水（kadian 维度聚合需要事件粒度）。
 *   双写期**必须显式**：两个事实源写同一动作，读侧只用 progress——
 *   切读路径是阶段 3 的独立决策（带数据迁移），不在本轮偷偷做。
 *
 * 崩溃安全：写失败静默（学习流水丢失不影响判分主链路——progress 是权威事实源）。
 */
export function putStudyEvent(
  db: any,
  ev: { ws?: string, qid?: string, canonicalId?: string, module?: string, kadian?: string,
        action: string, userAnswer?: string, correctAnswer?: string, isCorrect?: boolean | null,
        box?: number | null, consecutive?: number | null, durationMs?: number },
): boolean {
  if (!db || !ev || !ev.action) return false
  try {
    db.prepare(
      `INSERT INTO study_event(at, ws, qid, canonical_id, module, kadian, action,
         user_answer, correct_answer, is_correct, box, consecutive, duration_ms)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      new Date().toISOString(), String(ev.ws || ''), String(ev.qid || ''), String(ev.canonicalId || ''),
      String(ev.module || ''), String(ev.kadian || ''), String(ev.action),
      String(ev.userAnswer || ''), String(ev.correctAnswer || ''),
      ev.isCorrect === null || ev.isCorrect === undefined ? null : (ev.isCorrect ? 1 : 0),
      ev.box == null ? null : Number(ev.box), ev.consecutive == null ? null : Number(ev.consecutive),
      ev.durationMs == null ? null : Number(ev.durationMs),
    )
    return true
  } catch { return false }
}

/**
 * ── BL-MODEL-03：`lapses` 计数器此前恒不增长（数学审计实测）──
 *
 * SQL 里原为 `lapses = MAX(COALESCE(库,0), COALESCE(JSON,0))`，
 * 而 JSON 快照**从来没有 `lapses` 字段**（调用侧 `w.lapses || 0` 恒为 0），
 * 于是 `MAX(旧值, 0)` 恒等于旧值 → 计数器**写一次就冻结**。
 *
 * 生产实证（185 行）：`Σwrong_count = 293` 而 `Σlapses = 7`；
 * `wrong_count=18` 的题 `lapses` 只有 0~1。用户后果：「错 1 次」与「错 8 次」
 * 在库侧无差别，遗忘相关诊断全部失真——而这一列本就是为了
 * 「漏一次 ≠ 只错一次」才加的。
 *
 * 修法：语义定义为「遗忘次数 = 答错次数 − 1」（首次答错是初识不算遗忘），
 * 由真实累加的 `wrong_count` 推导；仍与库侧旧值取 MAX 保证单调不减。
 */
export function managementStats(db: any, ws?: string): any {
  if (!db) return null
  try {
    const key = ws ? String(ws) : null
    const wb = key
      ? db.prepare('SELECT COUNT(*) c, SUM(CASE WHEN mastered=1 THEN 1 ELSE 0 END) m FROM wrong_book WHERE ws=?').get(key)
      : db.prepare('SELECT COUNT(*) c, SUM(CASE WHEN mastered=1 THEN 1 ELSE 0 END) m FROM wrong_book').get()
    const kv = key
      ? db.prepare('SELECT domain, COUNT(*) c FROM user_kv WHERE ws=? GROUP BY domain ORDER BY c DESC').all(key)
      : db.prepare('SELECT domain, COUNT(*) c FROM user_kv GROUP BY domain ORDER BY c DESC').all()
    return {
      wrongBook: { total: Number(wb?.c || 0), mastered: Number(wb?.m || 0) },
      kvDomains: kv.map((r: any) => ({ domain: r.domain, rows: Number(r.c) })),
    }
  } catch { return null }
}

/** 学习事件统计（阶段 3 预研：按 kadian 聚合的正确率——读侧尚未切，仅供白盒观测） */export function studyEventStats(db: any, limit = 20): any {
  if (!db) return null
  try {
    const total = db.prepare('SELECT COUNT(*) c FROM study_event').get().c
    const byAction = db.prepare('SELECT action, COUNT(*) c FROM study_event GROUP BY action ORDER BY c DESC').all()
    /**
     * cycle-59 口径修正：is_correct 用 NULL 表示「无判定」（putStudyEvent 中写入 null）。
     * SQLite SUM 忽略 NULL，但 COUNT(*) 计入——旧实现分子只算有判定行、分母含无判定行，
     * 导致正确率被系统性低估（可观测数据撒谎，违反「不可探测用 null 而非 0」纪律）。
     * 正解：分母 COUNT(is_correct) 与分子 SUM(is_correct) 口径一致，只统计有判定的行；
     * 另透出 judged/skipped 让白盒看清「多少事件有判定、多少被排除」，缺失降级 null 不臆造。
     */
    const byKadian = db.prepare(
      `SELECT kadian, COUNT(is_correct) judged, COUNT(*) c, SUM(is_correct) ok FROM study_event
       WHERE LENGTH(kadian) > 0 GROUP BY kadian ORDER BY c DESC LIMIT ?`).all(limit)
    return {
      total: Number(total),
      byAction: byAction.map((r: any) => ({ action: r.action, count: Number(r.c) })),
      topKadian: byKadian.map((r: any) => ({
        kadian: String(r.kadian), total: Number(r.c),
        count: Number(r.c),   // 兼容别名：既有消费方读 count，语义不变（事件总数）
        judged: Number(r.judged || 0),
        skipped: Math.max(0, Number(r.c) - Number(r.judged || 0)),
        correct: Number(r.ok || 0),
        rate: Number(r.judged) ? Math.round(Number(r.ok || 0) / Number(r.judged) * 100) : null,
      })),
    }
  } catch { return null }
}

/* ══ cycle-61 v9：管理域实体表读写（刷题会话 / 补录台账 / 检索流水）══
 *
 * 设计纪律（研究 26 §3）：有明确维度的管理数据必须落**实体表**（可 SQL 诊断、可幂等 upsert），
 * 不再用 user_kv 的 JSON 桶承载。写失败一律静默降级——镜像/台账不是判分主链路。
 */

/** 迁移台账快照（白盒透出） */
export function migrationLog(db: any): any[] {
  if (!db) return []
  try {
    return (db.prepare('SELECT id, applied_at, ok, detail FROM migration ORDER BY applied_at').all() as any[])
      .map(r => ({ id: String(r.id), appliedAt: String(r.applied_at || ''), ok: !!r.ok, detail: String(r.detail || '') }))
  } catch { return [] }
}

/**
 * cycle-75 BL-DATA-06：占位题物化回填（把 NULL 收敛为 0/1）。
 *
 * ── 为什么需要迁移 ──
 *   `is_placeholder` 是新列，历史行全是 NULL。抽题条件若写 `COALESCE(is_placeholder,0)=0`
 *   会让部分索引失效（函数包裹列不匹配索引条件），回到全表扫 439ms。
 *   ⇒ 必须先把 NULL 全部收敛，请求路径才能用裸 `is_placeholder = 0`。
 *
 * ── 幂等性 ──
 *   判据是 `WHERE is_placeholder IS NULL`——跑第二遍命中 0 行。
 *   重建后的新行由**写侧**直接写入 0/1（poolUpsert），因此不需要每次启动重跑。
 *
 * ── 可回滚 ──
 *   只改一列，不动其它列。回滚 = `UPDATE question SET is_placeholder = NULL`。
 */

/** 库内容统计（白盒：/api/pool/status 消费） */
export function poolStats(db: any): any {
  const one = (sql: string): number => {
    try { const r = db.prepare(sql).get(); return r && r.c != null ? Number(r.c) : 0 } catch { return 0 }
  }
  return {
    questions: one('SELECT COUNT(*) c FROM question'),
    relations: one('SELECT COUNT(*) c FROM relation'),
    materials: one('SELECT COUNT(*) c FROM material'),
    assets: one('SELECT COUNT(*) c FROM asset'),
    sources: one('SELECT COUNT(*) c FROM source'),
    reviews: one('SELECT COUNT(*) c FROM review'),
    studyEvents: one('SELECT COUNT(*) c FROM study_event'),
    // ⚠️ 空串判定必须用 `LENGTH(x) > 0`，**不可用双引号空串**（SQLite 视为标识符 → 查询报错 → 恒为 0）
    // （本项目既有纪律，见 AGENTS.md §2.3）
    distinctQid: one('SELECT COUNT(DISTINCT qid) c FROM question WHERE qid IS NOT NULL AND LENGTH(qid) > 0'),
    distinctFp: one('SELECT COUNT(DISTINCT fp) c FROM question WHERE fp IS NOT NULL AND LENGTH(fp) > 0'),
    withKadian: one("SELECT COUNT(*) c FROM question WHERE kadian IS NOT NULL AND LENGTH(kadian) > 0"),
    withImage: one('SELECT COUNT(*) c FROM question WHERE has_image = 1'),
    /** 一题多出处的跨源聚合度（验收 §11.2：同一题 N 处出处） */
    multiSource: one(`SELECT COUNT(*) c FROM (SELECT canonical_id FROM question_source GROUP BY canonical_id HAVING COUNT(DISTINCT source_id) > 1)`),
    questionSources: one('SELECT COUNT(*) c FROM question_source'),
    // 知识层（cycle-35 schema v2）：方法论/技能/考点节点与文档资产
    knowledgeNodes: one('SELECT COUNT(*) c FROM knowledge'),
    knowledgeByKind: (() => {
      try { return db.prepare('SELECT kind, COUNT(*) c FROM knowledge GROUP BY kind ORDER BY c DESC').all().map((r: any) => ({ kind: r.kind, count: Number(r.c) })) }
      catch { return [] }
    })(),
    relTypes: (() => {
      try { return db.prepare('SELECT rel_type, COUNT(*) c FROM relation GROUP BY rel_type ORDER BY c DESC').all().map((r: any) => ({ type: r.rel_type, count: Number(r.c) })) }
      catch { return [] }
    })(),
    modules: (() => {
      try { return db.prepare("SELECT module m, COUNT(*) c FROM question WHERE module <> '' GROUP BY module ORDER BY c DESC").all().map((r: any) => ({ module: r.m, count: Number(r.c) })) }
      catch { return [] }
    })(),
  }
}

/** 库文件体积（字节） */
export function poolDbBytes(dataDir: string): number {
  try { return statSync(poolDbPath(dataDir)).size } catch { return 0 }
}
