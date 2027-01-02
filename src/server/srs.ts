/**
 * server/srs.js — 错题本 SRS 五箱调度域（v1.3 复杂度拆分自 http.js）
 *
 * 数据模型（per-ws progress.wrongBook[]）：
 *   sig=sha1(module|stem前120字) 去重 · box∈[1,5]（答错降箱/答对升箱）
 *   mastered = box≥3 且 consecutive≥2 · 容量 300 环形（先淘汰已掌握再淘汰最旧）
 * 出题策略：未掌握错题按 lastAt 升序（最久未复习）优先回炉；
 *           无错题时按模块弱点加权随机，权重 1/(rate+0.15)（越弱越密）。
 */
import { createHash } from 'node:crypto'
import { XINGCE_MODULES, getRandomQuestions } from '../adapters/repoData.js'
// cycle-50 内核收敛：弱点权重公式走 shared/kernel 单一事实源
import { moduleWeakness, weightedPickIndex, kgTakingCount } from '../shared/kernel.js'
// cycle-72 BL-API-10：五箱间隔调度（间隔档 1/2/3/7/15 天的唯一事实源）
import { kgSrsDueAt, kgSrsIsDue, kgSrsIntervalDays, kgSrsDueAtOf, kgTrimWrongBook, kgDroppedWrongSigs, kgSrsBox, kgDayKey, kgPreviousDayKey, kgNormalizeOptions } from '../shared/kernel.js'
// v9：统一错题/补录层（库为权威读源，JSON 为兼容镜像）
import { readWrongBook, wrongSummary, wrongDiagnostics, removeWrongEntry } from './reviewStore.js'
// BL-ERR-03：统一错误码（响应追加 code/retryable/hint；既有 error 文案零改动）
import { errFields } from '../shared/errors.js'
import { poolDb, enqueueUserWrite } from '../adapters/poolDb.js'
import { effectiveQuestionForReview } from '../adapters/questionReview.js'

/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

/**
 * 错题去重签名（v4 —— 题干 + 选项）。
 *
 * ── cycle-75 BL-MOD-02 第一版错了，这里记录教训 ──
 *   原签名 = `sha1(module|stem前120字)`。module 参与身份是错的，因为 module 是
 *   **可被修正的派生属性**：cycle-75 的「行测桶 → 六模块」回填把 module 从 `行测`
 *   改成 `判断推理` → 同一题算出**不同 sig** → 回炉认不出既往条目 → 重复入库，
 *   用户的复习进度（箱位/连对/掌握态）留在旧条目上，新条目从第 1 箱重来。
 *
 *   于是我把 module 去掉，改成 `sha1('v2|' + stem前120字)`。
 *   **这一步引入了一个更严重的缺陷**（只读实测 86,668 题）：
 *     · v1（含 module）：distinct 75,614，碰撞丢失 11,054（12.75%）
 *     · v2（只 stem120）：distinct 67,568，碰撞丢失 **19,100（22.04%）——更差**
 *   原因很直接：行测题干高度模板化。「能够从上述资料中推出的是：」在库里有 **296 道**、
 *   「下列说法正确的是：」115 道、「下列说法错误的是：」63 道——去掉 module 后
 *   它们全部塌成一个 sig。后果比原缺陷更难发现：用户答对一道，**296 道一起「毕业」**。
 *
 * ── 正解：题干 + 选项 ──
 *   实测各方案碰撞率：stem120+options **2.20%** / stem200+options **1.73%** /
 *   +answer 1.73%。选 `stem200 + options`：
 *     · 比 v1 好 7.4 倍（1.73% vs 12.75%），比我的 v2 好 12.7 倍；
 *     · **不含 answer**：answer 会被人工校验（`/api/pool/review` official→verified）
 *       与跨源合并修正，把它放进身份会让「答案被校验」变成「换了道题」；
 *     · **不含 module**：module 仍可被回填/重分类，不能进身份。
 *   模板题干靠 options（每个题组的四个选项各不相同）自然区分——实测 296 题组
 *   的「选项唯一数 = 296」，拆得干干净净。
 */
export function questionSig(q: any) {
  return createHash('sha1')
    .update('v4|' + (q.stem || '').slice(0, 200) + '|' + kgOptionsKey(q.options))
    .digest('hex').slice(0, 12)
}

/**
 * 选项归一为**稳定**字符串。
 *
 * ── cycle-75 BL-MOD-02b：这里的形态归一缺失曾导致真实 bug ──
 *   同一道题的 `options` 在不同链路上形态**不止两种，是三种**：
 *     · 池抽题（`poolRowToQuestion`）→ **对象** `{A:'甲',B:'乙'}`
 *     · 错题快照 / 库行（`wrong_book.options` 存 JSON）→ **数组**
 *       `[{key:'A',label:'…',html:'…',is_answer:false}, …]`（富选项结构）
 *     · 真题卷解析（`parsePaperText`）→ **对象**
 *   若按原形态直接进哈希，同一道题会算出不同 sig →
 *   回炉答对时 `findWrongItem` 认不出既有条目 → `wrongEvent` 为 null →
 *   **升箱/掌握整条链路静默失效**（smoke `§11 回炉答对升箱` 实测抓获：
 *   错题条目 sig=abcefc61cded、回炉题同 sig，但 resolveRetry 后 wrongEvent=null）。
 *
 *   正解 = 先把**任意形态**收敛成 `{键: 文本}` 规范对象，再统一定序序列化：
 *     · 对象 → 直接用
 *     · JSON 字符串 → 解析后按上条处理
 *     · 数组（富选项）→ 取每项的 `key`（或下标）与 `label`/`html`/`text`/`value` 文本
 *   这样「同一道题的三种表示」收敛到同一输入，身份才稳定。
 */
export function kgOptionsKey(options: any): string {
  if (options == null) return ''
  let obj: any = options
  if (typeof options === 'string') {
    const s = options.trim()
    if (!s) return ''
    // 只有形如 {…} / […] 的 JSON 才尝试解析；解析失败按原文字符串处理（不抛错）
    if (s.startsWith('{') || s.startsWith('[')) {
      try { obj = JSON.parse(s) } catch { return s }
    } else return s
  }
  // 数组形态（naoku 富数组 key/html、xingce-app label/text、qiuzhao k/t/svg）→ {A:'文本'}
  if (Array.isArray(obj)) {
    const pairs: Array<[string, string]> = []
    obj.forEach((it: any, i: number) => {
      if (it == null) return
      if (typeof it !== 'object') { pairs.push([String.fromCharCode(65 + i), String(it)]); return }
      const structuredKey = it.key ?? it.k ?? it.letter
      const labelLooksKey = typeof it.label === 'string' && /^[A-Za-z]$/.test(it.label.trim())
      const k = String(structuredKey ?? (labelLooksKey ? it.label.trim() : String.fromCharCode(65 + i)))
      const candidates = [it.html, it.text, it.t, it.value, it.content, it.svg]
      if (!labelLooksKey || structuredKey != null) candidates.push(it.label)
      const v = candidates.find(x => x != null && String(x) !== '') ?? ''
      pairs.push([k, String(v == null ? '' : v)])
    })
    // 键序归一（富选项数组本身有序，但仍统一走排序，与对象形态对齐）
    pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    return pairs.map(([k, v]) => k + ':' + v).join('\u0001')
  }
  if (typeof obj === 'object') {
    // 键序归一（避免 {A,B} / {B,A} 算出不同签名）；值也归一为字符串
    const keys = Object.keys(obj).sort()
    return keys.map(k => k + ':' + String(obj[k] == null ? '' : obj[k])).join('\u0001')
  }
  return String(obj)
}

/**
 * 旧签名（cycle-75 前的 v1：`module|stem120`）——**只读兼容**，禁止用于写入。
 */
function legacyQuestionSig(q: any) {
  return createHash('sha1').update((q.module || '') + '|' + (q.stem || '').slice(0, 120)).digest('hex').slice(0, 12)
}

/**
 * 中间代签名（cycle-75 第一版的 v2：`v2|stem120`）——**只读兼容**。
 *
 * 为什么必须保留：v1 打补丁的那次提交（cce0f82）短暂上线过，
 * 期间新入本的条目用的是 v2。若不兼容，这批用户的错题会失联一次。
 * 三代入本匹配顺序：v4（当前）→ v2（中间代）→ v1（原始代）。
 */
function legacyQuestionSigV2(q: any) {
  return createHash('sha1').update('v2|' + (q.stem || '').slice(0, 120)).digest('hex').slice(0, 12)
}

/**
 * 在错题本里定位某题：v4 → v2 → v1 三代兜底；命中旧代时就地升级 sig。
 *
 * 读时惰性归一（与 BL-API-19 `kgSrsDueAtOf` 同一纪律）：信息本就可再生，
 * 不写迁移脚本、不批量改用户文件、幂等收敛。
 */
function findWrongItem(list: any[], q: any): any {
  const next = questionSig(q)
  let item = list.find((w: any) => w.sig === next)
  if (item) return item
  for (const legacy of [legacyQuestionSigV2(q), legacyQuestionSig(q)]) {
    item = list.find((w: any) => w.sig === legacy)
    if (item) { item.sig = next; return item }   // 就地升级（幂等）
  }
  return undefined
}
/** 每次请求的 progress 对象独立；累积 trim 淘汰的 sig，由写路径在同一 saveProgress 之后显式清库。 */
const droppedWrongByProgress = new WeakMap<any, string[]>()
function droppedSigsOf(progress: any): string[] {
  return progress && typeof progress === 'object' ? (droppedWrongByProgress.get(progress) || []) : []
}
/** 容量裁剪后的权威保留集合：清理库侧时使用，覆盖旧库中未被本轮快照见过的残留行。 */
const keptWrongByProgress = new WeakMap<any, string[]>()
function keptSigsOf(progress: any): string[] {
  return progress && typeof progress === 'object' ? (keptWrongByProgress.get(progress) || []) : []
}
function upsertWrong(progress: any, q: any) {
  progress.wrongBook = progress.wrongBook || []
  const beforeTrim = progress.wrongBook.slice()
  const sig = questionSig(q)
  let item = findWrongItem(progress.wrongBook, q)
  if (!item) {
    // cycle-21 出处标注：错题入库时快照题库出处（回炉时随题透出，UI 显示来源）
    // cycle-43（材料保真）：快照补 groupMaterial/groupMaterialNo——资料分析题没有材料
    // 不可复现作答语境（回炉重做时「根据材料作答」无从谈起）；字段可选，旧快照缺失降级不报错
    item = { sig, module: q.module || '未知', type: q.type || '', stem: q.stem, options: kgNormalizeOptions(q.options), correctAnswer: q.correctAnswer, analysis: q.analysis, wrongCount: 0, box: 1, consecutive: 0, mastered: false, lastAt: Date.now(),
      source: q.source || null, exam: q.exam || null, year: q.year || null, paperFile: q.paperFile || null,
      /**
       * cycle-64 架构收敛：快照记 **canonicalId + 出处链 + 卷内序号**，
       * 让回炉时能**回池补全**成与抽题完全相同的出站形状（而不是靠快照手抄一份）。
       * 旧快照无这些字段 → 回炉时降级用快照自有字段（不报错、不臆造）。
       */
      canonicalId: q.canonicalId || q.id || null,
      sources: Array.isArray(q.sources) ? q.sources : null,
      sourceCount: Number(q.sourceCount || 0) || null,
      seq: Number(q.no || q.number || 0) || null,
      kadian: q.kadian || null,
      materialRef: q.materialRef || '',
      groupMaterial: q.groupMaterial || '', groupMaterialNo: q.groupMaterialNo || 0,
      lastUserAnswer: q.userAnswer != null && String(q.userAnswer).trim() ? String(q.userAnswer).trim().toUpperCase() : null }
    progress.wrongBook.push(item)
  }
  item.wrongCount++
  // 在线答错命中「补录进入」的旧错题：转为在线所有，撤销原补录批次只撤历史流水，
  // 不得删除当前在线错题/箱位/漏题计数；数据库镜像以 onlineOwned 清 origin_batch。
  if (item.fromImport && !q.fromImport) {
    item.historicalOnline = true
    item.fromImport = null
    item.historical = false
  }
  if (q.fromImport && !item.fromImport) item.fromImport = q.fromImport
  item.lastResult = 'wrong'
  // 每次答错都刷新「最近一次作答」，让错题复盘能显示「你选的/你的答案」（旧快照无该字段时按可选处理）。
  if (q.userAnswer != null && String(q.userAnswer).trim()) item.lastUserAnswer = String(q.userAnswer).trim().toUpperCase()
  /**
   * 答错降箱：复习间隔缩短。
   *
   * ── MA-03 缺陷（2026-12-25）──
   *   旧写法 `Math.max(1, item.box - 1)` 是**手写的箱位运算**，绕过了内核 `kgSrsBox`。
   *   而 `item.box` 在存量数据/新入本条目上可能是 `undefined`/`null`/字符串：
   *     `undefined - 1 → NaN`；`Math.max(1, NaN) → NaN`（Math.max 遇 NaN 返回 NaN！）
   *   → 箱位写成 NaN → `kgSrsDueAt(NaN 箱位)` 走内核归一得 1 天（间隔侧侥幸正确），
   *     但**落盘的 box 是 NaN → JSON 序列化成 null** → 下次读回仍是 null →
   *     升箱 `Math.min(5, null + 1)` 得 1 → **永远到不了 box≥3，也永远 mastered 不了**。
   *   这与 `kgSrsDueAtOf` 的「读侧自愈」纪律正好相反：间隔侧已收敛到内核、
   *   箱位侧没收敛，形成典型的**半收敛**——一半正确比全错更难发现。
   *
   *   修法：降/升箱一律走内核 `kgSrsBox`（唯一事实源，非法输入落到 [1,5] 边界）。
   */
  item.box = kgSrsBox(kgSrsBox(item.box) - 1)
  item.consecutive = 0
  item.mastered = false
  item.lastAt = Date.now()
  /**
   * cycle-72 BL-API-10：**间隔档落地**。
   * 降箱后按新箱位算「下次该见这题的时刻」并写进快照——
   * 此前该字段从未被赋值，库侧 `srs_due_at` 恒等于 lastAt（零偏移），
   * 五箱只在 UI 上跳数字、调度上完全无效。间隔函数在内核（单一事实源）。
   */
  item.srsDueAt = kgSrsDueAt(item.lastAt, item.box)
  /**
   * 容量环形（BL-DATA-05）：统一走内核 `kgTrimWrongBook`。
   * 收敛前是 `findIndex(w => w.mastered)`——淘汰的是**任意**一个已掌握条目，
   * 不是「已掌握里最旧的」；而且补录路径压根没调它（可被灌到任意大）。
   */
  progress.wrongBook = kgTrimWrongBook(progress.wrongBook, 300)
  keptWrongByProgress.set(progress, [...new Set<string>((progress.wrongBook || []).map((w: any) => String(w && w.sig || '')).filter(Boolean))])
  const dropped = kgDroppedWrongSigs(beforeTrim, progress.wrongBook)
  if (dropped.length) {
    const prev = droppedSigsOf(progress)
    droppedWrongByProgress.set(progress, [...new Set([...prev, ...dropped])])
  }
  return sig
}
function resolveRetry(progress: any, q: any) {
  const item = findWrongItem(progress.wrongBook || [], q)
  if (!item) return null
  item.lastResult = 'right'
  item.consecutive++
  // 答对升箱：间隔拉长。同 MA-03：走内核归一，避免 NaN/null 传播（见上条注释）
  item.box = kgSrsBox(kgSrsBox(item.box) + 1)
  if (item.box >= 3 && item.consecutive >= 2) item.mastered = true  // 掌握判定
  item.lastAt = Date.now()
  // cycle-72 BL-API-10：升箱后间隔按新箱位重算（1→2→3 天 → 7 → 15 天）
  item.srsDueAt = kgSrsDueAt(item.lastAt, item.box)
  return item
}

/** 路由：/api/memory(专项刷题记忆,cycle-15) /api/questions(sort=srs) /api/wrong /api/wrong/remove /api/stats；未命中返回 undefined */
export function makeSrsApi({ repoRoot, store, pool, dataCtx, readWrong: readWrongOverride }: any) {
  const { loadProgress, saveProgress } = store
  /** worker 自带只读连接；主线程装配不传则仍读 poolDb()，口径由 readWrongBookWithDb 同源保证。 */
  const readWrongFor = (wsKey: any, fallback: any) => typeof readWrongOverride === 'function'
    ? readWrongOverride(String(wsKey), fallback) : readWrongBook(String(wsKey), fallback)
  /** v9：数据门上下文（抽题前确保该域已入库） */
  const ctx = (): { repoRoot: string, dataDir: string } => dataCtx || { repoRoot, dataDir: '' }
  /** v9：租户键（错题/补录的库侧主键第一维；与 progress 文件命名同源） */
  const wsKeyOf = (raw: any): string => {
    try { return String(store.wsKey(raw)) } catch { return String(raw || 'default') }
  }

  /* ── cycle-15 专项刷题记忆（progress.memory 域）──
     数据模型：progress.memory[kind] = { …业务字段, at: 时间戳 }
       kind ∈ practice(行测刷题) / tuxing(图形推理) / deep(深度题库) …；
     硬约束：kind 必须匹配 ^[a-z][a-z0-9-]{0,31}$（防键污染/原型链）；
       data 必须是普通对象且 JSON 序列化 ≤ 8KB（题目对象量级，防 progress 文件膨胀）；
       最多 12 个 kind，超出按 at 最旧淘汰（LRU 环形，防历史残留堆积）。
     隔离：走 loadProgress/saveProgress，天然按 ?ws= 命名空间分文件（PROJ_A/B 互不污染）。 */
  function memoryApi(post: any, method: string, wsRaw: any) {
    if (method === 'GET') {
      const p = loadProgress(wsRaw)
      return { memory: p.memory && typeof p.memory === 'object' ? p.memory : {} }
    }
    // POST：kind 校验 + data 形状/体积校验，任何违规都返回 {error} 且 HTTP 200（与图查询端点同口径）
    const kind = String((post && post.kind) || '')
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(kind)) return { error: 'kind 需匹配 ^[a-z][a-z0-9-]{0,31}$', ...errFields('BAD_REQUEST', 'kind 是小写字母开头的短横线标识（如 practice / tuxing）') }
    const data = (post && post.data && typeof post.data === 'object' && !Array.isArray(post.data)) ? post.data : null
    if (!data) return { error: '缺少 data 对象' }
    let size = 0
    try { size = JSON.stringify(data).length } catch { return { error: 'data 不可序列化' } }
    if (size > 8192) return { error: 'data 超过 8KB 上限（当前 ' + size + 'B）', ...errFields('BAD_REQUEST', '记忆条目不应超过 8KB；题目过长时只存标识') }
    const p = loadProgress(wsRaw)
    p.memory = (p.memory && typeof p.memory === 'object') ? p.memory : {}
    p.memory[kind] = { ...data, at: Date.now() }
    const keys = Object.keys(p.memory)
    if (keys.length > 12) {
      keys.sort((a, b) => ((p.memory[a] && p.memory[a].at) || 0) - ((p.memory[b] && p.memory[b].at) || 0))
      for (const k of keys.slice(0, keys.length - 12)) delete p.memory[k]
    }
    saveProgress(wsRaw, p)
    return { ok: true, kind, memory: p.memory[kind] }
  }

  function srsQuestions(wsRaw: any, moduleName: any, count: any) {
    const p = loadProgress(wsRaw)
    /**
     * cycle-72 BL-API-10：回炉队列**补上「到期优先」主分支**（研究 33 §1.3）。
     *
     * ── 收敛前的真实缺陷 ──
     * 原实现只有一句 `sort(lastAt).slice(count)`——纯 FIFO「谁最久没见面谁先来」。
     * 五箱间隔（1/2/3/7/15 天）在调度上**从未生效**：刚答对升到第 5 箱（应 15 天后复习）
     * 的题，只要它是「最久没被复习的那道」，下一轮立刻又被抽出来——升箱毫无意义。
     *
     * ── 两层语义（与 research/33 §1.3 逐字对应）──
     *   L1 到期优先：`dueAt ≤ now` 的题视为「请帖已到期」，按**逾期时长降序**
     *      （过期越久遗忘风险越高，先复习）。这是主分支。
     *   L2 降级 FIFO：**一道都没到期**时，不能让用户空手而归——退化为「按 lastAt
     *      最久优先」取出提前复习（容忍轻微过度复习；此时复习收益低但不为负）。
     *
     * 为什么不直接「只取到期题」：用户打开刷题页却抽不到错题 = 死路。
     * 降级分支是「守时」与「不让用户扑空」之间的显式折中，不是遗漏。
     *
     * 两分支都强制 `!mastered`（毕业题不再点名——mastered 是毕业典礼）。
     */
    const now = Date.now()
    /**
     * BL-API-19：**读侧归一到期时刻**（存量数据自愈）。
     *
     * 收敛前这里直接读 `w.srsDueAt`——而 cycle-72 之前的快照条目没有这个字段，
     * 于是 `kgSrsIsDue(undefined) === false` 把**全部存量错题**归入 L2 降级集，
     * L1「到期优先」主分支对老用户恒空（生产实测：库 10 道到期 → 回炉 0 道）。
     * `kgSrsDueAtOf` 由 `(lastAt, box)` 用与三个写口**同一公式**补算，
     * 下次 saveProgress 自然写回 → 幂等收敛，无需迁移脚本。
     */
    /**
     * ── BL-ALGO-03：回炉读源与 `/api/wrong` **统一**（库优先 + JSON 降级）──
     *
     * 收敛前回炉只读 JSON 快照，而 `/api/wrong` 读库（库有行即 tier='db'，忽略 JSON）。
     * 生产实测（2026-12-20）：库内 `wrong_book` 覆盖 15 个 ws / 185 行，其中
     * **10 个 ws 没有对应 progress.json**（如 `REAL_EXAMWB_170149` 库 5 行、JSON 无文件）。
     * 于是这些工作区在错题本页**看得到**、回炉却判「无错题」并退化为按模块弱点随机抽题。
     * 同一份数据两个所有者 = 「读路径库权威、调度路径 JSON 权威」的分裂。
     *
     * 现在：与 `/api/wrong` 同源（`readWrongBook`），顺带拿到 `canonicalId/kadian/lapses` 等
     * 库侧增强字段；库空时自动降级 JSON（新用户/老数据不丢）。
     * `tier` 通过响应透出，白盒仍能分辨数据来自库还是 JSON 降级。
     */
    const wrongRead = readWrongFor(wsKeyOf(wsRaw), p.wrongBook)
    const open = (wrongRead.list || [])
      .filter((w: any) => !w.mastered && (!moduleName || moduleName === 'all' || w.module === moduleName))
      .map((w: any) => {
        const due = kgSrsDueAtOf(w, now)
        return due == null ? w : { ...w, srsDueAt: due }
      })
    // L1：到期集（无法推导 dueAt 的条目 → 归入降级集，绝不臆造已到期）
    const dueList = open.filter((w: any) => w.srsDueAt != null && kgSrsIsDue(w.srsDueAt, now))
      .sort((a: any, b: any) => (Number(a.srsDueAt) - Number(b.srsDueAt)) || (a.lastAt - b.lastAt))
    // L2：降级集（未到期 ∪ 无法推导 dueAt 的旧数据）；仅当 L1 为空才启用
    const fallback = open.filter((w: any) => !(w.srsDueAt != null && kgSrsIsDue(w.srsDueAt, now)))
      .sort((a: any, b: any) => a.lastAt - b.lastAt)
    const queue = dueList.length ? dueList : fallback
    const due = queue.slice(0, count)
    if (due.length) {
      return { file: '(错题回炉)', count: due.length, srs: true, mode: 'retry',
        /**
         * 调度口径可观测（白盒/UI 能分辨「这次是真到期还是提前复习」）：
         * · srsDueBased=true  → L1 到期优先命中（间隔模型生效）
         * · srsDueBased=false → L2 降级 FIFO（无题到期，提前复习）
         * 这是「诚实降级要可解释」纪律的推论：用户看到回炉题应知道为什么是它。
         */
        srsDueBased: dueList.length > 0,
        srsDueCount: dueList.length,
        srsPendingCount: fallback.length,
        /** 数据来源（BL-ALGO-03）：'db' 库权威 / 'json' 降级 / 'none' 空。白盒与 UI 可据此分辨 */
        srsTier: wrongRead.tier,
        /**
         * cycle-64 架构收敛（用户指出「两者应该是同一个数据层，只是取题算法不同」）：
         * 错题回炉**不再手写题目对象**——凡快照记了 canonicalId 的，回池取同一条映射
         * （`pool.detailBatch`），从而与抽题路径共享**完全相同的出站形状**
         * （题号/出处链/材料/五维全一致）。只有「选哪些题」（SRS 到期队列）是回炉特有的。
         * 旧快照无 canonicalId → 降级用快照字段（补齐 no/number/sources，仍不臆造）。
         */
        questions: (() => {
          const ids = due.map((w: any) => String(w.canonicalId || '')).filter(Boolean)
          const hydrated: any = new Map()
          try {
            for (const row of (pool && typeof pool.detailBatch === 'function' ? pool.detailBatch(ids) : [])) {
              hydrated.set(String(row.canonicalId || row.id || ''), row)
            }
          } catch { /* 池不可用 → 全部走快照降级 */ }
          return due.map((w: any) => {
            const live = w.canonicalId ? hydrated.get(String(w.canonicalId)) : null
            // 回炉专属字段（判分/升箱状态）必须叠加在出站形状之上
            const srsExtra = { id: 'wrong-' + w.sig, fromWrongBook: true, sig: w.sig, box: w.box, wrongCount: w.wrongCount,
              // 间隔档透明化：UI 可显示「箱 3 · 每 3 天」「下次复习 12-22」
              srsDueAt: w.srsDueAt == null ? null : Number(w.srsDueAt),
              srsIntervalDays: kgSrsIntervalDays(w.box) }
            if (live) return { ...live, ...srsExtra }
            return { ...srsExtra, canonicalId: w.canonicalId || undefined, number: Number(w.seq || 0) || 0,
              no: Number(w.seq || 0) || 0, type: w.type, module: w.module, stem: w.stem, options: kgNormalizeOptions(w.options), correctAnswer: w.correctAnswer, analysis: w.analysis,
          // cycle-21 出处标注：错题回炉继承入库时的题库出处（旧数据无 source 时按 module 推断显示）
              source: w.source || null, exam: w.exam || null, year: w.year || null, paperFile: w.paperFile || null,
              // 出处链：快照记了多源就透出（徽章逐个列外源库）；旧快照 → 空数组，单值 source 兜底
              sources: Array.isArray(w.sources) ? w.sources : [],
              sourceCount: Array.isArray(w.sources) ? w.sources.length : (w.source ? 1 : 0),
              kadian: w.kadian || '',
              // cycle-43 材料保真：回炉透出快照材料（旧快照无此字段 → 空串，QwQuestionCard 有则渲染跳段）
              groupMaterial: w.groupMaterial || '', groupMaterialNo: w.groupMaterialNo || 0,
              materialRef: w.materialRef || '' }
          })
        })() }
    }
    let mod = moduleName
    if (!mod || mod === 'all') {
      const mods = Object.keys(XINGCE_MODULES)
      /**
       * v9：弱点加权抽样走内核（`moduleWeakness` + `weightedPickIndex`）。
       * 收敛前这里是手写的「累减随机转盘」，与池抽题的加权选层各写一份——
       * 同一种数学结构（按权重无放回抽样）两处实现，改权重口径必漏一处。
       * 现在只声明业务先验（错题回炉用 0.5 中性，不偏爱新模块），算法在内核。
       */
      const weights = moduleWeakness(mods, p.byModule || {}, 0.5)
      const [idx] = weightedPickIndex(weights, 1)
      mod = idx >= 0 ? mods[idx] : mods[0]
    }
    // cycle-34 阶段 1（I5/KERNEL-05）：存储层优先供数（统一池就绪时不直读第三方 md）
    const picked: any = getRandomQuestions(repoRoot, mod, count, pool)
    if (picked.questions) { picked.srs = true; picked.mode = 'weighted'; picked.weightedModule = mod }
    return picked
  }

  function statsSnapshot(wsRaw: any, now: Date = new Date()) {
    const p = loadProgress(wsRaw)
    // cycle-21（issue #3）统计隔离：补录条目（source==='import'）是**历史**练习——
    // 不进「今日新刷/打卡/趋势」（否则整批历史算成今天新刷），只体现在错题本与累计量。
    const online = (h: any) => h && h.source !== 'import'
    const onlineHistory = (p.history || []).filter(online)
    const byDay: any = {}
    for (const h of onlineHistory) {
      const d = (byDay[h.date] = byDay[h.date] || { answered: 0, correct: 0 })
      d.answered++
      if (h.isCorrect) d.correct++
    }
    const days = entries(byDay).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-14)
      .map(([date, v]) => ({ date, ...v, rate: v.answered ? Math.round(v.correct / v.answered * 100) : 0 }))
    // 与写入方使用同一个本地日历日键（显式本地 Y-M-D，不依赖 UTC toISOString 偏移）。
    const noonOfLocalKey = (key: string): Date => {
      const [y, m, d] = key.split('-').map(Number)
      return new Date(y, m - 1, d, 12)
    }
    const localDay = (dt: any) => kgDayKey(dt)
    const set = new Set(Object.keys(byDay))
    let streak = 0
    // 今天未学习仍允许从昨天续算（今天尚未结束）；昨天也没有则连击自然为 0。
    let cursor = localDay(now)
    if (!set.has(cursor)) cursor = kgPreviousDayKey(noonOfLocalKey(cursor))
    for (; streak < 60;) {
      if (!set.has(cursor)) break
      streak++
      cursor = kgPreviousDayKey(noonOfLocalKey(cursor))
    }
    const mastery: any = {}
    for (const [m, s] of entries(p.byModule || {})) {
      const rawA = Number(s && s.answered), rawC = Number(s && s.correct)
      const answered = Number.isFinite(rawA) ? Math.max(0, Math.floor(rawA)) : 0
      const correct = Number.isFinite(rawC) ? Math.min(answered, Math.max(0, Math.floor(rawC))) : 0
      const rate = answered ? correct / answered : 0
      const confidence = Math.min(1, answered / 20)  // 20 题满置信（贝叶斯收缩简化）
      mastery[m] = { rate: Math.round(rate * 100), confidence: +confidence.toFixed(2), mastery: Math.round(rate * confidence * 100), answered }
    }
    const wb = p.wrongBook || []
    const importedTotal = (p.history || []).length - onlineHistory.length
    return { days, streak, mastery, wrong: { open: wb.filter((w: any) => !w.mastered).length, mastered: wb.filter((w: any) => w.mastered).length, total: wb.length }, day: p.day, answered: p.answered, correct: p.correct, rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0, importedTotal }
  }

  return function handleSrsApi(path: any, params: any, post: any, method: any, wsRaw: any) {
    if (path === '/api/memory' && (method === 'GET' || method === 'POST')) {
      return memoryApi(post, method, wsRaw)
    }
    if (path === '/api/questions' && method === 'GET' && params.get('sort') === 'srs') {
      // v9：SRS 回炉优先（零外源）；无错题时按弱点加权抽题——抽题仍走统一池。
      // HTTP 装配若注入受管只读任务，则选到期队列/读错题库/抽题投影都在 worker；
      // 直调 makeSrsApi 的旧单测或不支持的垫片保留同样同步语义（不静默改变返回形状）。
      const mod = params.get('module') || 'all'
      const cnt = kgTakingCount(params.get('count') || params.get('limit'), 1).count
      if (pool && typeof pool.srsQuestionsAsync === 'function') {
        return pool.srsQuestionsAsync({ wsKey: wsKeyOf(wsRaw), progress: loadProgress(wsRaw), moduleName: mod, count: cnt })
      }
      return srsQuestions(wsRaw, mod, cnt)
    }
    if (path === '/api/wrong' && method === 'GET') {
      const p = loadProgress(wsRaw)
      /**
       * v9：错题本读路径**库优先**（库是权威，JSON 是兼容镜像）。
       * 收敛前只读 progress.wrongBook → 白盒看到的库行数可能滞后于真实错题本，
       * 「谁是真相」不可判定。现在：库有行 → 用库（带 canonicalId/kadian/lapses 等增强字段）；
       * 库空（从未镜像/新用户）→ 退回 JSON（老数据不丢），并用 tier 标记来源。
       */
      const read = readWrongBook(wsKeyOf(wsRaw), p.wrongBook)
      const mod = params.get('module')
      const filtered = (mod && mod !== 'all' ? read.list.filter((w: any) => w.module === mod) : read.list)
        .slice().sort((a: any, b: any) => (Number(!!a.mastered) - Number(!!b.mastered)) || (a.lastAt - b.lastAt))
      return {
        wrong: filtered,
        summary: wrongSummary(read.list),
        // 来源与诊断可观测（前端/白盒能看出数据来自库还是 JSON 降级）
        tier: read.tier, dbRows: read.dbRows,
        diagnostics: wrongDiagnostics(wsKeyOf(wsRaw)),
      }
    }
    if (path === '/api/wrong/remove' && method === 'POST') {
      const p = loadProgress(wsRaw)
      const before = (p.wrongBook || []).length
      const target = String(post && post.sig || '')
      /**
       * cycle-75 BL-MOD-02：签名算法升级后，客户端可能仍持有**旧 sig**
       * （错题本页面在升级前加载、或读侧归一还没写回）。
       * 旧 sig 直接 filter 掉 → `removed:0`，用户点「移除」毫无反应。
       * 正解 = 同时尝试两种算法：先精确匹配，未命中则按「旧 sig 重算」匹配一次。
       * 判据：对每个条目用 legacyQuestionSig 重算——只有题干+旧 module 一致才会命中，
       * 不会误删同题干的另一道题（同题干同 module 本就被 sig 去重合并了）。
       */
      let removedSigs = new Set<string>()
      if (target) {
        for (const w of (p.wrongBook || [])) {
          if (String(w.sig) === target) { removedSigs.add(String(w.sig)); continue }
          if (legacyQuestionSig(w) === target || legacyQuestionSigV2(w) === target) removedSigs.add(String(w.sig))
        }
      }
      p.wrongBook = (p.wrongBook || []).filter((w: any) => !removedSigs.has(String(w.sig)))
      saveProgress(wsRaw, p)
      // 库侧删除必须与 saveProgress 镜像同队列、排在其后：否则更早入队的旧整本镜像
      // 可在同步 DELETE 之后把行重新写回（删了复活）。目标含三代 sig 兼容实际命中集合。
      let removedDb = false
      try {
        const key = wsKeyOf(wsRaw)
        const sigs = new Set<string>(removedSigs)
        if (target) sigs.add(target)
        const enqueue = typeof store.enqueueWrite === 'function' ? store.enqueueWrite : enqueueUserWrite
        enqueue(() => {
          for (const s of sigs) removeWrongEntry(key, s)
        })
        // 语义：已交给统一写队列顺序执行（成功/失败由队列白盒计数）。
        removedDb = sigs.size > 0
      } catch { removedDb = false }
      return { removed: before - p.wrongBook.length, remaining: p.wrongBook.length, dbSynced: removedDb }
    }
    /**
     * `POST /api/wrong` —— **把一道题主动标记为错题**（cycle-79 · BL-API-17）。
     *
     * ── 为什么要新增这个写口 ──
     *   统一题库详情的「加入错题本」按钮此前走的是 `/api/history/entries`
     *   （**历史补录**通道），于是被标成 `source:'import'` + `historical:true`：
     *     · 不计入「今日新刷/趋势/打卡」（统计隔离按 source 判定）；
     *     · 错题本里显示「纸质补录」标签——可用户明明是**今天在题库里看了题、
     *       主动标记为错题**，不是翻出一本纸质错题册。
     *   这是**语义错配**：把一个「当前动作」记成了「历史补录」。
     *   原有语义本身没错（补录就该这样标），错的是复用了它。
     *
     * ── 语义定义 ──
     *   「手动标记」= 用户此刻判断「这题我不会」→ 与练习中答错**同等对待**：
     *     · 进错题本、箱位=1、按五箱间隔算 dueAt；
     *     · **不**写 history（用户没作答，不该伪造一次答题记录——
     *       那会污染正确率统计，比标错 source 更严重）；
     *     · **不**标 historical/import（它是今天发生的动作）。
     *
     * 复用 `upsertWrong`（与判分链路同一实现），不另造箱位逻辑。
     */
    if (path === '/api/wrong' && method === 'POST') {
      const rawQ = post && post.question
      if (!rawQ || !rawQ.stem) return { error: '缺少题目对象（需含 stem）' }
      // 手动标记与练习使用同一有效答案；旧详情/旧客户端不得把已核对的题重新收成旧答案。
      const q: any = effectiveQuestionForReview(poolDb(), rawQ)
      const p = loadProgress(wsRaw)
      const sig = upsertWrong(p, {
        module: q.module || '未分类',
        type: q.type || '',
        stem: q.stem,
        options: q.options,
        correctAnswer: q.correctAnswer,
        analysis: q.analysis,
        // 出处：区分「手动标记」与练习/模考，回炉时可溯源
        source: '手动标记',
        exam: q.exam || '',
        year: q.year || '',
        paperFile: q.paperFile || '',
        canonicalId: q.canonicalId || q.id || '',
        kadian: q.kadian || (q.dims && q.dims.kadian) || '',
        no: q.no || q.number || 0,
        seq: q.no || q.number || 0,
        materialRef: q.materialRef || '',
        groupMaterial: q.groupMaterial || '',
        groupMaterialNo: q.groupMaterialNo || 0,
      })
      saveProgress(wsRaw, p)
      const item = (p.wrongBook || []).find((w: any) => w.sig === sig)
      // 容量裁剪是用户数据的显式淘汰，不能只从 JSON 移除而留库行（库优先读会立即复活）。
      try {
        const dropped = droppedSigsOf(p)
        if (dropped.length) {
          const key = wsKeyOf(wsRaw)
          const enqueue = typeof store.enqueueWrite === 'function' ? store.enqueueWrite : enqueueUserWrite
          const kept = keptSigsOf(p)
          enqueue(() => {
            for (const s of dropped) removeWrongEntry(key, s)
            // 若确有淘汰，按最终权威集合精确清理；仅清理本 ws，不碰其它 ws 或 JSON 缺席的其它来源。
            if (kept.length) {
              const db = poolDb()
              try {
                if (db) {
                  const rows = db.prepare('SELECT sig FROM wrong_book WHERE ws=?').all(key)
                  for (const row of rows) if (!kept.includes(String(row.sig))) removeWrongEntry(key, String(row.sig))
                }
              } catch { /* 尽力而为；JSON 已是权威 */ }
            }
          })
        }
      } catch { /* 库侧清理尽力而为；JSON 已按权威裁剪 */ }
      return {
        ok: true, sig,
        box: item ? item.box : 1,
        srsDueAt: item ? item.srsDueAt : null,
        total: (p.wrongBook || []).length,
      }
    }
    if (path === '/api/stats') return statsSnapshot(wsRaw)
    return undefined
  }
  // 判分链路的错题收集/回炉钩子（http.js check 路由消费）
  //
  // v9 说明：`/api/questions?sort=srs` 的「无错题 → 弱点加权抽题」分支在池为空时
  // 会返回 {error, ready:false}。路由层不在此处做摄入（ingest 是异步且可能耗时数十秒，
  // 塞进判分/抽题同步域会阻塞事件循环）；**按需摄入由 http.ts 的 /api/questions
  // 与 /api/pool/* 入口统一负责**（它们本就 async）。
  void ctx
}

/** 判分钩子：答错收集 / 错题回炉升箱（http.js 与 srs 域的唯一耦合点） */
export const srsHooks = { upsertWrong, resolveRetry, questionSig, droppedSigsOf, keptSigsOf }
