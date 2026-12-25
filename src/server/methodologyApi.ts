/**
 * server/methodologyApi.ts — 花生十三体系方法论域（cycle-18 / v1.13.0）
 *
 * 六个端点（路径口径 = **相对挂载点的逻辑路径**，与 CAPABILITIES.endpoints 逐字一致）：
 *   GET /api/huasheng13/catalog    目录树（完全由 HUASHENG13_META 驱动 + 每篇语料统计）
 *   GET /api/huasheng13/doc        ?file=<id> 单篇全文（markdown + 章节树 + 信息密度权重）
 *   GET /api/huasheng13/search     ?q=&limit= BM25 全文检索（D1 引擎）
 *   GET /api/huasheng13/coverage   六模块 × 体系覆盖矩阵 + 缺口清单
 *   GET /api/huasheng13/practice   ?file=&n= 配套练习抽取（「## 练习 N」分块）
 *   GET /api/huasheng13/trace      本域消费链路白盒追踪（真实计数，环形缓冲）
 *
 * ⚠ v1.8「白盒假阳性」事故根因：遥测若记 mountPath+rel（/kaogong/api/...），
 *   与 manifest 声明口径（/api/...）永不相等 → 全部端点被判「未声明」。本域所有键
 *   一律用 methodologyEndpoints.ts 的常量（同一组字面量既是路由表、又是 trace 的
 *   endpoints 键），禁止拼接前缀。trace 里另附 declaration 对账（路由表 ↔
 *   CAPABILITIES.endpoints），把该事故固化成可测事实。
 *
 * 崩溃安全：本域**全同步**（handle 返回对象 / undefined），任何内部异常都在 handle 的
 * try/catch 内收敛为 { error } 且 HTTP 200（与 srsApi / paperApi 风格一致），绝不冒泡成
 * uncaughtException 击杀宿主（cycle-0 血泪教训）。
 *
 * 跨工作区隔离（cycle-17 ㉙ R20 事故推论）：trace 计数器按 ws 分槽（Map<wsKey, counter>），
 * wsKey 由 ws.ts 的 store.wsKey(raw) 归一（slug-hash8）——A/B 两个工作区的命中数互不污染。
 *
 * 语料缺失语义：语料由「📦 题库管理」安装到**数据根**（25 个 .md），所以「语料缺失」才是
 * degraded；「题库一个都没装」不是 degraded —— 这是本域与 /api/method（依赖外部
 * kaogong-skill 仓库）的本质区别。题库为空时本域必须照常返回全部语料。
 *
 * ══════════════════════════════════════════════════════════════
 * 拆分结构（BL-SPLIT-01：989 原始行 → 本文件只留「装配 + 索引代 + 路由」）
 * ══════════════════════════════════════════════════════════════
 *   本文件 = 域工厂。它只做四件事：解析配置 → 管理**索引代**（idxSlot 与其缓存）
 *   → 端点分派 → 异常收敛。端点实现全部外提，按「输入 → 输出」的职责边界划界：
 *
 *     methodologySupport.ts    入参归一 + 语料登记表（零状态纯函数）
 *     methodologyCounters.ts   白盒计数器（状态与读写它的函数同文件）
 *     methodologyCatalog.ts    catalog / doc（同一套统计口径的两个粒度）
 *     methodologySearch.ts     search（尾部裁剪 + 相关性置信度 + 归一表缓存）
 *     methodologyCoverage.ts   coverage（以 META 六模块为骨架的覆盖矩阵）
 *     methodologyPractice.ts   practice（确定性截取 + 选项形状归一）
 *     methodologyTrace.ts      trace（计数快照 + 声明对账 + 语料现状）
 *
 *   **对外 API 零改动**：`makeMethodologyApi` / `resetMethodologyIndex` /
 *   `HS13_ENDPOINTS` 三个导出仍在原路径，消费方（http.ts / host / searchRegistry）
 *   不用改一行。
 *
 * ── 为什么 idxSlot 仍留在这里（而不是搬进 methodologyCatalog）──
 *   索引代是**六端点共享的前置条件**：catalog/doc/search/coverage/practice 全部经由
 *   ensureIndex() 读库。它若搬进某一端点模块，其余四个就要 import 那个端点模块——
 *   依赖方向立刻变成「端点之间互相 import」，而加载顺序会决定谁能拿到槽位。
 *   留在工厂里的另一个理由是它是**实例级**的（换数据根重建实例 ⇒ 换一代），
 *   与模块级的计数器语义不同，混放会让人误以为两者同寿命。
 */
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HUASHENG13_META } from '../shared/manifest.js'
// cycle-49 内核收敛：数值/分位纯函数改用 shared/kernel 单一事实源
//（原本地 num/clamp01/round2/round4/percentile 与 telemetry.ts 逐字重复，现删除）。
import { kgRound2 as round2 } from '../shared/kernel.js'
import { buildIndexFromRows } from '../adapters/huasheng13.js'
// cycle-61 v9：运行期正文来自统一库（knowledge 表），不再直读语料目录（I-DB-1）
import { poolDb } from '../adapters/poolDb.js'
import { ensureDomain } from './dataGate.js'
import { errFields } from '../shared/errors.js'
// 端点路径常量（路由表 + trace 键 + 声明对账，三者共用同一组字面量）
import {
  EP_CATALOG, EP_DOC, EP_SEARCH, EP_COVERAGE, EP_PRACTICE, EP_TRACE, HS13_ENDPOINTS,
} from './methodologyEndpoints.js'
// 纯辅助（零状态）：入参归一 + 语料登记表
import { docsOf, qget, buildFileRegistry } from './methodologySupport.js'
// 白盒计数器（模块级状态与其读写函数同文件——不随实例重建清零）
import { getCounter, note, beginCall, recordLatin } from './methodologyCounters.js'
import type { WsCounter } from './methodologyCounters.js'
// 六个端点实现（依赖由下方 reset 前的 ctx 注入，避免与实例状态耦合）
import { buildCatalog, apiDoc } from './methodologyCatalog.js'
import { apiSearch, makeNormTextCache } from './methodologySearch.js'
import { apiCoverage } from './methodologyCoverage.js'
import { apiPractice } from './methodologyPractice.js'
import { apiTrace } from './methodologyTrace.js'

export { HS13_ENDPOINTS }

const META: any = HUASHENG13_META
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_PKG_ROOT = resolve(HERE, '..', '..')   // dist/server → <pkg>

// trace 环形缓冲参数已随计数器迁到 methodologyCounters.ts。
// 保留对 RECENT_RING 的引用只是为了「语料 present 诊断」的可读性口径统一，故此处不再复制值。

interface IndexSlot { idx: any; at: number; degraded: boolean; error: string }

/**
 * 构造方法论域。
 * @param options.pkgRoot    包根（默认由 dist/server 反推），语料根 = pkgRoot + HUASHENG13_META.root
 * @param options.dataDir    D1 索引快照目录（默认 <pkg>/data）
 * @param options.corpusDir  语料根覆盖（测试/沙箱指向临时目录，模拟语料缺失）
 * @param options.store      ws.ts 的 store（wsKey 归一，用于 trace 分槽）
 */
export function makeMethodologyApi(options: any = {}) {
  const pkgRoot = resolve(String(options.pkgRoot || DEFAULT_PKG_ROOT))
  const dataDir = resolve(String(options.dataDir || join(pkgRoot, 'data')))
  // cycle-18：语料与其它题库同等对待——位于**数据根**下（repoRoot/huasheng13），
  // 由「📦 题库管理」统一下载配置。这里必须吃 repoRoot（随数据根热切换重建）。
  const repoRoot = options.repoRoot ? resolve(String(options.repoRoot)) : null
  const corpusDir = options.corpusDir
    ? resolve(String(options.corpusDir))
    : join(repoRoot || pkgRoot, String(META.root || 'huasheng13'))
  const store = options.store
  /** v9：数据门上下文（未就绪时按需摄入 huasheng13 源） */
  const dataCtx: { repoRoot: string, dataDir: string } = options.dataCtx || { repoRoot: repoRoot || pkgRoot, dataDir }

  /** 25 个语料文件的登记表（META 单一事实源派生） */
  const FILES = buildFileRegistry()
  const DECLARED_IDS: string[] = [...FILES.keys()]

  // ── 索引（D1 自带"内存缓存 + 磁盘快照"两层，这里再套一层极薄的降级重试壳）──
  // 为什么要这层壳：D1 的 buildIndex 在语料目录整体缺失时仍会返回 degraded 索引，
  // 但每调一次都要扫 25 次 stat。这里把结果缓存下来，并对降级态做短间隔重试
  // （语料后补/挂载完成后能自愈，不必重启进程）。
  const IDX_TTL_MS = 30_000
  const IDX_DEGRADED_RETRY_MS = 3_000
  let idxSlot: IndexSlot | any = null
  /** catalog 的「同代缓存」（索引换代即失效，键由 methodologyCatalog 计算） */
  let catalogCache: any = null
  /** 检索用的去空白归一表（每代索引只算一次；状态封在 methodologySearch 内） */
  const normTextCache = makeNormTextCache()

  /** 数据变更事件登记的清空器（只保留最新一代——R7 防跨代调用） */
  latestReset = () => { idxSlot = null; catalogCache = null; normTextCache.reset() }

  /**
   * v9 索引加载：**库优先**（knowledge 表 kind='methodology' 的 hs13:* 节点）。
   *
   * 与 v8 的区别：
   *   v8 = buildIndex(语料目录)  ← 运行期读 md 文件（外源直读）
   *   v9 = buildIndexFromRows(库内节点) ← 运行期只读库（I-DB-1），解析语义仍走 parseDocText
   *
   * 库为空时**返回 degraded 而非回落到目录**：回落会让「外源直读」重新变成正常路径，
   * 而正确做法是提示用户去题库管理安装/重建（可由调用方经 ensureDomain 主动摄入）。
   */
  function loadIndex(force = false): IndexSlot {
    const at = Date.now()
    const db = poolDb()
    if (!db) {
      return { idx: null, at, degraded: true, error: '统一库未就绪（node:sqlite 不可用）——方法论正文无法读取', ...errFields('POOL_NOT_READY', '到「题库管理」安装 huasheng13 后在「统一题库」重建') }
    }
    try {
      const rows = force
        ? (db.prepare("SELECT kn_id, title, body, path, meta FROM knowledge WHERE kind='methodology'").all() as any[])
        : (db.prepare("SELECT kn_id, title, body, path, meta FROM knowledge WHERE kind='methodology'").all() as any[])
      if (!rows.length) {
        return {
          idx: null, at, degraded: true,
          error: '方法论正文尚未入库——请到「📦 题库管理」安装 huasheng13 后在「🗄️ 统一题库」重建，' +
            '或直接访问本页触发按需入库',
        }
      }
      const idx = buildIndexFromRows(rows)
      const docs = docsOf(idx)
      if (!idx || !docs.length) {
        return { idx, at, degraded: true, error: '库内方法论正文为空（请重装 huasheng13 并重建统一库）', ...errFields('SOURCE_MISSING', '到「题库管理」重新安装 huasheng13') }
      }
      const degraded = !!idx.degraded
      const error = degraded
        ? `库内语料缺失 ${(idx.missing || []).length} 篇：${(idx.missing || []).slice(0, 5).join(', ')}`
        : ''
      return { idx, at, degraded, error }
    } catch (e: any) {
      // 绝不抛：IO/解析异常一律降级（服务活着比数据完整更重要）
      return {
        idx: null, at, degraded: true,
        error: `方法论索引构建失败：${e && e.message ? e.message : String(e)}`,
      }
    }
  }

  /** 按需入库（首次访问且库内无语料时触发一次 huasheng13 摄入） */
  async function ensureCorpus(): Promise<void> {
    try { await ensureDomain('method', dataCtx) } catch { /* 摄入失败由调用方降级展示 */ }
    idxSlot = null   // 摄入后强制下次重读库
  }

  function ensureIndex(force = false): IndexSlot {
    const now = Date.now()
    if (idxSlot && !force) {
      const ttl = idxSlot.degraded ? IDX_DEGRADED_RETRY_MS : IDX_TTL_MS
      if (now - idxSlot.at < ttl) return idxSlot
    }
    idxSlot = loadIndex(force)
    return idxSlot
  }

  /** 清空本代索引派生缓存（数据变更事件与 resetIndex() 共用同一实现，防两处漂移） */
  function resetIndexCache(): void {
    idxSlot = null
    catalogCache = null
    normTextCache.reset()
  }

  /**
   * 端点实现的注入上下文（唯一注入点）。
   *
   * 口径与 poolApi → poolQuestions/poolSearch 一致：外提模块**不 import 上层**，
   * 需要什么由工厂给什么。这样端点模块是纯函数（同 ctx + 同 params 必得同结果），
   * 也不会与本文件成环。
   */
  const ctx: any = {
    ensureIndex,
    FILES,
    DECLARED_IDS,
    /** catalog 的同代缓存读写（状态归工厂持有，见顶部「为什么 idxSlot 仍留在这里」） */
    readCache: () => catalogCache,
    writeCache: (key: string, value: any) => { catalogCache = { key, value } },
    /** 检索归一表（闭包状态在 methodologySearch 内，此处只转交能力） */
    normTexts: (slot: any) => normTextCache.get(slot),
    corpusDir,
    dataDir,
    /** trace 读索引代快照（idxSlot 本身不交出，防外部改写） */
    indexState: () => idxSlot,
  }

  // ── 路由（只在本域命中的路径上被调用）──
  function route(path: string, params: any, c: WsCounter, wsKey: string): any {
    const refresh = qget(params, 'refresh') === '1'
    if (path === EP_CATALOG) return buildCatalog(ctx, refresh, c)
    if (path === EP_DOC) return apiDoc(ctx, params, c)
    if (path === EP_SEARCH) return apiSearch(ctx, params, c)
    if (path === EP_COVERAGE) return apiCoverage(ctx, refresh, c)
    if (path === EP_PRACTICE) return apiPractice(ctx, params, c)
    return apiTrace(ctx, c, wsKey)
  }

  /**
   * 异步路由（v9）：库内无方法论正文时**先按需入库一次**再重试，
   * 仍为空则原样返回降级结果（含可操作提示）。
   *
   * 为什么放在这里而不是各 apiXxx 内部：六个端点共享同一前置条件（「库里有语料吗」），
   * 前置条件只能写一次——否则每加一个端点就要记得补一次（正是 v8 分散回落分支的病根）。
   */
  async function routeAsync(path: string, params: any, c: WsCounter, wsKey: string): Promise<any> {
    let out = route(path, params, c, wsKey)
    // 只在「降级 + 明确没语料」时触发写入式摄入；已有语料绝不重复摄入
    if (out && out.degraded && /尚未入库|未入库/.test(String(out.error || ''))) {
      await ensureCorpus()
      out = route(path, params, c, wsKey)
    }
    return out
  }

  /** ws 归一：优先用 ws.ts 的 store.wsKey（slug-hash8），缺失时退化为原串 */
  function wsKeyOf(raw: any): string {
    try {
      if (store && typeof store.wsKey === 'function') return String(store.wsKey(raw))
    } catch { /* store 异常不影响端点可用性 */ }
    const s = String(raw == null ? '' : raw).trim()
    return s || 'default'
  }

  /** 本域六条路径的判定（handle / handleAsync 共用一份，防两处列表漂移） */
  function isMine(p: string): boolean {
    return p === EP_CATALOG || p === EP_DOC || p === EP_SEARCH || p === EP_COVERAGE || p === EP_PRACTICE || p === EP_TRACE
  }

  /**
   * 域入口（同步）：返回业务对象即接管；返回 undefined 表示非本域，交给下游域。
   * 任何内部异常都收敛为 { error }（HTTP 200），绝不冒泡。
   */
  function handle(path: any, params: any, post: any, method: any, wsRaw?: any): any {
    const p = typeof path === 'string' ? path : ''
    if (!isMine(p)) return undefined
    const wsKey = wsKeyOf(wsRaw)
    const c = getCounter(wsKey)
    const t0 = process.hrtime.bigint()       // 高精度：亚毫秒端点不应被记成 0ms
    const startedAt = Date.now()
    // 先自增：trace 自身也要体现「本次调用已计入」
    const ep = beginCall(c, p, startedAt)

    let out: any
    try {
      const m = String(method || 'GET').toUpperCase()
      if (m !== 'GET') {
        out = { error: `方法论端点仅支持 GET（收到 ${m}）`, path: p }
      } else {
        out = route(p, params, c, wsKey)
      }
    } catch (e: any) {
      // 兜底收敛：任何未预期异常都不许冒泡（cycle-0 uncaughtException 教训）
      const msg = e && e.message ? e.message : String(e)
      out = { error: `方法论域内部错误：${msg}`, path: p, degraded: true }
      note(c, 'error', `${p} ${msg}`, 0)
    }

    const ms = round2(Number(process.hrtime.bigint() - t0) / 1e6)
    recordLatin(ep, ms)
    return out
  }

  /**
   * 异步域入口（v9）：与 handle 同契约，但支持「库内无语料 → 按需入库 → 重试」。
   * 路由层必须 await 本函数（异步域改造检查单：所有调用点同步改——cycle-16 教训⑯）。
   */
  async function handleAsync(path: any, params: any, post: any, method: any, wsRaw?: any): Promise<any> {
    const p = typeof path === 'string' ? path : ''
    if (!isMine(p)) return undefined
    const wsKey = wsKeyOf(wsRaw)
    const c = getCounter(wsKey)
    const t0 = process.hrtime.bigint()
    const startedAt = Date.now()
    const ep = beginCall(c, p, startedAt)
    let out: any
    try {
      const m = String(method || 'GET').toUpperCase()
      out = m !== 'GET'
        ? { error: `方法论端点仅支持 GET（收到 ${m}）`, path: p }
        : await routeAsync(p, params, c, wsKey)
    } catch (e: any) {
      const msg = e && e.message ? e.message : String(e)
      out = { error: `方法论域内部错误：${msg}`, path: p, degraded: true }
      note(c, 'error', `${p} ${msg}`, 0)
    }
    const ms = round2(Number(process.hrtime.bigint() - t0) / 1e6)
    recordLatin(ep, ms)
    return out
  }

  return { handle, handleAsync, endpoints: HS13_ENDPOINTS, corpusDir, resetIndex: resetIndexCache }
}

/**
 * 模块级索引缓存清理（v9：供数据变更事件总线订阅——知识正文重摄后必须重读库）。
 *
 * 为什么需要模块级入口：`idxSlot` 是 makeMethodologyApi 闭包内的局部状态，
 * 而事件订阅发生在装配期（早于/独立于实例创建）。用一个模块级「登记最近实例的清空器」
 * 打通：实例创建时登记，事件到来时调用最近实例的 resetIndex。
 * 实例随 buildDomains 重建（换根），登记表只保留最新一代——避免旧代实例被调用（R7 纪律）。
 */
let latestReset: (() => void) | null = null
/** 清空方法论索引缓存（数据变更事件触发；无实例时静默） */
export function resetMethodologyIndex(): void {
  try { if (latestReset) latestReset() } catch { /* 清理失败降级为 TTL 重算 */ }
}
