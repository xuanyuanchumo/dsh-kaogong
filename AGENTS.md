# dsh-kaogong — 工程事实基线

> 面向在本仓工作的 AI agent 与人类贡献者。**只写「当前生效的事实」**：
> 命令怎么跑、契约是什么、改哪里会坏。历史事故与教训在
> [docs/agents/INCIDENTS.md](docs/agents/INCIDENTS.md)（按需查阅，不占常驻上下文）。
>
> 本文件取代原 `CLAUDE.md`。改名理由：DSH 与多数 agent 工具链默认读取 `AGENTS.md`，
> 原先的名字让规则只有在特定工具下才被加载；同时原文件 101KB（269 行里塞了 42 个
> `## cycle-NN` 章节）已超出常驻上下文预算，被系统截断 —— 截断意味着**后面的规则静默失效**。
> 清洗原则：常驻的只留事实，历史留在 INCIDENTS 里按需查。

考公备考整合插件：16 个开源题库 → 离线可视化学习平台。DSH Web GUI **双入口**：
左栏「考公学习」全屏沉浸面板 + 右侧 Sidebar 并排标签（引导页亦有入口）。

---

## 1. 命令

| 目的 | 命令 | 说明 |
|---|---|---|
| 构建 / 类型门 | `npm run build` | `tsc && bundle-client && assert-combo`。**改完任何 `src/**` 必须 build** |
| 全量测试 | `npm run test:all` | build → Loader e2e → `vitest run` |
| 单文件测试 | `npx vitest run tests/<path>` | 迭代时用这个，别每次都跑全量 |
| 沙箱启动 | `node ../_dshcli/node_modules/@deepseek-ai/dsh/lib/bin.js --profile sb-kaogong --port 3181 --no-open` | token 行在 URL 里；插件崩只崩沙箱 |
| 热重载 | `plugin_manager set_plugin include:kaogong enabled=false → true` | fiber 重挂载，不重启宿主 |
| 重装 | `plugin_manager remove_bundle dsh-kaogong → install_bundle <绝对路径>` | |
| 文档门 | `npm run docs:check` / `facts:check` / `facts:sync:check` / `docs:api:check` | pre-commit 自动跑前三道 |
| 重生成事实 | `npm run facts:gen` | manifest 或 version 变更后必须跑 |

**为什么改完 `.ts` 必须 build**：宿主编织的是 `dist/`。`bundle-client.mjs` 把多文件 client
合并回宿主 Web 组合加载器要求的**单文件 combo factory**；裸 `tsc` 会把
`dist/client/client.js` 重写回裸 ESM → 宿主 `SyntaxError: Unexpected token 'export'` → 插件不加载。
**任何产出 dist 的 npm script 都必须接 bundler + assert-combo**，包括外部工具
（门禁/CI/Makefile）——它们不得复制裸 `npx tsc`。

---

## 2. 架构契约（改动前必读）

### 2.1 分层与模块边界

```
src/
  shared/        跨端共享：manifest（能力事实源）/ kernel / types / storage / modules
  adapters/      数据接入：pool*（统一库）/ naoku / paperData / paperParse / huasheng13*
  server/        HTTP 域：http（装配）/ poolApi / paperApi / methodologyApi / srs / repoManager
  client/        Web 半：client.tsx（入口）+ views/*（16 视图）+ components/ + hooks/ + graph/
  host/          Host 半：index.ts（工具注册、生命周期）
```

**单文件体量上限（`tests/smoke/file-size.test.mjs` 守卫）**

| 有效行 | 判定 | 要求 |
|---|---|---|
| ≤ 400 | 正常 | — |
| 401–600 | 可接受 | 须有明确单一职责，且已无低风险拆分点 |
| > 600 | 超限 | **必须按领域/职责边界拆分** |
| 接近 550 | 预警 | 下次改动前先拆 |

口径是**有效行**（剔空行与纯注释行）：本仓注释密度高，用原始行数会把「注释写得好」
惩罚成「文件过长」，反向激励删注释。原始行数在守卫输出里同时给出。

**拆分纪律**（v1.53.0 实战总结，详见 INCIDENTS）：

- 切点用**顶层声明行号**（列 0 的 `function`/`const`/`interface`），禁括号/引号平衡推断
  （正则字面量里的 `{}` 会骗过计数器）。
- 拆分是**内部结构治理，不改对外 API**：原文件保留 `export { ... } from './新模块.js'`
  再导出。消费方（40+ 处）不用跟着改路径。
- **导出面必须机器对账**：拆完用脚本比对 git HEAD 与原文件的导出全集，差一个都不行。
- 拆完必须核对**每一条被移动函数的调用点**——函数契约变了（如新增必需参数）而调用点没改，
  是拆分最常见的静默缺陷。

### 2.2 能力声明的单一事实源

`src/shared/manifest.ts` 的 `CAPABILITIES` 是端点/工具/视图/lifecycle 的**唯一声明处**。
四步纪律：**manifest 声明 → server 实现 → UI 消费 → smoke 固化**。
「能跑通」不等于「已声明」——`/api/capabilities` 对账面板只认声明。

新增/改动端点必须同步：
- `CAPABILITIES.endpoints[]`（path / method / desc / consumers）
- `consumers` 用词表（`ui:` / `media:` / `tool:` / `server:` / `client:`），见 `consumer-vocab.ts`
- `docs/agents/API-REFERENCE.md`（`npm run docs:api` 自动重生成）

**图语义**在 `src/shared/graph-manifest.ts`（构建/指标）与 `graph-algorithms.ts`（算法族）：
`NODE_META`/`EDGE_META` 是节点/边视觉语义单一事实源，未登记的类型在 UI 落灰色 fallback。
九个算法全部**确定性**（id 散列初始化、遍历顺序固定），同输入两次输出必须深相等。

> `buildGraph({ capabilities })` 的 `capabilities` **必须显式传入**——缺失即抛错。
> 它不 import manifest 是为了避免 `manifest ↔ graph-manifest` 环；静默降级会让
> 「忘了传参」表现为「图是空的」，与「没有数据」无法区分。

### 2.3 统一题库存储层（`src/adapters/pool*`）

存储层已按职责拆为 8 个模块。改动前先定位**改的是哪一类**：

| 模块 | 职责 | 变化原因 |
|---|---|---|
| `poolSchema.ts` | DDL + 迁移表（纯声明式 SQL） | 表结构变更 |
| `poolConnection.ts` | 连接生命周期（惰性/只读降级/句柄释放） | 打开策略、卸载清理 |
| `poolWriteQueue.ts` | 写队列 + 嵌套事务（零依赖） | 并发/事务语义 |
| `poolDb.ts` | 派生库写入 + 统计 | 题库聚合写入 |
| `poolUserWrites.ts` | **用户态**写入（练习/导入/流水/设置） | 用户行为 |
| `poolProgressMirror.ts` | JSON ↔ 库 进度镜像 | 进度同步 |
| `poolMaintenance.ts` | 清表/存量回填/FTS 重建 | 数据修复 |
| `poolStatsCache.ts` | 统计缓存与失效图 | 缓存策略 |

**关键语义区分：派生库 vs 用户态。**
派生库（question/relation/…）自动重建，丢了可重灌；用户态（练习会话/导入批次/设置/属性）
由用户行为产生，**丢了不可恢复**。`poolUserWrites.ts` 里的表删了就真没了。

**`progress.json` 是权威，库内表是镜像**。写失败不阻断用户操作，但必须计数可查。

**v10 个人人工答案裁决是库内用户态（AUDIT-04）**：`question_review` 在 `USER_TABLES`，按 `canonical_id` 在同一数据根跨重建保留；`review` 仍是上游派生参考。读取统一走 `adapters/questionReview.ts` 投影，不手写第二套答案优先级或富选项归一。详情/服务端投影约定见研究 63、STORAGE-LAYER §3.3。

**AUDIT-05 一致性边界**：判分、主动入错题、后台错题入队、进度镜像与错题/进度回读按本机有效答案投影；旧 JSON 可保留历史值但不是更高权威。富选项只走 `kgNormalizeOptions`（普通 UI 畸形输入回 `{}`），`poolOptionsOf` 必须保留显式本地函数以便 combo 合入。客户端单题按题键隔离、校验成功先同步显示后重取；分层抽题新 `qs` 引用清题号/统计与旧判分代次。详见研究 64。

其他硬约束：
- 迁移**只追加不修改**（已发布版本的列变更记录是历史事实）。
- 迁移必须幂等（`IF NOT EXISTS` + 逐列探测后 `ALTER`）。
- 嵌套事务按连接记 depth，只有 depth 0 才真正 BEGIN/COMMIT（否则内层 COMMIT 提前提交外层）。
- SQL 空串判定用 `LENGTH(x) > 0`，**不可用双引号空串**（SQLite 视为标识符 → 查询报错 → 恒为 0）。

### 2.4 Client 半（`src/client/**`）

- **单文件 combo**：`bundle-client.mjs` 递归扫 `dist/client/**` 按 DFS 拓扑序合并，
  所有模块共享**单一作用域** → 顶层名必须全局唯一（重名 = 重复声明 SyntaxError）。
  命名用模块前缀（`graph*`/`KG_*`、`kg*`/`Kg*`、`Obs*`/`sup*`），禁裸词。
- **TSX 配置**：`jsx:"react"`（classic → `React.createElement`）。**禁 `jsx:"react-jsx"`**
  （会产出行首 `import { jsx } from 'react/jsx-runtime'` → 宿主拒绝加载）。
  全 bundle 唯一一份 `require('react')` 在 `ui-kit.tsx`；其他 `.tsx` **禁** `import React from 'react'`。
- **视图分发**：`client.tsx` 的 `VIEW_ROUTES` 是唯一事实源，每视图一行 `{ comp, key, props }`，
  分发点只有 `routeEl` 一处。新增视图 = 加一行登记。
- **取数下沉**：视图自治 fetch，父层不下发 data。props 口径 `{ api, wsKey?, onGo?, initial*? }`。
  组件内：取数 `useEffect` 顶部声明；**早退 return 必须在全部 hooks 之后**（hook 数跨渲染恒定，否则
  切换视图时 React 抛 `Rendered more hooks`）；派生计算对 null 态防御读取。
- **事件名**：React 用驼峰 `onClick`。小写 `onclick` 被静默吞掉（不报错、不生效）。
- **界面文本禁 emoji/符号字形**（`client-arch.test.mjs` ICON-08 守卫）；注释里的允许。

### 2.5 Host 半与生命周期

- 工具必须声明 `output:{schema, render}`（宿主强制）。展示函数是**纯投影**：
  绝不抛错、只依赖入参，异常收敛 `undefined` 保留宿主兜底渲染。
- 服务启动**只能** `async startServer` + `.catch`。`server.listen()` 的 `EADDRINUSE`
  是异步 `'error'` 事件，`try/catch` 捕不到 → 未捕获异常会击杀宿主进程。
- 同源路由用 **`ctx.inject(['webServer'], cb)`**（服务就绪后运行），不是 `ctx.get` + `ctx.on`。
- 本代资源（unmount/server/adopted）一律**闭包局部变量**，cleanup 只清自己那代——
  模块级可变状态 + effect cleanup 是热重载竞态源。
- 热重载重复注册会抛错 → 600ms 重试一次（等旧 cleanup 落地）。
- 子进程 spawn 必须 `windowsHide: true`（否则 Windows 每次 clone 闪黑窗）。
- **收尾不是同步 `close()`**：`src/host/index.ts` 的 `ctx.effect` 返回幂等异步 `stopInstance`，由 `src/server/http.ts` 的 `shutdown()` 在共享预算 1500 ms 内排空；`httpScope.ts` 管路由/端口/在途请求，`safeProcessTree.ts` 管本代 git 进程树，`poolRebuild.ts`/`ownedWorker.ts`/`poolRebuildWorker.ts` 管同步与异步任务的协作取消、真实退出和线程回收，`dataRetirement.ts` 管按域摄入收敛。只停本代令牌，adopt 不关；超时逐组件落 `cleanup-timeout`，不伪装成功。线程结果可先交付，`stopped` 只在真实 exit 后兑现，定时器不产生释放证据。
- **用户态与派生库事务分开**：写队列按数据根 owner 排空/丢弃，旧代超时不得清除新代入队；活跃 job 只在同步调用返回时清槽，丢弃按幂等账本只记一次。`withTx/withTxAsync` 异步根事务按连接排队，COMMIT 失败和内层失败不得吞。数据库 open 有代际，`resetPoolDb` 后晚到 `await import` 不得回填；worker 所有退出路径 `finally` 关自己的连接，先关后交付 done/failed。超时不重新武装模块，成功清理后才允许同模块实例再次挂载并恢复作业接纳。
- **桌面升级不是热重载**：`app.asar` 外壳要求 10 s 内干净退出、零退出码、且收到 `shutdown-complete`；Host 的 5 s 到期是 `process.exit(0)` 硬退，与 ack 不互换。不要用 `setImmediate` 把活连接的 SQLite `close()` 推到 disposer 返还之后；不要修改宿主或为插件调用全局 `process.exit()`，详细取证与边界见研究 65。
- **生命周期资产属于 fiber，不属于数据根**：HTTP 的 server/route drains 在换根时保留所有权，最终 shutdown 收齐。镜像/摄入的取消不能伪造已提交结果为失败。运行态证据：`tests/unit/lifecycle-*`、`tests/e2e/lifecycle.test.mjs`（用原生 Node 核验原生 Cordis 模块身份，不能仅靠 Vitest 转换器）。
- **题库下载是项目级 HTTPS Git，不继承开发者 remote**：注册上游 canonical GitHub HTTPS；纯策略在 `githubTransport.ts`，单次进程/预算/取消/临时 `.kg-clone-*` 提升或清理在 `gitHttpsRunner.ts`。`http.sslVerify=true`、HTTP/1.1、隔离用户 Git/SSH/GCM、镜像仅显式 HTTPS 且作为单次 `url.*.insteadOf` 不落盘；无默认第三方镜像。取消先显示 `cancelRequested/terminating`，真实 close 后异步清理自有 staging 才归档；清理未确认标 `cleanupPending`，不把目录失联前当成功。测试/沙箱仅自有临时目录、端口与 profile。

### 2.6 数据根与升级安全

- 用户数据根 `~/.dsh/kaogong/`（`KG_DATA_DIR` / `DSH_HOME` 感知）。
  **新增写路径先答：「升级替换包目录后它还在吗」**。
- npm 包**不含**题库与语料（16 仓库约 2.2GB，各有上游版权）。安装后由「📦 题库管理」克隆。
  凡「某类数据要不要进包」的问题，答案恒为「不进」——否则更新/卸载语义分裂。
- 数据根四级解析：`KG_REPOS_DIR` > `data/repos-config.json` > 开发态上级 > `data/repos`。
  禁止模块加载期硬编码路径。
- **导入不等于启动（研究 73）**：`import server/http.js` 只装配导出，不得求值迁移、建域、初始化DB、配置文件日志sink或启维护worker；只有显式 `beginMount/startServer/attachWebRoute/getRepoRoot` 经 `ensureRuntimeInitialized` 激活。导入后 `shutdown` 不激活、不写日志根，但仍回收本模块已经直接创建的DB/worker/队列资源，不能以“未激活”早退。勿裸 import 编译入口作性能探针，所有可执行隔离测试须设自有 `KG_DATA_DIR`（每个 shell 独立，勿依赖上条命令环境）并核对实际 DB 路径。测试夹具 `clearProgressNamespace` 须 await `initPoolDb` 再删库侧命名空间；当前正常隔离回归为162文件/1269tests，发布未认证仍见 BACKLOG/研究72§0。

---

## 3. 怎么验证你的工作

**报告完成前必须粘贴实跑输出**，不接受「应该可以」。

| 改动面 | 最小证据 |
|---|---|
| 任何 `src/**` | `npm run build` 无 `error TS` + 相关 `npx vitest run` 绿 |
| 端点 / 契约 | 上述 + 沙箱实探该端点（含错误路径） |
| UI 视图 | 上述 + `tests/render/**` 真实 React 旅程 |
| 文档受管区 | `npm run facts:sync:check` / `docs:api:check` |
| 发布相关 | `npm pack --dry-run` 核对声明文件在包内 |

**变异验证**（改守卫覆盖的代码时强烈建议）：改坏一处 → 确认对应断言**真的变红** → 恢复 → 全绿。
只绿不红说明守卫没在测东西。**变异后必须确认 build 成功**——构建失败时 dist 不更新，
测试读旧产物会给出假绿。

**沙箱优先**：验证插件行为用沙箱 profile，不在主力环境直测。
真实环境矩阵不可省略——测试 harness 全绿但用户环境不可用是已知事故类型
（mock 就绪 ≠ 只装了真题库的主流配置可用）。

---

## 4. 约定

- 全中文注释；ESM；**零 npm 运行时依赖**（仅宿主 Node 标准库）。
- 仅绑定 `127.0.0.1`；UI 只读仓库内容，唯一写路径是判分/进度。
- 数据文件写 `data/`（progress 命名空间、runtime.json 信标、lifecycle.jsonl 环形 300）。
- 提交信息 `type(scope): subject`，type ∈ feat/fix/docs/style/refactor/perf/test/build/ci/chore/revert，
  scope 白名单见 `scripts/git-hooks/commit-msg.mjs`。
- 批量文本替换用**字面替换**（`split/join`），不要用支持反向引用的正则替换——
  `$` 在替换串里会被当作锚点/组引用，曾造成 315 行被错误覆盖。
- 改文件保持原 EOL：Windows 上以文本模式写会把 LF 翻成 CRLF，导致整文件「全改」。
  提交前 `git diff --numstat` 查异常（增删都接近文件总行数 = EOL 翻转）。

---

## 5. 测试基建

- `tests/e2e/loader.test.mjs`：真实 Cordis Loader 三层隔离（不计入 vitest）。
- `tests/unit/`：纯函数直测。
- `tests/smoke/`：端点契约 + **静态守卫**（读源码断言形态）。
- `tests/render/`：真实 React 旅程（jsdom + 真实 client bundle）。
- `tests/_harness/`：共用夹具。`src-scan.mjs` 提供**职责族**读取——
  静态守卫应声明「扫哪个族」（`readFamily('poolDb')`）而不是「读哪个文件」，
  否则每次拆分都会集体假红，而假红会训练人忽略门禁。

**静态守卫写法纪律**：

- 锚**意图**不锚**文本形态**。例：判「视图存在性校验」用 `/\.has\(id\)/`，
  不要绑定变量名 `views.has(id)`——变量改名就假红。
- 函数体用**花括号配平**提取，不写死 `slice(i, i + 900)`——函数变长后切不到判定行。
- 判「某实现是否存在」前先**剥注释**：本仓注释会引用缺陷原文，不剥会让负向守卫对注释假红。
- 改架构形态时**同波次 grep 所有形态锚点**（nav 锚点、组件形态、文件路径、变量名）。

---

## 6. 常见陷阱速查

| 症状 | 根因 | 处置 |
|---|---|---|
| 插件加载失败 / `Unexpected token 'export'` | `dist/client/client.js` 被裸 tsc 重写 | `npm run build`（含 bundler + assert-combo） |
| `Rendered more hooks than during the previous render` | 早退 return 在 hooks 之前 / 子视图当函数直调 | 早退移到 hooks 后；子视图 `h(Comp, props)` |
| 整个 GUI 白屏 | 渲染期异常扩散 | 外层 ErrorBoundary + 视图真组件化 |
| 端点显示「未声明」但能跑 | manifest 漏登记 | 补 `CAPABILITIES.endpoints[]` |
| 能力对账全部失配 | 遥测路径口径与 manifest 不一致（mountPath 前缀） | 统一用相对挂载点的逻辑路径 |
| `.kaogong.db` 删不掉（EPERM） | 连接未关 | `resetPoolDb` 必须在卸载路径调用 |
| 图谱/关系子图是空的 | `buildGraph` 缺 `capabilities` | 显式传参（现在会抛错而非空图） |
| 端点显示孤儿但声明正确 | `consumerLayer` 缺 `viewIds` → `ui:<view>` 判成 unknown | 传视图 id 集合 |
| 测试假绿 | build 失败导致 dist 未更新 | 变异/改代码后先确认 build 成功 |
| 文档门红但数字看着对 | 环境型事实（题量）跨环境不同 | 派生型严格比对、环境型只校验形态 |

---

## 7. 文档索引

| 文档 | 用途 |
|---|---|
| [README.md](README.md) | 用户向：功能、安装、数据管理 |
| [docs/agents/INCIDENTS.md](docs/agents/INCIDENTS.md) | **历史事故与教训**（按需查阅） |
| [docs/agents/API-REFERENCE.md](docs/agents/API-REFERENCE.md) | 端点清单（受管区，自动生成） |
| [docs/agents/ARCH-LAYOUT.md](docs/agents/ARCH-LAYOUT.md) | 目录与分层详图 |
| [docs/agents/TESTING.md](docs/agents/TESTING.md) | 测试分层与夹具 |
| [docs/agents/BACKLOG.md](docs/agents/BACKLOG.md) | 待办与缺口登记 |
| [docs/research/](docs/research/) | 设计研究（每篇须有可运行验证） |
| [CHANGELOG.md](CHANGELOG.md) | 版本级变更 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 提交规范与分支策略 |
