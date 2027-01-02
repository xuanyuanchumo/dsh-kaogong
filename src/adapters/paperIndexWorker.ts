/**
 * 真题卷索引预热 worker：全量扫盘 + 逐卷头部解析 + 原子快照落盘都在独立线程执行。
 * Host 主线程只接收 done/error，不因预热阻塞桌面更新的 shutdown/update-tasks 控制通道。
 */
import { parentPort, workerData } from 'node:worker_threads'

async function main(): Promise<void> {
  try {
    const mod: any = await import('./paperData.js')
    const idx = mod.buildPaperIndex(String(workerData?.repoRoot || ''), false, workerData?.dataDir ? String(workerData.dataDir) : undefined)
    parentPort?.postMessage({ type: 'done', total: Number(idx?.total || 0) })
  } catch (error: any) {
    parentPort?.postMessage({ type: 'error', error: String(error?.message || error) })
  }
}

void main()
