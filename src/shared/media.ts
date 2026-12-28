/**
 * shared/media.ts — 图片 MIME 白名单单一事实源（架构漂移治理 · BL-DOC-01 延伸）
 *
 * ── 为什么收敛 ──
 * 收敛前同一张白名单在四处逐字重复：
 *   server/http.ts(KG_IMG_MIME) / server/paperApi.ts(MIME) /
 *   server/naokuApi.ts(MIME) / adapters/tuxing.ts(MIME)。
 * 四个图片服务端点各自判 415 的口径若漂移（例如新增 .avif 只改一处），
 * 会出现「同一张图这个端点能出、那个端点 415」的假漂移——与 v1.8 遥测口径、
 * cycle-18 影子端点同族的「声明 vs 运行态不一致」事故。
 *
 * ── 纪律 ──
 * ① 本表是**唯一**扩展名→MIME 映射；任何图片服务端点必须 import 本常量，
 *    禁止在本文件之外再写第二份字面量（smoke 守卫静态断言）。
 * ② 只做纯数据映射，零 IO / 零副作用（与 shared/kernel.ts 同类，server 与
 *    adapters 均可直接 import；client 半不消费故不进 combo 白名单）。
 * ③ 安全语义不变：白名单外一律 415，路径穿越/越界判定仍由各端点自己负责
 *    （本表不承担路径安全职责）。
 */

/** 扩展名（含前导点，小写）→ Content-Type。仅列服务端实际允许出图的类型。 */
export const IMAGE_MIME: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
})

/** 判给定扩展名是否为允许出图的白名单类型（端点 415 判据的唯一来源）。 */
export function imageMime(ext: string): string | undefined {
  return IMAGE_MIME[ext.toLowerCase()]
}

/**
 * 统一响应安全头（2026-12-26 审计 · AUDIT-02）——**跨端唯一事实源**。
 *
 * ── 为什么需要 ──
 *   两条通道（同源 / 独立端口）此前响应只带 Content-Type / Encoding / Cache-Control，
 *   没有任何基础防滥用头。本插件只绑 127.0.0.1、且独立端口已有 Origin/Host 校验，
 *   但只依赖「唯一防线」是纵深不足：
 *     · **MIME 嗅探**：图片端点允许用户控制扩展名的文件（png/webp/svg…），
 *       浏览器若对 `application/json` 之外的内容做 sniff，可能把返回内容当 HTML/脚本执行；
 *     · **被嵌入**：任何本地网页都可能用 `<iframe src=127.0.0.1:8400/...>` 嵌入我们的
 *       只读响应做点击劫持/界面伪装；
 *     · **Referer 泄露**：跨源跳转会把带 token 的 URL 经 Referer 带到别处。
 *   三条都由标准加固头直接消除，**不改变任何业务语义**。
 *
 * ── 取值理由 ──
 *   · `X-Content-Type-Options: nosniff` —— 强制按声明 Content-Type 处理（不嗅探）；
 *   · `X-Frame-Options: DENY` —— 本服务只提供 API/图片，**没有任何需要被 iframe 嵌入的
 *     页面**（旧 SPA 已移除）→ 一律拒绝被嵌入；
 *   · `Referrer-Policy: no-referrer` —— API 响应无需回传 Referer；
 *   · `Cross-Origin-Resource-Policy: same-origin` —— 本地 API 不应被跨源页面当资源加载。
 *   不设 CSP：我们是 JSON API（无 HTML 文档），CSP 对 JSON/图片无意义且可能误伤宿主内联渲染。
 */
export const KG_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
})

/**
 * 图片 src 协议白名单（2026-12-26 · AUDIT-02 · BL-SEC-07）——**跨端唯一事实源**。
 *
 * ── 为什么需要 ──
 *   客户端有两处 Markdown 渲染器会把 `![alt](src)` 的 src 原样放进 `<img src>`：
 *   题目富文本 `RichText.tsx` 与方法论 `huasheng13-md.tsx`。React 不执行
 *   `javascript:` 伪协议（不同于 innerHTML），所以不是 XSS；但**未受约束的 src
 *   仍可加载任意外部 URL**（追踪像素 / 外部资源请求），违背「纯本地离线」的承诺。
 *   与其各写一份判据，不如集中在这里——与 `IMAGE_MIME` / `KG_SECURITY_HEADERS`
 *   同一条「单一事实源」纪律。
 *
 * ── 允许什么（按真实出站形态）──
 *   · `kgimg://`        —— 题库图占位（RichText 会改写成 `/api/kg-img?p=…`）；
 *   · `http:// https://` —— 上游 rewriteImages 明确保留的外链图（远端题源）；
 *   · `data:image/…`     —— 内联位图（svg 在 `<img>` 上下文不执行脚本，与 IMAGE_MIME 同口径）；
 *   · 相对路径 / 单斜杠同源路径（`/kaogong/api/paper-img?...` 等由服务端重写好的本地图）。
 * ── 拒绝什么 ──
 *   `javascript:` `vbscript:` `data:text/html` 等非图片伪协议、协议相对外链 `//evil`、
 *   反斜杠伪装（`\\evil`，浏览器会把反斜杠归一成斜杠）。判据先**剥离空白与控制字符**
 *   再取 scheme——防 `java\tscript:` / `java\nscript:` 这类浏览器会容忍的绕过写法。
 */
export function kgIsSafeImageSrc(raw: unknown): boolean {
  const s = String(raw == null ? '' : raw)
  // 去空白 + C0/C1 控制字符（浏览器在 scheme 解析时会忽略换行/制表符）
  const norm = s.replace(/[\u0000-\u0020\u007f-\u009f]/g, '')
  if (!norm) return false
  // 协议相对外链与反斜杠伪装（浏览器把 \ 当作 /）
  if (norm.startsWith('//') || norm.startsWith('\\\\') || norm.startsWith('/\\') || norm.startsWith('\\/')) return false
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(norm)
  if (!scheme) return true                    // 无 scheme：相对/同源路径
  const sc = scheme[1].toLowerCase()
  if (sc === 'kgimg' || sc === 'http' || sc === 'https') return true
  if (sc === 'data') return /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(norm)
  return false                                // javascript / vbscript / blob / file / data:text/html …
}

/* ══ 附件入模白名单（cycle-74 · BL-API-14）══
 *
 * ── 为什么必须与 IMAGE_MIME 分开 ──
 *   这是**两个不同的语义面**，此前共用一张表导致了真实缺陷：
 *     · IMAGE_MIME      = 「服务端能把它当二进制吐给浏览器吗」——SVG 完全可以
 *                         （`<img src>` 渲染 SVG 是标准行为）；
 *     · ADMISSION_MIME  = 「能作为图片附件送进模型吗」——由**宿主契约**决定，
 *                          且宿主有硬性类型限制。
 *
 *   宿主实测（`resources/app.asar` → `@deepseek-ai/dsh-attachment/src/types.ts`）：
 *     `export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'`
 *   —— **只有四个值，不含 SVG**。`admitPromptContent()` 收到 svg 会抛
 *   `UNSUPPORTED_IMAGE_TYPE`。
 *
 *   收敛前 `imageSearchApi` 用 IMAGE_MIME 校验后把 mediaType 直透给
 *   `admitPromptContent` → 用户上传 SVG 时功能不可用（被 catch 成结构化降级，
 *   不崩但「图片搜题」对该文件彻底失效，且错误原因指向「模型调用失败」而非
 *   「这个格式不支持」——**用户查不到真因**）。
 *
 * ── 纪律 ──
 *   ① 入模校验只能查 ADMISSION_MIME；出图端点只能查 IMAGE_MIME。交叉使用即缺陷。
 *   ② 宿主的 `ImageMediaType` 是**外部契约**，本表必须与它逐字一致；
 *      升级宿主后若该类型扩容，只改这里（守卫 ADMISSION-01 锚定四值）。
 *   ③ 前端上传控件的 `accept` 也应派生自本表（否则用户能选中必然失败的文件）。
 */

/**
 * 可作为**图片附件送入模型**的 MIME（与宿主 `ImageMediaType` 逐字一致）。
 *
 * ⚠️ 不含 `image/svg+xml`：宿主的 version-one attachment path 只接受栅格图。
 * 需要 SVG 的场景请走「出图端点」而非「入模附件」。
 */
export const ADMISSION_MIME: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
})

/** 判给定 MIME 是否可作为图片附件入模（宿主 `ImageMediaType` 口径的唯一来源） */
export function isAdmissibleImageMime(mime: any): boolean {
  const m = String(mime == null ? '' : mime).toLowerCase().trim()
  return Object.values(ADMISSION_MIME).includes(m)
}

/** 入模可用扩展名列表（前端 `accept` 属性与错误文案派生用） */
export function admissionExtensions(): string[] { return Object.keys(ADMISSION_MIME) }

/* ══ 文件流式响应（cycle-76 · BL-RES-01）══
 *
 * ── 为什么收敛到 shared 层 ──
 *   四个图片端点（`/api/kg-img`、`/api/naoku-img`、`/api/tuxing-img`、`/api/paper-img`）
 *   此前各写一遍同一段 `createReadStream + st.on('error') + st.pipe(res)`。
 *   与上面 MIME 白名单的教训**完全同型**：同一语义 N 份实现，必然漂移。
 *
 * ── 缺陷（实测取证，不是推断）──
 *   各自的实现都只处理「读流出错」，**没处理「客户端提前断开」**——而后者是常态：
 *   用户滚动列表 / 切视图 / 关面板时浏览器会 abort 在途图片请求，
 *   `res` 已断开但 `createReadStream` 不知道，继续把文件读完推进死响应。
 *
 *   实测（`_tmp/audit2/probe-leaks.mjs`，1449MB 文件模拟大图，客户端读 1 块即 abort）：
 *     缺陷形态：服务端仍读走 **648.1 MB**；正解形态：**0.1 MB**（差 6480 倍）
 *   真机后果：快速滚动 20 张图 = 若干 GB 无意义磁盘读 + 内存抖动，
 *   表现为「切到题库页风扇狂转」，而日志一片空白（这不是 error，是合法但无意义的读取）。
 *
 * ── 纪律 ──
 *   ① 任何「把磁盘文件写进 HTTP 响应」的端点**必须**用本函数，禁止再手写 pipe；
 *   ② 函数签名只依赖 `{根路径属地, IMAGE_MIME 已判, res}` 三样，不关心路由细节；
 *   ③ 幂等：close / error / end 任意顺序触发都只 detach 一次。
 */

/** 最小响应接口（不依赖 node:http 类型，便于守卫与测试替身） */
export interface StreamableResponse {
  writeHead?: (status: number, headers: Record<string, string>) => any
  write?: (chunk: any) => boolean
  end?: (chunk?: any) => void
  destroy?: () => void
  on?: (ev: string, cb: () => void) => any
  once?: (ev: string, cb: () => void) => any
  removeListener?: (ev: string, cb: () => void) => any
}

/**
 * 把文件以流式写入 HTTP 响应，**并在客户端断开时立即停止读盘**。
 *
 * @param openStream 打开读流的工厂（注入以便测试替身；生产传 `() => createReadStream(p)`）
 * @param mime       Content-Type（由调用方用 IMAGE_MIME 判定后传入）
 * @param size       Content-Length（调用方 stat 后传入）
 * @param res        响应对象
 * @returns { stopped: boolean } —— 是否因断连/错误提前停止（实时只读状态，结束时为 true）
 */
export function pipeFileToResponse(
  openStream: () => any,
  mime: string,
  size: number,
  res: StreamableResponse,
): { stopped: boolean } {
  // 图片响应同样带安全头（AUDIT-02）：nosniff 防止 svg/二进制被嗅探为可执行内容；DENY 防被 iframe 嵌入
  try { res.writeHead && res.writeHead(200, { ...KG_SECURITY_HEADERS, 'Content-Type': mime, 'Content-Length': String(size), 'Cache-Control': 'public, max-age=86400' }) }
  catch { try { res.destroy && res.destroy() } catch { /* 已断开 */ } ; return { stopped: true } }

  let stopped = false
  let detached = false
  let st: any = null
  const detach = () => {
    if (detached) return false
    detached = true
    try { res.removeListener && res.removeListener('close', onClose) } catch { /* 无 removeListener */ }
    try { res.removeListener && res.removeListener('error', onClose) } catch { /* 同上 */ }
    try { st && st.removeListener && st.removeListener('error', onErr) } catch { /* 同上 */ }
    try { st && st.removeListener && st.removeListener('end', onEnd) } catch { /* 同上 */ }
    return true
  }
  /**
   * 客户端断开（或响应已结束）→ 立刻停止读盘。
   *
   * ⚠️ 实测教训（第一版修复失败）：只用 `st.destroy()` 在 `close` 时停流**不够**。
   *   原因：`pipe()` 内部把读流接到可写流后，读流会以 highWaterMark 节奏持续被
   *   「拉」进管道缓冲；而 `res` 的 'close' 在浏览器 abort 后并非立刻派发——
   *   实测仍有 334MB 被读完（旧形态 278MB，几乎无差别）。
   *   正解 = **先 `pause()` 立即止血**（同步生效，阻止下一块被读），再 `destroy()`
   *   彻底释放 fd。pause 是同步的，能在同一 tick 里挡住后续 data 事件。
   */
  const onClose = () => {
    if (!detach()) return // close/error/RST 重复到达只执行一次收尾
    stopped = true
    try { st && st.pause && st.pause() } catch { /* 已暂停 */ }
    try { st && st.destroy && st.destroy() } catch { /* 已销毁 */ }
  }
  const onErr = () => {
    if (!detach()) return
    stopped = true
    try { st && st.pause && st.pause() } catch { /* 已暂停 */ }
    try { st && st.destroy && st.destroy() } catch { /* 已销毁 */ }
    // 源文件错误也结束本次流，不尝试把半截文件当完整响应；不重新抛错误制造额外未捕获异常。
    try { res.destroy && res.destroy() } catch { /* 已断开 */ }
  }
  const onEnd = () => { detach() }

  try {
    st = openStream()
  } catch { detach(); try { res.destroy && res.destroy() } catch { /* 已断开 */ } ; return { stopped: true } }
  // 观察者可能在同一响应工厂中打开/关闭源流；缺任一接口的安全行为保持降级，不声称完整接管。
  try {
    res.on && res.on('close', onClose)
    // 也监听 'error'（客户端 RST 时某些 Node 版本只派发 error 不派发 close）
    res.on && res.on('error', onClose)
    st.on && st.on('error', onErr)
    st.on && st.on('end', onEnd)
    st.pipe && st.pipe(res)
  } catch { onClose() }
  // 对外实时读取视图：返回值保持 {stopped} 形状，断连/错误后事后读取也能看到真实状态。
  return { get stopped() { return stopped } }
}
