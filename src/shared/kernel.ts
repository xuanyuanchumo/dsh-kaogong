/**
 * shared/kernel.ts — L4 内核层纯函数（cycle-49 统一内核第一步）
 *
 * ── 定位（四层依赖最上层，见 docs/agents/STORAGE-LAYER.md §1）──
 *   内核层只放**确定性纯算法**：同一输入必然同一输出，不碰 fs / db / 网络 / 时间。
 *   server 与 client 双方共用，是「同一业务语义只有一个事实源」的物理载体。
 *
 * ── 为什么必须有这个模块 ──
 *   收敛前实测漂移（cycle-49 三域调研）：
 *     · percentile 在 telemetry.ts:67 与 methodologyApi.ts:84 逐字重复（注释自称同口径却各写一份）；
 *     · PageRank 服务端 manifest.ts:424 iter=40、客户端 graph-analytics.ts:80 iter=24
 *       → 同一张图两侧中心性不同（白盒 pagerank 着色与图算法快照对不上）。
 *   本模块收口这些算法，调用方一律 import，禁止再写第二份。
 *
 * ── 铁律 ──
 *   ① 零 IO（禁一切文件读写 / 时钟 / 随机源）——tests/smoke/kernel.test.mjs I1/I2 机器化守卫；
 *      注：守卫按源码字面匹配，故注释中亦不写文件读写函数名，避免假阳性；
 *   ② 确定性：遍历顺序固定（索引序 + 字典序），不依赖对象插入序的语义差异；
 *   ③ 客户端消费走 bundler 递归发现（cycle-24）：本文件可被 client/graph/*.ts import type 之外的
 *      值导入——bundler 会把模块 id 解析为 posix 相对路径（shared/kernel），顶层名须全局唯一；
 *   ④ 本文件只导出带 kgKernel 前缀或通用纯名（percentile/pageRank 等），不引入任何 DOM/Node 类型。
 */

/** 数值归一：任何非法输入收敛为 0（避免 NaN 污染 JSON 响应） */
export function kgNum(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** 覆盖率归一：强制落到 [0,1] */
export function kgClamp01(v: any): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.min(1, Math.max(0, n))
}

/** 定点小数（2 位）——遥测/评分展示口径统一 */
export function kgRound2(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/** 定点小数（4 位）——BM25 score 口径统一 */
export function kgRound4(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0
}

/**
 * LIKE 模式转义（`%` / `_` / 转义符自身）——**LIKE 查询的唯一事实源**。
 *
 * ── 为什么必须有它（真实缺陷，2026-12-25 实测取证）──
 *   全仓有 6 处「参数化 LIKE」写成 `'%' + q + '%'`。参数化挡住了 SQL 注入，
 *   但**没有挡住 LIKE 自己的通配符语义**：
 *
 *     const like = q => db.prepare('… WHERE s LIKE ?').get('%' + q + '%').c
 *     like('行测')  → 1   （正常）
 *     like('%')     → 2   （用户输入一个百分号 = 匹配**全表**）
 *     like('_')     → 2   （下划线 = 匹配任意单字符）
 *
 *   后果不是安全漏洞而是**语义失真**：用户搜 `%` 得到全库当成「相关结果」，
 *   搜 `2023_国考` 得到比预期宽得多的命中，而界面无从解释为什么。
 *   本仓纪律「诚实降级优于静默错误」在此同样适用——要么正确转义，
 *   要么明确告诉用户「不支持该字符」，不能装作命中。
 *
 * ── 为什么把 `%`/`_` 之外还转义 `\` ──
 *   SQLite 的 `LIKE` 支持 `ESCAPE` 子句指定转义符。若只转义 `%`/`_` 而放过 `\`，
 *   用户输入 `\%` 就会变成「转义符 + 已转义的百分号」→ 双转义歧义。
 *   故三字符同转，并在所有调用点的 SQL 里统一带 `ESCAPE '\'`。
 *
 * ⚠️ **调用契约**：本函数只产出模式串，调用方 SQL **必须**写 `LIKE ? ESCAPE '\'`。
 *   漏写 ESCAPE 等于没转义（反斜杠会被当普通字符）——这一点由
 *   `tests/unit/like-escape.test.mjs` 的源码守卫兜底（禁止裸 `'%' + x + '%'`）。
 */
export function kgLikeEscape(s: any): string {
  return String(s ?? '')
    .replace(/\\/g, '\\\\')   // 转义符自身必须先处理，否则会二次转义
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
}

/** 含通配符包裹的完整 LIKE 模式（`%escaped%`）——避免调用方各写一遍拼接 */
export function kgLikeContains(s: any): string {
  return '%' + kgLikeEscape(s) + '%'
}

/**
 * 有序样本百分位（p∈[0,100]，**最近秩法** nearest-rank）。
 *
 * 唯一事实源：原 telemetry.ts:67 与 methodologyApi.ts:84 两份逐字重复实现收敛于此。
 * 输入须已排序；空样本返回 0（不臆造、不抛错）。
 *
 * ── cycle-75 BL-KERNEL-01：修正两个 off-by-one / 非 total 缺陷 ──
 *   旧实现 `sorted[min(n-1, floor(p/100 * n))]`：
 *     ① **秩定义错了一档**。最近秩法应为 `ceil(p/100 * n) - 1`（第 ⌈p·n/100⌉ 个样本）。
 *        旧式在 p=95、n=100 时取到 `sorted[95]` = 第 96 个（真值第 95 个）；
 *        p=95、n=20 时取 `sorted[19]` = 最大值（真值 `sorted[18]`）。
 *        p95 是性能告警阈值（PERF-04 <300ms）的判据，系统性偏高会让告警**更难触发**。
 *     ② **不是 total 函数**。`p<0` 时 `floor` 为负、`Math.min` 不兜下界 →
 *        返回 `sorted[-1]` = `undefined` → JSON 序列化时字段整个消失或变 null
 *        （实测 `{"p95":null}`）；`p=NaN` 同理（`Math.min(x, NaN)` = NaN）。
 *        `undefined` 混进响应 = 前端 `toFixed` 直接抛错。
 *
 *   修法：先把 p 夹到 [0,100] 并处理 NaN，再按最近秩取下标，并夹下标兜底。
 *   边界锁定：p95(1..100)=95、p95(1..20)=19、p50(1..10)=5、p100=最大值、p0=最小值。
 */
export function percentile(sorted: number[], p: number, opts: { assumeSorted?: boolean } = {}): number {
  if (!Array.isArray(sorted) || !sorted.length) return 0
  /**
   * ── MA-09 加固：「输入须已排序」从**文字契约**升级为**机器契约**（2026-12-25）──
   *
   * 缺陷形态：函数签名 `percentile(sorted, p)` 与实现都默认调用方已排序，
   *   但**没有任何检查**。若有人传未排序数组：p95 会取到「第 ⌈0.95n⌉ 个位置上的任意值」
   *   ——不是错误，而是一个**看起来像 p95 的错数**（可能大于 max、小于 p50）。
   *   本仓「诚实降级优于静默错误」纪律在此适用：与其假装算对，不如把约定机器化。
   *
   * 修法（两层，仍保持零依赖 + O(n) 检查）：
   *   ① 逐对检测单调非降（`sorted[i-1] > sorted[i]` 即乱序）；乱序时**就地取副本排序**，
   *      而不是抛错 —— 调用方（遥测/方法论）都是热路径，抛错会打崩端点；
   *      排序后结果在数学上才是正确的「第 k 小」，且**值域仍落在原样本内**。
   *   ② 明确给 `assumeSorted: true` 可跳过检测（调用方自己刚做过 sort 时省一次 O(n)）。
   *   这让「忘了排序」不再产出错数，也让「我很确定已排序」可以显式声明。
   */
  const arr = sorted
  const isNonDecreasing = (a: number[]): boolean => {
    for (let i = 1; i < a.length; i++) if (a[i - 1] > a[i]) return false
    return true
  }
  const assumeSorted = !!(opts && opts.assumeSorted)
  const values: number[] = assumeSorted ? arr : (isNonDecreasing(arr) ? arr : arr.slice().sort((a, b) => Number(a) - Number(b)))
  const n = values.length
  const raw = Number(p)
  // NaN / 非数值 → 按 0 处理（返回最小值，语义「不高于任何样本」），绝不返回 undefined
  const pp = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0
  // 最近秩：第 ⌈p·n/100⌉ 个（1-based）→ 下标 -1；p=0 时特判为第 1 个
  const rank = pp <= 0 ? 1 : Math.ceil((pp / 100) * n)
  const idx = Math.min(n - 1, Math.max(0, rank - 1))
  const v = values[idx]
  return Number.isFinite(v) ? v : 0
}

/**
 * PageRank 幂迭代（d 阻尼系数，iter 迭代次数）。
 * 唯一事实源：服务端 manifest.ts:424（iter=40）与客户端 graph-analytics.ts:80（iter=24）
 * 参数漂移收敛于此——调用方若需不同迭代数须显式传参并在调用处注明理由，
 * 默认口径为 iter=40（服务端权威基线）。
 *
 * 确定性：初始化 1/n，遍历按 nodes 数组顺序；dangling 质量均分；过程无随机。
 */
export function pageRank(nodes: any, edges: any, opts: { d?: number; iter?: number } = {}): Record<string, number> {
  const d = opts.d == null ? 0.85 : opts.d
  const iter = opts.iter == null ? 40 : opts.iter
  const list: any[] = Array.isArray(nodes) ? nodes : []
  const es: any[] = Array.isArray(edges) ? edges : []
  const n = list.length
  const out: Record<string, number> = {}
  if (!n) return out
  const adj: Record<string, any[]> = {}
  for (const x of list) { out[x.id] = 1 / n; adj[x.id] = [] }
  for (const e of es) {
    if (adj[e.source] && out[e.target] !== undefined) adj[e.source].push(e.target)
  }
  for (let it = 0; it < iter; it++) {
    let dangling = 0
    for (const x of list) if (adj[x.id].length === 0) dangling += out[x.id]
    const next: Record<string, number> = {}
    for (const x of list) next[x.id] = (1 - d) / n + d * (dangling / n)
    for (const x of list) {
      const share = out[x.id] / (adj[x.id].length || 1)
      for (const t of adj[x.id]) if (next[t] !== undefined) next[t] += d * share
    }
    for (const x of list) out[x.id] = next[x.id]
  }
  return out
}

/** 页面名次默认迭代数（单一事实源——服务端/客户端/守卫三方共用） */
export const KG_PAGERANK_ITER = 40

/**
 * 弱点权重公式 1/(rate+0.15)（SRS 抽题 / 智能排程 / 池抽题三处同源模型的纯公式）。
 *
 * 收敛纪律（cycle-50）：公式本身是唯一事实源，但「无数据先验」是**业务语义差异**，
 * 由各调用方自行决定并显式传 rate——本函数不做默认先验，避免把差异藏进内核：
 *   · srs.ts:107       无数据 rate=0.5 → 中性权重 1.538（抽题不偏爱新模块）；
 *   · planSchedule.ts  无数据 rate=0   → 最高权重 6.67（排程优先接触新模块）；
 *   · poolApi.ts       无数据 rate=0   → 同排程（moduleRate 返回 0）。
 * rate 统一 clamp 到 [0,1]；非法输入收敛为 0（与调用方必传数值的契约一致）。
 */
export function weaknessWeight(rate: any): number {
  const n = Number(rate)
  const r = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
  return 1 / (r + 0.15)
}

/**
 * 环形缓冲裁剪（cycle-60：telemetry LAT_RING 与 methodologyApi RECENT_RING 同语义统一）。
 * 语义：就地保留数组末 max 项，返回同一数组引用（调用方无感，零拷贝）。
 * 确定性：纯数组操作，无时钟/随机；max<=0 清空。
 * 用法：`ringPush(arr, item, max)` 等价于 `arr.push(item); ringTrim(arr, max)`。
 */
export function ringTrim<T>(arr: T[], max: number): T[] {
  const m = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0
  if (arr.length > m) arr.splice(0, arr.length - m)
  return arr
}

/** 环形写入糖：push + trim，返回被裁剪后的数组（同一引用） */
export function ringPush<T>(arr: T[], item: T, max: number): T[] {
  arr.push(item)
  return ringTrim(arr, max)
}

/* ══ cycle-61 v9：统一取题层内核（配额 / 加权 / 抽样）══
 *
 * 收敛前「抽题」逻辑散在两处且各自实现：
 *   · poolApi.sampleQuestions  —— L0 材料组 / L1 带图 / L2 五维 / L3 兜底 四层配额
 *   · srs.ts srsQuestions      —— 错题优先 + 模块弱点加权随机
 * 两者的**配额让渡规则**与**加权抽样**是同一种数学结构的不同投影，
 * 却各写一份（改一处必忘另一处）。v9 把纯算法提到内核，两处只做「取数 + 调内核」。
 *
 * 关键纪律（来自两个真实事故，勿删）：
 *   ① 配额必须**守恒**：Σ 每层名额 ≤ n，否则 count=1 返回 2 题（「抽题成功」假红）；
 *   ② 配额必须**确定性**：层内可随机，层间名额由公式算出——概率性补捞会让
 *      「带图必有」这类断言间歇性假红（IMG-04 曾 2/8 轮失败）；
 *   ③ 让渡规则：高优先层占满就没名额给低优先层（L0 曾占满全配额 → 五维层零名额）。
 */

/** 配额层（按优先级排列；name 仅供白盒归因） */
export interface QuotaLayer {
  /** 层标识（材料组/带图/五维/兜底） */
  name: string
  /** 该层最多能拿多少名额（绝对上限，可被剩余名额再压一次） */
  cap: number
}

/**
 * 计算多层配额的**确定性命中名额**（守恒 + 让渡）。
 *
 * @param total  本次要抽的总题数 n
 * @param layers 按优先级排列的层（前面的层先吃名额）
 * @returns 每层应取的条数（Σ ≤ total，且每项 ≥ 0）
 *
 * 语义：`cap` 是「这层最多吃多少」，剩余名额是硬约束——两者取小。
 * 只在最后一层（兜底）允许「不足」：上游查询可能真的没那么多题。
 */
export function quotaPlan(total: number, layers: QuotaLayer[]): number[] {
  const n = Math.max(0, Math.floor(kgNum(total)))
  let left = n
  return (Array.isArray(layers) ? layers : []).map(l => {
    const cap = Math.max(0, Math.floor(kgNum(l.cap)))
    const take = Math.min(cap, left)
    left -= take
    return take
  })
}

/**
 * 加权随机抽样（无放回，确定性可注入 rand）。
 *
 * @param weights 每项权重（非负；全 0 时退化为均匀）
 * @param n       抽几个
 * @param rand    随机源（默认 Math.random；测试注入固定序列以获得确定性）
 * @returns 选中项的下标数组（按抽取顺序）
 *
 * 语义：权重正比于「越弱越密」（weaknessWeight 的输出直接喂进来）。
 * 抽完一项后该位置权重置 0（无放回），避免重复。
 */
export function weightedPickIndex(weights: number[], n: number, rand: () => number = Math.random): number[] {
  const w = (Array.isArray(weights) ? weights : []).map(x => Math.max(0, kgNum(x)))
  const want = Math.max(0, Math.min(Math.floor(kgNum(n)), w.length))
  const picked: number[] = []
  const used = new Array(w.length).fill(false)
  for (let k = 0; k < want; k++) {
    const total = w.reduce((s, x, i) => (used[i] ? s : s + x), 0)
    if (total <= 0) {
      // 全 0/抽空 → 退化为「取第一个未用的」（保证一定能抽满，不返回短数组）
      const idx = used.findIndex(u => !u)
      if (idx < 0) break
      picked.push(idx); used[idx] = true
      continue
    }
    let r = rand() * total
    let chosen = -1
    for (let i = 0; i < w.length; i++) {
      if (used[i]) continue
      r -= w[i]
      if (r <= 0) { chosen = i; break }
    }
    if (chosen < 0) chosen = w.findIndex((_, i) => !used[i])   // 浮点兜底
    if (chosen < 0) break
    picked.push(chosen); used[chosen] = true
  }
  return picked
}

/**
 * 模块弱点权重向量（SRS 抽题 / 池抽题 / 智能排程共用）。
 *
 * @param modules 模块名数组（顺序即返回顺序）
 * @param byModule 进度里的模块统计 `{ [module]: {answered, correct} }`
 * @param emptyRate 「无作答数据」时的中性/激进先验（**业务语义差异由调用方声明**：
 *                  SRS 用 0.5 中性、排程与池抽题用 0 优先新模块）
 *
 * 为什么把 emptyRate 做成参数而不是常量：cycle-50 的教训——公式是单一事实源，
 * 但「无数据意味着什么」是业务判断，必须留在调用侧显式可见，不能藏进内核默认值。
 */
export function moduleWeakness(modules: string[], byModule: Record<string, any>, emptyRate = 0.5): number[] {
  return (Array.isArray(modules) ? modules : []).map(m => {
    const s = byModule && byModule[m]
    const rate = s && kgNum(s.answered) > 0 ? kgNum(s.correct) / kgNum(s.answered) : emptyRate
    return weaknessWeight(rate)
  })
}

/* ══ cycle-72 BL-API-10：SRS 五箱间隔调度内核（研究 03/33）══
 *
 * ── 为什么必须进内核 ──
 *   五箱模型的「间隔档」自 v1.3 起就写在研究 03 与文档里（1/2/3/7/15 天），
 *   但**从未有任何代码消费它**：`srs.ts` 回炉只按 lastAt FIFO，
 *   `http.ts:649` 把 `srsDueAt` 写成 `lastAt`（零偏移），
 *   库侧 `ix_wb_srs(ws,mastered,srs_due_at)` 索引从建好那天起就空转。
 *   结果是「五箱」只有箱位数字在 UI 上跳动，**调度语义完全缺失**——
 *   用户答对升箱后并不会「下次晚一点再见到这题」，间隔模型名存实亡。
 *
 * ── 数学定义（研究 33 §1.1）──
 *   DAY_MS    = 86_400_000                    固定 24h（**不是本地日历天**）
 *   INTERVALS = [1, 2, 3, 7, 15]              箱位 1..5 对应的间隔天数
 *   dueAt(lastAt, box) = lastAt + INTERVALS[clamp(box,1,5)-1] × DAY_MS
 *
 * ── 三条性质（守卫固化）──
 *   ① 单调：box↑ ⇒ 间隔↑（1 < 2 < 3 < 7 < 15）；
 *   ② 全函数：任意 lastAt（含 NaN/负数）+ 任意 box（含 0/9/小数）均有定义，
 *      非法输入收敛为「从 now 起算第 1 档」而不是抛错或返回 NaN
 *      （NaN 进 JSON 会变 null，进 SQL 比较恒 false → 该题永不到期，静默丢失）；
 *   ③ 确定性：无 Math.random / 无 Date.now（`now` 由调用方显式传入）。
 *
 * ── 时区纪律（研究 33 §4.4）──
 *   本函数用固定 24h 毫秒差，与 `/api/stats` 的 `localDay`（本地日历天分桶）
 *   **严格隔离**：打卡/连击按本地天，复习到期按绝对时长。两者混用会在
 *   跨时区/夏令时场景产生「昨天该复习今天还没到期」的漂移。
 */

/** 一天的毫秒数（固定 24h；命名独一份，禁止调用侧再写 86400000） */
export const KG_DAY_MS = 86_400_000

/* ══ BL-DATA-06：题目有效性判据（抽题质量门）══
 *
 * ── 实测背景（2026-12-22 真实库 86,668 题）──
 *   有 250 道题是**上游占位行**：题干就是「粉笔暂未收录本题（来源缺题，题位保留）」，
 *   `options={}`、`answer=''`。它们在统一池里被正常存储，而抽题 SQL
 *   **完全没有过滤题干有效性** → 用户抽到这种题，看到一行「暂未收录」，
 *   无法作答、无法判分、也没有任何解释。
 *
 *   同时另有约 900 道申论**主观题**同样无选项（`options={}`）——
 *   那是**正常的**（主观题本无选项，走文本评分）。所以不能简单地
 *   「无选项即剔除」，否则会把申论全砍掉。
 *
 * ── 判据（两条都要满足才算占位）──
 *   ① 题干命中占位标记词（暂未收录 / 缺题 / 题位保留）
 *   ② 且无选项、无答案（真占位行的三个特征同时成立）
 *
 * 只满足 ① 的仍可能是有内容的题（比如解析里提到「本题暂未收录解析」），
 * 所以用「与」而非「或」——宁可少剔除，不可误杀。
 *
 * ── 落地位置 ──
 *   抽题侧 SQL 用 `KG_PLACEHOLDER_SQL`（NOT LIKE 组合），
 *   JS 侧用 `kgIsPlaceholderQuestion()`。两侧共用同一组标记词，防漂移。
 *
 * ── 性能陷阱（实测，必须物化而非每次现算）──
 *   把 `KG_PLACEHOLDER_SQL` 直接拼进 `ORDER BY RANDOM()` 抽题会付出 **439ms**
 *   （EXPLAIN 实测 `SCAN question` + `USE TEMP B-TREE`）——LIKE '%x%' 非左锚定
 *   无法走索引，等于每次抽题都全表扫 86,668 行。基线（不过滤）只要 10.8ms。
 *   ⇒ 生产路径**不得**用 `KG_PLACEHOLDER_SQL`。正解是在摄入/迁移期物化
 *   `question.is_placeholder` 列 + 部分索引，实测 **6.4ms（快 68 倍）**。
 *   `KG_PLACEHOLDER_SQL` 因此降级为「**物化列的生成依据**」（迁移 UPDATE 的 WHERE），
 *   不再出现在请求路径上。
 */
export const KG_PLACEHOLDER_MARKERS: readonly string[] = ['暂未收录', '缺题', '题位保留']

/**
 * SQL 片段：判定一棵**未经物化**的题行是否占位（`IS NOT` 形态的布尔表达式）。
 *
 * ⚠️ **只用于迁移期的 `UPDATE ... WHERE`**（把判定结果写进 `is_placeholder` 列）。
 * 请求路径请用 `is_placeholder = 0`（走部分索引，实测 6.4ms vs 439ms）。
 *
 * 语义 = NOT (stem 含任一标记 AND 无选项 AND 无答案)。
 * 调用方需自己加前置 `AND`，本片段以 `(` 开头保证优先级。
 */
export const KG_PLACEHOLDER_SQL =
  "(NOT ((" +
  KG_PLACEHOLDER_MARKERS.map(m => "stem LIKE '%" + m + "%'").join(' OR ') +
  ") AND LENGTH(COALESCE(options,'')) <= 2 AND LENGTH(COALESCE(answer,'')) = 0))"

/**
 * 物化列的**正向**判据（`is_placeholder = 1` 的条件）——与 `KG_PLACEHOLDER_SQL`
 * 是同一谓词的取反，两边必须同源；迁移用它 `SET is_placeholder = 1`。
 */
export const KG_PLACEHOLDER_POSITIVE_SQL =
  "((" +
  KG_PLACEHOLDER_MARKERS.map(m => "stem LIKE '%" + m + "%'").join(' OR ') +
  ") AND LENGTH(COALESCE(options,'')) <= 2 AND LENGTH(COALESCE(answer,'')) = 0)"

/** JS 侧同一判据（白盒/抽样统计/摄入期写列用，与 SQL 片段保持同义） */
export function kgIsPlaceholderQuestion(q: any): boolean {
  if (!q) return false
  const stem = String(q.stem || '')
  const hitMarker = KG_PLACEHOLDER_MARKERS.some(m => stem.includes(m))
  if (!hitMarker) return false
  const optLen = typeof q.options === 'string' ? q.options.length : (q.options ? JSON.stringify(q.options).length : 0)
  const ansLen = String(q.answer == null ? '' : q.answer).length
  return optLen <= 2 && ansLen === 0
}

/**
 * 单选题可作答判据（cycle-75 BL-DATA-07）：该题能否进入「单选题练习」抽题池。
 *
 * ── 实测背景（2026-12-22 真实库 86,668 题）──
 *   抽题链路假设「每题都是 A/B/C/D 单选」，但库里有两类题**违反这个假设**，
 *   它们被正常抽出来 → 用户无法作答 / 系统无法判分：
 *     · **多选题 405 道**（0.5%）：`answer='ABCD'` / `'ABD'` / `'AC'` 等，
 *       集中在**常识判断 327** 与**政治理论 75**（上海/江苏卷确有多选题，是真实题型）。
 *       用户在单选题界面只能点一个 → 永远判错（`isCorrect = 'A' === 'ABCD'` 恒假），
 *       而错题本会把这道题记成「答错」，**污染弱点画像与 SRS**。
 *       实测抽题 40 次中 42.5% 命中多选/空答案题（常识判断模块）。
 *     · **空答案 4,417 道**：`answer=''`。其中 3,422 是申论主观题（正常，走文本评分），
 *       其余约 995 道是行测客观题但上游缺答案 → 无正确答案可判，抽到只能算「无效题」。
 *       注意：`/api/check` 对 `!q.correctAnswer` 直接返回 `{error}`，
 *       所以这些题**根本判不了分**——抽到就是死路。
 *
 * ── 判据（进入单选题池必须**同时**满足）──
 *   ① 有非空答案；
 *   ② 答案是**单个 A-D 字母**（多选/多值一律排除）；
 *   ③ 非占位题（复用 `kgIsPlaceholderQuestion`）。
 *
 * ⚠️ 为什么不在 SQL 里做（学习本项目的既有纪律）：
 *   本条判据的过滤实现在**物化列**（`is_single_choice`，与 `is_placeholder` 同族），
 *   请求路径只读列、不现算——原因同 `KG_PLACEHOLDER_SQL` 的性能陷阱（见上）。
 *   本函数是**JS 侧同源判据**，供摄入期写列、白盒统计与抽样校验使用。
 */
export function kgIsSingleChoiceAnswerable(q: any): boolean {
  if (!q) return false
  if (kgIsPlaceholderQuestion(q)) return false
  const ans = String(q.answer == null ? '' : q.answer).trim().toUpperCase()
  return /^[A-D]$/.test(ans)
}

/**
 * SQL 正片段：判定「可进单选题池」的行（物化列 `is_single_choice = 1` 的生成依据）。
 * 与 `kgIsSingleChoiceAnswerable` 同义（单字母 A-D 且非占位）。
 */
export const KG_SINGLE_CHOICE_POSITIVE_SQL =
  "(LENGTH(TRIM(COALESCE(answer,''))) = 1 AND UPPER(TRIM(answer)) IN ('A','B','C','D') AND " +
  KG_PLACEHOLDER_SQL + ")"

/**
 * 单选题可作答判据（cycle-75 BL-DATA-06D）：抽题池有效性的**第二道门**。
 *
 * 与占位题过滤的关系：两者是**不同维度**，都要过。
 *   · `is_placeholder` = 「这题是不是上游的题位占位行」（内容不存在）
 *   · 本判据         = 「这题能不能在单选题界面作答并判分」（形态不匹配）
 */

/** 五箱间隔档（天）。索引 = box-1；这是间隔语义的**唯一事实源** */
export const KG_SRS_INTERVALS: readonly number[] = [1, 2, 3, 7, 15]

/** 箱位上下界（与 srs.ts 的 clamp 同源） */
export const KG_SRS_BOX_MIN = 1
export const KG_SRS_BOX_MAX = 5

/** 箱位归一：任何输入落到 [1,5] 整数（0/负数/小数/NaN → 边界值） */
export function kgSrsBox(box: any): number {
  const n = Math.floor(kgNum(box))
  if (!Number.isFinite(n)) return KG_SRS_BOX_MIN
  return Math.min(KG_SRS_BOX_MAX, Math.max(KG_SRS_BOX_MIN, n))
}

/** 箱位 → 间隔天数（纯查表；越界先归一） */
export function kgSrsIntervalDays(box: any): number {
  return KG_SRS_INTERVALS[kgSrsBox(box) - 1]
}

/**
 * 下次复习时刻（ms epoch）。
 *
 * @param lastAt 上次作答时刻（ms epoch；非法值回退 now）
 * @param box    当前箱位（1..5；越界归一）
 * @param now    当前时刻（**显式传入**，保持纯函数；缺省才用 Date.now）
 * @returns      lastAt + 间隔天数 × DAY_MS
 */
export function kgSrsDueAt(lastAt: any, box: any, now: number = Date.now()): number {
  const base = Number.isFinite(Number(lastAt)) && Number(lastAt) > 0 ? Number(lastAt) : Number(now)
  return base + kgSrsIntervalDays(box) * KG_DAY_MS
}

/**
 * 到期判定：`dueAt ≤ now` 即视为到期（含恰好相等——边界取闭区间，
 * 否则「正好第 7 天」的那一秒永远判不到期，用户会觉得「明明该复习了却不出题」）。
 */
export function kgSrsIsDue(dueAt: any, now: number = Date.now()): boolean {
  const d = Number(dueAt)
  /**
   * ⚠️ `null`/`''`/`false` 经 Number() 会变成 **0**（有限数！），
   * 若只判 `Number.isFinite` 就会被当成「1970 年到期」→ 判为已到期。
   * 旧快照（无 srsDueAt 字段）恰恰是 null/undefined，会因此全部涌入「到期优先」队列，
   * 把降级 FIFO 的前提打穿（等价于间隔模型再次失效）。
   * 故必须先显式排除空值语义，再判有限性。
   */
  if (dueAt === null || dueAt === undefined || dueAt === '') return false
  if (!Number.isFinite(d)) return false   // 无 dueAt（旧数据）→ 不算到期，走 FIFO 降级
  if (d <= 0) return false                // 时间戳非正 = 无意义值，按缺失处理
  return d <= Number(now)
}

/**
 * 读侧归一的到期时刻（**存量数据自愈**，BL-API-19）。
 *
 * ── 为什么要一个「读侧」版本 ──
 * cycle-72 把 `kgSrsDueAt` 接到了**三个写口**（JSON 快照升降箱、单条 upsert、整本镜像），
 * 但存量 JSON 快照是写口改造**之前**产生的：那些条目根本没有 `srsDueAt` 字段。
 * 后果（2026-12-20 生产数据实测）：库里 10 道已到期题，回炉读 JSON 得到 0 道到期
 * （`kgSrsIsDue(undefined) === false`）→ L1 主分支恒空 → 间隔调度对存量用户完全失效。
 *
 * ── 设计取舍：为什么不是「启动时批量迁移一次」 ──
 * 迁移会改写用户文件（不可逆、要备份、要处理半途失败），而这里的信息**本来就可再生**：
 * `(lastAt, box)` 是快照里已有的字段，`due = lastAt + interval(box)` 是纯函数。
 * 所以正解是**读时惰性归一**：老条目第一次被读到就得到正确的 due，
 * 下次 `saveProgress` 自然写回新字段（写口已是同一公式 → 幂等收敛、无迁移脚本、无数据风险）。
 *
 * ── 语义边界（缺一不可） ──
 * · 快照已有合法 `srsDueAt` → **原样返回**（绝不重算，尊重写口可能引入的偏移策略）；
 * · 缺失/非法 → 由 `(lastAt, box)` 推导；
 * · `lastAt` 也缺失/非法 → 返回 `null`（**不臆造到期**，交由 L2 降级 FIFO 处理）——
 *   这正是 `kgSrsIsDue` 对空值返回 false 的同一条纪律。
 *
 * @returns 毫秒时间戳；无法可靠推导时 `null`
 */
export function kgSrsDueAtOf(item: any, now: number = Date.now()): number | null {
  if (!item || typeof item !== 'object') return null
  // ① 已物化且合法 → 原样（写口是权威，读侧不覆盖）
  const existing = item.srsDueAt
  if (existing !== null && existing !== undefined && existing !== '') {
    const n = Number(existing)
    if (Number.isFinite(n) && n > 0) return n
  }
  // ② 缺失 → 由 (lastAt, box) 推导（与三个写口同一公式）
  const lastAt = Number(item.lastAt)
  if (!Number.isFinite(lastAt) || lastAt <= 0) return null
  const d = kgSrsDueAt(lastAt, item.box, now)
  return Number.isFinite(d) ? d : null
}

/* ══ BL-DATA-24：作答归一、本地日历日与连击（纯函数，时段/间隔独立）══ */

/** 取题面选项键作为上下文（对象键或 naoku 的数组形态）；不是选项字母返回空。 */
function kgChoiceLettersOf(options: any): string {
  const labels = Array.isArray(options)
    ? options.map((o: any) => typeof o === 'string' ? o : (o && (o.key ?? o.k ?? o.label ?? '')))
    : (options && typeof options === 'object' ? Object.keys(options) : [])
  return [...new Set(labels.map((x: any) => String(x).trim()).filter((x: string) => /^[A-Za-z]$/.test(x)).map((x: string) => x.toUpperCase()))].join('')
}

/**
 * 标准答案与作答共用的投影（不是自由文本归一化器）。
 * · 单个拉丁选项字母（忽略大小写和前后空白）→ A–Z 大写；
 * · 有题面选项上下文时，以逗号/顿号/分号/斜线/竖线/空白分隔的字母、或全部命中
 *   实际选项键的连续字母 → 去重、升序；小写连续字母须本来严格升序，避免把 bad 当多选；
 * · 无上下文时只整理已是规范形态的 A–H 大写组合，或全大写的分隔字母；小写连写/乱序
 *   保留原文，不能仅凭形状断言它是选项代码，更不改变知识内容的大小写。
 * · 其他文字只去除首尾空白，内部空白、标点与大小写原样保留。
 * null/undefined/false/非有限数收敛为空串；有限数字按文字比较；不修改入参。
 */
export function kgCanonicalAnswer(value: any, options?: any): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  if (typeof value === 'number' && !Number.isFinite(value)) return ''
  const text = String(value).trim()
  if (!text) return ''
  if (/^[A-Za-z]$/.test(text)) return text.toUpperCase()
  // 系统既有出库组合已经是升序去重的大写形式；先保持原值，避免重复整理。
  if (/^[A-H]+$/.test(text) && [...new Set(text)].sort().join('') === text) return text
  const allowed = kgChoiceLettersOf(options)
  const normalize = (letters: string) => [...new Set(letters.toUpperCase())].sort().join('')
  if (/^[A-Za-z]+$/.test(text) && text.length > 1) {
    if (allowed && [...text].every((ch: string) => allowed.includes(ch.toUpperCase()))) {
      // 小写连写只有「本来就严格按字母递增且无重复」才作为代码；乱序小写英文词留给文本答案。
      const lowered = text.toLowerCase()
      if (/^[A-Z]+$/.test(text) || ([...new Set(lowered)].sort().join('') === lowered)) return normalize(text)
    }
    return text
  }
  if (/^[A-Za-z\s,，、;；/|]+$/.test(text) && /[\s,，、;；/|]/.test(text)) {
    const letters = text.replace(/[^A-Za-z]/g, '')
    // 小写分隔列表需有选项作为语义上下文；全大写已经像选择题标记时可无上下文整理。
    if (allowed ? [...letters].every((ch: string) => allowed.includes(ch.toUpperCase())) : (/^[A-Z]+$/.test(letters) && letters.length <= 8)) return normalize(letters)
  }
  return text
}

/**
 * 已归一的答案是否包含某题面选项（用于展示绿/红判色，不是多选交互判分器）。
 * 选项上下文存在时只展开命中实际选项键的 A–Z 组合；小写文字、缺键或非字母不误标选项。
 */
export function kgAnswerIncludesOption(answer: any, option: any, options?: any): boolean {
  const allowed = kgChoiceLettersOf(options)
  if (!allowed) return kgCanonicalAnswer(answer, options) === kgCanonicalAnswer(option, options)
  const right = kgCanonicalAnswer(answer, options)
  const key = kgCanonicalAnswer(option, options)
  return key.length === 1 && allowed.includes(key) && /^[A-Z]+$/.test(right) &&
    [...right].every((ch: string) => allowed.includes(ch)) && right.includes(key)
}

/** 毫秒时间戳或 Date → 运行时本地时区的日历日 YYYY-MM-DD；不读时钟、无效/不支持类型返回空串。 */
export function kgLocalDay(value: any): string {
  const d = value instanceof Date ? value : (typeof value === 'number' ? new Date(value) : null)
  if (!d || !Number.isFinite(d.getTime())) return ''
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return String(d.getFullYear()).padStart(4, '0') + '-' + mm + '-' + dd
}

/** 日历日加减整数天（UTC 历法算术，不引入 24h 墙体时钟/DST 漂移）；非法日期返回空串。 */
export function kgLocalDayShift(day: any, delta: any = 0): string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(delta)) return ''
  const [y, m, d] = day.split('-').map(Number)
  const base = Date.UTC(y, m - 1, d)
  const at = new Date(base)
  if (!Number.isFinite(base) || at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return ''
  const shifted = new Date(base + delta * KG_DAY_MS)
  if (!Number.isFinite(shifted.getTime())) return ''
  const out = String(shifted.getUTCFullYear()).padStart(4, '0') + '-' +
    String(shifted.getUTCMonth() + 1).padStart(2, '0') + '-' + String(shifted.getUTCDate()).padStart(2, '0')
  return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : ''
}

/**
 * 连续学习天数：按去重日历集合判断，今日未学从昨天起算，缺一天即停。
 * 循环每步严格后退一天，最多遍历集合大小；不设固定天数上限，不读时钟。
 */
export function kgStudyStreak(days: any, today: any): number {
  if (typeof today !== 'string' || kgLocalDayShift(today, 0) !== today) return 0
  const set = new Set((Array.isArray(days) ? days : []).filter((d: any) => typeof d === 'string' && kgLocalDayShift(d, 0) === d))
  let cur = set.has(today) ? today : kgLocalDayShift(today, -1)
  let streak = 0
  while (cur && set.has(cur)) {
    streak++
    cur = kgLocalDayShift(cur, -1)
  }
  return streak
}

/**
 * 错题本级联淘汰（BL-DATA-05 · 容量环形的**唯一**事实源）。
 *
 * ── 为什么需要抽出来 ──
 * 收敛前有**三条**写错题本的路径，各自处理容量：
 *   · `srs.ts` 的 `upsertWrong`（答错入本）：超 300 时 `findIndex(w => w.mastered)`
 *     —— 找的是**任意**一个已掌握条目，不是最旧的；
 *   · `historyApi.ts` 的补录路径：**完全没有容量检查**（`p.wrongBook.push(...)` 裸调）；
 *   · `/api/wrong` 的主动标记：复用 `upsertWrong`（同上第一处）。
 * 于是「上限 300」在两处生效、一处不生效，且生效处删的也不是最该删的。
 *
 * ── 淘汰顺序（与注释承诺一致）──
 *   ① 已掌握（mastered）优先淘汰——它们已毕业，不再回炉；
 *   ② 同档内按 `lastAt` **升序**（最久没碰过的先走）；
 *   ③ `lastAt` 相同或非法时退化为「数组序靠前者先走」（确定性，绝不依赖随机）。
 *
 * @param list 错题数组（**不修改入参**，返回新数组）
 * @param max  上限（缺省 300，与历史行为一致）
 * @returns    裁剪后的新数组；未超限时返回原数组引用（零拷贝）
 */
export function kgTrimWrongBook(list: any, max?: any): any[] {
  const arr = Array.isArray(list) ? list : []
  /**
   * ── cycle-75 BL-KERNEL-02：`max<=0` 语义与 `ringTrim` 对齐；非法值不得清空用户数据 ──
   *
   * 三档口径（每档都有明确理由）：
   *   ① **非法/未提供**（NaN/undefined/null/非数）→ 回退默认上限 300。
   *      ⚠️ 这条最要紧：`kgNum(NaN)` 返回 0，若照直用就会**清空整个错题本**。
   *      一次脏配置（比如 JSON 里 300 被写成 `"abc"`）不该让用户丢数据——
   *      「非法输入退化为安全默认」是用户数据的最后一道防线。
   *   ② **显式 0 或负数** → 清空（上限为零 = 不允许保留任何条目）。
   *      与同项目另一个环形工具 `ringTrim(arr, 0)` 一致；两处口径必须相同，
   *      否则「同一语义两个边界答案」无法排查（收敛前就是 1 vs 0 的分歧）。
   *   ③ **正数** → 向下取整作为上限。
   */
  // 只把真正的有限数字或非空数字串当显式配置；Boolean/null/空串/数组不能隐式强转成 0。
  const raw = typeof max === 'number' ? max : (typeof max === 'string' && (max as string).trim() !== '' ? Number(max) : NaN)
  const cap = !Number.isFinite(raw)
    ? 300                                  // ① 非法 → 安全默认（绝不因脏入参清空）
    : raw <= 0
      ? 0                                  // ② 显式非正 → 清空（与 ringTrim 对齐）
      : Math.floor(raw)                    // ③ 正数 → 取整
  if (cap === 0) return []
  if (arr.length <= cap) return arr
  /**
   * ⚠️ 排序方向（BL-DATA-05b：**首版判据写反了**，2026-12-21 审计实测发现）
   *
   * 首版：`sort((a,b) => a.m - b.m || a.t - b.t)` + `slice(length - cap)` 取尾段。
   * 升序时「未掌握(0)」在前、「已掌握(1)」在后 → **取尾段 = 优先保留已掌握**，
   * 与注释承诺的「已掌握优先淘汰」**完全相反**：
   *   · 错题本满 300 后，**已毕业的题永久占坑**；
   *   · 真正要回炉的未掌握错题被挤出去。
   * 这比收敛前更糟——收敛前 `findIndex(w => w.mastered)` 至少「已掌握优先淘汰」是对的。
   *
   * 正解：**降序排列后取头部 cap 条**（保留集）：
   *   · `m` 降序 → 未掌握(0) 在**后**、已掌握(1) 在**前**？不对——
   *     我们要的是「保留未掌握」，所以保留集应优先含未掌握：
   *     按 `m asc`（未掌握在前）+ `t desc`（最新在前）排序，**取头部 cap 条**。
   *     这样：未掌握全部进保留集；未掌握不足时，已掌握里**最新的**优先保留；
   *     被淘汰的必然是「已掌握 + 同档最旧」——与注释承诺一致。
   * 原数组顺序作 tiebreak，保证确定性（同输入必得同输出）。
   */
  const ranked = arr
    .map((w, i) => ({ w, i, m: w && w.mastered ? 1 : 0, t: Number(w && w.lastAt) || 0 }))
    .sort((a, b) => (a.m - b.m) || (b.t - a.t) || (a.i - b.i))
  return ranked.slice(0, cap).map(r => r.w)
}
