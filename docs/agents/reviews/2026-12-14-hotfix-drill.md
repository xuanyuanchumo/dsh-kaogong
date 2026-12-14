---
title: hotfix 流程演练记录（BL-PROC-09）
status: current
updated: 2026-12-14
---

# hotfix 流程桌面演练（BL-PROC-09）

> 条目原状态：`CONTRIBUTING.md` 有 hotfix 规定，但 git 历史里**零 hotfix 痕迹**——
> 规则从未被执行过，等于未经验证。无真实紧急场景时，用**桌面演练 + 可执行校验**
> 代替。本篇是演练记录与结论。

---

## 1. 演练前提与范围

| 项 | 内容 |
|---|---|
| 演练方式 | 桌面推演（dry-run），**不动 main**，只在测试分支上走形式校验 |
| 演练假设 | 已发布 `v1.40.0` 的 main 上发现一个 P0 缺陷：`/api/status` 在池未打开时抛错（假设） |
| 目标 | 验证 hotfix 双 PR 顺序、版本 bump 时机、回灌 develop 的必要性三者是否自洽 |

---

## 2. 演练发现的第一个真实缺陷（已修）

演练第一步是"读规范"。`CONTRIBUTING.md` §一 的分支表里 `hotfix/*` **重复列了两行**，
且两行内容不一致（一行带 `<ISSUE>-<slug>` 命名约定，一行不带）。

- 影响：读规范的人无法确定命名到底要不要 ISSUE 前缀；`pre-push` 钩子的分支名校验
  按带 ISSUE 的形态实现，而表格第二行暗示可以不带 → **规范与强制点不一致**。
- 已修：删除重复行（保留带命名约定那条）。
- 教训对应：㉘（陈旧文案是用户可见缺陷）——这里是"重复且矛盾文案"，比陈旧更隐蔽，
  因为它两行都"看起来像真的"。

> **演练的第一产出不是流程结论，而是规范本身的缺陷。** 这印证了"桌面演练也有价值"：
> 真正执行前先跑一遍读规范 + 走钩子，能低成本暴露规范漏洞。

---

## 3. 双 PR 顺序推演

### 3.1 规范要求

```
hotfix/<ISSUE>-<slug>  从 main 切出
   ├─ PR #A → main      （修线上）
   └─ PR #B → develop   （防下次发布回退）
```

### 3.2 顺序是否正确？——必须 main 先、develop 后

推演两种顺序的后果：

**顺序 1：先 develop 后 main（错误）**

```
T0  hotfix 分支从 main 切出（含 P0 缺陷）
T1  合并进 develop → develop 有修复，main 仍有缺陷（线上仍坏）
T2  合并进 main    → 此时 main 与 hotfix 分支内容一致，PR 可能显示"无变更"
                    或需要重新 rebase（因为 main 这期间可能有 release 提交）
```

问题：T1 到 T2 之间的窗口里，**线上仍然是坏的**。hotfix 的意义是尽快止血，
任何"先合到别处"的顺序都在延长故障时间。

**顺序 2：先 main 后 develop（正确）**

```
T0  hotfix 分支从 main 切出
T1  合并进 main + 立刻打 tag v1.40.1 + npm publish  → 线上止血
T2  合并进 develop（或 cherry-pick）                → 防回退
```

**结论：main 必须在前。** 规范里"同时 PR 回 main 与 develop"的表述**没有规定顺序**，
这是一个可改进点——已在下文 §6 补入。

### 3.3 版本 bump 时机

推演：hotfix 合入 main 时应该 bump 成什么版本？

| 候选 | 判断 | 理由 |
|---|---|---|
| `1.40.1`（patch） | ✅ 正确 | 只修缺陷、不改接口 |
| `1.41.0`（minor） | ❌ | hotfix 不引入新功能 |
| 不 bump | ❌ | tag 与 package.json 不一致（`release.yml` 的版本一致性门禁会直接失败） |

**关键发现**：本轮新增的 `.github/workflows/release.yml` 里有一条门禁
「tag 与 package.json 版本必须一致」，**它恰好让「忘记 bump 的 hotfix」在打 tag 时立刻失败**
——这条原本为常规发布写的门禁，意外成了 hotfix 流程的强制点。

这是"强制点复用"的一个好例子：一条机器校验同时约束两条流程（release / hotfix），
比给 hotfix 单独写一套校验更省维护面。

### 3.4 回灌 develop 为什么不能省

推演：如果 hotfix 只合 main 不合 develop，下次 release 会发生什么？

```
T0  main = v1.40.1（含修复）
T1  develop = v1.40.0 + 一堆新功能（**不含**该修复）
T2  release PR develop → main
    → main 的修复被 develop 的旧代码覆盖回去 → 缺陷复活
```

这正是 `BRANCHING-STRATEGY.md` §6.3 已经记录的场景（"回滚后必须把 main 回灌 develop"），
只是那条讲的是回滚，本条讲的是 hotfix——**同一条不变式**：

> 任何只在 main 上存在的修复，都会在下一次 develop→main 合并中被静默还原。

`git merge-base --is-ancestor origin/main develop` 可机器校验这一条
（已是 BL-PROC-10 的守卫）。

---

## 4. 演练流程（可复用的 checklist）

假设线上 v1.40.0 有 P0：

```bash
# ① 从 main 切 hotfix（不是 develop！）
git checkout main && git pull origin main
git checkout -b hotfix/P0-status-guard

# ② 修复 + 本地全量验证
npm run test:all          # 必须绿，hotfix 不豁免测试

# ③ 版本 bump（patch）
npm run version:bump 1.40.1
# 更新 CHANGELOG（release.yml 会校验该段落存在）

# ④ 提交 + 推送
git commit -m "fix(status): 池未打开时 /api/status 不再抛错 (BL-API-08)"
git push origin HEAD

# ⑤ PR #A → main（gh CLI，走保护规则）
gh pr create --base main --title "fix(status): ..." --body "..."

# ⑥ 合并后立刻：打 tag → release.yml 自动创建 GitHub Release
git checkout main && git pull
git tag v1.40.1 && git push origin v1.40.1

# ⑦ npm 发布（手动，凭证走 vault_run，不进 CI）
#    npm publish 在发布仓执行

# ⑧ 回灌 develop（否则下次 release 缺陷复活）
git checkout develop && git pull
git merge origin/main --no-edit
git push origin develop

# ⑨ 机器校验回灌成功
git merge-base --is-ancestor origin/main develop && echo "回灌 OK"
```

### 4.1 关键时序（记忆口诀）

> **切 main → 修 → 验 → bump → PR main → tag → 发 → 灌 develop → 验血缘**

三个"不可交换"：
1. **切出源必须是 main**（从 develop 切会带入未发布功能，hotfix 变成夹带）；
2. **main 合并必须早于 develop**（否则延长线上故障窗口）；
3. **回灌必须在 tag 之后**（tag 前回灌会把 develop 的未发布内容混进 main 的风险面）。

---

## 5. 本次演练没有验证到的部分（诚实边界）

| 项 | 为什么没验证 | 如何补齐 |
|---|---|---|
| 真实 PR → 受保护 main 的合并行为 | 桌面演练不动 main；合并会真的改发布线 | 等真实 P0 时走一次 |
| `release.yml` 在真实 tag push 下的执行 | 需要真实推 tag 才会触发 | 下次正式发布时观察（本轮 1.40.0 发布即可验证） |
| npm publish 后的 dist-tag 回滚 | 无坏版本可回滚 | 待真实场景 |
| 双 PR 冲突处理（main 与 develop 都改了同文件） | 无真实冲突 | 待真实场景；预案见 §3.4 的 `merge --no-edit` + 手工解冲突 |

**不把"桌面演练通过"当成"hotfix 流程已验证"**——这是本条的诚实结论。
演练的价值在于：① 暴露了规范缺陷（重复行）；② 明确了顺序不变式；
③ 发现 release.yml 门禁可复用。**真实流程仍待首次实战验证。**

---

## 6. 顺带补入的规范改进

基于 §3.2 的推演，建议（本轮已落地第 1 条）：

1. `CONTRIBUTING.md` §一：删除重复的 `hotfix/*` 行（已修）。
2. 建议后续在 §一 补一句顺序约束：「hotfix 必须先合 main 止血，再回灌 develop」——
   当前表格只说"同时 PR 回两处"，未规定顺序，容易被理解成可并行。
