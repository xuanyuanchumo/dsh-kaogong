/**
 * server/planSchedule.ts — 学习计划智能排程域（cycle-30 T-027 清偿，从 ROADMAP 待办）
 *
 * 目标（T-027）：按「剩余天数 + 各模块正确率 + 错题积压」自动排程——
 * 30 天四阶段静态日历的任务侧重按学习者画像加权重排，弱点加权复用 SRS 的 1/(rate+0.15) 模型。
 *
 * 数学模型（确定性纯函数，无随机、无时钟依赖——同输入两次输出深相等）：
 *   弱度 w(m) = 1/(rate(m)+0.15)          —— SRS 同源权重（越弱越密；rate ∈ [0,1]，已作答模块≥1）
 *   错题积压 b(m) = 未掌握错题数 / 六模块未掌握总数  —— 仅合法模块入分母，未分类审计隔离
 *   综合权重 W(m) = w(m) × (1 + b(m))      —— 弱度 × 积压放大（错题多的弱模块最优先）
 *   日配额 focus(m|d) = Hamilton(W(m)/ΣW, 30) —— 最大余数整数分配，Σ=30（无作答画像时六模块均匀=1）
 *   输入健壮：count 字段须有限非负，correct≤answered；未知键/未分类/坏值不进入推荐，participation 计数可审计。
 * 排程语义：不改日历结构（阶段/天数是模板事实），只重排每日任务的「模块侧重标注 +
 * 建议题量分配」——静态计划与动态画像解耦，原计划文本不动（可解释、可回退）。
 *
 * 崩溃安全：输入形状不符一律返回 { error }（HTTP 200），绝不向路由层冒泡。
 */

import { weaknessWeight } from '../shared/kernel.js'
// cycle-73 BL-API-13：模块清单唯一事实源（此前这里手写一份字面量）
import { xingceModules, normalizeModuleName, UNCLASSIFIED_MODULE, isXingceModule } from '../shared/modules.js'
import { errFields } from '../shared/errors.js'

const entries = (o: any): Array<[string, any]> => Object.entries(o || {})
/**
 * 模块弱度：复用 kernel 弱点公式（cycle-50 收敛）——无数据模块给 rate=0 →
 * 最高弱度 1/0.15≈6.67（新模块优先接触；此先验是排程业务语义，显式保留在调用侧）。
 */
const weaknessOf = (rate: any): number => weaknessWeight(rate == null ? 0 : rate)

/**
 * 智能排程：输入 plan 结构（parsePlanStructure 输出：phases/days）+ 画像
 * （byModule: {模块: {answered, correct}}）+ wrongBook 未掌握集 → 每日侧重标注 + 题量分配。
 * @returns {schedule: [{day, title, phase, tasks, focus: [{module, weight, suggested}]}], profile}
 */
export function schedulePlan(plan: any, byModule: any, wrongBook: any[]): any {
  try {
    const days: any[] = (plan && Array.isArray(plan.days)) ? plan.days : []
    if (!days.length) return { error: '计划为空（study-plan.md 未就绪）', ...errFields('SOURCE_MISSING', '重启插件以初始化学习计划模板') }

    // ── 模块画像与综合权重 ──
    // 仅接受考纲六模块（与 /api/check、ws 的写入/读取归一同一事实源）；历史脏键/未知键
    // 归到「未分类」审计，计数不丢但不让非法键获得真实练习题量或主攻位。
    const allModules = xingceModules()
    const byModuleClean = new Map<string, { answered: number, correct: number }>()
    let malformedProfileEntries = 0
    for (const [rawName, rawStats] of entries(byModule || {})) {
      const v = rawStats && typeof rawStats === 'object' ? rawStats : {}
      const aRaw = Number(v.answered), cRaw = Number(v.correct)
      const valid = rawStats && typeof rawStats === 'object' && v.answered !== '' && v.correct !== '' &&
        Number.isFinite(aRaw) && Number.isFinite(cRaw) && aRaw >= 0 && cRaw >= 0
      if (!valid) { malformedProfileEntries++; continue }
      const answered = Math.floor(aRaw)
      const correct = Math.min(answered, Math.floor(cRaw))
      const m = normalizeModuleName(rawName)
      // 未分类和未知脏键仅进审计，不制造可分配“学习模块”。
      if (!isXingceModule(m) || m === UNCLASSIFIED_MODULE) { malformedProfileEntries++; continue }
      const prev = byModuleClean.get(m) || { answered: 0, correct: 0 }
      prev.answered += answered; prev.correct += correct
      byModuleClean.set(m, prev)
    }
    const mods = [...byModuleClean.entries()].map(([m, s]) => {
      const rate = s.answered ? s.correct / s.answered : null
      return { module: m, answered: s.answered, rate, weakness: weaknessOf(rate) }
    })
    // 错题积压：只把六模块放进权重分母；未分类保留单独审计，不让野键/历史题型抢主攻位。
    const rawOpen = new Map<string, number>()
    let openTotal = 0
    for (const w of (Array.isArray(wrongBook) ? wrongBook : [])) {
      if (!w || w.mastered) continue
      const m = normalizeModuleName(w.module)
      openTotal++
      if (isXingceModule(m) && m !== UNCLASSIFIED_MODULE) rawOpen.set(m, (rawOpen.get(m) || 0) + 1)
    }
    const trackedOpen = [...rawOpen.values()].reduce((s, n) => s + n, 0)
    // 综合权重 W = weakness × (1 + backlogShare)；没有任何有效作答画像（含只读空统计）时六模块均匀轮转。
    // 存在已作答画像时仅分配实际出现的合法模块（含零作答的合法新模块：rate=null → weaknessOf(0) 优先接触）。
    const hasProfile = mods.some(m => m.answered > 0)
    const basis: any[] = (hasProfile ? mods : allModules.map((m: string) => ({ module: m, rate: null as number | null }))).map((m: any) => {
      const valid = isXingceModule(m.module) && m.module !== UNCLASSIFIED_MODULE
      const backlog = valid ? rawOpen.get(m.module) || 0 : 0
      const share = valid && trackedOpen > 0 ? backlog / trackedOpen : 0
      const W = hasProfile ? weaknessOf(m.rate) * (1 + share) : 1
      return { module: m.module, W, rate: m.rate, backlog }
    })
    const sumW = basis.reduce((s, x) => s + x.W, 0) || 1
    // 排序：W 降序（最弱+积压最多在前）
    basis.sort((a, b) => b.W - a.W || String(a.module).localeCompare(String(b.module)))

    // ── 每日侧重：按天轮转 basis（确定性；第 d 天主攻 basis[d % basis.length]），
    //    建议题量按 W/ΣW 的归一比例（非指数 softmax）用最大余数法分到当天 30 题预算。
    //
    // cycle-34 T-34-01（修 SMOKE-SCHED-04 既有失败）：朴素 `Math.round(30*w)` 逐项舍入
    // **不保恒**——6 模块各自舍入后求和可能 29/31/32（实测 sum=31）。分配类算法必须有
    // 守恒断言，否则 UI 上「各模块建议题量之和」与「今日 30 题」自相矛盾。
    // 正解 = **最大余数法（Hamilton apportionment）**：先取整（floor），再把剩余名额
    // 按小数部分从大到小逐个 +1（并列时按 basis 既有稳定序，保证确定性）。
    // 守恒证明：Σfloor ≤ B 且 Σfloor ≥ B-n，剩余 R = B-Σfloor ∈ [0, n)，逐个 +1 后恰为 B。
    const DAILY_BUDGET = 30
    const schedule = days.map((d, i) => {
      const primary = basis[i % basis.length]
      // 最大余数法：守恒且确定性（同输入两次输出深相等——并列项按 basis 序稳定）
      const exact = basis.map(x => (DAILY_BUDGET * x.W) / sumW)
      const floors = exact.map(v => Math.floor(v))
      let remainder = DAILY_BUDGET - floors.reduce((s, v) => s + v, 0)
      // 余数分配序：按小数部分降序；并列时按 basis 原序（稳定）
      const order = exact
        .map((v, idx) => ({ idx, frac: v - Math.floor(v) }))
        .sort((a, b) => b.frac - a.frac || a.idx - b.idx)
      for (let k = 0; k < order.length && remainder > 0; k++, remainder--) floors[order[k].idx]++
      const focus = basis.map((x, xi) => ({
        module: x.module,
        weight: +(x.W / sumW).toFixed(4),
        suggested: Math.max(0, floors[xi]),
        primary: x.module === primary.module,
      })).filter(x => x.suggested > 0)
      return {
        day: d.day, title: d.title, phase: d.phase, tasks: d.tasks || [],
        focus,
        primary: primary.module,
        primaryRate: typeof primary.rate === 'number' ? Math.round(primary.rate * 100) + '%' : '新模块',
        backlog: primary.backlog,
      }
    })

    return {
      schedule,
      profile: {
        hasProfile,
        modules: basis.map(x => ({ module: x.module, rate: typeof x.rate === 'number' ? Math.round(x.rate * 100) + '%' : null, backlog: x.backlog, W: +x.W.toFixed(3) })),
        unclassifiedWrong: openTotal - trackedOpen,
        malformedProfileEntries,
        openWrong: openTotal,
        strategy: hasProfile ? '弱点×积压加权（SRS 同源 1/(rate+0.15)，错题占比放大）' : '均匀轮转（无作答画像，先广度后深度）',
      },
    }
  } catch (e: any) {
    return { error: `排程失败: ${e && e.message ? e.message : String(e)}` }
  }
}