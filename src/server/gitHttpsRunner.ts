/**
 * server/gitHttpsRunner.ts — 一次题库 clone/pull 的 HTTPS Git 作业驱动。
 * 不碰知识库、不依赖宿主；固定 HTTPS 路由、隔离用户 Git/SSH 配置、统一有界超时重试。
 * 克隆写入自有临时目录并原子提升，失败只清自己的目录，不破坏已有仓库。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { basename, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { terminateProcessTree } from './safeProcessTree.js'
import {
  buildGitEnvironment, classifyGitFailure, gitAttemptArgs, githubNetworkPolicy, gitProgressObserved, planHttpsAttempts, scrubGitText,
  type GitHubNetworkPolicy, type GitAction, type GitAttempt,
} from './githubTransport.js'

const RING = 80
/** Git 主进程 close 后，Windows 上的 remote helper/杀毒扫描可能短暂持有文件句柄。 */
const STAGING_CLEANUP_BUDGET_MS = 1200
type SpawnGit = typeof spawn
type KillTree = (child: any) => Promise<void>
export interface GitJobStart {
  job: any
  key: string
  action: GitAction
  url: string
  mirror: string
  target: string
  onSettled(job: any): void
  onRootChanged?(): void
}
export interface GitJobOptions {
  spawnGit?: SpawnGit
  killTree?: KillTree
  env?: Record<string, string | undefined>
  policy?: GitHubNetworkPolicy
  platform?: NodeJS.Platform
  /** 可注入自有目录移除以实现故障测试；默认只删本作业自己的 staging。 */
  removeOwn?: (path: string) => Promise<void>
}
export interface GitJobHandle { cancel(reason?: string): void; settled: Promise<void> }

export function launchHttpsGitJob(input: GitJobStart, options: GitJobOptions = {}): GitJobHandle {
  const { job, target, action, key } = input
  const platform = options.platform || process.platform
  const policy = options.policy || githubNetworkPolicy(options.env || process.env)
  const spawnGit = options.spawnGit || spawn
  const removeOwn = options.removeOwn || (async (own: string) => { await rm(own, { recursive: true, force: true }) })
  const killTree: KillTree = options.killTree || ((child: any) => terminateProcessTree(child))
  const env = buildGitEnvironment(options.env || process.env, platform)
  const baseDir = dirname(target)
  let finished = false
  let cancelIssued = false
  let cancelReason = ''
  let child: any = null
  let attemptNo = 0
  let attemptLog = ''
  let staging: string | null = null
  let cleanupPromise: Promise<boolean> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let attemptStartedAt = 0
  let retryTick: ReturnType<typeof setImmediate> | null = null
  let timeoutMs = 0
  let resolveSettled: () => void = () => {}
  const settled = new Promise<void>(resolve => { resolveSettled = resolve })
  job.transportAttempts = job.transportAttempts || []
  job.protocol = 'https-git'
  job.httpVersion = policy.httpVersion
  job.attempts = job.transportAttempts // 作业历史内的持久展示别名
  const log = (line: string) => { job.log.push(scrubGitText(line).slice(0, 300)); if (job.log.length > RING) job.log.shift() }
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null } }
  const clearRetry = () => { if (retryTick) { clearImmediate(retryTick); retryTick = null } }
  /** 只移除本次作业创建的 staging；有界等待句柄释放。清理未确认必须记账，不能永久占住作业槽。 */
  const removeStaging = (): Promise<boolean> => {
    const own = staging
    if (cleanupPromise) return cleanupPromise
    if (!own) { job.staging = null; return Promise.resolve(true) }
    cleanupPromise = (async () => {
      const deadline = Date.now() + STAGING_CLEANUP_BUDGET_MS
      for (;;) {
        try { await removeOwn(own) } catch { /* 文件仍被短暂占用，核对后重试 */ }
        // Windows 删除挂起时 existsSync 可能已为 false，但父目录项仍存在；必须核对目录项消失。
        let visible = false
        try { visible = readdirSync(baseDir).includes(basename(own)) } catch { visible = existsSync(own) }
        if (!visible && !existsSync(own)) {
          if (staging === own) staging = null
          job.staging = null
          cleanupPromise = null
          return true
        }
        if (Date.now() >= deadline) { cleanupPromise = null; return false }
        await wait(40)
      }
    })()
    return cleanupPromise
  }
  const finishRun = async () => {
    if (finished) return
    finished = true
    clearTimer(); clearRetry()
    child = null
    job.proc = null
    job.terminating = false
    const ownRemoved = await removeStaging()
    if (!ownRemoved) {
      job.cleanupPending = true
      job.retryable = false
      job.hint = '自有临时目录暂未清理；确认数据根权限、磁盘或文件占用后再重试'
      job.stagingPending = ownRemoved ? null : staging // 仅自有路径，供诊断；下一次终态取代此字段。
      log(`[https] 自有临时目录待清理：${staging || '(未知)'}`)
    }
    // 主进程 close 后仍临时占用的目录也留下诊断；不把清理未确认冒充成无需操作的失败。
    if (!ownRemoved && job.state !== 'canceled') job.error = String(job.error || '题库下载未能完成') + '（自有临时目录暂未清理；任务已结束，不自动覆盖或回退）'
    // 终态只在真实 close、自有 staging 清理完成（或有界失败记账）之后发布。
    // 取消中保持 running + cancelRequested，避免 UI/审计把“已请求取消”误读为已释放。
    if (cancelIssued) { job.state = 'canceled'; job.code = null; job.error = cancelReason; job.hint = ownRemoved ? null : job.hint; job.retryable = false }
    job.finishedAt = Date.now()
    job.elapsedSec = Math.round((job.finishedAt - job.startedAt) / 1000)
    try { input.onSettled(job) } catch { /* 归档失败不改写资源已经回收的事实 */ }
    resolveSettled()
  }
  const failTerminal = (code: string, error: string, hint: string, retryable: boolean) => {
    if (finished) return
    clearTimer(); clearRetry()
    job.state = 'failed'; job.code = code; job.error = error; job.hint = hint; job.retryable = retryable
    log(`[https] ${error}；${hint}`)
    void finishRun()
  }
  const progress = (label: string) => {
    if (job.state !== 'running' || finished) return
    if (!attemptLog.includes(label)) { log(label); attemptLog += label }
  }
  const arm = (ms: number) => {
    clearTimer()
    timeoutMs = Math.min(ms, Math.max(1, attemptStartedAt + policy.attemptTimeoutMs - Date.now()))
    timer = setTimeout(() => onTimeout(timeoutMs), timeoutMs)
    timer.unref?.()
  }
  const onTimeout = (ms: number) => {
    if (!child || finished) return
    job.timedOut = true
    // 先冻结本轮结果；终止请求由 tree helper 转成真实 close，绝不在 timer 回调里假称已经回收。
    try { void killTree(child).catch(() => {}) } catch { /* close 兜底 */ }
  }
  const cancel = (reason = '题库作业已取消') => {
    if (finished) return
    // 取消只发一次终止；外部重复点取消、关闭与取消竞争不得重复杀进程或覆盖首个原因。
    if (cancelIssued) return
    cancelIssued = true
    cancelReason = reason
    clearTimer(); clearRetry()
    job.cancelRequested = reason
    job.terminating = true
    if (!job.proc) { void finishRun(); return }
    try { void killTree(child).catch(() => {}) } catch { /* close 兜底 */ }
  }
  job.terminate = (reason?: string) => cancel(reason)

  const plan = planHttpsAttempts(input.url, input.mirror)
  const settleFailure = (attemptResult: GitAttempt, code: number | null, timed: boolean, signal: string | undefined, stagingClean: boolean) => {
    const f = classifyGitFailure(attemptLog, code, timed, timeoutMs)
    const current = job.transportAttempts[job.transportAttempts.length - 1]
    if (current) Object.assign(current, { outcome: timed ? 'timeout' : f.code === 'REPO_JOB_FAILED' ? 'failed' : 'error', code: f.code, exitCode: code, elapsedMs: Date.now() - current.startedAt })
    log(`[https] ${attemptResult.route} 失败：${f.error}${signal ? '（signal=' + signal + '）' : ''}`)
    if (!stagingClean) { failTerminal('REPO_JOB_FAILED', 'Git 失败后自有临时目录暂未清理', '确认数据根权限、磁盘或文件占用后重试；未保留目标半成品', false); return }
    const next = plan.ok ? plan.attempts[attemptNo + 1] : undefined
    const transient = f.code === 'REPO_NETWORK_FAILED' || f.code === 'REPO_TIMEOUT'
    const mirrorCanFallBack = attemptResult.route === 'mirror' && ['REPO_NETWORK_FAILED', 'REPO_TIMEOUT', 'REPO_TLS_FAILED', 'REPO_AUTH_FAILED'].includes(f.code)
    if (next && job.state === 'running' && (transient || mirrorCanFallBack)) {
      retryTick = setImmediate(() => { retryTick = null; if (job.state === 'running' && !finished) beginAttempt(next) })
      return
    }
    failTerminal(f.code, f.error, f.hint, f.retryable)
  }

  const beginAttempt = (attempt: GitAttempt) => {
    if (finished || job.state !== 'running') return
    attemptNo = plan.ok ? plan.attempts.indexOf(attempt) : -1
    attemptLog = ''
    attemptStartedAt = Date.now()
    job.attempt = attemptNo + 1
    job.url = attempt.route === 'mirror' ? '[mirror]' + new URL(attempt.url).pathname : attempt.canonical
    job.route = attempt.route
    if (action === 'clone') {
      // 临时目录与目标同一边界；使用随机一次性名，不能让旧目录参与覆盖。
      staging = join(baseDir, `.kg-clone-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}-${process.pid}-${randomBytes(6).toString('hex')}`)
      job.staging = staging
      try { mkdirSync(baseDir, { recursive: true }) } catch { /* spawn/rename 给出受控错误 */ }
    }
    const cloneDest = staging || target
    const args = gitAttemptArgs(action, attempt, cloneDest, policy)
    const row: any = { route: attempt.route, startedAt: Date.now() }
    job.transportAttempts.push(row)
    if (job.transportAttempts.length > 4) job.transportAttempts.shift()
    progress(`[https] 第 ${attemptNo + 1}/${plan.ok ? plan.attempts.length : 1} 次 · ${action} · ${attempt.route === 'mirror' ? 'HTTPS 镜像' : 'GitHub HTTPS 直连'}`)
    let proc: any
    try {
      proc = spawnGit('git', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env })
    } catch (error: any) {
      failTerminal('REPO_JOB_FAILED', '无法启动 git：' + scrubGitText(error?.message || error), '确认宿主机可执行 git --version；已安装的题库不受影响', false); return
    }
    child = proc; job.proc = proc
    arm(policy.initialProgressTimeoutMs)
    const receive = (buf: any) => {
      if (finished || child !== proc) return
      // 仅标准进度重置计时；日志仍脱敏保留，迟到事件不得把已取消/超时作业重新激活。
      if (job.state !== 'running') return
      if (gitProgressObserved(buf)) arm(policy.idleTimeoutMs)
      for (const line of String(buf).replace(/\r/g, '\n').split('\n')) if (line.trim()) { const clean = scrubGitText(line.trim()); if (!attemptLog.includes(clean)) { log(clean); attemptLog += clean + '\n' } }
    }
    if (proc.stdout) proc.stdout.on('data', receive)
    if (proc.stderr) proc.stderr.on('data', receive)
    let spawnErrored = false
    proc.on('error', (error: any) => {
      if (child !== proc || finished) return
      spawnErrored = true
      log('[https] git 进程错误：' + scrubGitText(error?.message || error))
      if (!proc.pid) { failTerminal('REPO_JOB_FAILED', 'git 不可用或无法启动', '确认 git 已安装且可执行，然后重试', false) }
      else { try { void killTree(proc).catch(() => {}) } catch { /* 等待 close */ } }
    })
    proc.on('close', async (code: number | null, signal?: string) => {
      if (child !== proc || finished) return
      clearTimer(); child = null; job.proc = null
      if (cancelIssued) { await finishRun(); return }
      if (spawnErrored) { failTerminal('REPO_JOB_FAILED', 'git 启动或进程通信失败', '查看脱敏日志确认 Git 是否可用后重试', false); return }
      if (job.timedOut) {
        job.timedOut = false
        const cleaned = await removeStaging()
        if (cancelIssued || job.state !== 'running') { if (!finished && cancelIssued) await finishRun(); return }
        settleFailure(attempt, code, true, signal, cleaned); return
      }
      if (code === 0 && job.state === 'running') {
        if (action === 'clone') {
          // 克隆结果只从本次临时目录提升；并发出现的用户目标绝不覆盖。
          if (!staging || !existsSync(join(staging, '.git'))) { failTerminal('REPO_JOB_FAILED', '克隆未生成有效 Git 仓库', '查看作业日志重试；不会将不完整目录标为完成', true); return }
          if (existsSync(target)) { failTerminal('REPO_JOB_FAILED', '目标目录在克隆期间已出现，未覆盖', '保留已有目录；核对目标后重新安装', false); return }
          try { renameSync(staging, target); staging = null; job.staging = null } catch (error: any) {
            failTerminal('REPO_JOB_FAILED', '克隆完成但无法提升到目标目录：' + scrubGitText(error?.message || error), '检查数据根权限与目录占用；可重试，不会破坏已有目录', true); return
          }
        }
        const rowDone = job.transportAttempts.at(-1); if (rowDone) Object.assign(rowDone, { outcome: 'ok', elapsedMs: Date.now() - rowDone.startedAt })
        job.state = 'done'; job.code = null; job.error = null; job.hint = null; job.retryable = false; job.cancelRequested = null; job.terminating = false
        log(`[https] ${action} 完成 · route=${attempt.route}${timedLabel(job.timedOut)}`)
        try { input.onRootChanged?.() } catch { /* 上层刷新失败不推翻已核实的 Git 结果 */ }
        await finishRun(); return
      }
      if (cancelIssued || job.state !== 'running') { if (!finished && cancelIssued) await finishRun(); return }
      // 上一轮的 staging 真正清掉才允许回退路由；成功路径已在 rename 时清空 staging。
      const cleaned = await removeStaging()
      if (cancelIssued || job.state !== 'running') { if (!finished && cancelIssued) await finishRun(); return }
      settleFailure(attempt, code, false, signal, cleaned)
    })
  }
  if (!plan.ok) {
    job.code = plan.code
    // 与启动失败同一路径异步结算，调用方先拿到作业视图再看到受控终态。
    retryTick = setImmediate(() => { retryTick = null; failTerminal(plan.code, plan.error, plan.hint, false) })
  } else beginAttempt(plan.attempts[0])
  return { cancel, settled }
}

function timedLabel(value: boolean): string { return value ? ' · 已超时终止' : '' }
