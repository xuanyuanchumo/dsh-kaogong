/**
 * server/poolMigration.ts — 统一池迁移台账与模块覆盖只读诊断。
 *
 * 从 poolApi 路由抽出，原本只允许在重建/维护时读的聚合现由受管只读 worker
 * 在自有连接执行（SQLite）或旧直调路径同步执行；都调用同一函数，不复制 SQL。
 * 不写 DB、不缓存：诊断端点返回此前台实际状态，失败用现有状态码/空列表降级。
 */
import { migrationLog } from '../adapters/poolDb.js'
import { xingceModules } from '../shared/modules.js'

/** `/api/pool/migration` 响应体。db 缺失由 HTTP 主线程按既有 POOL_NOT_READY 规则返回。 */
export function poolMigrationSnapshotWithDb(db: any): any {
  const q1 = (sql: string, ...args: any[]): any => { try { return db.prepare(sql).get(...args) || null } catch { return null } }
  const all = (sql: string, ...args: any[]): any[] => { try { return db.prepare(sql).all(...args) as any[] } catch { return [] } }
  const six = xingceModules()
  const marks = six.map(() => '?').join(',')
  const inSix = q1(`SELECT COUNT(*) c FROM question WHERE module IN (${marks})`, ...six)
  const total = q1('SELECT COUNT(*) c FROM question')
  const stale = q1("SELECT COUNT(*) c FROM question WHERE module = '行测'")
  const byModule = all("SELECT module m, COUNT(*) c FROM question WHERE LENGTH(COALESCE(module,''))>0 GROUP BY module ORDER BY c DESC")
  const totalN = Math.max(0, Number((total && total.c) || 0))
  const sixN = Math.max(0, Number((inSix && inSix.c) || 0))
  return {
    ok: true,
    migration: migrationLog(db),
    moduleCoverage: {
      total: totalN,
      inSixModules: sixN,
      // 覆盖率 = 已归入考纲六模块的比例；分母是全库（包括申论/其它科目）。
      ratio: totalN ? Number(Math.min(1, sixN / totalN).toFixed(4)) : 0,
      // stale = 仍为科目名「行测」的题数；>0 是回填未完成的诊断信号。
      staleSubjectName: Math.max(0, Number((stale && stale.c) || 0)),
      byModule: byModule.map((r: any) => ({ module: String(r.m), count: Math.max(0, Number(r.c) || 0) })),
    },
  }
}
