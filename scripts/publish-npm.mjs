#!/usr/bin/env node
/**
 * publish-npm.mjs —— npm 发布器（**显式固定 cwd**，BL-REL-05 / 教训㊳）
 *
 * ── 为什么需要这个脚本 ──
 * `npm publish` 的「当前目录」是**隐式参数**。教训㊳ 记录过一次事故：
 * 在错误 cwd（如宿主 profile 根）执行会读到**别的 package.json** →
 * `semver.parse(null).prerelease` 抛 TypeError。
 *
 * 本轮（v1.44.0）再次撞上：`vault_run` 注入 token 后运行的 npm 工作目录是
 * 宿主 profile 根，那里的 `dsh-env-general` 依赖写的是
 * `github:...#<sha>&path:/github-package` —— npm 解析该 spec 时炸在
 * `Cannot read properties of null (reading 'prerelease')`（正是㊳ 的同族形态）。
 * `--prefix` **不能**解决：它只改安装前缀，不改配置发现路径。
 *
 * ── 本脚本做什么 ──
 *   ① `process.chdir(仓库根)` —— 用 `import.meta.url` 推导，绝不依赖调用环境 cwd；
 *   ② 校验 `package.json` 的 name/version 与 `dist` 产物版本一致（三锚点之一）；
 *   ③ 校验 `dist/client/client.js` 是 combo 形态（行首 import = 0）——
 *      发布物形态是宿主启动的先验条件（cycle-20 教训）；
 *   ④ spawn `npm publish`，用**同目录 .npmrc** 读 token（不落盘明文）。
 *
 * 用法：node scripts/publish-npm.mjs [--dry-run]
 *   token 来源：环境变量 NPM_TK（推荐，由 vault_run 注入）
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// ① 显式固定 cwd（㊳：子进程工具的当前目录是隐式参数，必须写进脚本）
process.chdir(ROOT)

const DRY = process.argv.includes('--dry-run')
const fail = (m) => { console.error('[publish] ❌ ' + m); process.exit(1) }

// ② 三锚点之一：package.json 与构建产物版本一致
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
if (!pkg.name || !pkg.version) fail('package.json 缺 name/version（读错目录？）')
const distPath = join(ROOT, 'dist', 'shared', 'manifest.js')
if (!existsSync(distPath)) fail('缺 dist/shared/manifest.js，先运行 npm run build')
const mod = await import(pathToFileURL(distPath).href)
const distVersion = mod.CAPABILITIES?.plugin?.version
if (distVersion !== pkg.version) fail(`版本不一致：package.json=${pkg.version} dist=${distVersion}`)

// ③ 发布物形态硬守卫（R11 第四次复发的防线：坏产物绝不进 npm）
const combo = join(ROOT, 'dist', 'client', 'client.js')
if (!existsSync(combo)) fail('缺 dist/client/client.js')
const comboText = readFileSync(combo, 'utf8')
/**
 * ⚠️ 先剥注释再判（项目既有纪律：AUTH-01 / SRS-DUE-08 同款）。
 * 合并产物里有一段说明文字「…import 改写按名去重…」，它**在注释块内**，
 * 首版不剥注释直接 `/^\s*(import|export)\s/m` → 对该行假红，
 * 把「产物是好的」误判成「产物是裸 ESM」。守卫自己也会说谎（教训㊲）。
 */
const comboCode = comboText
  .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))   // 块注释整体抹成空白（保留行号）
  .replace(/^[ \t]*\/\/.*$/gm, '')
if (/^\s*(import|export)\s/m.test(comboCode)) fail('dist/client/client.js 含行首 import/export（裸 ESM，宿主会拒绝加载）')
if (!/__ModuleLoader__\.load\s*\(/.test(comboText)) fail('dist/client/client.js 缺 combo load 头')
/**
 * factory 的返回形态是**多行**：
 *     return {
 *         inject: ['slots', 'locale'],
 *         apply(ctx) { … }
 *     }
 * 首版判据写 `return\s*\{\s*inject\s*,?\s*apply\s*\}`（要求单行紧凑形态）→ 假红。
 * 真实判据应看「同一个对象字面量里同时有 inject: 与 apply」。用剥注释后的代码判。
 */
if (!/return\s*\{[\s\S]{0,400}?inject\s*:[\s\S]{0,400}?apply\s*[(:]/.test(comboCode)) {
  fail('combo factory 缺 return {inject, apply}（R11：加载器会收到 undefined）')
}

// ④ 发布
/**
 * ── registry 必须**显式钉死**（2026-12-22 实测事故）──
 *
 * 本轮发布出现「看似成功、实际没发到官方源」：
 *   · 脚本打印 `+ dsh-kaogong@1.49.0`（npm 的成功回执）；
 *   · 但 `registry.npmjs.org/dsh-kaogong/1.49.0` 返回 **404**；
 *   · 查 `npm config get registry` → `https://registry.npmmirror.com`（淘宝镜像）。
 *
 * 即：npm 把包发到了**镜像站**，而用户装包走的是官方源。
 * `+ pkg@ver` 只是「注册表接受了这次 PUT」的回执，**不代表发到了哪个注册表**——
 * 把「命令成功」当成「发布成功」是这类事故的共同根因。
 *
 * 修法：默认显式 `--registry https://registry.npmjs.org`（可用 NPM_PUBLISH_REGISTRY 覆盖，
 * 供内部私服场景）。并新增「发布后复验」段：直接查官方源的版本端点，
 * 404 即视为失败——**判定以官方源可查为准，不以 npm 的退出码为准**。
 */
const REGISTRY = process.env.NPM_PUBLISH_REGISTRY || 'https://registry.npmjs.org'
const args = ['publish', '--access', 'public', '--registry', REGISTRY]
if (DRY) args.push('--dry-run')
console.log(`[publish] ${pkg.name}@${pkg.version} cwd=${ROOT}${DRY ? ' (dry-run)' : ''}`)
try {
  /**
   * 用 `pipe` 而非 `inherit`：`inherit` 时 execFileSync 的异常**不带 stdout/stderr**，
   * 失败信息全丢（本轮实测：只看到「退出码 ?」）。pipe 才能把 npm 的真实原因打出来。
   */
  const out = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: ROOT,                                   // 显式再传一次（双重保险）
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    /**
     * Windows 上 `npm.cmd` 是批处理包装器，`execFileSync` 直调会 `EINVAL`
     * （Node 安全限制：.cmd/.bat 必须经 shell）。开启 shell 后参数仍是数组形式，
     * 不会发生字符串拼接注入——本脚本所有参数都是常量，无外部输入。
     */
    shell: process.platform === 'win32',
    env: { ...process.env, npm_config_prefix: ROOT },
  })
  process.stdout.write(out)
} catch (e) {
  const msg = String((e.stdout || '') + (e.stderr || '') || (e && e.message) || '')
  process.stderr.write(msg)
  fail('npm publish 失败（退出码 ' + (e.status ?? '?') + '）')
}

/**
 * ⑤ 发布后复验（**判定以官方源可查为准，不以 npm 退出码为准**）。
 *
 * 为什么必须有这一步：本轮实测「脚本打印 `+ pkg@ver` 但官方源 404」——
 * 因为 npm 配置的 registry 是镜像站，包发去了那里。
 * `+ pkg@ver` 只表示「某个注册表接受了 PUT」，不表示发到了用户装包的源。
 *
 * 复验策略：
 *   · 版本端点返回 200 → 成功；
 *   · 404 → 明确失败（不是传播延迟：版本端点是强一致的，列表端点才可能缓存）；
 *   · 其它/网络异常 → 警告但不判失败（可能是本机网络问题，不冤枉一次成功发布）。
 *
 * `--dry-run` 不做复验。
 */
if (!DRY) {
  const verUrl = REGISTRY.replace(/\/+$/, '') + '/' + encodeURIComponent(pkg.name) + '/' + encodeURIComponent(pkg.version)
  process.stdout.write(`[publish] 复验 ${verUrl}\n`)
  let code = 0
  try {
    const res = await fetch(verUrl, { method: 'GET' })
    code = res.status
  } catch (e) {
    console.warn('[publish] ⚠ 复验请求失败（网络问题，不据此判定发布失败）: ' + String((e && e.message) || e))
    code = -1
  }
  if (code === 200) {
    console.log('[publish] ✅ 复验通过：' + pkg.name + '@' + pkg.version + ' 已在 ' + REGISTRY + ' 可查')
  } else if (code === 404) {
    fail(
      '复验失败：' + REGISTRY + ' 查不到 ' + pkg.version + '。\n' +
      '  npm 回执「+ ' + pkg.name + '@' + pkg.version + '」只表示某个注册表接受了 PUT——\n' +
      '  请检查 `npm config get registry` 是否指向镜像站（npmmirror 等），\n' +
      '  本脚本已默认 --registry ' + REGISTRY + '，若仍失败可能是 token 无该源权限。',
    )
  } else if (code > 0) {
    console.warn('[publish] ⚠ 复验返回 ' + code + '（非 200/404），请手工确认')
  }
}
