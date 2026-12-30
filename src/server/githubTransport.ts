/**
 * server/githubTransport.ts — 题库下载的 GitHub HTTPS/Git 传输策略。
 * 只生成参数/受控环境与诊断，不直接读写配置文件，也不发起网络请求。
 * 项目运行时只用 HTTPS Git：开发者推送 remote 的 SSH 443 配置不进入题库子进程。
 */

export type GitAction = 'clone' | 'pull'
export type GitRoute = 'direct' | 'mirror'
export interface GitHubNetworkPolicy {
  httpVersion: 'HTTP/1.1'
  initialProgressTimeoutMs: number
  idleTimeoutMs: number
  attemptTimeoutMs: number
  lowSpeedLimit: number
  lowSpeedTimeSec: number
}
export const DEFAULT_GITHUB_NETWORK: GitHubNetworkPolicy = Object.freeze({
  httpVersion: 'HTTP/1.1', initialProgressTimeoutMs: 15_000, idleTimeoutMs: 35_000, attemptTimeoutMs: 30 * 60_000,
  lowSpeedLimit: 1000, lowSpeedTimeSec: 20,
})

function bounded(value: any, fallback: number, lo: number, hi: number): number {
  if (value == null || String(value).trim() === '') return fallback
  const n = Number(value)
  return Number.isInteger(n) && n >= lo && n <= hi ? n : fallback
}
/** 运行期可覆盖单次连接/停滞预算；不把任意大值或负值当合法配置。 */
export function githubNetworkPolicy(env: Record<string, string | undefined> = process.env): GitHubNetworkPolicy {
  return {
    ...DEFAULT_GITHUB_NETWORK,
    initialProgressTimeoutMs: bounded(env.KG_GITHUB_INITIAL_TIMEOUT_MS, DEFAULT_GITHUB_NETWORK.initialProgressTimeoutMs, 1000, 120_000),
    idleTimeoutMs: bounded(env.KG_GITHUB_STALL_TIMEOUT_MS, DEFAULT_GITHUB_NETWORK.idleTimeoutMs, 5000, 180_000),
    attemptTimeoutMs: bounded(env.KG_GITHUB_ATTEMPT_TIMEOUT_MS, DEFAULT_GITHUB_NETWORK.attemptTimeoutMs, 10_000, 60 * 60_000),
  }
}

/**
 * 合法镜像前缀（仅配置值，不含仓库 URL）；只接受 HTTPS，包括回环地址也不降低传输要求。
 * 拒绝 URL 内嵌凭据/查询串/片段/控制字符、RFC2606 保留域及重复协议头。
 */
export function validateMirrorPrefix(input: any): { ok: true, value: string } | { ok: false, reason: string, error: string } {
  const fail = (reason: string, error: string) => ({ ok: false as const, reason, error })
  const raw = String(input ?? '')
  if (raw.length > 200) return fail('too-long', '镜像前缀过长（最多 200 字符）；只填代理基础地址')
  const m = raw.trim()
  if (!m) return { ok: true, value: '' }
  if (/[\s\u0000-\u001f\u007f]/.test(m)) return fail('whitespace', '镜像前缀不得含空白或控制字符')
  if (!/^https:\/\/[^\s]+$/i.test(m)) return fail('scheme', '镜像前缀须以 https:// 开头，留空=直连')
  if (/\/https?:\/\//i.test(m)) return fail('double-scheme', '镜像前缀含重复协议头，请只填前缀，不要带原始仓库 URL')
  let url: URL
  try { url = new URL(m) } catch { return fail('unparsable', '镜像前缀无法解析为有效 URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return fail('unsafe-url', '镜像前缀须为纯地址：不接受凭据、查询串或片段')
  }
  const host = url.hostname.toLowerCase()
  if (!host) return fail('unparsable', '镜像前缀无法解析为有效 URL')
  if (url.protocol !== 'https:') return fail('insecure-http', '镜像前缀须使用 HTTPS；不使用明文 HTTP')
  const reserved = ['.test', '.invalid', '.example', '.localhost', '.local']
  if (reserved.some(s => host === s.slice(1) || host.endsWith(s))) {
    return fail('reserved-domain', '镜像前缀指向保留域名（' + host + '），它永远不会解析；请填可用 HTTPS 镜像或留空直连')
  }
  return { ok: true, value: url.origin + url.pathname.replace(/\/+$/, '') + '/' }
}

/** 规范公开 GitHub 仓库 URL（HTTPS、无凭据/userinfo/自定义端口/非 canonical owner）。 */
export function canonicalGithubRepo(raw: any): string | null {
  let u: URL
  try { u = new URL(String(raw || '')) } catch { return null }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com' || (u.port && u.port !== '443') || u.username || u.password || u.search || u.hash) return null
  // URL 解析会把 a/b/../c 规范成 a/c；先对原文路径做遍历/转义拒绝，防重复包裹或路径语义偷换。
  const rawPath = String(raw).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i, '').split(/[?#]/, 1)[0]
  const rawParts = rawPath.split('/').filter(Boolean)
  if (rawParts.some(p => p === '.' || p === '..')) return null
  if (/%2e|%2f|%5c|\\/i.test(rawPath)) return null
  const parts = u.pathname.split('/').filter(Boolean)
  if (parts.length !== 2 || parts.some(p => p === '.' || p === '..' || !/^[A-Za-z0-9_.-]+$/.test(p))) return null
  const repo = parts[1].replace(/\.git$/i, '')
  if (!repo || repo === '.' || repo === '..') return null
  return `https://github.com/${parts[0]}/${repo}.git`
}

/** 本次作业的明确路由与重试队列；缓存/未配置代理不得被隐式当镜像。 */
export interface GitAttempt { route: GitRoute, url: string, canonical: string }
export function planHttpsAttempts(rawUrl: any, rawMirror: any = ''): { ok: true, canonical: string, mirror: string, attempts: GitAttempt[] } | { ok: false, code: string, error: string, hint: string } {
  const canonical = canonicalGithubRepo(rawUrl)
  if (!canonical) return { ok: false, code: 'REPO_JOB_FAILED', error: '不支持的上游 Git 地址：仅接受 https://github.com/<owner>/<repo>', hint: '检查题库注册信息；不会改用 SSH 或明文 HTTP' }
  const mv = validateMirrorPrefix(rawMirror)
  if (!mv.ok) return { ok: false, code: 'MIRROR_INVALID', error: mv.error, hint: '到「题库管理」修正或清空镜像前缀；不会把凭据或畸形 URL 交给 Git' }
  const mirror = mv.value
  const direct: GitAttempt = { route: 'direct', url: canonical, canonical }
  const attempts = mirror
    ? [{ route: 'mirror' as const, url: mirror + canonical, canonical }, direct]
    : [direct, { ...direct }] // 直连仅在可重试网络错误时再试一次；没有隐式第三方镜像
  return { ok: true, canonical, mirror, attempts }
}

const ENV_ALLOW = new Set([
  'systemroot', 'windir', 'comspec', 'pathext', 'path', 'temp', 'tmp', 'tmpdir', 'home', 'userprofile',
  'homedrive', 'homepath', 'localappdata', 'appdata', 'lang', 'lc_all', 'lc_ctype', 'term', 'no_color',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'git_ssl_cainfo', 'git_ssl_capath',
  'ssl_cert_file', 'ssl_cert_dir', 'curl_ca_bundle',
])
/** 干净子进程环境：继承时区/路径与已声明 HTTPS 代理、受信任 CA，不带 SSH/令牌/交互凭据助手。 */
export function buildGitEnvironment(base: Record<string, string | undefined> = process.env, platform = process.platform): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) if (ENV_ALLOW.has(k.toLowerCase()) && typeof v === 'string') env[k] = v
  env.GIT_TERMINAL_PROMPT = '0'
  env.GCM_INTERACTIVE = 'never'
  env.GIT_ALLOW_PROTOCOL = 'https'
  // 保留管理员/发行版提供的受信任 CA 与 TLS 后端；只屏蔽用户全局配置，避免 url.*/credential/sslverify 注入。
  env.GIT_CONFIG_GLOBAL = platform === 'win32' ? 'NUL' : '/dev/null'
  // curl 把“变量存在”当禁用证书，空字符串也危险，绝不能给 Git 传 GIT_SSL_NO_VERIFY。
  // 代理仅显式环境变量；不读取 Windows 注册表里的另一个死代理，不猜测本机端口。
  return env
}

const COMMON_CONFIG = (p: GitHubNetworkPolicy): string[] => [
  'http.version=' + p.httpVersion, 'http.sslVerify=true',
  'http.lowSpeedLimit=' + p.lowSpeedLimit, 'http.lowSpeedTime=' + p.lowSpeedTimeSec,
  'http.followRedirects=false', 'protocol.version=2', 'credential.helper=', 'core.askPass=', 'core.sshCommand=false',
  'protocol.allow=never', 'protocol.https.allow=always', 'protocol.http.allow=never',
  'transfer.fsckObjects=true', 'fetch.fsckObjects=true',
]
/** Git 的命令行参数（纯函数）。`--` 边界防目标/前缀被当作选项；pull 的远程地址随作业覆盖不落盘。 */
export function gitAttemptArgs(action: GitAction, attempt: GitAttempt, target: string, policy: GitHubNetworkPolicy): string[] {
  // 保留系统/发行版 CA（可用受信任的 GIT_SSL_CAINFO）；显式开启校验覆盖用户旧配置。
  const common = COMMON_CONFIG(policy)
  // 镜像只作为单次命令的 URL 重写；remote.origin.url 始终为规范 GitHub HTTPS，重试不依赖镜像字面量。
  // url.* 作为 -c 传入不落盘到仓库或用户配置，去掉它后 origin 仍是合法上游。
  const route = attempt.route === 'mirror' ? ['-c', `url.${attempt.url}.insteadOf=${attempt.canonical}`] : []
  const argv = [...common.map(x => ['-c', x]).flat(), ...route]
  if (action === 'clone') return [...argv, 'clone', '--depth', '1', '--single-branch', '--no-tags', '--progress', '--', attempt.canonical, target]
  return ['-C', target, ...argv, 'pull', '--ff-only', '--progress', 'origin']
}

/** 进度出现才算连网成功；`Cloning into`/`fatal` 不足以重置初始连接截止线。 */
export function sawGitTransferProgress(line: string): boolean {
  return /^(?:remote:\s+(?:Enumerating|Counting|Compressing|Total|Finding sources)|Receiving objects:|Resolving deltas:|Updating [a-f0-9]+\.\.|From https?:\/\/|Branch .+ set up to track|Already up to date\.|Fast-forward)/m.test(line)
}

export type GitFailureCode = 'REPO_TIMEOUT' | 'REPO_TLS_FAILED' | 'REPO_NETWORK_FAILED' | 'REPO_AUTH_FAILED' | 'REPO_JOB_FAILED'
export interface GitFailure { code: GitFailureCode, error: string, retryable: boolean, hint: string }
/** 只按固定的网络/证书/认证特征解释，永不通过关闭 TLS 校验“修复”错误。 */
export function classifyGitFailure(output: string, exitCode: number | null, timedOut: boolean, timeoutMs?: number): GitFailure {
  if (timedOut) return { code: 'REPO_TIMEOUT', retryable: true, error: `Git HTTPS 连接或传输超时${timeoutMs ? `（${timeoutMs}ms 预算内未完成）` : ''}`, hint: '确认连通 GitHub HTTPS；检查 HTTPS_PROXY/NO_PROXY，或在题库管理配置可达的 HTTPS 镜像' }
  if (/SSL certificate problem|certificate verify failed|unable to get local issuer certificate|schannel:|CERTIFICATE_VERIFY_FAILED/i.test(output)) {
    return { code: 'REPO_TLS_FAILED', retryable: false, error: 'Git HTTPS 证书校验失败', hint: '在操作系统或 Git 受信任 CA 配置证书；不会关闭 TLS 校验或不安全降级' }
  }
  if (/Authentication failed|terminal prompts disabled|Permission denied \(publickey\)|could not read Username|HTTP Basic: Access denied|Invalid username or token/i.test(output)) {
    return { code: 'REPO_AUTH_FAILED', retryable: false, error: 'Git HTTPS 认证失败或未配置可用的非交互凭据', hint: '题库下载仅用于公开仓库，不启用 SSH、GCM 或终端交互；公开仓库通常无需登录' }
  }
  if (/non-fast-forward|diverging branches|Not possible to fast-forward|would be overwritten by merge/i.test(output)) {
    return { code: 'REPO_JOB_FAILED', retryable: false, error: '更新被拒绝：本地仓库不能快进合并', hint: '保留本地资料；先备份并核对本地提交与上游后手动更新，应用不会强重置' }
  }
  if (/Failed to connect|Connection timed out|Operation too slow|Connection was reset|Recv failure|Could not resolve host|Failed to connect to|Early EOF|RPC failed|remote end hung up|Connection refused|HTTP\/2 stream|unexpected disconnect|Empty reply from server|GnuTLS recv error|SSL_read: Connection|Connection reset by peer|Could not read from remote repository|does not appear to be a git repository|requested URL returned error: (?:301|302|303|307|308|408|429|5\d\d)/i.test(output)) {
    return { code: 'REPO_NETWORK_FAILED', retryable: true, error: 'Git HTTPS 连接或传输失败', hint: '检查 HTTPS_PROXY/NO_PROXY 与网络后重试；有镜像时可切换已验证的 HTTPS 前缀，不会降级 SSH' }
  }
  return { code: 'REPO_JOB_FAILED', retryable: false, error: `git 退出码 ${String(exitCode)}`, hint: '查看已脱敏的作业日志定位原因；不自动改写仓库或忽略更新失败' }
}

/** 剥离 URL 凭据、常见令牌与签名查询串；用于所有作业日志/错误展示。 */
export function scrubGitText(value: any): string {
  return String(value ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]+)\b/g, '[redacted]')
    .replace(/([?&](?:token|access_token|auth|key|signature|sig|X-Amz-Signature)=)[^&\s"']+/gi, '$1[redacted]')
}

/** 匹配 Git 标准传输进度行，不把早期说明当作联网进展；忽略 ANSI 颜色与 CR。 */
export function gitProgressObserved(chunk: any): boolean {
  return sawGitTransferProgress(String(chunk).replace(/\r/g, '\n').split('\n').map(x => x.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()).join('\n'))
}

/** 供 status/UI 展示的连接策略事实；绝不返回代理环境变量值或任何凭据。 */
export function transportReport(policy: GitHubNetworkPolicy, rawMirror: any, env: Record<string, string | undefined> = process.env) {
  const mv = validateMirrorPrefix(rawMirror)
  return {
    protocol: 'https-git', httpVersion: policy.httpVersion, tlsVerify: true, userGitConfigDisabled: true, systemTrustRetained: true, redirects: false,
    initialProgressTimeoutMs: policy.initialProgressTimeoutMs, idleTimeoutMs: policy.idleTimeoutMs, attemptTimeoutMs: policy.attemptTimeoutMs,
    gitSpeedFloorBps: policy.lowSpeedLimit, gitSpeedWindowSec: policy.lowSpeedTimeSec,
    proxyMode: env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy ? 'environment' : 'none',
    mirrorConfigured: Boolean(String(rawMirror || '').trim()), mirrorValid: mv.ok, ...(mv.ok ? {} : { mirrorError: mv.error }),
  }
}
