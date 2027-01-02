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
import { makeRepoManager, resetGitProbe } from './repoManager.js'
import { makeHistoryApi } from './historyApi.js'
import { makePoolApi } from './poolApi.js'
import { createTelemetry } from './telemetry.js'
import { initPoolDb, resetPoolDb, invalidateStatsCacheFor, runModuleBackfill, poolDbStatus, poolDb as poolDbHandle, createWriteOwner, revokeWriteOwner, drainOwnedWrites, discardOwnedWrites } from '../adapters/poolDb.js'
import { createCache } from './cache.js'
import { bindCache, emitDataChanged, resetDataEvents, subscribeDataEvents } from './dataEvents.js'
import { createSearchRegistry } from './searchRegistry.js'
import { resetPaperIndex, stopPaperPrewarm } from '../adapters/paperData.js'
import { configureLifecycleLog, flushLifecycle, logLifecycle, lifecycleSnapshot, readLifecycleEvents } from './lifecycleLog.js'
import { configureGraphSnapshot, graphSnapshot } from './graphSnapshot.js'
import { graphQuery } from './graphQuery.js'
import { configureCoreApi, coreApi, makeImgSearchDomain } from './httpCoreApi.js'
import { configureHttpBootstrap, attachWebRoute as attachBootstrapWebRoute, startServer as startBootstrapServer } from './httpBootstrap.js'
import {
  KG_GZIP_MIN_BYTES, KG_MAX_BODY_BYTES, cacheControlFor, readBody, sendBody,
} from './httpTransport.js'
import { configureHttpMedia, normalizeKgImageRel } from './httpMedia.js'
// cycle-76 BL-ERR-01：统一错误码（三层共用，零依赖；error 文案保持不变）
import { errFields } from '../shared/errors.js'
import { retireDataGate } from './dataRetirement.js'
import { prewarmPoolSnapshot, stopPoolSnapshotWarm } from './poolSnapshot.js'
import { makeImageBackfill } from './poolImageBackfill.js'
import { currentGateEpoch } from './dataGate.js'
import { writeQueueSnapshot } from '../adapters/poolDb.js'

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
// bootTs 是本代挂载起点；runtime 信标、状态 uptime 与遥测共用同一个可替换时钟。
/**
 * 进程级迁移报告（仅在显式激活时执行一次；/api/data-location 透出）。
 * 模块导入必须是惰性的：它不得解析/建表/迁移/写日志，尤其不能因探针误导入而触碰默认真实数据根。
 */
let MIGRATION: any = null
let runtimeInitialized = false

// ══ cycle-16 数据根动态化：域装配工厂（一键式安装的架构基座）══
// npm/GitHub 安装态下题库数据不在包内；数据根 = env KG_REPOS_DIR > data/repos-config.json
// > 开发态上级目录（含任一登记仓库）> 托管默认 data/repos/。
// 数据根变更（换根/安装/删除）→ rebuildDomains()：域工厂重建 + 缓存失效，各域文件零改动。
let domains: any = null
/** 本代资源的生命周期令牌与 HTTP 收尾器（模块重新求值即新代，仍存活性由 shutdown 释放）。 */
let activeScope = new AbortController()
interface OwnedTransport { shutdown: (graceMs: number) => Promise<{ closed: boolean, timedOut: boolean, alreadyClosed?: boolean }>, retired?: boolean }
/** HTTP 的生命周期是插件 fiber，而不是数据根。换根不能丢失这些所有权，最终卸载必须关闭全部自建端口。 */
const transports = new Set<OwnedTransport>()
let activeOwner: symbol | null = createWriteOwner()
const signalGateEpoch = new WeakMap<AbortSignal, number>()
const activeRouteDrains = new Set<() => Promise<boolean>>()
let disposedGeneration = false
const liveDispatchers = new Set<AbortSignal>()
const signalRoutes = new WeakMap<AbortSignal, any[]>()
/**
 * 阶段 4（issue #4）：宿主 AI 能力桥。由 startServer/attachWebRoute 的 options 注入，
 * 本模块闭包持有（本代 fiber 一致）；server 层不 import 任何宿主包（依赖反转）。
 */
let aiBridge: any = null
// 允许 bridge=null：热重载新代无 AI 能力时必须清空，否则残留旧代闭包（R7 同族）
function setAiBridge(bridge: any) { aiBridge = bridge || null; if (domains) domains.aiBridge = aiBridge }
/** 统一缓存实例（进程内；换根时按域失效，不跨 fiber 共享可变状态——R7） */
const kgCache = createCache()
function buildDomains(root: string, ownedSignal: AbortSignal = activeScope.signal, owner: symbol | null = activeOwner) {
  // 同模块实例成功 shutdown 后再挂载：先确保缓存门面绑定/本地快照订阅已重新武装
  // （resetDataEvents 在收尾时清空过；订阅按 name 幂等，不会跨代累积）。
  wireDataEvents()
  signalGateEpoch.set(ownedSignal, currentGateEpoch())
  const d: any = { root, writeOwner: owner }
  const store = makeWsStore(PROGRESS_DIR, () => d.writeOwner)
  // 同模块实例重挂在已有数据根时复用主连接；上一代已明确 reset，不能沿用失败的打开标记。
  if (poolDbStatus().failed) { try { resetPoolDb() } catch { /* 仍由 initPoolDb 的降级处理 */ } }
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
  // dataCtx 保持既有数据根字段；只给 paperApi 注入显式当前连接/路径访问器（不扩散到通用域上下文）。
  const dataCtx = { repoRoot: root, dataDir: DATA_DIR }
  Object.assign(d, {
    store,
    dataCtx,
    srsApi: makeSrsApi({ repoRoot: root, store, pool: poolApi }),
    // cycle-60 R9：方法论参考走 knowledge 表（v9 起无 md 回落——域未就绪时按需摄入）
    dataApi: makeDataApi({ repoRoot: root, planFile: PLAN_FILE, dataCtx }),
    // v9：真题卷唯一读路径 = 统一池（paper/paper_material/question 卷级列）
    paperApi: makePaperApi({ repoRoot: root, store, dataCtx, cache: kgCache, getDb: () => poolDbStatus().ready ? poolDbHandle() : null, getDbPath: () => String(poolDbStatus().path || '') }),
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
    historyApi: makeHistoryApi({ store, repoRoot: root, dataCtx, readHistorySearch: (args) => poolApi.historySearchAsync(args) }),
    poolApi,
    studyPlan: makeStudyPlan(PLAN_FILE),
  })
  // cycle-60 统一检索层：注册表随域工厂重建（换根无跨代状态残留——R7）；
  // provider id/label 从 manifest 端点声明派生（单一事实源），五 provider 全委托既有域函数零算法复制。
  const searchRegistry = createSearchRegistry(CAPABILITIES.endpoints as any, d as any)
  searchRegistry.registerBuiltins()
  ;(d as any).searchRegistry = searchRegistry
  d.maintenance = () => {
    const queue = writeQueueSnapshot()
    const rebuild = poolApi.cancelActive()
    const catchingUp = activeScope.signal === ownedSignal && !disposedGeneration
    return {
      accepting: !ownedSignal.aborted && !disposedGeneration && catchingUp,
      writeQueuePending: queue.depth,
      rebuild,
      tasksPending: Number(catchingUp) + (rebuild.active ? 1 : 0),
      note: catchupReport ? { status: catchupReport.status || (catchupReport.ok === false ? 'failed' : catchupReport.placeholder ? 'completed' : 'running'), reason: String(catchupReport.reason || '').slice(0, 120) } : null,
    }
  }
  // cycle-61 v9：**不再预先打开 .naoku.db**（运行期零外源直读）。
  // 它只在 ingestNaokuSource（适配层）内部按需以只读方式打开。
  /**
   * 统一库惰性打开（失败只降级——域内诚实报「未就绪」，绝不崩宿主）。
   * cycle-75 BL-MOD-01：打开成功后顺带跑**存量「行测」桶 → 六模块**的一次性幂等回填
   * （`runModuleBackfill` 内部先查快路径：库里没有「行测」桶即秒回，不加载卷解析器）。
   * 回填**尽力而为**：失败静默降级（白盒 `/api/pool/migration` 可查状态），不阻塞启动。
   */
  let catchupReport: any = null
  d.imageBackfill = null
  d.imageBackfillReport = null
  d.aiBridge = aiBridge
  if (ownedSignal.aborted) return d
  initPoolDb(DATA_DIR)
    .then(async (ok) => {
      if (!ok) { catchupReport = { status: 'skipped', reason: '数据库打开失败' }; return null }
      if (ownedSignal.aborted || activeScope.signal !== ownedSignal || disposedGeneration) return null
      const r = await runModuleBackfill(DATA_DIR, { onDataChanged: (e, r) => { if (activeScope.signal === ownedSignal && !disposedGeneration) emitDataChanged(e as any, r) }, repoRoot: root, signal: ownedSignal })
      catchupReport = r || { status: 'failed', reason: '回填无报告' }
      // 重统计预热在只读 worker 内完成：把首个统一题库/白盒冷请求的数秒等待挪出 Host 主线程。
      if (activeScope.signal === ownedSignal && !disposedGeneration) prewarmPoolSnapshot(DATA_DIR)
      // 仅对已存在数据根的旧库补一次图片标志（重启后 migration 幂等跳过）；在独立维护 worker 写，绝不占主线程。
      if (activeScope.signal === ownedSignal && !disposedGeneration) {
        const jobs = makeImageBackfill({
          getDb: () => poolDbStatus().ready ? poolDbHandle() : null,
          getDbPath: () => String(poolDbStatus().path || ''),
          onCommitted: (result) => {
            if (activeScope.signal !== ownedSignal || disposedGeneration) return
            invalidateStatsCacheFor('question')
            emitDataChanged('question', 'image-evidence:backfill')
            if (d.imageBackfill === jobs) d.imageBackfillReport = result
          },
        })
        d.imageBackfill = jobs
        void jobs.start().then((res) => {
          if (d.imageBackfill !== jobs) return
          if (!res.ok) d.imageBackfillReport = { status: 'skipped-or-failed', reason: res.error || '' }
        }).catch(() => {})
      }
      return r
    }).catch((e) => { catchupReport = { status: 'failed', reason: String(e?.message || e) } })
  return d
}
/**
 * 显式启动闸：导入只定义装配，不触发磁盘/数据库/后台 worker。
 * 只有 beginMount、startServer、attachWebRoute（及显式 getRepoRoot）才允许激活。
 * 激活前不安排任何维护/预热；异步初始化由 buildDomains 自己的受管链路负责。
 */
function ensureRuntimeInitialized(): void {
  if (runtimeInitialized) return
  runtimeInitialized = true
  try {
    MIGRATION = migratePkgData()
    // 文件日志 sink 也延后到显式激活：只导入/清理不得创建真实根或将日志写盘。
    configureLifecycleLog(DATA_DIR, LIFECYCLE_FILE)
    getRepoRoot()
  } catch (e) {
    // 初始化失败不留下“已激活但无域”的假就绪：允许后续显式入口重新尝试，导入本身仍不抛出副作用。
    runtimeInitialized = false
    throw e
  }
}
export function getRepoRoot(): string {
  ensureRuntimeInitialized()
  if (!domains) domains = buildDomains(resolveReposRoot(Object.keys(REPOS)).root)
  return domains.root
}
/** 对外 bootstrap 入口保留同名导出，但先经过显式激活闸；原始实现仍由 httpBootstrap 拥有。 */
export const startServer = async (preferredPort = 8400, options: any = {}) => {
  ensureRuntimeInitialized()
  return await startBootstrapServer(preferredPort, options)
}
export const attachWebRoute = (webServer: any, mountPath = '/kaogong', options: any = {}) => {
  ensureRuntimeInitialized()
  return attachBootstrapWebRoute(webServer, mountPath, options)
}
/** 数据根变更后重建（repoManager 回调；graphCache 一并作废） */
function rebuildDomains() {
  const next = resolveReposRoot(Object.keys(REPOS)).root
  const changed = !domains || domains.root !== next
  if (changed) {
    // 先发取消并启动旧代收尾；新代使用新域名工厂，不把旧代引用交给新代。
    const oldScope = activeScope
    const oldDomains = domains
    const oldOwner = activeOwner
    activeScope = new AbortController()
    activeOwner = createWriteOwner()
    try { resetGateState() } catch { /* 冷却清除失败只延长重建，不阻断换根 */ }
    // 换根先显式作废旧代令牌：retireGeneration 看到 activeScope 已换代，不能替旧 signal 兜底 abort。
    try { oldScope.abort(new DOMException('数据根更新', 'AbortError')) } catch { /* 已取消 */ }
    void retireGeneration(oldScope.signal, BG_WAIT_MS, oldDomains, false, oldOwner)
  }
  if (changed) {
    domains = buildDomains(next, activeScope.signal, activeOwner)
    resetPaperIndex()
    // 若旧代仍为同步测试在途，resetPoolDb 的代际保护会拒绝晚到的 open；
    // 普通热切换由 retireCurrent().finally 再关一次，确保排空后才释放连接。
    invalidateStatsCacheFor('all')
    // cycle-61 v9：数据门状态（单飞/冷却）随换根清空——否则旧根的「源不可用」冷却会阻塞新根摄入
    // v9：换根 = 全部内容型缓存的前提都变了（root 进键，但快照/派生域仍需显式清）
    kgCache.invalidate({ domain: 'graph' })
    kgCache.invalidate({ domain: 'tuxing' })
    kgCache.invalidate({ domain: 'stats' })
    kgCache.invalidate({ domain: 'search' })
    kgCache.invalidate({ domain: 'domains' })
    kgCache.invalidate({ domain: 'paperIndex' })
    resetTuxing()
  } else if (domains) {
    // 同根刷新（mirror 等配置保存）不得替换域工厂实例：旧代受管 worker/回填仍归原
    // owner 管理，替换引用会让 shutdown 漏掉它们并产生第二代回填线程。
    // getRepoRoot() 已动态读取最新配置；repoManager/后续作业按需读取新配置，无需重建域。
  } else {
    domains = buildDomains(next, activeScope.signal, activeOwner)
  }
  return { root: next, changed }
}
const repoManager = makeRepoManager({ getRoot: getRepoRoot, onRootChanged: rebuildDomains })
let bootTs = Date.now()
let generationMounted = false
/** 由 Host apply 在启动资源前调用；超时/已活动的代不可重置，彻底收尾后才允许下一次挂载。 */
export function beginMount(startedAt = Date.now()): void {
  if (disposedGeneration || generationMounted) return
  // 由 Host 显式挂载才激活数据根与维护；裸 import 不再在建表/迁移前抢跑。
  ensureRuntimeInitialized()
  generationMounted = true
  bootTs = startedAt
}

/**
 * v9：缓存门面绑定 + 本地快照清理器注册（模块装配期一次）。
 *
 * 为什么订阅者是「本地快照」而不是缓存门面自己：
 *   有些快照藏在模块内部（methodologyApi 的 idxSlot / dataApi 的模块分布 / poolDb 的
 *   statsCache），它们不是门面持有时序的对象，只能由宿主模块自己清。
 *   统一事件总线让「谁缓存谁负责清」成为契约，而不是靠人记住每个写入点补一行。
 */
function wireDataEvents(): void {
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
}
wireDataEvents()

// ══ 生命周期日志（环形 300 行）：状态与读写它的代码同文件，故整块在 lifecycleLog.ts ══
// configureLifecycleLog 在 ensureRuntimeInitialized 中显式激活：导入仅保留内存空环，不开真实文件。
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
  bootTs: () => bootTs,
})
configureHttpMedia({ getRepoRoot })
configureCoreApi({
  getDomains: () => domains,
  cache: kgCache,
  telemetry,
  bootTs: () => bootTs,
  appName: APP_NAME,
  // 惰性求值：模块导入时 MIGRATION 尚未执行（避免 mere import 写真实根），激活后透出真实报告。
  get migration() { return MIGRATION },
  graphSnapshot,
  graphQuery: (p, q, ws) => graphQuery(p, q, ws, graphSnapshot),
  lifecycleSnapshot,
  srsHooks,
  runtimeControl: () => domains?.maintenance?.() || null,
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
  bootTs: () => bootTs,
  rootInfo: () => rootInfo(),
  handleApi: (p, q, b, m, ws, port) => handleApi(p, q, b, m, ws, port),
  logLifecycle,
  getRepoRoot,
  onServer: (s) => { if (!disposedGeneration) transports.add(s) },
  onRouteDrain: (drain) => {
    if (disposedGeneration) return
    activeRouteDrains.add(drain)
    return () => { activeRouteDrains.delete(drain) }
  },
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
      handle: (p, q, b, m, ws) => makeImgSearchDomain(aiBridge, domains, activeScope.signal).handle(p, q, b, m, ws),
    },
  )
}

async function handleApi(path: any, params: any, post: any, method: any, wsRaw: any, port: any) {
  const generation = activeScope.signal
  if (disposedGeneration || generation.aborted) return { error: '插件正在更新，请稍后重试', retryable: true }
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
  let routes = signalRoutes.get(generation)
  if (!routes) {
    if (!API_DOMAINS.length) registerApiDomains()
    routes = API_DOMAINS.slice()
    signalRoutes.set(generation, routes)
    liveDispatchers.add(generation)
    generation.addEventListener('abort', () => {
      liveDispatchers.delete(generation)
      logLifecycle('cleanup-start', { reason: 'generation-abort' })
    }, { once: true })
  }
  for (const d of routes) {
    // 逐域 await：异步域（dataGate 按需摄入）必须被解析后再判 undefined
    if (generation.aborted || activeScope.signal !== generation || disposedGeneration) return { error: '插件正在更新，请稍后重试', retryable: true }
    const r = await d.handle(path, params, post, method, wsRaw)
    if (r !== undefined) return r
  }
  if (generation.aborted || activeScope.signal !== generation || disposedGeneration) return { error: '插件正在更新，请稍后重试', retryable: true }
  return await coreApi(path, params, post, method, wsRaw, port)
}

/** 每代只收尾一次；并发/重复的 shutdown 共享同一个 Promise，不双关句柄、不累计等待。 */
const retirementTasks = new WeakMap<AbortSignal, { recycle: boolean, promise: Promise<{ timedOut: boolean, components: string[] }> }>()
const BG_WAIT_MS = 1200
function retireGeneration(signal: AbortSignal, graceMs = BG_WAIT_MS, oldDomains: any = domains, recycle = false, owner: symbol | null = activeOwner): Promise<{ timedOut: boolean, components: string[] }> {
  revokeWriteOwner(owner)
  const prior = retirementTasks.get(signal)
  if (prior) {
    if (recycle && !prior.recycle) {
      // 换根在途时先做资源回收，再关数据库；不重复取消/清理上一轮。
      return prior.promise.then(async (first) => {
        if (first.timedOut) return first
        let timedOut: boolean = first.timedOut
        const flushed = await drainOwnedWrites(owner, 0)
        if (!flushed.drained) { discardOwnedWrites(owner); timedOut = true }
        try { resetPoolDb() } catch { timedOut = true }
        try { resetGitProbe() } catch { /* 可重建 */ }
        try { resetPaperIndex() } catch { timedOut = true }
        try { resetMethodologyIndex() } catch { timedOut = true }
        try { resetDataEvents() } catch { timedOut = true }
        try { resetGateState() } catch { timedOut = true }
        try { flushLifecycle(true) } catch { timedOut = true }
        prior.recycle = true
        return { timedOut, components: first.components }
      })
    }
    return prior.promise
  }
  const task = (async () => {
    const deadline = Date.now() + Math.max(0, graceMs)
    const left = () => Math.max(0, deadline - Date.now())
    let timedOut = false
    const components: string[] = []
    // 取消独立后台任务先发信号，再并行等：总预算不随任务数量线性膨胀。
    // 根切换由调用方在换代时复位 gate；旧代收尾不得清掉新代正在进行的摄入。
    if (activeScope.signal === signal) {
      try { resetGateState() } catch { timedOut = true }
    }
    if (!signal.aborted) {
      // 新代有自己的 activeScope；这里只作废旧代令牌，不主动切换当前代。
      if (activeScope.signal === signal) activeScope.abort(new DOMException('插件卸载/数据根更新', 'AbortError'))
    }
    const routes = recycle ? [...activeRouteDrains] : []
    if (recycle) activeRouteDrains.clear()
    const servers = recycle ? [...transports] : []
    const background: Array<{ name: string; stop: () => Promise<unknown> }> = [
      { name: 'route', stop: async () => {
        let ok = true
        for (const drain of routes) {
          const before = Date.now()
          if (!await drain()) ok = false
          if (Date.now() - before > left()) ok = false
        }
        return ok
      } },
      { name: 'server', stop: async () => {
        let ok = true
        for (const server of servers) {
          const before = Date.now()
          const r = await server.shutdown(left())
          // 超时后追加强制关闭窗口内复活的句柄不算本轮预算内收敛。
          if (r.timedOut || Date.now() - before > left()) ok = false
          if (r.closed) transports.delete(server)
        }
        return ok
      } },
      { name: 'rebuild/bridge', stop: async () => {
        // aiBridge 属于 Host fiber，不随数据根换代退役；换根时只关旧域池资源，
        // 最终卸载（recycle=true）才关闭共享 AI 桥，避免中止正在进行的图片识别。
        const [pool, bridge] = await Promise.allSettled([
          oldDomains?.poolApi?.close?.(left()),
          recycle ? oldDomains?.aiBridge?.close?.() : Promise.resolve({ timedOut: false }),
        ])
        return pool.status === 'fulfilled' && !pool.value?.timedOut && bridge.status === 'fulfilled' && !bridge.value?.timedOut
      } },
      { name: 'domain-ingest', stop: async () => await retireDataGate(left(), signalGateEpoch.get(signal)) },
      { name: 'topics-read', stop: async () => {
        const r = oldDomains?.paperApi?.closeTopics ? await oldDomains.paperApi.closeTopics(Math.min(left(), 250)) : true
        return !!r
      } },
      { name: 'paper-prewarm', stop: async () => await stopPaperPrewarm(Math.min(left(), 300)) },
      { name: 'pool-snapshot', stop: async () => await stopPoolSnapshotWarm(Math.min(left(), 300)) },
    { name: 'image-backfill', stop: async () => {
      const jobs = oldDomains?.imageBackfill
      if (!jobs) return true
      const r = await jobs.stop(Math.min(left(), 250))
      return !r.timedOut
    } },
      ...(recycle ? [{ name: 'git', stop: async () => !!(await repoManager.close(left())).closed }] : []),
    ]
    // 写队列必须与后台取消并行排空：若等所有组件耗尽预算后才开始，用户落盘会只剩零预算。
    const writeFlush = drainOwnedWrites(owner, left())
    try {
      for (const s of liveDispatchers) if (s.aborted) liveDispatchers.delete(s)
    } catch { /* 收尾仍继续 */ }
    const results = await Promise.allSettled(background.map(async (job) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        return await Promise.race([
          job.stop(),
          new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), left()) }),
        ])
      } finally { if (timer) clearTimeout(timer) }
    }))
    for (let i = 0; i < results.length; i++) {
      if (results[i].status === 'rejected' || (results[i].status === 'fulfilled' && !(results[i] as any).value)) {
        timedOut = true; logLifecycle('cleanup-timeout', { component: background[i].name })
        components.push(background[i].name)
      }
    }
    // 写队列中的用户态镜像优先自然完成；超出预算才取消剩余任务并计数。
    const flushed = await writeFlush
    if (!flushed.drained) { discardOwnedWrites(owner); timedOut = true; logLifecycle('cleanup-timeout', { component: 'write-queue' }); components.push('write-queue') }
    if (recycle && activeScope.signal === signal) {
      try { resetPoolDb() } catch { timedOut = true }
      // 释放进程级探测缓存：否则新代会在旧实例已关闭后继续复用失败的 gitProbe。
      try { resetGitProbe() } catch { /* 探测缓存可重建 */ }
      try { resetPaperIndex() } catch { timedOut = true }
      try { resetMethodologyIndex() } catch { timedOut = true }
      try { resetDataEvents() } catch { timedOut = true }
      try { resetGateState() } catch { timedOut = true }
    }
    logLifecycle('plugin-cleanup', { completed: !timedOut, elapsedMs: Math.max(0, graceMs - left()) })
    // 未显式激活时 lifecycle sink 未配置：清理只记内存，不得因关闭探针反而创建/写默认真实根。
    if (runtimeInitialized) try { flushLifecycle(true) } catch { timedOut = true }
    return { timedOut, components }
  })()
  retirementTasks.set(signal, { recycle, promise: task })
  return task
}

/** 宿主卸载：先禁止新工作，再等待本代 HTTP、worker、写入队列、数据库和缓存释放。幂等。 */
let shutdownTask: Promise<{ timedOut: boolean, components: string[] }> | null = null
export async function shutdown(graceMs = 1500): Promise<{ timedOut: boolean, alreadyDisposed: boolean, components: string[] }> {
  // shutdown 只回收已经存在的资源，不调用 ensureRuntimeInitialized，不创建/迁移真实根。
  // 不能因 HTTP 未激活就跳过收尾：直调 initPoolDb/handlePoolRebuild 的同模块资源仍由本进程拥有
  // （HOST-CLEANUP-01）；只 close 已有连接并写内存环形日志，纯导入后调用不会落盘。
  if (disposedGeneration) {
    const r = shutdownTask ? await shutdownTask : { timedOut: false, components: [] }
    return { ...r, alreadyDisposed: true }
  }
  disposedGeneration = true
  const scope = activeScope
  const owner = activeOwner
  shutdownTask = retireGeneration(scope.signal, graceMs, domains, true, owner)
  const r = await shutdownTask
  // 超时不是已回收：保持隔离与卸下态，不武装可接收流量的新一代；再次 shutdown 报同一报告。
  if (r.timedOut) {
    logLifecycle('cleanup-blocked', { components: r.components })
    return { ...r, alreadyDisposed: false }
  }
  // 只有确认旧代所有组件在截止线内释放才为再次挂载复位。实际 worker/进程树的硬终止均可等，
  // 超时分支永不把未退出任务与新代混用；下一代 gc 清空 WeakMap yield 前代不可恢复。
  transports.clear()
  domains = null
  aiBridge = null
  API_DOMAINS.length = 0
  activeScope = new AbortController()
  activeOwner = createWriteOwner()
  generationMounted = false
  try { repoManager.reopen?.() } catch { /* 下一代作业准入恢复失败将报业务错误 */ }
  try { logLifecycle('plugin-reopen', { version: CAPABILITIES.plugin.version }) } catch { /* 审计尽力而为 */ }
  shutdownTask = Promise.resolve(r)
  disposedGeneration = false
  return { ...r, alreadyDisposed: false }
}

// ══ 对外 API 再导出（拆分不改对外面：消费方 40+ 处零改动）══
export { KG_GZIP_MIN_BYTES, KG_MAX_BODY_BYTES, cacheControlFor, readBody, sendBody }
// startServer / attachWebRoute 已在上方以同名的显式激活包装导出；不再绕过激活闸直出。
// AUDIT-03：kg-img 路径归一纯函数（跨平台守卫直测；跨端同源）
export { normalizeKgImageRel }
