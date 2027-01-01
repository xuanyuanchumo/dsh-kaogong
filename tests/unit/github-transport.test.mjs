/** GitHub HTTPS/Git 策略：纯参数、进程环境与错误解读，不触网。 */
import { describe, test, expect, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  buildGitEnvironment, canonicalGithubRepo, classifyGitFailure, gitAttemptArgs, githubNetworkPolicy,
  gitProgressObserved, planHttpsAttempts, scrubGitText, transportReport, validateMirrorPrefix,
} from '../../dist/server/githubTransport.js'
import { launchHttpsGitJob } from '../../dist/server/gitHttpsRunner.js'
import { makeRepoManager } from '../../dist/server/repoManager.js'
import { removeOwnedRepository } from '../../dist/server/repoCleanup.js'

const p = githubNetworkPolicy({})
const repo = 'https://github.com/vsakib/sakib.git'
const pause = ms => new Promise(r => setTimeout(r, ms))
const oc = { repoRoot: '/unused', dataDir: '/unused' }
const dirs = []
function temp() { const d = mkdtempSync(join(tmpdir(), 'kg-data12-git-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) { try { rmSync(d, { recursive: true, force: true }) } catch { /* OS 延迟释放自有临时目录 */ } } })
function ambient() {
  const h = { state: 'running', action: 'clone', startedAt: Date.now(), finishedAt: 0, log: [] }
  let finish; const settled = new Promise(r => { finish = r })
  return { h, settled, input: { job: h, key: 'sakib', action: 'clone', url: repo, target: join(temp(), 'sakib'), mirror: '', onSettled: finish } }
}
class FakeProc extends EventEmitter {
  pid = 0
  stdout = new EventEmitter(); stderr = new EventEmitter()
  kill() { return true }
}
const policy = { httpVersion: 'HTTP/1.1', initialProgressTimeoutMs: 1000, idleTimeoutMs: 5000, attemptTimeoutMs: 10_000, lowSpeedLimit: 1000, lowSpeedTimeSec: 20 }

describe('HTTPS Git 策略与配置边界', () => {
  test('DTRAN-01 GitHub 仅 canonical HTTPS；镜像/目标/查询串/SSH/其他站点拒绝', () => {
    expect(canonicalGithubRepo(repo)).toBe(repo)
    expect(canonicalGithubRepo('https://github.com/vsakib/sakib/')).toBe(repo)
    expect(canonicalGithubRepo('https://github.com:443/vsakib/sakib.git')).toBe(repo)
    for (const u of ['git@github.com:vsakib/sakib.git', 'ssh://git@github.com/vsakib/sakib.git', 'http://github.com/vsakib/sakib.git', 'https://github.com:8443/vsakib/sakib.git', 'https://github.com/vsakib/sakib/../other', 'https://github.com/vsakib/other.git?x=1', 'https://github.com/a/b/c', 'https://github.com/a/.git', 'https://evil.com/a/b']) expect(canonicalGithubRepo(u), u).toBeNull()
    expect(planHttpsAttempts('ssh://git@github.com/vsakib/sakib.git')).toMatchObject({ ok: false })
  })
  test('DTRAN-02 镜像：只接受纯 HTTPS 前缀，回环也不降为 HTTP', () => {
    expect(validateMirrorPrefix('https://gh-proxy.com/')).toEqual({ ok: true, value: 'https://gh-proxy.com/' })
    expect(validateMirrorPrefix('HTTPS://MIRROR.GH-LINK.ORG/')).toEqual({ ok: true, value: 'https://mirror.gh-link.org/' })
    expect(validateMirrorPrefix('http://127.0.0.1:8080/').ok).toBe(false)
    for (const u of ['http://gh-proxy.com', 'https://example-mirror.test/', 'https://u:p@mirror.net/', 'https://mirror.net?token=x', 'https://mirror.net#x', 'https://mirror.net/https://github.com/a/b', 'ftp://mirror.net', 'gh-proxy.com', 'https://a b.com', 'http://localhost.evil.test']) expect(validateMirrorPrefix(u).ok, u).toBe(false)
    expect(validateMirrorPrefix('')).toEqual({ ok: true, value: '' })
    expect(validateMirrorPrefix('a'.repeat(220)).ok).toBe(false)
  })
  test('DTRAN-03 直连、镜像顺序与回退；有镜像失败才直连一次，直连失败最多再试一次', () => {
    const direct = planHttpsAttempts(repo, '')
    expect(direct.ok && direct.attempts.map(x => x.route)).toEqual(['direct', 'direct'])
    const mix = planHttpsAttempts(repo, 'https://gh-proxy.com')
    expect(mix.ok && mix.attempts.map(x => x.route)).toEqual(['mirror', 'direct'])
    expect(mix.ok && mix.attempts[0].url).toBe('https://gh-proxy.com/https://github.com/vsakib/sakib.git')
    expect(planHttpsAttempts(repo, 'https://mirror.invalid/')).toMatchObject({ ok: false, code: 'MIRROR_INVALID' })
  })
  test('DTRAN-04 一代只用 HTTPS Git/不信任用户 sslverify=false 与 SSH/凭据助手；显式代理透传匿值', () => {
    const env = buildGitEnvironment({
      HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY: 'localhost', GH_TOKEN: 'ghp_secret0123456789',
      GIT_SSH_COMMAND: 'ssh -p 443', GIT_SSL_NO_VERIFY: '1', GIT_CONFIG_PARAMETERS: "'url.x.y'.insteadOf=z",
    }, 'win32')
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:7897'); expect(env.NO_PROXY).toBe('localhost')
    expect(env.GIT_SSL_NO_VERIFY).toBeUndefined(); expect(env.GH_TOKEN).toBeUndefined()
    expect(env.GIT_SSH_COMMAND).toBeUndefined(); expect(env.GIT_CONFIG_NOSYSTEM).toBeUndefined()
    expect(env.GIT_CONFIG_GLOBAL).toBe('NUL'); expect(env.GIT_ALLOW_PROTOCOL).toBe('https')
    const args = gitAttemptArgs('clone', { route: 'direct', url: repo, canonical: repo }, '/private/tmp/kg clone/sakib', p)
    expect(args.slice(0, -2).every(x => !/ssh\.github|(?:^|\.)insteadOf/i.test(x))).toBe(true)
    expect(args).toContain('http.version=HTTP/1.1'); expect(args).toContain('http.sslVerify=true')
    expect(args).toContain('http.followRedirects=false'); expect(args).toContain('http.lowSpeedTime=20')
    expect(args).toContain('credential.helper='); expect(args.at(-3)).toBe('--'); expect(args.at(-2)).toBe(repo); expect(args.at(-1)).toBe('/private/tmp/kg clone/sakib')
    expect(args.slice(0, -3).join(' ')).not.toContain('git@'); expect(args.slice(0, -3)).toContain('--depth')
    expect(args.at(-2)).toBe(repo) // clone 只传 canonical URL，避免镜像 URL 写入 remote.origin。
    const pull = gitAttemptArgs('pull', { route: 'mirror', url: 'https://gh-proxy.com/' + repo, canonical: repo }, '/tmp/repo', p)
    expect(pull).toContain('--ff-only'); expect(pull).toContain('url.https://gh-proxy.com/' + repo + '.insteadOf=' + repo)
    expect(pull.join(' ')).not.toContain('remote.origin.url=https://gh-proxy.com')
    expect(pull.indexOf('-C')).toBe(0); expect(pull.at(-1)).toBe('origin')
  })
  test('DTRAN-05 有界预算、缺省回退与拒绝值；无任何 SSH/明文或证书绕过开关', () => {
    const defaults = githubNetworkPolicy({ KG_GITHUB_INITIAL_TIMEOUT_MS: '-1', KG_GITHUB_STALL_TIMEOUT_MS: 'NaN', KG_GITHUB_ATTEMPT_TIMEOUT_MS: '999999999' })
    expect(defaults.initialProgressTimeoutMs).toBe(15000); expect(defaults.idleTimeoutMs).toBe(35000); expect(defaults.attemptTimeoutMs).toBe(30*60000)
    const policy2 = githubNetworkPolicy({ KG_GITHUB_INITIAL_TIMEOUT_MS: '8000', KG_GITHUB_STALL_TIMEOUT_MS: '20000', KG_GITHUB_ATTEMPT_TIMEOUT_MS: '120000' })
    expect(policy2).toMatchObject({ initialProgressTimeoutMs: 8000, idleTimeoutMs: 20000, attemptTimeoutMs: 120000 })
    const report = transportReport(policy2, '', { HTTPS_PROXY: 'http://u:secret@127.0.0.1:8080' })
    expect(report).toMatchObject({ protocol: 'https-git', tlsVerify: true, proxyMode: 'environment' })
    expect(JSON.stringify(report)).not.toContain('secret'); expect(JSON.stringify(report)).not.toContain('8080')
  })
  test('DTRAN-06 日志/错误脱敏；TLS/认证与网络/超时可区分；快进冲突不误当作网络问题', () => {
    const dirty = 'fatal: unable to access https://alice:pass@proxy.local/a?token=abc123456789: ghp_abcdefghijkl secret; Authorization=[redacted]'
    const clean = scrubGitText(dirty)
    expect(clean).not.toMatch(/pass@|token=abc123|ghp_abcdefghijkl/)
    expect(clean).toContain('[redacted]')
    expect(classifyGitFailure('SSL certificate problem: unable to get local issuer certificate', 128, false)).toMatchObject({ code: 'REPO_TLS_FAILED', retryable: false })
    expect(classifyGitFailure('fatal: could not read Username for https://github.com', 128, false)).toMatchObject({ code: 'REPO_AUTH_FAILED', retryable: false })
    expect(classifyGitFailure('fatal: unable to access ... Recv failure: Connection was reset', 128, false)).toMatchObject({ code: 'REPO_NETWORK_FAILED', retryable: true })
    expect(classifyGitFailure('', 128, true, 15000)).toMatchObject({ code: 'REPO_TIMEOUT', retryable: true })
    expect(classifyGitFailure('! [rejected] main -> main (non-fast-forward)', 1, false)).toMatchObject({ code: 'REPO_JOB_FAILED', retryable: false })
    expect(gitProgressObserved('Cloning into \'sakib\'...')).toBe(false)
    expect(gitProgressObserved('remote: Enumerating objects: 18, done.\r')).toBe(true)
    expect(gitProgressObserved('Receiving objects: 23%')).toBe(true)
  })
})

describe('已登记仓库定向删除：Windows 瞬时占用有限重试', () => {
  test('DREM-01 正常清理自有目录不触碰兄弟资料，失败时保留目录且只重试同一目标并最终上抛', () => {
    const dir = temp(); const root = join(dir, 'repos'); const target = join(root, 'sakib'), other = join(root, 'other')
    mkdirSync(target, { recursive: true }); mkdirSync(other, { recursive: true })
    writeFileSync(join(target, 'a.txt'), 'owned clone'); writeFileSync(join(other, 'keep.txt'), 'keep')
    removeOwnedRepository(target)
    expect(existsSync(target)).toBe(false); expect(readFileSync(join(other, 'keep.txt'), 'utf8')).toBe('keep')
  })
  test('DREM-01b Windows 只读 Git pack 文件在删除前恢复可写，目标外兄弟资料不动', () => {
    if (process.platform !== 'win32') return
    const dir = temp(); const root = join(dir, 'repos'); const target = join(root, 'sakib'), other = join(root, 'other')
    mkdirSync(join(target, '.git', 'objects', 'pack'), { recursive: true }); mkdirSync(other, { recursive: true })
    const pack = join(target, '.git', 'objects', 'pack', 'pack-test.pack')
    writeFileSync(pack, 'readonly pack'); chmodSync(pack, 0o444)
    writeFileSync(join(other, 'keep.txt'), 'keep')
    const restored = []
    removeOwnedRepository(target, { makeWritable: p => { restored.push(p); chmodSync(p, 0o666) } })
    expect(restored).toContain(pack)
    expect(existsSync(target)).toBe(false)
    expect(readFileSync(join(other, 'keep.txt'), 'utf8')).toBe('keep')
  })
  test('DREM-02 EPERM 瞬时占用有限重试；非瞬时错误与预算耗尽立即上抛', () => {
    const calls = []
    removeOwnedRepository('/owned/repo', { once: (target, options) => { calls.push({ target, options }); if (calls.length < 3) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e } } })
    expect(calls).toHaveLength(3)
    expect(calls.every(x => x.target === '/owned/repo' && x.options.recursive === true && x.options.force === true)).toBe(true)
    const notTransient = []
    expect(() => removeOwnedRepository('/owned/repo', { once: () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e } })).toThrow('ENOENT')
    while (true) {
      try { removeOwnedRepository('/owned/repo', { once: () => { notTransient.push(1); const e = new Error('still busy'); e.code = 'EPERM'; throw e } }) } catch (e) { expect(e.message).toBe('still busy'); break }
    }
    expect(notTransient).toHaveLength(13)
  })
})

describe('Git HTTPS 作业驱动：真实归属/超时/回退/安全提升', () => {
  test('DTRAN-07 超时/网络失败经控制信号终止并收到 close 后才重试；不拿 timer 假称已回收', async () => {
    const { h, input, settled } = ambient()
    const seen = []; const active = []
    const fakeSpawn = (cmd, args) => {
      seen.push(args); const child = new FakeProc(); child.pid = 1000 + seen.length; active.push(child)
      if (seen.length === 1 && h.staging) { mkdirSync(h.staging, { recursive: true }); writeFileSync(join(h.staging, 'partial'), 'x') }
      setTimeout(() => { child.stderr.emit('data', 'fatal: unable to access ... Recv failure: Connection was reset'); child.emit('close', 128, null) }, 0); return child
    }
    const killTree = async (child) => { active.splice(active.indexOf(child), 1); child.emit('close', 128, null) }
    const handle = launchHttpsGitJob(input, { spawnGit: fakeSpawn, killTree, env: {}, policy, platform: process.platform })
    while (seen.length < 1) await pause(2)
    expect(h.state).toBe('running'); expect(h.url).toBe(repo); expect(seen[0]).toContain('https://github.com/vsakib/sakib.git')
    // 重试经 setImmediate 且前面有一次 staging 异步清理；固定 pause(10) 在负载高时是时序竞态。
    // 用有界轮询等待第二个进程真实启动，仍验证「首尝试 close 后才重试」与两条尝试记录。
    const retryDeadline = Date.now() + 2000
    while (seen.length < 2 && Date.now() < retryDeadline) await pause(2)
    expect(seen.length).toBe(2)
    expect(h.transportAttempts).toHaveLength(2)
    // fakeSpawn 对第二次尝试同样注入网络错误并在 close(128) 后结算；不抢在它之前人为 emit 成功码。
    await settled; expect(h.state).toBe('failed'); expect(h.transportAttempts).toHaveLength(2); expect(h.code).toBe('REPO_NETWORK_FAILED')
    expect(readdirSync(dirname(input.target)).filter(x => x.startsWith('.kg-clone-'))).toEqual([])
    expect(h.log.join('\n')).toMatch(/\[https\]/); expect(handle).toBeTruthy()
  })
  test('DTRAN-08 初始等待超过预算只发终止失败，迟到 close 不能变成功；clone 无真实仓库不提升', async () => {
    const dir = temp()
    const { h, input, settled } = ambient(); input.target = join(dir, 'sakib')
    let term = 0, child
    const fakeSpawn = () => { child = new FakeProc(); child.pid = 555; setTimeout(() => { child.emit('close', null, 'SIGTERM') }, 18); return child }
    const handle = launchHttpsGitJob(input, { spawnGit: fakeSpawn, killTree: async () => { term++ }, env: {}, policy: { ...policy, initialProgressTimeoutMs: 1, idleTimeoutMs: 2, attemptTimeoutMs: 10000 } })
    // 刻意设极小预算验证时钟；真实运行期 policy 会夹到安全下界。
    await handle.settled; expect(h.state).toBe('failed'); expect(h.code).toBe('REPO_TIMEOUT'); expect(term).toBe(2)
    expect(existsSync(input.target)).toBe(false); expect(readdirSync(dir)).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })
  test('DTRAN-09 取消后真实关闭才 settled；重复取消幂等、退出后不迟到启动重试；残留 staging 只清一代', async () => {
    const dir = temp(); const { h, input, settled } = ambient(); input.target = join(dir, 'sakib')
    let child; let kill = 0
    const handle = launchHttpsGitJob(input, { spawnGit: () => { child = new FakeProc(); child.pid = 888; mkdirSync(h.staging, { recursive: true }); writeFileSync(join(h.staging, 'partial'), 'x'); return child }, killTree: async () => { kill++; setTimeout(() => child.emit('close', null, 'SIGTERM'), 18) }, env: {}, policy })
    handle.cancel('用户取消'); handle.cancel('再来'); h.terminate()
    expect(h.state).toBe('running'); expect(h.cancelRequested).toBeTruthy(); expect(h.terminating).toBe(true)
    let done = false; void settled.then(() => { done = true }); await pause(10); expect(done).toBe(false)
    await settled; expect(kill).toBe(1); expect(h.state).toBe('canceled'); expect(h.code ?? null).toBeNull(); expect(h.error).toBe('用户取消'); expect(h.retryable).toBe(false); expect(existsSync(input.target)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
  test('DTRAN-10 成功克隆：临时目录中的真实 .git 原子提升；stdout 凭据不泄漏；同目标出现时不覆盖', async () => {
    const dir = temp(); const { h, input, settled } = ambient(); input.target = join(dir, 'sakib')
    let staging
    const spawnGit = (_cmd, _args) => {
      staging = h.staging; mkdirSync(join(staging, '.git'), { recursive: true })
      const child = new FakeProc(); child.pid = 777
      setTimeout(() => { child.stderr.emit('data', 'Cloning into sakib\nremote: Enumerating objects: 1\nhttps://alice:privatepassword@example.test/?token=secretvalue\r\n'); child.emit('close', 0, null) }, 2)
      return child
    }
    const handle = launchHttpsGitJob(input, { spawnGit, killTree: async () => {}, env: {}, policy })
    await settled
    expect(h.state).toBe('done'); expect(existsSync(join(input.target, '.git'))).toBe(true); expect(staging).toBeTruthy(); expect(existsSync(staging)).toBe(false)
    expect(h.log.join('\n')).not.toContain('privatepassword'); expect(h.log.join('\n')).not.toContain('secretvalue')
    await expect(handle.settled).resolves.toBeUndefined()
    const { h: h2, input: input2, settled: s2 } = ambient(); input2.target = input.target
    h2.state = 'running'
    let stage2
    const hh = launchHttpsGitJob(input2, { spawnGit: () => { stage2 = h2.staging; mkdirSync(join(stage2, '.git'), { recursive: true }); const c = new FakeProc(); c.pid = 14; setTimeout(() => { c.emit('close', 0, null) }, 1); return c }, killTree: async () => {}, env: {}, policy })
    await hh.settled; expect(h2.state).toBe('failed'); expect(h2.retryable).toBe(false); expect(existsSync(stage2)).toBe(false); expect(existsSync(join(input.target, '.git'))).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })
  test('DTRAN-11 TLS 错误不降级成关闭校验；镜像 TLS 仅换 HTTPS 直连；直连 TLS 错误不再重试', async () => {
    const seen = []
    const fakeSpawn = (_cmd, args) => { seen.push(args); const child = new FakeProc(); child.pid = 100 + seen.length; setTimeout(() => { child.stderr.emit('data', 'fatal: unable to access: SSL certificate problem: self-signed certificate'); child.emit('close', 128, null) }, 2); return child }
    const { h, input, settled } = ambient(); input.mirror = 'https://gh-proxy.com/'
    launchHttpsGitJob(input, { spawnGit: fakeSpawn, killTree: async () => {}, env: {}, policy }); await settled
    expect(h.state).toBe('failed'); expect(h.code).toBe('REPO_TLS_FAILED'); expect(h.retryable).toBe(false)
    expect(h.transportAttempts.map(x => [x.route, x.code])).toEqual([['mirror','REPO_TLS_FAILED'],['direct','REPO_TLS_FAILED']])
    expect(seen.every(a => a.includes('http.sslVerify=true'))).toBe(true)
    const { h: d, input: i2, settled: s2 } = ambient(); launchHttpsGitJob(i2, { spawnGit: fakeSpawn, killTree: async () => {}, env: {}, policy }); await s2
    expect(d.state).toBe('failed'); expect(d.transportAttempts.map(x => x.route)).toEqual(['direct'])
  })
  test('DTRAN-12 spawn 同步异常/异步无 pid error 均收敛；close 先于 error 的竞态不再双结算或瞎等', async () => {
    for (const mode of ['throw', 'async']) {
      const { h, input, settled } = ambient()
      const spawnGit = mode === 'throw' ? () => { throw new Error('ENOENT git') } : () => { const p = new FakeProc(); p.pid = undefined; setTimeout(() => p.emit('error', new Error('ENOENT')), 1); return p }
      await launchHttpsGitJob(input, { spawnGit, killTree: async () => {}, env: {}, policy }).settled
      expect(h.state).toBe('failed'); expect(h.retryable).toBe(false); expect(h.finishedAt).toBeGreaterThan(0)
    }
  })
  test('DTRAN-13 非法镜像/SSH 不启动 Git 进程，作业异步收敛便于调用方读 job；不回显凭据', async () => {
    for (const mirror of ['https://u:secret@mirror.net/', 'http://mirror.net/','https://example.invalid/']) {
      const { h, input, settled } = ambient(); input.mirror = mirror; let nun = 0
      launchHttpsGitJob(input, { spawnGit: () => { nun++; return new FakeProc() }, killTree: async () => {}, env: {}, policy }); await settled
      expect(nun).toBe(0); expect(h.state).toBe('failed'); expect(h.code).toBe('MIRROR_INVALID'); expect(JSON.stringify(h)).not.toContain('secret@')
    }
  })
  test('DTRAN-14 取消与异步 close 清理竞争：首个取消幂等且 settled 只在实际清理完成后兑现', async () => {
    const { h, input, settled } = ambient()
    let child, killed = 0
    const handle = launchHttpsGitJob(input, { spawnGit: () => { child = new FakeProc(); child.pid = 234; child.stdout = new EventEmitter(); setTimeout(() => child.emit('close', null, 'SIGTERM'), 2); return child }, killTree: async () => { killed++ }, env: {}, policy })
    handle.cancel('用户取消'); expect(h.state).toBe('running'); expect(h.cancelRequested).toBe('用户取消'); expect(killed).toBe(1)
    let notify = false; void settled.then(() => { notify = true })
    await settled; expect(notify).toBe(true); expect(h.state).toBe('canceled'); expect(h.terminating).toBe(false); expect(h.staging).toBeNull()
    await handle.settled; void input; void child
  })
  test('DTRAN-15 自有目录清理无法确认时：有界收敛、不重试覆盖、不假称清理成功（删除拒绝故障注入）', async () => {
    const dir = temp(); const target = join(dir, 'existing'); mkdirSync(target); writeFileSync(join(target, 'keep.txt'), 'user data')
    const { h, input } = ambient(); input.target = target
    let child; let locked = true
    const handle = launchHttpsGitJob(input, { spawnGit: (_cmd, args) => {
      child = new FakeProc(); child.pid = 300
      mkdirSync(join(args.at(-1), '.git'), { recursive: true })
      // 固定注入删除失败，模拟 Windows 杀软/remote helper 延后释放句柄；不以时间碰运气。
      writeFileSync(join(args.at(-1), '.git', 'index.lock'), 'held-by-test')
      child.stderr.emit('data', 'fatal: unable to access ... Recv failure: Connection was reset')
      setTimeout(() => child.emit('close', 128, null), 2); return child
    }, killTree: async () => {}, env: {}, policy, removeOwn: async (path) => { if (locked) { const e = new Error('simulated file lock'); e.code = 'EPERM'; throw e } rmSync(path, { recursive: true, force: true }) } })
    let done = false; void handle.settled.then(() => { done = true })
    try {
      await pause(240); expect(done).toBe(false); expect(h.state).toBe('running') // 未有界清理完/记账前既不改归档终态也不假称 settled。
      await handle.settled
      expect(h.state).toBe('failed'); expect(h.cleanupPending).toBe(true); expect(h.retryable).toBe(false); expect(h.stagingPending).toBeTruthy(); expect(h.stagingPending).toBe(h.staging); expect(h.hint).toContain('自有临时目录')
      expect(h.transportAttempts).toHaveLength(1); expect(h.error).toContain('暂未清理')
      expect(readFileSync(join(target, 'keep.txt'), 'utf8')).toBe('user data')
      expect(existsSync(h.stagingPending)).toBe(true) // 未确认删完只能诚实留诊断。
      expect(statSync(join(target, 'keep.txt')).isFile()).toBe(true)
      locked = false
      rmSync(dir, { recursive: true, force: true })
    } finally { locked = false; rmSync(dir, { recursive: true, force: true }) }
  })
})
