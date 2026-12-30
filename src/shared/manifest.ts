/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */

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
// ── 消费者词表（拆分到 consumer-vocab.ts，此处再导出以保持对外 API 不变）──
export { CONSUMER_LAYERS, SHELL_CONSUMERS, MEDIA_CONSUMER_PREFIX, consumerLayer } from './consumer-vocab.js'

export const CAPABILITIES = {
  plugin: { id: 'kaogong', name: 'dsh-kaogong', version: '1.56.0', mode: 'offline-first' },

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
    { method: 'POST', path: '/api/pool/review', label: '统一池人工校验', consumers: ['ui:pool'], desc: '写入本机人工裁决（question_review 用户态，跨重建保留）；有效答案即时投影到详情、练习/图推/真题卷与错题快照' },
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

/* ══ 图语义与算法族（BL-SPLIT-01 拆分到 graph-manifest.ts，此处再导出保持 API 不变）══
 *
 * 为什么用 re-export 而不是让消费方改 import：
 *   `manifest.ts` 是「能力声明单一事实源」的稳定入口，全仓 import 面很广
 *   （server/http.ts、client 各视图、smoke/render 测试都从它取）。
 *   拆分是**内部结构治理**，不该让 40+ 个消费点跟着改路径——
 *   那会把一次重构扩散成一次全仓签名变更，风险远大于收益。
 *
 * 消费方若只关心图算法（不关心能力声明），可直接 import graph-manifest，
 * 拿到更小的模块图；两种写法都合法，行为完全相同。
 */
export {
  buildGraph,
  components,
  KG_EDGE_REL,
  graphMetrics,
  healthScore,
  NODE_META,
  EDGE_META,
  degreeAnalysis,
  labelPropagation,
  clusteringCoefficient,
  brandesBetweenness,
  topoLayers,
  shortestPath,
  neighborhood,
  reverseReach,
  layeredLayout,
} from './graph-manifest.js'
