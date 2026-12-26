/**
 * views/papers-topics.tsx — 专题练习枢纽（从 papers-view 外提）
 *
 * 承接：NativeTopicsView（六大分区 tab 枢纽）+ TopicMethodView（方法论分区主区）
 * + TopicMethodHub（方法论分区：主区 + 历史遗留附区）。
 * 与 NativePapersView 的分界是**职责**：本文件是「专题入口的编排层」——不取业务题，
 * 只把行测刷题 / 图形推理 / 申论 / 方法论四个既有视图**懒挂载**成分区
 * （visited + 常驻 + 固定 key：切分区不重挂载、不丢状态、不重复请求）。
 *
 * 依赖方向：topics → study-view / papers-essay / huasheng13-view（单向，bundler 按拓扑序排布）。
 * 纪律：子视图一律 h()/JSX 真组件挂载，禁止当普通函数直调（R9 白屏事故）。
 */
import { React, entries, Stat, Card, RichText, KV_TAG, KV_BTN, KgEmpty, KgLoad } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { KgIcon, isKgIconName } from '../components/primitives/KgIcon.js'
import { useApiData } from '../hooks/index.js'
import { NativePracticeView, NativeTuxingView } from './study-view.js'
import { NativeHuasheng13View } from './huasheng13-view.js'
import { NativeEssayView } from './papers-essay.js'

const TOPIC_HUB_TABS = [
  { id: 'overview', label: '总览' },
  { id: 'practice', label: '行测刷题' },
  { id: 'tuxing', label: '图形推理' },
  // cycle-63（用户要求）：深度题库分区已删除——数据层与语义完全并入统一池后，
  // 「按模块/按 kadian 抽题」在「✏️ 行测刷题」与「🗄 统一题库」都能完成，
  // 独立分区只剩重复入口价值。视图组件与路由登记同步移除。
  { id: 'essay', label: '申论' },
  { id: 'method', label: '方法论' },
]

interface NativeTopicsViewProps {
  api: ViewApi; onGo: any; initialModule?: any
  /** cycle-49：外部深链直达指定枢纽分区（如 method 页「去专题方法论」） */
  initialTab?: string
}
export function NativeTopicsView({ api, onGo, initialModule = '', initialTab = '' }: NativeTopicsViewProps) {
  const [tree, setTree] = React.useState(null)
  const [channel, setChannel] = React.useState('xingce')
  // 深链优先级：initialTab（显式分区）> initialModule（历史语义→practice）> 总览。
  // cycle-49：initialTab 让 method/search 等页能一键把用户带到专题枢纽对应分区。
  const validTab = TOPIC_HUB_TABS.some(t => t.id === initialTab) ? initialTab : ''
  const seedSec = validTab || (initialModule ? 'practice' : 'overview')
  const [sec, setSec] = React.useState(seedSec)
  const [visited, setVisited] = React.useState(() => ({ overview: true, [seedSec]: true }))

  React.useEffect(() => { api('/topics').then(setTree).catch(() => setTree(null)) }, [api])

  const visit = (id: string) => {
    setSec(id)
    setVisited((v: any) => (v[id] ? v : { ...v, [id]: true }))
  }

  // 胶囊分区 tab 条（选中渐变；data-kg-hub-tab 供测试/脚本锚定）
  const tabRow = (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 14, padding: 4, background: 'rgba(148,163,184,.09)', borderRadius: 12 }}>
      {TOPIC_HUB_TABS.map(tb =>
        <button
          key={tb.id}
          data-kg-hub-tab={tb.id}
          style={{ ...KV_BTN, border: 0, padding: '7px 15px', fontSize: 12.5, fontWeight: 700, borderRadius: 9, ...(sec === tb.id ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' } : {}) }}
          onClick={() => visit(tb.id)}
        >{tb.label}</button>)}
    </div>
  )

  // ── 总览分区：既有专题树（行测/申论频道 + 练习入口），内部行为零变化 ──
  const chs = tree ? (tree.channels || []) : []
  const cur = chs.find((c: any) => c.id === channel) || chs[0]
  const go = (entry: any) => { if (entry && onGo) onGo(entry.view, entry.params || {}) }
  const st = tree ? (tree.stats || {}) : {}

  // 频道切换 + 统计
  const head = (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        {chs.map((c: any) =>
          <button
            key={c.id}
            data-kg-channel={c.id}
            style={{ ...KV_BTN, padding: '8px 18px', fontSize: 13, ...(c.id === channel ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
            onClick={() => setChannel(c.id)}
          >{isKgIconName(c.icon) ? <KgIcon name={c.icon} decorative={true} /> : null} {c.name + '频道'}</button>)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 10, marginBottom: 14 }}>
        <Stat v={st.paperTotal} l="真题卷总数" color={C_BRAND} />
        <Stat v={st.xingcePapers} l="行测套卷" color="#0ea5e9" />
        <Stat v={st.essayPapers} l="申论套卷" color="#8b5cf6" />
        <Stat v={st.naokuTotal} l="深度标注题" color={C_SUCCESS} />
      </div>
    </div>
  )

  // 频道内的练习入口（cur 缺席时降级为提示，绝不抛错）
  const entriesCard = cur ? <Card title={'' + cur.name + '练习入口'}>
    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>{cur.desc}</div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10 }}>
      {(cur.entries || []).map((e: any, i: any) =>
        <div
          key={i}
          style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 14, cursor: 'pointer', textAlign: 'center', background: 'rgba(148,163,184,.04)' }}
          onClick={() => go({ view: e.view, params: e.params })}
        >
          <div style={{ fontWeight: 800, fontSize: 13.5 }}>{e.label}</div>
          <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 4 }}>{'点击进入'}</div>
        </div>)}
    </div>
  </Card>
    : <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'rocket', decorative: true }), ' 练习入口']}><KgEmpty text="专题数据暂不可用 — 可直接使用上方分区练习" /></Card>

  // 专题列表（按 kind 分组）
  const topics = cur ? (cur.topics || []) : []
  const groups: any = {}
  for (const t2 of topics) (groups[t2.kind] = groups[t2.kind] || []).push(t2)
  const KIND_LABEL = { module: '六大模块', category: '细分题型', 'essay-type': '申论题型' }

  const topicCards = entries(groups).map(([kind, list]) =>
    <Card {...{ key: kind }} title={((KIND_LABEL as Record<string, any>)[kind] || kind) + '（' + list.length + '）'}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 10 }}>
        {list.map((t2: any) =>
          <div
            key={t2.id}
            style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 13, cursor: 'pointer' }}
            onClick={() => go(t2.entry)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <span style={{ fontWeight: 800, fontSize: 13.5 }}>{t2.title}</span>
              {t2.questionCount ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{t2.questionCount + ' 题'}</span> : null}
              {t2.papers ? <span style={{ ...KV_TAG, fontSize: 10 }}>{t2.papers + ' 套'}</span> : null}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>{t2.desc || ''}</div>
            <div style={{ fontSize: 10.5, color: C_BRAND, marginTop: 6, fontWeight: 600 }}>{'开始练习 '}</div>
          </div>)}
      </div>
    </Card>)

  const overview = !tree
    ? <KgLoad label="加载专题…" />
    : <div>{head}{entriesCard}{...topicCards}</div>

  // 分区包裹：非当前分区 display:none 隐藏（保持挂载 → 状态不丢）
  const wrap = (id: string, node: any) => <div key={id} style={sec === id ? undefined : { display: 'none' }}>{node}</div>

  return (
    <div>
      {tabRow}
      {visited.overview ? wrap('overview', overview) : null}
      {/**
        * BL-UI-19：**四个分区挂载点必须透传 onGo**。
        *
        * 收敛前这里全部没传，而枢纽自己是有 onGo 的（`NativeTopicsView` 已解构）——
        * 后果：枢纽内「行测刷题」抽不到题时，「去题库管理」按钮因 `{onGo ? … : null}`
        * 直接不渲染；「图形推理」降级卡更是纯灰字（无任何可点去路）。
        * 这是 cycle-49「消灭死胡同」只做到一级视图、**没穿透到枢纽内部**的残留。
        */}
      {visited.practice ? wrap('practice', <NativePracticeView {...{ key: 'topic-practice' }} api={api} initialModule={initialModule || ''} onGo={onGo} onGoWrongbook={onGo ? () => onGo('wrongbook', {}) : undefined} />) : null}
      {visited.tuxing ? wrap('tuxing', <NativeTuxingView {...{ key: 'topic-tuxing' }} api={api} onGo={onGo} />) : null}
      {visited.essay ? wrap('essay', <NativeEssayView {...{ key: 'topic-essay' }} api={api} initialType="" onGo={onGo} />) : null}
      {visited.method ? wrap('method', <TopicMethodHub {...{ key: 'topic-method-hub' }} api={api} onGo={onGo} />) : null}
    </div>
  )
}

/**
 * 方法论技巧分区（cycle-13 新增，用户点名缺失）：两部分数据全部来自既有端点（只消费不新增）——
 * ① kaogong-skill 十主题方法论：/api/methods（目录）+ /api/method?topic=（markdown 正文）；
 * ② naoku 母题思维 / 易错点精选：/api/naoku/questions?count=20&random=0（ORDER BY id，确定性）
 *    过滤出带 mother/pitfalls 标注的题，取前 6 条做卡片。
 * 字段全部可选降级：目录缺失 / 题库未就绪 → 友好空态 + 静态引导卡，绝不抛错、绝不臆造字段。
 * R9：真组件（useState×6 + useEffect×2，hook 数恒定），由 NativeTopicsView 经 h() 挂载。
 */
interface TopicMethodViewProps { api: ViewApi }
export function TopicMethodView({ api }: TopicMethodViewProps) {
  const [open, setOpen] = React.useState('')                // 当前展开的方法论主题
  const [contents, setContents] = React.useState({})        // 主题正文缓存 { [topic]: content }
  const [busy, setBusy] = React.useState(false)
  const [pickOpen, setPickOpen] = React.useState(-1)

  // 债务清理：两处单端点取数迁 useApiData（与旧手写 effect 逐字等价——
  // 成功路径 transform 派生、异常/缺字段 fallback []，cancelled 防御由 hook 统一承担）。
  // hook 仍在组件顶部、数量恒定（R9）；本组件后续无早退 return。
  const { data: topics } = useApiData(api, '/methods', [], {
    transform: (d: any) => (d && Array.isArray(d.topics) ? d.topics : []), fallback: [],
  })
  // cycle-62 收敛：/naoku/questions?random=0 → /pool/questions?has=mother,pitfalls
  // （`has` 在服务端做 LENGTH(col)>0 过滤，替代「取 20 题再客户端过滤」的浪费）
  const { data: picks } = useApiData(api, '/pool/questions?count=20&source=naoku&has=mother,pitfalls', [], {
    transform: (d: any) => {
      const qs = (d && d.questions) || []
      return qs.filter((x: any) => x && ((x.dims && (x.dims.mother || x.dims.pitfalls)) || x.mother || x.pitfalls)).slice(0, 6)
    }, fallback: [],
  })

  const openTopic = async (label: string) => {
    if (open === label) { setOpen(''); return }
    setOpen(label)
    if (contents[label]) return
    setBusy(true)
    try {
      const d = await api('/method?topic=' + encodeURIComponent(label))
      setContents((c: any) => ({ ...c, [label]: (d && d.content) || '内容暂缺' }))
    } catch {
      setContents((c: any) => ({ ...c, [label]: '内容加载失败，请稍后重试' }))
    } finally { setBusy(false) }
  }

  // ① 方法论目录卡（网格）
  const methodGrid = topics === null
    ? <KgLoad label="加载方法论目录…" />
    : topics.length === 0
      ? <div style={{ fontSize: 12, color: C_WARN }}>{'方法论目录暂不可用（kaogong-skill 参考文件缺失）'}</div>
      : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
          {topics.map((tp: any) =>
            <div
              key={tp.id || tp.label}
              style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 13, cursor: 'pointer', textAlign: 'center', background: open === tp.label ? 'rgba(99,102,241,.07)' : 'rgba(148,163,184,.04)' }}
              onClick={() => openTopic(String(tp.label))}
            >
              <div style={{ fontWeight: 800, fontSize: 13 }}>{'' + tp.label}</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 4 }}>{open === tp.label ? '点击收起' : '点击展开全文'}</div>
            </div>)}
        </div>

  // 展开的方法论正文（RichText 渲染 markdown）
  const methodDetail = open && contents[open]
    ? <Card title={'' + open + ' · 方法论全文'}>
        <RichText text={String(contents[open])} fontSize={12.5} maxHeight={'48vh' as any} />
      </Card>
    : open ? <Card title={'' + open}><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{busy ? '加载正文…' : '正文暂缺'}</div></Card> : null

  // ② 母题思维 / 易错点精选卡
  const pickCards = picks === null
    ? <KgLoad label="加载母题精选…" />
    : picks.length === 0
      ? <Card title="母题思维 / 易错点精选">
          <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.8 }}>
          {/*
            BL-COMPAT-02：原文案写「需 Node ≥ 22.19 内置 node:sqlite」——**不准确**。
            实测 Node 官方沿革：`node:sqlite` 在 **22.5.0** 引入，但 22.x 与
            23.0–23.3 必须加 `--experimental-sqlite` 才可用；**23.4.0 起免 flag**。
            用户按「≥22.19」去对照版本号，会得出「我够了」的错误结论，
            然后面对一个查不到原因的降级界面（正是㉘「陈旧文案是用户可见缺陷」同族）。
            现在宿主自身要求 `^24.22.3 || >=26.13.1`，正常安装的宿主必然满足；
            这条提示只在「宿主被换过 Node」或「GongkaoNaoku 分片缺失」时才有意义，
            所以文案改为**指向真实原因**（分片/存储层），不再给版本号误导。
          */}
          {'深度题库未就绪（需统一的 SQLite 存储层可用，且 GongkaoNaoku 分片已安装），母题精选暂缺。'}
            <div style={{ marginTop: 6, color: '#4f46e5' }}>{'可先阅读上方方法论；或在左栏面板「深度题库」分区练习（那里有未掌握时的回落方案）。'}</div>
          </div>
        </Card>
      : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 }}>
          {picks.map((q: any, i: number) =>
            <div key={q.id || i}>
              <div
                style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 13, cursor: 'pointer', background: pickOpen === i ? 'rgba(139,92,246,.06)' : 'rgba(148,163,184,.04)' }}
                onClick={() => setPickOpen(pickOpen === i ? -1 : i)}
              >
                <div style={{ display: 'flex', gap: 5, marginBottom: 5, flexWrap: 'wrap' }}>
                  <span style={KV_TAG}>{q.module || '深度标注'}</span>
                  {q.type ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{q.type}</span> : null}
                  {q.mother ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{'母题'}</span> : null}
                  {q.pitfalls ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(239,68,68,.12)', color: C_DANGER }}>{'易错'}</span> : null}
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, lineHeight: 1.6 }}>{String(q.kadian || q.stem || '').slice(0, 56) + (String(q.kadian || q.stem || '').length > 56 ? '…' : '')}</div>
                <div style={{ fontSize: 10.5, color: C_BRAND, marginTop: 6, fontWeight: 600 }}>{pickOpen === i ? '收起 ' : '展开详情 '}</div>
              </div>
              {pickOpen === i ? <div style={{ border: '1.5px solid rgba(139,92,246,.35)', borderTop: 0, borderRadius: '0 0 12px 12px', padding: 12, background: 'rgba(139,92,246,.04)' }}>
                {q.stem ? <div style={{ marginBottom: 8 }}><div style={{ fontWeight: 700, fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 3 }}>{'题干'}</div><RichText text={String(q.stem).slice(0, 400)} fontSize={11.5} maxHeight={160} /></div> : null}
                {q.mother ? <div style={{ marginBottom: 8 }}><div style={{ fontWeight: 700, fontSize: 11.5, color: '#8b5cf6', marginBottom: 3 }}>{'母题思维'}</div><RichText text={q.mother} fontSize={11.5} maxHeight={200} /></div> : null}
                {q.pitfalls ? <div><div style={{ fontWeight: 700, fontSize: 11.5, color: C_DANGER, marginBottom: 3 }}>{'易错点'}</div><RichText text={q.pitfalls} fontSize={11.5} maxHeight={200} /></div> : null}
              </div> : null}
            </div>)}
        </div>

  return (
    <div>
      <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'method', decorative: true }), ' 方法论技巧（kaogong-skill 十主题）']}>
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>
          {'行测 / 申论 / 职测 / 综应 / 公基 / 公文 / 面试 / 时政 / 报考 / 复盘 十大主题备考方法论，点击主题展开全文。'}
        </div>
        {methodGrid}
      </Card>
      {methodDetail}
      <Card title="母题思维 / 易错点精选（深度题库标注）">
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>
          {'从 GongkaoNaoku 27506 题的五维标注中精选带「母题思维 / 易错点」的真题，点击卡片展开题干与标注全文。'}
        </div>
        {pickCards}
      </Card>
    </div>
  )
}

/**
 * 专题枢纽「📖 方法论」分区容器（cycle-18，用户明确要求）：
 * 「不要单独弄一个导航入口，放在专题下的方法论下即可」。
 *
 * 结构 = 主区 + 折叠附区：
 *  - 主区 = NativeHuasheng13View（花生十三体系，内置 25 篇语料，**零题库数据亦可用的底座**）
 *  - 附区 = TopicMethodView（kaogong-skill 十主题 + 深度题库母题精选，**依赖外部仓库安装**）
 *
 * 为什么保留附区而不直接删：后者是既有已交付能力，删掉等于悄悄移除功能；
 * 但两者数据域不同（huasheng13 六模块体系 vs 外部十主题仓库），混排会让读者以为是一套东西，
 * 因此用默认折叠的「另见」区隔开，并标明各自的数据依赖。
 *
 * R9：真组件，hook 数恒定（1 个 useState 管折叠态），子视图经 h() 挂载。
 */
/** BL-UI-19：枢纽必须能向子视图转发跨视图出口（否则语料未安装时「去题库管理」是死链） */
interface TopicMethodHubProps { api: ViewApi; onGo?: (v: string, params?: any) => void }
export function TopicMethodHub({ api, onGo }: TopicMethodHubProps) {
  const [showLegacy, setShowLegacy] = React.useState(false)
  return (
    <div>
      <NativeHuasheng13View key="hs13-in-hub" api={api} initialSection="overview" onGo={onGo} />
      <div style={{ marginTop: 14, borderTop: '1px dashed rgba(148,163,184,.35)', paddingTop: 12 }}>
        <button
          key="legacy-toggle"
          className="kg-navbtn"
          data-kg-hub-legacy="1"
          onClick={() => setShowLegacy((v: any) => !v)}
        >{(showLegacy ? '收起 · ' : '展开 · ') + '另见：kaogong-skill 十主题方法论 + 深度题库母题精选'}</button>
        <div style={{ fontSize: 11, color: 'var(--text-faint)', margin: '4px 0 0' }}>
          {'（这一部分是外部仓库内容：kaogong-skill 十主题 + GongkaoNaoku 母题精选；'}
          {'上方花生十三体系同样需要先在「题库管理」安装必选包 huasheng13，未装时上方会显示安装引导）'}
        </div>
        {showLegacy ? <TopicMethodView {...{ key: 'topic-method-legacy' }} api={api} /> : null}
      </div>
    </div>
  )
}

/** 申论练习 + 离线评改 */
/** BL-UI-19：补 `onGo`（申论视图的评价历史空态需要「去整卷模考」等出口） */