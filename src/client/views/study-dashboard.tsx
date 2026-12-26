/**
 * views/study-dashboard.tsx — 学习启动台（从 study-view 外提）
 *
 * 承接：NativeDashboardView——五源聚合（/status · /stats · /papers · /essay/history ·
 * /paper/exam/history）的「今天该学什么」入口页。
 * 与 NativePracticeView 的分界是**职责**：仪表盘只读聚合数据 + 给去路（不持有练习会话状态），
 * 练习页持有会话/判分状态。两者共享的只有 shared/kernel 的 SRS 口径。
 *
 * 纪律：五源全部走 useApiMany（弱依赖 fallbackNull，任一失败只降级对应卡片）；
 * 早退在 hooks 之后；模块唯一事实源来自 shared/modules（与服务端同源）。
 */
import { React, entries, Stat, Card, Bar, KgLoad, KgErr } from '../ui-kit.js'
import { C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { useApiMany } from '../hooks/index.js'


    interface NativeDashboardViewProps {
      api: ViewApi
      /** cycle-49：统一跳转出口——仪表盘从「展示柜」变「启动台」（薄弱模块/空态一键开练） */
      onGo?: (v: string, params?: any) => void
    }

    export function NativeDashboardView({ api, onGo }: NativeDashboardViewProps) {
      // 债务清理：5 源手写 cancelled effect 迁 useApiMany（cancelled 防御 + pathsKey 依赖由 hook 统一承担）。
      // 主源 status/stats 失败即 err（弱依赖不阻塞）；3 个弱依赖 fallbackNull=true（失败时不进 err，
      // 派生 extra 用 || 默认值兜底——与旧 .catch(() => 默认对象) 逐字等价）。
      const { data: dApi, loading, err, reload: reloadDash } = useApiMany(api, [
        { key: 'st', path: '/status' },
        { key: 'stats', path: '/stats' },
        { key: 'papers', path: '/papers?_=1', fallbackNull: true },
        { key: 'eh', path: '/essay/history', fallbackNull: true },
        { key: 'xh', path: '/paper/exam/history', fallbackNull: true },
      ], [api])
      if (loading) return <KgLoad flex />
      if (err || !dApi) return <KgErr msg={err || '无数据'} label="仪表盘加载失败" onRetry={reloadDash} />
      const st: any = dApi.st || {}
      const stats: any = dApi.stats || {}
      const papers: any = dApi.papers
      const eh: any = dApi.eh
      const xh: any = dApi.xh
      const subj = (papers && papers.subjects) || []
      const extra = {
        paperTotal: (papers && papers.total) || 0,
        essayPapers: (subj.find((x: any) => x.subject === '申论') || {}).count || 0,
        xingcePapers: (subj.find((x: any) => x.subject === '行测') || {}).count || 0,
        essayCount: (eh && eh.total) || 0, avgEssay: (eh && eh.avgRatio) || 0,
        examCount: (xh && xh.total) || 0, avgExam: (xh && xh.avgRate) || 0,
      }
      const rate = stats.rate
      const rc = rate >= 80 ? C_SUCCESS : rate >= 60 ? C_BRAND : rate >= 40 ? C_WARN : C_DANGER
      return (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12, marginBottom: 14 }}>
            {/**
              * BL-BIZ-03：`st.repos` 必须防御式读取（UX 审计实测的崩溃级缺陷）。
              *
              * 收敛前是裸解引用 `${st.repos.ready}/${st.repos.total}`：
              * `/api/status` 的 `repos` 字段一旦缺失（服务端降级、旧版本、字段重命名），
              * 这里直接抛 `Cannot read properties of undefined (reading 'ready')`
              * → 被 ErrorBoundary 捕获 → **整个仪表盘降级成错误页**。
              * 同文件 `:118-119` 的其它派生量都写了 `|| 0`，唯独这处漏了
              * ——「一处漏防御，整页不可用」正是 R12/教训「UI 工具函数必须 null 防御」的同族。
              *
              * 同时接上 B-1 的出口：缺仓库时这是**可点按钮**（去题库管理），
              * 齐全时保持纯展示。此前它是死数字 —— 用户看到「0/16」却无处可去，
              * 真正装题库要 3 跳（去练 › 抽不到题 › 去题库管理）。
              */}
            {(() => {
              const rp: any = (st && st.repos) || {}
              const ready = Number.isFinite(Number(rp.ready)) ? Number(rp.ready) : null
              const total = Number.isFinite(Number(rp.total)) ? Number(rp.total) : null
              const label = (ready === null || total === null) ? '—' : (ready + '/' + total)
              const missing = ready !== null && total !== null && ready < total
              // 缺仓库 → 可点入口；齐全/未知 → 纯展示（不制造假按钮）
              return missing
                ? <button className="kg-navbtn" onClick={() => onGo && onGo('repos')}
                    title="有题库未安装，点击去题库管理" data-kg-dash-repos="1"
                    style={{ padding: 0, border: 0, background: 'none' }}>
                    <Stat v={label} l="资源仓库 " color={C_DANGER} />
                  </button>
                : <Stat v={label} l="资源仓库" color={C_BRAND} />
            })()}
            <Stat v={stats.answered} l="累计答题" color={C_SUCCESS} />
            <Stat v={rate + '%'} l="总体正确率" color={rc} />
            {/* cycle-49：计划进度日可点直达学习计划（原纯文本展示 → 打通计划链路） */}
            <button className="kg-navbtn" onClick={() => onGo && onGo('plan')} title="查看 30 天计划"
              style={{ padding: 0, border: 0, background: 'none' }}>
              <Stat v={'D' + (stats.day || 1)} l="计划进度日 " color={C_WARN} />
            </button>
            {stats.streak > 1 ? <Stat v={'' + stats.streak} l="连续学习" color={C_DANGER} /> : null}
          </div>
          <Card title="模块掌握度（正确率置信）">
            {entries(stats.mastery || {}).sort((a, b) => a[1].mastery - b[1].mastery).map(([m, s]) =>
              <div key={m} style={{ marginBottom: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 4 }}>
                  <span>{m}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: 'var(--text-muted)' }}>{`${s.answered}题 · ${s.rate}% · 掌握${s.mastery}`}</span>
                    {/* cycle-49：薄弱模块一键开练（学习主链路核心出口；原数值展示无出口） */}
                    <button className="kg-navbtn" onClick={() => onGo && onGo('practice', { module: m })}
                      style={{ fontSize: 10.5, padding: '2px 8px' }}>{'去练 ›'}</button>
                  </span>
                </div>
                <Bar pct={s.mastery} color={s.mastery >= 80 ? 'linear-gradient(135deg,#10b981,#34d399)' : s.mastery < 50 ? 'linear-gradient(135deg,#f59e0b,#fbbf24)' : undefined} />
              </div>)}
            {!Object.keys(stats.mastery || {}).length && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {'暂无数据 — '}
              {onGo
                ? <button className="kg-navbtn" onClick={() => onGo('practice')} style={{ fontSize: 11, padding: '3px 10px' }}>去「刷题」开练 ›</button>
                : '去「刷题」开练'}
            </div>}
          </Card>
          {/* v1.7 数据总览：题库规模 + 申论/模考战绩 */}
          {extra ? <Card title="资源总览">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 10 }}>
              <Stat v={extra.paperTotal || 0} l="真题卷总数" color={C_BRAND} />
              <Stat v={extra.essayPapers || 0} l="申论套卷" color="#8b5cf6" />
              <Stat v={extra.xingcePapers || 0} l="行测套卷" color="#0ea5e9" />
              <Stat v={(extra.essayCount || 0)} l="申论已练" color={C_SUCCESS} />
              <Stat v={(extra.avgEssay || 0) + '%'} l="申论均分率" color={C_WARN} />
              <Stat v={(extra.examCount || 0)} l="模考场次" color={C_DANGER} />
              <Stat v={(extra.avgExam || 0) + '%'} l="模考均分率" color="#14b8a6" />
              <Stat v={(stats.wrong && stats.wrong.open) || 0} l="待消灭错题" color="#dc2626" />
            </div>
          </Card> : null}
        </div>
      )
    }
