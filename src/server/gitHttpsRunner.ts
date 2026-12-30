/**
 * server/gitHttpsRunner.ts — 一次题库 clone/pull 的 HTTPS Git 作业驱动。
 * 不碰知识库、不依赖宿主；固定 HTTPS 路由、隔离用户 Git/SSH 配置、统一有界超时重试。
 * 克隆写入自有临时目录并原子提升，失败只清自己的目录，不破坏已有仓库。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { terminateProcessTree } from './safeProcessTree.js'
import {
  buildGitEnvironment, classifyGitFailure, gitAttemptArgs, githubNetworkPolicy, gitProgressObserved, planHttpsAttempts, scrubGitText,
  type GitHubNetworkPolicy, type GitAction, type GitAttempt,
} from './githubTransport.js'

const RING = 80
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
}
export interface GitJobHandle { cancel(reason?: string): void; settled: Promise<void> }

export function launchHttpsGitJob(input: GitJobStart, options: GitJobOptions = {}): GitJobHandle {
  const { job, target, action, key } = input
  const platform = options.platform || process.platform
  const policy = options.policy || githubNetworkPolicy(options.env || process.env)
  const spawnGit = options.spawnGit || spawn
  const killTree: KillTree = options.killTree || ((child: any) => terminateProcessTree(child))
  const env = buildGitEnvironment(options.env || process.env, platform)
  const baseDir = dirname(target)
  let finished = false
  let cancelIssued = false
  let child: any = null
  let attemptNo = 0
  let attemptLog = ''
  let staging: string | null = null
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
  const removeStaging = () => {
    const own = staging
    staging = null
    if (!own) return false
    try { if (existsSync(own)) rmSync(own, { recursive: true, force: true }); return !existsSync(own) } catch { return false }
  }
  const finishRun = () => {
    if (finished) return
    finished = true
    clearTimer(); clearRetry()
    child = null
    job.proc = null
    job.terminating = false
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
    finishRun()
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
    clearTimer(); clearRetry()
    job.state = 'canceled'; job.code = null; job.error = reason; job.hint = null; job.retryable = false
    if (!job.proc) {
      removeStaging()
      job.finishedAt = Date.now(); job.elapsedSec = Math.round((job.finishedAt - job.startedAt) / 1000)
      finishRun()
      return
    }
    try { void killTree(child).catch(() => {}) } catch { /* close 兜底 */ }
  }
  job.terminate = (reason?: string) => cancel(reason)

  const plan = planHttpsAttempts(input.url, input.mirror)
  const settleFailure = (attemptResult: GitAttempt, code: number | null, timed: boolean, signal?: string) => {
    const f = classifyGitFailure(attemptLog, code, timed, timeoutMs)
    const current = job.transportAttempts[job.transportAttempts.length - 1]
    if (current) Object.assign(current, { outcome: timed ? 'timeout' : f.code === 'REPO_JOB_FAILED' ? 'failed' : 'error', code: f.code, exitCode: code, elapsedMs: Date.now() - current.startedAt })
    log(`[https] ${attemptResult.route} 失败：${f.error}${signal ? '（signal=' + signal + '）' : ''}`)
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
      removeStaging(); failTerminal('REPO_JOB_FAILED', '无法启动 git：' + scrubGitText(error?.message || error), '确认宿主机可执行 git --version；已安装的题库不受影响', false); return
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
      if (!proc.pid) { removeStaging(); failTerminal('REPO_JOB_FAILED', 'git 不可用或无法启动', '确认 git 已安装且可执行，然后重试', false) }
      else { try { void killTree(proc).catch(() => {}) } catch { /* 等待 close */ } }
    })
    proc.on('close', (code: number | null, signal?: string) => {
      if (child !== proc || finished) return
      clearTimer(); child = null; job.proc = null
      if (job.state === 'canceled') {
        removeStaging(); finishRun(); return
      }
      if (spawnErrored) { removeStaging(); failTerminal('REPO_JOB_FAILED', 'git 启动或进程通信失败', '查看脱敏日志确认 Git 是否可用后重试', false); return }
      if (job.timedOut) {
        removeStaging()
        settleFailure(attempt, code, true, signal); job.timedOut = false; return
      }
      if (code === 0 && job.state === 'running') {
        if (action === 'clone') {
          // 克隆结果只从本次临时目录提升；并发出现的用户目标绝不覆盖。
          if (!staging || !existsSync(join(staging, '.git'))) { removeStaging(); failTerminal('REPO_JOB_FAILED', '克隆未生成有效 Git 仓库', '查看作业日志重试；不会将不完整目录标为完成', true); return }
          if (existsSync(target)) { removeStaging(); failTerminal('REPO_JOB_FAILED', '目标目录在克隆期间已出现，未覆盖', '保留已有目录；核对目标后重新安装', false); return }
          try { renameSync(staging, target); staging = null; job.staging = null } catch (error: any) {
            removeStaging(); failTerminal('REPO_JOB_FAILED', '克隆完成但无法提升到目标目录：' + scrubGitText(error?.message || error), '检查数据根权限与目录占用；可重试，不会破坏已有目录', true); return
          }
        }
        const rowDone = job.transportAttempts.at(-1); if (rowDone) Object.assign(rowDone, { outcome: 'ok', elapsedMs: Date.now() - rowDone.startedAt })
        job.state = 'done'; job.code = null; job.error = null; job.hint = null; job.retryable = false
        log(`[https] ${action} 完成 · route=${attempt.route}${timedLabel(job.timedOut)}`)
        try { input.onRootChanged?.() } catch { /* 上层刷新失败不推翻已核实的 Git 结果 */ }
        finishRun(); return
      }
      if (job.state !== 'running') { removeStaging(); return }
      // 失败重试可能换路由；不得遗留上一轮的半成品，成功路径已在 rename 时清空 staging。
      removeStaging()
      settleFailure(attempt, code, !!job.timedOut, signal)
      job.timedOut = false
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
