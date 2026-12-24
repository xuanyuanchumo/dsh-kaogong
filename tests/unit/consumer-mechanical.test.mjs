/**
 * tests/unit/consumer-mechanical.test.mjs —— consumers 与真实调用点的机械对账（BL-API-24）
 *
 * ── 为什么需要这个文件 ──
 * 审计反复报「consumers 声明与真实消费方不符」，但每次都**判不准**：
 *   · 首轮报「27 处不符」——用完整路径 `/api/topics` 扫客户端，
 *     而客户端实际写法是相对路径 `api('/topics')` → 全部误判；
 *   · 我第一版修正后报「0 处」——动态前缀规则太宽，`/api/pool/anything` 因为
 *     「存在同首段拼接」也被判成有调用 → 判据恒真、结论不可信；
 *   · 收紧到「只承认源码里**真实出现**的字面前缀」后，才得到可信的 **9 处**。
 *
 * 那 9 处分两类，都不是「漏写」而是「写错了方向」：
 *   A. **被服务端内嵌**（`server:embedded`）：`pool/health` 的快照嵌在 `/pool/status` 里、
 *      `repos/job(s)` 嵌在 `/repos` 里、`pool/relations` 嵌在 `/pool/question` 里——
 *      数据确实到了用户眼前，但没人**直接调**这些端点。
 *   B. **真无消费方**（`client:unused`）：`tuxing/q`、`pool/analysis-versions`、
 *      `pool/graph`。（BL-API-25 起 `search/unified` 与 `search/providers`
 *      已由「知识检索 · 跨源聚合」档消费，声明改为 `ui:search`——
 *      这正是本守护要暴露的那类漂移：**修好之后必须同步改声明**，
 *      否则对账仍把它们算作「无人消费」的孤儿。）
 *      继续标 `ui:*` 会让能力面板显示「有人用」的假绿。
 *
 * ── 本文件锁什么 ──
 *   A. `ui:` 声明的端点必须在客户端**真有调用点**（识别三种拼法）
 *   B. `tool:` 声明的端点必须在 host **真有调用点**
 *   C. 判据自证：假端点必须判无（防恒真）
 *   D. `server:` / `client:unused` 必须是显式声明的，不能靠漏写混过去
 *
 * 运行：npx vitest run tests/unit/consumer-mechanical.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CAPABILITIES } from '../../dist/shared/manifest.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

const collect = (dir) => {
  const out = []
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) walk(p)
      else if (/\.(tsx?|jsx?)$/.test(f.name)) out.push(p)
    }
  }
  walk(path.join(REPO, dir))
  return out
}
const perFile = (dir) => {
  const m = new Map()
  for (const f of collect(dir)) m.set(path.relative(REPO, f).replace(/\\/g, '/'), fs.readFileSync(f, 'utf8'))
  return m
}
const clientMap = perFile('src/client')
const hostMap = perFile('src/host')

/**
 * 源码里「真实出现的路径字面前缀」。
 *
 * 只认这三种形态（都是实际存在的写法）：
 *   ① `api('/x/y?…')` 或 `api("/x/y")` —— 相对路径字面量
 *   ② `` api(`/x/y${…}`) `` —— 模板字符串静态前缀
 *   ③ `'/x/y/' + z`        —— 尾随拼接
 * **不做**「同首段即算命中」的宽松推断——那会让判据恒真（首版踩过）。
 */
function pathPrefixes(src) {
  const out = new Set()
  for (const m of src.matchAll(/['"`](\/[a-z0-9\-\/_]+)['"`?&`]/gi)) out.add(m[1])
  for (const m of src.matchAll(/['"`](\/[a-z0-9\-\/_]*?)\$\{/gi)) if (m[1].length > 1) out.add(m[1])
  for (const m of src.matchAll(/['"`](\/[a-z0-9\-\/_]+)['"`]\s*\+/gi)) out.add(m[1])
  return out
}

function calledIn(map, epPath) {
  const rel = epPath.replace(/^\/api/, '')
  const esc = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [, src] of map) {
    if (src.includes(epPath)) return 'full'
    if (new RegExp("['\"`]" + esc + "['\"`?&]").test(src)) return 'rel'
    if (pathPrefixes(src).has(rel)) return 'prefix'
  }
  return null
}

test('MECH-01 判据自证：真实端点必须判有、假端点必须判无', () => {
  // ① 真实端点（三种拼法各取一例）
  for (const p of ['/api/pool/status', '/api/topics', '/api/essay/list', '/api/tuxing/list']) {
    expect(calledIn(clientMap, p), '真实端点被判无: ' + p).toBeTruthy()
  }
  // ② 假端点：判据不能恒真
  for (const p of ['/api/zzz-not-exist', '/api/pool/zzz-fake', '/api/paper/fake-endpoint']) {
    expect(calledIn(clientMap, p), '假端点被误判为有调用（判据过宽）: ' + p).toBeFalsy()
  }
})

test('MECH-02 ui: 声明的端点必须在客户端真有调用点', () => {
  const offenders = []
  for (const ep of CAPABILITIES.endpoints || []) {
    const ui = (ep.consumers || []).filter(c => String(c).startsWith('ui:'))
    if (!ui.length) continue
    if (!calledIn(clientMap, ep.path)) offenders.push(ep.path + ' ← ' + ui.join(','))
  }
  expect(offenders, '声明 ui: 但客户端无调用点（应改 server:embedded 或 client:unused）:\n' + offenders.join('\n')).toEqual([])
})

test('MECH-03 tool: 声明的端点必须在 host 真有调用点', () => {
  const offenders = []
  for (const ep of CAPABILITIES.endpoints || []) {
    const t = (ep.consumers || []).filter(c => String(c).startsWith('tool:'))
    if (!t.length) continue
    if (!calledIn(hostMap, ep.path)) offenders.push(ep.path + ' ← ' + t.join(','))
  }
  expect(offenders, '声明 tool: 但 host 无调用点:\n' + offenders.join('\n')).toEqual([])
})

test('MECH-04 server:embedded 与 client:unused 必须显式声明且带说明', () => {
  const embedded = []
  const unused = []
  for (const ep of CAPABILITIES.endpoints || []) {
    const cs = (ep.consumers || []).map(String)
    if (cs.includes('server:embedded')) embedded.push(ep)
    if (cs.includes('client:unused')) unused.push(ep)
  }
  /**
   * 为什么要求「必须存在」：这两类如果不存在，说明要么真的没人用却标了 ui:（假绿），
   * 要么判据退化了。已知现实中至少各有一批。
   */
  expect(embedded.length, '未发现 server:embedded 端点（可能又回退成假绿声明）').toBeGreaterThan(0)
  expect(unused.length, '未发现 client:unused 端点（可能又回退成假绿声明）').toBeGreaterThan(0)
  // 每一条都必须有说明，写清「为什么不直接调」
  for (const ep of [...embedded, ...unused]) {
    expect(String(ep.desc || '').length, ep.path + ' 缺 desc（为何无直接调用方）').toBeGreaterThan(10)
  }
})

test('MECH-05 反向：client 调了但 manifest 未声明 = 影子端点', () => {
  const declared = new Set((CAPABILITIES.endpoints || []).map(e => e.path))
  const shadow = []
  for (const [file, src] of clientMap) {
    for (const m of src.matchAll(/api\(\s*'(\/[a-z0-9\-\/]+)/gi)) {
      const p = '/api' + m[1]
      if (!declared.has(p)) shadow.push(p + '  (' + file + ')')
    }
  }
  expect([...new Set(shadow)], '客户端调用了未声明的端点（对账会漏）:\n' + shadow.slice(0, 10).join('\n')).toEqual([])
})
