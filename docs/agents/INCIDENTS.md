---
title: 事故簿（R1–R25 + cycle-1…82）
status: current
updated: 2026-12-25
---
# 事故簿

> 每条都含：现象 → 根因 → 修复 → **守卫**（防止再次发生）。新增事故请追加并落对应断言。
>
> **本文件是「历史」，不是「当前规则」**——当前生效的命令/契约/陷阱速查在
> [../../AGENTS.md](../../AGENTS.md)。这样分层的原因：事故记录随版本线性增长（已 285+ 行），
> 而常驻规则必须稳定且能完整读入上下文；混在一起会导致规则被截断、**后面的条款静默失效**。
> 查阅时机：准备改某块「看起来没问题」的代码前，先搜这里有没有相关事故。

> 说明：本文件前半部分是**按主题归类**的早期记录，后半部分（cycle-13 起）是**按 cycle 分节**的记录。
> 两者对同一 cycle 的某些事件有不同侧重（主题视角 vs 时间视角），故保留全部——去重会丢掉其中一方的上下文。
> 查某次改动的来龙去脉时，建议连同前后相邻章节一起看。

## 平台/崩溃类

### R1 · cycle-0：EADDRINUSE 击杀宿主
- **现象**：外部进程占用 8400，插件启动时宿主进程直接消失。
- **根因**：`server.listen()` 的 `EADDRINUSE` 是**异步 error 事件**，`try/catch` 捕不到 → 未捕获异常击穿进程。
- **修复**：所有 `listen/bind` Promise 化，`.catch` 后换端口（8400–8404）。
- **守卫**：smoke「崩溃安全：外部占用 → 自动换端口而非裸抛」。

### R4 · `el(tag, null, ...)` 系统性崩溃
- **现象**：图谱/计划/可观测三视图全崩，smoke 全绿。
- **根因**：JS 默认参数 `p = {}` 只对 `undefined` 生效，显式传 `null` 直达 `Object.entries(null)` 抛错。
- **修复**：`Object.entries(p || {})`。
- **守卫**：smoke 静态断言「UI el() 含 null 守卫」「无裸 Object.entries(p)」。

### R6 · 小写 `onclick` 被静默吞掉
- **现象**：v1.2 起 tab 重试/外链按钮全部失效，无报错。
- **根因**：React 认 `onClick`（camelCase），`onclick` 既非标准属性也不报错。
- **守卫**：约定 + 真机点击验证。

### R7 · 模块级 runtime 跨热重载竞态
- **现象**：热重载后路由 404；或新代跳过挂载。
- **根因**：新代 `apply` 早于旧代 cleanup 运行，旧 cleanup 通过共享 `runtime.unmount` 误卸新挂载；新代读共享 `runtime.mounted` 直接跳过。
- **修复**：本代资源全部闭包局部变量；cleanup 只清自己那代；重复注册抛错 → 600ms 重试一次。
- **教训**：**任何「模块级可变状态 + effect cleanup」组合都是热重载竞态源**。

### R9 · 宿主 GUI 白屏（最严重）
- **现象**：切视图 → 整个 Host Web GUI 崩溃，用户感知「宿主崩了」。
- **根因**：把含 `useState` 的 Native 子视图**当普通函数直调**（`data.kind==='practice' && NativePractice({...})`）→ 子的 hook 记到父链上，视图切换使父 hook 数变化 → `Rendered more hooks than during the previous render`。
- **修复**：子视图一律 `h(Comp, props)` 真组件挂载 + `key={view+tick}`；外层 `KaogongErrorBoundary` 兜底。
- **守卫**：render.test 复现 v1.4 抛错 + 断言 v1.5 零崩溃；smoke 静态守卫（禁直调 / 须挂载 / 须有边界）。

### R8 · 独立端口畸形请求
- **根因**：独立端口没有宿主 webServer 的 400 兜底。
- **修复**：`buildHttpServer` 回调整体 `try → 400` + `server.on('clientError')`。

## 兼容/加载类

### R10 · 同源路由静默 404
- **现象**：Host 日志一切正常（"路由已挂载"），但 `/kaogong/*` 全 404。
- **根因**：`webServer` 是**懒到达**服务，首启 `ctx.get('webServer')` 拿不到；`ctx.on('webServer', …)` 不是事件，永不触发。
- **修复**：`ctx.inject(['webServer'], (injected) => { ...; return unmount })`——服务就绪才跑，disposer 归框架。
- **教训**：沙箱首启才暴露；主力热重载路径曾长期掩盖此 bug。

### R11 · Client 半从未加载（裸 ESM）
- **现象**：GUI 顶部 `Failed to load plugins` + `Unexpected token 'export'`。
- **根因**：client 半写成裸 ESM；宿主组合加载器要求 **combo factory 格式**。此前所有「插件已加载」日志都来自 Host 半，Client 半从没进过 GUI。
- **修复**：`window.__ModuleLoader__.load({ id, factory(require) { ... return { inject, apply } } })`；样式不依赖 `styles` 全局。
- **守卫**：smoke「client 为 combo 格式（无顶层 export）」「combo factory 返回 {inject, apply}」。

### R11b · 条目永不激活
- **现象**：`web boot: 1 entry did not activate`，无更多信息。
- **根因**：`dsh.client.inject` 声明了 boot 图里**不存在**的包（`@deepseek-ai/dsh-client-ui-slots`——slots 由内核提供）。
- **修复**：只声明实存包。排查法：浏览器 `window.__DSH_BOOT__.entries` 逐个核对。

### R13 · 深嵌套三元括号错配
- **现象**：改视图后 `node --check` 报 `Unexpected token ')'`，反复修括号修不完。
- **根因**：视图内 5 层嵌套三元 `a ? (b ? (c ? …) : …) : …`，人工维护括号不可靠。
- **修复/规范**：改「**提前 return + 分块构造**」——分支用 `if (...) return ...`，内容先构造 `const blocks = []` 再拼装。

## 渲染/数据类

### R12 · prop 形状不匹配 → 面板降级
- **现象**：点「图谱」→ `⚠️ 面板渲染降级: Cannot read properties of undefined (reading 'V')`。
- **根因**：`h(NativeGraphView, { data })` 传整包 `{kind, g}`，组件解构 `const { metrics } = props.data`（期望已解包的 `g`）。
- **修复**：`data: data.g`。
- **守护**：render.test mock 全端点**真实形状** + 每次切换断言无 `role="alert"`；已做变异验证（回退该 bug 测试必失败）。
- **教训**：ErrorBoundary 只保证「不白屏宿主」，**面板自身正确性必须靠测试**。

### R14 · 视图覆盖不全（教训，非独立事故）
- render.test 最初只点 真题卷/专题/申论，导致 R15 未被发现。
- **规范**：**新增/重建任何视图，必须同时加 render 断言**。

### R15 · 组件定义被脚本误删
- **现象**：宿主内一点面板就降级：`NativeDeepBankView is not defined`。
- **根因**：用 `indexOf` 切片重写专题视图时，把位于其间的 `NativeExamView` / `NativeDeepBankView` 定义一并删掉；引用还在。语法检查通过、smoke 通过、render 当时未覆盖这两个视图 → 真机才发现。
- **修复**：重建两组件（改用分块构造写法）+ render 补「模考/深度题库零降级」断言。
- **守卫**：render.test「模考/深度题库视图零降级（R15 守卫）」；已做变异验证。
- **教训**：
  1. **禁止用 `indexOf` 切片做结构性改写**——改用 AST 或精确定位块边界 + 改完立即 grep 关键符号计数。
  2. 结构性改动后必须核对「引用数 vs 定义数」。

## 数据类

### D1 · 试卷索引只覆盖国考
- **根因**：固定两层遍历，实际 3–4 层。
- **修复**：递归限深 5 + 文件名形态过滤（`^(申论|行测)-`）。

### D2 · 材料解析为 0
- **根因**：前瞻 `(?=\n##\s*[^给])` 在第一个 `###` 前误截断。
- **修复**：改为「截到下一个 H2」。

### D3 · 4 题只解析出 3 题
- **根因**：`第 1 题` 数字两侧有空格，正则未容。
- **修复**：`第\s*(\d+)\s*题`。

### D4 · 采分点是碎词
- **根因**：正则取 2–6 字任意片段（「产量」「发展」）。
- **修复**：分句 + 6–18 字长度过滤 + 长句取首短语 + 70% 子串宽容匹配。

### D5 · 配图 404（两处）
- **原因 A**：`paperId` 形如 `国考/2008/行测-统考`（目录+文件名），基准目录应取 `dirname(paperId)`，误用 `paperId` 自身。
- **原因 B**：深度题库 DB 记 `.webp`，磁盘实为 `.png`。
- **修复**：`dirname` 基准 + 扩展名探测（`naokuImage.resolveNaokuImage`）。
- **另**：`writeHead` 一旦发出不得再写（原 catch 里二次 `writeHead(500)` 破坏响应）。

### D6 · 模考答案泄露
- **现象**：`exam/start` 返回体含 `answer` 字段 = 可作弊。
- **修复**：不出答案，`submit` 时服务端比对。
- **守卫**：smoke「模考开始返回整卷(不泄露答案)」断言 `answer === undefined`。

### D7 · SQLite 双引号
- **现象**：`no such column: ""`。
- **根因**：SQLite 把 `""` 当标识符，不是空串。
- **修复**：用 `LENGTH(x) > 0` 判断。

### D8 · `gradeEssayArticle` 丢失
- **现象**：smoke 报 `does not provide an export named 'gradeEssayArticle'`。
- **根因**：拆 `paperParse.js` 时删除正则匹配范围过宽，误删该函数。
- **修复**：重建；教训同 R15（结构性删除要点名核对导出清单）。

## cycle-15/16/17 新增

### R16 · 图谱「打不开」假象（永久 spinner）
- **现象**：重复点同一导航项后卡 spinner。
- **根因**：`setView` 无条件 `setData(null)`，但父 effect 依赖 `[channel, view, api, tick]`——view 未变则不重跑，data 永远 null。
- **修复**：命中同一视图时自增 `tick` 强制重取。
- **守卫**：「视图重入」契约（原 CLAUDE.md v1.8，现本文件）；教训：**清空数据 + 依赖驱动重取组合必须有显式刷新令牌参与依赖**。

### R17 · 力学参数失衡致图谱塌缩
- **现象**：141 节点全图挤成中心一团，标签 100% 重叠。
- **根因**：魔数 `LINK=90/REP=9000` 在 V≈140 时弹簧+向心压过斥力。
- **修复**：Fruchterman-Reingold 按节点数标定（`k=sqrt(area/V)`）+ 预收敛 `relax(140)` + `fit()`。
- **教训**：力导向参数必须随规模归一，布局后必须适配视口。

### R18 · 预热与同步重建双路争抢（性能倒退）
- **现象**：冷启动首查 31.5s，比纯同步基线还差。
- **根因**：分块预热与请求触发的同步 `buildPaperIndex` 并发扫盘互相争抢。
- **修复**：`prewarmRun` 代际令牌——同步路径启动即作废在途预热；smoke harness 传 `prewarm:false`。
- **教训**：预热是「尽力而为」，请求路径永远有同步兜底。

### R19 · 安装态数据全缺（发布根本问题）
- **现象**：npm/GitHub 单独安装后 15 仓库全部 absent，功能空转。
- **根因**：`REPO_ROOT=上级目录` 是开发态假设；题库 ~2.2GB 且各有上游版权不能随包分发。
- **修复**：数据根四级解析（dataRoot.ts）+ 域工厂重建（buildDomains/rebuildDomains）+ 题库管理一键克隆（repoManager + repos-view）。
- **守卫**：smoke R-P-05 静态守卫 + 沙箱 `KG_REPOS_DIR=空目录` 端到端（克隆→功能即时恢复→pull/browse/remove）。
- **教训**：**路径是运行期事实，不是加载期常量**。

### R20 · 图谱缓存跨工作区泄漏
- **现象**：A 项目访问 `/api/graph` 后，B 项目在 5s TTL 内命中同一缓存，读到 A 的 `progress`（跨项目污染）。
- **根因**：graphCache 是全局单槽，但快照内嵌 ws 相关字段。
- **修复**：缓存改 `Map<wsKey, {ts,data}>` 分槽 + LRU 上限 24 槽。
- **守卫**：smoke R-P-06 静态守卫 + 运行时双 ws 断言（X.day=7 / Y.day=1）。
- **教训**：**缓存键必须覆盖响应的全部可变输入维度**——凡响应含 per-tenant 字段，缓存必须 per-tenant。

### R21 · Windows 控制台窗口闪现（「命令窗口显示问题」）
- **现象**：题库安装/更新时桌面每次弹出黑色 cmd 窗口。
- **根因**：`spawn('git', …)` 未设 `windowsHide:true`（Node 在 Windows 默认给子进程分配控制台）。
- **修复**：全部 spawn（含 probeGit）加 `windowsHide:true`；配套 `GIT_TERMINAL_PROMPT=0` 防无 TTY 凭据提示挂起。
- **教训**：**宿主 GUI 插件里一切 spawn/exec 默认 windowsHide:true**，这是桌面体验硬约束。

### R22 · 工具输出陈旧（「调用时显示问题」另一半）
- **现象**：`kaogong_launch` 报「7 视图」，实际 15 视图；入口描述停留在「右侧标签」。
- **根因**：工具 execute 里手写文案模板，与 manifest 演进脱钩（声明/呈现漂移）。
- **修复**：输出全部实时取自 `/api/capabilities`（views/tools/endpoints 计数）+ `/api/status`（repoRoot/pid）+ `/api/repos`（数据就绪与缺失引导）。
- **守卫**：「凡声明 vs 运行态对账，两侧口径必须同源」纪律的呈现层推论——**面向用户/模型的文案也从事实源渲染，不手写**。

### R27 · 市场升级整目录替换 → 包内用户数据丢失（issue #2 · v1.16 根治）
- **现象**：用户经 dsh-market 安装 1.13.1 → 升级 1.14.0 遇 `ERR_PNPM_EPERM` 文件占用失败 → 改命令升级成功 → **已下载题库与学习进度全部消失**（0/16）。
- **根因**：默认数据根、repos-config、progress 全在包内 `<pkg>/data/`——市场/npm 升级 = pnpm 把包目录**整目录替换**（占用失败时的恢复也只还原 package.json/lockfile，不保数据）。「有可配置的数据根」≠「默认已与包隔离」，README 承诺与实现不符。
- **修复**：用户数据根外置 `~/.dsh/kaogong/`（KG_DATA_DIR/DSH_HOME 感知；dsh-cookie-guard 实证模式）；启动时一次性原子迁移包内旧数据（跨卷 rename 失败走 cp 回退**删源**；lifecycle 环形日志保留新根删源；失败只读降级绝不删源）；`/api/data-location` + 面板白盒卡透出位置/迁移/残留。
- **守卫**：smoke SMOKE-DX-01..06（白盒端点 + DATA_DIR=USER_DATA_ROOT 静态守卫 + 迁移器幂等判据）；沙箱实测包内 data/ 零用户数据残留。
- **教训**：**凡写进「包目录」的数据都会在升级时被替换掉**——新增写路径先答「升级替换包目录后它还在吗」；README 承诺必须与默认实现一致（「可配置」不等于「默认安全」）。

### R28b · 练习链路图片三重丢失（issue #1 · v1.16 根治）
- **现象**：专题行测练习带图题目图片不显示；「根据上图」题干根本无图；图形推理选项只有字母 A/B/C/D。
- **根因**（三层）：① `parseQuestions` 的 `<[^>]+>→''` 把 `<img>` 全剥掉（题干图/公式图丢失）；② 资料分析的图在**材料块**（`## 材料 N`），切题块时从未归属到题（1479 个含图材料块）；③ 上游数据 2728 道图形推理题选项本就是纯字母（选项图未随上游收录——数据源限制）。
- **修复**：① img → `kgimg://` 中立占位（落盘与端口/挂载无关）+ `/api/kg-img` 二进制端点 + RichText 渲染改写；② 材料图按「题块前最近的有图材料段」偏移归属附给题干；③ 选项纯字母 ∧ 题干带图 → 诚实降级提示条。
- **守卫**：smoke SMOKE-IMG-01..06（占位化静态守卫 + 真实题库跨模块抽题含图 + kg-img 200/MIME + 越级 403）；沙箱 Playwright 端到端（img 加载 naturalWidth=678）。
- **教训**：**「渲染层剥 HTML」必须先枚举业务标签的语义**（图片≠噪声）；多级文档结构（材料→题）的字段归属要按「读取时刻的引用关系」建模，不是按解析便利性。

## cycle-18 新增（方法论语料与检索）

### R23 · 语料「随包内置」方案被用户否决（数据架构纠正）
- **现象**：早期任务书按「25 篇语料放 `assets/huasheng13` 随 npm 包分发」设计；用户明确纠正为**统一走数据根**。
- **根因**：为方法论单独开「内置」旁路会让数据来源分裂——同一类内容两套安装/更新/卸载语义；且与 v1.11「包不含题库数据」的发布契约冲突。
- **修复**：`HUASHENG13_META.root='huasheng13'`（相对数据根），`REPOS_META.huasheng13` 登记为 **required/336KB**，由「📦 题库管理」统一下载；`assets/` 只留图标与截图；无 `builtin` 字段。
- **守卫**：smoke `SMOKE-RP-01c`（16 仓库登记 + tier=required + 无 builtin）、`HS13-10`（数据根 25 文件、包内无 `assets/huasheng13`）；反向旅程 `_tmp/journey-notinstalled.mjs`（未装降级 → 装后自愈）。
- **教训**：**数据来源必须单一化**——新内容先问「它属于哪个数据根仓库」，不要发明随包旁路。

### R24 · 覆盖矩阵统一三维 → 常识/申论假阴性
- **现象**：初版按「文档 × 表格/公式/示例」统一三维打分，常识判断被判 33%、申论 67%，白盒面板对健康模块持续告警。
- **根因**：这两个模块本来就不考公式（申论是写作科目），「没有公式」不是缺口；统一分母制造假阴性（与 v1.8 遥测假阳性同族）。
- **修复**：`HUASHENG13_META.modules[].dims` 声明维度适用性（常识 `formula:false, example:false`；申论 `formula:false`），`coverageMatrix` 按适用维度算分母；`overall = Σpresent/Σexpected`（40/41=0.9756，**不凑绿到 1.0**）。
- **守卫**：smoke `HS13-06`（`dims.formula=false` 透传 + overall 真实值 ≠1 + `gaps` 如实列 `yanyu-zhuanxiang 缺公式`）。
- **教训**：**覆盖率的分母必须按「该模块实际考核维度」定义**；缺口清单是诚实度量的一部分，不是故障。

### R25 · 中文 bigram 检索的噪声不能靠硬过滤解决
- **现象**：`不存在的词` 也返回 10 条（bigram 拆成「不存/存在/在的/的词」命中高频双字），观感像假阳性；但真实短查询（`数量` 1.68、`判断` 2.11）分数反而低于噪声（4.79），**原始分数不能当判据**。
- **修复**：服务端只做尾部裁剪（`score < max(1.0, top×0.15)`，永远保留首条，不改 BM25 排序）+ 三档 `confidence`（`phraseHit`=整串真实命中 → high；全 token 共现 → medium；部分命中 → low）+ `note` 提示；**低置信度结果不丢弃**，把判断权交给 UI/调用方。
- **守卫**：smoke `HS13-03`（裁剪口径 `rawTotal ≡ results + filtered`、high/phraseHit/coverage=1）、`HS13-04`（生造词 low 仍返回 + note；空查询不计 miss）。
- **教训**：**检索的「相关性」是提示信号，不是删除开关**——零依赖中文检索宁可标注置信度，也不要静默杀结果。

### R29 · 工具调用「命令窗口」样式（presentCall/presentResult 缺失 · v1.26 根治）
- **现象**：用户报「本插件调用时的命令窗口显示问题」——模型调用 `kaogong_*` 工具时，GUI 卡片显示生硬（工具名 + raw args 原样平铺），类似命令行窗口输出。
- **根因**：宿主 ToolDefinition 的可选 UI 展示契约 `presentCall(args)`/`presentResult(args, result)`（tools.md L90-107/L624-629：`card:'generic'|'terminal'|'diff'|...` 渲染意图联合）**六个工具均未声明** → 宿主回退 generic 兜底卡片。宿主 asar 二进制扫描证实 148 处 presentCall 引用 + 16 处 terminal 卡片 = 桌面宿主完整支持该契约，纯属插件侧漏声明。
- **修复**：`src/host/index.ts` 新增 `kgToolCard(title)` 工厂——待执行卡 `{card:'generic', title, kind:'other', content:参数摘要}`（workspace 隔离键不进正文）；完成卡从 `result.content[0].text` 提取首个非标题行截 140 字。两投影**纯函数**（宿主会在 live streaming 与 session-log replay 两路反复调用，must be total）：全部 try/catch 收敛 undefined = 保留宿主兜底。
- **守卫**：smoke `C29-01`（工厂存在 + 6 工具全部 `...kgToolCard` 接线 + manifest 工具数对齐）、`C29-02`（catch 收敛 undefined ≥2 处）、`C29-03`（workspace 过滤）。
- **教训**：**宿主的可选契约 ≠ 不可用**——漏声明的代价是「能跑但难看」的静默降级；工具注册后应对照宿主 ToolDefinition 全字段盘点（output/presentCall/presentResult/presentationMeta），呈现层缺陷也是用户可见缺陷（R21/R22/R29 同族：「命令窗口显示问题」三案齐根）。

### R30 · smoke SRS flaky：README.md 抽中 → `.questions[0]` 裸崩（v1.26 根治）
- **现象**：eval-runner 并行预热窗口 smoke 偶崩 `Cannot read properties of undefined (reading '0')`（单跑全绿）。
- **根因**：六个 xingcezhenti 模块目录各有一个 README.md（6/2962=0.2%），`getRandomQuestions` 随机文件采样可抽中 → parseQuestions 解析 0 题 → 端点返回 `{error}` → smoke SRS 段 `.questions[0]` 裸解引用。
- **修复（双层）**：① 抽题器过滤 `README|说明|目录` 文件名（生产侧根治，20/2962 全库空解析文件不再进采样池）；② smoke SRS 循环判空（`qr.questions?.[0] ?? null` 跳过）+ 6 轮全空时响亮 throw（测试侧防御，错误信息指向数据根）。
- **教训**：**随机采样池必须按「可消费项」过滤**，目录里的非数据文件（README/说明）不是边界数据；消费方对「列表可能为空」的端点响应一律判空（R05 证据纪律的测试基建推论）。

### R31 · bundler export 剥皮不认 `export async function`（v1.26）
- **现象**：外提 `graph-subgraph.ts` 后 `npm run build` 响亮失败「产物含行首 export/import」。
- **根因**：`bundle-client.mjs` 的 `collectExports`/`topLevelDecls` 正则只认 `function|class|const|let|var`，`export async function` 是新形态 → export 关键字漏剥进 combo → 终检守卫抓住。
- **修复**：正则补 `(?:async\s+)?` 分支（collectExports 收集名 + 剥皮两处、topLevelDecls 一处）。
- **教训**：**基建的形态识别白名单 = 它必须认识的所有语法形态**；给 bundler/守卫喂新形态前先核对正则。本次终检响亮失败而非静默污染，验证了 assert-combo 防线的存在意义（㊵ 三层根治的持续回报）。

### R32 · 掌握卡 NaN%（stats.mastery 形状漂移 · v1.26 沙箱视觉验证捕捉）
- **现象**：沙箱 GUI 旅程实测图谱页「我的考点掌握」卡显示 `0/54 · NaN%`（smoke/render 全绿——只有真实浏览器渲染才暴露）。
- **根因**：`stats.mastery` 服务端真实形状是 `{rate, confidence, mastery, answered}`（无 correct 字段，rate 由 check 记录预计算）；graph-view 旧代码 `v.correct||0` 恒 0 → `0/0` 未定义率 → NaN% + Bar pct=NaN。render 测试 mock 用了 `{answered, correct}` 旧形状（测试自证圆环）。
- **修复**：双形状兼容——correct 缺失时用 `rate` 派生 `correct=round(rate×answered/100)`；rate 也缺失才走旧本地口径。
- **教训**：**「UI 测试全绿」≠「界面正确」**（R4/R9/R12 同族第四案）——浏览器级视觉验证不可替代；数据形状漂移的防线在「派生计算对 null/缺失字段防御式读取」+ mock 必须对齐服务端真实形状（R12 纪律）。

---

## cycle-34 事故与教训（v1.30 统一题目池存储层）

### R33 · 摄入「成功」但题数为 0（注册表漏 await · 静默少摄入）
- **现象**：抽成源注册表（可扩展性重构）后，`rebuildPool` 返回 `ok:true`、`naoku:{source:'naoku'}`——**计数与边数全丢**，库被清空成 70 题。
- **根因**：`ingestAll` 里 `out[spec.id] = { source: spec.id, ...spec.ingest(ctx) }`——`ingestNaokuSource` 是 **async**（需 `await import('node:sqlite')`），展开 Promise 对象只得到自身属性 `{source}`。**无报错、无异常、退出码 0**。
- **修复**：`await spec.ingest(ctx)` + `SourceSpec.ingest` 类型放宽为 `SourceCounts | Promise<SourceCounts>`。
- **守卫**：`SMOKE-KGDB-06c`（UPSERT 唯一键）+ 摄入计数断言（`stats.questions > 0`）。
- **教训**：**「静默少摄入」是最难发现的缺陷形态**——退出码 0、无 stderr、结果形状还合法。凡「展开一个可能是 Promise 的值」，一律显式 `await`；**注册表/适配器这类可插拔结构必须显式声明同步或异步**。

### R34 · 摄入 421 秒（逐条 fsync · 缺事务）
- **现象**：全量摄入 27506 题 + 22 万关系边耗时 **421 秒**（研究 13 声称 0.56ms/题 ≈ 15s，实测差 28 倍）。
- **根因**：每条 `INSERT` 各自提交 → 每条各自 fsync（SQLite 默认同步模式）。
- **修复**：**单源一个事务**（`withTx`）→ **41 秒**（10 倍）。事务粒度 = 单源（失败回滚该源，不留半成品源，设计 §9c.5）。
- **守卫**：`SMOKE-KGDB-07c`（事务包装存在）。
- **教训**：**实测与文档声称的量级差异（28 倍）几乎总是「少了某个系统级机制」**——本例是事务。批量写入必须先问「这是单条提交还是批量提交」。研究文档里的性能数字是**线索**，不是**结论**（R14 事实基座抽验的延伸）。

### R35 · `maxFiles` 全局配额失效（break 只跳内层循环）
- **现象**：限额 8 个文件却摄入 17 题（政治理论模块每文件仅 ~2 题），预期数百题。
- **根因**：`if (stats.files >= maxFiles) break` 只跳出**内层**文件循环，外层模块循环继续 → `maxFiles` 实际成了「每模块配额」。
- **修复**：标签 `break outer` 同时跳出两层；`maxFiles` 默认 `Infinity`（不限）。
- **守卫**：`SMOKE-KGDB-06c` 覆盖摄入路径；实测 30 文件 → 73 题（政治理论/常识/言语/数量/判断/资料六模块）。
- **教训**：**配额语义必须与实现一致**——「全局配额」的实现里出现内层 `break` 就是 bug。嵌套循环里的 `break`/`continue` 语义（只跳一层）必须显式标注。

### R36 · `distinctQid` 恒为 0（双引号空串）
- **现象**：白盒快照 `distinctQid: 0` 而 `questions: 27506`——明显不合理。
- **根因**：SQL 用了 `qid <> ""`——SQLite 把 `""` 视为**标识符**（空标识符）而非空串 → 查询报错 → `safeGet` 捕获后恒返回 0。
- **修复**：改用 `LENGTH(qid) > 0`（本项目 v1.7 既有纪律，但新代码未遵守）。
- **守卫**：`SMOKE-KGDB-02`（canonical_id 唯一断言）+ 白盒质量面板的 `identity` 指标。
- **教训**：**本项目既有纪律要在新代码里继续遵守**——「SQL 勿用双引号空串」写进 CLAUDE.md 已一年，新写的 SQL 仍踩。**纪律的正确使用方式是「写代码时查」，不是「读过就行」**。另：静态断言若吞异常（`catch{return 0}`），会让 SQL 错误伪装成「数据为 0」——**异常吞掉后返回值必须可区分于真实零值**（本例返回 null 而非 0 更好）。

### R37 · 上游 `git status` 假红（CRLF 行尾归一 · 环境既有状态）
- **现象**：`SMOKE-KERNEL-06`（第三方仓库干净）报 3 个仓 dirty（xingcezhenti 11 / GongkaoNaoku 36 / gk-tuxing 4 文件）。
- **取证**：`--ignore-all-space` 差异为 **0**（纯行尾归一）；文件 mtime 为 **2026-11-02/03**（本次开发前两周），
  插件代码只写 `dataDir` 从不写 `repoRoot`；`git diff --numstat` 增删行数**完全相等**。
- **修复**：判据改为本义——① 摄入链路**只写用户数据根**（静态断言）；② 上游无**内容级**改动（忽略空白后仍有差异才算）。
- **教训**：**断言必须测「被测对象的属性」，不能测「环境的状态」**。环境既有噪声（行尾/时间戳/换行符）会让无关断言长期假红，
  最终导致大家忽略它——**假红比没有守卫更糟**（它训练团队忽略守卫）。取证三件套：`--ignore-all-space` + `mtime` + `numstat` 对称性。

### R38 · `SMOKE-MEM-01` 假红（清理段未跟随数据外置）
- **现象**：记忆断言报「默认为空对象」失败，实际有残留记忆。
- **根因**：cycle-21 把用户数据外置到 `~/.dsh/kaogong/progress/`，但 smoke 的清理段仍指包内 `data/progress/` → **永远清不掉**。
- **修复**：清理段按 ws 存储的**同一 slug+sha1 规则**算出真实文件名（不硬编码哈希）。
- **教训**：cycle-21 教训「改数据位置必须同波次 grep 所有写路径引用点（含测试清理段）」**在 cycle-21 就写下了，本轮仍复发**——
  说明**教训需要机器化守卫**而不只是文字。守卫形态：测试清理段用与生产**同一个**路径派生函数（而非复制粘贴字面量）。

### R39 · kadian provider 恒空 + 守卫「诚实跳过」双重假绿（AUDIT-01）
- **现象**：`/api/search/unified?provider=kadian` 恒 total=0，而直连 `/api/pool/kadians` 正常；已有 `C60-RT-02`（只测信封形状）与新增真值断言首版全绿，负向验证注入 bug 后仍全绿。
- **根因（两层）**：
  ① 生产：`searchRegistry.ts` kadian provider 直取 `ctx.pool.handle`，而域装配键名是 `poolApi` → TypeError 被 `search()` 的 `catch` 静默收敛为 total=0（v9「同一数据两条路一条恒空」事故复发）。
  ② 守卫：真值断言用 `direct.count` 判「池是否就绪」，但 `/api/pool/kadians` 返回 `{keyword,list,total,sourceTier}` **没有 count** → 断言永远命中「诚实跳过」分支；静态守卫全局匹配 `poolOf()`（pool provider 也有），锚点不唯一。
  ③ 负向验证首轮读的是 **src**，运行时用的是**陈旧 dist**（改源码未 build）→ bug 注入不影响运行。
- **修复**：kadian 复用 `poolOf()` 唯一解析点 + 句柄缺失显式 error；真值断言改用 `total/list.length` 且扩展真实查询词；静态守卫锚定 `id:'kadian'` 注册块；负向验证规范为「注入 src → build → 跑测试 → 恢复 → build → 回归」全链。
- **守卫/实证**：`C61-RT-01b`（真值）+ AUDIT-01 静态守卫；负向验证 2 断言如期变红（`expected 0 to be greater than 0` / `poolOf` 缺失），恢复后 63 文件/561 断言全绿；真机 8400 热重载后 total=3/results=3。
- **教训**：**「诚实跳过」分支是假绿的温床**——跳过判据必须取真实响应字段（先探测端点形状），否则断言从未执行却显示通过。**负向验证必须覆盖「源码→构建产物→运行时」全链**，只改源码不 build 等于没注入（本项目 dist 是宿主实际消费的形态，CLAUDE.md T-022）。另：静态守卫的正则锚点必须唯一到「被测注册块」，全局同名词会让守卫永远为真。

### R40 · 负向验证用 git checkout -- 误回滚合法未提交改动（RES-03）
- **现象**：C7 守卫负向验证后，用 `git checkout -- docs/agents/ROADMAP.md` 撤销注入的重复编号，结果把同文件里**两处已做但未提交的合法修改**（伪待办清理 + T-022b~026b 去重）一并回滚，被迫用脚本重做。
- **根因**：`git checkout -- <file>` 恢复到**最后一次提交**形态，而非「注入前形态」；它不区分「负向验证注入的违规」与「本轮合法未提交改动」。REVIEW.md §5 旧示例本身就写着这条命令，是事故源头。
- **修复**：REVIEW.md §5 改为「注入前备份单文件 → 从备份精确还原」，并明令禁止 `git checkout -- <file>` / `reset --hard` 用于负向验证撤销；INCIDENTS 立 R40。
- **教训**：**撤销操作的作用域必须限定到「本次注入」**，不能越过提交边界。负向验证的标准动作 = 备份目标文件到临时副本 → 注入 → 验证变红 → 从副本还原 → 验证变绿；任何基于 git 历史状态的「恢复」都危险。

### R41 · 两个 Windows 环境性测试假红（RES-03）
- **现象**：`npm run test:all` 在本机 63 文件/561 断言中 2 失败：R28 npm pack（`packNames=null`）与 T-018 行测配图（`404 / 9B`）。stash 后切 develop 复现**同样失败** → 确认环境既有、与当轮文档改动无关。
- **根因**：
  ① R28：Windows + nvm 把 npm 装成 `npm.ps1`，`execFileSync('npm', …)` 不走 PATHEXT → ENOENT（`npm.cmd` 也不存在）；CI/Linux 上 execFile 正常。
  ② T-018：上游 2026 卷把图片素材从「与 md 同级」移到「`图片/` 子目录」，`servePaperImage` 旧拼法 `paperDir/assets-xxx/hash.png` 找不到文件（真实在 `paperDir/图片/assets-xxx/hash.png`）——**这不只是测试问题，用户打开 2026 卷图片同样 404**。
- **修复**：① packaging.test.mjs 增 `npmPackDryRun()` 跨平台 helper——execFile 失败（ENOENT/EINVAL）回退 `execSync(shell:true)`（固定参数无注入面）；② `servePaperImage` 候选路径回退 `[paperDir/rel, paperDir/图片/rel]`，两者都在 gwy-zhenti 安全边界内，与 v1.16 kg-img 扩展名回退同族。
- **验证**：两专项测试 33/33 绿；typecheck + build 绿（combo OK）。
- **教训**：**测试假红要先判「是否本轮引入」**（stash 切基线复现是最低成本判据），否则会把环境问题误当回归去改产品代码；但也要区分「纯环境缺陷」与「被测试暴露的真实功能缺口」——T-018 属后者（用户可见 404），必须修产品而非只改测试。

---

## cycle-75 事故与教训（v1.50.0 数据可用性 + 测试卫生 + UI 空壳）

- **（C75-1 模块分类断层·51.6% 题不可达）**：真实库实测 86,668 题中 **44,692 题（51.6%）`module='行测'`**（科目名而非考纲模块）→ 考纲六模块可达集仅 37,834（43.7%），`/api/questions?module=判断推理` 只能取 naoku，**真题卷 48,114 题按模块完全取不到**。根因：源卷 `## 题型与作答说明` 段（逐行 `- **政治理论**（20题）…`）天然编码题号区间，而 `parseQuestion` 从不读它，摄入时 `module = paper.subject`。**修法三层**：① `parseSectionModules` 解析区间（731/735 套可解析，**声明题数累计与实际题数 731/731 零不吻合**；不吻合即整卷放弃——错位区间会造成错误分类，比不分类更糟）；② 摄入写侧用题级 module；③ `backfillPaperModules` 存量幂等回填（只在 `module='行测'` 时改写，migration 台账去重）。**实测 43.7% → 93.9%，staleSubjectName 44,692 → 0**。**教训：字段的「值域」必须被验证——一个 51.6% 取错值的列，抽题 SQL 永远查不到它，而所有测试都绿（因为测试查的是能查到的部分）。**

- **（C75-2 签名的两次反向教训）**：原 `sig=sha1(module|stem120)`，module 参与身份 → 回填 module 后同一题算出新 sig → 回炉重复入库、复习进度丢失。去掉 module 改成 `stem120` 后**碰撞率反而从 12.75% 升到 22.04%**——行测题干高度模板化（「能够从上述资料中推出的是」296 道、「下列说法正确的是」115 道）→ 答对一道 296 道一起毕业。**正解 `stem200+options`（1.73%，好 7.4 倍）**，且不含 answer（会被人工校验修正）、不含 module（会被回填）。**教训：「修掉一个依赖」不等于「修好了」——必须实测新方案的分布，否则会把可察觉的 bug 换成不可察觉的 bug。**

- **（C75-3 身份输入必须形态归一）**：`options` 在同一道题上有**三种形态**——池抽题给对象 `{A:'甲'}`、错题快照存富选项数组 `[{key,label,html}]`、JSON 串。三者算出的 sig 不同 → 回炉答对时 `findWrongItem` 认不出条目 → `wrongEvent` 恒 null → **升箱/掌握整条链路静默失效**（smoke `§11 回炉答对升箱` 当场抓获）。**教训：凡「内容 → 哈希」的路径，先把输入收敛成唯一规范形态；同一语义的三种表示是三倍的失配面。**

- **（C75-4 占位题的性能陷阱）**：把占位判据（LIKE '%x%' 三连 OR）直接拼进 `ORDER BY RANDOM()` 抽题，**439ms**（EXPLAIN：`SCAN question`）vs 基线 10.8ms。**非左锚定 LIKE 无法走索引** → 正解是摄入期物化 `is_placeholder` 列 + 部分索引，实测 **9.2ms（快 44 倍）**，再补 `ix_q_mod_ph(module,is_placeholder)` 让「按模块抽题」从 52.4ms → 2.4ms（**主链路必须带 module**，只有部分索引时逐行回表判断）。**教训：过滤条件若含 OR/LIKE/函数包裹，先 EXPLAIN 再决定；「逻辑正确」与「能上生产」是两个独立门槛。**

- **（C75-5 emoji 清理把元素清成空壳）**：`ICON-08` 只防「emoji 回退」，但清理时的**另一种错法**它测不到：把 `{flagged ? '⚑' : '⚐'}` 清成 `{flagged ? '' : ''}` → emoji 确实没了（守卫绿），但 span 变成 **0×0 不可见不可点**。实测 9 处同族：「标记本题」按钮（三模式全失效、答题卡黄点恒 0、标记筛选恒空）、3 处折叠箭头、源可用性标记、端点声明态（面板说「存在未声明端点」但看不到是哪条）。**修法：清理必须替换为等价 SVG（KgIcon 补 flag/chevron/bookmark）+ 24×24 热区 + 键盘可达；新增 `ICON-09`（禁空壳表达式，含样式三元误报排除）与 `ICON-10`（按钮必须真渲染内容+热区+aria）。教训：`{cond ? 'A' : 'B'}` 两个分支都被清空时，没有任何现存守卫会红——「删除」类改动的守卫必须断言「有东西」，而不只是「没坏东西」。**

- **（C75-6 测试从未隔离数据根）**：harness 直连真实用户根，靠「每测试用不同 ws 前缀」做**逻辑隔离**——它只防止测试之间互污，**完全不防止写进用户库**。实测用户库 `wrong_book` 188 行中 **155 行**、`user_kv` 135 个 ws 中 **128 个**是测试残留 → 用户错题本统计混入测试题、白盒命名空间面板列出 100+ 个不存在的 ws。**修法**：① `vitest.config.mjs` 的 **`setupFiles`** 设 `KG_DATA_DIR`（**必须在此设**——`dist/server/dataRoot.js` 在模块加载期固化 USER_DATA_ROOT 常量，写进 harness 模块顶层已太晚，因为部分测试先 import dist）；② 隔离根 = 用户根的**兄弟目录** `~/.dsh/kaogong-test/`（同盘可复用 1.4GB 池库；子目录会被数据根扫描看到）；③ `scripts/prune-test-residue.mjs`（**默认 dry-run**，`--apply` 才写，先备份，白名单与 harness 同源）。已实测：清理 1695 行残留、真实 27 条错题完整保留、复核零残留。**教训（BL-TEST-05 同族第二次）：测试写路径必须指向隔离目录；「用不同的 key 写进同一个库」是伪隔离——它在测试之间有效，对用户数据完全无效。**

- **（C75-7 数量快照型断言是维护噪声）**：`MKT-06` 写死「端点恰好 82 个」、`HOOK-12` 写死「fallbackNull 恰好 9 处」——每加一个端点/源就假红，改法只是「把 82 改成 83」，零信息量且容易忘。**改为语义断言**：端点 `≥82`（只增不减；真的删端点才需显式改，那是语义变更）、`fallbackNull` 数量 **== 弱依赖源数量**（新增源忘了标 fallbackNull 立刻红，这才是想抓的）。**教训：守卫要断言「必须成立的性质」，而不是「当前的数量」。**

- **（C75-8 长期绿的断言可能是走不到那条分支）**：`SMOKE-HIST-12` 的来源词表把真题卷源写成 `gwy_zhenti`（下划线），真实 `source_id` 是 `gwy-zhenti`（连字符）。这个错字长期没被发现，因为**cycle-75 之前按模块抽题根本抽不到 gwy 的题**（module 全是「行测」）——修好模块细分后，抽题首次能命中该源，错字立刻暴露。**教训：「一直绿」有时是「根本没走到」的假象；修好一个上游缺口，会连带暴露被它掩盖的下游缺陷，这是正常现象而非回归。**

- **（C75-9 用户数据安全默认）**：`kgTrimWrongBook(list, NaN)` 原会 `kgNum(NaN)=0` → **清空整个错题本**（300 条用户数据）。改为三档语义：**非法/未提供 → 回退安全默认 300（绝不因脏入参清空）**；显式 0/负数 → 清空（与同项目 `ringTrim(x,0)` 口径对齐，消除「两个环形工具边界相反」的分歧）；正数 → 取整。**教训：任何会「删除用户数据」的函数，非法输入必须退化为安全默认，而不是退化为最激进的行为。**

- **（C75-10 percentile 的秩定义与 total 性）**：旧实现 `sorted[min(n-1, floor(p/100*n))]` 在 p95/n=100 时取到第 **96** 个（最近秩应为第 95 个），系统性偏高会让性能告警**更难触发**（p95 是 PERF-04 <300ms 的判据）；且 `p<0`/`NaN` 返回 `undefined` → JSON 里字段整个消失或变 null（实测 `{"p95":null}`），前端 `toFixed` 直接抛错。**修正为最近秩 `ceil(p/100*n)-1` + 夹取 + NaN→最小值。教训：分位数这类「统计口径」函数，秩定义必须写进注释并以边界值锁定（p95(1..100)=95、p95(1..20)=19）。**

- **（C75-11 多选题与空答案题进入单选题池·第二个「抽题池有效性」缺口）**：占位题过滤上线后，`§11 SRS 闭环` 仍间歇性失败（约 1/4 概率）。**根因不是测试写法，而是数据**：抽题链路假设「每题都是 A/B/C/D 单选」，而库里有两类题违反该假设——**多选题 405 道**（`answer='ABCD'/'ABD'/'AC'`，集中在常识判断 327 + 政治理论 75，是上海/江苏卷的真实多选题型）与**行测空答案约 995 道**。用户在多选/空答案题上只能点一个选项（`isCorrect = 'A' === 'ABCD'` 恒假），或在 `/api/check` 处直接拿到 `{error}`（无 correctAnswer），但错题本仍把多选记成「答错」→ **污染弱点画像与 SRS**。实测 40 次同模块抽题中 **42.5%** 命中这两类题。**修法**：新增第二道门 `is_single_choice`（答案恰为单字母 A-D **且**非占位），与 `is_placeholder` 并列物化；迁移合并为一次全表扫（两列同批收敛，各 ~7s 若分开则翻倍）。**索引必须两个**：`ix_q_pool_mod(module,is_placeholder,is_single_choice)` 服务按模块分支（**2.0ms**）、`ix_q_pool_all(is_placeholder,is_single_choice,id)` 服务无模块分支（**9.6ms**）——只有部分索引时无模块分支要逐行回表判第二列，**281.7ms（慢 29 倍）**。**教训：抽题池的「有效性」是多维的（内容存在 × 形态可作答），每加一维都要独立判据 + 独立索引 + 独立守卫；而「间歇性失败的测试」往往是数据缺陷的探针，不该用重试掩盖。**

- **（C75-12 adopt 判据不足导致跨 profile 串库·隔离被静默击穿）**：沙箱验证时发现沙箱 profile（`KG_DATA_DIR=~/.dsh/kaogong-sandbox`）启动后，`/api/status.dbPath` 指向**主力的用户库**。根因：`probePort` 的 adopt 判据只有 `j.app === 'dsh-kaogong'`——**应用名相同就够了**，于是不同数据根的两个实例互相 adopt。日志显示「server-adopt」一切正常，但**沙箱里所有读写都落在用户真实数据上**；所有隔离配置都对，唯独 adopt 那一行判据不足。修法补两维：① `dbPath` 的父目录必须 `resolve()` 等于本进程 `DATA_DIR`；② 版本必须一致（跨版本 adopt = 「装了新版却跑旧代码」的历史事故形态）。**教训：adopt 的判据必须足以证明「就是我要的那个实例」——「同一应用名」远不够，数据根/版本/代码代次都可以不同。这是 BL-TEST-06 数据根隔离的**第二道防线**：隔离目录配好了，adopt 一票就能把请求送回用户库。**

- **（C75-13 路由级错误返回 200·传输层与业务层口径分裂）**：`/api/pool/migration` 声明 GET，POST 时方法守卫**确实拒绝了**（返回 `{error:'方法不允许：…'}`），但响应构造处无条件 `finish(200, …)` → **HTTP 状态码仍是 200**。后果：`fetch().ok` / `curl -f` / 探活脚本 / CI 全把「方法误用」当成功；遥测按 `status >= 400` 计错误 → 方法误用**永久不可观测**。修法：新增 `statusFor(payload)` 把「方法不允许 → 405」「Unknown API → 404」映射进传输层；**业务错误仍 200**（未就绪/缺参数是「请求成功处理、结果为错误」，改 5xx 会破坏全部既有前端断言）。同步把 `HS13-02` 的「未知路径应 200」断言改为 404。**教训：状态码是「传输层 vs 业务层」的第一道契约——业务层拒绝了却回 200，等于对所有按状态码判定的消费者撒谎；这也让「错误可观测」这一条直接失效（遥测统计不到）。**

---

## cycle-76 事故与教训（v1.51.0 资源泄漏 + 统一错误体系）

- **（C76-1 图片流断连泄漏·「只处理 error 不处理 close」）**：四个图片端点（`/api/kg-img` / `naoku-img` / `tuxing-img` / `paper-img`）各自写着同一段 `createReadStream + on('error') + pipe(res)`——只处理「读流出错」，**未处理「客户端提前断开」**。而后者是常态（滚动/切视图/关面板时浏览器 abort 在途图片）。实测（1449MB 文件，客户端读 1 块即 abort）：**close 后仍读 299.44 MB，流未销毁**。修法收敛到 `shared/media.ts` 的 `pipeFileToResponse`（唯一实现）：`res.on('close')` + `res.on('error')` → **先 `pause()` 同步止血，再 `destroy()` 释放 fd**。**教训：① 流式响应的资源所有权在「响应」侧，不在「读流」侧——只在读流出错时清理是漏掉了 99% 的真实场景；② 四处各写一遍同一段 = 四个可能漏改的地方（本项目第 N 次同型教训）。**

- **（C76-2 修复本身失败两次·测量方法也是缺陷源）**：本条修复经历了 **三次错误诊断**才定位：① 首次测量用共享 `read` 计数器 → 两个请求串扰；② 第二次在 close 时刻快照 → 只测到「close 前」（pipe 背压让 close 前读得很少），**泄漏恰恰体现为 close 之后仍在读**；③ 第一版修复只 `destroy()` 不加 `pause()` → 实测无效（334MB vs 278MB）。最终正确口径 = **「close 时刻」与「close 后 500ms」两个快照的增量**。**教训：性能/资源类问题的「测量口径」本身就是设计的一部分——口径错了会得出「已修好」或「没修好」的错误结论；而且第一版修复失败时，要怀疑是修复不够还是测量不准，两者都可能。**

- **（C76-3 Worker 不 terminate·重建是可重复操作所以必然累积）**：重建 worker 收到 `done`/`failed`/`error` 只 `resolve`，从不 `w.terminate()`。worker 正常 `process.exit` 时线程会退，但**异常路径不会**。实测 5 个各持 32MB 的 worker：不 terminate 时 rss **+41MB 且不回落**；terminate 释放 22MB。重建是用户会反复做的操作（装题库后、换数据根后、按需摄入也会触发）→ 宿主进程内存单调上升。修法：所有终止路径统一走 `settle()`（`resolve` 后 `terminate`），并补「`await import` 期间已被取消」的竞态回收（否则刚创建的 worker 无人接管 = 泄漏）。**教训：任何「创建昂贵资源」的函数，必须有**唯一**出口负责释放；多个 `resolve` 点 = 多条可能绕过释放的路径（守卫因此断言「resolve 调用恰好一次」）。**

- **（C76-4 业务错误对监控不可见·度量口径假阴性第四次）**：业务错误（「统一池未就绪」等）**刻意返回 200**（否则破坏全部既有前端断言），而遥测只有 `errors = HTTP 状态码 >= 400` 这一维 → **用户反复撞到的错误在监控里恒 0**，白盒面板给该端点健康度满分，实际用户连一道题都刷不了。修法：遥测新增 `errorCodes` 维度（按码聚合 + `retryable`/`layer` 元数据 + 可重试码高频告警）。**教训：这是「度量口径假阴性」的第四次（㉖ 覆盖矩阵 / BL-UI-11 健康度 / BL-API-15 孤儿判据 / 本次）——共同形态是「维度选错，指标恒绿」。新增任何指标前先问：这个维度能变红吗？**

- **（C76-5 统一错误体系的零破坏迁移路径）**：全仓 **96 处** `{error:'中文串'}`，前端只能字符串匹配判种类（改文案 = 改行为）。但一次性改 96 处风险极大且会破坏全部既有断言。采用**只追加、不替换**：`errFields()` 只往响应里加 `code`/`retryable`/`hint`，`error` 文案一字不改 → 前端零改动可跑，可按需渐进迁移到 `code === 'POOL_NOT_READY'`；`readErrorCode()` 对未迁移端点做**保守推断**（只认语义明确的几个模式，认不出就留空，不瞎猜污染聚合）。**教训：大规模契约治理的正确路径是「加法式迁移」——先让新旧两种消费方式并存，再逐步收窄；一次性的破坏性替换会以「全部测试红」告终，然后被迫回滚。**

- **（C76-6 复杂度预算守卫逼出架构改进）**：本轮新增两个函数让 `http.ts` 从 180 到 **182**（守卫按「分支 + `function` 关键字」计数）。按项目纪律**不调预算，只拆代码** → 外提 `statusForPayload` 到 `server/httpSupport.ts`（纯函数、可单测、不必起 HTTP 服务），回到预算内。**注意**：第一次只是把函数从闭包内移到同文件顶层，分数反而 181→182（多了一个顶层 `function`）——**「外提」必须真的换文件，同文件内挪位置不减分**。**教训：复杂度预算的价值在于「逼你做出架构决定」；一旦为了过门而调高阈值，它就退化成一个数字装饰。**

- **（C76-7 守卫锚点跟随架构变更）**：外提 `statusForPayload` 后，两个既有守卫（`SEC-STATUS-01` / `ERR-01 状态码映射`）因锚定 `http.ts` 里的 `const statusFor` 而假红。**教训（教训④的第 N 次应用）：改文件结构必须同波次 grep 守卫锚点**；且新锚点应指向**纯函数所在文件**（可单测），而不是「调用点」（那仍然只是文本存在性断言）。

- **（C76-8 注释里的关键字会让变异守卫假绿）**：Worker 守卫原断言 `/\.terminate\(\)/`，而变异后代码里还留着注释「// MUTATED: no terminate」——**注释含 `terminate()` 就让守卫绿了**。修法：断言前**剥掉注释**（`.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/[^\n]*/g,'')`）。这是「守卫要测行为/真实调用，不测文本存在」的又一次实证（与 BL-SEC-03 的 `if(false)` 变异同族）。**教训：任何「源码文本断言」都必须先剥离注释，否则注释会伪装成实现。**

---

<!-- 以下从原 CLAUDE.md 迁移（2026-12-25 改名清洗）：纯历史事故，当前规则见 AGENTS.md -->

- **[v1.8 事故·白盒假阳性] 遥测路径口径与 manifest 不一致**：同源通道把 `mountPath+rel`（`/kaogong/api/graph`）记进遥测，而 `CAPABILITIES.endpoints` 声明的是 `/api/graph` → 能力对账永远匹配不上，43 个端点全被标「未声明」。**教训：凡「声明 vs 运行态」对账，两侧口径必须由同一常量派生，并以 smoke 断言固化**（现已有 `运行态端点路径口径与 manifest 一致`）。
- **[v1.8 事故·图谱不可读] 力学参数与原实现失衡**：原 `LINK=90 / REP=9000 / 向心 0.004` 在 V≈140 时弹簧与向心压过斥力 → 全图塌缩成中心一团、141 个标签 100% 重叠。**教训：力导向图的参数必须按节点数标定（用 `k=sqrt(area/V)` 而非魔数），且布局完成后必须 `fit()` 适配视口**（首帧 wrap 尺寸为 0 时按兜底值算的 fit 会在真实尺寸到达后重算）。
- **[v1.8 事故·永久 spinner] 重复点击同一导航项**：`setView` 无条件 `setData(null)`，但父 effect 依赖 `[channel, view, api, tick]`；重复点同一 tab 时 `view` 未变 → effect 不重跑 → data 永远 null → 卡在 spinner。**教训：任何「清空数据 + 依赖驱动重取」组合，必须有一个显式刷新令牌参与依赖**（本处 `tick`）。

- **[cycle-0 事故] `server.listen()` 的 EADDRINUSE 是异步 'error' 事件，`try/catch` 捕不到 → 未处理异常击杀 DSH 宿主进程。**任何 listen/bind 必须 Promise 化回传。（宿主崩溃代价极高，禁止回退。）
- UI 直接对 `/api/*` 手写契约曾大规模漂移（`q.answer` vs `q.correctAnswer`、`limit` vs `count`、POST check 传 id vs 传整题）。新增/改动端点**必须先改 manifest 声明，再 server 实现，最后 UI 消费**，并以 smoke 断言固化。
- guide/注册字段传字符串而契约要求函数 → 客户端渲染期抛错。照抄 sidebar-right 子系统文档的 shape，不臆测。
- 手动起测试 server 后忘记清理 → 插件装回时 adopt 到旧代码实例，误判"没生效"。热重载前先确认 `runtime.json.pid` 归属。
- app.asar 内模板文件外部 node/rg 读不了（PATH_RESTRICTED）；用 Host 文件工具或知识库检索替代。
- frontmatter/题号是中文键 + CRLF；解析器必须 `[^:]+` + CRLF 归一 + `#{2,3}` 兼容 h3 资料分析。
- **[R4 事故] `el(tag, null, ...)` 系统性崩溃**：JS 默认参数 `p={}` 只对 undefined 生效，显式 null 直达 `Object.entries(null)` 抛错——UI 7 处调用点使图谱/计划/可观测三视图全崩，而 smoke 全绿（服务端测不到浏览器渲染）。修复：`Object.entries(p||{})` 一行守卫 + smoke 静态断言（27/28）防回归。**教训：UI 工具函数必须 null 防御，浏览器级实测不可省略（T-004）。**
- 左栏面板图标**不要自己绑 click/selectPanel**：svg 根携带 `data-dsh-panel-entry=<panelId>`，shell 事件委托接管点击与选中态；main 面板仅选中时挂载（参考 skill-explorer 实测模式）。
- **[R6 事故] React `createElement` 小写 `onclick` 被静默吞掉**（非标准属性，React 不认也不报错）→ v1.2 起 tab 重试/外链按钮实际全部失效，浏览器实测才发现。client 半事件一律 `onClick` 驼峰。
- **[v1.4 架构决策] 界面必须在宿主里**：主通道 = `ctx.webServer.register({kind:'prefix',path:'/kaogong'})` 同源路由 + client 原生 React 面板（同源 fetch）；独立端口 :8400 降级为兜底（Electron/挂载失败）。webServer 是懒到达服务：`ctx.get('webServer')` + `ctx.on('webServer', …)` 双保险。重复 (kind,path) 注册抛错 → catch 后受控降级，不击杀宿主。
- **[R7 事故] 模块级 runtime 跨 fiber 重挂载持久**：热重载时新代 apply 早于旧代 cleanup 运行——旧 cleanup 经共享 `runtime.unmount` 误卸新挂载（路由 404）；且新代若读共享 `runtime.mounted` 会跳过挂载。修复：本代资源（unmount/server/adopted）一律闭包局部变量，cleanup 只清自己那代；重复注册抛错 → 600ms 重试一次（等旧 cleanup 落地）。**教训：任何「模块级可变状态 + effect cleanup」组合都是热重载竞态源。**
- **[R9 事故·宿主 GUI 白屏] v1.4 把含 `useState` 的 Native 子视图当普通函数直调**（`data.kind==='practice' && NativePractice({...})`）——直调时子的 hook 记到父链上，视图切换使父 hook 数跨渲染变化 → React `Rendered more hooks than during the previous render` → **整个 GUI 崩溃**（用户感知"宿主崩溃"）。修复（v1.5）：子视图一律真组件化 `React.createElement(Comp, props)` + key 含刷新令牌保证干净重挂载；外层 ErrorBoundary 防渲染期崩溃扩散。**回归**：`npm run test:render`（真实 React 18 + 真实 client.js 集成 7 断言，dev 依赖在 `../_kgtest/node_modules`，不进运行时零依赖面）+ smoke 静态守卫（禁直调/须挂载/须有边界）。
- **[R8 加固] 独立端口畸形请求防线**：`buildHttpServer` 回调整体 try→400 + `server.on('clientError')` 兜底（独立端口无宿主 webServer 的 400 兜底；Node 24 实测内置兜底，此防线为版本兼容纵深）。
- **[兼容性声明] guardian 曾报「dsh-kaogong 未声明 DSH 版本范围；兼容性未知」**→ 兼容闸门无法保护/隔离本插件。v1.5 补 `peerDependencies{'@deepseek-ai/dsh':'>=0.2.0-rc.2 <0.4.0-0'}` + `engines.dsh` + `dsh.compatibility.dshReleases`（照 dsh-context/dsh-ops 实测模式）。**插件必须声明版本范围，否则闸门形同虚设。**
- **[R10 事故] `ctx.get('webServer')` 首启拿不到 → 同源路由静默 404**：webServer 晚于本 fiber 激活，且 `ctx.on('webServer')` 不是事件永不触发。**正解 `ctx.inject(['webServer'], cb)`**：服务就绪后才运行，变化时框架先跑其 disposer 再重跑——disposer 生命周期归框架，天然无跨代竞态。（沙箱首启才暴露；主力热重载路径曾掩盖此 bug。）
- **[R11 事故·Client 半从未加载] 裸 ESM `export` → `SyntaxError: Unexpected token 'export'`**：宿主 Web 组合加载器要求 **combo factory 格式**（`window.__ModuleLoader__.load({id, factory(require){... return {inject, apply}}})`），不是 ESM。此前「插件已加载」日志全部来自 Host 半，Client 半一直没进 GUI（compat_guardian 早写「加载失败的插件条目：kaogong」= 就是这个）。两处必守：① 无顶层 `export`；② factory 必须 `return {inject, apply}`（缺失 → "invalid plugin, expect function or object with apply, received undefined"）。样式注入也别依赖 `styles` 全局（combo 环境可能无），用 `typeof styles !== 'undefined'` + `<style>` 兜底。
- **[R11b] `dsh.client.inject` 只能声明 boot 图里真实存在的包**：声明不存在的包（如 `@deepseek-ai/dsh-client-ui-slots`——slots 由内核/sidebar-right 内部提供）会让条目**永不激活**且宿主只报 `1 entry did not activate`。查法：浏览器 `window.__DSH_BOOT__.entries` 里逐个核对。
- **[R12 事故] 视图 prop 形状不匹配 → ErrorBoundary 降级**：`h(NativeGraphView, { data })` 传整包而组件解构 `const {metrics} = props.data`（期望已解包的 g 对象）→ `Cannot read properties of undefined (reading 'V')`。**教训：ErrorBoundary 只保证「不白屏宿主」，面板自身正确性必须靠测试**——render.test 现已 mock 全端点真实形状 + 每次视图切换断言不得出现 `role="alert"`；并用变异测试验证（回退该 bug 测试必须失败）。

## cycle-13 事故与教训（v1.9.0）
- **① 复杂度超预算的拆法已成惯例**：`createGraphEngine` 单函数复杂度 260 > 预算 180（W1），W2b 又加回来到 217（W3 再拆）。**模式固定：「只读纯函数外提 + 闭包值同名参数穿线，写引擎原语状态的函数留闭包」**——读取语义「调用时刻实参 ≡ 调用时刻闭包值」，函数体逐字节等价；允许的写入面只有节点/canvas 等堆上共享对象属性。落点：`graph-physics.ts`（物理/渲染/查询原语）、`graph-transition.ts`（过渡动画插值+视口查询+键盘命令纯表+视图过滤态合并）、`graph-canvas.ts`（画布装配原语：测量/尺寸/光标/小地图绑定）。复用此模式，不要发明新拆法。
- **② 先 tsc 的 npm scripts 必须接 bundler**：test/render 脚本若只跑 `tsc`，会把 `dist/client/client.js` 从合并后的 combo **重写回裸 ESM** → 宿主加载器拒绝（R11 形态复发）。W1 实证 smoke 曾 132/144。**规矩：任何新增 npm script 只要产出 dist，就必须 `tsc && node scripts/bundle-client.mjs` 全链。**
- **③ 多工人并行禁跑 build/smoke/render**：dist 会被互相覆盖、测试端口段会冲突。并行自检**只用 `npx tsc --noEmit`**（只读、无产物、无端口）；build 与全量测试留给收口工人独占跑。
- **④ nav 锚点测试必须跟导航重构同步**：W2a 把「刷题/图形推理/深度题库/申论」收敛进专题枢纽分区后，render.test 里 3 处按旧一级导航锚定的断言直接 throw（找到按钮即失败）。**教训：改导航结构必须同一波次改 render 锚点——组件内 tab 用 `data-kg-hub-tab` 属性锚定（非路由），经枢纽触达的视图断言要走「点导航 → 点分区 tab」两步。**
- **⑤（测试基建）smoke 快照门测试的 keep-alive 竞态**：同步重建 1683 套卷索引会阻塞事件循环 ~10s，超过 Node http 默认 keepAliveTimeout(5s)，其后的 fetch 复用已被服务端关闭的连接 → `ECONNRESET` 裸崩。**规矩：长阻塞操作放在 HTTP 断言之后、且其后不再有 fetch；动 `data/.paper-index.json` 必须测前备份、finally 还原。**
- **⑥（测试基建）eval-runner 并行预热 test∥build 的裸 ESM 窗口**：anic eval-runner 会把 test/lint/build 作为并行 detached 子进程跑（Amdahl 加速），build 的 tsc 步先把 `dist/client/client.js` 重写为裸 ESM、bundler 合并前若被 smoke 读取 → 静态守卫假红（ErrorBoundary/图谱文本全在未合并模块里，实测 163/164）。**双层防线已固化**：① bundler 产物**原子写**（tmp+rename，读者只见完整文件）；② smoke 开头 **0a combo 完整性自愈**——判据用「行首 `import `」（裸 ESM 必有、合并 combo 必无；**不能用 combo 头文本判据，entry 源码本身就含 `window.__ModuleLoader__.load({`**），检出即现场重跑 bundler。规矩：凡读合并产物的测试，开头都要做产物形态自检而非假设上游时序。

## cycle-14 事故与教训（v1.9.1）
- **⑦（性能）索引分块预热必须带代际令牌**：`prewarmPaperIndex` 分块构建期间若请求抢先触发同步 `buildPaperIndex`，两路并发扫盘互相争抢 → 首查实测 31.5s（比纯同步基线还差）。**修法：`prewarmRun` 代际令牌——同步路径一经启动即自增，预热批次检测到换代立即退出**。同时记住：预热是「尽力而为」，请求路径永远有同步兜底；smoke harness 必须传 `prewarm:false`（否则预热把缓存热好，R-P-03 的快照耗时断言失真）。本机实测冷同步重建 ~30s（1683 文件 × Windows Defender 实时扫描开销），快照命中后二查 10ms。

## cycle-15 事故与教训（v1.10.0）
- **⑧（测试基建）smoke 运行时断言必须放在 §12 崩溃安全之前**：§12 为了测端口降级会 `server.close()` 主测试实例，此后 `B`（8495）连接一律 ECONNREFUSED **裸崩**（uncaught fetch failed）。本 cycle 的 /api/memory 运行时段最初放在文件尾，实测崩在 MEM-01。**规矩：凡新端点运行时断言，插到「§11 之后、§12 之前」；文件尾只允许纯静态/源码级守卫。**
- **⑨（combo 单作用域）新增顶层名必须全局唯一**：环形布局 `graphCircularLayout`（transition）、粒子边集 `KG_FLOW_RELS`（physics）、布局序列 `KG_LAYOUTS/KG_LAYOUT_LABEL/kgNextLayout`（graph-view）、记忆 `kgMemAgo/useKgMem/KgMemBanner`（study-view）、白盒 `ObsQuantLadder/ObsLifeRing/ObsScatter/supDigits`（obs-view）——本轮刻意走「模块前缀」纪律（graph 系 graph*/KG_*、study 系 kg*/Kg*、obs 系 Obs*/sup*），bundler 重名防御只兜底不豁免。**规矩：新增 client 顶层名 = 前缀 + 语义，禁止裸词（`layout`、`banner` 这种撞名即 SyntaxError）。**
- **⑩（hub 常驻视图的重入断言）**：专题枢纽六分区「懒挂载+常驻，切换不重挂」——render 测试里 practice/tuxing/deepbank 一旦被 N-02 进入过，后续断言面对的是**旧组件状态**（横幅不会因 `__kgMemStore` 后置变化重现）。**修法：记忆 mock 仓库在 fetch mock 定义后立即置位（所有挂载可见）；重入断言前先「← 模块」回选择页（题目页没有横幅——横幅只挂模块选择/未抽题态）。**带 `initialModule` 的专题直入不弹横幅是**有意设计**（显式意图优先于记忆）。
- **⑪（记忆域设计取舍）**：记忆存 **progress.memory[kind]** 而非 localStorage——跟随 `?ws=` 命名空间天然隔离、跨设备（同工作区）一致、且复用既有 saveProgress 原子写；题目**整对象入记忆**（≤8KB 校验）保证「跳回原题」字面成立（SRS 抽题是随机的，靠 kind+重抽无法复现原题）。12-kind LRU 防历史 kind 残留膨胀；kind 白名单防键污染/原型链。

## cycle-16 事故与教训（v1.11.0 一键式题库管理 + 发布）
- **⑫（发布根本问题）npm 包不含题库数据**：16 仓库合计 ~2.2GB 且各有上游版权，绝不能随包分发；原 `REPO_ROOT=上级目录` 是开发态假设，安装态下数据全缺。解法=**数据根四级解析**（env `KG_REPOS_DIR` > `data/repos-config.json` > 开发态上级（含任一登记仓库才识别）> `data/repos` 托管默认）+ 题库管理面板一键克隆。**凡「路径」进运行期，一律做成可配置事实源，禁止模块加载期硬编码位置。**
- **⑬（动态根的重建模式）**：数据根变更不能散落改七个域文件的闭包捕获——采用**域工厂重建**：`buildDomains(root)` 集中装配（各域 makeXxxApi 签名零改动），`rebuildDomains()` 换根 + 三级缓存失效（resetPaperIndex / resetNaoku / graphCache 归零），安装/删除/换根全部走 `onRootChanged` 回调。**新增跨域共享可变前提时，先答「谁持有、谁重建、谁失效」三问再动手。**
- **⑭（spawn 崩溃安全同族）**：git 子进程的 `proc.on('error')`（git 不存在/权限）与 `close` 非零码都必须收敛为 job failed——与 cycle-0 的 listen EADDRINUSE 同族教训：**一切外部异步错误必须挂回受控 Promise/状态，绝不 uncaughtException 击杀宿主**。另 `GIT_TERMINAL_PROMPT=0` 防 git 在无 TTY 环境弹凭据提示永久挂起。
- **⑮（发布卫生）**：`data/.naoku.db`（147MB，GitHub 单文件 100MB 红线）与 progress/runtime/lifecycle 曾入 git 跟踪——发布前 `git rm --cached` + gitignore + **独立干净快照目录**（_publish-kaogong，无 data/.dsh/.cycles/.git）初始化发布仓。npm pack 311KB 是「包卫生」的机器证据。教训：**运行时产物从第一天就 gitignore；发布走干净快照，不在开发仓打 tag 直推。**
- **⑯（异步路由改造检查单）**：`handleApi` 变异步必须同步改**全部调用点**（同源 attachWebRoute + 独立端口 buildHttpServer 两处 `req.on('end')` 都要 async+await），并保留 try/catch 收敛 500。tsc 全绿 + smoke 全绿才算改完。
- **⑰（面板元数据单一事实源）**：「关于本项目」卡的 GitHub/Release/Issue/npm 链接存 `SELF_META`（manifest），server `/api/repos` 透出 `self`，UI 只消费不硬编码；version 引用 `CAPABILITIES.plugin.version` 而非第二处字面量（版本三锚点守卫只认一处）。
- **⑱（沙箱模拟安装态）**：验证「npm 安装后无数据」的正确方法 = 沙箱带 `KG_REPOS_DIR=空目录` 启动（present=0/requiredMissing=3），再走真实一键克隆→功能即时恢复（/api/method 从「参考文件未找到」变真实全文）→pull/browse/remove 全链路。**环境性缺陷用「干净环境复现 + 修复后同环境回归」闭环，不在开发态环境自欺。**

## cycle-17 事故与教训（v1.12.0 隔离与显示修复 + 市场合规）
- **⑲（R20 缓存维度教训）**：图谱缓存全局单槽但响应内嵌 per-ws 的 `progress` → A 项目访问后 B 项目在 TTL 内读到 A 的进度（跨项目污染，用户可感知「我的数据怎么是别人的」）。修法 `Map<wsKey,slot>` + LRU 24。**规矩：给响应加缓存前，先列出响应的全部可变输入维度（ws/root/参数），缓存键必须覆盖其中「租户级」维度。**守卫=smoke R-P-06 静态断言 + 双 ws 运行时实证（X.day=7/Y.day=1）。
- **⑳（R21 windowsHide）**：`spawn('git')` 在 Windows 默认给子进程分配控制台——题库每次 clone/pull/探测都闪黑窗。宿主 GUI 插件的一切子进程 spawn 必须 `windowsHide:true`（probeGit 也不例外）。
- **㉑（R22 工具输出陈旧）**：`kaogong_launch` 手写「7 视图」模板，实际 15 视图——声明与呈现漂移。**面向模型/用户的文案也从事实源渲染**：views/tools/endpoints 计数取 `/api/capabilities`，repoRoot/pid 取 `/api/status`，数据就绪取 `/api/repos`。这是「声明 vs 运行态同源」纪律（v1.8 遥测事故）在呈现层的推论。
- **㉒（市场 peer 预发布陷阱）**：`>=0.2.0-rc.2 <0.4.0-0` 看似宽，node-semver 规则下**静默排除所有 rc**（预发布只匹配同 tuple 且带预发布标签的比较符）→ 用户装 rc 版宿主 ERESOLVE。修法：每段带预发布分支 `|| >=0.2.1-rc.0 <0.3.0-0 ||`。awesome-dsh-plugin 贡献规范明文要求，CI 检查 `dsh.bundle` 声明（只声明 `dsh.client` 不可安装是最常见被拒原因）。
- **㉓（GitHub 推送通道）**：Windows 上 HTTPS 443 直连 github.com 会被重置（`Recv failure: Connection was reset`），SSH 22 端口稳定——发布仓 remote 一律 SSH（`git@github.com:…`）；Contents API 兜底适合单文件热修（注意 API 提交与本地分支会分叉，推送前先 `fetch + rebase origin/main`）。
  - **2026-12-30 补记（BL-DATA-12）**：这条适用于**开发推送**，不适用于插件匿名 `git clone/pull`。彼时本机实测 `github.com:443` TCP 21.038s 超时、API HTTPS 0.534–2.101s 可用，实际 HTTPS ls-remote 1.67s；隔离 `git fetch` 曾约 23s 后成功，tiny repo 的 HTTPS clone 直连约 11.4s、显式 gh-proxy HTTPS 约 3.5s。Git 用户全局 `http.sslverify=false` 与失效代理会放大风险，不能当项目默认。题库下载使用独立 HTTPS runner、保留系统信任、超时/重试与可解释错误；不把本机样本推导成全部上游永远使用同一入口。详见研究 66。

## cycle-18 契约与教训（v1.13.0 花生十三体系方法论适配库 + 统一题库管理）
- **㉔（语料一律走「题库管理」，禁止内置旁路）**：方法论语料曾先被做成「随 npm 包分发（assets/huasheng13）」，被用户明确否决——**本插件不内置任何题库/语料数据**，一切数据由「📦 题库管理」统一下载到数据根。语料位 = `<数据根>/huasheng13/{references,examples}`（上游 `WangJunqing-coder/huasheng13-skill`，336KB，`REPOS_META.huasheng13` tier=required）。判据守卫：smoke 断言 `assets/` 下不得存在 huasheng13、`package.json files` 不得列语料。**凡「某类数据要不要进包」的问题，答案恒为「不进」，否则更新/卸载语义分裂。**
- **㉕（HUASHENG13_META 是目录单一事实源）**：六模块/策略层/示例 + `root`（相对数据根）+ `dims`（维度适用性）全部只在此登记；adapter 解析、server 端点、UI 渲染三方消费。**新增语料四步**：放文件到数据根 → 登记 META → 索引快照 fixtureHash 自动失效 → 加 smoke 断言。
- **㉖（R23 覆盖矩阵假阴性）**：早期统一按「文档/表格/公式/示例」四维打分，致常识判断 0.33、申论 0.67——**这两个模块本来就不考公式**。修法 `dims:{formula,table,example}` 按模块声明适用维度，不适用维度**不进分母、不产生 gap 文案**。教训：**度量口径必须先问「这个维度对该对象是否成立」，否则面板会对健康模块持续告警**（与 v1.8 遥测假阳性同族）。`yanyu 0.889` 是真实缺口，如实保留不凑绿。
- **㉗（R24 影子端点污染遥测对账）**：任何未声明路径被 `recordRequest` 记成运行态端点后会永久驻留成「影子端点」，让 `/api/capabilities` 对账与 smoke 口径守卫误判。修法：`isDeclaredEndpoint()` 派生自 CAPABILITIES，未声明路径只进 `__unmatched__` 聚合桶（另开 `telemetry.unmatched` 保留可观测余量）。教训：**测试里靠「调整断言顺序」规避污染 = 掩盖而非根治**；顺序可以掩盖，机制才能保证。
- **㉘（R25 陈旧文案是用户可见缺陷）**：架构变更后「合计约 363MB」「方法论无需安装」「内置语料」「15 仓库」「4 个 AI 工具」等表述残留——白盒面板与工具输出会把它当真。**规矩：任何架构变更必须同一波次全仓 grep 检查文案（含 manifest 内的中文 desc/lifecycle），并把体积类数字改成「由事实源动态渲染」而非写死。**
- **㉙（R26 拆分脚本禁做括号平衡推断）**：把 markdown 链外提时用「朴素花括号计数」定位函数边界，被正则字面量里的 `{}`（`/{1,6}/`、`/[.*+?^${}()|[\]\\]/`）骗过 → 函数被截断、源文件语法损坏。**规矩：拆分脚本必须以「顶层声明行号」为切点（列 0 的 `function`/`const` 行），禁止用括号/引号平衡推断；重构前先确认可恢复路径（本次靠 `dist/` 上一版产物无损恢复，且 `strict:false` + `removeComments:false` 让产物可回填）。**
- **㉚（R27 编辑器的 EOL 会污染历史）**：Windows 上 `open(p,'w')` 把 LF 文件写成 CRLF，导致 `manifest.ts` 整文件 1644 行「全改」。**规矩：脚本改文件用 `newline=''`/二进制模式保持原 EOL；提交前用 `git diff --numstat` 查「整文件改写」型异常（增删都接近文件总行数即 EOL 翻转）。**
- **㉛（入口纪律·用户明确要求）**：方法论**不设独立一级导航**，入口 = 「🎯 专题 → 📖 方法论」分区（`data-kg-hub-tab=method`），该分区内主视图即花生十三体系（`data-kg-hs13-root`）；原 kaogong-skill 十主题降为默认折叠「另见」区。**新增业务视图一律先问「该不该进一级导航」，本插件倾向收敛进专题枢纽**；render 断言按属性锚定（`data-kg-hs13-tab` / `data-kg-hub-tab`），禁按文本匹配（「花生十三体系」与「方法论」标签会撞名）。
- **㉜（检索噪声的正确处理）**：中文 bigram 下任何中文串都会产生命中，实测**噪声分数反而高于真实短查询**（「数量」1.68 vs「不存在的词」4.79）→ 阈值过滤会误杀真实查询。正解 = **只裁尾**（`score < max(1.0, top×0.15)` 且**永留首条**）+ 三档 `confidence`/`phraseHit` 提示，**低置信度结果不丢弃**。教训：**给「相关性」建模前先实测分数分布，别用直觉阈值。**
- **㉝（R28 打包卫生：声明的文件必须在包里）**：awesome-dsh-plugin 维护者实测 tarball 发现 `cordis.patch.yml` **不在** 1.11.0/1.12.0/1.13.0 的 npm 包里，而 `package.json` 的 `dsh.bundle.patch` 指向它 —— 按市场条目 npm 安装会拿到**缺 patch 的 bundle**（装了等于没装）。根因：`files` 白名单漏列。修法：把 `cordis.patch.yml` 与随包模板 `data/study-plan.md` 加入 `files`，并加 `prepare` 脚本让**源码安装**也能构建（此前只有 `prepack`，且 `.gitignore` 排除 `dist/` → GitHub 装法不可用）。**机器守卫（R28 族）**：smoke 直接跑 `npm pack --dry-run --json --ignore-scripts` 核对「声明 → 实体」零断链，并**反向**断言「语料/本地调试 overlay 不得入包」（`cordis.local.yml` 含绝对路径，入包会污染他人环境）。**规矩：凡 `package.json` 里被其他字段引用的文件（patch/模板/icon），一律同时进 `files` 并以 pack 实测断言守卫；「声明 vs 实体」必须同源可核——扩展名换了，v1.8 白盒假阳性的同一条纪律仍然成立。**

## cycle-19 事故与教训（v1.14.0 研究文档体系 + 白盒量化增强）
- **㉞（对账假漂移第三例·UI 壳混入对账）**：沙箱旅程实测 `/api/capabilities.reconciliation.missingProducers=["/"]`——同源通道把 UI 页面壳（rel="/"）记进遥测端点表，被「消费 ∧ ¬声明」判成漂移。与 v1.8 遥测口径、cycle-18 影子端点同族。根修双层：`isDeclaredEndpoint` 排除 `/` 与 `/index.html`；`/api/capabilities` 对账消费集再过滤壳路径与 `__unmatched__` 桶。守卫=smoke R-OBS-03。**教训：遥测「记什么」与「对账什么」是两个口径——前者可宽（观测余量），后者必须严（判定语义）；漏斗每一层都要显式声明自己过滤什么。**
- **㉟（工具输出标记行）**：六工具输出统一尾部 `kgMarkTail` 标记行（`[kaogong vX.Y.Z · 服务:up|down · ws:<ns>]`，dsh-ops host-contract 卡片模式）——版本锚/服务态/隔离键三要素让「数据来自哪代服务」一眼可辨，是㉑「呈现层同源」纪律的推论。守卫=smoke R-OUT-01/02（tail 调用数 ≥ 工具注册数）。
- **㊱（生命周期量化口径）**：lifecycle.jsonl 只记事件时间戳，无显式 duration——`cumMs` 用「阶段 at − 进程首事件 ts」计算（自启动累计耗时），`bootMs` 用「最近 server-listen − 首事件」；字段可选缺失即 UI 徽章降级，绝不臆造 0 值。**教训：给既有数据「补量化」时先声明口径（从什么基准起算），面板数字才可解释。**
- **㊲（文档引用也是声明·断言也要对准事实）**：smoke RDOC 抽验文档引用的代码符号（R14 事实基座）；R-GRAPH-01 首跑失败因断言字符串与实际函数签名不符——**断言与源码签名漂移和「文档与代码漂移」同罪**，守卫自己也要被验证。
- **㊳（npm publish 的 cwd 陷阱）**：`npm publish` 在错误 cwd（如宿主 profile 根）执行会读到别的 package.json（version 无 version 字段 → semver.parse(null).prerelease 抛 TypeError）。修法：发布脚本显式 `process.chdir(发布仓根)` 再 spawn npm。**教训：子进程工具的「当前目录」是隐式参数，必须显式固定并写进脚本，不能依赖调用环境的 cwd。**
- **㊴（研究文档落地纪律）**：docs/research/ 每篇五段式（数学定义→代码落地文件:行号→中文场景启发→工程价值→可运行验证）；「只写有落地的」是硬门槛——smoke RDOC-01/02 守卫存在性与引用真实性，杜绝空谈型文档。

## cycle-20 P0 事故（v1.14.0 后热修：R11 第三次复发）
- **㊵（门禁裸 tsc 覆写 combo → 插件启动失败/宿主崩溃）**：cycle-19 收口时 `gate-check --record` 的 G3 执行 `.cycles/config.yml` 里 `build_commands: ["npx tsc"]`，**绕过 npm scripts** 把 `dist/client/client.js` 从 combo factory 重写回裸 ESM（7 处行首 `import`）；主力 profile 是 `link:` 到开发仓，宿主下次启动（13:44）读到裸 ESM → 组合加载器 `SyntaxError: Unexpected token 'export'` → Client 半不激活（"插件启动失败"），异常未隔离时可能拖垮宿主。**这是 R11 的第三次复发（v1.4 裸 ESM、cycle-13 eval-runner 预热竞态、本次门禁），教训②「先 tsc 的 npm scripts 必须接 bundler」只覆盖了 npm scripts，没覆盖「任何直接调 tsc 的外部工具」。**
  **根治三层**：① `.cycles/config.yml` 的 `build_cmd`/`G3.build_commands` 全部改 `npm run build`（门禁不再裸 tsc），smoke `R11-GUARD-01` 静态守卫禁裸 tsc 回归；② 新增 `scripts/assert-combo.mjs` 产物形态硬守卫（行首 import/export + load 头 + return{inject,apply}），挂到 build/prepack/prepare/test/test:render/test:all 末尾与 `postbuild`——**只判不修，构建期发现污染必须响亮失败**；`prepare` 带 `--fix`（安装期可自愈）；③ smoke `R11-GUARD-02/03/04` 守卫「所有产出脚本接 bundler+守卫 / 守卫存在 / 当前 combo 形态」。
  **发布物影响面取证**：npm tarball `dsh-kaogong@1.14.0` 的 `dist/client/client.js` 行首 import=0（prepack/prepare 接了 bundler）——**已发布包是好的，无需回滚**；坏产物只在本地开发仓，link: 才让它进宿主。
  **规矩（写入硬性纪律）**：**凡「构建命令」写进任何配置（门禁/CI/Makefile/编辑器任务），必须与 package.json 的 npm scripts 同源，禁止复制裸编译命令**；宿主用 `link:` 的开发仓时，产物形态就是宿主启动的先验条件——构建污染 = 启动事故。`smoke.test.mjs` 的 `readClientBundle()` 自愈只保护测试读取窗口，不保护宿主启动窗口，两者不可互替。

## cycle-21 事故与教训（v1.16.0 数据安全 + 用户旅程修复）
- **㊽（R27 数据外置）**：市场/npm 升级=包目录整目录替换，包内用户数据（progress/repos-config/学习计划）必然丢失（issue #2 实证 0/16）。修法：用户数据根 `~/.dsh/kaogong/`（KG_DATA_DIR/DSH_HOME 感知）+ 启动时原子迁移（跨卷 cp 回退删源 / lifecycle 环形日志保留新根 / 失败绝不删源）+ `/api/data-location` 白盒。**规矩：新增写路径先答「升级替换包目录后它还在吗」；「可配置」≠「默认安全」，README 承诺必须与默认实现一致。**
- **㊾（R28b 图片三重丢失）**：练习链路无图三层根因——parseQuestions 剥 img / 材料块图未归属题 / 上游 2728 题选项即纯字母。修法：`kgimg://` 中立占位（落盘与挂载/端口无关，RichText 渲染时才改写为 `/api/kg-img?p=`）+ 材料图按「题块前最近有图材料段」偏移归属 + 诚实降级提示。**规矩：渲染层剥 HTML 必须先枚举业务标签语义；多级结构字段归属按「读取时刻引用关系」建模。**
- **㊿（迁移语义=搬家不是复制）**：跨卷 rename 失败走 cp 回退后忘删源 → 包内残留与白盒「包内无用户数据」矛盾（实测抓住）。且 dst 已存在时若只 skip 不收敛，半途迁移永久残留。**规矩：迁移必须收敛（同字面内容删源 / 目录逐文件补搬 / 环形日志特例显式声明）；迁移报告必须以「包内实际残留」为判据，不以「执行了动作」为判据。**
- **（补录统计隔离）**：历史补录（source=import）不进今日新刷/趋势/打卡（整批历史算今天=打卡造假），错题照常进 wrongBook 回炉；幂等靠 importedSigs 台账 + 批次撤销窗口 30。**规矩：两种时间语义（作答时刻 vs 录入时刻）的数据必须显式分桶，统计口径排除项要在端点响应里可观测（importedTotal）。**
- **（smoke 清理段跟随数据位置）**：progress 外置后 smoke 的清理段还指包内 data/progress → 测试残留永远清不掉、MEM-01 假红（本轮实证）。**规矩：改数据位置必须同波次 grep 所有「写路径引用点」（含测试清理段），不是只改生产代码。**

## cycle-20 事故与教训（v1.15.0 题库管理流程优化）
- **㊶（半成品死锁·用户无法自恢复）**：clone 中途失败会留下无 `.git` 的残目录，下次 install 命中「目录已存在但不是 git 仓库」保护逻辑 → 拒绝覆盖 → **用户既不能重装也不能用，只能手删目录**。修法：作业记录 `createdDir`（本次新建）+ `isHalfClone`（无 .git ∧ ≤2 项）双判据，失败时自动清理；用户既有非空数据目录仍受保护。**教训：任何「保护用户数据」的拒绝逻辑都必须配套一条「可自恢复路径」——否则保护变成了死锁。删除判据必须同时满足「本次新建」+「无 .git」+「近乎空」三条，缺一不可。**
- **㊷（名不副实的「一键」）**：旧 UI 把 3 个必选包做成 3 个按钮，且服务端并发上限 2 → 点第三个必被拒，用户体验割裂。修法：`/api/repos/install-batch` 服务端队列化（并发内自动补位，无定时器、靠作业 close 钩子推进）。**教训：「一键」不是文案，是「一次请求 + 队列 + 进度可见」三件事的合体；客户端逐个按钮 = 名不副实。**
- **㊸（失败原因随作业消失）**：`Map<key, job>` 完成即被新作业覆盖，用户看不到「上次为什么失败」。修法：归档环形 20（key/action/state/error/elapsedSec/logTail）。**教训：作业表只存「进行中」，完成态必须另存归档——运维视角的问题（「上次失败是什么」）在只存当前态的系统里永远无法回答。**
- **㊹（换根导致「数据凭空消失」）**：切数据根后已装仓库全部「消失」，用户不知道数据还在旧根。修法：切根时记录 `previousRoot` 快照 + 统计其仓库数，UI 明示「旧根仍有 N 个仓库（数据未删除）」+ 一键切回。**教训：任何「切换作用域」的操作都要回答「旧作用域的东西去哪了」——不回答就是制造恐慌。**
- **㊺（配置无校验=静默失效）**：root 可写任意路径、mirror 无 URL 校验 → 写错后全部功能静默降级，用户查不到原因。修法：绝对路径校验 + 可写探测 + http(s) 协议校验，非法一律不落盘。**教训：配置写入必须校验到「写下去能生效」，否则一次手误就变成无声的功能丧失。**
- **㊻（健康态被布尔吞掉）**：`present`/`isGit` 两个布尔让「装了但不可用」（空仓库/缺 .git/半成品）混在「已安装」里。修法：独立 `health` 词表（ok/empty/half-clone/no-git/absent）+ `lastCommitAt`。**教训：布尔字段表达不了状态机——多态状态必须用词表，且不可探测的量用 null（降级）而非 0（撒谎）。**
- **㊼（截断口径两侧各写一个数字）**：服务端截 300、UI 只渲染 120、文案写「前 120 项（共 X）」→ 用户看到自相矛盾的数字。修法：`total` 恒为真实总数、`truncated` 由「总数 > 返回数」派生、文案从服务端字段渲染。**教训：分页/截断的「共多少」只能有一个事实源；客户端不得二次裁剪后再自报数字。**

## cycle-24 客户端组件化契约（v1.19.0 TSX 重构）

- **目录分层**：`src/client/{client,ui-kit}.tsx`（entry+基建）+ `src/client/views/*.tsx`（7 视图组件层）+ `src/client/graph/*.ts`（图谱引擎纯逻辑族，零 JSX）。视图文件**禁止**放回 client/ 根。
- **TSX 编译配置**：tsconfig `jsx:"react"`（classic runtime → 产出 `React.createElement`）+ `include` 含 `**/*.tsx`。**禁止 `jsx:"react-jsx"`**（会产出行首 `import { jsx } from 'react/jsx-runtime'` → R11 第四次复发）。
- **React 引入纪律**：全组合唯一一份 `require('react')` 在 ui-kit.tsx 发生（bundle 内闭包可见）；所有 .tsx **禁止** `import React from 'react'`（verbatimModuleSyntax 保留 → 行首 import → assert-combo 响亮失败）。
- **bundler 子目录**：`bundle-client.mjs` 递归扫 `dist/client/**`，模块 id 为 posix 相对路径（`client/views/graph-view`）；相对导入 `./x.js`/`../graph/x.js` 经 `resolveSpec` 解析。新增子目录无需改 bundler，但**模块发现、拓扑序、重名防御三段对子目录均生效**。
- **注册表路由（P0-2）**：client.tsx 的 `VIEW_ROUTES` 是视图分发**唯一事实源**——每视图一行 `{ comp, key(t), props() }`；新增视图=一行登记，分发点只有 `routeEl` 一处。禁止回退到三元链分发（重复布尔排除串已消灭）。
- **取数下沉（P0-1）**：**全部视图自治 fetch**，父层不下发 data。窄 props 口径 `{ api, wsKey?, onGo?/onReload?, initial*? }`。组件内取数遵守：取数 useEffect 顶部声明；**早退 return（loading/err）必须放在全部 hooks 之后**（R9：hook 数跨渲染恒定）；派生计算对 null 态防御式读取。
- **Props 类型化**：每个组件声明 `interface XxxProps`；`api: (p: string, opts?: any) => Promise<any>` 是视图标准接口（R12 形状漂移的编译期防线）。
- **组件规范（smoke C24 守卫）**：client.tsx 必须含 `VIEW_ROUTES` 注册表 + `h(route.comp,` 单点挂载；client/ 根不得新增视图级 .tsx（views/ 之外只允许 entry+ui-kit）。

## cycle-24 事故与教训（v1.19.0 重构）
- **（C24-1 channel 守卫误删）**：改造 useEffect 时把 `if (!channel) return 加载态` 一起删了 → `channel.kind` null 崩溃进 ErrorBoundary，render.test 主面板断言抓住。**教训：删「父层取数 effect」时逐段核对同函数内其它早退守卫；render 测试是这类回归的唯一捕获面（smoke 静态守卫测不到）。**
- **（C24-2 早退在 hooks 前 = R9 自伤）**：obs-view 自治化后 loading 早退 return 放在两个 useMemo 之前 → `Rendered more hooks`。**教训：新增早退 return 前先数该函数下方还有几个 hook 调用；规则固化为「早退必须在最后一个 hook 之后」，写进组件规范。**
- **（C24-3 派生计算先于守卫执行）**：`ins.essay` 在 ins=null（loading 态）时被 useMemo 前的派生段解引用。**教训：取数下沉的组件，派生段一律 `insSafe` 式防御读取，不假设「守卫已兜住」。**
- **（C24-4 守卫断言锚定旧形态）**：smoke 三个断言锚定三元分发/`data.g` 旧文本 → 重构后假红。**教训：改架构形态时同波次 grep smoke/render 的形态锚点断言（教训④的推广：不止 nav 锚点，所有「形态守卫」都要跟）。


## cycle-22 事故与教训（v1.17.0 专题-判断推理图片全链路修复）



- **（同族链路修复必须全字段枚举·㊾ 半修复态复发）**：cycle-21 修复了 parseQuestions（练习链路）与题干 img_refs（深度题库），但**同一适配器内** options/analysis/reasoning/fastest/pitfalls/mother 六字段仍走旧 stripHtml → 专题-判断推理选项/解析继续无图（用户二报）。修法：naoku.ts `stripHtmlKeepImg`（neutralizeImages 先占位化再剥标签）全字段替换 + `/api/kg-img` 扩展名探测回退（DB 记 .webp 磁盘 .png）+ 客户端 OptionRow/深度题库选项行/模考选项行 RichText 出图。**规矩：修「剥 HTML」类缺陷时，先 grep 该文件全部 `<[^>]+>` 剥除调用点，逐一判定业务语义（img=必须占位保留），修复面按「字段」枚举而非按「链路」划分——同文件不留幸存者。**
- **（端点「实现+消费」齐备 ≠ 已声明）**：`/api/kg-img` v1.16.0 服务端已实现、RichText 已消费，但 manifest 漏登记 → 能力对账面板与 smoke 口径守卫看不到它（假漂移第三形态：不是路径口径、不是影子端点，是**漏声明**）。修法：manifest 补登记（consumers=practice/deepbank/topics）+ smoke SMOKE-IMG22-02 固化。**规矩：新增端点四步纪律（manifest→server→UI→smoke）中，manifest 是唯一事实源——「能跑通」不等于「已声明」，对账面板只认声明。**

## cycle-28 事故与教训（v1.24.0 材料泄露 + 专题四区）
- **（C28-材料段终止条件）**：`parseGroupMaterials` 原终止条件只看下一个 H2——浙江 2026 A 类卷「材料 1」后**无 H2**，段文本吞到文末（20000 字截断），把**后续全部题干 + `<details>` 答案解析**吞进组材料（用户报「44 题材料过度+答案出来了」）。修法：终止条件取「下一个 H2 ∪ 下一个题头（`### 第 N 题`）」更近者。**教训：凡「段边界」解析，终止集必须含同级标题、更深层标题、题头三类；只认同级=默认尾部无界。守卫 C28-01 固化。**
- **（C28-专题四区复用）**：专题刷题（practice）对齐模考四区没有新造组件——QwPaperMode 扩展 `mode:'practice'`（题目区=判分交互，材料/切换/答题卡三区同构）；practice 的抽题队列即「整卷」（同卷资料分析题组连续抽取）。**教训：新模式先问「与既有 mode 差异是什么」——practice 与 exam 只差判分态来源（selected/right/revealed 由宿主持有 vs answers[q.no]），容器层零分支。**
- **（C28-组归属引用链）**：位置扫描只能定「组起点」不能定「组终点」——浙江卷 MAT1（篇章材料，真实 44-45 两题）与 MAT2 间隔 60 题普通题，材料 1 被误划给 44-105。**引用链判据**：材料指纹（滑窗 2-4 字 n-gram top24，均匀贪心切分会把「良渚古城遗址」切成不相交块导致子词匹配失败）逐题匹配题干+解析（首题命中≥2 开组、后续≥1 维持、命中 0 断链）。双卷对照固化：篇章 2 题组、资料分析 5 题组均精确。**教训：文本段→对象的归属不能只看位置邻近，「内容引用」才是语义边界；指纹必须滑窗覆盖子词。**

## cycle-29 事故与教训（v1.26.0 工具展示契约 + 子图按需加载）
- **（C29-bundler 的 export 剥皮不认 `export async function`）**：外提 graph-subgraph.ts 引入 `export async function` 新形态，bundler 的 collectExports/topLevelDecls 正则只认 `function|class|const|let|var` → export 关键字漏剥进 combo → 终检「产物含行首 export」响亮失败（smoke 332/350 假红窗口）。**教训：基建（bundler/守卫）的形态识别白名单 = 它必须认识的所有语法形态；给基建喂新形态前先查它的正则认识不认识。终检守卫这次抓住了（响亮失败而非静默污染），验证了 assert-combo 存在的意义。**
- **（C29-展示契约纯函数纪律）**：presentCall/presentResult 是宿主反复调用的纯投影（live streaming + session-log replay 两路），必须 total（绝不抛错、只依赖入参）；异常一律 catch 收敛 undefined = 保留宿主兜底渲染。守卫 C29-02 固化。
- **（C29-子图引擎换源同构）**：子图模式不造第二套渲染——activeNodes/activeEdges 成为 createGraphEngine 唯一数据源，子图/全图同一装配路径（C28 教训「容器层零分支」的推广）。统计面板/图例保持全图口径（subData 不参与 metrics 计算），面包屑明示口径避免「数字对不上」的假漂移感知。
- **（C29-复杂度预算治理走固定拆法）**：graph-view.tsx 加子图逻辑后 216 > 180 → 外提 graph-subgraph.ts（fetch/normalize/derive 三纯函数，参数穿线）；http.ts 204 → 外提 graphQuery.ts（graphSnapshot 参数注入）。带回 Status: WARNING（无超预算文件）。复用 cycle-13 教训①的固定拆法，不发明新拆法。

## cycle-29 发布段教训（v1.26.0 发布链）
- **（C29-发布仓与开发仓历史分叉治理）**：发布走 _publish-kaogong 独立干净快照（⑮纪律），开发仓 master 含 147MB naoku.db 历史段（cycle-14 入库、cycle-16 已 rm --cached 但历史仍在）→ pre-receive 拒推。**修法：git-filter-repo --invert-paths 剔除三个数据文件（2.17s 全历史重写）**；开发仓完整历史推 dev-history 保档，GitHub main 只留发布仓的干净快照线（单提交一版本）。git filter-branch 在 niugit（2.56.0.windows.4.niugit）下 tempdir 机制全形态失败（`fatal: not a git repository`——cd 到 MSYS 归一 tempdir 后 git 发现机制失效），**不再尝试，直接用 git-filter-repo**。
- **（C29-npm publish 双通道验证）**：vault_run 注入 NPM_TOKEN 后 `npm publish` 成功（+ dsh-kaogong@1.26.0），但随后匿名 curl/npm view 查到 `latest: 1.15.0`（401 或 CDN 缓存陈值）≠ 发布失败——**必须带同一令牌通道复验**（vault_run npm view → latest: 1.26.0）。判定发布成败只用认证通道。

## cycle-30 事故与教训（v1.27.0 真题卷交互回归）
- **（C30-重构降级陷阱：换容器时交互语义静默丢失）**：cycle-27 把真题卷整卷浏览收敛进 QwPaperMode mode="browse" 只读态（interactive=false、onSelect=undefined），v1.17 前的答案选择交互在重构中被**静默降级**——smoke/render 全绿（守卫锚定的是「形态存在」不是「行为等价」），直到用户回归才暴露。**修法「自答对照」**：browse 选项可点记录自选（宿主 browseSel/browseReveal 双 useState）→ 主动「对照答案」揭示卷面 correctAnswer（绿/红判色 + 解析段展开）→ 重做入口；答题卡四态经 browseAnswers 同步。守卫 C30-01..05 + RENDER-PP-30 全旅程（点选→揭示→解析→重做）固化。**教训：重构「收敛只读视图」时必须对照旧实现枚举行为面（交互/数据/快捷键），行为回归测试（render 真点击断言）不能只测渲染形态；用户可感知的交互丢失与功能损坏同罪。**
- **（C30-卷面答案双源兜底）**：真题卷行测题答案在 `correctAnswer`（parseQuestion 从 `<details>` 提取），申论/个别卷在 `answer` 字段——消费方双源判定（correctAnswer 优先 + answer 字母形态兜底 `/^[A-D]$/`），数据形状差异在 UI 层防御。沙箱实证浙江 A 类卷 120/120 题带答案。

## cycle-30b 教训（v1.27.0 T-027/T-031 清偿）
- **（C30b-排程算法不造新轮子）**：智能排程弱度复用 SRS 同源模型 1/(rate+0.15)（教训⑤的推广：同一业务语义的权重公式全仓只有一个事实源）；积压放大 (1+backlogShare) 是正交修正项而非新模型。**确定性纪律**：无 Math.random/Date.now（同输入两次输出深相等，SMOKE-SCHED-02 运行时固化）；题量分配 softmax 守恒（Σsuggested=30，SMOKE-SCHED-04）——「分配类」算法必须有守恒断言，否则浮点漂移让 UI 数字自相矛盾。
- **（C30b-静态与动态解耦）**：排程不改动 30 天日历结构（阶段/天数是模板事实源 study-plan.md），只重排每日「训练侧重标注+建议题量」——静态计划与动态画像分离，可解释（primaryRate/backlog 全透出）可回退（不写盘，刷新即重算）。旧 SPA（ui/index.html）与原生视图共用 /api/plan/schedule（四步纪律 manifest→server→UI→smoke；UI 先落旧 SPA 兜底通道）。

## cycle-30 发布段教训（v1.27.0）
- **（C30-npm publish 成功后的 E404 误判）**：vault_run 首次 `npm publish` 实际成功，但认证通道 `npm view` 短暂返回 `latest: 1.26.0`（registry 副本传播延迟）→ 误判失败并重试 publish → 报 `You cannot publish over the previously published versions: 1.27.0` + 前一次重试报 `PUT 404`。**正确判定顺序：`cannot publish over` 是「已发布成功」的机器证据（409 语义）；404/陈值都可能是传播延迟。教训：发布成功判定 = ① `+ pkg@ver` 输出 ② 重试时出现 `cannot publish over` ③ 认证通道 view 复验（三者任一即成功，传播延迟等 30s+ 再验）。

## cycle-31 事故与教训（v1.28.0 解析省略 + T-028）
- **（C31-占位语义的适用范围）**：QwAnswerDims 的「提交作答后显示答案与解析」占位行本意是 practice 考试中防偷看，但旧条件 `(!revealed && !hasDims)` 只检查五维——真题卷题走平铺 analysis（hasPlain=true、dims 恒缺）→ 未对照时整段解析被占位吞掉（用户报「解析不能省略」）。**修法：占位仅当 `!hasPlain`（无任何可显示内容）时出现**；browse/single 是「看卷面答案」的场景，解析/参考答案未揭示也完整渲染，对照按钮只控制判色不控制内容隐藏。守卫 C31-01 + RENDER-PP-31（未对照态断言无占位行）。**教训：条件分支的语义边界要按「场景」枚举（practice 考试中≠browse 浏览），不能按「字段缺失」一刀切；共享组件的每条分支要逐 mode 推演。**
- **（C31-镜像回落的设计）**：T-028 落点不是「增量 git fetch」（用户场景是镜像不可用，不是仓库太大）——失败回落比断点续传更高频。落法：close 失败钩子检测 job.url 含镜像前缀 → 剥前缀直连重跑（startJob opts.direct 跳过 applyMirror 防二次包裹——**回落通道必须显式绕过自动包装，否则回落 URL 又被拼回镜像**）；retriedFrom 防环（直连失败不无限重试）；日志留 [auto-retry] 行让作业历史可追溯完整链路。

## cycle-32 教训（v1.29.0 真题卷三模式）
- **（C32-三模式复用既有域，零新端点）**：答题模式=exam 域三端点原样复用（start 剥答案防作弊/submit 服务端判分），学习模式=practice 同构（选中即揭示三态宿主持有），全卷模式=browse 自答对照——三种模式全部由既有域组合，零新端点零新判分器（C28 教训「容器层零分支」的推广）。模式间状态独立（answerSel vs learnSel vs browseSel 各自 useState），换卷统一重置。
- **（C32-主观题降级防死路）**：学习模式遇申论形态题（无选项）诚实降级「不支持在线判分」，但**降级提示旁必须给「跳过此题 →」按钮**——render 旅程实测暴露死路（用户卡在主观题无法推进）。教训：任何「诚实降级」都要回答「用户下一步怎么走」，降级≠死路。

## cycle-32b 教训（v1.29.1 学习模式防偷看）
- **（C32b-修复本身的二阶影响面）**：cycle-31 修「browse 解析省略」时把占位条件放宽为 `!hasPlain`——修复了浏览场景却**误伤了 practice/learn 的防偷看语义**（未作答解析提前可见，用户报「学习模式的解析要答题之后才能显示」）。修法：QwAnswerDims 增加 `hideBeforeAnswer` prop 按 mode 分流（practice/exam=作答场景未揭示占位；browse/single=浏览场景始终显示）。**教训：改共享组件的「显示/隐藏」条件时必须枚举全部消费 mode 的语义（browse=看答案 vs practice=考答案 vs learn=学答案），一个条件修一个场景可能同时破坏另一个场景——修复后的回归测试要覆盖「所有 mode × 所有 reveal 态」矩阵（RENDER-PP-31 browse 完整显示 + PP-31b learn 未作答隐藏 + PP-30 判分后显示，三态矩阵固化）。

## cycle-33 教训（v1.30.0 issue#3 补录可用性 + 错题本工作台）
- **（C33-「功能存在」≠「功能可用」：环境矩阵验证缺失）**：issue#3 补录搜索两条通道在真实用户环境双双失效——①naoku DB 由 GongkaoNaoku 的 Python 合并脚本生成，只装真题库的用户恒缺；②目录兜底用 getRandomQuestions 随机抽 12 题再过滤关键词（511 文件随机抽 12 → 命中率≈0）。harness 测试全绿（mock DB 就绪）掩盖了「只装真题库」主流配置的不可用——**issue 关闭前必须跑真实环境矩阵（教训⑱在 issue 验证环节的强制化）**。修法：第三通道真题卷全文扫描（buildPaperIndex 快照 + loadPaper 逐卷 18ms + 年份倒序限量 80 卷早停 + paperId/year/no 溯源元数据），547ms 命中浙江卷实证。
- **（C33-随机抽样不能当搜索兜底）**：`getRandomQuestions` 是抽题器不是搜索器——「随机抽 N 条再按关键词过滤」的兜底在数据集大于 N 时命中率趋近于零。兜底通道必须真的是搜索（全文扫描/索引查询），并写明性能上界（80 卷 × 18ms ≈ 1.4s 早停实测 0.5s）。
- **（C33-错题本=复习工作台不是展示柜）**：错题本页面只有统计+列表（45 行）——用户收「错题已进错题本」后回错题本却无处可去。重写为工作台：模块/状态筛选 + SRS 回炉入口（跳 practice）+ 内嵌补录卡（复用 KgHistoryImport）+ 条目展开全文 + 📥 纸质补录来源标签。

## cycle-34 事实基线（v1.30.0 研究评估 · 统一存储 + 模型自选 + 图推形态实测修正）

- **（统一身份层已存在·勿再误判「无统一数据层」）**：`data/.naoku.db` 已实现跨源身份——`questions.qid` 27506 全唯一 + `appearances` 58890 条（`qid`→`fp` 指纹+paper/region/year/seq/path），与 xingcezhenti 58890 题完全对应，**join 命中率 100%**，1204 个 qid 跨卷复用。真正的缺口是**统一检索层/统一索引层**（三通道各搜各的，不通过 qid 串联）。**规矩：凡「是否已有 X 层」的判断，先查 `.naoku.db` schema 与实查统计，不要从架构印象推断。**
- **（图推形态实测·推翻旧判断）**：真题卷图推**不是**「段落大图」——`国考/2026/行测-副省级.md` 135 题中 17 题带图，图片归属 `### 第 N 题` 块内（每题 1–4 张），题干文字完整。naoku 图推 1895 题、1883（99.4%）有题干图，但**选项图 = 0**（上游未收录）。gk-tuxing 354 题是**纯图无题干文字**、整图含选项。**规律：图推的「显示」已打通（kgimg/kg-img + tuxing-img），「检索」靠解析文本特征而非图像。**
- **（图推检索=解析特征·非图像检索）**：图推题干区分度≈0（真题卷 135 道题干几乎同一句「从所给的四个选项中…使之呈现一定的规律性：」），**解析文本区分度极高**（「元素组成基本相同，优先考虑位置规律…十六宫格…」「面数量依次为0、1、2、3」）。⇒ 图推图片搜题 = 模型读图产出「规律类型+特征描述」→ 匹配解析列，**不需要图像 embedding**；仅 gk-tuxing 纯图部分不可行。
- **（FTS5 trigram=零依赖中文检索最优解·实测）**：SQLite 3.51.2 FTS5 可用，`tokenize='trigram'` 对中文**全命中**（位置规律/十六宫格/三视图/同比增长/多面体），全量检索 <1ms，摄入 **0.56ms/题**（300 文件→12737 题 7.16s）。项目零 npm 运行时依赖约束下，这是唯一免外部依赖的中文全文方案；短查询（<3 字）需降级。**教训㊜仍适用：中文匹配噪声分数可能高于真实短查询，只裁尾、永留首条、低置信度不丢弃。**
- **（存储分层·L3 不做）**：工作区 7820MB / 27441 md / **216266 图**。L1 资产账本（源/文件/版本/content_hash）+ L2 统一文本索引**做**；**L3 媒体 BLOB 不做**——图片已是内容寻址（sha256 文件名），复制进库丧失跨源去重且备份体积翻倍，正确做法是登记 `rel_path+hash` 做引用。
- **（PDF 源分层）**：AdministrativeAptitudeTest 1403 个 PDF / 1929.7MB，年份 2000–2024，与真题卷文件名规范化后**零重叠**；**独有 2000–2007 早期真题**（真题卷从 2008 起）+ 独立「答案及解析」版。2008–2022 段与 md 源同题 → **不做正文入库**；全部 PDF 先做 L1 登记；2000–2007 OCR 入库列为**可选项非阻塞**。图推选项图的正解是 gk-tuxing 现有 354 张整图，**不值得为 PDF 另建渲染管线**。
- **（模型自选走宿主路由·不自建凭据）**：宿主契约——`ctx.llm`（`inject:['llm']`，provider+model 身份）、`ContentBlock` 含 `ImageBlock`（图片一等模态）、`ImageAttachmentAccess.readonlyPath`（模型工具读图规范路径）、`ctx.attachments` → `<DSH_HOME>/attachments/v1`（**内容寻址引用**，不含 base64）、`event:model/selection`、`agent-default-model` 的 `provider/model/reasoningEffort` Config 形状、`@Remote`/`ctx.remote` + `remoteAccess` 做 Host↔Client 通信。插件侧模型选择**仅作用于本插件 AI 增强，不影响 DSH 主对话**；现有 `kaogong_ai_*` 是「素材供模型加工」（长文本点评），图片识别需 **schema 约束的结构化输出** ⇒ 走 `ctx.llm` 直连**并存**而非替代。
- **（既有失败登记·已清偿）**：~~`SMOKE-SCHED-04`（当日 suggested 求和=30，实测 sum=31）失败~~ —— cycle-34 T-34-01 已根治（最大余数法，见下条），smoke 445/445 实证通过（2026-11-21 复验）。

- **（练习链路锁单源·issue #5）**：`getRandomQuestions` 硬编码 `join(repoRoot, 'xingcezhenti', dirName)`，`/api/questions` 参数仅 `module`/`count`/`sort`（**无来源参数**）；且算法是「**随机文件 → 只解析前 30 题 → 再随机取 count**」⇒ 可达集被压缩、考点轮换极慢，且**不装 xingcezhenti 则专题刷题直接不可用**（#3「功能存在≠功能可用」同族）。其它入口各锁一源：`/api/naoku/*`→GongkaoNaoku、`/api/tuxing/*`→gk-tuxing、`/api/papers/*`→gwy-zhenti。**教训：抽题器必须先答「可达集有多大、分布是否偏斜」，不能只看「能不能抽到题」。**
- **（跨仓 qid 已是事实标准·关键实测）**：`xingcezhenti` 题干内嵌 `<sub>qid N · 类型</sub>`，与 `naoku.qid` 匹配 **327/327 = 100%** ⇒ **两个独立第三方仓库共享同一套题目 ID 体系**。**规矩：跨源身份优先消费上游 qid，不要自造 canonical_id**；`fp`（同 fp 多 qid 仅 **3 例** / 28669 fp）可作合并键；sha256 归一哈希仅最后兜底。
- **（`.naoku.db` 是上游投影·不可写自有表）**：`naoku.ts` 合并逻辑 = `if (existsSync(target)) return target` + `writeFileSync(target, Buffer.concat(bufs))` ⇒ 上游一变**整库重建**。**往其写项目自有表会被静默冲掉**。边界纪律：**上游投影留上游库，项目派生物进自有库，两者以 qid 关联**（统一池走独立 `.unified.db`，守卫 SMOKE-POOL-06 防误写）。
- **（解析是瓶颈不是写入）**：批量插入 **12.3ms/千题** vs 解析 **0.56ms/题**（差 45 倍）⇒ 优化方向是**增量解析**（按 hash+mtime）与解析复用，**不是数据库调优**。FTS5 外部内容表（`content='q'`）与 ATTACH 均已实测可用。
- **（统一题目模型须容纳四源差异）**：gk-tuxing **纯图无题干文字**（整图 + 13 类规律标签）｜材料组（资料分析/篇章）**必须保留 groupMaterial 绑定**否则题与材料失联｜图片两套协议（`kgimg://` / `img_refs`）须归一为 `images[{source,relPath,hash}]`｜naoku 五维（reasoning/fastest/pitfalls/mother）**可空不作必填**。

- **（`.kaogong.db` 架构升级·cycle-35）**：新建**项目自有统一知识库** `data/.kaogong.db`，承载「统一题目池 + 关系边表 + 资产账本 + FTS5 索引 + 用户态（study_event/review）」。与 `.naoku.db` 的**硬边界**：后者是**上游投影**（整库重建，禁写自有表），前者是**自有派生物**（可全量重建），两者以 `qid` 关联（`ATTACH` 实测可用）。**规矩：凡是「我们的判断」（校验/复习记录/画像）只能写自有库，绝不写上游投影库。**
- **（关系层=把既有字段显式化为边表）**：`.naoku.db` 实查——`kadian` 27506（100%，**10552 个不同知识点**）｜`related` **7922**｜`material`/`material_ref` 7327/7315｜`materials` 表 **1578**｜`doubt` **1577**｜`reasoning`/`fastest`/`mother`/`ask_model` **11282**｜`pitfalls` 11278｜`review_verified` **53**｜distinct module/category/region/year = 6/25/**36**/**19**。⇒ 关系不是新造概念，是把既有散字段**显式化**为统一边表（SAME_AS/APPEARS_IN/BELONGS_TO/IN_MODULE/HAS_MATERIAL/RELATED_TO/HAS_DOUBT/DERIVED_FROM/SAME_REGION/REVIEWED），新增关系类型**零 DDL 迁移**。
- **（`.kaogong.db` 技术可行性·全实测通过）**：UPSERT 5 万行 **244ms**｜增量更新 5000 行 **20ms**｜FTS5 外部内容表 rebuild 5 万行 **311ms**｜`ATTACH` 上游库联合查询 ✅｜WAL ✅｜5 万行体积 ~14.8MB+WAL 8.3MB。⇒ 技术无阻碍；**解析（0.56ms/题）仍是瓶颈**，写入不是。
- **（新库必须沿用的既有纪律）**：① `node:sqlite` **必须动态 import**（顶层 import 会让旧 Node 整插件加载失败）② 新域进 `buildDomains(root)` 工厂装配（换根随域重建，教训⑬）③ 新端点**四步纪律** manifest→server→UI→smoke（否则能力对账漂移）④ 客户端 `VIEW_ROUTES` 加一行、视图自治 fetch、早退在所有 hook 之后 ⑤ **归一铁律**：图片只引用不复制、HTML 剥除必须枚举字段（img 占位保留）、可空字段不臆造（缺即空，不用 0 冒充）⑥ 两条命门守卫：**重建幂等**（连续两次全量重建结果相等）+ **载体隔离**（重建 `.naoku.db` 后自有库不受影响）。

- **（内核边界契约·四层依赖）**：`L4 内核`（原生算法与领域模型）→ `L3 存储层`（`.kaogong.db`，唯一事实源）→ `L2 适配层`（8 adapter + poolIngest）→ `L1 数据源层`（16 第三方仓，只读）——**只能向下依赖，不得越级**。内核判定三标准：表达领域语义 K1 / 对题目表示形式无关 K2 / 可用构造数据独立测试 K3；反之（知道具体上游文件名/字段名/正则）即属适配。
- **（六条核心不变量）**：I1 内核禁 fs 读｜I2 内核禁第三方目录名与格式常量｜I3 媒体一律经存储层 `media_ref`｜**I4 客户端禁直接读第三方文件**｜**I5 第三方仓永远只读**｜I6 存储层可完全删除重建（派生性）。**I4/I5 当前已满足**（客户端全部经 `api('/…')` 端点，实测无 fs 直读）。
- **（内核违规点·实测取证）**：① `repoData.getRandomQuestions` **每次请求 `readFileSync` 且该 adapter 无缓存**（paperData 有磁盘快照 / huasheng13 有 fixtureHash / tuxing 有进程内缓存——**repoData 是唯一无缓存者**）② 四个图片端点（`/api/kg-img`·`/api/naoku-img`·`/api/tuxing-img`·`/api/paper-img`）**直接拼第三方目录流出二进制**（`safeImagePath`/`resolveNaokuImage` + `createReadStream`）③ `paperApi.loadPaper` 逐卷读 md（有 `.paper-index.json` 兜底）。⇒ 收敛阶段：K-1/K-5（抽题与题面）、K-1/K-3（图片）。

- **（研究须合读·总纲在研究 15）**：docs/research 的 **11/12/13/14/15 五篇是同一件事的五个面**——14 分层原则 → 13 存储载体 → 12 取题算法 → 11 模型接入，15 为总纲（统一口径 + 单条主线 + 与真实代码一致性核对）。**规矩：读任一篇前先读 15；实施按 15 的「阶段 0-4」主线走，不按各篇自定的 S/P/K 编号。**
- **（统一口径·已作废旧口径）**：canonical_id 主键 = **qid 优先**（跨仓实测 327/327 一致）→ fp → sha256 兜底（研究 11 初版的「sha256 为主」作废）；存储层名 = **`.kaogong.db`**（`.unified.db` 作废）；阶段编号 = **阶段 0-4**（S1-S5 / P-1~P-4 / K-1~K-7 三套并存编号作废）。
- **（C5·Host 半未声明 llm 注入）**：`src/host/index.ts` 现状 `export const inject = ['tools']`——**未声明 `llm`**。DSH 语义「未声明的服务取不到」⇒ 研究 11 的 `ctx.llm` 直连方案落地前**必须**扩为 `['tools', 'llm']`，否则第一行就取不到。这与「manifest 未登记即对账漂移」是同一条纪律两面：**声明是取用的前提**。
- **（C6·存储层缺失=三层退化两跳）**：现状「域 → 适配器 → 第三方文件」；目标「域 → 存储层(.kaogong.db) → 适配器 → 第三方文件」。**唯一关键改造点**：适配层职责不变（仍解析第三方格式），但**输出从「直接返回给域」改为「写入存储层」**。`poolApi` 插桩位置 = `buildDomains(root)` 内；域链插入点建议 `historyApi` 之后、`tuxingApi` 之前（`/api/pool/*` 前缀独立无冲突）。
- **（C7·双写风险）**：存储层落地必然经历「旧 progress json + 新 study_event 表」双写期，**必须明确谁写谁读**（阶段 1 先只写表、读仍走 json；阶段 2 再切读路径），否则同一份学习记录会出两个事实源——违反本项目「单一事实源」纪律。

设计契约与研究文档：`docs/design/unified-storage-architecture.md`（分层存储 + 模型自选契约）、`docs/research/11-统一存储与模型自选架构.md`（五段式研究）。

## cycle-34 事实基线（v1.30.0 统一题目池存储层 · 阶段 0+1）

- **（`.kaogong.db` 已落地）**：项目自有统一知识库，**10 表 + FTS5 trigram**（meta/source/asset/question/question_source/relation/material/question_fts/study_event/review）· 实测 **27506 题 / 222894 关系边 / 59093 出处 / 1578 材料 / 53 校验** · 库 399MB · **位于用户数据根 `~/.dsh/kaogong/`（不入包，同 cycle-21 纪律）**。设计契约 `docs/agents/STORAGE-LAYER.md`。
- **（canonical_id 统一口径）**：`q:<qid>` 优先 → `fp:<fp>` 次之 → `h:<sha256前16>` 兜底（研究 15 §1.1）。⚠️ 上游 `fp` 实测是 **SHA-1 40-hex**（不是 SHA-256）。
- **（`.naoku.db` 禁写自有表）**：它是**上游投影**（整库重建，自有表被静默冲掉）；`.kaogong.db` 是**项目自有派生物**。两者以 `qid` 关联（ATTACH 可用）。
- **（源注册表 = 可扩展性枢纽）**：源清单只在 `src/adapters/poolSources.ts`；源实现在 `poolSourceImpls.ts`；编排器 `poolIngest.ts` **零源硬编码**。新增源 = 写一个 `ingestXxxSource(ctx)` + 注册表加一条 → 主流程/面板/守卫全零改动。⚠️ **注册表 `ingest` 必须 `await`**（漏 await → 展开 Promise → 计数全丢 → 静默少摄入，本轮实测踩坑）。
- **（白盒健康快照 = 可观测性）**：`GET /api/pool/health` → `src/server/poolObservability.ts`。8 项质量指标（身份唯一/知识点覆盖/五维标注/配图覆盖/跨源聚合/出处完整/无自环边/关系词表齐备），**每项附判据 SQL**。纪律：只读、口径唯一（客户端不二次裁剪）、不臆造（不可探测用 null 不用 0）。
- **（性能真相）**：全量摄入 27506 题 + 22 万边 **41s**（单源一个事务）；**无事务时 421s**（逐条 fsync，10 倍差）。FTS5 检索 **19–38ms**。研究文档的性能数字是**线索**不是**结论**——实测差 28 倍时先问「少了哪个系统级机制」（本例=事务）。
- **（SQL 纪律·重申）**：空串判定用 `LENGTH(x) > 0`，**不可用双引号空串**（SQLite 视为标识符 → 查询报错 → 静默恒 0）。且**异常吞掉后返回值必须可区分于真实零值**。
- **（上游洁净判定）**：**不可**断言「第三方仓库 `git status` 为空」——Windows 克隆普遍 CRLF 行尾归一（`--ignore-all-space` 差异为 0，mtime 早于本次开发），属环境既有状态，算到插件头上是**假红**（假红比没守卫更糟——训练团队忽略守卫）。正解：断言「摄入只写用户数据根」+「上游无**内容级**改动」。
- **（端点声明纪律 v2）**：端点用**查询参数**而非路径参数（`/api/pool/question?id=` 而非 `/:id`）——能力对账以 manifest **精确路径**集合为准，路径参数端点会被判「影子端点」制造假漂移。
- **（跨源合并语义）**：同一 `canonical_id` 的 UPSERT **只填空位**（`CASE WHEN LENGTH(现有)>0 THEN 现有 ELSE 新值 END`）——否则「最后写入者赢」会把先到源的富字段（五维标注）洗掉。
- **（`/api/questions` 兼容）**：练习链路现走**存储层优先**（池就绪时请求路径零 fs 读），但响应**形状零变化**（options {A:文本} / correctAnswer / stem 含 kgimg:// / paperFile）；`source` 字段**回填真实上游源名**（不可填 'pool'——客户端按源名渲染出处徽章）。
- **（内核边界已机器化）**：研究 14 六不变量 → `SMOKE-KERNEL-01..06b`（客户端/内核禁 fs 读 · 内核禁第三方字面量 · 媒体走 safeImagePath · 抽题存储层优先 · 上游零写）。
- **（分配类算法守恒·修正）**：逐项 `Math.round` **不保恒**（实测 Σ=31≠30）→ 改**最大余数法**（floor + 余数按小数部分降序补齐；Σfloor ≤ B ≤ Σfloor+n）。守卫 `SMOKE-SCHED-04`（当日）+ `06`（全部 30 天）。
- **（测试清理段必须跟随数据位置）**：用户数据外置后，清理段也必须同波次改路径（本项目 `data/progress/` → `~/.dsh/kaogong/progress/`），否则残留永远清不掉 → 下一轮断言假红（`SMOKE-MEM-01` 实测）。清理段按**同一 slug+sha1 规则**算文件名，不硬编码哈希。
- **（cycle-35 schema v2 · 知识层）**：`knowledge` 表（方法论/技能/考点节点）+ `USES_METHOD`/`REFERENCES_DOC` 关系（统一边表零 DDL 增补）。池总量 **51211 题 / 346797 边 / 10588 知识节点**；「题→考点→方法论」端到端可查（q:10057 → 定义判断 → hs13:panduan-tuili 实测）。**方法论/skill 必须入库**——否则「这道题用哪个方法」永远无法跨源查询。
- **（独立 id 命名空间纪律）**：粉笔系（naoku/xingcezhenti/kaogongzhentizhengliu）共享 qid 命名空间 → `q:<qid>`；其它源（xingce-app/qiuzhao/cea/gk-tuxing）**独立命名空间** → `q:<sourceId>:<qid>`（SourceSpec.qidNamespace）。跨源等价走 SAME_AS 边——**合并靠认亲（证据），不靠重名（id 撞库）**。
- **（原地重建语义）**：`rebuild:true` = DELETE FROM 全部业务表（连接保持有效），**不是删文件**——Windows 上同进程连接也锁文件（EPERM），删文件重建语义不可达（handle.exe 取证实证）。SMOKE-KGDB-07b 已按 v2 口径固化。
- **（kadian→方法论连接 = 数据驱动）**：kadian 首段是**大类**（图形推理/人文常识）不是模块名——按字面猜 0/10552 命中；正解经所属题 module 众数反查（10541 命中）。**数据里已有的映射不要按字面猜**。
- **（模块别名单一事实源）**：「言语理解与表达」≠「言语理解」——`normalizeModule`（poolSourceKnowledge.ts）集中登记，新增别名只改一处。
- **（cycle-36 性能守则）**：统计型查询**必须走快照缓存**（`getCachedStats`/`invalidateStatsCache`，数据写入后失效）——51211 题规模下 status 三处重复全量重算实测 1006ms，缓存后 31ms。**关系邻域查询必须配单列索引**（复合索引 (src_kind,src_id) 对单列 WHERE src_id=? 无效 → 全表扫 90ms/次；schema v3 的 ix_rel_src_id/dst_id 后 0.5ms）。**无过滤随机采样禁用 ORDER BY RANDOM()**（全表随机键排序 215ms）→ 随机 rowid 采样（22ms）。守卫 SMOKE-PERF-01..04。
- **（性能优化口径纪律）**：缓存的只是**计算结果**不是**采样值**——统计必须精确（O5 降采样被拒绝，R06 不降级）；失效钩子与数据写入点配对（rebuild/review 两处），漏配对 = 面板显示陈旧数字（比慢更糟）。

- **（桌面端全量重建走宿主端点）**：`POST /kaogong/api/pool/rebuild`（宿主进程内复用连接，无跨进程锁冲突）；外部进程 rebuild 会 EPERM（宿主持有句柄是**常态**不是异常）。

- **（阶段 4 前置缺口 C5）**：研究 11 的 `ctx.llm` 方案落地时，`src/host/index.ts` 的 `export const inject = ['tools']` **必须扩为 `['tools','llm']`**——DSH `ctx.inject` 语义：未声明的服务在 `ctx.get` 中取不到。不修则第一行代码就失败。

## cycle-43 事故与教训（v1.31.0 后热修：材料题材料保真）

- **（MAT 根因三重奏·用户报修「抽了一道题目没有对应的材料」）**：① naoku 摄入 insQ 把上游 `material` 正文硬编码 `''`（99.6% 资料分析题带材料，3636/3649 实测）→ 池内 3643 条恒无材料；② cycle-40b 归并富字段回填不含材料列 → 跨源主行永不补齐；③ sampleQuestions 三层配额（带图/五维/普通）不感知材料维度。**教训：「字段在适配器读到了」≠「进了存储层」——摄入参数表逐位核对（34 列错位一次就静默丢一列，R45 同族）；跨源合并的「贡献合并」清单与 UPSERT 的「只填空位」列清单必须同源对账。**
- **（错题链路材料复现）**：错题快照/回炉/补录三路补 groupMaterial——资料分析错题回炉时「根据材料作答」必须有材料语境，否则 SRS 闭环对材料题是死路。快照字段=作答语境的最小完备集（stem/options/answer/analysis/材料）。
- **（L0 材料组层·架构优化）**：材料组抽取走**内存索引快照**（Map<模块,Map<材料文本,canonical_id[]>>，复用 invalidateStatsCache 失效钩子）+ canonical_id IN 定向捞组——裸 SQL 种子+整组 ~630ms/请求（无索引 TEXT 等值全表扫描）→ 请求路径 0.09ms（快照首建 507ms 一次）。**教训：请求路径的 GROUP 化查询先问「索引在哪」，无索引 TEXT 等值 = 每请求全表扫描；快照缓存的计算结果维度必须覆盖请求过滤维度（模块分桶——MAT-02 假红实证）。**
- **（配额层的二阶影响面）**：新增配额层必须枚举对既有配额层的挤占（L0 占满 n → 五维层零名额，S2-02 假红）与总容量约束（count=1 返回 2 题，「抽题成功」假红）——**层间名额让渡规则（L0 ≤ half）与容量闸（每层查前看剩余名额）是配额族的固定形态**。
## cycle-44 事故与教训（v1.31.0 前端组件化：三态/chips 基建）
- **（三态/chips 单一事实源）**：视图层三态（kg-load ~10 处/红色错误 ~6 处/灰空态 ~10 处）与 chips（5 套手写）收敛为 ui-kit 基建族 **KgLoad/KgErr/KgEmpty/KgChips**（零 hook 纯组件——R9 安全：不改变调用方 hook 数）。守卫 C44-01..03（基建在 ui-kit/视图零手写 kg-load/消费面 ≥4 视图）。**规矩：三态样式口径全仓只有 ui-kit 一处；新增视图禁止再手写 className="kg-load"。**
- **（组件不做场景推断）**：KgChips 的 active 态与配色由调用方声明（style 覆盖），KgEmpty 只渲染文案——C31 教训在组件契约的推广：**共享组件的每条分支要逐消费场景推演，场景语义留在调用方**。
- **（宿主浏览器验证的现实边界）**：Desktop 载体的 GUI 凭据经父进程 IPC 交付（connection.authenticatedUrl 签名），独立浏览器实例天然拿不到 token（"dsh web authentication required" 属预期安全行为）——**浏览器级验证走 render.test（真实 React 18 + 真实 client.js 集成）+「宿主 link: 指向开发仓 → dist 含新符号」两段证据链**，不强行自动化登录。

## cycle-45 事故与教训（v1.31.0 性能研究：直读面池化评估 + 索引治理）
- **（SCHED-04 遗留清偿）**：cycle-34 登记的「sum=31」实为 T-34-01 最大余数法**已根治**的旧文案残留（R25 陈旧文案）——复验 445/445 通过，登记段改写为已清偿。**教训：失败登记是时效性数据，清偿后必须同波次改写登记段，否则每轮会话都重读一遍假问题。**
- **（ORDER BY RANDOM() 的表规模阈值）**：`.naoku.db` 27,506 行宽表裸 `ORDER BY RANDOM()` = **91.7ms/次**（SQLite 为排序物化全部候选行），rowid 点查 0.1ms（900 倍）；但**带 WHERE 的子集**（3,649 行）RANDOM 仅 1.7ms——**过滤先缩小扫描面，排序才便宜**。修法（PERF-02b 同族推广）：无过滤 → 随机 rowid 起点补捞；有过滤 → 保留 RANDOM。naokuQuestions 110ms→12ms（9 倍）。
- **（部分索引的三条纪律）**：① 查询 WHERE 必须蕴含索引 WHERE（`LENGTH(x)>0` 不等价 `x!=''` → SQLite 不认，索引静默失效）；② **索引列必须包含查询所需全部列**（为省页宽漏取组键列 → L0 整层静默失效，MAT-02 假红实证）；③ ORDER BY 若与索引键序不一致，去 SQL 排序改内存（20ms 内），否则排序抵消索引收益（417→281ms）。
- **（过度工程收口判定）**：L1 带图层 31.5ms（stem LIKE 前缀通配固有成本）曾试探四种方案（has_image 预筛/COUNT+OFFSET/候选快照/rich 部分索引），收益均 ≤30ms/请求且引入首建/一致性复杂度 → **保留现状**。**规矩：稳态 <100ms 的端点不再加缓存层；「研究实测 → 方案对比 → 收益/复杂度比 → 显式收口」四步走完才允许停手。**
- **（性能研究基线·2026-11-21 实测）**：练习抽题稳态 88ms（L0 0.09 + L1 31.5 + L3 5 + 映射）/ 统一检索 18ms / 深度题库 12ms / 真题卷单卷 15ms / 方法论检索 4ms / 知识搜索 138ms（DFS 直读，低频可接受）/ 错题本·统计 1ms / 排程 2.5ms / 能力对账 6ms。全端点在 <150ms 预算内。

## cycle-61 统一架构收敛（v1.33.0 · 六层收口）

- **（v9 六层与不变量）**：数据层/数据门/检索/缓存/取题/错题补录/前端视图七件套全部收敛，模型与判据见 `docs/research/26-统一架构数学模型v9.md`，逐表设计见 `27-数据层库表设计v9.md`。七条不变量（I-DB-1/I-SEARCH-1·2/I-CACHE-1·2/配额守恒/ I-REVIEW-1/I-VIEW-1）**每条都有机器守卫**——凡新增同类能力，先问「它属于哪个模型、违反哪条不变量」。
- **（㉟ 外源直读必须物理删除，不是门控）**：v8 用 `isPoolFresh()` 门控「换源」，回落分支照样留在运行期——于是「池未就绪」成为**静默正常路径**，功能时好时坏（用户报「装了题库功能不全」）。v9 正解 = 删掉回落，改 `dataGate.ensureDomain`：就绪→读库；未就绪→按域摄入→重读；仍不行→**结构化未就绪 + 可操作提示**。**教训：只要回落分支还在源码里，它迟早会被当成正常路径走上；「消除」必须是删除而非跳过。**
- **（㊱ 新列索引不得写进建表脚本）**：`wrong_book` 的 `canonical_id/kadian/srs_due_at` 索引写进 `SCHEMA_SQL` → 旧库 `exec` 抛 `no such column` → `openPoolDb` 整库降级（`poolDbStatus.ready=false`，**所有域都读不到数据**，而 tsc/单测全绿）。修法：索引一律放 `applyPoolMigrations`。这是 cycle-60 R6 的**第二次踩**，现已有守卫（C60-06 对 `ix_q_paper` 与 `ix_wb_canon` 双断言）。
- **（㊲ 重域摄入必须后台）**：实测 gwy-zhenti 首次摄入 **149s**（1683 卷 md 逐卷解析），naoku 数十秒；而 question/tuxing/method 均 <1s。把这种量级挂在 HTTP 请求上必然超时，用户只看到「请求失败」而不知道后台在装。正解 = `DomainSpec.ingestMode` 声明式区分：`sync`（秒级，请求内完成）/ `background`（立即返 `ingesting:true`，前端轮询 `/api/data-domains`）。**教训：等待策略是域的固有属性，不是全局配置——一刀切必然对一端错。**
- **（㊳ 失效必须是单一触发点）**：失效钩子曾散在三处（statsCache / rebuildDomains / ensureDomain），每加一个缓存域都要在三处补一行。v9 = `server/dataEvents.ts` 的 `emitDataChanged(entity)`，门面沿 `INVALIDATION_GRAPH` 级联清，各模块本地快照经订阅者清。**守卫 `EVENT-05` 的覆盖性断言当场抓出两个真实缺口（`paperIndex`/`tuxing` 无人清）——说明不变量守卫不是形式主义。**
- **（㊴ 同一数据两条路必须同形）**：`/api/pool/search` 直连正常，但 `/api/search/unified?provider=pool` **恒空**——根因是 registry 取 `ctx.pool` 而装配对象键名是 `poolApi`，异常被 catch 静默收敛成空信封。**教训：① 跨层取句柄用显式解析函数（`poolOf()`）并在取不到时响亮失败；② 单查与聚合必须同形（都带 `provider` 标注），否则消费方要写两套渲染，新源必漏（`C61-RT-01` 固化）。**
- **（㊵ 空结果不缓存）**：检索信封进缓存后，「数据未入库导致的空」也被缓存 30s → 用户装好题库仍搜不到。**教训：缓存的前提必须是「结果与真相一致」；空结果有两种成因（真无命中 / 数据没来），后者不是可缓存的事实。**
- **（㊶ 权威方向反转要同波次改所有写侧）**：错题本从「JSON 权威 + 库影子」反转为「库权威 + JSON 镜像」后，`/api/wrong/remove` 与 `/api/history/undo` 若只改 JSON，读路径会「删了又回来」。且 `mirrorProgressToDb` 的 INSERT 列清单没跟上 v9 新列 → 整本替换把 `origin_batch`/`historical` 洗成 NULL（补录来源消失）。**这是 cycle-43「整本替换会丢字段」的同族第 N 次验证：任何整本替换的列清单必须与 schema 同源对账。**
- **（㊷ 配置与版本常量也要单一事实源）**：`POOL_SCHEMA_VERSION`/`POOL_DB_NAME`/表分组原本写在 `adapters/poolDb.ts`，但 client 侧也要用（白盒文案）——若从 poolDb import 会把 `node:fs` 拉进 combo。v9 外提到 `shared/storage.ts`（零依赖纯常量），poolDb re-export 保持既有 import 点零改动。**教训：跨半共享的常量放 shared，别让「方便」把 Node 内置模块拖进浏览器产物。**
- **（㊸ 视图元数据三处漂移）**：导航数组、`VIEW_ROUTES`、manifest `CAPABILITIES.views` 三份清单靠人肉同步（幽灵视图/同名异键两族事故的总根源）。v9 = `client/view-registry.ts` 单一事实源，导航 `buildNavGroups()` 派生，守卫 `C61-VIEW-02` 做**双向对账**（元数据↔路由，缺任一方向都响）。**教训：元数据与运行时引用分离——组件引用留在路由表，展示属性全部进注册表。**
- **（㊹ 测试锚点会随架构形态失效，必须同波次改）**：本轮重构导致 45 条断言假红，其中 **9 条是锚定已删除的回落分支**（KERNEL-05、C60-05/06/08~11、C33、FRESH-03/04、HIST-13）。修法 = 把断言从「旧形态」改写成「新契约」（如「目录回落保留」→「目录回落已物理删除」）。但**必须先去注释再断言**：源码注释里会引用已删除的旧通道作为历史说明，直接 grep 会把注释当复辟证据（本轮实测 `C60-FRESH-04` 因此假红）。**这是教训④（改架构同波次改测试锚点）在 v9 的第二次大规模应用。**

## cycle-61b 重建与宿主隔离（v1.34.0 · 用户报「重建导致宿主功能失效」）

- **（㊺ 同步调用栈无法被 await 让出）**：重建把「清库 + 1683 卷 + 27574 题」放在宿主 async 函数里，内部全是同步 `readFileSync`/`DatabaseSync` —— **`await` 只让出微任务，让不出已经进入的同步调用栈**。于是 `async () => { await rebuildPool() }` 照样冻结整个宿主（所有插件/会话/UI）。**正解 = worker 线程**（`poolRebuildWorker.ts`）。压测实证：全量 145s 期间 1208 次探针零失败、主线程事件循环最大阻塞 3ms。**教训：「异步函数」不等于「非阻塞」——判据是调用栈里有没有长同步段，不是有没有 async 关键字。**
- **（㊻ 清库与重灌必须同事务）**：旧实现 `DELETE` 后立即 COMMIT，再逐源各自 COMMIT → 任一源失败留下残缺库。**故障注入实测**：源抛错后重建仍 `ok:true`，question 11649→11295（gk-tuxing 354 题被静默删除）。**教训：凡「先清空再重建」的流程，清空与重建必须同一事务；任何「部分成功」语义都要先问「失败时用户的数据还在吗」。**
- **（㊼ 嵌套事务会提交外层）**：`withTx` 用 `try{BEGIN}catch{已在事务中}` 判断嵌套，末尾无条件 COMMIT → 内层 COMMIT 把**外层提前提交**，「整库原子」根本不可能成立。修法 = 按连接记录深度，只有 depth 0 才 BEGIN/COMMIT/ROLLBACK。**教训：事务门面的嵌套语义必须显式建模（深度计数），不能靠「BEGIN 会不会抛错」猜。**
- **（㊽ 「没安装」≠「出故障」）**：`ingestAll` 把源实现的异常与「源不可用」都收敛成 `skipped` → 全量重建时异常源的数据被删且不恢复。修法 = `IngestFailure{kind:'exception'|'unavailable'}` + 故障闸：全量模式遇 exception 整体回滚。**教训：错误分类不是为了日志好看，是为了让「该不该继续」有确定答案。**
- **（㊾ 名为增量实为全量）**：旧增量只看单值 `.naoku.db mtime`，上游任何其它源变化都检测不到 → 每次「增量」等于全量重灌。修法 = `SourceSpec.fingerprint` 逐源指纹（注册表拥有，编排器只比对）。实测无变化时 9/11 源跳过。**教训：增量判据必须覆盖全部可变输入——单值指纹在多源系统里必然漏判。**
- **（㊿ 跨线程缓存失效不传播）**：worker 有独立模块实例，`invalidateStatsCache` 在 worker 里只清 worker 自己的 Map → 主线程仍显示重建前旧统计（实测 `q=0` 假象）。修法 = 主线程收到 done 后**重放失效**，并用**分片预热**代替「清空后让 N 个请求各算一遍」。**教训：任何「进程内缓存」在多线程/worker 架构里都要回答「谁负责清」——答案只能是持有它的那个线程。**
- **（· 订阅者必须按实体过滤）**：`methodology.idxSlot` 不看实体，任何广播都清空 25 篇方法论索引（秒级成本）→ 重建后首次检索现场重建索引。修法 = 订阅者声明关心实体。**教训：过度失效与漏失效同样有害——前者把成本从「偶尔慢」变成「周期性尖峰」。**
- **（· 请求路径同步 I/O 全清）**：生命周期日志每次请求 `appendFileSync` + 读整文件 + 可能重写，重建期把 `/api/status` 卡到 2316ms。修法 = 内存环形 + 2s 节流刷盘（读路径零文件 IO），实测 8ms。用户态写入（错题/进度镜像/流水）→ 写队列。**教训：审计日志属于「可延迟」数据，不该占据请求的同步栈。**
- **（· 测试 harness 会毁用户数据）**：`ensurePoolReady` 只要 `ready=false` 就 POST **截断全量重建**，而测试与主 profile 共用 `~/.dsh/kaogong` → 实测跑完测试生产库 86534→84284、gk-tuxing=0、kadian=0。修法 = 「库里有题就绝不重建」。**教训：测试夹具对「共享外部状态」的任何写操作都必须先判「这个状态属于用户吗」——`ready=false` 是质量信号，不是重建许可。**
- **（· 读锁竞争用只读连接解决）**：同一连接读会参与写锁等待（bm25+JOIN 实测 5086ms）。修法 = 重建期另开 `readOnly:true` 连接（WAL 快照），结束后关闭。**教训：WAL 的价值只有「读写分连接」才能兑现——单连接共享时 WAL 帮不上忙。**

## cycle-82 事故与教训（v1.53.0 阶段 A：闭环缺口 + 错误码 + 文档事实源）

- **（· 能力空转第 N 例：端点建成但无消费方）**：`/api/pool/graph`（实测 201 节点/200 边可用）与 `/api/pool/analysis-versions`（实测 2 版本）自落地起实现完整，但 `src/client/**` 对二者 **grep 零命中**。修法：接入统一题库详情的「关系子图」与「跨源解析对照」两个深化区。**教训：审计「闭环度」必须做「声明 ∧ 服务端实现 ∧ 消费方」三方对账，只看前两者会漏掉整整一类缺陷——代码在、能跑、没人用。**
- **（· 同类名不同语义：两个「图」不能混）**：`/api/graph/neighborhood` 是**插件能力图**（端点/视图/工具的 produces/consumes 边），`/api/pool/graph` 是**题库内部关系图**（题↔考点/材料/模块）。两者都叫 graph，混用会得到错误认知（在能力图上找考点关系 / 在题库图上找端点消费者）。修法：接线时显式引用列表/芯片形态（**不复用知识图谱 canvas 引擎**），并在 manifest desc 里写明二者区别。**教训：命名撞车时，唯一可靠的区分手段是把差异写进「单一事实源的描述字段」，而不是靠人记。**
- **（· 三态不可合并：「无对照」≠「一致」）**：跨源解析对照的三种状态——一致（交叉验证通过）/ 有差异（需人工核对）/ 无解析（没有对照信息）——在界面上若合并成「没有红字」一种表现，用户会把「无对照信息」误读成「已验证」。修法：三态各有独立锚点与措辞（`same`/`diff`/`notext`），并明写「这不等于解析一致」。**教训：状态的「呈现相似」会被读成「语义相同」；凡三态必三措辞。**
- **（· 端点迁移必须同一波次改声明）**：`client:unused` → `ui:pool` 若只改代码不改 manifest，能力对账仍把它们归入「已无消费方」——等于把刚做的接线又声明回去了（与 BL-API-25 同族，本轮第二次）。**教训：四方对账（manifest→server→UI→smoke）里，manifest 是声明侧唯一事实源，「修好了」必须同时「声明改了」。**
- **（· 错误码体系只做一半 = 没做）**：cycle-76 定义了 `ERROR_CODES` 却在全仓只用了 7 处（手写 error 串 85 处），且**前端读 `code` 的次数为 0**。中间层（`useApiData`/`useApiMany`）拿响应后只 `setErr(String(d.error))`，把同响应里的 `code`/`retryable`/`hint` 全部丢弃。修法：errFields 7→71 处、手写串 85→12；hook 新增 `errMeta` 三态严格（有码透出/无码 null 不臆造/成功与异常都清空）；`KgErr` 按 `retryable` 分流动作。**教训：错误码的价值不在「服务端有没有码」，而在「界面能不能据此做不同的正确动作」——判断标准是消费端，不是生产端。**
- **（· 不可重试的错误给「重试」是负价值）**：`KgErr` 原逻辑是「有 onRetry 就渲染重试按钮」，与错误是否可重试无关 → 缺参数/路径非法/镜像配错这类**重试必然同样失败**的错误也显示重试，用户点几次后开始怀疑插件坏了。修法：`retryable===false` 时**不给重试**，改给 `hint`（下一步该做什么）。**教训：给用户一个注定无效的动作，比不给动作更消耗信任。**
- **（· 文档门禁只检查它认识的东西）**：`check-facts` 四条规则覆盖「端点/工具/视图/仓库」，而 README 里出现频率最高的题量/卷数/关系边/断言数**没有任何规则消费** → 实测四处全错（86,454 vs 86,668 / 1,683 vs 1,648 / 508 vs 970 断言 / 62 vs 113 文件）而三道文档门全绿。修法：① `gen-facts` 扩 `corpus{}`（从统一库 `SELECT COUNT(*)` 派生，不可用即 null 不编 0）；② 新增 `sync-readme-facts.mjs` 把数字**渲染**进 README 受管区（结构上不可能腐坏，强于「加规则事后发现」）；③ `check-facts` 补三类语料规则。**教训：门禁的覆盖面必须随文档内容增长而增长，否则「全绿」只说明「检查过的那部分没问题」。**
- **（· 数字规则的作用域必须按口径限定）**：首版把语料规则的作用域设为**整个 README**，立刻产生真误报——README 里「SM-2 引擎 27,506 题五维标注」「515 套卷 58,890 题」「离线行测 App 22,298 题」都是**上游仓库自报规模**的客观描述，与「本仓池子多大」是两个口径。修法：语料规则 `scope:'managed'`（只校验受管区），端点/工具/视图/仓库四类不受限（全文中无歧义）。**教训：设度量前先问「这个维度对该对象是否成立」（㉖ 同族）——假阳性会训练人忽略门禁，比没有门禁更糟。**
- **（· PowerShell `-replace` 会吃掉 `$`）**：用 `-replace` 批量改 `srs.ts` 中含正则 `/^[a-z][a-z0-9-]{0,31}$/` 的那一行时，`$` 在替换串里被当作锚点/组引用处理 → 该行及其后 **315 行被错误覆盖**（`tsc` 报 5 处语法错）。修法：`git checkout --` 恢复文件，改用 Node `split/join` 做**纯字面替换**。**教训：批量文本替换一律用字面替换 API（split/join / replaceAll 且不用正则），不要用支持反向引用的替换；改完必须 `tsc --noEmit` + 对比行数。**
- **（· 守卫必须跟架构形态走，本轮第二次）**：`RETRY-03` 锚 `onRetry ?`、`HOOK-08` 锚 `setErr(...); setData(null)` 紧凑同行——本轮把判断收拢成 `canRetry`、在中间插入 `setErrMeta(...)` 后两处假红。修法：改为语义断言（`canRetry` 参与渲染 + 由 `!!onRetry` 派生；`setErr`/`setData(null)` 分别存在且 errMeta 只在非 fallback 分支）。**教训：守卫应锚「意图」而非「文本形态」；改架构时同波次 grep 所有形态锚点（教训④/㊲ 的又一次实证）。**
