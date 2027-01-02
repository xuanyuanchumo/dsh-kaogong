/**
 * huasheng13-view.ts — 花生十三体系方法论消费端视图（cycle-18 · D3）
 *
 * 数据源：/api/huasheng13/{catalog,doc,search,coverage,practice,trace} 六个端点
 * （语料由「📦 题库管理」安装到数据根）。本文件只**消费**端点，不新增任何端点，
 * 也绝不 import obs-view 内部函数（视觉语言对齐但不耦合，避免模块拓扑耦合）。
 *
 * 五分区：
 *   ① 🧭 体系总览  六模块卡（图标/权重/目标用时/题量）+ 覆盖率环形进度 + 缺口清单
 *   ② 📚 目录浏览  模块 → 文档两栏；右手零依赖手写 markdown 渲染（标题/表格/代码/列表/引用/图片）
 *   ③ 🔍 检索      BM25 结果列表 + 命中高亮 + took 毫秒 + 相关性置信度
 *   ④ ✏️ 配套练习  抽题 → 作答 → 本地判分（answerIsLetter 分支，见下方说明）
 *   ⑤ 📡 白盒链路  trace 端点：命中数 / p50 / p95 / 检索命中率 / 最近调用流
 *
 * ## answerIsLetter 分支（关键，勿简化）
 * 服务端 practice 返回的题目里，只有字母形态答案（A-D）才可自动判分。
 * `answerIsLetter:false` 的题（数量关系全部、申论全部、判断推理部分）**没有**
 * 可自动比对的字母答案——此时：
 *   · 绝不渲染「0 个选项的空壳选择题」；
 *   · 选项存在时以**只读参考列表**呈现并标注「仅供对照」；
 *   · 只提供「查看解析」+ 自评（我答对了 / 我没答对）两条路径，本地记录自评结果。
 * 判据见 hs13AnswerKey / canAuto 表达式（见 Hs13Practice 内注释）。
 *
 * ## 硬性纪律（本项目历史事故沉淀）
 *  ① 单 combo 作用域：本模块**全部**顶层标识符带 hs13 / Hs13 前缀（教训⑨：撞名即重复声明 SyntaxError）。
 *  ② 子视图一律 `(Comp, props)` 真组件挂载，禁止把含 hook 的函数当普通函数直调（R9 = 宿主 GUI 白屏）。
 *  ③ 事件一律 onClick 驼峰（R6：小写 onclick 被 React 静默吞掉）。
 *  ④ 所有接口字段视为可选，缺失即卡片级降级；**绝不输出 role="alert"**（render 测试全量断言）。
 *  ⑤ 零依赖：markdown 手写渲染，不引任何 markdown 库。
 *  ⑥ 配色只用既有 CSS 变量 + 接口返回的模块 color，不硬编码新色板。
 *  ⑦ 响应式：卡片网格 repeat(auto-fit,minmax(...)) 自适应（<720px 自然单列，>=720px 两栏）。
 */
import { React, KV_TAG, KV_BTN } from '../ui-kit.js';
import { useKgSearchSlot } from '../hooks/index.js'
import { C_AMBER, C_BRAND } from '../components/primitives/ui-tokens.js'
import type { ViewApi } from '../ui-kit.js'
// 常量与纯辅助、练习/链路 tab 按职责外提（本族统一 hs13/Hs13 前缀）
import { hs13Num, Hs13Snippet } from './huasheng13-md.js'
import { HS13_SECTIONS, HS13_QUICK_SEARCH, hs13FmtPct, hs13Fmt2 } from './huasheng13-shared.js'
import { Hs13Overview, Hs13DocReader, Hs13Catalog } from './huasheng13-catalog.js'
import { Hs13Practice, Hs13Trace } from './huasheng13-practice.js'
import type { NativeHuasheng13ViewProps } from './huasheng13-shared.js'
/** 体系总览分区 props（api：学习服务通道；onPick：点模块卡跳目录浏览） */
interface Hs13SearchProps { api?: ViewApi }
function Hs13Search(props: Hs13SearchProps) {
    const api = props && props.api;
    const [q, setQ] = React.useState('');
    const [res, setRes] = React.useState(null);
    const [busy, setBusy] = React.useState(false);
    const [err, setErr] = React.useState('');
    const [openFile, setOpenFile] = React.useState('');
    const searchSlot = useKgSearchSlot();
    const run = async (text: any) => {
        const query = String(text == null ? '' : text).trim();
        searchSlot.cancel()
        setOpenFile('');
        setErr('');
        if (!query) {
            setRes(null);
            return;
        }
        if (typeof api !== 'function') {
            setErr('学习服务通道未就绪');
            return;
        }
        const req = searchSlot.begin()
        setBusy(true);
        try {
            const d: any = await api('/huasheng13/search?q=' + encodeURIComponent(query) + '&limit=10', { signal: req.signal });
            if (!req.live()) return
            if (d && d.error) { setRes(null); setErr(String(d.hint || d.error)); return }
            setRes(d && typeof d === 'object' ? d : null);
        }
        catch (e) {
            if (req.live()) { setRes(null); setErr(String((e && (e as Error).message) || e)); }
        }
        finally {
            req.done()
            if (req.live()) setBusy(false);
        }
    };
    const results = res && Array.isArray(res.results) ? res.results : [];
    const conf = res && res.confidence ? String(res.confidence) : '';
    const confMeta = conf === 'high'
        ? { text: '精确命中', bg: 'rgba(16,185,129,.12)', fg: '#059669' }
        : conf === 'medium'
            ? { text: '全词共现', bg: 'rgba(99,102,241,.12)', fg: '#4f46e5' }
            : conf === 'low' ? { text: '部分命中', bg: 'rgba(245,158,11,.14)', fg: C_AMBER } : null;
    return (
        <div>
            {/* 搜索框 */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                <input value={q}
                    placeholder="输入考点/方法名，如 截位直除、假设分配、ABRX"
                    onChange={(e) => setQ(e.target.value)}
                    onKeyDown={(e) => { if (e && (e.key === 'Enter' || e.keyCode === 13))
                        run(q); }}
                    style={{
                        flex: '1 1 220px', minWidth: 0, padding: '8px 12px', borderRadius: 10,
                        border: '1.5px solid rgba(148,163,184,.35)', fontSize: 13, fontFamily: 'inherit',
                        background: 'var(--surface-card,#fff)', color: 'var(--text-primary,#0f172a)',
                    }} />
                <button style={{ ...KV_BTN, padding: '8px 16px', fontWeight: 700 }}
                    onClick={() => run(q)}>{busy ? '检索中…' : '检索'}</button>
            </div>
            {/* 快捷词 */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                <span style={{ fontSize: 10.5, color: 'var(--text-faint)', alignSelf: 'center' }}>快捷：</span>
                {HS13_QUICK_SEARCH.map((w) => <button {...{ key: 'hs13q' + w }}
                    style={{ ...KV_BTN, borderRadius: 20, padding: '2px 11px', fontSize: 11 }}
                    onClick={() => { setQ(w); run(w); }}>{w}</button>)}
            </div>
            {err ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'' + err}</div> : null}
            {res && res.degraded ? <div style={{ fontSize: 11.5, color: C_AMBER, marginBottom: 10 }}>{'检索降级：' + String(res.error || '索引未就绪')}</div> : null}
            {/* 结果摘要行：took 毫秒必显（性能可感知），置信度提示不丢结果只提示 */}
            {res && !res.degraded ? <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, fontSize: 11 }}>
                <span style={{ color: 'var(--text-muted)' }}>{'「' + String(res.query || q) + '」命中 ' + results.length + ' 篇 · ' + hs13Fmt2(res.took) + ' ms'}</span>
                {confMeta ? <span style={{ ...KV_TAG, background: confMeta.bg, color: confMeta.fg, fontSize: 10 }}>{confMeta.text}</span> : null}
                {res.phraseHit ? <span style={{ ...KV_TAG, fontSize: 10 }}>整串命中</span> : null}
                {res.filtered ? <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>{'（长尾已裁 ' + hs13Num(res.filtered) + ' 条）'}</span> : null}
                {res.coverage != null ? <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>{'词覆盖 ' + hs13FmtPct(res.coverage)}</span> : null}
            </div> : null}
            {/* 空态/提示（服务端 note 直接透出，绝不臆造） */}
            {res && !results.length && !busy
                ? <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '16px 0' }}>{String(res.note || '未找到匹配语料')}</div>
                : null}
            {!res && !busy ? <div style={{ fontSize: 12, color: 'var(--text-faint)', padding: '10px 0' }}>BM25 全文检索内置 25 篇语料：中文按字符 bigram + 单字双粒度切分，title3 / heading2 / 正文1 加权。</div> : null}
            {/* 结果列表 */}
            {results.length
                ? <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {results.map((r: any, i: any) => {
                        const on = r.file === openFile;
                        return (
                            <div {...{ key: 'hs13r' + (r.file || i) }}
                                style={{
                                    border: '1px solid ' + (on ? 'rgba(99,102,241,.5)' : 'rgba(148,163,184,.22)'),
                                    borderRadius: 12, padding: 12, background: 'var(--surface-card,#fff)', cursor: 'pointer',
                                }}
                                onClick={() => setOpenFile(on ? '' : String(r.file || ''))}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                    <span style={{ fontWeight: 800, fontSize: 12.5, flex: 1, minWidth: 120 }}>{String(r.title || r.file || '未命名')}</span>
                                    <span style={{ ...KV_TAG, fontSize: 10, background: 'rgba(99,102,241,.10)', color: '#4f46e5' }}>{'score ' + hs13Fmt2(r.score)}</span>
                                    {r.moduleId ? <span style={{ ...KV_TAG, fontSize: 10 }}>{String(r.moduleId)}</span> : null}
                                    <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>{String(r.file || '')}</span>
                                </div>
                                {(Array.isArray(r.snippets) ? r.snippets : []).slice(0, 2).map((s: any, si: any) => <div {...{ key: 'hs13sn' + si }}>
                                    {s && s.heading ? <div style={{ fontSize: 10.5, color: C_BRAND, fontWeight: 700, marginTop: 6 }}>{'§ ' + String(s.heading)}</div> : null}
                                    <Hs13Snippet text={(s && s.text) || ''} terms={r.terms} />
                                </div>)}
                                {!(Array.isArray(r.snippets) && r.snippets.length) && r.highlight
                                    ? <Hs13Snippet text={String(r.highlight)} terms={r.terms} /> : null}
                                <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 7 }}>{on ? '收起全文' : '展开全文'}{Array.isArray(r.terms) && r.terms.length ? ' · 命中词：' + r.terms.slice(0, 8).join(' / ') : ''}</div>
                            </div>
                        );
                    })}
                </div>
                : null}
            {/* 展开的全文阅读器（真组件挂载） */}
            {openFile ? <div style={{ marginTop: 14 }}><Hs13DocReader {...{ key: 'hs13sdoc-' + openFile }} api={api} file={openFile} /></div> : null}
        </div>
    );
}
/* ═══════════════════ ④ 配套练习 ═══════════════════ */
/** 配套练习分区 props（initialFile 供检索跳题注入） */
export function NativeHuasheng13View(props: NativeHuasheng13ViewProps) {
    const api = props && props.api;
    const onGo = props?.onGo
    const [sec, setSec] = React.useState(String((props && props.initialSection) || 'overview'));
    const [visited, setVisited] = React.useState({ overview: true });
    // 跨分区跳转参数：总览点模块 目录浏览定位到该模块；检索/练习共用同一注入口
    const [catalogSeed, setCatalogSeed] = React.useState({ moduleId: '', file: '' });
    const visit = (id: any) => {
        setSec(id);
        setVisited((v: any) => (v[id] ? v : Object.assign({}, v, { [id]: true })));
    };
    const jumpToCatalog = (m: any) => {
        const docs = m && Array.isArray(m.docs) ? m.docs : [];
        setCatalogSeed({ moduleId: String((m && m.id) || ''), file: docs.length ? String(docs[0].file || '') : '' });
        visit('catalog');
    };
    // 分区 tab 条（胶囊选中渐变；data-kg-hs13-tab 供测试/脚本锚定）
    const tabRow = (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 14, padding: 4, background: 'rgba(148,163,184,.09)', borderRadius: 12 }}>
            {HS13_SECTIONS.map((tb) => <button {...{ key: tb.id }} {...{ 'data-kg-hs13-tab': tb.id }}
                style={{
                    ...KV_BTN, border: 0, padding: '7px 15px', fontSize: 12.5, fontWeight: 700, borderRadius: 9,
                    ...(sec === tb.id ? { background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff' } : {}),
                }}
                onClick={() => visit(tb.id)}>{tb.label}</button>)}
        </div>
    );
    // 非当前分区 display:none 隐藏（保持挂载 状态不丢，R9：hook 链恒定）
    const wrap = (id: any, node: any) => <div {...{ key: 'hs13w-' + id }} style={sec === id ? undefined : { display: 'none' }}>{node}</div>;
    return (
        <div {...{ 'data-kg-hs13-root': '1' }}>
            {tabRow}
            {visited.overview ? wrap('overview', <Hs13Overview {...{ key: 'hs13-overview' }} api={api} onPick={jumpToCatalog} />) : null}
            {visited.catalog ? wrap('catalog', <Hs13Catalog {...{ key: 'hs13-catalog-' + catalogSeed.moduleId + '-' + catalogSeed.file }}
                api={api} initialModule={catalogSeed.moduleId} initialFile={catalogSeed.file} />) : null}
            {visited.search ? wrap('search', <Hs13Search {...{ key: 'hs13-search' }} api={api} />) : null}
            {visited.practice ? wrap('practice', <Hs13Practice {...{ key: 'hs13-practice' }} api={api} />) : null}
            {visited.trace ? wrap('trace', <Hs13Trace {...{ key: 'hs13-trace' }} api={api} onGo={onGo} />) : null}
        </div>
    );
}
