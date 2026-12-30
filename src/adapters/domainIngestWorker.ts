/**
 * 按需域摄入 worker 入口（paper/tuxing/method 等首次缺数时由 dataGate 启动）。
 *
 * 源解析与 SQLite 写入都是同步 API；放主线程会独占宿主事件循环，阻塞
 * update-tasks/shutdown 等桌面更新控制消息。这里在独立线程与连接内执行
 * 「该域源摄入 + FTS 重建」同一事务，成功提交后只回报结构化结果，由主线程
 * 按代际决定是否广播缓存失效。
 */
import { parentPort, workerData } from 'node:worker_threads'

interface DomainIngestInput {
  domain: string
  sources: string[]
  repoRoot: string
  dataDir: string
}

async function main(): Promise<void> {
  const input = workerData as DomainIngestInput
  const post = (message: any) => { try { parentPort && parentPort.postMessage(message) } catch { /* 父线程已退出 */ } }
  const ac = new AbortController()
  parentPort?.on('message', (message: any) => {
    if (message && message.type === 'cancel') ac.abort(new DOMException('按需域摄入已取消', 'AbortError'))
  })
  let pool: any = null
  let terminal: any = null
  try {
    const [dbModule, sourceModule] = await Promise.all([import('./poolDb.js'), import('./poolSources.js')])
    pool = dbModule
    await new Promise<void>(resolve => setImmediate(resolve))
    ac.signal.throwIfAborted()
    const opened = await pool.openPoolDb(input.dataDir, { rebuild: false })
    const db = opened && opened.db
    if (!db) {
      terminal = { type: 'failed', ok: false, error: '统一库未就绪（node:sqlite 不可用）' }
    } else {
      ac.signal.throwIfAborted()
      // 与主线程原先的按需摄入保持同一原子边界：域源 + FTS 同事务，取消/异常整体回滚。
      const out = await pool.withTxAsync(db, async () => {
        const result = await sourceModule.ingestAll(
          { repoRoot: input.repoRoot, dataDir: input.dataDir, db, opts: {}, signal: ac.signal },
          input.sources,
          { signal: ac.signal },
        )
        ac.signal.throwIfAborted()
        pool.rebuildFts(db)
        ac.signal.throwIfAborted()
        return result
      })
      terminal = { type: 'done', result: { ok: true, sources: out } }
    }
  } catch (error: any) {
    const canceled = ac.signal.aborted || error?.name === 'AbortError'
    terminal = {
      type: 'failed', ok: false, canceled,
      error: (canceled ? '本次摄入已取消并回滚：' : '') + String(error?.message || error),
    }
  } finally {
    // 先关闭本线程自己的连接，再交付终态，避免主线程收到结果后 terminate 与关闭竞争。
    try { pool?.resetPoolDb?.() } catch { /* 父线程 terminate 回收兜底 */ }
  }
  if (terminal) post(terminal)
}

void main()
