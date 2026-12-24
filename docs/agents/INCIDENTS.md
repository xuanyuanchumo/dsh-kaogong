---
title: 事故簿（R1–R25）
status: current
updated: 2026-11-26
---
# 事故簿（R1–R25）

> 每条都含：现象 → 根因 → 修复 → **守卫**（防止再次发生）。
> 新增事故请追加，并在 `smoke.test.mjs` / `render.test.mjs` 落对应断言。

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
- **守卫**：「视图重入」契约（CLAUDE.md v1.8）；教训：**清空数据 + 依赖驱动重取组合必须有显式刷新令牌参与依赖**。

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
