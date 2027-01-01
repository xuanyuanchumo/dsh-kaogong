/**
 * views/huasheng13-practice.tsx —— 花生十三：配套练习 / 白盒链路 / 键值行
 *
 * 从 `huasheng13-view.tsx` 按 tab 职责外提（原 609–1029 行，共 421 行）。
 *
 * ── 为什么练习与 trace 同文件 ──
 *   两者共享「端点调用 + 自评记录」这条观测链：练习页的自评结果会出现在 trace
 *   的链路计数里（同一 wsKey 分槽）。分居两文件会让「练习做完但 trace 看不到」
 *   这类口径问题无人能一眼核对。
 *
 * ── 纪律（继承主视图头注释）──
 *   · 顶层名全部 Hs13 / hs13 前缀（单 combo 单一作用域，撞名即重复声明 SyntaxError）；
 *   · 子视图一律真组件挂载，禁止把含 hook 的函数当普通函数直调（R9 = 宿主白屏）；
 *   · 接口字段全可选，缺失即卡片级降级；**绝不输出 role="alert"**。
 */
import { C_AMBER, C_BRAND, C_DANGER, C_SUCCESS, C_WARN } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
import { React, Stat, Bar, Card, KV_TAG, KV_BTN, OptionRow, KgLoad } from '../ui-kit.js'
import { hs13Num, Hs13Markdown } from './huasheng13-md.js'
import { hs13ColorOf, hs13AnswerKey, hs13CanAutoGrade, hs13FmtTime, hs13FmtPct, hs13Fmt2, hs13Clamp01, HS13_EP_LABEL } from './huasheng13-shared.js'

interface Hs13PracticeProps { api?: ViewApi; initialFile?: any }
export function Hs13Practice(props: Hs13PracticeProps) {
    const api = props && props.api;
    const [files, setFiles] = React.useState([]);
    const [file, setFile] = React.useState(String((props && props.initialFile) || 'ziliao-lianxi'));
    const [data, setData] = React.useState(null);
    const [err, setErr] = React.useState('');
    const [idx, setIdx] = React.useState(0);
    const [marks, setMarks] = React.useState({});
    const [nonce, setNonce] = React.useState(0);
    const [filesErr, setFilesErr] = React.useState('');
    const [filesNonce, setFilesNonce] = React.useState(0);
    // 练习文件清单：六模块 examples + 顶层 examples（字段缺失则清单为空，不影响主流程）
    React.useEffect(() => {
        let dead = false;
        setFilesErr('');
        if (typeof api !== 'function')
            return () => { };
        (async () => {
            try {
                const c = await api('/huasheng13/catalog');
                if (dead)
                    return;
                if (c && c.error) {
                    setFiles([]);
                    setFilesErr(String(c.hint || c.error));
                    return;
                }
                const list: any[] = [];
                const mods = c && Array.isArray(c.modules) ? c.modules : [];
                for (const m of mods) {
                    for (const e of (Array.isArray(m.examples) ? m.examples : [])) {
                        if (e && e.file)
                            list.push({ file: String(e.file), title: String(e.title || e.file), label: (m.label || '') + ' · ' + String(e.title || e.file), color: hs13ColorOf(m) });
                    }
                }
                for (const e of (c && Array.isArray(c.examples) ? c.examples : [])) {
                    if (e && e.file)
                        list.push({ file: String(e.file), title: String(e.title || e.file), label: '真题 · ' + String(e.title || e.file), color: C_SUCCESS });
                }
                setFiles(list);
                setFilesErr('');
                if (list.length) {
                    setFile((prev: any) => (list.some((x) => x.file === prev) ? prev : list[0].file));
                }
            }
            catch (e) {
                if (!dead) {
                    setFiles([]);
                    setFilesErr(String((e && (e as Error).message) || e || '方法论文档清单加载失败'));
                }
            }
        })();
        return () => { dead = true; };
    }, [api, filesNonce]);
    // 抽题：file / nonce（重抽）变化即重取；n=20 一次取足，前端分页
    React.useEffect(() => {
        let dead = false;
        setData(null);
        setErr('');
        setIdx(0);
        if (!file)
            return () => { };
        if (typeof api !== 'function') {
            setErr('学习服务通道未就绪');
            return () => { };
        }
        ;
        (async () => {
            try {
                const d = await api('/huasheng13/practice?file=' + encodeURIComponent(file) + '&n=20');
                if (dead)
                    return;
                setData(d && typeof d === 'object' ? d : null);
            }
            catch (e) {
                if (!dead)
                    setErr(String((e && (e as Error).message) || e));
            }
        })();
        return () => { dead = true; };
    }, [api, file, nonce]);
    const items = data && Array.isArray(data.items) ? data.items : [];
    const cur = items.length ? items[Math.min(idx, items.length - 1)] : null;
    const mk = cur ? String(cur.index) : '';
    const st = (mk && marks[mk]) || {};
    const answerKey = cur ? hs13AnswerKey(cur.answer) : '';
    // answerIsLetter 分支判据：只有「标注可判 + 有字母答案 + 选项非空」才走自动判分
    const canAuto = hs13CanAutoGrade(cur);
    const optCount = cur && Array.isArray(cur.options) ? cur.options.length : 0;
    const revealed = !!st.revealed;
    const selfMark = st.self === 'right' || st.self === 'wrong' ? st.self : '';
    const showVerdict = canAuto ? revealed : !!selfMark;
    const isRight = canAuto ? (revealed && !!st.chosen && st.chosen === answerKey) : selfMark === 'right';
    const patchMark = (k: any, patch: any) => setMarks((prev: any) => {
        if (!k)
            return prev;
        const next = Object.assign({}, prev);
        next[k] = Object.assign({}, prev[k] || {}, patch);
        return next;
    });
    // 本地统计（判分完全离线：不改服务端状态，不做 SRS 回写）
    let answered = 0;
    let correct = 0;
    for (const k of Object.keys(marks)) {
        const it = items.find((x: any) => String(x.index) === k);
        if (!it)
            continue;
        const m = marks[k] || {};
        if (hs13CanAutoGrade(it)) {
            if (m.revealed && m.chosen) {
                answered++;
                if (String(m.chosen) === hs13AnswerKey(it.answer))
                    correct++;
            }
        }
        else if (m.self === 'right' || m.self === 'wrong') {
            answered++;
            if (m.self === 'right')
                correct++;
        }
    }
    const pickFileChip = (f: any) => { setFile(f); setMarks({}); };
    /* ── 选项区：自动判分分支用可点击 OptionRow；否则只读参考列表 ── */
    const optionRows = optCount
        ? cur.options.map((o: any) => {
            const key = String(o && o.key != null ? o.key : '');
            const text = String(o && o.text != null ? o.text : '');
            // 自动判分分支的状态着色；只读分支统一 idle（不可点）
            let state = 'idle';
            if (canAuto) {
                if (revealed && key === answerKey)
                    state = 'right';
                else if (revealed && key === st.chosen)
                    state = 'wrong';
                else if (!revealed && key === st.chosen)
                    state = 'chosen';
            }
            return <OptionRow {...{ key: 'hs13opt-' + key }}
                label={key || '?'} text={text} state={state}
                disabled={!canAuto || revealed}
                onClick={() => patchMark(mk, { chosen: key })} />;
        })
        : null;
    return (
        <div>
            {/* ── 练习集选择（胶囊）── */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
                <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>练习集：</span>
                {files.length
                    ? files.map((f: any) => <button {...{ key: 'hs13pf' + f.file }}
                        style={{
                            ...KV_BTN, borderRadius: 20, padding: '2px 11px', fontSize: 11,
                            ...(f.file === file ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', border: 0 } : {}),
                        }}
                        onClick={() => pickFileChip(f.file)}>{f.label || f.title}</button>)
                    : filesErr
                        ? <span data-kg-hs13-files-err="1" style={{ fontSize: 11.5, color: C_AMBER }}>
                            {'练习清单加载失败：' + filesErr}
                            <button type="button" style={{ ...KV_BTN, marginLeft: 6, padding: '2px 8px', fontSize: 10.5 }}
                                onClick={() => setFilesNonce((n: any) => n + 1)}>重试</button>
                        </span>
                        : <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>练习清单读取中…</span>}
                <button style={{ ...KV_BTN, marginLeft: 'auto', fontSize: 11 }}
                    onClick={() => { setMarks({}); setNonce((n: any) => n + 1); }}>重新抽题</button>
            </div>
            {err ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'' + err}</div> : null}
            {data && data.degraded ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'' + String(data.error || '语料缺失，练习不可用')}</div> : null}
            {data && data.note ? <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10 }}>{'ℹ ' + String(data.note)}</div> : null}
            {!items.length && !err && data
                ? <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '14px 0' }}>该语料没有可抽取的练习题，试试其他练习集。</div>
                : null}
            {!data && !err ? <KgLoad label="抽取练习题…" pad={26} /> : null}
            {cur ? <Card title={'' + String(cur.title || '练习 ' + (idx + 1))}>
                {/* 题头元信息 */}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 9 }}>
                    <span style={{ ...KV_TAG, fontSize: 10 }}>{'第 ' + (idx + 1) + ' / ' + items.length + ' 题'}</span>
                    {cur.category ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(14,165,233,.12)', color: '#0369a1' }}>{String(cur.category)}</span> : null}
                    {canAuto
                        ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(16,185,129,.12)', color: '#059669' }}>可自动判分</span>
                        : <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(245,158,11,.14)', color: C_AMBER }}>自评题（无字母答案）</span>}
                    <span style={{ fontSize: 10, color: 'var(--text-faint)', marginLeft: 'auto' }}>{'已答 ' + answered + ' · 正确 ' + correct}</span>
                </div>
                {/* 题干（材料/问题，markdown 渲染） */}
                <div style={{ fontSize: 13, lineHeight: 1.85 }}><Hs13Markdown src={String(cur.stem || '')} /></div>
                {/* ── 选项：有选项才渲染；canAuto 时可点，否则只读参考 ── */}
                {optCount
                    ? <div style={{ marginTop: 10 }}>{optionRows}{!canAuto ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 6 }}>（本题选项仅供参考：服务端未提供可判分的字母答案，请直接「查看解析」后自评）</div> : null}</div>
                    : <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 8 }}>（本题为主观/无选项题，直接展开解析后自评）</div>}
                {/* ── 操作区：两条互斥路径 ── */}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12, alignItems: 'center' }}>
                    {canAuto
                        // ① 自动判分：提交判分（选了才可点）已判分后显示下一题
                        ? (revealed
                            ? <span style={{ fontSize: 12, fontWeight: 800, color: isRight ? '#059669' : '#dc2626' }}>{isRight ? '回答正确' : '回答错误（正确答案 ' + (answerKey || '—') + '）'}</span>
                            : <button style={{ ...KV_BTN, padding: '7px 16px', fontWeight: 700, ...(st.chosen ? { borderColor: C_BRAND, color: '#4f46e5' } : {}) }}
                                onClick={() => { if (st.chosen)
                                    patchMark(mk, { revealed: true }); }}>{st.chosen ? '提交判分' : '请先选择一项'}</button>)
                        // ② 自评路径：查看解析 / 我答对了 / 我没答对（绝不渲染空壳选择题）
                        : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                            <button style={{ ...KV_BTN, padding: '7px 14px', fontWeight: 700 }}
                                onClick={() => patchMark(mk, { revealed: !revealed })}>{revealed ? '收起解析' : '查看解析'}</button>
                            <button style={{ ...KV_BTN, padding: '7px 14px', fontWeight: 700, ...(selfMark === 'right' ? { borderColor: C_SUCCESS, color: '#059669', background: 'rgba(16,185,129,.09)' } : {}) }}
                                onClick={() => patchMark(mk, { self: 'right', revealed: true })}>我答对了</button>
                            <button style={{ ...KV_BTN, padding: '7px 14px', fontWeight: 700, ...(selfMark === 'wrong' ? { borderColor: C_DANGER, color: '#dc2626', background: 'rgba(239,68,68,.08)' } : {}) }}
                                onClick={() => patchMark(mk, { self: 'wrong', revealed: true })}>我没答对</button>
                            {selfMark ? <span style={{ fontSize: 11.5, fontWeight: 700, color: selfMark === 'right' ? '#059669' : '#dc2626' }}>{selfMark === 'right' ? '已记为答对' : '已记为答错'}</span> : null}
                        </div>}
                    {/* 翻页 */}
                    <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                        <button style={{ ...KV_BTN, fontSize: 11 }}
                            onClick={() => setIdx((n: any) => Math.max(0, n - 1))}>上一题</button>
                        <button style={{ ...KV_BTN, fontSize: 11 }}
                            onClick={() => setIdx((n: any) => Math.min(items.length - 1, n + 1))}>下一题 </button>
                    </span>
                </div>
                {/* ── 判分后：解析 + 易错点（纯展示，无 alert 角色）── */}
                {showVerdict ? <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed rgba(148,163,184,.35)' }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
                        <span style={{ fontSize: 11.5, fontWeight: 800, color: '#4f46e5' }}>解析</span>
                        {/* 答案原文：非字母形态也如实展示（它是解析结论，不是判分依据） */}
                        {String(cur.answer || '')
                            ? <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(99,102,241,.10)', color: 'var(--text-brand,#4338ca)' }}>{'答案：' + String(cur.answer)}</span>
                            : <span style={{ ...KV_TAG, fontSize: 10 }}>无标准答案</span>}
                    </div>
                    {cur.analysis
                        ? <Hs13Markdown src={String(cur.analysis)} />
                        : <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>（该题未附解析正文）</div>}
                    {cur.pitfalls ? <div style={{ marginTop: 8, padding: '8px 11px', borderRadius: 9, background: 'rgba(239,68,68,.06)', borderLeft: '3px solid rgba(239,68,68,.5)' }}>
                        <div style={{ fontSize: 11, fontWeight: 800, color: '#dc2626', marginBottom: 3 }}>易错点</div>
                        <div style={{ fontSize: 11.5, lineHeight: 1.75, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>{String(cur.pitfalls)}</div>
                    </div> : null}
                </div> : null}
            </Card> : null}
        </div>
    );
}
/* ═══════════════════ ⑤ 白盒链路 ═══════════════════ */
/** 白盒链路分区 props */
interface Hs13TraceProps { api?: ViewApi, onGo?: (v: string, params?: any) => void }
export function Hs13Trace(props: Hs13TraceProps) {
    const api = props && props.api;
    const [tr, setTr] = React.useState(null);
    const [err, setErr] = React.useState('');
    const [nonce, setNonce] = React.useState(0);
    React.useEffect(() => {
        let dead = false;
        if (typeof api !== 'function') {
            setErr('学习服务通道未就绪');
            return () => { };
        }
        ;
        (async () => {
            try {
                const d: any = await api('/huasheng13/trace');
                if (dead)
                    return;
                if (d && d.error) {
                    setTr(null)
                    setErr(String(d.hint || d.error))
                    return
                }
                setTr(d && typeof d === 'object' ? d : null);
                setErr('');
            }
            catch (e) {
                if (!dead)
                    setErr(String((e && (e as Error).message) || e));
            }
        })();
        return () => { dead = true; };
    }, [api, nonce]);
    const eps = (tr && tr.endpoints && typeof tr.endpoints === 'object') ? tr.endpoints : {};
    const epRows = Object.keys(eps).map((p) => ({
        path: p,
        label: (HS13_EP_LABEL as Record<string, any>)[p] || p,
        hits: hs13Num(eps[p] && eps[p].hits),
        p50: hs13Num(eps[p] && eps[p].p50),
        p95: hs13Num(eps[p] && eps[p].p95),
        lastAt: hs13Num(eps[p] && eps[p].lastAt),
        samples: hs13Num(eps[p] && eps[p].samples),
    }));
    const maxHits = epRows.reduce((a, r) => Math.max(a, r.hits), 0);
    const totalHits = epRows.reduce((a, r) => a + r.hits, 0);
    const worstP95 = epRows.reduce((a, r) => Math.max(a, r.p95), 0);
    const s = (tr && tr.searches) || {};
    const reads = (tr && tr.docs && tr.docs.reads) || {};
    const recent = tr && Array.isArray(tr.recent) ? tr.recent : [];
    const decl = (tr && tr.declaration) || {};
    const corpus = (tr && tr.corpus) || {};
    const ring = (tr && tr.ring) || {};
    const frozenRows = epRows.slice().sort((a, b) => b.hits - a.hits);
    return (
        <div>
            {/* 刷新条 */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>本域调用计数（按工作区分槽隔离，?ws= 互不污染）</span>
                <button style={{ ...KV_BTN, padding: '4px 12px', fontWeight: 700 }}
                    onClick={() => setNonce((n: any) => n + 1)}>刷新</button>
                {tr && tr.at ? <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>{'采样 ' + hs13FmtTime(tr.at)}</span> : null}
            </div>
            {err ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'' + err}</div> : null}
            {err && typeof api === 'function' ? <button className="kg-navbtn" type="button" onClick={() => setNonce((n: any) => n + 1)}>重试</button> : null}
            {tr && (tr as any).degraded ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'链路追踪降级：' + String((tr as any).error || '索引未就绪')}</div> : null}
            {!tr && !err ? <KgLoad label="读取链路追踪…" pad={26} /> : null}
            {/* 量化卡 */}
            {tr ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 10, marginBottom: 14 }}>
                <Stat v={totalHits} l="端点总命中" color={C_BRAND} />
                <Stat v={hs13FmtPct(s.hitRate)} l="检索命中率" color={hs13Num(s.hitRate) >= 0.5 ? C_SUCCESS : C_WARN} />
                <Stat v={hs13Num(s.total)} l="检索次数" color="#0ea5e9" />
                <Stat v={hs13Fmt2(worstP95)} l="最差 p95 (ms)" color={worstP95 > 200 ? C_DANGER : C_SUCCESS} />
                <Stat v={hs13Num(tr.docs && tr.docs.distinct)} l="被读语料" color="#8b5cf6" />
            </div> : null}
            {/* 端点表（命中 / p50 / p95 / 最近调用） */}
            {tr ? <Card title="端点命中与延迟">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    {epRows.map((r) => <div {...{ key: 'hs13ep' + r.path }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
                            <span style={{ fontWeight: 700, minWidth: 86 }}>{r.label}</span>
                            <span style={{ ...KV_TAG, fontSize: 9.5 }}>{'p50 ' + hs13Fmt2(r.p50)}</span>
                            <span style={{ ...KV_TAG, fontSize: 9.5, background: r.p95 > 200 ? 'rgba(239,68,68,.12)' : 'rgba(148,163,184,.15)', color: r.p95 > 200 ? '#dc2626' : 'var(--text-muted)' }}>{'p95 ' + hs13Fmt2(r.p95)}</span>
                            <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>{'末次 ' + hs13FmtTime(r.lastAt)}</span>
                            <span style={{ marginLeft: 'auto', fontWeight: 800, color: r.hits ? '#4f46e5' : '#cbd5e1' }}>{String(r.hits)}</span>
                        </div>
                        <div style={{ marginTop: 4 }}><Bar pct={maxHits ? (r.hits / maxHits) * 100 : 0} color={r.hits ? C_BRAND : 'rgba(148,163,184,.35)'} /></div>
                        <div style={{ fontSize: 9.5, color: 'var(--text-secondary)', marginTop: 2 }}>{r.path}</div>
                    </div>)}
                </div>
            </Card> : null}
            {/* 检索与语料 */}
            {tr ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 14, alignItems: 'start' }}>
                <Card title="检索统计">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5 }}>
                        {hs13Kv('总检索', hs13Num(s.total))}
                        {hs13Kv('命中 / 未命中', hs13Num(s.hit) + ' / ' + hs13Num(s.miss))}
                        {hs13Kv('空查询', hs13Num(s.empty) + '（不计入命中率分母）')}
                        {hs13Kv('命中率', hs13FmtPct(s.hitRate))}
                    </div>
                    <div style={{ marginTop: 10 }}><Bar pct={hs13Clamp01(s.hitRate) * 100} color={C_SUCCESS} /></div>
                </Card>
                <Card title="语料读取分布">
                    {Object.keys(reads).length
                        ? <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                            {Object.keys(reads).slice(0, 12).map((f) => <div {...{ key: 'hs13rd' + f }} style={{ display: 'flex', gap: 8 }}>
                                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>{f}</span>
                                <span style={{ fontWeight: 700, color: '#4f46e5' }}>{String(hs13Num(reads[f]))}</span>
                            </div>)}
                        </div>
                        : <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>本次尚无单篇全文读取记录（进「目录浏览」点一篇即可产生）</div>}
                    <div style={{ marginTop: 10, fontSize: 10.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>{'索引源 ' + String(corpus.source || 'none') + ' · 构建 ' + hs13Fmt2(corpus.buildMs) + ' ms'
                        + (corpus.snapshotPresent ? ' · 快照已落盘' : ' · 无快照')
                        + (corpus.degraded ? ' · 降级' : '')}</div>
                    {/* cycle-30（T-031 清偿）：语料更新提示——版本/更新时间 + 跳题库管理入口（不重复造安装器） */}
                    {corpus.updateHint ? <div style={{ marginTop: 6, fontSize: 10.5, lineHeight: 1.7, color: corpus.updateHint.stale ? C_AMBER : 'var(--text-faint)' }}>
                        {'语料版本：最后变更 ' + String(corpus.updateHint.lastChangedAt || '—') + '（' + (corpus.updateHint.lastChangedDaysAgo || 0) + ' 天前）'}
                        {corpus.updateHint.stale ? ' · 超过 30 天未更新' : ''}
                        {typeof props.onGo === 'function' ? <button type="button" style={{ ...KV_BTN, marginLeft: 6, padding: '2px 8px', fontSize: 10.5, color: '#4f46e5', fontWeight: 700 }}
                            onClick={() => props.onGo!('repos', {})}
                            title="打开题库管理检查语料更新（pull 即可，fixtureHash 自动失效快照）">{'去题库管理更新'}</button> : null}
                    </div> : null}
                </Card>
            </div> : null}
            {/* 声明对账（白盒假阳性守卫） */}
            {tr && decl.endpoints ? <Card title="声明对账（路由 / CAPABILITIES.endpoints）">
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                    <span style={{
                        ...KV_TAG, fontSize: 10,
                        background: decl.allDeclared ? 'rgba(16,185,129,.12)' : 'rgba(239,68,68,.12)',
                        color: decl.allDeclared ? '#059669' : '#dc2626',
                    }}>{decl.allDeclared ? '六端点全部已声明' : '存在未声明端点'}</span>
                    <span style={{ ...KV_TAG, fontSize: 10 }}>{'声明总数 ' + hs13Num(decl.declaredTotal)}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {/**
                     * cycle-75 BL-UI-23：此处原为 `{d.declared ? '✅' : '❌'}`，emoji 清理后
                     * 两个分支都清成空串 → 每个端点行只剩路径文本，**声明/未声明状态彻底消失**
                     * （而上方汇总行还在说「存在未声明端点」，用户却看不到是哪几条）。
                     * 改为 SVG 状态点：已声明=实心绿，未声明=空心红（形状+颜色双编码，色盲可辨）。
                     */}
                    {(Array.isArray(decl.endpoints) ? decl.endpoints : []).map((d: any, i: any) => <div {...{ key: 'hs13dc' + i }} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span aria-hidden="true" style={{
                        display: 'inline-block', width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                        background: d && d.declared ? 'currentColor' : 'transparent',
                        border: d && d.declared ? 'none' : '1.5px solid currentColor',
                        color: d && d.declared ? '#059669' : '#dc2626',
                      }} />
                      <span>{String((d && d.path) || '')}</span>
                      <span style={{ fontSize: 9.5, color: d && d.declared ? '#059669' : '#dc2626' }}>{d && d.declared ? '已声明' : '未声明'}</span>
                    </div>)}
                </div>
            </Card> : null}
            {/* 最近调用流 */}
            {tr ? <Card title={'最近调用流（环形缓冲尾部 ' + recent.length + ' 条）'}>
                {recent.length
                    ? <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 260, overflowY: 'auto' }}>
                        {recent.slice().reverse().map((ev: any, i: any) => <div {...{ key: 'hs13ev' + i }}
                            style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 10.5, padding: '3px 7px', borderRadius: 7, background: i % 2 ? 'transparent' : 'rgba(148,163,184,.06)' }}>
                            <span style={{ color: 'var(--text-faint)', fontFamily: 'ui-monospace,Consolas,monospace', flexShrink: 0 }}>{hs13FmtTime(ev && ev.at)}</span>
                            <span style={{ ...KV_TAG, fontSize: 9, padding: '0 6px', background: 'rgba(99,102,241,.10)', color: '#4f46e5', flexShrink: 0 }}>{String((ev && ev.kind) || '—')}</span>
                            <span style={{ flex: 1, minWidth: 0, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String((ev && ev.detail) || '')}>{String((ev && ev.detail) || '')}</span>
                            {hs13Num(ev && ev.ms) ? <span style={{ color: 'var(--text-faint)', flexShrink: 0 }}>{hs13Fmt2(ev.ms) + 'ms'}</span> : null}
                        </div>)}
                    </div>
                    : <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>暂无调用记录（在上方四个分区各点一次即可产生链路事件）</div>}
                <div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 8 }}>{'环形缓冲：事件 ' + hs13Num(ring.recentLen) + '/' + hs13Num(ring.recentCap)
                    + ' · 延迟样本上限 ' + hs13Num(ring.latCap)
                    + ' · 工作区槽位 ' + hs13Num(ring.slots) + '/' + hs13Num(ring.slotsCap)}</div>
            </Card> : null}
            {/* 最高频端点简表（warn 冻结：帮助定位「哪个端点最热」） */}
            {tr && frozenRows.length && maxHits > 0 ? <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 4 }}>{'最热端点：' + frozenRows[0].label + '（' + frozenRows[0].hits + ' 次，点击上方「刷新」可更新计数）'}</div> : null}
        </div>
    );
}
/** trace 用的键值行（纯函数式小工具，无 hook） */
export function hs13Kv(k: any, v: any) {
    return (
        <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
            <span style={{ color: 'var(--text-muted)', minWidth: 96 }}>{String(k)}</span>
            <span style={{ fontWeight: 700, color: 'var(--text-primary,#0f172a)' }}>{String(v)}</span>
        </div>
    );
}
/* ═══════════════════ 主视图 ═══════════════════ */
/**
 * 花生十三体系主视图（左栏「考公学习」面板的一级视图，id = 'huasheng13'）。
 *
 * 分区采用「懒挂载 + 常驻 + display:none 隐藏」模式（与专题枢纽同构）：
 * 首次进入某分区才挂载，切走不卸载 状态不丢、不重复请求；父组件 hook 数恒定。
 * 带 data-kg-hs13-tab 锚点供测试定位（分区是组件内 tab，非路由）。
 */
/** NativeHuasheng13View props（initialSection 供宿主路由注入口） */
    /**
     * BL-UI-19：补 `onGo`。
     *
     * 收敛前接口没有这个字段，而函数体里**已经在调用** `props.onGo('repos', {})`
     * （语料未安装 / 超 30 天未更新时的「去题库管理更新」按钮）。因为 `props` 是 any 形态的
     * 逐字段读取 + `try/catch` 包裹，这个死链**静默无反应**——用户点了没反应，控制台也没报错。
     * 这是 C32「降级≠死路」被违反的隐蔽形态：降级提示给了，去路是假的。
     */
