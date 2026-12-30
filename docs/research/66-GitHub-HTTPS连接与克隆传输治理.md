---
title: 66 · GitHub HTTPS 连接与克隆传输治理（BL-DATA-12）
status: current
updated: 2026-12-30
---

# 66 · GitHub HTTPS 连接与克隆传输治理

> 范围：项目内 **题库管理的 `git clone/pull`** 的 GitHub HTTPS 超时/重置与配置边界。它与上一轮 [研究 65](65-升级退出异常与真实收尾闭环.md) 的桌面更新 Host 退出是不同问题：此处直接修复实际下载路径，不把 SSH 443 remote 可用冒充 HTTPS 可用。证据基于 2026-12-30 定向实测与本仓源码/文档。

## 1. 现场复现与因果边界

以下 curl 为本机 Windows + Git 2.45.1 / Node 26.15.1 的匿名 HTTPS 定向结果；数字是**样本耗时**，不是普遍 SLA。

| 目标/路径 | 观测 | 结论 |
|---|---|---|
| `https://github.com/` 直连 | 早期 8 s TCP 超时；后续一次约 21.038 s 未进入 TLS | 与用户报告 HTTPS 20 秒级超时一致，不能仅从错误文本称 TLS 证书失败 |
| `https://api.github.com/meta`；`/rate_limit` | **200**；约 1.30 s / 0.53–2.10 s | GitHub API 可达，不代表克隆网页/codeload 同一路由可达 |
| `raw.githubusercontent.com`；`codeload` 根 | raw 200 ~0.96 s；codeload 根 301 后跳转约 8 s 超时；codeload 小仓库归档 HEAD 200 ~3.2 s | 域名/重定向/CDN 各有行为，不能把固定某条路径故障推广为“HTTPS 一律不可用” |
| `git ls-remote --symref https://github.com/xuanyuanchumo/dsh-kaogong.git` | exit 0、约 1.67 s | HTTPS refs **不是永久不可用**，访问呈分层/间歇特征 |
| 对同仓 `git fetch --depth=1`（临时空库） | exit 0，**约 23.3 s**；实际提交 `7fc9a5e...` | 最终成功也可能超 20 s；不能只给“HTTP 200”而忽略请求长尾 |
| `vsakib/sakib` 小型公开库，直连 HTTPS clone | exit 0，约 11.4 s；HEAD `0634f71` | 直连可用但长尾显著；单次更快不代表稳定 |
| 同库显式 `https://gh-proxy.com/https://github.com/...` clone | exit 0，约 3.5 s；相同 HEAD；新 runner 实测约 3.56 s；后续 pull 约 1.22 s | **HTTPS 镜像路径可实测可用**，不是把 SSH 伪装成 HTTPS |
| 本地代理/OS | 代理注册表有 `127.0.0.1:7897` 但 `ProxyEnable=0`、无监听，WinHTTP 直连；未设 HTTP(S)_PROXY；Git 用户配置 `http.sslverify=false` 等 | 未启动软件时显式指到未监听代理会额外失败，绝不能默认猜/复制；不能沿用用户关闭校验的配置 |
| DNS | 默认解析 `github.com` 可以给出 IP；个别 DoH 请求参数/服务响应不足以直接归因；用 `curl --resolve` 验证多个 GitHub 公布范围 IP 时**保留 SNI/证书验证**大部分可 200，个别公布地址超时 | 初步看到与当前目标 IP/路径相关的网络特征；没有 TCP syn/系统路由抓包或服务商侧证据，**不宣称已完成网络层最终定因或选定永久 IP** |

`gh-proxy.top` / `ghfast.top` 本机当前 DNS 未解析；仓库旧说明对 `gh-proxy.com` 的推荐仅在能取得正确内容且可达时有效。镜像只是用户**显式可选**路由，不能成为唯一依赖、隐含默认或证书豁免。

## 2. 既有实现缺口与用户后果

1. **项目下载继承用户全局 Git 配置**：`repoManager` 只设 `GIT_TERMINAL_PROMPT=0`、`GIT_CONFIG_NOSYSTEM=1`。本机用户配置的 `http.sslverify=false` 会弱化 Git HTTPS 校验；`url.ssh://…insteadOf` / credential 配置也可能参与子进程策略。项目级保护不应依赖开发者机器上的全局配置，更不能直接关校验换取“成功”。
2. **下载无统一首进展/停滞预算**：Git 自身 TCP/低速阈值没有按应用场景设置；调用可能等到 os/驱动超时，用户只见卡住或笼统失败，不能知道卡在镜像还是直连、TLS 还是正文传输。
3. **单纯失败回落容易叠材**：镜像失败后递归 startJob + 旧半成品路径，状态/并发/归档耦合在 500 行管理器；直接克隆目标目录期间用户文件出现或其它事件，失败清理有覆盖误伤风险。
4. **镜像输入过宽**：旧校验仅 `https?` + 保留域名/双头，可接受公网明文、userinfo、query、fragment、带尾部点/相对 URL；用户可能误把任何 URL 或带凭据的伪前缀保存。状态也仅显示用户输入，没有说明项目运行时实际使用 TLS/直连/镜像策略。
5. **文案主动引导固定第三方镜像/SSH**：README/UI 的固定 `gh-proxy.com` 推荐、旧文档「SSH规则」未明确开发推送/匿名题库下载边界。开发推送 remote 与插件下载子进程不同，不能把 SSH 443 配置推广。
6. **CI 的隐藏缺口**：题库准备循环克隆 URL 后 `wait` 不汇总各后台子任务退出码，SIGTERM 也可能看似完成；修正为保留 HTTPS + HTTP/1.1、不读 dev 用户 SSH 重写，并汇总失败状态。

## 3. 落地模型与安全/性能取舍

**所有权与分层**：`repoManager.ts` 管注册表/作业/状态/配置；[githubTransport.ts](<../../src/server/githubTransport.ts>) 是纯策略（URL、镜像校验、argv 与环境、错误分类/脱敏、report）；[gitHttpsRunner.ts](<../../src/server/gitHttpsRunner.ts>) 管单次 Git 作业进程、计时、取消与受控 staging 提升。运行时仍只 Node 标准库，无新 npm 依赖、无 API 计数变化。

- **接受面**：只接受 canonical `https://github.com/<owner>/<repo>[.git]`（可省略默认端口 443）。拒绝 SSH、HTTP、其它主机、userinfo、query/fragment、编码路径/`..`、其它端口。镜像只收纯 `https` origin + path，无凭据/query/fragment/控制字符、保留域名及重复协议；统一去除多余斜杠（保留 path 前缀）。公网及回环都不接受 HTTP 镜像。
- **策略路由**：无镜像默认直连，仅可重试网络/超时再试一次；有镜像先镜像再一次，特定网络/镜像 TLS/认证失败后回落直连；直连 TLS/认证/快进冲突不盲目重试。**不自动切 SSH/HTTP/GCM**，不擅改镜像地址。
- **Git argv/隔离**：`http.version=HTTP/1.1`、`sslVerify=true`、`lowSpeedLimit=1000`、`lowSpeedTime=20`、`followRedirects=false`、协议 allowlist、关闭 credential helper/interactive/askpass、保留管理员安装的系统信任（环境可显式提供 `GIT_SSL_CAINFO`，不自动 `sslverify=false`）。只继承路径/时区和显式 HTTPS 代理/CA 白名单变量，排除 SSH/云厂商令牌/Git 全局配置；子进程 `windowsHide:true`、`GIT_TERMINAL_PROMPT=0`。`core.sshCommand=false` 与 `GIT_ALLOW_PROTOCOL=https` 为纵深防线。
- **镜像不污染本地 remote**：克隆仅以 canonical URL 落 `remote.origin.url`，HTTPS 镜像仅作为**当次** Git `-c url.<mirrorURL>.insteadOf=<canonical>` 重写，不写用户/仓库 config；直接 clone 实测正确、新 runner clone+pull 实测 origin 保持 `https://github.com/vsakib/sakib.git`。更新时间仍 `--ff-only`，冲突保留用户改动、不 force reset。
- **预算状态机**：单次初始首进展 15 s、后续标准进度 35 s 为默认值，单次总上限 30 min，低速 1000 B/s × 20 s；运行期环境可调（初始 1–120 s、停滞 5–180 s、总 10 s–60 min，越界退默认）；不是产品 UI 的无约束可调开关。收到标准传输进度（忽略 ANSI/CR）才重置停滞计时；`Cloning into`/`fatal` 本身不是进展。到期 `timedOut` 先发自有进程树终止、**等真实 `close` 才归档/重试**，结果码 `REPO_TIMEOUT`；重复取消/重复关闭不多次杀进程。接收取消时作业仍为 `running` 且带 `cancelRequested/terminating`，UI 显示「取消中…」，终态与归档在真实关闭之后；不将计时器/发送信号假装已释放。
- **安全提升与真实取消**：每次 clone 落到目标同目录、随机独占前缀的自有 staging，结束后验真实 `.git` 且目标未出现才 `rename` 提升；失败/取消只清自己的 staging，不删除现成资料，不覆写同目标；pull 现有 repo 保留 `--ff-only`，不快进拒绝继续强保本地资料。**真实浏览器取消曾发现 Windows `rmSync` 返回后目录仍短暂可见**：改为异步有界重试并核对父目录项消失，仍在关闭后完成；超 1200 ms 未清理不自动回退/不假称已清理，标记 `cleanupPending`、错误/hint 并保留 `stagingPending` 自有路径供排查（不碰其他代目录）。若仍无法释放，允许终态有界收敛且禁止继续写/删，不永久占住队列；DTRAN-15 以确定性删除拒绝注入核对，Windows 只读共享句柄本身允许 POSIX 式目录项移除，不等价于故障锁，不作为真实 EPERM 复现证据。
- **统一错误/展示**：新增 `REPO_TIMEOUT`、`REPO_NETWORK_FAILED`、`REPO_TLS_FAILED`、`REPO_AUTH_FAILED` 四级机器码和行动提示；区分网络/TLS/认证/快进冲突与进程不可用。日志剥离 URL userinfo、常见 token 和签名参数；作业视图含 `code/hint/retryable/route/attempt/attempts/protocol`，/api/repos 返回不含代理值的 transport 快照；UI 显示 HTTPS 校验策略、路径与错误建议，保存配置失败保留想修正的草稿而非覆盖回旧值。仅附加字段、兼容旧客户端。
- **配置原子写显式失败**：API 写 repos-config 使用 `writeReposConfig(..., {throwOnError:true})`；失败受控返回 `DATA_ROOT_INVALID` 并留内存理由，不假回显已保存。旧调用仍沿 best-effort 兼容。不自动改用户的 `repos-config.json` 或 Git 全局配置；HTTPS 直连与镜像由其在题库管理显式选择。

## 4. 验证矩阵与证据边界

- 定向单测 `tests/unit/github-transport.test.mjs`（**15 项**，真实 runner 合同/假句柄故障注入）：URL/镜像注入拒绝、TLS 不降级、环境隔离、重试有界/幂等取消、终止信号与真实 close 分离、取消中状态与清理异步收敛、安全 staging 提升与目标出现保护、回退/失败路径、句柄占用超清理预算的可观测收敛。与 `repos/repos-runtime/mirror-validation/cycle-guards/error-system/client-arch` 及新增 `tests/render/data12-repos-https.test.mjs` 定向合跑：**8 文件 / 126 项通过**；UI 2 项覆盖真实编译 `NativeReposView` 的 HTTPS 状态、失败码/行动提示、路径和日志展开、非法配置保留草稿、成功后再次规范化显示、`cleanupPending` 提示。此数量不含 Windows 真实网页/HMR/原生压力专项。
- 隔离真实 Git 运行：在临时数据根执行新 runner，慢直连 2 次均按 **15 s 首进展预算**终止，只留终态 `failed/REPO_TIMEOUT`，两次均无 staging/目标残留；HTTPS 镜像小库 clone **约 3.5 s**、已 clone repo 的 pull **约 1.2 s**，remote.origin 仍为 canonical GitHub HTTPS。定向 curl/ls-remote/fetch 与真实 clone 探针在独立临时目录完成，未改动用户已克隆仓库或运行中的桌面 Host。
- **隔离真实 DSH CLI 0.3.0-rc.2 + 官方 Web 模板 + `file:` 副本 + Chromium 无头浏览器**：独立 `DSH_HOME`、`KG_DATA_DIR`、空 `KG_REPOS_DIR`；启动 PID 与 `/api/status` 同一自有进程，不 adopt 其他主机。官方 token 在沙箱浏览器内换 cookie 后跳转干净地址；初始 UI 显示 `HTTPS (HTTP/1.1) · 证书校验开启 · 未配置镜像`。真实浏览器保存 `http://` 被拒、草稿未被 `load` 冲掉，保存显式 `https://gh-proxy.com` 后磁盘 config 规范为 `https://gh-proxy.com/`。真实浏览器点 sakib「安装」成功后：done、镜像一次 **5001 ms**，克隆原始 HEAD `0634f71`、README 1736 bytes、自有 staging 0；点击「更新」真实 pull **1794 ms**，`Already up to date.`、HEAD 相同，本地 origin clone/pull 后均 `https://github.com/vsakib/sakib.git`。最终源码重建后在真实浏览器取消进行中的 sakib 克隆（PID 46988）：**终态 canceled/无 code、无目标、staging 0**，UI 明确原因；隔离脚本退出后对应自有进程数 0。一次在线耗时是探针样本，不作为速度 SLA；真实 Linux/真实用户升级仍未由 Windows 样本证明。
- **真实 DSH CLI 同进程 HMR 压力**：自有 home 的 web 模板安装最终重建候选副本；在自有 `cordis.patch.yml` 仅写 `id: kaogong` 的禁用/显式 `disabled:false`，等落盘与真实端口/审计，不伪造事件。**同一 PID 39380** 连续三次禁用→重启用，`plugin-cleanup ok` 的耗时 **13 / 3 / 4 ms**、每次 `plugin-ready`/runtime 时钟前移；停用后独立端口精确失联、runtime 撤下，宿主存活。在有运行中真实克隆时热禁用，异步收尾 `plugin-cleanup ok 125 ms`、等待 2.1 s 后 staging 0、未提升目标；同宿主重新启用，仍读到独立数据根和显式 HTTPS 镜像、0 活跃作业，自制脚本报告 28 项检查全通过。此测试严格属于隔离 CLI 宿主；未对活跃用户的桌面会话禁用/升级插件。HMR 重绑定耗时约 3.8–5.4 s，不能当毫秒级切换承诺。
- **上一轮收尾修复专项复验**：`strict-runtime` 原生 Cordis 4.2.0 Loader + 本仓构建，自有 18830/临时库。最终重建后真实初始化和卸载三代，fiber disposer 报告 **17 ms**，实际独立端口失联、用户队列自然排空、DB 句柄为 null、`runtime.json` 撤下、新代重启复用同 PID 但重新落盘时钟。原生 SQLite 临时库 12 个异步根事务 + 10 条交错同步写入，最终 22 行/22 独立值，证串行事务不丢行。真实 `OwnedWorker` 句柄的宽限先交付硬取消结果、线程实际之后 `exit` 才 `stopped`，期间 `active=true`；既有 fast 定时器不冒充已释放。测试归因只到这些真实触发路径；**未在用户数据库、真实 20–30 分钟任务或桌面升级安装器上做破坏性压力**。
- **最终门禁（2026-12-30，最终源码与重建产物）**：`npm run build` OK；`npm run test:all` 退出 0，原生 Loader **21/21**、完整 Vitest **149 文件 / 1207 测试通过**（上一轮全量 148 文件/1205 测试只差旧 UI 箭头守卫；已修为纯文本回落并增加回归；新增清理未确认专项为第 1207 项）。四道文档门通过（94 篇、83 端点、facts 与受管 README 同步）。`git diff --check` 与 tsc 通过；最终 8 个定向套件与计数在交付提交时核算。真实桌面侧仅只读健康查询，不假称运行了更新器。CI 只提取到本地 shell 做 YAML/语法与真实退出码传播验，不宣称已经远端 Actions 跑过。
- **主力真机只读范围**：原生 DSH Desktop rc.5 / pid **48228** 仍只运行既有插件 **1.55.1**，`/api/status` 与 `/api/repos` HTTP 200；真实已加载的 `/api/repos` 只有旧 `root/mirror/...` 键、无新 `transport` 或新错误码，说明待验收构建尚未装入主力。未安装 `0.4.0-rc.2` 待装文件、未改用户库/配置/Git remote；用户真实环境在本次工作后需正常升级安装才能用到本分支，不把它写成已上线。提交后若再改动源码/交付文案则重跑受影响验证；隔离测试目录/空 home/本任务专用进程清理；不输出浏览器 token、不发布/push。

## 5. 发布与真实安装版验收（2026-12-30 晚）

- **发布链**：功能 PR #87 squash `8b48380`；发布 PR #88 `9d52a5d` → main `f25707a`，annotated tag `v1.56.0`；GitHub Release 2026-12-30T11:09:31Z 发布成功，Release run `52737481676` SUCCESS；main CI `52737293898` SUCCESS。npm 通过 DPAPI 保管的 `npm` 凭证注入脚本发布；首次脚本“复验404”是短时传播延迟，稍后官方 no-cache 版本查询 **200 / latest 1.56.0**，下载官方 tarball **2,440,979 bytes** 且 SHA1 `d4e4ee31…`、SHA512 integrity 与 gitHead `f25707a` 全部匹配。`main` 元数据回灌 PR #89（合并 `26f904d`）恢复 develop 血缘。
- **真机实际安装插件**：实际运行中的原生 DSH Desktop 壳仍 **0.3.0-rc.5**，Host PID **48228**。通过它的官方 `plugin_manager`：先 `remove_bundle dsh-kaogong`（applied，依赖 old 1.55.1 移除），再 `install_bundle dsh-kaogong@1.56.0`（applied，registry.npmjs.org，版本 1.56.0 实装；无安装脚本待批准）。真实 `desktop` profile 只有 `dsh-kaogong` 依赖从 `1.55.1→1.56.0`；官方 manager 为合成布局重排 bundle 顺序，其他插件未移除。真实 Host 同一 PID 48228 reload，`/api/status.version` 返回 **1.56.0**，实际 runtime 时钟更新、`plugin-ready` 新落盘。官方结果另有既存 `cua-macos` 导入警告与 pnpm peer 警告，未当成本轮新失败。插件仍运行在旧壳，不能称“桌面壳真机升版已完成”。
- **真实已装插件 1.56.0 持续实跑**（无隔离 env；对真实 Host API；用独立可回收验收根，不碰真实 16 仓库）：`/api/repos` 初态 root 原目录、mirror 空、`transport` https-git/HTTP1.1/TLS verify true/userGitConfigDisabled true/systemTrust true，16 存在且健康；HTTP 镜像被 `MIRROR_INVALID` 拒；专用根显式镜像下多轮真实 clone 成功（一次 4664ms、后续 15816ms 等可变样本；origin 规范 GitHub HTTPS、HEAD `0634f71`、staging 残留0），真实 pull Already up to date（1938/3405ms，HEAD/origin 不变）。运行中实际 `POST /api/repos/cancel` 后终态 **canceled/no code**，未提升目标、staging 残留0、cleanupPending false。每次 `finally` 恢复原 root+mirror；核验 **16 present/healthy、running0**，磁盘 repos-config 与备份原文件字节一致，真实 `.kaogong.db` mtime 未改。上述真实操作使用实际已安装的发布包，而不是测试 import 或 CLI 沙箱。
- **真机暴露的补丁缺陷（尚开放，不是已修）**：在专用验收根克隆后两次真实 `POST /api/repos/remove`（不同克隆、三次快速 API 调用）均返回 `REPO_JOB_FAILED / EPERM`，刚克隆目录尚保留；直接工具 Node 26 `rmSync` 与原生重试在无争用同一自有路径可成功，外部 `Remove-Item` 也能清。它**不是简单“只读 pack 永远不能删除”**：真实复刻只读 pack 属性时一次性删除也成功，尚缺文件系统/杀软回调 trace 单因定论。`repoCleanup.ts` 仅对已登记目标尝试 Windows 瞬时 EPERM/EBUSY 有限重试及保留错误，单测覆盖重试预算，**但不被确认为解决本故障**。`v1.56.1` 已发布/实装仍复验失败，BL-DATA-13 保持开放；详见下文。
- **桌面壳真实升级仍待用户动作**：已核对官方待装 DSH `0.4.0-rc.2` 官方签名和 SHA512，两版备份含真实应用（8037 文件/app.asar哈希匹配）与 profile。先直跑 Web 安装包 `/S` 退出2；读官方 `electron-updater` 源码后改走缓存 stub `--updated /S --force-run --package-file=…` 仍退出2（应用未退出）。通过正常 `CloseMainWindow` 请求只隐藏到托盘、未退出，未强杀活动用户 Host。本轮 CUA 被预设限制，无法点托盘“退出/Quit”和确认；桌面壳升级尚未发生。待用户处理退出确认后执行已准备官方引导器参数，重新检查 `DeepSeek Harness.exe` 版本为 `0.4.0-rc.2`、Host/健康/历史会话与真实插件兼容，不能把旧壳继续写作已升版。回滚保留 `_release-backups/dsh-desktop-0.3.0-rc.5` 和 `profile-desktop-before-156`；不删除真实用户数据/日志。
- **v1.56.1 发布与真实已装版复验（后记）**：BL-DATA-13 PR #90 `db91c1a` 经远端 CI（run `52749106166`）SUCCESS，squash 到 develop `fad51d6`；发布 PR #91 verify SUCCESS（run `52750562409`）、main merge `1475bef`，annotated tag `v1.56.1`；GitHub Release 2026-12-30T12:37:40Z 发布、Release run `52751431320` SUCCESS、main CI `52751399919` SUCCESS。npm 同样的受保护凭证发布，初查404后官方无缓存 **1.56.1/latest** 可查；官方 tarball **2,445,141 bytes**，SHA1 `201fe972a8b096d20b312fa44e78e5dd29c948ee` 与 SHA512 integrity `sha512-9ipoJ+rPWeiWJiyPHyqni7EHc5U/8vlBM16m0lFRLB8t5f7IW0FTcqF7pd6Un9LtPkeiA47rQd/AAnWnJSEShQ==`、gitHead `1475bef` 匹配。真实桌面 Host 经官方 `plugin_manager` remove/install `dsh-kaogong@1.56.1` 得 applied，真实包仅依赖版本更新、`/api/status.version=1.56.1` 同 PID 48228、包内含 `repoCleanup.js` 与调用；**桌面壳仍 0.3.0-rc.5**。真实安装版复验：显式 HTTPS clone **8251 ms** done、pull **2164 ms** Already up to date，同一规范 origin/HEAD `0634f71`；真实 cancel canceled、target false、staging []；真实 remove 连续三次 API 仍 EPERM（同一专用自有目标），脚本只能作明确的自有路径兜底清理并证实目录消失。壳仍旧，应用内删仓库故障 **未关闭**；建议保留已有 16 仓、不将 1.56.1 声称为删除缺陷已修的版本。此失败不是研究/CI测试自动假绿的范围，真实安装验收使遗留问题暴露。根因待查：同一真实克隆用桌面自带 Electron44.11.5/Node24.22.3 的一次 `rmSync` 与 `maxRetries:12` 原生重试均 EPERM，工具 Node26 同路径后到可删、PowerShell 也可；只读 Git pack 属性本身不是充分条件。未在真实用户题库故意调用删除；未为未证实修复再发一版，不改用户目录 ACL/杀软/进程。
- 限制：第三方镜像可用性、内容完整性与服务条款不由插件保证；用户需核对内容与上游。Git 输出本地化或传输路径在代理/CDN 切换时，失败识别可能落到一般 `REPO_JOB_FAILED`，日志仍脱敏可查；这不是网络科学的完整抓包证明。没有自动直连 IP pin，不因一次可达选永久 IP；GitHub 未来可能调整 HTTPS/重定向策略，因此 `http.followRedirects=false` 若遇合法新跳转会显式报网络/重定向错误，需改本项目策略再验。未 bump/npm 发布或改全局 CA/代理状态。

## 6. BL-DATA-13 根因锁定与修复（2026-12-31，v1.56.3）

- **真实 Host 复现**：真实已装考公 1.56.2（Host PID 55080，桌面壳仍 0.3.0-rc.5）在专用 scratch 根 HTTPS clone `sakib` 成功后调用官方 `POST /api/repos/remove`，两次均返回 `REPO_JOB_FAILED / EPERM`；失败后目录只剩 `.git` 骨架，`.git/objects/pack/pack-*.{idx,pack,rev}` 仍是只读属性 `100444`（`-r--r--r--`）。`handle64 -a` 未发现外部句柄；普通文件已被删除，异常定位在只读 pack 文件删除。证据 `_tmp/data12-verify/data13-diagnose.json`、`data13-diagnose.log`。
- **最小对照锁定运行时差异**：同一真实只读 pack 数据分别复制到两个独立临时目录（文件 `chmod 0444`），工具 Node 26.15.1 `fs.rmSync({recursive:true,force:true})` 成功；官方 Electron 44.11.5 / 内嵌 Node 24.22.3 的 Node 模式同一调用报 `EPERM`、只读 pack 保留。先 `chmodSync(file, 0o666)` 清除只读位后，同一 Electron 24 `rmSync` 立即成功。故根因是 **Electron44/Node24 在 Windows 不处理只读属性，而 Node26 已修复**；并非“只读文件永远不可删”、也非杀软或 Node 版本抽象差异。证据 `_tmp/data12-verify/data13-probe2.json`、`data13-probe3.mjs`。
- **修复**：[`repoCleanup.ts`](../../src/server/repoCleanup.ts) 在 Windows 上仅对调用方已校验的已登记目标目录内文件遍历：跳过符号链接、不越界到兄弟仓库/数据根，对缺少写位的普通文件清除只读位后再 `rmSync`；保留原有有限瞬时重试、非瞬时错误上抛、失败保留目录并返回受控错误。新增 DREM-01b 回归。独立 Electron 44/Node 24 对修复后的 `dist/server/repoCleanup.js` 实测只读 pack 目录删除成功；自有 rc5 Host（考公 1.56.1 + 本地补丁）经官方 HTTPS clone→`/api/repos/remove` 返回 `ok:true, removed:true`，目标目录消失、无 staging 残留，证据 `_tmp/data12-verify/desktop-sandbox/evidence-d13/own-remove-result.json`。不修改用户真实题库、ACL 或安全软件，不改公开 API/schema/依赖。
- **正式发布与真实 Host 1.56.3 复验通过**：v1.56.3 经 PR #98→develop、PR #99→main 正常发布（npm latest 1.56.3、GitHub Release v1.56.3）；真实 Host PID 55080 经官方 `plugin_manager` 加载 1.56.3，安装包 `repoCleanup.js` 与修复哈希一致。真机专用 scratch 根 HTTPS clone 4 s done（只读 pack `100444`）后官方 `/api/repos/remove` 返回 `ok:true, removed:true`，目标目录真实消失、staging 无残留；恢复原配置 16/16 健康、真实 DB mtime 未改、真实桌面壳仍 `0.3.0-rc.5`。证据 `_tmp/data12-verify/data13-real-verify-1563.json`。
