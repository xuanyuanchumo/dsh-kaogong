/**
 * tests/smoke/guards.test.mjs — 前端静态守卫域（cycle-47 阶段 2 迁移）
 *
 * 从 smoke.test.mjs 迁移的段：
 *   · v1.8.0 前端静态守卫（图谱 Canvas/FR 力模型/预收敛 + 可观测面板形态，L1083-1099）
 *   · cycle-13 省份维度与导航精简源码级守卫（SMOKE-P-01 / SMOKE-N-01/02 / N-46/46b，L1101-1148）
 *
 * 特征：零 server 依赖、纯源码/产物扫描——迁移耦合最低的面。
 * 断言判定逐字等价（readClientBundle 自愈语义保留）。
 *
 * 运行：npx vitest run tests/smoke/guards.test.mjs
 */
import { test, expect } from 'vitest'
import { readFamily, readViewFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
// cycle-61 v9：导航从视图注册表派生（断言改走注册表，不再正则抓源码数组）
import { buildNavGroups } from '../../dist/client/view-registry.js'

/** readClientBundle 自愈语义（继承 smoke：检出裸 ESM 产物 → 现场重跑 bundler → 重读） */
const CLIENT_BUNDLE = new URL('../../dist/client/client.js', import.meta.url)
function readClientBundle(reason) {
  let txt = fs.readFileSync(CLIENT_BUNDLE, 'utf-8')
  if (/^import[ \t]/m.test(txt)) {
    try {
      const r = spawnSync(process.execPath, ['scripts/bundle-client.mjs'], { cwd: REPO })
      console.log(`ℹcombo 完整性自愈(${reason}): 已重跑 bundler (exit=${r.status})`)
      txt = fs.readFileSync(CLIENT_BUNDLE, 'utf-8')
    } catch (e) { console.log(`ℹcombo 自愈跳过(${reason}): ` + ((e && e.message) || e)) }
  }
  return txt
}

const readSrc = (p) => fs.readFileSync(new URL('../../' + p.replace(/^\.\//, ''), import.meta.url), 'utf8')

test('v1.8 图谱客户端形态：Canvas 2D + ResizeObserver + DPR', () => {
  const client = readClientBundle('vitest-guards')
  expect(client.includes("getContext('2d')") || client.includes('getContext("2d")')).toBe(true)
  expect(client.includes('ResizeObserver')).toBe(true)
  expect(client.includes('devicePixelRatio')).toBe(true)
})

test('v1.8 图谱客户端形态：标签去重叠 + FR 力模型 + 预收敛布局', () => {
  const client = readClientBundle('vitest-guards')
  expect(/labelBoxes/.test(client) && /clash/.test(client)).toBe(true)
  expect(/K \* K/.test(client) && /kij/.test(client)).toBe(true)
  expect(/function relax/.test(client)).toBe(true)
})

test('v1.8 图谱/可观测端点消费：path 分析 + 搜索定位 + lifecycle/workspaces', () => {
  const client = readClientBundle('vitest-guards')
  expect(client.includes('/graph/path')).toBe(true)
  expect(/focusNode/.test(client)).toBe(true)
  expect(client.includes('/lifecycle')).toBe(true)
  expect(client.includes('/workspaces')).toBe(true)
})

test('v1.8 可观测面板形态：sparkline + 诊断导出 + 学习质量保留', () => {
  const client = readClientBundle('vitest-guards')
  expect(/Sparkline/.test(client) && /polyline/.test(client)).toBe(true)
  expect(/Blob/.test(client) && /diagnostics-/.test(client)).toBe(true)
  expect(client.includes('申论均分率')).toBe(true)
})

test('SMOKE-P-01 索引v2：快照版本门 + province 维度 + facet 码点排序', () => {
  const pd = readSrc('./src/adapters/paperData.ts')
  // 快照 v2 版本门（归属校验抽取到 isValidSnapshotFor 后仍必须校验 schemaVersion===2；
  // 行为由 tests/unit/paper-snapshot-root.test.mjs 守护）
  expect(pd.includes('schemaVersion: 2') && /snap\.schemaVersion\s*(?:===|!==)\s*2/.test(pd)).toBe(true)
  expect(/province[,:]/.test(pd) && pd.includes("'全国'") && pd.includes("parts[0] === '省考'")).toBe(true)
  expect(pd.includes('byProvince') && /const provinces = /.test(pd) && !pd.includes('localeCompare(')).toBe(true)
})

test('SMOKE-P-01 真题卷视图：省份 chips + 方法论分区（只消费既有端点）', () => {
  // 读**真题卷职责族**：方法论分区已按职责拆到 papers-topics.tsx，与主视图同族
  const pv = readViewFamily('papers')
  expect(pv.includes('省份') && pv.includes('list.provinces') && /filters\.province/.test(pv)).toBe(true)
  expect(pv.includes('方法论') && /TopicMethodView/.test(pv) && pv.includes('/api/methods') && pv.includes('/api/naoku/questions')).toBe(true)
})

test('SMOKE-N-01 导航精简：一级入口口径（v9 由 view-registry 派生）', () => {
  const cl = readSrc('./src/client/client.tsx')
  // v9：导航项不再手写在 client.tsx，而是 buildNavGroups() 从 VIEW_META 派生
  expect(cl.includes('const NAV_GROUPS = buildNavGroups()'), '导航未从注册表派生').toBe(true)
  const navIds = buildNavGroups().flatMap(g => g.items.map(i => i[0]))
  // 一级导航必须覆盖六个核心视图
  for (const id of ['dashboard', 'exam', 'papers', 'topics', 'wrongbook', 'graph', 'observability']) {
    expect(navIds, '一级导航缺 ' + id).toContain(id)
  }
})

test('SMOKE-N-01b exam 别名路由：exam 键保留 + papers 深链 answer（行为等价）', () => {
  const cl = readSrc('./src/client/client.tsx')
  const pv = readViewFamily('papers')
  // 别名路由形态：exam 键仍登记（localStorage 旧键/导航入口兼容），但 comp 指向 papers 并传 initialMode:'answer'
  const examLine = cl.split('\n').find(l => l.trim().startsWith('exam:') && l.includes('comp:'))
  expect(!!examLine, 'exam 别名路由键缺失').toBe(true)
  expect(/comp: NativePapersView/.test(examLine), 'exam 未映射到 papers 组件').toBe(true)
  expect(examLine.includes("initialMode: 'answer'"), 'exam 未传 initialMode:answer 深链').toBe(true)
  expect(examLine.includes('initialPaperId: viewParams.paperId'), 'exam 未透传 paperId 深链').toBe(true)
  // papers 组件消费深链：props 形状 + 命中即开考 + 换卷重置保留
  expect(/initialMode\?: 'answer'/.test(pv) && /initialPaperId\?: string/.test(pv), '深链 props 形状缺失').toBe(true)
  expect(pv.includes("initialMode !== 'answer' || !initialPaperId || !list"), '深链未等 list 就绪/未做守门').toBe(true)
  expect(pv.includes('list.papers.some') && pv.includes('p.id === initialPaperId'), '深链未命中卷列表校验').toBe(true)
  // 拆分后 paperMode 受控上提，换卷重置改由父层「换卷 → 重置 mode」承担`n  expect(pv.includes('ppDeepLinkArmed') && /setPaperMode\(/.test(pv), '换卷重置语义未与深链协同').toBe(true)
  /**
   * 组件本体保留在**真题卷族**（别名兼容导出）——exam 路由已收敛为 papers 深链。
   *
   * ── 为什么不再要求 `export function NativeExamView(` 出现在主视图 ──
   *   该形态断言把「本体留在主视图」写死了。按职责拆分后，NativeExamView 的实现落在
   *   `papers-exam.tsx`，主视图 `import` 后 `export` 转出 —— **导出面完全不变**
   *   （消费方零改动，combo 里也真有绑定，已实证）。
   *   守卫的意图是「这个组件还在、且仍被导出」，不是「它必须内联在主文件里」。
   *   保留反向约束（不得用模块级 void 引用破坏 combo 桥接），那条才是历史事故的真靶子。
   */
  expect(/export function NativeExamView\(/.test(readViewFamily('papers')), 'NativeExamView 本体被删').toBe(true)
  expect(!cl.includes('void NativeExamView'), '模块级 void 引用回潮（会破坏 combo 桥接，render 全崩）').toBe(true)
  // 陈旧文案不写死数字（R25/㉘）
  expect(/guideDesc: '[^']*（多源离线题库）'/.test(cl) && !/15个开源仓库/.test(cl), 'guideDesc 陈旧数字残留').toBe(true)
})

test('SMOKE-N-01 导航精简：三练习视图退出一级导航（文案级防回归）', () => {
  // v9：改由注册表断言（导航从 VIEW_META 派生，源码里已无手写数组）
  // cycle-63：deepbank 已删除（数据层与语义并入统一池），剩三视图仍不得进一级导航
  const navIds = buildNavGroups().flatMap(g => g.items.map(i => i[0]))
  for (const id of ['practice', 'tuxing', 'essay']) {
    expect(navIds, id + ' 不应在一级导航（应经专题枢纽进入）').not.toContain(id)
  }
  const labels = buildNavGroups().flatMap(g => g.items.map(i => i[1])).join(' ')
  expect(/刷题|图形推理|申论/.test(labels)).toBe(false)
  // cycle-63 反向断言：deepbank 既不在导航、也不在路由登记（彻底退役）
  expect(navIds, 'deepbank 应已彻底退役').not.toContain('deepbank')
})

test('SMOKE-N-01 三视图路由仍可达（VIEW_ROUTES 键位登记）+ deepbank 已退役', () => {
  const cl = readSrc('./src/client/client.tsx')
  expect(/practice: \{ comp: NativePracticeView/.test(cl)).toBe(true)
  expect(/tuxing: \{ comp: NativeTuxingView/.test(cl)).toBe(true)
  expect(/essay: \{ comp: NativeEssayView/.test(cl)).toBe(true)
  // cycle-63（用户要求）：深度题库分区与视图已删除——路由表不得再有登记
  expect(/deepbank: \{ comp: NativeDeepBankView/.test(cl), 'deepbank 路由应已移除').toBe(false)
  expect(/NativeDeepBankView/.test(cl), 'client.tsx 不应再引用 NativeDeepBankView').toBe(false)
})

test('SMOKE-N-46 幽灵视图补齐：plan/search/method 路由 + 导航可达', () => {
  const cl = readSrc('./src/client/client.tsx')
  expect(/plan: \{ comp: NativePlanView/.test(cl)).toBe(true)
  expect(/search: \{ comp: NativeSearchView/.test(cl)).toBe(true)
  expect(/method: \{ comp: NativeMethodView/.test(cl)).toBe(true)
  const navIds = buildNavGroups().flatMap(g => g.items.map(i => i[0]))
  for (const id of ['plan', 'search', 'method']) expect(navIds, '导航缺 ' + id).toContain(id)
})

test('SMOKE-N-46b obs→observability 统一：路由键为 manifest 口径 + 旧键别名兜底', () => {
  const cl = readSrc('./src/client/client.tsx')
  expect(/observability: \{ comp: NativeObsView/.test(cl)).toBe(true)
  expect(/  obs: \{ comp:/.test(cl)).toBe(false)
  expect(/view === 'obs' \? 'observability'/.test(cl)).toBe(true)
})

test('SMOKE-N-02 对话窗口瘦身：QuickPractice 移除 + TabHome 精简体', () => {
  const cl = readSrc('./src/client/client.tsx')
  const sv = readViewFamily('study')
  expect(sv.includes('KaogongQuickPractice')).toBe(false)
  expect(cl.includes('KaogongQuickPractice')).toBe(false)
  expect(cl.includes('KaogongTabHome')).toBe(true)
  expect(/h\(KaogongTabHome,/.test(cl)).toBe(true)
  expect(/h\(KaogongMainPanel, \{ wsKey, t, key: reloadKey/.test(cl)).toBe(false)
})

test('SEC-CORS-01 独立端口不得用通配 CORS（市场评审指出的真实缺陷）', () => {
  /**
   * 上游 awesome-dsh-plugin 条目曾被维护者追加一句：
   * "Its HTTP routes have no DSH access check, so a web page open in your browser could call them."
   * 根因 = 独立端口无条件 `Access-Control-Allow-Origin: *` →
   * 用户浏览的**任意网页**都能 fetch 本机 8400 端口读库数据 / 写进度。
   * 本守卫锁死：① 禁通配 ACAO；② 必须有 Origin 白名单（回环）；③ 变更类请求必须校验来源。
   */
  const http = readFamily('http')
  expect(/Access-Control-Allow-Origin',\s*'\*'/.test(http), '独立端口仍在用通配 CORS（任何网页都能读本地 API）').toBe(false)
  expect(http.includes('originOk'), '缺 Origin 白名单判定').toBe(true)
  /**
   * BL-SEC-04 形态更新：回环白名单已从**内联正则字面量**改为**用 selfPort 动态构造**
   * （原 `(:\d+)?` 允许任意 localhost 端口 → 本机任何 web 服务都能读写）。
   * 判据跟随新形态，但意图不变：必须覆盖回环三态，且必须绑定自身端口——
   * 后者比原来更严（这正是本次安全修复的内容），不能因为放宽而丢。
   */
  expect(/127/.test(http) && /localhost/.test(http) && /::1/.test(http), 'Origin 白名单未覆盖回环三态').toBe(true)
  expect(/const loopbackRe = new RegExp\(/.test(http) && /selfPort/.test(http),
    'Origin 白名单未绑定自身端口（任意 localhost 端口都会放行）').toBe(true)
  // 写请求必须被拦（CORS 管不住写副作用）
  expect(/拒绝跨站写请求|403/.test(http), '变更类请求缺跨站拦截').toBe(true)
})

test('SEC-BRANCH-01 钩子的分支正则必须覆盖 Git Flow 完整版（同源）', () => {
  /**
   * cycle-68 事故：CONTRIBUTING 写了 release/* / hotfix/* 但钩子漏认 → 按规范建的分支被拒。
   * 2026-12-04 修正：分支前缀由 `<type>/` 改为 Git Flow 完整版 feature/release/hotfix，
   * 正则实现从单条字面量改为 new RegExp 组合三个子模式；守卫须同步适配。
   */
  const hook = readSrc('./scripts/git-hooks/pre-push.mjs')
  const reSrc = ['FEATURE_RE', 'RELEASE_RE', 'HOTFIX_RE'].map(n => {
    const m = hook.match(new RegExp('const ' + n + ' = /([^\n]+)/'))
    expect(!!m, n + ' 定义缺失').toBe(true)
    return '(?:' + m[1] + ')'
  }).join('|')
  const re = new RegExp(reSrc)
  // Git Flow 完整版三种形态 + 各一个真实分支
  for (const br of ['feature/UI-04-color-tokens', 'release/1.39.0', 'hotfix/UI-05-contrast']) {
    expect(re.test(br), '合法分支 ' + br + ' 被钩子拒（与 CONTRIBUTING 不同源）').toBe(true)
  }
  // 反向：旧 feat/* 与畸形名必须被拒（不能放成通天规则）
  for (const br of ['badname', 'release/', 'feat/pool-x', 'feature/bad']) {
    expect(re.test(br), '非法分支名 ' + br + ' 竟通过').toBe(false)
  }
  // 长驻分支走白名单
  expect(hook.includes("['main', 'develop', 'master', 'dev-history']"), '长驻分支白名单缺失').toBe(true)
})

test('SEC-DIST-01 发布前必须清空 dist（防止源已删的孤儿产物混入发布的包）', () => {
  /**
   * cycle-68 事故：删掉 src/server/topicTree.ts 后，tsc 只覆盖同名产物、不删旧文件，
   * 于是 dist/server/topicTree.js 作为**孤儿**留在 dist 里，并随 v1.34.4 的 npm 包发出
   * （实测 tarball 里有它）。包里带一个源码里已不存在的模块，属于长期潜伏的脏数据。
   * 守则：产出脚本的前置必须清空 dist。
   */
  const pkg = JSON.parse(readSrc('./package.json'))
  expect(!!pkg.scripts['clean:dist'], '缺 clean:dist 脚本').toBe(true)
  // 决定**包内容**的是 prepack（npm publish 前跑）——它必须清空；
  // prepare 也在 `npm install` 时跑，清空会拖慢安装，故不强制（包内容不由它决定）。
  expect(String(pkg.scripts.prepack || '').includes('clean-dist'), 'prepack 未清空 dist（孤儿产物会进包）').toBe(true)
  const clean = readSrc('./scripts/clean-dist.mjs')
  // 安全闸：只允许删 <仓库根>/dist
  expect(clean.includes("resolve(repoRoot, '..', 'dist')"), 'clean-dist 缺目标路径安全闸').toBe(true)
})

test('C70-CONS-01 能力对账 consumer 不得使用未注册的 ui:obs 词表（杜绝假漂移）', () => {
  /**
   * 架构漂移治理（v1.35）：manifest.ts 曾把 /api/repos/jobs 的 consumer 写成 'ui:obs'，
   * 而全仓视图 id 是 'observability'（view-registry.ts:66 / client.tsx VIEW_ROUTES）。
   * 该端点因此在能力对账里恒被判「消费方不存在」——与 v1.8 遥测口径、cycle-18
   * 影子端点同族的「声明 vs 运行态」假阳性。守卫锁定真实词表，防复辟。
   *
   * 注意：ui:header / client:discovery 是 shell 层合法 consumer（不在 VIEW_META），
   * 故不做「所有 ui:* 必在视图表」的一刀切断言——只针对已退役的 ui:obs。
   */
  const mf = readSrc('./src/shared/manifest.ts')
  expect(/['"]ui:obs['"]/.test(mf), "manifest 仍有退役词表 'ui:obs'（应为 ui:observability）").toBe(false)
  /**
   * ⚠️ BL-API-24 形态更新：原断言要求 `/api/repos/jobs` 的 consumers 里**必须**出现
   * `ui:observability`。而机械对账（tests/unit/consumer-mechanical.test.mjs）实测证明
   * 那是**假声明**——客户端从不直接调这个端点，作业历史是从 `/api/repos` 响应的
   * `r.job` 内嵌字段读的。它现在如实标为 `server:embedded`。
   *
   * 守卫的**意图不变**（禁止退役词表 `ui:obs` 复辟），但第二条不该绑定到具体端点：
   * 改为「凡出现 ui: 前缀，其 id 必须在已注册视图或 shell 清单内」——
   * 这比原来只盯一个端点更彻底，且不会随端点声明语义演进而假红。
   */
  const viewIds = new Set()
  const vr = readSrc('./src/client/view-registry.ts')
  for (const m of vr.matchAll(/id:\s*'([a-z0-9\-]+)'/g)) viewIds.add(m[1])
  const SHELL = new Set(['header'])   // manifest.ts SHELL_CONSUMERS 的 id 部分
  const offender = []
  for (const m of mf.matchAll(/consumers:\s*\[([^\]]*)\]/g)) {
    for (const u of m[1].matchAll(/['"]ui:([a-z0-9\-_*]+)['"]/g)) {
      const id = u[1]
      if (id.includes('*')) { offender.push('通配符 ui:' + id + '（无法对账）'); continue }
      if (!viewIds.has(id) && !SHELL.has(id)) offender.push('ui:' + id)
    }
  }
  expect([...new Set(offender)], 'manifest 出现未注册的 ui: consumer 词表:\n' + [...new Set(offender)].join('\n')).toEqual([])
})

test('C70-MIME-01 图片 MIME 白名单单一事实源（四端点不得各写一份）', () => {
  /**
   * 架构漂移治理（v1.35）：扩展名→MIME 映射曾在 http/paperApi/naokuApi/tuxing 四处
   * 逐字重复，新增类型只改一处会让同一张图在不同端点出现 200/415 分裂（假漂移）。
   * 守卫锁定：唯一映射在 shared/media.ts，四个端点一律 import imageMime。
   */
  const media = readSrc('./src/shared/media.ts')
  expect(media.includes('export const IMAGE_MIME') && media.includes('export function imageMime'), 'shared/media.ts 缺单一 MIME 事实源').toBe(true)
  /**
   * http 一侧的 MIME 消费点已按职责拆到 httpMedia.ts（图片出站统一入口）。
   * 守卫的意图是「这条出图链路用共享 imageMime」，与「它写在 http 族的哪个文件」无关
   * ——故 http 这一项按**职责族**读取，其余三项仍是单文件。
   */
  const consumers = [
    ['http', null],
    ['paperApi', './src/server/paperApi.ts'],
    ['naokuApi', './src/server/naokuApi.ts'],
    ['tuxing', './src/adapters/tuxing.ts'],
  ]
  for (const [name, p] of consumers) {
    const src = p ? readSrc(p) : readFamily('http')
    expect(src.includes('imageMime'), (p || name) + ' 未走 shared/media 的 imageMime').toBe(true)
    // 不得再留本地 MIME 字面量表（'.png': 'image/png' 形态）
    expect(/['"]\.png['"]\s*:\s*['"]image\/png['"]/.test(src), p + ' 仍有本地 MIME 字面量（漂移源）').toBe(false)
  }
})

// ── DOC-HYGIENE 守卫（流程/文档债清理，先红后绿）──
test('DOC-HYGIENE-01 lint 名不副实已消除（typecheck 是唯一类型检查入口）', () => {
  const pkg = JSON.parse(readSrc('package.json'))
  expect(pkg.scripts.lint, 'lint 脚本仍在（实为 tsc --noEmit，名不副实）').toBeUndefined()
  expect(pkg.scripts.typecheck, 'typecheck 缺失').toBe('tsc --noEmit')
})

test('DOC-HYGIENE-02 英文 README 存在且含核心事实', () => {
  const en = readSrc('README.en.md')
  expect(en.includes('dsh-kaogong')).toBe(true)
  expect(/offline|Offline/.test(en)).toBe(true)
  expect(/Quick Start|Installation/.test(en)).toBe(true)
})

test('DOC-HYGIENE-03 BACKLOG 已完成项状态列同步为 ✅（文档表格符号，非 UI emoji）', () => {
  const bl = readSrc('docs/agents/BACKLOG.md')
  for (const id of ['BL-UI-03', 'BL-UI-05', 'BL-PROC-07', 'BL-PROC-08', 'BL-DOC-04']) {
    const row = bl.split(/\r?\n/).find(l => l.includes('**' + id + '**'))
    expect(!!row, id + ' 行缺失').toBe(true)
    expect(row.trim().endsWith('| ✅ |'), id + ' 状态列应为 ✅').toBe(true)
  }
})
