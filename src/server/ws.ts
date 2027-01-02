/**
 * server/ws.js — 工作区隔离命名空间域（v1.3 复杂度拆分自 http.js）
 * slug + sha1 短哈希双段文件名：可读、防碰撞、跨项目零污染。
 */
import { readFileSync, writeFileSync, mkdirSync, statSync, readdirSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
// cycle-73 BL-API-13：合法模块名集合唯一事实源（此前这里手写白名单 Set）
import { XINGCE_MODULE_SET, normalizeModuleName } from '../shared/modules.js'
import { poolDb } from '../adapters/poolConnection.js'
import { mirrorProgressToDb } from '../adapters/poolProgressMirror.js'
import { enqueueUserWrite, withWriteOwner } from '../adapters/poolWriteQueue.js'

function safeReaddir(d: any) { try { return readdirSync(d) } catch { return [] } }

export function makeWsStore(progressDir: any, writeOwner?: () => any) {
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
    const statsClean = keys.every(k => {
      const s = bm[k]; if (!s || typeof s !== 'object' || Array.isArray(s)) return false
      const a = Number(s.answered), c = Number(s.correct)
      return Number.isFinite(a) && Number.isFinite(c) && a >= 0 && c >= 0 && Math.floor(a) === a && Math.floor(c) === c
    })
    // 快路径只限真正规范的统计：仅键合法不足够（旧对象可能有负值/NaN）。
    // correct>answered 的历史计数保留原始值，避免为实现合法率而静默吞掉用户历史统计；
    // 展示/排程层另行夹紧率，不写回或改写原计数。
    if (statsClean && keys.every(k => MODULE_WHITELIST.has(k))) return p
    const out: any = {}
    for (const k of keys) {
      const dst = normalizeModuleName(k)
      const s = bm[k] && typeof bm[k] === 'object' ? bm[k] : {}
      // 负计数/非有限是损坏数据，不作为有效统计参与；原始 answered/correct 关系不在此截断（率在展示层夹紧）。
      const a = Number(s.answered), c = Number(s.correct)
      const answered = Number.isFinite(a) ? Math.max(0, Math.floor(a)) : 0
      const correct = Number.isFinite(c) ? Math.max(0, Math.floor(c)) : 0
      const cur = out[dst] || { answered: 0, correct: 0 }
      cur.answered += answered
      cur.correct += correct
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
  function saveProgress(raw: any, p: any): void {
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
    try {
      mkdirSync(progressDir, { recursive: true })
      const target = progressFile(raw)
      const tmp = target + '.tmp-' + process.pid + '-' + Date.now().toString(36)
      writeFileSync(tmp, JSON.stringify(p, null, 2))
      renameSync(tmp, target)
    } catch { /* 写失败不拖垮主链路；下次判分会重新写 */ }
    // cycle-60 管理数据双写：progress.json 仍是读侧权威，本步把错题/进度/补录等管理域
    // 镜像进 .kaogong.db 的 wrong_book / user_kv（ws 前缀隔离，rebuild 不清）。
    // 动态 import 避免模块加载期拉起 sqlite（node:sqlite 必须延迟加载——cycle-16 教训）；
    // 镜像失败静默，绝不拖垮判分/进度主链路。
    //
    // cycle-61 v9-b：改为**入队异步写**（enqueueUserWrite）。原因（重建压测实测）：
    // 重建时 worker 持写锁，主线程的同步镜像 INSERT 会在 busy_timeout 排队，
    // 把整条请求链（含 /api/status 信标）拖到秒级。镜像是可重放的账本，
    // 不需要在请求同步栈里完成 —— 入队即返回，写队列分片执行。
    // 镜像任务必须在 saveProgress 同一同步栈入队（先于后续 remove/undo），
    // 否则迟到的旧整本镜像会在显式删除之后重新写回（删了复活）。
    // poolWriteQueue/poolProgressMirror 无 node:sqlite 顶层依赖；连接句柄由惰性连接取得。
    try {
      const key = wsKey(raw)
      const snapshot = p
      const owner = writeOwner?.()
      const job = () => {
        const db = poolDb()
        if (!db) throw new Error('进度镜像未执行：统一池连接不可用')
        const result = mirrorProgressToDb(db, key, snapshot)
        if (!result || !result.ok) throw new Error('进度镜像未完成：数据库事务未提交')
      }
      if (owner === undefined) enqueueUserWrite(job)
      else withWriteOwner(owner, () => enqueueUserWrite(job))
    } catch { /* 入队失败不影响已落盘 JSON 权威 */ }
  }
  /**
   * 显式用户态清理/删除也要带本代写 owner：若只用公共入队（owner=null），
   * 域退役排空/丢弃不会覆盖它，迟到任务可能在新代或新库上执行。
   */
  function enqueueWrite(job: () => void): void {
    try {
      const owner = writeOwner?.()
      if (owner === undefined) enqueueUserWrite(job)
      else withWriteOwner(owner, () => enqueueUserWrite(job))
    } catch { /* 入队失败不拖垮调用方；队列状态可观测 */ }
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
  return { wsKey, loadProgress, saveProgress, enqueueWrite, listWorkspaces }
}
export { existsSync }
