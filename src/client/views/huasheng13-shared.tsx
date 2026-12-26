/**
 * views/huasheng13-shared.ts —— 花生十三视图的常量与纯格式化辅助
 *
 * 从 `huasheng13-view.tsx` 按职责外提（原 41–156 行）。
 *
 * ── 为什么这些放在一起 ──
 *   全部是**零状态**内容：分区/快捷键/端点中文名等常量，加上一组
 *   「输入→输出」的纯映射（覆盖率归一、字数/百分比/时间人读化、
 *   答案键归一、模块配色、目录分组、自动判分判据）。
 *   它们被多个 tab 共用，散落在主视图里会让 tab 结构淹没在格式化细节中。
 *
 * ── 命名纪律 ──
 *   全部 hs13 / HS13 前缀：单 combo 单一作用域，撞名即重复声明 SyntaxError（教训⑨）。
 */
import { hs13Num } from './huasheng13-md.js'
import type { ViewApi } from '../ui-kit.js'
import { C_BRAND, C_SUCCESS } from '../components/primitives/ui-tokens.js'

export const HS13_SECTIONS = [
    { id: 'overview', label: '体系总览' },
    { id: 'catalog', label: '目录浏览' },
    { id: 'search', label: '检索' },
    { id: 'practice', label: '配套练习' },
    { id: 'trace', label: '白盒链路' },
];
/** 检索快捷词（花生十三体系的高频方法名，点一下即搜，降低上手成本） */
export const HS13_QUICK_SEARCH = ['截位直除', '假设分配', '415 份数', 'ABRX', '图形推理', '大作文'];
/** 端点中文名（trace 表格首列；未知路径原样显示，绝不臆造） */
export const HS13_EP_LABEL = {
    '/api/huasheng13/catalog': '目录树',
    '/api/huasheng13/doc': '单篇全文',
    '/api/huasheng13/search': 'BM25 检索',
    '/api/huasheng13/coverage': '覆盖矩阵',
    '/api/huasheng13/practice': '配套练习',
    '/api/huasheng13/trace': '链路追踪',
};
/** 归一到 [0,1]（覆盖率、进度条共用） */
export function hs13Clamp01(v: any) {
    const n = hs13Num(v);
    return n < 0 ? 0 : n > 1 ? 1 : n;
}
/** 字数可读化：13107 → 1.3 万字 */
export function hs13FmtChars(v: any) {
    const n = hs13Num(v);
    if (n <= 0)
        return '—';
    if (n >= 10000)
        return (n / 10000).toFixed(1) + ' 万字';
    return Math.round(n) + ' 字';
}
/** 比例可读化：0.9756 → 97.6% */
export function hs13FmtPct(v: any) {
    return (hs13Clamp01(v) * 100).toFixed(1) + '%';
}
/** 毫秒时间戳 → 本地 HH:MM:SS（0/无效 → '—'，绝不显示 Invalid Date） */
export function hs13FmtTime(ts: any) {
    const n = hs13Num(ts);
    if (n <= 0)
        return '—';
    try {
        const d = new Date(n);
        if (!d || isNaN(d.getTime()))
            return '—';
        const p = (x: any) => String(x).padStart(2, '0');
        return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }
    catch {
        return '—';
    }
}
/** 耗时/分值可读化：12.3456 → '12.35'（固定两位，避免长尾小数撑爆布局） */
export function hs13Fmt2(v: any) {
    const n = hs13Num(v);
    return n.toFixed(2);
}
/**
 * 从答案原文提取可判分的选项字母。
 * 服务端 answerIsLetter 的判据是 `/^[A-Da-d](\s|$)/`，这里做同样的归一：
 * 允许前导 '*'（加粗残留）与空白，取首个 A-D 字母并大写；非字母形态返回 ''。
 */
export function hs13AnswerKey(answer: any) {
    const m = /^[\s*"「『]*([A-Da-d])(?![\u4e00-\u9fa5A-Za-z])/.exec(String(answer == null ? '' : answer));
    return m ? m[1].toUpperCase() : '';
}
/** 模块色兜底链：接口 color 主题变量（不新增色板） */
export function hs13ColorOf(m: any) {
    const c = m && typeof m.color === 'string' ? m.color : '';
    return c || 'var(--brand,#6366f1)';
}
export function hs13CatalogGroups(cat: any): any[] {
    const out: any[] = [];
    const mods = cat && Array.isArray(cat.modules) ? cat.modules : [];
    for (const m of mods) {
        if (!m || typeof m !== 'object')
            continue;
        const docs: any[] = [];
        for (const d of (Array.isArray(m.docs) ? m.docs : [])) {
            if (d && d.file)
                docs.push({ file: String(d.file), title: d.title || d.file, desc: d.desc || '', chars: d.chars, tables: d.tables, formulas: d.formulas, kind: 'doc' });
        }
        for (const e of (Array.isArray(m.examples) ? m.examples : [])) {
            if (e && e.file)
                docs.push({ file: String(e.file), title: e.title || e.file, desc: e.desc || '', chars: e.chars, tables: e.tables, formulas: e.formulas, kind: 'example' });
        }
        out.push({ id: String(m.id || ''), label: m.label || m.id || '模块', icon: m.icon || '', color: hs13ColorOf(m), docs });
    }
    const strat: any[] = (cat && Array.isArray(cat.strategy) ? cat.strategy : [])
        .filter((d: any) => d && d.file)
        .map((d: any) => ({ file: String(d.file), title: d.title || d.file, desc: d.desc || '', chars: d.chars, tables: d.tables, formulas: d.formulas, kind: 'strategy' }));
    if (strat.length)
        out.push({ id: '__strategy', label: '跨模块策略', icon: '', color: C_BRAND, docs: strat });
    const exs: any[] = (cat && Array.isArray(cat.examples) ? cat.examples : [])
        .filter((d: any) => d && d.file)
        .map((d: any) => ({ file: String(d.file), title: d.title || d.file, desc: d.desc || '', chars: d.chars, tables: d.tables, formulas: d.formulas, kind: 'example' }));
    if (exs.length)
        out.push({ id: '__examples', label: '真题示例', icon: '', color: C_SUCCESS, docs: exs });
    return out;
}
/**
 * practice 题目的可自动判分判据（与 answerIsLetter 分支一一对应）：
 * 必须同时满足 ① 服务端标注 answerIsLetter===true ② 能解析出 A-D 字母 ③ 选项非空。
 * 任一不满足即走「查看解析 + 自评」路径，绝不渲染空壳选择题。
 */
export function hs13CanAutoGrade(it: any) {
    if (!it || typeof it !== 'object')
        return false;
    if (it.answerIsLetter !== true)
        return false;
    if (!hs13AnswerKey(it.answer))
        return false;
    return Array.isArray(it.options) && it.options.length > 0;
}
/* ═══════════════════ 展示型子组件（全部经 h() 挂载） ═══════════════════ */
/** 覆盖率环形进度 props（纯 SVG，无 hook）。pct 0-1，中心显示百分比。 */

/** 主视图 props（外提块需引用，留在主文件会成环；故与共享辅助同处） */
export interface NativeHuasheng13ViewProps {
  api?: ViewApi
  initialSection?: string
  key?: string
  onGo?: (v: string, params?: any) => void
}

/** 总览 props（外提块引用，避免反向 import 成环） */
export interface Hs13OverviewProps { api?: ViewApi; onPick?: any }
