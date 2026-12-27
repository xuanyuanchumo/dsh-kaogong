/**
 * server/safeProcessTree.ts — 受监督子进程树的确定性终止。
 *
 * Windows 的 child.kill() 只结束直接子进程；git 的 remote helper 仍可能存活并继承
 * stdio 管道，既锁题库目录，也拖住宿主优雅退出。这里只接受调用方已持有的进程句柄，
 * 固定参数调用系统工具，不拼接 shell。POSIX 在专用进程组上终止整棵树。
 */
import { spawn } from 'node:child_process'

export interface SupervisedProcess {
  pid?: number
  kill(signal?: NodeJS.Signals | number): boolean
}

/** 发出整棵树终止；返回的 Promise 仅表示终止动作已完成，不替代子进程 close 事件。 */
export function terminateProcessTree(child: SupervisedProcess | null | undefined): Promise<void> {
  if (!child || !child.pid) return Promise.resolve()
  const pid = child.pid
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let killer: ReturnType<typeof spawn> | null = null
      const finish = () => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve()
      }
      // 兜底：系统终止工具缺席或超时，至少结束已持有的直接子进程。
      const fallback = () => {
        try { child.kill('SIGKILL') } catch { /* 已退出 */ }
        finish()
      }
      try {
        killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        killer.once('error', fallback)
        killer.once('close', (code) => { if (code === 0) finish(); else fallback() })
        timer = setTimeout(() => {
          try { killer?.kill('SIGKILL') } catch { /* 已退出 */ }
          fallback()
        }, 800)
      } catch { fallback() }
    })
  }
  try {
    // git 以 detached:true 启动，-pid 对应整个进程组；没有该组时回退直接句柄。
    process.kill(-pid, 'SIGKILL')
  } catch {
    try { child.kill('SIGKILL') } catch { /* 已退出 */ }
  }
  return Promise.resolve()
}
