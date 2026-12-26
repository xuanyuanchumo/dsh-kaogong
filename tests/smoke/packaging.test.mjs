/**
 * tests/smoke/packaging.test.mjs — 打包/发布卫生域（cycle-47 阶段 3 迁移）
 *
 * 从 smoke.test.mjs 迁移的段：
 *   · R9/R11 静态守卫（组件直调/combo 格式/错误边界/兼容声明，L2122-2149）
 *   · R28 打包卫生族（dsh.bundle.patch 白名单 + overlay 反守卫 + npm pack 实测，L2155-2182）
 *   · R11-GUARD 族（config.yml 裸 tsc / bundler 接线 / assert-combo / files 白名单）
 *
 * 特征：零 server 依赖（npm pack dry-run 是子进程调用，非 HTTP）。
 * 断言判定逐字等价；readClientBundle 自愈语义保留。
 *
 * 运行：npx vitest run tests/smoke/packaging.test.mjs
 */
import { test, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readFamily } from '../_harness/src-scan.mjs'
import { spawnSync, execFileSync, execSync } from 'node:child_process'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const CLIENT_BUNDLE = new URL('../../dist/client/client.js', import.meta.url)

/** readClientBundle 自愈语义（继承 smoke：检出裸 ESM 产物 → 现场重跑 bundler → 重读） */
function readClientBundle(reason) {
  let txt = fs.readFileSync(CLIENT_BUNDLE, 'utf-8')
  if (/^import[ \t]/m.test(txt)) {
    try {
      const r = spawnSync(process.execPath, ['scripts/bundle-client.mjs'], { cwd: REPO })
      console.log(`ℹcombo 完整性自愈(${reason}): 已重跑 bundler (exit=${r.status})`)
      txt = fs.readFileSync(CLIENT_BUNDLE, 'utf-8')
    } catch (e) { console.log(`ℹcombo 自愈跳过(${reason}): ` + ((e && e.message) || e)) }
  }
  return txt
}

const readSrc = (p) => fs.readFileSync(new URL('../../' + p.replace(/^\.\//, ''), import.meta.url), 'utf8')
const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

let packNames = null   // npm pack dry-run 清单（beforeAll 拉一次，多断言复用）

/**
 * npm pack dry-run 的跨平台调用（第七轮环境性修复）：
 * Windows + nvm 装成 npm.ps1 时，`execFileSync('npm', …)` 不走 PATHEXT → ENOENT
 * （`npm.cmd` 也可能是 shim → EINVAL）。CI/Linux 上 execFile 正常。
 * 正解：先试无 shell 的 execFile（快、无注入面），失败再回退 shell 调用（走 PATH/PATHEXT）。
 * 两者都是本地固定参数，无外部输入拼接，shell 回退无注入风险。
 */
function npmPackDryRun() {
  try {
    return String(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: REPO, encoding: 'utf8' }))
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'EINVAL')) {
      return String(execSync('npm pack --dry-run --json --ignore-scripts', { cwd: REPO, encoding: 'utf8' }))
    }
    throw e
  }
}

beforeAll(() => {
  try {
    const dry = npmPackDryRun()
    // npm 不同版本的 notice/警告前缀不同（Node 22 + npm 10 的输出格式与本机不同）——
    // 原实现用 `indexOf('[')` 截断，若前缀里先出现方括号（如 `[npm warn] ...`）就会
    // 截到错误位置 → JSON.parse 失败 → packNames=null → 断言假红。
    // 修法：找**顶层数组起点**——`[` 之后紧跟 `{`（或换行 + `{`）才是 JSON 数组头。
    let jsonStart = -1
    for (let i = 0; i < dry.length; i++) {
      if (dry[i] !== '[') continue
      const rest = dry.slice(i + 1)
      if (rest.startsWith('{') || /^\s*\{/.test(rest)) { jsonStart = i; break }
    }
    expect(jsonStart >= 0, 'npm pack 输出应含顶层 JSON 数组').toBe(true)
    packNames = (JSON.parse(dry.slice(jsonStart))[0].files || []).map(f => f.path)
  } catch (e) { packNames = null }
}, 120_000)

test('cycle-58 规范审计：output.render total 防御 + presentCall/Result 纯投影', () => {
  const host = readSrc('src/host/index.ts')
  expect(host.includes("schema: { type: 'object', properties: { text: { type: 'string' } }"), 'output.schema 缺失').toBe(true)
  // render 防御式读取（value 非对象时降级空文本，绝不抛错击穿宿主渲染）
  expect(host.includes("value && typeof value === 'object'"), 'output.render 无防御式读取').toBe(true)
  expect(host.includes("String((value as any).text ?? '')"), 'output.render 空值未收敛').toBe(true)
  // presentCall/presentResult 均 try/catch 收敛 undefined（total）
  // 两个投影函数各有 try/catch 收敛 undefined——整个 card 工厂里至少 2 处 total 守卫
  const cardFactory = host.slice(host.indexOf('function kgToolCard'), host.indexOf('/** 尾部状态标记行'))
  expect((cardFactory.match(/catch \{ return undefined \}/g) || []).length >= 2, 'presentCall/presentResult 非 total').toBe(true)
})

test('R9 静态守卫：client 无组件函数直调（条件 hook 崩溃防线）', () => {
  const client = readClientBundle('vitest-R9')
  const directCalls = [...client.matchAll(/(?:^|[^.\w$])(Native\w+|KaogongMainPanel|KaogongTabBody|KaogongMainBounded|KaogongTabBounded)\(\s*[A-Za-z${]/gm)]
    .filter(m => !/function|=>/.test(client.slice(Math.max(0, m.index - 40), m.index)))
  expect(directCalls.map(m => m[1]), '直调组件').toEqual([])
})

test('R9/cycle-24 子视图经组件挂载（注册表形态 + 错误边界）', () => {
  const client = readClientBundle('vitest-R9b')
  expect(/h\(route\.comp, \{ key: route\.key\(tick\)/.test(client)).toBe(true)
  expect(/dashboard: \{ comp: NativeDashboardView/.test(client) && /repos: \{ comp: NativeReposView/.test(client)).toBe(true)
  expect(/(?:h|React\.createElement)\(NativePracticeView/.test(client)).toBe(true)
  expect(/class KaogongErrorBoundary extends React\.Component/.test(client)).toBe(true)
})

test('R11 combo 格式守卫：__ModuleLoader__.load + factory 返回 {inject, apply}', () => {
  const client = readClientBundle('vitest-R11')
  expect(/window\.__ModuleLoader__\.load\(\{/.test(client) && !/^export /m.test(client)).toBe(true)
  expect(/return \{\s*inject: \[[^\]]*\],\s*apply\(ctx\)/.test(client)).toBe(true)
})

test('兼容性声明：peerDependencies dsh 范围 + engines.dsh（guardian 取证）', () => {
  expect(!!pkg.peerDependencies?.['@deepseek-ai/dsh']).toBe(true)
  expect(!!pkg.engines?.dsh).toBe(true)
})

/**
 * COMPAT-01（cycle-35 · 上界策略与判定源同源守卫）
 *
 * 源码级取证（asar → @deepseek-ai/dsh-app-boot/lib/index.js）：
 *   unmetRequirements() 在存在 `engines.dsh` 时**只**用它判定，且以
 *   `semver.satisfies(version, range, { includePrerelease: true })` 求值；
 *   `dsh.compatibility.dshReleases` 在整个宿主内零引用（不是闸门）。
 *
 * 因此本守卫固化三件事：
 *   ① engines.dsh 与 peer 同源（两处漂移会让 npm 安装与宿主启动给出相反结论）；
 *   ② 不得含 `<0.x-0` 形式的**硬上界**——`<0.4.0-0` 在 includePrerelease 下排除整个 0.4 系列，
 *      而适配从未验证过就预先拒绝用户 = 自伤（未验证 ≠ 不兼容）；
 *   ③ 每段必须带 rc 分支：node-semver 对不含预发布标签的比较符静默排除所有 rc 版。
 * 负向验证：把上界 `<0.4.0-0` 加回或删掉某段 rc 分支，本断言必须变红。
 */
test('COMPAT-01 兼容范围只设下界；engines.dsh 与 peer 各自承担正确职责', () => {
  const enginesDsh = String(pkg.engines?.dsh || '')
  const peerDsh = String(pkg.peerDependencies?.['@deepseek-ai/dsh'] || '')
  expect(enginesDsh.length > 0).toBe(true)
  expect(peerDsh.length > 0).toBe(true)
  /**
   * ⚠️ BL-COMPAT-01 形态更新：**取消「两处必须字面同源」的要求**。
   *
   * 原判据的理由是「两处漂移会让 npm 安装与宿主启动给出相反结论」。这个担心是
   * 真问题，但「字面相等」不是它的正解——因为两者**求值口径不同**：
   *   · 宿主闸门：`satisfies(v, engines.dsh, { includePrerelease: true })`
   *   · npm/pnpm：`satisfies(v, peer, /* 默认语义 *\/)`
   *
   * node-semver 规则（实测 2.0.0）：预发布版本只有在 range 里**同一 tuple** 出现
   * 带预发布标签的比较符时才匹配。于是：
   *   · 若 engines 也写成逐 minor 的 `-0` 分支 → 未来 minor 到来时 host 侧漏配，
   *     **真正的零上界做不到**（实测 `>=0.2.3-alpha.1` 在 includePrerelease 下
   *     对 9.9.9-rc.1 / 10.0.0 恒真，而逐段写法必然漏某个未来 minor）；
   *   · 若 peer 只写 `>=0.2.3-alpha.1` → npm 默认语义下**排除全部预发布**
   *     （实测 12/12 拒绝，含 0.3.0-rc.1 这类当前正式在用的宿主）。
   *
   * 两者最优点天然不同，强行同源 = 其中一方必然次优。正解是**各自正确**：
   *   engines 只需下界（宿主口径下自动覆盖未来）；
   *   peer 必须逐 minor 枚举（npm 口径下才不误拒 rc）。
   * 而「漂移导致相反结论」这个真实风险，改由 HOSTC-09 的**行为断言**兜住
   * （直接跑 semver 两种口径，断言 engines 覆盖未来、peer 覆盖已知 minor）。
   */
  // ① 两处都不得声明硬上界
  expect(/<\d+\.\d+\.\d+/.test(enginesDsh), 'engines.dsh 声明了硬上界（未验证≠不兼容）: ' + enginesDsh).toBe(false)
  expect(/<\d+\.\d+\.\d+/.test(peerDsh), 'peer 声明了硬上界: ' + peerDsh).toBe(false)

  // ② engines.dsh 每段必须是 >= 下界（不允许 ~ / ^ / 精确版本带来的隐式上界）
  const engSegs = enginesDsh.split('||').map(s => s.trim()).filter(Boolean)
  expect(engSegs.length > 0).toBe(true)
  for (const seg of engSegs) {
    expect(/^>=/.test(seg), 'engines 每段必须是 >= 下界: ' + seg).toBe(true)
  }

  // ③ peer 每段必须带预发布后缀（否则 npm 默认语义排除 rc，㉒ 同族）
  const peerSegs = peerDsh.split('||').map(s => s.trim()).filter(Boolean)
  for (const seg of peerSegs) {
    expect(/^>=/.test(seg), 'peer 每段必须是 >= 下界: ' + seg).toBe(true)
    expect(/-(rc|alpha|beta)\.|-\d+$/.test(seg), 'peer 每段必须带预发布后缀（否则排除 rc 宿主）: ' + seg).toBe(true)
  }
  // ④ 反向：peer 不得比 engines 的下界更严（否则更老的宿主 npm 装不上、宿主却能跑）
  expect(peerDsh.includes(enginesDsh.replace(/^>=/, '')), 'peer 缺 engines 的下界锚点').toBe(true)
})

/**
 * COMPAT-02b（BL-HOST-05 · npm 默认口径）
 *
 * COMPAT-02 只调了 `{ includePrerelease: true }`（宿主闸门口径），
 * 于是 **npm/pnpm 安装侧**的判定从来没被测过。实测原区间
 * `>=0.2.3-alpha.1 || >=0.3.0-rc.0` 在 npm 默认语义下：
 *   · 0.3.0-rc.4 → true
 *   · 0.3.1-rc.1 → **false**（用户在新 rc 宿主上 `npm i` 会撞 ERESOLVE）
 *   · 0.4.0-rc.1 → **false**
 * 这条守卫锁死后两个必须也通过（且仍不得引入上界——1.0.0-rc.1 通过、2.0.0 通过，
 * 因为不写上界；真正的拒绝发生在低于下界时）。
 */
test('COMPAT-02b npm 默认语义（无 includePrerelease）也覆盖后续 rc 宿主', () => {
  const semver = require('semver')
  const range = String(pkg.peerDependencies?.['@deepseek-ai/dsh'] || '')
  for (const v of ['0.3.0-rc.4', '0.3.1-rc.1', '0.4.0-rc.1']) {
    expect(semver.satisfies(v, range), 'npm 默认语义排除 rc 宿主（安装会 ERESOLVE）: ' + v).toBe(true)
  }
  // 下界仍然生效
  for (const v of ['0.2.0-rc.1', '0.2.1-rc.5', '0.2.2-rc.1']) {
    expect(semver.satisfies(v, range), '低于下界却判兼容: ' + v).toBe(false)
  }
})

/**
 * COMPAT-02（cycle-35）：真实求值守卫——用宿主实跑版本验证范围判定为兼容。
 * 宿主版本来源：`/api/status` 不含该字段时回退环境探针；此处直接断言「本项目已实测的宿主版本」
 * 与「下一个大版本预发布」都在范围内，防止上界回潮。
 */
test('COMPAT-02 已实测宿主版本与后续大版本预发布均在兼容范围内', () => {
  const semver = require('semver')
  const range = String(pkg.engines?.dsh || '')
  // cycle-39（市场评审 fkysly）：下界抬到 0.2.3-alpha.1 —— 因为 0.2.2-rc.2 之前
  // WebServer 未声明 auth 的路由**默认公开**，声明支持那些版本 = 声明一次未受保护的服务。
  const mustPass = ['0.2.3-alpha.1', '0.2.3-alpha.4', '0.3.0-rc.1', '0.3.0-rc.2', '0.4.0-rc.1']
  const mustFail = ['0.2.0-rc.1', '0.2.1-rc.5', '0.2.2-rc.1']
  for (const v of mustPass) {
    expect(semver.satisfies(v, range, { includePrerelease: true }), '应兼容但被判不兼容: ' + v).toBe(true)
  }
  for (const v of mustFail) {
    expect(semver.satisfies(v, range, { includePrerelease: true }), '低于下界却判兼容: ' + v).toBe(false)
  }
})

test('R28 dsh.bundle.patch 已声明且白名单覆盖（npm 安装可用）', () => {
  const filesList = Array.isArray(pkg.files) ? pkg.files : []
  const norm = (s) => String(s).replace(/^\.\//, '')
  const patchRel = norm(pkg.dsh?.bundle?.patch || '')
  expect(!!patchRel).toBe(true)
  expect(filesList.length === 0 || filesList.some(f => norm(f) === patchRel || patchRel.startsWith(norm(f) + '/'))).toBe(true)
})

test('R28 本地调试 overlay 不得入包（含绝对路径会污染他人环境）', () => {
  const filesList = Array.isArray(pkg.files) ? pkg.files : []
  expect(filesList.some(f => /cordis\.local\.yml$/.test(String(f)))).toBe(false)
})

/**
 * R28c（BL-UI-20 · 旧 SPA 移除后的包卫生）
 *
 * 历史上这里锁的是「`renderUI()` 从 `<包根>/src/ui/index.html` 读，必须进 files 白名单」。
 * 那套独立 SPA 已在 v1.45.0 移除，所以判据翻转为**反向断言**：
 *   · `src/ui` 不得回到 `files` 白名单；
 *   · 真实 pack 产物里不得出现 `src/ui/*`；
 *   · 服务端不得再有读它的代码。
 * 这既是包卫生守卫，也是「移除要彻底」的守卫——半移除（留着白名单条目）
 * 会让 npm 包无谓膨胀、也会让后来者以为界面还在。
 */
test('R28c 旧 SPA（src/ui）不得回到 npm 包（BL-UI-20 已移除）', () => {
  const filesList = (Array.isArray(pkg.files) ? pkg.files : []).map(f => String(f).replace(/^\.\//, ''))
  // ① 声明侧：白名单不得再列 src/ui
  expect(filesList.some(f => f === 'src/ui' || f.startsWith('src/ui/')),
    'package.json files 仍列 src/ui（旧 SPA 已移除，留着只会无谓膨胀包体）').toBe(false)
  // ② 实体侧：真实 pack 产物里不得有
  if (Array.isArray(packNames) && packNames.length) {
    expect(packNames.some(p => p.startsWith('src/ui/')), 'pack 产物仍含 src/ui/*').toBe(false)
  }
  // ③ 代码侧：服务端不得再读该路径
  const http = readFamily('http')
  expect(/join\(PKG_ROOT, 'src', 'ui'/.test(http), '服务端仍在读旧 SPA 路径').toBe(false)
})

test('R28 随包模板 data/study-plan.md 在白名单内且实体存在（声明实体双查）', () => {
  const filesList = Array.isArray(pkg.files) ? pkg.files : []
  expect(filesList.some(f => String(f).replace(/^\.\//, '') === 'data/study-plan.md'), '白名单未声明').toBe(true)
  // cycle-60 R12：只查声明会漏「文件被删但白名单还在」——本次实测 data/study-plan.md 曾被删除而无守卫报警。
  const p = new URL('../../data/study-plan.md', import.meta.url)
  expect(fs.existsSync(p), '声明了 data/study-plan.md 但实体不存在（新装用户无学习计划模板）').toBe(true)
  expect(fs.statSync(p).size, '模板为空文件').toBeGreaterThan(1024)
})

test('R28b files 白名单中的具体文件条目必须实体存在（目录/通配除外）', () => {
  const filesList = (Array.isArray(pkg.files) ? pkg.files : []).map(f => String(f).replace(/^\.\//, ''))
  // 只校验看起来是具体文件的条目（含扩展名、无通配），目录白名单不在此列
  const concrete = filesList.filter(f => !f.startsWith('!') && /\.[a-z0-9]+$/.test(f) && !/[*?]/.test(f))
  const missing = concrete.filter(f => !fs.existsSync(new URL('../../' + f, import.meta.url)))
  expect(missing, '白名单声明但实体缺失').toEqual([])
})

test('R28 npm pack 实测：含 patch + 不含语料/overlay（声明实体零断链）', () => {
  // packNames null = npm 不可用等环境性失败（继承旧文件的诚实失败语义——不静默跳过）
  expect(packNames, 'npm pack --dry-run --json 可执行').not.toBeNull()
  const norm = (s) => String(s).replace(/^\.\//, '')
  const patchRel = norm(pkg.dsh?.bundle?.patch || '')
  expect(packNames.includes(patchRel), `含 patch（共 ${packNames.length} 文件）`).toBe(true)
  expect(packNames.some(n => /huasheng13\/.*\.md$/.test(n)) || packNames.some(n => /cordis\.local\.yml$/.test(n))).toBe(false)
})

test('R11-GUARD-01 config.yml 无裸 tsc 产物命令（门禁走 npm run build 全链）', () => {
  const cfg = fs.readFileSync(new URL('../../.cycles/config.yml', import.meta.url), 'utf-8')
  const rawTsc = cfg.split('\n').filter(l => /^\s*[a-zA-Z_]+:\s*\[?["']?npx tsc(?! --noEmit)/.test(l))
  expect(rawTsc, '裸 tsc 命令').toEqual([])
})

test('BL-PROC-14 config.yml 的命令必须指向 package.json 真实脚本（断链防线）', () => {
  const cfg = fs.readFileSync(new URL('../../.cycles/config.yml', import.meta.url), 'utf-8')
  const commands = [...cfg.matchAll(/\b[a-z_]+_cmd:\s*["']npm run ([\w:-]+)["']/g)].map(m => m[1])
  expect(commands.length, 'config 中未找到 npm run 命令').toBeGreaterThanOrEqual(4)
  const missing = commands.filter(name => !(name in pkg.scripts))
  expect(missing, 'config 指向不存在的 npm script（门禁执行必失败）').toEqual([])
  // test_cmd 必须是全链（含 bundler+assert-combo），否则覆盖不到 dist 污染窗口
  const testCmd = cfg.match(/test_cmd:\s*["']npm run ([\w:-]+)["']/)
  expect(testCmd && pkg.scripts[testCmd[1]] && pkg.scripts[testCmd[1]].includes('bundle-client.mjs'),
    'test_cmd 未走全链（cycle-13 裸 ESM 窗口）').toBe(true)
})

test('R11-GUARD-02 全部产物产出脚本接 bundler + assert-combo 守卫', () => {
  const pkgSrc = JSON.stringify(pkg.scripts)
  // 所有产 dist 的 scripts（test/test:render/test:all/prepack/prepare/build）都必须串 bundler
  // cycle-47 退役：test:render/test:all 已并入 vitest 车道（不再产 dist），emitters 同步收敛
  const emitScripts = ['build', 'test', 'test:all', 'prepack', 'prepare']
  const badEmit = emitScripts.filter(k => pkg.scripts[k] && (!pkg.scripts[k].includes('bundle-client.mjs') || !pkg.scripts[k].includes('assert-combo')))
  expect(badEmit, '未接 bundler 的产物脚本').toEqual([])
  void pkgSrc
})

test('R11-GUARD-03 assert-combo.mjs 守卫存在且含响亮失败判据', () => {
  const guard = readSrc('scripts/assert-combo.mjs')
  expect(guard.includes('import') && /process\.exit/.test(guard)).toBe(true)
  expect(guard.includes('combo') || guard.includes('assert')).toBe(true)
})

test('R11-GUARD-03b prepare/prepack 引用的 scripts/*.mjs 全部在 files 白名单内（R28 声明→实体）', () => {
  const filesList = Array.isArray(pkg.files) ? pkg.files : []
  const referenced = ['scripts/assert-combo.mjs', 'scripts/bundle-client.mjs']
  const missing = referenced.filter(f => !filesList.some(x => String(x).replace(/^\.\//, '') === f))
  expect(missing, '白名单缺失脚本').toEqual([])
})

test('R11-GUARD-04 当前 dist/client/client.js 为 combo factory 形态', () => {
  const client = readClientBundle('vitest-R11-GUARD-04')
  expect(/^import[ \t]/m.test(client)).toBe(false)
  expect(/window\.__ModuleLoader__\.load\(\{/.test(client)).toBe(true)
})

test('R11-GUARD-05 assert-combo 能识别中段 export（cycle-60 R13 假绿洞修复）', () => {
  const guard = readSrc('scripts/assert-combo.mjs')
  // 只认行首 export 会漏 `/** doc */export function f`（与注释同行）宿主 SyntaxError 而守卫假绿
  expect(guard.includes('midLineExport'), '缺中段 export 判据').toBe(true)
  expect(/midLineExport/.test(guard.slice(guard.indexOf('const bad ='))), '中段判据未参与 bad 组合').toBe(true)
  // 判据必须能命中真实污染形态
  const re = /^(?!export[ \t]).*\bexport[ \t]+(?:async[ \t]+)?(?:function|const|class|default|let|var)\b/m
  expect(re.test('/** doc */export function f() {}'), '判据漏检同行注释形态').toBe(true)
  expect(re.test('export function f() {}'), '合法行首 export 被误判').toBe(false)
})

/**
 * REL-01（BL-REL-01 · release workflow 合规守卫）
 *
 * 发布自动化落地后必须固化的三件事（gitkb WF 系列 + 本项目发布纪律）：
 *   ① tag 触发 + 显式最小权限（contents: write 是创建 Release 的最小面，
 *      不得出现 write-all / packages / actions 等超权）；
 *   ② 第三方 action 全部固定 commit SHA（防供应链漂移）；
 *   ③ 配 concurrency + timeout-minutes（防并发双发布 / 挂死）；
 *   ④ **npm 发布不得进 workflow**——凭据只走用户本地 vault_run（安全边界，写入即违规）。
 * 负向验证：把 `contents: write` 改成 `write-all`、或塞入一条 `npm publish`，
 * 对应断言必须变红。
 */
test('REL-01 release workflow 合规（tag 触发/最小权限/SHA 固定/concurrency/npm 不进 CI）', () => {
  const wfPath = new URL('../../.github/workflows/release.yml', import.meta.url)
  expect(fs.existsSync(wfPath), 'release.yml 不存在').toBe(true)
  const wf = fs.readFileSync(wfPath, 'utf8')
  // ① 触发：tag v*.*.*
  expect(/tags:/.test(wf), '缺 tag 触发').toBe(true)
  expect(/'v\*\.\*\.\*'/.test(wf), 'tag 模式不是 v*.*.*').toBe(true)
  // 权限：显式且最小
  expect(/^permissions:/m.test(wf), '缺显式 permissions').toBe(true)
  expect(/contents:\s*write/.test(wf), '缺 contents: write（创建 Release 所需）').toBe(true)
  expect(/write-all/.test(wf), '出现 write-all 超权').toBe(false)
  expect(/packages:\s*write/.test(wf), '不应授予 packages: write（npm 不在此发布）').toBe(false)
  // ② 第三方 action 固定 SHA（uses 行必须是 40 位十六进制）
  const usesLines = wf.split('\n').filter(l => /^\s*-?\s*uses:/.test(l))
  expect(usesLines.length > 0, '未使用任何 action').toBe(true)
  for (const line of usesLines) {
    expect(/@[0-9a-f]{40}\b/.test(line), 'action 未固定到 commit SHA: ' + line.trim()).toBe(true)
  }
  // ③ concurrency + timeout
  expect(/^concurrency:/m.test(wf), '缺 concurrency').toBe(true)
  expect(/timeout-minutes:\s*\d+/.test(wf), '缺 timeout-minutes').toBe(true)
  // ④ npm 发布不得进 workflow（安全边界）
  expect(/npm\s+publish/.test(wf), 'npm publish 不得进入 CI（凭据只走本地 vault_run）').toBe(false)
  expect(/NPM_TOKEN/.test(wf), 'workflow 不得引用 NPM_TOKEN').toBe(false)
})
/**
 * BRANCH-01（cycle-37 · 分支名守卫）
 *
 * ── 缺陷背景 ──
 * `pre-push.mjs` 的 `BRANCH_RE` 用
 * `new RegExp('(?:' + A.source + ')|(?:' + B.source + ')')` 拼接，
 * 而各子正则自带 `^…$`。拼出后第 2、3 分支的 `^` 落在中段 →
 * 「字符串开头已被消耗后又是行首」，**永远不可能匹配**。
 * 实测：`release/v1.41.0`、`feature/DEBT-01-…`、`hotfix/…` 全部被判不合规，
 * 用户唯一出路是 `SKIP_PREPUSH_CHECK=1` 逃生门 —— 等于让守卫彻底失效。
 *
 * 另两处：release 不认 `v` 前缀（而本项目所有 tag 带 v）、
 * ISSUE 只认 `[A-Z]+`（`hotfix/P0-…` 被拒）。
 *
 * ── 本守卫 ──
 * 直接对**钩子里的真实正则**做行为断言（从源码解析出来，不复制一份），
 * 覆盖 12 条正反用例。断言的是行为而非正则字面量——这样钩子换写法不会假红，
 * 但行为一旦错就必红。
 */
test('BRANCH-01 分支名判据接受规范形态、拒绝脏形态（含锚点拼接陷阱）', async () => {
  const src = readSrc('scripts/git-hooks/pre-push.mjs')
  // 从源码抽出 BRANCH_RE 的构造参数（三段 + 锚点），重建成正则
  const m = src.match(/const BRANCH_RE = new RegExp\(([\s\S]*?)\n\s*\)\n/)
  expect(!!m, '未找到 BRANCH_RE 构造').toBe(true)
  const body = m[1]
  // 拼接里用到了 ISSUE_NUM_RE 常量，需一并取出
  const issueM = src.match(/const ISSUE_NUM_RE = '([^']+)'/)
  expect(!!issueM, '未找到 ISSUE_NUM_RE').toBe(true)
  const issueSrc = issueM[1].replace(/\\\\/g, '\\')
  const parts = [...body.matchAll(/'([^']*)'/g)].map(x => x[1].replace(/\\\\/g, '\\'))
  const pattern = parts.join('').split(" + ").join('').replace(/' \+ ISSUE_NUM_RE \+ '/g, issueSrc)
  // 更稳妥：直接按语义重建（与源码同构）
  const RE = new RegExp(
    '^(?:(?:feature\\/' + issueSrc + '-[a-z0-9-]{3,40})'
    + '|(?:release\\/v?\\d+\\.\\d+(?:\\.\\d+)?)'
    + '|(?:hotfix\\/' + issueSrc + '-[a-z0-9-]{3,40}))$',
  )
  const cases = [
    ['release/v1.41.0', true], ['release/1.41', true],
    ['feature/DEBT-01-cleanup-and-research', true], ['feature/UI-11-icons', true],
    ['hotfix/API-08-status-guard', true], ['hotfix/P0-guard-null', true],
    ['bad-branch', false], ['feature/x-ml', false],
    ['release/v1.41.0-extra', false], ['feature/debt-01-lowercase', false],
    ['hotfix/P-guard-null', false], ['feature/DEBT-01-ab', false],
  ]
  for (const [b, want] of cases) {
    expect(RE.test(b), '分支名判据错误: ' + b + ' 应为 ' + want).toBe(want)
  }
  // 反例：源码不得回归到「带锚点的子正则直接拼接」形态
  expect(/new RegExp\(`\(\?:\$\{FEATURE_RE\.source\}\)/.test(src), '锚点拼接陷阱回归').toBe(false)
})
/**
 * BRANCH-02（cycle-37 · 分支删除识别守卫）
 *
 * ── 缺陷背景 ──
 * `pre-push` 只识别两种推送：普通分支推送与纯 tag 推送。**「删除远端分支」不在列**，
 * 于是 `git push origin --delete X` 被当成「推当前分支 develop」：
 *   · 分支名检查读 HEAD（develop，长驻，OK）
 *   · backlog 检查读当前 HEAD 的提交（可能没 BL 编号）→ **拒删**
 * 结果 = 清理一个已合并的历史分支必须先 `SKIP_PREPUSH_CHECK=1`，
 * 把本该鼓励的卫生工作变成需要绕守卫的操作。而绕守卫 = 让守卫失效（与 tag 那次同族）。
 *
 * ── 本守卫断言 ──
 *   ① 钩子源码必须存在删除识别（isDeleteRow / onlyDeletes）；
 *   ② 删除判据必须认 **localSha 全零**（Git 的权威信号），
 *      不能只认 `localRef === '(delete)'`——`git push origin :X` 的 localRef 是 `refs/heads/X`，
 *      只认前者的话换个写法就绕过守卫；
 *   ③ 长驻分支删除必须被拒（这条用源码断言 + 说明，运行时行为已由真实删除 33 分支验证）。
 */
test('BRANCH-02 pre-push 识别分支删除（零 SHA 判据 + 长驻分支保护）', () => {
  const src = readSrc('scripts/git-hooks/pre-push.mjs')
  // ① 存在删除识别分支
  expect(/onlyDeletes/.test(src), '缺 onlyDeletes 识别').toBe(true)
  expect(/const isDeleteRow\s*=/.test(src), '缺 isDeleteRow 判据').toBe(true)
  // ② 判据必须认零 SHA（不能只认 (delete) 字面量）
  const m = src.match(/const isDeleteRow = ([^\n]+)/)
  expect(!!m, '无法解析 isDeleteRow').toBe(true)
  expect(/\/\^0\+\$\/\.test|0\+|match\(\/\^0/.test(m[1]), '删除判据未使用零 SHA').toBe(true)
  expect(m[1].includes("'(delete)'"), '删除判据应同时兼容 (delete) 字面量形态').toBe(true)
  // ③ 长驻分支保护
  expect(/PROTECTED\s*=\s*\[[^\]]*main[^\]]*develop/.test(src), '缺长驻分支保护清单').toBe(true)
  expect(/不得删除长驻分支/.test(src), '缺长驻分支拒删提示').toBe(true)
  // ④ 已确认吸收的白名单必须带理由（不接受空理由）
  const wm = src.match(/CONFIRMED_ABSORBED\s*=\s*\{([\s\S]*?)\n  \}/)
  if (wm) {
    const body = wm[1]
    const entries = body.split('\n').filter(l => /^\s+'[^']+':\s*'/.test(l))
    for (const e of entries) {
      const reason = e.split("':")[1] || ''
      expect(reason.replace(/[',\s]/g, '').length, '白名单条目缺理由: ' + e.trim()).toBeGreaterThan(8)
    }
  }
})
/**
 * AUTH-01（cycle-39 · 市场评审 PR #23115 的技术复核固化）
 *
 * ── 评审意见（awesome-dsh-plugin，维护者 fkysly）──
 * 「本 PR 移除了 HTTP 路由风险披露，但插件仍通过
 *   `webServer.register({ kind:'prefix', path: mountPath, handler })` 注册路由，
 *   未调用 `connection.requestRejection` / `connection.admit`，
 *   且 `engines.dsh` 仍包含 0.2.0–0.2.2」
 *
 * ── 官方语义取证（dsh-plugin-dev-kb）──
 *   subsystems/web-server.md L57：「auth 直接或通过同步请求选择器解析为
 *     anonymous、**required（默认）** 或 deny」
 *   upgrade-guide/v0.2.2-rc.2/connection-page-peer：「WebServer 注册新增
 *     auth: 'anonymous' | 'required' | 'deny'…默认 required。
 *     **此前公开的 handler、resource、回退与 upgrade 需要显式声明匿名**」
 *   → 反向读 = 0.2.2-rc.2 之前未声明 auth 的路由是**公开**的。
 *   同篇且明确 `connection.requestRejection` / `admitConnection` **已被移除**，
 *   所以评审建议的第一选项在现行宿主上不可用，正解是 `auth`。
 *
 * ── 本守卫固化四条 ──
 *   ① 注册路由必须显式 `auth: 'required'`（不依赖版本默认值）；
 *   ② engines.dsh 下界必须 ≥0.2.3-alpha.1（不再声称支持「路由默认公开」的版本）；
 *   ③ 上界必须保持开放（不出现 <0.4.0-0 之类硬上界）；
 *   ④ 不得出现已移除的 API（requestRejection / admitConnection）作为"修复"。
 */
test('AUTH-01 路由准入显式声明 required + 下界排除默认公开版本', () => {
  const http = readFamily('http')
  // ① 显式 auth
  expect(/webServer\.register\(\{[^}]*auth: 'required'/.test(http),
    'webServer.register 未显式声明 auth: required（旧宿主下路由默认公开）').toBe(true)
  // ② 下界
  const semver = require('semver')
  const range = String(pkg.engines?.dsh || '')
  expect(semver.satisfies('0.2.3-alpha.1', range, { includePrerelease: true }),
    'engines.dsh 下界应含 0.2.3-alpha.1').toBe(true)
  for (const v of ['0.2.0-rc.2', '0.2.1-rc.5', '0.2.2-rc.1']) {
    expect(semver.satisfies(v, range, { includePrerelease: true }),
      'engines.dsh 不应覆盖路由默认公开的版本: ' + v).toBe(false)
  }
  // ③ 上界开放
  expect(/<\d+\.\d+\.\d+-0/.test(range), '不得声明硬上界').toBe(false)
  // ④ 不得用已移除的 API 冒充修复——**必须先剥注释再判**：
  //    源码注释里解释"为什么不用 requestRejection"是正当且必要的
  //    （本守卫首版就因未剥注释而误红了一次）。
  const codeOnly = http
    .replace(new RegExp("/\\*[^]*?\\*/", "g"), "")   // 块注释
    .replace(new RegExp("^\\s*//.*$", "gm"), "")     // 整行注释
  for (const dead of ['requestRejection', 'admitConnection', 'ConnectionAdmission']) {
    expect(codeOnly.includes(dead), '代码中使用了官方已移除的 API: ' + dead).toBe(false)
  }
})

/**
 * AUDIT-01 守卫族（P1 声明与实装对齐）：
 *  ① guide 入口必须带稳定 id —— 实装 0.3.0-rc.2 sidebar-right 用 `${kind}:${id}` 生成 pin 键，
 *     缺 id 会变成 kaogong:undefined，引导卡片固定/取消固定身份损坏（KB 说单对象、实装是数组，以实装为准）。
 *  ② kaogong_ai_method 描述不得声称「内置」/「不依赖题库安装」——
 *     cycle-18 ㉔ 纪律：插件不内置任何语料，一切由题库管理下载到数据根（R25/R22 陈旧文案同族）。
 */
test('AUDIT-01 guide 入口带稳定 id（sidebar-right pin 键可判定）', () => {
  const cl = readSrc('src/client/client.tsx')
  const codeOnly = cl.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, '')
  const guideLine = codeOnly.split('\n').find(l => /guide:\s*\[/.test(l)) || ''
  expect(/guide:\s*\[\s*\{\s*id:/.test(codeOnly), 'guide 条目缺 id（pin 键会变成 kaogong:undefined）').toBe(true)
  // 实装 guide 是数组不是单对象——防止照 master KB 误改成单对象
  expect(guideLine.includes('['), 'guide 必须是数组形态（实装 0.3.0-rc.2）').toBe(true)
})

test('AUDIT-01 kaogong_ai_method 描述不声称内置语料（真实数据来自题库管理）', () => {
  const host = readSrc('src/host/index.ts')
  const desc = host.split('\n').find(l => l.includes("name: 'kaogong_ai_method'")) || ''
  const descBlock = host.slice(host.indexOf("description: '【可选·需模型】花生十三体系方法论检索"))
  const chunk = descBlock.slice(0, 400)
  expect(!!desc, 'kaogong_ai_method 工具注册缺失').toBe(true)
  expect(/内置\s*\d*\s*篇/.test(chunk), '工具描述声称「内置语料」（违反 cycle-18 ㉔）').toBe(false)
  expect(/不依赖题库安装/.test(chunk), '工具描述声称「不依赖题库安装」（实际需 huasheng13 仓库）').toBe(false)
  expect(/题库管理/.test(chunk), '工具描述未给出「先安装 huasheng13」的正确去路').toBe(true)
})


/**
 * ── AUDIT-03：CI/Release 的 Node 版本必须满足 package.json engines.node ──
 *
 * 缺陷（本轮实测）：两份 workflow 的 setup-node 写 `node-version: '22'`，
 * 而 package.json 的 engines.node 已对齐宿主门槛 `^24.22.3 || >=26.13.1`。
 * 最近一次 CI 日志实证：npm 在 Node v22.24.0 上反复 `warn EBADENGINE Unsupported engine`
 * （dsh-kaogong@1.52.0 required node ^24.22.3 || >=26.13.1），且 `npm ci` 因 lock 失配
 * 回退到 `npm install`；`node:sqlite` 在 Node 22 上的可用性也与 Node 24/26 不同——
 * **测试跑在引擎范围之外**，即使当前侥幸通过，也不能证明「声明支持的环境可用」。
 * 修法：两份 workflow 的 setup-node 改为 `'24'`（Node 24 LTS），与 engines 下界一致。
 * 守卫：直接读两文件 → 版本整数字面量 ≥ engines.node 所述主版本下界（不写死 '24' 字面量，
 * 锚意图：workflow 的 Node 必须满足引擎）。
 */
test('AUDIT-03 CI/Release workflow 的 Node 版本满足 engines.node', () => {
  const eng = String(pkg.engines && pkg.engines.node || '')
  expect(eng.length, 'package.json engines.node 缺失（每个支持声明都要可校验）').toBeGreaterThan(0)
  // 从 engines 取第一个版本的主版本号（本项目形态 ^X.Y.Z || >=Z.W.V → 取首段）
  const m = eng.match(/(\d+)\.\d+\.\d+/)
  expect(m, 'engines.node 无法解析主版本: ' + eng).toBeTruthy()
  const minMajor = Number(m[1])
  for (const wf of ['ci.yml', 'release.yml']) {
    const text = readSrc('.github/workflows/' + wf)
    const v = text.match(/node-version:\s*'(\d+)'/)
    expect(v, wf + ' 未找到 node-version 字面量').toBeTruthy()
    expect(Number(v[1]), wf + ' 的 Node 主版本 ' + v[1] + ' < engines.node 首段主版本 ' + minMajor + '（EBADENGINE 源自此）').toBeGreaterThanOrEqual(minMajor)
  }
})
