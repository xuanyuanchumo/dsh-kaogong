# dsh-kaogong — 考公备考整合插件（DSH 宿主原生面板）· v1.58.1

[![npm](https://img.shields.io/npm/v/dsh-kaogong.svg?label=npm&color=cb3837)](https://www.npmjs.com/package/dsh-kaogong)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![awesome-dsh-plugin](https://img.shields.io/badge/awesome--dsh--plugin-listed-6366f1)](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
[![offline-first](https://img.shields.io/badge/offline-100%25-10b981)](#-快速开始3-步)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-6366f1)](https://github.com/topics/dsh-plugin)
[![tests](https://img.shields.io/badge/tests-vitest%20508%20%C3%97%2062%20files-10b981)](#-开发与验证)

> **一句话**：把 **16 个**优秀开源考公仓库整合为 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）宿主内的**原生**学习平台 ——
> 刷题 / SRS 错题本 / 真题卷 / 整卷模考 / 申论评改 / **花生十三体系方法论** / 可交互知识图谱 / 白盒可观测，**完全离线可用**。

> ⚠️ **安装前必读（一句话版）**：本插件是**整合与可视化层**，npm 包**不含任何题库与方法论语料**。
> 装好插件后，打开「📦 题库管理」→ **一键安装必选包**（`huasheng13` + `xingcezhenti` + `gk-tuxing`），核心功能即刻可用。
> 题库管理依赖 **`git`**（浅克隆/更新），请先确认宿主机可执行 `git --version`。

---

## 📑 目录

- [🚀 快速开始（3 步）](#-快速开始3-步)
- [✅ 前置条件](#-前置条件)
- [📦 安装](#-安装)
  - [方式一：npm（推荐）](#方式一npm推荐)
  - [方式二：GitHub 源码](#方式二github-源码)
  - [方式三：插件市场](#方式三插件市场)
- [🗂 首次使用：安装题库数据](#-首次使用安装题库数据)
- [🔧 升级 / 卸载 / 自检](#-升级--卸载--自检)
- [✨ 核心特性](#-核心特性)
- [📖 花生十三体系方法论](#-花生十三体系方法论)
- [🗂 数据根与题库管理](#-数据根与题库管理)
- [🏗 架构](#-架构)
- [📐 数学模型研究文档](docs/research/README.md)
- [❓ 故障排查（FAQ）](#-故障排查faq)
- [🙏 致敬上游](#-致敬上游全部数据与成果归原作者)
- [🧪 开发与验证](#-开发与验证)
- [🔎 收录与搜索（市场 / npm / GitHub）](#-收录与搜索市场--npm--github)
- [⚖️ 许可与免责](#-许可与免责)

---

## 🚀 快速开始（3 步）

```bash
# 1) 装插件（在 DSH 会话/控制台）
#    npm 用户：文档见下方「安装」；源码用户：
#    plugin_manager install_bundle <克隆目录>/dsh-kaogong

# 2) 刷新 GUI → 点左栏「📚 考公学习」→ 进入「📦 题库管理」

# 3) 点「🚀 一键安装全部必选」→ 完成后即可刷题 / 查方法论
```

GitHub HTTPS 实际可达时直接「题库管理 → 安装」。若连接或传输失败，确认 `HTTPS_PROXY`/`NO_PROXY` 正确，或配置一个先验证过的自备 HTTPS 镜像前缀再重试；不默认绑定第三方镜像，也不改用 SSH 下载。

## ✅ 前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | **`^24.22.3 \|\| >=26.13.1`** | **与 DSH 宿主自身门槛逐字一致**。插件运行在宿主进程内，宿主能启动就意味着 Node 已满足；独立声明一个更宽松的下限只会制造第二个真相源（旧声明 `>=22.19` 就比宿主宽两代，用户在 Node 22 上 `npm i` 通过、插件在宿主里静默不可用）。统一题库池使用内置 `node:sqlite`（22.5.0 引入但需 `--experimental-sqlite`，23.4.0 起免 flag） |
| DSH 宿主 | `engines.dsh` = `>=0.2.3-alpha.1`（**只设下界，真正零上界**） | 宿主 `app-boot` 以 `includePrerelease:true` 求值 `engines.dsh`，且**该字段独占决定权**（有它时 peer 被忽略）。单下界写法在宿主口径下对**任意未来版本**恒真（实测含 `0.3.2-rc.1` / `1.0.0-rc.1` / `9.9.9-rc.1`），这是唯一能真正做到「不限制上界」的形态——逐段枚举 `\|\| >=0.4.0-0` 反而必然漏掉未来 minor。<br>⚠️ `peerDependencies['@deepseek-ai/dsh']` 是**另一条独立通道**（只影响 npm 安装期），走 node-semver 默认语义，必须逐 minor 写 `-0` 分支才不误拒 rc 宿主，因此**它与 `engines.dsh` 刻意不同源**（强行同源必让一方次优）。<br>0.4+ 尚无公开升级指南，按前向兼容预期声明 |
| **`git`** | 任意近期版本 | **题库管理靠 `git` 浅克隆下载数据**（`repoManager.ts` 的 `spawn('git', …, { windowsHide: true })`）；无 git 时安装会受控报错而不会崩宿主 |
| 磁盘 | 必选约 **360MB**，全量约 **2.2GB** | 按需分层安装，可选包不必一次拉全 |
| 网络 | 首次装数据需可访问 GitHub HTTPS（或自备 HTTPS 镜像） | 显式代理/镜像；保留证书校验，SSH remote 只用于推送 |

## 📦 安装

### 方式一：npm（推荐）

```bash
# 在 DSH profile 中作为 bundle 引入（版本以 npm 最新为准：1.13.1）
npm install dsh-kaogong

# 或用 DSH 自带插件命令（把 npm 包装进当前 profile）
npx @deepseek-ai/dsh plugin add dsh-kaogong
```

npm 包内已包含 `cordis.patch.yml`（bundle 声明 `dsh.bundle.patch` 指向它）与 `data/study-plan.md`（学习计划模板），
**装完即注册双入口**，无需额外构建。

> 📌 自 v1.13.1 起修复：1.11.0 / 1.12.0 / 1.13.0 的 npm tarball **缺失 `cordis.patch.yml`**（`files` 白名单漏列），
> 导致按 npm 安装的 bundle 缺 patch。现已在白名单补入，并由 smoke 的 `R28` 断言实测守卫（`npm pack --dry-run` 校验）。

### 方式二：GitHub 源码

```bash
git clone https://github.com/xuanyuanchumo/dsh-kaogong.git
```

然后在 DSH 内：

```
plugin_manager install_bundle <克隆目录>/dsh-kaogong
```

源码安装会由 `prepare` 脚本自动构建（`tsc` → `scripts/bundle-client.mjs` 合并为宿主单文件 combo），
因此需要能安装 `devDependencies`（TypeScript）。若构建失败，先在该目录执行 `npm install && npm run build`。

### 方式三：插件市场

本插件已收录于 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)（`category: tools`），
可在支持该索引的插件市场/面板中搜索 **`dsh-kaogong`** 安装。

## 🗂 首次使用：安装题库数据

1. 打开左栏「📚 考公学习」→ **📦 题库管理**
2. 若 GitHub HTTPS 不通，在「镜像代理」填自备 HTTPS 前缀并保存；能否使用以保存后真实下载为准
3. 点「🚀 **一键安装全部必选**」（服务端队列化，并发 2 自动补位，可看批次进度条），也可逐项安装：

| 级 | 仓库 | 体积 | 装完可用的功能 |
|---|---|---|---|
| 必选 | `huasheng13` | 336KB | 花生十三体系方法论（25 篇 + BM25 检索） |
| 必选 | `xingcezhenti` | 341MB | 行测刷题（58,890 题） |
| 必选 | `gk-tuxing` | 19MB | 图形推理（354 题） |
| 推荐 | `gwy-zhenti` | 626MB | 真题卷（数量见上方「能力事实」）/ 整卷模考 / 申论评改 |
| 推荐 | `GongkaoNaoku` | 120MB | 五维标注题源（27,506 题，摄入统一池） |
| 推荐 | `kaogong-skill` | 3MB | 专题「另见」区的十主题方法论 |
| 可选 | 其余 9 个 | 见面板列表 | 检索增强 / PDF 试卷 / 笔记模板 / 面试素材 |

> 体积以面板分级列表为准（单一事实源 `REPOS_META`），本文不写死合计值，避免漂移。

**面板自带的故障恢复能力**（cycle-20）：

| 能力 | 行为 |
|---|---|
| 半成品自动清理 | clone 中断留下的空目录会被自动清理并重装（不会卡在「目录已存在拒绝覆盖」） |
| 作业历史 | 「🕘 最近作业」保留失败原因与耗时，上次为什么失败一目了然 |
| 健康巡检 | 空仓库 / 缺 `.git` / 半成品会被显式徽章标记，不再混在「已安装」里 |
| 旧根提示 | 切换数据根后提示「旧根仍有 N 个仓库（数据未删除）」+ 一键切回 |
| 空间与可写预检 | 面板显示可用磁盘空间；安装前校验数据根可写与上游地址形状 |
| 配置校验 | 数据根须为绝对路径、镜像须为 http(s)，非法输入不落盘 |

装完即可用。未装对应数据时相关视图会**诚实降级并给出安装引导**，不会白屏、不会假报成功。

## 🔧 升级 / 卸载 / 自检

**升级**

```bash
npm install dsh-kaogong@latest      # 或 plugin_manager upgrade / 重新 install_bundle
```

升级代码不影响已下载的题库数据与学习进度（**v1.16 起用户数据外置**：进度/错题本/配置在 `~/.dsh/kaogong/`（`DSH_HOME` 感知，`KG_DATA_DIR` 可覆盖），与包彻底分离——市场/npm 升级整目录替换包也不丢数据；旧版本包内数据在首次启动时自动原子迁移到新位置，`📦 题库管理` 面板「🛡 数据安全」卡可查位置与迁移状态）。

**卸载**

```
plugin_manager remove_bundle dsh-kaogong     # 仅移除插件
```

题库数据与进度**不会被删**；如需彻底清理，删除数据根下的对应仓库目录与 `~/.dsh/kaogong/progress/` 即可。

**自检（三条命令，判断装没装对）**

```bash
git --version                     # 题库管理前置
# 插件侧：确认版本与能力注册
curl -s http://127.0.0.1:51093/kaogong/api/capabilities | head -c 300
# 预期含 "version":"<当前版本>"、6 个工具、端点数量见 docs/facts.json（勿在本文写死数字）
```

界面自检：左栏出现「📚 考公学习」图标 → 点击进入 → 「📦 题库管理」显示仓库清单（16 项）即正常。

## ✨ 核心特性

| | |
|---|---|
| 🏠 **宿主原生** | DSH Web GUI 双入口：左栏「考公学习」全屏沉浸面板 + 右侧 Sidebar 并排标签；同源路由零 CORS，**非 iframe** |
| 🗄️ **统一题目池** | **`.kaogong.db` 项目自有知识库**（v1.31 起）：**62,367 题**（统一指纹/跨源内容级去重后实测；2027-01-02 固定上游全新建池口径，随安装题库集合与上游版本变化）+ **482,195 条关系边** + **230,871 处出处** + 跨源解析多版本对照（`/api/pool/analysis-versions`）（保留差异并溯源到 source_id）· **跨源聚合**（27,453 题跨源出现 → 合并为 1 条 + 列出 N 处出处）· **FTS5 中文全文检索**（19–38ms）· **分层抽题**（复用 SRS 弱点权重）· 白盒健康快照（8 项质量指标，判据来自 SQL）· **可重建**（上游只读；v1.34 起重建跑 **worker 线程**，全量重建期间宿主零阻塞、读请求走只读连接照常服务） |
| 📦 **一键式题库管理** | 必选/推荐/可选三级分装 · `git` 浅克隆/更新/删除 · 目录浏览 · 自定义数据根 · 镜像代理 · 作业实时日志与取消 · **「关于本项目」卡**（GitHub/Release/Issue/npm 一键跳转） |
| 🔒 **跨项目隔离** | 进度 / 专项记忆 / 图谱缓存 / 方法论链路计数全部按工作区命名空间分槽——不同项目互不污染；Windows 子进程静默（`windowsHide`，无控制台闪现） |
| ✏️ **智能刷题** | 58,890 题行测真题 · 五箱 SRS 错题本（答错收集 → 回炉升箱 → 掌握）· 弱点加权抽题 · 键盘流 |
| 💾 **专项刷题记忆** | 进入刷题 / 图形推理自动显示「上次练到 xx 的 xx 题」，一键跳回原题 |
| 📚 **真题卷（见「能力事实」）** | 申论 944 / 行测 739（2008–2026）· 科目/省份/年份三维筛选 · 材料逐份折叠 · 题目配图 · **三模式**（📝答题=限时+服务端判分 / 🎓学习=单题即判即析 / 📖全卷=答案对照） |
| ✍️ **申论离线评改** | 零模型规则引擎：采分点覆盖 50% + 结构 20% + 字数 15% + 语言 15%；大作文五档字数分档 |
| ⏱ **整卷模考** | 限时倒计时 · 服务端判分（答案不下发，防作弊）· 模块得分分布 · 历史战绩 |
| 🧠 **五维标注刷题** | 27,506 题带五维标注（考点定位 / 推理链 / 最快解法 / 易错点 / 母题思维）· 10,647 题含图；**已并入统一题库**——按考点/题型直接检索，或在刷题页按题型开卷 |
| 📖 **花生十三体系方法论** | 25 篇六模块语料 · **BM25 中文检索**（bigram + 单字）· 覆盖矩阵（0.9756，缺口如实暴露）· 74 题配套练习 · 白盒消费链路 |
| 🕸️ **交互图谱** | Canvas 2D 力导向（FR 模型）· 三布局（力导向/分层/环形）· 边流动粒子 · 五档着色 · 小地图 · 路径分析 · 导出 PNG · **子图按需加载**（1/2 跳邻域 + 反向可达影响面，大图提速探索） |
| 📡 **白盒可观测** | 生命周期状态机 · 能力对账（注册 → 生产 → 消费三态灯）· 端点性能表 · 延迟分位阶梯 · 吞吐×延迟四象限 · **方法论链路卡** · 诊断导出 |
| 🔌 **可选 AI 增强** | **6 个**宿主工具（`kaogong_launch` / `ai_tutor` / `ai_plan` / `ai_shenlun` / `ai_essay_review` / **`ai_method`**）把离线基线分+方法论交模型深度点评；工具调用卡**语义化呈现**（v1.26 接入宿主 presentCall/presentResult UI 展示契约：图标标题+参数摘要，不再是生硬的命令行样式）；**无模型时全部离线功能不受影响** |

### 界面预览

| 仪表盘 | 知识图谱 | 白盒可观测 | 题库管理 |
|---|---|---|---|
| ![dashboard](./assets/screenshot-1-dashboard.png) | ![graph](./assets/screenshot-2-graph.png) | ![observability](./assets/screenshot-3-observability.png) | ![repos](./assets/screenshot-4-repos.png) |

## 📖 花生十三体系方法论

> 入口：**🎯 专题 → 📖 方法论**（**不设独立一级导航**，这是刻意的信息架构选择；分区锚点 `data-kg-hub-tab=method`）。

- **语料**：25 篇（20 references + 5 examples，约 336KB），上游 [huasheng13-skill](https://github.com/WangJunqing-coder/huasheng13-skill)。
  **不随 npm 包分发**：由「📦 题库管理」统一下载到 `<数据根>/huasheng13`，与其它题库走**同一条**安装/更新/删除链路（无内置旁路）。
  未安装时 6 个端点**诚实降级**（`degraded:true` + 安装引导），装好后 **3 秒内自愈、无需重启**。
- **六模块覆盖**：资料分析 1 / 数量关系 1 / 言语理解 **0.889** / 判断推理 1 / 常识判断 1 / 申论 1 → `overall = 0.9756`（40/41）。
  `yanyu` 的 0.889 是**真实缺口**（专项突破篇缺公式），不是缺陷；常识/申论不考公式，覆盖矩阵按 `dims` 不计公式维度（否则会产生**假阴性**）。
- **BM25 检索**：`k1=1.2, b=0.75`，字段加权 title×3 / heading×2 / body×1；中文用字符 bigram + 单字双粒度（零依赖、无分词库）。
  服务端只做尾部裁剪（`score < max(1.0, top×0.15)`，**永远保留首条**）+ 三档 `confidence`（high/medium/low）+ `phraseHit`；
  **低置信度结果不丢弃**，靠提示让调用方判断（阈值过滤会误杀「数量 / 判断」这类真实短查询）。
- **74 题配套练习**：资料 10 / 数量 18 / 言语 15 / 判断 18 / 申论 13。其中 **32 题有字母答案可自动判分**，
  **42 题文字作答走「查看解析 + 自评」**（数量 18、申论 13、判断 8、资料 2、言语 1）——**不臆造字母答案**。
- **白盒链路**：`/api/huasheng13/trace` 输出真实端点命中 / p50 / p95 / 检索命中率 / 最近事件，`📖 方法论链路` 卡与图表面板同源消费。
- **结构**：分区主视图 = 花生十三体系（`data-kg-hs13-root`）；底部「▸ 另见：kaogong-skill 十主题」默认折叠，
  并明确标注其依赖外部仓库（`kaogong-skill` 已从必选降为**推荐**）。

> 适配库开发规范（25 篇清单 / 新增语料四步法 / 检索与覆盖口径 / 降级语义）见 [docs/agents/METHODOLOGY.md](./docs/agents/METHODOLOGY.md)。

## 🗂 数据根与题库管理

**数据根解析优先级**（高 → 低）：

| 优先级 | 来源 | 说明 |
|---|---|---|
| 1 | 环境变量 `KG_REPOS_DIR` | CI / 高级用户 |
| 2 | `data/repos-config.json` | 题库管理面板「保存根目录」写入 |
| 3 | 开发态上级目录 | 目录内含任一已登记题库仓库时自动识别 |
| 4 | `data/repos/`（托管默认） | npm 安装态，配合一键克隆 |

**管理面板能力**：安装（`--depth 1` 浅克隆）· 更新（`pull --ff-only`）· 删除（仅清数据目录，进度不受影响）· 目录浏览 ·
作业实时日志与取消 · 并发上限 2 · 非 git 目录保护（拒绝覆盖用户数据）· 路径穿越防线 ·
安装/换根后 `paperIndex` / `naoku` / `graphCache` 三级缓存自动失效重建。

**安全边界**：仅绑定 `127.0.0.1`；UI 只读仓库内容；唯一写路径是判分/进度；子进程只执行固定 `git` 子命令并 `windowsHide`。

## 🏗 架构

```
src/
├── shared/manifest.ts     # 能力单一事实源：端点/工具/视图/lifecycle + REPOS_META(16) + HUASHENG13_META(25 篇) + 图算法族
├── adapters/              # 数据源适配层（16 仓库只读隔离）
│   ├── repoData / paperData(索引+快照+分块预热) / paperParse / naoku(node:sqlite) / tuxing
│   ├── huasheng13(BM25+覆盖矩阵) / huasheng13-text(分词等纯函数)
│   ├── poolDb.ts          # L3 存储层：.kaogong.db schema(10 表+FTS5) / UPSERT / 事务
│   ├── poolSources.ts     # 源注册表（可扩展性：新增源=加一条，主流程零改动）
│   ├── poolSourceImpls.ts # 各源摄入实现（L2：唯一认识上游格式处）
│   └── poolIngest.ts      # 摄入编排器（重建/增量重建，无源硬编码）
├── server/
│   ├── dataRoot.ts        # 数据根四级解析 + repos-config 持久化
│   ├── repoManager.ts     # 题库管理域：git 作业/校验/镜像/浏览/删除
│   ├── methodologyApi.ts  # 花生十三体系方法论域（6 端点 + trace 分槽）
│   ├── http.ts            # 域链分发 + 信标 + 遥测 + 图谱 + 崩溃安全启动 + 同源挂载
│   ├── ws.ts / srs.ts     # 工作区命名空间隔离 / 五箱 SRS + 专项记忆
│   ├── poolApi.ts         # 统一题目池域（9 个 /api/pool/* 端点 + 供数练习链路）
│   ├── poolObservability.ts # 白盒健康快照（8 项质量指标 + 摄入诊断）
│   └── paperApi / naokuApi / tuxingApi / dataApi / topicTree
├── host/index.ts          # Cordis Host 半：同源路由(主) + 端口兜底 + 6 个工具
├── client/                # Cordis Client 半（14 模块，构建期合并为宿主单 combo）
│   ├── client.ts          # 双入口注册 + 视图分发 + 通道探测
│   ├── study-view / papers-view / graph-{view,engine,physics,transition,canvas,analytics}
│   ├── huasheng13-view + huasheng13-md   # 方法论五分区 + 零依赖 markdown 渲染
│   ├── obs-view           # 白盒管理面板
│   ├── repos-view         # 题库管理面板
│   └── pool-view          # 统一题库视图（库状态+跨源检索+单题聚合）
└── ui/                    # 零依赖 SPA 兜底页（独立端口通道）
```

**双通道**：宿主同源 `/kaogong/*`（主，零 CORS）→ 独立端口 `127.0.0.1:8400-8404`（兜底，信标发现 + adopt 复用）。

**关键机制**：崩溃安全（`listen` 错误 Promise 受控回传，绝不击杀宿主）· 热重载竞态防线（本代资源闭包持有）·
工作区隔离（`?ws=` → slug+sha1 分文件）· **零 npm 运行时依赖**（Node 标准库 only）· **数据与代码分离**（包内不携带题库与方法论语料）。

## ❓ 故障排查（FAQ）

<details>
<summary><b>装完看不到左栏「考公学习」入口</b></summary>

1. 刷新 GUI（`F5`）；Client 半靠 Web GUI 加载，刷新后才注册双入口。
2. 确认 bundle 真的装配了：profile 的 `package.json` 依赖里应有 `dsh-kaogong`。
3. 看启动日志有无 `dsh: skipping profile bundle "dsh-kaogong"` —— 出现即为 **peer 版本不匹配被跳过**，
   按日志提示调整 DSH 版本或放宽 peer 范围。
4. 若日志报 `import failed` / `Cannot use import statement outside a module`：说明装的包里 client 产物不是合并后的
   combo（见下方「版本 1.13.0 及更早」）。
</details>

<details>
<summary><b>方法论视图提示「语料未安装」</b></summary>

这是**预期降级**，不是 bug：方法论语料要经「📦 题库管理」安装。
去 **题库管理 → 必选包 → 安装 `huasheng13`**（336KB），完成后 3 秒内自愈，**无需重启宿主**。
</details>

<details>
<summary><b>题库安装失败 / 一直卡住</b></summary>

- 先确认 `git --version` 可用（题库管理靠 git 子进程）。
- 日志里 `REPO_TIMEOUT` 表示连接/传输预算内无进展，`REPO_NETWORK_FAILED` 表示 DNS、连接或流重置，`REPO_TLS_FAILED` 表示证书未通过。核对 `HTTPS_PROXY`/`NO_PROXY` 后重试；有已核实可达且内容一致的自备 HTTPS 镜像时再设前缀（公网不接受明文 HTTP，凭据/查询串也不进前缀）。必要时取消作业等真实停止后重装。不会自动关闭 TLS 校验或来回切 SSH。
- 若提示「目录已存在但不是 git 仓库」：为保护你的数据拒绝覆盖，先手动删除该目录再装。
</details>

<details>
<summary><b>端口 8400 被占用 / 弹出端口冲突</b></summary>

独立端口只是**兜底通道**。宿主同源路由正常时根本不用它；
若被占用，插件会自动在 `8400-8404` 区间寻找可用端口，或 adopt 已有实例，不会崩宿主。
</details>

<details>
<summary><b>数据下载到了别处 / 想换数据根</b></summary>

用 **题库管理 → 数据根与镜像代理 → 保存根目录**（写入 `data/repos-config.json`），
或设环境变量 `KG_REPOS_DIR`。换根后缓存自动失效重建，进度按 `?ws=` 命名空间仍各自独立。
</details>

<details>
<summary><b>升级后版本号没变</b></summary>

端口/界面读的是**已装载**的那份产物。升级 npm 包后需要让宿主重新装载：
在插件管理里对 `dsh-kaogong` 做一次 `disable → enable`（热重载），或重启宿主。
</details>

<details>
<summary><b>用 1.13.0 或更早的 npm 包安装，插件完全不生效</b></summary>

那三个版本（1.11.0 / 1.12.0 / 1.13.0）的 tarball **漏了 `cordis.patch.yml`**，bundle 因此缺 patch。
**升级到 1.13.1 或更新**即可；该缺陷已由 `R28` 断言（`npm pack` 实测）永久守卫。
</details>

<details>
<summary><b>无模型 / 无网络能不能用</b></summary>

能。全部核心功能（刷题、SRS、真题卷、模考、申论离线评改、方法论检索、图谱、白盒面板）都是**离线规则引擎**，
6 个 AI 工具只是可选增强：没有模型时它们自然用不上，不影响其余功能。
</details>

## 🙏 致敬上游（全部数据与成果归原作者）

本插件仅做整合、解析与可视化。题库数据与解题方法论均来自以下开源仓库（排名不分先后）：

| 仓库 | 作者 | 内容 |
|---|---|---|
| [huasheng13-skill](https://github.com/WangJunqing-coder/huasheng13-skill) | [@WangJunqing-coder](https://github.com/WangJunqing-coder) | 花生十三体系方法论 25 篇（六模块 + 策略 + 练习） |
| [xingcezhenti](https://github.com/ERRRC/xingcezhenti) | [@ERRRC](https://github.com/ERRRC) | 515 套卷 58,890 题行测真题库 |
| [kaogongzhentizhengliu](https://github.com/ERRRC/kaogongzhentizhengliu) | [@ERRRC](https://github.com/ERRRC) | 22,375 篇考点重组深度笔记 |
| [GongkaoNaoku](https://github.com/jangviktor-web/GongkaoNaoku) | [@jangviktor-web](https://github.com/jangviktor-web) | SM-2 引擎 · 27,506 题五维深度标注 |
| [AdministrativeAptitudeTest](https://github.com/jecoat/AdministrativeAptitudeTest) | [@jecoat](https://github.com/jecoat) | 近二十年国考省考选调生试卷 PDF |
| [NovaForge](https://github.com/SiriusFzh/NovaForge) | [@SiriusFzh](https://github.com/SiriusFzh) | 通用笔记模板（LaTeX/Typst/Markdown） |
| [kaogong-skill](https://github.com/KeWang0622/kaogong-skill) | [@KeWang0622](https://github.com/KeWang0622) | 考公 AI 技能包（出题/讲解/批改/复盘） |
| [sakib](https://github.com/vsakib/sakib) | [@vsakib](https://github.com/vsakib) | 公考知识文档库 |
| [developer2gwy](https://github.com/miss-mumu/developer2gwy) | [@miss-mumu](https://github.com/miss-mumu) | 程序员上岸公考实践指南 |
| [gwy-zhenti](https://github.com/ProfessorZhi/gwy-zhenti) | [@ProfessorZhi](https://github.com/ProfessorZhi) | 国考省考行测申论图文真题（上游仓库自报 1,683 套；本仓池内实测见「能力事实」） |
| [Exam_Database](https://github.com/869909419/Exam_Database) | [@869909419](https://github.com/869909419) | 多渠道考公素材题库 |
| [qiuzhao-epi-bank](https://github.com/Timothy-yqw19/qiuzhao-epi-bank) | [@Timothy-yqw19](https://github.com/Timothy-yqw19) | 秋招行测/银行 EPI 刷题（697 题 PWA） |
| [xingce-app](https://github.com/YMDHZBSJ/xingce-app) | [@YMDHZBSJ](https://github.com/YMDHZBSJ) | 离线行测 App（22,298 题） |
| [gk-tuxing](https://github.com/Cha551/gk-tuxing) | [@Cha551](https://github.com/Cha551) | 图形推理真题 354 道逐题解析 |
| [civil-exam-agent](https://github.com/tongnian0666-code/civil-exam-agent) | [@tongnian0666-code](https://github.com/tongnian0666-code) | 公考督导智能体系统 |
| [yunduanqiqu](https://github.com/hwlvipone/yunduanqiqu) | [@hwlvipone](https://github.com/hwlvipone) | 申论范文/面试真题/素材分享 |

同时感谢 [DeepSeek Harness](https://github.com/deepseek-ai) 宿主提供 `webServer` 同源路由、slots 席位、工具注册与热重载等能力面。

## 🧪 开发与验证

```bash
npm run build        # tsc 类型门 → scripts/bundle-client.mjs 合并 25 模块为宿主单 combo → assert-combo 终检
npm run test:all     # 单命令全链：build（tsc+bundler+combo 守卫）→ 真实 Cordis Loader e2e（21 断言，三层隔离）→ vitest 全量
                     # tests/ 分域体系：unit（纯函数直测）/ smoke（多域端点契约+静态守卫）/ render（多旅程真实 React）/ e2e（loader）
                     # 覆盖：SRS 闭环/图谱算法确定性/题库管理/方法论 HS13/工具展示契约/打包卫生 R28/
                     # 真题卷三模式/白盒面板/记忆横幅/数据外置/补录旅程/重建安全 C61——旧 4173 行双单文件已分域退役
```

**沙箱验证（禁主力直测）**：`node ../_dshcli/node_modules/@deepseek-ai/dsh/lib/bin.js --profile sb-kaogong --port 3181 --no-open`

## 🤝 贡献

欢迎 issue 与 PR。请先读 [CONTRIBUTING.md](./CONTRIBUTING.md)（gitflow 双线模型 + Conventional Commits + PR 清单）
与 [分支策略](./docs/agents/BRANCHING-STRATEGY.md)（develop 为统一开发主线，feature/* → develop，release → main）。
版本变更见 [CHANGELOG.md](./CHANGELOG.md)。

ANIC 质量流程：`.cycles/`（intent → spec → plan → G0–G3 门禁 → 归档；L4 全自主 + 人类门禁授权）。
工程纪律见 [AGENTS.md](./AGENTS.md)（当前生效事实基线），事故簿见 [docs/agents/INCIDENTS.md](./docs/agents/INCIDENTS.md)，Agent 开发文档见 [docs/agents/](./docs/agents/)（含 [METHODOLOGY.md](./docs/agents/METHODOLOGY.md) 适配库规范）。

## 🔎 收录与搜索（市场 / npm / GitHub）

**词条**：考公 · 公考 · 公务员考试 · 行测 · 申论 · 刷题 · 错题本 · 真题卷 · 花生十三 ·
方法论 · 知识图谱 · 离线题库 · SRS 记忆 · DeepSeek Harness 插件 · DSH 插件。

| 渠道 | 入口 | 备注 |
|---|---|---|
| **插件市场** | [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)（已收录，`category: tools`） | 条目声明 `dsh.bundle`，`dsh plugin add` 可装；收录由维护者评审 |
| **npm** | [`npm i dsh-kaogong`](https://www.npmjs.com/package/dsh-kaogong) | 预构建安装，免 `allowBuilds` 构建授权 |
| **GitHub** | [xuanyuanchumo/dsh-kaogong](https://github.com/xuanyuanchumo/dsh-kaogong)（topic `dsh-plugin`） | 源码安装 / issue 反馈 |
| **市场卡片** | `icon-180.png`（GitHub 托管位图）+ `screenshots.json`（4 图） | 符合市场图标与截图规范 |

### 能力事实（维护者可对代码核对）

<!-- gen:facts:begin -->

<!-- 本节由 scripts/docs/sync-readme-facts.mjs 从 docs/facts.json 生成，勿手改。 -->

| 规模项 | 数值 | 数据来源 |
|---|---|---|
| 统一题库池 | **62,367 题** | 本机 `.kaogong.db` 的 `question` 表实测 |
| 真题卷 | **1,669 套** | 本机 `.kaogong.db` 的 `paper` 表实测 |
| 知识关系边 | **482,195 条** | 本机 `.kaogong.db` 的 `relation` 表实测 |
| 上游数据仓库 | **16 个上游仓库** | `REPOS_META`（manifest 单一事实源） |
| 服务端点 | **83 个端点** | `CAPABILITIES.endpoints`（manifest 单一事实源） |
| 宿主 AI 工具 | **6 个 AI 工具** | `CAPABILITIES.tools`（manifest 单一事实源） |
| 原生视图 | **16 个视图** | `CAPABILITIES.views`（manifest 单一事实源） |

> 题量/卷数/关系边数为**本机统一库实测值**，随安装的题库集合变化；不同机器的数值会不同。重新生成：`npm run facts:gen`。
<!-- gen:facts:end -->

端点/工具/视图/仓库数来自 `src/shared/manifest.ts`（**单一事实源**）经 `docs/facts.json` 派生；
题量/卷数/关系边数从本机统一库 `SELECT COUNT(*)` 实测派生。三处都由脚本生成，**手改会被 `docs:check` 拒绝**。

**测试质量不进 facts**：测试数字是「跑出来的」而不是「声明出来的」，唯一质量门是 `npm run test:all` 的退出码
（见 `gen-facts.mjs` 头部对「自我声明式假门禁」的说明）。

## ⚖️ 许可与免责

- 本插件**代码**：MIT（见 [LICENSE](./LICENSE)）。
- **题库数据与方法论语料**：版权归各上游仓库及其作者所有，请遵循各自许可；**本插件不重新分发任何数据**。
- 方法论内容基于花生十三**公开**教学体系整理；速算方法（截位直除 / 415 份数 / 假设分配 / ABRX 等）为公考培训行业通用方法，非独家版权；
  示例题使用公开真题或自编数据，不收录任何付费课程原题与讲义原文。
- 仅供个人学习备考使用；题目答案与解析的准确性以上游仓库为准。
