/**
 * server/http.js — HTTP 调度核心 · v1.3（域拆分后）
 *
 * 分层纪律（复杂度预算驱动拆分，cycle-2/Q7）：
 *   ws.js      工作区隔离命名空间（slug+sha1 分文件）
 *   srs.js     错题本五箱调度 + 统计域
 *   dataApi.js 只读数据查询域（banks/modules/plan/search/method）
 *   本文件     生命周期日志 · 遥测 · 图谱 · 信标启动 · HTTP 路由分发（?? 域链）
 *
 * 崩溃安全（cycle-0 事故复盘）：startServer async，listen 错误 Promise 受控回传；
 * 信标发现 app 自证身份，同应用实例 adopt 复用，非本应用占用自动换端口。
 */

import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { writeFileSync, appendFileSync, mkdirSync, createReadStream, statSync } from 'node:fs'
import { join, resolve, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { safeImagePath, resolveNaokuImage } from '../adapters/naokuImage.js'
// 图片 MIME 白名单统一走 shared/media（四个出图端点同口径，杜绝 415 判据漂移）
import { imageMime, pipeFileToResponse } from '../shared/media.js'
// cycle-76 BL-ERR-01：统一错误码（三层共用，零依赖；rror 文案保持不变）
// BL-ERR-02：`readErrorCode` 的解析点已收敛进 telemetry.recordFinished（本文件不再直接解析）
import { errFields } from '../shared/errors.js'
// cycle-76：HTTP 纯支撑函数外提（复杂度预算纪律：不调预算，只拆代码）
import { statusForPayload } from './httpSupport.js'
import {
  CAPABILITIES, NODE_META, EDGE_META, buildGraph, graphMetrics, healthScore,
  degreeAnalysis, labelPropagation, clusteringCoefficient, brandesBetweenness,
  topoLayers, layeredLayout,
  // cycle-79 BL-API-17：consumer 词表分层的单一事实源（对账用，禁止按前缀自行解释）
  consumerLayer, SHELL_CONSUMERS,
} from '../shared/manifest.js'
import { REPOS, XINGCE_MODULES, safeReadFile, exists, safeReadDir, getRandomQuestions, repoStats } from '../adapters/repoData.js'
import { prewarmPaperIndex, resetPaperIndex } from '../adapters/paperData.js'
import { makeWsStore } from './ws.js'
import { makeSrsApi, srsHooks } from './srs.js'
import { makeDataApi, makeStudyPlan } from './dataApi.js'
import { makePaperApi } from './paperApi.js'
import { makeNaokuApi } from './naokuApi.js'
import { makeTuxingApi } from './tuxingApi.js'
import { resetTuxing } from '../adapters/tuxing.js'
// cycle-60 R2 换源：深度题库统一读层 + 整库质量门（白盒提示用）
// cycle-62：makePoolNaokuReader 不再在 http 层实例化（naoku 域 handler 已退役；
// kadian 语义下沉到 poolApi，读层由 poolApi 内部实例化）。poolFresh 仍在用。
import { poolFresh } from './poolNaoku.js'
// cycle-60 T-038 图形推理无损换源：统一池读层
import { makePoolTuxingReader } from './poolTuxing.js'
// cycle-61 v9：统一数据门（按域就绪判定 + 按需摄入 single-flight）+ 域注册表
import { allDomainStatus, resetGateState, ensureDomain } from './dataGate.js'
import { auditDomains } from '../shared/domains.js'
import { makeMethodologyApi, resetMethodologyIndex } from './methodologyApi.js'
import { resolveReposRoot, USER_DATA_ROOT, PROGRESS_DIR_USER, migratePkgData, dataLocationReport } from './dataRoot.js'
import { makeRepoManager } from './repoManager.js'
import { makeHistoryApi } from './historyApi.js'
import { makePoolApi } from './poolApi.js'
/**
 * BL-ERR-02：`recordFinished` 是「发响应 + 记遥测」的唯一收敛点。
 *
 * 为什么不再直接用 `recordRequest`：两条通道（宿主同源 / 独立端口）此前各写一遍
 * 记账语句，同源侧漏了错误码 → 生产主通道的 `errorCodes` 恒空。
 * 现在两侧都调 `recordFinished`，**结构上没有第二处可漂移**。
 * `recordRequest` 仍是底层原语（供 recordFinished 与测试直接调用）。
 */
import { createTelemetry, isDeclaredEndpoint, recordFinished, telemetrySnapshot, UNMATCHED_BUCKET } from './telemetry.js'
import { initPoolDb, resetPoolDb, putStudyEvent, poolDb, poolDbReady, poolDbStatus, invalidateStatsCacheFor, putSearchEvent, searchEventStats, enqueueUserWrite, writeQueueSnapshot, runModuleBackfill } from '../adapters/poolDb.js'
import { schedulePlan } from './planSchedule.js'
// cycle-72 BL-API-10：SRS 间隔函数（五箱 1/2/3/7/15 天的唯一事实源，与 srs.ts 同源）
import { kgSrsDueAt } from '../shared/kernel.js'
// cycle-73 BL-API-13：模块名归一唯一事实源（写入侧与读取侧同一函数）
import { normalizeModuleName } from '../shared/modules.js'
// cycle-60 统一缓存层：域|wsKey|rootFp|参数 四维度单一事实源（消除散落 TTL/LRU 与跨租户污染）
import { createCache } from './cache.js'
// cycle-61 v9：数据写入事件总线（缓存失效的唯一触发点）
import { bindCache, emitDataChanged, subscribeDataEvents, dataEventSubscribers } from './dataEvents.js'
// v9：统一错题/补录层（库侧单条 upsert——判分后错题本立即可见，不依赖整本镜像）
import { upsertWrongEntry } from './reviewStore.js'
// cycle-60 统一检索层：SearchProvider 运行时注册表（provider id/label 从 manifest 端点声明派生）
import { createSearchRegistry } from './searchRegistry.js'
// 阶段 4（issue #4 图片搜题）：图片识别域（AI 能力经 options.aiBridge 注入，零宿主包依赖）
import { makeImageSearchApi } from './imageSearchApi.js'

/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(HERE, '..', '..')          // <pkg>
/** 开发态兼容常量（smoke 直接引用）；运行期真实根走 getRepoRoot() 动态解析 */
export const REPO_ROOT = resolve(PKG_ROOT, '..')
// ── cycle-21（issue #2）：用户数据全部外置到用户数据根（~/.dsh/kaogong/）——
// 市场升级 = pnpm 整目录替换包，包内数据必然丢失。DATA_DIR 仅保留为兼容别名（不再写入）。
const DATA_DIR = USER_DATA_ROOT
const PROGRESS_DIR = PROGRESS_DIR_USER
const RUNTIME_FILE = join(DATA_DIR, 'runtime.json')
const LIFECYCLE_FILE = join(DATA_DIR, 'lifecycle.jsonl')
const PLAN_FILE = join(DATA_DIR, 'study-plan.md')
const APP_NAME = 'dsh-kaogong'
const BOOT_TS = Date.now()
/** 进程级迁移报告（启动时执行一次；/api/data-location 透出） */
const MIGRATION = migratePkgData()

// ══ cycle-16 数据根动态化：域装配工厂（一键式安装的架构基座）══
// npm/GitHub 安装态下题库数据不在包内；数据根 = env KG_REPOS_DIR > data/repos-config.json
// > 开发态上级目录（含任一登记仓库）> 托管默认 data/repos/。
// 数据根变更（换根/安装/删除）→ rebuildDomains()：域工厂重建 + 缓存失效，各域文件零改动。
let domains: any = null
/**
 * 阶段 4（issue #4）：宿主 AI 能力桥。由 startServer/attachWebRoute 的 options 注入，
 * 本模块闭包持有（本代 fiber 一致）；server 层不 import 任何宿主包（依赖反转）。
 */
let aiBridge: any = null
// 允许 bridge=null：热重载新代无 AI 能力时必须清空，否则残留旧代闭包（R7 同族）
function setAiBridge(bridge: any) { aiBridge = bridge || null }
/** 统一缓存实例（进程内；换根时按域失效，不跨 fiber 共享可变状态——R7） */
const kgCache = createCache()
function buildDomains(root: string) {
  const store = makeWsStore(PROGRESS_DIR)
  // cycle-34 阶段 1：统一题目池域（`.kaogong.db` 存储层）
  // ⚠️ 装配顺序：**必须先于 srsApi**——SRS 抽题走存储层优先（I5/KERNEL-05），
  // 需要引用 poolApi.sampleQuestions（换根时随域一起重建，cycle-16 教训⑬）。
  const poolApi = makePoolApi({
    repoRoot: root, dataDir: DATA_DIR, store,
    // v9：重建/校验写入 → 统一变更广播（级联清派生缓存；适配层不 import server，经钩子反转依赖）
    onDataChanged: (entity: string, reason: string) => { emitDataChanged(entity as any, reason) },
  })
  /**
   * cycle-61 v9：统一数据门上下文（repoRoot + dataDir）。
   * 各域用它做「未就绪 → 按域摄入 → 重读」——**唯一**允许触及源文件的入口（摄入期）。
   */
  const dataCtx = { repoRoot: root, dataDir: DATA_DIR }
  const d = {
    root,
    store,
    dataCtx,
    srsApi: makeSrsApi({ repoRoot: root, store, pool: poolApi }),
    // cycle-60 R9：方法论参考走 knowledge 表（v9 起无 md 回落——域未就绪时按需摄入）
    dataApi: makeDataApi({ repoRoot: root, planFile: PLAN_FILE, dataCtx }),
    // v9：真题卷唯一读路径 = 统一池（paper/paper_material/question 卷级列）
    paperApi: makePaperApi({ repoRoot: root, store, dataCtx, cache: kgCache }),
    // cycle-62 收敛：/api/naoku/* 六端点已退役（语义下沉为 /api/pool/kadians、
    // /api/pool/by-kadian、/api/pool/papers-by-kadian）。此处只保留 naokuApi 的
    // **图片服务**（/api/naoku-img）——图片是媒体引用，不属于「题目事实直读」。
    naokuApi: makeNaokuApi({ repoRoot: root }),
    // v9：图推唯一读路径 = 统一池（source_extras 无损保留上游字段）
    tuxingApi: makeTuxingApi({ repoRoot: root, poolTuxing: makePoolTuxingReader(), dataCtx }),
    // cycle-18 花生十三体系方法论域：语料走数据根（与其它题库统一由「题库管理」配置），
    // 因此这里必须注入 repoRoot —— 数据根热切换时由 rebuildDomains 重建本域。
    // store 用于 trace 计数器按 wsKey 分槽隔离（cycle-17 ㉙ 跨项目污染教训）。
    methodologyApi: makeMethodologyApi({ pkgRoot: PKG_ROOT, repoRoot: root, dataDir: DATA_DIR, store, dataCtx }),
    // cycle-21 纸质补录域（issue #3）：搜索/补录/撤销，指纹与错题本同源
    // v9：搜索通道收敛为「池检索」唯一通道（naoku 直读与真题卷目录扫描已删除）
    historyApi: makeHistoryApi({ store, repoRoot: root, dataCtx }),
    poolApi,
    studyPlan: makeStudyPlan(PLAN_FILE),
  }
  // cycle-60 统一检索层：注册表随域工厂重建（换根无跨代状态残留——R7）；
  // provider id/label 从 manifest 端点声明派生（单一事实源），五 provider 全委托既有域函数零算法复制。
  const searchRegistry = createSearchRegistry(CAPABILITIES.endpoints as any, d as any)
  searchRegistry.registerBuiltins()
  ;(d as any).searchRegistry = searchRegistry
  // cycle-61 v9：**不再预先打开 .naoku.db**（运行期零外源直读）。
  // 它只在 ingestNaokuSource（适配层）内部按需以只读方式打开。
  /**
   * 统一库惰性打开（失败只降级——域内诚实报「未就绪」，绝不崩宿主）。
   * cycle-75 BL-MOD-01：打开成功后顺带跑**存量「行测」桶 → 六模块**的一次性幂等回填
   * （`runModuleBackfill` 内部先查快路径：库里没有「行测」桶即秒回，不加载卷解析器）。
   * 回填**尽力而为**：失败静默降级（白盒 `/api/pool/migration` 可查状态），不阻塞启动。
   */
  initPoolDb(DATA_DIR)
    .then(ok => (ok ? runModuleBackfill(DATA_DIR, { onDataChanged: (e, r) => emitDataChanged(e as any, r), repoRoot: root }) : null))
    .catch(() => {})
  return d
}
export function getRepoRoot(): string {
  if (!domains) domains = buildDomains(resolveReposRoot(Object.keys(REPOS)).root)
  return domains.root
}
/** 数据根变更后重建（repoManager 回调；graphCache 一并作废） */
function rebuildDomains() {
  const next = resolveReposRoot(Object.keys(REPOS)).root
  const changed = !domains || domains.root !== next
  domains = buildDomains(next)
  if (changed) {
    resetPaperIndex()
    resetPoolDb()
    // cycle-61 v9：数据门状态（单飞/冷却）随换根清空——否则旧根的「源不可用」冷却会阻塞新根摄入
    resetGateState()    // cycle-60 统一缓存失效：graph 走 kgCache 域；tuxing 旧全局缓存纳入失效链（补 cycle-16 ⑬ 缺口）
    // v9：换根 = 全部内容型缓存的前提都变了（root 进键，但快照/派生域仍需显式清）
    kgCache.invalidate({ domain: 'graph' })
    kgCache.invalidate({ domain: 'tuxing' })
    kgCache.invalidate({ domain: 'stats' })
    kgCache.invalidate({ domain: 'search' })
    kgCache.invalidate({ domain: 'domains' })
    kgCache.invalidate({ domain: 'paperIndex' })
    resetTuxing()
  }
  return { root: next, changed }
}
const repoManager = makeRepoManager({ getRoot: getRepoRoot, onRootChanged: rebuildDomains })
getRepoRoot()   // 模块加载即解析一次（后续只读复用）

/**
 * v9：缓存门面绑定 + 本地快照清理器注册（模块装配期一次）。
 *
 * 为什么订阅者是「本地快照」而不是缓存门面自己：
 *   有些快照藏在模块内部（methodologyApi 的 idxSlot / dataApi 的模块分布 / poolDb 的
 *   statsCache），它们不是门面持有时序的对象，只能由宿主模块自己清。
 *   统一事件总线让「谁缓存谁负责清」成为契约，而不是靠人记住每个写入点补一行。
 */
bindCache(kgCache)
/**
 * v9-b：本地快照清理器**必须按实体过滤**。
 *
 * 事故（重建压测实测）：`methodology.idxSlot` 的 clear 不看实体——重建广播 'question'
 * 时也把方法论索引（25 篇正文解析，秒级成本）清空 → 重建后的首次检索要现场重建索引，
 * 统一检索因此稳定出现一档 ~5s 尖峰。
 * 正解：订阅者声明「我关心哪些实体」，只在这些实体变化时清自己。
 * 这也是「谁缓存谁负责清」契约的完整形态（漏了实体维度就等于过度失效）。
 */
subscribeDataEvents({
  name: 'poolDb.statsCache',
  /**
   * BL-PERF-07：**按实体失效**，不再一律清空。
   *
   * 收敛前是 `clear: () => invalidateStatsCache('data-event')`（无条件全清）。
   * 实测后果：`materialGroups` 材料组索引（353–444ms，扫 18,722 行）与轻量聚合同住一个
   * Map → 用户每答一题（写 user 实体）就把它一起清掉 → 下次抽题**重新付 353ms**。
   * 现在只清「依赖该实体」的 key（依赖表在 `STATS_CACHE_DEPS`）；
   * 未登记依赖的 key 由 `invalidateStatsCacheFor` 保守清掉并可在白盒发现漏登记。
   */
  clear: (entity: any) => { invalidateStatsCacheFor(String(entity || '')) },
})
subscribeDataEvents({
  name: 'methodology.idxSlot',
  // 只有知识层变化才需要重建方法论索引（question/paper/user 变化与它无关）
  clear: (entity: any) => { if (entity === 'knowledge') resetMethodologyIndex() },
})
subscribeDataEvents({
  name: 'dataApi.moduleCounts',
  // 模块分布来自 question 表
  clear: (entity: any) => { if (entity === 'question') kgCache.invalidate({ domain: 'stats' }) },
})

// ══ 生命周期事件日志（环形 300 行）══
/**
 * 生命周期事件记录（cycle-61 v9-b：改为**内存环形 + 延迟刷盘**）。
 *
 * ── 旧实现的两处同步 I/O（重建压测实测）──
 *   每个事件都做 `appendFileSync` + `readFileSync(整文件)` + 可能的 `writeFileSync(重写)`。
 *   在重建期（WAL checkpoint 繁忙 + 磁盘 IO 饱和）这些同步调用会把主线程卡住数百毫秒
 *   （实测 `/api/status` 峰值 2316ms → 就是它）。
 *
 * ── 新语义 ──
 *   · 事件先进**内存环形**（有界，最多 300 + 缓冲），对外读取（`/api/lifecycle`、
 *     白盒面板）先读内存——**读路径不再碰文件**；
 *   · 刷盘节流：最多每 2 秒追加一次（一次性 append 本批事件）；
 *   · 裁剪按「每 100 次追加」执行，且只读一次文件；
 *   · 进程退出/热重载前 flush（`flushLifecycle`），保证审计链不丢。
 *   语义等价性：内存环形 == 文件尾部 300 条（字段与顺序不变）。
 */
const LIFECYCLE_RING_MAX = 300
const lifecycleMem: any[] = []
let lifecycleDirty = 0
let lifecycleLastFlush = 0
const LIFECYCLE_FLUSH_MS = 2000
let lifecycleAppendsSinceTrim = 0

function flushLifecycle(force = false): void {
  try {
    const now = Date.now()
    if (!lifecycleDirty) return
    if (!force && now - lifecycleLastFlush < LIFECYCLE_FLUSH_MS) return
    mkdirSync(DATA_DIR, { recursive: true })
    const batch = lifecycleMem.slice(-Math.min(lifecycleDirty, lifecycleMem.length))
    appendFileSync(LIFECYCLE_FILE, batch.map(e => JSON.stringify(e)).join('\n') + '\n')
    lifecycleDirty = 0
    lifecycleLastFlush = now
    lifecycleAppendsSinceTrim++
    // 裁剪节流：每 100 次追加做一次（读文件也只在这里发生）
    if (lifecycleAppendsSinceTrim >= 100) {
      lifecycleAppendsSinceTrim = 0
      const all = safeReadFile(LIFECYCLE_FILE, 900000)?.split('\n').filter(Boolean) || []
      if (all.length > LIFECYCLE_RING_MAX) writeFileSync(LIFECYCLE_FILE, all.slice(-LIFECYCLE_RING_MAX).join('\n') + '\n')
    }
  } catch { /* 日志失败不影响业务 */ }
}

function logLifecycle(event: any, data = {}) {
  try {
    lifecycleMem.push({ ts: new Date().toISOString(), event, ...data })
    if (lifecycleMem.length > LIFECYCLE_RING_MAX * 2) lifecycleMem.splice(0, lifecycleMem.length - LIFECYCLE_RING_MAX * 2)
    lifecycleDirty++
    flushLifecycle(false)
  } catch { /* 日志失败不影响业务 */ }
}



// ══ cycle-21（issue #1）：xingcezhenti 题库配图服务 ══
// 练习链路（/api/questions）的题干图片在 parseQuestions 时被剥成中立占位 `kgimg://相对路径`，
// 前端 RichText 把占位改写为 `${MOUNT_PATH}/api/kg-img?p=` 请求本端点。
// 安全模型与 naokuImage.safeImagePath 同族：resolve 归一后必须仍在 xingcezhenti 内 + 扩展名白名单。


/**
 * 把磁盘文件流式写给 HTTP 响应。
 *
 * cycle-76 BL-RES-01：实现已收敛到 `shared/media.ts` 的 `pipeFileToResponse`
 * （四个图片端点共用，见该函数注释里的实测取证：断连不停止读盘 = close 后仍读 299MB）。
 * 此处保留薄壳只为让本文件的调用点读起来自然，**不得**再写第二份 pipe 逻辑。
 */
function streamFile(target: string, mime: string, size: number, res: any) {
  return pipeFileToResponse(() => createReadStream(target), mime, size, res)
}

function serveKgImage(params: any, res: any) {
  const dec = (v: any) => { try { return decodeURIComponent(v || '') } catch { return v || '' } }
  const rel = dec(params.get('p'))
  if (!rel) { try { res.writeHead(400); res.end('bad request') } catch {} ; return }
  // 占位协议：kgimg://<相对 xingcezhenti 的路径>；防御 http(s)/越级引用/绝对路径
  if (/^https?:/i.test(rel) || rel.includes('..') || resolve(rel) === rel) { try { res.writeHead(403); res.end('forbidden') } catch {} ; return }
  // cycle-22：深度题库（naoku）内联图占位引用的扩展名与磁盘不符（DB 记 .webp，磁盘 39051 个全是 .png）
  // → 先原样探测（练习链路占位路径与磁盘一致），未命中再按 basename 换扩展名兜底（与 naoku-img 端点同族语义）。
  let target = safeImagePath(getRepoRoot(), rel)
  if (!target) {
    const alt = resolveNaokuImage(getRepoRoot(), '/' + rel.replace(/^\/+/, ''))
    if (alt) target = safeImagePath(getRepoRoot(), alt)
  }
  if (!target) { try { res.writeHead(404); res.end('not found') } catch {} ; return }
  const mime = imageMime(extname(target))
  if (!mime) { try { res.writeHead(415); res.end('unsupported') } catch {} ; return }
  let size = 0
  try { size = statSync(target).size } catch { try { res.writeHead(500); res.end('stat error') } catch {} ; return }
  streamFile(target, mime, size, res)
}

/**
 * 遥测（cycle-34 外提：见 server/telemetry.ts）
 *
 * 状态与快照逻辑已外提为独立模块（cycle-13 教训① 的固定拆法：只读纯函数外提 +
 * 闭包值同名参数穿线）——本文件只保留调用点，**函数体逐语义等价**（无行为改动）。
 *
 * 口径纪律：
 *  · 未声明端点只进 `__unmatched__` 聚合桶，不进端点对账表（cycle-18 ㉗）；
 *  · UI 壳路径（'/' 与 '/index.html'）不进对账（cycle-19 ㉞）；
 *  · 端点路径口径必须是**相对挂载点的逻辑路径**（`/api/graph`），否则能力对账 100% 失配（v1.8 白盒假阳性）。
 */
const telemetry = createTelemetry()
/** 已声明端点集合（由 CAPABILITIES 单一事实源派生，供遥测判「是否影子端点」） */
const DECLARED_ENDPOINT_SET = new Set(CAPABILITIES.endpoints.map((e: any) => e.path))

/**
 * 端点 → 声明方法（BL-API-20 方法守卫的唯一事实源）。
 *
 * 只收「显式声明了 method」的端点：未声明的**不放进表**，因此不会被误拦
 * （「不假装知道」——与 kgSrsDueAtOf 对非法 lastAt 返回 null 是同一条纪律）。
 * 缺失项由 `METHOD-04` 守卫与 `docs:api:check` 追着补全，而不是靠兜底默认值掩盖。
 */
const DECLARED_METHOD = new Map<string, string>(
  CAPABILITIES.endpoints
    .filter((e: any) => e && e.path && e.method)
    .map((e: any) => [String(e.path), String(e.method)]),
)

// ══ v1.8 生命周期状态机（data/lifecycle.jsonl 最近事件 + CAPABILITIES.lifecycle 合成）══
/**
 * 读取生命周期环形日志（最多 limit 条，按文件顺序 = 时间升序）。
 * 单行损坏（半行写入/进程被杀）只丢该行，绝不影响端点可用性。
 */
function readLifecycleEvents(limit = 50) {
  try {
    // v9-b：内存优先（读路径零文件 IO）；内存为空（冷启动首读）才回落文件
    if (lifecycleMem.length) return lifecycleMem.slice(-limit)
    const raw = safeReadFile(LIFECYCLE_FILE, 900000) || ''
    const list: any[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try { list.push(JSON.parse(line)) } catch { /* 单行损坏：跳过 */ }
    }
    // 回读时把文件内容灌入内存环形，后续读就不再碰文件
    if (list.length) {
      lifecycleMem.push(...list.slice(-LIFECYCLE_RING_MAX))
      if (lifecycleMem.length > LIFECYCLE_RING_MAX) lifecycleMem.splice(0, lifecycleMem.length - LIFECYCLE_RING_MAX)
    }
    return list.slice(-limit)
  } catch { return [] }
}

/** 阶段 → 可判定其完成的生命周期事件名（一个阶段允许多种事件来源） */
const STAGE_EVENTS: Record<string, string[]> = {
  load: ['load', 'plugin-load'],
  apply: ['apply', 'plugin-apply'],
  'server-start': ['server-listen', 'server-listen-probe', 'server-adopt'],
  'tools-register': ['tools-register', 'tool-register'],
  'runtime-publish': ['runtime-publish', 'server-listen'],
  serve: ['serve', 'server-adopt'],
  cleanup: ['cleanup', 'plugin-cleanup'],
}

/**
 * 合成生命周期视图：{stages, events, current}。
 * - stage 状态：最近一个已发生的阶段为 current，其前 done、其后 pending；
 * - at 取该阶段**最近一次**事件时间戳；
 * - events 最近 50 条，按时间**倒序**（最新在前，面板时间线直接渲染）。
 */
function lifecycleSnapshot() {
  const events = readLifecycleEvents(50)
  const at: Record<string, string> = {}
  for (const ev of events) {
    const name = ev && ev.event
    if (!name || !ev.ts) continue
    for (const [stage, names] of entries(STAGE_EVENTS) as Array<[string, string[]]>) {
      if (names.indexOf(name) >= 0) at[stage] = ev.ts // 文件升序 → 最后写入者即最近一次
    }
  }
  const stages: any[] = CAPABILITIES.lifecycle.map((s: any) => {
    const item: any = { stage: s.stage, desc: s.desc, state: 'pending' }
    if (at[s.stage]) item.at = at[s.stage]
    return item
  })
  let currentIdx = -1
  stages.forEach((s, i) => { if (at[s.stage]) currentIdx = i })
  if (currentIdx < 0) {
    // 无任何日志（首次启动前）：以加载阶段为当前态，避免出现「全是 pending」
    if (stages.length) stages[0].state = 'current'
    return { stages, events: events.slice().reverse(), current: stages.length ? stages[0].stage : null }
  }
  stages.forEach((s, i) => {
    s.state = i < currentIdx ? 'done' : i === currentIdx ? 'current' : 'pending'
  })
  // cycle-19 R-OBS-1 生命周期量化：给每阶段补「从启动到该阶段最近一次事件的耗时」。
  // 口径说明：lifecycle.jsonl 只记事件时间戳，无显式 duration——这里用
  // 「阶段 at − 进程首事件 ts」得到自启动起的累计耗时（cumMs），白盒时间线把它渲染为
  // 「启动后 X ms 到达此阶段」的量化徽章。字段可选：无时间戳 → 不带 cumMs，UI 降级。
  const firstTs = events.length && events[0] && events[0].ts
    ? Date.parse(events[0].ts) : NaN
  for (const s of stages) {
    if (s.at && !isNaN(firstTs)) {
      const t = Date.parse(s.at)
      if (!isNaN(t) && t >= firstTs) s.cumMs = Math.max(0, t - firstTs)
    }
  }
  // 最近一次重启（最新 server-listen/server-adopt 事件）距首事件的启动耗时，供面板头部展示
  let bootMs: number | null = null
  const firstTsOk = typeof firstTs === 'number' && isFinite(firstTs)
  if (firstTsOk) {
    const bootEv = events.filter((e: any) => e && (e.event === 'server-listen' || e.event === 'server-adopt' || e.event === 'server-listen-probe'))
    if (bootEv.length) {
      const last = bootEv[bootEv.length - 1]
      const t0 = firstTs as number, t1 = Date.parse(String(last.ts))
      if (!isNaN(t1) && t1 >= t0) bootMs = Math.max(0, t1 - t0)
    }
  }
  return { stages, events: events.slice().reverse(), current: stages[currentIdx].stage, bootMs }
}

// ══ 图谱快照（5s TTL 缓存；节点/边/指标/健康度）══
// cycle-17 隔离修复：快照内嵌 progress（ws 相关字段），缓存必须按 wsKey 分槽——
// 否则工作区 A 先访问后，B 在 TTL 内命中同一份缓存，读到 A 的进度（跨项目污染）。
// cycle-60 统一缓存层：graphCache → kgCache（domain=graph，键含 ws|root，TTL/LRU 由门面统一持有）。
function graphSnapshot(wsRaw: any) {
  const cacheDims = { domain: 'graph', ws: domains.store.wsKey(wsRaw), root: domains.root }
  const hit = kgCache.get<any>(cacheDims)
  if (hit) return hit
  const banks = {
    banks: Object.fromEntries(entries(REPOS).map(([k, v]) => [k, { desc: v, exists: exists(join(domains.root, k)) }])),
    ...repoStats(domains.root),
  }
  const modules = { modules: Object.fromEntries(entries(XINGCE_MODULES).map(([name, dir]) => {
    const p = join(domains.root, 'xingcezhenti', dir)
    return [name, { dir, fileCount: exists(p) ? safeReadDir(p).filter(f => f.endsWith('.md')).length : 0 }]
  })) }
  const plan = domains.studyPlan('all')
  delete plan.raw
  const ge = buildGraph({ banks, modules, plan, capabilities: CAPABILITIES })
  const metrics = graphMetrics(ge.nodes, ge.edges)
  const tel = telemetrySnapshot(telemetry, CAPABILITIES.endpoints.length, BOOT_TS)
  const p = domains.store.loadProgress(wsRaw || undefined)
  // ── v1.8 追加：分析层（纯函数、确定性；每次缓存未命中重算，5s TTL）──
  const deg = degreeAnalysis(ge.nodes, ge.edges)
  const analytics = {
    degree: deg.degree,
    degreeStats: deg.stats,
    communities: labelPropagation(ge.nodes, ge.edges),
    clustering: clusteringCoefficient(ge.nodes, ge.edges),
    betweenness: brandesBetweenness(ge.nodes, ge.edges),
    layers: topoLayers(ge.nodes, ge.edges),
  }
  const data = {
    generatedAt: new Date().toISOString(),
    nodes: ge.nodes, edges: ge.edges,
    /**
     * cycle-76 BL-API-15：**显式挑选字段时必须带上口径标记**。
     *
     * 这里一直是「挑字段」而非整包透传（避免 rank 等大字段重复下发），
     * 于是 `graphMetrics` 新增的 `orphanBasis`/`orphanCount` 若不补就**永远到不了前端**
     * ——白盒面板看不到口径，也就无法分辨「孤儿 = 0」是「真的没人用」还是
     * 「判据又没在工作」（本轮修的就是后者的老形态）。
     * 同理 `health` 也会消费 `metrics.orphans`，口径必须一起可见。
     */
    metrics: {
      V: metrics.V, E: metrics.E, density: metrics.density,
      orphans: metrics.orphans, components: metrics.components,
      orphanBasis: metrics.orphanBasis, orphanCount: metrics.orphanCount,
    },
    rank: entries(metrics.rank).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, v]) => ({ id, pr: +v.toFixed(4) })),
    health: healthScore({ metrics, telemetry: tel, banks }),
    progress: { day: p.day, answered: p.answered, byModule: Object.keys(p.byModule || {}).length },
    banks: { ready: banks.ready, total: banks.total },
    // v1.8 追加字段（既有字段一个不动，仅追加，旧 UI 不受影响）
    nodeMeta: NODE_META,
    edgeMeta: EDGE_META,
    analytics,
    layout: layeredLayout(ge.nodes, ge.edges),
  }
  kgCache.set(cacheDims, data)
  return data
}

// ══ v1.8 图查询端点（邻域/最短路/影响面）══
/**
 * 复用 /api/graph 的 5s 缓存（不重复 buildGraph），在快照上做纯函数查询。
 * 崩溃安全：未知/缺失节点返回 {error} 且 HTTP 200；任何异常都收敛为 {error}，
 * 绝不向路由层冒泡（路由层 catch 会退化成 500）。
 * cycle-29：函数体已外提到 server/graphQuery.ts（复杂度预算治理，graphSnapshot 参数注入）。
 */
import { graphQuery as graphQueryImpl } from './graphQuery.js'
function graphQuery(path: any, params: any, wsRaw: any) {
  return graphQueryImpl(path, params, wsRaw, graphSnapshot)
}

/**
 * ══ 根路径响应（BL-UI-20：旧 SPA 已移除）══
 *
 * ── 为什么移除 ──
 * `src/ui/index.html` + `app.css` 是一套**独立的零依赖 SPA**，作为「Electron / 路由挂载失败」
 * 时的降级界面。但 v1.4 起本插件的主通道已经是**宿主原生 React 面板**
 * （左栏 `sidebar.panellist` + `main` keyed slot），SPA 与主面板**功能不对等**：
 *   · SPA 只有 8 个视图，原生面板 16 个；
 *   · SPA 与本轮所有修复（emoji 清理、三模式、SGS 间隔透明化…）**双线维护**，
 *     每次功能变更都要改两处，而 SPA 侧的断言只有语法门（早就落后于原生面板）；
 *   · 用户明确要求：截图只从真实宿主窗口取，SPA 不要。
 * 保留它是「维护成本 > 降级价值」的净负担：真正降级场景（Electron）下，
 * 用户依然能在宿主 GUI 里用左栏面板；纯 HTTP 客户端不需要 HTML 界面。
 *
 * ── 现在根路径给什么 ──
 * 返回**机器可读的 JSON 指引**（starts 200，Content-Type 明确），告诉调用方：
 * 本服务的界面在宿主 GUI 里；HTTP 侧只有 API。这比 404 更诚实（不是「坏了」，是「没有界面」），
 * 也让健康探测脚本能一眼看出「服务活着 + 界面在哪」。
 */
export function rootInfo() {
  return {
    app: APP_NAME,
    version: CAPABILITIES.plugin.version,
    message: '本服务只提供 HTTP API；界面在 DeepSeek Harness 宿主 GUI 内（左栏「考公学习」全屏面板 / 右侧边栏标签）。',
    ui: {
      channel: 'host-native',
      entries: ['sidebar.panellist:kaogong', 'sidebar.right.tab:kaogong'],
      note: '旧独立 SPA（src/ui）已于 v1.45.0 移除：与原生面板功能不对等，双线维护成本高于降级价值。',
    },
    api: { endpoints: (CAPABILITIES.endpoints || []).length, docs: 'docs/agents/API-REFERENCE.md' },
    banner: '/api/status',
  }
}

// ══ 核心路由（域链：显式顺序 + 逐域 await）══
/**
 * 域链分发。
 *
 * ⚠️ v9 重构要点：旧实现是 `a() ?? b() ?? c()` 的短路表达式（同步语义）。
 * v9 起多个域需要「未就绪 → 按需摄入 → 重读」的**异步**能力，而 `??` 无法 await
 * （对 Promise 对象只判断 truthy，会直接返回未解析的 Promise）。曾用 `?? await x()`
 * 补丁，但那只对单个域有效、且与同步域混排时求值顺序不可读。
 * 正解 = 显式循环：**顺序即优先级**，每个域独立 await，`undefined` 表示「不归我管」。
 *
 * 顺序纪律：
 *   repoManager（git 作业控制面）→ methodology（/api/huasheng13/*）
 *   → srs → history → pool（统一池）→ tuxing → naoku → paper → data → core
 */
const API_DOMAINS: Array<{ name: string, handle: (p: any, q: any, b: any, m: any, ws: any) => any }> = []
function registerApiDomains() {
  API_DOMAINS.length = 0
  API_DOMAINS.push(
    { name: 'methodology', handle: (p, q, b, m, ws) => domains.methodologyApi.handleAsync(p, q, b, m, ws) },
    { name: 'srs', handle: (p, q, b, m, ws) => domains.srsApi(p, q, b, m, ws) },
    { name: 'history', handle: (p, q, b, m, ws) => domains.historyApi.handle(p, q, b, m, ws) },
    // 统一池域插在 history 之后、tuxing 之前（研究 15 §2.3：`/api/pool/*` 前缀独立无冲突，
    // 但语义上「统一池」先于各专项域命中）
    { name: 'pool', handle: (p, q, b, m, ws) => domains.poolApi.handle(p, q, b, m, ws) },
    { name: 'tuxing', handle: (p, q) => domains.tuxingApi.handle(p, q) },
    // cycle-62：naoku 域 handler 已移除（6 端点退役，语义下沉到 pool 域）
    { name: 'paper', handle: (p, q, b, m, ws) => domains.paperApi.handle(p, q, b, m, ws) },
    { name: 'data', handle: (p, q, b, m) => domains.dataApi(p, q, b, m) },
    // 阶段 4（issue #4）：图片搜题域——AI 能力经 aiBridge 注入；检索复用统一检索层
    {
      name: 'imgsearch',
      handle: (p, q, b, m, ws) => makeImageSearchApi(aiBridge, {
        search: (query, opts) => domains.searchRegistry.searchMany(
          opts.provider ? [opts.provider] : [], query,
          { limit: opts.limit, ws: opts.ws || ws },
        ),
      }).handle(p, q, b, m, ws),
    },
  )
}

async function handleApi(path: any, params: any, post: any, method: any, wsRaw: any, port: any) {
  /**
   * BL-API-20：**声明式方法守卫**（纵深）。
   *
   * ── 为什么需要（2026-12-20 沙箱实测）──
   * 35 个只读端点中，**8 个对 POST 同样返回 200**（`/api/pool/status`、`/health`、`/questions`、
   * `/search`、`/kadians`、`/relations`、`/graph`、`/rebuild/status`）——因为 `/api/pool/*`
   * 是「前缀分发 + 各端点只判路径不判方法」，只有 rebuild/review 两条显式查了 POST。
   * 影响：这不是「能读到数据」那么简单——一个只读端点被 POST 触发时，
   * 若将来该端点内部有写副作用（缓存刷新、按需摄入、审计记账），语义就变成
   * 「读端点可被写调用」，且调用方拿不到任何错误信号（静默成功最危险）。
   *
   * ── 为什么放在 handleApi 而不是逐个改成 !== 'POST' ──
   * 82 个端点逐个加判据 = 82 个可能漏写的地方，且**声明与实现仍然是两份**。
   * 放这里 = 以 `CAPABILITIES.endpoints[].method` 为唯一事实源做集中准入：
   * 声明是 GET 却收到 POST → 405。这正是「声明 vs 运行态同源」纪律的执行点。
   * 未声明 method 的端点（历史遗留）一律放行——**不假装知道**，避免把合法调用拦掉；
   * 这类端点由 `docs:api:check` 与 METHOD-04 守卫盯着补全。
   */
  const declaredMethod = DECLARED_METHOD.get(String(path))
  if (declaredMethod) {
    const m = String(method || 'GET').toUpperCase()
    const allowed = declaredMethod.split('|').map((x: string) => x.trim().toUpperCase())
    if (!allowed.includes(m)) {
      // cycle-76 BL-ERR-01：追加可编程错误码（`error` 文案保持不变 —— 零破坏）
      return { error: `方法不允许：${path} 声明 ${declaredMethod}，收到 ${m}`, ...errFields('METHOD_NOT_ALLOWED', '该端点是只读的，请改用 ' + allowed.join('/')) }
    }
  }
  // cycle-16 题库管理域（异步：git 作业控制面）——前置于域链，仅接管 /api/repos*
  if (path.startsWith('/api/repos')) {
    const r = await repoManager.handle(path, params, post, method)
    if (r !== undefined) return r
  }
  if (!API_DOMAINS.length) registerApiDomains()
  for (const d of API_DOMAINS) {
    // 逐域 await：异步域（dataGate 按需摄入）必须被解析后再判 undefined
    const r = await d.handle(path, params, post, method, wsRaw)
    if (r !== undefined) return r
  }
  return await coreApi(path, params, post, method, wsRaw, port)
}

/**
 * 核心端点（信标 / 抽题 / 判分 / 进度 / 图 / 能力 / 白盒）。
 *
 * v9：改为 async —— 抽题（/api/questions）与能力对账需要在池未就绪时
 * **按需摄入一次**（dataGate）。路由层统一 await，域链语义不受影响
 * （判断 undefined 前已解析，见 handleApi）。
 */
async function coreApi(path: any, params: any, post: any, method: any, wsRaw: any, port: any) {
  if (path === '/api/status') {
    const rs = repoStats(domains.root)
    const p = domains.store.loadProgress(wsRaw || undefined)
    /**
     * v9 修正：`version` 必须透出（`StatusResponse` 类型声明它是必填，而实现此前没返回
     * → 类型与实现漂移，外部探针读到 undefined 只能当成「版本未知」）。
     * 版本号从 `CAPABILITIES.plugin.version` 取（版本三锚点守卫只认这一处事实源）。
     * `port`：同源路由下请求不带端口语义 → 传 0 表示「本次不是独立端口通道」，
     * 由独立端口的调用点传入真实端口（客户端只用 `app` 做通道识别，不依赖 port 判真伪）。
     */
    return {
      app: APP_NAME,
      version: CAPABILITIES.plugin.version,
      port: Number(port) || 0,
      pid: process.pid,
      uptimeSec: Math.round((Date.now() - BOOT_TS) / 1000),
      repos: rs,
      repoRoot: domains.root,
      /**
       * cycle-35（R29 陈旧判据）：`db` 曾探测 `<数据根>/GongkaoNaoku/kaogong.db`——那是 v9
       * 统一存储**之前**的遗留投影库，运行期早已不再读它。结果：池 87k 题已就绪时
       * `/api/status.db` 仍恒为 false（实测 port 8400 上 `db:false` 而 `/api/pool/health.available:true`），
       * 任何以它为「数据库可用」判据的消费方都会得到相反结论（v1.8 遥测假阳性同族）。
       * 正解 = 判据指向**真实运行期数据源**（统一池），并透出 `dbKind` 明示是哪一个库；
       * 遗留探测值保留在 `legacyNaokuDb` 字段里（只读事实，不再参与任何判据）。
       */
      db: poolDbReady(),
      dbKind: 'kaogong-pool',
      dbPath: poolDbStatus().path,
      legacyNaokuDb: exists(join(domains.root, 'GongkaoNaoku', 'kaogong.db')),
      /**
       * cycle-74 BL-PERF-06：用户态写队列运行态（白盒/探针可见）。
       *
       * 此前 `writeQueueDepth()` 存在但**全仓零消费方**，且三条静默路径
       * （单条写失败 / 队列溢出丢弃 / 入队失败）都没有计数 → 「错题写不进库」
       * 这类故障对用户和白盒都不可见（研究 33 §4.2 明确要求先补可观测）。
       * 现在透出 `{enqueued, done, failed, dropped, depth, healthy, degradedReason}`：
       * 判定语义集中在本字段，消费方（面板/工具/测试）只读不算。
       */
      writeQueue: writeQueueSnapshot(),
      ws: domains.store.wsKey(wsRaw),
      progress: { day: p.day, answered: p.answered, correct: p.correct, wrong: p.wrong, rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0 },
    }
  }
  if (path === '/api/questions' && method === 'GET') {
    // v9：唯一取题入口（统一池）。池未就绪时**按需摄入一次**再重试——
    // 这是「装上题库即可用」的关键：用户不需要先手动点「重建」。
    // ⚠️ 兼容硬约束：响应形状零变化（options/correctAnswer/stem 的 kgimg:// 占位全保留）。
    const mod = params.get('module') || '判断推理'
    const cnt = parseInt(params.get('count') || params.get('limit') || '1')
    let out = getRandomQuestions(domains.root, mod, cnt, domains.poolApi)
    if (out && out.error) {
      const g = await ensureDomain('question', domains.dataCtx)
      if (g.ready) out = getRandomQuestions(domains.root, mod, cnt, domains.poolApi)
      if (out && out.error) return { ...out, questions: [], ingesting: !!g.ingesting, hint: g.hint || out.error }
    }
    return out
  }
  if (path === '/api/check' && method === 'POST') {
    const q = post.question
    if (!q || !q.correctAnswer) return { error: '缺少题目对象（需含 correctAnswer）', ...errFields('QUESTION_MISSING', '从刷题页或题库详情进入可自动带上题目') }
    const answer = (post.answer || '').toUpperCase().trim()
    const isCorrect = answer === q.correctAnswer
    const progress = domains.store.loadProgress(wsRaw || undefined)
    // BL-DATA-04：label 有界（sec-audit 实测 900KB label 使 progress.json 91KB→1.09MB，
    // 而每次判分都整文件重写 → 写放大 + 环形/快照全部被拖累）。标签是短显示名，64 字符足够。
    if (post.label && !progress.label) progress.label = String(post.label).slice(0, 64)
    progress.answered++
    if (isCorrect) progress.correct++; else progress.wrong++
    progress.byModule = progress.byModule || {}
    /**
     * cycle-36（数据完整性修复）：模块名必须落白名单，否则任意字符串都会成为
     * `byModule` 的永久键。生产实测混入过脏键 `x`（1 题）——它会出现在掌握度面板、
     * 参与弱点加权抽样（`moduleWeakness`）、并被智能排程当作真实模块。
     * 成因：旧实现直接 `byModule[q.module]`，无任何校验；任何客户端构造的
     * `/api/check` 请求（含早期测试脚本）都能写入。
     * 修法：非法模块名归入显式 `未分类` 桶（可观测、可统计），绝不静默丢弃题目计数
     * ——丢弃会让「累计答题数」与「各模块之和」对不上（教训㊼ 同源：一个数字一个事实源）。
     */
    /**
     * cycle-73 BL-API-13：模块名归一改调 `shared/modules.normalizeModuleName`。
     * 此前判据是 `(XINGCE_MODULES as any)[q.module] ? q.module : '未分类'`——
     * 依赖 adapter 的「模块→目录」表作白名单，而读取侧（`ws.ts`）另有一份手写 Set。
     * 两份白名单一旦不同步就静默错位；现在两侧同一函数（单一事实源）。
     */
    const qModule = normalizeModuleName(q.module)
    const mb = (progress.byModule[qModule] = progress.byModule[qModule] || { answered: 0, correct: 0 })
    mb.answered++
    if (isCorrect) mb.correct++
    progress.history = progress.history || []
    progress.history.push({ date: new Date().toISOString().slice(0, 10), module: qModule, type: q.type, userAnswer: answer, correctAnswer: q.correctAnswer, isCorrect })
    if (progress.history.length > 500) progress.history = progress.history.slice(-500)
    // 错题本闭环钩子（srs 域）：答错收集降箱；回炉答对升箱判掌握
    let wrongEvent: any = null
    if (!isCorrect) wrongEvent = { type: 'collected', sig: srsHooks.upsertWrong(progress, q) }
    else if (q.fromWrongBook) {
      const item = srsHooks.resolveRetry(progress, q)
      if (item) wrongEvent = { type: item.mastered ? 'mastered' : 'promoted', sig: item.sig, box: item.box, consecutive: item.consecutive }
    }
    domains.store.saveProgress(wsRaw, progress)
    /**
     * v9：错题本**库侧同步写**（单条 upsert）。
     *
     * 为什么必须在这里写：v9 起 `/api/wrong` 读路径**库优先**——若判分只改 JSON，
     * 用户答错后进错题本会看到「刚才那道错题不见了」（库里有旧行/无此行），
     * 这是比「读慢」严重得多的一致性问题。单条 upsert 而非整本替换，
     * 避免并发判分互相覆盖（SRS 真相是每题一行）。
     */
    try {
      const wsKey = domains.store.wsKey(wsRaw)
      if (wrongEvent && (wrongEvent.type === 'collected' || wrongEvent.type === 'promoted' || wrongEvent.type === 'mastered')) {
        const entry = (progress.wrongBook || []).find((w: any) => w.sig === wrongEvent.sig)
        if (entry) {
          /**
           * v9-b：改为**入队异步写**（不阻塞请求栈）。
           * 理由：重建时 worker 持写锁，同步 upsert 会让判分请求在 busy_timeout 里排队
           * （实测整条链被拖到秒级）。错题 upsert 是可重放的镜像写入，放后台安全。
           * ⚠️ 顺序保证：紧随其后的 saveProgress 镜像也在**同一队列**里，
           * 因此不会出现「进度镜像先跑、错题 upsert 后跑」导致的行覆盖颠倒。
           */
          enqueueUserWrite(() => {
            try {
              upsertWrongEntry(wsKey, {
                ...entry,
                canonicalId: String((q as any).id || '').startsWith('q:') ? String((q as any).id) : (entry.canonicalId || ''),
                kadian: (q as any).dims && (q as any).dims.kadian,
                dims: (q as any).dims,
                lastResult: isCorrect ? 'right' : 'wrong',
                /**
                 * cycle-72 BL-API-10：`srs_due_at` 必须按**箱位间隔**算，不能再恒等于 lastAt。
                 *
                 * 收敛前这里写的是 `Number(entry.lastAt || Date.now())`——零偏移。
                 * 后果链：五箱间隔（1/2/3/7/15 天）在库侧从未物化 →
                 * `ix_wb_srs(ws,mastered,srs_due_at)` 索引建好即空转 →
                 * 回炉只能靠 lastAt FIFO。也就是说「升箱」只改了 UI 上的一个数字，
                 * 用户答对到第 5 箱后，下一轮照样立刻见到这题。
                 *
                 * 间隔函数在内核（`kgSrsDueAt`），与 `srs.ts` 的两处箱位迁移同源：
                 * 快照（JSON）、单条 upsert（库）、整本镜像（库）三个写口**同一公式**，
                 * 消除研究 33 §4.2 指出的「两种语义混用、顺序依赖」隐患——
                 * 顺序无关且幂等收敛（同 (lastAt,box) 必得同一 due）。
                 */
                srsDueAt: kgSrsDueAt(Number(entry.lastAt || Date.now()), entry.box),
                firstAt: entry.firstAt || Number(entry.lastAt || Date.now()),
                lapses: isCorrect ? entry.lapses || 0 : Number(entry.lapses || 0) + 1,
              })
            } catch { /* 单次镜像失败静默 */ }
          })
        }
      }
    } catch { /* 库写失败不影响判分返回（JSON 仍是兼容写回） */ }
    // cycle-38 阶段 2（研究 15 C7）：学习事件**双写**——progress json 仍是统计/错题本
    // 的权威事实源（读路径零改动），study_event 只沉淀事件流水（阶段 3 按 kadian
    // 诊断的原料）。写失败静默（流水丢失不影响判分主链路）。
    try {
      const ev = {
        ws: domains.store.wsKey(wsRaw),
        qid: String((q as any).qid || ''),
        canonicalId: String((q as any).id || '').startsWith('q:') ? String((q as any).id) : '',
        module: String(q.module || ''),
        kadian: String((q as any).dims && (q as any).dims.kadian || ''),
        action: isCorrect ? (wrongEvent && wrongEvent.type === 'mastered' ? 'mastered' : wrongEvent && wrongEvent.type === 'promoted' ? 'promoted' : 'answer') : (wrongEvent ? 'collected' : 'wrong'),
        userAnswer: answer,
        correctAnswer: String(q.correctAnswer || ''),
        isCorrect,
        box: wrongEvent && wrongEvent.box != null ? Number(wrongEvent.box) : null,
        consecutive: wrongEvent && wrongEvent.consecutive != null ? Number(wrongEvent.consecutive) : null,
      }
      // v9-b：流水走写队列（判分是核心路径，不该为一条统计 INSERT 在写锁上排队）
      enqueueUserWrite(() => { try { putStudyEvent(poolDb(), ev) } catch { /* 单条静默 */ } })
    } catch { /* 流水写失败不影响判分返回 */ }
    return { isCorrect, correctAnswer: q.correctAnswer, analysis: q.analysis, wrongEvent, progress: { answered: progress.answered, correct: progress.correct, wrong: progress.wrong, rate: Math.round(progress.correct / progress.answered * 100) } }
  }
  if (path === '/api/progress' && method === 'GET') {
    const p = domains.store.loadProgress(wsRaw || undefined)
    return { ...p, ws: domains.store.wsKey(wsRaw), rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0 }
  }
  if (path === '/api/progress' && method === 'POST') {
    const p = domains.store.loadProgress(wsRaw || undefined)
    if (post.day) p.day = Math.max(1, Math.min(30, post.day))
    // BL-DATA-04：同 /api/check —— label 必须截断（见上方注释；此处是唯一另一条写入口）
    if (post.label) p.label = String(post.label).slice(0, 64)
    if (post.reset) { p.answered = 0; p.correct = 0; p.wrong = 0; p.history = []; p.byModule = {}; p.wrongBook = [] }
    domains.store.saveProgress(wsRaw, p)
    return { ...p, ws: domains.store.wsKey(wsRaw), rate: p.answered ? Math.round(p.correct / p.answered * 100) : 0 }
  }
  // cycle-60 统一检索层：单一入口 + 统一信封；provider 从 manifest 声明派生，旧五端点零删改
  // v9：① 支持 providers=a,b,c 聚合检索（交替合并，保留各组原序，不跨源比分数）；
  //     ② 走统一缓存层（domain=search，键含 ws/root/query/provider/limit）；
  //     ③ 每次调用记检索流水（search_event 表）——「哪个 provider 常空/慢」是可观测事实。
  if (path === '/api/search/unified' && method === 'GET') {
    const rawIds = params.get('providers') || params.get('provider') || 'pool'
    const ids = String(rawIds).split(',').map(s => s.trim()).filter(Boolean)
    const q = params.get('q') || ''
    const limit = parseInt(params.get('limit') || '20', 10)
    const wsKey = domains.store.wsKey(wsRaw)
    const cacheDims = { domain: 'search', ws: wsKey, root: domains.root, params: { ids: ids.join(','), q, limit, repo: params.get('repo') || '', module: params.get('module') || '' } }
    const hit = kgCache.get<any>(cacheDims)
    if (hit) return { ...hit, cached: true }
    const t0 = Date.now()
    const out = ids.length > 1
      ? await domains.searchRegistry.searchMany(ids, q, { limit, ws: wsKey, repo: params.get('repo') || undefined, module: params.get('module') || undefined })
      : await domains.searchRegistry.search(ids[0] || 'pool', q, { limit, ws: wsKey, repo: params.get('repo') || undefined, module: params.get('module') || undefined })
    const tookMs = Date.now() - t0
    // 检索流水：按 provider 逐一记（聚合检索时每组都记一条，白盒才能按 provider 归因）
    try {
      for (const id of ids) {
        const grp = (out as any).groups && (out as any).groups.find((g: any) => g.provider === id)
        const rec = { ws: wsKey, provider: id, query: q, total: grp ? grp.total : (out as any).total, tookMs: grp && grp.took != null ? grp.took : tookMs }
        // v9-b：流水走写队列（检索是高频读路径，不应为一条统计 INSERT 阻塞）
        enqueueUserWrite(() => { try { putSearchEvent(poolDb(), rec) } catch { /* 单条静默 */ } })
      }
    } catch { /* 流水写失败不影响检索返回 */ }
    /**
     * ⚠️ v9 纪律：**空结果不缓存**。
     * 空结果有两种成因：① 确实没有命中；② 该域数据尚未入库（首次访问，正在按需摄入）。
     * 若把 ② 也缓存，用户装好题库后 30s 内仍然搜不到东西——「缓存了一个错误的前提」。
     * 正解：只缓存非空信封；空信封每次都实查（成本低：FTS 空表查询 <1ms）。
     */
    if ((out as any).total > 0) kgCache.set(cacheDims, out)
    return out
  }
  // cycle-60 检索注册表白盒：ids 必须与 manifest 声明检索端点同源（对账口径）
  // v9：+ 域归属 + 依赖池标记（前端选择器与「先装哪个题库」引导用）
  //     + 检索流水聚合（provider 维度调用数/空命中率/平均耗时）
  if (path === '/api/search/providers' && method === 'GET') {
    return {
      providers: domains.searchRegistry.ids(),
      list: domains.searchRegistry.list(),
      stats: (() => { try { return searchEventStats(poolDb()) } catch { return [] } })(),
    }
  }
  if (path === '/api/graph') return graphSnapshot(wsRaw)
  // cycle-30（T-027 清偿）：学习计划智能排程——计划结构 + 作答画像 + 错题积压 →
  // 每日侧重标注 + 题量分配（纯函数；错误收敛 {error} 200，不冒泡）
  if (path === '/api/plan/schedule') {
    const plan = domains.studyPlan('all')
    const p = domains.store.loadProgress(wsRaw || undefined)
    return schedulePlan(plan, p.byModule, p.wrongBook)
  }
  // v1.8 图查询三端点（未知节点 → {error} 且 200，不让异常冒泡）
  if (path === '/api/graph/neighborhood' || path === '/api/graph/path' || path === '/api/graph/impact') {
    return graphQuery(path, params, wsRaw)
  }
  if (path === '/api/lifecycle') return lifecycleSnapshot()
  if (path === '/api/telemetry') return telemetrySnapshot(telemetry, CAPABILITIES.endpoints.length, BOOT_TS)
  /**
   * cycle-61 v9：统一缓存白盒——「缓存到底有没有用」的机器证据。
   * 透出每域命中率（未访问域为 null，不臆造 0%）、快照清单（含构建时刻）、
   * 失效级联图（改什么会连带清什么，架构事实可观测）与策略（TTL/槽位上限）。
   */
  if (path === '/api/cache') {
    // 订阅者清单也透出（「哪些模块有自己的本地快照」是架构事实，便于排查陈旧数据）
    const st = kgCache.stats()
    return { ...st, subscribers: dataEventSubscribers() }
  }
  if (path === '/api/capabilities') {
    const tel = telemetrySnapshot(telemetry, CAPABILITIES.endpoints.length, BOOT_TS)
    // cycle-19 旅程修正：对账消费集排除 UI 壳路径与聚合桶——「/」「/index.html」是页面壳
    // 而非能力端点，混进对账会成假漂移（missingProducers 误报「/」，沙箱实证）。
    const consumed = new Set(Object.keys(tel.endpoints).filter(p => p !== '/' && p !== '/index.html' && p !== UNMATCHED_BUCKET))
    const declared = new Set(CAPABILITIES.endpoints.map(e => e.path))
    // 静态对账：以「不含运行时数据的纯声明图」求入度，孤儿=声明了却无人指向
    const staticGraph = buildGraph({ capabilities: CAPABILITIES })
    const sm = graphMetrics(staticGraph.nodes, staticGraph.edges)
    const reconciliation = {
      orphanEndpoints: sm.orphans.filter((id: string) => id.startsWith('endpoint:')).map((id: string) => id.slice(9)),
      orphanViews: sm.orphans.filter((id: string) => id.startsWith('view:')).map((id: string) => id.slice(5)),
      // 运行态对账：声明了但从未被触达 / 被触达但未声明（能力矩阵漂移信号）
      unconsumedEndpoints: CAPABILITIES.endpoints.filter(e => !consumed.has(e.path)).map(e => e.path),
      missingProducers: [...consumed].filter(p => !declared.has(p)).sort(),
      /**
       * cycle-79 BL-API-17：**consumer 词表漂移对账**（此前无此维度）。
       *
       * ── 为什么需要 ──
       *   `consumers` 是自由字符串，判据若只按前缀猜就会得出相反结论：
       *   审计按「`ui:*` 必须在 views 里」一刀切 → 把 `ui:header` 判成
       *   「视图不存在」，报「9 处 consumers 假声明」；而真实语义是 shell 层
       *   （面板头渲染 app/version，不注册为视图）——`guards.test.mjs` 的
       *   C70-CONS-01 注释里其实写对了，但对账逻辑读不到注释。
       *
       *   现在走 `consumerLayer()`（`shared/manifest.ts` 的单一事实源）：
       *   view/shell/tool/client 四类合法，只有 `unknown` 才是真漂移。
       *   白盒据此能分辨「声明错」与「声明对但判据太粗」。
       */
      unknownConsumers: (() => {
        const bad: Array<{ path: string, consumer: string }> = []
        for (const e of CAPABILITIES.endpoints) {
          for (const c of (e.consumers || [])) {
            if (consumerLayer(c) === 'unknown') bad.push({ path: e.path, consumer: String(c) })
          }
        }
        return bad
      })(),
      /** shell 层 consumer 实清单（口径透明：这类 "ui:*" 有意不在 views 里） */
      shellConsumers: SHELL_CONSUMERS.slice(),
    }
    return {
      ...CAPABILITIES,
      runtime: { consumedEndpoints: [...consumed], coverage: tel.coverage, uptimeSec: tel.uptimeSec },
      orphans: CAPABILITIES.endpoints.filter(e => !consumed.has(e.path)).map(e => e.path),
      reconciliation,
      lifecycle: lifecycleSnapshot(),
    }
  }
  if (path === '/api/workspaces') return { workspaces: domains.store.listWorkspaces() }
  // cycle-21（issue #2）：数据位置白盒——位置/来源/迁移状态/包内残留一次透出
  if (path === '/api/data-location') return { ...dataLocationReport(), migration: MIGRATION }
  /**
   * cycle-61 v9：统一数据层白盒——**域就绪矩阵**是「数据在哪、哪个域没入库」的唯一事实源。
   * 每个域透出：就绪谓词实测值（表/条件/行数）+ 缺哪个源 + 归属视图 + 可操作提示。
   * 纪律：只读、不触发摄入（白盒查询不得有副作用——否则打开面板会偷偷重建库）。
   */
  if (path === '/api/data-domains') {
    const list = allDomainStatus()
    const problems = auditDomains()
    // 整库质量门（与域就绪分工不同：前者判「数据质量达基线」，后者判「数据在不在」）
    const quality = (() => { try { return poolFresh() } catch { return false } })()
    const pending = list.filter(d => !d.ready)
    return {
      domains: list,
      contracts: { problems, consistent: problems.length === 0 },
      quality: { fresh: quality, hint: quality ? null : '统一池数据为旧版本（cf 污染/低 schema/图推覆盖不足）——建议在「🗄️ 统一题库」重建' },
      // 未就绪域的可操作汇总：分「正在入库」与「缺源待装」两类（前端据此决定轮询还是引导）
      pending: pending.filter(d => !d.ingesting).map(d => ({ id: d.id, label: d.label, sources: d.sources })),
      ingesting: pending.filter(d => d.ingesting).map(d => ({ id: d.id, label: d.label, sources: d.sources })),
      ready: list.filter(d => d.ready).length,
      total: list.length,
    }
  }
  // cycle-76 BL-ERR-01：追加错误码（可编程判定「路径不存在」）；error 文案保持不变
  return { error: `Unknown API: ${path}`, ...errFields('UNKNOWN_API', '检查端点路径是否在 manifest 中声明') }
}

// ══ 崩溃安全启动（信标发现 + adopt + 降级）══
/**
 * 探测端口上是否已有**本应用且同一数据根**的实例。
 *
 * ── cycle-75 BL-HOST-03：adopt 必须校验数据根（真实事故）──
 *   原判据只有 `j.app === APP_NAME`。于是**不同数据根的两个实例会互相 adopt**：
 *   沙箱 profile（`KG_DATA_DIR=~/.dsh/kaogong-sandbox`）启动时探测到
 *   主力 profile 的实例（`~/.dsh/kaogong`）→ 判定「已有实例」→ 直接复用，
 *   结果沙箱请求全部读写**用户的真实库**。
 *
 *   症状极隐蔽：沙箱日志显示「server-adopt」一切正常，但 `/api/status.dbPath`
 *   指向的是主力数据根；在沙箱里做任何写操作都落在用户数据上。
 *   与 INCIDENTS.md 记录的历史事故「手动起测试 server 后忘记清理 → 插件装回时
 *   adopt 到旧代码实例」是同族：**adopt 的判据必须足以证明「就是我要的那个实例」**，
 *   「同一个应用名」远不够——应用名相同但数据根/版本/代码代次都可以不同。
 *
 * 判据补两维：
 *   ① `dbPath` 的父目录必须等于本进程的 `DATA_DIR`（resolve 归一后比较，防斜杠/大小写差异）；
 *   ② 版本一致（跨版本 adopt 会让「装回新版却跑旧代码」的重演）。
 *   任一不符 → 视为「不是我的实例」，继续逐端口受控绑定（不 adopt、不抢占）。
 */
function probePort(port: any) {
  return fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(700) })
    .then(r => r.json())
    .then((j: any) => {
      if (!j || j.app !== APP_NAME) return null
      // ① 数据根一致：dbPath 位于本进程的数据根下（dbPath 可能为 null = 未打开库 → 用 repoRoot 兜底不判）
      const dbp = j.dbPath ? String(j.dbPath) : ''
      if (dbp) {
        let same = false
        try { same = resolve(dirname(dbp)) === resolve(DATA_DIR) } catch { same = false }
        if (!same) return null
      }
      // ② 版本一致：跨版本 adopt = 「装了新版却跑旧代码」（历史事故形态）
      if (j.version && String(j.version) !== String(CAPABILITIES.plugin.version)) return null
      return j
    })
    .catch(() => null)
}
function tryListen(server: any, port: any) {
  return new Promise((res, rej) => {
    const onError = (e: any) => { server.removeListener('listening', onOk); rej(e) }
    const onOk = () => { server.removeListener('error', onError); res(port) }
    server.once('error', onError)
    server.once('listening', onOk)
    server.listen(port, '127.0.0.1') // 仅回环，绝不暴露局域网
  })
}
function writeRuntime(info: any) {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(RUNTIME_FILE, JSON.stringify({ app: APP_NAME, ...info, startedAt: new Date(BOOT_TS).toISOString(), version: CAPABILITIES.plugin.version }, null, 2))
  } catch {}
}

/**
 * 启动服务：候选区间自 preferred 派生 5 端口；先探测同应用实例（adopt），
 * 否则逐端口受控绑定。返回 {server, port, adopted}；失败走 Promise reject。
 */
export async function startServer(preferredPort = 8400, options: any = {}) {
  setAiBridge(options.aiBridge)
  const publishRuntime = options.publishRuntime !== false
  const prewarm = options.prewarm !== false
  const ports = Array.from({ length: 5 }, (_, i) => preferredPort + i)
  for (const port of ports) {
    const beacon = await probePort(port)
    if (beacon) { logLifecycle('server-adopt', { port, pid: beacon.pid }); return { server: null, port, adopted: true } }
    const server = buildHttpServer(port)
    try {
      await tryListen(server, port)
      if (publishRuntime) writeRuntime({ port, pid: process.pid })
      logLifecycle(publishRuntime ? 'server-listen' : 'server-listen-probe', { port })
      // cycle-14 性能：启动后后台分块预热真题卷索引（快照命中即毫秒级；无快照分块构建不阻塞事件循环）。
      // smoke 传 prewarm:false 关闭——避免预热与 R-P-03 快照实验互踩（预热会把缓存热好，耗时断言失真）。
      if (prewarm) prewarmPaperIndex(getRepoRoot())
      return { server, port, adopted: false }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') continue
      throw e
    }
  }
  throw Object.assign(new Error('端口区间不可用'), { code: 'NO_PORT' })
}

/**
 * gzip 压缩阈值（字节）。低于此值压缩反而增大字节量（gzip 头 18B + 膨胀），得不偿失。
 * 实测参考：`/api/papers` 692 KB → 41 KB；小响应（<1KB）压后常常更大。
 */
export const KG_GZIP_MIN_BYTES = 1024

/**
 * **实时性端点**：必须 `no-store`，不得被 30s 私有缓存覆盖（BL-HOST-06）。
 *
 * ── 为什么需要（host-audit 实测）──
 * BL-PERF-08 给 GET 加了 `private, max-age=30`（为 `/api/papers` 692 KB 省流量），
 * 但它**没有排除信标与状态类端点**。而客户端 `useChannel` 每 3s 轮询 `/api/status`
 * 判断 `app === 'dsh-kaogong'` —— 一旦命中 30s 缓存：
 *   · 服务刚崩/刚重启 → 浏览器仍返回缓存 200「就绪」，面板显示正常但后续请求全失败；
 *   · 服务刚起 → 可能读到缓存里的旧失败结果，最多 30s 白屏加载态。
 * 这两条都是「用户看到的状态与事实相反」，比省几 KB 严重得多。
 *
 * 纪律：**缓存策略必须回答「这个响应陈旧 30s 会不会误导用户」**——
 * 信标、能力矩阵、作业进度、模考历史这类「要立刻反映当前事实」的端点一律 no-store。
 */
const KG_NO_STORE_PATHS = new Set([
  '/api/status', '/api/capabilities', '/api/data-domains', '/api/pool/rebuild/status',
  '/api/repos/jobs', '/api/repos/job', '/api/lifecycle', '/api/telemetry', '/api/cache',
  '/api/paper/exam/history', '/api/workspaces',
])

/**
 * 按路径 + 方法给出 Cache-Control（**两条通道共用的唯一事实源**）。
 *
 * 为什么抽成纯函数：同源通道与独立端口各写一遍曾是「只改一处等于白改」的事故源
 * （BL-PERF-08 的 `?_=1` 双重锁死就是同族）。两侧口径必须由同一函数派生。
 */
export function cacheControlFor(path: any, method: any): string {
  const m = String(method || 'GET').toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') return 'no-store'      // 写响应绝不可缓存
  if (KG_NO_STORE_PATHS.has(String(path || ''))) return 'no-store'   // 实时性端点
  return 'private, max-age=30'
}

/**
 * POST 请求体上限（字节）。
 *
 * 收敛前两处 `req.on('data', c => body += c)` **无任何上限**——单个畸形/恶意请求
 * 可以把整个 JSON 读进内存直到 OOM（本项目只绑 127.0.0.1，风险面窄，但纵深不足：
 * 浏览器里任何页面都能向 localhost 发 POST，跨站写虽被 Origin 校验拦住，
 * 但**不带 Origin 头**的请求（curl/脚本/某些扩展）仍可直达）。
 *
 * 1 MB 的依据：最大的合法写体是判分（整题对象含材料，实测 < 100 KB）与
 * 补录批量（逐题 ≤ 8KB 的业务约束），1 MB 已有 10 倍余量。
 */
export const KG_MAX_BODY_BYTES = 1024 * 1024

/**
 * 读请求体（带上限）。超限时**停止累积并标记超限**，由调用方回 413。
 *
 * ── 为什么必须累积 Buffer 而不是 `body += chunk`（BL-DATA-03 · 实测）──
 * `c` 是 Buffer，`body += c` 会**逐块隐式调用 toString('utf8')**。
 * Node 的 http 分块（默认 16KB）必然切在多字节字符（汉字 3 字节）中间 →
 * 每跨块的半个字符变成 U+FFFD（替换符）。
 * 实测（120,000 个汉字 / 360,000 字节）：
 *   · 16KB 分块 → 字符数 120,021（多 21 个）+ **35 个 U+FFFD**
 *   · 8KB 分块  → 字符数 120,043（多 43 个）+ **72 个 U+FFFD**
 * 影响面：申论大作文**按字数分档评分**（`gradeEssayArticle` 的字数五档），
 * 用户提交 60,000 字会被服务端算成 60,003 字；正文里混入的替换符还会被
 * 「语言表达」维度扣分——**用户没写错任何字，分数却被自己的传输层改坏**。
 * 正解：累积 Buffer 到 end 再**一次性** `Buffer.concat().toString('utf8')`，
 * 多字节序列完整跨界（同一实测：字符数 120,000、U+FFFD 0）。
 *
 * ── 为什么不 `req.destroy()` ──
 * 宿主同源通道里 destroy 会连带断开 keep-alive 复用连接，让同页后续请求莫名失败。
 * 改为「读完丢弃 + 标记」，语义更稳。
 */
export function readBody(req: any, limit = KG_MAX_BODY_BYTES): Promise<{ body: string, tooLarge: boolean }> {
  return new Promise((resolvePromise) => {
    /** 按块累积原始字节；超限后停止累积（只置旗标，不再 push） */
    const chunks: Buffer[] = []
    let bytes = 0
    let tooLarge = false
    req.on('data', (c: any) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
      bytes += buf.length
      // 以**字节数**判上限（字符数不是内存占用量：一个汉字 3 字节）
      if (bytes > limit) { tooLarge = true; chunks.length = 0; return }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (tooLarge) { resolvePromise({ body: '', tooLarge: true }); return }
      let body = ''
      try { body = Buffer.concat(chunks).toString('utf8') } catch { body = '' }
      resolvePromise({ body, tooLarge: false })
    })
    req.on('error', () => resolvePromise({ body: '', tooLarge: false }))
  })
}

// ══ 宿主同源路由适配器（ctx.webServer，v1.4 cycle-3）══
/**
 * JSON 响应统一出口：**可选 gzip + 体积守卫**（BL-PERF-08）。
 *
 * ── 为什么需要（2026-12-20 实测）──
 * `/api/papers` 单响应 **692,246 B**、`/api/pool/health` 数十 KB、17 个只读端点合计 977 KB；
 * 全仓 grep `gzip|zlib|brotli|Content-Encoding` = **0 命中**。gzip 后 `/api/papers` → 41,576 B（6.0%），
 * 17 端点合计 → 113,602 B（**省 88.4%**）。局域网 100Mbps 下单次纯传输 55ms → 3ms。
 * 本项目零 npm 依赖，`node:zlib` 是标准库，不违背定位。
 *
 * ── 阈值与协商 ──
 * · 只压缩 **> 1KB** 的 JSON（小响应压缩反而增加字节与 CPU）；
 * · 只在客户端声明 `Accept-Encoding: gzip` 时压缩（HTTP 协商，不猜）；
 * · `Vary: Accept-Encoding` 让中间缓存不会把两种编码混用。
 *
 * @param res       Node ServerResponse（或宿主等价对象）
 * @param status    HTTP 状态
 * @param type      Content-Type
 * @param body      已序列化的响应体（string）
 * @param req       请求对象（读 Accept-Encoding；缺省则不压缩）
 */
export function sendBody(res: any, status: any, type: any, body: any, req?: any) {
  try {
    const s = typeof body === 'string' ? body : String(body ?? '')
    const acceptsGzip = !!(req && /\bgzip\b/i.test(String((req.headers && req.headers['accept-encoding']) || '')))
    const isJson = /application\/json/i.test(String(type || ''))
    if (acceptsGzip && isJson && Buffer.byteLength(s) > KG_GZIP_MIN_BYTES) {
      const buf = gzipSync(Buffer.from(s, 'utf-8'))
      res.writeHead(status, {
        'Content-Type': type,
        'Content-Encoding': 'gzip',
        'Content-Length': buf.length,
        Vary: 'Accept-Encoding',
      })
      res.end(buf)
      return
    }
    res.writeHead(status, { 'Content-Type': type })
    res.end(s)
  } catch {
    // 头已发出 / 压缩失败 → 受控放弃（绝不因压缩失败拖垮请求链）
    try { res.end() } catch { /* ignore */ }
  }
}

export function attachWebRoute(webServer: any, mountPath = '/kaogong', options: any = {}) {
  setAiBridge(options.aiBridge)
  const handler = (req: any, res: any) => {
    const t0 = Date.now()
    const url = new URL(req.url, 'http://host-root')
    const rel = url.pathname.slice(mountPath.length) || '/'
    const params = url.searchParams
    const wsRaw = params.get('ws') || undefined
    const finish = (status: any, type: any, body: any) => {
      sendBody(res, status, type, body, req)
      // 遥测路径口径（v1.8.0 修复）：统一记「相对挂载点的逻辑路径」（/api/graph），
      // 与 CAPABILITIES.endpoints 声明口径一致。此前记 mountPath+rel（/kaogong/api/graph）
      // → 能力对账永远匹配不上 → 全部端点被判「未声明」，白盒面板失去意义（假阳性）。
      //
      // ── BL-ERR-02：同源通道也必须记错误码（cycle-76 BL-ERR-01 的半修复态）──
      // 收敛前本行只传 5 个参数、**漏了 errorCode**；而独立端口（本文件 :1400 附近）
      // 是传的。后果不是「少一个数字」：宿主同源路由是**生产默认主通道**
      // （ctx.webServer 挂 /kaogong），独立端口只在 webServer 懒到达/挂载失败时兜底
      // → `telemetry.errorCodes` 在真实使用中**永远为空** →
      //   · /api/telemetry.errorCodes 恒 {total:0,top:[],all:{}}；
      //   · snapshot 里「可重试码 >20 次 → warn」那条告警**在主通道从未有机会触发**；
      //   · BL-ERR-01 声称补上的「业务错误对监控不可见」，实际只补在一条几乎不用的通道上。
      // 与 v1.8 遥测口径 / cycle-18 影子端点 / cycle-19 UI 壳混入对账是同一族：
      // 语义两处实现 → 改了一处 → 那条通道静默失效，而静态守卫（只 grep 一处）全绿。
      // 现在两侧统一走 `recordFinished`（唯一实现，含错误码解析）。
      recordFinished(telemetry, rel, status, body, t0, isDeclaredEndpoint(rel, DECLARED_ENDPOINT_SET))
    }
    /**
     * BL-PERF-08：同源通道同样按方法分流缓存策略（与独立端口同口径）。
     * 收敛前无条件 `no-store` → 宿主面板每次切视图都全量重传 `/api/papers`（692 KB）。
     * 见下方独立端口分支的同款注释（两侧必须同源，否则只改一处等于白改）。
     */
    // BL-HOST-06：走共用纯函数（实时性端点 no-store，其余 GET 可缓存）——两侧同源
    res.setHeader('Cache-Control', cacheControlFor(rel, req.method))
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    // BL-UI-20：旧 SPA 已移除 → 根路径给机器可读的 JSON 指引（不是 404：服务是活的，只是没有 HTML 界面）
    if (rel === '/' || rel === '/index.html') {
      return finish(200, 'application/json; charset=utf-8', JSON.stringify(rootInfo()))
    }
    if (rel.startsWith('/api/')) {
      // 图片端点走二进制流（T-018），不进 JSON 链路
      if (rel === '/api/paper-img') { domains.paperApi.serveImage(params, res); return }
      if (rel === '/api/naoku-img') { domains.naokuApi.serveImage(params, res); return }
      if (rel === '/api/tuxing-img') { domains.tuxingApi.serveImage(params, res); return }
      // cycle-21（issue #1）：xingcezhenti 题库图（题目图/公式图）——中立占位 kgimg:// 的服务端
      if (rel === '/api/kg-img') { serveKgImage(params, res); return }
      void readBody(req).then(async ({ body, tooLarge }) => {
        if (tooLarge) { finish(413, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体超过 ' + KG_MAX_BODY_BYTES + ' 字节上限' })); return }
        try {
          const post = body ? JSON.parse(body) : {}
          finish(200, 'application/json; charset=utf-8', JSON.stringify(await handleApi(rel, params, post, req.method, wsRaw, 0)))
        } catch (e) {
          finish(500, 'application/json; charset=utf-8', JSON.stringify({ error: (e as Error).message }))
        }
      })
      return
    }
    finish(404, 'text/plain; charset=utf-8', 'Not found')
  }
  /**
   * ── 显式声明 `auth: 'required'`（cycle-39 · 市场评审 fkysly 的技术复核）──
   *
   * 评审意见（awesome-dsh-plugin PR #23115）：本插件通过
   * `webServer.register({ kind:'prefix', path, handler })` 注册路由，
   * 未声明准入策略，因此「移除 HTTP 路由风险披露」的做法不被接受。
   *
   * ── 官方语义（dsh-plugin-dev-kb · subsystems/web-server.md L57）──
   *   「匹配后，`auth` 直接或通过同步请求选择器解析为 anonymous、**required（默认）**
   *     或 deny。deny 直接返回 403；其余触发 webserver/authorize…」
   *
   * 也就是说：在 ≥0.2.2-rc.2 的宿主上不写 auth 也等价于 required。但**这条默认值是新引入的**——
   * `extra/upgrade-guide/v0.2.2-rc.2/connection-page-peer` 原文：
   *   「WebServer 注册新增 `auth: 'anonymous' | 'required' | 'deny'`…默认 required。
   *     **此前公开的 handler、resource、回退与 upgrade 需要显式声明匿名**」
   * 反向读这半句 = 在 0.2.2-rc.2 之前，未声明 auth 的路由是**公开（匿名）**的。
   *
   * 所以真实的兼容矩阵是：
   *   宿主 0.2.0-rc.2 ~ 0.2.2-rc.1 → 未声明 auth = 公开 → 任何人可调（披露属实）
   *   宿主 ≥0.2.2-rc.2            → 未声明 auth = required → 已受保护
   *
   * ── 修法（两条同时做，缺一不可）──
   *   ① 显式 `auth: 'required'`：让意图与宿主版本无关（旧宿主忽略未知键，不破坏；
   *      新宿主拿到的就是 required，而不是依赖某个版本的默认值）；
   *   ② `engines.dsh` 下界抬到 `>=0.2.3-alpha.1`：**不再声称支持「路由默认公开」的那几个版本**
   *      ——声明支持的版本必须与代码实际安全性一致，否则声明本身就是误导。
   *      上界保持开放（不写 `<0.4.0-0`，教训：未验证≠不兼容）。
   *
   * 注意 `connection.requestRejection` / `connection.admit` **不能**作为落点：
   * 官方 upgrade-guide（v0.2.2-rc.2）明确它们已被移除
   * （「Connection 移除 … `requestRejection`、`ConnectionRequestRejection`、
   *   `ConnectionAdmission` 与 `admitConnection`」），替代方案就是 `auth`。
   */
  return webServer.register({ kind: 'prefix', path: mountPath, handler, auth: 'required' })
}

function buildHttpServer(port: any) {
  const server = createServer((req, res) => {
    // 兼容性防线（R8）：畸形请求（非法 % 转义撞 URL/decodeURIComponent 等）必须
    // 在本回调内消化为 400 —— 独立端口没有宿主 webServer 的兜底，
    // 未捕获异常会直接击杀宿主进程（cycle-0 同族）。
    try {
      const t0 = Date.now()
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)
      // 独立端口也接受带挂载前缀（/kaogong/...）的路径：同源改写的图片 URL 在两种通道下通用
      const rawPath = url.pathname
      const path = rawPath.startsWith('/kaogong/') ? rawPath.slice('/kaogong'.length) : rawPath
      const params = url.searchParams
      const wsRaw = params.get('ws') || undefined

      /**
       * ── CORS 加固（cycle-68 · 市场评审指出的真实安全缺陷）──
       *
       * 原实现无条件 `Access-Control-Allow-Origin: *`，配合「只绑 127.0.0.1」看似安全，
       * 实际**本机任何网页**（用户浏览的任意站点）都能用 `fetch('http://127.0.0.1:8400/api/…')`
       * 读到本地库数据、甚至 POST /api/check 写进度 —— 上游 awesome-dsh-plugin 的条目里
       * 维护者就明确写了这一点（"Its HTTP routes have no DSH access check, so a web page
       * open in your browser could call them."）。
       *
       * 正解 = **回环来源才放行**（与「只绑 127.0.0.1」口径一致）：
       *   · 同源请求（浏览器导航/同源 fetch）不带 Origin 或带本机回环 Origin → 放行
       *   · 跨站 web 页面（Origin 是 https://evil.com）→ 不返回 CORS 头 → 浏览器读不到响应
       * 注意：CORS 只防「读响应」，防不住「写副作用」（POST 仍会到达服务端）。
       * 故同时对**变更类方法**做 Origin 校验：非法来源直接 403，不执行任何写操作。
       */
      const origin = String(req.headers.origin || '')
      /**
       * BL-SEC-04（sec-audit 实测）：**Origin 只放行本服务自己的端口**。
       *
       * 收敛前正则是 `…(:\d+)?$`——**任意 localhost 端口都放行**。
       * 实测：`Origin: http://localhost:3000` 的 GET 会被回显 ACAO（可读响应），
       * POST 也能写成功。这意味着用户本机**跑着任何别的 web 服务**（开发服务器、
       * 笔记本/编辑器内置预览、恶意 npm postinstall 起的服务）都能读写本插件的全部数据。
       * 现在：只认 `127.0.0.1:<本端口>` / `localhost:<本端口>` / `[::1]:<本端口>`，
       * 以及不带端口的形态（同源导航在 80/443 之外的等价表达，浏览器极少这样发）。
       */
      const selfPort = String(port || '')
      const loopbackRe = new RegExp('^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\])(?::' + selfPort + ')?$')
      const originOk = !origin || loopbackRe.test(origin)
      /**
       * BL-SEC-04：**Host 白名单**（防 DNS rebinding）。
       *
       * Origin 能挡「跨站页面发请求」，但挡不住 DNS rebinding：
       * 攻击者让 `evil.com` 先解析到自己的服务器、再改解析到 127.0.0.1，
       * 此时页面**同源**（Origin 是 evil.com），浏览器不会加 CORS 限制，
       * 而请求确实打到本机端口。实测收敛前 `Host: evil.com:8400` 返回 200 且带 `ACAO: null`。
       * 正解 = 校验 Host 头必须是本机回环（这是防 rebinding 的标准手段）：
       * rebinding 场景下 Host 仍是 `evil.com`，会被这里拒掉。
       */
      const host = String(req.headers.host || '')
      const hostOk = !host || new RegExp('^(127\\.0\\.0\\.1|localhost|\\[::1\\])(?::' + selfPort + ')?$').test(host)
      if (!hostOk) {
        res.setHeader('Cache-Control', 'no-store')
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: '拒绝非本机 Host（疑似 DNS rebinding）', host }))
        return
      }
      if (originOk) {
        // 回显具体来源而非 `*`：`*` 会让任何站点都能读；回显回环来源则只对同源生效
        res.setHeader('Access-Control-Allow-Origin', origin || 'null')
        res.setHeader('Vary', 'Origin')
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      /**
       * BL-PERF-08：**只读 GET 允许私有缓存，写请求仍 no-store**。
       *
       * 收敛前无条件 `no-store`，把「HTTP 缓存」整层关掉：`/api/papers`（692 KB）、
       * `/api/capabilities`、`/api/pool/health` 等几乎不变的只读响应每次全量重传。
       * 现在：GET → `private, max-age=30`（私有缓存 30s，够吸收一次页面内的重复取数，
       * 又短到用户改完数据刷新就能看到）；非 GET → `no-store`（写响应绝不可缓存）。
       * `private` 而非 `public`：响应含 per-ws 进度，不能被中间代理共享。
       */
      // BL-HOST-06：与同源通道共用 cacheControlFor（实时性端点 no-store）
      res.setHeader('Cache-Control', cacheControlFor(path, req.method))
      // 变更类请求的跨站拦截（CORS 管不住写副作用，必须服务端拒绝）
      if (!originOk && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: '拒绝跨站写请求（来源不被信任）', origin }))
        return
      }
      const finish = (status: any, type: any, body: any) => {
        sendBody(res, status, type, body, req)
        /**
         * BL-ERR-02：记账收敛到 `recordFinished`（与同源通道同一个实现）。
         *
         * 这里原本是本文件**唯一**正确记账的地方（带错误码），而生产主通道
         * （`attachWebRoute`）漏了同一件事——两处实现必然漂移，故合并为共用函数。
         * 语义不变：错误判定 = `status >= 400` ∨ 有业务错误码（后者由 recordFinished 解析）。
         */
        recordFinished(telemetry, path, status, body, t0, isDeclaredEndpoint(path, DECLARED_ENDPOINT_SET))
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); recordFinished(telemetry, path, 204, '', t0, true); return }
      // BL-UI-20：与同源通道同口径（两侧共用 rootInfo，避免「只改一处」）
      if (path === '/' || path === '/index.html') {
        return finish(200, 'application/json; charset=utf-8', JSON.stringify(rootInfo()))
      }
      if (path.startsWith('/api/')) {
        // 图片端点走二进制流（T-018），不进 JSON 链路
        if (path === '/api/paper-img') { domains.paperApi.serveImage(params, res); return }
        if (path === '/api/naoku-img') { domains.naokuApi.serveImage(params, res); return }
        if (path === '/api/tuxing-img') { domains.tuxingApi.serveImage(params, res); return }
        if (path === '/api/kg-img') { serveKgImage(params, res); return }
        void readBody(req).then(async ({ body, tooLarge }) => {
          if (tooLarge) { finish(413, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体超过 ' + KG_MAX_BODY_BYTES + ' 字节上限' })); return }
          try {
            const post = body ? JSON.parse(body) : {}
            const payload = await handleApi(path, params, post, req.method, wsRaw, port)
            // cycle-76 BL-ERR-01：状态码映射已外提为纯函数 `statusForPayload`
            //（读机器码优先、文案兜底；见该函数注释）
            const status = statusForPayload(payload)
            finish(status, 'application/json; charset=utf-8', JSON.stringify(payload))
          } catch (e) {
            finish(500, 'application/json; charset=utf-8', JSON.stringify({ error: (e as Error).message }))
          }
        })
        return
      }
      finish(404, 'text/plain; charset=utf-8', 'Not found')
    } catch {
      try { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('Bad request') } catch { /* 头已发出则放弃 */ }
    }
  })
  // socket 级错误兜底（客户端中途断开等）：绝不冒泡为 uncaughtException
  server.on('clientError', (err, socket) => { try { socket.destroy() } catch {} })
  return server
}
