---
title: 通用 DSH 沙箱使用教案（隔离、验证、清理）
status: current
updated: 2026-12-31
---

# 通用 DSH 沙箱使用教案

> 适用对象：需要在不影响主力 DSH Desktop 与真实用户数据的前提下，验证插件、配置、桌面更新、HTTPS 题库下载或故障复现的开发者和 agent。
> 本教案给出可照做的操作顺序、检查点与证据口径；本仓真实事故与实证记录见[研究 67](research/67-rc5到rc2沙箱退出与包级升级验证.md)，隔离模型见[ISOLATION.md](agents/ISOLATION.md)。教案不把“某个版本实测结果”当其他版本或真实安装的保证。

---

## 1. 先记住三条红线

1. **不碰主力**：不停止、不重启、不写主力 `~/.dsh/profiles/desktop`，不结束主力桌面/Host 进程；沙箱只用自有 `DSH_HOME`、自定 profile 名和自有端口。
2. **不碰真实数据**：真实 `~/.dsh/kaogong/`、`repos-config.json`、真实题库根与 `.kaogong.db` 只读观察；沙箱验证用专用数据根、专用端口和副本/临时目录。
3. **不把“拦截点”当完成**：官方按钮点击成功、下载验签 `ready`、Host 收到 `shutdown` 或到达 NSIS 启动前，都不等于“实际安装并重启到目标版本”。只有运行中的目标应用/Host 版本、插件健康与数据边界同时核验，才能写通过。

---

## 2. 隔离模型：四张网一起织

| 面 | 必须隔离的内容 | 最低要求 |
|---|---|---|
| Home / Profile | DSH 配置、会话、插件安装目录 | 独立 `DSH_HOME`；自定 profile 名（如 `sb-<插件>-<日期>`），不使用 `desktop` |
| 数据根 | 插件 `KG_DATA_DIR`、`KG_REPOS_DIR`、派生库 | 全部指向本次沙箱专用目录；不继承真实用户路径 |
| 端口 | 插件 HTTP 端口、桌面 CDP/调试端口、宿主 Web 端口 | 每次用未占用端口；探针必须确认 `status.pid` 是本次自有进程，不能 adopt 到主力 |
| 桌面缓存/系统目录 | `LOCALAPPDATA` 下更新器缓存、Chromium user-data、journal、临时目录 | 只给自有进程设置独立环境变量；不修改真实 `%LOCALAPPDATA%` 安装/缓存目录 |

仅隔离 profile 不够：本仓数据根解析为 `KG_DATA_DIR > $DSH_HOME/kaogong > ~/.dsh/kaogong`；未设 `KG_DATA_DIR` 时多个 profile 仍可能共享真实数据根。独立端口也不够：插件启动会探测同应用实例并 adopt，若不核对 PID，测试可能读到主力数据。

---

## 3. 开工前检查（5 分钟）

```powershell
# 1) 记录真实基线，后面每步只读对照
$realExe = 'D:\DSH\DeepSeek Harness\DeepSeek Harness.exe'
(Get-Item -LiteralPath $realExe).VersionInfo.FileVersion
Get-FileHash -LiteralPath $realExe -Algorithm SHA256
Get-Item -LiteralPath "$env:USERPROFILE\.dsh\kaogong\.kaogong.db" |
  Select-Object FullName, Length, LastWriteTime

# 2) 查看已有沙箱与残留进程；不要启动第二个同名 Home
Get-ChildItem -LiteralPath $env:TEMP -Directory -ErrorAction SilentlyContinue |
  Where-Object Name -match '^dsh-sb-|^kaogong-sb-'
Get-CimInstance Win32_Process |
  Where-Object { $_.ExecutablePath -like '*desktop-sandbox*DeepSeek Harness.exe' } |
  Select-Object ProcessId, ParentProcessId, ExecutablePath

# 3) 记录 Git 与版本基线
git status --short --branch
git log -3 --oneline
node --version
```

**检查点 A**：真实 EXE/注册表/真实数据 mtime 已记录；不存在同名沙箱；确认没有把真实 `%LOCALAPPDATA%` 当作沙箱缓存根。

---

## 4. 启动沙箱（两种方式，按验证目标选）

### 4.1 轻量 CLI / profile 沙箱（插件逻辑、端点、热重载）

```powershell
# 在临时根下准备独立 Home；使用已安装或指定版本 DSH CLI
$sb = Join-Path $env:TEMP ("dsh-sb-kaogong-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $sb -Force | Out-Null
$env:DSH_HOME = $sb
$env:KG_DATA_DIR = Join-Path $sb 'kaogong'
$env:KG_REPOS_DIR = Join-Path $sb 'repos'
$env:KG_PORT = '18400'
# 端口必须空闲；profile 名不要叫 desktop
npx -y "@deepseek-ai/dsh@<实际版本>" --profile sb-kaogong --port 0 --no-open
```

说明：官方 `dsh-dev-sandbox` 约定 profile 参数写在应用参数前；`--port 0` 由系统分配，实际端口与一次性 token 看启动日志。不要把 token 写入文档、提交或回复。

### 4.2 自有桌面副本沙箱（官方更新器、UI 确认、Host 生命周期）

仅在确需验证桌面更新/官方确认时使用，并保持以下物理隔离：

1. **复制**官方安装目录到自有 `desktop-sandbox\app`（只复制，不改真实安装）。
2. 为自有桌面进程设置独立环境变量：`DSH_HOME`、`KG_DATA_DIR`、`KG_REPOS_DIR`、`KG_PORT`、`LOCALAPPDATA`（自有 `localappdata-*`）、`DSH_DESKTOP_UPDATE_JOURNAL_DIR`、自有 Chromium `--user-data-dir`。
3. 启动自有 `desktop-sandbox\app\DeepSeek Harness.exe`；记录自有 main/Host PID，确认不与真实 Host 混用。
4. 探针读取 `http://127.0.0.1:<自有KG_PORT>/api/status`，必须返回本次自有 Host 的 PID 与预期版本；同时核对 `status.app`、`repos.ready/total`、`writeQueue.healthy`。

**检查点 B**：`status.pid` 属于自有进程树；端口不是 8400 真实插件端口；`LOCALAPPDATA` 指向自有目录；没有用真实安装 EXE 启动沙箱。

---

## 5. 运行验证：先看健康，再做操作

### 5.1 基础健康探针（只读）

```powershell
$base = 'http://127.0.0.1:20100/api'   # 换成自有 KG_PORT
Invoke-RestMethod "$base/status" | Select-Object app,version,pid,port,db,repos,writeQueue
Invoke-RestMethod "$base/repos" |
  Select-Object root,mirror,transport,@{n='present';e={($_.repos | ? present).Count}},
  @{n='healthy';e={($_.repos | ? health -eq 'ok').Count}},@{n='running';e={$_.summary.running}}
```

**通过判据**：应用/版本符合预期；PID 是自有进程；数据库可用；题库 ready/present/healthy 数与预期一致；写队列健康；`running=0`。若探针命中真实 PID 或真实数据根，立即停止后续操作，先修隔离配置。

### 5.2 插件热重载与端点契约

```powershell
# 仅对沙箱 profile：先确认 list_plugins 显示目标 bundle，再按官方工具 remove/install 或 enable/disable
# 修改 dist 后必须先 npm run build；否则宿主加载旧产物，测试会假绿
npm run build
npx vitest run tests/unit/<相关测试>.mjs
```

热重载后重新读 `/api/status`，确认版本/uptime/PID 变化符合预期；若只测到旧实例，检查是否 adopt 了真实端口。

### 5.3 GitHub HTTPS 题库下载、更新、取消、删除（专用数据根）

使用独立验收根，不把测试 clone 写入真实题库根：

1. 通过沙箱 API 保存原 root/mirror 快照；只对自有验收根配置 `root=<scratch>` 与显式 HTTPS mirror（或直连）。
2. 调 `/api/repos/install` 克隆小型上游仓库；轮询 `/api/repos/job?key=<key>` 到终态；核对 `state=done`、canonical origin、HEAD、无 `.kg-clone-*` 残留。
3. 再调 `/api/repos/install` 验证 pull 成功、HEAD 一致、无 staging 残留。
4. 另起一个较慢克隆并在 `running` 时调 `/api/repos/cancel`；确认最终 `state=canceled`、目标未提升、无 staging 残留；清理未确认时保留 `cleanupPending` 证据。
5. 删除只对已登记的自有 key 调 `/api/repos/remove`；核对 `ok:true, removed:true` 且目标目录真实消失。失败时记录错误码、残留文件属性与句柄；不要在真实用户题库上故意触发删除。
6. `finally` 中恢复原 root/mirror，并再次核对健康、running 与真实数据 mtime 未改。

**检查点 C**：clone/pull/cancel/remove 的终态都有真实证据；API 返回 `ok` 不等于目录消失，必须检查文件系统；HTTP 镜像必须被拒绝（`MIRROR_INVALID`），不能降级明文。

### 5.4 桌面在线更新与 Host 收尾

1. 记录自有 rc5 桌面副本、自有 `LOCALAPPDATA` 更新器缓存和 journal 目录。
2. 启动自有桌面副本并加载已发布/候选插件；确认 UI/API 状态健康。
3. 只点击官方“新版本”并让官方更新器下载、验签；记录下载文件 SHA-512 与 `ready` 状态。
4. 官方确认前记录 Host PID、生命周期与状态探针；确认后观察官方 journal：`shutdown` → `shutdown-complete` → 进程真实退出 → 更新器启动安装器。
5. 如测试脚本只能在安装器启动前拦截，明确记为 **“到 NSIS 启动前拦截”**，不得写成“已安装 rc2”。只有实际安装并重启后，再核验运行中应用/Host 版本、插件健康与真实用户数据未损。

**检查点 D**：项目侧控制通道响应（如 `update-tasks`）、Host 退出确认、实际安装器执行与重启是四个不同证据；缺少任何一个都不能跳级宣称通过。

---

## 6. 证据包模板（每次验证都留）

每个 `evidence-<round>/` 至少保存：

| 文件 | 内容 |
|---|---|
| `summary.json` | 时间、分支/提交、被测版本、命令、每项 PASS/FAIL、边界 |
| `profile-summary.json` | 自有 Home/profile 路径、隔离环境变量（token 脱敏）、PID、端口 |
| `updater-journal.jsonl` | 官方 journal 关键阶段（可只留脱敏摘录） |
| `*.log` | 启动/验证/错误日志（token 脱敏） |
| 资源采样/探针 | `update-tasks` 延迟、`/api/status` 探针 p50/p95/max、CPU profile（如需要） |

要求：时间用 UTC/本地统一标注；证据放 gitignore 的 `_tmp/` 或外部存储，不提交 token、Cookie、完整 URL 票据、真实用户数据；文档只引用摘要与关键数字。

---

## 7. 故障定位顺序（先隔离变量，再下结论）

1. **先证伪“测试真的测到了新实例”**：PID、端口、版本、数据根逐项对账；确认没有 adopt 主力、没有加载旧 dist。
2. **区分主线程/阻塞与真实崩溃**：用只读 `/api/status` 探针记录响应延迟分布，同时看官方更新 journal 是否已进入 `shutdown`；不要把调试器暂停造成的延迟当项目问题，也不要把项目同步长任务造成的延迟当官方 bug。
3. **真实规模复现**：小样本通过不代表真实题库规模通过；使用只读副本或临时数据根构造接近真实规模的数据，记录首次摄入/更新控制通道延迟。
4. **文件系统问题做最小对照**：同一数据分别由不同运行时、不同属性/权限、不同进程执行；记录具体失败路径、错误码、残留文件属性与句柄。不要凭“重试失败”直接归因杀软或只读。
5. **证据归档**：保留失败现场摘要（只含自有数据）与修复后复测对照；不在真实用户数据上做破坏性验证。

---

## 8. 收尾与清理（必须可验证）

```powershell
# 1) 停止自有桌面副本/Host 进程：只按已记录的自有 PID/路径确认，绝不强杀真实 Host
$own = Get-CimInstance Win32_Process |
  Where-Object { $_.ExecutablePath -like '*desktop-sandbox\app\DeepSeek Harness.exe' }
$own | Select-Object ProcessId, ParentProcessId, ExecutablePath

# 2) 清理自有运行目录（Home、chromium、localappdata、journal、scratch repos）
#    先核对解析后的绝对路径位于自有 desktop-sandbox 下；保留 evidence-* 与只读证据
# 3) 清理后复核
Get-CimInstance Win32_Process |
  Where-Object { $_.ExecutablePath -like '*desktop-sandbox*DeepSeek Harness.exe' } |
  Measure-Object | Select-Object Count
git status --short --branch
```

**清理判据**：自有桌面进程数为 0；自有运行目录不存在（只保留证据）；真实安装 EXE/注册表、原真实缓存 SHA-512、真实 DB mtime 与基线一致；若真实 Host 仍运行，确认其版本与健康未被误操作。

---

## 9. 常见坑速查

| 症状 | 常见原因 | 处理 |
|---|---|---|
| 沙箱读到真实题库/进度 | 未设 `KG_DATA_DIR`/`KG_REPOS_DIR`，或端口 adopt 到真实实例 | 独立数据根 + 独立端口；核对 `status.pid` |
| 改了插件但行为没变 | 没 `npm run build`；combo 产物旧；加载了另一 profile | 先 build；确认实际加载的安装目录/版本 |
| 沙箱启动挂住/锁竞争 | 共用真实 `DSH_HOME` 或 profile 名冲突 | 独立 `DSH_HOME` + 自定 profile 名 |
| 插件静默未激活 | `skipping profile bundle` / `did not enter` | 看 stderr 与官方 `plugin_manager list_bundles` |
| 官方更新卡住/报未安全停止 | 项目主线程长任务阻塞控制通道，或 Host 未在期限内确认退出 | 记录探针与 journal 阶段；定位真实阻塞调用栈；修复后复测 |
| 删除新克隆仓库 EPERM | 例如 Electron44/Node24 在 Windows 的 `rmSync` 不处理只读 Git pack 属性（不同版本行为可能不同） | 查具体残留文件属性与运行时对照；按项目受控清理逻辑修复并复测 |
| 测试通过但真实安装未变 | 把 `ready`、到达 NSIS 启动前或直接启动解出的载荷当安装成功 | 按 §5.4 四层证据验收；未执行安装就如实写未完成 |

### 9.1 真实隔离目标不可用时的边界（本机 2026-12-31 实测）

- 当前宿主为 Windows 10 专业版（Build 19045）。`Get-CimInstance Win32_OptionalFeature -Filter "Name='Containers-DisposableClientVM'"` 返回 `InstallState=2`（Disabled）；`WindowsSandbox.exe` 不在 `System32`，DISM 查询与 `Get-VM` 需要管理员权限；Docker Desktop 服务停止、`docker version` 无 Server、WSL 发行版 `docker-desktop` 为 Stopped；CUA 被会话策略阻断（`PRESET_SCOPE_BLOCKED`）。
- 因此本机当前没有可用的“真正隔离 Windows 目标”来执行官方 NSIS 安装器。**不要**通过提权启用系统功能、修改安全设置、启动真实安装器、强停真实 Host，或把直接启动解出的官方载荷当作安装验收。可做的仍是自有副本沙箱（拦截在 NSIS 启动前）与真机只读/可恢复验证；真正安装 rc2 需用户在正常退出后授权官方真机更新，或提供真正隔离的 Windows 环境。

---

## 10. 本仓已验证案例索引（供对照，不作为通用版本保证）

| 案例 | 观察/结论 | 证据 |
|---|---|---|
| rc5→rc2 桌面副本在线更新与退出 | 官方下载验签 `ready`；某次官方确认出现 `ack=false`；项目侧真实规模首次摄入阻塞更新控制 70,598 ms，迁入受管 worker 后 `update-tasks` 1 ms、正常 `shutdown-complete → exit 0`；仍到 NSIS 启动前拦截，未完成真实安装 rc2 | [研究 67](research/67-rc5到rc2沙箱退出与包级升级验证.md) §8–§16；[v1.56.2 发行说明](release/v1.56.2.md) |
| 真实 Host 插件与 HTTPS 题库 | 真实已装 Host 经官方 `plugin_manager` 加载发布版；专用验收根 clone/pull/cancel 成功并恢复配置 | [v1.56.2 发行说明](release/v1.56.2.md)、[v1.56.3 发行说明](release/v1.56.3.md) |
| Windows 只读 pack 删除 EPERM | 真机复现并定位 Node24/Electron44 `rmSync` 只读属性差异；修复后真实 Host 1.56.3 删除返回 `ok:true, removed:true` | [研究 66 §6](research/66-GitHub-HTTPS连接与克隆传输治理.md)、[v1.56.3 发行说明](release/v1.56.3.md) |

---

## 11. 交付前自检表

- [ ] 真实安装、真实数据根、真实桌面进程均未被我操作改变。
- [ ] 沙箱使用独立 `DSH_HOME`/profile、数据根、端口、缓存目录，并已核对 `status.pid`。
- [ ] 每项通过都有真实命令输出/文件/探针证据，不只靠 mock 或 UI 文案。
- [ ] 版本、分支、提交、发布与真机结果已如实写入文档；未完成项明确写出阻塞原因。
- [ ] 自有进程已停止、临时运行目录已清理，证据包已归档且无明文 token。
