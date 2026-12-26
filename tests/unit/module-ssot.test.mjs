/**
 * tests/unit/module-ssot.test.mjs — 行测六模块单一事实源（cycle-73 · BL-API-13）
 *
 * ── 收敛前的真实缺陷 ──
 *   「六大模块」在六个地方各写一份字面量，且**顺序不一致**：
 *     adapters/repoData · server/planSchedule · server/poolTopics · server/ws
 *     · shared/manifest · client/views/study-view
 *   直接后果（不是理论风险）：
 *     ① 客户端不能 import `repoData.ts`（引 node:fs）→ 只能手抄；
 *     ② 手抄那份顺序是「判断推理优先」，服务端是「政治理论优先」
 *        → **练习页模块卡顺序与统计面板/排程长期不一致**（用户可见）；
 *     ③ 新增/改名模块必漏几处（v1.8 遥测假阳性 / cycle-22「漏声明」同族）。
 *
 * ── 本文件锁什么 ──
 *   A. 事实源本身的形状与顺序语义
 *   B. 六个消费方**全部**从事实源派生（禁任何一处再手写模块名数组）
 *   C. 「未分类」的语义边界（是收敛桶，不是要学习的模块）
 *
 * 运行：npx vitest run tests/unit/module-ssot.test.mjs
 */
import { test, expect } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  XINGCE_MODULE_NAMES, XINGCE_MODULE_SET, UNCLASSIFIED_MODULE,
  normalizeModuleName, isXingceModule, xingceModules,
} from '../../dist/shared/modules.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
/** 剥注释再判（本项目注释会引用缺陷原文，不剥会对注释假红） */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/** 六个曾各自手写模块清单的文件（收敛点清单） */
const CONSUMERS = [
  'src/adapters/repoData.ts',
  'src/server/planSchedule.ts',
  'src/server/poolTopics.ts',
  'src/server/ws.ts',
  'src/shared/manifest.ts',
  'src/client/views/study-view.tsx',
]

/* ══ A. 事实源形状 ══ */

test('MODULE-SSOT-01 六模块按考纲顺序固化，且为只读常量', () => {
  expect([...XINGCE_MODULE_NAMES]).toEqual([
    '政治理论', '常识判断', '言语理解与表达', '数量关系', '判断推理', '资料分析',
  ])
  // 顺序即展示顺序：xingceModules() 必须原序返回，不得 sort/重排
  expect(xingceModules()).toEqual([...XINGCE_MODULE_NAMES])
  // 返回副本：调用方 push/splice 不得污染事实源
  const a = xingceModules()
  a.push('注入的假模块')
  expect(xingceModules().length, 'xingceModules 返回了共享引用（可被外部篡改）').toBe(6)
})

test('MODULE-SSOT-02 归一函数：合法名原样、脏名收敛为「未分类」、含白名单判定', () => {
  for (const m of XINGCE_MODULE_NAMES) {
    expect(normalizeModuleName(m)).toBe(m)
    expect(isXingceModule(m)).toBe(true)
  }
  // 脏名（历史生产库真实出现过 'x'）
  for (const bad of ['x', '随便什么', '', null, undefined, '  ']) {
    expect(normalizeModuleName(bad), '脏名未收敛: ' + String(bad)).toBe(UNCLASSIFIED_MODULE)
  }
  /**
   * 首尾空格是**格式噪声不是脏名**：`trim` 后命中合法名就该收敛为合法名。
   * 把 `'判断推理 '` 塞进「脏名」列表会让模块名因为一串空格被归进「未分类」桶——
   * 那是把「用户答题记录」误判成「垃圾数据」，属于过度清洗（会丢真实分类）。
   */
  expect(normalizeModuleName('  资料分析  ')).toBe('资料分析')
  expect(normalizeModuleName('判断推理 ')).toBe('判断推理')
  expect(normalizeModuleName('\t言语理解与表达\n')).toBe('言语理解与表达')
  // 「未分类」本身是合法 byModule 键（计数守恒要求它可被写入）
  expect(isXingceModule(UNCLASSIFIED_MODULE)).toBe(true)
  expect(XINGCE_MODULE_SET.size).toBe(7)
})

test('MODULE-SSOT-03「未分类」不进考纲模块列表（是收敛桶不是学习模块）', () => {
  // 练习页模块选择卡 / 排程模块列表都消费 xingceModules()——
  // 若把「未分类」混进去，用户会看到一个叫「未分类」的模块去点，语义荒谬
  expect(xingceModules()).not.toContain(UNCLASSIFIED_MODULE)
  expect([...XINGCE_MODULE_NAMES]).not.toContain(UNCLASSIFIED_MODULE)
  // 但它必须在白名单集合里（否则读取侧归一后又成脏键，无限收敛）
  expect(XINGCE_MODULE_SET.has(UNCLASSIFIED_MODULE)).toBe(true)
})

test('MODULE-SSOT-04 shared/modules 零 node:* 依赖（否则客户端 import 会把 fs 打进 bundle）', () => {
  const src = readSrc('src/shared/modules.ts')
  expect(/from ['"]node:/.test(src), 'shared/modules 引入了 node:* 模块（客户端不可用）').toBe(false)
  expect(/require\(/.test(src), 'shared/modules 使用了 require').toBe(false)
  // 与 kernel 同属 L4：禁一切 IO
  expect(/readFileSync|writeFileSync|readdirSync|existsSync|statSync|createHash/.test(src),
    'shared/modules 含 IO 调用（应只放纯常量/纯函数）').toBe(false)
})

/* ══ B. 六个消费方全部从事实源派生 ══ */

test('MODULE-SSOT-05 六个消费方全部 import 共享事实源（禁手抄第二份）', () => {
  for (const f of CONSUMERS) {
    const src = stripComments(readSrc(f))
    expect(/from '\.\.\/shared\/modules\.js'|from '\.\/modules\.js'|from '\.\.\/\.\.\/shared\/modules\.js'/.test(src),
      f + ' 未从 shared/modules 导入（可能还在手写模块清单）').toBe(true)
  }
})

test('MODULE-SSOT-06 负向守卫：任何消费方不得再出现「模块名字面量数组」', () => {
  /**
   * 缺陷形态的精确正则：连续出现 **3 个及以上**考纲模块名（用逗号分隔）即视为
   * 「又写了一份清单」。单个模块名出现在业务文案/提示语里是合法的
   * （如 `'模块：政治理论/常识判断/…'` 这种 schema 描述也算——见下条豁免），
   * 故判据取「数组形态」而非「出现过模块名」。
   */
  const ARRAY_FORM = /\[[^\]]*(?:'政治理论'|'常识判断'|'言语理解与表达'|'数量关系'|'判断推理'|'资料分析')[^\]]*(?:,)[^\]]*(?:'政治理论'|'常识判断'|'言语理解与表达'|'数量关系'|'判断推理'|'资料分析')[^\]]*,/
  for (const f of CONSUMERS) {
    const src = stripComments(readSrc(f))
    expect(ARRAY_FORM.test(src), f + ' 又手写了一份模块名数组（应改从 shared/modules 派生）').toBe(false)
  }
})

test('MODULE-SSOT-07 客户端与服务端模块顺序一致（修复「练习页 vs 统计页顺序不一致」）', () => {
  // 客户端：练习页模块卡直接 map xingceModules()
  const view = stripComments(readSrc('src/client/views/study-view.tsx'))
  expect(view.includes('const MODULES = xingceModules()'), '练习页未从事实源派生模块列表').toBe(true)
  // 服务端排程同样派生
  const plan = stripComments(readSrc('src/server/planSchedule.ts'))
  expect(plan.includes('const allModules = xingceModules()'), '排程未从事实源派生模块列表').toBe(true)
  // manifest 能力声明同源（文档 facts 与对账都读它）
  const manifest = stripComments(readSrc('src/shared/manifest.ts'))
  /**
   * ⚠️ 不能用 `includes('modules: xingceModules()')` 后就收工——`manifest.ts` 里有**两处**
   * `modules:`：`CAPABILITIES.modules`（模块清单）与 `HUASHENG13_META.modules`
   * （语料结构，每项是 {id,label,docs} 对象）。断言必须锚定到 CAPABILITIES 那一处，
   * 否则要么假绿（改错地方也能过），要么像本测试首版那样被第一处命中而误判。
   *
   * ⚠️ 也不能「从 CAPABILITIES 切到 HUASHENG13_META」作段边界：两个锚点之间的注释块
   * 会被 `stripComments` 整体删掉，`HUASHENG13_META` 字样就在那些注释里 → 结束锚点消失
   * （本测试第二版实测 indexOf 返回 -1，段变成空串而假红）。正解 = 在**剥注释之前**
   * 取原始文本的段边界，再对该段剥注释。
   */
  const rawManifest = readSrc('src/shared/manifest.ts')
  const capStart = rawManifest.indexOf('CAPABILITIES = {')
  expect(capStart, '找不到 CAPABILITIES 定义（manifest 结构变了？）').toBeGreaterThan(-1)
  const capSeg = stripComments(rawManifest.slice(capStart, rawManifest.indexOf('HUASHENG13_META')))
  expect(capSeg.includes('modules: xingceModules()'),
    'CAPABILITIES.modules 未从事实源派生').toBe(true)
  // 反向：CAPABILITIES 段内不得再出现模块名字面量
  expect(/'(政治理论|常识判断|言语理解与表达|数量关系|判断推理|资料分析)'/.test(capSeg),
    'CAPABILITIES 段内仍有模块名字面量（已手抄一份）').toBe(false)
})

test('MODULE-SSOT-08 写入侧与读取侧共用同一个归一函数（消除双白名单）', () => {
  const http = stripComments(readFamily('http'))
  const ws = stripComments(readSrc('src/server/ws.ts'))
  // 写入侧（/api/check）：必须调 normalizeModuleName，禁再用 adapter 表当白名单
  expect(http.includes('const qModule = normalizeModuleName(q.module)'),
    '判分写入侧未用统一归一函数').toBe(true)
  expect(/\(XINGCE_MODULES as any\)\[q\.module\]/.test(http),
    '判分写入侧仍在用 adapter 目录表当模块白名单（双白名单复辟）').toBe(false)
  // 读取侧（历史脏键归一）：白名单必须是同一个 Set，禁手写 new Set([...])
  expect(ws.includes('const MODULE_WHITELIST = XINGCE_MODULE_SET'),
    '读取侧白名单不是共享 Set（双白名单复辟）').toBe(true)
  expect(/new Set\(\[[^\]]*'政治理论'/.test(ws), '读取侧又手写了 new Set 白名单').toBe(false)
  // 归一动作本身也走同一函数
  expect(ws.includes('const dst = normalizeModuleName(k)'), '读取侧归一未走统一函数').toBe(true)
})

test('MODULE-SSOT-09 adapter 目录映射由模块名派生（不再各自写死两套顺序）', () => {
  const repo = stripComments(readSrc('src/adapters/repoData.ts'))
  // XINGCE_MODULES 现在由 XINGCE_MODULE_NAMES 派生
  expect(repo.includes('XINGCE_MODULE_NAMES.map('), 'adapter 目录映射未从事实源派生').toBe(true)
  // 负向：adapter 里不得再出现整块手写映射（'01-政治理论' 这类字面量只应出现在派生表达式里）
  expect(/['"]01-政治理论['"]/.test(repo), 'adapter 又写死了目录名字面量（应派生）').toBe(false)
})

test('MODULE-SSOT-10 bundler 白名单收编 shared/modules 且不引入 fs', () => {
  const bundler = readSrc('scripts/bundle-client.mjs')
  /**
   * ⚠️ 不锚定整行字面量：白名单随能力增长（cycle-73 加 modules、cycle-74 加 media），
   * 锚定整行会让每次收编都假红（`SMOKE-KERNEL-07` 已因此修过一次）。
   * 守卫意图是「modules 必须在白名单里」，不是「白名单只能有它」——改为解析数组。
   */
  const m = bundler.match(/const EXTRA_MODULES = \[([^\]]*)\]/)
  expect(!!m, 'bundler 白名单缺失').toBe(true)
  const extra = m[1].split(',').map(x => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  expect(extra.includes('shared/modules'), 'bundler 白名单未收编 shared/modules（客户端 import 会解析失败）').toBe(true)
  // 收编纪律：进白名单的模块必须零 node:* 依赖（否则 fs 进浏览器 bundle）
  const mod = readSrc('src/shared/modules.ts')
  expect(/from ['"]node:/.test(mod)).toBe(false)
  /**
   * 反向守卫：白名单里的**每一个** shared 模块都必须零 node:* 依赖。
   * 这比逐个模块写断言更持久——将来往白名单加模块时本条自动覆盖新成员。
   */
  for (const id of extra.filter(x => x.startsWith('shared/'))) {
    const src = readSrc('src/' + id + '.ts')
    expect(/from ['"]node:/.test(src), id + ' 含 node:* 依赖却进了客户端白名单（fs 会进 bundle）').toBe(false)
    expect(/require\(/.test(src), id + ' 使用了 require（combo 环境不保证可用）').toBe(false)
  }
})
