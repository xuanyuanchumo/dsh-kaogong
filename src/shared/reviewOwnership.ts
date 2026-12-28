/**
 * DATA-27：补录错题的生命周期归属。fromImport/origin_batch 记录**最初来源**，
 * 但不能单独证明这道题仍只由纸质补录产生：在线再答（错/对）或手动标记后，
 * 用户已经产生了独立学习记录，撤销旧批次绝不能把它删除。
 *
 * JSON 快照与数据库列名不同；读取时统一判定，写在线动作时显式解除补录归属。
 * 旧版本没有写清标记的数据由 last_result / 箱位等真实复习足迹保守识别。
 */
const batchOf = (w: any): string => String(w?.fromImport ?? w?.origin_batch ?? '')
const isExplicitlyReleased = (w: any): boolean => w?.historical === false || w?.historical === 0 || w?.historicalOnline === true

/** 数据库行：只认明确由在线写口留下的证据，避免把通用 upsert 误判为在线作答。 */
export function dbWrongHasOnlineEvidence(w: any): boolean {
  if (!w || isExplicitlyReleased(w)) return true
  if (String(w.last_result ?? w.lastResult ?? '').trim() !== '') return true
  return Number(w.box || 0) > 1 || Number(w.consecutive || 0) > 0
}

/** JSON 快照：兼容基线在线链只增 wrongCount / 改签名、未写 lastResult 的旧条目。 */
export function snapshotWrongHasOnlineEvidence(w: any): boolean {
  if (!w || isExplicitlyReleased(w)) return true
  if (String(w.lastResult ?? '').trim() !== '') return true
  // 基线导入会错误地改为最近时间并递增次数；显式纯纸质标记+旧方式足迹优先按纸质处理。
  if (w.historical === true && String(w.lastResult ?? '') === '' && Number(w.box || 0) === 1 && Number(w.consecutive || 0) === 0) return false
  return Number(w.wrongCount || 0) > 1 || Number(w.box || 0) > 1 || Number(w.consecutive || 0) > 0
}

export function isImportOnlyWrong(w: any, evidence: 'db' | 'snapshot' = 'snapshot'): boolean {
  if (!batchOf(w)) return false
  return !(evidence === 'db' ? dbWrongHasOnlineEvidence(w) : snapshotWrongHasOnlineEvidence(w))
}

/** 任意在线入本/回炉作答/手动标记：保住并释放旧归属，后续只撤纸质记录。 */
export function markWrongOnline(item: any): void {
  if (!item || typeof item !== 'object') return
  delete item.fromImport
  delete item.historicalOnline
  item.historical = false
}
