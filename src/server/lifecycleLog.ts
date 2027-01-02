/**
 * server/lifecycleLog.ts —— 生命周期事件日志（内存环形 + 延迟刷盘 + 阶段合成）
 *
 * ── 为什么整块独立成文件 ──
 *   这里持有**模块级可变状态**（`lifecycleMem` / `lifecycleDirty` / 刷盘节流计数），
 *   而本仓纪律是「状态必须与读写它的代码同文件」——所以它们与 `logLifecycle` /
 *   `flushLifecycle` / `readLifecycleEvents` / `lifecycleSnapshot` 一起搬，
 *   而不是把函数抽走、状态留在原处（那是「谁持有、谁清理」说不清的那类结构）。
 *
 * ── 旧实现的两处同步 I/O（重建压测实测）──
 *   每个事件都做 `appendFileSync` + `readFileSync`（整文件）+ 可能的 `writeFileSync`（重写）。
 *   重建期（WAL checkpoint 繁忙 + 磁盘 IO 饱和）这些同步调用把主线程卡住数百毫秒
 *   （实测 `/api/status` 峰值 2316ms → 就是它）。
 *
 * ── 现语义 ──
 *   · 事件先进**内存环形**（有界：最多 `RING_MAX * 2`，超过上限时保留最新 `RING_MAX * 2` 条），
 *     对外读取（`/api/lifecycle`、白盒面板）先读内存——**读路径不再碰文件**；
 *   · 刷盘节流：最多每 2 秒追加一次（一次性 append 本批事件）；
 *   · 裁剪按「每 100 次追加」执行：从文件尾读取完整行（不是头部截断），
 *     过滤损坏行、仅保留最后 RING_MAX 条有效事件并临时文件+rename 原子替换；
 *   · 进程退出/热重载前 flush（`flushLifecycle`），保证审计链不丢。
 *   语义等价性：内存环形 == 文件尾部 300 条（字段与顺序不变）。
 *
 * ── 生命周期四阶段判定的单一事实源 ──
 *   `STAGE_EVENTS` 把「阶段」映射到「可判定其完成的事件名」。一个阶段允许多种事件来源
 *   （如 `server-start` 接受 listen / listen-probe / adopt），因为启动路径有三条。
 */
import { appendFileSync, mkdirSync, writeFileSync, openSync, closeSync, readSync, fstatSync, renameSync, existsSync, unlinkSync } from 'node:fs'
import { CAPABILITIES } from '../shared/manifest.js'

/** 环形容量（对外承诺：`/api/lifecycle` 最多返回这么多条） */
const RING_MAX = 300
/** 刷盘节流窗口（ms）——实测 2s 足以让攒批生效，同时保证崩溃时最多丢 2s 事件 */
const FLUSH_MS = 2000
/** 每多少次追加做一次「文件裁剪」（读整文件只在此时发生） */
const TRIM_EVERY = 100

/** 当前代的数据根与日志文件路径（换根时由 `configureLifecycleLog` 重设） */
let dataDir = ''
let lifecycleFile = ''

/**
 * 换根 / 首次装配时设置落盘位置。
 *
 * 为什么是可变配置而不是构造参数：本模块被 http.ts 的域装配与 host 生命周期**两处**
 * 调用，而这两处都在 `DATA_DIR` 解析之后才就绪。用一次性 configure 保持
 * 「模块加载不读盘」的纪律（AGENTS.md §2.6：禁止模块加载期硬编码路径）。
 */
export function configureLifecycleLog(dir: string, file: string): void {
  cancelScheduledFlush()
  dataDir = dir
  lifecycleFile = file
  appendsSinceTrim = 0
}

const lifecycleMem: any[] = []
let lifecycleDirty = 0
let lifecycleLastFlush = 0
let appendsSinceTrim = 0
let scheduledFlush: ReturnType<typeof setTimeout> | null = null

function cancelScheduledFlush(): void {
  if (!scheduledFlush) return
  try { clearTimeout(scheduledFlush) } catch { /* 已触发 */ }
  scheduledFlush = null
}

/**
 * 从文件尾部读取最多 maxLines 行完整文本（64KB 反向分块）。
 * 不把头部截断误当尾部；UTF-8 在整段 Buffer 上一次性解码，避免多字节字符被块边界切坏。
 */
function readTailLines(file: string, maxLines: number): string[] {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    if (!size) return []
    const chunk = 64 * 1024
    let pos = size
    let newlines = 0
    const bufs: Buffer[] = []
    while (pos > 0 && newlines <= maxLines) {
      const len = Math.min(chunk, pos)
      const buf = Buffer.allocUnsafe(len)
      const got = readSync(fd, buf, 0, len, pos - len)
      if (got <= 0) break
      bufs.unshift(buf.subarray(0, got))
      pos -= got
      for (let i = 0; i < got; i++) if (buf[i] === 10) newlines++
    }
    let lines = Buffer.concat(bufs).toString('utf8').split('\n').filter(Boolean)
    // 从中间截入时首行可能是半行：pos>0 表示前面还有字节，丢弃首个不完整行。
    if (pos > 0 && lines.length) lines = lines.slice(1)
    return lines.slice(-maxLines)
  } catch { return [] } finally { try { if (fd !== null) closeSync(fd) } catch { /* 已关闭 */ } }
}

/** 原子裁剪生命周期日志：仅保留最新 RING_MAX 条可解析 JSON，不把坏哨兵写回。 */
function trimLifecycleFile(): void {
  if (!lifecycleFile) return
  const lines = readTailLines(lifecycleFile, RING_MAX * 4)
  const valid: string[] = []
  for (const line of lines) {
    try { JSON.parse(line); valid.push(line) } catch { /* 单行损坏：跳过，不写回坏行 */ }
  }
  if (valid.length <= RING_MAX) return
  const tmp = lifecycleFile + '.tmp-trim-' + process.pid + '-' + Date.now().toString(36)
  try {
    writeFileSync(tmp, valid.slice(-RING_MAX).join('\n') + '\n')
    renameSync(tmp, lifecycleFile)
  } catch {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 清理失败不影响主流程 */ }
  }
}

export function flushLifecycle(force = false): void {
  try {
    const now = Date.now()
    if (!lifecycleDirty) return
    if (!lifecycleFile) return          // 未 configure（单测/独立构造）→ 不落盘，不报错
    if (!force && now - lifecycleLastFlush < FLUSH_MS) {
      // 节流不是丢弃：没有后续事件时也必须补写尾批（只留一个非阻塞 timer，卸载/测试不悬挂）。
      if (!scheduledFlush) {
        scheduledFlush = setTimeout(() => {
          scheduledFlush = null
          flushLifecycle(false)
        }, Math.max(1, FLUSH_MS - (now - lifecycleLastFlush)))
        ;(scheduledFlush as any).unref?.()
      }
      return
    }
    cancelScheduledFlush()
    if (dataDir) mkdirSync(dataDir, { recursive: true })
    const batch = lifecycleMem.slice(-Math.min(lifecycleDirty, lifecycleMem.length))
    appendFileSync(lifecycleFile, batch.map(e => JSON.stringify(e)).join('\n') + '\n')
    lifecycleDirty = 0
    lifecycleLastFlush = now
    appendsSinceTrim++
    // 裁剪节流：每 100 次追加做一次（读文件也只在这里发生）
    if (appendsSinceTrim >= TRIM_EVERY) {
      appendsSinceTrim = 0
      trimLifecycleFile()
    }
  } catch { /* 日志失败不影响业务 */ }
}

/** 记录一条生命周期事件（同步入内存环形，刷盘受节流约束） */
export function logLifecycle(event: any, data = {}): void {
  try {
    lifecycleMem.push({ ts: new Date().toISOString(), event, ...data })
    if (lifecycleMem.length > RING_MAX * 2) lifecycleMem.splice(0, lifecycleMem.length - RING_MAX * 2)
    lifecycleDirty++
    flushLifecycle(false)
  } catch { /* 日志失败不影响业务 */ }
}

/**
 * 读取生命周期环形日志（最多 limit 条，按时间升序）。
 * 单行损坏（半行写入/进程被杀）只丢该行，绝不影响端点可用性。
 */
export function readLifecycleEvents(limit = 50): any[] {
  try {
    // 内存优先（读路径零文件 IO）；内存为空（冷启动首读）才回落文件
    if (lifecycleMem.length) return lifecycleMem.slice(-limit)
    if (!lifecycleFile) return []
    const list: any[] = []
    for (const line of readTailLines(lifecycleFile, RING_MAX)) {
      if (!line.trim()) continue
      try { list.push(JSON.parse(line)) } catch { /* 单行损坏：跳过 */ }
    }
    // 回读时把文件内容灌入内存环形，后续读就不再碰文件
    if (list.length) {
      lifecycleMem.push(...list.slice(-RING_MAX))
      if (lifecycleMem.length > RING_MAX) lifecycleMem.splice(0, lifecycleMem.length - RING_MAX)
    }
    return list.slice(-limit)
  } catch { return [] }
}

/** 阶段 → 可判定其完成的生命周期事件名（一个阶段允许多种事件来源） */
const STAGE_EVENTS: Record<string, string[]> = {
  load: ['load', 'plugin-load'],
  apply: ['apply', 'plugin-apply'],
  'server-start': ['server-listen', 'server-listen-probe', 'server-adopt'],
  'tools-register': ['tools-register', 'tool-register'],
  'runtime-publish': ['runtime-publish', 'server-listen'],
  serve: ['serve', 'server-adopt'],
  cleanup: ['cleanup', 'plugin-cleanup'],
}

/**
 * 合成生命周期视图：`{stages, events, current, bootMs}`。
 * - stage 状态：最近一个已发生的阶段为 current，其前 done、其后 pending；
 * - `at` 取该阶段**最近一次**事件时间戳；
 * - `events` 最近 50 条，按时间**倒序**（最新在前，面板时间线直接渲染）。
 */
export function lifecycleSnapshot(): any {
  const history = readLifecycleEvents(50)
  // 阶段状态是本代的现态，不是最后 50 条事件的永久累积：重挂后仍有上一代 cleanup，
  // 不能把它误报为当前阶段。全量历史保留在 events 供面板回看。
  let generationStart = -1
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]?.event === 'plugin-apply' || history[i]?.event === 'plugin-load') { generationStart = i; break }
  }
  const events = generationStart >= 0 ? history.slice(generationStart) : history
  const at: Record<string, string> = {}
  for (const ev of events) {
    const name = ev && ev.event
    if (!name || !ev.ts) continue
    for (const [stage, names] of Object.entries(STAGE_EVENTS)) {
      if (names.indexOf(name) >= 0) at[stage] = ev.ts // 升序 → 最后写入者即最近一次
    }
  }
  const stages: any[] = CAPABILITIES.lifecycle.map((s: any) => {
    const item: any = { stage: s.stage, desc: s.desc, state: 'pending' }
    if (at[s.stage]) item.at = at[s.stage]
    return item
  })
  let currentIdx = -1
  stages.forEach((s, i) => { if (at[s.stage]) currentIdx = i })
  if (currentIdx < 0) {
    // 无任何日志（首次启动前）：以加载阶段为当前态，避免出现「全是 pending」
    if (stages.length) stages[0].state = 'current'
    return { stages, events: history.slice().reverse(), current: stages.length ? stages[0].stage : null }
  }
  stages.forEach((s, i) => {
    s.state = i < currentIdx ? 'done' : i === currentIdx ? 'current' : 'pending'
  })
  /**
   * 生命周期量化：给每阶段补「从启动到该阶段最近一次事件的耗时」。
   * 口径说明：lifecycle.jsonl 只记事件时间戳，无显式 duration——这里用
   * 「阶段 at − 进程首事件 ts」得到自启动起的累计耗时（cumMs），白盒时间线把它渲染为
   * 「启动后 X ms 到达此阶段」的量化徽章。字段可选：无时间戳 → 不带 cumMs，UI 降级。
   */
  const firstTs = events.length && events[0] && events[0].ts
    ? Date.parse(events[0].ts) : NaN
  for (const s of stages) {
    if (s.at && !isNaN(firstTs)) {
      const t = Date.parse(s.at)
      if (!isNaN(t) && t >= firstTs) s.cumMs = Math.max(0, t - firstTs)
    }
  }
  // 最近一次重启（最新 server-listen/server-adopt 事件）距首事件的启动耗时，供面板头部展示
  let bootMs: number | null = null
  const firstTsOk = typeof firstTs === 'number' && isFinite(firstTs)
  if (firstTsOk) {
    const bootEv = events.filter((e: any) => e && (e.event === 'server-listen' || e.event === 'server-adopt' || e.event === 'server-listen-probe'))
    if (bootEv.length) {
      const last = bootEv[bootEv.length - 1]
      const t0 = firstTs as number, t1 = Date.parse(String(last.ts))
      if (!isNaN(t1) && t1 >= t0) bootMs = Math.max(0, t1 - t0)
    }
  }
  return { stages, events: history.slice().reverse(), current: stages[currentIdx].stage, bootMs }
}

/** 供测试与白盒观测：当前内存环形长度（不触发文件 IO） */
export function lifecycleRingSize(): number {
  return lifecycleMem.length
}
