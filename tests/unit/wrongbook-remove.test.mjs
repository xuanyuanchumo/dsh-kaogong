/**
 * tests/unit/wrongbook-remove.test.mjs — 错题本移除入口（cycle-77 · BL-UI-15）
 *
 * ── 缺陷 ──
 *   `/api/wrong/remove` 服务端健在（`srs.ts`，含库侧同步删除——否则「库优先读路径」
 *   会立刻把删掉的题读回来），但**原生错题本没有删除按钮**，只有 legacy SPA 在调。
 *   于是：误收的错题永久留着，只能靠 300 容量环形自然淘汰（规则是「先淘汰已掌握
 *   再淘汰最旧」——用户无法主动腾位置）；「错题本 = 复习工作台」名不副实。
 *
 * ── 设计要点（断言要锁住这些）──
 *   · **二次确认**：删除不可撤销（服务端硬删库行 + JSON 过滤），单击即删 = 手滑丢数据。
 *     用「点击 → 确认态 → 再点才删」，不用 window.confirm（宿主内嵌环境体验割裂）。
 *   · **删后重取**：`wbTick` 参与 useApiData deps——教训「永久 spinner」的推论。
 *   · **失败不假装成功**：失败保留条目 + 显示原因（不乐观删除）。
 *   · **POST 规范**：`api()` 是 fetch 薄包装，body 必须 stringify + Content-Type。
 */
import { test, expect } from 'vitest'
import { readFamily } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/** 错题本视图段（从 NativeWrongbookView 定义到下一个 export function） */
function wrongbookSrc() {
  const src = stripComments(readFamily('studyView'))
  const start = src.indexOf('export function NativeWrongbookView')
  const next = src.indexOf('export function', start + 10)
  return src.slice(start, next > 0 ? next : undefined)
}

test('WBREMOVE-01 错题本有移除按钮且走 /wrong/remove', () => {
  const s = wrongbookSrc()
  expect(s.includes("api('/wrong/remove'"), '错题本未调用移除端点（用户无法清理误收错题）').toBe(true)
  expect(s.includes("method: 'POST'"), '移除未走 POST').toBe(true)
  expect(s.includes('JSON.stringify({ sig })'), '移除 body 未序列化（会变成 [object Object] → 静默 400）').toBe(true)
  expect(s.includes("'Content-Type': 'application/json'"), '移除缺 Content-Type').toBe(true)
})

test('WBREMOVE-02 两步二次确认（防手滑丢数据）', () => {
  const s = wrongbookSrc()
  // 必须有确认态 state
  expect(/const \[confirmSig, setConfirmSig\] = React\.useState\(''\)/.test(s), '缺确认态 state').toBe(true)
  // 点击逻辑必须是「未确认 → 进确认态；已确认 → 才真删」
  expect(s.includes('if (confirmSig === w.sig) removeWrong(w.sig)'), '缺「再点一次才删」的两步逻辑').toBe(true)
  expect(s.includes('else { setRmErr(\'\'); setConfirmSig(w.sig) }'), '首次点击未进入确认态').toBe(true)
  // 确认态必须机器可锚定（render 旅程断言用）
  expect(s.includes('data-kg-wb-confirm'), '缺确认态锚点').toBe(true)
  expect(s.includes('data-kg-wb-remove'), '缺移除按钮锚点').toBe(true)
  // 必须提示不可撤销（用户要知道后果）
  expect(s.includes('不可撤销'), '未提示删除不可撤销').toBe(true)
})

test('WBREMOVE-03 删后重取（刷新令牌参与 useApiData deps）', () => {
  const s = wrongbookSrc()
  expect(/useApiData\(api, '\/wrong', \[wbTick\]\)/.test(s), 'wbTick 未参与取数依赖（删后界面不刷新）').toBe(true)
  expect(s.includes('setWbTick((k: number) => k + 1)'), '成功后未触发重取').toBe(true)
})

test('WBREMOVE-04 失败不假装成功（保留条目 + 显示原因）', () => {
  const s = wrongbookSrc()
  // 失败路径必须设错误文案，且**不**乐观删除（不调用 setWbTick 前先隐藏条目）
  expect(s.includes('setRmErr('), '失败路径无错误文案').toBe(true)
  expect(s.includes('data-kg-wb-rm-err'), '错误文案未渲染（用户看不到失败原因）').toBe(true)
  // 服务端 removed===0 时如实提示（可能已在别处删除），不谎报「已移除」
  expect(s.includes('该错题已不存在'), 'removed=0 未如实提示').toBe(true)
  // 负向：不得出现 window.confirm（宿主内嵌环境体验割裂且 render 难覆盖）
  expect(/window\.confirm/.test(s), '用了 window.confirm（应走内联两步确认）').toBe(false)
})

test('WBREMOVE-05 服务端库侧同步删除仍在（否则库优先读路径会读回）', () => {
  const srs = stripComments(readSrc('src/server/srs.ts'))
  const i = srs.indexOf("path === '/api/wrong/remove'")
  expect(i, '找不到移除端点').toBeGreaterThan(-1)
  /**
   * ⚠️ 切片方式（cycle-75 修正）：原来用固定 900 字符窗口，
   * 该端点体一旦变长（cycle-75 补了三代签名兼容，多出 20 行注释与循环），
   * `dbSynced` 就被切到窗口外 → 守卫假红。教训：**守卫的窗口必须按结构边界切，
   * 不能按字面长度猜**（与「断言语义要对准事实」同一纪律）。
   * 这里切到「下一个 path === 判断」或函数结束为止。
   */
  const rest = srs.slice(i)
  const nextEp = rest.search(/\n\s*if \(path === '/)
  const block = nextEp > 0 ? rest.slice(0, nextEp) : rest.slice(0, 4000)
  // JSON 过滤
  expect(/p\.wrongBook = \(p\.wrongBook \|\| \[\]\)\.filter/.test(block), '未过滤 JSON 错题本').toBe(true)
  // 库侧删除（关键：库优先读路径下不删库 = 删了又回来）
  expect(block.includes('removeWrongEntry('), '未同步删除库行（库优先读路径会读回已删题）').toBe(true)
  // 返回值可判定
  expect(block.includes('dbSynced'), '返回值缺 dbSynced（无法判定库侧是否同步）').toBe(true)
})

test('WBREMOVE-06 端点已在 manifest 声明（不是幽灵调用）', () => {
  const manifest = readSrc('src/shared/manifest.ts')
  expect(manifest.includes("'/api/wrong/remove'"), '移除端点未在 manifest 声明').toBe(true)
})
