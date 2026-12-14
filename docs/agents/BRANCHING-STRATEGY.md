---
title: 分支管理与合并策略
status: current
updated: 2026-11-26
---
# 分支管理与合并策略

> 规范契约见 [CONTRIBUTING.md](../../CONTRIBUTING.md)。本文记录**本项目实际分支拓扑与合并方案**。

## 1. 远端现状（2026-11-20 取证）

| 远端分支 | SHA | 角色 |
|---|---|---|
| `main`（默认） | `256b70f` | 发布线，tag v1.11~v1.30（v1.11.0 起），15 个 squash 版本提交 |
| `dev-history` | `d08bf18` | 历史开发线（= 本地 `master`） |

本地 `develop`（建立在 cycle-41 归档点 `21509d5`）是逐 cycle 开发提交的集成分支。
**历史事实**：develop 与 origin/main 原先无共同祖先（发布线用 squash release commit，开发线用
逐 cycle commit）；已于 `ab63952`（2026-11-20）把 origin/main 合并入 develop 完成**一次性血缘嫁接**，
此后共同祖先 = `256b70f`（v1.30.0）。这是历史形成的双线结构，不是错误。

## 2. 统一开发分支决策

**确立 `develop` 为唯一开发主线**（本地已建立）：
- 所有未来功能/修复从 `develop` 切 `feature/<ISSUE>-<slug>`，PR 回 `develop`（Git Flow 完整版，[kb:flows/gitflow@1.0.0]）
- `main` 只接收 `develop` 的 release 合并（squash + tag）
- 旧的 9 个 `feat/*` 分支都是 `develop` 的**线性祖先**（已逐条 `merge-base --is-ancestor` 验证），
  其工作已全部包含在 `develop` 中——**无需逐个合并，可保留作历史或清理**

## 3. 双线合并方案（develop → main）

由于无共同祖先，直接 `git merge` 会报 `refusing to merge unrelated histories`。两种方案：

### 采用方案：gitflow 血缘修复 + develop → main 直连 PR（2026-11-20 实践）

研究真实 git/GitHub 规范后发现：GitHub **拒绝无共同祖先的两分支 PR**
（`PullRequest (custom): The develop branch has no history in common with main`）。
虽然本地 `--allow-unrelated-histories --squash` 可合成发布 commit，但那会绕过 PR 评审流程——
不符合「合理使用 git/GitHub 编写规范」的要求。

正解（gitflow 标准实践）：
1. `develop` 从当前工作线建立后，**先把 `origin/main` 合并进 develop**
   （`git merge --allow-unrelated-histories origin/main`，冲突取 develop 版本——cycle 内容是
   main 的功能超集）。这一步让 develop 获得 main 作为祖先，建立血缘。
2. `git push origin develop`（远端 develop 从第一次推送就存在并保持更新）。
3. 创建 PR **`develop` → `main`**（直连，标题遵循 Conventional Commits），
   按 PR 模板逐项填写验收清单。
4. 合并后 `main` 打 tag `v1.31.0`；develop 继续作为下一轮开发主线。

**已落地**：PR #7（develop → main）于 2026-11-20 创建；合并前复测 smoke 429/429 + render 66/66。

**为何不用 release bridge**：虽能从 main 建 `release/*` 合并 develop 后再提 PR（也有共同祖先），
但那引入额外中间分支且偏离「develop 是唯一开发主线」的约定。直接让 develop 合并 main
更符合 gitflow——develop 本来就该定期吸收 main 的发布变更。

## 4. 冲突预期与验证

- 实测：`git diff --stat ab63952^1 ab63952` 为**空**——即「冲突全取 develop」后合并对 develop
  树零改动（main 内容一条未进）。代价是 main 独有的 `.gitignore` 治理规则（`.cycles/*`）丢失，
  已在本轮单独恢复（见 P0 卫生修复）。
- 安全性已双向核对：`git log develop..origin/main` 为空（无 main 独有提交遗漏）；
  v1.29.1（hideBeforeAnswer）/ v1.30.0（historyApi 补录）文件与 main 逐字节等价。
- 合并后必须重跑 `npm run test:all` + ANIC 门禁，确认发布线功能未回退。

## 5. 清理策略

合并完成且 CI 绿后：
- 删除已并入 develop 的 9 个旧 `feat/*` 分支（本地 + 远端，若有）
- `dev-history` 保留为历史存档（指向 cycle-33），不再更新
- README 贡献段链接 CONTRIBUTING.md

## 6. 发布与回滚 runbook（cycle-43 评审补）

### 6.1 release 合并方式（修正：release 用 merge，不用 squash）

- **feature PR（feature/* → develop）**：squash 合并（保持 develop 线性可读）。
- **release PR（release/* → main）**：merge commit `--no-ff`，发布后回灌 develop（Git Flow 完整版）。
- **release PR（develop → main）**：**用 merge commit（`--no-ff`）**，而非 squash——否则每次 release
  都会在 main 上生成 develop 不含的新提交，导致下次 PR 再次「血缘断裂」。
- 若坚持 squash：**发布后必须强制 `main → develop` 回灌**（把 main 的发布提交合并回 develop），
  否则 develop 会永久落后 main 一个发布提交。

### 6.2 发布步骤

1. develop 上完成全部工作 + 门禁绿（smoke / render / eval / G0-G3 / HITL）。
2. develop 上 `npm run version:bump <x.y.z>`（三锚点原子同步）+ 更新 `CHANGELOG.md`，提交推送。
3. 创建 release PR（develop → main），按 PR 模板逐项勾选（含实测数字）。
4. 合并（merge commit）；`git tag vX.Y.Z && git push origin vX.Y.Z`。
5. `npm publish`；确认 `npm view dsh-kaogong version` 与 tag 一致。

### 6.3 回滚 runbook

| 场景 | 操作 |
|---|---|
| 合并后 main 功能异常 | `git revert -m 1 <merge_commit_sha>`（merge 方式）或 `git revert <squash_sha>`（squash 方式）；main 回退到 `v1.30.0`(=`256b70f`) 的 tag 仍在远端 |
| npm 已发布坏版本 | `npm dist-tag add dsh-kaogong@<上一版> latest` 指回上一稳定版；坏版本用 `npm deprecate` 标记 |
| 需要恢复 develop | develop 分支不回退（功能全部保留）；仅 main 回退 |
| 回滚后 | **必须把 main 回灌 develop**（`git merge origin/main`），避免下次 release 再次血缘断裂 |

> 回滚锚点：`v1.30.0` → `256b70f`（本地 + 远端 tag 均在）；develop 在 `origin/develop` 完整保留。

## 6.4 远程分支保护规范（2026-12-01 新增）

### 现状取证（只读 API）

```
gh api repos/xuanyuanchumo/dsh-kaogong/branches/main/protection
→ HTTP 404 "Branch not protected"
```
即 GitHub 远端 `main`（默认发布分支）**当前未受保护**——与 GitHub 页面提示 `Your main branch isn't protected` 一致。本地 `CONTRIBUTING.md:10-23` 的 gitflow 规则（禁止直推 main、PR 回 develop/release）目前**只靠钩子 + 自律**，没有远端强制层。

### 应启用的保护规则（对齐 CONTRIBUTING gitflow）

| 保护项 | 取值 | 对应本地规范 |
|---|---|---|
| `required_pull_request_reviews` | `null`（单人仓库不要求审批，实际启用值；多人协作后可改为 1） | `CONTRIBUTING.md` §三的四评审员自查靠 PR 模板与本地评审环节落实 |
| 多人协作时的 `required_approving_review_count` | `1` + `dismiss_stale_reviews:true` | 新提交后旧批准作废（防绕过评审）；单人仓库启用会死锁，暂不启用 |
| `required_status_checks.strict` | `true` | 分支须与 main 同步（防血缘漂移，§3 事故） |
| `required_status_checks.contexts` | `["verify"]` | `.github/workflows/ci.yml` 的 job `verify`（workflow 名 `CI`）；CI 内含 build/test:all/facts 门 |
| `enforce_admins` | `true` | 管理员同样受保护（防绕过） |
| `restrictions` | `null`（不限制特定人） | 保持 gitflow 灵活，靠 PR + CI 门禁 |
| `allow_force_pushes` / `allow_deletions` | `false` | `CONTRIBUTING.md:20` 禁止 force-push |

`develop` 分支建议同样启用保护（ci `verify` 必过 + 禁 force-push），但不要求 review 数（保持开发节奏）。

### 落地方式（需用户明确授权——本轮「暂时不发布」不执行）

方式一（GitHub 网页，推荐人工操作）：仓库 Settings → Branches → Add branch ruleset → 按上表填写 → 应用到 `main`（与 `develop`）。

方式二（gh CLI，agent 可在获授权后执行）：

```bash
gh api -X PUT repos/xuanyuanchumo/dsh-kaogong/branches/main/protection \
  --input - <<'JSON'
{
  "required_status_checks": { "strict": true, "contexts": ["verify"] },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
    "dismiss_stale_reviews": true
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
```

### 实际启用状态（2026-12-01 · 用户明确授权后执行）

用户于 2026-12-01 明确授权「要启用远程分支保护」（与「暂时不发布代码」是两件事）。已通过 `gh api -X PUT` 对 `main` 与 `develop` 同时启用，复核结果：

| 分支 | required_status_checks | strict | enforce_admins | required_pull_request_reviews |
|---|---|---|---|---|
| `main` | `["verify"]` | `true` | `true` | `null`（不要求审批） |
| `develop` | `["verify"]` | `true` | `true` | `null`（不要求审批） |

**为什么不要求审批**：仓库只有 1 位协作者（认证用户 `xuanyuanchumo`，`gh api .../collaborators` 返回 1 人）。若按上表「1 人审批 + enforce_admins=true」，本人 PR 永远差一票 → 合并死锁。故按用户裁决采用「CI 强门禁 + 不要求审批」：`verify` job 必过 + strict（分支须同步）+ 管理员同样受 CI 约束，仍强制走 PR 流程，但不制造单人仓库死锁。

> **纪律**：分支保护是**远程仓库治理变更**，不属于代码发布；必须用户明确授权后执行（本轮用户单独授权「要启用远程分支保护」，与「暂时不发布」并存）。

### 配套强制点（本地，已生效）

- `scripts/git-hooks/pre-push`：禁止直推 main（`CONTRIBUTING.md:106` 强制点表）。
- `scripts/git-hooks/check-backlog-entry.mjs`：待推送提交必须关联 BL 编号或更新 BACKLOG（本轮已补 `BL-UI-01/02`、`BL-PROC-12`）。
- `scripts/git-hooks/commit-msg.mjs`：Conventional Commits 格式校验。

---

## 7. 分支清理记录（2026-11-20 · cycle-43 评审后）

9 个 `feat/*` 分支经 `git merge-base --is-ancestor` 逐条验证均为 develop 祖先（ahead=0），
且内容行级核对通过——它们是**逐 cycle 的检查点分支**（非 PR 产物），已全部删除。
保留 SHA 供审计链追溯（内容均在 develop 历史中可达，删除不丢失任何提交）：

| 分支 | SHA | 说明 |
|---|---|---|
| feature/l4-autonomous-bootstrap-v1.31 | `7e518c6` | cycle-33 收口 |
| feature/kaogong-db-storage-phase01-v1.31 | `8652b19` | cycle-34 统一池阶段 1 |
| feature/pool-coverage-cycle35-v1.31 | `94ab6b0` | cycle-35 覆盖审计 |
| feature/perf-cycle36-v1.31 | `20ad842` | cycle-36 性能 |
| feature/iter-cycle37-v1.31 | `aa68659` | cycle-37 迭代 |
| feature/pool-stage2-v1.31 | `765847b` | cycle-38 阶段 2 |
| feature/e2e-theme-v1.31 | `251015f` | cycle-39 端到端+主题 |
| feature/dedupe-v1.31 | `2889ab8` | cycle-40 去重治理 |
| feature/img04-rootfix-v1.31 | `21509d5` | cycle-41 IMG-04（develop 即由此长出） |

演练/bridge 分支 `merge-drain`(`33f36b7`) / `release/v1.31`(`b63cfe3`) 已于 cycle-42 删除（内容=develop 快照，无独有提交）。
本文件同时固化「今后 release 分支承载版本 bump 时不可在 PR 合并前删除」。
