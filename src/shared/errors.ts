/**
 * shared/errors.ts — 统一错误体系（cycle-76 · BL-ERR-01）
 *
 * ── 为什么需要（现状缺陷，实测计数）──
 *   全仓 **96 处** `{ error: '中文串' }`，形状各不相同：
 *     `{error:'统一池未就绪'}` / `{error:'缺少 question'}` / `{error:'方法不允许：…'}`
 *     / `{ok:false, error:'…'}` / `{error:'…', ready:false}` / `{error:'…', ingesting:true}`
 *   后果（不是「不好看」，是**不可编程**）：
 *     ① 前端只能**字符串匹配**判断错误种类 —— `msg.includes('未就绪')`。
 *        本项目已因此踩过坑：改文案就改行为，且测试也锚在中文串上。
 *     ② 遥测只能按 HTTP 状态码分「错误/非错误」，而路由级错误刚才能映射 4xx
 *        （cycle-75 BL-SEC-07），业务错误仍 200 → **业务错误对监控不可见**。
 *     ③ 同一个语义在不同层写出不同形状：`{error}` vs `{ok:false,error}` vs
 *        `{error, hint}` —— 调用方要写三段兼容代码。
 *
 * ── 设计约束（本项目硬性纪律）──
 *   ① **零 npm 依赖**、零 IO；② 三层（Host/Server/Client）都能 import 且不拉进
 *      `node:*`（否则客户端 bundle 会炸，SMOKE-KERNEL-01 会红）；
 *   ③ **不破坏既有契约**：现有 `{error}` 字段必须原样保留（前端零改动可渐进迁移）。
 *
 * ── 形态 ──
 *   在既有响应里**追加**三个可选字段，一个都不删：
 *   ```json
 *   { "error": "统一池未就绪…", "code": "POOL_NOT_READY", "retryable": true, "hint": "…" }
 *   ```
 *   `code` 是大写下划线常量（机器判定），`error` 是中文文案（人读）。
 *   前端可逐步从 `includes('未就绪')` 迁到 `code === 'POOL_NOT_READY'`；不迁也能跑。
 */

/**
 * 错误码表（**唯一事实源**）。
 *
 * 命名纪律：`<域>_<情形>`，全大写 + 下划线；一个码只表达**一个**可编程判定的情形。
 * ❌ 反例：`GENERIC_ERROR`（无法判定，等于没有码）
 * ✅ 正例：`POOL_NOT_READY`（该做什么？重建或装题库）/ `QUOTA_CAPPED`（请求量被上限截断）
 *
 * `retryable` 语义：**同一请求稍后重试是否可能成功**。
 *   · true  = 暂时性（数据在入库、服务刚启、锁被占）
 *   · false = 请求本身有问题（缺参数、方法不对、路径不存在）——重试只是浪费
 */
export const ERROR_CODES = Object.freeze({
  /* ── 路由/协议层（可映射 4xx）── */
  METHOD_NOT_ALLOWED: { retryable: false, layer: 'route' },
  UNKNOWN_API: { retryable: false, layer: 'route' },
  BAD_REQUEST: { retryable: false, layer: 'route' },
  PAYLOAD_TOO_LARGE: { retryable: false, layer: 'route' },
  FORBIDDEN_ORIGIN: { retryable: false, layer: 'route' },
  FORBIDDEN_HOST: { retryable: false, layer: 'route' },
  FORBIDDEN_PATH: { retryable: false, layer: 'route' },

  /* ── 存储/数据层 ── */
  POOL_NOT_READY: { retryable: true, layer: 'data' },
  POOL_QUERY_FAILED: { retryable: true, layer: 'data' },
  DB_LOCKED: { retryable: true, layer: 'data' },
  DATA_ROOT_INVALID: { retryable: false, layer: 'data' },
  DATA_INGESTING: { retryable: true, layer: 'data' },
  SOURCE_MISSING: { retryable: false, layer: 'data' },

  /* ── 题库/题库管理 ── */
  REPO_NOT_INSTALLED: { retryable: false, layer: 'repo' },
  REPO_JOB_RUNNING: { retryable: true, layer: 'repo' },
  REPO_JOB_FAILED: { retryable: true, layer: 'repo' },
  REPO_TIMEOUT: { retryable: true, layer: 'repo' },
  REPO_NETWORK_FAILED: { retryable: true, layer: 'repo' },
  REPO_TLS_FAILED: { retryable: false, layer: 'repo' },
  REPO_AUTH_FAILED: { retryable: false, layer: 'repo' },
  MIRROR_INVALID: { retryable: false, layer: 'repo' },

  /* ── 业务域 ── */
  QUESTION_MISSING: { retryable: false, layer: 'biz' },
  QUESTION_NOT_ANSWERABLE: { retryable: false, layer: 'biz' },
  QUOTA_CAPPED: { retryable: false, layer: 'biz' },
  PAPER_NOT_FOUND: { retryable: false, layer: 'biz' },
  PAPER_EMPTY: { retryable: false, layer: 'biz' },
  ESSAY_NOT_SCORABLE: { retryable: false, layer: 'biz' },
  AI_UNAVAILABLE: { retryable: true, layer: 'biz' },
  IMAGE_UNSUPPORTED: { retryable: false, layer: 'biz' },

  /* ── 内部 ── */
  INTERNAL: { retryable: true, layer: 'internal' },
  NOT_IMPLEMENTED: { retryable: false, layer: 'internal' },
})

export type ErrorCode = keyof typeof ERROR_CODES

/** 某个错误码是否可重试（未知码保守按「可重试」——宁可让用户重试也不要误判为永久失败） */
export function isRetryable(code: any): boolean {
  const meta = ERROR_CODES[String(code) as ErrorCode]
  return meta ? !!meta.retryable : true
}

/** 错误码所属层（白盒按层聚合用；未知码归 internal） */
export function errorLayer(code: any): string {
  const meta = ERROR_CODES[String(code) as ErrorCode]
  return meta ? meta.layer : 'internal'
}

/** 该错误码是否属「路由/协议层」（决定 HTTP 状态码映射；见 http.ts statusFor） */
export function isRouteCode(code: any): boolean {
  return errorLayer(code) === 'route'
}

/**
 * 把一个错误码变成**响应增量**（不替换 `error` 字段，只追加可编程字段）。
 *
 * 用法（服务端，最小改动）：
 * ```ts
 * return { error: '统一池未就绪…', ...errFields('POOL_NOT_READY', '装题库后重建即可') }
 * ```
 * → `{ error, code:'POOL_NOT_READY', retryable:true, hint:'…' }`
 *
 * @param code 错误码（必须是 ERROR_CODES 的键；未知值会被标为 INTERNAL 并保留原值到 codeRaw）
 * @param hint 给用户的下一步指引（可选；**必须有可执行动作**，禁写「请稍后重试」这类空话）
 */
export function errFields(code: string, hint?: string): { code: string, retryable: boolean, hint?: string, codeRaw?: string } {
  const known = Object.prototype.hasOwnProperty.call(ERROR_CODES, code)
  const c = known ? code : 'INTERNAL'
  const out: any = { code: c, retryable: isRetryable(c) }
  if (!known) out.codeRaw = String(code)   // 保留未知码原文，便于发现「忘了登记」
  if (hint) out.hint = String(hint)
  return out
}

/**
 * 从响应体里读错误码（**兼容未迁移的旧响应**）。
 *
 * 迁移期前端用这个而不是直接读 `body.code`：老端点没有 code，
 * 此时按文案猜一个**保守**的码（只用于日志聚合，不用于控制流）。
 * 这是刻意的过渡设计——一次性改 96 处风险太大，且会破坏全部既有断言。
 */
export function readErrorCode(body: any): string {
  if (!body || typeof body !== 'object') return ''
  const c = String(body.code || '')
  if (c && Object.prototype.hasOwnProperty.call(ERROR_CODES, c)) return c
  const msg = String(body.error || '')
  if (!msg) return ''
  // 保守推断：只认几种**语义明确且不会误判**的模式（不认识的留空，不瞎猜）
  if (/方法不允许/.test(msg)) return 'METHOD_NOT_ALLOWED'
  if (/Unknown API/.test(msg)) return 'UNKNOWN_API'
  if (/未就绪/.test(msg)) return 'POOL_NOT_READY'
  if (/缺少/.test(msg)) return 'BAD_REQUEST'
  if (/超过.*上限/.test(msg)) return 'PAYLOAD_TOO_LARGE'
  return ''
}

/**
 * 统一「错误摘要」投影（白盒/日志用）。
 *
 * 为什么单独一个函数：日志里要同时有**机器码**与**人读文案**，
 * 且不能把整条响应（可能含题干、路径）打进日志——只取 200 字截断。
 */
export function errSummary(body: any): { code: string, retryable: boolean, message: string } {
  const b = (body && typeof body === 'object') ? body : {}
  const raw = body == null ? String(body || '') : String(b.error || b.message || '')
  return {
    code: readErrorCode(b) || 'INTERNAL',
    retryable: isRetryable(readErrorCode(b) || 'INTERNAL'),
    message: raw.slice(0, 200),
  }
}

/** 所有已登记的错误码（守卫用：断言「代码里出现的 code 都在表内」） */
export function allErrorCodes(): string[] { return Object.keys(ERROR_CODES) }
