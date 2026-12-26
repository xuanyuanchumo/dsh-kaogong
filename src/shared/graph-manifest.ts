/**
 * shared/graph-manifest.ts — 能力图的**语义与算法族**（从 manifest.ts 按职责拆分，BL-SPLIT-01）
 *
 * ── 为什么从 manifest.ts 拆出来 ──
 *   拆分前 manifest.ts 1162 行，实际住着**两个不相干的职责**：
 *     ① 能力声明（CAPABILITIES / REPOS_META / HUASHENG13_META / SELF_META / consumer 词表）
 *        —— 全是字面量，改一次端点就要动它；
 *     ② 图语义与九个图算法（NODE_META/EDGE_META + PageRank 邻接/标签传播/Brandes 中介性/
 *        拓扑分层/最短路径/邻域/反向可达/分层布局）
 *        —— 全是纯计算，与「声明了什么」无关。
 *
 *   两类读者完全不同：改端点的只关心 ①，调图谱参数的只关心 ②。
 *   放在一起的代价是**每次改端点都要在 900 行算法里找到自己那一行**，
 *   而每次调算法又要在能力声明里翻找。
 *
 * ── 分层契约（勿破坏）──
 *   本模块**不 import manifest.ts**。`buildGraph` 需要的 CAPABILITIES 由**调用方注入**——
 *   若在此 import，会形成 manifest ↔ graph-manifest 循环依赖，ES 模块求值顺序下
 *   极易触发 TDZ（`Cannot access 'CAPABILITIES' before initialization`）。
 *   注入后 buildGraph 成为**纯函数**：只依赖入参，可独立单测（这正是它应有的形态）。
 *
 * ── 确定性纪律（沿用原约定）──
 *   全部算法确定性：初始化用 id 散列而非 Math.random，遍历顺序固定。
 *   同输入两次输出必须深相等（smoke 有断言）。
 */
import { pageRank } from './kernel.js'
// 消费者词表：与 manifest 共用同一份（拆分后独立成无依赖模块，避免 manifest ↔ 本模块成环）
import { consumerLayer } from './consumer-vocab.js'

/** Object.entries 的类型保持辅助（与 manifest 同款；纯工具，零副作用） */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

/**
 * 图构建（能力图：插件/端点/视图/工具/渠道/生命周期的 produces/consumes 边）。
 *
 * ⚠️ **CAPABILITIES 必须由调用方注入**，不在本模块 import：
 *   本模块与 `manifest.ts`（能力声明的单一事实源）同层且被其 re-export，
 *   若在此 import CAPABILITIES 会形成 `manifest ↔ graph-manifest` 循环依赖。
 *   ES 模块的循环依赖在求值顺序上极易踩 TDZ（`Cannot access before initialization`），
 *   而注入后本函数是**纯函数**——只依赖入参，可独立单测。
 */
export function buildGraph({ banks, modules, telemetry, plan, capabilities }: any = {}) {
  /**
   * 能力声明由调用方注入（见函数头注释：避免 manifest ↔ graph-manifest 循环依赖）。
   *
   * ⚠️ 缺失时**响亮失败**，不静默返回空图：
   *   静默降级会让「忘了注入」表现为「图是空的」——调用方看到 nodes=[] 只会以为
   *   「没有数据」，而真相是「参数没传」。实测教训（BL-SPLIT-01 首次拆分）：
   *   `/api/graph` 返回 `nodes: undefined`，三个 smoke 用例报
   *   「actual value must be number or bigint, received undefined」——
   *   报错信息指向断言，完全不指向根因（传参）。**参数缺失是编程错误，不是运行时状况**，
   *   它不该被容错成一种合法的「空」。
   */
  if (!capabilities) {
    throw new Error(
      'buildGraph 缺少 capabilities 参数：图构建依赖能力声明（CAPABILITIES）。' +
      '请在调用点显式传入 buildGraph({ ..., capabilities: CAPABILITIES })。' +
      '（BL-SPLIT-01：拆分后不再隐式 import manifest，以避免循环依赖）'
    )
  }
  const CAPABILITIES = capabilities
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
    /**
     * ⚠️ 必须传 viewIds（BL-SPLIT-01 拆分的连带修正）：
     *   `consumerLayer` 拆到 consumer-vocab.ts 时去掉了「缺省读 CAPABILITIES」的回退
     *   （那会让该模块反向 import manifest → 成环）。于是它**要求调用方提供视图集合**。
     *
     *   漏传的后果不是报错，而是**静默把 `ui:<view>` 判成 unknown** →
     *   视图侧消费边一条都不建 → `/api/questions` `/api/check` `/api/wrong`
     *   全部显示为孤儿（ORPHAN-04 实测抓住）。
     *   这正是「拆分时改了函数契约，调用点必须同波次核对」的教科书案例。
     *
     * 本作用域里的 `viewIds` 是 `{viewId: nodeId}` 映射（建边要用 nodeId），
     * 而 consumerLayer 只问「这个 id 是不是视图」，故传键集即可。
     */
    const viewIdSet = new Set(Object.keys(viewIds))
    for (const c of ep.consumers) {
      const layer = consumerLayer(c, viewIdSet)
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

/**
 * 图密度 ρ 的**无向对口径**（MA-06 加固，2026-12-25）。
 *
 * ── 缺陷形态 ──
 *   旧式 `density = E / (V(V-1))` 是**有向**密度公式（分母是全序有向对数）。
 *   而本仓图谱 `consumed-by` 与 `consumes` 可以连向同一对节点（正向+反向），
 *   `addEdge` 也不去重 —— 一旦出现平行边或双向边，`E` 会超过 `V(V-1)/2`，
 *   于是**密度 > 1**；被 `healthScore` 的 `density * 10` 放大再 `Math.min(1, …)`
 *   截断后反而**饱和成满分**，连通性项失去区分度（健康分虚高）。
 *
 * 实测（当前真实图谱 V=124 / E=228）：无平行边/双向边，
 *   有向式 0.0149 · 无向对式 0.0299 —— 两个数都 ≤1。也就是说**当前未触发**，
 *   缺口属于「指标在合法输入下不满足值域不变量」的定义层问题。
 *
 * ── 修法 ──
 *   密度改按**无序节点对**去重后再除以 `V(V-1)/2`：任意多重边/反向边都不影响结果，
 *   值域恒 ∈[0,1]（可由量纲断言机器验证）。
 *   口径变化说明：对无平行边的图，无向密度恰好是有向式旧值的 **2 倍**（0.0149→0.0299）——
 *   这不是「值错了」，而是把「一条边只占一个无序对」这件事说清楚。
 *   健康分里的 `activeRate = density * 10` 在两种口径下都会饱和，它只作粗信号，
 *   不承担区分度（见 `healthScore` 内注释）。
 */
export function graphDensity(nodes: any, edges: any): number {
  const V = Array.isArray(nodes) ? nodes.length : 0
  if (V < 2) return 0
  const seen = new Set<string>()
  for (const e of (Array.isArray(edges) ? edges : [])) {
    const a = e && e.source, b = e && e.target
    if (a == null || b == null || a === b) continue
    seen.add(a < b ? a + '\u0000' + b : b + '\u0000' + a)   // 无序对去重（反向边/平行边只计一次）
  }
  const undirectedPairs = (V * (V - 1)) / 2
  return undirectedPairs > 0 ? Math.min(1, seen.size / undirectedPairs) : 0
}

// ── 图指标 + 健康度评分 ──
export function graphMetrics(nodes: any, edges: any) {
  const V = nodes.length, E = edges.length
  // MA-06：无向对口径（任意平行边/反向边不影响；值域恒 ∈[0,1]）
  const density = graphDensity(nodes, edges)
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
  /**
   * MA-06：密度小，放大 10 倍作为活跃度粗信号。**先 clamp 再放大**并整体限幅 ——
   * 密度本身已保证 ∈[0,1]，但调用方可能传入旧快照（有向式算出的值）或未来新指标；
   * 不 clamp 的话越界值会在 `Math.min(1, connectivity + activeRate)` 里把连通性项**饱和**，
   * 让「有孤儿端点」的图也拿满分（健康分虚高，失去诊断意义）。
   */
  const rawDensity = Number(metrics.density)
  const densitySafe = Number.isFinite(rawDensity) ? Math.min(1, Math.max(0, rawDensity)) : 0
  const activeRate = metrics.V > 0 ? densitySafe * 10 : 0 // 密度小，放大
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

/* ══ 图语义与算法族再导出（BL-SPLIT-01：拆分到 graph-algorithms.ts，对外 API 不变）══
 *
 * 消费方（client 视图 / server/http.ts / smoke 测试）此前从 manifest 取这些算法，
 * 拆分是内部结构治理，不改调用路径——再导出让「结构与 API」解耦：
 * 结构可以继续细化，API 保持稳定。
 */
export {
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
} from './graph-algorithms.js'
