/**
 * tests/unit/consumer-vocab.test.mjs — consumer 词表分层（cycle-79 · BL-API-17 延伸）
 *
 * ── 两处口径冲突的真相 ──
 *   外部审计按「`ui:*` 必须出现在 CAPABILITIES.views 里」一刀切，
 *   得出「9 处 consumers 假声明」，其中 `/api/status -> ui:header` 被判「视图不存在」。
 *   而 `guards.test.mjs` 的 `C70-CONS-01` 注释里明确写着：
 *   「ui:header / client:discovery 是 shell 层合法 consumer（不在 VIEW_META）」。
 *
 *   **两边都没说谎，是判据缺一层分类**：`ui:` 前缀里既有视图，也有 shell 层节点。
 *   比对账更重要的是：这类「按前缀猜语义」的判断方式本身就是漂移源——
 *   与 v1.8 遥测口径（`/kaogong/api/graph` vs `/api/graph`）、
 *   R28 打包卫生（声明 vs 实体）是同一条纪律的第三次复现。
 *
 * ── 修法 ──
 *   把词表分层做成**机器可读的单一事实源**（`CONSUMER_LAYERS` / `SHELL_CONSUMERS`
 *   / `consumerLayer()`），对账、守卫、白盒三方引用同一份分类。
 *
 * 运行：npx vitest run tests/unit/consumer-vocab.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CAPABILITIES, CONSUMER_LAYERS, SHELL_CONSUMERS, consumerLayer } from '../../dist/shared/manifest.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

test('CONSVOC-01 全仓 consumer 无 unknown（词表零漂移）', () => {
  const unknown = []
  for (const e of CAPABILITIES.endpoints) {
    for (const c of (e.consumers || [])) {
      if (consumerLayer(c) === 'unknown') unknown.push(e.path + ' -> ' + c)
    }
  }
  expect(unknown, '存在无法归类的 consumer（词表漂移，对账会误判）').toEqual([])
})

test('CONSVOC-02 四类分层都能正确识别（含 shell 层不被当成视图）', () => {
  const viewIds = new Set(CAPABILITIES.views.map(v => v.id))
  // 视图类
  expect(consumerLayer('ui:practice')).toBe('view')
  expect(consumerLayer('ui:wrongbook')).toBe('view')
  // shell 类：以 ui: 开头但不在 views 里 —— 这是本测试存在的理由
  expect(SHELL_CONSUMERS).toContain('ui:header')
  expect(viewIds.has('header'), 'header 被意外注册成视图（与 shell 语义冲突）').toBe(false)
  expect(consumerLayer('ui:header')).toBe('shell')
  // 工具类 / 客户端类
  expect(consumerLayer('tool:kaogong_launch')).toBe('tool')
  expect(consumerLayer('client:discovery')).toBe('client')
  // 真漂移仍能被抓到（负向自证：判据不是「什么都放行」）
  expect(consumerLayer('ui:not-a-real-view')).toBe('unknown')
  expect(consumerLayer('bogus:whatever')).toBe('unknown')
  expect(consumerLayer('')).toBe('unknown')
})

test('CONSVOC-03 分层词表是机器可读常量（不是只有注释）', () => {
  expect(CONSUMER_LAYERS).toEqual({ view: 'view', shell: 'shell' })
  expect(Array.isArray(SHELL_CONSUMERS)).toBe(true)
  // 每条 shell consumer 都必须有登记理由（源码里能查到说明，防「加个名字就完事」）
  const mf = readSrc('src/shared/manifest.ts')
  for (const c of SHELL_CONSUMERS) {
    expect(mf.includes(c), 'shell consumer ' + c + ' 未在 manifest 出现').toBe(true)
  }
  // 必须有「为什么它是 shell 不是视图」的说明（防止后人凭直觉挪走）
  expect(/不是\*\*视图|shell 层/.test(mf), '缺 shell 层语义说明').toBe(true)
})

test('CONSVOC-04 /api/capabilities 对账透出 unknownConsumers + shellConsumers', () => {
  const http = stripComments(readSrc('src/server/http.ts'))
  expect(http.includes('unknownConsumers'), '对账未透出 unknownConsumers（无漂移维度）').toBe(true)
  expect(http.includes('shellConsumers'), '对账未透出 shellConsumers（口径不透明）').toBe(true)
  expect(http.includes('consumerLayer('), '对账未使用统一分层函数（仍在按前缀猜）').toBe(true)
  // 负向：不得再出现「一刀切要求 ui:* 必须在 views」的判据
  expect(/ui:\*.*必须.*views|startsWith\('ui:'\)\s*&&\s*!viewIds\.has/.test(http),
    '对账仍在按前缀一刀切（会把 shell 层误判为假声明）').toBe(false)
})

test('CONSVOC-05 负向：分层函数不得退化为「ui: 一律当视图」', () => {
  const mf = stripComments(readSrc('src/shared/manifest.ts'))
  const i = mf.indexOf('export function consumerLayer')
  expect(i).toBeGreaterThan(-1)
  const body = mf.slice(i, i + 900)
  // 必须查 SHELL_CONSUMERS（否则 shell 层必然落到 unknown/view）
  expect(/SHELL_CONSUMERS\.includes/.test(body), 'consumerLayer 未检查 shell 登记表').toBe(true)
  // 必须查 views（否则任意 ui: 都被当合法）
  expect(/views\.has\(id\)/.test(body), 'consumerLayer 未校验视图存在性（任意 ui: 都被放行）').toBe(true)
})
