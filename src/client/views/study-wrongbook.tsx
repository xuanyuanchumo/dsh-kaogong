/**
 * views/study-wrongbook.tsx — 错题本工作台（从 study-view 外提）
 *
 * 承接：NativeWrongbookView（错题清单 + SRS 到期排序 + 移除/清空）与其内嵌的纸质补录卡 KgHistoryImport
 * （历史作答记录批量录入）。两者放同一文件是因为补录卡**只服务错题本**（收「错题已进错题本」提示后
 * 一次性补录旧卷作答），单独成文件会让「错题本」与「补录」两个概念在目录上分离却永远一起改。
 *
 * 纪律：
 *  · 取数走 useApiData（cancelled 防御由 hook 统一承担）；早退在全部 hooks 之后；
 *  · 子卡 KgHistoryImport 经 JSX 真组件挂载（R9：禁止当普通函数直调）。
 */
import { React, Stat, Card, RichText, KV_TAG, KV_BTN, KgLoad, KgErr, KgChips } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { KgIcon } from '../components/primitives/KgIcon.js'
import { useApiData } from '../hooks/index.js'
import { kgSrsIntervalDays } from '../../shared/kernel.js'
import { kgSrsDay, kgSrsDue } from './study-memory.js'


    /**
     * 纸质刷题记录补录（cycle-21 H5 · issue #3 第一阶段）
     * 四步旅程：① 题干关键词搜候选 → ② 展示题干/选项/来源供核对 →
     * ③ 补录 对/错/结果未知（可选书名页码/原始日期）→ ④ 批次撤销（环形 30）。
     * 纪律：历史补录不进「今日新刷」（服务端统计隔离）；重复补录=冲突提示；可整批撤销。
     */
    interface KgHistoryImportProps { api: ViewApi; onUndoStart?: () => void; onUndone?: (message: string) => void }
    function KgHistoryImport({ api, onUndoStart, onUndone }: KgHistoryImportProps) {
      const [kw, setHikw] = React.useState('')
      const [results, setHiResults] = React.useState(null)     // 搜索结果
      const [picks, setHiPicks] = React.useState({})           // sig → {question, result}
      const [srcNote, setHiSrc] = React.useState('')           // 书名/页码（可选）
      const [happenedAt, setHiDate] = React.useState('')       // 原始作答日期（可选）
      const [msg, setHiMsg] = React.useState(null)             // {ok, text}
      const [batches, setHiBatches] = React.useState(null)
      const [busy, setHiBusy] = React.useState(false)
      const [undoFlight] = React.useState({ alive: true, id: '', step: 0 })
      React.useEffect(() => {
        undoFlight.alive = true
        return () => { undoFlight.alive = false }
      }, [undoFlight])

      const loadBatches = React.useCallback(() => {
        const flight = undoFlight
        const step = ++flight.step
        api('/history/batches').then((d: any) => {
          if (!flight.alive || step !== flight.step) return
          if (d && d.error) setHiMsg({ ok: false, text: String(d.error) })
          else setHiBatches(d)
        }).catch((e: any) => {
          if (!flight.alive || step !== flight.step) return
          setHiMsg({ ok: false, text: '批次列表暂不可用：' + String((e && e.message) || e) })
        })
      }, [api])
      React.useEffect(() => { loadBatches() }, [loadBatches])

      const doSearch = async () => {
        if (!kw.trim()) return
        setHiBusy(true)
        try {
          const d = await api('/history/search?q=' + encodeURIComponent(kw.trim()) + '&limit=12')
          setHiResults(d && d.list ? d : { list: [] })
          setHiPicks({})
        } catch (e: any) { setHiMsg({ ok: false, text: '搜索失败: ' + ((e && e.message) || e) }) }
        finally { setHiBusy(false) }
      }

      const pick = (item: any, result: string) => {
        setHiPicks((p: any) => {
          const next = Object.assign({}, p)
          if (result === 'none') delete next[item.contentSig]
          else next[item.contentSig] = { question: item, result, contentSig: item.contentSig }
          return next
        })
      }

      const submit = async () => {
        const list = Object.values(picks)
        if (!list.length) { setHiMsg({ ok: false, text: '先在候选里标记对/错' }); return }
        setHiBusy(true)
        try {
          const entries = list.map((x: any) => ({
            contentSig: x.contentSig, question: x.question, result: x.result,
            source: srcNote.trim() || null, happenedAt: happenedAt || null,
          }))
          const r = await api('/history/entries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entries, source: srcNote.trim() || null }) })
          if (r && r.error) { setHiMsg({ ok: false, text: r.error }) }
          else {
            setHiMsg({ ok: true, text: '已补录 ' + r.accepted + ' 题（批次 ' + String(r.batchId || '').slice(0, 12) + '）'
              + (r.conflicts && r.conflicts.length ? ' · 冲突跳过 ' + r.conflicts.length + ' 题' : '')
              + (r.rejected && r.rejected.length ? ' · 无效 ' + r.rejected.length + ' 题' : '')
              + ' · 错题已进错题本（历史练习不计入今日新刷）' })
            setHiPicks({}); setHiResults(null); setHikw(''); setHiSrc(''); setHiDate('')
            loadBatches()
          }
        } catch (e: any) { setHiMsg({ ok: false, text: '补录失败: ' + ((e && e.message) || e) }) }
        finally { setHiBusy(false) }
      }

      const undoBatch = async (id: string) => {
        if (undoFlight.id) return
        const flight = undoFlight
        flight.id = id
        if (onUndoStart) onUndoStart()
        setHiMsg(null)
        setHiBusy(true)
        try {
          const r = await api('/history/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batchId: id }) })
          if (!flight.alive) return
          if (!r || r.error || r.undone !== true) {
            setHiMsg({ ok: false, text: (r && r.error ? String(r.error) : '撤销未确认完成') + ((r && r.hint) ? '。' + String(r.hint) : '') })
            return
          }
          const summary = '已撤销批次：移除 ' + (r.removedHistory || 0) + ' 条历史 + ' + (r.removedWrong || 0) + ' 条错题' + (r.keptOnline ? '，保留 ' + r.keptOnline + ' 条在线错题' : '')
          setHiMsg({ ok: true, text: summary })
          loadBatches()
          if (onUndone) onUndone(summary)
        } catch (e: any) { if (flight.alive) setHiMsg({ ok: false, text: '撤销失败: ' + ((e && e.message) || e) + '，可重试' }) }
        finally { flight.id = ''; if (flight.alive) setHiBusy(false) }
      }

      const pickList = Object.values(picks)
      return (
        <Card title={[React.createElement(KgIcon, { key: 'ic', name: 'save', decorative: true }), ' 纸质刷题补录（把纸上的对错记进系统）']}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
            {'① 输入题干关键词搜现有题库 ② 核对候选（题干/选项/来源）③ 标记 已做对/已做错/结果未知 ④ 保存（错题自动进错题本，同批次可撤销）。原始日期未知可留空。'}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            <input
              value={kw} onChange={(e: any) => setHikw(e.target.value)} onKeyDown={(e: any) => { if (e.key === 'Enter') doSearch() }}
              placeholder="题干关键词，如「林产品出口」「模态命题」"
              style={{ flex: '1 1 260px', padding: '7px 11px', borderRadius: 9, border: '1.5px solid rgba(148,163,184,.35)', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
            <button style={{ ...KV_BTN, padding: '7px 14px' }} onClick={doSearch} disabled={busy}>{busy ? '…' : [React.createElement(KgIcon, { key: 'ic', name: 'search', decorative: true }), ' 搜索候选']}</button>
          </div>
          {/* ② 核对候选 */}
          {results ? <div style={{ marginBottom: 8 }}>
            {results.list && results.list.length
              ? results.list.map((it: any) => {
                  const picked = picks[it.contentSig]
                  const stemPlain = String(it.stem || '').slice(0, 110)
                  return (
                    <div key={it.contentSig} style={{ border: '1.5px solid ' + (picked ? C_BRAND : 'rgba(148,163,184,.25)'), borderRadius: 10, padding: '9px 11px', marginBottom: 6, background: picked ? 'rgba(99,102,241,.05)' : 'transparent' }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                        <span style={KV_TAG}>{it.module || ''}</span>
                        {it.matchSource ? <span style={{ ...KV_TAG, fontSize: 9.5 }}>{it.matchSource === 'naoku' ? '深度题库' : '真题库'}</span> : null}
                        {it.year ? <span style={{ ...KV_TAG, fontSize: 9.5 }}>{String(it.year)}</span> : null}
                        {picked ? <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.12)', color: 'var(--text-brand,#4338ca)', fontSize: 9.5 }}>{'已标记: ' + (picked.result === 'right' ? '做对' : picked.result === 'wrong' ? '做错' : '结果未知')}</span> : null}
                      </div>
                      <div style={{ fontSize: 12, lineHeight: 1.6 }}>{stemPlain + (String(it.stem || '').length > 110 ? '…' : '')}</div>
                      <div style={{ display: 'flex', gap: 5, marginTop: 6, flexWrap: 'wrap' }}>
                        <button style={{ ...KV_BTN, fontSize: 10.5, ...(picked && picked.result === 'right' ? { background: 'rgba(16,185,129,.14)', color: '#059669', borderColor: C_SUCCESS } : {}) }} onClick={() => pick(it, 'right')}>{'已做对'}</button>
                        <button style={{ ...KV_BTN, fontSize: 10.5, ...(picked && picked.result === 'wrong' ? { background: 'rgba(239,68,68,.14)', color: '#dc2626', borderColor: C_DANGER } : {}) }} onClick={() => pick(it, 'wrong')}>{'已做错'}</button>
                        <button style={{ ...KV_BTN, fontSize: 10.5, ...(picked && picked.result === 'unknown' ? { background: 'rgba(245,158,11,.14)', color: C_AMBER, borderColor: C_WARN } : {}) }} onClick={() => pick(it, 'unknown')}>{'? 结果未知'}</button>
                      </div>
                    </div>
                  )
                })
              : results.hint && results.ready === false
                // 研究 R-C：通道级可解释性——池未就绪/入库中由服务端给出去路与状态，不误报「换个关键词」
                ? <div data-kg-import-hint="unready" style={{ fontSize: 12, color: C_AMBER, padding: '10px 0', lineHeight: 1.7 }}>
                    {'' + String(results.hint)}
                    {results.ingesting ? <span style={{ marginLeft: 6, color: 'var(--text-muted)' }}>（数据入库中，稍后重试即可）</span> : null}
                  </div>
                : <div data-kg-import-hint="nomatch" style={{ fontSize: 12, color: 'var(--text-faint)', padding: '10px 0' }}>
                    {results.hint ? String(results.hint) : '未找到含该关键词的题目——换个更短的关键词试试'}
                  </div>}
          </div> : null}
          {/* ③ 补录附加信息 + 提交 */}
          {pickList.length ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', padding: '8px 10px', borderRadius: 10, background: 'rgba(99,102,241,.06)', border: '1px solid rgba(99,102,241,.18)' }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-brand,#4338ca)' }}>{'待补录 ' + pickList.length + ' 题'}</span>
            <input value={srcNote} onChange={(e: any) => setHiSrc(e.target.value)} placeholder="纸质来源（书名·页码，可选）" style={{ flex: '1 1 180px', padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(148,163,184,.3)', fontSize: 11, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
            <input value={happenedAt} onChange={(e: any) => setHiDate(e.target.value)} placeholder="原始作答日期 YYYY-MM-DD（可选）" style={{ flex: '1 1 180px', padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(148,163,184,.3)', fontSize: 11, fontFamily: 'inherit', background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)' }} />
            <button style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, fontWeight: 700, padding: '6px 14px' }} onClick={submit} disabled={busy}>{busy ? '保存中…' : [React.createElement(KgIcon, { key: 'ic', name: 'save', decorative: true }), ' 保存补录']}</button>
          </div> : null}
          {msg ? <div style={{ fontSize: 11.5, marginTop: 8, color: msg.ok ? '#059669' : '#dc2626' }}>{(msg.ok ? '' : '') + msg.text}</div> : null}
          {/* ④ 批次台账 + 撤销 */}
          {batches && batches.importedTotal > 0
            ? <div style={{ marginTop: 10, borderTop: '1px dashed rgba(148,163,184,.2)', paddingTop: 8 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 5 }}>{'累计补录 ' + batches.importedTotal + ' 题 · 近 ' + (batches.batches || []).length + ' 批（可撤销窗口 30 批）'}</div>
                {(batches.batches || []).filter((b: any) => (b.status || 'active') === 'active').slice(0, 5).map((b: any) => <div key={b.batchId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 10.5, color: 'var(--text-muted)', padding: '2px 0' }}>
                  <span style={{ fontFamily: 'monospace' }}>{String(b.batchId).slice(0, 14)}</span>
                  <span>{b.count + ' 题'}</span>
                  {b.source ? <span>{'· ' + String(b.source).slice(0, 24)}</span> : null}
                  <button data-kg-history-undo={b.batchId} style={{ ...KV_BTN, fontSize: 9.5, marginLeft: 'auto', color: '#dc2626', borderColor: 'rgba(239,68,68,.4)' }} onClick={() => undoBatch(b.batchId)} disabled={busy}>{'撤销此批'}</button>
                </div>)}
              </div>
            : null}
        </Card>
      )
    }

    /**
     * cycle-24 P0-1 取数下沉：错题本视图自治 fetch（原 props.data.wb 由父层拉取下发）。
     * 窄 props = { api }；单端点 /wrong 自取，hook 链恒定：useState×3 + useEffect×1。
     */
/**
 * ── BL-BIZ-10：补 `onGo` 声明（父层一直在注入，此处未声明 = 死参数）──
 *
 * `onGoPractice` 是「SRS 回炉」的专用快捷通道（带 srs:1 参数）；
 * `onGo` 是通用跳转，用于空态「去刷题」与模块深链。两者并存不冲突：
 * 回炉走专用口（语义精确），普通练习走通用口（可带 module 参数）。
 */

interface NativeWrongbookViewProps { api: ViewApi; onGoPractice?: any; onGo?: (view: string, params?: any) => void }
    /**
     * NativeWrongbookView — 错题本工作台（cycle-33 issue#3 完善重写）
     * 新增：① 模块/状态筛选条 ② 「SRS 回炉」跳刷题（srs=1 直达回炉抽题）
     *       ③ 内嵌纸质补录卡（KgHistoryImport 复用——用户收「错题已进错题本」提示后
     *          回错题本能直接再补录，不再要去深度题库页找入口）④ 条目展开全文。
     * 保留：统计双卡 / SRS 箱位 / 出处标签 / mastered 灰化（cycle-21 形态不变）。
     */

export function NativeWrongbookView({ api, onGoPractice, onGo }: NativeWrongbookViewProps) {
      // 债务清理：单端点取数迁 useApiData（与旧手写 effect 逐字等价——cancelled 防御 +
      // err 收敛 + loading 语义；/wrong 不返回 {error}，故 d.error 分支不会误伤，srs.ts:211）。
      // 纪律：hook 全在顶部 + 早退在最后一个 hook 之后（R9/C24-2）。
      /**
       * cycle-77 BL-UI-15：**移除错题**入口（此前完全没有）。
       *
       * ── 缺陷 ──
       *   `/api/wrong/remove` 服务端健在（`srs.ts`，含库侧同步删除——
       *   否则「库优先读路径」会立刻把删掉的题读回来），但**原生错题本没有删除按钮**，
        *   只有 legacy SPA（`ui/index.html`，已于 v1.45.0 移除）在调。于是：
       *     · 误收的错题（错点、补录选错）永久留着，只能靠 300 容量环形自然淘汰；
       *     · 「错题本 = 复习工作台」名不副实（工作台不能清理）；
       *     · 容量淘汰规则是「先淘汰已掌握再淘汰最旧」——用户无法主动腾位置。
       *
       * ── 设计取舍 ──
       *   · **二次确认**：删除是不可撤销的（服务端硬删 `wrong_book` 行 + JSON 过滤），
       *     单击即删会让手滑变成数据丢失。用「点击 → 变成确认态 → 再点才删」的两步，
       *     不用 `window.confirm`（宿主内嵌环境里原生弹窗体验割裂，且 render 测试难覆盖）。
       *   · **删后重取**：`wbTick` 参与 `useApiData` 的 deps——教训「永久 spinner」：
       *     清了数据但 effect 不重跑 = 界面停在旧值/空态。
       *   · **失败不假装成功**：移除请求失败时显示错误文案并**不**把条目从列表里抹掉。
       */
      const [wbTick, setWbTick] = React.useState(0)
      const [undoNotice, setUndoNotice] = React.useState('')
      const [confirmSig, setConfirmSig] = React.useState('')   // 进入二次确认态的条目
      const [rmBusy, setRmBusy] = React.useState('')
      const [rmErr, setRmErr] = React.useState('')
      const { data: wb, loading, err, reload: reloadWb } = useApiData(api, '/wrong', [wbTick])
      const [modFilter, setModFilter] = React.useState('')
      const [stateFilter, setStateFilter] = React.useState('all')
      const [expanded, setExpanded] = React.useState({})   // sig → 展开全文
      const [importOpen, setImportOpen] = React.useState(false)
      if (loading) return <KgLoad flex />
      if (err || !wb) return <KgErr msg={err || '无数据'} label="错题本加载失败" onRetry={reloadWb} />
      const { wrong, summary } = wb as any
      /**
       * 移除一条错题（cycle-77 BL-UI-15）。
       * 服务端 `POST /api/wrong/remove {sig}` 同时删 JSON 与库行（否则库优先读路径会读回）。
       * 成功后自增 wbTick 触发重取；失败**保留条目**并显示原因（不做乐观删除）。
       */
      const removeWrong = async (sig: string) => {
        if (!sig || rmBusy) return
        setRmBusy(sig)
        setRmErr('')
        try {
          const r = await api('/wrong/remove', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sig }),
          })
          /**
           * 判定口径：服务端返回 `{removed, remaining, dbSynced}`。
           * `removed===0` 说明「本来就没有这条」（可能已在别处删除）——
           * 这不算失败，但也不该显示「已移除」，如实提示即可。
           */
          if (r && (r.error)) { setRmErr(String(r.error)); return }
          if (r && Number(r.removed) === 0) setRmErr('该错题已不存在（可能已在别处移除）')
          setConfirmSig('')
          setWbTick((k: number) => k + 1)
        } catch (e: any) {
          setRmErr('移除失败：' + String((e && e.message) || e))
        } finally {
          setRmBusy('')
        }
      }
      const tagStyle = { background: 'var(--tag-bg,#eef2ff)', color: 'var(--text-brand,#4338ca)', padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600 }
      // cycle-33 筛选：模块 chips（来源=条目里出现过的模块，确定性）+ 状态三态
      const modulesAll = Array.from(new Set<string>((wrong || []).map((w: any) => String(w.module || '未知')))).sort()
      const filtered = (wrong || []).filter((w: any) => {
        if (modFilter && String(w.module || '未知') !== modFilter) return false
        if (stateFilter === 'open' && w.mastered) return false
        if (stateFilter === 'mastered' && !w.mastered) return false
        return true
      })
      return (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12, marginBottom: 14 }}>
            <Stat v={(summary && summary.open) || 0} l="待消灭" color={C_DANGER} />
            <Stat v={(summary && summary.mastered) || 0} l="已掌握" color={C_SUCCESS} />
          </div>
          {/* cycle-33 工作台操作条：SRS 回炉入口 + 纸质补录折叠开关（错题本=复习工作台，不只展示） */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {onGoPractice ? <button
              style={{ ...KV_BTN, background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0, fontWeight: 700 }}
              onClick={() => onGoPractice({ srs: 1 })}
              data-kg-wb-srs="1"
              title="跳到刷题页的 SRS 智能回炉（未掌握错题最久未复习优先）"
            >{'SRS 回炉复习'}</button> : null}
            <button
              style={{ ...KV_BTN, ...(importOpen ? { background: 'rgba(99,102,241,.12)', borderColor: 'rgba(99,102,241,.5)', color: '#4f46e5', fontWeight: 700 } : {}) }}
              onClick={() => setImportOpen((v: any) => !v)}
              data-kg-wb-import="1"
            >{importOpen ? '收起纸质补录' : '纸质刷题补录'}</button>
            <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{(filtered || []).length + ' / ' + (wrong || []).length + ' 条'}</span>
            {/*
              cycle-77 BL-UI-15：移除失败/「本来就没有」的原因必须显示——
              否则用户点了「确认移除」却什么都没发生，是最难查的一类静默失败。
            */}
            {rmErr ? <span data-kg-wb-rm-err="1" style={{ fontSize: 10.5, color: C_DANGER }}>{rmErr}</span> : null}
          </div>
          {importOpen ? <div style={{ marginBottom: 14 }}><KgHistoryImport api={api} onUndoStart={() => setUndoNotice('')} onUndone={(message: string) => { setUndoNotice(message); setWbTick((k: number) => k + 1) }} /></div> : null}
          {undoNotice ? <div data-kg-history-undo-notice="1" role="status" style={{ fontSize: 11.5, color: '#059669', marginBottom: 10 }}>{undoNotice}</div> : null}
          {/* cycle-33 筛选条：模块 chips + 状态三态（cycle-44：chips 走 ui-kit 基建组件，
              active 态与配色由调用方声明——组件不做场景推断） */}
          <KgChips items={[
            { key: '', text: '全部模块', active: modFilter === '' },
            ...modulesAll.map((m: string) => ({ key: m, text: m, active: modFilter === m })),
          ]} onPick={k => setModFilter(k)} />
          {/* BL-BIZ-10：选中模块后可一键去练该模块（onGo 的通用跳转口；回炉另有专用口 onGoPractice） */}
          {onGo && modFilter ? <div style={{ marginTop: -6, marginBottom: 8 }}>
            <button className="kg-navbtn" data-kg-wb-go-practice={modFilter}
              title={'去刷题页专项练「' + modFilter + '」'}
              onClick={() => onGo('practice', { module: modFilter })}>
              {'去练「' + modFilter + '」›'}</button>
          </div> : null}
          <KgChips items={[['all', '全部'], ['open', '待消灭'], ['mastered', '已掌握']]
            .map(([k, label]: any) => ({ key: String(k), text: String(label), active: stateFilter === String(k),
              style: stateFilter === String(k) ? { background: 'linear-gradient(135deg,#f59e0b,#f97316)', color: '#fff', border: 0 } : {} }))}
            onPick={k => setStateFilter(k)} />
          {!(filtered || []).length && <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
      {/**
        * BL-BIZ-10：错题本空态必须给去路（业务审计 C32「降级≠死路」的延伸）。
        * 原为纯文本「错题本空空如也 — 保持！」——夸了一句就把用户晾在那儿。
        * 空错题本是好事，但用户此刻的意图是「继续练」，所以给「去刷题」。
        */}
      {!(wrong || []).length
        ? <span>
            错题本空空如也 — 保持！
            {onGoPractice ? <button className="kg-navbtn" data-kg-wb-empty-go="1"
              style={{ marginLeft: 10 }} onClick={() => onGoPractice({})}>去刷题保持手感</button> : null}
          </span>
        : '当前筛选无条目 — 试试放宽模块/状态筛选'}
          </div>}
          {(filtered || []).map((w: any) => <div key={w.sig} style={{ border: '1.5px solid rgba(148,163,184,.3)', borderRadius: 12, padding: '13px 15px', marginBottom: 9, background: 'var(--surface-card,#fff)', opacity: w.mastered ? .6 : 1 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
              <span style={tagStyle}>{w.module}</span>
              <span style={tagStyle}>{'错' + w.wrongCount + '次'}</span>
              {(w.source || w.exam) ? <span style={{ ...tagStyle, background: 'rgba(99,102,241,.1)', color: 'var(--text-brand,#4338ca)' }}>{'' + ([w.exam || w.paperFile, w.year].filter(Boolean).join(' · ') || w.module)}</span> : null}
              {w.fromImport ? <span style={{ ...tagStyle, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{'纸质补录'}</span> : null}
              <span title={'SRS 箱位 ' + w.box + '/5'} style={{ display: 'inline-flex', gap: 3 }}>{Array.from({ length: 5 }, (_, i) => <i key={i} style={{ width: 7, height: 7, borderRadius: '50%', background: i < w.box ? (w.mastered ? C_SUCCESS : C_BRAND) : 'rgba(148,163,184,.3)' }} />)}</span>
              {/*
                cycle-72 BL-API-10：**间隔档可见化**。
                此前界面上只有 5 个圆点，用户无法知道「箱位到底意味着什么」——
                五箱间隔（1/2/3/7/15 天）在服务端从未生效，UI 也就无从提示。
                现在服务端按间隔算 srsDueAt（内核 kgSrsDueAt 单一事实源），
                这里如实显示「箱 N · 每 X 天」与下次复习日期；已掌握/无 dueAt 显示占位。
                字段全可选缺失降级（旧数据无 srsDueAt → 只显示箱位，不臆造日期）。
              */}
              {!w.mastered && w.srsDueAt != null
                ? <span
                    style={{ ...tagStyle, background: kgSrsDue(w.srsDueAt) ? 'rgba(239,68,68,.12)' : 'rgba(148,163,184,.14)', color: kgSrsDue(w.srsDueAt) ? C_DANGER : 'var(--text-muted)' }}
                    title={'五箱间隔：第 ' + w.box + ' 箱 = 每 ' + kgSrsIntervalDays(w.box) + ' 天复习一次'}
                  >{kgSrsDue(w.srsDueAt) ? '已到期 · ' : '下次 ' + kgSrsDay(w.srsDueAt)}</span>
                : null}
              {w.mastered ? <span style={{ color: C_SUCCESS, fontSize: 11, fontWeight: 700 }}>{'已掌握'}</span> : null}
              {/*
                cycle-77 BL-UI-15：移除入口（二次确认，两步）。
                放在行尾而非条目底部——与其它元信息同一视觉行，不打断题干阅读。
              */}
              <button
                type="button"
                data-kg-wb-remove={w.sig}
                data-kg-wb-confirm={confirmSig === w.sig ? '1' : '0'}
                disabled={rmBusy === w.sig}
                onClick={() => {
                  if (confirmSig === w.sig) removeWrong(w.sig)
                  else { setRmErr(''); setConfirmSig(w.sig) }
                }}
                title={confirmSig === w.sig ? '再点一次确认移除（不可撤销）' : '从错题本移除这道题'}
                style={{
                  marginLeft: 'auto', ...KV_TAG, cursor: rmBusy === w.sig ? 'default' : 'pointer', border: 0,
                  background: confirmSig === w.sig ? 'rgba(239,68,68,.16)' : 'rgba(148,163,184,.14)',
                  color: confirmSig === w.sig ? C_DANGER : 'var(--text-muted)',
                  fontWeight: confirmSig === w.sig ? 700 : 600,
                }}
              >{rmBusy === w.sig ? '移除中…' : (confirmSig === w.sig ? '确认移除？' : '移除')}</button>
            </div>
            {/* cycle-33 条目展开：点题干全文切换（默认 66px 截断，长题干看不全） */}
            <div
              style={{ fontSize: 12.5, lineHeight: 1.65, maxHeight: expanded[w.sig] ? 'none' : 66, overflow: 'hidden', cursor: 'pointer' }}
              onClick={() => setExpanded((m: any) => ({ ...m, [w.sig]: !m[w.sig] }))}
              title={expanded[w.sig] ? '点击收起' : '点击展开全文'}
            >{w.stem}</div>
            {!expanded[w.sig] && String(w.stem || '').length > 90
              ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 3, cursor: 'pointer' }} onClick={() => setExpanded((m: any) => ({ ...m, [w.sig]: true }))}>{'… 展开全文'}</div>
              : null}
            {/**
              * ── BL-BIZ-15：错题详情必须可复盘（业务审计「只渲染 stem」）──
              *
              * `srs.ts` 入本时快照了 `options / correctAnswer / analysis`，
              * 而这里**只渲染 stem**——用户想复盘「我到底错在哪」，
              * 选项和解析都在数据里却看不见，只能回刷题页随缘再抽到这道题。
              *
              * 展开态补齐三项（只读不交互，不改变错题语义）：选项（标正确/你选的）、
              * 正确答案、解析（RichText 以支持 kgimg:// 题图）。
              * 字段全可选：旧快照无 options/analysis 时逐项降级，不臆造。
              */}
            {expanded[w.sig] ? (() => {
              const opts = w.options && typeof w.options === 'object' ? w.options : null
              const optKeys = opts ? Object.keys(opts) : []
              const right = w.correctAnswer != null ? String(w.correctAnswer).toUpperCase() : ''
              const mine = (w.userAnswer != null ? w.userAnswer : w.lastUserAnswer) != null
                ? String(w.userAnswer != null ? w.userAnswer : w.lastUserAnswer).toUpperCase() : ''
              return (
                <div data-kg-wb-detail={w.sig} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed rgba(148,163,184,.28)' }}>
                  {optKeys.length ? <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
                    {optKeys.map((k: string) => {
                      const isRight = !!right && String(k).toUpperCase() === right
                      const isMine = !!mine && String(k).toUpperCase() === mine
                      return (
                        <div key={k} data-kg-wb-opt={k} style={{
                          display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.55, padding: '3px 8px', borderRadius: 6,
                          background: isRight ? 'rgba(16,185,129,.10)' : (isMine ? 'rgba(239,68,68,.09)' : 'transparent'),
                          border: '1px solid ' + (isRight ? 'rgba(16,185,129,.30)' : (isMine ? 'rgba(239,68,68,.28)' : 'transparent')),
                        }}>
                          <span style={{ fontWeight: 700, color: isRight ? C_SUCCESS : (isMine ? C_DANGER : 'var(--text-muted)'), minWidth: 16 }}>{String(k).toUpperCase()}</span>
                          <span style={{ flex: 1, minWidth: 0 }}><RichText text={String(opts[k] == null ? '' : opts[k])} /></span>
                          {isRight ? <span style={{ fontSize: 10, color: C_SUCCESS, fontWeight: 700 }}>正确</span> : null}
                          {isMine && !isRight ? <span style={{ fontSize: 10, color: C_DANGER, fontWeight: 700 }}>你选的</span> : null}
                        </div>
                      )
                    })}
                  </div> : null}
                  {right ? <div style={{ fontSize: 12, marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>{'正确答案 '}</span>
                    <span style={{ color: C_SUCCESS, fontWeight: 700 }}>{right}</span>
                    {mine ? <span style={{ marginLeft: 10, color: 'var(--text-muted)' }}>{'你的答案 '}<span style={{ color: C_DANGER, fontWeight: 700 }}>{mine}</span></span> : null}
                  </div> : null}
                  {w.analysis
                    ? <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--text-secondary)' }}>
                        <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginBottom: 3 }}>{'解析'}</div>
                        <RichText text={String(w.analysis)} />
                      </div>
                    : <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{'（该题未收录解析——上游数据限制，可到真题卷查看原卷）'}</div>}
                </div>
              )
            })() : null}
          </div>)}
        </div>
      )
    }
    /**
     * BL-UI-19：补 `onGo`。
     *
     * 收敛前接口只有 api，而数据不可用时的降级卡（下面 `if (!cats.ready)`）
     * 只渲染两行灰字「回落方案：用「统一题库」按规律检索，或「行测刷题」」——
     * **一个字都不是按钮**，用户点无可点。文案提到的两个视图在结构上无法跳转。
     * 这是 C32「降级≠死路」在图形推理专项上的直接违反。
     */
