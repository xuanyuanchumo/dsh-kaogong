/** 数据根代际：旧代异步摄入/预热不得继续写入或覆盖新一代缓存。 */
import { isAnyIngesting } from './dataGate.js'

export async function retireDataGate(graceMs = 100, epoch?: number): Promise<boolean> {
  if (!isAnyIngesting(epoch)) return true
  const deadline = Date.now() + Math.max(0, graceMs)
  while (isAnyIngesting(epoch) && Date.now() < deadline) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  // 调用方负责 resetGateState（发取消令牌）；这里只等待有界收敛。
  return !isAnyIngesting(epoch)
}
