/**
 * views/pool-detail.tsx — 单题详情与其关系/操作按钮族（从 pool-view 外提）
 *
 * 承接：PoolDetail（单题详情卡）+ 四个关系/操作按钮块：
 *   PoolAddWrongBtn（加入错题本）/ PoolGraphBtn（关系图）/ PoolReviewBtn（校验标记）/
 *   PoolAnalysisVersionsBtn（解析版本）。
 * 为什么按钮与详情同文件：四个按钮**只**被 PoolDetail 挂载，且共享同一份题干上下文（d）；
 * 把它们拆成四个文件会让「详情卡由哪些操作组成」在多文件间拼装才能看全，是可读性净损失。
 * 与主视图的分界是**职责**：这里全是「针对一道题能做什什么」的交互，主视图只管检索/分页/抽题。
 *
 * 纪律：零取数（api 由调用方注入）；所有关系类型显示走 POOL_REL_FALLBACK 降级副本；
 * hook 全部在组件顶部（PoolDetail 无 hook，子按钮各自持有自己的 busy/结果态）。
 */
import { h, React, Card, RichText, KV_TAG, KV_BTN } from '../ui-kit.js'
import { C_AMBER, C_BRAND } from '../components/primitives/ui-tokens.js'
import { KgIcon } from '../components/primitives/KgIcon.js'
import { POOL_REL_FALLBACK, poolOptionsOf } from './pool-shared.js'


/** 加入错题本按钮（真组件化：hook 在本组件内，走 /api/history/entries 真实补录契约） */
function PoolAddWrongBtn({ d, api }: any) {
  const [state, setState] = React.useState('idle')
  const [msg, setMsg] = React.useState('')
  const add = React.useCallback(async () => {
    if (!d || !d.stem) { setState('err'); setMsg('缺少题干，无法加入错题本'); return }
    setState('busy')
    try {
      const question: any = {
        stem: d.stem, module: d.module || '', type: d.type || d.qtype || '',
        options: poolOptionsOf(d.options), correctAnswer: d.answer || d.correctAnswer || '',
        analysis: d.analysis || '', kadian: d.kadian || '', canonicalId: d.canonicalId || '',
        groupMaterial: d.groupMaterial || '', no: d.seq || d.no || d.number || 0,
      }
      /**
       * cycle-79 BL-API-17：改走 `POST /api/wrong`（**主动标记为错题**），
       * 不再复用 `/api/history/entries`（**历史补录**通道）。
       *
       * ── 收敛前的语义错配 ──
       *   补录通道会给条目打 `source:'import'` + `historical:true`，于是：
       *     · 不计入「今日新刷/趋势/打卡」（统计隔离按 source 判定）；
       *     · 错题本显示「纸质补录」标签。
       *   可用户是**今天在题库里看了题、主动标为错题**，与「翻出纸质错题册补录」
       *   是两回事。原通道语义没错，错的是复用它。
       *
       * ── 新语义 ──
       *   与练习中答错**同等对待**：进错题本、箱位=1、按五箱间隔算 dueAt；
       *   但**不写 history**（用户没作答，伪造答题记录会污染正确率——
       *   比标错 source 更严重）。
       */
      const out = await api('/wrong', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      })
      if (out && out.ok) {
        setState('done')
        // 文案带箱位信息，让用户知道它已进入 SRS 调度（不只是「收进夹子」）
        setMsg('已加入错题本（第 ' + (out.box || 1) + ' 箱，明天起可回炉）')
      } else {
        setState('err'); setMsg(String((out && out.error) || '加入失败'))
      }
    } catch (e: any) { setState('err'); setMsg(String((e && e.message) || e)) }
  }, [api, d])
  if (state === 'done') return <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{msg}</span>
  return (
    <span>
      <button style={KV_BTN} disabled={state === 'busy'} onClick={add}>{state === 'busy' ? '加入中…' : '加入错题本'}</button>
      {state === 'err' ? <span style={{ fontSize: 9.5, color: C_AMBER, marginLeft: 6 }}>{msg}</span> : null}
    </span>
  )
}

/**
 * 关系子图（BL-API-26 · `/api/pool/graph` 的首个消费方）。
 *
 * ── 为什么需要它（能力空转第 N 例）──
 *   `/api/pool/graph` 自统一池落地起就实现完整（BFS 邻域、深度受限、rel_type 过滤），
 *   但 `src/client/**` 对它 **grep 零命中**。实测 `?node=判断推理&depth=1` 能返回
 *   201 节点 / 200 边——**能力是真的、只是没人用**。
 *
 * ── 与 `/api/graph/neighborhood` 的区别（不要混用）──
 *   两者都叫「图」，但语义完全不同，混用会得到错误的认知：
 *     · `/api/graph/neighborhood` = **插件能力图**（端点/视图/工具之间的 produces/consumes 边）
 *       —— 答「这个端点被谁消费」。
 *     · `/api/pool/graph`        = **题库内部关系图**（题 ↔ 考点/材料/模块/相似题）
 *       —— 答「这道题和哪些知识单元相连」。
 *   本组件消费后者，故**不渲染知识图谱的 canvas 引擎**（那是能力图专用的物理布局），
 *   只用列表/芯片形态：关系图的用户价值在「看清连接」，不在「看动画」。
 *
 * ── 设计约束 ──
 *   · 懒加载：点击才请求（详情页已 7 段渲染，再加一次首屏请求是净负担）；
 *   · 深度固定 1：`depth=2` 在稠密考点上会爆炸（实测 1 跳已 201 节点）；
 *   · 截断透明：服务端 `nodeCount/edgeCount` 是**截断后**的计数（BFS 每条边 LIMIT 200），
 *     故必须显式说明「已展开 N 个节点」，不能让用户以为是全图（教训㊼）；
 *   · 降级：`fallback`/`error` 时保留详情原有内嵌 relations，只显示原因，不空转。
 */

export function PoolGraphBtn({ d, api }: any) {
  const [open, setOpen] = React.useState(false)
  const [state, setState] = React.useState('idle')   // idle | busy | done | err
  const [msg, setMsg] = React.useState('')
  const [g, setG] = React.useState(null)
  const reqRef = React.useRef({ generation: 0, abort: null as any, mounted: true })
  const nodeId = String((d && (d.canonicalId || d.id)) || '')
  const cancelOwn = React.useCallback(() => {
    const cur = reqRef.current
    cur.generation++
    const prev = cur.abort
    cur.abort = null
    try { if (prev) prev.abort() } catch { /* 旧请求已取消 */ }
  }, [])
  React.useEffect(() => {
    reqRef.current.mounted = true
    return () => {
      reqRef.current.mounted = false
      cancelOwn()
    }
  }, [cancelOwn])
  React.useEffect(() => {
    cancelOwn()
    setOpen(false); setState('idle'); setMsg(''); setG(null)
  }, [nodeId, cancelOwn])
  const open_ = React.useCallback(async () => {
    if (!nodeId) { setState('err'); setMsg('缺少题目标识，无法展开子图'); return }
    cancelOwn()
    const cur = reqRef.current
    const generation = cur.generation
    const live = () => cur.mounted && cur.generation === generation
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
    cur.abort = ctl
    setState('busy'); setMsg('')
    try {
      /**
       * `depth=1` 是刻意的：`/api/pool/graph` 的 BFS 每跳对每个节点取 `LIMIT 200` 条边，
       * depth=2 在「判断推理」这类稠密模块上会把上千节点拉回客户端。1 跳已足够回答
       * 「这题直接连着什么」，而用户真正的下一步（练此知识点/看相似题）都在一跳内。
       */
      const out = await api('/pool/graph?node=' + encodeURIComponent(nodeId) + '&depth=1&limit=120', ctl ? { signal: ctl.signal } : undefined)
      if (!live()) return
      if (out && out.error) { setState('err'); setMsg(String(out.error)); return }
      if (out && out.fallback) {
        /**
         * 池未就绪：不标成「错误」——这是**已知的降级态**（不是失败）。
         * 与详情内嵌 relations 的区别说清楚，避免用户以为数据坏了。
         */
        setState('err'); setMsg('统一池未就绪，关系子图不可用（可先重建题库）'); return
      }
      setG(out || { nodes: [], edges: [] })
      setState('done')
    } catch (e: any) { if (live()) { setState('err'); setMsg(String((e && e.message) || e || '子图加载失败')) } }
    finally { if (cur.abort === ctl) cur.abort = null }
  }, [api, nodeId, cancelOwn])
  const toggle = () => {
    if (open) {
      cancelOwn(); setOpen(false)
      // 已成功的区块收起只隐藏，重新展开复用数据；只在加载中被收起时回到可重试的初始态。
      if (state === 'busy') { setState('idle'); setMsg(''); setG(null) }
      return
    }
    setOpen(true)
    // 失败后重新展开给出真正重试，不是恢复上一代的错误文本。
    if (state === 'idle' || state === 'err') void open_()
  }
  if (!open) {
    return <button style={KV_BTN} data-kg-poolgraph-open="1" onClick={toggle}>{'关系子图 ›'}</button>
  }
  const nodes = (g && Array.isArray(g.nodes)) ? g.nodes : []
  const edges = (g && Array.isArray(g.edges)) ? g.edges : []
  /**
   * 边类型聚合：用户要看的是「有哪些关系」，不是 200 条边的原始清单。
   * 排序按 count 降序 + 类型名字典序（同 count 时稳定，避免抖动）。
   */
  const byType = new Map<string, number>()
  for (const e of edges) {
    const t = String((e && e.type) || '?')
    byType.set(t, (byType.get(t) || 0) + 1)
  }
  const typeRows = [...byType.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  /**
   * 节点按 kind 聚合（question / kadian / material / module …）。
   * kind 来自服务端 `relation.src_kind/dst_kind`，是题库 schema 的真实维度。
   */
  const byKind = new Map<string, number>()
  for (const x of nodes) {
    const k = String((x && x.kind) || '?')
    byKind.set(k, (byKind.get(k) || 0) + 1)
  }
  const kindRows = [...byKind.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  return (
    <div data-kg-poolgraph="1" style={{ marginTop: 8, padding: 9, borderRadius: 10, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#4f46e5' }}>关系子图（1 跳邻域）</span>
        {state === 'done' ? <span style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>{nodes.length} 节点 · {edges.length} 边</span> : null}
        <button style={{ ...KV_BTN, marginLeft: 'auto', fontSize: 10, padding: '1px 8px' }} onClick={toggle}>{'收起'}</button>
      </div>
      {state === 'busy' ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'加载中…'}</div> : null}
      {state === 'err' ? <div data-kg-poolgraph-err="1" style={{ fontSize: 10.5, color: C_AMBER }}>{msg}</div> : null}
      {state === 'done' && !nodes.length ? (
        <div data-kg-poolgraph-empty="1" style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'该题在库里没有关系边（孤立题）——通常意味着它是单源且未标注考点'}</div>
      ) : null}
      {state === 'done' && nodes.length ? (
        <div>
          <div style={{ fontSize: 9.5, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>节点构成</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 7 }}>
            {kindRows.map(([k, n]) => (
              <span key={k} data-kg-poolgraph-kind={k} style={Object.assign({}, KV_TAG, { fontSize: 9.5 })}>{k + ' · ' + n}</span>
            ))}
          </div>
          <div style={{ fontSize: 9.5, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>关系类型</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {typeRows.map(([t, n]) => (
              <span key={t} data-kg-poolgraph-rel={t} style={Object.assign({}, KV_TAG, { fontSize: 9.5, background: 'rgba(148,163,184,.14)', color: 'var(--text-secondary,#475569)' })}>
                {(POOL_REL_FALLBACK[t] || t) + ' · ' + n}
              </span>
            ))}
          </div>
          {/**
           * 截断透明（教训㊼ 同族）：服务端 BFS 每条边 `LIMIT 200`、整体 `limit` 参数上限 800，
           * 而 `nodeCount/edgeCount` 是**截断后**的计数。用户看到「201 节点」时必须知道
           * 这是「展开了 201 个」而不是「总共 201 个」——否则会误以为关系图很小。
           * 判据：命中服务端 limit 上限（≥120 即我们请求的量）时提示可能被截断。
           */}
          {edges.length >= 120 ? (
            <div data-kg-poolgraph-trunc="1" style={{ fontSize: 9.5, color: C_AMBER, marginTop: 6 }}>
              {'已展开 ' + edges.length + ' 条边（触及单次上限）——关系可能更多；可到「知识图谱」按考点查看全局'}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 人工校验答案按钮（cycle-81 · BL-API-18）。
 *
 * ── 为什么需要它 ──
 *   `POST /api/pool/review` 是本插件**唯一的写库端点**（写入 `review` 表：
 *   official→verified 答案校验），实现完整——含统计快照失效 + `broadcast('question')`
 *   让图谱/检索/统计级联刷新。但它**既无 UI 消费也无任何测试**（client grep=0,
 *   tests grep=0），是审计标记的 P0-3「零消费零守卫的写端点」。
 *
 *   后果不是「功能少一点」，而是：
 *     · 题库里答案有争议的题（多源冲突时尤其常见）**无法人工裁决**——
 *       用户只能看着两个不同答案，没有任何入口把它标成「已核对」；
 *     · 这条写路径一旦语义漂移（如 officialAnswer 覆盖 verified），无人发现。
 *
 * ── 设计 ──
 *   · 不弹窗、不新页面：按钮就在详情「答案」段旁，点开内联一行输入；
 *   · 默认值取当前答案（`d.answer`），用户改了才提交——减少无意义写入；
 *   · 成功后就地显示「已校验」并**不**自动关闭（用户可能还要继续看解析）；
 *   · 失败保留输入并显示原因（不假装成功）。
 */

export function PoolReviewBtn({ d, api }: any) {
  const [open, setOpen] = React.useState(false)
  const [val, setVal] = React.useState('')
  const [state, setState] = React.useState('idle')  // idle | busy | done | err
  const [msg, setMsg] = React.useState('')
  const [saved, setSaved] = React.useState(null)   // 成功后保留已校验值，供父层立即刷新与展示
  // 同步闸防同一帧双击；token 区分同实例切题前后的请求，旧回调不能污染新题或挡住下一次提交。
  const inFlightRef = React.useRef({ token: 0, busy: false })
  const cidKey = String((d && (d.canonicalId || d.id)) || '')
  const mountedRef = React.useRef(true)
  const activeKeyRef = React.useRef('')
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // 卸载后的完成回调不得再触发父层刷新（否则关闭详情后迟到结果会重新打开它）。
      inFlightRef.current.busy = false
      inFlightRef.current.token++
    }
  }, [])
  React.useEffect(() => {
    activeKeyRef.current = cidKey
    inFlightRef.current.busy = false
    inFlightRef.current.token++
    setSaved(null); setState('idle'); setMsg(''); setOpen(false)
  }, [cidKey])
  const cur = String((d && (d.answer || d.correctAnswer)) || '')
  const doneHere = state === 'done' && !!saved && String(saved.canonicalId || '') === cidKey
  const savedValue = saved && String(saved.canonicalId || '') === cidKey ? String(saved.verifiedAnswer || '') : ''
  // 同一详情实例刷新后使用服务端已归一的新值；失败重开仍保留上一成功确认（如有），不把未生效输入当已提交。
  const start = () => { setVal(String((d && d.answer) || savedValue || cur)); setMsg(''); setOpen(true) }
  const submit = React.useCallback(async () => {
    if (state === 'busy' || inFlightRef.current.busy) return
    const v = String(val || '').trim()
    if (!v) { setState('err'); setMsg('答案不能为空'); return }
    if (!/^[A-D]$/i.test(v)) { setState('err'); setMsg('当前仅支持单选 A/B/C/D；多选或主观题请保留原答案'); return }
    if (!d || !d.canonicalId) { setState('err'); setMsg('缺少 canonicalId，无法校验'); return }
    const token = ++inFlightRef.current.token
    inFlightRef.current.busy = true
    const keyAtStart = cidKey
    const stillOwn = () => mountedRef.current && activeKeyRef.current === keyAtStart && inFlightRef.current.token === token
    setState('busy')
    try {
      const out = await api('/pool/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ canonicalId: d.canonicalId, verifiedAnswer: v, status: 'confirmed' }),
      })
      if (out && out.ok) {
        if (!stillOwn()) return
        const confirmed = { ...out, canonicalId: out.canonicalId || keyAtStart, verifiedAnswer: String(out.verifiedAnswer || '').trim().toUpperCase() }
        setSaved(confirmed)
        setState('done'); setMsg('已校验为 ' + confirmed.verifiedAnswer + '，已同步到题目与错题本'); setOpen(false)
        // 立即应用已持久化的服务端返回值（父层同步合并），随后后台重取详情以校准材料/选项。
        if (typeof d.onReviewed === 'function') d.onReviewed(confirmed)
        if (typeof d.refresh === 'function') d.refresh()
      }
      else if (stillOwn()) { setState('err'); setMsg(String((out && out.error) || '校验失败')) }
    } catch (e: any) { if (stillOwn()) { setState('err'); setMsg(String((e && e.message) || e)) } }
    finally { if (mountedRef.current && inFlightRef.current.token === token) inFlightRef.current.busy = false }
  }, [api, d, val, cur, state, cidKey])
  if (!open) return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <button style={KV_BTN} data-kg-review-open="1" onClick={start}>{doneHere ? '修改答案校验' : '校验答案'}</button>
      {doneHere ? <span data-kg-review-done="1" style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{msg}</span> : null}
    </span>
  )
  return (
    <span data-kg-review-open="1" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <input value={val} onChange={(e: any) => setVal(e.target.value)} placeholder="人工核对后的答案"
        data-kg-review-input="1"
        style={{ fontSize: 11, width: 120, padding: '3px 6px', borderRadius: 6, border: '1px solid rgba(148,163,184,.4)' }} />
      <button style={KV_BTN} disabled={state === 'busy'} data-kg-review-submit="1" onClick={submit}>{state === 'busy' ? '提交中…' : '确认'}</button>
      <button style={KV_BTN} onClick={() => { setOpen(false); setState('idle'); setMsg('') }}>{'取消'}</button>
      {state === 'err' ? <span data-kg-review-err="1" style={{ fontSize: 9.5, color: C_AMBER }}>{msg}</span> : null}
    </span>
  )
}

/**
 * 跨源解析差异（BL-API-26 · `/api/pool/analysis-versions` 的首个消费方）。
 *
 * ── 为什么需要它 ──
 *   统一池把同一道题在**多个题库里的不同解析**各存一行（研究 21 纪律③），
 *   端点 `/api/pool/analysis-versions` 实现完整，但客户端 grep 零命中。
 *   实测 `?id=q:19283956` 返回 2 个版本（xingcezhenti / naoku），解析文本**内容相同**
 *   ——那本身就是有价值的信号（「两源一致 = 可信度高」）。
 *
 * ── 用户价值（不是「再显示一遍解析」）──
 *   详情页已显示单份解析。本组件的价值是回答**「这份解析可信吗」**：
 *     · 多源文本一致 → 高可信（不同来源独立给出同样结论）；
 *     · 多源文本不同 → 需要人工裁决（配合同页的「校验答案」按钮形成闭环）；
 *     · 只有一源 → 无对照，如实说明（不谎称「已交叉验证」）。
 *
 * ── 差异呈现的取舍（不做完整 diff 算法）──
 *   完整行级 diff（LCS）在本场景收益不抵成本：解析文本通常 100–500 字，
 *   用户要的是「有没有差别、差在哪一句」，不是「第 7 个字符不同」。
 *   故用轻量判据：
 *     · 归一化（折叠空白）后**完全相等** → 标「一致」；
 *     · 否则按句号/换行切句，取「只出现在部分版本里的句子」作为差异点。
 *   这样既避免引入 diff 依赖（本项目零 npm 运行时依赖），又给出可操作信息。
 *
 * ── 降级 ──
 *   `count <= 1` 时**不渲染入口**（单一解析无对照价值，渲染只会增加噪声）；
 *   失败保留原有解析显示，只给一行原因。
 */

export function PoolAnalysisVersionsBtn({ d, api }: any) {
  const [open, setOpen] = React.useState(false)
  const [state, setState] = React.useState('idle')   // idle | busy | done | err
  const [msg, setMsg] = React.useState('')
  const [data, setData] = React.useState(null)
  const reqRef = React.useRef({ generation: 0, abort: null as any, mounted: true })
  const cid = String((d && (d.canonicalId || d.id)) || '')
  const cancelOwn = React.useCallback(() => {
    const cur = reqRef.current
    cur.generation++
    const prev = cur.abort
    cur.abort = null
    try { if (prev) prev.abort() } catch { /* 旧请求已取消 */ }
  }, [])
  React.useEffect(() => {
    reqRef.current.mounted = true
    return () => {
      reqRef.current.mounted = false
      cancelOwn()
    }
  }, [cancelOwn])
  React.useEffect(() => {
    cancelOwn()
    setOpen(false); setState('idle'); setMsg(''); setData(null)
  }, [cid, cancelOwn])
  const load = React.useCallback(async () => {
    if (!cid) { setState('err'); setMsg('缺少题目标识'); return }
    cancelOwn()
    const cur = reqRef.current
    const generation = cur.generation
    const live = () => cur.mounted && cur.generation === generation
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
    cur.abort = ctl
    setState('busy'); setMsg('')
    try {
      const out = await api('/pool/analysis-versions?id=' + encodeURIComponent(cid), ctl ? { signal: ctl.signal } : undefined)
      if (!live()) return
      if (out && out.error) { setState('err'); setMsg(String(out.error)); return }
      setData(out || { versions: [], count: 0 })
      setState('done')
    } catch (e: any) { if (live()) { setState('err'); setMsg(String((e && e.message) || e || '解析版本加载失败')) } }
    finally { if (cur.abort === ctl) cur.abort = null }
  }, [api, cid, cancelOwn])
  const toggle = () => {
    if (open) {
      cancelOwn(); setOpen(false)
      if (state === 'busy') { setState('idle'); setMsg(''); setData(null) }
      return
    }
    setOpen(true)
    if (state === 'idle' || state === 'err') void load()
  }
  // 折叠状态是同一个「跨源解析对照」控件：按钮 aria-expanded 与展开面板均按实际内容区分，不把旧代隐藏数据带入。
  const versions: any[] = (open && data && Array.isArray(data.versions)) ? data.versions : []
  /**
   * 入口只在「可能有多版」时出现。
   *
   * 判据用 `d.sourceCount > 1`（题目层面的多出处数），而不是等接口返回 count——
   * 否则要先发一次请求才能决定是否显示按钮（首屏净负担 + 闪烁）。
   * `sourceCount` 是 `/api/pool/question` 已下发的字段，零成本。
   */
  const maybeMulti = Number((d && d.sourceCount) || 0) > 1
  if (!maybeMulti && state === 'idle') return null
  if (!open) {
    return <button style={KV_BTN} data-kg-analysis-versions-open="1" aria-expanded={false} onClick={toggle}>{'跨源解析对照 ›'}</button>
  }
  // 归一化：折叠所有空白（含换行）——上游各仓的换行风格不同，不归一会产生假差异
  const norm = (s: any) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  const texts = versions.map((v: any) => norm(v && v.analysis))
  const uniq = new Set(texts.filter(Boolean))
  /**
   * 一致性判定：只看**有解析文本**的版本。
   * 全空（各源都没解析）与「有解析且一致」是两件事，不能合并——
   * 前者是「无对照信息」，后者是「交叉验证通过」。
   */
  const withText = texts.filter(Boolean)
  const allSame = withText.length > 1 && uniq.size === 1
  const noText = withText.length === 0
  /** 只出现在部分版本里的句子（轻量差异点，非完整 diff） */
  const sentences = (s: string): string[] => s.split(/(?<=[。！？；\n])/).map(x => x.trim()).filter(x => x.length >= 6)
  const diffSents: string[] = []
  if (!allSame && withText.length > 1) {
    const counts = new Map<string, number>()
    for (const t of withText) for (const se of sentences(t)) counts.set(se, (counts.get(se) || 0) + 1)
    for (const [se, n] of counts) if (n < withText.length) diffSents.push(se)
  }
  const answers = new Set(versions.map((v: any) => String((v && v.answer) || '').trim().toUpperCase()).filter(Boolean))
  return (
    <div data-kg-analysis-versions="1" style={{ marginTop: 8, padding: 9, borderRadius: 10, background: 'rgba(14,165,233,.06)', border: '1px solid rgba(14,165,233,.18)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#0369a1' }}>跨源解析对照</span>
        {state === 'done' ? <span style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>{versions.length + ' 个来源'}</span> : null}
        <button style={{ ...KV_BTN, marginLeft: 'auto', fontSize: 10, padding: '1px 8px' }} onClick={toggle}>{'收起'}</button>
      </div>
      {state === 'busy' ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'加载中…'}</div> : null}
      {state === 'err' ? <div data-kg-analysis-versions-err="1" style={{ fontSize: 10.5, color: C_AMBER }}>{msg}</div> : null}
      {state === 'done' ? (
        <div>
          {/**
           * 三态徽章（口径必须可区分，不能都写成「已对照」）：
           *   · 一致     → 绿：交叉验证通过
           *   · 有差异   → 琥珀：需人工裁决（指向同页「校验答案」）
           *   · 无解析   → 灰：没有对照信息（不是「一致」）
           */}
          {/**
           * ⚠️ 界面文案禁用 emoji/符号字形（ICON-08 守卫：src/client 可见文本零 emoji）。
           * 三态区分只能靠**文字 + 颜色**表达（绿/琥珀/灰），不能靠 ✓/⚠/⛔ 这类字形——
           * 它们在不同字体下渲染不一致，且违反 no-emoji-icons 规范。
           * 语义强度靠措辞承担：「一致」/「存在差异」/「无对照信息」本身已经足够明确。
           */}
          {noText
            ? <div data-kg-analysis-versions-state="notext" style={{ fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 6 }}>{'各来源均未提供解析文本 —— 无对照信息（这不等于「解析一致」）'}</div>
            : allSame
              ? <div data-kg-analysis-versions-state="same" style={{ fontSize: 10.5, color: '#047857', marginBottom: 6, fontWeight: 700 }}>{withText.length + ' 个来源的解析文本一致（交叉验证通过）'}</div>
              : <div data-kg-analysis-versions-state="diff" style={{ fontSize: 10.5, color: C_AMBER, marginBottom: 6, fontWeight: 700 }}>{withText.length + ' 个来源的解析存在差异，建议人工核对'}</div>}
          {/**
           * 答案分歧是比解析差异更硬的信号（解析措辞不同很常见，答案不同则是数据冲突）。
           * 单独一行、更高优先级，并直接指向可执行的「校验答案」。
           */}
      {answers.size > 1 && !(d && d.reviewed) ? (
        <div data-kg-analysis-versions-answer-conflict="1" style={{ fontSize: 10.5, color: '#dc2626', marginBottom: 6, fontWeight: 700 }}>
          {'答案冲突：' + [...answers].join(' / ') + ' —— 请用上方「校验答案」裁决'}
        </div>
      ) : answers.size > 1 ? (
        <div data-kg-analysis-versions-answer-conflict="1" data-kg-review-resolved="1" style={{ fontSize: 10.5, color: '#047857', marginBottom: 6, fontWeight: 700 }}>
          {'各来源答案冲突：' + [...answers].join(' / ') + ' —— 已按人工校验采用 ' + String(d.answer) + '（可修改校验）'}
        </div>
      ) : null}
          {versions.map((v: any, i: number) => (
            <details key={i} style={{ marginBottom: 3 }} data-kg-analysis-version={String((v && v.sourceId) || i)}>
              <summary style={{ fontSize: 10.5, color: '#0369a1', cursor: 'pointer' }}>
                {String((v && v.sourceId) || '?')}
                {v && v.answer ? ' · 答案 ' + String(v.answer) : ''}
                {v && v.localKeys && v.localKeys.length > 1 ? ' · ' + v.localKeys.length + ' 处' : ''}
              </summary>
              <div style={{ fontSize: 10.5, lineHeight: 1.7, marginTop: 3, whiteSpace: 'pre-wrap', color: 'var(--text-secondary,#475569)' }}>
                {String((v && v.analysis) || '（该来源无解析）').slice(0, 1500)}
              </div>
              {v && v.localKey ? (
                <div style={{ fontSize: 9.5, color: 'var(--text-faint)', marginTop: 2 }}>{'出处：' + String(v.localKey)}</div>
              ) : null}
            </details>
          ))}
          {diffSents.length ? (
            <details style={{ marginTop: 5 }} data-kg-analysis-versions-diff="1">
              <summary style={{ fontSize: 10.5, color: C_AMBER, cursor: 'pointer' }}>{'差异句（' + diffSents.length + '）'}</summary>
              <div style={{ fontSize: 10, lineHeight: 1.7, marginTop: 3, color: 'var(--text-secondary,#475569)' }}>
                {diffSents.slice(0, 12).map((s, i) => <div key={i}>{'· ' + s.slice(0, 200)}</div>)}
                {diffSents.length > 12 ? <div style={{ color: 'var(--text-faint)' }}>{'…另有 ' + (diffSents.length - 12) + ' 句（仅显示前 12 句）'}</div> : null}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 单题聚合详情（七段渲染：来源/题型/题号 → 材料 → 题干 → 选项 → 答案 → 解析 → 五维/出处/关系） */

export function PoolDetail({ d, onClose, onGo, api }: any) {
  // Hooks 必须在 null 早退之前；按 canonicalId 脱离旧判定，每个单题视图只显示自己的校验结论。
  const [savedReview, setSavedReview] = React.useState(null as any)
  const cidKey = d ? String(d.canonicalId || d.id || '') : ''
  React.useEffect(() => { setSavedReview(null) }, [cidKey])
  if (!d) return null
  const view = savedReview && savedReview.canonicalId === cidKey
    ? { ...d, answer: String(savedReview.verifiedAnswer || d.answer || ''), correctAnswer: String(savedReview.verifiedAnswer || d.answer || ''), reviewed: true, answerSource: 'manual' }
    : d
  const dims = view.dims || {}
  const dimRows: any[] = [
    ['解题思路', dims.reasoning], ['最快解法', dims.fastest], ['易错陷阱', dims.pitfalls],
    ['母题规律', dims.mother], ['模型提示', dims.askModel], ['疑点', dims.doubt],
  ].filter((x: any) => x[1])
  const optEntries = Object.entries(poolOptionsOf(view.options))
  const answer = String(view.answer || view.correctAnswer || '').trim()
  const no = view.no || view.number || view.seq || ''
  return (
    <Card title="单题聚合视图">
      <div style={{ textAlign: 'right', marginTop: -6, marginBottom: 6, display: 'flex', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
        {/* cycle-49：单题聚合视图不再是死胡同——按知识点/模块一键开练 */}
        {onGo && view.kadian ? <button style={KV_BTN} onClick={() => onGo('practice', { kadian: view.kadian })}>{[h(KgIcon, { key: 'ic', name: 'practice', decorative: true }), ' 练此知识点 ›']}</button> : null}
        {onGo && view.module ? <button style={KV_BTN} onClick={() => onGo('practice', { module: view.module })}>练此模块 ›</button> : null}
        {api ? <PoolAddWrongBtn key={'add-wrong:' + cidKey} d={view} api={api} /> : null}
        {/* cycle-81 BL-API-18：人工校验入口（此前 /api/pool/review 零消费零守卫） */}
        {api ? <PoolReviewBtn key={'review:' + cidKey} d={{ ...view, onReviewed: (out: any) => setSavedReview({ ...out, canonicalId: view.canonicalId || view.id, verifiedAnswer: String(out.verifiedAnswer || '').trim().toUpperCase() }) }} api={api} /> : null}
        <button style={KV_BTN} onClick={onClose}>关闭</button>
      </div>
      {/* ① 来源/题型/题号 */}
      <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 4 }}>
        {view.module || '未分类'} · {view.category || '—'} · {view.qtype || '—'} · {no ? '第 ' + no + ' 题 · ' : ''}{view.sourceCount} 处出处 · {view.year || ''}{view.region || ''}
      </div>
      {view.kadian ? <div style={{ fontSize: 10, color: C_BRAND, marginBottom: 6 }}>知识点：{view.kadian}</div> : null}
      {/* ② 材料（整段不截断） */}
      {view.groupMaterial ? (
        <details style={{ marginBottom: 8 }}>
          <summary style={{ fontSize: 10.5, color: '#7c3aed', cursor: 'pointer' }}>给定材料{view.groupMaterialNo ? ' ' + view.groupMaterialNo : ''}</summary>
          <div style={{ fontSize: 11, lineHeight: 1.8, marginTop: 5, maxHeight: 300, overflowY: 'auto' }}><RichText text={String(view.groupMaterial)} /></div>
        </details>
      ) : null}
      {/* ③ 题干（RichText 支持 kgimg:// 题图，不截断） */}
      <div style={{ fontSize: 11.5, lineHeight: 1.75, marginBottom: 8 }}><RichText text={String(view.stem || '')} /></div>
      {/* ④ 选项（RichText 支持选项图） */}
      {optEntries.length ? (
        <div style={{ marginBottom: 8 }}>
          {optEntries.map(([k, v]) => (
            <div key={k} style={{ fontSize: 11, lineHeight: 1.7, marginBottom: 3, display: 'flex', gap: 8 }}>
              <span style={{ ...KV_TAG, flexShrink: 0, background: 'rgba(99,102,241,.1)', color: '#4f46e5' }}>{k}</span>
              <span style={{ flex: 1 }}><RichText text={v} /></span>
            </div>
          ))}
        </div>
      ) : null}
      {/* ⑤ 答案 */}
      {answer ? <div data-kg-pool-answer="1" style={{ fontSize: 11, marginBottom: 8, padding: '5px 9px', background: 'rgba(16,185,129,.09)', borderRadius: 8, color: '#047857' }}>正确答案：{answer}{view.reviewed ? '（人工校验）' : ''}</div> : null}
      {/* ⑥ 解析（放宽到 3000 字） */}
      {view.analysis ? (
        <details style={{ marginBottom: 8 }}>
          <summary style={{ fontSize: 10.5, color: '#4f46e5', cursor: 'pointer' }}>官方解析</summary>
          <div style={{ fontSize: 11, lineHeight: 1.7, marginTop: 5 }}><RichText text={String(view.analysis).slice(0, 3000)} /></div>
        </details>
      ) : null}
      {/* ⑦ 五维标注 */}
      {dimRows.length ? (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>五维标注</div>
          {dimRows.map((r: any, i: number) => (
            <details key={i} style={{ marginBottom: 3 }}>
              <summary style={{ fontSize: 10.5, color: '#059669', cursor: 'pointer' }}>{r[0]}</summary>
              <div style={{ fontSize: 10.5, lineHeight: 1.7, marginTop: 3, whiteSpace: 'pre-wrap', color: 'var(--text-secondary,#475569)' }}>{String(r[1]).slice(0, 1500)}</div>
            </details>
          ))}
        </div>
      ) : null}
      {view.sources && view.sources.length ? (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>出处（{view.sources.length} 处）</div>
          {view.sources.map((s: any, i: number) => (
            <div key={i} style={{ fontSize: 10, color: 'var(--text-secondary,#475569)', lineHeight: 1.7 }}>
              · {s.source_id}{s.paper ? ' · ' + s.paper : ''}{s.region ? ' · ' + s.region : ''}{s.year ? ' · ' + s.year : ''}
            </div>
          ))}
        </div>
      ) : null}
      {view.relations && view.relations.length ? (
        <div>
          <div style={{ fontSize: 10, color: 'var(--text-muted,#64748b)', marginBottom: 3 }}>关系邻居（{view.relations.length}）</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {view.relations.slice(0, 24).map((r: any, i: number) => (
              <span key={i} style={KV_TAG} title={String(r.src_id).slice(0, 40)}>
                {POOL_REL_FALLBACK[r.rel_type] || r.rel_type}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {/**
       * BL-API-26：两个此前零消费端点的接线。
       *
       * 放在最底部是刻意的——它们都是**可选深化**（展开子图 / 对照多源解析），
       * 不是阅读一道题必需的信息。放在详情开头会把七段主体挤下去。
       *
       * 两者都自带入口按钮 + 懒加载，未点击时只占一个按钮位。
       */}
      {api ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          <PoolGraphBtn key={'graph:' + cidKey} d={view} api={api} />
          <PoolAnalysisVersionsBtn key={'versions:' + cidKey} d={view} api={api} />
        </div>
      ) : null}
    </Card>
  )
}

/**
 * 🃏 分层抽题练习卡（v1.38b）：**抽题结果的唯一呈现**——与卡片融合，不再「列表 + 练习区」两块重复。
 * 抽到的题直接可作答/判分/看解析，导航栏即 QwPaperMode 自带答题卡（点序号跳题 = 原列表的导航语义），
 * 单题详情入口移到卡头。完全复用 study-view.tsx 已验证的「选择→提交 /api/check→揭示反馈」范式：
 * · 题目映射走 questionToLegacyRow 的真实出站字段（correctAnswer 优先，非 answer——修旧显示缺陷）；
 * · QwPaperMode mode='practice' 承担题干/选项/材料/解析四区，selected/right/revealed 由本组件持有；
 * · 主观题（无选项）诚实降级并给「跳过此题」出口（C32 教训：降级≠死路）。
 */
