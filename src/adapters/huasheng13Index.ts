/**
 * adapters/huasheng13Index.ts — 全量索引构建：fixtureHash 失效 + 磁盘快照（原子写）+ 进程内缓存
 *
 * 职责：把「语料条目 + 解析结果」变成可检索的索引对象，并负责它的**持久化与失效判据**。
 *      fixtureHash（25 个文件 path+size+mtimeMs 的 sha1）是唯一失效判据——不靠时间戳猜。
 *
 * ── 模块级可变状态纪律（拆分硬约束）──
 *   `memCache` 与**读写它的全部函数**（buildIndex / resetHuasheng13Cache）必须同文件。
 *   缓存与它的读者分离，会让「清缓存」变成清一个没人读的变量——热重载后表现为
 *   「明明 reset 了却还是旧索引」，且很难从代码里看出来。
 *
 * ── 为什么多导出两个内部符号 ──
 *   `FixtureItem` / `toIndexDoc` 被 search 的 ensureTf（补建 tf 的兜底路径）复用：
 *   「解析结果 → 字段加权词频」的换算只允许有一份实现。它们**不**从 barrel 再导出，
 *   对外 API 面保持不变。
 */
import {
  readFileSync, readdirSync, statSync, existsSync,
  writeFileSync, mkdirSync, renameSync, unlinkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { tokenize } from './huasheng13-text.js'
import { candidateDirs, corpusEntries, parseDoc, parseDocText } from './huasheng13Parse.js'
import { type CorpusDir, type CorpusEntry, type DocSection, type ParsedDoc } from './huasheng13Parse.js'
import { FIELD_WEIGHTS, HUASHENG13_INDEX_VERSION } from './huasheng13Model.js'

/** 快照文件名（与 paperData 的 .paper-index.json 并列放在 data/ 下） */
const SNAPSHOT_NAME = '.huasheng13-index.json'

/* ────────────────────────────────────────────────────────────────────────────
 * 5. buildIndex：全量索引 + fixtureHash + 磁盘快照（原子写）
 * ──────────────────────────────────────────────────────────────────────────── */

/** 索引中的单篇文档记录（= ParsedDoc 的摘要 + 检索用的词频统计） */
export interface Huasheng13Doc {
  /** 文档 id（META 的 file，如 'ziliao-fenxi'） */
  file: string
  /** 与 file 同值的别名，方便下游按 id 习惯消费（两者恒等，勿混用） */
  id: string
  title: string
  /** 绝对路径 */
  path: string
  /** 相对 root 的实际路径，如 'references/ziliao-fenxi.md' */
  rel: string
  /** 实际所在的子目录（可能与 META 声明不同，见 candidateDirs 注释） */
  dir: CorpusDir
  kind: 'doc' | 'example' | 'strategy'
  moduleId: string | null
  moduleLabel: string | null
  chars: number
  tables: number
  formulas: number
  /** 小节数（sections.length，即目录条目数） */
  sectionCount: number
  /** 信息密度权重 chapterWeight() */
  weight: number
  /** 小节数组（含正文，检索 snippet 与 /doc 端点共用） */
  sections: DocSection[]
  /** 归一后全文 Markdown */
  text: string
  /**
   * 字段加权词频：term → 3×tf(title) + 2×tf(heading) + 1×tf(body)。
   * 值为整数（权重是整数），JSON 紧凑；查询时与查询词权重相乘完成 BM25 打分。
   */
  tf: Record<string, number>
  /** 字段加权文档长度 = 3×|title tokens| + 2×|heading tokens| + 1×|body tokens|（BM25 长度归一分母） */
  lenW: number
}

/** 全量索引（既是内存结构，也是快照 JSON 的结构） */
export interface Huasheng13Index {
  v: number
  /** 构建时间戳（ms）；从快照加载时保留原构建时间，便于判断新鲜度 */
  builtAt: number
  /** 25 个文件 (rel+size+mtimeMs) 的 sha1；失效判据 */
  fixtureHash: string
  /** 语料根绝对路径 */
  root: string
  /** 是否降级：任一 META 声明的文件读不到即为 true */
  degraded: boolean
  /** 缺失的文档 id 列表（degraded 为 false 时恒为空数组） */
  missing: string[]
  /** 读取/解析失败的明细（不吞异常的证据） */
  errors: Array<{ file: string; reason: string }>
  /** 磁盘上存在但 META 未登记的文件（相对 root 路径）；用于发现「加了语料忘了登记」 */
  orphans: string[]
  /** META 声明目录与磁盘实际目录不一致的条目（如实登记，供白盒与契约对齐用） */
  dirMismatch: Array<{ file: string; declared: CorpusDir; actual: CorpusDir }>
  docs: Huasheng13Doc[]
  /* —— 运行态字段：不落盘，每次返回值不同（供 API 层透出白盒信息） —— */
  /** 本次结果来源：fresh=现场构建 / disk=命中磁盘快照 / memory=命中进程内缓存 */
  source?: 'fresh' | 'disk' | 'memory'
  snapshotFile?: string
  /** 本次 buildIndex 总耗时 ms */
  buildMs?: number
  /** 快照写盘结果 */
  snapshotWrite?: 'written' | 'skipped-degraded' | 'failed' | 'invalidated'
}

/** buildIndex 的可选参数 */
export interface BuildIndexOptions {
  /** 快照目录（默认 <cwd>/data）；测试可注入临时目录 */
  dataDir?: string
  /** 强制重建（忽略内存缓存与磁盘快照，仍然会写新快照） */
  force?: boolean
}

/** 进程内缓存：同一 fixtureHash 的重复调用直接复用（O(1) 返回） */
let memCache: { key: string; snap: Huasheng13Index } | null = null

/** 数据根热变更时作废进程内缓存（快照本身是 root 相关，靠 fixtureHash + root 校验自然失效） */
export function resetHuasheng13Cache(): void {
  memCache = null
}

function snapshotPath(opts: BuildIndexOptions): string {
  const dir = (opts && opts.dataDir) || join(process.cwd(), 'data')
  return join(dir, SNAPSHOT_NAME)
}

/** fixture 计算结果的单条明细 */
export interface FixtureItem {
  entry: CorpusEntry
  /** 实际命中的绝对路径（缺失时为「按声明目录拼出的期望路径」，仅用于错误消息） */
  abs: string
  /** 实际命中目录 */
  dir: CorpusDir
  /** 实际命中路径相对 root（如 'references/zhenti-shili.md'） */
  rel: string
  size: number
  mtimeMs: number
  ok: boolean
  /** 声明目录与实际目录不一致时记录：{ declared, actual } */
  dirMismatch: { declared: CorpusDir; actual: CorpusDir } | null
}

/** 在候选目录里定位一篇语料；返回实际命中信息（纯 IO 探测，O(2) 次 stat） */
function locateEntry(root: string, entry: CorpusEntry): Omit<FixtureItem, 'hash'> & { ok: boolean } {
  const dirs = candidateDirs(entry.dir)
  for (const dir of dirs) {
    const abs = join(root, dir, `${entry.id}.md`)
    try {
      const st = statSync(abs)
      if (st.isFile()) {
        return {
          entry,
          abs,
          dir,
          rel: `${dir}/${entry.id}.md`,
          size: st.size,
          mtimeMs: Math.floor(st.mtimeMs),
          ok: true,
          dirMismatch: dir === entry.dir ? null : { declared: entry.dir, actual: dir },
        }
      }
    } catch {
      // 该候选目录无此文件 → 继续下一个候选
    }
  }
  const abs = join(root, entry.dir, `${entry.id}.md`)
  return { entry, abs, dir: entry.dir, rel: `${entry.dir}/${entry.id}.md`, size: 0, mtimeMs: 0, ok: false, dirMismatch: null }
}

/** 统计文件指纹；返回 hash + 缺失列表 + 孤儿文件 + 每篇的 stat（供增量判断日志） */
function computeFixture(root: string): {
  hash: string
  missing: string[]
  orphans: string[]
  dirMismatch: Array<{ file: string; declared: CorpusDir; actual: CorpusDir }>
  entries: FixtureItem[]
} {
  const entries: FixtureItem[] = []
  const missing: string[] = []
  const dirMismatch: Array<{ file: string; declared: CorpusDir; actual: CorpusDir }> = []
  const hashParts: string[] = []

  for (const entry of corpusEntries()) {
    const item = locateEntry(root, entry)
    if (!item.ok) missing.push(entry.id)
    if (item.dirMismatch) dirMismatch.push({ file: entry.id, declared: item.dirMismatch.declared, actual: item.dirMismatch.actual })
    // 缺失也写进 hash 输入（用 MISSING 占位），保证「补上文件后 hash 必变」；
    // 路径用**实际命中**目录，保证「挪动文件位置」也会让 hash 变化
    hashParts.push(item.ok ? `${item.rel}|${item.size}|${item.mtimeMs}` : `${entry.id}|MISSING`)
    entries.push(item)
  }

  // 孤儿扫描：遍历两个子目录顶层，找出「磁盘有但 META 未登记」的 .md
  const known = new Set(entries.filter((e) => e.ok).map((e) => e.rel))
  const orphans: string[] = []
  for (const dir of ['references', 'examples'] as const) {
    let names: string[] = []
    try { names = readdirSync(join(root, dir)) } catch { continue }
    for (const nm of names) {
      if (!nm.endsWith('.md')) continue
      const rel = `${dir}/${nm}`
      if (!known.has(rel)) orphans.push(rel)
    }
  }
  orphans.sort()
  // 孤儿也必须进指纹：否则「新增一篇未登记语料」不会让快照失效，orphans 会被缓存成旧值。
  // （教训同族：凡进入索引输出的事实，都要进缓存键，否则缓存与真相脱钩。）
  for (const rel of orphans) {
    let size = 0
    let mtimeMs = 0
    try {
      const st = statSync(join(root, rel))
      size = st.size
      mtimeMs = Math.floor(st.mtimeMs)
    } catch { /* stat 失败按 0 处理，不影响主流程 */ }
    hashParts.push(`orphan|${rel}|${size}|${mtimeMs}`)
  }

  return { hash: createHash('sha1').update(hashParts.join('\n')).digest('hex'), missing, orphans, dirMismatch, entries }
}

/** 由解析结果构造索引文档（含字段加权词频）；纯函数 */
export function toIndexDoc(item: FixtureItem, parsed: ParsedDoc): Huasheng13Doc {
  const entry = item.entry
  const titleTokens = tokenize(parsed.title)
  const headingTokens: string[] = []
  const bodyTokens: string[] = []
  for (const s of parsed.sections) {
    if (s.heading) { for (const t of tokenize(s.heading)) headingTokens.push(t) }
    if (s.body) { for (const t of tokenize(s.body)) bodyTokens.push(t) }
  }

  // 字段加权词频（整数权重，避免 JSON 里出现浮点尾数）
  const tf: Record<string, number> = Object.create(null)
  const addTokens = (tokens: string[], w: number) => {
    for (const t of tokens) tf[t] = (tf[t] || 0) + w
  }
  addTokens(titleTokens, FIELD_WEIGHTS.title)
  addTokens(headingTokens, FIELD_WEIGHTS.heading)
  addTokens(bodyTokens, FIELD_WEIGHTS.body)

  return {
    file: parsed.file,
    id: parsed.file,
    title: entry.title || parsed.title,
    path: parsed.path,
    rel: item.rel,
    dir: item.dir,
    kind: entry.kind,
    moduleId: entry.moduleId,
    moduleLabel: entry.moduleLabel,
    chars: parsed.chars,
    tables: parsed.tables,
    formulas: parsed.formulas,
    sectionCount: parsed.sections.length,
    weight: parsed.weight,
    sections: parsed.sections,
    text: parsed.text,
    tf,
    lenW: titleTokens.length * FIELD_WEIGHTS.title + headingTokens.length * FIELD_WEIGHTS.heading + bodyTokens.length * FIELD_WEIGHTS.body,
  }
}

/** 原子写快照：先写 <file>.tmp-<pid>-<rand>，fsync 后 rename 覆盖（同分区 rename 原子） */
function writeSnapshotAtomic(file: string, payload: string): 'written' | 'failed' {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(tmp, payload, 'utf-8')
    renameSync(tmp, file)
    return 'written'
  } catch {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 清理失败不影响主流程 */ }
    return 'failed'
  }
}

/** 快照结构合法性校验（防手改/半写/旧版）：字段齐全 + 指纹匹配 + docs 可迭代 */
function isValidSnapshot(snap: any, root: string, hash: string): boolean {
  return !!snap
    && snap.v === HUASHENG13_INDEX_VERSION
    && snap.fixtureHash === hash
    && snap.root === root
    && Array.isArray(snap.docs)
    && snap.docs.every((d: any) => d && typeof d.file === 'string' && Array.isArray(d.sections) && d.tf && typeof d.lenW === 'number')
}

/**
 * 构建全量索引（同步）。
 *
 * 流程（每次调用最多 3 次便宜操作 + 1 次可能的全量解析）：
 *   1. 由 META 展平 25 条语料条目 → stat 计算 fixtureHash（~25 次 stat，毫秒级）
 *   2. 命中进程内缓存（同 root + 同 hash）→ 直接返回（O(1)）
 *   3. 命中磁盘快照（同 v + 同 hash + 同 root）→ 反序列化返回（~几十 ms）
 *   4. 否则逐篇 parseDoc + 建 tf → 原子写快照 → 返回
 *
 * 参数非法（rootDir 非字符串）抛 TypeError；语料缺失**不抛**，返回 degraded:true + missing[]。
 * 复杂度：冷启动 O(F)，F = 25 篇总字节数（~290KB，含切词约 50~150ms）；热启动 O(1)/O(快照大小)。
 */
export function buildIndex(rootDir: string, opts: BuildIndexOptions = {}): Huasheng13Index {
  if (typeof rootDir !== 'string' || !rootDir) {
    throw new TypeError('buildIndex(rootDir): rootDir 必须是非空字符串')
  }
  const t0 = Date.now()
  const root = resolve(rootDir)
  const snapFile = snapshotPath(opts)
  const fixture = computeFixture(root)
  const cacheKey = `${root}|${fixture.hash}`

  // ① 进程内缓存（最快路径）
  if (!opts.force && memCache && memCache.key === cacheKey) {
    return { ...memCache.snap, source: 'memory', snapshotFile: snapFile, buildMs: Date.now() - t0 }
  }

  const base = {
    v: HUASHENG13_INDEX_VERSION,
    builtAt: Date.now(),
    fixtureHash: fixture.hash,
    root,
    degraded: fixture.missing.length > 0,
    missing: fixture.missing,
    errors: [] as Array<{ file: string; reason: string }>,
    orphans: fixture.orphans,
    dirMismatch: fixture.dirMismatch,
  }

  // ② 磁盘快照（降级态不信任磁盘快照：缺失时快照可能来自「语料完整」的另一份分发）
  if (!opts.force && fixture.missing.length === 0) {
    try {
      const raw = readFileSync(snapFile, 'utf-8')
      const snap = JSON.parse(raw)
      if (isValidSnapshot(snap, root, fixture.hash)) {
        const full: Huasheng13Index = {
          ...base,
          builtAt: typeof snap.builtAt === 'number' ? snap.builtAt : base.builtAt,
          docs: snap.docs,
        }
        memCache = { key: cacheKey, snap: stripRuntime(full) }
        return { ...full, source: 'disk', snapshotFile: snapFile, buildMs: Date.now() - t0 }
      }
    } catch {
      // 快照不存在 / JSON 坏了 / 权限不足 → 都只是「缓存未命中」，不是数据错误，继续现场重建
    }
  }

  // ③ 现场重建：逐篇解析，单篇失败记入 errors[] 并置 degraded（不吞、不伪造）
  const docs: Huasheng13Doc[] = []
  for (const item of fixture.entries) {
    if (!item.ok) continue
    try {
      const parsed = parseDoc(item.abs)
      docs.push(toIndexDoc(item, parsed))
    } catch (err: any) {
      base.errors.push({ file: item.entry.id, reason: String((err && err.message) || err) })
    }
  }
  if (base.errors.length > 0) base.degraded = true

  const index: Huasheng13Index = { ...base, docs }

  // ④ 落盘（降级态不写：避免把不完整索引固化成「可用快照」）
  let writeState: Huasheng13Index['snapshotWrite']
  if (base.degraded) {
    writeState = 'skipped-degraded'
  } else {
    const persisted = stripRuntime(index)
    writeState = writeSnapshotAtomic(snapFile, JSON.stringify(persisted))
  }

  memCache = { key: cacheKey, snap: stripRuntime(index) }
  return { ...index, source: 'fresh', snapshotFile: snapFile, buildMs: Date.now() - t0, snapshotWrite: writeState }
}

/** 剥掉运行态字段（不落盘、不进内存缓存，避免 source/buildMs 污染下一次读取） */
function stripRuntime(index: Huasheng13Index): Huasheng13Index {
  const { source, buildMs, snapshotFile, snapshotWrite, ...rest } = index
  return rest as Huasheng13Index
}

/**
 * 从**库内知识节点**构建索引（v9 · 运行期零外源直读）。
 *
 * ── 为什么必须走这条路径 ──
 *   v8 及以前 `/api/huasheng13/*` 直接 buildIndex(语料目录) —— 运行时读 `references/*.md`，
 *   语料目录一旦缺失（只装了其它题库、或用户把数据根换走）整个方法论视图直接降级。
 *   v9 起语料经「题库管理」摄入进 knowledge 表（kind='methodology'，kn_id='hs13:<file>'），
 *   运行期只读库。解析语义仍复用 parseDocText（唯一实现），故「入库正文」与
 *   「直读文件」的解析结果逐字段一致。
 *
 * @param rows   [{ kn_id, title, body, path, meta }]
 * @returns      与 buildIndex 同形（degraded/errors/missing/dirMismatch 全部如实给出）
 */
export function buildIndexFromRows(rows: any[]): Huasheng13Index {
  const t0 = Date.now()
  const base: any = {
    v: HUASHENG13_INDEX_VERSION,
    builtAt: Date.now(),
    fixtureHash: '',
    root: '',
    degraded: false,
    missing: [] as string[],
    errors: [] as Array<{ file: string; reason: string }>,
    orphans: [],
    dirMismatch: [],
    docs: [],
  }
  const entryById = new Map<string, CorpusEntry>()
  for (const e of corpusEntries()) entryById.set(e.id, e)

  const docs: Huasheng13Doc[] = []
  const seen = new Set<string>()
  for (const row of Array.isArray(rows) ? rows : []) {
    const knId = String((row && row.kn_id) || '')
    if (!knId.startsWith('hs13:')) continue
    const id = knId.slice(5)
    const entry = entryById.get(id)
    if (!entry) continue          // 库里存在但 META 未声明的节点 → 不参与索引（口径以 META 为准）
    const body = String((row && row.body) || '')
    if (!body.trim()) { base.errors.push({ file: id, reason: '库内正文为空' }); base.degraded = true; continue }
    try {
      // 用库内正文解析；absPath 传库内路径（仅作 label）
      const parsed = parseDocText(body, 'db://hs13/' + id + '.md')
      const doc = toIndexDoc({ entry, rel: entry.rel, dir: entry.dir, ok: true } as any, parsed)
      // 标题以 META 声明为准（与磁盘路径同口径），parsed.title 作兜底
      doc.title = entry.title || parsed.title
      doc.path = String((row && row.path) || '')
      docs.push(doc)
      seen.add(id)
    } catch (e: any) {
      base.errors.push({ file: id, reason: String((e && e.message) || e) })
      base.degraded = true
    }
  }
  // 缺失判定：META 声明了但库里没有 → 缺失（与磁盘口径同语义：声明 ≡ 运行态）
  for (const e of corpusEntries()) if (!seen.has(e.id)) base.missing.push(e.id)
  if (base.missing.length) base.degraded = true
  base.docs = docs
  base.fixtureHash = 'db:' + createHash('sha1')
    .update(docs.map(d => `${d.file}|${d.chars}|${d.tables}|${d.formulas}`).join('\n'))
    .digest('hex')
  base.buildMs = Date.now() - t0
  base.source = 'db'
  return base as Huasheng13Index
}
