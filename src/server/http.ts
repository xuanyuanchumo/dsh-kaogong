/**
 * server/http.js — HTTP 调度核心 · 装配层
 *
 * ── 本文件的**唯一职责**：装配 + 域链 ──
 *   它是「谁处理哪个路径」的唯一事实源，以及全部模块级单例（domains / aiBridge /
 *   kgCache / telemetry / repoManager）的持有者。**不实现任何端点**。
 *
 *   http.ts            域工厂 buildDomains / 换根 rebuildDomains / 域链 handleApi（本文件）
 *   httpCoreApi.ts     本层核心端点（status/questions/check/progress/search/graph/capabilities…）
 *   httpBootstrap.ts   进程引导（信标 adopt / 端口绑定 / 两条传输通道）
 *   httpTransport.ts   传输原语（cacheControlFor / readBody / sendBody / KG_* 常量）
 *   httpMedia.ts       二进制媒体（/api/*-img，四条安全判据）
 *   lifecycleLog.ts    生命周期环形日志（状态与读写它的代码同文件）
 *   graphSnapshot.ts   图谱快照（领域概念 + 缓存键口径同处一地）
 *   httpSupport.ts     HTTP 纯支撑（statusForPayload）
 *
 * ── 模块级可变状态全部留在本文件（纪律，不是偏好）──
 *   `domains` / `aiBridge` / `kgCache` / `telemetry` / `repoManager` 是随热重载换代重建的单例。
 *   它们与**读写自己的装配代码**同文件；需要它们的下游模块一律**注入 getter**
 *   （`configureXxx({ getDomains: () => domains, … })`），绝不反向 import http.ts——
 *   那会形成循环依赖、并在 bundle 场景绑死旧代闭包（R7 热重载竞态的同族）。
 *
 * ── 对外 API 一字不动 ──
 *   拆分是内部结构治理。本文件末尾的 `export { … } from './新模块.js'` 保证
 *   40+ 处消费方零改动；导出面由 `scripts/tmp-export-surface.mjs` 与 git HEAD 对账。
 *
 * 崩溃安全（cycle-0 事故复盘）：startServer async，listen 错误 Promise 受控回传；
 * 信标发现 app 自证身份，同应用实例 adopt 复用，非本应用占用自动换端口。
 */

import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CAPABILITIES,
} from '../shared/manifest.js'
import { REPOS } from '../adapters/repoData.js'
import { makeWsStore } from './ws.js'
import { makeSrsApi, srsHooks } from './srs.js'
import { makeDataApi, makeStudyPlan } from './dataApi.js'
import { makePaperApi } from './paperApi.js'
import { makeNaokuApi } from './naokuApi.js'
import { makeTuxingApi } from './tuxingApi.js'
import { resetTuxing } from '../adapters/tuxing.js'
import { makePoolTuxingReader } from './poolTuxing.js'
import { resetGateState } from './dataGate.js'
import { makeMethodologyApi, resetMethodologyIndex } from './methodologyApi.js'
import { resolveReposRoot, USER_DATA_ROOT, PROGRESS_DIR_USER, migratePkgData } from './dataRoot.js'
import { makeRepoManager } from './repoManager.js'
import { makeHistoryApi } from './historyApi.js'
import { makePoolApi } from './poolApi.js'
import { createTelemetry } from './telemetry.js'
import { initPoolDb, resetPoolDb, invalidateStatsCacheFor, runModuleBackfill } from '../adapters/poolDb.js'
import { createCache } from './cache.js'
import { bindCache, emitDataChanged, subscribeDataEvents } from './dataEvents.js'
import { createSearchRegistry } from './searchRegistry.js'
import { resetPaperIndex } from '../adapters/paperData.js'
import { configureLifecycleLog, flushLifecycle, logLifecycle, lifecycleSnapshot, readLifecycleEvents } from './lifecycleLog.js'
import { configureGraphSnapshot, graphSnapshot } from './graphSnapshot.js'
import { graphQuery } from './graphQuery.js'
import { configureCoreApi, coreApi, makeImgSearchDomain } from './httpCoreApi.js'
import { configureHttpBootstrap, attachWebRoute, startServer } from './httpBootstrap.js'
import { activateHttpRuntime, disposeHttpRuntime, currentHttpGeneration, isHttpDisposed } from './httpRuntimeState.js'
import {
  KG_GZIP_MIN_BYTES, KG_MAX_BODY_BYTES, cacheControlFor, readBody, sendBody,
} from './httpTransport.js'
import { configureHttpMedia, normalizeKgImageRel } from './httpMedia.js'
// cycle-76 BL-ERR-01：统一错误码（三层共用，零依赖；error 文案保持不变）
import { errFields } from '../shared/errors.js'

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
/** AUDIT-04：库启动串行队列 + 已触发启动的代次（防旧代迟到复活；每代只启动一次） */
let poolBootTail: Promise<void> = Promise.resolve()
let bootGeneration = -1

/** 串行化的库启动：每代先检查自己是否仍有效，迟到完成自行关闭 */
function bootPoolDb(root: string, epoch: number, onDataChanged: (entity: string, reason: string) => void): void {
  bootGeneration = epoch
  const run = async () => {
    if (isHttpDisposed() || epoch !== currentHttpGeneration()) return
    const ok = await initPoolDb(DATA_DIR)
    // 卸载发生在 initPoolDb 途中：open 的迟到结果立刻关掉；串行队列保证新代随后重新打开
    if (isHttpDisposed() || epoch !== currentHttpGeneration()) { try { resetPoolDb() } catch {} ; return }
    if (ok) await runModuleBackfill(DATA_DIR, { onDataChanged, repoRoot: root })
  }
  poolBootTail = poolBootTail.then(run, run).catch(() => {})
}

/**
 * AUDIT-04：新代挂载入口（host.apply 调用）。重新激活运行时并按当前代次重新打开统一库；
 * 同一代重复调用不重复启动；卸载后同模块实例热挂载也能恢复。
 */
export function reviveHttpPool(): void {
  activateHttpRuntime()
  getRepoRoot()
  const epoch = currentHttpGeneration()
  if (bootGeneration !== epoch) bootPoolDb(domains.root, epoch, (e, r) => emitDataChanged(e as any, r))
}

/** 当前代次（测试/生命周期观测用） */
export function httpBootStatus(): { disposed: boolean, generation: number } {
  return { disposed: isHttpDisposed(), generation: currentHttpGeneration() }
}

/** 卸载清理：先标记已卸载（阻断迟到启动），再作废代次并关闭统一库 */
export function cleanupHttpRuntime(): void {
  disposeHttpRuntime()
  try { resetPoolDb() } catch {}
  try { resetPaperIndex() } catch {}
}

/** 立即激活新代并返回其代次（host 新代 apply 时调用，令旧代迟到回调/启动失效） */
export function beginHttpGeneration(): number {
  activateHttpRuntime()
  // 同模块实例热重载：上一次卸载已 dispose → activate 会换代；若未卸载则强制换代（新 apply 即新代）
  disposeHttpRuntime()
  activateHttpRuntime()
  return currentHttpGeneration()
}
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
  // AUDIT-04：不再让旧代在 resetPoolDb 后复活连接或开回填（由 bootPoolDb 串行守卫）
  bootPoolDb(root, currentHttpGeneration(), (e, r) => emitDataChanged(e as any, r))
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

// ══ 生命周期日志（环形 300 行）：状态与读写它的代码同文件，故整块在 lifecycleLog.ts ══
configureLifecycleLog(DATA_DIR, LIFECYCLE_FILE)
/**
 * 报送方零改动：既有消费方（host 生命周期、smoke 守卫）从 http.ts 取这四个符号。
 * 这里是**再导出**而不是重新实现——状态必须与读写它的函数同文件（lifecycleLog.ts）。
 */
export { flushLifecycle, logLifecycle, readLifecycleEvents, lifecycleSnapshot }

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

/**
 * 依赖注入接线（模块装配期一次；热重载新代各自用当前代单例重新配置）。
 *
 * 为什么是 getter 而不是传值：`domains` 会被 `rebuildDomains()` **整体替换**
 * （换数据根），传值会让下游模块永远盯着已经作废的那一代。
 */
configureGraphSnapshot({
  getDomains: () => domains,
  cache: kgCache,
  telemetry,
  bootTs: BOOT_TS,
})
configureHttpMedia({ getRepoRoot })
configureCoreApi({
  getDomains: () => domains,
  cache: kgCache,
  telemetry,
  bootTs: BOOT_TS,
  appName: APP_NAME,
  migration: MIGRATION,
  graphSnapshot,
  graphQuery: (p, q, ws) => graphQuery(p, q, ws, graphSnapshot),
  lifecycleSnapshot,
  srsHooks,
})
configureHttpBootstrap({
  getDomains: () => domains,
  setAiBridge,
  getAiBridge: () => aiBridge,
  telemetry,
  declaredEndpointSet: DECLARED_ENDPOINT_SET,
  dataDir: DATA_DIR,
  runtimeFile: RUNTIME_FILE,
  appName: APP_NAME,
  bootTs: BOOT_TS,
  rootInfo: () => rootInfo(),
  handleApi: (p, q, b, m, ws, port) => handleApi(p, q, b, m, ws, port),
  logLifecycle,
  getRepoRoot,
})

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
      handle: (p, q, b, m, ws) => makeImgSearchDomain(aiBridge, domains).handle(p, q, b, m, ws),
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

// ══ 对外 API 再导出（拆分不改对外面：消费方 40+ 处零改动）══
export { KG_GZIP_MIN_BYTES, KG_MAX_BODY_BYTES, cacheControlFor, readBody, sendBody }
export { startServer, attachWebRoute }
// AUDIT-03：kg-img 路径归一纯函数（跨平台守卫直测；跨端同源）
export { normalizeKgImageRel }
