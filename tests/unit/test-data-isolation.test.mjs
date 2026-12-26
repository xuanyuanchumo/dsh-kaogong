/**
 * tests/unit/test-data-isolation.test.mjs —— cycle-75 BL-TEST-06 守卫
 *
 * 缺陷（2026-12-22 生产库只读实测）：
 *   用户库 `~/.dsh/kaogong/.kaogong.db` 里 wrong_book 188 行中 **155 行**是测试残留、
 *   user_kv 135 个 ws 中 **128 个**是残留。根因不是清理逻辑写错，而是
 *   **测试从来没隔离数据根**——harness 直连真实用户根，只靠「不同 ws 前缀」做逻辑隔离，
 *   而逻辑隔离只防止测试之间互污，不防止写进用户库。
 *
 * 本守卫锁三件事：
 *   ① 隔离根必须与用户根**物理不同**，且默认是「用户根的兄弟目录」而不是子目录；
 *   ② vitest 必须在 `setupFiles` 里设 KG_DATA_DIR（不能只靠 harness 模块顶层——
 *      dist/server/dataRoot.js 在模块加载期固化常量，晚了就静默失效）；
 *   ③ 残留清理判据只命中测试命名空间前缀，绝不误删真实用户 ws。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TEST_WS_PREFIXES, isTestNamespace, resolveTestDataRoot, pruneTestNamespaces } from '../_harness/sandbox.mjs'
import { readFamily } from '../_harness/src-scan.mjs'

const ROOT = process.cwd()

describe('BL-TEST-06 数据根隔离', () => {
  it('隔离根不得等于用户根，且不得是用户根的子目录', () => {
    const prev = process.env.KG_DATA_DIR
    delete process.env.KG_DATA_DIR
    const testRoot = resolveTestDataRoot()
    if (prev !== undefined) process.env.KG_DATA_DIR = prev
    const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh')
    const userRoot = path.join(home, 'kaogong')
    const norm = (s) => path.resolve(s).replace(/\\/g, '/').toLowerCase()
    expect(norm(testRoot), '隔离根等于用户根 → 测试直接写用户库').not.toBe(norm(userRoot))
    // 子目录也不行：数据根扫描逻辑会看到它
    expect(norm(testRoot).startsWith(norm(userRoot) + '/'), '隔离根是用户根的子目录 → 仍会被数据根扫描看到').toBe(false)
    // 应当是兄弟目录（同一 .dsh 下）
    expect(norm(testRoot).startsWith(norm(path.join(home, ''))), '隔离根应在同一 DSH_HOME 下（同盘可复用池库）').toBe(true)
  })

  it('vitest 配置必须在 setupFiles 里设 KG_DATA_DIR（不能只靠 harness 模块顶层）', () => {
    const cfg = fs.readFileSync(path.join(ROOT, 'vitest.config.mjs'), 'utf8')
    expect(cfg, 'vitest.config.mjs 缺 setupFiles').toMatch(/setupFiles\s*:/)
    expect(cfg, 'setupFiles 必须指向 global-setup').toMatch(/global-setup\.mjs/)
    const setup = fs.readFileSync(path.join(ROOT, 'tests/_harness/global-setup.mjs'), 'utf8')
    expect(setup, 'global-setup 未设 KG_DATA_DIR').toMatch(/process\.env\.KG_DATA_DIR\s*=/)
    // 必须尊重已有值（CI 可覆盖）
    expect(setup).toMatch(/if\s*\(!process\.env\.KG_DATA_DIR\)/)
  })

  it('harness 顶层也兜一层（双保险：直接 import harness 的路径同样被隔离）', () => {
    const h = fs.readFileSync(path.join(ROOT, 'tests/_harness/server.mjs'), 'utf8')
    expect(h).toMatch(/process\.env\.KG_DATA_DIR\s*=\s*resolveTestDataRoot\(\)/)
  })
})

describe('BL-TEST-06 残留清理判据', () => {
  it('测试命名空间前缀必须命中历史真实残留形态', () => {
    // 这些是从生产库实测到的真实残留 ws，必须全部被识别
    const realResidue = [
      'PROJ_VTEST_EXAMWB-704129d5', 'PROJ_C61REV_A-fb4ed1b3', 'DIAG_RV_1795674044340-89d9b7cf',
      'REAL_EXAMWB_170149-f7212709', 'HYDRATE_PROBE-e0e8047d', 'SBV9_mwx6k2lt-6f5bf984',
      'biz-v3-1797908243724-69868d98',
    ]
    for (const ws of realResidue) expect(isTestNamespace(ws), ws + ' 应判为测试命名空间').toBe(true)
  })

  it('真实用户命名空间绝不能被误判（误删代价极高）', () => {
    const realUsers = ['default-7505d64a', 'D_Projects_TraeProjects_kaogong-9c22330f', 'my-workspace-abc12345']
    for (const ws of realUsers) expect(isTestNamespace(ws), ws + ' 被误判为测试 → 会删用户数据').toBe(false)
    // 空/畸形
    expect(isTestNamespace('')).toBe(false)
    expect(isTestNamespace(null)).toBe(false)
    expect(isTestNamespace(undefined)).toBe(false)
    // 关键反向：前缀相似但不同的不得命中（LIKE 的 _ 通配陷阱）
    expect(isTestNamespace('PROJX-abc'), 'PROJX 不应命中 PROJ_ 前缀').toBe(false)
  })

  it('白名单非空且都是前缀（不是完整 ws，避免写死具体命名空间）', () => {
    expect(Array.isArray(TEST_WS_PREFIXES)).toBe(true)
    expect(TEST_WS_PREFIXES.length).toBeGreaterThan(3)
    for (const p of TEST_WS_PREFIXES) {
      expect(typeof p).toBe('string')
      expect(p.length).toBeGreaterThan(1)
      // 前缀不该包含 hash 段（那是具体 ws 的特征）
      expect(/[0-9a-f]{8}$/.test(p), p + ' 看起来像具体 ws 而不是前缀').toBe(false)
    }
  })

  it('pruneTestNamespaces 对 null 库是 total 的（不抛错）', () => {
    expect(() => pruneTestNamespaces(null)).not.toThrow()
    expect(pruneTestNamespaces(null).total).toBe(0)
  })
})
describe('BL-HOST-03 adopt 必须校验数据根（跨 profile 串库防线）', () => {
  it('probePort 必须校验 dbPath 的数据根与本进程 DATA_DIR 一致', () => {
    /**
     * 真实事故（cycle-75 沙箱验证时抓到）：
     *   沙箱 profile（KG_DATA_DIR=~/.dsh/kaogong-sandbox）启动时探测到
     *   主力 profile 的实例（~/.dsh/kaogong），原判据只有 `app === 'dsh-kaogong'`
     *   → 判定「已有实例」直接复用 → **沙箱的请求全部读写用户真实库**。
     *   日志显示 server-adopt 一切正常，但 /api/status.dbPath 指向主力数据根；
     *   在沙箱里做任何写操作都落在用户数据上。这是「隔离被静默击穿」的形态：
     *   所有隔离配置都对，唯独 adopt 那一行判据不足。
     */
    // BL-SPLIT-01 形态同步：probePort 已迁到 httpBootstrap.ts（同职责族），
    // 意图是「adopt 判据必须校验数据根」，与它写在哪个文件无关
    const src = readFamily('http')
    const fn = src.match(/function probePort\(port: any\) \{[\s\S]*?\n\}/)
    expect(fn, 'probePort 未找到').toBeTruthy()
    /**
     * ① 必须比较数据根（`resolve(dirname(dbPath)) === resolve(<本进程数据根>)`）。
     *
     * ⚠️ 锚**语义**不锚变量名：拆分后 probePort 通过 `needDeps()` 解构拿到
     * `dataDir`（小驼峰），而 http.ts 里的模块级常量叫 `DATA_DIR`。
     * 两者是同一个值、同一条判据——把断言钉死成字面量 `DATA_DIR` 就是假红。
     * 故判据为「dirname(dbPath) 与某个本进程数据根标识符一起参与 resolve 比较」。
     */
    expect(fn[0]).toMatch(/dirname\(dbp\)/)
    expect(fn[0], 'adopt 未校验数据根（缺本进程数据根标识）').toMatch(/\bDATA_DIR\b|\bdataDir\b/)
    expect(fn[0]).toMatch(/resolve\(/)
    // ② 必须比版本（跨版本 adopt = 装了新版却跑旧代码）
    expect(fn[0]).toMatch(/CAPABILITIES\.plugin\.version/)
    // ③ 反向：不得只判 app 名就返回（那正是缺陷形态）
    expect(fn[0]).not.toMatch(/j\.app === APP_NAME \? j : null/)
  })
})
