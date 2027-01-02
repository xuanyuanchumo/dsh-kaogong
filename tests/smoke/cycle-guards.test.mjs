/**
 * tests/smoke/cycle-guards.test.mjs — cycle-26..33 形态守卫域（cycle-47 阶段 10 迁移·批二修正版）
 *
 * 从 smoke.test.mjs C29/C30/C30b/C31/C32/C33/C26/C28 段迁移（L2310-2474）。
 * 纯静态段（零 server）。判定逐字等价——判据事实源以旧文件为准（批二首版多处
 * 凭印象写判据导致假红，全部对照旧文件原文修正——「迁移=判据逐字等价+事实源同一」）。
 *
 * 运行：npx vitest run tests/smoke/cycle-guards.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFamily, readViewFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const hostSrc29 = readSrc('src/host/index.ts')
const graphViewSrc = readViewFamily('graph')
const kitSrc30 = readSrc('src/client/question/question-kit.tsx')
const pvSrc30 = readViewFamily('papers')
const schedSrc30 = readSrc('src/server/planSchedule.ts')
const rmSrc31 = readSrc('src/server/repoManager.ts')
const pvSrc32 = pvSrc30
const histSrc33 = readSrc('src/server/historyApi.ts')
const svSrc33 = readViewFamily('study')
const ppSrc26 = readSrc('src/adapters/paperParse.ts')
const paSrc26 = readSrc('src/server/paperApi.ts')
const obsSrcDD = readViewFamily('obs')
const gateSrcDD = readSrc('src/server/dataGate.ts')

test('C29-01..03 工具展示契约：kgToolCard 工厂 + 6 工具接线 + 纯函数防御 + 隐藏隔离键', () => {
  const cardCalls = (hostSrc29.match(/\.\.\.kgToolCard/g) || []).length
  expect(hostSrc29.includes('function kgToolCard') && hostSrc29.includes('presentCall') && hostSrc29.includes('presentResult') && cardCalls === 6,
    '接线数=' + cardCalls + '（应为 6）').toBe(true)
  expect((hostSrc29.match(/catch \{ return undefined \}/g) || []).length).toBeGreaterThanOrEqual(2)
  expect(hostSrc29.includes("k === 'workspace'")).toBe(true)
})

test('C29-04..08 图谱子图：消费闭环 + 面包屑 + 引擎换源 + 抽屉入口 + manifest 计数=6', () => {
  expect(graphViewSrc.includes('loadSubgraph') && graphViewSrc.includes('/graph/neighborhood') && graphViewSrc.includes('/graph/impact')).toBe(true)
  expect(graphViewSrc.includes('返回全图') && graphViewSrc.includes('子图模式') && graphViewSrc.includes('仍按全图口径')).toBe(true)
  /**
   * BL-SPLIT-07：引擎装配已收敛到 `useGraphEngineMount` hook，`activeNodes/activeEdges`
   * 由该 hook 返回并被消费（视图侧只解构，不再内联写 `nodes: activeNodes, …`）。
   * 要防的是「子图换源后引擎仍画全图」——判据改为：① 视图确实用 hook 产物作画布数据源；
   * ② 该 hook 的依赖数组含原始数据与两个派生集合（任一变化都重建引擎）。
   */
  expect(
    graphViewSrc.includes('activeNodes') && graphViewSrc.includes('activeEdges')
    && /useGraphEngineMount\(/.test(graphViewSrc),
    '子图 swap 后引擎数据源未接 activeNodes/activeEdges',
  ).toBe(true)
  const mountHook = readSrc('src/client/graph/use-graph-engine-mount.ts')
  expect(
    /\}, \[[^\]]*\braw\b[^\]]*\]/.test(mountHook) || /\[raw[^\]]*\]/.test(mountHook),
    '引擎挂载 hook 依赖数组未含原始数据（换源不会重建）',
  ).toBe(true)
  expect(graphViewSrc.includes('1跳邻域') && graphViewSrc.includes('2跳邻域') && graphViewSrc.includes('影响面')).toBe(true)
  const manifestSrc29 = readSrc('src/shared/manifest.ts')
  const manifestTools29 = (manifestSrc29.match(/name: 'kaogong_/g) || []).length
  expect(manifestTools29).toBe(6)
})

test('C30-01..05 browse 自答对照：交互分支 + 宿主态 + 对照条 + 答题卡同步 + 双源答案', () => {
  expect(kitSrc30.includes('interactive={isExam || isPractice || isBrowse}')).toBe(true)
  expect(kitSrc30.includes('isExam || isPractice || isBrowse ? onSelect')).toBe(true)
  expect(pvSrc30.includes('browseSel') && pvSrc30.includes('browseReveal') && pvSrc30.includes('setBrowseSel({})')).toBe(true)
  expect(pvSrc30.includes('data-kg-browse-reveal') && pvSrc30.includes('对照答案') && pvSrc30.includes('重做此题')).toBe(true)
  expect(kitSrc30.includes('browseAnswers') && kitSrc30.includes('(isBrowse && browseAnswers) ? browseAnswers')).toBe(true)
  expect(pvSrc30.includes('curQ.correctAnswer') && pvSrc30.includes('test(curQ.answer.toUpperCase())')).toBe(true)
})

test('C30b-01..04 排程纪律：SRS 同源弱度模型 + 纯函数确定性 + 四步纪律 + 崩溃安全', () => {
  // cycle-50 内核收敛：弱点公式从内联 `1/(r+0.15)` 外提到 shared/kernel.weaknessWeight
  //（教训④：形态守卫跟架构同波次；公式事实源现为 kernel，排程侧只保留调用 + 业务先验 rate=0）。
  expect(schedSrc30.includes('weaknessWeight') && schedSrc30.includes('(1 + share)') && schedSrc30.includes('弱点×积压加权')).toBe(true)
  expect(!schedSrc30.includes('Math.random') && !schedSrc30.includes('Date.now')).toBe(true)
  const manifestSrc30 = readSrc('src/shared/manifest.ts')
  // BL-SPLIT-01 形态同步：意图是「/api/plan/schedule 在 server 侧有实现」，与文件位置无关
  const httpSrc30 = readFamily('http')
  /**
   * BL-UI-20：旧独立 SPA（`src/ui/index.html`）已移除，三方对账从「manifest + server + UI」
   * 降为「manifest + server」两方。原断言要求 SPA 也调用该端点——SPA 不存在后
   * `readSrc` 会 ENOENT 直接抛错（不是断言失败，是文件缺失）。
   * 真正该锁的是「声明与实现同源」，UI 侧由 `tests/render/*` 的真实组件旅程覆盖。
   */
  expect(manifestSrc30.includes('/api/plan/schedule') && httpSrc30.includes('/api/plan/schedule')).toBe(true)
  expect(schedSrc30.includes('catch (e: any)') && schedSrc30.includes('计划为空')).toBe(true)
})

test('C31-01..03 解析 mode 分流 + 镜像回落直连 + 防环', () => {
  const kitSrc31 = kitSrc30
  expect(kitSrc31.includes("hideBeforeAnswer={mode === 'practice' || mode === 'exam'}") && kitSrc31.includes('if (!revealed && hideBeforeAnswer) {')).toBe(true)
  const tr = readFamily('repoTransport')
  expect(rmSrc31.includes('launchHttpsGitJob') && tr.includes('attempt.route === \'mirror\'') && tr.includes('route: \'mirror\'') && tr.includes('route: \'direct\''), '路线/回落须在静态 HTTPS 计划 + runner 生成').toBe(true)
  expect(tr.includes('retryTick = setImmediate') && tr.includes('attemptNo + 1'), '仅用计划队列有界回落一次，不递归自启动').toBe(true)
})

test('C32-01..04 三模式：切换条 + exam 域复用 + 学习揭示 + 换卷重置', () => {
  /**
   * BL-SPLIT-06：拆分后 `paperMode` 上提为父层受控 state，
   * 三模式切换条（browse/answer/learn + data-kg-paper-mode 锚点）语义不变。
   * 判据从「有 useState('browse')」改为「三模式 setter + 锚点齐备」——
   * state 归属变了，但要防的东西（三模式不存在了）没变。
   */
  expect(
    pvSrc32.includes("setPaperMode('answer')")
    && pvSrc32.includes("setPaperMode('learn')")
    && pvSrc32.includes('data-kg-paper-mode'),
    '三模式切换条缺失（browse/answer/learn）',
  ).toBe(true)
  expect(pvSrc32.includes('/paper/exam/start?id=') && pvSrc32.includes('/paper/exam/submit') && pvSrc32.includes('data-kg-answer-start') && pvSrc32.includes('data-kg-answer-submit')).toBe(true)
  expect(pvSrc32.includes('if (learnReveal) return') && pvSrc32.includes('data-kg-learn-next') && pvSrc32.includes('不支持在线判分')).toBe(true)
  /**
   * 「换卷重置」要防的是**旧卷残留**：换卷后学习下标、作答态、正确计数都必须归零。
   * 判据锚「有重置动作」而不是具体 setter 名（拆分改名不该让守卫变红）。
   */
  expect(/set\w*Idx\(0\)/.test(pvSrc32) && pvSrc32.includes('setAnswerExam(null)'), '换卷未重置下标/作答态').toBe(true)
  expect(/learnCorrect/.test(pvSrc32), '学习模式正确计数缺失').toBe(true)
})

test('C33-01..04 补录真题卷通道 + 溯源元数据 + 错题本工作台', () => {
  // v9：补录搜索唯一通道 = 统一池（带出处溯源）；真题卷目录扫描通道已删除
  expect(histSrc33.includes("matchSource: 'pool'"), '未标注池来源').toBe(true)
  expect(/buildPaperIndex/.test(histSrc33.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')), '真题卷目录扫描通道复辟').toBe(false)
  expect(histSrc33.includes('SELECT canonical_id, paper, region, year, seq, path FROM question_source'), '缺出处溯源').toBe(true)
  expect(svSrc33.includes('setModFilter') && svSrc33.includes("stateFilter === 'open'") && svSrc33.includes('当前筛选无条目')).toBe(true)
  // AUDIT-09：补录卡显式接入 onChanged 回调以在补录/撤销后刷新父级错误本列表；仍须真实挂载组件。
  expect(/<KgHistoryImport\s+api=\{api\}[^>]*\bonChanged=/.test(svSrc33) && svSrc33.includes('data-kg-wb-srs') && svSrc33.includes('data-kg-wb-import')).toBe(true)
  expect(svSrc33.includes('setExpanded') && svSrc33.includes('纸质补录')).toBe(true) // emoji 前缀已清理
})

test('C26-01..04 材料双形态 + rewriteImages + 消费链 + 加载死循环根治', () => {
  expect(/export function parseGroupMaterials/.test(ppSrc26) && ppSrc26.includes('groupMaterial')).toBe(true)
  expect(paSrc26.includes('q.groupMaterial = rewriteImages')).toBe(true)
  const pvSrc26 = pvSrc30
  const kitSrc26 = kitSrc30
  expect(kitSrc26.includes('q.groupMaterial') && kitSrc26.includes('function QwPaperMode') && svSrc33.includes('x.groupMaterial') && /QwPaperMode/.test(pvSrc26) && /mode="practice"/.test(svSrc33) && kitSrc26.includes('wordCount > 500')).toBe(true)
  // 债务清理后：/paper?id 取数迁 useApiData（path 由 openId 派生、deps=[]），
  // 副作用纯 effect 依赖 [openId]；detail 恒不进取数依赖 无无限循环（C26-04 意图不变，形态已更新）。
  expect(!/\}, \[openId, detail, api\]\)/.test(pvSrc26), 'detail 曾进取数依赖（无限循环回归）').toBe(true)
  /**
   * 拆分后详情抽成 `PapersDetail` 受控组件，取数按 `paperId` 派生 path（不再用 openId 中间态）：
   *   `useApiData(api, paperId ? '/paper?id=' + encodeURIComponent(paperId) : null, [], …)`
   * 两种写法都是「path 由唯一输入派生 + 空依赖」，C26-04 要防的死循环条件相同。
   */
  expect(/useApiData\(api,\s*(?:paperId|openId)\s*\? '\/paper\?id='/.test(pvSrc26), '换卷取数未迁 useApiData').toBe(true)
  expect(/useApiData\(api,[\s\S]{0,160}?,\s*\[\]/.test(pvSrc26), '换卷取数依赖数组应为空（path 已含唯一输入）').toBe(true)
})

test('C28-01..02 材料段终止于题头 + 专题四区对齐', () => {
  expect(/export function parseGroupMaterials/.test(ppSrc26) && ppSrc26.includes('###\\s*第\\s*\\d+\\s*题')).toBe(true)
  expect(svSrc33.includes('mode="practice"') && svSrc33.includes('<QwPaperMode')).toBe(true)
})

test('DDP-01..04 数据域后台入库自动轮询（兑现「本页会自动刷新」承诺）', () => {
  // 后端承诺侧：dataGate 文案含「本页会自动刷新」+ dataGate 透出后台入库状态
  expect(gateSrcDD.includes('本页会自动刷新') && gateSrcDD.includes('ingesting: true'), '后端未透出后台入库承诺/状态').toBe(true)
  // 前端兑现侧：具名 fetcher 复用 + 2s setInterval + 内容签名 deps + 清空停表 + 15 分钟上限 + cancelled cleanup
  expect(/fetchDomains/.test(obsSrcDD) && /setInterval\(async/.test(obsSrcDD) && /\}, 2000\)/.test(obsSrcDD), '缺 /data-domains 轮询定时器').toBe(true)
  expect(/ingestingSig/.test(obsSrcDD) && /\.sort\(\)\.join\(','\)/.test(obsSrcDD), '轮询 deps 未按内容签名（stale/无限重取风险）').toBe(true)
  expect(/if \(!ingestingSig\) return/.test(obsSrcDD) && /stop\(\)/.test(obsSrcDD) && /15 \* 60 \* 1000/.test(obsSrcDD), '缺 ingesting 清空停表/15 分钟上限').toBe(true)
  expect(/cancelled = true; stop\(\)/.test(obsSrcDD), '缺 cancelled + clearInterval cleanup（热重载跨代竞态 R7）').toBe(true)
})
