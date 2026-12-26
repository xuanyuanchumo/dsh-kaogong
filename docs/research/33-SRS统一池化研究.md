---
title: 33 · SRS 五箱间隔模型是否应完全迁移到 `.kaogong.db` 统一池
status: current
updated: 2026-12-19
---
# 33 · SRS 五箱间隔模型是否应完全迁移到 `.kaogong.db` 统一池

> dsh-kaogong 研究文档 · BL-API-10 深度研究（AUDIT-01 P0-2）
> 关联：[03-五箱SRS与遗忘曲线.md](03-五箱SRS与遗忘曲线.md) · [13-kaogong-db统一知识库.md](13-kaogong-db统一知识库.md) · [27-数据层库表设计v9.md](27-数据层库表设计v9.md)
> 纪律：五段式（数学定义 → 代码落地文件:行号 → 中文场景启发 → 工程价值 → 可运行验证）；**只写有落地的**，未落地项显式标注 `[未落地]`。
> **状态更新（2026-12-19 · cycle-72）**：§4.1 **P1 已落地**（`kgSrsDueAt` 单一事实源 + 三写口同源 + 到期优先回炉 + UI 间隔可见化），
> 守卫 `tests/unit/srs-due.test.mjs`（10 条）+ `tests/smoke/srs.test.mjs` §11b（运行时段），负向验证已实证。
> **状态订正（2026-12-25 · MA-14）**：原文此处写「P2/P3（回炉读库优先 / 删 JSON）仍未落地」——**已过期**。
> 代码事实（`src/server/srs.ts:302`）：回炉 `sort=srs` 现已走 `readWrongBook(wsKeyOf(wsRaw), p.wrongBook)`
> （**库优先 + JSON 降级**，`tier` 可观测），并经 `kgSrsDueAtOf` 做读侧到期归一（L1 到期优先 / L2 FIFO 降级）。
> 即「回炉读库优先」**已落地**（BL-API-19 ✅）；仅「删 JSON」按本文结论**有意不做**（JSON 作兼容镜像/降级安全网）。
> 下方 §0–§4 保留 2026-12-15 取证原文作为**决策轨迹**（当时确为「回炉读 JSON」），不代表当前状态。

**一句话结论（先给）**：应当**分阶段完全池化回炉读路径**，但**不建议激进删除 JSON `wrongBook`**——库侧 schema 与索引早已就绪（`srs_due_at` / `ix_wb_srs`），缺的是「单一 `dueAt` 函数 + 写库时算准偏移 + 回炉读库优先」三件事；JSON 因统计口径、进度重置、降级安全网仍需保留为兼容镜像。

---

## 0. 现状数据流精确梳理（改之前必须先看清）

### 0.1 三条读路径、三个真相源（当前真实状态）

| 消费方 | 端点 | 读源 | 关键代码 |
|---|---|---|---|
| 错题本工作台 | `/api/wrong` | **库优先**（`readWrongBook`，JSON 降级，`tier` 可观测） | `src/server/srs.ts:211-230`，`src/server/reviewStore.ts:67-88` |
| **SRS 回炉抽题** | `/api/questions?sort=srs` | **仍是 JSON**（`loadProgress(wsRaw).wrongBook`） | `src/server/srs.ts:111-114` |
| 统计/打卡 | `/api/stats` | **仍是 JSON**（`p.history`/`p.byModule`/`p.wrongBook`），排除 `source==='import'` | `src/server/srs.ts:170-199` |

**这就是双源分裂的精确形态**：同一个错题集合，工作台看库、回炉看 JSON、统计看 JSON。库与 JSON 若不同步，用户会看到「工作台有这道题，点回炉却抽不到」（或反向）。注：`/api/questions?sort=srs` 由 `API_DOMAINS` 中的 srs 域先命中（`src/server/http.ts:494,523-528`），不会落到 `coreApi` 的通用抽题（`:573-579`），故两个抽题路径语义完全独立。

### 0.2 写入链路（`答错入本 / 答对升箱`）

`/api/check`（`src/server/http.ts:613-677`）一次判分触发四次写，**全部经 `enqueueUserWrite` 单飞 FIFO 队列**（`src/adapters/poolDb.ts:659-687`）：

1. `srsHooks.upsertWrong(progress, q)`（`src/server/srs.ts:23-57`）：改 JSON `wrongBook`——`box=max(1,box-1)`、`consecutive=0`、`mastered=false`、`lastAt=Date.now()`。
2. `srsHooks.resolveRetry(progress, q)`（`src/server/srs.ts:58-67`）：回炉答对——`box=min(5,box+1)`、`consecutive++`、`box≥3∧consecutive≥2 ⇒ mastered`、`lastAt=Date.now()`。
3. `saveProgress`（`src/server/ws.ts:61-79`）→ 入队 `mirrorProgressToDb`（`src/adapters/poolDb.ts:1000-1069`）：**整本替换**（`DELETE ws` + 全量 `INSERT`），JSON 条目无 `srsDueAt` 字段 → 写库时 `srs_due_at=NULL`。
4. 单条 `upsertWrongEntry`（`src/server/http.ts:641-654` → `src/server/reviewStore.ts:144-186`）：带 `srsDueAt: Number(entry.lastAt || Date.now())`（**`http.ts:649`，无间隔偏移，即缺陷本体**）、`firstAt`、`lapses`、`lastResult`。

**顺序保证与脆弱点**：四步同队列 FIFO，当前恰好「整本替换先写 NULL → 单条 upsert 后写 lastAt」收口为 `srs_due_at=lastAt`。但整本替换与单条 upsert 两种语义混用，一旦顺序颠倒或某步失败，字段互相覆盖（这正是 `reviewStore.ts:140-142` 注释所警惕的「后写者覆盖先写者」）。

### 0.3 库表早已就绪，索引在空转

`wrong_book`（`src/adapters/poolDb.ts:244-266`）主键 `(ws,sig)`，SRS 相关列齐全：`box/consecutive/mastered/last_at/srs_due_at/first_at/lapses/last_result/historical/origin_batch/canonical_id/kadian/dims`。索引 `ix_wb_srs(ws,mastered,srs_due_at)` 已在迁移函数建成（`:446`），**但当前没有任何查询用它，且 `srs_due_at` 恒为 `lastAt` 或 NULL**——这是与 BL-API-11「能力建成无消费方」同族的**索引空转**。`wrong_book` 属 `USER_TABLES`（`src/shared/storage.ts:42-43`），rebuild 永不清理（数据安全纪律）。

### 0.4 补录（纸质历史）写入

`src/server/historyApi.ts:137-222`：补录错题写 JSON（`box=1`、`historical=true`、`fromImport=batchId`、`lastAt=Date.now()`，**无 srsDueAt**），再 `putImportBatch`（事务 `import_batch`/`import_item`，`poolDb.ts:1269-1315`）+ `upsertWrongEntry({...w, fromImport, historical:true})`（`historyApi.ts:216`）→ 库侧 `srs_due_at=NULL`。撤销（`:226-251`）JSON 过滤 + `removeWrongEntry` + `undoSImportBatch`（软删）。幂等台账库优先 `importedSigs()`（`poolDb.ts:1347-1356`）+ JSON 降级。统计隔离：`source==='import'` 不进今日新刷，`importedTotal` 可观测（`srs.ts:174-198`）。

---

## 1. 数学定义

### 1.1 间隔函数（单一事实源，已落地 — `src/shared/kernel.ts`；原文 `[未落地]` 为写作时点标注，2026-12-25 MA-14 订正）

```
DAY_MS     = 86_400_000                       // 固定 24h，非「本地日历天」
INTERVALS  = [1, 2, 3, 7, 15]                  // 天，box 1..5（研究03:17）
dueAt(lastAt, box) = lastAt + INTERVALS[clamp(box,1,5) - 1] × DAY_MS

clamp(x,1,5) = min(5, max(1, x))              // 旧数据 box=0/异常值不越界
```

**性质**：① 单调——`box↑ ⇒ 间隔↑`（1/2/3/7/15 几何级数近似）；② 全函数——任意 `lastAt`（有限整数）与 `box`（含越界）均有定义；③ 确定性——无 `Math.random`/`Date.now`（同输入深相等）；④ 与 `lastAt` 同单位（ms epoch，UTC 无关）。

### 1.2 遗忘曲线与复习收益的合理性

Ebbinghaus `R(t)=e^{-t/S}`：记忆强度 `S` 随成功回忆增长，最佳复习时机是 `R` 将跌破阈值时。五箱间隔 `1→2→3→7→15` 是 `S` 增长的**离散阶梯近似**：答错降箱 = `S` 缩水、缩短间隔重新巩固；答对升箱 = `S` 增大、拉长间隔。必然性论证：所有未掌握错题**最终都要复习**，故「到期即复习」在边际收益上占优；间隔拉长使单位时间的复习次数随熟练度递减，符合「复习收益递减」。

`mastered ⇔ box≥3 ∧ consecutive≥2`（研究03:20，`srs.ts:64`）是毕业条件，掌握后退出调度队列，避免对已会题的无效投入。

### 1.3 到期队列的选择语义

```
DUE(ws, now) = { w ∈ wrong_book | ws=w.ws ∧ w.mastered=0 ∧ w.srs_due_at ≤ now }
```

**到期优先**：`DUE` 非空时按 `srs_due_at` 升序（overdue 最久者先），用 `ix_wb_srs(ws,mastered,srs_due_at)` 精确命中（`WHERE ws=? AND mastered=0 AND srs_due_at<=? ORDER BY srs_due_at`）。
**降级 FIFO**：`DUE` 为空时按 `last_at` 升序取最久未复习者——**语义上这是「宁可提前复习也不让用户无题可刷」的空窗兜底**，容忍轻微过度复习（`R` 尚高时复习收益低但不为负）。降级分支必须保留 `!mastered` 过滤，防止已掌握题回潮。
**与 `lastAt` FIFO 的关系**：现行 `srs.ts:113-114` 只有降级 FIFO 的排序动作，但**缺少到期优先这一主分支**——迁移的核心是补上主分支，而非替换排序。

### 1.4 与弱点加权抽题的边界

优先级链：**到期回炉 > 降级 FIFO 回炉 > 弱点加权抽新题**。
- 回炉队列（到期∪降级）非空 ⇒ 只回炉，不掺新题（保证错题优先，`srs.ts:115-149` 已有形态）。
- 回炉为空 ⇒ `moduleWeakness(mods, byModule, 0.5)` + `weightedPickIndex`（`srs.ts:160-162`），权重 `1/(rate+0.15)` 走 `src/shared/kernel.ts:98-111` **单一事实源**（C30b 纪律）。
- 边界不变量：① 回炉与弱点加权**不得同时出题**（否则「错题优先」被稀释）；② 权重公式全仓仅 kernel 一处；③ 回炉选出题的出站形状走 `pool.detailBatch` 回池补全（`srs.ts:124-147`），与抽题同形——选哪些题是回炉特有，题目长什么样必须同源。

---

## 2. 代码落地（文件:行号 · 标注落地状态）

| 事项 | 落点 | 状态 |
|---|---|---|
| 五箱/掌握判定/容量环形 | `src/server/srs.ts:20-67`（`upsertWrong`/`resolveRetry`/`questionSig`） | ✅ 已落地 |
| 回炉队列到期优先 | `src/server/srs.ts` `srsQuestions`（L1 `dueList` 按 `srsDueAt` 升序 → L2 `fallback` lastAt 降级） | ✅ **cycle-72 已落地** |
| `dueAt` 单一函数 | `src/shared/kernel.ts`（`KG_SRS_INTERVALS` / `kgSrsDueAt` / `kgSrsIsDue` / `kgSrsIntervalDays`） | ✅ **cycle-72 已落地** |
| `srs_due_at` 写准偏移 | `src/server/http.ts`（判分单条 upsert）、`src/server/srs.ts`（降/升箱）、`src/adapters/poolDb.ts`（整本镜像）、`src/server/historyApi.ts`（补录）——四处全部调 `kgSrsDueAt` | ✅ **cycle-72 已落地** |
| 回炉读库优先 | `src/server/srs.ts` `readWrongBook(wsKey, p.wrongBook)` —— 库优先 + JSON 降级（BL-API-19 ✅） | ✅ **已落地**（2026-12-25 MA-14 订正：原文标 ❌ 为 2026-12-15 写作时点状态） |
| 库 schema + `srs_due_at` | `src/adapters/poolDb.ts:244-266` | ✅ 已落地 |
| `ix_wb_srs` 索引 | `src/adapters/poolDb.ts:446`（`applyPoolMigrations`） | ✅ 已落地（**cycle-72 起回炉数组已按 srsDueAt 排序；库侧查询仍待 P3 接线**） |
| 新列迁移纪律 M1/M3 | `src/adapters/poolDb.ts:411-453`（PRAGMA 探测 + ADD COLUMN + 台账） | ✅ 已落地 |
| 单条 upsert 幂等/字段保留 | `src/server/reviewStore.ts:144-186`（`ON CONFLICT(ws,sig)`，`COALESCE` 保 `origin_batch`/`first_at`） | ✅ 已落地 |
| 写队列单飞 FIFO | `src/adapters/poolDb.ts:659-687`（`enqueueUserWrite`，上限 500） | ✅ 已落地 |
| 整本镜像 | `src/adapters/poolDb.ts:1000-1069`（`mirrorProgressToDb`，`DELETE`+`INSERT`） | ✅ 已落地（与单条 upsert 双写） |
| 补录台账幂等 | `src/adapters/poolDb.ts:1269-1356` + `src/server/historyApi.ts:137-251` | ✅ 已落地 |
| 统计隔离 | `src/server/srs.ts:170-199`（`source!=='import'`，`importedTotal`） | ✅ 已落地 |
| UI 箱位徽章 | `src/client/views/study-view.tsx:418,728`（「错题回炉·箱N」/五点箱位） | ✅ 已落地（未显示 due 日期） |
| SRS 闭环断言 | `tests/smoke/srs.test.mjs:38-70` | ✅ 已落地（仅断言 FIFO 回炉，无到期断言） |

**字段够用性判定**：库表字段**完全够用**，无需新增列——`srs_due_at` 已物化、`ix_wb_srs` 已建、`lapses/first_at/last_result` 支撑遗忘曲线诊断。缺的是计算与消费，不是存储。

---

## 3. 中文场景启发

- **「温故知新，贵在其时」**：孔子讲「学而时习之」，精髓在「时」——不是天天重复，是快忘时再见面。五箱就是把这个「时」写成 1/2/3/7/15 天；过去只按「谁最久没见」排队（FIFO），等于「谁最旧就先翻谁」，并不真正知道「谁该今天复习」。`srs_due_at` 就是给每道错题发的「下次见面请帖」。
- **「请帖到期才算数」**：到期优先就像预约——没到日子不该被叫号；但用户今天想刷题却一张请帖都没到期时，与其让他空手而归，不如请最久没露面的那道先来（降级 FIFO）。这是「守时」与「不让用户扑空」的折中，不是纯粹的贪心最优。
- **「一本账，不能两处记」**：工作台看库、回炉看 JSON，像两个人各记一本账——账面不一致时谁都说不清。完全池化就是「一本账」：回炉也看那本库账，JSON 只留作旧账备查（迁移期/降级安全网）。
- **「毕业了就别再点名」**：`mastered` 是毕业典礼，毕业的题不再进回炉队列——把注意力留给还没掌握的，这是「好钢用在刀刃上」。
- **「补录是转校生，不算今早新生」**：纸质补录的错题是历史，进错题本回炉没问题，但不能算作「今天新刷了 N 题」（那是打卡造假）。库侧 `origin_batch`/`historical` 就是转校生档案，统计口径必须认它。

---

## 4. 工程实践价值 · 迁移方案 · 风险与结论

### 4.1 分期迁移（先读后写 → 双写校验 → 切读 → 兼容退化）

- **P1 先读后写**：落 `dueAt` 纯函数（kernel）；`http.ts:649` 改为 `dueAt(entry.lastAt, entry.box)`；`mirrorProgressToDb` 整本替换也按同一函数算 `srs_due_at`（消除两写口分歧）。回炉仍读 JSON，但库侧数据已准。风险最低，可独立验证。
- **P2 双写校验**：回炉改读 `readWrongBook`（库优先 + JSON 降级，`tier` 可观测）；加 round-trip 等价断言（库行 ↔ JSON 行的 `srs_due_at`/`box`/`mastered` 一致），沿用 `readProgressFromDb`（`poolDb.ts:1082-1114`）的 MGMT-05 思路。
- **P3 切读**：回炉完全用 `DUE(ws,now)` 到期优先 + 降级 FIFO，走 `ix_wb_srs`；JSON 降级保留为兜底。
- **P4 兼容退化（可选、谨慎）**：仅在统计/进度重置/撤销等所有 JSON 读点迁移并验证后，才考虑把 `wrongBook` 降为纯镜像。**本文不建议在本轮删除 JSON**（理由见 4.4）。

### 4.2 写入一致性（enqueueUserWrite）

- 同一队列 FIFO 保证「整本替换」与「单条 upsert」不真并发，但两种语义混用是**顺序依赖**隐患。根治：让 `srs_due_at` 只有一个计算入口（`dueAt`），两个写口都调它 → 顺序无关（幂等收敛）。
- 更优：逐步让 `upsertWrongEntry`（单条）成为 `srs_due_at` 的唯一权威写者；`mirrorProgressToDb` 对该列改为「仅在 NULL 时回填」，避免整本替换覆盖单条结果。
- `enqueueUserWrite` 失败静默（`poolDb.ts:657,686`）——完全池化前必须补可观测（队列深度 `writeQueueDepth()` 已有，`:663`；建议加失败计数），否则「库写失败而用户无感」= 错题丢失。

### 4.3 索引利用

`ix_wb_srs(ws,mastered,srs_due_at)` 覆盖 `DUE` 查询的前缀等值 + 范围 + 排序。验收时用 `EXPLAIN QUERY PLAN` 断言走该索引（而非全表扫），防止索引继续空转。注意 `mastered=0` 必须写成字面量比较（与索引列顺序一致），不要包函数。

### 4.4 风险清单

| 风险 | 表现 | 缓解 |
|---|---|---|
| 双源分裂 | 工作台库/回炉 JSON 不一致 | P2 统一 `readWrongBook`；`tier` 可观测 |
| 并发/顺序写 | 整本替换洗掉单条 upsert 的 `srs_due_at` | 单一 `dueAt` 入口 + 单条权威写者 |
| 写失败静默 | 入队失败无感 → 错题丢失 | 先补失败计数可观测，再谈完全池化 |
| 时区/时间戳 | 把「本地日历天」混入 `due_at` 致跨时区漂移 | `DAY_MS=86400000` 固定 24h，与 `stats` 的 `localDay`（`srs.ts:184`）分桶语义严格隔离 |
| mastered 判定 | 毕业题回潮 / 再答错未退出 mastered | `DUE` 强制 `mastered=0`；答错走 `upsertWrong` 复位 `mastered=false` |
| 补录隔离 | 补录错题无 `srsDueAt` 永不到期 / 污染今日打卡 | 补录也按 `dueAt` 写；`historical/origin_batch` 保留；`importedTotal` 口径不变 |
| 面试间隔语义 | 过早/过晚复习收益低 | 到期优先为主、FIFO 降级为辅，二者皆 `!mastered` |

### 4.5 明确结论

**应该池化，但只池化「回炉读路径 + `srs_due_at` 计算」，分阶段推进并保留 JSON 降级；不建议本轮彻底删除 JSON。**

- **推荐**：① kernel 落 `dueAt`/`INTERVALS` 单一事实源；② 两个写口都按间隔函数算 `srs_due_at`；③ 回炉改库优先（`readWrongBook`）+ `due≤now` 到期优先 + 降级 FIFO；④ 三分期 + round-trip 校验 + 索引 EXPLAIN 断言；⑤ 补写失败计数可观测。理由：库 schema/索引已就绪、写队列已单飞、库优先读已有先例（`readWrongBook`）——改造面集中在 srs.ts + http.ts 两处，风险可控，且「到期复习」是用户可感知的正确性提升（现在完全没用到间隔）。
- **「不建议完全池化（删 JSON）」的条件（任一成立即暂缓）**：① `/api/stats`、`/api/progress` 的 `reset`（`http.ts:688` 清 `wrongBook`）、补录撤销等 JSON 读点未全部迁移验证；② 库写入失败率不可观测（静默失败会让错题凭空消失）；③ 补录幂等仍依赖 JSON `importedSigs` 降级（库 `import_item` 未覆盖全量历史）；④ 时区语义未统一（避免把 `localDay` 的「本地天」混进 `due_at`）。四条都满足后，才进入 P4 兼容退化。

---

## 5. 可运行验证（断言清单 · `[未落地]` 待实施）

> 本轮只做研究，**未运行 build/test**。下列断言是迁移实施时应落地的可执行清单；基线由现有 `tests/smoke/srs.test.mjs:38-70`（SRS 闭环）与 `tests/unit/review-store.test.mjs:34-74`（库优先/降级/幂等）固化。

**纯函数层（`tests/unit/`，建议新增 `tests/unit/srs-due.test.mjs`）**
1. `dueAt(t,1)===t+1*DAY`、`dueAt(t,5)===t+15*DAY`；`box=0→clamp 为 1`、`box=9→5`（越界不抛错）。
2. 确定性：同 `(lastAt,box)` 连调两次深相等；无 `Math.random`/`Date.now` 依赖（静态守卫）。

**HTTP 层（`tests/smoke/srs.test.mjs` 扩展）**

3. 答错入本：`/api/check` 后库行 `srs_due_at - last_at ∈ [DAY-1000, DAY+1000]`（容差 1s，ms epoch）。
4. 升箱递增：box 1→2→3 时 `srs_due_at-last_at` 依次落在 `[1,2,3]×DAY` 容差内。
5. 到期优先：构造 A(`due=now-1d`)、B(`due=now+1d`) 两未掌握题，`/api/questions?sort=srs` 只返回 A。
6. 降级 FIFO：全部 `due>now` 时返回 `last_at` 最小者；且 `mastered=1` 行绝不出现。
7. 库优先：库有 X、JSON 有 Y，`/api/wrong` 与回炉均返回 X（`tier='db'`）。
8. JSON 降级：库空、JSON 有 Y，回炉仍可抽到 Y（老用户不丢数据）。
9. 索引命中：`EXPLAIN QUERY PLAN SELECT ... WHERE ws=? AND mastered=0 AND srs_due_at<=? ORDER BY srs_due_at` 含 `USING INDEX ix_wb_srs`（防空转）。

**一致性/隔离层（`tests/unit/review-store.test.mjs` 扩展）**

10. 双写口同源：`mirrorProgressToDb` 与 `upsertWrongEntry` 写同一 `sig`，`srs_due_at` 相等（顺序无关幂等）。
11. 并发：交错 upsert 两个 `sig`，各留一行，字段互不覆盖。
12. 补录：`result='wrong'` 补录题库行 `srs_due_at` 非空 ∧ `historical=1` ∧ `origin_batch` 非空；`/api/stats.importedTotal` 不被改动；今日新刷不计该条。
13. 撤销：undo 后库错题消失（`removeWrongEntry`）+ 批次 `status='undone'`；统计不凭空减少。
14. 负向验证：临时把 `http.ts:649` 的 `dueAt(...)` 改回 `lastAt`，断言 3/4 变红；恢复后全绿（防「断言锚定旧形态」假绿，㊲/㊷ 教训）。

**沙箱/真机（`dsh-dev-sandbox` profile）**

15. 热重载后真实 `/api/check` → `/api/questions?sort=srs` 旅程验证间隔生效，UI 箱位徽章（`study-view.tsx:728`）与新增「下次复习日期」提示口径一致。
16. 全量门禁 `npm run build && npm run test:all` 全绿 + 能力对账零漂移（若新增端点需同步 `CAPABILITIES`，本文方案不新增端点）。

---

*本文所有代码引用均已逐行核对（2026-12-15）：`srs.ts` / `reviewStore.ts` / `http.ts:641-660` / `poolDb.ts` schema+迁移+写队列 / `historyApi.ts` 幂等台账 / `kernel.ts` 权重单一事实源 / `storage.ts` 表分组 / 现有 SRS 与 review-store 测试。“未落地”项均为建议方案，不代表当前代码行为。*
