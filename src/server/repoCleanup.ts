/**
 * server/repoCleanup.ts — 已登记仓库的定向删除。
 * force 不豁免 Windows 瞬时 EPERM/EBUSY；由 Node 在同一自有路径做有限重试，严禁扩大到数据根。
 */
import { chmodSync, lstatSync, readdirSync, rmSync, type RmOptions } from 'node:fs'
import { join } from 'node:path'

export interface RepoCleanupOptions {
  /** 仅测试重试策略的注入边界；返回一次 fs.rmSync 的真实结果/异常。 */
  once?: (target: string, options: RmOptions) => void
  /** 仅测试权限恢复注入边界；生产只对 target 内遍历到的只读文件清除只读位。 */
  makeWritable?: (path: string) => void
}

/**
 * Windows Electron44 / Node24 的 rmSync 不处理只读属性：Git 的 pack/*.{idx,pack,rev}
 * 由 Git 设为只读，删除时会抛 EPERM（Node26 才修复）。只在调用方已校验的已登记目录内
 * 逐项清除只读位；不跟随符号链接，不越界到兄弟仓库或数据根。非 Windows 不改权限。
 */
function clearReadonlyInside(target: string, makeWritable?: (path: string) => void): void {
  if (process.platform !== 'win32') return
  const clear = (p: string, stat: any) => {
    // Git 只读文件有 FILE_ATTRIBUTE_READONLY（0o200 写位缺失）；只处理文件，不改目录。
    if (typeof stat.isFile === 'function' && stat.isFile() && (stat.mode & 0o200) === 0) {
      if (makeWritable) makeWritable(p)
      else chmodSync(p, 0o666)
    }
  }
  const walk = (dir: string) => {
    let names: string[] = []
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      const p = join(dir, name)
      let st: any
      try { st = lstatSync(p) } catch { continue }
      if (st.isSymbolicLink && st.isSymbolicLink()) continue
      if (st.isDirectory && st.isDirectory()) walk(p)
      else clear(p, st)
    }
  }
  let rootStat: any
  try { rootStat = lstatSync(target) } catch { return }
  if (rootStat.isSymbolicLink && rootStat.isSymbolicLink()) return
  if (rootStat.isDirectory && rootStat.isDirectory()) walk(target)
  else clear(target, rootStat)
}

/** 删除成功返回；有限重试仍失败则保留原异常，由调用方保留元数据并回报受控错误。 */
export function removeOwnedRepository(target: string, options: RepoCleanupOptions = {}): void {
  // 与 fs.rmSync maxRetries 语义对齐：每个 attempts 间隔 retryDelay，重试预算有限；
  // 对外仍只操作调用方校验过的一个已登记目录。
  for (let attempt = 0; ; attempt++) {
    try {
      const opts: RmOptions = { recursive: true, force: true }
      if (options.once) options.once(target, opts)
      else {
        clearReadonlyInside(target, options.makeWritable)
        rmSync(target, opts)
      }
      return
    } catch (error: any) {
      if (attempt >= 12 || !['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM'].includes(String(error?.code))) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)
    }
  }
}
