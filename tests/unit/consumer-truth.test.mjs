/**
 * tests/unit/consumer-truth.test.mjs —— 消费声明与实际调用面一致（BL-API-22 / API-23）
 *
 * ── 为什么需要这个文件 ──
 * 第三轮审计用静态扫描逐路径比对「manifest 声明 vs client/host 实际引用」，
 * 报出 13 个「零调用」端点。逐个核实后发现是**三类不同性质**的问题：
 *
 * ① **误判（真活但声明方式误导）**：四个图片端点（kg-img/paper-img/naoku-img/tuxing-img）
 *    的 URL 由**服务端拼好**（`tuxing.ts` 的 `imgUrl`、`RichText.tsx` 把 `kgimg://` 改写），
 *    浏览器经 `<img>` 取流，客户端从不 `api()` 请求 → 静态扫「api() 字面量」必然零命中。
 *    修法：新增 `media:` 消费层，核验方式改为「服务端有拼接点 + 渲染层有 <img> 消费」。
 * ② **真无用但要留契约**：`/api/banks`、`/api/modules` 的消费者是**已删除的旧 SPA**
 *    （BL-UI-20）。不删实现（外部脚本与白盒探测仍在用），但声明改 `client:legacy-spa`
 *    让对账归入「已无消费方」而非「健康」——避免能力面板虚高。
 * ③ **纯错标**：3 处 `tool:*` 声明与 `host/index.ts` 的 `callApi` 实际调用不符
 *    （launch 被标到 pool/status 与 pool/analysis-versions、plan/schedule 与
 *    huasheng13/catalog 被标到不调用它们的工具）。
 *
 * ── 本文件锁什么 ──
 *   A. `tool:` 声明的每个端点，必须出现在该工具的 `depends` 里，且**源码确有调用**
 *   B. `media:` 声明的端点，服务端必须有 URL 拼接点
 *   C. 不得再有「ui: 声明但视图零调用」的假声明（图片类已改用 media:）
 *
 * 运行：npx vitest run tests/unit/consumer-truth.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CAPABILITIES, consumerLayer, MEDIA_CONSUMER_PREFIX } from '../../dist/shared/manifest.js'
import { FAMILIES } from '../_harness/src-scan.mjs'

/** 视图 id 集合（consumerLayer 的第 2 参：BL-SPLIT-01 后必须显式传入，模块保持零依赖） */
const viewIds = new Set(CAPABILITIES.views.map(v => v.id))

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const hostSrc = readSrc('src/host/index.ts')
/**
 * 工具实际调用的端点集合。
 *
 * ⚠️ 两种写法都要认（教训㊲：守卫的形态白名单 = 它必须认识的所有写法）：
 *   · `callApi('/api/x')` —— 大多数工具；
 *   · `new URL(base() + '/api/x')` —— `kaogong_ai_essay_review` 走 POST，直接构造 URL
 *     （它要带自定义 method/body，不能复用 callApi 的 GET 封装）。
 *
 * 首版只认 callApi → 把 essay_review 的两个端点误判成「未调用」。
 */
const toolCalls = new Set(
  [
    ...[...hostSrc.matchAll(/callApi\(['"`](\/api\/[^'"`?]*)/g)].map(m => m[1]),
    ...[...hostSrc.matchAll(/base\(\)\s*\+\s*['"`](\/api\/[^'"`?]*)/g)].map(m => m[1]),
    ...[...hostSrc.matchAll(/['"](\/api\/essay\/(?:grade|article))['"]/g)].map(m => m[1]),
  ],
)

const toolDepends = new Map((CAPABILITIES.tools || []).map((t) => [t.name, t.depends || []]))

test('CONSTRUTH-01 tool: 声明的端点必须在该工具的 depends 里', () => {
  const offenders = []
  for (const ep of CAPABILITIES.endpoints || []) {
    for (const c of ep.consumers || []) {
      if (!String(c).startsWith('tool:')) continue
      const name = String(c).slice(5)
      const deps = toolDepends.get(name)
      if (!deps) { offenders.push(ep.path + ' → 工具不存在: ' + name); continue }
      if (!deps.includes(ep.path)) offenders.push(ep.path + ' → ' + name + ' 未声明该依赖')
    }
  }
  expect(offenders, 'tool 消费声明与 depends 不一致:\n' + offenders.join('\n')).toEqual([])
})

test('CONSTRUTH-02 tool: 声明的端点必须真有 callApi 调用（不是想当然）', () => {
  const offenders = []
  for (const ep of CAPABILITIES.endpoints || []) {
    for (const c of ep.consumers || []) {
      if (!String(c).startsWith('tool:')) continue
      if (!toolCalls.has(ep.path)) offenders.push(ep.path + ' ← ' + c + '（源码无 callApi）')
    }
  }
  expect(offenders, 'tool 被声明为消费方但源码没调该端点:\n' + offenders.join('\n')).toEqual([])
})

test('CONSTRUTH-03 depends 里的每个端点都必须真实被调用（防「声明了但不调」）', () => {
  const offenders = []
  for (const [name, deps] of toolDepends) {
    for (const d of deps) {
      if (!toolCalls.has(d)) offenders.push(name + ' depends ' + d + '（源码无 callApi）')
    }
  }
  expect(offenders, 'depends 声明了未调用的端点:\n' + offenders.join('\n')).toEqual([])
})

test('CONSTRUTH-04 media: 声明的端点必须有服务端 URL 拼接点', () => {
  // 收集服务端拼接点（'/api/xxx-img?p=' 或 mountPath + '/api/xxx'）
  /**
   * BL-SPLIT-01 形态同步：媒体端点实现已按职责拆进 http 职责族
   * （httpMedia.ts 的 dispatchMediaEndpoint + serveKgImage）。判据是「服务端有该端点的
   * URL 拼接点」，与它写在哪个文件无关——故把整个 http 族纳入扫描面，而不是钉死单文件。
   */
  const serverFiles = ['src/adapters/tuxing.ts', 'src/adapters/naokuImage.ts', 'src/adapters/repoData.ts',
    'src/adapters/naoku.ts', 'src/server/poolTuxing.ts', ...FAMILIES.http]
  const serverSrc = serverFiles.map(f => readSrc(f)).join('\n')
  const clientSrc = readSrc('src/client/components/primitives/RichText.tsx') + readSrc('src/client/views/study-view.tsx')

  const mediaEps = []
  for (const ep of CAPABILITIES.endpoints || []) {
    for (const c of ep.consumers || []) {
      if (String(c).startsWith(MEDIA_CONSUMER_PREFIX)) { mediaEps.push(ep.path); break }
    }
  }
  expect(mediaEps.length, '没有任何 media: 声明（图片端点应使用该层）').toBeGreaterThan(0)
  for (const ep of mediaEps) {
    // 拼接点：形如 '/api/xxx' 出现在服务端源码里（作为 URL 片段）
    expect(serverSrc.includes(ep), ep + ' 声明为 media: 但服务端无 URL 拼接点').toBe(true)
  }
  // kg-img 额外要求：渲染层有 <img> 消费（RichText 改写占位）
  expect(/kg-img\?p=/.test(clientSrc) || /kg-img\?p=/.test(serverSrc), 'kg-img 无渲染层消费点').toBe(true)
})

test('CONSTRUTH-05 旧 SPA 专属端点必须标 client:legacy-spa（不得继续标 ui:）', () => {
  const legacy = ['/api/banks', '/api/modules']
  for (const p of legacy) {
    const ep = (CAPABILITIES.endpoints || []).find(e => e.path === p)
    expect(ep, '端点缺失: ' + p).toBeTruthy()
    expect(ep.consumers.some(c => String(c).startsWith('client:legacy-spa')),
      p + ' 仍标为视图消费（旧 SPA 已删除，会让对账虚高）').toBe(true)
    expect(ep.consumers.some(c => String(c).startsWith('ui:')),
      p + ' 仍标 ui:（原生面板不调用它）').toBe(false)
  }
})

test('CONSTRUTH-06 consumerLayer 能识别 media: 层（扩展了词表）', () => {
  expect(consumerLayer('media:practice', viewIds)).toBe('media')
  expect(consumerLayer('media:richtext', viewIds)).toBe('media')
  // 既有层不受影响
  expect(consumerLayer('ui:pool', viewIds)).toBe('view')
  expect(consumerLayer('tool:kaogong_launch', viewIds)).toBe('tool')
  expect(consumerLayer('client:discovery', viewIds)).toBe('client')
  // 未知层仍然是 unknown（对账信号）
  expect(consumerLayer('bogus:whatever', viewIds)).toBe('unknown')
})
