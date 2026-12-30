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

**所有权与分层**：`repoManager.ts` 管注册表/作业/状态/配置；[githubTransport.ts](<D:/Projects/TraeProjects/kaogong/dsh-kaogong/src/server/githubTransport.ts>) 是纯策略（URL、镜像校验、argv 与环境、错误分类/脱敏、report）；[gitHttpsRunner.ts](<D:/Projects/TraeProjects/kaogong/dsh-kaogong/src/server/gitHttpsRunner.ts>) 管单次 Git 作业进程、计时、取消与命中已有事务边界的安全写入。运行时仍只 Node 标准库，无新 npm 依赖、无 API 计数变化。

- **接受面**：只接受 canonical `https://github.com/<owner>/<repo>[.git]`（可省略默认端口 443）。拒绝 SSH、HTTP、其它主机、userinfo、query/fragment、编码路径/`..`、其它端口。镜像只收纯 `https` origin + path，无凭据/query/fragment/控制字符、保留域名及重复协议；统一去除多余斜杠（保留 path 前缀）。公网及回环都不接受 HTTP 镜像。
- **策略路由**：无镜像默认直连，仅可重试网络/超时再试一次；有镜像先镜像再一次，特定网络/镜像 TLS/认证失败后回落直连；直连 TLS/认证/快进冲突不盲目重试。**不自动切 SSH/HTTP/GCM**，不擅改镜像地址。
- **Git argv/隔离**：`http.version=HTTP/1.1`、`sslVerify=true`、`lowSpeedLimit=1000`、`lowSpeedTime=20`、`followRedirects=false`、协议 allowlist、关闭 credential helper/interactive/askpass、保留管理员安装的系统信任（环境可显式提供 `GIT_SSL_CAINFO`，不自动 `sslverify=false`）。只继承路径/时区和显式 HTTPS 代理/CA 白名单变量，排除 SSH/云厂商令牌/Git 全局配置；子进程 `windowsHide:true`、`GIT_TERMINAL_PROMPT=0`。`core.sshCommand=false` 与 `GIT_ALLOW_PROTOCOL=https` 为纵深防线。
- **镜像不污染本地 remote**：克隆仅以 canonical URL 落 `remote.origin.url`，HTTPS 镜像仅作为**当次** Git `-c url.<mirrorURL>.insteadOf=<canonical>` 重写，不写用户/仓库 config；直接 clone 实测正确、新 runner clone+pull 实测 origin 保持 `https://github.com/vsakib/sakib.git`。更新时间仍 `--ff-only`，冲突保留用户改动、不 force reset。
- **预算状态机**：单次初始首进展 15 s、后续标准进度 35 s 为默认值，单次总上限 30 min，低速 1000 B/s × 20 s；运行期环境可调（初始 1–120 s、停滞 5–180 s、总 10 s–60 min，越界退默认）；不是产品 UI 的无约束可调开关。收到标准传输进度（忽略 ANSI/CR）才重置停滞计时；`Cloning into`/`fatal` 本身不是进展。到期 `timedOut` 先发自有进程树终止、**等真实 `close` 才归档/重试**，结果码 `REPO_TIMEOUT`；重复取消/重复关闭不多次杀进程。不将计时器/发送信号假装已释放。
- **安全提升**：每次 clone 落到目标同目录、随机独占前缀的自有 staging（`071` 不涉及跨目录数据），结束后验真实 `.git` 且目标未出现才 `rename` 提升；失败/取消只清自己的 staging，不删除现成资料，不覆写同目标；pull 现有 repo 使用统一事务取消并保留旧非快进策略。
- **统一错误/展示**：新增 `REPO_TIMEOUT`、`REPO_NETWORK_FAILED`、`REPO_TLS_FAILED`、`REPO_AUTH_FAILED` 四级机器码和行动提示；区分网络/TLS/认证/快进冲突与进程不可用。日志剥离 URL userinfo、常见 token 和签名参数；作业视图含 `code/hint/retryable/route/attempt/attempts/protocol`，/api/repos 返回不含代理值的 transport 快照；UI 显示 HTTPS 校验策略、路径与错误建议，保存配置失败保留想修正的草稿而非覆盖回旧值。仅附加字段、兼容旧客户端。
- **配置原子写显式失败**：API 写 repos-config 使用 `writeReposConfig(..., {throwOnError:true})`；失败受控返回 `DATA_ROOT_INVALID` 并留内存理由，不假回显已保存。旧调用仍沿 best-effort 兼容。不自动改用户的 `repos-config.json` 或 Git 全局配置；HTTPS 直连与镜像由其在题库管理显式选择。

## 4. 验证矩阵与证据边界

- 定向单测 `tests/unit/github-transport.test.mjs`（13 项，真实 runner 合同/假句柄故障注入）：URL/镜像注入拒绝、TLS 不降级、环境隔离、重试有界/幂等取消、终止信号与真实 close 分离、安全 staging 提升与目标出现保护、同目标/权限/回退等失败路径。与 `repos/repos-runtime/mirror-validation/cycle-guards/error-system` 定向合跑：**6 文件 / 64 项通过**（截至文档前一轮构建；后续最终构建证据在 §5）。
- 隔离真实 Git 运行：在临时数据根执行新 runner，慢直连 2 次均按 **15 s 首进展预算**终止，只留终态 `failed/REPO_TIMEOUT`，两次均无 staging/目标残留；HTTPS 镜像小库 clone **约 3.5 s**、已 clone repo 的 pull **约 1.2 s**，remote.origin 仍为 canonical GitHub HTTPS。定向 curl/ls-remote/fetch 与真实 clone 探针在独立临时目录完成，未改动用户已克隆仓库或运行中的桌面 Host。
- 实际 DSH 隔离沙箱、HTTP/UI/取消/热重载、全量门禁、最终打包/清理和任何实际结论限制将在最终验证完成后补记；不把单元测试称作浏览器或桌面真机实测。
- 限制：第三方镜像可用性、内容完整性与服务条款不由插件保证；用户需核对内容与上游。Git 输出本地化或传输路径在代理/CDN 切换时，失败识别可能落到一般 `REPO_JOB_FAILED`，日志仍脱敏可查；这不是网络科学的完整抓包证明。没有自动直连 IP pin，不因一次可达选永久 IP；GitHub 未来可能调整 HTTPS/重定向策略，因此 `http.followRedirects=false` 若遇合法新跳转会显式报网络/重定向错误，需改本项目策略再验。未 bump/npm 发布或改全局 CA/代理状态。
