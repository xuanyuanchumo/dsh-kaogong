/**
 * adapters/questionImageEvidence.ts — 题目「有没有图」的唯一证据判据（2026-12 整改）。
 *
 * has_image 是粗粒度分桶（带图统计、白盒过滤），不是「题干有 kgimg 可展示」的同义词：
 *   · 题目正面 = stem / options / group_material；这些字段里的本地 kgimg 占位、
 *     Markdown 图片（gwy 真题卷转写截图）、原始 HTML <img>，或非空 images 资产清单
 *     （gk-tuxing 整题图片）都算证据；
 *   · analysis 里的解析示意图不算，不能因为解析有图就把原始题面标成带图。
 * 直接要求「可展示图」的配额（poolSample L1 / 图片窗口）仍须显式检查对应字段的
 * kgimg 占位；不得只拿 has_image 代替。
 *
 * 只依赖纯字符串/JSON，不读盘、不连接 DB；SQL 以 json_valid/json_type 防坏值中断。
 * 判断结果是「候选图片证据」：资产是否存在、远端 URL 能否访问由对应服务另行判定；
 * has_image 不能代替文件可读性或 L1 的 kgimg 配额检查。同步写入后再调用
 * recomputeQuestionImageFlag 即可收敛。
 */

/** 保留本地 <img> 为中立占位、剥其他标签；保持既有上游转义与空白口径。 */
export function kgStripHtmlKeepImg(s: any): string {
  const raw = String(s ?? '')
  if (!raw) return ''
  const IMG_RE = /<img[^>]*\ssrc=["']([^"']+)["'][^>]*\/?>/gi
  return raw
    .replace(IMG_RE, (full, src) => {
      const rel = String(src || '').replace(/\\/g, '/')
      if (!rel || /^https?:/i.test(rel)) return full
      return `【图:kgimg://${rel.replace(/^(\.\.\/)+/, '')}】`
    })
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim()
}

/**
 * 题面任一可展示文本是否含候选图片证据；与 QUESTION_IMAGE_EVIDENCE_SQL 同口径：
 * kgimg 占位 / `<img` 片段（SQLite LIKE ASCII 不区分大小写）/ 顺序出现的 `![` 与 `](`。
 * Markdown 不是要求精确正则校验，只排除孤立的 `!`、`[`；最终资源有效性由对应读层判定。
 */
function faceTextHasImage(text: any): boolean {
  const s = String(text ?? '')
  if (!s) return false
  if (s.includes('kgimg://')) return true
  if (s.toLowerCase().includes('<img')) return true
  const open = s.indexOf('![')
  return open >= 0 && s.indexOf('](', open + 2) >= 0
}

/** 与 SQL 判据同源；只检查题面三字段与 images 资产列表，不看 analysis。 */
export function questionHasImageEvidence(q: any): boolean {
  if (!q || typeof q !== 'object') return false
  if (faceTextHasImage(q.stem) || faceTextHasImage(q.options) || faceTextHasImage(q.groupMaterial) || faceTextHasImage(q.group_material)) return true
  let list: any = q.images
  if (typeof list === 'string') {
    const s = list.trim()
    if (!s) return false
    try { list = JSON.parse(s) } catch { return false }
  }
  return Array.isArray(list) && list.length > 0
}

/**
 * SQLite 布尔表达式：有图证据=1。字段名不加表别名，供 UPDATE question 与
 * upsert 后的按主键重算使用；与 questionHasImageEvidence 的表意相同。
 */
export const QUESTION_IMAGE_EVIDENCE_SQL = `(
  (CASE WHEN json_valid(images) THEN CASE WHEN json_type(images) = 'array' THEN json_array_length(images) ELSE 0 END ELSE 0 END > 0)
  OR instr(COALESCE(stem, ''), 'kgimg://') > 0
  OR instr(COALESCE(options, ''), 'kgimg://') > 0
  OR instr(COALESCE(group_material, ''), 'kgimg://') > 0
  -- LIKE 对 ASCII 大小写不敏感；顺序匹配 ![alt](target)，不把两个无关片段拼成图片。
  OR COALESCE(stem, '') LIKE '%<img%'
  OR COALESCE(options, '') LIKE '%<img%'
  OR COALESCE(group_material, '') LIKE '%<img%'
  OR COALESCE(stem, '') LIKE '%![%](%'
  OR COALESCE(options, '') LIKE '%![%](%'
  OR COALESCE(group_material, '') LIKE '%![%](%'
)`

/** 按规范判据重算主键对应行；吞错由调用方已有降级边界处理。 */
export function recomputeQuestionImageFlag(db: any, canonicalId: string): void {
  db.prepare(`UPDATE question SET has_image = CASE WHEN ${QUESTION_IMAGE_EVIDENCE_SQL} THEN 1 ELSE 0 END WHERE canonical_id = ?`)
    .run(String(canonicalId))
}

/**
 * 存量 xingce-app 选项 HTML 修复（仅后台维护 worker 调用）：
 * 旧生产者把上游 <p> / <img> 片段原样写入选项 JSON，导致 UI 显示标签而不是图。
 * 仅更新该源对象型选项的字符串值，本地图转 kgimg 占位，保留键序与选项身份；
 * 不动数组型 naoku 选项、秋招 SVG 或其他源字段。
 */
export function backfillLegacyXingceOptions(db: any): { updated: number } {
  let updated = 0
  const rows = db.prepare("SELECT canonical_id, options FROM question WHERE source_id = 'xingce-app' AND instr(options, '<') > 0").all() as any[]
  const tag = /<(?:p|span|div|br|img|sub|sup|strong|em)\b/i
  for (const row of rows) {
    let parsed: any
    try { parsed = JSON.parse(String(row.options || '')) } catch { continue }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    let changed = false
    for (const k of Object.keys(parsed)) {
      const v = parsed[k]
      if (typeof v !== 'string' || !tag.test(v)) continue
      const next = kgStripHtmlKeepImg(v)
      if (next !== v) { parsed[k] = next; changed = true }
    }
    if (changed) {
      db.prepare('UPDATE question SET options = ? WHERE canonical_id = ?').run(JSON.stringify(parsed), row.canonical_id)
      updated++
    }
  }
  return { updated }
}
