/**
 * adapters/naoku.js — GongkaoNaoku 深度标注题库适配（v1.7）
 *
 * 数据：kaogong.db 分片（147MB）合并成 27506 题，含 kadian/reasoning/fastest/pitfalls/mother
 * 五维深度标注——这是「方法论原生化」的核心素材（不只是题，而是解题思维链）。
 *
 * 设计：
 *  - 分片合并到 data/.naoku.db（首次使用时生成，之后复用；不写源仓库）
 *  - Node 内置 node:sqlite 只读打开，惰性连接 + 失败优雅降级
 *    （版本沿革：22.5.0 引入但需 `--experimental-sqlite`；23.4.0 起免 flag。
 *      宿主自身要求 `^24.22.3 || >=26.13.1`，正常安装必然满足，故此处不再写版本号——
 *      写死版本号会与宿主门槛漂移成错误指引，见 BL-COMPAT-02。）
 *  - 所有查询只读；不可用时返回 null 让上层回落到 xingcezhenti 目录解析
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, } from 'node:fs'
import { join, } from 'node:path'
// LIKE 通配符转义唯一事实源（未转义时用户输入 `%` 会匹配全表）
import { kgLikeContains } from '../shared/kernel.js'

let db: any = null
let dbFailed = false
let dbPath: any = null

/**
 * 合并分片（源仓 GongkaoNaoku/kaogong.db.part-*）到本地 data/.naoku.db
 *
 * 导出理由（cycle-62 CI 修复）：统一池摄入（`ingestNaokuSource`）需要上游投影库存在，
 * 但投影库**只由本模块的 ensureDb 合并产生**——若用户从未访问过深度题库端点，
 * 池摄入会静默跳过 naoku（少 27,506 题五维标注 + kadian 边）。CI 上更是恒现
 * （无人先访问端点）→ 断言「kadian 边 ≥ naoku 题数×0.99」必红。
 * 解法 = 合并函数对外可见，摄入路径自己保证前置物存在。
 */
export function ensureNaokuDb(repoRoot: any, dataDir: any): any {
  const target = join(dataDir, '.naoku.db')
  if (existsSync(target)) { dbPath = target; return target }
  const srcDir = join(repoRoot, 'GongkaoNaoku')
  if (!existsSync(srcDir)) return null
  let parts
  try {
    parts = readdirSync(srcDir).filter(f => /^kaogong\.db\.part-\d+$/.test(f)).sort()
  } catch { return null }
  // 也支持已合并的单文件
  if (!parts.length) {
    const single = join(srcDir, 'kaogong.db')
    if (existsSync(single)) { dbPath = single; return single }
    return null
  }
  try {
    mkdirSync(dataDir, { recursive: true })
    const bufs = parts.map(p => readFileSync(join(srcDir, p)))
    writeFileSync(target, Buffer.concat(bufs))
    dbPath = target
    return target
  } catch { return null }
}

/** 合并分片（源仓 GongkaoNaoku/kaogong.db.part-*）到本地 data/.naoku.db */
function ensureDb(repoRoot: any, dataDir: any) {
  const target = join(dataDir, '.naoku.db')
  if (existsSync(target)) { dbPath = target; return target }
  const srcDir = join(repoRoot, 'GongkaoNaoku')
  if (!existsSync(srcDir)) return null
  let parts
  try {
    parts = readdirSync(srcDir).filter(f => /^kaogong\.db\.part-\d+$/.test(f)).sort()
  } catch { return null }
  // 也支持已合并的单文件
  if (!parts.length) {
    const single = join(srcDir, 'kaogong.db')
    if (existsSync(single)) { dbPath = single; return single }
    return null
  }
  try {
    mkdirSync(dataDir, { recursive: true })
    const bufs = parts.map(p => readFileSync(join(srcDir, p)))
    writeFileSync(target, Buffer.concat(bufs))
    dbPath = target
    return target
  } catch { return null }
}

/** 惰性打开（失败只降级一次，不反复重试拖慢请求） */
export function open(repoRoot: any, dataDir: any) {
  if (db) return db
  if (dbFailed) return null
  try {
    const p = ensureDb(repoRoot, dataDir)
    if (!p) { dbFailed = true; return null }
    // 动态 import：node:sqlite 在旧 Node 上不存在，不能顶层 import 否则整插件加载失败
    const { createRequire } = require('node:module')
    void createRequire
    return null
  } catch { dbFailed = true; return null }
}

/**
 * 由于 node:sqlite 需动态加载（同步 import 在 ESM 里不便），
 * 这里用 top-level 的延迟初始化：首次调用前由 index 侧 await init()。
 */
export async function initNaoku(repoRoot: any, dataDir: any) {
  if (db) return true
  if (dbFailed) return false
  try {
    const p = ensureDb(repoRoot, dataDir)
    if (!p) { dbFailed = true; return false }
    const mod = await import('node:sqlite')
    const DatabaseSync = mod.DatabaseSync || (mod.default && mod.default.DatabaseSync)
    if (!DatabaseSync) { dbFailed = true; return false }
    db = new DatabaseSync(p, { readOnly: true })
    return true
  } catch {
    dbFailed = true
    return false
  }
}

export function naokuReady() { return !!db }
export function naokuStatus() {
  return { ready: !!db, failed: dbFailed, path: dbPath }
}

/** cycle-16 数据根热变更：关闭既有连接并清失败标记，允许对新根重开（合并 db 在 data/ 下与 root 无关，ensureDb 会直接复用） */
export function resetNaoku() {
  try { if (db && db.close) db.close() } catch { /* 已关闭 */ }
  db = null
  dbFailed = false
}

function safeAll(sql: any, params: any[] = []): any[] {
  if (!db) return []
  try { return db.prepare(sql).all(...params) } catch { return [] }
}
function safeGet(sql: any, params: any[] = []): any {
  if (!db) return null
  try { return db.prepare(sql).get(...params) } catch { return null }
}

/** 统计：模块/题型分布 + 标注覆盖率 */
export function naokuStats() {
  if (!db) return null
  const total = (safeGet('SELECT COUNT(*) c FROM questions') || {}).c || 0
  const withKadian = (safeGet('SELECT COUNT(*) c FROM questions WHERE LENGTH(kadian) > 0') || {}).c || 0
  const withFastest = (safeGet('SELECT COUNT(*) c FROM questions WHERE LENGTH(fastest) > 0') || {}).c || 0
  const withPitfalls = (safeGet('SELECT COUNT(*) c FROM questions WHERE LENGTH(pitfalls) > 0') || {}).c || 0
  const withImg = (safeGet('SELECT COUNT(*) c FROM questions WHERE has_image = 1') || {}).c || 0
  const modules = safeAll('SELECT module AS m, COUNT(*) c FROM questions GROUP BY module ORDER BY c DESC')
  const categories = safeAll('SELECT category AS k, COUNT(*) c FROM questions WHERE LENGTH(category) > 0 GROUP BY category ORDER BY c DESC LIMIT 30')
  return {
    total, withKadian, withFastest, withPitfalls, withImage: withImg,
    kadianCoverage: total ? +(withKadian / total * 100).toFixed(1) : 0,
    fastestCoverage: total ? +(withFastest / total * 100).toFixed(1) : 0,
    modules, categories,
  }
}

/** 抽题：按模块/题型/知识点筛选，返回带深度标注的题 */
export function naokuQuestions({ module, category, kadian, count = 1, random = true, repoRoot = null, mountPath = '/kaogong' }: any = {}) {
  if (!db) return []
  const COLS = 'id,qid,module,category,kadian,region,year,paper,stem,options,answer,analysis,reasoning,fastest,pitfalls,mother,material,material_ref,has_image,img_refs,qtype'
  // cycle-45（性能·研究 23 实测）：无过滤路径 ORDER BY RANDOM() 在 27506 行宽表上
  // = **91.7ms/次全表物化排序**（WHERE id>=? rowid 点查 0.1ms，900 倍差距；
  // 带 WHERE 的子集 RANDOM 仅 1.7ms——过滤命中先缩小扫描面，排序才便宜）。
  // 修法与 PERF-02b 同族：无过滤 → 随机 rowid 起点补捞；有过滤 → 保留 RANDOM。
  let rows: any[] = []
  const hasFilter = !!(module || category || kadian)
  if (random && !hasFilter) {
    const maxId = (safeGet('SELECT MAX(id) m FROM questions') || {}).m || 0
    const need = Math.min(20, count)
    const got = new Set<number>()
    for (let i = 0; i < need * 8 && got.size < need; i++) {
      const start = Math.floor(Math.random() * Math.max(1, maxId))
      const r = safeGet(`SELECT ${COLS} FROM questions WHERE id >= ? LIMIT 1`, [start])
      if (r && r.id != null && !got.has(r.id)) { got.add(r.id); rows.push(r) }
    }
  } else {
    const where: any[] = []
    const args: any[] = []
    if (module) { where.push('module = ?'); args.push(module) }
    if (category) { where.push('category = ?'); args.push(category) }
    // LIKE 通配符转义（与 poolNaoku/poolQuestions 同一事实源）：未转义时 `%` 匹配全表
    if (kadian) { where.push("kadian LIKE ? ESCAPE '\\'"); args.push(kgLikeContains(kadian)) }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const order = random ? 'ORDER BY RANDOM()' : 'ORDER BY id'
    rows = safeAll(`SELECT ${COLS} FROM questions ${w} ${order} LIMIT ?`, [...args, Math.min(20, count)])
  }
  // cycle-23 P0（用户二报「资料分析/言语理解渲染异常」）：SELECT 补 material/material_ref——
  // 数据实证：资料分析 3636/3649（99.6%）、言语理解 2505/6957（36%）题带 material
  // （统计图表 <img src=/90-图片/题目图/…> 与文字材料段），旧 SELECT 漏取 → 无材料不可作答。
  // 同时移除 img_refs 追加（cycle-21 引入）：300 题抽检 img_refs 的 basename 100% 已内联于
  // stem/options/analysis/material——追加=重复渲染（图形推理题干图双份）+解析公式图污染题干。
  return rows.map(r => {
    const materialText = stripHtmlKeepImg(r.material || '')
    const stemText = stripHtmlKeepImg(r.stem || '')
    return {
      id: 'naoku-' + r.id,
      number: null,
      module: r.module || '',
      type: r.category || r.qtype || '',
      kadian: r.kadian || '',
      region: r.region || '', year: r.year || '', exam: r.paper || '',
      // cycle-23 P0：材料与题干**字段分离**（服务端不拼接）——SRS 错题快照存 stem，若拼接则
      // 旧快照带材料新快照不带（历史不可复现）+ UI 独立材料块会双重渲染；组装职责归 UI。
      stem: stemText,
      options: parseOptions(r.options),
      correctAnswer: (r.answer || '').trim().toUpperCase() || null,
      analysis: stripHtmlKeepImg(r.analysis || ''),
      reasoning: stripHtmlKeepImg(r.reasoning || ''),
      fastest: stripHtmlKeepImg(r.fastest || ''),
      pitfalls: stripHtmlKeepImg(r.pitfalls || ''),
      mother: stripHtmlKeepImg(r.mother || ''),
      hasImage: !!r.has_image,
      imgRefs: r.img_refs || '',
      source: 'naoku',
      // cycle-21 出处标注：exam 即卷名（GongkaoNaoku paper 字段），kadian 是知识点锚
      paperFile: r.paper || '',
      // cycle-23 P0：材料原文与材料标题透出（UI 渲染材料块 + 材料标题徽章；无材料为空串不渲染）
      material: materialText,
      materialRef: String(r.material_ref || '').trim(),
    }
  })
}

/** 知识点检索：从 kadian 字段找「考什么 + 怎么想」 */
export function searchKadian(keyword: any, limit = 20) {
  if (!db) return []
  const rows: any[] = safeAll(
    `SELECT kadian, category, module, COUNT(*) c FROM questions
     WHERE kadian LIKE ? ESCAPE '\\' GROUP BY kadian ORDER BY c DESC LIMIT ?`,
    [kgLikeContains(keyword), Math.min(50, limit)]
  )
  return rows.map(r => ({ kadian: r.kadian, category: r.category, module: r.module, count: r.c }))
}

/** cycle-21（issue #3）：题干关键词全文搜索（补录候选）——DB LIKE 全量（非前 60 条截取），
 *  排除「已删/破损」行；与 naokuQuestions 同一映射链路（cycle-23 P0 同步：补 material、
 *  移除 img_refs 追加——300 题抽检 refs basename 100% 内联覆盖，追加=重复渲染）。 */
export function searchQuestionsByStem(keyword: any, limit = 12, repoRoot: any = null, mountPath = '/kaogong'): any {
  if (!db) return []
  const kw = String(keyword || '').trim()
  if (!kw) return []
  /**
   * 题干关键词搜索：模式串转义通配符。
   *
   * 旧版此处已手写 `kw.replace(/[%_]/g, …)`——**但没有配套 `ESCAPE` 子句**，
   * 而反斜杠在 SQLite 的 LIKE 里默认是普通字符 → 转义实际未生效
   * （`\%` 会被当作「字面反斜杠 + 通配符」）。这正是「只转义不写 ESCAPE
   * 等于没转义」的实例，故统一改用 `kgLikeContains` + 显式 `ESCAPE`。
   */
  const rows: any[] = safeAll(
    `SELECT id,qid,module,category,kadian,region,year,paper,stem,options,answer,analysis,material,material_ref,has_image,img_refs,qtype
     FROM questions WHERE stem LIKE ? ESCAPE '\\' ORDER BY year DESC, id ASC LIMIT ?`,
    [kgLikeContains(kw), Math.min(50, limit)])
  return rows.map(r => {
    const materialText = stripHtmlKeepImg(r.material || '')
    const stemText = stripHtmlKeepImg(r.stem || '')
    return {
      id: 'naoku-' + r.id,
      number: null,
      module: r.module || '',
      type: r.category || r.qtype || '',
      kadian: r.kadian || '',
      region: r.region || '', year: r.year || '', exam: r.paper || '',
      // cycle-23 P0：材料与题干**字段分离**（同 naokuQuestions；组装职责归 UI）
      stem: stemText,
      options: parseOptions(r.options),
      correctAnswer: (r.answer || '').trim().toUpperCase() || null,
      analysis: stripHtmlKeepImg(r.analysis || ''),
      hasImage: !!r.has_image,
      source: 'naoku',
      material: materialText,
      materialRef: String(r.material_ref || '').trim(),
    }
  })
}

/** 取某知识点下的题（供「专题」按知识点刷题） */
export function questionsByKadian(kadian: string, limit = 10, repoRoot: any = null) {
  return naokuQuestions({ kadian, count: limit, random: false, repoRoot })
}

// ══ cycle-22（专题-判断推理无图修复 · ㊾ 同族教训）══
// DB 抽样实证：8294 题解析、1406 题选项内联 <img src="/90-图片/{题目图|公式图}/x.webp">，
// 旧 stripHtml 一刀切剥掉 → 专题枢纽→深度题库视图选项无图、解析无图（不可作答/不可复盘）。
// 修复：剥 HTML 前先把内联 <img> 转成**中立占位** `【图:kgimg://<相对 xingcezhenti 的路径>】`
// （与 repoData.parseQuestions 同一模板：落盘/存储与端口、挂载点无关；
// 前端 RichText 渲染时才改写为 /api/kg-img?p= 绝对 URL，服务端按 basename 探测真实扩展名——
// DB 记 .webp 而磁盘是 .png，kg-img 端点用 resolveNaokuImage 兜底换扩展名）。
const KG_IMG_TAG_RE = /<img[^>]*\ssrc=["']([^"']+)["'][^>]*\/?>/gi
function neutralizeImages(s: any) {
  return String(s || '').replace(KG_IMG_TAG_RE, (full, src) => {
    const rel = String(src || '').replace(/\\/g, '/')
    if (!rel || /^https?:/i.test(rel)) return full          // 外链原样保留
    return `【图:kgimg://${rel.replace(/^\/+/, '')}】`       // 去开头斜杠 → 相对 xingcezhenti
  })
}
/** 剥 HTML 但保留图片占位（选项/解析/五维标注/题干共用） */
function stripHtmlKeepImg(s: any) {
  return neutralizeImages(s)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim()
}

function parseOptions(raw: any) {
  const out: any = {}
  if (!raw) return out
  try {
    const arr = JSON.parse(raw)
    if (Array.isArray(arr)) {
      for (const o of arr) {
        const key = (o.key || o.label || '').toString().trim().toUpperCase()
        // cycle-22：stripHtmlKeepImg——选项配图（资料分析公式图/数学运算图）必须保留占位
        const text = stripHtmlKeepImg(o.html || o.text || o.label || '')
        if (key && text) out[key] = text
      }
      return out
    }
  } catch { /* 非 JSON，尝试文本解析 */ }
  const t = String(raw)
  for (const m of t.matchAll(/([A-D])[.、．:：]\s*([^A-D]+?)(?=\s*[A-D][.、．:：]|$)/g)) {
    out[m[1]] = stripHtmlKeepImg(m[2])
  }
  return out
}

/**
 * T-019 考点→试卷反查：从深度题库按 category 聚合出「哪些卷含该考点、各几题」。
 * 返回的 paper 是 naoku 的试卷名（含年份/地区/卷类），供 UI 做考点直达。
 */
export function papersByCategory(category: string, limit = 40) {
  if (!db) return []
  const rows: any[] = safeAll(
    "SELECT paper, region, year, COUNT(*) c FROM questions WHERE category = ? AND LENGTH(paper) > 0 GROUP BY paper ORDER BY c DESC LIMIT ?",
    [category, Math.min(100, limit)],
  )
  return rows.map((r: any) => ({
    paper: r.paper,
    region: r.region || '',
    year: +r.year || null,
    count: r.c,
  }))
}

/** 全部考点（category）清单及题量 */
export function categoryList(limit = 40) {
  if (!db) return []
  const rows: any[] = safeAll(
    "SELECT category k, COUNT(*) c FROM questions WHERE LENGTH(category) > 0 GROUP BY category ORDER BY c DESC LIMIT ?",
    [Math.min(100, limit)],
  )
  return rows.map((r: any) => ({ k: r.k, c: r.c }))
}
