/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

// cycle-49 内核收敛：PageRank 幂迭代收口到 shared/kernel.ts。
// 服务端（本文件）iter=40 与客户端 graph-analytics.ts iter=24 的漂移根治——
// 两侧统一走同一实现，默认迭代数由 kernel 的 KG_PAGERANK_ITER 单一事实源决定。
import { pageRank as kernelPageRank } from './kernel.js'
// cycle-73 BL-API-13：模块清单唯一事实源（CAPABILITIES.modules 从它派生）
import { xingceModules } from './modules.js'
export const pageRank: typeof kernelPageRank = kernelPageRank

/**
 * manifest.js — 能力注册清单（单一事实源）+ 图算法
 *
 * 白盒透明化核心：声明插件全部能力的「注册 → 生产 → 消费」映射，
 * server / host 工具 / client 视图三方共用，供 /api/capabilities 与
 * /api/graph 输出连通性分析（孤儿检测、PageRank 中心性、健康度评分）。
 *
 * 数据结构与算法：
 *  - 有向图 G=(V,E)，边类型 contains/produces/consumes/registers
 *  - PageRank 幂迭代 (d=0.85, iter=40, ε=1e-6)：节点重要性
 *  - 图密度 ρ = |E| / (|V|·(|V|-1))：连通紧密度
 *  - 连通分量（弱连通, Union-Find）：孤岛检测
 *  - 健康度 H = Σ wᵢ·mᵢ（加权几何平均→算术平均，可解释）
 */

// ── 能力清单（与 index.js / client.js / ui 实际注册保持同步）──
/**
 * consumer 词表分层（cycle-79 · BL-API-17 延伸）——**单一事实源**。
 *
 * ── 为什么需要显式登记 ──
 *   端点声明的 `consumers` 是自由字符串（`ui:practice` / `tool:kaogong_launch` …），
 *   而能力对账要回答「这个端点有没有人消费」。判据若只按前缀猜，就会出错：
 *     · 审计方按「`ui:*` 必须在 CAPABILITIES.views 里」一刀切
 *       → 把 `ui:header` 判成「视图不存在」，得出「9 处 consumers 假声明」；
 *     · 而真实语义是：`ui:` 前缀里既有**视图**（practice/wrongbook…），
 *       也有 **shell 层**（header 由面板头渲染、不在 VIEW_META 里注册）。
 *   两处口径冲突的根因是**没有机器可读的分类**，只能靠代码注释口口相传
 *   （`guards.test.mjs` C70-CONS-01 的注释里其实写对了，但对账逻辑读不到）。
 *
 * ── 纪律 ──
 *   新增 consumer 字符串时先在此登记它属于哪一层；对账/守卫/白盒一律引用本表，
 *   禁止再按前缀自行解释（这正是 v1.8 遥测口径、R28 打包卫生同一条
 *   「声明 vs 运行态必须同源」纪律在词表层的样子）。
 */
export const CONSUMER_LAYERS = {
  /** 视为「视图消费」的 `ui:` id——**必须**在 CAPABILITIES.views 里存在 */
  view: 'view',
  /** shell 层 `ui:` id——不注册为视图，但确实渲染数据（面板头/信标条等） */
  shell: 'shell',
} as const

/**
 * shell 层 consumer（`ui:` 前缀但**不是**视图 id）。
 *
 * 登记理由（每条都要能说清「谁在渲染」）：
 *   · `ui:header`——左栏面板头部状态条（`client.tsx` 渲染 app/version/ws，
 *      数据来自 `/api/status`），它不是独立视图、不占 VIEW_ROUTES 条目；
 *   · `ui:dashboard` 等其余 `ui:` 全部是真实视图，不在此表。
 */
export const SHELL_CONSUMERS: readonly string[] = ['ui:header']

/**
 * 媒体层 consumer（`media:` 前缀）——**服务端拼 URL、浏览器经 `<img>` 取流**。
 *
 * ── 为什么需要这一层（BL-API-22）──
 * 四个二进制图片端点（`/api/kg-img`、`/api/paper-img`、`/api/naoku-img`、`/api/tuxing-img`）
 * 有一个共同的、容易被误判的形态：**客户端从不 `api()` 请求它们**。
 * 它们的 URL 由**服务端拼好**塞进题目字段（`tuxing.ts:126` 的 `imgUrl`、
 * `RichText.tsx:42` 把 `kgimg://` 占位改写为 `/api/kg-img?p=`），
 * 最终由浏览器 `<img src>` 直接取流。
 *
 * 于是静态扫描「client 源码里有没有这个路径」**必然判成零调用**——
 * 第三轮审计据此把它们列为「死端点」，但它们是**活的**（每个视图都在显示图片）。
 *
 * 正解不是改代码，而是**把声明语义说清楚**：这类端点的消费者是「渲染层的媒体加载」，
 * 既不是视图主动调用、也不是工具调用。用一个独立层表达，对账时按
 * 「服务端有拼接点 + 客户端有 `<img>` 消费点」双向核验，而不是查 `api()` 字面量。
 */
export const MEDIA_CONSUMER_PREFIX = 'media:'

/**
 * 判定一个 consumer 字符串的归属层。
 *
 * @returns 'view' | 'shell' | 'tool' | 'client' | 'unknown'
 *   · view   —— `ui:` 且是已注册视图
 *   · shell  —— `ui:` 且在 SHELL_CONSUMERS 登记表里
 *   · tool   —— `tool:`（AI 工具消费）
 *   · client —— `client:`（client 半基础设施，如端口发现）
 *   · unknown—— 以上都不匹配（**对账应视为漂移信号**）
 */
export function consumerLayer(c: any, viewIds?: ReadonlySet<string>): 'view' | 'shell' | 'tool' | 'client' | 'media' | 'server' | 'unknown' {
  const s = String(c == null ? '' : c)
  // 媒体层：服务端拼 URL、浏览器 <img> 取流（不是 api() 调用，见 MEDIA_CONSUMER_PREFIX 注释）
  if (s.startsWith(MEDIA_CONSUMER_PREFIX)) return 'media'
  /**
   * 服务端内嵌层（`server:embedded`）——**端点无直接调用方，但数据随父端点返回**。
   *
   * 机械对账实测（BL-API-24）：9 处 consumers 声称「某视图直接调用」，
   * 而客户端从不调它们，数据是从另一个端点响应里读的内嵌字段：
   *   · `/api/pool/relations`、`/api/pool/health` ← 来自 `/pool/question`、`/pool/status`
   *   · `/api/repos/job`、`/api/repos/jobs`       ← 来自 `/repos` 的 `r.job`
   * 这类端点**是活的**（服务端实现完整、数据确实到用户眼前），
   * 只是「谁在用」的答案不是某个视图，而是「另一个端点的响应体」。
   * 标成 `ui:*` 会让能力面板显示「有人直接调用」的假绿；
   * 标成 `client:unused` 又低估了它（其实有用户价值）。
   * 用独立层表达，对账时单列一档。
   */
  if (s.startsWith('server:')) return 'server'
  if (s.startsWith('ui:')) {
    if (SHELL_CONSUMERS.includes(s)) return 'shell'
    const id = s.slice(3)
    const views = viewIds || new Set((CAPABILITIES.views || []).map((v: any) => String(v.id)))
    return views.has(id) ? 'view' : 'unknown'
  }
  if (s.startsWith('tool:')) return 'tool'
  if (s.startsWith('client:')) return 'client'
  return 'unknown'
}

export const CAPABILITIES = {
  plugin: { id: 'kaogong', name: 'dsh-kaogong', version: '1.53.0', mode: 'offline-first' },

  // 宿主 UI 双入口（client 半注册；图谱与可观测面板消费此声明）
  entries: [
    { id: 'panel', kind: 'left-immersive', slots: ['sidebar.panellist', 'main'], desc: '左栏图标 + 中央全屏原生面板（同源路由渲染）' },
    { id: 'tab', kind: 'right-docked', slots: ['sidebar.right.pane.tab', 'guide'], desc: '右侧边栏标签并排原生面板' },
  ],

  // 传输通道（v1.4：宿主同源为主，独立端口为兜底）
  channels: [
    { id: 'same-origin', via: 'ctx.webServer', mount: '/kaogong', desc: '宿主 GUI 同源路由（零 CORS、无端口依赖）', preferred: true },
    { id: 'standalone', via: 'node:http', mount: '127.0.0.1:8400-8404', desc: '独立回环端口（Electron/降级/测试兜底）', preferred: false },
  ],

  // 生命周期阶段（host 插件从加载到卸载的状态流）
  lifecycle: [
    { stage: 'load', desc: '模块导入' },
    { stage: 'apply', desc: 'apply(ctx) 执行' },
    { stage: 'server-start', desc: 'HTTP 服务绑定/端口发现' },
    { stage: 'tools-register', desc: '6 个 AI 工具注册' },
    { stage: 'runtime-publish', desc: 'runtime.json 信标写入' },
    { stage: 'serve', desc: '稳态服务' },
    { stage: 'cleanup', desc: 'effect 卸载关闭服务' },
  ],

  // 服务端点（生产者）
  endpoints: [
    { method: 'GET', path: '/api/status', label: '信标·状态', consumers: ['ui:header', 'client:discovery', 'tool:kaogong_launch'] },
    /**
     * ⚠️ BL-API-23：这两个端点的**真实消费者是已移除的旧 SPA**（v1.45.0 · BL-UI-20）。
     *
     * 原生面板用的是 `/api/repos`（题库清单 + 分级 + 健康态，信息更全）与
     * `/api/stats` 的 `mastery{}`（模块分布，按正确率而非题目数）。
     * 因此它们对当前界面**确实零调用**——第三轮审计据此判为「死端点」，判定正确。
     *
     * 但**不删除**，理由有二：
     *   ① 它们是「题库清单 / 模块索引」的**稳定公共契约**，外部脚本与白盒探测仍在用
     *      （`/api/capabilities` 的对账需要一个可核验的声明源）；
     *   ② 删除实现属于破坏性变更，而当前没有收益（两个端点都不做重活）。
     * 正解是**把声明改准**：`client:legacy-spa` 明确「消费者已不在」，
     * 让对账把它们归入「已无消费方」而不是「健康」，避免能力面板虚高。
     */
    { method: 'GET', path: '/api/banks', label: '题库清单(旧 SPA 已移除)', consumers: ['client:legacy-spa'] },
    { method: 'GET', path: '/api/modules', label: '模块索引(旧 SPA 已移除)', consumers: ['client:legacy-spa'] },
    { method: 'GET', path: '/api/questions', label: '抽题(含SRS)', consumers: ['ui:practice', 'ui:wrongbook'] },
    { method: 'POST', path: '/api/check', label: '判分+错题收集', consumers: ['ui:practice', 'ui:wrongbook'] },
    /**
     * cycle-79 BL-API-17：`/api/wrong` 增 POST（主动标记为错题）。
     * consumers 补 `ui:pool`——统一题库详情的「加入错题本」按钮现在走这里
     * （此前走 `/api/history/entries` 补录通道，导致被标成历史且在错题本显示
     * 「纸质补录」，是语义错配）。method 显式声明 GET/POST 两态。
     */
    { path: '/api/wrong', label: '错题清单/主动标记', method: 'GET|POST', consumers: ['ui:wrongbook', 'ui:pool'] },
    { path: '/api/wrong/remove', label: '错题移除', method: 'POST', consumers: ['ui:wrongbook'] },
    { method: 'GET', path: '/api/stats', label: '学习统计', consumers: ['ui:dashboard', 'ui:wrongbook'] },
    // cycle-13 省份维度：/api/papers 新增 province 查询参数（省考卷=省级目录名、国考卷=「全国」）；
    // 响应透出 provinces facet（[{name,total,minYear,maxYear,subjects}]，码点升序）——端点路径不变，避免口径漂移
    { method: 'GET', path: '/api/papers', label: '真题卷列表', consumers: ['ui:papers'] },
    { method: 'GET', path: '/api/paper', label: '单卷详情(材料+题+答案)', consumers: ['ui:papers', 'ui:essay'] },
    { method: 'GET', path: '/api/topics', label: '专题聚合', consumers: ['ui:topics'] },
    { method: 'GET', path: '/api/essay/list', label: '申论题目聚合', consumers: ['ui:essay'] },
    { method: 'POST', path: '/api/essay/grade', label: '申论离线评分', consumers: ['ui:essay', 'tool:kaogong_ai_essay_review'] },
    { method: 'GET', path: '/api/essay/history', label: '申论历史', consumers: ['ui:essay', 'ui:dashboard'] },
    { method: 'POST', path: '/api/essay/article', label: '大作文分档评估', consumers: ['ui:essay', 'tool:kaogong_ai_essay_review'] },
    /**
     * 四个媒体端点的 consumers 统一用 `media:` 层（BL-API-22）——
     * 它们的 URL 由**服务端拼好**、浏览器经 `<img>` 取流，客户端从不 `api()` 请求，
     * 所以「查 api() 字面量」必然判成零调用（第三轮审计据此误列为死端点）。
     * `media:` 的核验方式是「服务端有拼接点 + 渲染层有 <img> 消费点」，不是查字面量。
     */
    { method: 'GET', path: '/api/paper-img', label: '题目配图服务', consumers: ['media:papers', 'media:practice'] },
    // cycle-22：kg-img 占位配图服务补登记（cycle-21 起服务端已实现、RichText 已消费，但漏声明 → 能力对账假漂移）
    { method: 'GET', path: '/api/kg-img', label: '题库占位配图服务(kgimg://)', consumers: ['media:richtext', 'media:practice', 'media:topics'] },
    { method: 'GET', path: '/api/paper/exam/start', label: '整卷模考开始', consumers: ['ui:exam'] },
    { method: 'POST', path: '/api/paper/exam/submit', label: '整卷模考交卷', consumers: ['ui:exam'] },
    { method: 'GET', path: '/api/paper/exam/history', label: '模考历史', consumers: ['ui:exam', 'ui:dashboard'] },
    // cycle-62 端点收敛：/api/naoku/* 六端点退役（数据层自 v9 起已是统一池，
    // 双端点只是漂移面）。3 个「池没有等价能力」的语义下沉为池端点（见下 /api/pool/* 区）：
    //   /api/naoku/kadian + /api/naoku/categories → /api/pool/kadians
    //   /api/naoku/practice                        → /api/pool/by-kadian
    //   /api/naoku/papers                          → /api/pool/papers-by-kadian
    //   /api/naoku/questions + /api/naoku/status   → 已由 /api/pool/questions + /api/pool/status 覆盖
    // 保留 naoku-img：图片是媒体引用（L3 不做 BLOB），不是题目事实直读。
    { method: 'GET', path: '/api/naoku-img', label: '深度题库配图服务', consumers: ['media:practice'] },
    // cycle-21 数据外置白盒端点（issue #2）：用户数据根位置 / 迁移状态 / 包内残留透出
    { method: 'GET', path: '/api/data-location', label: '数据位置白盒', consumers: ['ui:repos', 'ui:observability'] },
    { method: 'GET', path: '/api/tuxing/cats', label: '图形推理规律分类', consumers: ['ui:tuxing'] },
    { method: 'GET', path: '/api/tuxing/list', label: '图形推理抽题', consumers: ['ui:tuxing'] },
    { method: 'GET', path: '/api/tuxing/q', label: '图形推理单题详情', consumers: ['client:unused'], desc: '⚠️ 客户端只用 /tuxing/cats 与 /tuxing/list；单题详情端点当前无消费方' },
    { method: 'GET', path: '/api/tuxing-img', label: '图形推理配图', consumers: ['media:tuxing'] },
    { method: 'GET', path: '/api/plan', label: '学习计划', consumers: ['ui:plan'] },
    // cycle-30（T-027 清偿）：学习计划智能排程——按「剩余天数 + 模块正确率 + 错题积压」
    // 加权重排 30 天日历的任务侧重；纯函数（输入 progress + plan 结构，输出排序建议）
    // BL-API-23：kaogong_ai_plan 实际只调 /api/progress（不是本端点）——原声明是错标
    { method: 'GET', path: '/api/plan/schedule', label: '学习计划·智能排程', consumers: ['ui:plan'] },
    { method: 'GET', path: '/api/search', label: '知识检索', consumers: ['ui:search', 'tool:kaogong_ai_tutor'] },
    // cycle-60 统一检索层：provider 注册表单一入口（统一信封，旧五端点零删改）+ 白盒
    /**
     * BL-API-25：这两个端点曾有 6 个 cycle 是 `client:unused`（零消费）。
     * 服务端实现完整、甚至记了检索流水（`search_event` 表；生产实测 pool 367 次调用、
     * kadian 均值 215ms），但客户端 grep 零命中 —— 能力空转第八例。
     *
     * 现在消费方是知识检索页的「跨源聚合」档（`ui:search`）：
     *   · `/api/search/unified` → 跨源聚合检索（多源各自排序后 round-robin 交替）；
     *   · `/api/search/providers` → 检索源选择器（label/domain/requiresPool 全从声明派生）。
     * 注意 consumers 必须写**真实视图 id**（`ui:search`）——写 `client:unused`
     * 会让能力对账把它们归入「已无消费方」，等于把修复又声明回去了。
     */
    { method: 'GET', path: '/api/search/unified', label: '统一检索(provider注册表)', consumers: ['ui:search'], desc: '?providers=a,b,c（缺省=全部已注册源）&q=&limit= → {query,results,total,took?,groups[],providers[],unknown[]}；各源独立排序后交替合并，不跨源比分数' },
    { method: 'GET', path: '/api/search/providers', label: '检索provider白盒', consumers: ['ui:search', 'ui:observability'], desc: '运行时 provider 清单（id/label/domain/requiresPool + 检索流水聚合），与 manifest 检索端点声明对账' },
    // 阶段 4（issue #4 图片搜题）：上传题目图片 → 宿主 LLM 结构化抽取 → 统一检索匹配原题
    // 阶段 4（issue #4 图片搜题）：能力并入「统一题库 → 跨源统一检索」区（用户 2026-11-28 反馈，不设独立视图）
    { method: 'GET|POST', path: '/api/img-search/models', label: '图像搜题·provider清单', consumers: ['ui:pool'], desc: '?method=POST {provider} → 模型清单；返回宿主已注册 provider（无模型则诚实降级）' },
    { method: 'POST', path: '/api/img-search/analyze', label: '图像搜题·结构化抽取', consumers: ['ui:pool'], desc: '{image(base64),mediaType,kind,provider,model} → attachments 持久化 + llm 抽取题干/图表数据/图形特征' },
    { method: 'POST', path: '/api/img-search/match', label: '图像搜题·原题匹配', consumers: ['ui:pool'], desc: '{extraction,limit,provider} → 复用统一检索层跨源匹配 → {hits(含canonicalId),groups}' },
    // cycle-13：专题枢纽方法论分区消费（ui:topics）——声明口径与实际消费方一致
    { method: 'GET', path: '/api/method', label: '方法论', consumers: ['ui:method', 'ui:topics', 'tool:kaogong_ai_tutor', 'tool:kaogong_ai_shenlun'] },
    { method: 'GET', path: '/api/methods', label: '方法论目录', consumers: ['ui:method', 'ui:topics'] },
    { method: 'GET|POST', path: '/api/progress', label: '进度', consumers: ['ui:dashboard', 'ui:plan', 'tool:kaogong_ai_plan'] },
    // cycle-15 专项刷题记忆：按工作区命名空间隔离的「上次练到 xx 的 xx 题」；
    // 消费方=三个专项视图（刷题/图形推理/深度题库），进入视图时读、翻题时写
    { method: 'GET|POST', path: '/api/memory', label: '专项刷题记忆', consumers: ['ui:practice', 'ui:tuxing'] },
    // cycle-16 题库管理：原始仓库一键安装/更新/删除/浏览/自定义数据根/镜像代理
    { method: 'GET', path: '/api/repos', label: '题库状态总览', consumers: ['ui:repos'] },
    { method: 'POST', path: '/api/repos/install', label: '题库安装/更新', consumers: ['ui:repos'] },
    { method: 'GET', path: '/api/repos/job', label: '题库作业查询', consumers: ['server:embedded'], desc: '⚠️ 客户端不直接调用：repos-view 读 /api/repos 响应里的 `job` 内嵌字段' },
    { method: 'POST', path: '/api/repos/cancel', label: '题库作业取消', consumers: ['ui:repos'] },
    { method: 'POST', path: '/api/repos/remove', label: '题库删除', consumers: ['ui:repos'] },
    { method: 'GET', path: '/api/repos/browse', label: '题库目录浏览', consumers: ['ui:repos'] },
    { method: 'POST', path: '/api/repos/config', label: '数据根与镜像配置', consumers: ['ui:repos'] },
    // cycle-20 题库管理流程优化：批量安装/批次进度/作业归档（声明→生产→消费闭环）
    { method: 'POST', path: '/api/repos/install-batch', label: '必选仓库一键批量安装', consumers: ['ui:repos'] },
    { method: 'GET', path: '/api/repos/batch', label: '批量安装批次进度', consumers: ['ui:repos'] },
    { method: 'GET', path: '/api/repos/jobs', label: '题库作业历史', consumers: ['server:embedded'], desc: '⚠️ 客户端不直接调用：作业历史随 /api/repos 的 job 内嵌返回' },
    // ── cycle-18 花生十三体系方法论适配库 ──
    // 语料与其它题库同等对待：**不随包分发**，由「📦 题库管理」统一下载到数据根
    // （数据根/huasheng13，20 references + 5 examples ≈ 336KB，上游 huasheng13-skill）。
    // 未安装时这组端点必须返回 degraded=true + 明确引导，绝不崩、也绝不假装有内容。
    // BL-API-23：kaogong_ai_tutor 调的是 coverage/doc/search，不含 catalog——原声明错标
    { method: 'GET', path: '/api/huasheng13/catalog', label: '方法论目录树', consumers: ['ui:huasheng13', 'ui:topics'] },
    { method: 'GET', path: '/api/huasheng13/doc', label: '单篇方法论全文', consumers: ['ui:huasheng13', 'tool:kaogong_ai_method'] },
    { method: 'GET', path: '/api/huasheng13/search', label: '方法论全文检索(BM25)', consumers: ['ui:huasheng13', 'ui:search', 'tool:kaogong_ai_method'] },
    { method: 'GET', path: '/api/huasheng13/coverage', label: '六模块×体系覆盖矩阵', consumers: ['ui:huasheng13', 'ui:observability'] },
    { method: 'GET', path: '/api/huasheng13/practice', label: '方法论配套练习抽取', consumers: ['ui:huasheng13'] },
    { method: 'GET', path: '/api/huasheng13/trace', label: '方法论消费链路追踪', consumers: ['ui:huasheng13', 'ui:observability'] },
    // cycle-21 纸质练习历史补录（issue #3 第一阶段）：搜索现有题库 / 补录历史对错 / 批次撤销
    { method: 'GET', path: '/api/history/search', label: '题干关键词搜索(补录候选)', consumers: ['ui:wrongbook'] },
    { method: 'POST', path: '/api/history/entries', label: '纸质补录(逐题/批量)', consumers: ['ui:wrongbook'] },
    { method: 'POST', path: '/api/history/undo', label: '补录批次撤销', consumers: ['ui:wrongbook'] },
    { method: 'GET', path: '/api/history/batches', label: '补录批次台账', consumers: ['ui:wrongbook'] },
    // cycle-34 阶段 1：统一题目池（`.kaogong.db` 存储层；设计 §9c.4 八端点）
    // 端点四步纪律：manifest → server → UI → smoke（manifest 是唯一事实源，对账只认声明）
    { method: 'GET', path: '/api/pool/status', label: '统一池状态(库/构建/覆盖)', consumers: ['ui:pool'], desc: '库就绪/构建时间/表结构/统计/健康/逐源诊断' },
    { method: 'GET', path: '/api/pool/health', label: '统一池健康快照(白盒)', consumers: ['server:embedded'], desc: '关系类型分布/自环/孤儿/考点质量等白盒指标' },
    // cycle-49 消费声明对齐运行态：practice 抽题已切纯池端点（study-view.tsx:205-207），
    // consumers 补 ui:practice——「声明 vs 运行态」对账只认 manifest，漏登记会误判孤儿端点。
    { method: 'GET', path: '/api/pool/questions', label: '统一池多源分层抽题', consumers: ['ui:pool', 'ui:practice'], desc: '?module&kadian&source&count → 弱点加权×多出处加成 + 带图确定性配额；返回单题聚合(sources[])' },
    // cycle-58：知识检索页接入统一池检索（三源统一入口）——consumers 补 ui:search
    { method: 'GET', path: '/api/pool/search', label: '统一池跨源检索(去重聚合)', consumers: ['ui:pool', 'ui:search'], desc: '?q&limit → FTS5 trigram 命中 + 跨源去重聚合 + 源多样性轮转(rotation/sources)' },
    { method: 'GET', path: '/api/pool/question', label: '统一池单题聚合视图', consumers: ['ui:pool'], desc: '?id=<canonical_id> → 一题+N 出处+关系邻居+五维 dims' },
    // cycle-62 收敛：原 /api/naoku/* 的 3 个「池没有等价能力」的语义下沉至此
    { method: 'GET', path: '/api/pool/kadians', label: '统一池考点清单/检索', consumers: ['ui:papers', 'ui:pool'], desc: '?q=<关键词>&limit → 有 q=按词检索（{kadian,category,module,count}）；无 q=分类清单（k 与 kadian 双写兼容旧形状）' },
    { method: 'GET', path: '/api/pool/by-kadian', label: '统一池按考点反查题目', consumers: ['ui:practice', 'ui:topics'], desc: '?kadian=<考点>&count → 按考点抽题（支持模糊匹配；原 /api/naoku/practice 语义）' },
    { method: 'GET', path: '/api/pool/papers-by-kadian', label: '统一池考点→试卷反查', consumers: ['ui:papers', 'ui:topics'], desc: '?category=<考点分类>&limit → {papers[{paper,region,year,count}]}（原 /api/naoku/papers 语义）' },
    /**
     * BL-API-26：`analysis-versions` 与 `pool/graph` 曾是 `client:unused`（建成无消费方）。
     * 现在两者都由**统一题库详情页**消费（`PoolAnalysisVersionsBtn` / `PoolGraphBtn`）：
     *   · 解析多版本 → 回答「这份解析可信吗」（多源一致=交叉验证通过；有差异=需人工裁决）
     *   · 关系子图   → 回答「这道题和哪些知识单元相连」（题库内部关系，**不是**插件能力图）
     * consumers 必须写真实视图 id `ui:pool`——继续写 `client:unused` 会让对账把它们
     * 归入「已无消费方」，等于把刚做的接线又声明回去了（BL-API-25 的同族教训）。
     */
    { method: 'GET', path: '/api/pool/analysis-versions', label: '解析多版本查询', consumers: ['ui:pool'], desc: '研究 21 纪律③：?id=<canonical_id> → {versions[{sourceId,localKey,localKeys[],analysis,answer,at}], count, rawCount}——跨源不同来源的解析各存一行可查（展示层按 source+analysis 聚合，localKeys 汇总全部卷出处）' },
    { method: 'GET', path: '/api/pool/relations', label: '统一池关系查询', consumers: ['server:embedded'], desc: '?rel_type&limit → 按关系类型分页。⚠️ 客户端不直接调用：pool-view 读的是 /api/pool/question 响应里的 `relations` 内嵌字段（原声明 ui:pool 是失真）' },
    { method: 'GET', path: '/api/pool/graph', label: '统一池关系子图', consumers: ['ui:pool'], desc: '?node&depth&rel_type&limit → BFS 邻域子图 {nodes,edges,nodeCount,edgeCount,focus,depth}。题库**内部**关系图（题↔考点/材料/模块），与 /api/graph/neighborhood（插件能力图）语义不同，勿混用' },
    { method: 'POST', path: '/api/pool/rebuild', label: '统一池重建(异步作业)', consumers: ['ui:pool'], desc: '?mode=full|incremental&async=false → 作业化重建(默认异步返 jobId)' },
    { method: 'GET', path: '/api/pool/rebuild/status', label: '统一池重建作业轮询', consumers: ['ui:pool'], desc: '?jobId= → {state,elapsedMs,result}；无参返回 running+history' },
    { method: 'GET', path: '/api/pool/migration', label: '迁移台账 + 模块分类覆盖率', consumers: ['ui:observability'], desc: 'cycle-75：{migration[], moduleCoverage{total,inSixModules,ratio,staleSubjectName,byModule}}——staleSubjectName>0 表示存量「行测」桶回填未完成（装题库后重启自动修正）' },
    { method: 'POST', path: '/api/pool/review', label: '统一池人工校验', consumers: ['ui:pool'], desc: '写入 official→verified 答案校验（review 表）' },
    { method: 'GET', path: '/api/graph', label: '图谱数据', consumers: ['ui:graph'] },
    // v1.8 交互式图谱三端点 + 生命周期状态机（白盒链路：client 视图消费）
    { method: 'GET', path: '/api/graph/neighborhood', label: '图谱·k跳邻域', consumers: ['ui:graph'] },
    { method: 'GET', path: '/api/graph/path', label: '图谱·最短路', consumers: ['ui:graph'] },
    { method: 'GET', path: '/api/graph/impact', label: '图谱·影响面', consumers: ['ui:graph'] },
    { method: 'GET', path: '/api/lifecycle', label: '生命周期状态机', consumers: ['ui:observability'] },
    { method: 'GET', path: '/api/telemetry', label: '遥测', consumers: ['ui:observability'] },
    { method: 'GET', path: '/api/cache', label: '统一缓存白盒(命中率/快照/失效图)', consumers: ['ui:observability'], desc: '每域命中率 + 快照清单 + 失效级联图 + 策略（TTL/槽位）' },
    { method: 'GET', path: '/api/data-domains', label: '数据域就绪矩阵(单一 .kaogong.db)', consumers: ['ui:observability', 'ui:repos'], desc: '六域就绪谓词实测值 + 缺源 + 归属视图 + 整库质量门；前端据此轮询「入库中」' },
    { method: 'GET', path: '/api/capabilities', label: '能力矩阵', consumers: ['ui:observability'] },
    { method: 'GET', path: '/api/workspaces', label: '命名空间清单', consumers: ['ui:observability'] },
  ],

  // 宿主 AI 工具（可选消费者，模型增强）
  /**
   * `depends` 是工具的**真实调用面**（BL-API-23 校准）。
   *
   * 收敛前多处与 `host/index.ts` 的实际 `callApi(...)` 不符：launch 漏了
   * capabilities/repos、tutor 漏了 huasheng13 三端点，而 endpoints 侧又把
   * `tool:*` 错标给别的端点 → 白盒「谁在用这个端点」的答案两头都不对。
   * 校准原则：**以源码里的 callApi 字面量为唯一事实源**（可扫描、可断言）。
   */
  tools: [
    { name: 'kaogong_launch', class: 'optional-ai', depends: ['/api/status', '/api/capabilities', '/api/repos'] },
    // tutor 实际调 /api/method + /api/search（huasheng13 三端点是 kaogong_ai_method 在用）
    { name: 'kaogong_ai_tutor', class: 'optional-ai', depends: ['/api/method', '/api/search'] },
    { name: 'kaogong_ai_plan', class: 'optional-ai', depends: ['/api/progress'] },
    // shenlun 实际只调 /api/method（essay/grade 是 ai_essay_review 在用）
    { name: 'kaogong_ai_shenlun', class: 'optional-ai', depends: ['/api/method'] },
    { name: 'kaogong_ai_essay_review', class: 'optional-ai', depends: ['/api/essay/grade', '/api/essay/article', '/api/method'] },
    // cycle-18：方法论方法论检索工具——把内置花生十三体系接进模型增强链路
    { name: 'kaogong_ai_method', class: 'optional-ai', depends: ['/api/huasheng13/search', '/api/huasheng13/doc', '/api/huasheng13/coverage'] },
  ],

  // 客户端 UI 视图（消费端）
  views: [
    { id: 'dashboard', label: '仪表盘' },
    { id: 'practice', label: '刷题' },
    { id: 'tuxing', label: '图形推理' },
    // cycle-65：补登记 pool（统一题库）——它在 view-registry 是一级导航项（group:'bank'），
    // 视图组件也真实存在，但 manifest.views 一直漏登记 → 能力对账把「行测频道的
    // 题型深链 entry.view='pool'」判成「视图不存在」（假漂移）。
    // 教训同 cycle-22 的 kg-img 漏声明：**「能跑通」不等于「已声明」**。
    { id: 'pool', label: '统一题库' },
    { id: 'exam', label: '整卷模考' },
    { id: 'papers', label: '真题卷' },
    { id: 'topics', label: '专题' },
    { id: 'essay', label: '申论' },
    { id: 'wrongbook', label: '错题本' },
    { id: 'plan', label: '学习计划' },
    { id: 'search', label: '知识检索' },
    { id: 'method', label: '方法论' },
    { id: 'huasheng13', label: '花生十三体系' },
    { id: 'graph', label: '知识图谱' },
    { id: 'repos', label: '题库管理' },
    { id: 'observability', label: '可观测' },
  ],

  // 数据域（16 仓库 × 模块；cycle-18 起含 huasheng13 方法论语料）
  repos: [
    'huasheng13', 'xingcezhenti', 'kaogongzhentizhengliu', 'GongkaoNaoku', 'AdministrativeAptitudeTest',
    'NovaForge', 'kaogong-skill', 'sakib', 'developer2gwy', 'gwy-zhenti', 'Exam_Database',
    'qiuzhao-epi-bank', 'xingce-app', 'gk-tuxing', 'civil-exam-agent', 'yunduanqiqu',
  ],
  // cycle-73 BL-API-13：模块清单唯一事实源（此前此处手写，与另五处易漂移）
  modules: xingceModules(),
  methodTopics: ['行测', '申论', '职测', '综应', '公基', '公文', '面试', '时政', '报考', '复盘'],
}

// ── cycle-18 花生十三体系方法论适配库 · 静态事实源 ──
// 上游：WangJunqing-coder/huasheng13-skill（MIT 内容，公开教学体系整理）
// 设计要点：语料由「📦 题库管理」统一下载到数据根（root 字段=相对路径），本表是「目录结构」的
// 单一事实源——server 解析器 + client 视图 + 覆盖矩阵三方共用，禁止任何一侧再写字面量。
//
// 六模块 ↔ 语料文件映射（modules[].docs 顺序即 UI 展示顺序 = 学习优先级）
//
// 维度适用性（dims）：决定覆盖矩阵「按什么维度考核这个模块」。
// 为什么必须有：早期用统一三维（文档/表格/公式/示例）打分，导致常识判断与申论
// 因为「没有公式」被判 33%/67% —— 但这两个模块本来就不考公式，这是**假阴性**，
// 会让白盒面板对健康模块持续告警（等同于 v1.8 遥测假阳性事故的同族错误）。
// 规则：公式维度只在「有速算/公式体系」的模块计入；常识/申论不计公式，改计示例与表格。
export const HUASHENG13_META = {
  id: 'huasheng13',
  label: '花生十三体系',
  upstream: 'https://github.com/WangJunqing-coder/huasheng13-skill',
  attestation: '内容基于花生十三公开教学体系整理；速算方法为公考培训行业通用方法，非独家版权。',
  // 模块 → 语料（六模块对应行测六大题型；strategy/beikao 为跨模块策略层）
  modules: [
    {
      id: 'ziliao', label: '资料分析', icon: 'chart-bar', color: '#0ea5e9',
      weight: 1.15, targetMinutes: 28, targetQuestions: 20,
      docs: [
        { file: 'ziliao-fenxi',   title: 'ABRX 四要素体系', desc: '现期/基期/增长率/增长量的互推关系与全部子题型公式' },
        { file: 'ziliao-susuan',  title: '三大速算方法',     desc: '截位直除 · 415 份数 · 假设分配，附分数比较与首尾数法' },
        { file: 'ziliao-zonghe',  title: '综合分析题专项',   desc: '题型分类 · 常见陷阱 · 提速与蒙题策略' },
      ],
      examples: [{ file: 'ziliao-lianxi', title: '资料分析练习 10 题' }],
    },
    {
      id: 'shuliang', label: '数量关系', icon: 'dices', color: '#f59e0b',
      weight: 1.0, targetMinutes: 10, targetQuestions: 7,
      docs: [
        { file: 'shuliang-guanxi',  title: '全题型解法',   desc: '工程/行程/利润/排列组合/概率/容斥/最值/年龄/几何/溶液/牛吃草' },
        { file: 'shuliang-gongshi', title: '公式速查手册', desc: '十三类题型全部公式，考前一页速查' },
      ],
      examples: [{ file: 'shuliang-lianxi', title: '数量关系练习 18 题' }],
    },
    {
      id: 'yanyu', label: '言语理解', icon: 'file-text', color: '#10b981',
      weight: 0.6, targetMinutes: 35, targetQuestions: 40,
      docs: [
        { file: 'yanyu-lianjie',    title: '逻辑填空与片段阅读', desc: '语境分析 · 中心理解 · 细节判断 · 语句排序 · 篇章阅读' },
        { file: 'yanyu-ciyu',       title: '高频成语实词辨析',   desc: '200+ 成语分类 · 易混辨析 · 固定搭配' },
        { file: 'yanyu-zhuanxiang', title: '专项突破',           desc: '一空/两空题 · 标题填入 · 语句衔接' },
      ],
      examples: [{ file: 'yanyu-lianxi', title: '言语理解练习 15 题' }],
    },
    {
      id: 'panduan', label: '判断推理', icon: 'puzzle', color: '#8b5cf6',
      weight: 0.7, targetMinutes: 35, targetQuestions: 40,
      docs: [
        { file: 'panduan-tuili',  title: '图形·定义·类比·逻辑', desc: '四类题型规律体系与翻译推理公式' },
        { file: 'panduan-guilv',  title: '规律速查手册',        desc: '图形规律优先级 · 定义要素 · 类比关系 · 逻辑公式' },
        { file: 'panduan-tuxing', title: '图形推理专项',        desc: '位置/样式/数量/属性规律 · 立体图形 · 训练方法' },
      ],
      examples: [{ file: 'panduan-lianxi', title: '判断推理练习 18 题' }],
    },
    {
      id: 'changshi', label: '常识判断', icon: 'compass', color: '#14b8a6',
      weight: 0.5, targetMinutes: 9, targetQuestions: 20,
      // 常识不考公式：考核维度=文档齐备 + 表格（考点清单）+ 时政素材
      dims: { formula: false, table: true, example: false },
      docs: [
        { file: 'changshi-panduan', title: '常识排除法体系', desc: '政治/法律/经济/历史/文化/地理/科技/时政' },
        { file: 'shizheng-redian',  title: '时政热点积累',   desc: '重要会议 · 重大战略 · 新质生产力 · 科技成就' },
      ],
      examples: [],
    },
    {
      id: 'shenlun', label: '申论', icon: 'file-text', color: '#ec4899',
      weight: 1.0, targetMinutes: 150, targetQuestions: 5,
      // 申论是写作科目：不考公式；考核文档齐备 + 素材/规范表 + 配套练习
      dims: { formula: false, table: true, example: true },
      docs: [
        { file: 'shenlun',         title: '申论全题型',   desc: '单一题 · 综合分析 · 提出对策 · 公文写作 · 大作文' },
        { file: 'shenlun-biaoda',  title: '规范表达与金句', desc: '口语转规范 · 政府工作用语 · 论证素材' },
        { file: 'shenlun-sucai',   title: '申论素材库',     desc: '经济/乡村/民生/生态/文化/科技/治理主题素材' },
      ],
      examples: [{ file: 'shenlun-lianxi', title: '申论练习 13 题' }],
    },
  ],
  // 跨模块策略层（不属于单一题型，但决定总得分，单独成区）
  strategy: [
    { file: 'strategy',      title: '答题顺序与时间分配', desc: '模块顺序 · 时间切块 · 选做蒙题 · 套题复盘模板' },
    { file: 'beikao-jihua',  title: '备考三阶段计划',     desc: '30/60/90 天 · 在职/全职 · 各模块提分策略' },
    { file: 'cuoti-muban',   title: '错题本与复盘方法',   desc: '通用+分模块模板 · 复盘方法 · 数字化管理' },
  ],
  // 真题示例库（跨模块）。注意：上游语料实际落在 references/ 下，
  // 曾误声明为 examples/ → 适配层靠 candidateDirs 兜底才不会丢档，
  // 但那会把契约偏差伪装成正常（漏掉一篇只表现在计数上）。
  // 现按磁盘事实声明，与 数据根/huasheng13/references/zhenti-shili.md 一致。
  examples: [{ file: 'zhenti-shili', title: '各模块真题示例与解析', dir: 'references' }],
  // 语料放置根（**相对数据根**，与其它仓库一致：数据根/huasheng13/{references,examples}）；
  // server 解析器按数据根定位，client 不直接读盘。数据根由「📦 题库管理」统一配置。
  root: 'huasheng13',
}

// ── cycle-16 本插件自身元数据（题库管理面板「关于本项目」卡片的单一事实源）──
// 面板不硬编码 URL——server /api/repos 透出 self，UI 消费；改仓库地址只改这里。
export const SELF_META = {
  name: 'dsh-kaogong',
  version: CAPABILITIES.plugin.version,   // 引用单一事实源，杜绝第二处版本字面量（三锚点守卫只认 plugin.version）
  repo: 'https://github.com/xuanyuanchumo/dsh-kaogong',
  homepage: 'https://github.com/xuanyuanchumo/dsh-kaogong#readme',
  releases: 'https://github.com/xuanyuanchumo/dsh-kaogong/releases',
  issues: 'https://github.com/xuanyuanchumo/dsh-kaogong/issues',
  npm: 'https://www.npmjs.com/package/dsh-kaogong',
  license: 'MIT',
  desc: '考公备考整合插件（DSH 宿主原生面板）— 16 个开源仓库一键式整合 · 离线可视化',
}

// ── cycle-16 原始题库注册表（题库管理面板的单一事实源）──
// tier: required=必选 · recommended=推荐 · optional=可选（按需拉取避免一次下载过大）。
// 原则（用户明确要求）：**本插件不内置任何题库/语料数据**，一切数据一律由「📦 题库管理」
// 统一下载配置到数据根。花生十三体系语料也不例外——它只是又多了一个被管理的上游仓库，
// 不允许出现「随包分发/内置」这类旁路（否则数据来源分裂、更新与卸载语义不再统一）。
// upstream: 上游 GitHub 仓库（无 .git 后缀，repoManager 拼接）；size: 上游 pack 体积近似。
// 致敬上游：全部题目数据与解析成果归各仓库作者所有，本插件只做整合与可视化。
export const REPOS_META: any = {
  huasheng13:             { tier: 'required',    size: '336KB', upstream: 'https://github.com/WangJunqing-coder/huasheng13-skill', desc: '花生十三体系方法论 25 篇（方法论视图硬依赖·必选）' },
  xingcezhenti:           { tier: 'required',    size: '341MB', upstream: 'https://github.com/ERRRC/xingcezhenti',           desc: '515套卷58890题行测真题库（刷题视图硬依赖）' },
  'kaogong-skill':        { tier: 'recommended', size: '3MB',   upstream: 'https://github.com/KeWang0622/kaogong-skill',     desc: '考公AI技能包·方法论10主题（专题「另见」区，非硬依赖）' },
  'gk-tuxing':            { tier: 'required',    size: '19MB',  upstream: 'https://github.com/Cha551/gk-tuxing',             desc: '图形推理真题354道逐题解析（图推视图硬依赖）' },
  'gwy-zhenti':           { tier: 'recommended', size: '626MB', upstream: 'https://github.com/ProfessorZhi/gwy-zhenti',      desc: '国考省考真题1683套（真题卷/模考/申论评改依赖）' },
  GongkaoNaoku:           { tier: 'recommended', size: '120MB', upstream: 'https://github.com/jangviktor-web/GongkaoNaoku',  desc: '深度题库27506题五维标注（深度题库视图依赖）' },
  kaogongzhentizhengliu:  { tier: 'optional',    size: '208MB', upstream: 'https://github.com/ERRRC/kaogongzhentizhengliu',  desc: '22375篇考点重组深度笔记（检索增强）' },
  AdministrativeAptitudeTest: { tier: 'optional', size: '2MB',  upstream: 'https://github.com/jecoat/AdministrativeAptitudeTest', desc: '近二十年国考省考试卷PDF（打印模考）' },
  NovaForge:              { tier: 'optional',    size: '3MB',   upstream: 'https://github.com/SiriusFzh/NovaForge',          desc: '通用笔记模板库（LaTeX/Typst/Markdown）' },
  sakib:                  { tier: 'optional',    size: '1MB',   upstream: 'https://github.com/vsakib/sakib',                 desc: '公考知识文档库（检索增强）' },
  developer2gwy:          { tier: 'optional',    size: '1MB',   upstream: 'https://github.com/miss-mumu/developer2gwy',      desc: '程序员上岸公考指南（选岗/策略）' },
  Exam_Database:          { tier: 'optional',    size: '131MB', upstream: 'https://github.com/869909419/Exam_Database',      desc: '多渠道考公素材题库（检索增强）' },
  'qiuzhao-epi-bank':     { tier: 'optional',    size: '486MB', upstream: 'https://github.com/Timothy-yqw19/qiuzhao-epi-bank', desc: '秋招行测/银行EPI 697题PWA（扩展练习）' },
  'xingce-app':           { tier: 'optional',    size: '46MB',  upstream: 'https://github.com/YMDHZBSJ/xingce-app',          desc: '离线行测App 22298题（数据参考）' },
  'civil-exam-agent':     { tier: 'optional',    size: '276MB', upstream: 'https://github.com/tongnian0666-code/civil-exam-agent', desc: '公考督导智能体系统（AI 增强参考）' },
  yunduanqiqu:            { tier: 'optional',    size: '5MB',   upstream: 'https://github.com/hwlvipone/yunduanqiqu',        desc: '申论范文/面试真题/素材分享' },
}

// ── 图构建：邻接表 ──
export function buildGraph({ banks, modules, telemetry, plan }: any = {}) {
  const nodes: any[] = []
  const edges: any[] = []
  const nid = (t: any, id: any) => `${t}:${id}`
  /**
   * 建节点（**幂等**：同 (type,id) 只建一次）。
   *
   * ── 为什么必须幂等（BL-API-23 实测）──
   * 消费关系里同一个 consumer 会被**多个端点**引用（如 `media:practice` 被
   * paper-img / kg-img / naoku-img 三个端点共用）。收敛前 addNode 无脑 push，
   * 于是图里出现 3 个同 id 的 `channel:media:practice` 节点 →
   * 节点总数虚高、社区发现/分层算法的「成员并集 == 全部节点」断言被重复 id 打穿。
   * 幂等后同 id 只留一个节点，多条边正确指向它（这正是图该有的形状）。
   */
  const nodeSeen = new Set<string>()
  const addNode = (t: any, id: any, label: any, meta = {}) => {
    const key = nid(t, id)
    if (!nodeSeen.has(key)) { nodeSeen.add(key); nodes.push({ id: key, type: t, label, ...meta }) }
    return key
  }
  const addEdge = (s: any, d: any, rel: any, w = 1) => { if (s && d && s !== d) edges.push({ source: s, target: d, rel, w }) }

  const pluginId = addNode('plugin', 'kaogong', 'dsh-kaogong', { version: CAPABILITIES.plugin.version })

  // 生命周期链
  let prev: string | null = null
  for (const lc of CAPABILITIES.lifecycle) {
    const id = addNode('lifecycle', lc.stage, lc.stage, { desc: lc.desc })
    addEdge(pluginId, id, 'registers')
    if (prev) addEdge(prev, id, 'next')
    prev = id
  }

  // 视图 → 端点（消费边）
  const viewIds: any = {}
  for (const v of CAPABILITIES.views) viewIds[v.id] = addNode('view', v.id, v.label)
  // 宿主 UI 双入口（左沉浸 / 右并排）
  for (const en of CAPABILITIES.entries || []) {
    const eid = addNode('entry', en.id, `${en.kind}:${en.id}`, { desc: en.desc })
    addEdge(pluginId, eid, 'registers')
    if (en.id === 'tab') addEdge(eid, viewIds['dashboard'], 'hosts')
    if (en.id === 'panel') addEdge(eid, viewIds['graph'], 'hosts')
  }
  // 传输通道（v1.4：同源主 / 独立端口兜底）
  for (const ch of CAPABILITIES.channels || []) {
    const cid = addNode('channel', ch.id, ch.mount, { desc: ch.desc, preferred: !!ch.preferred })
    addEdge(pluginId, cid, 'serves')
    if (ch.id === 'same-origin' && viewIds['dashboard']) addEdge(cid, viewIds['dashboard'], 'hosts')
  }
  const epIds: any = {}
  for (const ep of CAPABILITIES.endpoints) {
    epIds[ep.path] = addNode('endpoint', ep.path, ep.label, { consumers: ep.consumers.length })
    addEdge(pluginId, epIds[ep.path], 'produces')
    /**
     * 静态消费关系建图（BL-API-22/23 扩展）。
     *
     * 收敛前只处理 `ui:` 前缀 → `media:`（图片端点）与 `client:legacy-spa`
     * 两类消费者**完全不建边**，于是那 6 个端点在图上一律显示为「孤儿」，
     * 而它们的声明其实是如实的。这是「对账图只认识一种消费者前缀」的假漂移。
     *
     * 现在按 consumerLayer 分支处理：
     *   · `ui:<view>`   → 视图节点（consumed-by 到视图）
     *   · `media:<x>`   → 渲染层节点（consumed-by 到该媒体消费位）
     *   · `client:<x>`  → 客户端基础设施节点（同上）
     * 只有**真正无人使用**的端点才继续显示为孤儿。
     */
    for (const c of ep.consumers) {
      const layer = consumerLayer(c)
      if (layer === 'view') {
        const vv = viewIds[String(c).slice(3)]
        if (vv) addEdge(epIds[ep.path], vv, 'consumed-by')
      } else if (layer === 'media') {
        // 媒体层：服务端拼 URL + 渲染层 <img> 取流，是**真实消费** → 建边
        const cid = addNode('channel', String(c), String(c), { layer })
        addEdge(epIds[ep.path], cid, 'consumed-by')
      } else if (layer === 'server') {
        /**
         * 服务端内嵌层（`server:embedded`）**要建消费边**（BL-API-24）。
         *
         * 与 `client:legacy-spa` 的区别：那一类是「消费者消失了」（不建边，如实显孤儿）；
         * 这一类是「消费者是另一个端点的响应体」——**数据确实到了用户眼前**
         * （`/api/pool/health` 的快照嵌在 `/pool/status` 里，repos 的作业嵌在 `/repos` 里）。
         * 不建边会让它们被误判成孤儿，而它们其实有真实用户价值。
         * 建一个 `channel:server:*` 节点表达「由服务端内嵌供给」。
         */
        const cid = addNode('channel', String(c), String(c), { layer })
        addEdge(epIds[ep.path], cid, 'consumed-by')
      }
      /**
       * `client:legacy-spa` **刻意不建消费边**（BL-API-23）。
       *
       * 语义是「消费者随旧 SPA 一起消失了」——建边会让图显示「有人用」，
       * 而那正是本轮要消除的假绿（v1.8 白名单假阳性同族）。
       * 不建边 → 端点如实显示为孤儿，白盒面板能看见「这两个端点已无活跃消费方」。
       * `client:` 的其它值（如 `client:discovery`）是活的，仍应建边。
       */
      /**
       * `client:` 层的建边规则（BL-API-24 扩展）：
       *   · `client:legacy-spa` —— 消费者随旧 SPA 消失 → **不建边**（如实显孤儿）
       *   · `client:unused`     —— 客户端从不直接调用 → **不建边**（同上，也是如实显孤儿）
       *   · 其它（如 `client:discovery`）—— 是活的客户端基础设施 → 建边
       *
       * 「不建边」不等于「这个端点没价值」：孤儿集是**对账信号**，
       * 让白盒面板能看见「这些端点当前没有活跃消费方」，而不是假装有人用。
       */
      else if (layer === 'client' && String(c) !== 'client:legacy-spa' && String(c) !== 'client:unused') {
        const cid = addNode('channel', String(c), String(c), { layer })
        addEdge(epIds[ep.path], cid, 'consumed-by')
      }
    }
  }

  // 工具 → 端点
  for (const t of CAPABILITIES.tools) {
    const tid = addNode('tool', t.name, t.name, { class: t.class })
    addEdge(pluginId, tid, 'registers')
    for (const dep of t.depends) addEdge(tid, epIds[dep], 'consumes')
  }

  // 题库数据域
  if (banks && banks.banks) {
    const domain = addNode('domain', 'repos', '本地题库域', { ready: banks.ready, total: banks.total })
    addEdge(pluginId, domain, 'contains')
    for (const [key, info] of entries(banks.banks)) {
      const rid = addNode('repo', key, key, { exists: info.exists, desc: info.desc })
      addEdge(domain, rid, 'contains')
      if (key === 'xingcezhenti') {
        for (const [mname, minfo] of entries((modules && modules.modules) || {})) {
          const mid = addNode('module', mname, mname, { files: minfo.fileCount })
          addEdge(rid, mid, 'contains')
          addEdge(mid, epIds['/api/questions'], 'feeds')
        }
      }
      if (key === 'kaogong-skill') {
        for (const topic of CAPABILITIES.methodTopics) {
          const mtid = addNode('method', topic, topic)
          addEdge(rid, mtid, 'contains')
          addEdge(mtid, epIds['/api/method'], 'feeds')
        }
      }
    }
  }

  // 计划域
  if (plan && plan.phases) {
    const pd = addNode('domain', 'plan', '30天计划', {})
    addEdge(pluginId, pd, 'contains')
    for (const ph of plan.phases) {
      const phid = addNode('phase', ph.name, ph.name, { days: `${ph.startDay}-${ph.endDay}` })
      addEdge(pd, phid, 'contains')
      for (const d of plan.days.filter((x: any) => x.phase === ph.name)) {
        addEdge(phid, addNode('day', 'D' + d.day, 'D' + d.day, { title: d.title }), 'contains')
      }
    }
  }

  return { nodes, edges }
}

// ── PageRank 幂迭代：已收敛到 shared/kernel.ts（顶部 re-export）──

// ── Union-Find 弱连通分量 ──
export function components(nodes: any, edges: any) {
  const parent: any = {}
  const find = (x: any) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const union = (a: any, b: any) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb }
  for (const x of nodes) parent[x.id] = x.id
  for (const e of edges) { if (parent[e.source] !== undefined && parent[e.target] !== undefined) union(e.source, e.target) }
  const groups: any = {}
  for (const x of nodes) { const r = find(x.id); (groups[r] = groups[r] || []).push(x.id) }
  return Object.values(groups)
}

/**
 * 边的**语义分类**（孤儿判据的唯一事实源，cycle-76 · BL-API-15）。
 *
 * ── 收敛前的缺陷（P0：判据恒假 = 假绿）──
 *   旧判据是「入度为 0」：`degree[x.id].in === 0`。
 *   而 `buildGraph` 给**每个端点**都加了 `plugin --produces--> endpoint` 边（82 条），
 *   于是每个端点入度恒 ≥ 1 → **`orphans` 永远是空数组**。
 *   三重后果：白盒「孤儿端点」面板永远 0；`healthScore` 连通性项恒 100%（虚高）；
 *   smoke 只断言 `Array.isArray(orphans)` → 测不出恒空。
 *
 * ── 修了两处（只修第一处不够）──
 *   **① 边的语义**：`produces`（插件产出）、`registers`（插件注册）、`contains`（域包含）、
 *   `hosts`（入口承载）、`serves`（通道服务）、`next`（生命周期链）都是**生产者视角**，
 *   表达「系统拥有它」，恰恰不能证明「有人在用」。只有 `consumed-by`/`consumes` 是消费证据。
 *
 *   **② 边的方向**（更隐蔽）：消费边的写法是
 *     `addEdge(endpoint, view, 'consumed-by')`  // 端点 --被消费--> 视图
 *     `addEdge(tool, endpoint, 'consumes')`     // 工具 --消费--> 端点
 *   即**消费方是 target**。所以端点的消费证据是它的 **`consumed-by` 出边**，
 *   视图/工具的是**入边**。只修 ① 不清方向时实测得 73 端点 + 6 工具「孤儿」，
 *   其中 `/api/questions` 这种高频端点在列——方向搞反的直接证据。
 *
 *   **一句话：判断「谁没被用」必须按节点角色选择边的方向，不能一套口径套所有类型。**
 *
 * 这条判据与 v1.8 遥测口径、R28 打包卫生、cycle-19 UI 壳混入对账同属一条纪律：
 * **「声明 vs 运行态」的对账，两侧必须用同一个语义定义**。
 */
export const KG_EDGE_REL = {
  /** 生产者视角：系统拥有该节点（**不构成消费证据**） */
  production: ['produces', 'registers', 'contains', 'hosts', 'serves', 'next'],
  /** 消费者视角（端点侧：出边 `consumed-by` + 入边 `consumes`） */
  consumption: ['consumed-by', 'consumes'],
} as const

// ── 图指标 + 健康度评分 ──
export function graphMetrics(nodes: any, edges: any) {
  const V = nodes.length, E = edges.length
  const density = V > 1 ? (E / (V * (V - 1))) : 0
  const degree: any = {}
  for (const x of nodes) degree[x.id] = { in: 0, out: 0 }
  /**
   * 按方向分开累计消费证据（孤儿判据专用）：
   *   · consumedOut：作为 source 的 `consumed-by` 出边数（端点被声明消费）
   *   · consumedIn ：作为 target 的消费边数（工具被点用 / 视图被指向）
   *   · consumesOut：作为 source 的 `consumes` 出边数（工具吃端点）
   */
  const consumedOut: any = {}
  const consumedIn: any = {}
  const consumesOut: any = {}
  for (const x of nodes) { consumedOut[x.id] = 0; consumedIn[x.id] = 0; consumesOut[x.id] = 0 }
  for (const e of edges) {
    if (degree[e.source]) degree[e.source].out++
    if (degree[e.target]) degree[e.target].in++
    const rel = String(e.rel)
    if (rel === 'consumed-by') {
      if (consumedOut[e.source] !== undefined) consumedOut[e.source]++
      if (consumedIn[e.target] !== undefined) consumedIn[e.target]++
    } else if (rel === 'consumes') {
      if (consumedIn[e.target] !== undefined) consumedIn[e.target]++
      if (consumesOut[e.source] !== undefined) consumesOut[e.source]++
    }
  }
  /**
   * 孤儿：**无任何消费方**的可消费节点。判据按角色分方向（见上方注释「②」）：
   *   · endpoint → 没人声明消费它（consumedOut=0）也没工具吃它（consumedIn=0）
   *   · tool     → 没被调用（consumedIn=0）且自己不消费任何端点（consumesOut=0）
   *   · view     → 没被任何端点指向（consumedIn=0）
   */
  const orphans = nodes
    .filter((x: any) => ['endpoint', 'tool', 'view'].includes(x.type))
    .filter((x: any) => {
      if (x.type === 'endpoint') return (consumedOut[x.id] || 0) === 0 && (consumedIn[x.id] || 0) === 0
      if (x.type === 'tool') return (consumedIn[x.id] || 0) === 0 && (consumesOut[x.id] || 0) === 0
      return (consumedIn[x.id] || 0) === 0
    })
    .map((x: any) => x.id)
  const comps = components(nodes, edges)
  const rank = pageRank(nodes, edges)
  return {
    V, E, density: +density.toFixed(4), orphans, components: comps.length, rank,
    /**
     * 判据口径可观测：白盒能看出「孤儿 = 0」是**真的没人用**还是**判据没在工作**。
     * 与 BL-UI-11（健康度把「未消费」当不健康）同一纪律：
     * 指标必须能自证口径，否则数字为 0 时无人能分辨真假。
     */
    orphanBasis: 'consumption-by-role-direction',
    orphanCount: orphans.length,
  }
}

// ── 插件健康度（可解释加权模型）──
// H = w1·连通性 + w2·消费活跃度 + w3·延迟达标率 + w4·(1-错误率) + w5·数据就绪率
export function healthScore({ metrics, telemetry, banks, endpointsCount }: any = {}) {
  const connectivity = metrics.V > 0 ? Math.max(0, 1 - metrics.orphans.length / Math.max(1, metrics.V)) : 0
  const activeRate = metrics.V > 0 ? metrics.density * 10 : 0 // 密度小，放大
  const eps: any = telemetry?.endpoints || {}
  const totalReq = (Object.values(eps) as any[]).reduce((s: number, e: any) => s + (e.count || 0), 0)
  const totalErr = (Object.values(eps) as any[]).reduce((s: number, e: any) => s + (e.errors || 0), 0)
  const errRate = totalReq ? totalErr / totalReq : 0
  const p95All = (Object.values(eps) as any[]).map((e: any) => e.p95 || 0)
  const latencyOk = p95All.length ? p95All.filter(p => p < 200).length / p95All.length : 1
  const dataReady = banks && banks.total ? banks.ready / banks.total : 0
  const W = { connectivity: 0.25, activity: 0.2, latency: 0.2, errors: 0.15, data: 0.2 }
  const H = W.connectivity * Math.min(1, connectivity + activeRate) +
            W.activity * Math.min(1, totalReq > 0 ? 1 : 0.5) +
            W.latency * latencyOk +
            W.errors * (1 - errRate) +
            W.data * dataReady
  return {
    total: +(H * 100).toFixed(1),
    factors: {
      connectivity: +connectivity.toFixed(3),
      requestActivity: totalReq,
      errorRate: +errRate.toFixed(4),
      latencyP95Ok: +latencyOk.toFixed(3),
      dataReady: +dataReady.toFixed(3),
    },
    weights: W,
  }
}

// ══════════════════════════════════════════════════════════════════════════
// cycle-12 图数据层（v1.8.0）：类型元数据 + 交互式图谱分析算法族
//
// 设计约束（docs/design/cycle-12-contract.md §2）：
//  - NODE_META / EDGE_META 是节点/边视觉语义的**单一事实源**，client 视图与
//    /api/graph 同时消费，避免「颜色/标签各写一份」导致的能力矩阵漂移。
//  - 全部算法是**纯函数**：不修改入参（nodes/edges 只读，内部一律复制/索引），
//    输出仅依赖入参内容而与插入顺序无关（必要时字典序排序），因此同输入
//    两次调用结果深相等（可复现，smoke 可断言）。
//  - 节点量级 V≈300-600、E≈1-2k：算法均为 O(V+E) / O(V·E) / O(V·k²) 量级，
//    实测整包 < 20ms；无递归（BFS/显式队列/迭代），不会爆栈。
// ══════════════════════════════════════════════════════════════════════════

/**
 * 节点类型元数据：label 中文名 / color 画布色 / icon 图标 / layer 分层序（0..6）
 * layer 同时作为 layeredLayout 的兜底分层语义（拓扑分层失败时仍可排布）。
 */
export const NODE_META = {
  // icon 空串 = 图谱用「色点 + 文字」表达节点类型（与 client graph-analytics 降级副本同构）；
  // 历史曾用 emoji 作文本前缀，跨字体渲染漂移且屏幕阅读器会朗读图标名，故统一去字形。
  plugin:    { label: '插件',   color: '#6366f1', icon: '', layer: 0 },
  lifecycle: { label: '生命周期', color: '#0ea5e9', icon: '', layer: 1 },
  entry:     { label: '入口',   color: '#8b5cf6', icon: '', layer: 1 },
  channel:   { label: '通道',   color: '#14b8a6', icon: '', layer: 1 },
  view:      { label: '视图',   color: '#f59e0b', icon: '', layer: 2 },
  endpoint:  { label: '端点',   color: '#3b82f6', icon: '', layer: 2 },
  tool:      { label: '工具',   color: '#ec4899', icon: '', layer: 2 },
  domain:    { label: '数据域', color: '#10b981', icon: '', layer: 3 },
  repo:      { label: '仓库',   color: '#64748b', icon: '', layer: 4 },
  module:    { label: '模块',   color: '#84cc16', icon: '', layer: 5 },
  method:    { label: '方法论', color: '#a855f7', icon: '', layer: 5 },
  phase:     { label: '阶段',   color: '#f97316', icon: '', layer: 5 },
  day:       { label: '日',     color: '#94a3b8', icon: '·',  layer: 6 },
}

/** 边类型元数据：label 中文关系名 / color 连线色（图例直接由此渲染） */
export const EDGE_META = {
  contains:    { label: '包含', color: '#94a3b8' },
  produces:    { label: '生产', color: '#3b82f6' },
  consumes:    { label: '消费', color: '#10b981' },
  registers:   { label: '注册', color: '#6366f1' },
  serves:      { label: '服务', color: '#14b8a6' },
  hosts:       { label: '承载', color: '#8b5cf6' },
  next:        { label: '下一阶段', color: '#0ea5e9' },
  'consumed-by': { label: '被消费', color: '#f59e0b' },
  feeds:       { label: '喂给', color: '#84cc16' },
}

// ── 内部工具：无向邻接表（去自环、去重、邻居字典序）──────────────────────
// 确定性基石：所有依赖邻居遍历顺序的算法都走这张表，保证与 edges 的插入
// 顺序无关。复杂度 O(V+E)。不修改入参。
function undirectedAdj(nodes: any[], edges: any[]): Map<string, string[]> {
  const bags = new Map<string, Set<string>>()
  for (const n of nodes) if (n && n.id !== undefined && !bags.has(n.id)) bags.set(n.id, new Set())
  for (const e of edges) {
    if (!e) continue
    const s = e.source, t = e.target
    const a = bags.get(s), b = bags.get(t)
    if (!a || !b || s === t) continue
    a.add(t); b.add(s)
  }
  const adj = new Map<string, string[]>()
  for (const [id, bag] of bags) adj.set(id, [...bag].sort())
  return adj
}

/**
 * 出入度分析 —— O(V+E)。
 * @returns degree: { [id]: {in,out,total} }；stats: 极值/均值/中位数/次数直方图。
 * 直方图按 deg 升序，仅列出实际出现的度数（含 0），便于前端稀疏渲染。
 */
export function degreeAnalysis(nodes: any[] = [], edges: any[] = []) {
  const degree: any = {}
  for (const n of nodes) degree[n.id] = { in: 0, out: 0, total: 0 }
  for (const e of edges) {
    if (!e) continue
    if (degree[e.source]) degree[e.source].out++
    if (degree[e.target]) degree[e.target].in++
  }
  for (const n of nodes) { const d = degree[n.id]; d.total = d.in + d.out }
  const totals = nodes.map(n => degree[n.id].total).sort((a, b) => a - b)
  const sum = totals.reduce((s, x) => s + x, 0)
  const max = totals.length ? totals[totals.length - 1] : 0
  const avg = totals.length ? +(sum / totals.length).toFixed(2) : 0
  const median = !totals.length ? 0
    : totals.length % 2 ? totals[(totals.length - 1) / 2]
    : +((totals[totals.length / 2 - 1] + totals[totals.length / 2]) / 2).toFixed(2)
  const counts: any = {}
  for (const t of totals) counts[t] = (counts[t] || 0) + 1
  const histogram = Object.keys(counts).map(Number).sort((a, b) => a - b)
    .map(deg => ({ deg, count: counts[deg] }))
  return { degree, stats: { max, avg, median, histogram } }
}

/**
 * 标签传播社区发现（异步 LPA）—— 最坏 O(maxIter·E)，maxIter≤20。
 * 确定性：节点按 id 字典序扫描、邻居已排序、平票取字典序最小标签，
 * 无随机洗牌；迭代到无变化即提前退出。maxIter 兜底防振荡。
 * @returns [{id,size,members}] —— 按 size 降序、id 字典序；members 升序；
 *          社区 id 取「最小成员 id」，保证 id ∈ members 且全局唯一。
 */
export function labelPropagation(nodes: any[] = [], edges: any[] = [], { maxIter = 20 } = {}) {
  const ids = nodes.map(n => n.id).sort()
  const adj = undirectedAdj(nodes, edges)
  const label = new Map<string, string>()
  for (const id of ids) label.set(id, id)
  let iter = 0
  let changed = true
  while (changed && iter < maxIter) {
    changed = false; iter++
    for (const id of ids) {
      const counts = new Map<string, number>()
      for (const nb of adj.get(id) || []) {
        const lb = label.get(nb)
        counts.set(String(lb), (counts.get(String(lb)) || 0) + 1)
      }
      if (!counts.size) continue
      // 平票裁决：计数最大且标签字典序最小（排序后取首个达标项）
      let best: string | null = null, bestCount = 0
      for (const [lb, c] of [...counts].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0))) {
        if (c > bestCount) { best = lb; bestCount = c }
      }
      if (best && best !== label.get(id)) { label.set(id, best); changed = true }
    }
  }
  const groups = new Map<string, string[]>()
  for (const id of ids) {
    const lb = label.get(id)
    if (!groups.has(String(lb))) groups.set(String(lb), [])
    groups.get(String(lb))!.push(id)
  }
  const out = [...groups.values()].map(members => {
    const sorted = members.slice().sort()
    return { id: sorted[0], size: sorted.length, members: sorted }
  })
  out.sort((a, b) => b.size - a.size || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return out
}

/**
 * 无向集聚系数（Watts-Strogatz）—— O(V·k²)，k 为平均度（本图 ~5，很快）。
 * c(v) = 2·links(v) / (k·(k-1))，k<2 记 0；avg 只对 k≥2 的节点取平均。
 * @returns {avg, top:[{id,c}]} —— top 按 c 降序 / id 升序，取前 10。
 */
export function clusteringCoefficient(nodes: any[] = [], edges: any[] = []) {
  const adj = undirectedAdj(nodes, edges)
  const ids = [...adj.keys()].sort()
  const nbSets = new Map<string, Set<string>>()
  for (const id of ids) nbSets.set(id, new Set(adj.get(id)))
  const coef: any = {}
  let sum = 0, cnt = 0
  for (const id of ids) {
    const nb = adj.get(id)!
    const k = nb.length
    if (k < 2) { coef[id] = 0; continue }
    let links = 0
    for (let i = 0; i < k; i++) {
      const set = nbSets.get(nb[i]!)!
      for (let j = i + 1; j < k; j++) if (set.has(nb[j]!)) links++
    }
    const c = (2 * links) / (k * (k - 1))
    coef[id] = +c.toFixed(4)
    sum += c; cnt++
  }
  const avg = cnt ? +(sum / cnt).toFixed(4) : 0
  const top = ids.map(id => ({ id, c: coef[id] }))
    .sort((a, b) => b.c - a.c || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 10)
  return { avg, top }
}

/**
 * Brandes 介数中心性（无向、无权）—— O(V·E)，V=600/E=2k 实测 ~20ms。
 * 每源一次 BFS：sigma 记最短路条数、d 记层深；回推按 sigma 比例累加依赖量。
 * 实现细节：节点先映射为整数下标，σ/dist/delta 用 TypedArray，避免每源
 * 重建 O(V) 个 Map/数组（原 Map 版 600 节点实测 320ms，TypedArray 版 ~20ms）。
 * 归一化：无向图除以 ((V-1)(V-2)/2)，score 落在 0..1（极端稠密图 σ 溢出时
 * 该节点记 0，保证输出始终有限可 JSON 化）。
 * @returns [{id,score}] —— 按 score 降序 / id 升序，取前 20。
 */
export function brandesBetweenness(nodes: any[] = [], edges: any[] = []) {
  const adj = undirectedAdj(nodes, edges)
  const ids = [...adj.keys()].sort()
  const n = ids.length
  if (n < 3) return ids.map(id => ({ id, score: 0 }))
  const idx = new Map<string, number>()
  for (let i = 0; i < n; i++) idx.set(ids[i], i)
  const adjIdx: number[][] = ids.map(id => adj.get(id)!.map(x => idx.get(x)!))
  // 前驱表用「CSR 式链表」而非 Array<number[]>：每源零分配、零 GC 抖动。
  // 容量上界 = 邻接表条目总数（每源每条 BFS 边最多贡献 1 个前驱条目）。
  let cap = 0
  for (const a of adjIdx) cap += a.length
  const prevHead = new Int32Array(n)
  const prevFrom = new Int32Array(cap + 1)
  const prevNext = new Int32Array(cap + 1)
  const CB = new Float64Array(n)
  const sigma = new Float64Array(n)
  const delta = new Float64Array(n)
  const dist = new Int32Array(n)
  const stack = new Int32Array(n)
  const order = new Int32Array(n)
  for (let s = 0; s < n; s++) {
    sigma.fill(0); delta.fill(0); dist.fill(-1); prevHead.fill(-1)
    sigma[s] = 1; dist[s] = 0
    let qh = 0, qt = 0, sp = 0, pc = 0
    order[qt++] = s
    while (qh < qt) {
      const v = order[qh++]
      stack[sp++] = v
      const dv = dist[v] + 1
      for (const w of adjIdx[v]) {
        if (dist[w] < 0) { dist[w] = dv; order[qt++] = w }
        if (dist[w] === dv) {
          sigma[w] += sigma[v]
          if (!isFinite(sigma[w])) sigma[w] = 1e300 // 极端稠密图防溢出（保守截断）
          prevFrom[pc] = v; prevNext[pc] = prevHead[w]; prevHead[w] = pc; pc++
        }
      }
    }
    while (sp > 0) {
      const w = stack[--sp]
      const sw = sigma[w]
      let e = prevHead[w]
      while (e !== -1) {
        const v = prevFrom[e]
        if (sw > 0) delta[v] += (sigma[v] / sw) * (1 + delta[w])
        e = prevNext[e]
      }
      if (w !== s) CB[w] += delta[w]
    }
  }
  const norm = 1 / (((n - 1) * (n - 2)) / 2)
  const out: any[] = []
  for (let i = 0; i < n; i++) {
    const score = CB[i] * norm
    out.push({ id: ids[i], score: isFinite(score) ? +score.toFixed(4) : 0 })
  }
  return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 20)
}

/**
 * Kahn 拓扑最长路径分层 —— O(V+E)。
 * layer(v) = max(layer(前驱)) + 1；入度为 0 的节点为第 0 层。
 * 环内剩余节点（Kahn 无法出队）统一置于 maxLayer+1，保证「分层覆盖全部节点」
 * 这一不变量恒成立（测绘场景覆盖率优先于环内精确深度）。
 * @returns {layer:{[id]:number}, maxLayer}
 */
export function topoLayers(nodes: any[] = [], edges: any[] = []) {
  const ids = nodes.map(n => n.id).sort()
  const inDeg = new Map<string, number>()
  const outAdj = new Map<string, string[]>()
  for (const id of ids) { inDeg.set(id, 0); outAdj.set(id, []) }
  for (const e of edges) {
    if (!e || !inDeg.has(e.source) || !inDeg.has(e.target)) continue
    outAdj.get(e.source)!.push(e.target)
    inDeg.set(e.target, inDeg.get(e.target)! + 1)
  }
  for (const id of ids) outAdj.get(id)!.sort()
  const layer = new Map<string, number>()
  for (const id of ids) layer.set(id, 0)
  // 初始队列即已按字典序（ids 有序），后续入队顺序由出邻表有序保证 → 确定性
  const queue = ids.filter(id => inDeg.get(id) === 0)
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi]
    for (const w of outAdj.get(v)!) {
      if (layer.get(w)! < layer.get(v)! + 1) layer.set(w, layer.get(v)! + 1)
      inDeg.set(w, inDeg.get(w)! - 1)
      if (inDeg.get(w)! === 0) queue.push(w)
    }
  }
  let maxLayer = 0
  for (const id of ids) maxLayer = Math.max(maxLayer, layer.get(id)!)
  const leftover = ids.filter(id => inDeg.get(id)! > 0)
  if (leftover.length) {
    const tail = maxLayer + 1
    for (const id of leftover) layer.set(id, tail)
    maxLayer = tail
  }
  const out: any = {}
  for (const id of ids) out[id] = layer.get(id)
  return { layer: out, maxLayer }
}

/**
 * 无向 BFS 最短路 —— O(V+E)。
 * @returns {found, path, length}：未找到时 path=[] / length=0；
 *          from===to 视为 found 且 length=0；未知节点直接 not-found。
 */
export function shortestPath(nodes: any[] = [], edges: any[] = [], from: string, to: string) {
  const adj = undirectedAdj(nodes, edges)
  if (!from || !to || !adj.has(from) || !adj.has(to)) return { found: false, path: [], length: 0 }
  if (from === to) return { found: true, path: [from], length: 0 }
  const prev = new Map<string, string>()
  const seen = new Set<string>([from])
  const queue: string[] = [from]
  let found = false
  for (let qi = 0; qi < queue.length && !found; qi++) {
    const v = queue[qi]
    for (const w of adj.get(v)!) {
      if (seen.has(w)) continue
      seen.add(w); prev.set(w, v)
      if (w === to) { found = true; break }
      queue.push(w)
    }
  }
  if (!found) return { found: false, path: [], length: 0 }
  const rev: string[] = [to]
  while (rev[rev.length - 1] !== from) rev.push(prev.get(rev[rev.length - 1])!)
  const path = rev.reverse()
  return { found: true, path, length: path.length - 1 }
}

/**
 * k 跳邻域（无向）—— O(V+E)。
 * depth 内部 clamp 到 1..3（HTTP 层同样 clamp，双保险）。
 * @returns {center, depth, nodes:[node], edges:[edge]}：nodes 按 id 升序，
 *          edges 为两端都在邻域内的原始边（source,target,rel 三级排序）。
 */
export function neighborhood(nodes: any[] = [], edges: any[] = [], id: string, depth = 1) {
  const d = Math.max(1, Math.min(3, Math.floor(Number(depth) || 1)))
  const adj = undirectedAdj(nodes, edges)
  if (!id || !adj.has(id)) return { center: id, depth: d, nodes: [], edges: [] }
  const seen = new Set<string>([id])
  let frontier: string[] = [id]
  for (let k = 0; k < d; k++) {
    const next: string[] = []
    for (const v of frontier) {
      for (const w of adj.get(v)!) {
        if (seen.has(w)) continue
        seen.add(w); next.push(w)
      }
    }
    if (!next.length) break
    frontier = next
  }
  const byId = new Map<string, any>()
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const ns = [...seen].sort().map(x => byId.get(x))
  const es = edges.filter(e => e && seen.has(e.source) && seen.has(e.target)).slice()
  es.sort((a, b) => {
    if (a.source !== b.source) return a.source < b.source ? -1 : 1
    if (a.target !== b.target) return a.target < b.target ? -1 : 1
    return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0
  })
  return { center: id, depth: d, nodes: ns, edges: es }
}

/**
 * 反向可达（影响面）—— O(V+E)。
 * 沿边反向 BFS：谁会因为 node 变化而受影响。dependents 含自身（自反性），
 * 按 id 升序返回，count = dependents.length。
 */
export function reverseReach(nodes: any[] = [], edges: any[] = [], id: string) {
  const ids = nodes.map(n => n.id)
  const known = new Set(ids)
  if (!id || !known.has(id)) return { node: id, dependents: [], count: 0 }
  const radj = new Map<string, string[]>()
  for (const x of ids) radj.set(x, [])
  for (const e of edges) {
    if (!e || !radj.has(e.target) || !radj.has(e.source)) continue
    radj.get(e.target)!.push(e.source)
  }
  for (const x of ids) radj.get(x)!.sort()
  const seen = new Set<string>([id])
  const queue: string[] = [id]
  for (let qi = 0; qi < queue.length; qi++) {
    for (const w of radj.get(queue[qi])!) {
      if (seen.has(w)) continue
      seen.add(w); queue.push(w)
    }
  }
  // 自反闭包：影响面必须包含被查节点自身（语义 = 「改动此节点会波及的集合」，
  // 该节点本身当然在其中）。原实现返回 strict 反向可达（不含自身），
  // 会让 UI 上的「影响面 count」比实际少 1，且自反性测试失败。
  const dependents = [...seen].sort()
  return { node: id, dependents, count: dependents.length }
}

/**
 * 确定性分层布局（canvas 用）—— O(V+E)。
 * y 轴 = 拓扑层号归一化（单层时 0.5）；x 轴 = 同层内按 id 字典序均匀铺开
 * （同层单节点时居中）。输出坐标全部落在 0..1，宽度/高度归一为 1。
 * @returns {id:{x,y}, width, height}
 */
export function layeredLayout(nodes: any[] = [], edges: any[] = []) {
  const ids = nodes.map(n => n.id).sort()
  if (!ids.length) return { id: {}, width: 1, height: 1 }
  const { layer, maxLayer } = topoLayers(nodes, edges)
  const cols = maxLayer + 1
  const byLayer: string[][] = []
  for (let l = 0; l < cols; l++) byLayer.push([])
  for (const id of ids) byLayer[layer[id]].push(id) // ids 已排序 → 层内天然有序
  const pos: any = {}
  for (let l = 0; l < cols; l++) {
    const arr = byLayer[l]
    const y = cols > 1 ? +(l / (cols - 1)).toFixed(4) : 0.5
    for (let i = 0; i < arr.length; i++) {
      const x = arr.length > 1 ? +(i / (arr.length - 1)).toFixed(4) : 0.5
      pos[arr[i]] = { x, y }
    }
  }
  return { id: pos, width: 1, height: 1 }
}
