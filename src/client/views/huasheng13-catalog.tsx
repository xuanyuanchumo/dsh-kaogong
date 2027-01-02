/**
 * views/huasheng13-catalog.tsx —— 花生十三：体系总览 / 单篇阅读 / 目录浏览
 *
 * 从 `huasheng13-view.tsx` 按 tab 职责外提（原 111–380 行）。
 *
 * ── 为什么三个 tab 同文件 ──
 *   它们共享同一份语料索引：总览给出六模块覆盖率，目录浏览按模块展开文档树，
 *   单篇阅读渲染该文档全文——**catalog 与 doc 是同一统计口径的两个粒度**。
 *   分居三文件会让「总览说覆盖 N 篇、目录只列出 M 篇」这类口径问题无人能一眼核对。
 *
 * ── 纪律（继承主视图头注释）──
 *   · 顶层名全部 Hs13 前缀（单 combo 单一作用域，撞名即重复声明 SyntaxError）；
 *   · 子视图真组件挂载；接口字段全可选；**绝不输出 role="alert"**。
 */
import { React, Stat, Bar, Card, KV_TAG, KV_BTN, KgLoad } from '../ui-kit.js'
import { C_AMBER, C_BRAND, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import { KgIcon, isKgIconName } from '../components/primitives/KgIcon.js'
import type { ViewApi } from '../ui-kit.js'
import { hs13Num, Hs13Markdown } from './huasheng13-md.js'
import { useAutoRetry } from '../hooks/index.js'
/** 五分区定义（顺序即展示顺序；label 带 emoji 与既有导航口径一致） */
interface Hs13DonutProps { pct?: any; size?: any; stroke?: any; color?: any; children?: any }
/** 覆盖率环形进度（纯 SVG，无 hook）。pct 0-1，中心显示百分比。 */
export function Hs13Donut(props: Hs13DonutProps) {
    const pct = hs13Clamp01(props.pct);
    const size = hs13Num(props.size) || 96;
    const stroke = hs13Num(props.stroke) || 9;
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const on = c * pct;
    const color = props.color || 'var(--brand,#6366f1)';
    const mid = size / 2;
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <svg width={size} height={size} viewBox={'0 0 ' + size + ' ' + size} aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
                <circle cx={mid} cy={mid} r={r} fill="none" stroke="rgba(148,163,184,.26)" strokeWidth={stroke} />
                <circle cx={mid} cy={mid} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
                    strokeDasharray={on.toFixed(1) + ' ' + Math.max(0, c - on).toFixed(1)}
                    transform={'rotate(-90 ' + mid + ' ' + mid + ')'} />
                <text x={mid} y={mid + 1} textAnchor="middle" dominantBaseline="middle"
                    fontSize={size / 6} fontWeight={800} fill={color} fontFamily="inherit">
                    {/* 用 hs13FmtPct 统一口径（0.9756 97.6%）：此前 Math.round 得 98%，
                        与页面其他覆盖率文案（97.6%）不一致，白盒读数会互相打脸。 */}
                    {hs13FmtPct(pct)}</text>
            </svg>
            {props.children || null}
        </div>
    );
}
/** 体系总览的模块卡 props：图标 + 名称 + 权重/目标用时/题量 + 覆盖率条 + 语料统计 */
interface Hs13ModuleCardProps { m?: any; cov?: any; onPick?: any }
/** 体系总览的模块卡：图标 + 名称 + 权重/目标用时/题量 + 覆盖率条 + 语料统计 */
export function Hs13ModuleCard(props: Hs13ModuleCardProps) {
    const m = props && props.m ? props.m : {};
    const cov = props && props.cov ? props.cov : null;
    const color = hs13ColorOf(m);
    const pct = cov ? hs13Clamp01(cov.coverage) * 100 : 0;
    const docs = Array.isArray(m.docs) ? m.docs : [];
    const exs = Array.isArray(m.examples) ? m.examples : [];
    const present = docs.filter((d: any) => d && d.present !== false).length;
    const pick = props && props.onPick ? props.onPick : null;
    return (
        <div style={{
            border: '1px solid rgba(148,163,184,.22)', borderRadius: 14, padding: 14,
            background: 'var(--surface-card,#fff)', position: 'relative', overflow: 'hidden',
            cursor: pick ? 'pointer' : 'default', transition: 'transform .15s, box-shadow .15s',
        }} onClick={pick ? () => pick(m) : undefined}>
            <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: color }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span style={{ display: 'inline-flex', color: color }}>{isKgIconName(m.icon) ? <KgIcon name={m.icon} size={18} decorative={true} /> : null}</span>
                <span style={{ fontWeight: 800, fontSize: 13.5 }}>{m.label || m.id || '模块'}</span>
                <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 800, color: color }}>{pct.toFixed(0) + '%'}</span>
            </div>
            <Bar pct={pct} color={color} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 9 }}>
                <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(99,102,241,.10)', color: '#4f46e5' }}>{'权重 ' + (hs13Num(m.weight) || 1)}</span>
                <span style={{ ...KV_TAG, fontSize: 10 }}>{'⏱ ' + (hs13Num(m.targetMinutes) || 0) + ' 分'}</span>
                <span style={{ ...KV_TAG, fontSize: 10 }}>{'' + (hs13Num(m.targetQuestions) || 0) + ' 题'}</span>
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 7 }}>{'语料 ' + present + '/' + docs.length + ' 篇' + (exs.length ? ' · 练习 ' + exs.length + ' 套' : '')}</div>
            {cov ? <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>{'表格 ' + (hs13Num(cov.tables) || 0) + ' · 公式 ' + (hs13Num(cov.formulas) || 0) + ' · ' + hs13FmtChars(cov.chars)}</div> : null}
            {pick ? <div style={{ fontSize: 10.5, color: color, fontWeight: 700, marginTop: 7 }}>查看目录 </div> : null}
        </div>
    );
}
/* ═══════════════════ ① 体系总览 ═══════════════════ */

import { hs13Clamp01, hs13FmtChars, hs13FmtPct, hs13FmtTime, hs13Fmt2, hs13CatalogGroups, hs13ColorOf, type Hs13OverviewProps } from './huasheng13-shared.js'

export function Hs13Overview(props: Hs13OverviewProps) {
    const api = props && props.api;
    const [cat, setCat] = React.useState(null);
    const [cov, setCov] = React.useState(null);
    const [err, setErr] = React.useState('');
    /**
     * cycle-36（业务闭环修复）：错误态「服务可用时自动恢复」原先只是文案，无任何重试。
     * 这里区分两类错误，避免无意义重试：
     *   · 通道缺失（api 不是函数）→ 重试也不会变，给「去题库管理」的去路而不是假装会自动恢复；
     *   · 请求失败（网络/服务未就绪）→ 退避自动重试，恢复后收敛。
     * 重试驱动点抽成 reload 函数，useAutoRetry 到期调用它。
     */
    const [reloadTick, setReloadTick] = React.useState(0);
    const [covErr, setCovErr] = React.useState('');
    React.useEffect(() => {
        let dead = false;
        if (typeof api !== 'function') {
            setErr('学习服务通道未就绪');
            return () => { };
        }
        setErr('');
        setCat(null);
        setCov(null);
        setCovErr('');
        (async () => {
            try {
                const [c1, c2] = await Promise.all([
                    api('/huasheng13/catalog').catch(() => null),
                    api('/huasheng13/coverage').catch(() => null),
                ]);
                if (dead)
                    return;
                const primaryOk = !!c1 && typeof c1 === 'object' && !c1.error;
                setCat(primaryOk ? c1 : null);
                const covOk = !!(c2 && typeof c2 === 'object' && !c2.error)
                setCov(covOk ? c2 : null);
                if (!primaryOk) setErr(String((c1 && c1.error) || '体系目录暂时不可用'));
                else setErr('');
                if (!covOk) setCovErr(String((c2 && (c2.hint || c2.error)) || '覆盖矩阵暂时不可用'))
            }
            catch (e) {
                if (!dead)
                    setErr(String((e && (e as Error).message) || e));
            }
        })();
        return () => { dead = true; };
    }, [api, reloadTick]);
    // 通道未就绪不重试（api 引用不变，重试必然复现）；请求失败才自动恢复
    const auto = useAutoRetry(!!err && typeof api === 'function', () => setReloadTick((t: any) => t + 1));
    const covAuto = useAutoRetry(!!covErr && typeof api === 'function', () => setReloadTick((t: any) => t + 1));
    React.useEffect(() => {
      if (!err && cat) auto.reset()
    }, [err, cat, auto.reset])
    const mods = cat && Array.isArray(cat.modules) ? cat.modules : [];
    const covById: Record<string, any> = {};
    const covMods = cov && Array.isArray(cov.modules) ? cov.modules : [];
    for (const m of covMods)
        if (m && m.id)
            covById[String(m.id)] = m;
    const meta = (cat && cat.meta) || {};
    const overall = cov ? hs13Clamp01(cov.overall) : 0;
    const docCount = hs13Num(meta.docCount) || mods.reduce((a: any, m: any) => a + (Array.isArray(m.docs) ? m.docs.length : 0) + (Array.isArray(m.examples) ? m.examples.length : 0), 0);
    const available = meta.available != null ? hs13Num(meta.available) : docCount;
    const gaps = cov && Array.isArray(cov.gaps) ? cov.gaps : [];
    const pick = typeof (props && props.onPick) === 'function' ? props.onPick : null;
    return (
        <div>
            {/* ── 头部条：版本 / 语料可用性 / 索引状态（字段缺失整项不渲染）── */}
            <div style={{
                display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14,
                padding: '10px 14px', borderRadius: 12,
                background: 'linear-gradient(135deg,rgba(99,102,241,.08),rgba(20,184,166,.06))',
                border: '1px solid rgba(99,102,241,.22)',
            }}>
                <span style={{ fontWeight: 800, fontSize: 13 }}>花生十三体系方法论</span>
                {meta.version ? <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669' }}>{'v' + meta.version}</span> : null}
                <span style={{ ...KV_TAG }}>{'语料 ' + available + '/' + docCount + ' 篇'}</span>
                {meta.builtAt ? <span style={{ ...KV_TAG, fontSize: 10 }}>{'索引 ' + hs13FmtTime(meta.builtAt)}</span> : null}
                {meta.degraded ? <span style={{ ...KV_TAG, background: 'rgba(245,158,11,.14)', color: C_AMBER }}>索引降级（部分语料未命中）</span> : null}
                {meta.upstream ? <a href={String(meta.upstream)} target="_blank" rel="noreferrer noopener"
                    style={{ ...KV_BTN, marginLeft: 'auto', textDecoration: 'none', fontSize: 10.5 }}>上游语料 </a> : null}
            </div>
            {/* cycle-36：区分两类错误——通道缺失给去路，请求失败才承诺自动恢复（且真会重试） */}
            {err ? <div data-kg-hs13-err="1" style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>
                {'' + err + (typeof api === 'function'
                    ? '（已自动重试 ' + auto.retries + ' 次' + (auto.nextInSec > 0 ? '，约 ' + auto.nextInSec + ' 秒后再试' : '') + '）'
                    : '（插件通道未就绪，请稍后重新打开本页）')}
                {typeof api === 'function' ? <button style={Object.assign({}, KV_BTN, { marginLeft: 8 })} onClick={auto.retryNow}>立即重试</button> : null}
            </div> : null}
            {cov && cov.degraded ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'覆盖矩阵降级：' + String(cov.error || '索引未就绪')}</div> : null}
            {covErr ? <div data-kg-hs13-coverr="1" style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>
                {'覆盖矩阵暂不可用：' + covErr}
                <button className="kg-navbtn" type="button" style={{ marginLeft: 8 }} onClick={covAuto.retryNow}>重试</button>
            </div> : null}
            {/* ── 覆盖率环 + 量化卡 ── */}
            <Card title="体系覆盖率">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12, alignItems: 'center' }}>
                    <Hs13Donut pct={overall} size={104} color="var(--brand,#6366f1)">
                        <div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>六模块加权覆盖</div>
                            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 3 }}>{'缺口 ' + gaps.length + ' 项' + (cov && cov.expectedDims ? ' · 维度 ' + hs13Num(cov.presentDims) + '/' + hs13Num(cov.expectedDims) : '')}</div>
                        </div>
                    </Hs13Donut>
                    <Stat v={mods.length || covMods.length || 0} l="模块" color={C_BRAND} />
                    <Stat v={docCount} l="语料篇数" color="#0ea5e9" />
                    <Stat v={covMods.reduce((a: any, m: any) => a + (hs13Num(m.formulas) || 0), 0)} l="公式条目" color={C_WARN} />
                    <Stat v={covMods.reduce((a: any, m: any) => a + (hs13Num(m.tables) || 0), 0)} l="表格数" color={C_SUCCESS} />
                </div>
            </Card>
            {/* ── 六模块卡网格（auto-fit <720px 自然单列）── */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 12, marginBottom: 14 }}>
                {mods.length
                    ? mods.map((m: any, i: any) => <Hs13ModuleCard {...{ key: 'hs13mod' + i }} m={m} cov={covById[String(m.id)] || null}
                        onPick={pick ? (mm: any) => pick(mm) : null} />)
                    : <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{cat ? '目录暂无可展示的模块' : '正在读取方法论目录…'}</div>}
            </div>
            {/* ── 缺口清单（有则列，无则一句「无缺口」）── */}
            <Card title="覆盖缺口">
                {gaps.length
                    ? <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {gaps.slice(0, 24).map((g: any, i: any) => <div {...{ key: 'hs13gap' + i }}
                            style={{ fontSize: 11.5, color: 'var(--text-secondary)', padding: '5px 9px', borderRadius: 8, background: 'rgba(245,158,11,.08)' }}>
                            {'· ' + String(g.label || g.module || '模块') + '：' + String(g.detail || '')}
                        </div>)}
                    </div>
                    : covErr ? <div style={{ fontSize: 11.5, color: C_AMBER }}>覆盖矩阵暂不可用，无法判断缺口</div>
                    : cov && cov.degraded ? <div style={{ fontSize: 11.5, color: C_AMBER }}>覆盖矩阵降级，暂无法判断缺口</div>
                    : cov ? <div style={{ fontSize: 11.5, color: '#059669' }}>六模块语料维度齐全，无覆盖缺口</div>
                    : <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>覆盖矩阵加载中…</div>}
            </Card>
        </div>
    );
}
/* ═══════════════════ ② 目录浏览 ═══════════════════ */
/** 单篇全文阅读器 props（自管 fetch；key=file 由父组件控制重挂载，切换即干净重取） */
interface Hs13DocReaderProps { api?: ViewApi; file?: any }
/** 单篇全文阅读器（自管 fetch；key=file 由父组件控制重挂载，切换即干净重取） */
export function Hs13DocReader(props: Hs13DocReaderProps) {
    const api = props && props.api;
    const file = String((props && props.file) || '');
    const [doc, setDoc] = React.useState(null);
    const [err, setErr] = React.useState('');
    React.useEffect(() => {
        let dead = false;
        setDoc(null);
        setErr('');
        if (!file)
            return () => { };
        if (typeof api !== 'function') {
            setErr('学习服务通道未就绪');
            return () => { };
        }
        ;
        (async () => {
            try {
                const d = await api('/huasheng13/doc?file=' + encodeURIComponent(file));
                if (dead)
                    return;
                if (d && d.error && !d.markdown)
                    setErr(String(d.error));
                else
                    setDoc(d && typeof d === 'object' ? d : null);
            }
            catch (e) {
                if (!dead)
                    setErr(String((e && (e as Error).message) || e));
            }
        })();
        return () => { dead = true; };
    }, [api, file]);
    if (!file) {
        return <Card title="全文阅读"><div style={{ fontSize: 12, color: 'var(--text-faint)', padding: '20px 0', textAlign: 'center' }}>从左侧目录选择一篇语料</div></Card>;
    }
    if (err) {
        return <Card title={'' + file}><div style={{ fontSize: 12, color: C_AMBER }}>{'' + err}</div><div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 6 }}>请到「题库管理」安装或重装必选包 huasheng13</div></Card>;
    }
    if (!doc) {
        return <KgLoad label="读取语料…" pad={30} />;
    }
    const markdown = String(doc.markdown || '');
    return (
        <div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 800, fontSize: 14 }}>{String(doc.title || file)}</span>
                {doc.weight != null ? <span style={{ ...KV_TAG, background: 'rgba(245,158,11,.12)', color: C_AMBER }}>{'密度 ' + hs13Fmt2(doc.weight)}</span> : null}
                <span style={{ ...KV_TAG, fontSize: 10 }}>{hs13FmtChars(doc.chars)}</span>
                <span style={{ ...KV_TAG, fontSize: 10 }}>{'表 ' + (hs13Num(doc.tables) || 0)}</span>
                <span style={{ ...KV_TAG, fontSize: 10 }}>{'式 ' + (hs13Num(doc.formulas) || 0)}</span>
                {doc.sectionCount ? <span style={{ ...KV_TAG, fontSize: 10 }}>{'节 ' + hs13Num(doc.sectionCount)}</span> : null}
                <span style={{ fontSize: 10, color: 'var(--text-faint)', marginLeft: 'auto' }}>{String(doc.file || file)}</span>
            </div>
            <div style={{
                background: 'var(--surface-card,#fff)', border: '1px solid rgba(148,163,184,.2)',
                borderRadius: 12, padding: '6px 16px 16px', maxHeight: '62vh', overflowY: 'auto',
            }}><Hs13Markdown src={markdown} /></div>
        </div>
    );
}
/** 目录浏览分区 props（initial* 供跨分区跳转注入） */
interface Hs13CatalogProps { api?: ViewApi; initialModule?: any; initialFile?: any }
export function Hs13Catalog(props: Hs13CatalogProps) {
    const api = props && props.api;
    const [cat, setCat] = React.useState(null);
    const [err, setErr] = React.useState('');
    const [modId, setModId] = React.useState(String((props && props.initialModule) || ''));
    const [file, setFile] = React.useState(String((props && props.initialFile) || ''));
    // cycle-36：与上方同因——「服务可用时自动恢复」此前无实现，加 reloadTick 驱动真实重试
    const [reloadTick2, setReloadTick2] = React.useState(0);
    React.useEffect(() => {
        let dead = false;
        if (typeof api !== 'function') {
            setErr('学习服务通道未就绪');
            return () => { };
        }
        ;
        (async () => {
            try {
                // 重试请求进行中先进入加载态：旧错误与旧目录不能同时冒充当前结果或清零退避。
                setErr('');
                setCat(null);
                const c = await api('/huasheng13/catalog');
                if (!dead) {
                    if (c && typeof c === 'object' && !c.error) { setCat(c); setErr(''); }
                    else { setCat(null); setErr(String((c && c.error) || '体系目录暂时不可用')); }
                }
            }
            catch (e) {
                if (!dead)
                    setErr(String((e && (e as Error).message) || e));
            }
        })();
        return () => { dead = true; };
    }, [api, reloadTick2]);
    const auto2 = useAutoRetry(!!err && typeof api === 'function', () => setReloadTick2((t: any) => t + 1));
    React.useEffect(() => {
      if (!err && cat) auto2.reset()
    }, [err, cat, auto2.reset])
    const groups = hs13CatalogGroups(cat);
    const cur = groups.find((g) => g.id === modId) || groups[0] || null;
    const docs = cur ? cur.docs : [];
    const sel = file || (docs[0] ? docs[0].file : '');
    const pickDoc = (f: any) => setFile(f);
    /** 左栏：模块胶囊 + 当前模块文档列表 */
    const left = (
        <div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
                {groups.length
                    ? groups.map((g) => <button {...{ key: 'hs13g' + g.id }}
                        style={{
                            ...KV_BTN, border: 0, padding: '5px 10px', fontSize: 11.5, fontWeight: 700, borderRadius: 8,
                            ...(cur && cur.id === g.id ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' } : {}),
                        }}
                        onClick={() => { setModId(g.id); setFile(''); }}>{isKgIconName(g.icon) ? <KgIcon name={g.icon} decorative={true} /> : null} {g.label}</button>)
                    : <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{cat ? '目录暂缺' : '读取目录…'}</span>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {docs.length
                    ? docs.map((d: any) => {
                        const on = d.file === sel;
                        return (
                            <div {...{ key: 'hs13d' + d.file }}
                                style={{
                                    padding: '8px 10px', borderRadius: 9, cursor: 'pointer',
                                    border: '1px solid ' + (on ? hs13ColorOf(cur) : 'rgba(148,163,184,.22)'),
                                    background: on ? 'rgba(99,102,241,.07)' : 'transparent',
                                }}
                                onClick={() => pickDoc(d.file)}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                    <span style={{ fontSize: 11.5, fontWeight: 700, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.title}</span>
                                    {d.kind === 'example' ? <span style={{ ...KV_TAG, fontSize: 9, padding: '1px 6px', background: 'rgba(16,185,129,.12)', color: '#059669' }}>练习</span> : null}
                                </div>
                                {d.desc ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 3, lineHeight: 1.55 }}>{d.desc}</div> : null}
                                <div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 3 }}>{[hs13FmtChars(d.chars), d.tables != null ? '表 ' + hs13Num(d.tables) : '', d.formulas != null ? '式 ' + hs13Num(d.formulas) : ''].filter(Boolean).join(' · ')}</div>
                            </div>
                        );
                    })
                    : <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>该分组暂无文档</div>}
            </div>
        </div>
    );
    /** 右栏：全文（key 含 file 切文档即重挂载重新取数，父 hook 链恒定） */
    const right = <div><Hs13DocReader {...{ key: 'hs13doc-' + sel }} api={api} file={sel} /></div>;
    return (
        <div>
            {err ? <div data-kg-hs13-err="2" style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>
                {'' + err + (typeof api === 'function'
                    ? '（已自动重试 ' + auto2.retries + ' 次' + (auto2.nextInSec > 0 ? '，约 ' + auto2.nextInSec + ' 秒后再试' : '') + '）'
                    : '（插件通道未就绪，请稍后重新打开本页）')}
                {typeof api === 'function' ? <button style={Object.assign({}, KV_BTN, { marginLeft: 8 })} onClick={auto2.retryNow}>立即重试</button> : null}
            </div> : null}
            {/* 两栏：auto-fit 280px <720px 单列堆叠，>=720px 并排两栏（无需 JS 媒体查询） */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 14, alignItems: 'start' }}>{left}{right}</div>
        </div>
    );
}
/* ═══════════════════ ③ 检索 ═══════════════════ */
/** 检索分区 props */
