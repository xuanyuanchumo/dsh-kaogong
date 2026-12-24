#!/usr/bin/env node
/**
 * pre-commit 钩子 —— 文档门禁（BL-DOC-02）
 *
 * 只做机器能判定的部分，不重复跑全量测试（CI 负责）。
 * 触发条件：仅当本次提交涉及 docs/ 或 README 时才跑，避免无关提交被拖慢。
 *
 * 六检（移植 NearSlot check_docs.py 的确定性规则）：
 *   C1 frontmatter 必填：title / status(draft|current|legacy) / updated
 *   C2 相对链接可达
 *   C3 current 文档可从最近目录 README 到达
 *   C4 事实源声明存在（本项目用「关联文件」字段，可选）
 *   C5 禁用 archive/ 目录（历史靠 Git）
 *   C6 legacy 必须有 superseded_by
 *
 * 逃生门：SKIP_DOCS_CHECK=1
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

function git(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

if (process.env.SKIP_DOCS_CHECK === '1') {
  console.log('[pre-commit] 已跳过文档门禁（SKIP_DOCS_CHECK=1）——请在 PR 描述说明理由')
  process.exit(0)
}

// 只看暂存区
// ★ 假门禁修复：docTouched 必须与 check-facts 的 DOC_FILES 共用同一份常量，
//   否则出现「check-facts 声明校验 CLAUDE.md，pre-commit 却跳过它」的绕过（reviewer-code 实测）。
import { WATCHED_DOCS } from '../docs/doc-files.mjs'

const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACM'])
const watchedDocs = WATCHED_DOCS
// 再加门禁本身覆盖但 DOC_FILES 未列的文件（docs/ 下全部 + 根目录 changelog）
function isDoc(f) {
  return watchedDocs.has(f) || f.startsWith('docs/') || f === 'CHANGELOG.md'
}
const docTouched = staged.split('\n').filter(Boolean).some(isDoc)

if (!docTouched) {
  process.exit(0)   // 未涉及文档，直接放行
}

console.log('[pre-commit] 检测到文档变更，运行文档门禁……')

try {
  const out = execFileSync(process.execPath, ['scripts/docs/check-docs.mjs'], {
    encoding: 'utf-8',
    stdio: 'pipe',
  })
  process.stdout.write(out)
} catch (e) {
  if (e.stdout) process.stdout.write(e.stdout)
  if (e.stderr) process.stderr.write(e.stderr)
  console.error('[pre-commit] ❌ 文档门禁未通过（见上方详情）')
  console.error('  修复后重试；确需跳过：SKIP_DOCS_CHECK=1 git commit ...')
  process.exit(1)
}

// 数字同源（BL-DOC-01）：只在文档变更时校验
try {
  const out = execFileSync(process.execPath, ['scripts/docs/check-facts.mjs'], {
    encoding: 'utf-8',
    stdio: 'pipe',
  })
  process.stdout.write(out)
} catch (e) {
  if (e.stdout) process.stdout.write(e.stdout)
  if (e.stderr) process.stderr.write(e.stderr)
  console.error('[pre-commit] ❌ 文档数字与事实源不一致（见上方详情）')
  console.error('  事实源：docs/facts.json；确需跳过：SKIP_FACTS_CHECK=1 git commit ...')
  if (process.env.SKIP_FACTS_CHECK === '1') {
    console.warn('[pre-commit] ⚠️  已按 SKIP_FACTS_CHECK=1 放行数字校验')
    process.exit(0)
  }
  process.exit(1)
}

/**
 * BL-DOC-06（cycle-80）：API 参考受管区必须与 manifest 一致。
 *
 * 为什么单独一条而不是塞进 check-facts：check-facts 校验的是**数字**，
 * 这条校验的是**端点集合本身**（路径集合双向对账 + 视图清单不复制）。
 * 2026-12-20 审计实证：本文件此前手写，停在 60 端点、还列着 cycle-62 已删的 6 个 /api/naoku/*，
 * 而三道既有文档门全绿——因为没有任何一条在比对「文档里的端点 == manifest 的端点」。
 *
 * --check 需要 dist/shared/manifest.js；构建产物缺失时**跳过而非失败**（提交不该被构建状态绑架）。
 */
try {
  const out = execFileSync(process.execPath, ['scripts/docs/gen-api-reference.mjs', '--check'], {
    encoding: 'utf-8',
    stdio: 'pipe',
  })
  process.stdout.write(out)
} catch (e) {
  const msg = String((e.stderr || '') + (e.stdout || ''))
  if (/缺少构建产物/.test(msg)) {
    console.warn('[pre-commit] ⚠️  跳过 API 参考一致性校验（缺少 dist/shared/manifest.js，先 npm run build）')
  } else {
    if (e.stdout) process.stdout.write(e.stdout)
    if (e.stderr) process.stderr.write(e.stderr)
    console.error('[pre-commit] ❌ API 参考受管区与 manifest 不一致（见上方详情）')
    console.error('  修复：node scripts/docs/gen-api-reference.mjs 并提交；确需跳过：SKIP_DOCS_CHECK=1')
    process.exit(1)
  }
}

/**
 * ── BL-DOC-09：README 受管区必须与 facts.json 一致 ──
 *
 * 为什么是独立一条而不是并入 check-facts：
 *   `check-facts` 校验「受管区**内**的数字有没有被手改」（只认数字）；
 *   本条件校验「受管区**内容**是否等于 facts.json 渲染结果」（认整段结构——
 *   表格行序、说明文字、无库时的 `—` 降级形态）。
 *   两者职责不同：前者防「改数字」，后者防「改结构/删行/写错单位」。
 *
 * 缺 facts.json 时**跳过而非失败**：新克隆的仓库可能还没跑过 facts:gen，
 * 而提交不该被「产物不存在」绑架（与上面 API 参考 --check 同一取舍）。
 */
try {
  const out = execFileSync(process.execPath, ['scripts/docs/sync-readme-facts.mjs', '--check'], {
    encoding: 'utf-8',
    stdio: 'pipe',
  })
  process.stdout.write(out)
} catch (e) {
  const msg = String((e.stderr || '') + (e.stdout || ''))
  if (/缺少 docs\/facts\.json/.test(msg)) {
    console.warn('[pre-commit] ⚠️  跳过 README 受管区校验（缺少 docs/facts.json，先 npm run facts:gen）')
  } else {
    if (e.stdout) process.stdout.write(e.stdout)
    if (e.stderr) process.stderr.write(e.stderr)
    console.error('[pre-commit] ❌ README 受管区与 docs/facts.json 不一致（见上方详情）')
    console.error('  修复：npm run facts:sync 并提交；确需跳过：SKIP_DOCS_CHECK=1')
    process.exit(1)
  }
}

console.log('[pre-commit] ✅ 文档门禁通过')
