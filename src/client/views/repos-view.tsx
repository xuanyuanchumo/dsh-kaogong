/**
 * repos-view.ts — NativeReposView 原始题库管理面板（cycle-16 一键式安装）
 *
 * 背景：npm/GitHub 单独发布时插件不含题库数据（15 仓库 GB 级）。本视图把
 * 「装数据」变成宿主内一键操作：必选/推荐/可选分级卡片 + 克隆/更新/删除 +
 * 实时作业日志 + 目录浏览 + 数据根与镜像代理自定义。
 * 设计纪律（继承 obs-view）：
 *  ① 所有接口字段视为可选，缺失即卡片级降级，绝不 role="alert"；
 *  ② hook 全部在组件顶部、数量恒定（R9）；事件一律 onClick 驼峰（R6）；
 *  ③ 顶层名全部 Rp* 前缀（combo 单作用域防重名，教训⑨）；
 *  ④ 作业轮询：有 running 作业时 2s 一次，无作业自动停表（省电停帧同构理念）。
 */
import { React, Stat, Card, KV_TAG, KV_BTN, KgLoad } from '../ui-kit.js'
import { useAutoRetry } from '../hooks/index.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
// 图标清理（研究28 P0-1）：统一 SVG 图标系统（no-emoji-icons）
import { KgIcon } from '../components/primitives/KgIcon.js'

/** tier 元数据（颜色/文案/排序；与 server REPOS_META.tier 词表同源） */
const RP_TIERS: any = {
    /**
     * BL-UI-21：tip **不写合计体积**。
     *
     * 收敛前 tip 写死「约 363MB」/「约 746MB」，而同一个文件的
     * `一键安装必选包` 卡片注释（见本文件下方「cycle-18：不再写死合计约 363MB」）
     * 早已按 R22 教训把体积改成**逐条渲染**——两处口径自相矛盾：
     * 列表卡说「体积见下方分级卡片」，分组标题却仍给死数字。
     *
     * 实测（2026-12-21 真机截图）：「必选 3 个（约 363MB）」而首条 huasheng13 只有 336KB，
     * 逐条相加与 363MB 也对不上——硬编码合计必然随版本漂移成谎报。
     * 正解与同文件既有纪律一致：tip 只描述**依赖关系**，体积交给逐条卡片。
     */
    required:    { label: '必选', color: C_DANGER, tip: '核心视图硬依赖：行测刷题 / 方法论 / 图形推理（体积见下方逐条）' },
    recommended: { label: '推荐', color: C_WARN, tip: '真题卷 / 整卷模考 / 申论评改 / 深度题库依赖（体积见下方逐条）' },
  optional:    { label: '可选', color: C_BRAND, tip: '增强素材，按需拉取避免一次下载过大' },
}
const RP_TIER_ORDER = ['required', 'recommended', 'optional']

/** cycle-20 G6：健康巡检徽章（与 server repoState.health 词表同源；字段缺失降级为「未知」） */
const RP2_HEALTH: any = {
  ok:         { text: '健康', color: '#059669', bg: 'rgba(16,185,129,.12)' },
  empty:      { text: '空仓库', color: C_AMBER, bg: 'rgba(245,158,11,.14)' },
  'half-clone': { text: '半成品', color: C_AMBER, bg: 'rgba(245,158,11,.14)' },
  'no-git':   { text: '缺 .git', color: '#dc2626', bg: 'rgba(239,68,68,.12)' },
  absent:     { text: '未安装', color: 'var(--text-muted)', bg: 'rgba(148,163,184,.12)' },
}
/** 最近更新时间人读化（lastCommitAt 毫秒；缺失/无效 → 空串由调用方降级） */
function rp2Ago(ms: any): string {
  const v = Number(ms)
  if (!isFinite(v) || v <= 0) return ''
  const d = Math.floor((Date.now() - v) / 86400000)
  if (d <= 0) return '今天更新'
  if (d === 1) return '昨天更新'
  if (d < 30) return d + ' 天前更新'
  if (d < 365) return Math.floor(d / 30) + ' 个月前更新'
  return Math.floor(d / 365) + ' 年前更新'
}
/** 字节数人读化（磁盘可用空间；null 降级） */
function rp2Size(mb: any): string {
  const v = Number(mb)
  if (!isFinite(v) || v < 0) return ''
  return v >= 1024 ? (v / 1024).toFixed(1) + ' GB' : Math.round(v) + ' MB'
}

/** 状态徽章（present/isGit/job 三源合成） */
function rpBadge(r: any) {
  if (r.job && r.job.state === 'running' && r.job.cancelRequested) return { text: '取消中…', bg: 'rgba(245,158,11,.14)', fg: C_AMBER }
  if (r.job && r.job.state === 'running') return { text: r.job.action === 'clone' ? '下载中…' : '更新中…', bg: 'rgba(99,102,241,.14)', fg: '#4f46e5' }
  if (r.job && r.job.state === 'failed') return { text: '失败', bg: 'rgba(239,68,68,.12)', fg: '#dc2626' }
  if (r.job && r.job.state === 'canceled') return { text: '⏹ 已取消', bg: 'rgba(148,163,184,.15)', fg: 'var(--text-muted)' }
  if (r.present && r.isGit) return { text: '已安装', bg: 'rgba(16,185,129,.12)', fg: '#059669' }
  if (r.present && !r.isGit) return { text: '非 git 目录', bg: 'rgba(245,158,11,.14)', fg: C_AMBER }
  return { text: '未安装', bg: 'rgba(148,163,184,.12)', fg: 'var(--text-muted)' }
}

/** 作业日志尾部折叠块 props */
interface RpJobLogProps { job: any }
/** 作业日志尾部折叠块 */
function RpJobLog({ job }: RpJobLogProps) {
  const [open, setOpen] = React.useState(false)
  if (!job || (!job.log || !job.log.length) && !job.error) return null
  const routeText = (job.attempts || []).map((a: any) => (a.route === 'mirror' ? 'HTTPS 镜像' : 'GitHub HTTPS') + (a.outcome ? '（' + a.outcome + (a.code ? ' / ' + a.code : '') + '）' : '')).join('；回落 ')
  return (
    <div data-kg-job-log="https" style={{ marginTop: 6, fontSize: 11, color: job.state === 'failed' ? C_DANGER : 'var(--text-muted)' }}>
      {job.error ? <div role={job.state === 'failed' ? 'alert' : undefined} style={{ marginBottom: 3, whiteSpace: 'pre-wrap' }}>{String(job.error)}{job.hint ? ' · ' + String(job.hint) : ''}{routeText ? ' · 路径: ' + routeText : ''}</div> : null}
      <button style={KV_BTN} onClick={() => setOpen((v: any) => !v)}>{open ? '收起日志' : '查看日志'}</button>
      {open ? <div style={{ marginTop: 4, maxHeight: 140, overflowY: 'auto', background: 'rgba(15,23,42,.05)', borderRadius: 8, padding: '6px 9px', fontFamily: 'monospace', fontSize: 10, lineHeight: 1.6, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>
        {routeText ? '传输路径: ' + routeText + '\n' : ''}{(job.log || []).join('\n')}</div> : null}
    </div>
  )
}

/** 外链小按钮（target=_blank + rel 安全；字段缺失即不渲染该项） */
function rpLinkBtn(url: any, label: any, title: any) {
  if (!url || typeof url !== 'string') return null
  return (
    <a
      href={url} target="_blank" rel="noreferrer noopener" title={title || url}
      style={{ ...KV_BTN, display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}>
      {label + ' '}</a>
  )
}

/** 「关于本项目」卡 props */
interface RpAboutProjectProps { self: any }
/** 「关于本项目」卡：本插件 GitHub 仓库/Release/Issue/npm 跳转 + 版本徽章（self 元数据缺失整卡隐藏） */
function RpAboutProject({ self }: RpAboutProjectProps) {
  if (!self || typeof self !== 'object' || !self.repo) return null
  return (
    <div
      style={{
        display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
        marginBottom: 14, padding: '10px 14px', borderRadius: 12,
        background: 'linear-gradient(135deg,rgba(99,102,241,.08),rgba(20,184,166,.06))',
        border: '1px solid rgba(99,102,241,.22)',
      }}>
      <span style={{ fontWeight: 800, fontSize: 12.5, color: 'var(--text-primary)' }}>{'关于本项目 · ' + (self.name || 'dsh-kaogong')}</span>
      {self.version ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{'v' + self.version}</span> : null}
      {self.desc ? <span style={{ fontSize: 11, color: 'var(--text-muted)', flex: '1 1 200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={self.desc}>{self.desc}</span> : null}
      <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {rpLinkBtn(self.repo, 'GitHub 仓库', '项目主页与源码')}
        {rpLinkBtn(self.releases, 'Release', '版本发布记录（含更新说明）')}
        {rpLinkBtn(self.issues, '反馈 Issue', '问题反馈与功能建议')}
        {rpLinkBtn(self.npm, 'npm', 'npm 包页面')}
        {rpLinkBtn(self.repo ? self.repo + '#-致敬上游全部数据与成果归原作者' : '', '上游致谢', '15 个数据仓库与原作者列表')}
      </span>
    </div>
  )
}

/**
 * NativeReposView props（api：学习服务通道注入函数）
 *
 * ── BL-BIZ-08：补 `onGo`（业务审计实测的死参数 + 阻断项）──
 *
 * 收敛前这里只有 `{ api }`，而父层 `client.tsx` **一直在注入 onGo**——
 * 注入方与被注入方的契约不对等（教训：死参数）。后果是两个真实断点：
 *   · 「一键安装必选」成功后**没有任何下一步**（只 await load()），
 *     而卡片文案却承诺「装完即可用刷题 / 方法论 / 图推」——承诺与实现的落差正是投诉源；
 *   · 删除仓库后也无法指回去重装。
 *
 * 补上 onGo 后，安装完成即给「重建统一题库」「去刷题」两个出口，
 * 把「装完 → 能用」这条链闭合。
 */
interface NativeReposViewProps { api: ViewApi; onGo?: (view: string, params?: any) => void }
export function NativeReposView({ api, onGo }: NativeReposViewProps) {
  /* ── hooks 顶部恒定：state×5 + effect×2 + callback×4 ── */
  const [dl, setDl] = React.useState(null)   // cycle-21 W1：数据位置白盒（/api/data-location）
  const [data, setData] = React.useState(null)
  const [err, setErr] = React.useState('')
  const [busyKey, setBusyKey] = React.useState('')
  const [browse, setBrowse] = React.useState(null)   // { key, sub, items, total, truncated, error? }
  const [cfgDraft, setCfgDraft] = React.useState({ root: '', mirror: '' })
  const cfgDirtyRef = React.useRef(false)
  const [batch, setBatch] = React.useState(null)     // cycle-20 G2：一键批量安装进度 { id,state,items,done,total }
  const [jobsOpen, setJobsOpen] = React.useState(false) // cycle-20 G3：最近作业折叠开关
  const aliveRef = React.useRef(true)
  const pollRef = React.useRef(null)
  const batchRef = React.useRef(null)
  // 目录浏览有独立的观察者代次：关闭、切仓、重入或卸载后，旧回包不得重建/覆盖抽屉。
  const browseRef = React.useRef({ active: false, generation: 0, abort: null })
  React.useEffect(() => {
    const state = browseRef.current
    state.active = true
    return () => {
      state.active = false
      state.generation++
      const ctl = state.abort
      state.abort = null
      try { if (ctl) ctl.abort() } catch { /* 即使未响应取消，后到的回包仍被代次拒绝 */ }
    }
  }, [])

  const load = React.useCallback(async () => {
    try {
      const d = await api('/repos')
      if (!aliveRef.current) return
      setData(d)
      setErr('')
      // 用户正在编辑草稿时，2 秒轮询/动作后 load() 只刷新仓库状态，不覆写未保存输入。
      if (!cfgDirtyRef.current) setCfgDraft({ root: (d && d.root) || '', mirror: (d && d.mirror) || '' })
    } catch (e: any) { if (aliveRef.current) setErr(String((e && e.message) || e)) }
  }, [api])

  /**
   * cycle-36（业务闭环修复）：错误态自动恢复——统一走 hooks/useAutoRetry。
   *
   * 原错误态文案写「服务可用时自动恢复」，但代码里**没有任何轮询或重试机制**，
   * 服务重启/端口切换后该页永远停在错误态（虚假承诺，与 BL-UI-06 同族）。
   * 现由 useAutoRetry 提供退避重试 + 可见计数 + 立即重试入口（三件套缺一不可）。
   */
  const auto = useAutoRetry(!!err, load)
  React.useEffect(() => {
    if (!err && data) auto.reset()
  }, [err, data, auto.reset])

  React.useEffect(() => {
    aliveRef.current = true
    load()
    // cycle-21 W1：数据位置白盒卡数据（一次性；迁移状态/包内残留透出）
    api('/data-location').then((d: any) => { if (aliveRef.current) setDl(d) }).catch(() => {})
    return () => { aliveRef.current = false; try { if (pollRef.current) clearInterval(pollRef.current) } catch {} }
  }, [load])

  /** cycle-20 G2：批次进度轮询（仅批次运行时；读到 done 即停） */
  const pollBatch = React.useCallback(async (id: string) => {
    try {
      const d = await api('/repos/batch?id=' + encodeURIComponent(id))
      if (!aliveRef.current || !d || !d.batch) return
      setBatch(d.batch)
      if (d.batch.state !== 'running') { batchRef.current = null; load() }
    } catch { /* 批次查询失败不打断主面板 */ }
  }, [api, load])

  // 轮询：存在 running 作业或未完成批次 → 2s 刷新一次；全部结束自动清表（省电）
  React.useEffect(() => {
    const running = (data && data.summary && data.summary.running > 0) || (batch && batch.state === 'running')
    if (!running) { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null } return }
    if (pollRef.current) return
    pollRef.current = setInterval(() => { load(); if (batchRef.current) pollBatch(batchRef.current) }, 2000)
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null } }
  }, [data, batch, load])

  const post = React.useCallback(async (path: string, body: any) => {
    try {
      const r = await api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (path === '/repos/config' && r && !r.error) cfgDirtyRef.current = false
      if (r && r.error) {
        setErr(String(r.error) + (r.hint ? ' · ' + String(r.hint) : ''))
        // 失败时保留草稿供修正（例如去掉 HTTPS 前缀中的凭据）；不先 load 把它覆回旧配置。
        if (path === '/repos/config') return r
      }
      await load()
      return r
    } catch (e: any) { setErr(String((e && e.message) || e)); return null }
    finally { setBusyKey('') }
  }, [api, load])

  const doInstall = (key: string) => { if (busyKey) return; setBusyKey(key); return post('/repos/install', { key }) }
  /** cycle-20 G2：一键批量安装必选——单次请求交给服务端队列，UI 只跟踪 batchId 进度 */
  const doInstallBatch = async () => {
    if (busyKey) return
    setBusyKey('__batch__')
    setErr('')
    try {
      const r = await api('/repos/install-batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
      if (r && r.error) { setErr(r.error); return }
      if (r && r.batch) { setBatch(r.batch); batchRef.current = r.batchId }
      await load()
    } catch (e: any) { setErr(String((e && e.message) || e)) }
    finally { setBusyKey('') }
  }
  const doCancel = (key: string) => post('/repos/cancel', { key })
  /** cycle-20 G4：一键切回旧数据根（消解「换根后数据消失」恐慌） */
  const doSwitchBack = (root: string) => post('/repos/config', { root })
  const doRemove = (key: string) => {
    if (busyKey) return
    if (!window.confirm('确定删除本地目录 ' + key + '？（仅删除已下载数据，不影响学习进度）')) return
    post('/repos/remove', { key })
  }
  const doBrowse = async (key: string, sub: string) => {
    const state = browseRef.current
    if (!state.active) return
    const generation = ++state.generation
    const previous = state.abort
    state.abort = null
    try { if (previous) previous.abort() } catch { /* 新浏览请求替换旧请求 */ }
    const live = () => state.active && state.generation === generation
    const own = typeof AbortController !== 'undefined' ? new AbortController() : null
    state.abort = own
    try {
      const d = own
        ? await api('/repos/browse?key=' + encodeURIComponent(key) + (sub ? '&sub=' + encodeURIComponent(sub) : ''), { signal: own.signal })
        : await api('/repos/browse?key=' + encodeURIComponent(key) + (sub ? '&sub=' + encodeURIComponent(sub) : ''))
      if (!live()) return
      setBrowse(Object.assign({ key, sub }, d))
    } catch (e: any) { if (live()) setBrowse({ key, sub, error: String((e && e.message) || e), items: [] }) }
    finally { if (state.abort === own) state.abort = null }
  }
  const closeBrowse = () => {
    const state = browseRef.current
    state.generation++   // 留出闭合代次：即使已关闭，迟到成功/失败也永远不能重新打开
    const ctl = state.abort
    state.abort = null
    try { if (ctl) ctl.abort() } catch { /* 同一组件仍可再次打开，只撤当前请求 */ }
    setBrowse(null)
  }

  /* ── 数据未达/空态骨架（先过完全部 hooks 再降级返回） ── */
  if (!data) {
    return (
      <div>
        {err
          ? <Card title="原始题库管理">
            <div style={{ fontSize: 12, color: C_AMBER }}>{'状态端点未就绪：' + err}</div>
            {/* cycle-36：让「自动恢复」可见（重试次数 + 倒计时 + 立即重试），不做无法验证的承诺 */}
            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 6 }} data-kg-retry-state="1">
              {'已自动重试 ' + auto.retries + ' 次' + (auto.nextInSec > 0 ? '，约 ' + auto.nextInSec + ' 秒后再试' : '')}
            </div>
            <button style={Object.assign({}, KV_BTN, { marginTop: 8 })} onClick={auto.retryNow}>立即重试</button>
          </Card>
          : <KgLoad label="读取题库状态…" pad={40} />}
      </div>
    )
  }

  const repos: any[] = Array.isArray(data.repos) ? data.repos : []
  const sum: any = data.summary || {}
  const grouped: any = {}
  for (const t of RP_TIER_ORDER) grouped[t] = repos.filter(r => r.tier === t)
  const requiredReady = (sum.requiredMissing || []).length === 0
  /**
   * BL-BIZ-08：必选包就绪且有仓库 → 给正反馈 + 下一步出口。
   *
   * 收敛前：`!requiredReady` 时显示安装卡，**就绪后整卡消失**——
   * 用户装完看不到「装好了」的确认（进度条随卡一起没了），
   * 也没有任何「接下来干什么」的指引。首次使用最高频的断点就在这里：
   * 进度条走完，然后……没有然后了。而卡片文案明明承诺「装完即可用刷题」。
   *
   * 不给「去重建统一题库」按钮：`/api/repos.summary` 没有重建状态字段，
   * 猜一个「未重建」提示会变成假判断（宁可少说，不可说错）。
   * 重建入口在「统一题库」视图内，用户在刷题页遇到跨源检索需求时会被指路。
   */
  const showReady = requiredReady && Number(sum.total || 0) > 0

  const btn = (label: any, on: any, fn: any, style?: any) => (
    <button key={String(label)} onClick={fn} disabled={!!on} style={Object.assign({}, KV_BTN, style || {}, on ? { opacity: .45, cursor: 'default' } : {})}>{label}</button>
  )

  return (
    <div>
      {err ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 8 }}>{'' + err}</div> : null}

      {/* ⓪ 关于本项目（GitHub/Release/Issue/npm 跳转 + 版本徽章） */}
      <RpAboutProject self={data.self} />

      {/* ⓪b cycle-21 W1：数据位置白盒卡（issue #2 可观测闭环：位置/来源/迁移/残留一行透视） */}
      {dl ? <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12, padding: '8px 12px', borderRadius: 10, background: 'rgba(16,185,129,.06)', border: '1px solid rgba(16,185,129,.2)' }}>
        <span style={{ fontWeight: 700, fontSize: 11.5, color: '#065f46' }}>数据安全</span>
        <span style={{ ...KV_TAG, fontSize: 10 }}>{'用户数据根: ' + String(dl.userDataRoot || '—')}</span>
        <span style={{ ...KV_TAG, fontSize: 10 }}>{'来源: ' + String(dl.source || '—')}</span>
        {dl.migration && dl.migration.status
          ? <span style={{ ...KV_TAG, fontSize: 10, background: dl.migration.status === 'failed' ? 'rgba(239,68,68,.12)' : 'rgba(16,185,129,.12)', color: dl.migration.status === 'failed' ? '#dc2626' : '#059669' }}>
              {'迁移: ' + dl.migration.status + (dl.migration.movedCount ? '（' + dl.migration.movedCount + ' 项）' : '')}
            </span>
          : null}
        {dl.migration && dl.migration.status === 'failed' && dl.migration.failedItem
          ? <span style={{ fontSize: 10.5, color: C_AMBER }} title={dl.migration.failedItem}>{'' + String(dl.migration.failedItem).slice(0, 50)}</span>
          : null}
        {Array.isArray(dl.pkgResidual) && dl.pkgResidual.length
          ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(245,158,11,.12)', color: C_AMBER }} title="包内仍存有旧数据（迁移失败降级，源数据已保留）">{'包内残留: ' + dl.pkgResidual.join('、')}</span>
          : <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(16,185,129,.12)', color: '#059669' }}>包内无用户数据 </span>}
        {/* issue #2 补漏 / 研究 R-A：旧版包内题库本体探测——升级会静默丢失，明示去路（只提示不迁移） */}
        {dl.legacyPkgRepos && dl.legacyPkgRepos.exists
          ? <span
              style={{ ...KV_TAG, fontSize: 10, background: 'rgba(239,68,68,.12)', color: '#dc2626' }}
              title={String(dl.legacyPkgRepos.hint || '')}
              data-kg-legacy-repos="1"
            >
              {'旧版包内题库 ' + (dl.legacyPkgRepos.count || 0) + ' 个' + (dl.legacyPkgRepos.sizeHint ? '（' + dl.legacyPkgRepos.sizeHint + '）' : '') + ' · 升级会丢失，请到「题库管理」重新克隆'}
            </span>
          : null}
      </div> : null}

      {/* ① 总览（cycle-20：健康汇总 + 可用空间如实呈现，null 即降级不臆造） */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 10, marginBottom: 14 }}>
        <Stat v={(sum.present || 0) + '/' + (sum.total || 0)} l="仓库就绪" color={requiredReady ? C_SUCCESS : C_DANGER} />
        <Stat v={sum.requiredMissing && sum.requiredMissing.length ? sum.requiredMissing.length : 0} l="必选缺失" color={sum.requiredMissing && sum.requiredMissing.length ? C_DANGER : C_SUCCESS} />
        <Stat v={sum.running || 0} l="进行中作业" color={(sum.running || 0) ? C_BRAND : undefined} />
        {sum.health ? <Stat v={(sum.health.ok || 0) + '/' + (sum.present || 0)} l="健康仓库" color={(sum.health['no-git'] || sum.health['half-clone'] || sum.health.empty) ? C_WARN : C_SUCCESS} /> : null}
        {data.diskFreeMB != null ? <Stat v={rp2Size(data.diskFreeMB)} l="可用空间" color={data.diskFreeMB < 1024 ? C_WARN : undefined} /> : null}
        {data.git === false ? <Stat v="" l="git 不可用" color={C_DANGER} /> : <Stat v="" l="git 可用" color={C_SUCCESS} />}
      </div>

      {/* ①b cycle-20 G4：旧根提示——换根后旧数据仍在原处，一键切回 */}
      {data.previousRoot && data.previousRootRepos > 0
        ? <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12, padding: '8px 12px', borderRadius: 10, background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.25)' }}>
            <span style={{ fontSize: 11.5, color: '#92400e' }}>
              {'ℹ 上一个数据根 ' + String(data.previousRoot) + ' 仍有 ' + data.previousRootRepos + ' 个仓库（数据未删除，只是当前根不指向它）'}
            </span>
            {btn('切回旧根', false, () => doSwitchBack(String(data.previousRoot)))}
          </div>
        : null}

      {/* ② 数据根与镜像配置 */}
      <Card title="数据根与镜像代理">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
          <span style={KV_TAG}>{'生效根: ' + String(data.root || '—')}</span>
          {data.rootSource ? <span style={KV_TAG}>{'来源: ' + data.rootSource}</span> : null}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
          <input value={cfgDraft.root} placeholder="自定义数据根目录（绝对路径，留空=自动）" onChange={(e: any) => { cfgDirtyRef.current = true; setCfgDraft((c: any) => Object.assign({}, c, { root: e.target.value })) }} style={{ flex: '1 1 240px', padding: '6px 10px', borderRadius: 8, border: '1.5px solid rgba(148,163,184,.35)', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
          {btn('保存根目录', false, () => post('/repos/config', { root: cfgDraft.root }))}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input aria-label="HTTPS 镜像前缀" value={cfgDraft.mirror} placeholder="可选：自备 HTTPS 镜像前缀；留空=GitHub HTTPS 直连" onChange={(e: any) => { cfgDirtyRef.current = true; setCfgDraft((c: any) => Object.assign({}, c, { mirror: e.target.value })) }} style={{ flex: '1 1 240px', padding: '6px 10px', borderRadius: 8, border: '1.5px solid rgba(148,163,184,.35)', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
          {btn('保存镜像', false, () => post('/repos/config', { mirror: cfgDraft.mirror }))}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 6 }}>Git 下载仅走 HTTPS，保留证书校验；用户 SSH 与证书覆写不传入。留空直连，有已验证可达的自备 HTTPS 镜像时再填写。</div>
        {data.transport ? <div data-kg-transport="repo-https" style={{ fontSize: 10.5, color: data.transport.mirrorValid === false ? C_AMBER : 'var(--text-muted)', marginTop: 4 }}>
          {'当前传输: HTTPS (HTTP/1.1) · 证书校验开启 · 显式代理/直连 · ' + (data.transport.mirrorConfigured ? (data.transport.mirrorValid ? '镜像失败可回落直连' : '镜像待修正，尚未用于下载') : '未配置镜像')}
        </div> : null}
      </Card>

      {/* ③ 一键必选（cycle-20 G2：真·一键——单次请求交给服务端队列，UI 显示批次进度） */}
      {showReady ? <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'circle-check', decorative: true }), ' 必选包已就绪']}>
        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 10 }}>
          {'行测刷题 / 方法论 / 图形推理三大核心视图的数据依赖已齐备，可以开始练习了。'}
        </div>
        {onGo ? <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button data-kg-post-install="practice" onClick={() => onGo('practice')}
            style={{ border: 0, borderRadius: 8, padding: '7px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' }}>
            {'去刷题'}</button>
          <button data-kg-post-install="wrongbook" onClick={() => onGo('wrongbook')}
            style={{ ...KV_BTN }}>{'去错题本'}</button>
        </div> : null}
      </Card> : null}
      {!requiredReady
        ? <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'rocket', decorative: true }), ' 一键安装必选包']}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
              {'缺失必选：' + (sum.requiredMissing || []).join('、') + ' —— 装完即可用刷题 / 方法论 / 图推三大核心视图'}
            </div>
            {/* cycle-18：不再写死「合计约 363MB」——必选集随版本会变（本轮新增 huasheng13，
                且 kaogong-skill 已降为推荐），硬编码体积必然漂移成谎报（R22 陈旧文案教训）。
                各仓库体积已在下方分级卡片逐条显示，总览这里只给可执行指引。 */}
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 8 }}>
              GitHub HTTPS 实际不可达时，可在上方配置并验证可达的 HTTPS 镜像后重试；直连失败会给出原因与路径，不隐式切换 SSH。
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {btn('一键安装全部必选', false, doInstallBatch,
                { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '7px 16px', fontWeight: 700 })}
              <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>服务端队列化（并发 2），无需逐个点击</span>
            </div>
            {/* 批次进度条（仅批次存在时显示；字段缺失即降级） */}
            {batch ? <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 9, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11.5, fontWeight: 700, color: 'var(--text-brand,#4338ca)', marginBottom: 6 }}>
                {'批次 ' + String(batch.id || '').slice(0, 12) + ' · ' + (batch.state === 'running' ? '进行中' : '已结束') + ' · ' + (batch.done || 0) + '/' + (batch.total || 0)}
              </div>
              <div style={{ height: 6, borderRadius: 3, background: 'rgba(148,163,184,.25)', overflow: 'hidden' }}>
                <i style={{ display: 'block', height: '100%', width: (batch.total ? Math.round((batch.done || 0) / batch.total * 100) : 0) + '%', background: 'linear-gradient(90deg,#6366f1,#8b5cf6)', borderRadius: 3 }} />
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 }}>
                {(batch.items || []).map((it: any) => <span key={it.key} style={{ ...KV_TAG, fontSize: 9.5, background: it.state === 'done' ? 'rgba(16,185,129,.12)' : it.state === 'failed' || it.state === 'skipped' ? 'rgba(239,68,68,.12)' : 'rgba(148,163,184,.14)', color: it.state === 'done' ? '#059669' : it.state === 'failed' || it.state === 'skipped' ? '#dc2626' : 'var(--text-secondary)' }} title={it.error || ''}>{it.key + ' ' + it.state}</span>)}
              </div>
            </div> : null}
          </Card>
        : null}

      {/* ③b cycle-20 G3：最近作业归档（失败原因/耗时可追溯，折叠省空间） */}
      {Array.isArray(data.recentJobs) && data.recentJobs.length
        ? <Card title={'最近作业 · ' + data.recentJobs.length + ' 条'}>
            <button style={KV_BTN} onClick={() => setJobsOpen((v: any) => !v)}>{jobsOpen ? '收起' : '展开历史'}</button>
            {jobsOpen ? <div style={{ marginTop: 6 }}>
              {data.recentJobs.map((j: any, i: number) => <div key={'rj' + i} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: '4px 0', borderBottom: '1px dashed rgba(148,163,184,.15)', fontSize: 10.5, color: 'var(--text-muted)' }}>
                <span style={{ fontFamily: 'monospace', minWidth: 130 }}>{String(j.key || '?')}</span>
                <span style={{ color: j.state === 'done' ? '#059669' : j.state === 'failed' ? '#dc2626' : 'var(--text-secondary)', fontWeight: 700 }}>{j.state + ' · ' + String(j.action || '')}</span>
                <span>{(j.elapsedSec || 0) + 's'}</span>
                {j.error ? <span style={{ color: C_AMBER }} title={j.error}>{'' + String(j.error).slice(0, 60)}{j.code ? ' [' + j.code + ']' : ''}{j.hint ? ' · ' + String(j.hint) : ''}</span> : null}
              </div>)}
            </div> : null}
          </Card>
        : null}

      {/* ④ 分级仓库卡片 */}
      {RP_TIER_ORDER.map(tier => {
        const CardEl = Card
        return <CardEl {...{ key: 'tier-' + tier }} title={(RP_TIERS[tier].label) + ' · ' + grouped[tier].length + ' 个（' + tier + '）'}>
        <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 8 }}>{RP_TIERS[tier].tip}</div>
        {grouped[tier].map((r: any) => {
          const b = rpBadge(r)
          const running = r.job && r.job.state === 'running'
          return (
            <div key={r.key} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '7px 0', borderBottom: '1px dashed rgba(148,163,184,.18)' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: RP_TIERS[tier].color, flexShrink: 0 }} />
              <span title={r.desc} style={{ fontWeight: 700, fontSize: 12, minWidth: 150 }}>{r.key}</span>
              <span style={{ ...KV_TAG, background: b.bg, color: b.fg }}>{b.text}</span>
              {r.size ? <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{r.size}</span> : null}
              {r.present ? <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{r.files + ' 项'}</span> : null}
              {/* cycle-20 G6：健康徽章（非 ok 态才显示，避免视觉噪音）+ 最近更新时间 */}
              {r.health && r.health !== 'ok' && r.present
                ? <span style={{ ...KV_TAG, fontSize: 9.5, background: (RP2_HEALTH[r.health] || RP2_HEALTH.absent).bg, color: (RP2_HEALTH[r.health] || RP2_HEALTH.absent).color }}>{(RP2_HEALTH[r.health] || RP2_HEALTH.absent).text}</span>
                : null}
              {rp2Ago(r.lastCommitAt) ? <span style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>{rp2Ago(r.lastCommitAt)}</span> : null}
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {running ? btn(r.job.cancelRequested ? '取消中…' : '⏹ 取消', false, () => doCancel(r.key)) : null}
                {!running ? btn(busyKey === r.key ? '…' : (r.present && r.isGit ? '更新' : '安装'), !!busyKey, () => doInstall(r.key),
                  r.present && r.isGit ? {} : { background: 'rgba(99,102,241,.1)', color: '#4f46e5', borderColor: 'rgba(99,102,241,.4)', fontWeight: 700 }) : null}
                {r.present ? btn('浏览', false, () => doBrowse(r.key, '')) : null}
                {r.present ? btn('删除', !!busyKey, () => doRemove(r.key)) : null}
                {r.upstream ? <a href={r.upstream} target="_blank" rel="noreferrer" title="上游仓库（致敬原作者）" style={{ fontSize: 11, color: C_BRAND, textDecoration: 'none', alignSelf: 'center' }}></a> : null}
              </span>
              <RpJobLog job={r.job} />
            </div>
          )
        })}
        </CardEl>
      })}

      {/* ⑤ 浏览抽屉 */}
      {browse
        ? <Card title={'浏览 · ' + browse.key + (browse.sub ? ' / ' + browse.sub : '')}>
            {browse.error ? <div style={{ fontSize: 12, color: C_AMBER }}>{browse.error}</div> : null}
            {browse.sub ? <div style={{ marginBottom: 6 }}>{btn('上级', false, () => doBrowse(browse.key, browse.sub.split('/').slice(0, -1).join('/')))}</div> : null}
            {/* cycle-20 G7：渲染服务端返回的 items 全量（limit 由服务端控制），
                文案由 truncated + 真实 total/items.length 派生——杜绝「前 120 项（共 X）」口径矛盾。 */}
            {(browse.items || []).map((it: any) => <div
              key={it.name}
              style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '3px 2px', borderBottom: '1px solid rgba(148,163,184,.1)', fontSize: 11.5, cursor: it.dir ? 'pointer' : 'default' }}
              onClick={it.dir ? () => doBrowse(browse.key, (browse.sub ? browse.sub + '/' : '') + it.name) : undefined}
            >
              <span style={{ width: 18, textAlign: 'center' }}>{it.dir ? '' : '·'}</span>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
              {!it.dir && it.size != null ? <span style={{ color: 'var(--text-faint)', fontSize: 10 }}>{it.size > 1048576 ? (it.size / 1048576).toFixed(1) + 'MB' : it.size > 1024 ? (it.size / 1024).toFixed(1) + 'KB' : it.size + 'B'}</span> : null}
            </div>)}
            {browse.truncated ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 4 }}>{'仅显示 ' + (browse.items || []).length + ' / ' + (browse.total || 0) + ' 项（服务端上限 ' + (browse.limit || (browse.items || []).length) + '）'}</div> : null}
            <div style={{ marginTop: 6 }}>{btn('关闭', false, closeBrowse)}</div>
          </Card>
        : null}

      {/* ⑥ 口径说明 */}
      <div style={{ fontSize: 10.5, color: 'var(--text-faint)', lineHeight: 1.8 }}>
        {'口径：安装=git clone --depth 1（浅克隆省流量）· 已装仓库再点=git pull --ff-only 更新 · 一键必选走服务端队列（并发 2）· '}
        {'删除仅清本地数据目录（学习进度/错题本在用户数据根 progress/，升级卸载均不受影响）· clone 失败的半成品自动清理可重装 · '}
        {'健康巡检：空仓库/缺 .git/半成品显式标记 · 非 git 的用户数据目录受保护拒绝覆盖 · '}
        {'全部数据归上游仓库作者所有（点 致敬原作者）。'}
      </div>
    </div>
  )
}
