/**
 * papers-view.tsx — 真题卷库主视图（cycle-13 T-025 从 client.ts 拆出）
 *
 * 定位：卷库浏览入口——筛选（科目/年份/省份/考点）→ 列表 → 打开单卷。
 * 模考 / 专题 / 申论评改 / 列表 / 详情五块已按职责外提到同目录模块（末尾原样再导出，消费方零改动）：
 *
 *   · papers-library.tsx  卷库列表区（列表卡 + 最近模考卡；零 hook、零取数）
 *   · papers-detail.tsx   单卷详情（全卷浏览 / 限时答题 / 单题学习，三模式状态自持）
 *   · papers-exam.tsx     整卷模考 NativeExamView（exam 域独立链路）
 *   · papers-topics.tsx   专题枢纽 NativeTopicsView / TopicMethodView / TopicMethodHub
 *   · papers-essay.tsx    申论评改 NativeEssayView（含本地草稿暂存）
 *
 * 本文件只保留三件事：列表取数（filters 内容驱动 path）· 深链融合与「打开哪张卷」的持有 ·
 * 按 openId 二选一装配两个子域。
 *
 * 纪律：hook 全部在组件顶部且数量恒定；早退（含 openId 分支）在全部 hooks 之后；
 * 子域一律 JSX 真组件挂载（R9）；props 口径 { api, onGo?, initial* }（父层不下发 data）。
 */
import { React, entries, KgErr } from '../ui-kit.js'
import type { ViewApi } from '../ui-kit.js'
import { useApiData } from '../hooks/index.js'
import { PapersLibrary } from './papers-library.js'
import { PapersDetail } from './papers-detail.js'
// 外提的三条链路（导出面收口，消费方零改动）
import { NativeExamView } from './papers-exam.js'
import { NativeTopicsView, TopicMethodView, TopicMethodHub } from './papers-topics.js'
import { NativeEssayView } from './papers-essay.js'

/** 真题卷库 */
interface NativePapersViewProps {
  api: ViewApi
  initialSubject?: any
  /**
   * 视图跳转（cycle-80 BL-UI-16）：父层 `client.tsx:161` **早已注入** `onGo: go`，
   * 但组件 props 未声明也未解构 → 未就绪时无法给「去题库管理」去路。
   * 与 `NativePracticeView` 的 `onGo` 是同一形态（传了但没接 = 死参数）。
   */
  onGo?: (view: string, params?: any) => void
  /** cycle-深链融合：exam 别名路由直达答题模式（深链命中卷时自动开考） */
  initialMode?: 'answer'
  /** cycle-深链融合：深链指定的试卷 id（命中卷列表才生效，否则保持现状） */
  initialPaperId?: string
}
export function NativePapersView({ api, onGo, initialSubject = '', initialMode, initialPaperId }: NativePapersViewProps) {
  // cycle-13 省份维度：filters 新增 province（与 subject/year 并列，URL 构建自动透传 ?province=）
  const [filters, setFilters] = React.useState({ subject: initialSubject || '', year: '', province: '' })
  // T-019：按考点看卷
  const [mode, setMode] = React.useState('year')
  const [cat, setCat] = React.useState('')
  // 债务清理：两处条件取数迁 useApiData（path=null 即条件不取数，与旧 effect 的
  // `if (...) return` 等价；cancelled 防御/错误收敛由 hook 统一承担）。
  // ① 考点目录：仅 topic 模式取一次（deps=[] 不重取；path=null 时 data 保持 null → cats=[]）
  // cycle-62 收敛：/naoku/categories → /pool/kadians（响应含 k + kadian + category 超集）
  const { data: catsData } = useApiData(api,
    mode === 'topic' ? '/pool/kadians?limit=30' : null, [],
    { transform: (d: any) => (d && d.list) || [], fallback: [] })
  const cats: any[] = (catsData as any) || []
  // ② 按考点看卷：cat 为空 → path=null（派生 catPapers=null，等价旧 setCatPapers(null)）
  // cycle-62 收敛：/naoku/papers → /pool/papers-by-kadian
  const { data: catPapersData } = useApiData(api,
    cat ? '/pool/papers-by-kadian?category=' + encodeURIComponent(cat) : null, [cat],
    { transform: (d: any) => (d && d.papers) || [], fallback: [] })
  const catPapers = cat ? ((catPapersData as any) || []) : null

  /* 「打开哪张卷」由父层持有：为 null 时渲染卷库列表，非空时渲染单卷详情（详情自持三模式状态） */
  const [openId, setOpenId] = React.useState(null)
  const [ppDeepLinkApplied, setPpDeepLinkApplied] = React.useState(false)
  const [ppDeepLinkArmed, setPpDeepLinkArmed] = React.useState(false)
  // path 由 filters 内容序列化——filters 是对象状态，字符串化后内容变化即重取，引用变化不重取）。
  const listQs = entries(filters).filter(([, v]) => v).map(([k, v]) => '&' + k + '=' + encodeURIComponent(v)).join('')
  /**
   * cycle-80 BL-UI-16：**保留未就绪信息**（此前 fallback 只说 `{papers:[],total:0}`）。
   *
   * ── 缺陷 ──
   *   服务端在卷数据未入库时返回 `{ready:false, fallback:true, ingesting, hint}`,
   *   而 UI 的 fallback 把响应整体替换成 `{papers:[],total:0}` —— hint/ready 全丢。
   *   未装 gwy-zhenti 的用户看到的是「真题卷库（0 套）」+ 一片空白，
   *   既不知道原因，也没有「去题库管理」的入口 → 整条真题卷链路不可用且无从修复。
   *   这与 BL-UI-14 的练习空态、BL-UI-12 的「自动恢复」是同一族：
   *   **诚实降级 ≠ 死路**。
   *
   * 落法：fallback 保留 ready/ingesting/hint，列表头按它分流给去路。
   */
  /**
   * BL-PERF-08：**删除 `?_=1` 缓存破坏参数**。
   *
   * 收敛前这里写死 `?_=1`，与两处服务端口径同时锁死了缓存：
   *   ① 服务端统一 `Cache-Control: no-store`（http.ts，两处 finish 前）；
   *   ② 客户端再叠一个 `_=1` 伪参数强制每次视为不同 URL。
   * 结果 `/api/papers` 每次全量下发 **692 KB**（实测），而它一天内几乎不变。
   * 只改一处等于白改——必须**两侧同波次**松开（这是本注释存在的理由）。
   *
   * 现在：URL 稳定 → 浏览器/中间缓存可复用 + 服务端 gzip（692 KB → 41 KB）。
   * 数据变化由 `tick` 显式刷新令牌驱动（用户点刷新/筛选变更时 URL 会带真实参数变化）。
   */
  const { data: list, err: listErr, errMeta: listErrMeta, reload: reloadList } = useApiData(api, '/papers' + listQs, [], {
    fallback: { papers: [], total: 0, ready: false, ingesting: false, hint: '' },
  })
  /**
   * ── BL-BIZ-14：模考历史必须可见（业务审计「recent[] 零消费」）──
   *
   * 服务端 `/api/paper/exam/history` 一直返回 `{total, recent[], avgRate}`，
   * 而客户端**只有仪表盘读 total/avgRate**（两个聚合数字），`recent[]` 零消费——
   * 用户想问「这套卷我上周做过、多少分来着」，界面上无答案。
   *
   * 这里补一个弱依赖取数（失败返回 null，卡片级降级，绝不拖垮列表页）。
   */
  const { data: examHist } = useApiData(api, '/paper/exam/history', [], { fallback: null })

  // cycle-深链融合：exam 别名路由（papers + initialMode:'answer'）直达答题模式。
  // 守纪律：仅在卷列表就绪、initialPaperId 命中列表时开考；依赖精确（list/initialMode/initialPaperId），
  // 一次性 applied 状态防死循环（setOpenId 触发的换卷 effect 不得重跑本 effect）。
  // 与「换卷重置」语义协同：本 effect 先置开考旗标，换卷 effect 见旗标命中则进入 answer 而非 browse。
  React.useEffect(() => {
    if (ppDeepLinkApplied || initialMode !== 'answer' || !initialPaperId || !list) return
    const hit = Array.isArray(list.papers) && list.papers.some((p: any) => p && p.id === initialPaperId)
    if (!hit) { setPpDeepLinkApplied(true); return }
    setPpDeepLinkArmed(true)
    setOpenId(initialPaperId)
    setPpDeepLinkApplied(true)
  }, [ppDeepLinkApplied, initialMode, initialPaperId, list])

  /* ── 详情自洽：父层只持有「打开哪张卷」，三模式状态全部在 papers-detail 内 ── */
  if (openId) {
    return (
      <PapersDetail
        api={api}
        paperId={openId}
        onClose={() => setOpenId(null)}
        onGo={onGo}
        deepLinkAnswer={ppDeepLinkArmed}
        onDeepLinkConsumed={() => setPpDeepLinkArmed(false)}
      />
    )
  }

  // 查询/业务错误与「未安装的空库」是两种状态：不得把真实故障误报为未安装题库。
  if (listErr) {
    return (
      <div data-kg-papers-error="1">
        <KgErr label="真题卷列表加载失败" msg={listErr + (listErrMeta && listErrMeta.hint ? '：' + String(listErrMeta.hint) : '')} onRetry={reloadList} />
      </div>
    )
  }

  return (
    <PapersLibrary
      list={list} cats={cats} catPapers={catPapers} examHist={examHist}
      filters={filters} setFilters={setFilters} mode={mode} setMode={setMode} cat={cat} setCat={setCat}
      initialMode={initialMode} onGo={onGo} onOpen={setOpenId} onArmDeepLink={setPpDeepLinkArmed}
    />
  )
}

/**
 * 导出面收口（拆分纪律：原文件保留全部对外导出，消费方零改动）。
 * 被外提的模块不反向 import 本文件，故无环，bundler 拓扑序稳定。
 */
export { NativeExamView, NativeTopicsView, TopicMethodView, TopicMethodHub, NativeEssayView }
