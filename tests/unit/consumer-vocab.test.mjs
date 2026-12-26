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
import { readFamily } from '../_harness/src-scan.mjs'

/** 视图 id 集合（consumerLayer 的第 2 参：BL-SPLIT-01 后必须显式传入，模块保持零依赖） */
const viewIds = new Set(CAPABILITIES.views.map(v => v.id))

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

test('CONSVOC-01 全仓 consumer 无 unknown（词表零漂移）', () => {
  const unknown = []
  for (const e of CAPABILITIES.endpoints) {
    for (const c of (e.consumers || [])) {
      if (consumerLayer(c, viewIds) === 'unknown') unknown.push(e.path + ' -> ' + c)
    }
  }
  expect(unknown, '存在无法归类的 consumer（词表漂移，对账会误判）').toEqual([])
})

test('CONSVOC-02 四类分层都能正确识别（含 shell 层不被当成视图）', () => {
  const viewIds = new Set(CAPABILITIES.views.map(v => v.id))
  // 视图类
  expect(consumerLayer('ui:practice', viewIds)).toBe('view')
  expect(consumerLayer('ui:wrongbook', viewIds)).toBe('view')
  // shell 类：以 ui: 开头但不在 views 里 —— 这是本测试存在的理由
  expect(SHELL_CONSUMERS).toContain('ui:header')
  expect(viewIds.has('header'), 'header 被意外注册成视图（与 shell 语义冲突）').toBe(false)
  expect(consumerLayer('ui:header', viewIds)).toBe('shell')
  // 工具类 / 客户端类
  expect(consumerLayer('tool:kaogong_launch', viewIds)).toBe('tool')
  expect(consumerLayer('client:discovery', viewIds)).toBe('client')
  // 真漂移仍能被抓到（负向自证：判据不是「什么都放行」）
  expect(consumerLayer('ui:not-a-real-view', viewIds)).toBe('unknown')
  expect(consumerLayer('bogus:whatever', viewIds)).toBe('unknown')
  expect(consumerLayer('', viewIds)).toBe('unknown')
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
  // BL-SPLIT-01 形态同步：/api/capabilities 对账已迁到 httpCoreApi.ts（同职责族）
  const http = stripComments(readFamily('http'))
  expect(http.includes('unknownConsumers'), '对账未透出 unknownConsumers（无漂移维度）').toBe(true)
  expect(http.includes('shellConsumers'), '对账未透出 shellConsumers（口径不透明）').toBe(true)
  expect(http.includes('consumerLayer(', viewIds), '对账未使用统一分层函数（仍在按前缀猜）').toBe(true)
  // 负向：不得再出现「一刀切要求 ui:* 必须在 views」的判据
  expect(/ui:\*.*必须.*views|startsWith\('ui:'\)\s*&&\s*!viewIds\.has/.test(http),
    '对账仍在按前缀一刀切（会把 shell 层误判为假声明）').toBe(false)
})

test('CONSVOC-05 负向：分层函数不得退化为「ui: 一律当视图」', () => {
  /**
   * ⚠️ BL-SPLIT-01 形态同步：consumerLayer 已从 manifest.ts 拆到 consumer-vocab.ts。
   *   守卫意图是「分层函数没有退化成 ui: 一律当视图」，与它写在哪个文件无关——
   *   故读 **manifest 职责族**（族定义见 tests/_harness/src-scan.mjs）。
   */
  const mf = stripComments(readFamily('manifest'))
  const i = mf.indexOf('export function consumerLayer')
  expect(i).toBeGreaterThan(-1)
  /**
   * 函数体边界按**花括号配平**取，不写死长度。
   * 旧写法 `mf.slice(i, i + 900)` 在函数变长（本函数加了 10 行零依赖说明）后
   * 会切不到核心判定行 → 断言假红。切片长度是脆弱锚点，形态守卫不该依赖它。
   */
  let depth = 0, end = -1
  for (let k = mf.indexOf('{', i); k < mf.length; k++) {
    if (mf[k] === '{') depth++
    else if (mf[k] === '}') { depth--; if (depth === 0) { end = k + 1; break } }
  }
  expect(end, 'consumerLayer 函数体未闭合（配平失败）').toBeGreaterThan(i)
  const body = mf.slice(i, end)
  // 必须查 SHELL_CONSUMERS（否则 shell 层必然落到 unknown/view）
  expect(/SHELL_CONSUMERS\.includes/.test(body), 'consumerLayer 未检查 shell 登记表').toBe(true)
  /**
   * ⚠️ 锚「意图」不锚「变量名」（教训④/㊲）：
   *   BL-SPLIT-01 把 consumerLayer 移到零依赖模块后，视图集合改为**参数注入**
   *   （原缺省值读 CAPABILITIES 会反向依赖 manifest → 成环），
   *   变量名由 `views` 变为 `viewIds`。旧断言 /views\.has\(id\)/ 于是假红。
   *
   *   守卫真正要防的是「任意 ui: 都被放行」——只要函数**查了某个视图集合**就算数，
   *   集合叫什么名字是实现细节。故匹配「某集合.has(id)」这一形态。
   */
  expect(/\.has\(id\)/.test(body), 'consumerLayer 未校验视图存在性（任意 ui: 都被放行）').toBe(true)
})
