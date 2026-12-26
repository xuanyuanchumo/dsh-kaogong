/**
 * adapters/naoku.ts —— GongkaoNaoku 深度标注题库**摄入前置**适配（BL-SPLIT-03 收敛后）
 *
 * ── 现在只剩两件事 ──
 *   ① `ensureNaokuDb(repoRoot, dataDir)`：把上游 `GongkaoNaoku/kaogong.db.part-*` 分片
 *      （或已合并单文件 `kaogong.db`）合并到本地 `data/.naoku.db`，返回可读路径。
 *      统一池摄入（`poolSourceImpls.ingestNaokuSource`）需要这个投影库存在——投影库
 *      **只由本函数产生**（cycle-62 CI 修复：合并函数必须对外可见，摄入路径自己保证前置物存在）。
 *   ② `resetNaoku()`：幂等重置本模块的路径缓存（host cleanup 调用）。
 *
 * ── 为什么删掉了查询面（2026-12-26 · AUDIT-03 · BL-SPLIT-03）──
 *   `/api/naoku/*` 六端点 cycle-62 退役后，本文件曾残留 11 个**零调用**的查询/连接函数
 *   （naokuReady/naokuStatus/naokuStats/naokuQuestions/searchKadian/searchQuestionsByStem/
 *     questionsByKadian/papersByCategory/categoryList/open/initNaoku —— 最后一个 initNaoku
 *     还持有 node:sqlite 连接）以及一份与 `ensureNaokuDb` 逐字重复的 `ensureDb`。
 *   运行期读路径自 v9 起**唯一**走统一池（`server/poolNaoku.ts` 读 `.kaogong.db`，
 *   `source_id='naoku'`）；`.naoku.db` 只作为摄入口的只读输入。
 *   保留两份「同一能力」的实现 = 下一轮修一处漏一处（教训㊾ 同族），故整体删除；
 *   如未来需要直读投影库，请走统一池读层而不是在本文件复活第二套。
 *
 * ── 纪律 ──
 *   · 只写本地 `dataDir/.naoku.db`，**绝不写上游仓库**（载体隔离见 SMOKE-KGDB-05；
 *     本文件已不再直接打开 sqlite 连接，读取由摄入层负责）。
 *   · `node:sqlite` 动态 import 属摄入层（poolSourceImpls），本文件零 sqlite 依赖。
 *   · 合并逻辑保持逐字等价（分片有序拼接、已存在即复用、无分片时兼容单文件）。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 合并分片（源仓 GongkaoNaoku/kaogong.db.part-*）到本地 data/.naoku.db。
 *
 * @returns 可读的 `.naoku.db` 路径；上游分片/单文件都不存在或合并失败时返回 null。
 *          已存在本地合并产物时直接复用（不重复读 147MB 分片）。
 */
export function ensureNaokuDb(repoRoot: any, dataDir: any): any {
  const target = join(dataDir, '.naoku.db')
  if (existsSync(target)) return target
  const srcDir = join(repoRoot, 'GongkaoNaoku')
  if (!existsSync(srcDir)) return null
  let parts: string[]
  try {
    parts = readdirSync(srcDir).filter(f => /^kaogong\.db\.part-\d+$/.test(f)).sort()
  } catch { return null }
  // 也支持已合并的单文件
  if (!parts.length) {
    const single = join(srcDir, 'kaogong.db')
    if (existsSync(single)) return single
    return null
  }
  try {
    mkdirSync(dataDir, { recursive: true })
    const bufs = parts.map(p => readFileSync(join(srcDir, p)))
    writeFileSync(target, Buffer.concat(bufs))
    return target
  } catch { return null }
}

/**
 * 幂等重置（host cleanup 调用；重复调用无害）。
 * 收敛前这里负责关闭直读层的 node:sqlite 连接——直读层已随 BL-SPLIT-03 删除，
 * 本模块现在不持有任何连接/缓存；保留导出是为兼容宿主 cleanup 契约与 LIFE-01 守卫。
 */
export function resetNaoku() { /* 无连接可关；幂等空操作 */ }
