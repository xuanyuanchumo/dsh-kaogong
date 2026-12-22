/**
 * client/client.js — DSH Web GUI 双入口 · v1.5.1（combo 格式修复 R11）
 *
 * R11 事故（沙箱闭环取证）：宿主 Web 组合加载器要求 **combo factory 格式**
 * （window.__ModuleLoader__.load + require 取依赖）；裸 ESM `export` 直接
 * `SyntaxError: Unexpected token 'export'` → 插件条目不激活 → GUI 显示
 * "Failed to load plugins"。此前「注册成功」日志全部来自 Host 半，
 * Client 半从未真正加载。格式照实测参考 @wlv-zedd/dsh-chatgpt-web（无构建步骤）。
 *
 * R9 保留：子视图一律组件化挂载（直调含 hook 函数 → hook 漂移 → GUI 白屏）+ ErrorBoundary。
 * R6 保留：React 事件一律 onClick 驼峰。
 *
 * 席位契约：
 *  - 左栏 = sidebar.panellist register{id,order,label()}（svg 带 data-dsh-panel-entry）+ main keyed slot
 *  - 右侧 = sidebarRightTabs.register(定义) + sidebar.right.pane.tab keyed slot（双注册同 id）+ guide 函数式
 *  - 通道 = 同源 /kaogong/*（ctx.webServer 挂载，主）→ 独立端口（兜底）
 *
 * cycle-13 T-025：本文件原 3362 行（复杂度 677）已拆分为 ui-kit / graph-analytics /
 * graph-physics / graph-engine / graph-view / obs-view / study-view / papers-view
 * 八个真 ESM 模块（组件名零改动）；构建期 scripts/bundle-client.mjs 把 tsc 多文件
 * 产物按依赖拓扑序合并回本 combo factory（微模块注册表 __kgM/__kgR 桥接），
 * 宿主加载器契约（单文件 combo、无行首 export、factory 返回 {inject, apply}）不变。
 */

// cycle-52：localStorage 收敛到 kgStorage 门面（含隐私模式防御，修复视图偏好初始化无 try/catch 崩溃点）
import { h, React, KaogongErrorBoundary, kgStorage } from './ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from './components/primitives/ui-tokens.js'
// cycle-13 对话窗口瘦身：会话练题控件已删除（会话输入区 slot 随之下线）
import { NativeDashboardView, NativePracticeView, NativeWrongbookView, NativeTuxingView } from './views/study-view.js'
import { NativePapersView, NativeTopicsView, NativeEssayView } from './views/papers-view.js'
// cycle-深链融合：NativeExamView 组件本体保留在 papers-view（别名兼容导出），exam 路由收敛为深链。
import { NativeGraphView } from './views/graph-view.js'
import { NativeObsView } from './views/obs-view.js'
import { NativeReposView } from './views/repos-view.js'
// cycle-34 阶段 1：统一题库视图（`.kaogong.db` 存储层的可见面）
import { NativePoolView } from './views/pool-view.js'
// issue #4 阶段 4：图片搜题视图（上传题目图→模型结构化抽取→统一检索匹配原题）
// cycle-18 花生十三体系方法论（消费 /api/huasheng13/*，自管数据视图）
import { NativeHuasheng13View } from './views/huasheng13-view.js'
import { NativePlanView, NativeSearchView, NativeMethodView } from './views/plan-view.js'
// cycle-61 v9：视图元数据注册表（导航/图标/分组/归属域的唯一事实源）
import { buildNavGroups, viewMeta } from './view-registry.js'
import { KgIcon } from './components/primitives/KgIcon.js'
import { useChannel } from './hooks/index.js'

;(window as any).__ModuleLoader__.load({
  id: 'dsh-kaogong',
  factory(require: any) {
    const PANEL_ID = 'dsh-kaogong'
    const TAB_KIND = 'kaogong'
    /**
     * ── BL-HOST-02：工作区键必须是**订阅式 store**，不能是模块级 `let` ──
     *
     * 收敛前这里是 `let lastWsKey = 'default'`，`main` 的 slot inject 直接读它：
     *     inject: () => ({ wsKey: lastWsKey, … })          // client.tsx:519
     * 而宿主对 **root scope 的 keyed slot** 用 `cachedRootInject(entry)` 缓存 inject 结果
     * （键 = 注册项对象本身，机制内**没有任何失效路径**）。`main` 正是
     * `{ kind:'keyed', scope:'root' }`（宿主 ui-layout 实测）→ **inject 只执行一次**。
     *
     * 后果（生产磁盘实证，决定性）：`~/.dsh/kaogong/progress/` 有 27 个命名空间，
     * 唯一活跃的用户命名空间是 `default-7505d64a.json`（91KB），而
     * `D_Projects_TraeProjects_kaogong-9c22330f.json` 的存在证明 `resolveWorkspaceKey`
     * 的 workspace 分支**确实执行过**——但只发生在右侧 tab 的 inject 里，
     * 改写的变量**传达不到主面板**（主面板首帧拿到 'default' 后永久冻结）。
     * 即：**「按工作区隔离」标注了但从未生效**，所有会话进度写进同一个 default 槽。
     *
     * 官方语义（dsh-plugin-dev-kb · slots.md）：inject factory 是「渲染期私有数据工厂」，
     * **不是响应式通道**；跨 entry 共享的可变视图状态应走 store。
     * 故这里改为最小 store（零依赖，combo 单作用域内自洽）+ 主面板 `useSyncExternalStore` 订阅。
     */
    const kgWsStore = (() => {
      let key = 'default'
      let basis = 'default'
      const subs = new Set<() => void>()
      const notify = () => { for (const fn of subs) { try { fn() } catch { /* 单个订阅者失败不拖垮其余 */ } } }
      return {
        getKey: () => key,
        getBasis: () => basis,
        subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn) } },
        /** 仅在真变化时通知（避免每次 inject 都触发重渲染） */
        set(nextKey: string, nextBasis: string) {
          if (nextKey === key && nextBasis === basis) return
          key = nextKey
          basis = nextBasis
          notify()
        },
      }
    })()
    /** 一次性告警标记：sidebar-right 缺席时只提示一次（避免每帧刷日志） */
    let warnedNoSidebarRight = false
    const DICTS = {
      zh: { title: '考公学习', guideDesc: '离线题库 · 30天计划 · SRS错题本 · 知识图谱 · 可观测仪表盘（多源离线题库）', loading: '正在连接学习服务…', down: '本地学习服务未运行', downHint: 'Host 插件加载时自动启动；若刚崩溃请执行热重载', openExternal: '浏览器标签', retry: '', probe: '项目', native: '宿主原生', fallback: 'iframe 兜底' },
      en: { title: 'Exam Study', guideDesc: 'Offline bank · 30-day plan · SRS wrong-book · knowledge graph · observability', loading: 'Connecting to study service…', down: 'Local study service not running', downHint: 'It starts when the Host plugin loads; hot-reload if it crashed', openExternal: 'Browser tab', retry: '', probe: 'project', native: 'native', fallback: 'iframe fallback' },
    }
    function KaogongMainBounded(props: any) { return h(KaogongErrorBoundary, null, h(KaogongMainPanel, props)) }
    function KaogongTabBounded(props: any) { return h(KaogongErrorBoundary, null, h(KaogongTabBody, props)) }
    /** 会话 → 工作区路径（隔离 key）；逐级兜底且永不崩 */
    /**
     * 会话 → 隔离键（`?ws=` 命名空间）。
     *
     * ── cycle-74 BL-API-14 诚实修正（宿主实测取证）──
     * 旧实现试图从 `sessions.scope(sessionId).workspacePath` 取工作区路径，三级兜底：
     *   `scope.workspacePath || scope.workspace || scope.binding.workspacePath`
     * **这三个字段在宿主 0.3.0-rc.4 上全都不存在**（实测 asar 源码）：
     *   · `AgentContext = Omit<Context,'remote'> & { remote }`——只有 remote，无 workspace*；
     *   · 全 asar 扫描 `workspacePath` 仅 12 处命中，全部在
     *     `dsh-api-workspace-files` / `dsh-app-boot/profile` / chat-import 里，
     *     **session-controller 与 SessionSummary 零命中**。
     * 后果：那段 try/catch 永远走 `'session/' + sessionId` 回退——
     * 「按工作区隔离」**从未生效**，但代码与注释都在暗示已生效（虚假承诺同族：
     * BL-UI-12「自动恢复」、㉘ 陈旧文案）。try/catch 让它**静默成功**，
     * 比抛错更难发现：没人会去查一个「看起来在工作」的分支。
     *
     * ── 决定（诚实边界，不臆造 API）──
     * 不猜不存在的字段，改为**如实以 sessionId 为隔离维度**，并在返回结构里带上
     * `basis` 供 UI/白盒显示「隔离口径」，让用户知道「换会话=换进度」而不是
     * 以为「同一工作区共享进度」。若宿主未来提供工作区 API，只改此函数 + basis 词表。
     *
     * 为什么要保留这个包装函数而不是直接 `'session/'+id`：
     * ① 隔离口径是**产品语义**，要有单一落点与可观测标记（basis）；
     * ② 升级宿主时这里就是唯一改动点（含注释里的取证日期），
     *    而不是散落在各处的字符串拼接。
     */
    function resolveWorkspaceKey(ctx: any, sessionId: any) {
      try {
        if (!sessionId) return { key: 'default', basis: 'default' }
        /**
         * 探针：仍尝试读取（未来宿主可能补上该字段），但**不再假装它是主路径**。
         * 命中即用并标记 basis='workspace'；未命中走 sessionId 并标记 basis='session'。
         * 这样升级宿主后若真有了该字段，行为自动升级而无需改代码。
         */
        const sessions = ctx && ctx.get ? ctx.get('sessions') : null
        const scope = sessions && sessions.scope ? sessions.scope(sessionId) : null
        const wp = scope && (scope.workspacePath || scope.workspace || (scope.binding && scope.binding.workspacePath))
        if (wp && typeof wp === 'string') return { key: wp, basis: 'workspace' }
        return { key: 'session/' + sessionId, basis: 'session' }
      } catch {
        return { key: 'session/' + (sessionId || 'default'), basis: 'session' }
      }
    }

    /** 宿主原生面板：同源 fetch + React 渲染（左栏 main 席位，全屏沉浸） */
/**
 * 主面板：**工作区键改为订阅 store**（BL-HOST-02）。
 *
 * props 里的 `wsKey/wsBasis` 仍保留为**首帧初始值**（向后兼容，且 store 未就绪时有值），
 * 但只要 store 变化就用 `useSyncExternalStore` 拿到新值 —— 这样右栏 tab 解析出的
 * workspace 键能真正传达给主面板（此前被 root keyed slot 的 inject 缓存永久冻结）。
 * `useSyncExternalStore` 是 React 18+ 官方订阅 API（宿主跑 19，兼容）；
 * 两参数形态（无 getServerSnapshot）在纯客户端组件里合法。
 */
function KaogongMainPanel(props: any) {
      const t = props && props.t
      const wsKey = React.useSyncExternalStore(kgWsStore.subscribe, kgWsStore.getKey, kgWsStore.getKey)
      const wsBasis = React.useSyncExternalStore(kgWsStore.subscribe, kgWsStore.getBasis, kgWsStore.getBasis)
      const channel = useChannel()
      const [view, setViewRaw] = React.useState(() => kgStorage.get('kg-native-view', 'dashboard'))
      const [viewParams, setViewParams] = React.useState({})   // v1.7.1：专题 entry 传参（模块/题型/科目）
      const [tick, setTick] = React.useState(0)

      /**
       * 视图切换（v1.8.0 修复「重复点击同一视图永久 loading」，cycle-24 保留语义）：
       * tick 参与挂载 key —— 命中同一视图时自增 tick（key 变化 → 自治视图干净重挂载并重新取数）。
       * cycle-24 P0-1：父层不再拉取/下发 data —— 全部视图自治 fetch（窄 props），err 下沉到各视图。
       */
      const setView = React.useCallback((v: any, params?: any) => {
        kgStorage.set('kg-native-view', v)
        setViewParams(params || {})
        setViewRaw((prev: any) => {
          if (prev === v) setTick((t: any) => t + 1)   // 同一视图重入 → 强制重挂载重取
          return v
        })
      }, [])

      const api = React.useCallback(async (p: string, opts?: any): Promise<any> => {
        const sep = p.includes('?') ? '&' : '?'
        const r = await fetch(`${channel.base}/api${p}${sep}ws=${encodeURIComponent(wsKey)}`, opts)
        return r.json()
      }, [channel, wsKey])

      // cycle-24 P0-1：取数下沉段整体移除 —— dashboard/wrongbook/graph/obs 四视图改为自治 fetch
      //（原 90 行 data.kind 分发 + Promise.all 整包下传删除；各视图错误各自就地降级）
      /** 自管视图名单（组件内自行 fetch，不经父层）：cycle-24 起为全部视图（cycle-48 全部收敛进 VIEW_ROUTES，本名单留作契约存档） */
      void new Set(['papers', 'topics', 'essay', 'exam', 'practice', 'tuxing', 'repos', 'huasheng13'])

      /**
       * cycle-24 P0-2：视图路由注册表（唯一分发事实源）。
       * 每项：组件（稳定函数引用，模块/壳作用域声明）+ 挂载 key + 窄 props 工厂。
       * 新增视图 = 一行登记（替代原 17 行三元分发链 + 重复布尔排除串两处）。
       */
      /**
       * cycle-49 统一跳转契约：onGo(view, params?) → setView。
       * 全部视图注入同一出口，消灭「只有入口没有出口」的死胡同视图
       * （调研实证：dashboard/tuxing/plan/search/method/pool/repos/exam/essay
       * 此前零跨视图出口）。params 形状约定 { module?, kadian?, srs?, topic?, paperId?, section?, tab? }。
       */
      const go = (v: any, params?: any) => setView(v, params || {})
      const VIEW_ROUTES: Record<string, { comp: any; key: (t: number) => string; props: () => any }> = {
        dashboard: { comp: NativeDashboardView, key: t => 'd' + t, props: () => ({ api, onGo: go }) },
        wrongbook: { comp: NativeWrongbookView, key: t => 'w' + t, props: () => ({ api, onGo: go, onGoPractice: () => setView('practice', { srs: 1 }) }) },
        graph: { comp: NativeGraphView, key: t => 'g' + t, props: () => ({ api, wsKey, statsApi: api, onGo: go }) },
        // cycle-46（用户确认项①·路由对齐）：manifest 声明 id 是 observability，路由键曾用 obs
        //（三方对账假漂移第三形态：同名异键）——统一为 manifest 口径；旧 'obs' 键保留一行
        // 别名分发（localStorage kg-native-view 可能存着旧键，读到了也能渲染）。
        observability: { comp: NativeObsView, key: t => 'o' + t, props: () => ({ api, onGo: go, onReload: () => setTick((t: any) => t + 1) }) },
        papers: { comp: NativePapersView, key: t => 'pp' + t + JSON.stringify(viewParams), props: () => ({ api, onGo: go, initialSubject: viewParams.subject || '' }) },
        // cycle-深链融合：exam 改为 papers + mode 深链的别名路由（消灭重复实现）。
        // 保留 exam 键兼容 localStorage 旧键、导航入口、onGo 出口；无 paperId 时进入卷列表，
        // 点卷即直入 answer 模式（组件内 initialMode 驱动）；带 paperId 深链命中卷即自动开考。
        exam: { comp: NativePapersView, key: t => 'ex' + t, props: () => ({ api, onGo: go, initialMode: 'answer', initialPaperId: viewParams.paperId || '' }) },
        // cycle-49：initialSrs 消费错题本 {srs:1} 深链（修复死参——回炉跳转真正生效）
        practice: { comp: NativePracticeView, key: t => 'pr' + t + JSON.stringify(viewParams), props: () => ({ api, onGo: go, initialModule: viewParams.module || '', initialSrs: viewParams.srs === undefined ? undefined : !!viewParams.srs, initialKadian: viewParams.kadian || '', initialCategory: viewParams.category || '', onGoWrongbook: () => setView('wrongbook') }) },
        tuxing: { comp: NativeTuxingView, key: t => 'tx' + t, props: () => ({ api, onGo: go }) },
        repos: { comp: NativeReposView, key: t => 'rp' + t, props: () => ({ api, onGo: go }) },
        // cycle-34 阶段 1：统一题库（不进一级导航——收敛进「题库」组，与 discipline㉛ 一致）
        pool: { comp: NativePoolView, key: t => 'pl' + t + JSON.stringify(viewParams), props: () => ({ api, onGo: go, initialModule: viewParams.module || '', initialCategory: viewParams.category || '', initialQuery: viewParams.q || '' }) },
        huasheng13: { comp: NativeHuasheng13View, key: t => 'hs13' + t + String(viewParams.section || ''), props: () => ({ api, initialSection: viewParams.section || '', onGo: go }) },
        topics: { comp: NativeTopicsView, key: t => 'tp' + t + JSON.stringify(viewParams), props: () => ({ api, onGo: go, initialModule: viewParams.module || '', initialTab: viewParams.tab || '' }) },
        essay: { comp: NativeEssayView, key: t => 'es' + t + JSON.stringify(viewParams), props: () => ({ api, onGo: go, initialType: viewParams.type || '' }) },
        // cycle-46（用户确认项①·幽灵视图补齐）：plan/search/method 在 manifest 声明、
        // 服务端端点全部存活，但无路由无页面（声明漂移第四形态）。补齐为真页面，
        // 视图组件在 views/plan-view.tsx（懒 import 经 bundler 静态编译）。
        plan: { comp: NativePlanView, key: t => 'pn' + t, props: () => ({ api, onGo: go }) },
        search: { comp: NativeSearchView, key: t => 'se' + t, props: () => ({ api, onGo: go }) },
        // cycle-49：initialTopic 深链——图谱 method 节点「读方法论」直达对应主题正文
        method: { comp: NativeMethodView, key: t => 'me' + t + String(viewParams.topic || ''), props: () => ({ api, onGo: go, initialTopic: viewParams.topic || '' }) },
        // issue #4 阶段 4：图片搜题（viaHub，经专题枢纽/深链进入，不占一级导航——纪律㉛）
      }
      const route = VIEW_ROUTES[view] || VIEW_ROUTES[(view === 'obs' ? 'observability' : view)]
      const routeEl = route ? h(route.comp, { key: route.key(tick), ...route.props() }) : null

      // 通道未就绪守卫（cycle-24 取数下沉时曾误删 → channel.kind 崩溃进 ErrorBoundary，render 实测抓住）
      if (!channel) {
        return h('div', { className: 'kg-page', role: 'main', 'aria-label': t('title') },
          h('div', { className: 'kg-load', style: { flex: 1 } },
            h('div', { className: 'kg-spin', role: 'status' }), t('loading')))
      }

      // cycle-13 导航精简（用户明确要求）：移除「刷题 / 深度题库 / 图形推理 / 申论」四个一级入口，
      // 这四项全部收敛进「专题」页的练习枢纽分区（papers-view.ts NativeTopicsView）；
      // 路由可达性保留：setView('practice'/'deepbank'/'tuxing'/'essay') 仍有效（下方视图分发未删）。
      // cycle-18：花生十三体系同理不外挂一级入口（用户明确要求「不要单独弄导航入口，
      // 放在专题下的方法论下即可」）——它的入口在专题枢纽「📖 方法论」分区内；
      // view==='huasheng13' 的分发保留，用于深链与枢纽内跳转。
      //
      // cycle-61 v9：导航分组来自 **view-registry.ts 单一事实源**（buildNavGroups 派生），
      // 不再在组件内手写 NAV_GROUPS 数组——此前「图标/标签/分组」在这里、能力声明在
      // manifest、组件映射在 VIEW_ROUTES 三处各一份，新增视图必漏一处（声明漂移）。
      // 现在：新增视图 = view-registry 一条 + VIEW_ROUTES 一行。
      const NAV_GROUPS = buildNavGroups()
      return h('div', { className: 'kg-page', role: 'main', 'aria-label': t('title') },
        h('div', { className: 'kg-page-head' },
          h('span', { className: 'kg-page-title' }, t('title')),
          // v9：当前视图的职责文案来自 view-registry（单一事实源）——用户一眼知道「这页负责什么」，
          // 也让「视图元数据」有真实消费面（否则它只是一份无人读的清单）。
          (() => {
            const vm = viewMeta(view)
            return vm ? h('span', { className: 'kg-view-desc', 'data-kg-view': vm.id, title: vm.desc },
              h(KgIcon, { name: vm.icon, decorative: true }), vm.label) : null
          })(),
          h('span', { style: { fontSize: 11, color: 'var(--text-faint)' } },
            `${channel.kind === 'same-origin' ? t('native') : t('fallback')} · ${String(wsKey).split(/[\\/]/).pop() || 'default'}`),
          /**
           * cycle-74 BL-API-14：**如实显示隔离口径**。
           *
           * 此前用户只看得到 `ws=<末段>`（如 `abc123`），无从判断隔离维度是
           * 「会话」还是「工作区」——而实际一直是会话（宿主无 workspacePath 字段，
           * 旧代码的 workspace 分支恒不命中）。这属于「界面暗示了一个未成立的语义」，
           * 与 BL-UI-12「自动恢复」虚假承诺同族。
           * 现在显式标注：会话隔离时提示「换会话需重建进度」，工作区隔离时提示共享。
           */
          h('span', {
            style: { fontSize: 10.5, color: '#94a3b8' },
            title: wsBasis === 'workspace'
              ? '同一工作区的多个会话共享进度（按工作区隔离）'
              : '进度按会话隔离：切换会话会看到另一份进度（宿主当前未提供工作区路径）',
            'data-kg-ws-basis': wsBasis || 'default',
          }, wsBasis === 'workspace' ? '· 按工作区隔离' : '· 按会话隔离'),
          h('nav', { style: { marginLeft: 'auto', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }, role: 'tablist' },
            NAV_GROUPS.map((g, gi) => h('div', {
              key: g.id,
              style: { display: 'flex', alignItems: 'center', gap: 2, paddingRight: 10, borderRight: gi < NAV_GROUPS.length - 1 ? '1px solid rgba(148,163,184,.25)' : 'none' },
            },
              h('span', { style: { fontSize: 9.5, color: 'var(--text-faint)', letterSpacing: 1, marginRight: 3, textTransform: 'uppercase' } }, g.label),
              g.items.map(([id, label, iconKey]) => h('button', {
                key: id, role: 'tab', 'aria-selected': view === id, className: 'kg-navbtn' + (view === id ? ' on' : ''),
                onClick: () => setView(id),
              }, h(KgIcon, { name: iconKey, decorative: true }), label)))))),
        h('div', { className: 'kg-page-body', style: { overflowY: 'auto', padding: '16px 20px' } },
          // cycle-24 P0-2：唯一分发点 —— 注册表驱动，未知视图渲染 null（导航只暴露已登记 id）
          // R9 保留：routeEl 经 h(Comp, props) 挂载（key 含 tick → 切换/重入干净重挂载）
          routeEl))
    }
    /** 左栏面板图标（shell 事件委托接管点击/选中） */
    function KaogongPanelIcon({ size }: any) {
      return h('svg', {
        'data-dsh-panel-entry': PANEL_ID,
        viewBox: '0 0 16 16', width: size, height: size,
        fill: 'none', stroke: 'currentColor', strokeWidth: '1.3',
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('path', { d: 'M2 3.2A1.2 1.2 0 0 1 3.2 2H7v12.4H3.2A1.2 1.2 0 0 1 2 13.2z' }),
        h('path', { d: 'M14 3.2A1.2 1.2 0 0 0 12.8 2H9v12.4h3.8A1.2 1.2 0 0 0 14 13.2z' }),
        h('path', { d: 'M5.5 5.5h1M10.5 5.5h1' }))
    }
    /**
     * cycle-13 对话窗口瘦身：右侧 tab 精简正文（引导卡 + 学习摘要 + 快捷入口）。
     * 此前同源通道直接把完整 KaogongMainPanel（七视图全家桶）塞进右侧 tab，
     * 空间局促且与左栏面板功能重复。现在：完整功能收敛到左栏「考公学习」沉浸面板，
     * 右侧只做轻量摘要 —— /api/stats 单端点取数，字段全部可选降级（缺什么藏什么）。
     * R9：真组件 + h() 挂载，hook 数恒定（useState×2 + useEffect×1）。
     */
    function KaogongTabHome({ wsKey, t, channel, reloadKey }: any) {
      const [stats, setStats] = React.useState(null)
      const [goHint, setGoHint] = React.useState('')
      React.useEffect(() => {
        let cancelled = false
        setStats(null)
        ;(async () => {
          try {
            const r = await fetch(`${channel.base}/api/stats?ws=${encodeURIComponent(wsKey)}`, { signal: AbortSignal.timeout(4000) })
            const j = await r.json()
            if (!cancelled) setStats(j && typeof j === 'object' ? j : null)
          } catch { if (!cancelled) setStats(null) }
        })()
        return () => { cancelled = true }
      }, [channel, wsKey, reloadKey])
      // 快捷入口：写入视图偏好（左栏面板挂载时读取同一 localStorage 键）+ 提示语
      const go = (view: string, label: string) => {
        kgStorage.set('kg-native-view', view)
        setGoHint('已定位「' + label + '」— 打开左栏「考公学习」面板即可直达')
      }
      const wrongOpen = stats && stats.wrong && typeof stats.wrong.open === 'number' ? stats.wrong.open : null
      const SUMMARY = [
        stats && typeof stats.answered === 'number' ? [stats.answered, '累计答题', C_SUCCESS] : null,
        stats && typeof stats.rate === 'number' ? [stats.rate + '%', '总体正确率', C_BRAND] : null,
        stats && typeof stats.day === 'number' ? ['D' + stats.day, '计划进度', C_WARN] : null,
        wrongOpen !== null ? [wrongOpen, '待消灭错题', C_DANGER] : null,
      ].filter(Boolean)
      const QUICK = [
        ['topics', '专题练习', '专题'],
        ['papers', '真题卷', '真题卷'],
        ['exam', '整卷模考', '模考'],
        ['wrongbook', '错题本', '错题本'],
        ['graph', '知识图谱', '图谱'],
      ]
      return h('div', { className: 'kg-tabhome' },
        // 引导卡
        h('div', { style: { background: 'linear-gradient(135deg,rgba(99,102,241,.10),rgba(139,92,246,.08))', border: '1px solid rgba(99,102,241,.25)', borderRadius: 12, padding: '14px 16px', margin: 12 } },
          h('div', { style: { fontWeight: 800, fontSize: 14.5 } }, t('title')),
          h('div', { style: { fontSize: 11.5, color: 'var(--text-faint)', marginTop: 5, lineHeight: 1.7 } }, t('guideDesc')),
          h('div', { style: { fontSize: 11, color: '#4f46e5', marginTop: 8, fontWeight: 600 } }, '完整功能（刷题 · 深度题库 · 申论评改 · 方法论 · 可观测）请打开左栏「考公学习」面板')),
        // 学习摘要（字段可选降级：无数据时整块隐藏）
        SUMMARY.length ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(72px,1fr))', gap: 8, margin: '0 12px 12px' } },
          SUMMARY.map(([v, l, c]: any, i: number) => h('div', { key: i, style: { background: 'var(--surface-card,#fff)', border: '1px solid rgba(148,163,184,.15)', borderRadius: 10, padding: '10px 4px', textAlign: 'center' } },
            h('div', { style: { fontSize: 17, fontWeight: 800, color: c } }, String(v)),
            h('div', { style: { fontSize: 10, color: 'var(--text-faint)', marginTop: 2 } }, l))))
          : h('div', { style: { fontSize: 11.5, color: 'var(--text-faint)', margin: '0 12px 12px' } }, '学习摘要暂不可用（服务未就绪或暂无数据）'),
        // 快捷入口
        h('div', { style: { margin: '0 12px 12px' } },
          h('div', { style: { fontSize: 11, color: 'var(--text-muted)', marginBottom: 6, fontWeight: 600 } }, '快捷入口'),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            QUICK.map(([view, label, short]) => h('button', {
              key: view, className: 'kg-navbtn', onClick: () => go(view, short),
            }, label))),
          goHint ? h('div', { style: { fontSize: 11, color: C_SUCCESS, marginTop: 8 } }, goHint) : null))
    }
    /**
     * 右侧 tab 正文。**两条通道共用同一套原生组件**（BL-UI-22）：
     * 同源优先精简体、端口兜底也用原生（不再 iframe 加载已删除的 SPA）。
     * `onOpenBrowser` 参数已无消费方（原先只服务 iframe 兜底的「外部打开」按钮），一并移除。
     */
    function KaogongTabBody({ wsKey, t }: any) {
      const channel = useChannel()
      const [reloadKey, setReloadKey] = React.useState(0)

      if (!channel) {
        return h('div', { className: 'kg-shell', role: 'region', 'aria-label': t('title') },
          h('div', { className: 'kg-load' },
            h('div', { className: 'kg-spin', role: 'status' }), t('loading')))
      }
      if (channel.kind === 'same-origin') {
        return h('div', { className: 'kg-shell', role: 'region', 'aria-label': t('title') },
          h('div', { className: 'kg-bar' },
            h('span', { className: 'kg-dot', 'aria-hidden': 'true' }),
            h('span', null, t('native') + ' · ' + channel.base),
            h('span', { style: { opacity: .6, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${t('probe')} ${String(wsKey).split(/[\\/]/).pop()}`),
            h('button', { 'aria-label': t('retry'), style: { marginLeft: 'auto' }, onClick: () => setReloadKey((k: any) => k + 1) }, t('retry'))),
          // cycle-13 对话窗口瘦身：不再内嵌完整面板，改为引导卡 + 摘要 + 快捷入口
          h('div', { className: 'kg-frame', style: { overflowY: 'auto' } },
            h(KaogongTabHome, { wsKey, t, channel, reloadKey, key: reloadKey })))
      }
      /**
       * ── BL-UI-22：端口兜底**不再用 iframe**（旧 SPA 已随 BL-UI-20 移除）──
       *
       * 收敛前这里 iframe 加载 `${channel.base}/?ws=…&embed=1`，依赖 `src/ui/index.html`
       * 那份独立 SPA。SPA 删除后该路径改为返回 `rootInfo()` JSON →
       * **降级路径会显示一坨 JSON 文本**（用户点「在浏览器打开」也是同一坨）。
       * 删除 SPA 与它的消费方必须同波次改，否则「降级界面」变成「降级故障」。
       *
       * 正解：兜底分支直接渲染**宿主原生组件**（`KaogongTabHome`，与同源分支同一个），
       * 它不依赖任何 HTML 文件、不依赖 iframe、数据全部走 `channel.base` 的 API。
       * 这样两条通道（同源 / 独立端口）共用同一套 UI，只差数据来源地址。
       */
      return h('div', { className: 'kg-shell', role: 'region', 'aria-label': t('title') },
        h('div', { className: 'kg-bar' },
          h('span', { className: 'kg-dot', 'aria-hidden': 'true' }),
          h('span', null, t('fallback') + ' · ' + channel.base.replace('http://', '')),
          h('button', {
            'aria-label': t('retry'), style: { marginLeft: 'auto' },
            onClick: () => setReloadKey((k: any) => k + 1),
          }, t('retry'))),
        h('div', { className: 'kg-frame', style: { overflowY: 'auto' } },
          h(KaogongTabHome, { wsKey, t, channel, reloadKey, key: reloadKey })))
    }
    /* ══ 插件本体：combo factory 必须返回 {inject, apply}（R11 二次取证：
       缺失 return → 加载器收到 undefined → "invalid plugin"）══ */
    return {
      inject: ['slots', 'locale'],
      apply(ctx: any) {
      /**
       * BL-HOST-04：locale 注册必须走 `ctx.effect`（由框架管 disposer）。
       *
       * 宿主 `dsh-client-locale` 对**重复注册同一 namespace 的同一 locale 会抛错**
       * （实测 `locale namespace "x" already has locale "zh"`）。而本项目 R7 教训明确：
       * 热重载时**新代 apply 早于旧代 cleanup**。于是每次热重载新代注册必抛，
       * 被这里的 catch 吞掉 → `bind('dsh-kaogong')` 仍命中**旧代**字典 →
       * 改了文案热重载看不到变化（三级回退还会把差异掩盖成「原来就长这样」）。
       * 正解与官方示例一致：注册放进 effect，卸载时框架自动反注册，新代就能干净重注册。
       */
      ctx.effect(() => {
        try { ctx.locale.register('dsh-kaogong', { zh: DICTS.zh, en: DICTS.en }) } catch { /* locale 缺席不影响核心 */ }
        // locale 服务的 register 无返回值 disposer（宿主内部靠 namespace 生命周期），
        // 这里显式声明「本代无额外资源需释放」，形态与其它 effect 一致。
        return () => { /* 无需清理：宿主在 namespace 被移除时自行清理字典 */ }
      }, 'kaogong locale')
        const t = (k: any) => {
          try {
            const tt = ctx.locale.bind('dsh-kaogong')
            const v = tt && tt(k)
            return v && v !== k ? v : (DICTS.zh as Record<string, any>)[k] || k
          } catch { return (DICTS.zh as Record<string, any>)[k] || k }
        }

        // ══ 主题适配层（cycle-39 · 研究 20 §2）══
        // 取证（沙箱 GUI + emulateMedia）：宿主**从不定义** kaogong 用的
        // --surface-card/--text-primary 等变量——暗色模式下全部视图靠 fallback
        // 白底黑字渲染（暗色适配从未真正生效）。宿主的真机制 = prefers-color-scheme
        // + color-scheme + --dsw-alias-* 令牌（暗色实测 bg-layer-1=#232324）。
        // 正解 = 本插件**自注入映射层**：宿主 dsw 令牌 kaogong 变量；
        // dsw 缺席（独立端口兜底页）时按 color-scheme 推导。
        // 铺底纪律：kaogong 面板自带半透明语义底（rgba），暗色下天然融合，
        // 这里只映射「面板底 + 四级文本」五个核心变量。
        // DOM 守卫：render.test 走 TestRenderer（无 document）——
        // 主题层只在实际浏览器挂载时注入（教训 R4/R9 同族：环境探测先于环境 API 调用）。
        const HAS_DOM = typeof document !== 'undefined' && !!document.head
        /**
         * ── BL-UI-23：主题层必须挂在 `ctx.effect` 上（第三轮审计发现）──
         *
         * 收敛前这段是 `apply()` 里的**裸副作用**：
         *   · `<style id="kg-theme-adapter">` 建了就挂 `document.head`，**从不移除**；
         *   · `new MutationObserver(...)` 观察 `documentElement`，**从不 disconnect**；
         *   · `mq.addEventListener('change', …)` **从不 removeEventListener**；
         *   · 两个 `setTimeout(apply, 300/1200)` **从不 clearTimeout**。
         *
         * 热重载时（R7：新代 apply 早于旧代 cleanup）→ 每重载一次就**多一个 style 块 +
         * 多一个 observer**。10 次重载后有 10 个 observer 同时响应每次主题变化。
         * 短期无感（apply 幂等、颜色不会错），长期是内存缓慢增长 + 主题切换变卡。
         *
         * 正解：包进 `ctx.effect`，cleanup 里逐一释放；`<style>` 先查同 id 复用
         * （避免同代内重复插入，也让旧代残留能被新代接管）。
         */
        const themeEffect = HAS_DOM ? () => {
          const PREV = typeof document !== 'undefined' ? document.getElementById('kg-theme-adapter') : null
          const style = PREV || document.createElement('style')
          style.id = 'kg-theme-adapter'
          if (!PREV) document.head.appendChild(style)
          let mq: any = null
          let onChange: any = null
          let mo: any = null
          let t1: any = null
          let t2: any = null
          // 「当前是否暗色」的判据要**三通道**：宿主在 html.style 上写 color-scheme
          // （JS 强制），系统偏好走 matchMedia——两者可能不一致（宿主初始化时序竞态，
          // cycle-39 亮色回归实证：apply 时 dsw 尚未加载/被取到 #fff 残值）。
          const isDark = () => {
            try {
              const csDoc = getComputedStyle(document.documentElement).colorScheme
              if (csDoc) return csDoc.includes('dark')
            } catch { /* colorScheme 属性缺失（旧浏览器） */ }
            return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
          }
          const apply = () => {
            const cs = getComputedStyle(document.body)
            const dark = isDark()
            const read = (v: any, darkFallback: any, lightFallback: any) => {
              const dsw = cs.getPropertyValue(v).trim()
              // dsw 值必须与当前 scheme 明暗**方向**一致才可用（亮度守卫，双向判）：
              //   · 暗色下拒收「暗文本」（实测 label-primary-foreground=#0f1115 未跟随 暗底暗字）
              //   · 亮色下拒收「亮文本」（实测同令牌=#fff 残值 白底白字）
              // 空值/非 6-hex 一律走推算。拒收即推算，不猜令牌语义。
              if (dsw) {
                const m = dsw.match(/^#([0-9a-f]{6})$/i)
                if (m) {
                  const n = parseInt(m[1], 16)
                  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
                  if (dark && lum < 0.5) return darkFallback    // 暗底配暗字 → 推算
                  if (!dark && lum >= 0.5) return lightFallback // 亮底配亮字 → 推算
                  return dsw                                     // 方向一致 → 采纳
                }
                return dark ? darkFallback : lightFallback       // 非 hex（空/异常）→ 推算
              }
              return dark ? darkFallback : lightFallback
            }
            // 面板底：亮 #fff / 暗 #232324（dsw bg-layer-1 同值域）
            // 文本四级：主 primary（亮白）> secondary > muted > faint——**暗色下层级翻转**
            //（faint 最接近底色）。全部经亮度判据防「暗底暗字」。
            /**
             * cycle-36（可访问性修复·WCAG AA）：
             * 亮色下 `--text-faint` 原为 #94a3b8，对白底对比度仅 **2.56:1**
             * （AA 正文要求 4.5:1，大字要求 3:1）——而它被大量用于说明文字、
             * 计数副标题、时间戳等**需要真正读**的内容，属实测可证的可访问性缺陷。
             * 重排四级（每级都 ≥4.5:1，且相邻层级保持可辨差异）：
             *   亮：#0f172a 17.85 / #475569 7.58 / #596a80 5.53 / #64748b 4.76
             *   暗：#e2e8f0 12.74 / #cbd5e1 10.58 / #94a3b8 6.12 / #7d8fa6 4.75
             * 纪律：主题色板改动必须附「对比度实测值」，否则「看起来能看清」不是依据
             * （与教训㉖「度量口径先问是否成立」同源：可读性是可计算的，不该靠感觉）。
             */
            style.textContent = `
              :root{
                --surface-card:${read('--dsw-alias-bg-layer-1', '#232324', '#fff')};
                --text-primary:${read('--dsw-alias-label-primary-foreground', dark ? '#e2e8f0' : '#0f172a', '#0f172a')};
                --text-secondary:${dark ? '#cbd5e1' : '#475569'};
                --text-muted:${dark ? '#94a3b8' : '#596a80'};
                --text-faint:${dark ? '#7d8fa6' : '#64748b'};
                /**
                 * BL-A11Y-01：品牌强调文字色（标签/当前日/模块名等）。
                 *
                 * 收敛前这些地方硬编码 "#4338ca"：亮底 7.90:1（达标），
                 * 但**暗底只有 1.99:1**——深紫字压暗面，肉眼几乎看不见。
                 * 实测（WCAG 公式）：dark 候选 #818cf8=5.26、#a5b4fc=7.88、#c7d2fe=10.53，
                 * 取 #a5b4fc（7.88）与亮色侧 7.90 基本对等，视觉延续性也最好。
                 * 纪律同上方注释：色板改动必须附对比度实测值。
                 */
                --text-brand:${dark ? '#a5b4fc' : '#4338ca'};
                /**
                 * BL-A11Y-02：品牌标签底色。
                 *
                 * 收敛前 KgChips 的 KV_TAG 与 study-view 的 tagStyle 都用硬编码 "#eef2ff"
                 * ——那是**不透明浅底**（亮度 0.89），在暗色面板里是一块刺眼亮矩形，
                 * 而压在它上面的文字是 "--text-brand"（暗色 #a5b4fc，浅紫）→ 浅底浅字。
                 * 实测暗底候选："#1e1b4b"（亮度 0.016）与 #a5b4fc 对比 8.02:1。
                 * 亮色仍用 #eef2ff（与 #4338ca 对比 7.90:1），保持既有视觉。
                 */
                --tag-bg:${dark ? '#1e1b4b' : '#eef2ff'};
              }`
          }
          apply()
          try {
            mq = window.matchMedia('(prefers-color-scheme: dark)')
            onChange = () => apply()
            if (mq.addEventListener) mq.addEventListener('change', onChange)
            else if (mq.addListener) mq.addListener(onChange)
            // 宿主 JS 强制主题走 html.style（color-scheme: light/dark）——MutationObserver 补通道
            // （cycle-39 实证：宿主初始化晚于插件 apply → 首次 apply 拿到残值，必须重算）
            mo = new MutationObserver(() => apply())
            mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
            // 初始化竞态兜底：宿主样式晚加载时 dsw 残值会在几百 ms 内变化 → 延迟重算两次
            t1 = setTimeout(apply, 300)
            t2 = setTimeout(apply, 1200)
          } catch { /* matchMedia/MutationObserver 缺席 → 首次 apply 已兜底 */ }
          /** cleanup：逐一释放本代持有的全部外部资源（R7 纪律：只清自己那代） */
          return () => {
            try { if (mo) mo.disconnect() } catch { /* 已断开 */ }
            try {
              if (mq && onChange) {
                if (mq.removeEventListener) mq.removeEventListener('change', onChange)
                else if (mq.removeListener) mq.removeListener(onChange)
              }
            } catch { /* 已移除 */ }
            try { if (t1) clearTimeout(t1) } catch { /* 已触发 */ }
            try { if (t2) clearTimeout(t2) } catch { /* 已触发 */ }
            try { if (!PREV && style.parentNode) style.parentNode.removeChild(style) } catch { /* 已移除 */ }
          }
        } : null
        if (themeEffect) ctx.effect(themeEffect, 'kaogong theme adapter')


        // 样式注入双保险（R11 取证：combo 环境 `styles` 内置全局可能不存在，
        // 直接 styles.insert 抛 ReferenceError → 条目激活失败）
        /**
         * ── BL-UI-25：三条 a11y/交互样式必须**限定作用域**（第三轮规范审计 P0）──
         *
         * 收敛前这三条都是**全局选择器**，会穿透到宿主自身的 UI：
         *
         * ① 可点反馈：[style*="cursor: pointer"]:hover —— 属性选择器不限作用域，
         *    命中宿主**每一个**行内 cursor:pointer 的元素（所有按钮/链接/可点卡片）：
         *    用户把鼠标移到 DSH 任何按钮上亮度都被本插件改掉。
         *    官方样式规范：全局样式表归 ui-theme，包级样式必须隔离；
         *    且 :hover 规则必须包进 @media (hover: hover)（触屏无 hover 语义）。
         *
         * ② 焦点环：裸 :focus-visible 是**全站**焦点环，把宿主自己的 focus ring
         *    强制成本插件品牌色。
         *
         * ③ 减弱动效：选择器是 .kg-frame * —— 而 .kg-frame **只出现在右侧 tab**，
         *    左栏主面板的根是 .kg-page，**不在约束范围内**（主面板 transition 不受控）。
         *
         * 修法：三条全部收敛到插件两个根容器 .kg-shell / .kg-page 之内，
         * hover 包进 @media (hover:hover)，reduced-motion 同时覆盖两个根。
         * （注释放在模板字符串**外面**：CSS 文本里出现反引号会提前终止模板。）
         */
        const CSS = `
          .kg-shell{width:100%;height:100%;display:flex;flex-direction:column}
          .kg-frame{flex:1;min-height:0;display:flex;position:relative}
          .kg-frame iframe{border:0;width:100%;height:100%;background:#fff}
          .kg-bar{display:flex;align-items:center;gap:8px;padding:5px 10px;font-size:11.5px;color:var(--text-muted,#64748b);background:rgba(148,163,184,.08);border-bottom:1px solid rgba(148,163,184,.18);flex-shrink:0}
          .kg-bar button{border:0;background:none;cursor:pointer;font-size:11.5px;color:#6366f1;padding:2px 6px;border-radius:5px}
          .kg-dot{width:7px;height:7px;border-radius:50%;background:#10b981;flex-shrink:0}
          .kg-load{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:#64748b;font-size:13px}
          .kg-spin{width:26px;height:26px;border:3px solid #e2e8f0;border-top-color:#6366f1;border-radius:50%;animation:kgspin .8s linear infinite}
          @keyframes kgspin{to{transform:rotate(360deg)}}
          .kg-page{display:flex;flex-direction:column;height:100%;overflow:hidden}
          .kg-page-head{display:flex;align-items:center;gap:10px;padding:10px 18px;border-bottom:1px solid rgba(148,163,184,.25);flex-shrink:0;flex-wrap:wrap}
          .kg-page-title{font-size:15px;font-weight:800;background:linear-gradient(135deg,#6366f1,#8b5cf6);-webkit-background-clip:text;-webkit-text-fill-color:transparent}
          .kg-page-body{flex:1;min-height:0}
          .kg-navbtn{border:0;cursor:pointer;font-size:12px;font-weight:600;padding:5px 10px;border-radius:8px;font-family:inherit;background:transparent;color:var(--text-muted,#64748b)}
          @media (hover:hover){
            .kg-bar button:hover{background:rgba(99,102,241,.1)}
            .kg-navbtn:hover{background:rgba(99,102,241,.08)}
            .kg-shell [style*="cursor: pointer"]:hover,.kg-shell [style*="cursor:pointer"]:hover,
            .kg-page [style*="cursor: pointer"]:hover,.kg-page [style*="cursor:pointer"]:hover{filter:brightness(1.06)}
          }
          .kg-shell [style*="cursor: pointer"]:active,.kg-shell [style*="cursor:pointer"]:active,
          .kg-page [style*="cursor: pointer"]:active,.kg-page [style*="cursor:pointer"]:active{filter:brightness(.94)}
          .kg-navbtn.on{background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff}
          .kg-tabhome{flex:1;min-height:0;display:block;width:100%}
          @media (max-width:420px){.kg-bar{font-size:10.5px;gap:5px}}
          .kg-shell :focus-visible,.kg-page :focus-visible{outline:2px solid var(--brand,#6366f1);outline-offset:2px}
          @media (prefers-reduced-motion:reduce){
            .kg-shell *,.kg-page *,.kg-shell [style*="animation"],.kg-page [style*="animation"]{animation-duration:.01ms!important;transition-duration:.01ms!important}
          }
        `
        ctx.effect(() => {
          if (typeof (globalThis as any).styles !== 'undefined' && (globalThis as any).styles && (globalThis as any).styles.insert) {
            return (globalThis as any).styles.insert(CSS) || (() => {})
          }
          try {
            const el = document.createElement('style')
            el.textContent = CSS
            document.head.appendChild(el)
            return () => { try { el.remove() } catch {} }
          } catch { return () => {} }
        }, 'kaogong styles')

        // ── 左栏双席位：面板图标 + main 全屏原生面板 ──
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 120, label: () => t('title') },
            KaogongPanelIcon,
          )
        ), 'kaogong panel icon')

        // ── cycle-13 对话窗口瘦身：会话输入区「练题」控件（conversation.input.left）已随
        // 对应组件一并下线 —— 对话窗口回归纯对话，练题全部收敛到左栏面板 ──

        ctx.effect(() => ctx.slots.inject('main', () =>
          ctx.slots.register(
            /**
             * ⚠️ BL-HOST-02：这里**只能传稳定值**（`t`），绝不能读可变的工作区键——
             * root keyed slot 的 inject 结果被宿主 `cachedRootInject` 永久缓存，
             * 传进来的 `wsKey` 会冻结在首帧。工作区键由面板内部订阅 `kgWsStore` 获取。
             * 守卫：`HOSTC-12` 断言此处不出现 `wsKey:`。
             */
            { name: 'main', key: PANEL_ID, inject: () => ({ t }) },
            KaogongMainBounded,
          )
        ), 'kaogong main panel')

        // ── 右侧边栏 tab（双注册同 id + guide 入口）──
        ctx.inject(['sidebarRightTabs'], (injected: any) => {
          const tabs = injected.get('sidebarRightTabs')
          if (!tabs) { console.error('sidebarRightTabs 服务缺失，标签注册跳过'); return }
          const disposers: any[] = []
          disposers.push(tabs.register({
            id: PANEL_ID, kind: TAB_KIND, priority: 'extension', keepMounted: true,
            title: () => t('title'),
            // AUDIT-01（P1）：实装 sidebar-right 的 guide 条目必填 id（pin 键 = kind:id），
            // 缺失会生成 kaogong:undefined，导致引导卡片固定/取消固定身份损坏。
            guide: [{ id: PANEL_ID, order: 200, title: () => t('title'), description: () => t('guideDesc') }],
          }))
          disposers.push(ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab', key: PANEL_ID,
                inject: (sessionId: any) => {
                  // cycle-74：返回值改为 {key, basis}——同步更新全部消费点（教训⑯）
                  const resolved = resolveWorkspaceKey(ctx, sessionId)
                  // BL-HOST-02：写入订阅式 store（主面板通过 useSyncExternalStore 跟随）
                  kgWsStore.set(resolved.key, resolved.basis)
                  /**
                   * BL-UI-22：不再注入 `onOpenBrowser`——它唯一的消费方是
                   * 「端口兜底 iframe → 在浏览器打开」按钮，而兜底分支已改原生组件。
                   * 保留一个无人调用的注入项 = 死参数（BL-UI-16 同族）。
                   */
                  return { wsKey: resolved.key, wsBasis: resolved.basis, t }
                },
              },
              KaogongTabBounded,
            )
          ))
          console.log('kaogong 双入口已注册 (left=panel, right=tab, 宿主原生面板优先)')
          return () => { for (const d of disposers) { try { d() } catch {} } }
        })
        /**
         * BL-HOST-03：`sidebarRightTabs` 缺席时 `ctx.inject` 的回调**根本不会执行**
         * （服务不存在 → 回调不跑），所以上面那句 `console.error` 只在「服务存在但为 null」
         * 时才会打。精简组合（未挂 `@dsh-client-ui-sidebar-right`）下右侧入口会**静默消失**，
         * 日志里一行都没有——与项目「诚实降级要可见」的纪律相悖。
         * 这里加一次性延迟探测：3s 后仍无服务 → warn 一次（定时器挂在 effect 上，卸载即清）。
         */
        ctx.effect(() => {
          const timer = setTimeout(() => {
            if (warnedNoSidebarRight) return
            let has = false
            try { has = !!ctx.get('sidebarRightTabs') } catch { has = false }
            if (!has) {
              warnedNoSidebarRight = true
              console.warn('[dsh-kaogong] sidebarRightTabs 未就绪：右侧标签入口缺席（组合未挂载 sidebar-right？）。左栏面板不受影响。')
            }
          }, 3000)
          return () => { try { clearTimeout(timer) } catch { /* 已清 */ } }
        }, 'kaogong sidebar-right probe')
      },
    }
  },
})
