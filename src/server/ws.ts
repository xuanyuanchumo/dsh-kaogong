/**
 * server/ws.js — 工作区隔离命名空间域（v1.3 复杂度拆分自 http.js）
 * slug + sha1 短哈希双段文件名：可读、防碰撞、跨项目零污染。
 */
import { readFileSync, writeFileSync, mkdirSync, statSync, readdirSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
// cycle-73 BL-API-13：合法模块名集合唯一事实源（此前这里手写白名单 Set）
import { XINGCE_MODULE_SET, normalizeModuleName } from '../shared/modules.js'
import { claimProgressRevision } from '../shared/progressRevision.js'

function safeReaddir(d: any) { try { return readdirSync(d) } catch { return [] } }

export function makeWsStore(progressDir: any) {
  function wsKey(raw: any) {
    const key = (raw && String(raw).trim()) || 'default'
    const slug = key.replace(/[^0-9A-Za-z\u4e00-\u9fa5_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(-40)
    const hash = createHash('sha1').update(key).digest('hex').slice(0, 8)
    return `${slug || 'ws'}-${hash}`
  }
  function progressFile(raw: any) { return join(progressDir, `${wsKey(raw)}.json`) }

  /**
   * cycle-36（历史脏数据归一）：把 `byModule` 中**非白名单的键**并入 `未分类`。
   *
   * ── 为什么读取侧也要归一 ──
   * 写入侧已在 `/api/check` 加白名单（新数据不会再产生脏键），但**历史数据已经落盘**：
   * 生产实测 `default-7505d64a.json` 的 byModule 含脏键 `x`（1 题）。只修写入侧
   * = 老用户永远看到那个脏模块，且它会持续参与弱点加权与智能排程（用户的
   * 「最薄弱模块」可能是个叫 `x` 的东西）。
   *
   * ── 为什么不写回磁盘 ──
   * 读取侧只做**内存归一**，不触发写盘：① 读路径有副作用会让「只是看一眼」变成写操作，
   * 与我们自己的「白盒查询不得有副作用」纪律冲突；② 下一次真实 saveProgress 会自然持久化
   * 归一后的结果，无需专门的迁移代码（惰性迁移，零额外状态）。
   *
   * ── 计数守恒 ──
   * 并入而非丢弃：`answered`/`correct` 必须等于各模块之和，否则统计面板自相矛盾（教训㊼）。
   */
  /**
   * cycle-73 BL-API-13：白名单改由 `shared/modules.ts` 派生。
   * 此前这里手写 `new Set([...])`，与 `/api/check` 写入侧的白名单是**两份独立字面量**——
   * 两侧一旦不同步，就会出现「写入侧放行、读取侧归零」或反之的静默数据错位。
   * 现在两侧都调 `normalizeModuleName` / `XINGCE_MODULE_SET`，物理上不可能漂移。
   */
  const MODULE_WHITELIST = XINGCE_MODULE_SET
  function normalizeByModule(p: any): any {
    const bm = p && p.byModule
    if (!bm || typeof bm !== 'object') return p
    const keys = Object.keys(bm)
    if (!keys.some(k => !MODULE_WHITELIST.has(k))) return p   // 快路径：无脏键直接返回原对象
    const out: any = {}
    for (const k of keys) {
      const dst = normalizeModuleName(k)
      const s = bm[k] || {}
      const cur = out[dst] || { answered: 0, correct: 0 }
      cur.answered += Number(s.answered) || 0
      cur.correct += Number(s.correct) || 0
      out[dst] = cur
    }
    return Object.assign({}, p, { byModule: out })
  }
  function loadProgress(raw: any): any {
    try {
      const j = JSON.parse(readFileSync(progressFile(raw), 'utf-8'))
      if (j && typeof j === 'object') return normalizeByModule({ day: 1, answered: 0, correct: 0, wrong: 0, history: [], byModule: {}, ...j })
    } catch (e: any) {
      /**
       * BL-DATA-03：**损坏文件必须留证，不得静默归零**。
       *
       * 收敛前这里只有一句 `catch { /* 走默认 *\/ }` —— 文件损坏/半截 JSON 时
       * 直接返回空档 `{day:1, answered:0, …}`，用户视角是「我的进度和错题本没了」，
       * 而下一题判分又把这个空档**写回覆盖**原文件 → **原数据永久消失**、无任何痕迹。
       *
       * 现在：ENOENT（新用户，正常）→ 静默空档；**其它错误（解析失败/权限/截断）**
       * → 把原文件重命名为 `.corrupt-<ts>` 留证（不删、不覆盖），再返回空档。
       * 用户/维护者事后能从 `.corrupt-*` 里捞回数据，白盒面板也能看到异常文件名。
       */
      const benign = e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')
      if (!benign) {
        try {
          const src = progressFile(raw)
          renameSync(src, src + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-'))
        } catch { /* 留证失败也不能拖垮读路径 */ }
      }
    }
    return { day: 1, answered: 0, correct: 0, wrong: 0, history: [], byModule: {} }
  }
  function saveProgress(raw: any, p: any): boolean {
    /**
     * BL-DATA-03：**原子写**（tmp + rename）。
     *
     * 收敛前直接 `writeFileSync(目标)` —— 进程在写入中途被杀（崩溃/断电/强退）
     * 会留下**半截 JSON**；而 `loadProgress` 的 catch 会把解析失败当成「新用户」
     * 返回 `{day:1, answered:0, …}` 空档 → 用户视角=**进度与错题本清零**，
     * 且下一题判分就把它写回成真的空档（静默数据丢失，无任何告警）。
     *
     * tmp + rename 让读者永远只见完整文件（同目录 rename 在 NTFS/POSIX 上是原子操作）。
     * 这与 dataRoot.ts 的迁移写、poolDb 的产物写是同一条纪律：
     * **凡「整文件替换」的写路径，必须让中间态对读者不可见。**
     */
    let persisted = false
    try {
      mkdirSync(progressDir, { recursive: true })
      const target = progressFile(raw)
      // 先在内存中序列化：不合法/自引用结构不能在 JSON 已写而镜像失败时分裂权威。
      const body = JSON.stringify(p, null, 2)
      if (typeof body !== 'string') return false
      const key = wsKey(raw)
      const tmp = target + '.tmp-' + process.pid + '-' + Date.now().toString(36)
      try {
        writeFileSync(tmp, body)
        renameSync(tmp, target)
        persisted = true
      } catch {
        try { unlinkSync(tmp) } catch { /* 可能尚未建 tmp 或已被替换 */ }
        return false
      }
      // 仅在真正 rename 成功后领取修订，旧异步 import 不能抢先发布预计版本。
      const snapshot = JSON.parse(body)
      const revision = claimProgressRevision(key, snapshot)
      // 旧代/同进程晚到的镜像修订在队列实际执行时核对；异步 import 不提前发布新修订。
      void import('../adapters/poolDb.js')
        .then(m => { try { m.enqueueProgressMirror(key, revision, m.poolDb) } catch { /* 队列计数 */ } })
      .catch(() => { /* JSON 已成功落盘，不假称已镜像 */ })
    } catch { return false }
    return persisted
  }
  function listWorkspaces() {
    try {
      mkdirSync(progressDir, { recursive: true })
      return safeReaddir(progressDir).filter(f => f.endsWith('.json')).map(f => {
        try {
          const p = JSON.parse(readFileSync(join(progressDir, f), 'utf-8'))
          const st = statSync(join(progressDir, f))
          if (!p || typeof p !== 'object') return null
          return { ns: f.replace(/\.json$/, ''), day: p.day, answered: p.answered, correct: p.correct,
            rate: p.answered ? Math.round((p.correct / p.answered) * 100) : 0, lastActive: st.mtimeMs, label: p.label || f.replace(/\.json$/, '') }
        } catch { return null }
      }).filter((x): x is NonNullable<typeof x> => x !== null).sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))
    } catch { return [] }
  }
  return { wsKey, loadProgress, saveProgress, listWorkspaces }
}
export { existsSync }
