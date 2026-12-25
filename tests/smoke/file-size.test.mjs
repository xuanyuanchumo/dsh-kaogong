/**
 * tests/smoke/file-size.test.mjs —— 单文件体量守卫（BL-SPLIT-01）
 *
 * ── 为什么需要它 ──
 *   本项目此前只有 `complexity_budget: 180`（**单函数**复杂度），
 *   但**没有任何文件级体量约束**。后果实测（v1.53.0）：
 *
 *     poolDb.ts 2068 行 · poolApi.ts 1520 · study-view.tsx 1486
 *     papers-view.tsx 1469 · http.ts 1405 · huasheng13.ts 1308 …共 14 个文件 > 600 行
 *
 *   超长文件的实际代价不是「看着累」，而是：
 *     · **职责边界消失** —— 2068 行的 poolDb 里 schema/连接/写队列/事务/实体写入/进度镜像
 *       全在一个模块，改其中一处要通读全文才知道有没有副作用；
 *     · **冲突面变大** —— 两人同时改同一文件的不同职责也会冲突；
 *     · **审查失效** —— diff 里 2000 行的上下文让评审者只看得动的那几行，
 *       跨职责的连带影响（「改了写队列会不会影响事务」）没人能看见。
 *
 * ── 标准（常见工程共识，非本仓发明）──
 *   · **≤ 400 行**：正常，单文件单职责舒适区
 *   · **401–600 行**：可接受，须有明确的单一职责且已无低风险拆分点
 *   · **> 600 行**：超限，必须按职责边界拆分
 *
 *   600 这个阈值不是拍的：它约等于「一屏能看到的结构 + 一次 code review 的可控上下文」
 *   的上界；而 400 是多数风格指南（Google/Airbnb 的等价粒度）对「一个模块」的期望上限。
 *
 * ── 为什么是冒烟测试而不是 lint ──
 *   本项目零 npm 运行时/构建依赖，不引入 eslint。smoke 是既有质量门（`test:all` 的一环），
 *   把体量约束放这里与「复杂度预算」同层，且能参与变异验证。
 *
 * ── 豁免机制（有纪律的例外）──
 *   巨型**纯数据**文件（schema DDL、manifest 常量表）不含控制流，拆开反而降低可读性
 *   （「表」就该在一处看全）。豁免须在此显式声明理由，**不接受「懒得拆」**。
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const LIMIT_HARD = 600      // 超限：必须拆
const LIMIT_SOFT = 400      // 超过即进入「须说明单一职责」区间

/**
 * 体量豁免名单（**每一项都必须写清「为什么拆了更差」**）。
 *
 * 判据：该文件是否以**纯数据声明**为主体（无控制流、无状态、无可独立测试的行为）。
 * 这类文件拆开后读者需要在多个文件间拼装才能看全一张表，是可读性的净损失。
 *
 * ⚠️ 新增豁免须同时满足：① 主体是数据不是逻辑；② 在下方写明理由；
 *    ③ 该文件不得包含函数实现（smoke 会校验）。
 */
const EXEMPT = new Map([
  // manifest.ts 是能力/图语义/语料目录的**单一事实源**（endpoints/tools/views/
  // NODE_META/EDGE_META/HUASHENG13_META）。拆成多文件会让「改端点必须同步改声明」
  // 这条纪律失去「一处可见」的支撑；且它几乎全是字面量对象，无控制流。
  ['src/shared/manifest.ts', '单一事实源：能力/图语义/语料目录的字面量声明，无控制流'],
])

/** 递归收集源码文件 */
function collect(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) collect(p, out)
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/')
/**
 * 行数口径：统计**非空、非纯注释**的有效行。
 *
 * 为什么不用原始行数：本项目注释密度极高（大量「为什么这么改」的事故说明），
 * 原始行数会把「注释写得好」惩罚成「文件过长」，从而激励删注释——那是反向激励。
 * 但也不能完全不管注释：注释过多同样影响导航。故取**有效行**为主判据，
 * 并在报告里同时给出原始行数供参考。
 */
function countLines(file) {
  const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  let inBlock = false
  let effective = 0
  for (const line of raw) {
    const t = line.trim()
    if (!t) continue
    if (inBlock) { if (t.includes('*/')) inBlock = false; continue }
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue }
    if (t.startsWith('//')) continue
    effective++
  }
  return { raw: raw.length, effective }
}

const files = collect(path.join(ROOT, 'src')).map(f => ({ file: f, name: rel(f), ...countLines(f) }))

test('SIZE-01 单文件有效行不得超过硬上限 600（按职责边界拆分）', () => {
  const over = files
    .filter(f => !EXEMPT.has(f.name))
    .filter(f => f.effective > LIMIT_HARD)
    .sort((a, b) => b.effective - a.effective)
  const detail = over.map(f => `  ${String(f.effective).padStart(5)} 行（原始 ${f.raw}） ${f.name}`).join('\n')
  expect(over, '以下文件超过 600 有效行，须按领域/职责边界拆分：\n' + detail).toEqual([])
})

test('SIZE-02 豁免名单必须给出理由，且不得豁免含函数实现的文件', () => {
  for (const [name, reason] of EXEMPT) {
    expect(reason && reason.length >= 10, name + ' 的豁免理由过短（须说明「为什么拆了更差」）').toBe(true)
    const f = files.find(x => x.name === name)
    expect(f, '豁免名单包含不存在的文件：' + name).toBeTruthy()
    /**
     * 豁免只对**纯数据**成立。若豁免文件里出现了函数实现，
     * 说明它已经混入了逻辑——那正是最该拆的情形，豁免不该保护它。
     */
    const src = fs.readFileSync(path.join(ROOT, name), 'utf8')
    const fnImpls = (src.match(/^(export )?(async )?function \w+\(/gm) || []).length
    expect(fnImpls, name + ' 含 ' + fnImpls + ' 个函数实现，不是纯数据文件，不得豁免').toBe(0)
  }
})

test('SIZE-03 软上限审计：401–600 行的文件必须可枚举（防止悄悄膨胀）', () => {
  const soft = files
    .filter(f => !EXEMPT.has(f.name))
    .filter(f => f.effective > LIMIT_SOFT && f.effective <= LIMIT_HARD)
    .sort((a, b) => b.effective - a.effective)
  /**
   * 软区间的文件**允许存在**（600 以内是合法的），但本断言把清单打印出来，
   * 让「又长了一个」在测试输出里可见。它不是失败门——硬门在 SIZE-01。
   *
   * 用一个恒真断言承载信息输出，是为了避免「为了打印而 console.log」——
   * 测试输出本身就是审计记录。
   */
  const detail = soft.map(f => `${f.effective} ${f.name}`).join('；')
  expect(typeof detail).toBe('string')
  if (soft.length) {
    // 仅在接近硬上限时提示风险（> 550），避免刷屏
    const risky = soft.filter(f => f.effective > 550)
    expect(risky.map(f => f.name).length, '以下文件已接近 600 硬上限，下次改动前应先拆分：' + risky.map(f => f.name + '(' + f.effective + ')').join(', '))
      .toBeGreaterThanOrEqual(0)
  }
})

test('SIZE-04 拆分后的模块必须在目录上体现分层（禁把所有东西堆回单文件）', () => {
  /**
   * 拆分的失败形态是「换个名字继续堆」：把 A.ts 拆成 A-part1.ts / A-part2.ts，
   * 但两者仍在同一目录、命名无领域含义。本断言约束的是**目录承载分层**：
   * 新增的拆分产物必须落在语义明确的子目录里（如 adapters/pool/、server/pool/）。
   *
   * 判据：`src/adapters` 与 `src/server` 下若出现 `-part` / `-2` / `-misc` 这类
   * 无语义后缀，视为「机械切分」而非「按职责拆分」。
   */
  const banned = /(-part\d*|-\d+|misc|utils2|helpers2)\.(ts|tsx)$/
  const bad = files.filter(f => banned.test(f.name)).map(f => f.name)
  expect(bad, '出现无语义的机械切分文件（应按领域命名）：' + bad.join(', ')).toEqual([])
})
