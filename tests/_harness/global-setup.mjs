/**
 * tests/_harness/global-setup.mjs — vitest setupFiles（cycle-75 BL-TEST-06）
 *
 * ── 为什么需要这个文件（而不是只改 harness）──
 *   把 `process.env.KG_DATA_DIR` 设进 `tests/_harness/server.mjs` 的模块顶层**不够**：
 *   ESM 的 import 顺序由各测试文件自己决定，像 `tests/smoke/srs.test.mjs` 先
 *   `import { setupDomain } from '../_harness/server.mjs'`——但另一些文件（unit 类）
 *   会先 import `dist/...` 模块。`dist/server/dataRoot.js` 在**模块加载期**就把
 *   USER_DATA_ROOT / PROGRESS_DIR 算成常量，一旦它先被加载，
 *   之后设 env 就只影响「新读 env 的代码」，常量仍是真实用户根
 *   → 出现「设了 env 但还是写进用户库」的静默失败。
 *
 *   vitest 的 `setupFiles` 在**任何测试文件与其 import 之前**执行，
 *   是唯一能保证「env 先于一切 dist 模块」的钩子。
 *
 * 隔离目标 = `~/.dsh/kaogong-test/`（用户根的**兄弟目录**）。
 * CI 或需要指定目录时用 `KG_DATA_DIR` 覆盖（本文件不覆盖已有值）。
 */
import { resolveTestDataRoot } from './sandbox.mjs'

if (!process.env.KG_DATA_DIR) {
  process.env.KG_DATA_DIR = resolveTestDataRoot()
}
// 双保险：DSH_HOME 也指向隔离根的父级，防止插件内部按 DSH_HOME 解析写回主力
// （loader e2e 已验证这条通道有效）。
if (!process.env.KG_TEST_KEEP_DSH_HOME && !process.env.DSH_HOME_TEST_ISOLATED) {
  // 不覆盖 DSH_HOME 本身（它决定 ~/.dsh 的位置，改了会让隔离根也漂移），
  // 只标记已隔离，供需要区分「测试态」的代码判定。
  process.env.DSH_HOME_TEST_ISOLATED = '1'
}