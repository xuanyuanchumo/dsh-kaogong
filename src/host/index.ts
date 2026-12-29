/**
 * host/index.js — Cordis Host 半 · v1.4
 *
 * 职责（生产/注册侧）：
 *  1. 宿主同源路由：ctx.webServer.register({kind:'prefix',path:'/kaogong'})
 *     → UI/API 走宿主同源（无 CORS、继承宿主认证、无端口依赖）——主通道
 *  2. 兜底独立端口：async startServer（adopt/降级），webServer 缺席（Electron）或测试时用
 *  3. 注册 4 个可选 AI 工具（ToolDefinition.output 为宿主硬约束）
 *  4. 卸载时关自己 new 的 server 并注销路由（adopt 实例归原主）
 * 能力声明唯一来源：shared/manifest.js（UI/可观测/文档三方共用）。
 */

import { startServer, attachWebRoute, cleanupHttpRuntime, reviveHttpPool, beginHttpGeneration } from '../server/http.js'
import { resetPoolDb } from '../adapters/poolDb.js'
import { resetNaoku } from '../adapters/naoku.js'
import { resetPaperIndex } from '../adapters/paperData.js'
import { resetDataEvents } from '../server/dataEvents.js'
import { resetGateState } from '../server/dataGate.js'
import { resetMethodologyIndex } from '../server/methodologyApi.js'
import { cancelActiveRebuilds, resetPoolRebuild } from '../server/poolRebuild.js'
import { CAPABILITIES } from '../shared/manifest.js'
// 阶段 4（issue #4 图片搜题）：宿主 AI 能力桥，经 options 注入 server 层（依赖反转，server 零宿主包依赖）
import { createAiBridge } from './ai-bridge.js'

/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

// KG_PORT（cycle-44 测试隔离）：端口是运行期事实，禁止硬编码——
// 默认 8400 保持兼容；Loader 测试设 KG_PORT=184xx 即可与主力 8400-8404 / smoke 8495 完全隔离，
// 避免 adopt 到主力实例造成「测的其实是别人服务」的假阳性（与 §路径四级解析同一条纪律）。
// 边界（reviewer-code 实测）：startServer 派生 +0..+4 五个端口，故上限 65531；非法值一律回退 8400，
// 不静默接受负数/小数/超范围，也不把 `12abc` 这类拼写错误悄悄吞成默认值之外的怪值。
const KG_PORT_RAW = Number(process.env.KG_PORT)
const PREFERRED_PORT = Number.isInteger(KG_PORT_RAW) && KG_PORT_RAW >= 1 && KG_PORT_RAW <= 65531
  ? KG_PORT_RAW
  : 8400
const MOUNT_PATH = '/kaogong'   // 宿主同源路由前缀（与 client 半的契约）
const runtime: any = { port: null, server: null, adopted: false, boot: 'pending', tools: 0, mounted: false }
/**
 * AUDIT-04：宿主生命周期的卸载信号（跨热重载代次仍共享同一模块实例时也有效）。
 * cleanup 同步 abort → 在途 startServer 在 probe/listen 后立刻收敛、不再回写 runtime/开回填。
 */
let activeLifecycle: AbortController | null = null
/** 代次号：新代 apply 后旧代 cleanup/迟到回调不得再动全局态 */
let applyGeneration = 0

/**
 * 取消在途启动与重建、关闭本代自建 server、释放统一库/只读连接。
 * 供 host cleanup 调用；返回是否完成了卸载动作（幂等）。
 */
export function cleanupHostRuntime(options: { server?: any, adopted?: boolean, resetDb?: boolean, lifecycle?: AbortController } = {}): void {
  const ctrl = options.lifecycle
  try { ctrl?.abort(Object.assign(new Error('宿主插件已卸载'), { code: 'HOST_DISPOSED' })) } catch { /* 已取消 */ }
  // 先终止重建 worker（同步 terminate），再关库——避免旧线程在 reset 之后继续写文件
  try { resetPoolRebuild('宿主插件已卸载，重建已取消') } catch {}
  try { cancelActiveRebuilds('宿主插件已卸载') } catch {}
  try { if (options.server && !options.adopted) options.server.close() } catch {}
  if (options.resetDb !== false) {
    try { resetPoolDb() } catch {}
  }
  try { cleanupHttpRuntime() } catch {}
}

// 工具输出契约：canonical JSON {text} → 模型内容块
// cycle-19 R-OUT-1（dsh-ops host-contract 技巧落地）：统一「正文 + 标记行」结构化卡片。
// 标记行 = 尾部 `[kaogong v<x.y.z> · 服务:up|down · ws:<ns>]`，让模型与用户一眼可辨
// 「数据来自哪代服务、是否降级、哪个命名空间」——陈旧显示治理（㉑纪律）的呈现层加固。
const textOutput = {
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  // dsh-plugin-dev-kb tools.md：output.render 是必需的纯投影（可被 live streaming +
  // session-log replay 反复调用）。防御式读取——value 非预期形状时降级为空文本块，
  // 绝不抛错击穿宿主渲染（与 presentCall/presentResult 的 total 纪律同源）。
  render(_args: any, value: any) {
    const text = value && typeof value === 'object' ? String((value as any).text ?? '') : ''
    return [{ type: 'text', text }]
  },
}
// ── cycle-29 P0：工具调用 UI 展示契约（presentCall/presentResult）──
// 【根因】此前 6 个工具均未声明这两个可选方法，宿主 GUI 回退 generic 兜底卡片
// （title=工具名 · raw args 原样平铺），用户感知为生硬的「命令窗口」样式。
// 【契约】宿主 tools.md：presentCall(args) 返回 { card:'generic', title, kind?, content? }
// 纯函数投影（must be total：绝不能抛错，可被 live streaming 与 session-log replay 反复调用，
// 只依赖入参不依赖运行态）；presentResult(args, result) 从持久化投影 content[0].text
// 提取完成态摘要。任何异常一律收敛为 undefined = 保留宿主兜底渲染（绝不抛到渲染期）。
//
// ── cycle-74 BL-API-14 契约纠偏（宿主 0.3.0-rc.4 实测取证）──
//   ① **`content` 的类型是 `ContentBlock[]`，不是 string**。
//      实测 `@deepseek-ai/dsh-tools/src/presentation.ts`：
//        `content?: ContentBlock[]   // UI-facing content blocks to show on the pending call`
//      收敛前这里传 `bits.join(' · ')`（字符串）/ `line.slice(0,140)`（字符串）——
//      类型错配。宿主在 JS 层不校验，所以「跑起来没报错」，但任何按契约消费的
//      UI 拿到字符串会渲染异常或直接忽略（静默降级，最难查的一类）。
//      正解 = 改成 `[{ type: 'text', text }]`——与 `textOutput.render` 的返回形状一致。
//   ② **内置 Web Client 不消费这两个方法**（它走 `tool.call.toolview` keyed slot
//      与原始事件字段派生卡片）。所以 C29 说的「声明它们就能改善 GUI 卡片样式」
//      **结论不成立**——这两个方法目前只对「消费 presentCall 的宿主/外接 UI」有效。
//      保留它们的价值在于：contract 正确 + 为将来 toolview 复用摘要逻辑；
//      但**不能声称**它们已改善 Web GUI 展示（㉘ 陈旧文案 / 虚假承诺同族）。
const KG_CARD_KIND = 'other'   // ToolCallKind 词表：read/edit/delete/move/search/execute/fetch/other——学习平台素材工具归 other
/** 把纯文本包成宿主 `ContentBlock`（presentation.ts 的唯一合法 text 块形状） */
function kgTextBlock(text: string) { return [{ type: 'text', text }] }
function kgToolCard(title: any) {
  return {
    /** 待执行卡片：语义化标题 + 参数摘要行（workspace 是隔离键不进正文） */
    presentCall(args: any) {
      try {
        const t = typeof title === 'function' ? title(args || {}) : title
        const bits: string[] = []
        for (const [k, v] of Object.entries(args || {})) {
          if (v == null || k === 'workspace') continue
          const s = String(v).replace(/\s+/g, ' ').trim()
          if (!s) continue
          bits.push(k + '：' + (s.length > 36 ? s.slice(0, 36) + '…' : s))
        }
        const summary = bits.join(' · ')
        // content 必须是 ContentBlock[]（自有属性，类型契约）；空摘要时省略该字段
        return { card: 'generic', title: t, kind: KG_CARD_KIND, content: summary ? kgTextBlock(summary) : undefined }
      } catch { return undefined }
    },
    /** 完成卡片：模型可见正文的首个非标题行作为摘要（截 140 字防卡片爆炸） */
    presentResult(_args: any, result: any) {
      try {
        const text = String((result && result.content && result.content[0] && result.content[0].text) || '')
        const line = text.split('\n').map((l: string) => l.trim())
          .find(l => l && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('>') && !l.startsWith('`')) || ''
        const summary = line.slice(0, 140)
        return { card: 'generic', title: typeof title === 'function' ? title({}) : title, content: summary ? kgTextBlock(summary) : undefined }
      } catch { return undefined }
    },
  }
}

/** 尾部状态标记行：`---` 分隔 + 反引号标记行（版本锚/服务态/隔离键三要素） */
function kgMarkTail(version: any, up: boolean, ws?: string): string {
  return `\n---\n\`[kaogong v${version || '?'} · 服务:${up ? 'up' : 'down'} · ws:${ws || 'default'}]\``
}

function base() { return `http://127.0.0.1:${runtime.port || PREFERRED_PORT}` }

/**
 * ── 工具取消协作（DSH 官方 tools.md 「异步工作必须 observe 或 forward exec.signal」）──
 *
 * 背景：宿主 execute 的第二参 `exec` 带 `signal: AbortSignal`（用户取消 / 回合中止）。
 * 收敛前 6 个工具全部写成 `execute(args)`，既不接收 exec、也不转发 signal——
 * 用户点了停止后，工具内部 `fetch` 仍要等到 8s/15s 的本地超时才返回，
 * 违背「调用方取消后主体能观察到取消并尽快收敛」的契约（宿主可能长期挂着未结的调用）。
 *
 * 修法两条：
 *   ① `kgSignal(exec, ms)` 把调用方信号与本条超时**合并**（`AbortSignal.any`）：任一触发即中止；
 *      不依赖 exec 是否送达（老宿主/测试不传 exec 时退回纯超时，行为与旧版一致）。
 *   ② 工具 catch 里用 `kgRethrowIfCancelled(exec, e)`：若是调用方取消则**原样抛出**，
 *      让宿主把结果记成 `AbortError / ABORTED`——而不是把取消吞掉、装作「服务未就绪」。
 */
function kgSignal(exec: any, timeoutMs = 8000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  const callSignal = exec && exec.signal
  if (callSignal && typeof AbortSignal.any === 'function') return AbortSignal.any([callSignal, timeout])
  return timeout
}

/** 在工具 execute 的 catch 中调用：调用方已取消则原样抛出（让宿主记为 ABORTED，而非假的「服务未就绪」） */
function kgRethrowIfCancelled(exec: any, e: any): void {
  if (exec && exec.signal && exec.signal.aborted) throw e
}

async function callApi(path: any, ws?: any, exec?: any): Promise<any> {
  const url = new URL(base() + path)
  if (ws) url.searchParams.set('ws', ws)
  const res = await fetch(url, { signal: kgSignal(exec) })
  return res.json()
}

export const name = CAPABILITIES.plugin.name
/**
 * 必需注入 = 只有 `tools`。
 *
 * ── BL-HOST-01：`llm` 曾是**顶层必需**注入，但它其实是可选能力 ──
 * 官方语义（dsh-plugin-dev-kb · develop/framework/service.md）：
 *   · 「Required: the plugin does not load while the service is absent.」→ `inject`
 *   · 「Optional: omit inject and query with `ctx.get()` at the use site.」→ 可选能力
 * `ai-bridge.ts` **本来就是**用 `ctx.get('llm')` 探测并要求 `typeof llm.stream === 'function'`，
 * 缺失时 `bridge = null`、server 层诚实降级。所以 inject 里那个 `'llm'`
 * **既冗余又有害**：
 *   ① 组合里没挂 `@deepseek-ai/dsh-llm`（精简 profile / 本地能力优先 / CI 最小组合）时，
 *      **整个插件都不激活**——离线面板、82 个端点、6 个工具全部不可用，
 *      用户看到的是「插件加载失败」，而不是「AI 功能不可用」；
 *   ② 必需服务消失时框架会 dispose 并等它回来 → 换模型 provider / 重载 llm 适配器
 *      会让整个插件（含 HTTP 路由）被卸载重挂。
 * 与本插件「离线核心与模型解耦（无模型全部功能可用）」的定位直接矛盾。
 *
 * 现有 e2e 掩盖了它：`loader.test.mjs` 主动提供 llm 桩，所以「缺 llm 仍激活」从未被测。
 * 守卫：`HOSTC-10` 断言 inject 恰为 `['tools']`；`HOSTC-11` 断言 ai-bridge 仍走 ctx.get 探测。
 */
export const inject = ['tools']

export function apply(ctx: any) {
  // AUDIT-04：每代独立生命周期（disposed 标志 + abort 信号 + 代次号）。
  // 旧代被 cleanup 后，它的 startServer .then 与 buildDomains 回填不得再写 runtime/开连接。
  let disposed = false
  const lifecycle = new AbortController()
  const generation = ++applyGeneration
  // 开启新运行时代次：上一代迟到回调/启动结果全部失效（同一模块实例热挂载也生效）
  try { beginHttpGeneration() } catch {}
  // 清理上一代可能遗留的在途 worker/作业态，再登记本代
  try { resetPoolRebuild('宿主新一代挂载：清理旧代重建') } catch {}
  activeLifecycle = lifecycle
  // 新代恢复统一库启动（旧代关闭的可读连接按新代代次重新打开；迟到旧启动由代次守卫丢弃）
  try { reviveHttpPool() } catch {}
  const isCurrent = () => !disposed && !lifecycle.signal.aborted && generation === applyGeneration
  // 阶段 4（issue #4）：宿主 AI 能力桥（llm 已 inject，attachments 延迟取）——
  // 本代闭包持有；服务缺失时 bridge=null，server 层诚实降级，绝不拖垮插件加载。
  const aiBridge = createAiBridge(ctx)

  // ── 主通道：宿主同源路由 ──
  // R10 修复（沙箱首启取证）：webServer 晚于本 fiber 激活 —— ctx.get 首启拿不到、
  // ctx.on('webServer') 不是事件永不触发 → 路由静默 404。
  // 正解 = ctx.inject(['webServer'], cb)：服务可用后才运行回调；服务变化时框架
  // 先卸载（运行本回调返回的 disposer）再重跑 → 天然消灭热重载双代竞态窗口。
  ctx.inject(['webServer'], (injected: any) => {
    const ws = injected.get('webServer')
    if (!ws?.register) return
    if (disposed || lifecycle.signal.aborted) return
    try {
      const unmount = attachWebRoute(ws, MOUNT_PATH, { aiBridge, signal: lifecycle.signal })
      runtime.mounted = true
      console.log(`[dsh-kaogong]  宿主同源路由已挂载: ${MOUNT_PATH}/*`)
      return () => {
        try { unmount() } catch {}
        runtime.mounted = false
        // 同源路由卸载也同步清理在途重建（幂等；新代挂载会重建自己的生命周期）
        if (generation === applyGeneration) {
          disposed = true
          cleanupHostRuntime({ resetDb: false, lifecycle })
        }
      }
    } catch (e) {
      // 受控降级：独立端口兜底仍在；绝不击杀宿主
      console.error(`[dsh-kaogong] 路由挂载失败(${(e as Error).message})，降级独立端口模式`)
    }
  })

  // ── 兜底通道：独立端口（Electron 无 webServer / 测试 / 降级）──
  // cycle-48 strictNullChecks：null 初始化显式类型（赋值后为 Server/boolean/number）
  let myServer: any = null, myAdopted: any = false
  startServer(PREFERRED_PORT, { aiBridge, signal: lifecycle.signal })
    .then(({ server, port, adopted }) => {
      if (disposed || !isCurrent()) {
        // 卸载后才到达的启动结果：若刚 bind 了自有 server 立刻关闭；不回写 runtime、不预热/回填
        try { if (server && !adopted) server.close() } catch {}
        return
      }
      myServer = server; myAdopted = adopted
      runtime.server = server
      runtime.port = port
      runtime.adopted = adopted
      runtime.boot = 'ready'
      console.log(`[dsh-kaogong]  学习平台就绪: ${base()} (${adopted ? 'adopt 既有实例' : '新绑定'})`)
    })
    .catch((e) => {
      if (disposed || !isCurrent()) return
      if (e && e.code === 'HOST_DISPOSED') { runtime.boot = 'cancelled'; return }
      runtime.boot = 'failed'
      console.error(`[dsh-kaogong] 服务启动失败(${e.code || 'ERR'}): ${e.message}`)
    })

  ctx.tools.register({
    name: 'kaogong_launch',
    description: '考公学习平台状态与引导（全部字段实时取自服务，非硬编码）。平台双入口：左栏「考公学习」全屏面板 + 右侧 Sidebar 标签。完全离线可用；题库数据未就绪时引导用户到「题库管理」一键安装。',
    parameters: { type: 'object', properties: { workspace: { type: 'string', description: '可选：当前项目工作区绝对路径（用于隔离进度查询）' } } },
    output: textOutput,
    ...kgToolCard('考公学习平台 · 状态引导'),
    async execute(args: any, exec?: any) {
      // cycle-17：消灭「工具输出陈旧显示」——视图/工具/端点/仓库/数据根全部来自
      // /api/capabilities + /api/status + /api/repos 实时数据，杜绝手写模板漂移
      let status: any = { app: 'down' }, caps: any = null, repos: any = null
      try { status = await callApi('/api/status', args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      try { caps = await callApi('/api/capabilities', undefined, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      try { repos = await callApi('/api/repos', args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      const up = status.app === CAPABILITIES.plugin.name
      const views: string[] = ((caps && caps.views) || []).map((v: any) => v.label)
      const toolsN = ((caps && caps.tools) || []).length
      const epN = ((caps && caps.endpoints) || []).length
      const lines = [
        `## 考公学习平台 · v${(caps && caps.plugin && caps.plugin.version) || CAPABILITIES.plugin.version}`,
        `**服务状态**: ${up ? `就绪 ${base()}（同源路由 ${MOUNT_PATH}/* · 运行 ${status.uptimeSec}s · pid ${status.pid}）` : `未就绪（宿主启动=${runtime.boot}；查看 data/runtime.json 与 lifecycle.jsonl）`}`,
        `**数据根**: ${status.repoRoot || '—'}（${repos && repos.rootSource === 'config' ? '自定义' : '自动解析'}）`,
        `**GUI 入口**: 左栏「考公学习」全屏面板（主）+ 右侧边栏标签摘要（引导页亦有入口）`,
        '',
        `### 离线功能（${views.length} 视图 · ${epN} 端点 · 实时清单）`,
        views.length ? '- ' + views.join(' · ') : '- （能力矩阵未就绪）',
        '',
        `### AI 增强（可选 · ${toolsN} 工具）`,
        '- 素材供模型加工模式；离线核心与模型解耦（无模型全部功能可用）',
      ]
      if (up && repos) {
        /**
         * 防御式读取（2026-12-26 审计）：`/api/repos` 在出错时可能返回 `{error}`（无 summary），
         * 裸解引用 `repos.summary.present` 会让**工具调用抛 TypeError**（模型侧看到未处理异常）。
         * 与 UI 侧 BIZ-05「不得裸解引用 st.repos」同一条纪律：可选字段一律先兜底。
         */
        const rs: any = (repos && typeof repos === 'object' && repos.summary) || null
        if (rs) {
          const miss = rs.requiredMissing || []
          lines.push('', `### 题库数据：${rs.present ?? 0}/${rs.total ?? 0} 仓库就绪`)
          if (miss.length) lines.push(`必选缺失：${miss.join('、')} —— 打开「题库管理」一键安装必选包（国内可先配 gh-proxy 镜像）`)
          else lines.push('必选/推荐数据齐备')
        } else {
          lines.push('', '### 题库数据：状态不可用（/api/repos 未返回 summary；可到「题库管理」查看）')
        }
      }
      if (up && status.progress) lines.push('', `**当前进度**：第${status.progress.day}天 · ${status.progress.answered}题 · 正确率${status.progress.rate}%`)
      // R-OUT-1 标记行：版本锚（单一事实源 CAPABILITIES）/服务态/隔离键三要素
      lines.push(kgMarkTail(caps && caps.plugin && caps.plugin.version, up, args.workspace))
      return { text: lines.join('\n') }
    },
  })

  ctx.tools.register({
    name: 'kaogong_ai_tutor',
    description: '【可选·需模型】AI辅导：按模块/题型拉取方法论与知识片段，供模型讲解错题。离线场景请直接使用GUI「方法论」「知识检索」视图。',
    parameters: {
      type: 'object',
      properties: {
        module: { type: 'string', description: '模块：政治理论/常识判断/言语理解与表达/数量关系/判断推理/资料分析' },
        question_type: { type: 'string', description: '具体题型（如图形推理/逻辑填空/截位直除）' },
        error_pattern: { type: 'string', description: '错误模式描述' },
        workspace: { type: 'string', description: '可选：工作区路径（隔离）' },
      },
      required: ['module'],
    },
    output: textOutput,
    ...kgToolCard((a: any) => 'AI 辅导 · ' + String((a && a.module) || '') + ((a && a.question_type) ? ' · ' + a.question_type : '')),
    async execute(args: any, exec?: any) {
      let method: any = {}, search: any = { results: [] }
      try { method = await callApi(`/api/method?topic=${encodeURIComponent('行测')}`, args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      try { search = await callApi(`/api/search?q=${encodeURIComponent(args.question_type || args.module)}`, args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      const lines = [
        `## AI辅导素材 — ${args.module}${args.question_type ? ' · ' + args.question_type : ''}\n`,
        '### 方法论参考', method.content ? method.content.slice(0, 3000) : '（服务未就绪）',
        '\n### 相关知识', search.results?.length ? search.results.slice(0, 3).map((r: any) => `**${r.file}**\n${r.snippet}`).join('\n\n') : '（无命中）',
      ]
      if (args.error_pattern) lines.push(`\n### 错误模式\n${args.error_pattern}\n请针对该模式给出可执行的改进建议。`)
      lines.push(kgMarkTail(CAPABILITIES.plugin.version, !!method.content, args.workspace))
      return { text: lines.join('\n') }
    },
  })

  ctx.tools.register({
    name: 'kaogong_ai_plan',
    description: '【可选·需模型】拉取当前工作区的学习进度与各模块正确率，供模型生成个性化建议。离线看GUI仪表盘。',
    parameters: { type: 'object', properties: { workspace: { type: 'string', description: '工作区路径（隔离命名空间）' } } },
    output: textOutput,
    ...kgToolCard('学习进度 · 个性化建议素材'),
    async execute(args: any, exec?: any) {
      let p: any = {}
      try { p = await callApi('/api/progress', args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      const lines = ['## 学习进度素材', `第${p.day || 1}天 | 已答${p.answered || 0}题 | 正确率${p.rate || 0}%\n`]
      if (p.byModule && Object.keys(p.byModule).length) {
        const sorted = entries(p.byModule)
          .sort((a, b) => (a[1].answered ? a[1].correct / a[1].answered : 0) - (b[1].answered ? b[1].correct / b[1].answered : 0))
        lines.push('### 各模块（按弱到强）')
        for (const [mod, s] of sorted) {
          const rate = s.answered ? Math.round(s.correct / s.answered * 100) : 0
          lines.push(`- ${mod}: ${s.correct}/${s.answered} (${rate}%) ${rate < 60 ? '薄弱' : rate < 80 ? '一般' : '良好'}`)
        }
        lines.push(`\n最薄弱: ${sorted[0][0]}，建议今天重点训练并复盘错题。`)
      } else lines.push('暂无练习记录，建议从「判断推理」或「言语理解」开始。')
      lines.push(kgMarkTail(CAPABILITIES.plugin.version, p.day !== undefined, args.workspace))
      return { text: lines.join('\n') }
    },
  })

  ctx.tools.register({
    name: 'kaogong_ai_shenlun',
    description: '【可选·需模型】申论批改素材：提交题目与作答，附带申论方法论参考供模型评分。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '申论题目' },
        answer: { type: 'string', description: '用户作答' },
        workspace: { type: 'string', description: '工作区路径（隔离）' },
      },
      required: ['question', 'answer'],
    },
    output: textOutput,
    ...kgToolCard('申论批改素材'),
    async execute(args: any, exec?: any) {
      let method: any = {}
      try { method = await callApi('/api/method?topic=申论', args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      const lines = [
        '## 申论批改请求', '### 题目', args.question, '\n### 作答', args.answer,
        '\n### 方法论参考', method.content ? method.content.slice(0, 4000) : '（服务未就绪）',
        '\n请批改：1.采分点 2.结构 3.语言 4.参考要点 5.改进建议',
      ]
      lines.push(kgMarkTail(CAPABILITIES.plugin.version, !!method.content, args.workspace))
      return { text: lines.join('\n') }
    },
  })

  // v1.7 可选模型深度评估：离线规则给基线分，模型给主观题深度点评
  ctx.tools.register({
    name: 'kaogong_ai_essay_review',
    description: '【可选·需模型】申论/大作文深度点评：先取离线规则评分（要点覆盖/结构/论证/字数分档），再连同方法论参考交给模型做主观题深度评估。无模型时请直接用 GUI「申论」视图的离线评分。',
    parameters: {
      type: 'object',
      properties: {
        paperId: { type: 'string', description: '试卷 id（如 国考/2009/申论-副省级）；与 question 二选一' },
        no: { type: 'number', description: '题号（配合 paperId）' },
        question: { type: 'string', description: '直接给题目文本（无试卷时）' },
        answer: { type: 'string', description: '用户作答' },
        mode: { type: 'string', description: 'essay=小题(采分点制) / article=大作文(结构论证制)，默认自动判断' },
        workspace: { type: 'string', description: '工作区路径（隔离）' },
      },
      required: ['answer'],
    },
    output: textOutput,
    ...kgToolCard((a: any) => '申论深度点评' + ((a && a.mode === 'article') ? ' · 大作文' : ((a && a.paperId) ? ' · ' + a.paperId : ''))),
    async execute(args: any, exec?: any) {
      const isArticle = args.mode === 'article'
      // 取离线基线分（POST 到本地规则引擎）
      let baseline: any = null
      try {
        const url = new URL(base() + (isArticle ? '/api/essay/article' : '/api/essay/grade'))
        if (args.workspace) url.searchParams.set('ws', args.workspace)
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paperId: args.paperId, no: args.no, question: args.question, answer: args.answer }),
          signal: kgSignal(exec, 15000),
        })
        baseline = await res.json()
      } catch (e: any) { kgRethrowIfCancelled(exec, e); baseline = { error: (e as Error).message } }

      let method: any = {}
      try { method = await callApi('/api/method?topic=申论', args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }

      const lines = [
        '## 申论深度点评请求（离线基线 + 方法论）\n',
        '### 用户作答', args.answer,
        '\n### 离线规则评分（基线）',
        baseline && !baseline.error
          ? [
              `**得分**: ${baseline.score} / ${baseline.max}`,
              `**字数**: ${baseline.chars}${baseline.limit ? ' / 限 ' + baseline.limit : ''}${baseline.lengthBand ? '（' + baseline.lengthBand + '）' : ''}`,
              '**维度**: ' + JSON.stringify(baseline.dims || {}),
              baseline.hitTerms && baseline.hitTerms.length ? '**已覆盖采分点**: ' + baseline.hitTerms.join('、') : '',
              baseline.missingTerms && baseline.missingTerms.length ? '**可能遗漏**: ' + baseline.missingTerms.join('、') : '',
              baseline.elements ? '**结构要素**: ' + JSON.stringify(baseline.elements) : '',
              '**规则建议**: ' + (baseline.feedback || []).join('；'),
            ].filter(Boolean).join('\n')
          : '（离线评分不可用：' + (baseline && baseline.error) + '）',
        '\n### 申论方法论参考', method.content ? method.content.slice(0, 3000) : '（未取到）',
        '\n---\n请基于以上基线分与方法论，做主观题深度点评：',
        '1. 采分点覆盖度复核（规则可能误判，请按题意判断）',
        '2. 结构与逻辑（总分关系、分论点质量）',
        '3. 语言与规范（书面语、字数控制）',
        '4. 参考要点补充（列出应写而未写的）',
        '5. 提分建议（按优先级，可执行）',
      ]
      lines.push(kgMarkTail(CAPABILITIES.plugin.version, !!(baseline && !baseline.error), args.workspace))
      return { text: lines.filter(Boolean).join('\n') }
    },
  })
  // cycle-18 花生十三体系方法论检索：把题库管理中安装的语料接进模型增强链路。
  // 与 kaogong_ai_tutor 的分工：tutor 走 /api/search（跨仓库知识检索），
  // 本工具专走 /api/huasheng13/*（语料在数据根，需先在题库管理安装 huasheng13）。
  ctx.tools.register({
    name: 'kaogong_ai_method',
    description: '【可选·需模型】花生十三体系方法论检索：在已安装的花生十三语料（需先在题库管理安装 huasheng13，六模块 + 策略层 25 篇）里按 BM25 检索，返回命中片段、覆盖矩阵与原文，供模型讲解解题方法与速算技巧。纯本地离线，不上传数据。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，如「截位直除」「ABRX」「翻译推理」「申论大作文」' },
        file: { type: 'string', description: '可选：直接取某篇全文（如 ziliao-fenxi），给了 file 就忽略 query' },
        limit: { type: 'number', description: '返回条数上限，默认 5' },
        workspace: { type: 'string', description: '工作区路径（隔离）' },
      },
    },
    output: textOutput,
    ...kgToolCard((a: any) => (a && a.file) ? '方法论全文 · ' + a.file : '方法论检索 · ' + String((a && a.query) || '')),
    async execute(args: any, exec?: any) {
      const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 5)))
      const lines: string[] = ['## 花生十三体系方法论', '']

      // 目录与覆盖：让模型知道「体系里有什么、哪里是缺口」
      let cov: any = null
      try { cov = await callApi('/api/huasheng13/coverage', args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      if (cov && Array.isArray(cov.modules)) {
        const pct = (v: any) => Math.round((Number(v) || 0) * 100) + '%'
        lines.push(`### 六模块覆盖（总覆盖 ${pct(cov.overall)}）`)
        for (const m of cov.modules) {
          lines.push(`- ${m.icon || '·'} **${m.label}** ${pct(m.coverage)} · ${m.docCount} 篇 · 目标 ${m.targetMinutes} 分钟/${m.targetQuestions} 题`)
        }
        if (cov.gaps && cov.gaps.length) lines.push('', '**已知缺口**: ' + cov.gaps.join('；'))
        lines.push('')
      }

      if (args.file) {
        let doc: any = null
        try { doc = await callApi('/api/huasheng13/doc?file=' + encodeURIComponent(args.file), args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
        if (doc && !doc.error && doc.markdown) {
          lines.push(`### 全文：${doc.title || args.file}`, '', doc.markdown.slice(0, 8000))
        } else {
          lines.push(`未取到语料「${args.file}」：${(doc && doc.error) || '服务未就绪'}`)
        }
        return { text: lines.join('\n') }
      }

      const q = String(args.query || '').trim()
      if (!q) {
        lines.push('请提供 query（检索词）或 file（语料 id）。可用语料见 /api/huasheng13/catalog。')
        lines.push(kgMarkTail(CAPABILITIES.plugin.version, false, args.workspace))
        return { text: lines.join('\n') }
      }

      let found: any = null
      try { found = await callApi('/api/huasheng13/search?q=' + encodeURIComponent(q) + '&limit=' + limit, args.workspace, exec) } catch (e: any) { kgRethrowIfCancelled(exec, e) }
      const results = (found && found.results) || []
      if (!results.length) {
        lines.push(`未命中「${q}」。建议换用题型词（资料分析 / 判断推理 / 申论）或方法名（截位直除 / 415 份数 / 假设分配）。`)
        lines.push(kgMarkTail(CAPABILITIES.plugin.version, !!found, args.workspace))
        return { text: lines.join('\n') }
      }

      // 置信度如实透出：low 表示只是 bigram 擦边命中，模型应据此降权
      lines.push(`### 检索「${q}」（${results.length} 命中 · ${found.took || 0}ms · 置信度 ${found.confidence || '—'}${found.phraseHit === false ? ' · 未出现整串原文' : ''}）`, '')
      for (const r of results.slice(0, limit)) {
        lines.push(`#### ${r.title} \`${r.file}\`（score ${Number(r.score || 0).toFixed(2)}）`)
        for (const s of (r.snippets || []).slice(0, 2)) {
          if (s.heading) lines.push(`> ${s.heading}`)
          lines.push(String(s.text || '').slice(0, 600), '')
        }
      }
      lines.push('---', '请基于以上方法论原文讲解：题型识别 → 方法选择 → 速算过程 → 易错点。')
      lines.push(kgMarkTail(CAPABILITIES.plugin.version, results.length > 0, args.workspace))
      return { text: lines.join('\n') }
    },
  })

  runtime.tools = 6

  // ── 卸载清理：只关本代自己 new 的 server（adopt 归原主）──
  // 路由注销不再需要手动处理：ctx.inject 子 fiber 随本 fiber 卸载，框架先跑其
  // disposer 再销毁（R10：disposer 生命周期归框架，天然无跨代竞态）。
  // 闭包捕获本代 myServer（R7：模块级 runtime 跨代共享，不可用于清理判定）。
  if (ctx.effect) {
    ctx.effect(() => () => {
      // AUDIT-04：cleanup 第一件事同步标记 disposed + abort：此后任何迟到回调都不属于本代
      disposed = true
      try { if (generation === applyGeneration) runtime.boot = 'disposed' } catch {}
      if (generation === applyGeneration) {
        if (activeLifecycle === lifecycle) activeLifecycle = null
        cleanupHostRuntime({ resetDb: false, lifecycle })
      } else {
        // 旧代迟到 cleanup：只释放自己拥有的资源，不碰新代的取消域/重建态
        try { lifecycle.abort(Object.assign(new Error('宿主插件已卸载'), { code: 'HOST_DISPOSED' })) } catch {}
      }
      try { if (myServer && !myAdopted) myServer.close() } catch {}
      // cycle-35（句柄泄漏修复）：插件卸载必须同时关统一库连接——
      // 否则 Windows 上 `.kaogong.db` 句柄随宿主进程存活（handle.exe 实证 PID 26104
      // 在 set_plugin disabled 后仍持有 db/-wal/-shm 三句柄），
      // 任何其它进程的 rebuild（先删后建）都会 EPERM——重建语义被锁死。
      // naoku.db 同理（resetNaoku 是幂等的，重复调用无害）。
      // AUDIT-04：先取消/重置重建 worker 与作业态（terminate 活跃线程），再关统一库
      try { resetPoolRebuild() } catch {}
      try { resetPoolDb() } catch {}
      try { resetNaoku() } catch {}
      /**
       * ── BL-LIFE-01：补齐其余模块级状态的重置（热重载生命周期审计）──
       *
       * 判据（DSH 官方热更新语义）：热重载会**重新求值模块并重新挂载**，
       * 模块级可变状态不可作为可靠缓存；重载期间必须保证幂等。
       * 审计实测：全仓 9 个 `reset*` 函数，cleanup 只接了 2 个（poolDb / naoku）。
       * 逐个判断性质后补齐三个「有实际持有物」的：
       *
       * ① `resetPaperIndex` —— 1683 套卷的索引缓存（大对象）。
       *    更要紧的是它内部 `prewarmRun++`：**在途的分块预热批次会据此立即退出**。
       *    不重置的话，旧代预热可能在卸载后继续扫盘、把结果写进已被丢弃的快照。
       *
       * ② `resetDataEvents` —— 订阅者列表（三个闭包，分别捕获 statsCache /
       *    方法论索引 / kgCache）。虽然 `subscribeDataEvents` 有同名幂等保护、
       *    正常 HMR 下旧数组随旧模块被 GC，但**若宿主保留模块实例**，
       *    旧订阅者会继续被调用（指向旧代闭包）。防御性清理成本为零。
       *
       * ③ `resetGateState` —— `inflight` / `lastAttempt` 两张 Map，
       *    持有在途 Promise 引用。清掉让旧代在途任务自然收敛。
       *
       * 不接的（纯缓存，模块重新求值即失效，接了也无害但没必要）：
       *    `resetHuasheng13Cache` / `resetTuxing`（都是 `cache = null` 一行）、
       *    `resetWriteQueueStats`（纯计数器）。
       */
      try { resetPaperIndex() } catch {}
      try { resetDataEvents() } catch {}
      try { resetGateState() } catch {}
      /**
       * `resetMethodologyIndex` —— 方法论索引（336KB 语料的 BM25 快照）。
       * 实现是调 `latestReset()`（实例级回调），清不掉也不致命（降级为 TTL 重算），
       * 但接上是零成本的：热重载后旧代的索引对象没有继续驻留的理由。
       */
      try { resetMethodologyIndex() } catch {}
    }, 'kaogong server cleanup')
  }

  console.log(`[dsh-kaogong] Host 插件已加载 (${CAPABILITIES.plugin.version}) · 离线UI + ${runtime.tools} 可选AI工具`)
}
