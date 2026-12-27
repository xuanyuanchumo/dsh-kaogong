/**
 * 进度保存/镜像共享的进程级修订目录。不是业务数据：只记录已成功落盘的版本号。
 * 使用 Symbol.for 以跨热重载模块实例保持一致，阻止旧异步任务覆盖新版本。
 */
interface RevisionRegistry {
  clock: number
  latest: Map<string, { revision: number; snapshot: any }>
}
const KEY = Symbol.for('dsh-kaogong.progress-persist-revisions')

function registry(): RevisionRegistry {
  const g = globalThis as any
  if (!g[KEY]) g[KEY] = { clock: 0, latest: new Map() }
  return g[KEY] as RevisionRegistry
}

/** 调用者只能在实际 rename 成功之后领取，不能用预计会保存的修订号。 */
export function claimProgressRevision(wsKey: string, snapshot: any): number {
  const r = registry()
  const revision = ++r.clock
  r.latest.set(String(wsKey), { revision, snapshot })
  return revision
}

export function latestProgressRevision(wsKey: string): number {
  return registry().latest.get(String(wsKey))?.revision || 0
}

/** 镜像只读取持久化那一刻登记的快照，不能接受调用者另带的过期内容。 */
export function progressSnapshotForRevision(wsKey: string, revision: number): any {
  const entry = registry().latest.get(String(wsKey))
  return entry && entry.revision === revision ? entry.snapshot : undefined
}

/** 成功镜像后释放该修订的内容，防止进程级注册表长期保留每个工作区的整份快照。 */
export function finishProgressMirror(wsKey: string, revision: number): boolean {
  const r = registry()
  const entry = r.latest.get(String(wsKey))
  if (!entry || entry.revision !== revision) return false
  r.latest.set(String(wsKey), { revision, snapshot: undefined })
  return true
}
