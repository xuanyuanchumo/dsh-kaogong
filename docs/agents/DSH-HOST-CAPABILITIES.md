---
title: DSH 宿主能力盘点
status: current
updated: 2026-11-26
---
# DSH 宿主能力盘点

> 目的：明确「宿主给了什么」，已用哪些、还能用哪些。新增功能前先查本表，避免重复造轮子或误判平台限制。
> 依据：`dsh-plugin-dev-kb` 知识库（`site/reference/subsystems/*`）+ 本项目真机实测。

## 一、已使用的能力

| 能力 | 入口 | 本项目用法 | 关键约束（踩过的坑） |
|---|---|---|---|
| **同源 HTTP 路由** | `ctx.inject(['webServer'], cb)` → `ws.register({kind:'prefix', path:'/kaogong', handler})` | 面板内所有 API 走同源 `/kaogong/api/*`，无 CORS | webServer 是**懒到达**服务；`ctx.get()` 首启拿不到，`ctx.on('webServer')` 不是事件 → 必须 `ctx.inject`（R10） |
| **工具注册** | `ctx.tools.register({name, description, parameters, output, execute})` | 6 个工具：`kaogong_launch` / `ai_tutor` / `ai_plan` / `ai_shenlun` / `ai_essay_review` / **`ai_method`**（v1.13，花生十三体系检索） | `output: {schema, render}` 是宿主强制项，缺了注册失败 |
| **左栏面板席位** | `sidebar.panellist.register({id, order, label()})` + `main` keyed slot | 左栏「📚 考公学习」全屏面板 | 图标 svg 根必须带 `data-dsh-panel-entry=<panelId>`；**不要自己绑 click**（shell 事件委托，自绑会双触发） |
| **右侧标签席位** | `sidebarRightTabs.register({id,kind,priority,keepMounted,title,guide})` + `sidebar.right.pane.tab` keyed slot | 右侧「考公学习」并排标签 | 双注册必须**同 id**；`guide` 字段必须是函数不是字符串 |
| **Client Slots** | `ctx.slots.register()` | 上述两种席位的落点 | slot 是类型化 React 组合；功能插件**不得 import 其他插件的组件** |
| **Cordis 服务注入** | `inject: [...]` / `ctx.inject(deps, cb)` / `ctx.get(name)` | client 侧 `['slots','locale']`；host 侧 `['webServer']` | client 的 `dsh.client.inject` **只能声明 boot 图里真实存在的包**，声明不存在的包会永不激活（R11b） |
| **样式** | `styles.insert(css)`（可能不存在）→ `<style>` 兜底 | 全部 UI 样式 | combo 环境未必有 `styles` 全局（R11） |
| **本地化** | `ctx.locale.register({...})` | 面板文案 `t()` | 注册必须在 `try/catch` 内，locale 服务缺失时降级为原文 |
| **生命周期/热重载** | `ctx.effect(fn, label)` | 路由挂载、样式注入 | 本代资源一律闭包局部变量；模块级可变状态 + cleanup = 热重载竞态源（R7） |
| **兼容性闸门** | `package.json` 的 `engines.dsh`（**唯一判定源**）+ `peerDependencies` + `dsh.compatibility.dshReleases`（**元数据，宿主不读**） | `engines.dsh` 与 peer 同源：`>=0.2.3-alpha.1 \|\| >=0.3.0-rc.0`——**只设下界、不设上界**（见下方 cycle-35 取证与 cycle-39 安全抬升）。下界抬到 0.2.3-alpha.1 是因为更早版本未声明 `auth` 的路由默认公开；node-semver 对不含预发布标签的比较符会静默排除所有 rc 版，故每段必须带 rc/alpha 分支；awesome-dsh-plugin 贡献规范明文要求 | 缺声明时 guardian 报「兼容性未知」，闸门无法保护 |
| **Plugin Manager** | `plugin_manager install_bundle / set_plugin` | 安装与热重载 | 重装前先 `remove_bundle`；`link:` 挂载改源码即刻生效 |
| **Node 内置能力** | `node:sqlite`（22.5.0 引入但需 `--experimental-sqlite`；**23.4.0 起免 flag**）、`node:crypto`、`node:fs`、`node:child_process` | 深度题库只读查询、签名、索引、**题库一键克隆（spawn git）** | `node:sqlite` 必须**动态 import**（顶层 import 会让旧 Node 整插件加载失败）；spawn 必须 `windowsHide:true`（否则 Windows 每次调用闪控制台窗口，v1.12 修）+ `on('error')` 接住 + `GIT_TERMINAL_PROMPT=0` 防无 TTY 挂起。**版本纪律（BL-COMPAT-02）**：本插件 `engines.node` 与宿主自身门槛对齐为 `^24.22.3 \|\| >=26.13.1`；旧文档写「22.19+」既不准确（该区间需 flag）又会与宿主门槛漂移成错误指引 |
| **插件市场元数据** | `dsh.bundle.patch` + `dsh.client` + `icon.svg` + `assets/icon-180.png` + `screenshots.json` + GitHub topic `dsh-plugin` | awesome-dsh-plugin / dsh-market 收录形态（v1.12 齐备） | 市场条目 YAML 只放 `data/plugins/<owner>__<repo>.yml` 一个文件提交；npm 包的 `repository` 字段必须回指仓库（自动关联下载量） |

## 二、尚未使用、但值得接的能力

| 能力 | 潜在用法 | 备注 |
|---|---|---|
| ~~Conversation 视图 target~~ | ~~把题目卡片渲染进会话流~~ | **已用更轻方案实现**：`conversation.input.left`（见上表），不接管会话流 |
| **API Gateway 类型化调用** | 面板调用宿主服务（如 `sessions.scope`）已有，但未用 `ctx.apiGateway` 做类型化 RPC | 当前用 `fetch` 同源，够用；跨进程场景才需要 |
| **Toast / 通知** | 答题正确/升级提示用宿主统一 toast 而非自绘 | 需查 `ui-notifications` 类型 |
| **设置页** | 把「每日目标 / 模块权重 / 主题」放进宿主设置面板 | 需 `ui-settings` 扩展点 |
| **文件上传/工作区** | 导入用户自己的错题集 | 需 `workspace-files` 或 `file-upload` 能力 |
| **Terminal / Job** | 批量导入题库（后台任务 + 进度） | 大文件解析已够快，暂不需要 |

### 兼容性闸门的真实判定逻辑（cycle-35 源码级取证）

> 取证方式：从 `resources/app.asar` 解出 `@deepseek-ai/dsh-app-boot/lib/index.js`，
> 读 `unmetRequirements()` / `evaluatePluginCompatibility()` 的实现。宿主版本 **0.3.0-rc.1**
> （`/api/status.dshVersion` 与启动日志 `dshVersion` 双向确认）。

| 声明字段 | 宿主是否读取 | 实际语义 |
|---|---|---|
| `engines.dsh` | **是（有则唯一生效）** | `satisfies(runtimeVersion, range, { includePrerelease: true })`。**存在即忽略所有 peer** |
| `peerDependencies['@deepseek-ai/dsh*']` | 仅当缺 `engines.dsh` | 同一 `satisfies` 口径；`workspace:^/~/*` 视为当前运行时 |
| `dsh.compatibility.dshReleases` | **否（零引用）** | 在 asar 头部与 app-boot 全文中检索 `dshReleases` 命中 **0** —— 它不是闸门，只是社区元数据 |
| `compatibility.json`（profile 级） | 是 | 唯一放行通道：`dsh plugin allow-version` 写入的 exact-version 豁免 |

**由此得出的两条硬结论：**

1. **`dshReleases` 不能当闸门写进文档**。此前文档称「三处都声明才有效」是失真的——
   真正决定安装/启动是否被拒绝的只有 `engines.dsh`（及其 peer 回退）。本文件已按实测口径改写。
2. **上界 `<0.4.0-0` 是自伤**。判据以 `includePrerelease: true` 求值，`<0.4.0-0` 语义上排除整个
   0.4 系列（含 `0.4.0-rc.1`）——而插件对 0.4 的适配根本没有被验证过就**预先拒绝**用户。
   正解 = 只设下界（`>=0.3.0-rc.0` 等分段），让「未验证不等于不兼容」成立：新宿主上插件照常加载，
   真正不兼容时由运行期诚实降级与白盒面板暴露，而不是在门口把用户挡走。
   这也与成熟插件（`dsh-context` 的 `engines.dsh: >=0.2.0-rc.2 || >=0.2.1-rc.2 || ... || >=0.3.0-rc.1`）一致。

> 回归守卫：`tests/smoke/packaging.test.mjs` 断言 `engines.dsh` 与 peer 同源、且**不含 `<0.x` 上界**；
> 同时断言 `engines.dsh` 对宿主实跑版本（0.3.0-rc.1）求值为 true。

## 三、能力边界（不要指望的）

| 想法 | 现实 |
|---|---|
| 在 client 里 `import('./utils.js')` | ❌ combo `require` 只解析**包级**模块，无相对路径 |
| client 里用 JSX / TS | ❌ 无构建步骤，源码直接加载 |
| 用 `ctx.on('webServer', …)` 等服务 | ❌ 不是事件，永不触发 |
| 在 `apply` 外保存状态跨热重载 | ❌ 会导致新代拿到旧代状态（R7） |
| 直接 `server.listen` 不 handle error | ❌ EADDRINUSE 异步报错会击杀宿主（cycle-0） |
| 依赖宿主 GUI 一定存在 | ❌ 必须有独立端口兜底（Electron / 挂载失败） |

## 四、能力使用检查清单（新增功能前）

1. 这个功能是「模型要调」还是「人要操作」？
   - 模型调 → `ctx.tools.register`
   - 人操作 → slot 席位（左栏/右栏/会话）
2. 需要服务端能力吗？→ 同源路由 + 独立端口双通道
3. 需要跨会话状态吗？→ `?ws=` 命名空间 + `data/progress/`
4. 需要长期数据吗？→ 适配器只读 + 磁盘快照
5. 会崩溃宿主吗？→ 先沙箱（`sb-kaogong`）验证，再动主力

## 五、cycle-58 DSH 规范符合度审计（对照 dsh-plugin-dev-kb）

依据知识库 `site/reference/subsystems/tools.md` + `client-modules.md` 对本轮全部改动逐条核对：

| 规范条目（KB 原文口径） | 本项目状态 | 证据 |
|---|---|---|
| `ToolDefinition.output` 必需 `{schema, render}`，`render` 是纯投影、绝不泄漏到模型请求 | ✅ 6 工具全量 `output: textOutput`；render 防御式读取（cycle-58 加固：value 非对象时降级空文本，不抛错） | `src/host/index.ts:37-42` |
| `presentCall/presentResult` 必须是 total 纯函数（live streaming + session-log replay 反复调用，只依赖入参）；**`content` 类型是 `ContentBlock[]`，不是 string** | ✅ 双 try/catch 收敛 undefined = 保留宿主兜底；**cycle-74（BL-API-14）修正 content 形状**：改为 `[{type:'text',text}]`（此前直传字符串，JS 层不校验故长期隐形）。⚠️ **内置 Web Client 不消费这两个方法**（走 `tool.call.toolview` keyed slot）——C29「声明它们可改善 GUI 卡片」的结论**已撤回**；它们只对消费 presentCall 的外接 UI 有效 | `src/host/index.ts`（`kgTextBlock`） |
| client combo factory（`window.__ModuleLoader__.load` + `return {inject,apply}`），禁裸 ESM | ✅ 22 模块拓扑序合并 + assert-combo 硬守卫；行首 import/export = 0 | `scripts/bundle-client.mjs` / `scripts/assert-combo.mjs` |
| `ctx.inject(['webServer'], cb)` 处理懒到达服务 | ✅ 同源路由经 inject；R10 已根治首启 404 | `src/host/index.ts:100` |
| sidebar 双注册 + guide 函数式字段 | ✅ 左栏 panellist/main + 右栏 tabs/keyed slot，guide 字段函数式 | `src/client/client.tsx` |
| 全组合唯一 `require('react')` 在 ui-kit | ✅ 其余模块 import {React,h} from ui-kit；jsx:"react" classic runtime | `tsconfig.json` / `ui-kit.tsx:11` |

**结论**：本轮改动未引入规范漂移；`output.render` 的 total 防御为本次审计新增加固点。KB 版本感知横幅提示镜像与宿主可能有差异——最终结论仍以 loader 真机 17/17 + combo 守卫为准。

### 附件 / 隔离 / 兼容元数据三处契约（cycle-74 · BL-API-14 · 宿主 0.3.0-rc.4 asar 取证）

| 契约面 | 宿主事实（源码级） | 本项目落点 | 易错点 |
|---|---|---|---|
| **入模图片类型** | `ImageMediaType = 'image/png' \| 'image/jpeg' \| 'image/webp' \| 'image/gif'`（`dsh-attachment/src/types.ts`）——**只有四值，不含 SVG** | `shared/media.ts` 拆两表：`IMAGE_MIME`（出图端点，含 svg）/ `ADMISSION_MIME`（入模，四值）；`imageSearchApi` 与上传控件都查入模表 | **两个语义面不可共用一张表**：出图能吐 SVG ≠ 模型能吃 SVG。共用会让 svg 放行后在 `admitPromptContent` 抛 `UNSUPPORTED_IMAGE_TYPE`，被 catch 成「模型调用失败」——用户查不到真因 |
| **会话工作区路径** | `sessions.scope(sessionId)` 返回 `AgentContext = Omit<Context,'remote'> & {remote}`——**无 `workspacePath`/`workspace`/`binding`**；全 asar 扫 `workspacePath` 仅 12 处命中，全在 `dsh-api-workspace-files` / `dsh-app-boot/profile` / chat-import，**session-controller 与 SessionSummary 零命中** | `client.tsx` `resolveWorkspaceKey` 返回 `{key, basis}`；面板显式显示「按会话隔离 / 按工作区隔离」（`data-kg-ws-basis`） | 三级兜底 `a \|\| b \|\| c` 全不命中时 **try/catch 让它静默成功** → 「看起来在工作」的分支最危险。隔离口径必须**如实标注**，不能靠代码暗示；探针保留，宿主将来补字段即自动升级 |
| **`dsh.compatibility.dshReleases`** | **宿主零引用**（全量 21454 文件 + 1754 unpacked 条目双重扫描 0 命中）；真正的闸门是 `engines.dsh`（存在即独占判定，`semver.satisfies(..., {includePrerelease:true})`） | 元数据保留但**不得当作限制**；已补 `0.3.0-rc.4`（真机版本） | 元数据陈旧是**用户可见缺陷**（市场页/文档读者会当真，㉘ 同族）；把社区元数据说成「兼容性闸门」是事实错误，已在本文件 §兼容性闸门 更正 |
