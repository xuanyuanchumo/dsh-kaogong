/**
 * shared/consumer-vocab.ts — 端点/媒体消费者的**词表与分层判定**（BL-SPLIT-01 从 manifest 拆出）
 *
 * ── 为什么单独成模块 ──
 *   这套词表被**两处**消费：
 *     · `manifest.ts` 的 `CAPABILITIES.endpoints[].consumers` 声明（要按层归类字符串）；
 *     · `graph-manifest.ts` 的 `buildGraph`（要把消费关系建成图边——
 *       `ui:` → 视图节点、`media:` → 渲染层、`tool:`/`server:`/`client:` → 各自基础设施节点）。
 *
 *   此前它在 manifest.ts 里，拆分时若跟着算法走则 manifest 要用它就得反向 import；
 *   若留在 manifest 则算法模块要 import manifest → 循环依赖。
 *   抽成**第三个无依赖模块**是唯一无环解，也符合它本身的语义：
 *   「消费者命名法的契约」本来就不属于任何一方，而是两者共同遵守的约定。
 *
 * ── 分层判定的业务含义（改之前先读）──
 *   `view`     —— `ui:<id>` 且该 id 是真实视图（在 CAPABILITIES.views 里）
 *   `shell`    —— `ui:<id>` 但不是视图（面板头/信标条等），显式登记在 SHELL_CONSUMERS
 *   `tool`     —— `tool:<name>` 宿主工具直接调用
 *   `media`    —— `media:<x>` 服务端拼 URL、浏览器经 <img> 取流（真实消费）
 *   `server`   —— `server:<x>` 服务端内嵌（随父端点返回，无独立调用点）
 *   `client`   —— `client:<x>` 客户端基础设施（发现/兜底/已退役消费者）
 *   `unknown`  —— 未登记前缀（**必须可见**，不许静默归入任一层）
 *
 * ⚠️ 本模块零依赖（不 import 任何本仓模块）——它必须能被 manifest 与 graph-manifest
 *    同时 import 而不引入环。新增词表项时保持这一点。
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
    /**
     * ⚠️ 本模块**零依赖**（BL-SPLIT-01 拆分纪律），故不复用 CAPABILITIES 作缺省值：
     *   那会让它反向依赖 manifest，而 manifest 与 graph-manifest 都要 import 本模块 → 成环。
     *
     * 无 `viewIds` 时返回 unknown 而非 view：
     *   「无法判定这个 ui: id 是不是视图」与「它是视图」是两件事。
     *   前者必须显式暴露（unknown 层可被对账面板看见），后者是断言。
     *   静默当成 view 会让「写错的 consumer id」伪装成合法消费并建出错误的图边。
     *   调用方（buildGraph / 对账）本来就都持有 views 集合，传真值即可。
     */
    if (!viewIds) return 'unknown'
    return viewIds.has(id) ? 'view' : 'unknown'
  }
  if (s.startsWith('tool:')) return 'tool'
  if (s.startsWith('client:')) return 'client'
  return 'unknown'
}
