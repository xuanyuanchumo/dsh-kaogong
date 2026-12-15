#!/usr/bin/env node
/**
 * check-backlog-entry.mjs —— backlog 关联校验（BL-PROC-01 / BL-PROC-02）
 *
 * 为什么需要：
 *   本项目原 .cycles/tech-debt/backlog.md 已随 305c13c 取消跟踪，债务清单实际失联。
 *   "做了但没人知道是哪条"是流程散架的起点（NearSlot 在同一问题上栽过）。
 *
 * 通过条件（任一）：
 *   1. 分支名或**待推送提交全集**的提交信息含 BL-<域>-<序号>（2026-12-02 修正：原实现只看
 *      `git log -1`，feature 分支带多条提交、最新一条无 BL 时误报；与 changed 口径统一）；
 *   2. 本次待推送变更包含 docs/agents/BACKLOG.md（说明同步更新了清单）；
 *   3. 提交信息含 Closes/Refs #N（关联 issue 亦可追溯）；
 *   4. 显式 SKIP_BACKLOG_CHECK=1。
 *
 * 逃生门是设计的一部分：没有逃生门的门禁最终会被整体绕过。
 */
import { execFileSync } from 'node:child_process'

const BL_RE = /BL-[A-Z]+-\d+/
const ISSUE_RE = /\b(Closes|Refs?|Fixes)\s+#\d+/i

function git(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

if (process.env.SKIP_BACKLOG_CHECK === '1') {
  console.log('[backlog] 已跳过（SKIP_BACKLOG_CHECK=1）——请在 PR 描述说明理由')
  process.exit(0)
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])

/**
 * ── release/* 特例（cycle-39 重做；首版修复曾因未提交被 `git reset --hard` 抹掉）──
 *
 * 为什么需要：gitflow 下 `release/<x.y>` 是**发布指针**——
 *   ① 命名规范是 `<x.y>`，**不含 BL 编号**（CONTRIBUTING §一）；
 *   ② 通常只是 develop 的 fast-forward（`origin/develop..HEAD` 为空）。
 * 于是本检查对它**必然误报**：范围空 → 无提交信息 → 分支名无 BL → 拒推。
 * 结果 = 每次正式发布都要 `SKIP_BACKLOG_CHECK=1`，把逃生门变成常规路径
 * （与 pre-push 分支名、tag 推送、分支删除三处同族：守卫没认出该形态）。
 *
 * 正确判据：release 分支的 backlog 关联由**它承载的提交**保证——
 * 那些提交在合入 develop 时已经过本检查。release 分支本身只需确认
 * 「HEAD 就是 origin/develop 或其后代」（即没有夹带未检查的提交）。
 *
 * ⚠️ 本文件曾被遗漏提交而丢失，修复后必须随当次提交入库——见 INCIDENTS 教训。
 */
if (/^release\//.test(branch)) {
  const devRef = git(['rev-parse', 'origin/develop'])
  const headRef = git(['rev-parse', 'HEAD'])
  let covered = devRef !== '' && devRef === headRef
  if (!covered && devRef) {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/develop'], { stdio: ['ignore', 'ignore', 'ignore'] })
      covered = true
    } catch { covered = false }
  }
  if (covered) {
    console.log(`[backlog] ✅ release 分支（${branch}）= develop 指针，承载提交已在 develop 过检`)
    process.exit(0)
  }
  console.log(`[backlog] ⚠️ release 分支（${branch}）含 develop 之外的提交，继续走常规判据`)
}

// 待推送范围：优先 origin/<branch>..HEAD；新分支无 upstream 时回退 origin/develop..HEAD
const upstream = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])
const pushRange = `${upstream || 'origin/develop'}..HEAD`

// 待推送变更（兼容本地未提交 + 已暂存）
const changed = [
  git(['diff', '--name-only', 'HEAD']),
  git(['diff', '--cached', '--name-only']),
  git(['diff', '--name-only', pushRange]),
].join('\n')

// 判定依据 = 分支名 + 待推送提交全集的信息（非仅最后一条）
const pushMsgs = git(['log', '--pretty=%s%n%b', pushRange])
const target = `${branch}\n${pushMsgs}`

if (BL_RE.test(target)) {
  console.log(`[backlog] ✅ 分支/提交信息已关联 ${target.match(BL_RE)[0]}`)
  process.exit(0)
}
if (ISSUE_RE.test(target)) {
  console.log(`[backlog] ✅ 提交信息已关联 issue（${target.match(ISSUE_RE)[0]}）`)
  process.exit(0)
}
if (changed.includes('docs/agents/BACKLOG.md')) {
  console.log('[backlog] ✅ 本次变更同步更新了 docs/agents/BACKLOG.md')
  process.exit(0)
}

console.error('[backlog] ❌ 未关联 backlog 编号')
console.error('')
console.error('  三选一：')
console.error('   1) 分支名或提交信息写明编号，如  feat(pool): 统一抽题池 (BL-POOL-01)')
console.error('   2) 提交信息关联 issue，如          Refs #5')
console.error('   3) 同步更新 docs/agents/BACKLOG.md（新增或改状态）')
console.error('')
console.error('  确认与待办无关时：SKIP_BACKLOG_CHECK=1 git push')
process.exit(1)
