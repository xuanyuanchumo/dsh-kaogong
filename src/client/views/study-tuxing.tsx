/**
 * views/study-tuxing.tsx — 图形推理专项视图（从 study-view 外提）
 *
 * 承接：NativeTuxingView + 其分页常量 TUXING_PAGE。与 NativePracticeView 的分界是**职责**：
 * 图推是图片型题库的独立分页链路（/pool/tuxing 系列端点 + 图片附件），
 * 与文字题的练习会话/判分没有共享状态，只共享记忆横幅（study-memory）。
 *
 * 纪律：hook 全部在组件顶部、跨渲染数量恒定；早退在 hooks 之后；记忆横幅经 h() 真挂载。
 */
import { React, Stat, Card, RichText, KV_TAG, KV_BTN, KgLoad, SourceBadge } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { useKgMem, useKgSearchSlot } from '../hooks/index.js'
import { KgMemBanner } from './study-memory.js'

    /**
     * BL-UI-19：补 `onGo`。
     *
     * 收敛前接口只有 api，而数据不可用时的降级卡（下面 `if (!cats.ready)`）
     * 只渲染两行灰字「回落方案：用「统一题库」按规律检索，或「行测刷题」」——
     * **一个字都不是按钮**，用户点无可点。文案提到的两个视图在结构上无法跳转。
     * 这是 C32「降级≠死路」在图形推理专项上的直接违反。
     */
    interface NativeTuxingViewProps { api: ViewApi; onGo?: (v: string, params?: any) => void }
    /**
     * 图推列表单页量（客户端分页粒度）。
     *
     * 与服务端 `TUXING_PAGE_MAX=50` 是**两个不同的事实**，不可合并：
     *   · 服务端上限 = 硬边界（保护响应体积，越界即截断，由 `capped` 透出）；
     *   · 客户端页量 = 体验选择（首屏够快 + 「加载更多」节奏有人感）。
     * 20 的选择理由：首屏 20 张图的可视化加载感知约 1–2s（实测图均 <40KB），
     * 一次拉 50 会让首屏白等更久而无收益（用户一次只看一题）。
     * 纪律：客户端页量**必须 ≤ 服务端上限**，否则每次请求都被截断却以为取了 20+。
     */
    const TUXING_PAGE = 20

    export function NativeTuxingView({ api, onGo }: NativeTuxingViewProps) {
      const [cats, setCats] = React.useState(null)
      const [cat, setCat] = React.useState('')
      const [list, setList] = React.useState(null)
      const [idx, setIdx] = React.useState(0)
      const [sel, setSel] = React.useState('')
      const [revealed, setRevealed] = React.useState(false)
      const [stat, setStat] = React.useState({ done: 0, right: 0 })
      const [busy, setBusy] = React.useState(false)
      // BL-BIZ-07：图推题库加载失败态（原 try/finally 无 catch → 数据未装时页面静默）
      const [listErr, setListErr] = React.useState(null)
      // cycle-15：图形推理记忆（规律类型 + 题号 + idx；hook 数恒定，R9）
      const { data: memData, loaded: memLoaded, save: memSave } = useKgMem(api, 'tuxing')
      const [memOff, setMemOff] = React.useState(false)
      const [catsErr, setCatsErr] = React.useState('')
      const [catsNonce, setCatsNonce] = React.useState(0)
      const [submitErr, setSubmitErr] = React.useState('')
      const [authAnswer, setAuthAnswer] = React.useState('')
      const slot = useKgSearchSlot()
      const submitSlot = useKgSearchSlot()

      React.useEffect(() => {
        let dead = false
        setCatsErr('')
        Promise.resolve(api('/tuxing/cats')).then((d: any) => {
          if (dead) return
          if (d && d.error) {
            setCats({ ready: false, cats: [], hint: String(d.hint || d.error), ingesting: !!d.ingesting })
            setCatsErr(String(d.hint || d.error))
          } else setCats(d)
        }).catch((e: any) => {
          if (dead) return
          const msg = String((e && e.message) || e || '图形推理分类加载失败')
          setCats({ ready: false, cats: [], hint: msg, ingesting: false })
          setCatsErr(msg)
        })
        return () => { dead = true }
      }, [api, catsNonce])

      const load = React.useCallback(async (c: string, resumeIdx?: number) => {
        const req = slot.begin()
        setBusy(true)
        setListErr(null)   // BL-BIZ-07：重试/切换类别先清旧错误，否则旧错会一直挂着
        setSubmitErr(''); submitSlot.cancel(); setAuthAnswer('')
        try {
          /**
           * ── BL-API-26：改为「按需分页」而不是固定取 20 条 ──
           *
           * 收敛前恒 `limit=20`：界面上「3 / 354」的头像说明该规律下有 354 题，
           * 但翻到第 20 题后按钮变成「再来一组」→ 重新拉到**同样那 20 条**（同一 cat、
           * 同一 offset=0、服务端顺序稳定），于是第 21 题永远摸不到。
           * 用户可感知：题量大的规律类（如图形推理/数量规律，动辄上百题）实际只能练前 20 道。
           *
           * 现在：首屏取一页（20），末尾「加载更多」按 offset 追加下一页，
           * 直到 `offset+count >= total` 才真正取尽（按钮消失并如实提示已到末尾）。
           * 单页量仍受服务端 TUXING_PAGE_MAX=50 约束——这里用 20 是为了首屏够快，
           * 与上限无关（上限是服务端事实，客户端不重复声明）。
           */
          const d = await api('/tuxing/list?limit=' + TUXING_PAGE + (c ? '&cat=' + encodeURIComponent(c) : ''), { signal: req.signal })
          if (!req.live()) return
          const qs = Array.isArray(d && d.questions) ? d.questions : []
          if (d && d.error) {
            setList(null)
            setListErr(String(d.hint || d.error))
            return
          }
          if (!qs.length) {
            setList(null)
            setIdx(0)
            setListErr(String((d && d.hint) || (d && d.ingesting ? '图形推理数据正在入库，请稍后重试' : '当前规律类型暂无题目，换一个规律试试')))
            return
          }
          setList(d)
          // cycle-15：记忆恢复路径——按上次的 idx 落位（clamp 到列表长度内；非恢复路径 idx=0）
          const ri = Number(resumeIdx) > 0 ? Math.min(Math.floor(Number(resumeIdx)), ((d && d.questions) || []).length - 1) : 0
          setIdx(ri < 0 ? 0 : ri)
          setSel('')
          setRevealed(false)
          setAuthAnswer('')
        } catch (e: any) {
          /**
           * ── BL-BIZ-07：图推列表加载失败不得静默（同族缺陷）──
           *
           * 收敛前 `try { … } finally { setBusy(false) }` 无 catch：
           * `/tuxing/list` 失败时（数据未安装 / 服务异常）页面停在 spinner 后回到原样，
           * 用户既看不到错误也看不到「去题库管理」的指路。
           * 图推是「必选包未装」时最常撞到的视图，这条静默尤其伤。
           */
          if (req.live()) setListErr(String((e && e.message) || e || '图形推理题库加载失败'))
        } finally { req.done(); if (req.live()) setBusy(false) }
      }, [api, slot, submitSlot])

      /**
       * 追加下一页（BL-API-26）。
       *
       * 独立函数而不是复用 load()：load 会重置 idx/sel/revealed（换类别语义），
       * 而「加载更多」必须**保留当前答题位置**（用户正看到第 12 题，不能跳回第 1 题）。
       * 两件事的语义不同，共用一个函数就必须加 mode 参数——那是把两套状态机塞进一个入口。
       */
      const loadMore = React.useCallback(async () => {
        if (!list || busy) return
        const cur = Array.isArray(list.questions) ? list.questions : []
        const have = cur.length
        const tot = Number(list.total) || 0
        if (have >= tot) return    // 已取尽：不发无意义请求
        const req = slot.begin()
        setBusy(true); setListErr(null)
        try {
          const d = await api('/tuxing/list?limit=' + TUXING_PAGE + '&offset=' + have + (cat ? '&cat=' + encodeURIComponent(cat) : ''), { signal: req.signal })
          if (!req.live()) return
          if (d && d.error) { setListErr(String(d.hint || d.error)); return }
          const more = Array.isArray(d && d.questions) ? d.questions : []
          setList((prev: any) => {
            if (!prev) return prev
            /**
             * 去重（按 id）：服务端顺序稳定，理论上不该重叠；但若分页期间上游
             * 数据被重建，offset 会错位并可能重复下发同一题——重复题在练习里
             * 表现为「同一道题连着出两次」，比少几道更让人困惑。
             * 按 id 去重是廉价的确定性防线（不依赖服务端保证）。
             */
            const seen = new Set(((prev.questions as any[]) || []).map((x: any) => String(x.id)))
            const add = more.filter((x: any) => !seen.has(String(x.id)))
            return { ...prev, questions: ((prev.questions as any[]) || []).concat(add), count: (((prev.questions as any[]) || []).length + add.length) }
          })
          /**
           * ── 追加成功后**必须自动前进到新题**（本轮实测抓到的死路）──
           *
           * 首版只追加数据、不动 idx：用户正在第 20 题（本页最后一题）点「加载更多」，
           * 数据变成了 25 条、位置指示更新为「20 / 25」，但**页面仍停在第 20 题**，
           * 而第 20 题此刻已是「已重做」态（actionRow 只在本页末题时给「加载更多」）——
           * 加载完按钮消失、题号不动、下一题入口不存在 = **用户卡死，无路可走**。
           * 这正是 C32「降级/过渡≠死路」的同族：一个看似成功的动作把用户留在原地。
           *
           * 正解：追加到「至少有一条新题」后，立即落到第 `have` 条（= 原末题的下一题），
           * 并重置选择/揭示态（新题必须干净开始）。用户点「加载更多」的意图本就是
           * 「继续练下一题」，不是「把数据准备好然后自己找」。
           */
          if (more.length) {
            setIdx(have)
            setSel('')
            setRevealed(false)
          }
        } catch (e: any) {
          if (req.live()) setListErr(String((e && e.message) || e || '加载更多失败'))
        } finally { req.done(); if (req.live()) setBusy(false) }
      }, [api, list, cat, busy, slot])

      // cycle-15：翻题即记忆（写「上次练到 xx 类 · 第 N 题」；save 稳定引用，不引发循环）
      React.useEffect(() => {
        const cur = list && list.questions ? list.questions[idx] : null
        if (cur) memSave({ cat, catName: cur.catName || '', no: cur.no || 0, idx })
      }, [idx, list, cat, memSave])

      const q = list && list.questions ? list.questions[idx] : null

      if (!cats) return <KgLoad label="加载图形推理题库…" />
      if (catsErr) {
        return <div data-kg-tuxing-err="cats" style={{ fontSize: 12.5, color: C_DANGER }}>
          <div>{'图形推理分类加载失败：' + catsErr}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button className="kg-navbtn" type="button" onClick={() => setCatsNonce((n: number) => n + 1)}>重试</button>
            {onGo ? <button className="kg-navbtn" type="button" onClick={() => onGo('repos', {})}>去题库管理</button> : null}
          </div>
        </div>
      }

      /**
       * BL-BIZ-07：图推列表加载失败 → 显式错误 + 去题库管理出口。
       *
       * 收敛前该失败被 `try/finally` 吞掉（无 catch）：数据域未就绪或服务异常时，
       * 页面 spinner 转完回到原样，用户既看不到原因也没有去路。
       * 图推正是「必选包未安装」时最常撞到的视图，这条静默尤其伤。
       */
      if (listErr) {
        return (
          <div>
            <div data-kg-tuxing-err="1" style={{
              padding: '10px 14px', borderRadius: 10, fontSize: 12.5, marginBottom: 12,
              background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', color: C_DANGER,
            }}>{'图形推理题库加载失败：' + listErr}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="kg-navbtn" onClick={() => { setListErr(null); void load(cat) }}>重试</button>
              {onGo ? <button className="kg-navbtn" onClick={() => onGo('repos')}>去题库管理</button> : null}
            </div>
          </div>
        )
      }

      if (!cats.ready || !Array.isArray(cats.cats)) {
        /**
         * BL-UI-19：**降级必须给可点的去路**（C32「降级≠死路」）。
         *
         * 收敛前这里只有两行灰字，文案里提到的「统一题库」「行测刷题」**都不是按钮**，
         * 组件 props 也没有 onGo → 结构上无法跳转 = 纯死路。
         * 顺带修正过期诊断文案：v9 之后图形推理数据走统一池 `source_extras`，
         * 不再是「assets/data.js 缺失」（`tuxingApi.ts` 早已改造）。
         */
        const ingest = !!cats.ingesting
        const hintText = String(cats.hint || '')
        return (
          <Card title="图形推理专项">
            <div style={{ fontSize: 13, color: C_WARN }}>
              {ingest ? '图形推理数据正在入库…' : 'gk-tuxing 数据尚未就绪'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, lineHeight: 1.7 }}>
              {hintText || (ingest
                ? '后台入库完成后本页会自动恢复，也可以稍后重新打开。'
                : '未安装 gk-tuxing 题库，或统一池尚未摄入该源。可先去题库管理安装，或用下面的替代入口。')}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <button className="kg-navbtn" type="button" onClick={() => setCatsNonce((n: number) => n + 1)}>重试</button>
              {onGo ? <button className="kg-navbtn" data-kg-tuxing-go="pool"
                onClick={() => onGo('pool', {})}>去统一题库</button> : null}
              {onGo ? <button className="kg-navbtn" data-kg-tuxing-go="practice"
                onClick={() => onGo('practice', { module: '判断推理' })}>去行测刷题</button> : null}
              {onGo ? <button className="kg-navbtn" data-kg-tuxing-go="repos"
                onClick={() => onGo('repos', {})}>去题库管理</button> : null}
            </div>
          </Card>
        )
      }

      // ── 分类选择页 ──
      if (!list) {
        return (
          <div>
            {/* cycle-15：记忆恢复横幅（一键回到「上次的规律类型 · 上次的题」） */}
            {(memLoaded && memData && memData.cat !== undefined && !memOff)
              ? <KgMemBanner
                  {...{ key: 'kgmem-tuxing' }}
                  data={memData}
                  text={'上次练到「' + (memData.catName || memData.cat || '未记录规律') + '」' + (memData.no ? ' · 第 ' + memData.no + ' 题' : '')}
                  onResume={() => { setCat(memData.cat || ''); load(memData.cat || '', Number(memData.idx) || 0) }}
                  onDismiss={() => setMemOff(true)}
                />
              : null}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10, marginBottom: 14 }}>
              <Stat v={cats.total} l="图形推理真题" color={C_BRAND} />
              <Stat v={cats.cats.length} l="规律类型" color="#8b5cf6" />
              <Stat v="13 类" l="按规律分类" color={C_SUCCESS} />
            </div>
            <Card title="选择规律类型（按题量排序）">
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                <button
                  style={{ ...KV_BTN, ...(cat === '' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
                  onClick={() => { setCat(''); load('') }}
                >{'全部 ' + cats.total}</button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
                {cats.cats.map((c: any) => <div
                  key={c.cat}
                  style={{ border: '1.5px solid rgba(148,163,184,.25)', borderRadius: 12, padding: 14, cursor: 'pointer', textAlign: 'center' }}
                  onClick={() => { setCat(c.cat); load(c.cat) }}
                >
                  <div style={{ fontWeight: 800, fontSize: 14 }}>{c.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{c.count + ' 题'}</div>
                </div>)}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{busy ? '加载中…' : '点击规律类型开始专项练习'}</div>
            </Card>
          </div>
        )
      }

      // ── 答题页 ──
      /**
       * 两个不同口径的计数（BL-API-26）：
       *   · `loadedN` = **已下发**多少题（用户可翻范围的上界）；
       *   · `totalN`  = 该筛选下**真实总量**（服务端 total）。
       * 收敛前只有 `total`，被同时当作「位置分母」和「总题量」用，
       * 于是「3 / 354」在只加载 20 条时是错的（该 354 里 334 道翻不到）。
       */
      const loadedN = (Array.isArray(list.questions) ? list.questions : []).length
      const totalN = Number(list.total) || 0
      const remainN = Math.max(0, totalN - loadedN)
      const pct = stat.done ? Math.round(stat.right / stat.done * 100) : 0
      if (!q) {
        return (
          <div data-kg-tuxing-empty="1">
            <div style={{ fontSize: 12.5, color: C_WARN, marginBottom: 10 }}>
              {list.hint || '当前规律类型暂无题目，请换一个规律或重试。'}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="kg-navbtn" type="button" onClick={() => { setList(null); setListErr(null) }}>换规律</button>
              <button className="kg-navbtn" type="button" onClick={() => void load(cat)}>重试</button>
              {onGo ? <button className="kg-navbtn" type="button" onClick={() => onGo('repos', {})}>去题库管理</button> : null}
            </div>
          </div>
        )
      }

      const header = (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
          <button style={KV_BTN} onClick={() => { setList(null); setSel(''); setRevealed(false) }}>{'换规律'}</button>
          <span style={KV_TAG}>{q.catName || ''}</span>
          {q.src ? <span style={{ ...KV_TAG, background: 'rgba(139,92,246,.12)', color: '#8b5cf6' }}>{q.src}</span> : null}
          {/**
           * 位置指示必须**同时**说明「本组位置」与「该类总量」，否则两个数字互相打架：
           *   · `idx+1 / loadedN` —— 用户当前在哪一题（可按「下一题」推进的范围）；
           *   · `已加载 loadedN / 共 totalN` —— 数据面（还有多少没拉下来）。
           * 收敛前只显示 `idx+1 / total`（如「3 / 354」），而实际只加载了 20 条 →
           * 用户翻到第 20 题就卡住，界面上却还写着 /354（教训㊼ 同族：
           * 「共多少」与「能翻多少」被混成同一个数字）。
           */}
          <span data-kg-tuxing-pos="1" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {(idx + 1) + ' / ' + loadedN}
            {loadedN < totalN ? '（已加载 ' + loadedN + ' · 共 ' + totalN + '）' : ''}
          </span>
          <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)' }}>{'本次 ' + stat.done + ' 题 · 对 ' + stat.right + (stat.done ? ' · ' + pct + '%' : '')}</span>
        </div>
      )

      // 选项（图片题：选项文字在题干图内，这里只给 A/B/C/D 按钮）
      const rightAns = String(authAnswer || q.ans || '').toUpperCase()
      const optRows = ['A', 'B', 'C', 'D'].map((L) => {
        const isRight = revealed && L === rightAns
        const isWrong = revealed && L === sel && L !== rightAns
        const chosen = !revealed && L === sel
        const border = isRight ? C_SUCCESS : isWrong ? C_DANGER : chosen ? C_BRAND : 'rgba(148,163,184,.3)'
        const bg = isRight ? 'rgba(16,185,129,.09)' : isWrong ? 'rgba(239,68,68,.08)' : chosen ? 'rgba(99,102,241,.08)' : 'transparent'
        const badge = isRight ? C_SUCCESS : isWrong ? C_DANGER : chosen ? C_BRAND : 'rgba(148,163,184,.15)'
        return (
          <div
            key={L}
            style={{ width: 54, height: 54, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px solid ' + border, background: bg, borderRadius: 12, cursor: revealed ? 'default' : 'pointer', fontWeight: 800, fontSize: 18, color: isRight || isWrong || chosen ? '#fff' : 'inherit' }}
            onClick={() => { if (!revealed) setSel(L) }}
          ><span style={{ background: badge, width: 40, height: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 10, color: isRight || isWrong || chosen ? '#fff' : 'inherit' }}>{L}</span></div>
        )
      })

      // 解析区（答案 + 思路 + 分析 + 陷阱）
      const dims: any[] = []
      if (revealed) {
        dims.push(<div key="ans" style={{ marginBottom: 10, padding: 12, background: rightAns === sel ? 'rgba(16,185,129,.08)' : 'rgba(239,68,68,.06)', borderRadius: 10 }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4, color: rightAns === sel ? C_SUCCESS : C_DANGER }}>
            {rightAns === sel ? '回答正确' : '回答错误（你选 ' + (sel || '—') + '）'}
          </div>
          <div style={{ fontSize: 12.5 }}>{'正确答案：' + rightAns + (q.fmt ? ' · ' + q.fmt : '')}</div>
        </div>)
        if (q.exp) dims.push(<div key="exp" style={{ marginBottom: 10, padding: 12, background: 'rgba(14,165,233,.06)', borderRadius: 10, borderLeft: '3px solid #0ea5e9' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: '#0ea5e9' }}>{'解题思路（本站原创）'}</div>
          <RichText text={q.exp} />
        </div>)
        if (q.acc) dims.push(<div key="acc" style={{ marginBottom: 10, padding: 12, background: 'rgba(139,92,246,.06)', borderRadius: 10, borderLeft: '3px solid #8b5cf6' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: '#8b5cf6' }}>{'图形分析'}</div>
          <RichText text={q.acc} />
        </div>)
        if (q.trap) dims.push(<div key="trap" style={{ padding: 12, background: 'rgba(245,158,11,.08)', borderRadius: 10, borderLeft: '3px solid #f59e0b' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 5, color: C_WARN }}>{'易错陷阱'}</div>
          <RichText text={q.trap} />
        </div>)
      }

      /**
       * 操作行（BL-API-26 重写）。
       *
       * 收敛前末尾按钮是「再来一组」→ `load(cat)` 重新拉**同样那 20 条**，
       * 第 21 题永远摸不到（见 load() 内注释）。现在三档分明：
       *   ① 组内还有未答题 → 「下一题」；
       *   ② 本页答完但服务端还有更多（loaded < total）→ 「加载更多（还剩 N 题）」；
       *   ③ 真的全部答完 → 「重新开始」并如实说明「已练完该类的 N 题」。
       * 关键纪律：**「加载更多」与「下一题」是不同动作**，不能被同一个按钮的
       * 文案切换糊在一起——用户需要知道点下去是翻页还是拉新数据。
       */
      const actionRow = revealed
        ? <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            {idx < (loadedN - 1)
              ? <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '8px 20px' }} onClick={() => { setIdx(idx + 1); setSel(''); setRevealed(false); setAuthAnswer('') }}>{'下一题 '}</button>
              : (remainN > 0
                ? <button data-kg-tuxing-more="1" disabled={busy} style={{ ...KV_BTN, background: 'linear-gradient(135deg,#0ea5e9,#22d3ee)', color: '#fff', border: 0, padding: '8px 20px', opacity: busy ? 0.6 : 1 }} onClick={() => loadMore()}>
                    {busy ? '加载中…' : ('加载更多（还剩 ' + remainN + ' 题）')}
                  </button>
                : <button data-kg-tuxing-restart="1" style={{ ...KV_BTN, background: 'linear-gradient(135deg,#10b981,#34d399)', color: '#fff', border: 0, padding: '8px 20px' }} onClick={() => load(cat)}>{'重新开始 '}</button>)}
            <button style={KV_BTN} onClick={() => { setSel(''); setRevealed(false); setAuthAnswer('') }}>{'重做本题'}</button>
          </div>
        : <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginTop: 10 }}>{sel ? '' : '先选一个答案'}</div>

      return (
        <div>
          {header}
          <Card title={'第 ' + (q.no || '—') + ' 题 · ' + (q.catName || '')}>
            {/* cycle-21：图形推理题出处（gk-tuxing + 上游原始出处 src） */}
            <SourceBadge {...({ source: q.source || 'gk-tuxing', exam: q.src, paperFile: q.src ? String(q.src).replace(/\.md$/, '') : null } as any)} />
            <img
              src={q.imgUrl} alt="图形推理题"
              style={{ maxWidth: '100%', maxHeight: 340, display: 'block', margin: '6px 0 14px', borderRadius: 10, border: '1px solid rgba(148,163,184,.25)', background: '#fff' }}
            />
            <div style={{ display: 'flex', gap: 10, marginBottom: 6 }}>{optRows}</div>
            {!revealed && sel ? <button
              style={{ ...KV_BTN, marginTop: 10, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, padding: '8px 20px' }}
              onClick={() => {
                if (busy) return
                const answer = sel
                const req = submitSlot.begin()
                setBusy(true); setSubmitErr('')
                /**
                 * ── BL-BIZ-02：图推作答必须进统计与错题本（业务闭环审计实测的阻断项）──
                 *
                 * 收敛前这里**只**改本地 `setStat`，不调 `/api/check`：
                 * 用户在图推页答 20 题、对 14 题，回仪表盘看到「累计答题 0、正确率 0%」，
                 * 错题本也空着——练了个寂寞。而 tuxingApi 三个端点全是 GET，
                 * **服务端根本没有判分写口**，所以这条链路不是「忘了写库」而是从未接通。
                 *
                 * 根因是字段名不兼容：`/api/check` 要求 `question.correctAnswer`，
                 * 而 gk-tuxing 的题用 `q.ans`（见上方 optRows 的 `L === q.ans`）。
                 *
                 * 修法：映射 `correctAnswer: q.ans` 后复用**同一个判分器**——
                 * 零新端点、零新判分逻辑，模块归入「判断推理」（normalizeModuleName 白名单内），
                 * 题型用 `q.catName` 保留图推细分（位置规律/六面体…）。
                 * 失败静默容忍：统计写不进去不该阻断用户看思路。
                 */
                void (async () => {
                  try {
                    const r: any = await api('/check', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      signal: req.signal,
                      body: JSON.stringify({
                        answer,
                        question: {
                          ...q,
                          module: '判断推理',
                          type: q.catName || '',
                          // 关键映射：让 /api/check 的 `q.correctAnswer` 有值（否则它返回「缺少题目对象」）
                          correctAnswer: q.ans,
                        },
                      }),
                    })
                    if (!req.live()) return
                    if (!r || r.error || typeof r.isCorrect !== 'boolean') {
                      setSubmitErr(String((r && (r.hint || r.error)) || '判分服务未返回有效结果，请重试'))
                      return
                    }
                    setRevealed(true)
                    setStat((st2: any) => ({ done: st2.done + 1, right: st2.right + (r.isCorrect ? 1 : 0) }))
                    setAuthAnswer(String(r.correctAnswer || r.answer || q.ans || '').toUpperCase())
                  } catch (e: any) {
                    if (req.live()) setSubmitErr(String((e && e.message) || e || '判分失败，请重试'))
                  } finally { req.done(); if (req.live()) setBusy(false) }
                })()
              }}
            >{'提交并看思路'}</button> : actionRow}
          </Card>
          {submitErr ? <div data-kg-tuxing-submit-err="1" style={{ marginTop: 10, padding: '8px 12px', borderRadius: 9, fontSize: 12, color: C_DANGER, background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.25)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>{'提交判分失败：' + submitErr}</span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>请重新点击「提交并看思路」重试</span>
          </div> : null}
          {dims.length ? <div style={{ marginTop: 14 }}>{dims}</div> : null}
        </div>
      )
    }
