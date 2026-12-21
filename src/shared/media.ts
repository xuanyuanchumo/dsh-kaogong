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
