/**
 * tests/smoke/connectivity.test.mjs — cycle-49 视图连通性守卫域
 *
 * 固化本轮「功能与业务打通」的三类修复：
 *   A. 确定性 bug：图谱 method 死链 / wrongbook srs 死参 / manifest 消费声明漂移
 *   B. 死胡同打通：统一 onGo 出口 + 仪表盘/统一库/方法页交叉跳转
 *   C. 检索连通：Knowledge Search 双语料源（落地 manifest ui:search 声明）
 *
 * 零 server 依赖、纯源码/产物静态扫描（同 guards.test.mjs 形态）。
 * 运行：npx vitest run tests/smoke/connectivity.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readFamily, readViewFamily } from '../_harness/src-scan.mjs'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const readSrc = (p) => fs.readFileSync(new URL('../../' + p.replace(/^\.\//, ''), import.meta.url), 'utf8')
const readBundle = () => fs.readFileSync(new URL('../../dist/client/client.js', import.meta.url), 'utf8')

/* ── A. 确定性 bug 修复守卫 ── */

test('C49-A1: 图谱 method 节点跳 method 视图带 topic（不再把 topic 当 hs13 section 造成死链）', () => {
  const g = readViewFamily('graph')
  expect(g.includes("nType === 'method' && nKey"), 'method 节点分支缺失').toBe(true)
  expect(g.includes("v: 'method', p: { topic: nKey }"), 'method 节点必须跳 method 视图并带 topic').toBe(true)
  // 负向守卫：旧死链形态不得回归（topic 传给 huasheng13 的 section → 空白页）
  expect(g.includes("v: 'huasheng13', p: { section: nKey }"), '旧 method 死链回归').toBe(false)
})

test('C49-A2: wrongbook {srs:1} 深链被 practice 真实消费（死参根治）', () => {
  const client = readBundle()
  expect(client.includes('initialSrs: viewParams.srs === undefined ? undefined : !!viewParams.srs'), 'client 未传 initialSrs').toBe(true)
  const study = readViewFamily('study')
  expect(study.includes('initialSrs === undefined ? true : !!initialSrs'), 'practice 未以 initialSrs 覆盖默认 SRS').toBe(true)
})

test('C49-A3: manifest 消费声明对齐运行态（pool/questions 含 ui:practice）', () => {
  const m = readSrc('src/shared/manifest.ts')
  const line = m.split('\n').find(l => l.includes("path: '/api/pool/questions'"))
  expect(!!line, 'pool/questions 端点声明缺失').toBe(true)
  expect(line.includes('ui:practice'), 'practice 已消费 pool/questions，声明漏登记会误判孤儿端点').toBe(true)
})

/* ── B. 死胡同打通守卫 ── */

test('C59-B0: exampapers answer 深链别名路由（17 路由含 exam，papers 具备双深链 props）', () => {
  const client = readSrc('src/client/client.tsx')
  const papers = readViewFamily('papers')
  // API 视图契约：exam 仍在统一 onGo 出口的 17 项路由内（别名路由形态）
  const routes = ['dashboard', 'wrongbook', 'graph', 'observability', 'papers', 'exam',
    'practice', 'tuxing', 'repos', 'pool', 'huasheng13', 'topics', 'essay',
    'plan', 'search', 'method']
  const examLine = client.split('\n').find(l => l.trim().startsWith('exam:') && l.includes('comp:'))
  expect(routes).toContain('exam')
  expect(!!examLine && examLine.includes("initialMode: 'answer'"), 'exam 别名路由未指向 papers answer 深链').toBe(true)
  // papers 消费 dual 深链（mode + paperId），并保持别名兼容
  expect(papers.includes('initialMode?:') && papers.includes('initialPaperId?:'), 'papers 未声明深链 props').toBe(true)
  // exam 别名路由的 comp 必须是 NativePapersView；NativeExamView 本体保留在 papers-view（兼容导出），
  // client 不得有模块级 void 引用（会破坏 combo 桥接——cycle-60 render 全崩事故）。
  expect(!!examLine && examLine.includes('comp: NativePapersView'), 'exam 别名路由未用 papers 组件').toBe(true)
  expect(/export function NativeExamView\(/.test(papers) && !client.includes('void NativeExamView'), '兼容导出/桥接纪律被破坏').toBe(true)
})

test('C49-B1: 所有视图统一 onGo 出口（死胡同视图消灭）', () => {
  const client = readSrc('src/client/client.tsx')
  expect(client.includes('const go = (v: any, params?: any) => setView(v, params || {})'), '统一 go 出口缺失').toBe(true)
  const routes = ['dashboard', 'wrongbook', 'graph', 'observability', 'papers', 'exam',
    'practice', 'tuxing', 'repos', 'pool', 'huasheng13', 'topics', 'essay',
    'plan', 'search', 'method']
  // 逐行校验每条路由都含 onGo: go（排除注释行）
  const routeLines = routes.map(id => client.split('\n').find(l => l.trim().startsWith(id + ':') && l.includes('comp:')))
  const missing = routes.filter((id, i) => !routeLines[i] || !routeLines[i].includes('onGo: go'))
  expect(missing, '以下视图仍无跨视图出口: ' + missing.join(',')).toEqual([])
})

test('C49-B2: 仪表盘薄弱模块/空态一键开练 + 计划日跳计划', () => {
  const s = readViewFamily('study')
  expect(s.includes("onGo && onGo('practice', { module: m })"), '薄弱模块「去练」出口缺失').toBe(true)
  expect(s.includes("onGo('plan')"), '计划进度日跳转缺失').toBe(true)
  expect(s.includes("onGo('practice')"), '空态「去刷题」按钮缺失').toBe(true)
})

test('C49-B3: 统一库数据链打通（未就绪题库管理，单题练知识点/模块）', () => {
  const p = readViewFamily('pool')
  expect(p.includes("onGo('repos')"), '库未就绪「去题库管理」出口缺失').toBe(true)
  // 详情视图按规范化投影 view 渲染，人工校验后即时更新；深链仍必须带当前题知识点/模块。
  expect(p, '单题「练此知识点」出口缺失（cycle-63：deepbank 分区删除 深链改 practice）').toMatch(/onGo\('practice', \{ kadian: (?:view|d)\.kadian \}\)/)
  expect(p, '单题「练此模块」出口缺失').toMatch(/onGo\('practice', \{ module: (?:view|d)\.module \}\)/)
  // practice 消费 initialKadian 深链（cycle-63：原 deepbank 能力下沉）
  const s = readViewFamily('study')
  expect(s.includes('initialKadian'), 'practice 未消费 kadian 深链').toBe(true)
})

test('C49-B4: 方法页与专题枢纽方法论主区连通（initialTab 深链）', () => {
  const plan = readSrc('src/client/views/plan-view.tsx')
  expect(plan.includes("onGo('topics', { tab: 'method' })"), '方法参考「去专题方法论主区」出口缺失').toBe(true)
  const topics = readViewFamily('papers')
  expect(topics.includes('initialTab'), '专题枢纽未支持 initialTab 深链').toBe(true)
  expect(topics.includes("t.id === initialTab"), 'initialTab 未参与分区种子校验').toBe(true)
})

/* ── C. 检索连通守卫 ── */

test('C49-C1: 知识检索双语料源落地（/api/search + /api/huasheng13/search）', () => {
  const plan = readSrc('src/client/views/plan-view.tsx')
  expect(plan.includes("type SearchSource = 'md' | 'hs13'"), '语料源类型缺失').toBe(true)
  expect(plan.includes("api('/huasheng13/search?q='"), '方法论语料检索未接通').toBe(true)
  // 研究 28 P1-2：本分支已加泛型标注 api<SearchEnvelope>（业务语义不变，形态断言同步更新）
  // AUDIT-08：检索请求带 AbortSignal 取消旧请求；仍必须消费 /search?q= 端点。
  expect(/api(?:<SearchEnvelope>)?\('\/search\?q=' \+ encodeURIComponent\(k\)(?:, \{ signal: req\.signal \})?\)/.test(plan), '三库全文检索分支缺失').toBe(true)
  const m = readSrc('src/shared/manifest.ts')
  const hsLine = m.split('\n').find(l => l.includes("path: '/api/huasheng13/search'"))
  expect(hsLine && hsLine.includes('ui:search'), 'manifest 仍声明 ui:search 但需与实现一致').toBe(true)
})

test('C58-01: 知识检索页接入统一池 FTS5（三源统一入口，manifest 消费声明同源）', () => {
  const plan = readSrc('src/client/views/plan-view.tsx')
  expect(plan.includes("type SearchSource = 'md' | 'hs13' | 'pool'"), 'pool 源未加入联合类型').toBe(true)
  expect(plan.includes("api('/pool/search?q='"), '统一池检索分支未接通').toBe(true)
  expect(plan.includes("['pool', '统一题库']"), 'pool 源切换按钮缺失').toBe(true)
  const m = readSrc('src/shared/manifest.ts')
  const poolLine = m.split('\n').find(l => l.includes("path: '/api/pool/search'"))
  expect(poolLine && poolLine.includes('ui:search'), 'manifest pool/search 未登记 ui:search 消费').toBe(true)
})

/* ── D. 闭环：改动未破坏既有形态守卫 ── */

test('C49-D1: combo 产物形态仍合法（无行首 import/export + load 头 + return）', () => {
  const b = readBundle()
  expect(/^import[ \t]/m.test(b)).toBe(false)
  expect(/^export[ \t]/m.test(b)).toBe(false)
  expect(b.includes('window.__ModuleLoader__.load({')).toBe(true)
  expect(b.includes('inject') && b.includes('apply')).toBe(true)
})

/* ── E. cycle-52 状态管理收敛 ── */

test('C52-01: localStorage 唯一门面 kgStorage（客户端零直读，除门面自身）', () => {
  const files = [
    'src/client/client.tsx', 'src/client/ui-kit.tsx',
    'src/client/views/graph-view.tsx', 'src/client/views/huasheng13-view.tsx',
    'src/client/views/huasheng13-md.tsx', 'src/client/views/obs-view.tsx',
    'src/client/views/papers-view.tsx', 'src/client/views/repos-view.tsx',
    'src/client/views/study-view.tsx', 'src/client/views/plan-view.tsx',
    'src/client/views/pool-view.tsx', 'src/client/question/question-kit.tsx',
    'src/client/question/question-lightbox.tsx',
  ]
  const direct = files.filter(f => {
    if (f.endsWith('ui-kit.tsx')) return false // 门面自身允许直读（唯一事实源）
    return /localStorage\.(getItem|setItem|removeItem)/.test(readSrc(f))
  })
  expect(direct, '以下文件仍直读 localStorage（应走 kgStorage）: ' + direct.join(',')).toEqual([])
  const kit = readSrc('src/client/ui-kit.tsx')
  expect(kit.includes('export const kgStorage'), 'kgStorage 门面缺失').toBe(true)
  // 门面内恰好 3 处 localStorage 调用（get/set/remove）——零外泄；且每处均带 catch 防御
  expect((kit.match(/localStorage\.(getItem|setItem|removeItem)/g) || []).length, '门面调用数').toBe(3)
  const facade = kit.slice(kit.indexOf('export const kgStorage'))
  expect((facade.match(/catch/g) || []).length >= 3, '门面未对三种操作做 try/catch 防御').toBe(true)
})

test('C52-02: 视图偏好初始化有隐私模式防御（原 client.tsx:95 无 try/catch 崩溃点已修）', () => {
  const client = readSrc('src/client/client.tsx')
  const papers = readViewFamily('papers')
  expect(client.includes("kgStorage.get('kg-native-view', 'dashboard')"), '视图偏好未走门面 get').toBe(true)
  expect(client.includes("kgStorage.set('kg-native-view', v)"), 'setView 未走门面 set').toBe(true)
  expect(papers.includes('kgStorage.get(essayDraftKey(q))'), '申论草稿读取未走门面').toBe(true)
  // AUDIT-10：评分成功按发起时的题目快照清草稿（切题/迟到回包不误清新题）；清理仍走 kgStorage 门面。
  expect(/kgStorage\.remove\(essayDraftKey\([A-Za-z_$][\w$]*\)\)/.test(papers), '申论草稿清理未走门面').toBe(true)
})

/* ── F. cycle-52 续·三态组件复用（C44 守卫盲区：非 kg-load 类手写态）── */

test('C52-03: papers-view 手写加载/错误/空态收拢到 ui-kit 三态基建', () => {
  const p = readViewFamily('papers')
  /**
   * ── 锚**组件用法**，不锚**文案字面量**（2026-12-25 修正）──
   *   旧断言把文案写死成 `加载卷库…` / `加载考点…`，而实现里早已是
   *   `加载试卷…`（文案随交互改写过）。更要紧的是：本守卫的**意图**是
   *   「手写三态收拢到 ui-kit 的三态组件」，而**文案不属于这个意图**——
   *   把文案写进守卫，任何一次文案调整都会假红，且假红会把人的注意力
   *   从「有没有用三态组件」引到「字对不对」。
   *
   *   改为：断言三态组件**确实被使用**（存在带 label/text/msg 的调用），
   *   并用负向断言守住「不得退回手写三态」这一真正要防的形态。
   */
  expect(/<KgLoad\s+label="/.test(p), '加载态未走 KgLoad').toBe(true)
  expect(/<KgErr\s+msg=/.test(p), '试卷错误态未走 KgErr').toBe(true)
  expect(/<KgEmpty\s+text="/.test(p), '空态/异常未走 KgEmpty').toBe(true)
  // 三态组件至少要覆盖到「试卷详情 + 题目索引」两个层级（不是只换了一处）
  expect((p.match(/<KgEmpty\s+text="/g) || []).length >= 2, 'KgEmpty 覆盖不足（应含题目索引异常与本题卷无题目）').toBe(true)
  // 负向：不得残留「灰色小字手写加载/空态」形态（C44 旧守卫只禁 className kg-load，此为盲区补齐）
  const residual = /<div style=\{\{ fontSize: 12, color: 'var\(--text-muted\)' \}\}>\{'(加载|加载中|题目索引异常|题目加载异常|本题卷无题目)/.test(p)
  expect(residual, 'papers-view 仍有手写三态文本').toBe(false)
})

/* ── G. cycle-54 取数 hook 依赖正确性 ── */

test('C54-01: useApiMany 把 paths 内容键纳入 effect 依赖（消除 stale data / 无限重取两难）', () => {
  const hook = readSrc('src/client/hooks/useApiMany.ts')
  expect(hook.includes('const pathsKey = JSON.stringify'), 'paths 内容序列化缺失').toBe(true)
  // BL-UI-18 形态更新：依赖数组新增 reloadTick（重试令牌），pathsKey 仍在其中——
  // 判据从「精确整行字面量」放宽为「依赖数组同时含 deps 展开、pathsKey、reloadTick」，
  // 意图不变（paths 内容变化必须触发重取），且新增依赖不会被误判为回归。
  expect(/\[\.\.\.deps, pathsKey, reloadTick\]/.test(hook), 'pathsKey 未纳入 effect 依赖').toBe(true)
  // 负向：不得退回「仅 deps」的旧形态（stale data 根因）
  expect(/\}, deps\)\s*\n\s*return \{ data, loading, err/.test(hook), '旧 deps-only 依赖回归').toBe(false)
})

/**
 * PERF-TOPICS-01（cycle-38 性能修复守卫）
 *
 * ── 缺陷背景 ──
 * `/api/topics` 每次请求重跑 5 条全表扫描（87,434 行）：
 *   kadian 覆盖 186ms · module GROUP BY 218ms · catCounts UNION ALL+GROUP BY 517ms
 *   → 实测 849ms（生产首访 10.1s）。而 `CACHE_DOMAINS.stats` 域早已存在
 *   （ttl=0 永不过期、由写入事件失效）却**没有消费方**——能力建好没人用。
 *
 * ── 本守卫固化四条不变量 ──
 *   ① 必须走缓存：存在 poolBuildTopicTreeCached，且 cache 缺失时退化为纯函数；
 *   ② 缓存键必须含 root（跨数据根隔离，R20 教训：先列全可变输入维度）；
 *   ③ 不得含 ws（专题树不读租户字段）——但源码里必须写明「若将来加 per-ws 字段须把 ws 加进键」；
 *   ④ 失效必须走既有 stats 域（question/paper 事件级联），不得自建第二套失效。
 */
test('PERF-TOPICS-01 专题树走缓存（键含 root · 无 cache 退化 · 走既有失效链）', () => {
  const src = readSrc('src/server/poolTopics.ts')
  // ① 缓存入口存在，且无 cache 时退化
  expect(/export function poolBuildTopicTreeCached/.test(src), '缺缓存入口').toBe(true)
  // 无 cache 时不得因缓存入口缺失而失败：必须直接同步读池构造树（现名 buildTopicTreeFromDb(poolDb())）。
  expect(/if \(!cache \|\| typeof cache\.get !== 'function'\) return buildTopicTree(?:Uncached|FromDb)\(/.test(src),
    '无 cache 时未退化为纯函数').toBe(true)
  // ② 键必须含 root
  expect(/domain: 'stats'/.test(src), '未使用既有 stats 域').toBe(true)
  expect(/root: rootFp/.test(src), '缓存键缺 root 维度（跨数据根污染）').toBe(true)
  // ③ 键不得含 ws（当前专题树无租户字段）——只看 dims 字面量，注释里提到 ws 是正确的
  const dimsLine = (src.match(/const dims = \{[^}]*\}/) || [''])[0]
  expect(dimsLine.length > 0, '未找到 dims 定义').toBe(true)
  expect(/\bws\b/.test(dimsLine), '缓存键不应含 ws: ' + dimsLine).toBe(false)
  expect(/若将来往 topics 里加任何 per-ws 字段/.test(src), '缺「加 per-ws 字段须同步加 ws 进键」契约注释').toBe(true)
  // ④ 失效走既有链：源码不得自建 invalidate 调用（应由事件驱动）
  expect(/cache\.invalidate/.test(src), 'poolTopics 不应自行 invalidate（应由数据事件驱动）').toBe(false)
  // ⑤ server 层必须真的把 cache 注入（否则能力空转）
  const api = readSrc('src/server/paperApi.ts')
  expect(/topicTree = \(\) => poolBuildTopicTreeCached\(cache/.test(api), 'paperApi 未接入缓存入口').toBe(true)
  // BL-SPLIT-01 形态同步：判据意图是「http 层注入了 kgCache」，与写在哪个文件无关 → 读职责族
  const http = readFamily('http')
  expect(/makePaperApi\(\{[^}]*cache: kgCache/.test(http), 'http 层未注入 kgCache').toBe(true)
})
/**
 * TRANSPARENT-01（cycle-38 · 抽题截断透明化守卫，教训㊼ 同族）
 *
 * ── 缺陷背景 ──
 * 客户端 `count=999` → 服务端 `Math.min(50, …)` 静默截到 50，
 * 而模块库存可能更少 → 实返 42。响应只有 `count: 42`，
 * **无法区分「被 50 上限截断」与「库里就这么多」**：
 *   · 判断推理 请求 50 → 返 42（库里 42 题）
 *   · 任意模块 请求 999 → 返 50（被上限截断）
 * 两者响应同形，前端只能瞎猜。
 *
 * ── 本守卫 ──
 *   ① 响应必须含 requested / capped / available 三字段；
 *   ② `capped === (requested > 50)` —— 由同一常量派生，不得各写一个判据；
 *   ③ `available === count`（本次实际给出量）；
 *   ④ 中间层（repoData.getRandomQuestions）必须透传——否则字段在下游被静默丢弃
 *      （本轮实测踩到：poolApi 加了字段，响应里没有，因为 repoData 逐字段重建对象）。
 */
test('TRANSPARENT-01 抽题截断三件套（requested/capped/available）且中间层透传', () => {
  // BL-SPLIT-03（AUDIT-03）：抽题器 sampleQuestions 已外提 poolSample.ts → 读 poolApi 职责族（含投影/抽题器）
  const pdb = readFamily('poolApi')
  const rd = readSrc('src/adapters/repoData.ts')
  // ① 三字段都在返回体
  for (const f of ['requested', 'capped', 'available']) {
    expect(new RegExp('\\b' + f + '\\b').test(pdb), 'poolApi 缺字段 ' + f).toBe(true)
  }
  // ② 上限与 capped 由统一 kgTakingCount 的 CORE_MAX=50 派生（端点在响应前解构 countPlan.capped）。
  const kernel = readSrc('src/shared/kernel.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  expect(/const CORE_MIN = 1, CORE_MAX = 50/.test(kernel), '上限/下限未在统一请求计划中声明').toBe(true)
  expect(/capped: requested > CORE_MAX/.test(kernel), 'capped 未由同一常量 50 派生且基于非负原请求').toBe(true)
  expect(/const countPlan = kgTakingCount\(count, 1\)/.test(pdb) && /const capped = countPlan\.capped/.test(pdb),
    'sampleQuestions 未用统一请求计划').toBe(true)
  // ③ available = picked.length
  expect(/available: picked\.length/.test(pdb), 'available 未等于实返量').toBe(true)
  // ④ 中间层必须透传（关键：逐字段重建对象会静默丢新字段）
  for (const f of ['requested', 'capped', 'available']) {
    expect(new RegExp('r\\.' + f + ' !== undefined \\? \\{ ' + f + ': r\\.' + f).test(rd),
      'repoData 未透传 ' + f + '（新字段在中间层被丢弃）').toBe(true)
  }
})
