/**
 * tests/_harness/sandbox.mjs — 测试数据根卫生（cycle-75 BL-TEST-06）
 *
 * ── 真实缺陷（2026-12-22 只读实测）──
 *   用户主力库 `~/.dsh/kaogong/.kaogong.db` 里：
 *     · `wrong_book` 188 行中 **155 行**属测试命名空间
 *       （PROJ_VTEST_* / DIAG_* / REAL_* / HYDRATE_* / SBV9_* / biz-*）
 *     · `user_kv` 135 个 ws 中 **128 个**是测试残留
 *   后果不是「脏数据占点空间」——它会**污染用户可见读数**：
 *     ① 用户打开错题本，统计口径（总错题/模块分布）混入测试题；
 *     ② 白盒「命名空间」面板列出 100+ 个根本不存在的 ws；
 *     ③ SQL 类诊断（dbRows、容量淘汰）在噪声上计算。
 *
 *   根因不是「清理函数写错了」，而是**测试从来没隔离数据根**：
 *   harness 直接 initPoolDb(USER_DATA_ROOT) 指向真实用户根，
 *   每个测试用独立 ws 前缀做「逻辑隔离」——但逻辑隔离只防止测试之间互相污染，
 *   **不防止写进用户库**。与 BL-TEST-05（假镜像写进真实 repos-config）同族：
 *   测试的写路径必须指向隔离数据根，而不是「用不同 key 写进同一个库」。
 *
 * ── 本模块的两件事 ──
 *   ① resolveTestDataRoot()：给测试进程一个确定的隔离数据根。
 *      优先 KG_DATA_DIR；未设置时**不静默使用用户根**，而是派生
 *      `~/.dsh/kaogong-test/`（用户根的**兄弟目录**，同盘可复用池库）。
 *   ② pruneTestNamespaces(db)：把已泄漏进用户库的历史残留按前缀白名单清掉，
 *      幂等可重复跑，返回计数供白盒/测试断言。
 *
 * ⚠️ 白名单是测试命名空间前缀；真实用户 ws 形如 `default-<hash>` 或
 *   `<workspace-slug>-<hash8>`，不命中任何一条 → 宁可漏删也绝不误删。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** 测试命名空间前缀白名单（2026-12-22 生产库 ws 分布实测，非猜测） */
export const TEST_WS_PREFIXES = [
  'PROJ_',         // 分域冒烟统一前缀
  'DIAG_',         // 诊断类脚本
  'REAL_',         // 早期「真实链路演练」
  'HYDRATE_PROBE', // 水合探针
  'SBV9_',         // 沙箱 v9 验证
  'biz-',          // biz 闭环演练
  'TEST_',
  '_TEST',
  'KG_TEST_',
]

/** 某 ws 是否属于测试命名空间（白名单前缀匹配） */
export function isTestNamespace(ws) {
  const s = String(ws == null ? '' : ws)
  if (!s) return false
  return TEST_WS_PREFIXES.some(p => s.startsWith(p))
}

/**
 * 解析测试专用数据根。
 *   1. KG_DATA_DIR（显式指定；CI 与 loader e2e 走这条）
 *   2. ~/.dsh/kaogong-test（用户根的**兄弟目录**，不是子目录）
 *
 * 为什么不是临时目录：池库 1.4GB，每文件重建不现实，兄弟目录可跨运行复用。
 * 为什么不是用户根的子目录：子目录仍会被「扫描数据根」的逻辑看到。
 */
export function resolveTestDataRoot() {
  const explicit = process.env.KG_DATA_DIR
  if (explicit) return explicit
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh')
  return join(home, 'kaogong-test')
}

/**
 * 清理用户库里已泄漏的测试命名空间残留。
 *
 * 设计取舍：先枚举 ws 再逐条等值删（不用 SQL LIKE 组合）——
 * 前缀含下划线时 `LIKE 'PROJ_%'` 的 `_` 是通配符，会误命中 PROJX...；
 * 等值删无此风险。
 *
 * @param db 已打开的 poolDb 连接（null → 零报告）
 */
export function pruneTestNamespaces(db) {
  const report = { wrongBook: 0, userKv: 0, studyEvent: 0, batches: 0, total: 0 }
  if (!db) return report
  const tables = [
    ['wrong_book', 'wrongBook'],
    ['user_kv', 'userKv'],
    ['study_event', 'studyEvent'],
    ['import_batch', 'batches'],
    ['import_item', 'batches'],
    ['practice_session', 'batches'],
  ]
  let allWs = []
  for (const tb of ['wrong_book', 'user_kv', 'study_event', 'import_batch', 'practice_session']) {
    try { allWs = allWs.concat((db.prepare(`SELECT DISTINCT ws FROM ${tb}`).all() || []).map(r => String(r.ws || ''))) } catch { /* 表不存在 */ }
  }
  const bad = [...new Set(allWs.filter(isTestNamespace))]
  if (!bad.length) return report
  for (const [tb, key] of tables) {
    for (const ws of bad) {
      try {
        const r = db.prepare(`DELETE FROM ${tb} WHERE ws = ?`).run(ws)
        const n = Number(r && r.changes || 0)
        if (key === 'batches') report.batches += n
        else report[key] += n
        report.total += n
      } catch { /* 表不存在或列不匹配 → 跳过该表 */ }
    }
  }
  return report
}

/** 数据根是否已存在池库（决定 harness 是否提示「需先建池」） */
export function testDataRootReady(root = resolveTestDataRoot()) {
  return existsSync(join(root, '.kaogong.db'))
}