/**
 * server/repoCleanup.ts — 已登记仓库的定向删除。
 * force 不豁免 Windows 瞬时 EPERM/EBUSY；由 Node 在同一自有路径做有限重试，严禁扩大到数据根。
 */
import { rmSync, type RmOptions } from 'node:fs'

export interface RepoCleanupOptions {
  /** 仅测试重试策略的注入边界；返回一次 fs.rmSync 的真实结果/异常。 */
  once?: (target: string, options: RmOptions) => void
}

/** 删除成功返回；有限重试仍失败则保留原异常，由调用方保留元数据并回报受控错误。 */
export function removeOwnedRepository(target: string, options: RepoCleanupOptions = {}): void {
  // 与 fs.rmSync maxRetries 语义对齐：每个 attempts 间隔 retryDelay，重试预算有限；
  // 对外仍只操作调用方校验过的一个已登记目录。
  for (let attempt = 0; ; attempt++) {
    try {
      const opts: RmOptions = { recursive: true, force: true }
      if (options.once) options.once(target, opts)
      else rmSync(target, opts)
      return
    } catch (error: any) {
      if (attempt >= 12 || !['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM'].includes(String(error?.code))) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)
    }
  }
}
