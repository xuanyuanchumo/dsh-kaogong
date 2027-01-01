/**
 * views/papers-library.tsx — 真题卷库列表区（从 papers-view 外提）
 *
 * 承接：卷列表卡（未就绪分流 / 浏览模式切换 / 考点反查 / 科目·省份·年份筛选 / 列表 / 截断提示）
 * + 最近模考记录卡（BL-BIZ-14：服务端 recent[] 的可见面）。
 *
 * 为什么这两块同文件：它们都在回答「我有哪些卷」，且共享同一份列表筛选上下文——
 * 模考记录卡的「重看」直接打开列表里的同一套卷（onOpen 由调用方注入），
 * 拆成两个文件后这条「同一份卷库的两个视角」关系会在目录上消失。
 *
 * 纪律：**零 hook、零取数**——list / cats / catPapers / examHist 与全部 setter 由编排层下发；
 * 绝不 role="alert"；列表行可点性按「有 id 打开该卷 / 无 id 去检索」分流（降级≠死路）。
 */
import { React, entries, Card, KV_TAG, KV_BTN, KgLoad, KgChips } from '../ui-kit.js'
import { C_BRAND, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'

/** 卷库列表区（受控组件：筛选项、模式、列表数据与回调全部经 props 注入） */
export function PapersLibrary(props: any) {
  const {
    list, cats, catPapers, examHist, filters, setFilters, mode, setMode, cat, setCat,
    initialMode, onGo, onOpen,
  } = props
  // 深链开考旗标与打开卷的回调（编排层持有状态，本文件只是执行副作用）
  const setOpenId = onOpen
  const setPpDeepLinkArmed = props.onArmDeepLink || (() => {})

  return (        <div>
          <Card title={'真题卷库' + (list ? '（' + list.total + ' 套）' : '')}>
            {/*
              cycle-80 BL-UI-16：**未就绪分流提示**（此前 fallback 吞掉 ready/hint，
              用户只看到「0 套」而不知原因、也无去路）。
              三档语义与 dataGate 的 ingestMode 一一对应：
                · 正在入库 → 说明后台在装 + 重试；
                · 未就绪无 hint → 去题库管理安装/重建；
                · 有 hint → 原样显示服务端原因。
            */}
            {list && list.ready === false
              ? <div data-kg-papers-notready={list.ingesting ? 'ingesting' : 'not-ready'}
                  style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 10, background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.28)' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#b45309' }}>
                    {list.ingesting ? '真题卷正在后台入库' : '真题卷数据尚未就绪'}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, lineHeight: 1.6 }}>
                    {list.hint || (list.ingesting
                      ? '首次入库约 2-3 分钟（1683 套卷逐卷解析），完成后本页刷新即可'
                      : '请在「题库管理」安装 gwy-zhenti 并重建统一题库')}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button style={KV_BTN} data-kg-papers-retry="1"
                      onClick={() => { try { window.location.reload() } catch { /* 兜底：无 location 环境忽略 */ } }}>{'刷新重试'}</button>
                    {onGo ? <button style={KV_BTN} data-kg-papers-gorepos="1"
                      onClick={() => onGo('repos')}>{'去题库管理'}</button> : null}
                  </div>
                </div>
              : null}
            {/* T-019 浏览模式：按科目/年份 或 按考点反查 */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'浏览'}</span>
              <button style={{ ...KV_BTN, ...(mode === 'year' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setMode('year')}>{'按科目/年份'}</button>
              <button style={{ ...KV_BTN, ...(mode === 'topic' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setMode('topic')}>{'按考点'}</button>
              {cat ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{'考点：' + cat}</span> : null}
            </div>
            {mode === 'topic' ? <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
                {cats.slice(0, 18).map((c: any) =>
                  <button
                    key={c.k}
                    style={{ ...KV_BTN, fontSize: 11, ...(cat === c.k ? { background: 'rgba(99,102,241,.15)', color: C_BRAND, borderColor: C_BRAND } : {}) }}
                    onClick={() => setCat(cat === c.k ? '' : c.k)}
                  >{c.k + ' ' + (c.count != null ? c.count : '')}</button>)}
              </div>
              {!cats.length ? <KgLoad label="加载考点…" /> : null}
              {cat && catPapers === null ? <KgLoad label={'查询含「' + cat + '」的卷…'} /> : null}
              {cat && catPapers ? <div style={{ maxHeight: '46vh', overflowY: 'auto' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>{'共 ' + catPapers.length + ' 套卷含该考点（按题量排序）'}</div>
                {catPapers.map((cp: any, i: number) =>
                  /**
                   * ── BL-BIZ-13：按考点看卷的试卷行必须可点（业务审计阻断项）──
                   *
                   * 收敛前这里是纯 div：用户按考点筛出「共 12 套卷含该考点」，
                   * 一套都打不开——鼠标点上去毫无反应，连 cursor 都没变。
                   *
                   * 服务端已补 `paperId`，但实测该源（naoku）填充率 0%
                   * （gwy-zhenti 100% 有值，但两源卷名是两套命名体系、按名匹配命中率 0%）。
                   * 所以按有无 id 分流，两种都给可点的去路（C32「降级≠死路」）：
                   *   · 有 paperId → 打开该卷；
                   *   · 无 paperId → 去统一题库按该考点检索（等价能力，同样是「练这些题」）。
                   */
                  {
                    const pid = cp.paperId ? String(cp.paperId) : ''
                    const label = String(cp.paper || '').replace(/（网友回忆版）|《行测》题|《申论》题/g, '')
                    const clickable = pid ? true : !!(onGo && cat)
                    const go = () => { if (pid) setOpenId(pid); else if (onGo) onGo('pool', { q: cat }) }
                    return (
                      <div
                        key={i}
                        data-kg-kadian-paper={pid || 'no-id'}
                        role={clickable ? 'button' : undefined}
                        tabIndex={clickable ? 0 : undefined}
                        title={pid ? '打开这套卷' : (clickable ? '该卷无原卷 id，去统一题库按此考点检索' : label)}
                        onClick={clickable ? go : undefined}
                        onKeyDown={clickable ? (e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go() } } : undefined}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8, marginBottom: 4, background: 'rgba(148,163,184,.06)', fontSize: 12, cursor: clickable ? 'pointer' : 'default' }}
                      >
                        <span style={{ width: 44, fontWeight: 700, color: C_BRAND }}>{String(cp.year || '—')}</span>
                        <span style={{ width: 50, color: 'var(--text-muted)' }}>{cp.region || ''}</span>
                        <span style={{ flex: 1 }}>{label}</span>
                        <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{cp.count + ' 题'}</span>
                        {clickable ? <span style={{ fontSize: 10.5, color: C_BRAND }}>{pid ? '打开 ›' : '去检索 ›'}</span> : null}
                      </div>
                    )
                  })}
              </div> : null}
            </div> : null}
            {list && list.subjects ? <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              <button style={{ ...KV_BTN, ...(filters.subject === '' ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }} onClick={() => setFilters({ subject: '', year: '', province: '' })}>{'全部'}</button>
              {list.subjects.map((sc: any) =>
                <button
                  key={sc.subject}
                  style={{ ...KV_BTN, ...(filters.subject === sc.subject ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}) }}
                  onClick={() => setFilters({ subject: sc.subject, year: '', province: '' })}
                >{sc.subject + ' ' + sc.count}</button>)}
            </div> : null}
            {/* cycle-13 省份维度 chips：provinces facet 驱动（索引 v2 起可用；旧数据无 facet 时整行隐藏）
                cycle-44：chips 走 ui-kit 基建 KgChips（active 态调用方声明；render 锚点「省份」标签保留） */}
            {list && Array.isArray(list.provinces) && list.provinces.length ? <div>
              <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{'省份'}</span>
              <KgChips gap={5} items={[
                { key: '', text: '全部', active: filters.province === '' },
                ...list.provinces.map((p: any) => ({
                  key: p.name,
                  text: p.name + ' ' + p.total,
                  active: filters.province === p.name,
                  title: p.subjects ? entries(p.subjects).map(([s, n]) => s + ' ' + n).join(' · ') + `（${p.minYear || '?'}-${p.maxYear || '?'}）` : p.name,
                })),
              ]} onPick={k => setFilters({ ...filters, province: filters.province === k ? '' : k })} />
            </div> : null}
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              {['2026', '2025', '2024', '2023', '2022', '2021', '2020'].map(y =>
                <button
                  key={y}
                  style={{ ...KV_BTN, ...(filters.year === y ? { background: 'rgba(99,102,241,.15)', color: C_BRAND, borderColor: C_BRAND } : {}) }}
                  onClick={() => setFilters({ ...filters, year: filters.year === y ? '' : y })}
                >{y}</button>)}
            </div>
            {/* cycle-35 R30：截断如实告知（total=服务端真实总数，服务端字段为单一事实源；
                客户端不再二次裁剪后自报数字——教训㊼）。仅在服务端声明 truncated 时提示。 */}
            {list && list.truncated ? <div style={{ fontSize: 11, color: C_WARN, marginBottom: 8, lineHeight: 1.6 }}>
              {'仅显示前 ' + (list.returned || (list.papers || []).length) + ' 套（共 ' + list.total + ' 套）——请用上方科目/年份/省份筛选收窄范围'}
            </div> : null}
            {!list ? <KgLoad label="加载中…" /> : null}
            {list ? <div style={{ maxHeight: '52vh', overflowY: 'auto' }}>
              {list.papers.map((p: any) =>
                <div
                  key={p.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 9, marginBottom: 4, cursor: 'pointer', background: 'rgba(148,163,184,.06)', fontSize: 12.5 }}
                  onClick={() => { if (initialMode === 'answer') setPpDeepLinkArmed(true); setOpenId(p.id) }}
                >
                  <span style={{ width: 46, fontWeight: 700, color: C_BRAND }}>{p.year || '—'}</span>
                  <span style={{ width: 58, color: 'var(--text-muted)' }}>{p.province || p.exam}</span>
                  <span style={{ flex: 1 }}>{p.subject + ' · ' + p.paperType}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{p.questionCount + ' 题'}</span>
                  {p.verified ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: C_SUCCESS }}>{'已核验'}</span> : null}
                </div>)}
            </div> : null}
          </Card>
          {/**
            * ── BL-BIZ-14：最近模考记录（此前 recent[] 零消费）──
            *
            * 用户问「这套卷我上周做过、多少分来着」——服务端一直有这个数据，
            * 客户端只用了两个聚合数字（total/avgRate），逐场记录从没渲染过。
            * 弱依赖：examHist 为 null 时整卡不渲染（列表页不受影响）。
            */}
          {examHist && Array.isArray(examHist.recent) && examHist.recent.length ? (() => {
            const rows = examHist.recent.slice(0, 8)
            return (
              <Card title={'最近模考 · ' + Number(examHist.total || rows.length) + ' 场（均分率 ' + (examHist.avgRate != null ? examHist.avgRate + '%' : '—') + '）'}>
                <div data-kg-exam-history="1">
                  {rows.map((h: any, i: number) => {
                    const rate = Number(h.rate || 0)
                    const color = rate >= 75 ? C_SUCCESS : rate >= 50 ? C_BRAND : C_WARN
                    // 完成度：答了多少 / 卷面多少 —— 只答一半却显示高正确率会误导（教训㊼：一个数字一个事实源）
                    const done = Number(h.answered || 0)
                    const t0 = h.ts ? new Date(Number(h.ts)) : null
                    const when = t0 && !isNaN(t0.getTime())
                      ? (t0.getFullYear() + '-' + String(t0.getMonth() + 1).padStart(2, '0') + '-' + String(t0.getDate()).padStart(2, '0'))
                      : '—'
                    return (
                      <div key={i} data-kg-exam-hist-row={String(h.paperId || i)}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, marginBottom: 4, background: 'rgba(148,163,184,.06)', fontSize: 12 }}>
                        <span style={{ width: 84, color: 'var(--text-muted)', fontSize: 11 }}>{when}</span>
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={String(h.paperId || '')}>{String(h.subject || '') + ' ' + String(h.year || '') + (h.paperId ? ' · ' + String(h.paperId).split('/').slice(-1)[0] : '')}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{'答 ' + done + ' 题'}</span>
                        <span style={{ fontWeight: 700, color, minWidth: 44, textAlign: 'right' }}>{rate + '%'}</span>
                        {h.paperId ? <button className="kg-navbtn" data-kg-exam-hist-open={String(h.paperId)}
                          style={{ fontSize: 10.5, padding: '1px 8px' }}
                          onClick={() => setOpenId(String(h.paperId))}>重看</button> : null}
                      </div>
                    )
                  })}
                </div>
              </Card>
            )
          })() : null}
        </div>
  )
}
