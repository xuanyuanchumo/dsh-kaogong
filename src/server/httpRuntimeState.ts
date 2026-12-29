/**
 * server/httpRuntimeState.ts — HTTP 启动代次状态（AUDIT-04）
 *
 * 独立成零依赖模块的原因：http.ts 与 httpBootstrap.ts 都需要读写同一份
 * disposed/代次状态，而两者互相装配边界又不能让 httpBootstrap 反向 import http.ts
 * （会形成循环依赖并在 bundle 场景绑死旧代闭包）。状态与读写它的纯逻辑同处一地。
 */

let httpDisposed = false
let httpGeneration = 0

/** 新代挂载/启动时调用：若上一代已卸载则开启新代；同一代重复调用不清代次 */
export function activateHttpRuntime(): void {
  if (httpDisposed) {
    httpDisposed = false
    httpGeneration++
  }
}

/** 卸载时调用：标记已卸载、作废旧代启动（幂等；新代 activate 可再次启动） */
export function disposeHttpRuntime(): void {
  if (httpDisposed) return
  httpDisposed = true
  httpGeneration++
}

/** 当前代次（供启动/回填检查是否仍是自己那一代） */
export function currentHttpGeneration(): number {
  return httpGeneration
}

/** 是否已卸载（旧代迟到完成必须据此收敛） */
export function isHttpDisposed(): boolean {
  return httpDisposed
}
