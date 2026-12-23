/**
 * scripts/prune-test-residue.mjs —— 清理用户库中的历史测试残留（cycle-75 BL-TEST-06）
 *
 * 为什么需要这个脚本：cycle-75 给测试加了数据根隔离（新测试不再写用户库），
 * 但**已经泄漏**的历史残留不会自己消失。实测（2026-12-22）：
 *   wrong_book 188 行中 155 行、user_kv 135 个 ws 中 128 个是残留。
 * 不清掉的话，用户的错题本统计与白盒命名空间面板永远带着噪声。
 *
 * 安全设计：
 *   · 默认 **dry-run**（只报告不删），必须显式 `--apply` 才写；
 *   · 判据走 `tests/_harness/sandbox.mjs` 的同一白名单（单一事实源，防两侧口径漂移）；
 *   · 先备份库文件（`.bak-prune-<ts>`），失败可回滚；
 *   · 幂等：跑第二遍 total=0；
 *   · **绝不匹配真实用户 ws**（default-<hash> / <slug>-<hash8>）。
 *
 * 用法：node scripts/prune-test-residue.mjs [--apply] [--data-dir <路径>]
 */
import fs from 'node:fs'
import path from 'node:path'
import { isTestNamespace, pruneTestNamespaces } from '../tests/_harness/sandbox.mjs'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const di = args.indexOf('--data-dir')
const dataDir = di >= 0 ? args[di + 1] : (process.env.KG_DATA_DIR || path.join(process.env.DSH_HOME || path.join(process.env.USERPROFILE || '.', '.dsh'), 'kaogong'))
const dbPath = path.join(dataDir, '.kaogong.db')

console.log('[prune] 数据根:', dataDir)
console.log('[prune] 模式:', apply ? 'APPLY（会写入）' : 'DRY-RUN（只报告，不写入）')
if (!fs.existsSync(dbPath)) { console.log('[prune] 库不存在，无事可做:', dbPath); process.exit(0) }

const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync(dbPath, { readOnly: !apply })

// 先枚举将被清理的命名空间（手工实现一份与 pruneTestNamespaces 等价的预览）
const TABLES = ['wrong_book', 'user_kv', 'study_event', 'import_batch', 'import_item', 'practice_session']
const allWs = new Set()
for (const t of TABLES) {
  try { for (const r of db.prepare(`SELECT DISTINCT ws FROM ${t}`).all()) allWs.add(String(r.ws || '')) } catch { /* 表不存在 */ }
}
const bad = [...allWs].filter(isTestNamespace)
const keep = [...allWs].filter(w => !isTestNamespace(w))
console.log(`\n[prune] 命名空间总计 ${allWs.size} → 测试残留 ${bad.length} / 保留 ${keep.length}`)
console.log('[prune] 保留（真实用户）:', keep.join(', ') || '(无)')
if (!bad.length) { console.log('[prune] 无残留，退出'); db.close(); process.exit(0) }

console.log('\n[prune] 将清理的命名空间（前 20）:')
for (const w of bad.slice(0, 20)) console.log('  -', w)
if (bad.length > 20) console.log(`  … 其余 ${bad.length - 20} 个`)

// 每表行数预览
for (const t of TABLES) {
  let n = 0
  for (const w of bad) { try { n += Number(db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE ws = ?`).get(w).c || 0) } catch { /* skip */ } }
  if (n) console.log(`[prune]   ${t}: ${n} 行`)
}

if (!apply) { console.log('\n[prune] DRY-RUN 结束。确认无误后加 --apply 执行。'); db.close(); process.exit(0) }

// 备份
const bak = dbPath + '.bak-prune-' + new Date().toISOString().replace(/[:.]/g, '-')
db.close()
fs.copyFileSync(dbPath, bak)
console.log('\n[prune] 已备份:', bak)

const db2 = new DatabaseSync(dbPath)
const report = pruneTestNamespaces(db2)
db2.close()
console.log('[prune] 清理结果:', JSON.stringify(report))

// 复核
const db3 = new DatabaseSync(dbPath, { readOnly: true })
const left = []
for (const t of TABLES) {
  try { for (const r of db3.prepare(`SELECT DISTINCT ws FROM ${t}`).all()) if (isTestNamespace(r.ws)) left.push(t + ':' + r.ws) } catch { /* skip */ }
}
console.log('[prune] 复核残留:', left.length === 0 ? '✅ 零残留' : '❌ ' + left.slice(0, 5).join(', '))
const keptUser = (() => { try { return db3.prepare("SELECT COUNT(*) c FROM wrong_book WHERE ws NOT LIKE 'PROJ/_%' ESCAPE '/'").get().c } catch { return 0 } })()
console.log('[prune] 用户错题行仍在:', keptUser)
db3.close()