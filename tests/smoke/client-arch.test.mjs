/**
 * tests/smoke/client-arch.test.mjs — 客户端架构守卫域（cycle-47 阶段 16 迁移·批五）
 *
 * 从 smoke.test.mjs §14 尾段迁移（L2188-2572）：版本三锚点 + 独立端口防线 +
 * cycle-14（材料折叠/申论草稿/索引预热）+ cycle-24 组件规范（C24-01..06）+
 * cycle-25 渲染域（C25-01..05）+ cycle-44 基建组件（C44-01..03）+
 * C29-02/03（批四漏迁的展示契约细项）+ C26-04（加载死循环根治）。
 * 纯静态段（零 server）。判定逐字等价。
 *
  * 旧 ID 对照：C24-02（三元分发链）/C24-04（tsx 全覆盖）/C24-06（React 纪律）/C25-04/05/C44-02/03
 * 运行：npx vitest run tests/smoke/client-arch.test.mjs
 */
import { test, expect } from 'vitest'
import { readViewFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
// cycle-61 v9：视图注册表（导航/元数据单一事实源）
import { auditViewMeta, viewIds, buildNavGroups, VIEW_META } from '../../dist/client/view-registry.js'
import { readFamily, readFamilyOfViewExcept, extractFunction } from '../_harness/src-scan.mjs'

test('版本三锚点一致（package.json = manifest = README）', () => {
  const pkg = JSON.parse(readSrc('package.json'))
  const mSrc = readSrc('src/shared/manifest.ts')
  const mv = (mSrc.match(/plugin: \{ id: 'kaogong', name: 'dsh-kaogong', version: '([^']+)'/) || [])[1]
  const rm = readSrc('README.md').match(/·\s*v([\d.]+)/)
  expect(pkg.version === mv && pkg.version === (rm ? rm[1] : null),
    `pkg=${pkg.version} manifest=${mv} readme=${rm && rm[1]}`).toBe(true)
})

test('独立端口防线：clientError 兜底 + 回调整体 try 包裹', () => {
  const httpSrc = readFamily('http')
  expect(httpSrc.includes("server.on('clientError'")).toBe(true)
  /**
   * 锚**意图**（「createServer 的请求回调整体被 try 包裹」），不锚**相邻文本**。
   *
   * 旧写法 `createServer\(\(req, res\) => \{\s*(?:\/\/[^\n]*\n\s*)*try \{` 要求
   * `try {` 与函数开头**紧邻**。把请求处理拆到独立模块（`httpTransport.ts`）后，
   * 回调体先做几件不涉异常的事（解 URL、判静态资源）再进 try —— 语义没变，
   * 但「紧邻」这个形态假设失效 → 假红。
   *
   * 正解：分两步判——① 存在 createServer 请求回调；② 该回调体内（按花括号配平取的
   * 整块）含有 try。不再要求两者相邻。
   */
  const cbStart = httpSrc.search(/createServer\(\(req, res\) => \{/)
  expect(cbStart, 'createServer 请求回调缺失').toBeGreaterThan(-1)
  const cbBody = extractFunction(httpSrc, 'createServer((req, res) => {') || httpSrc.slice(cbStart, cbStart + 4000)
  expect(/\btry\b/.test(cbBody), 'createServer 请求回调内缺 try 兜底').toBe(true)
})

test('cycle-14 材料逐份折叠：双视图状态 + 总开关 + 字数提示 + 联动自动展开', () => {
  const papersView = readViewFamily('papers')
  expect((papersView.match(/collapsedMats/g) || []).length >= 6 && (papersView.match(/toggleMat/g) || []).length >= 4).toBe(true)
  // 全量 emoji 清理后前缀箭头已移除（BL-UI-10）；语义锚定保留
  expect(papersView.includes("'全部展开'") && papersView.includes("'全部收起'") && papersView.includes("'展开全部材料")).toBe(true)
  expect(papersView.includes("约 ' + wordCount + ' 字") && papersView.includes('· 已折叠')).toBe(true)
  expect(/jumpToMaterial[\s\S]{0,220}setCollapsedMats\(\(m: any\) => \(m\[no\] \? \{ \.\.\.m, \[no\]: false \} : m\)\)/.test(papersView)).toBe(true)
})

test('cycle-14 申论草稿：localStorage 暂存三态 + 装载/清除 + UI 提示', () => {
  const papersView = readViewFamily('papers')
  expect(papersView.includes("'kg-essay-draft:'") && /const readDraft = /.test(papersView) && /const writeDraft = /.test(papersView)).toBe(true)
  // cycle-52 状态管理收敛：草稿读取/清除改走 kgStorage 门面（旧 localStorage.removeItem 直读形态已退役）
  // AUDIT-10：评分成功按发起时的题目快照 question 清草稿（切题/迟到回包不误清新题）；仍走 kgStorage 门面。
  expect(/setAnswer\(readDraft\([a-zA-Z]+\)\)/.test(papersView) && /kgStorage\.remove\(essayDraftKey\(question\)\)/.test(papersView) && papersView.includes('草稿已本地暂存')).toBe(true)
})

test('cycle-14 索引预热：分块构建不阻塞 + 启动接线可关 + harness 显式关闭', () => {
  const paperData = readSrc('src/adapters/paperData.ts')
  const httpSrc = readFamily('http')
  // 本次修复：预热迁到受管 worker（主线程不再 setImmediate 分片扫盘）；意图仍是「启动可关 + 后台预热不阻塞」。
  expect(/export function prewarmPaperIndex/.test(paperData) && /new Worker\(/.test(paperData) && /paperIndexWorker\.js/.test(paperData)).toBe(true)
  expect(/export async function stopPaperPrewarm/.test(paperData)).toBe(true)
  // AUDIT-09：预热快照必须落到隔离数据根（数据根随调用显式传参，不能写死包内 cwd/data）。
  expect(httpSrc.includes('prewarmPaperIndex(getRepoRoot(), needDeps().dataDir)') && /prewarm = options\.prewarm !== false/.test(httpSrc)).toBe(true)
})

test('C29-02/03 展示契约细项：纯函数防御 ≥2 + 隐藏隔离键', () => {
  const hostSrc29 = readSrc('src/host/index.ts')
  expect((hostSrc29.match(/catch \{ return undefined \}/g) || []).length).toBeGreaterThanOrEqual(2)
  expect(hostSrc29.includes("k === 'workspace'")).toBe(true)
})

test('C26-04 加载死循环根治：详情取数依赖不含 detail', () => {
  const pvSrc26 = readViewFamily('papers')
  // 债务清理形态：/paper?id 迁 useApiData（path 由 openId 派生、deps=[]），副作用纯 effect 依赖 [openId]。
  // C26-04 意图（detail 不进取数依赖 无无限循环）不变，仅形态断言更新（教训④）。
  expect(!/\}, \[openId, detail, api\]\)/.test(pvSrc26), 'detail 曾进取数依赖').toBe(true)
  /**
   * ── BL-SPLIT-05：形态随拆分更新，**意图不变**（2026-12-25）──
   *   拆分后详情抽成 `PapersDetail` 受控组件，取数改为按 `paperId` 派生 path：
   *     `useApiData(api, paperId ? '/paper?id=' + encodeURIComponent(paperId) : null, [], …)`
   *   相比旧的 `openId` 版本更严格（父层只在打开时才挂载本组件，同一个守卫语义
   *   由「组件生命周期」承担，不再需要 `openId` 这个中间态）。
   *
   *   本守卫要防的是**死循环**（取数依赖里含取数结果自身）。判据改为：
   *     ① 详情取数必须走 useApiData（不再手写 effect）；
   *     ② 依赖数组必须为空 `[]`（path 已编码了唯一输入，deps 再放别的就会重取）；
   *     ③ 依赖里不得出现取数结果（detail/detailData）。
   */
  expect(/useApiData\(api,\s*(?:paperId|openId)\s*\?/.test(pvSrc26), '详情取数未迁 useApiData').toBe(true)
  // 取数调用后紧跟空依赖数组（path 派生已含唯一输入）
  const detailFetch = pvSrc26.match(/useApiData\(api,[\s\S]{0,160}?,\s*\[([^\]]*)\]/)
  expect(detailFetch, '未找到详情 useApiData 调用').toBeTruthy()
  expect(detailFetch[1].trim(), '详情取数依赖应为空（含任一变量都会在数据变化时重取 → 死循环）').toBe('')
  expect(!/\[[^\]]*\bdetail(?:Data)?\b[^\]]*\]/.test(pvSrc26), 'detail/detailData 出现在某个依赖数组里').toBe(true)
})

test('C24-01..06 组件规范：注册表路由/目录分层/tsx 全覆盖/jsx classic/React 引入纪律', () => {
  const cl24 = readSrc('src/client/client.tsx')
  expect(/const VIEW_ROUTES: Record</.test(cl24) && /h\(route\.comp, \{ key: route\.key\(tick\)/.test(cl24)).toBe(true)
  expect((cl24.match(/view === '[a-z]+' \? h\(Native/g) || []).length <= 1).toBe(true)
  const root = fs.readdirSync(path.join(REPO, 'src', 'client'), { withFileTypes: true })
  // cycle-48：hooks/ 目录加入白名单（自定义 hooks 基建——非视图级，与 ui-kit 同层；
  // 一 hook 一文件 + index barrel，禁止单文件膨胀）
  // cycle-61 v9：view-registry.ts 加入白名单——它是**纯数据 + 纯函数**（零 JSX、零 hook、
  // 零 React 引用），承载「视图元数据单一事实源」。它不是视图级组件（.tsx），
  // 放在 client/ 根与 ui-kit 同层正合适（视图层 views/ 只放组件）。
  /**
   * cycle-BL-API-25：`search-unified.ts` 加入白名单。
   *
   * 它的定位与 `view-registry.ts` 同一类：**纯数据 + 纯函数**（零 JSX、零 hook、
   * 零 React 引用），承载「统一检索信封 → 可渲染行」的投影口径
   * （分组计数、去重键、截断、来源标签）。
   *
   * 为什么不放 `views/`：该目录的纪律是「只放组件」（下一行断言
   * `views/ 全部 .tsx` 硬性守住）。投影逻辑放进去会立刻把那条断言打红——
   * 而这正是它想要的：**目录语义比「图省事」重要**。
   * 为什么不放 `hooks/`：它不是 hook（无 React 依赖，可被单测直接调用）。
   */
  const CLIENT_ROOT_ALLOW = ['client.tsx', 'ui-kit.tsx', 'view-registry.ts', 'component-registry.ts', 'search-unified.ts']
  expect(root.filter(f => f.isFile()).every(f => CLIENT_ROOT_ALLOW.includes(f.name))).toBe(true)
  expect(root.filter(f => f.isDirectory()).map(f => f.name)).toContain('hooks');
  // cycle-48：hooks barrel 形态守卫——禁 export-from 带源形态（bundler 剥皮不认，
  // 残留孤立 from 行且函数体不进依赖图 组件 undefined）
  const barrel = readSrc('src/client/hooks/index.ts')
  // cycle-36：改为「形态判据」而非「固定名单」——新增 hook 不该让守卫变红
  // （断言锚定具体清单 = 守卫与实现耦合，每次加 hook 都要改测试，与教训④同族）。
  // 判据：① 存在一行 `export { ... }` 独立导出；② 全文无 export-from 带源形态；
  //      ③ 每个 export 名单里的名字都必须先被 import 进来（否则是孤儿导出）。
  const exportLine = barrel.split(/\r?\n/).find(l => /^export \{[^}]*\}$/.test(l))
  expect(!!exportLine, 'barrel 缺独立 export 行').toBe(true)
  expect(/^export [\w{}, $]+ from/m.test(barrel), 'barrel 必须用 import+独立 export（禁 export-from）').toBe(false)
  const exportedNames = String(exportLine).replace(/^export \{|\}$/g, '').split(',').map(s => s.trim()).filter(Boolean)
  expect(exportedNames.length >= 4, 'barrel 导出数量异常').toBe(true)
  for (const n of exportedNames) {
    expect(barrel.includes('import { ' + n + ' }'), n + ' 未先 import（孤儿导出）').toBe(true)
  }
  expect(fs.readdirSync(path.join(REPO, 'src', 'client', 'views')).every(f => f.endsWith('.tsx'))).toBe(true)
  expect(/"jsx": "react"/.test(readSrc('tsconfig.json')) && !/"jsx": "react-jsx"/.test(readSrc('tsconfig.json'))).toBe(true)
  // .tsx 禁 import React（唯一 require('react') 在 ui-kit）
  let okReact = true
  for (const dir of ['src/client', 'src/client/views', 'src/client/question', 'src/client/components/primitives', 'src/client/components/composites']) {
    for (const f of fs.readdirSync(path.join(REPO, dir))) {
      if (!f.endsWith('.tsx')) continue
      const s = readSrc(path.join(dir, f))
      if (/^import\s+React\s/m.test(s)) okReact = false
      if (f !== 'ui-kit.tsx' && s.includes("require('react')")) okReact = false
    }
  }
  expect(okReact).toBe(true)
})

test('C25-01..05 渲染域：七段组件 + 答题卡四态 + 图片放大三交互 + 接入面 + 折叠契约', () => {
  const kitSrc = readSrc('src/client/question/question-kit.tsx')
  const lbSrc = readSrc('src/client/question/question-lightbox.tsx')
  expect(['QwNumberBadge', 'QwSourceMeta', 'QwTypeTag', 'QwMaterial', 'QwStem', 'QwOptions', 'QwAnswerDims', 'QwQuestionCard'].every(n => kitSrc.includes('function ' + n))).toBe(true)
  expect(/function QwExamNavigator/.test(kitSrc) && kitSrc.includes('onJump') && kitSrc.includes('flags && flags.has')).toBe(true)
  expect(/function QwLightbox/.test(lbSrc) && lbSrc.includes('wheelZoom') && lbSrc.includes('dragStart') && lbSrc.includes('Escape')).toBe(true)
  const sv = readViewFamily('study')
  const pv = readViewFamily('papers')
  // C25-04 接入面：practice/exam/papers/essay 消费 QwQuestionCard——
  // cycle-48 修正：QwExamNavigator 在 papers-view 仅 import 未 JSX 消费（QwPaperMode
  // 内部消费答题卡），接入面断言改为「study-view QwPaperMode 间接接入」
  const svQw = readViewFamily('study')
  expect(/QwQuestionCard/.test(sv) && /QwPaperMode/.test(pv) && (pv.match(/QwQuestionCard/g) || []).length >= 3).toBe(true)
  expect(/QwPaperMode/.test(svQw), 'study-view 间接接入面（QwPaperMode 内部消费 QwQuestionCard）').toBe(true)
  expect((pv.match(/collapsedMats/g) || []).length >= 6 && (pv.match(/toggleMat/g) || []).length >= 4 && /jumpToMaterial/.test(pv)).toBe(true)
})

test('C44-01..03 三态/chips 基建组件：ui-kit 单一事实源 + 视图零手写 + ≥4 视图消费', () => {
  const stateSrc44 = readSrc('src/client/components/primitives/KgState.tsx')
  const chipsSrc44 = readSrc('src/client/components/primitives/KgChips.tsx')
  const kitSrc44 = readSrc('src/client/ui-kit.tsx')
  expect(/export function KgLoad/.test(stateSrc44) && /export function KgErr/.test(stateSrc44) &&
    /export function KgEmpty/.test(stateSrc44) && /export function KgChips/.test(chipsSrc44), '组件实现应在 primitives 分层').toBe(true)
  expect(/KgLoad, KgErr, KgEmpty/.test(kitSrc44) && /KgChips/.test(kitSrc44), 'ui-kit 门面必须 re-export 三态/chips').toBe(true)
  const viewFiles44 = ['obs-view', 'pool-view', 'repos-view', 'study-view', 'papers-view', 'huasheng13-view']
    .map(n => 'src/client/views/' + n + '.tsx')
  const residual = viewFiles44.filter(f => /className="kg-load"|className: 'kg-load'/.test(readSrc(f)))
  expect(residual, '手写 kg-load 残留').toEqual([])
  const consumers44 = viewFiles44.filter(f => /KgLoad|KgErr|KgEmpty|KgChips/.test(readSrc(f)))
  expect(consumers44.length).toBeGreaterThanOrEqual(4)
})

/* ══ cycle-61 v9：前端视图注册表单一事实源 ══ */

test('C61-VIEW-01 视图注册表自检通过（id 唯一/分组已声明/组内 order 不重复）', () => {
  expect(auditViewMeta()).toEqual([])
})

test('C61-VIEW-02 路由表与注册表双向对账（不得有未登记的路由，也不得有只有元数据无组件的视图）', () => {
  const cl = fs.readFileSync(new URL('../../src/client/client.tsx', import.meta.url), 'utf-8')
  // 从 VIEW_ROUTES 抽取已登记的视图 key（形如 `  dashboard: { comp:`）
  const routeBlock = cl.slice(cl.indexOf('const VIEW_ROUTES'), cl.indexOf('const route = VIEW_ROUTES'))
  const routeIds = [...routeBlock.matchAll(/^\s{8}([a-zA-Z][\w-]*):\s*\{ comp:/gm)].map(m => m[1])
  const metaIds = viewIds()
  // ① 元数据里的每个视图都必须在路由表登记（否则点击导航 = 空白）
  const missingRoute = metaIds.filter(id => !routeIds.includes(id))
  expect(missingRoute, '注册表有视图但路由未登记').toEqual([])
  // ② 路由表里的每个视图都必须在元数据登记（否则导航不可达/白盒看不见）
  const missingMeta = routeIds.filter(id => !metaIds.includes(id))
  expect(missingMeta, '路由登记了未声明元数据的视图').toEqual([])
})

test('C61-VIEW-03 导航由注册表派生（client 不得再手写 NAV_GROUPS 数组）', () => {
  const cl = fs.readFileSync(new URL('../../src/client/client.tsx', import.meta.url), 'utf-8')
  expect(cl.includes('buildNavGroups()'), '导航未从注册表派生').toBe(true)
  // 负向：旧的手写分组数组不得复辟（{ id: 'learn', label: '学习', items: [['dashboard'...）
  expect(/\{ id: 'learn', label: '学习', items: \[\[/.test(cl), '手写 NAV_GROUPS 复辟').toBe(false)
})

test('C61-VIEW-04 四组导航项与注册表一致（学习3/题库3/复盘3/查阅3）', () => {
  const groups = buildNavGroups()
  expect(groups.map(g => g.id)).toEqual(['learn', 'bank', 'review', 'ref'])
  const counts = Object.fromEntries(groups.map(g => [g.id, g.items.length]))
  expect(counts).toEqual({ learn: 3, bank: 3, review: 3, ref: 3 })
  // 枢纽内视图（practice/tuxing/essay/huasheng13）不得出现在一级导航（纪律㉛）
  // cycle-63：deepbank 已删除，不再参与断言
  const navIds = groups.flatMap(g => g.items.map(i => i[0]))
  for (const hub of ['practice', 'tuxing', 'essay', 'huasheng13']) {
    expect(navIds, hub + ' 不应在一级导航（应经专题枢纽进入）').not.toContain(hub)
  }
  expect(navIds, 'deepbank 已退役，不应出现在任何位置').not.toContain('deepbank')
})

test('C61-VIEW-05 视图元数据字段齐备（label/icon/desc/domain 全有）', () => {
  for (const v of VIEW_META) {
    expect(v.label, v.id + ' 缺 label').toBeTruthy()
    expect(v.icon, v.id + ' 缺 icon').toBeTruthy()
    expect(v.desc && v.desc.length > 6, v.id + ' 缺 desc').toBe(true)
    expect(['question', 'paper', 'tuxing', 'method', 'knowledge', 'pool'], v.id + ' domain 非法').toContain(v.domain)
  }
})

// ── P0 守卫（2026-11-29 前端规范硬伤与可访问性，先红后绿）──
test('P0-G1 sidebarRight service 句柄不进组件（inject 只返回数据，不返回服务对象）', () => {
  const cl = readSrc('src/client/client.tsx')
  /**
   * BL-UI-22 形态更新：`onOpenBrowser` 回调已随「端口兜底 iframe」一起移除
   * （SPA 删除后 iframe 无内容可载，兜底改用原生组件）。
   * 守卫**意图不变**：sidebarRight 这个**宿主服务句柄**不得流进组件 props——
   * 组件只应收到数据（wsKey/t），服务句柄应在注入层用完即弃。
   *
   * 判据改为：① 组件签名不含 sidebarRight；② inject 返回对象里不含 sidebarRight；
   * ③ 也不含任何其他服务句柄（sidebarRight / sidebar / ctx 本身）。
   */
  expect(/function KaogongTabBody\(\{[^}]*sidebarRight/.test(cl), '组件签名含 sidebarRight 服务句柄').toBe(false)
  expect(/sidebarRight:\s*ctx\.get\('sidebarRight'\)/.test(cl), 'inject 把服务句柄透传进 props').toBe(false)
  // inject 返回对象应只含数据字段
  const ret = cl.match(/return \{ wsKey: resolved\.key[^}]*\}/)
  expect(ret, '未找到 tab inject 的返回对象（形态已变，守卫需同步）').toBeTruthy()
  expect(/sidebar|ctx\b/.test(ret[0]), 'inject 返回值含服务句柄').toBe(false)
})

test('P0-G2 CSS 含 focus-visible 与 prefers-reduced-motion', () => {
  const cl = readSrc('src/client/client.tsx')
  expect(cl.includes(':focus-visible')).toBe(true)
  expect(cl.includes('@media (prefers-reduced-motion:reduce)')).toBe(true)
})

test('P0-G3 无裸 outline:none（graph-view / huasheng13-view 输入框）', () => {
  for (const p of ['src/client/views/graph-view.tsx', 'src/client/views/huasheng13-view.tsx']) {
    expect(readSrc(p).includes("outline: 'none'")).toBe(false)
  }
})

test('P0-G4 OptionRow 语义按钮 + aria-pressed，调用方无 as any 绕过', () => {
  const kit = readSrc('src/client/components/composites/OptionRow.tsx')
  const row = kit.slice(kit.indexOf('export function OptionRow'), kit.indexOf('export function OptionRow') + 900)
  expect(row.includes("h('button'")).toBe(true)
  expect(row.includes('aria-pressed')).toBe(true)
  expect(/type:\s*'button'/.test(row)).toBe(true)
  expect(/<OptionRow \{\.\.\.\(\{[\s\S]{0,300}?\}\s+as any\)/.test(readSrc('src/client/question/question-kit.tsx'))).toBe(false)
})

test('P0-G5 视图 Props 无裸 api:any / props:any', () => {
  for (const p of ['papers-view', 'study-view', 'huasheng13-view', 'repos-view', 'graph-view']) {
    const s = readSrc(`src/client/views/${p}.tsx`)
    expect(/api\??:\s*any/.test(s), `${p} 仍有 api:any`).toBe(false)
    expect(/props:\s*any/.test(s), `${p} 仍有 props:any`).toBe(false)
  }
})

// ── TREE 守卫（组件树统一收敛，先红后绿）──
test('TREE-01 components 分层目录形态', () => {
  const base = path.join(REPO, 'src/client/components')
  expect(fs.existsSync(base)).toBe(true)
  for (const d of ['primitives', 'composites']) {
    const dir = path.join(base, d)
    expect(fs.existsSync(dir), d + ' 目录缺失').toBe(true)
    expect(fs.readdirSync(dir).every(f => f.endsWith('.tsx') || (d === 'primitives' && f === 'ui-tokens.ts')), d + ' 只能放 tsx（primitives 允许纯常量 ui-tokens.ts）').toBe(true)
  }
})

test('TREE-02 ui-kit 门面：禁 export-from，视图 import 路径不变', () => {
  const kit = readSrc('src/client/ui-kit.tsx')
  expect(/^export [\w{}, $]+ from /m.test(kit)).toBe(false)
  for (const p of ['views/study-view', 'views/papers-view', 'views/pool-view', 'views/graph-view', 'question/question-kit']) {
    expect(readSrc(`src/client/${p}.tsx`).includes("from '../ui-kit.js'")).toBe(true)
  }
})

test('TREE-03 组件注册表自检（惰性映射：不持有组件函数引用）', async () => {
  const reg = await import('../../dist/client/component-registry.js')
  expect(reg.auditComponentRegistry()).toEqual([])
  expect(reg.COMPONENT_REGISTRY.length).toBeGreaterThanOrEqual(45) // 47 个导出组件（排除内部子组件与纯样式/工具函数）
  const stat = reg.resolveComponent('ui.stat')
  expect(stat).toBeTruthy()
  expect(stat.module).toContain('primitives/Stat')
  expect(stat.exportName).toBe('Stat')
  expect(reg.resolveComponent('__not_exist__')).toBe(null)
  expect(reg.componentsByLayer('primitive').length).toBeGreaterThan(5)
  const src = readSrc('src/client/component-registry.ts')
  expect(/^import .* from/m.test(src)).toBe(false)
})

test('TREE-04 视图零改动：9 视图形态保持', () => {
  /**
   * ── 从「数文件」改为「查形态」（BL-SPLIT-03，2026-12-25）──
   *
   * 旧断言把 `views/*.tsx` 的数量**硬编码成 9**，并把 `*-parts.tsx` 排除在外。
   * 于是按职责拆分视图（把纯展示块外提到 `obs-charts.tsx` / `obs-hs13.tsx` …）
   * 会让这条守卫变红——**它把「文件数」当成了架构不变量，而文件数恰恰是拆分要改的东西**。
   *
   * 更糟的是排除规则本身很脆：只排除 `-parts.tsx` 后缀，而拆分产物叫 `obs-charts`
   * 就漏进统计（实测 9 → 13）。命名一变，守卫的语义就漂。
   *
   * 守卫**真实意图**是「每个视图文件都导出 Native*View 入口组件」。改为按形态判定：
   *   · 只要文件里出现了 `export function Native*` / `function Hs13*` 就视为视图入口；
   *   · 纯展示块（`obs-charts` 等）没有 Native 导出 → 自然不被计入，无需维护排除名单；
   *   · 同时断言「至少 9 个视图入口」与「client.tsx 的每个 comp 都能在 views 里找到定义」，
   *     把真正要保的不变量（视图不丢）钉住，而不是钉文件数。
   */
  const dir = path.join(REPO, 'src/client/views')
  const all = fs.readdirSync(dir).filter(f => f.endsWith('.tsx'))
  const entries = []
  for (const f of all) {
    const s = readSrc('src/client/views/' + f)
    // 视图入口的形态：导出 Native*View 组件（hs13 的历史形态是 function Hs13*）
    if (/export function Native[A-Z]/.test(s) || /^function Hs13[A-Z]/m.test(s)) entries.push(f)
  }
  /**
   * 阈值取 8：实测**真正承载视图入口**的文件正好 8 个
   * （graph / huasheng13 / obs / papers / plan / pool / repos / study）。
   * 旧断言写的 9 是把 `huasheng13-md.tsx` 也数了进去——它是 Markdown 渲染器
   * （导出 `Hs13Markdown`/`Hs13Snippet`），不是视图入口。数字 9 从一开始就偏了 1，
   * 只是旧断言用「排除 `-parts.tsx` 后数所有 tsx」凑巧得到 9（把 md.tsx 与
   * 当时还在视图内的某个文件都算上了）。
   */
  expect(entries.length, '视图入口文件数不应减少（拆分只会增加纯展示块，不会消灭视图）')
    .toBeGreaterThanOrEqual(8)
  // 反向不变量：client.tsx 路由表里的每个组件必须在 views 里真的有定义
  const clientSrc = readSrc('src/client/client.tsx')
  const comps = [...clientSrc.matchAll(/comp:\s*([A-Z][\w$]*)/g)].map(m => m[1])
  const allViewsSrc = all.map(f => readSrc('src/client/views/' + f)).join('\n')
  const missing = [...new Set(comps)].filter(n =>
    !new RegExp(`export function ${n}\\(|^function ${n}\\(`, 'm').test(allViewsSrc))
  expect(missing, '路由引用了 views 里不存在的组件：' + missing.join(', ')).toEqual([])
})

// ── SPLIT 守卫（NativeObsView 长函数拆分，先红后绿）──
test('SPLIT-01 obs-parts 分层文件含两个纯展示块', () => {
  const parts = readSrc('src/client/views/obs-parts.tsx')
  expect(/export function ObsGlassCard/.test(parts)).toBe(true)
  expect(/export function ObsSlowEndpoints/.test(parts)).toBe(true)
  expect(/export const OBS_GLASS/.test(parts)).toBe(true)
  expect(/^import\s+React/m.test(parts)).toBe(false)
  expect(/React\.use(State|Effect|Memo)/.test(parts)).toBe(false)
})

test('SPLIT-01b BL-UI-04 O-A 外提数据域/缓存两卡（零 hook，obs-view 真组件挂载）', () => {
  const parts = readSrc('src/client/views/obs-parts.tsx')
  /**
   * ⚠️ 这里**不能**用 `readViewFamily('obs')`：本断言的核心是
   * 「符号已从**主视图**外提、主视图不再重复定义」——若把 `obs-parts` 也算进来，
   * 族里当然包含那条定义，断言自我矛盾（必然假红）。
   *
   * 「外提」这个语义天然需要**两个不同的作用域**：
   *   · 落点（parts 文件）
   *   · 出发地（主视图 + 其余同族兄弟，即除 parts 之外的全部）
   * 故用「族减去 parts」表达出发地，既支持后续再拆，又保持「不在原地重复」的语义。
   */
  const obs = readFamilyOfViewExcept('obsView', 'src/client/views/obs-parts.tsx')
  expect(/export function ObsDataDomainsCard/.test(parts) && /export function ObsCacheCard/.test(parts), '纯展示块未外提').toBe(true)
  expect(/React\.use(State|Effect|Memo)/.test(parts), 'parts 文件含 hook').toBe(false)
  expect(obs.includes('h(ObsDataDomainsCard,') && obs.includes('h(ObsCacheCard,'), 'obs-view 未真组件挂载').toBe(true)
  expect(!/function ObsDataDomainsCard/.test(obs) && !/function ObsCacheCard/.test(obs), 'obs-view 残留重复定义').toBe(true)
})

test('SPLIT-02 obs-view 不再定义已外提符号，改为 import', () => {
  // 同上：判定「是否仍在**主视图**定义」必须排除外提落点本身
  const obs = readFamilyOfViewExcept('obsView', 'src/client/views/obs-parts.tsx')
  expect(/function ObsGlassCard/.test(obs)).toBe(false)
  expect(/const OBS_GLASS/.test(obs)).toBe(false)
  expect(obs.includes("from './obs-parts.js'")).toBe(true)
})

test('SPLIT-03 obs-parts 不反向 import obs-view（无环）', () => {
  const parts = readSrc('src/client/views/obs-parts.tsx')
  expect(parts.includes("from './obs-view.js'")).toBe(false)
})

// ── ICON 守卫（emoji 图标SVG 系统，先红后绿）──
test('ICON-05 视图内结构性 emoji 首批替换（复用现有 SVG key + save）', () => {
  const sv = readViewFamily('study')
  const pv = readViewFamily('pool')
  // 四处按钮：SVG 图标 + 文字数组形态（decorative 图标伴随可见文字 aria-hidden）
  // key 可有（消除 React list key 警告），守卫按「name + decorative + 文案」语义锚定
  expect(/KgIcon, \{[^}]*name: 'search'[^}]*decorative: true[^}]*\}\), ' 搜索候选/.test(sv), '搜索候选按钮未替换').toBe(true)
  expect(/KgIcon, \{[^}]*name: 'save'[^}]*decorative: true[^}]*\}\), ' 保存补录/.test(sv), '保存补录按钮未替换').toBe(true)
  expect(/KgIcon, \{[^}]*name: 'practice'[^}]*decorative: true[^}]*\}\), ' 练此知识点/.test(pv), '练此知识点按钮未替换').toBe(true)
  expect(/KgIcon, \{[^}]*name: 'search'[^}]*decorative: true[^}]*\}\), ' 单题详情/.test(pv), '单题详情按钮未替换').toBe(true)
  // 两个文件均 import KgIcon（views/ 下相对路径）
  for (const [label, src] of [['study', sv], ['pool', pv]]) {
    expect(src.includes("from '../components/primitives/KgIcon.js'"), label + ' 未 import KgIcon').toBe(true)
  }
})

test('ICON-07 Card 标题结构性 emoji 换 SVG（title 放宽 ReactNode + key 防警告）', () => {
  const card = readSrc('src/client/components/primitives/Card.tsx')
  const pv = readViewFamily('papers')
  const sv = readViewFamily('study')
  const rv = readSrc('src/client/views/repos-view.tsx')
  expect(/interface CardProps \{ title\?: any;/.test(card), 'Card.title 未放宽为 ReactNode').toBe(true)
  // 6 处 papers 标题 + study 补录 + repos 一键安装：均 kg icon + 文案、无残留 emoji 前缀
  expect((pv.match(/Card title=\{\[React\.createElement\(KgIcon/g) || []).length, 'papers Card 标题替换不足').toBeGreaterThanOrEqual(6)
  expect(sv.includes("name: 'save', decorative: true }), ' 纸质刷题补录"), 'study 补录标题未替换').toBe(true)
  expect(rv.includes("name: 'rocket', decorative: true }), ' 一键安装必选包"), 'repos 安装标题未替换').toBe(true)
  // 数组 children 必带 key（React list key 警告防线）
  expect(/KgIcon, \{ key: 'ic'/.test(pv) && /KgIcon, \{ key: 'ic'/.test(sv), '数组图标缺 key（React 警告）').toBe(true)
})

test('ICON-06 扩展图标集覆盖高频语义（研究28 P0-1 第二批基建）', () => {
  const src = readSrc('src/client/components/primitives/KgIcon.tsx')
  expect(/export type KgIconName/.test(src)).toBe(true)
  for (const key of ['alert', 'check-circle', 'info', 'flame', 'save', 'image', 'hourglass', 'rocket', 'download', 'refresh', 'eye', 'puzzle', 'chart-bar', 'file-text', 'compass', 'radio', 'dices']) {
    expect(src.includes("'" + key + "'") || src.includes(key + ':'), '缺图标 key: ' + key).toBe(true)
  }
  // a11y 双态：decorative 走 aria-hidden，语义走 role=img + aria-label（ICON-02 已守卫，此处锁定不回退）
  expect(src.includes("'aria-hidden': 'true'") && src.includes("'aria-label': label || name"), 'a11y 双态回退').toBe(true)
})

test('ICON-08 零界面 emoji 守卫：src/client 界面可见文本（剔除注释）不得含 emoji/符号字形', () => {
  // 全量清理后的回归防线（BL-UI-10）。口径：全 pictograph + 箭头/几何符号；
  // 剔除注释（// 与 /* */）后仍不得出现——注释不在守护范围（用户明确「仅界面可见」）。
  const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}\u{25A0}-\u{25FF}\u{FE0F}\u{2700}-\u{27BF}\u{00D7}\u{2713}\u{2717}\u{25CF}\u{25CB}]/u
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
  const dir = new URL('../../src/client/', import.meta.url)
  const hits = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = new URL(e.name + (e.isDirectory() ? '/' : ''), d)
      if (e.isDirectory()) walk(p)
      else if (/\.(tsx?|jsx?)$/.test(e.name)) {
        const lines = stripComments(fs.readFileSync(p, 'utf8')).split(/\r?\n/)
        lines.forEach((l, i) => { const m = l.match(EMOJI); if (m) hits.push(path.relative(new URL('../../', import.meta.url).pathname.replace(/^\//, ''), p.pathname.replace(/^\//, '')) + ':' + (i + 1) + ' [' + m[0] + ']') })
      }
    }
  }
  walk(dir)
  expect(hits, '界面可见 emoji 回退:\n' + hits.slice(0, 10).join('\n')).toEqual([])
})

test('ICON-09 禁「空壳图标表达式」：emoji 清理不得把三元两分支清成空串', () => {
  /**
   * ── 为什么需要这条守卫（cycle-75 BL-UI-23，真实 P0 事故）──
   *   ICON-08 只防「emoji 回退」，但清理 emoji 时的**另一种错法**它完全测不到：
   *   把 `{flagged ? '⚑' : '⚐'}` 直接清成 `{flagged ? '' : ''}` ——
   *   emoji 确实没了（ICON-08 绿），但 span 变成无内容无尺寸的 0×0 空壳。
   *
   *   实测后果（9 处）：练习/模考/整卷三模式的「标记本题」按钮**不可见不可点** →
   *   flags 全链路失效（答题卡黄点恒 0、标记筛选恒空）；三处折叠箭头退化，
   *   材料折叠区看不出可折叠；源可用性标记消失（分不清「源没装」与「源没题」）。
   *
   *   教训与 ICON-08 同源：**清理必须替换为等价物，不能只删字符**。
   *   本守卫锁定「表达式内容不得为空」这一形态，与 ICON-08 互补。
   */
  const dir = new URL('../../src/client/', import.meta.url)
  const hits = []
  // 形态一：三元两分支都为空串 `cond ? '' : ''`
  const EMPTY_TERNARY = /\?\s*''\s*:\s*''/
  // 形态二：裸空表达式 `>{''}<`（折叠箭头曾被清成这个，含带前后缀的 `{'' + x}` 变体）
  const BARE_EMPTY = />\s*\{''\}\s*</
  /**
   * 误报排除：`someStyle ? 'x' : ''` 这类**样式/属性值**三元不是「空壳元素」
   * （空串在 CSS 里是合法「无此声明」），只有落在 **JSX 子节点位置**的空串才是缺陷。
   * 判据：三元所在行若含 `color:`/`background:`/`border:`/`style` 等样式键 → 跳过。
   */
  const STYLEISH = /(?:color|background|border|boxShadow|fontSize|margin|padding|opacity|display|transform)\s*:|\bstyle\s*[:=]|\bclassName\s*=/
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = new URL(e.name + (e.isDirectory() ? '/' : ''), d)
      if (e.isDirectory()) walk(p)
      else if (/\.(tsx?|jsx?)$/.test(e.name)) {
        const lines = stripComments(fs.readFileSync(p, 'utf8')).split(/\r?\n/)
        lines.forEach((l, i) => {
          if (STYLEISH.test(l)) return
          if (EMPTY_TERNARY.test(l) || BARE_EMPTY.test(l)) {
            hits.push(p.pathname.split('/src/client/')[1] + ':' + (i + 1) + '  ' + l.trim().slice(0, 90))
          }
        })
      }
    }
  }
  walk(dir)
  expect(hits, '空壳图标表达式（emoji 清理残留，会渲染成 0×0 不可见元素）:\n' + hits.slice(0, 10).join('\n')).toEqual([])
})

test('ICON-10 标记本题按钮必须可见可点（flag 全链路的前置条件）', () => {
  /**
   * BL-UI-23 的行为级守卫：上一版把三元清空后，ICON-01~08 全绿而功能已死。
   * 这里直接断言「按钮有自己的渲染内容 + 最小热区 + 无障碍语义」。
   */
  const src = fs.readFileSync(new URL('../../src/client/question/question-kit.tsx', import.meta.url), 'utf8')
  // 定位标记按钮块：从 props 解构处起，到该 JSX 元素闭合为止。
  // ⚠️ 不能从 `onToggleFlag` 直接往后 greedy 找 `</span>` —— 会先命中父级
  // `<span style={{display:'inline-flex'…}}>` 的闭合标签，匹配到的是题号圆点块。
  const block = src.match(/title=\{flagged \? '取消标记本题'[\s\S]{0,2000}?<\/span>/)
  expect(block, 'QwNumber 的标记按钮块未找到').toBeTruthy()
  const b = block[0]
  // 必须渲染一个真实图标（不是空串、不是 emoji）
  expect(b).toMatch(/KgIcon\s+name="flag"/)
  // 必须有最小热区（宽高 24）——0×0 就是本次事故的形态
  expect(b).toMatch(/width:\s*24/)
  expect(b).toMatch(/height:\s*24/)
  // 必须可键盘触达 + 有状态语义
  expect(b).toMatch(/role="button"/)
  expect(b).toMatch(/tabIndex=\{0\}/)
  expect(b).toMatch(/aria-pressed/)
  // 必须有稳定锚点供 render 断言
  expect(b).toMatch(/data-kg-flag/)
})

test('ICON-01 view-registry icon 字段全为语义 key（无 emoji）', () => {
  const src = readSrc('src/client/view-registry.ts')
  const icons = [...src.matchAll(/icon: '([^']+)'/g)].map(m => m[1])
  expect(icons.length).toBe(16)
  expect(icons.some(i => /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(i))).toBe(false)
  expect(icons.every(i => /^[a-z0-9-]+$/.test(i))).toBe(true)
})

test('ICON-02 KgIcon 基建存在（16 key + a11y 双态 + 零 import React）', () => {
  const src = readSrc('src/client/components/primitives/KgIcon.tsx')
  expect(/export type KgIconName/.test(src)).toBe(true)
  expect(/export function KgIcon/.test(src)).toBe(true)
  expect(/export const KG_ICON_PATHS/.test(src)).toBe(true)
  expect(src.includes("'aria-hidden'")).toBe(true)
  expect(src.includes("role: 'img'")).toBe(true)
  expect(/^import\s+React/m.test(src)).toBe(false)
  const keys = [...src.matchAll(/^  [a-z0-9-]+: \[/gm)]
  expect(keys.length).toBeGreaterThanOrEqual(16)
})

test('ICON-03 消费点改造（三元组 + h(KgIcon）', () => {
  const reg = readSrc('src/client/view-registry.ts')
  expect(/\.map\(v => \[v\.id, v\.label, v\.icon\]/.test(reg)).toBe(true)
  const cl = readSrc('src/client/client.tsx')
  expect((cl.match(/h\(KgIcon/g) || []).length).toBeGreaterThanOrEqual(2)
})

test('ICON-04 视图 icon 类型化为 KgIconName', () => {
  const reg = readSrc('src/client/view-registry.ts')
  expect(/import type \{ KgIconName \}/.test(reg)).toBe(true)
  expect(/icon: KgIconName/.test(reg)).toBe(true)
})

// ── TOKEN 守卫（色值语义 token，先红后绿）──
test('TOKEN-01 ui-tokens 六语义色值精确', () => {
  const src = readSrc('src/client/components/primitives/ui-tokens.ts')
  expect(/export const C_BRAND = '#6366f1'/.test(src)).toBe(true)
  expect(/export const C_SUCCESS = '#10b981'/.test(src)).toBe(true)
  expect(/export const C_WARN = '#f59e0b'/.test(src)).toBe(true)
  expect(/export const C_DANGER = '#ef4444'/.test(src)).toBe(true)
  expect(/export const C_AMBER = '#b45309'/.test(src)).toBe(true)
  expect(/export const C_MUTED = '#94a3b8'/.test(src)).toBe(true)
})

test('TOKEN-02 ui-tokens 零副作用（纯常量）', () => {
  const src = readSrc('src/client/components/primitives/ui-tokens.ts')
  expect(/^export const C_/m.test(src)).toBe(true)
  expect(/^import /m.test(src)).toBe(false)
  expect(/\bfunction\b|\bclass\b/.test(src)).toBe(false)
})

test('TOKEN-03 ≥5 个文件真实消费 ui-tokens', () => {
  const dir = path.join(REPO, 'src/client')
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
  const consumers = walk(dir).filter(f => f.endsWith('.tsx') || f.endsWith('.ts'))
    .filter(f => !f.endsWith('ui-tokens.ts'))
    .filter(f => fs.readFileSync(f, 'utf8').includes('ui-tokens.js'))
  expect(consumers.length, '至少 5 个文件 import ui-tokens').toBeGreaterThanOrEqual(5)
})

// ── HOOK 守卫（hooks 内聚收敛，先红后绿）──
test('HOOK-01 useChannel/useKgMem 已在 hooks/ 内定义', () => {
  for (const n of ['useChannel', 'useKgMem']) {
    const src = readSrc('src/client/hooks/' + n + '.ts')
    expect(src.includes('export function ' + n), n + ' 未在 hooks/ 定义').toBe(true)
    expect(/^import React from 'react'/m.test(src)).toBe(false)
  }
})

test('HOOK-02 barrel 导出 hook（保持 import+独立 export，名单不硬编码）', () => {
  const b = readSrc('src/client/hooks/index.ts')
  // cycle-36：核心四 hook 是回归底线（必须都在），但允许新增 hook——
  // 断言改为「export 行派生名单 + 逐个必须先 import」，避免每加一个 hook 就要改测试
  for (const n of ['useApiData', 'useApiMany', 'useChannel', 'useKgMem']) {
    expect(b.includes('import { ' + n + ' }'), n + ' 未 import').toBe(true)
  }
  const exportLine = b.split(/\r?\n/).find(l => /^export \{[^}]*\}$/.test(l))
  expect(!!exportLine, 'barrel 缺独立 export 行').toBe(true)
  const names = String(exportLine).replace(/^export \{|\}$/g, '').split(',').map(x => x.trim()).filter(Boolean)
  for (const n of ['useApiData', 'useApiMany', 'useChannel', 'useKgMem']) {
    expect(names.includes(n), n + ' 未出现在 export 名单').toBe(true)
  }
})

test('HOOK-03 消费点不再定义 hook，改为从 hooks/index.js import', () => {
  const cl = readSrc('src/client/client.tsx')
  expect(/function useChannel/.test(cl)).toBe(false)
  expect(cl.includes("from './hooks/index.js'")).toBe(true)
  const sv = readViewFamily('study')
  expect(/function useKgMem/.test(sv)).toBe(false)
  expect(sv.includes("hooks/index.js")).toBe(true)
})

test('HOOK-04 暗色 --text-faint 不用低对比 #64748b（cycle-36 升级为对比度实测）', () => {
  const cl = readSrc('src/client/client.tsx')
  // ⚠️ 必须锚定**定义行**（`--text-faint:`），不能是任意包含处——
  // 否则注释里提到该变量名就会被当成定义（cycle-36 实测踩到）
  const line = cl.split(/\r?\n/).find(l => /--text-faint:\$\{/.test(l))
  expect(!!line, '--text-faint 定义缺失').toBe(true)
  // 亮色分支（三元里的 light 值）必须存在且为 hex——形态底线保留
  expect(/dark \? '([^']*)' : '([^']*)'/.test(line), '--text-faint 不是 dark/light 三元形态').toBe(true)
  const m = line.match(/dark \? '([^']*)' : '([^']*)'/)
  const darkVal = m[1], lightVal = m[2]
  expect(/#[0-9a-f]{6}/i.test(darkVal), '暗色值非 hex').toBe(true)
  expect(darkVal.toLowerCase(), '暗色 text-faint 仍为低对比 #64748b').not.toBe('#64748b')
  // cycle-36：原判据只看"是不是某个字面量"，不判断是否真的可读；
  // 现由 A11Y-CONTRAST-01 按 WCAG 实测接管（亮/暗均 ≥4.5:1），此处只保留
  // 「亮色也不得用 #94a3b8（2.56:1）」这一硬性反例，避免历史缺陷回潮。
  expect(lightVal.toLowerCase(), '亮色 text-faint 不得回落 #94a3b8(2.56:1)').not.toBe('#94a3b8')
})

test('TYPE-01 研究28 P1-2：ViewApi 泛型重载 + Partial 信封 + 边界消费 + 零运行时导入', () => {
  const kit = readSrc('src/client/ui-kit.tsx')
  const types = readSrc('src/shared/types.ts')
  const pv = readSrc('src/client/views/plan-view.tsx')
  // ViewApi 泛型重载（默认 any 保兼容）
  expect(/<T = any>\(p: string, opts\?: any\): Promise<T>/.test(kit), 'ViewApi 缺泛型重载').toBe(true)
  // Partial 信封（与服务端字段对齐）
  expect(/export type StatsEnvelope = Partial</.test(types) && /export type StatusEnvelope = Partial</.test(types), 'Partial 信封缺失').toBe(true)
  // 边界消费 + import type（编译期擦除）
  expect(pv.includes('api<SearchEnvelope>') && /import type \{ SearchEnvelope \}/.test(pv), '边界未消费泛型信封').toBe(true)
  // 运行时产物不得含 shared/types（import type 完全擦除）
  const bundle = readSrc('dist/client/client.js')
  expect(!/shared\/types/.test(bundle), 'import type 未擦除（combo 形态污染风险）').toBe(true)
})

test('HOOK-13 NativePapersView 换卷取数已迁 useApiData（副作用保留纯 effect）', () => {
  const pv = readViewFamily('papers')
  /**
   * ⚠️ 不用 `slice(indexOf(A), indexOf(B))` 切段：
   *   族读取把多个文件拼在一起（按路径排序），`NativePapersView` 与 `if (openId) {`
   *   可能落在**不同文件**里，`indexOf(B) < indexOf(A)` 时切片为空 → 断言必然假红。
   *   改为直接在全族文本内判定（要测的是「这条链路里有没有做 X」，不要求它们相邻）。
   */
  const seg = pv
  expect(/useApiData\(api,/.test(seg) && seg.includes("'/paper?id='"), '换卷取数未迁 useApiData').toBe(true)
  /**
   * loading 防陈旧闪烁：拆分后组件由父层在「打开详情时」挂载，故不再需要
   * `(openId && detailLoading)` 这个中间态表达式——**守卫职责已上移到组件生命周期**
   * （未打开就不挂载，自然不存在「旧数据闪一下」）。
   * 现在的等价形态是：同一处既有 `loading: detailLoading` 解构，又有对它的渲染判断。
   */
  expect(seg.includes('detailLoading'), '缺 loading 标志（无法区分加载中与空数据）').toBe(true)
  expect(/\(\s*\w+\s*&&\s*detailLoading\s*\)\s*\?|!\s*detailLoading|detailLoading\s*\?/.test(seg), 'loading 未被用于渲染判断（加载中与空数据将不可分辨）').toBe(true)
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), '换卷段仍手写 cancelled').toBe(true)
})

test('HOOK-14 NativePracticeView 一次性深链取数已迁 useApiData（kadBootRef 门控）', () => {
  const sv = readViewFamily('study')
  const seg = sv.slice(sv.indexOf('const kadBootRef'), sv.indexOf('const submit ='))
  expect(/useApiData\(api, kadBootPath/.test(seg) && seg.includes("'/pool/by-kadian?kadian='"), '深链取数未迁 useApiData').toBe(true)
  expect(seg.includes('kadBootRef.current = true') && seg.includes('setKadBootPath'), '一次性门控缺失').toBe(true)
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), '深链段仍手写 cancelled').toBe(true)
})

test('HOOK-12 NativeObsView 全源主取数已迁 useApiMany（轮询覆写走 override）', () => {
  const ov = readViewFamily('obs')
  const seg = ov.slice(ov.indexOf('export function NativeObsView'), ov.indexOf('/**\n   * 债务清理（BL-UI-06）'))
  expect(/useApiMany\(api, \[/.test(seg), 'obs 未迁 useApiMany').toBe(true)
  for (const p of ['/telemetry', '/capabilities', '/huasheng13/trace', '/data-domains', '/cache', '/pool/migration']) {
    expect(seg.includes(p), 'obs 缺源: ' + p).toBe(true)
  }
  /**
   * ── cycle-75 修正：把「恰好 9 处」改成「弱依赖数量 == fallbackNull 数量」──
   *   原来写死 `fallbackNull: true` 出现 9 次。这类**数量快照断言**每加一个源就假红，
   *   而改法只是「把 9 改成 10」——零信息量的维护噪声（与 MKT-06 端点计数同族：
   *   周期性地把守卫当成版本号来维护）。
   *
   *   真正要守的语义是：**每个弱依赖源都必须标 fallbackNull**（否则任一失败会拖垮整面板），
   *   而强依赖（telemetry/capabilities）不标（它们失败时本来就应该报错）。
   *   所以改为：统计所有 `{ key: ..., path: ... }` 源条目，断言其中标了 fallbackNull 的
   *   恰好等于「非强依赖源」的个数。新增源时只要遵守同样规矩，守卫自动继续绿；
   *   新增源却忘了标 fallbackNull → 立刻红（这才是我们想抓的）。
   */
  const srcEntries = seg.match(/\{\s*key:\s*'[^']+'[^}]*path:\s*'[^']+'[^}]*\}/g) || []
  expect(srcEntries.length, '未识别到 useApiMany 源条目').toBeGreaterThan(5)
  const STRONG = new Set(['tel', 'caps'])   // 强依赖：失败即整面板报错，不标 fallbackNull
  const weak = srcEntries.filter(e => !STRONG.has((e.match(/key:\s*'([^']+)'/) || [])[1]))
  const marked = srcEntries.filter(e => /fallbackNull:\s*true/.test(e))
  expect(marked.length, '标 fallbackNull 的源数应等于弱依赖源数（强依赖只有 tel/caps）').toBe(weak.length)
  expect(seg.includes('domainOverride'), '轮询覆写未走 override state').toBe(true)
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), 'obs 主取数段仍手写 cancelled').toBe(true)
})

test('HOOK-11 NativeGraphView 双源取数已迁 useApiMany（弱依赖 stats）', () => {
  const gv = readViewFamily('graph')
  // 同上：族内文件顺序不保证两个锚点同文件相邻，直接全族判定
  const seg = gv
  expect(/useApiMany\(apiFn, \[/.test(seg), '图谱未迁 useApiMany').toBe(true)
  expect(seg.includes("key: 'graph', path: '/graph'") && seg.includes("key: 'stats', path: '/stats', fallbackNull: true"), '双源/fallbackNull 形态缺失').toBe(true)
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), '图谱仍手写 cancelled').toBe(true)
})

test('HOOK-10 NativeDashboardView 五源取数已迁 useApiMany（弱依赖 fallbackNull）', () => {
  const sv = readViewFamily('study')
  const seg = sv.slice(sv.indexOf('export function NativeDashboardView'), sv.indexOf('if (loading)', sv.indexOf('export function NativeDashboardView')))
  expect(/useApiMany\(api, \[/.test(seg), '仪表盘未迁 useApiMany').toBe(true)
  for (const p of ['/status', '/stats', '/papers?_=1', '/essay/history', '/paper/exam/history']) {
    expect(seg.includes(p), '仪表盘缺源: ' + p).toBe(true)
  }
  expect((seg.match(/fallbackNull: true/g) || []).length, '弱依赖应 3 处 fallbackNull').toBe(3)
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), '仪表盘仍手写 cancelled').toBe(true)
})

test('HOOK-09 NativePapersView 卷列表取数已迁 useApiData（filters 内容驱动 path）', () => {
  const pv = readViewFamily('papers')
  // BL-PERF-08：`?_=1` 缓存破坏参数已删除（服务端已加 gzip + GET 缓存策略），
  // 判据跟随形态、意图不变——卷列表取数仍走 useApiData 且 path 由 filters 内容驱动。
  expect(/useApiData\(api, '\/papers' \+ listQs/.test(pv), '卷列表取数未迁 useApiData').toBe(true)
  /**
   * cycle-80 BL-UI-16 形态更新（教训④：形态守卫必须跟架构变更同步）：
   * 原断言锁定 `fallback: { papers: [], total: 0 }` —— 而本轮正是**给它补字段**：
   * 只给 papers/total 会把服务端的 `{ready, fallback, ingesting, hint}` 整体替换掉，
   * 于是未就绪时用户只见「真题卷库（0 套）」+ 空白，既不知原因也无去路。
   *
   * 守卫**意图**（fallback 必须给出可退化的空卷形状）保持不变；
   * 判据放宽为「含 papers/total 且含未就绪三字段」，不再锁死整行字面量。
   */
  const fb = pv.slice(pv.indexOf("useApiData(api, '/papers' + listQs"), pv.indexOf("useApiData(api, '/papers' + listQs") + 400)
  expect(/fallback: \{[^}]*papers: \[\]/.test(fb), '卷列表 fallback 缺 papers 空数组').toBe(true)
  expect(/fallback: \{[^}]*total: 0/.test(fb), '卷列表 fallback 缺 total: 0').toBe(true)
  expect(/fallback: \{[^}]*ready: false/.test(fb), 'fallback 丢了 ready（未就绪无去路）').toBe(true)
  expect(/fallback: \{[^}]*ingesting: false/.test(fb), 'fallback 丢了 ingesting').toBe(true)
  expect(fb.includes('hint'), 'fallback 丢了 hint').toBe(true)
  // 该段零手写 cancelled（用稳定锚点切到深链 effect 之前）
  const seg = pv.slice(pv.indexOf('// 债务清理：卷列表取数迁 useApiData'), pv.indexOf('// cycle-深链融合：exam 别名路由'))
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), '卷列表段仍手写 cancelled').toBe(true)
})

test('HOOK-08 useApiData 新选项契约锁（transform/fallback/path=null/{error}/cancelled）', () => {
  const src = readSrc('src/client/hooks/useApiData.ts')
  // path=null 条件取数（本轮两处条件取数迁移依赖此语义）
  expect(src.includes('if (!path) { setLoading(false); return }'), 'path=null 不取数语义缺失').toBe(true)
  // transform：成功响应派生
  expect(src.includes('opt?.transform ? opt.transform(d) : d'), 'transform 派生分支缺失').toBe(true)
  // fallback：异常/{error} 降级值（hasOwnProperty 判据，避免 falsy 值误判）
  expect(src.includes("Object.prototype.hasOwnProperty.call(opt, 'fallback')"), 'fallback 判据缺失（falsy 值会误判）').toBe(true)
  expect(src.includes('setData(hasFallback ? opt!.fallback : null)'), 'fallback 写入分支缺失').toBe(true)
  // {error} 响应未指定 fallback 时保持旧语义（err 收敛 + data=null）
  /**
   * ⚠️ BL-ERR-03 形态同步：本轮在 `setErr(...); setData(null)` 之后追加了
   * `setErrMeta(...)`（把服务端 code/retryable/hint 透出给视图）。
   * 旧断言锚的是**紧凑同行**形态，插入新语句后假红。
   * 守卫意图不变：`{error}` 响应在未指定 fallback 时必须走「err 收敛 + data=null」，
   * 故改为分别断言两条语句存在、且 fallback 分支优先（不被新逻辑打乱）。
   */
  expect(src.includes('setErr(String(d.error))'), '{error} 旧语义回归风险：未收敛到 err').toBe(true)
  expect(src.includes('setData(null)'), '{error} 旧语义回归风险：data 未置 null').toBe(true)
  // 新逻辑必须**只在**非 fallback 分支追加，不影响 fallback 优先语义
  expect(/else \{[\s\S]{0,200}setErrMeta\(/.test(src), 'errMeta 未落在非 fallback 分支').toBe(true)
  // cancelled 防御 + cleanup（R7 跨代竞态）
  expect(/let cancelled = false/.test(src) && /return \(\) => \{ cancelled = true \}/.test(src), 'cancelled cleanup 缺失').toBe(true)
  // 向后兼容：不传新选项时 setErr 收敛语义仍在
  /**
   * ⚠️ 同上：本轮把 `else setErr(...)` 展开成块（为了在异常分支同时置 errMeta=null），
   * 旧锚点 `else setErr(` 假红。改为断言语义：异常且无 fallback 时仍收敛到 err。
   */
  expect(/setErr\(String\(\(e && e\.message\) \|\| e\)\)/.test(src), '异常 err 收敛语义缺失').toBe(true)
})

test('HOOK-07 NativeMethodView 主取数已迁 useApiData（dual-cancelled 收敛）', () => {
  const pv = readSrc('src/client/views/plan-view.tsx')
  expect(/useApiData\(api, '\/methods'/.test(pv), 'NativeMethodView 主取数未迁 useApiData').toBe(true)
  expect(/transform:.*exists/.test(pv) && /fallback: \[\]/.test(pv), 'transform/fallback 形态缺失').toBe(true)
  // 主取数块（/methods 的 useApiData 调用处到深链 effect 之前）不得手写 dual-cancelled；
  // 深链 effect 自身保留单一 cancelled 属正当（R7 竞态面已从 dual 收敛为 single）
  const mainSeg = pv.slice(pv.indexOf('export function NativeMethodView'), pv.indexOf('// 深链自动展开'))
  const code = mainSeg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect((code.match(/let cancelled/g) || []).length, '主取数块应零手写 cancelled').toBe(0)
  // 深链 effect 仅一处 cancelled（原 dual-guard 已消除）
  const deepSeg = pv.slice(pv.indexOf('// 深链自动展开'), pv.indexOf('const open = React.useCallback'))
  expect((deepSeg.match(/let cancelled/g) || []).length, '深链 effect 应仅一处 cancelled').toBe(1)
})

test('HOOK-06 NativePapersView 两处条件取数已迁 useApiData（零手写 cancelled 于该段）', () => {
  const pv = readViewFamily('papers')
  // 仅断言「按考点看卷」这一段（原两处 effect 所在：mode/cat 声明之后、卷列表声明之前）
  // 收口纪律：用稳定的顶层声明行号切点，不依赖被迁移掉的旧变量名（曾因 list 声明被迁走 indexOf=-1 假红）
  const seg = pv.slice(pv.indexOf("const [mode, setMode]"), pv.indexOf("// 债务清理：卷列表取数迁 useApiData"))
  expect(/useApiData\(api,/.test(seg), '两处条件取数未迁 useApiData').toBe(true)
  const code = seg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), '条件取数段仍手写 cancelled').toBe(true)
  // path=null 条件取数纪律（cat 为空不请求）
  expect(seg.includes("mode === 'topic' ?") && seg.includes("cat ?"), '条件取数 path 未做 null 门控').toBe(true)
})

test('HOOK-05b TopicMethodView 两处单端点取数已迁 useApiData（零手写 cancelled）', () => {
  const pv = readViewFamily('papers')
  const lines = pv.split(/\r?\n/)
  const start = lines.findIndex(l => /export function TopicMethodView/.test(l))
  expect(start >= 0, 'TopicMethodView 缺失').toBe(true)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*(export )?function |^\s*interface /.test(lines[i])) { end = i; break }
  }
  const body = lines.slice(start, end).join('\n')
  const code = body.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect((body.match(/useApiData\(/g) || []).length, 'TopicMethodView 应有 2 处 useApiData').toBe(2)
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), 'TopicMethodView 仍手写 cancelled 代码').toBe(true)
})

test('HOOK-05 NativeWrongbookView 单端点取数已迁 useApiData（零手写 cancelled）', () => {
  const sv = readViewFamily('study')
  // 抽出 NativeWrongbookView 函数体到下一个顶层声明（批次收口用顶层声明行号切点，不做括号平衡推断——教训㉙）
  const lines = sv.split(/\r?\n/)
  const start = lines.findIndex(l => /export function NativeWrongbookView/.test(l))
  expect(start >= 0, 'NativeWrongbookView 缺失').toBe(true)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*(export )?function |^\s*interface /.test(lines[i])) { end = i; break }
  }
  const body = lines.slice(start, end).join('\n')
  expect(/useApiData\(api, '\/wrong'/.test(body), 'Wrongbook 未迁 useApiData').toBe(true)
  // 只判真实代码形态（let cancelled / cancelled = true），不误伤「cancelled 防御」等注释文字
  const code = body.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  expect(!/let cancelled|cancelled\s*=\s*true/.test(code), 'Wrongbook 仍手写 cancelled 代码').toBe(true)
})

/**
 * A11Y-CONTRAST-01（cycle-36 可访问性守卫 · WCAG AA 实测）
 *
 * ── 缺陷背景 ──
 * 亮色下 `--text-faint` 原值 #94a3b8 对白底对比度仅 **2.56:1**（AA 正文需 4.5:1），
 * 而它被用于说明文字/计数副标题/时间戳等**需要真正读**的内容——实测可证的可访问性缺陷。
 * 同类问题：`C_MUTED`(#94a3b8) 直接用作文字色。
 *
 * ── 判据（可计算的，不靠"看起来能看清"）──
 * 从 client.tsx 解析出两套主题的四级文本色，按 WCAG 2.1 相对亮度公式算对比度：
 *   · 亮色底 #ffffff，暗色底 #232324；
 *   · 每一级都必须 ≥ 4.5:1（AA 正文）；
 *   · 且层级必须单调（primary 最深/brightest → faint 最浅），否则"四级"名义存在但视觉无差异。
 * 负向验证：把 faint 改回 #94a3b8，本断言必须变红。
 */
test('A11Y-CONTRAST-01 四级文本色全部达 WCAG AA（亮/暗各 ≥4.5:1 且层级单调）', () => {
  const src = readSrc('src/client/client.tsx')
  /**
   * 解析注入样式里的四级文本色。形态有两种：
   *   · 三元：--text-secondary:${dark ? '#cbd5e1' : '#475569'};
   *   · read() 包装（primary 走宿主别名）：--text-primary:${read('--x', '#d', '#l')};
   * 只解析 dark/light 两分支的 hex 字面量；解析不出来就跳过该级（不 penaltize 形态差异）。
   */
  const parseLevel = (name) => {
    const line = src.split(/\r?\n/).find(l => new RegExp('--' + name + ':\\$\\{').test(l))
    if (!line) return null
    const tern = line.match(/dark \? '([^']*)' : '([^']*)'/)
    if (tern) return { dark: tern[1], light: tern[2] }
    // read('alias', darkValue, lightValue)
    const rd = line.match(/read\([^,]+,\s*'([^']*)',\s*'([^']*)'\)/)
    if (rd) return { dark: rd[1], light: rd[2] }
    return null
  }
  const relLum = (hex) => {
    const c = String(hex).replace('#', '')
    const ch = [0, 2, 4].map(i => parseInt(c.substr(i, 2), 16) / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
  }
  const ratio = (a, b) => {
    const l1 = relLum(a), l2 = relLum(b)
    const hi = Math.max(l1, l2), lo = Math.min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)
  }
  const LEVELS = ['text-secondary', 'text-muted', 'text-faint']
  const lightBg = '#ffffff'
  const darkBg = '#232324'
  const light = [], dark = []
  for (const lv of LEVELS) {
    const v = parseLevel(lv)
    expect(!!v, lv + ' 未解析到定义').toBe(true)
    if (!/^#[0-9a-f]{6}$/i.test(v.light) || !/^#[0-9a-f]{6}$/i.test(v.dark)) continue
    light.push({ lv, color: v.light, r: ratio(v.light, lightBg) })
    dark.push({ lv, color: v.dark, r: ratio(v.dark, darkBg) })
  }
  expect(light.length >= 3, '未解析到足量亮色层级').toBe(true)
  for (const e of light) {
    expect(e.r, '亮色 ' + e.lv + ' ' + e.color + ' 对比度 ' + e.r.toFixed(2) + ' < 4.5').toBeGreaterThanOrEqual(4.5)
  }
  for (const e of dark) {
    expect(e.r, '暗色 ' + e.lv + ' ' + e.color + ' 对比度 ' + e.r.toFixed(2) + ' < 4.5').toBeGreaterThanOrEqual(4.5)
  }
  // 层级单调：secondary 对比度最高 → faint 最低（越靠后越浅）
  for (let i = 1; i < light.length; i++) {
    expect(light[i].r, '亮色层级未单调递减: ' + light[i - 1].lv + '(' + light[i - 1].r.toFixed(2) + ')→' + light[i].lv + '(' + light[i].r.toFixed(2) + ')')
      .toBeLessThanOrEqual(light[i - 1].r + 0.001)
  }
  // 硬性反例：亮色文本色不得回落到实测不合格的 #94a3b8（2.56:1）
  expect(light.some(e => e.color.toLowerCase() === '#94a3b8'), '亮色文本色不得使用 #94a3b8（2.56:1）').toBe(false)
})
