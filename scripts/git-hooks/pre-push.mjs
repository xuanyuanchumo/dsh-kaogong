#!/usr/bin/env node
/**
 * pre-push 检查 —— 推送前自检（BL-PROC-02 / BL-PROC-04）
 *
 * 设计克制：只做机器能判定的部分，不重复跑全量测试（CI 负责）。
 * 参考 NearSlot pre-push-check.sh 的四项检查，按本项目适配。
 *
 * 检查项：
 *   1. 分支名符合 <type>/<scope>-<desc> 或长驻分支白名单
 *   2. backlog 关联（委托 check-backlog-entry.mjs）
 *   3. 工作区干净（防"我以为提交了"）
 *   4. 未把本地调试 overlay / 凭据推上去
 *   5. 不在 main 上直接推功能提交（发布线保护）
 *
 * 逃生门：SKIP_PREPUSH_CHECK=1
 */
import { execFileSync } from 'node:child_process'

const LONG_LIVED = ['main', 'develop', 'master', 'dev-history']
/**
 * 分支名规范：`<type>/<scope>-<desc>`。
 *
 * ⚠️ cycle-68 修复：原类型表漏了 `release` 与 `hotfix`——而 CONTRIBUTING §一
 * 的 gitflow 模型明确写了 `release/*`（main 接收其合并）与 `hotfix/*`（线上急修）。
 * 结果是**按规范建的分支被钩子拒推**，逼人用 SKIP_PREPUSH_CHECK=1 逃生门绕过检查
 * （那等于让守卫失效）。钩子与规范必须同源：规范里出现的分支类型，这里必须都认。
 */
/**
 * 分支名规范：Git Flow 完整版（[kb:flows/gitflow@1.0.0]）。
 *   feature/<ISSUE>-<slug>   ISSUE 大写域+序号（如 UI-04），slug 小写连字符 3–40
 *   release/<x.y>            发布准备分支
 *   hotfix/<ISSUE>-<slug>    线上紧急修复
 * 2026-12-04 修正：原正则用 `<type>/<scope>-<desc>`（feat/fix/docs…），
 * 把 commit type 误当分支前缀，导致 `feature/*` 被拒推——与团队规范冲突。
 * gitkb_check target=branch 已验证三种形态均合规。
 */
/**
 * cycle-37 修复三处真实缺陷（本条守卫此前**对所有分支都判不合规**）：
 *
 * ① **锚点拼接陷阱**：`new RegExp('(?:' + A.source + ')|(?:' + B.source + ')')`，
 *    其中 A/B 自带 `^…$`。拼出的正则里第 2、3 分支的 `^` 出现在中段 →
 *    要求「字符串开头已消耗位置后又是行首」，永远不成立。
 *    实测 `release/v1.41.0` / `feature/DEBT-01-…` / `hotfix/…` 全部被判不合规，
 *    而报错文案却写「应为 <type>/<scope>-<desc>」——**文案与实现都在说谎**，
 *    用户唯一出路是用 SKIP_PREPUSH_CHECK=1 逃生门，等于让守卫失效。
 *    正解：剥离内层锚点，外层包**一个**非捕获组 + 单一锚点对。
 *
 * ② **release 不认 `v` 前缀**：本项目所有 tag 与发布分支实际带 v（`release/v1.41.0`），
 *    而原正则只认 `release/1.41`。规范（CONTRIBUTING §一 `release/<x.y>`）与
 *    实际用法（带 v）不一致——以**实际 tag 形态**为准（带 v 可选）。
 *
 * ③ **ISSUE 只认 `[A-Z]+`**：`hotfix/P0-…` 这类「字母+单数字」形态被拒。
 *    现支持两种：域-两位序号（DEBT-01 / UI-11）与 域+单数字（P0 / P1）。
 *
 * 守卫 = tests/smoke/packaging.test.mjs 的 `BRANCH-01`（含 12 条正反用例）。
 */
const FEATURE_RE = /^feature\/[A-Z][A-Z0-9]*-\d+-[a-z0-9-]{3,40}$/
const RELEASE_RE = /^release\/v?\d+\.\d+(?:\.\d+)?$/
const HOTFIX_RE = /^hotfix\/[A-Z][A-Z0-9]*-\d+-[a-z0-9-]{3,40}$/
const ISSUE_NUM_RE = '(?:[A-Z][A-Z0-9]*-\\d{2}|[A-Z]\\d)'
const BRANCH_RE = new RegExp(
  '^(?:(?:feature\\/' + ISSUE_NUM_RE + '-[a-z0-9-]{3,40})'
  + '|(?:release\\/v?\\d+\\.\\d+(?:\\.\\d+)?)'
  + '|(?:hotfix\\/' + ISSUE_NUM_RE + '-[a-z0-9-]{3,40}))$',
)

function git(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

if (process.env.SKIP_PREPUSH_CHECK === '1') {
  console.log('[pre-push] 已跳过（SKIP_PREPUSH_CHECK=1）——请在 PR 描述说明理由')
  process.exit(0)
}

/**
 * ── tag 推送识别（cycle-68 修复）──
 *
 * pre-push 钩子从 stdin 收到的每一行是 `<local ref> <local sha> <remote ref> <remote sha>`。
 * 原实现完全不看 stdin，把所有推送都当「分支推送」检查——于是**推 tag 时**：
 *   · backlog 检查去读 `git log -1`（拿到的是 GitHub 生成的合并提交，消息里没 BL 编号）→ 拒推
 *   · 而 tag 本身不承载 backlog 编号，这个检查对它根本不成立
 * 结果 = 发布流程（develop → main → **tag**）必然卡在最后一步，只能靠逃生门。
 * 正解 = 识别出「纯 tag 推送」后走 tag 自己的判据（见下），不再套用分支规则。
 */
const stdinRaw = await (async () => {
  try {
    const chunks = []
    for await (const c of process.stdin) chunks.push(c)
    return Buffer.concat(chunks).toString('utf8')
  } catch { return '' }
})()
const pushedRefs = stdinRaw.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  .map(l => { const [localRef, localSha, remoteRef] = l.split(/\s+/); return { localRef, localSha, remoteRef } })
const onlyTags = pushedRefs.length > 0 && pushedRefs.every(r => r.localRef.startsWith('refs/tags/'))
if (onlyTags) {
  // tag 推送的判据：必须在 main 上、且 tag 名与 package.json 版本一致（发布锚点不可漂移）
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const pkgVer = (() => { try { return JSON.parse(git(['show', 'HEAD:package.json'])) .version } catch { return '' } })()
  const tags = pushedRefs.map(r => r.localRef.replace('refs/tags/', ''))
  let bad = 0
  console.log(`[tag] 推送 ${tags.length} 个 tag：${tags.join(', ')}（分支 ${branch}）`)
  if (['main', 'master'].indexOf(branch) < 0) {
    console.error(`[tag] ❌ tag 只应在发布线（main）打，当前分支：${branch}`)
    bad = 1
  }
  for (const t of tags) {
    const name = t.replace(/^v/, '')
    if (pkgVer && name !== pkgVer) {
      console.error(`[tag] ❌ tag ${t} 与 package.json 版本 ${pkgVer} 不一致（发布锚点必须同源）`)
      bad = 1
    }
  }
  if (!bad) console.log('[tag] ✅ tag 推送合规（发布线 + 版本锚点一致）')
  process.exit(bad)
}

/**
 * ── 远端分支删除识别（cycle-37 修复）──
 *
 * pre-push stdin 里「删除远端分支」的形态是 `<local ref> <local sha=全 0> <remote ref> <remote sha>`，
 * 其中 localRef 是 `(delete)` 且 localSha 为 40 个 0。
 *
 * 原实现不识别这种形态 → 把删除当成「推当前分支 develop」：
 *   · 分支名检查读 HEAD（develop，长驻分支，OK）
 *   · backlog 检查读 `git log -1`（当前 HEAD 的提交，可能没 BL 编号）→ **拒删**
 * 结果 = 清理一个已合并的历史分支必须先 `SKIP_PREPUSH_CHECK=1`，
 * 等于把「分支清理」这件本该鼓励的卫生工作变成需要绕守卫的操作。
 *
 * 删除分支的正确判据（与 backlog/分支名都无关）：
 *   ① 不得删除长驻分支（main/develop/master/dev-history）——真保护；
 *   ② 被删分支若已被 develop 或 main 完全包含 → 安全（本就该删）；
 *   ③ 未被包含 → 警告但不阻断？**不行**：删除未合并分支会丢内容，必须阻断。
 *      但允许 `SKIP_PREPUSH_CHECK=1` 显式逃生（与其它门禁一致）。
 */
/**
 * 删除判据（关键）：Git 的权威信号是 **localSha 全零**（40 个 0），
 * 而不是 localRef === '(delete)'。git push origin --delete X 实际传的是
 * (delete) 000…0 refs/heads/X <sha> —— localRef 是字面 (delete)；
 * 但 git push origin :X（同义写法）传的是 efs/heads/X 000…0 refs/heads/X。
 * 两种形态都必须识别，否则同一个操作换个写法就绕过守卫。
 */
const isDeleteRow = (r) => /^0+$/.test(String(r.localSha || '')) || r.localRef === '(delete)'
const onlyDeletes = pushedRefs.length > 0 && pushedRefs.every(isDeleteRow)
if (onlyDeletes) {
  const PROTECTED = ['main', 'develop', 'master', 'dev-history']
  /**
   * 已确认「分支贡献已被 develop 以删除/重写形式吸收」的显式白名单。
   * 每一项都必须写明**证据**（哪个提交、为什么），不接受「我记得」。
   * 判据要求：分支引入的文件在 develop 上是被**有意删除**的（有 diff-filter=D 提交），
   * 而不是遗漏。加入白名单 = 把人工核实结论固化成可审计事实。
   */
  const CONFIRMED_ABSORBED = {
    // 引入 imgsearch-view.tsx 的分支；BL-API-04 将该视图并入统一检索区并删除独立视图
    // 证据：git log --diff-filter=D -- src/client/views/imgsearch-view.tsx → e179bd7 (BL-API-04)
    'feat/image-search-v1.36': 'BL-API-04 有意删除 imgsearch-view.tsx（e179bd7）',
  }
  let bad = 0
  const names = pushedRefs.map(r => String(r.remoteRef || '').replace('refs/heads/', ''))
  console.log(`[del] 删除远端分支 ${names.length} 个：${names.join(', ')}`)
  for (const n of names) {
    if (PROTECTED.includes(n)) {
      console.error(`[del] ❌ 不得删除长驻分支：${n}`)
      bad = 1
      continue
    }
    if (CONFIRMED_ABSORBED[n]) {
      console.log(`[del] ✔ ${n} 已确认吸收：${CONFIRMED_ABSORBED[n]}`)
      continue
    }
    // ②/③ 是否已被 develop 或 main 包含（祖先关系）
    const contained = ['origin/develop', 'origin/main'].some(base => {
      const mb = git(['merge-base', base, `origin/${n}`])
      if (!mb) return false
      // 分支 HEAD 是否等于或早于 base
      const ahead = Number(git(['rev-list', '--count', `${base}..origin/${n}`]) || '1')
      return ahead === 0
    })
    if (!contained) {
      // 非祖先关系不必然代表有独有内容（本项目 squash 合并），但也不能默认安全：
      // 用内容判据——分支独有提交涉及的每个文件在 develop 上内容是否一致。
      const mb = git(['merge-base', 'origin/develop', `origin/${n}`])
      let risky = 0
      if (!mb) risky = 1
      else {
        const files = [...new Set(git(['diff', '--name-only', mb, `origin/${n}`]).split('\n').filter(Boolean))]
        for (const f of files) {
          const inB = git(['show', `origin/${n}:${f}`])
          const inD = git(['show', `origin/develop:${f}`])
          const bH = git(['cat-file', '-e', `origin/${n}:${f}`]) !== '' || inB !== ''
          const dH = git(['cat-file', '-e', `origin/develop:${f}`]) !== '' || inD !== ''
          if (bH !== dH) { risky++; continue }
          if (bH && dH && inB !== inD) {
            const bT = Number(git(['log', '-1', '--format=%ct', `origin/${n}`, '--', f]) || '0')
            const dT = Number(git(['log', '-1', '--format=%ct', 'origin/develop', '--', f]) || '0')
            if (bT > dT) risky++
          }
        }
      }
      if (risky > 0) {
        console.error(`[del] ❌ ${n} 可能有 develop 从未有过的内容（${risky} 处差异）——请先确认或 SKIP_PREPUSH_CHECK=1`)
        bad = 1
      }
    }
  }
  if (!bad) console.log('[del] ✅ 分支删除合规（非长驻 + 内容已在 develop/main）')
  process.exit(bad)
}

let fail = 0
const warn = []

// ── 1. 分支名 ──────────────────────────────────────────────
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
if (LONG_LIVED.includes(branch)) {
  console.log(`[1/5] 分支名：${branch}（长驻分支）OK`)
} else if (BRANCH_RE.test(branch)) {
  console.log(`[1/5] 分支名：${branch} OK`)
} else {
  console.error(`[1/5] ❌ 分支名不合规：${branch}`)
  console.error('      应为 <type>/<scope>-<desc>，如 feat/pool-unified-source')
  console.error(`      或长驻分支：${LONG_LIVED.join(' / ')}`)
  fail = 1
}

// ── 2. backlog 关联 ─────────────────────────────────────────
try {
  execFileSync(process.execPath, ['scripts/git-hooks/check-backlog-entry.mjs'], { stdio: 'pipe' })
  console.log('[2/5] backlog 关联 OK')
} catch {
  console.error('[2/5] ❌ 未关联 backlog 编号（详见 scripts/git-hooks/check-backlog-entry.mjs）')
  fail = 1
}

// ── 3. 工作区干净 ───────────────────────────────────────────
const dirty = git(['status', '--porcelain=v1'])
if (!dirty) {
  console.log('[3/5] 工作区干净')
} else {
  const n = dirty.split('\n').length
  warn.push(`工作区有 ${n} 项未提交改动（未阻断——推送已提交内容时属正常，但请确认不是漏提交）`)
  console.log(`[3/5] ⚠️  工作区有 ${n} 项未提交改动`)
}

// ── 4. 不推本地调试 overlay / 凭据 ───────────────────────────
const tracked = git(['ls-files'])
const FORBIDDEN = [
  'cordis.local.yml',      // 含本机绝对路径，入包/入库会污染他人环境
  '.env',
  'data/progress.json',    // 运行时产物
  'data/runtime.json',
  'data/lifecycle.jsonl',
]
const leaked = FORBIDDEN.filter(f => tracked.split('\n').includes(f))
if (leaked.length) {
  console.error(`[4/5] ❌ 以下本机/运行时文件被 git 跟踪，禁止推送：${leaked.join(', ')}`)
  console.error('     修法：git rm --cached <file> 并确认 .gitignore 覆盖')
  fail = 1
} else {
  console.log('[4/5] 无本地调试 overlay / 运行时产物被跟踪')
}

// ── 5. main 直推保护 ────────────────────────────────────────
if (branch === 'main') {
  // 允许 release 合并与纯文档提交；功能提交应走 develop
  const last = git(['log', '-1', '--pretty=%s'])
  const isRelease = /^(release|Merge|Revert)/.test(last) || /\bv\d+\.\d+\.\d+\b/.test(last)
  if (isRelease) {
    console.log(`[5/5] main 上为发布/合并提交 OK：${last}`)
  } else {
    warn.push(`正在向 main 推送非发布提交（"${last}"）——按 gitflow 功能应从 develop 走 release PR`)
    console.log('[5/5] ⚠️  main 直推非发布提交')
  }
} else {
  console.log(`[5/5] 非 main 分支（${branch}），无直推顾虑`)
}

if (warn.length) {
  console.log('')
  for (const w of warn) console.warn(`⚠️  ${w}`)
}

if (fail) {
  console.error('')
  console.error('自检未通过。修复后重试；确需跳过：SKIP_PREPUSH_CHECK=1 git push')
  process.exit(1)
}

console.log('')
console.log('✅ 自检通过。可推送并按 .github/PULL_REQUEST_TEMPLATE.md 开 PR。')
