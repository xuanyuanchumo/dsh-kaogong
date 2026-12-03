/**
 * client/components/primitives/KgIcon.tsx — 统一 SVG 图标系统（零依赖、单作用域共享 h）
 * SVG 几何数据来自 Lucide 开源图标库（ISC License，https://github.com/lucide-icons/lucide）。
 * ISC 允许商用与修改；本声明即发行物中的来源保留。
 */
declare const h: any

export type SvgEl = { tag: string; attrs: Record<string, string> }
export type KgIconName = 'dashboard' | 'plan' | 'exam' | 'papers' | 'topics' | 'pool' | 'wrongbook' | 'graph' | 'observability' | 'search' | 'method' | 'repos' | 'practice' | 'tuxing' | 'essay' | 'huasheng13'

/** 24×24 viewBox / currentColor / strokeWidth 1.75（icon-style-consistent） */
export const KG_ICON_PATHS: Record<KgIconName, SvgEl[]> = {
  dashboard: [
    { tag: 'rect', attrs: { width: '7', height: '9', x: '3', y: '3', rx: '1' } },
    { tag: 'rect', attrs: { width: '7', height: '5', x: '14', y: '3', rx: '1' } },
    { tag: 'rect', attrs: { width: '7', height: '9', x: '14', y: '12', rx: '1' } },
    { tag: 'rect', attrs: { width: '7', height: '5', x: '3', y: '16', rx: '1' } },
  ],
  plan: [
    { tag: 'path', attrs: { d: 'M8 2v3' } },
    { tag: 'path', attrs: { d: 'M16 2v3' } },
    { tag: 'rect', attrs: { x: '3', y: '3', width: '18', height: '18', rx: '2' } },
    { tag: 'path', attrs: { d: 'M3 9h18' } },
    { tag: 'path', attrs: { d: 'M8 13h.01' } },
    { tag: 'path', attrs: { d: 'M12 13h.01' } },
    { tag: 'path', attrs: { d: 'M16 13h.01' } },
    { tag: 'path', attrs: { d: 'M8 17h.01' } },
    { tag: 'path', attrs: { d: 'M12 17h.01' } },
    { tag: 'path', attrs: { d: 'M16 17h.01' } },
  ],
  exam: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'path', attrs: { d: 'M12 6v6l4 2' } },
  ],
  papers: [
    { tag: 'path', attrs: { d: 'M12 5v16' } },
    { tag: 'path', attrs: { d: 'M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z' } },
  ],
  topics: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '6' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '2' } },
  ],
  pool: [
    { tag: 'ellipse', attrs: { cx: '12', cy: '5', rx: '9', ry: '3' } },
    { tag: 'path', attrs: { d: 'M3 5v14a9 3 0 0 0 18 0V5' } },
    { tag: 'path', attrs: { d: 'M3 12a9 3 0 0 0 18 0' } },
  ],
  wrongbook: [
    { tag: 'path', attrs: { d: 'm14.5 7.5-5 5' } },
    { tag: 'path', attrs: { d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20' } },
    { tag: 'path', attrs: { d: 'm9.5 7.5 5 5' } },
  ],
  graph: [
    { tag: 'rect', attrs: { x: '16', y: '16', width: '6', height: '6', rx: '1' } },
    { tag: 'rect', attrs: { x: '2', y: '16', width: '6', height: '6', rx: '1' } },
    { tag: 'rect', attrs: { x: '9', y: '2', width: '6', height: '6', rx: '1' } },
    { tag: 'path', attrs: { d: 'M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3' } },
    { tag: 'path', attrs: { d: 'M12 12V8' } },
  ],
  observability: [
    { tag: 'path', attrs: { d: 'M2 12 7 2' } },
    { tag: 'path', attrs: { d: 'm7 12 5-10' } },
    { tag: 'path', attrs: { d: 'm12 12 5-10' } },
    { tag: 'path', attrs: { d: 'm17 12 5-10' } },
    { tag: 'path', attrs: { d: 'M4.5 7h15' } },
    { tag: 'path', attrs: { d: 'M12 16v6' } },
  ],
  search: [
    { tag: 'path', attrs: { d: 'm21 21-4.34-4.34' } },
    { tag: 'circle', attrs: { cx: '11', cy: '11', r: '8' } },
  ],
  method: [
    { tag: 'path', attrs: { d: 'M10 2v7.751a.25.25 0 0 0 .407.195l2.28-1.834a.5.5 0 0 1 .627 0l2.28 1.834A.25.25 0 0 0 16 9.751V2' } },
    { tag: 'path', attrs: { d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20' } },
  ],
  repos: [
    { tag: 'path', attrs: { d: 'M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z' } },
    { tag: 'path', attrs: { d: 'M12 22V12' } },
    { tag: 'polyline', attrs: { points: '3.29 7 12 12 20.71 7' } },
    { tag: 'path', attrs: { d: 'm7.5 4.27 9 5.15' } },
  ],
  practice: [
    { tag: 'path', attrs: { d: 'M13 21h8' } },
    { tag: 'path', attrs: { d: 'm15 5 4 4' } },
    { tag: 'path', attrs: { d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z' } },
  ],
  tuxing: [
    { tag: 'path', attrs: { d: 'M5 3a2 2 0 0 0-2 2' } },
    { tag: 'path', attrs: { d: 'M19 3a2 2 0 0 1 2 2' } },
    { tag: 'path', attrs: { d: 'M21 19a2 2 0 0 1-2 2' } },
    { tag: 'path', attrs: { d: 'M5 21a2 2 0 0 1-2-2' } },
    { tag: 'path', attrs: { d: 'M9 3h1' } },
    { tag: 'path', attrs: { d: 'M9 21h1' } },
    { tag: 'path', attrs: { d: 'M14 3h1' } },
    { tag: 'path', attrs: { d: 'M14 21h1' } },
    { tag: 'path', attrs: { d: 'M3 9v1' } },
    { tag: 'path', attrs: { d: 'M21 9v1' } },
    { tag: 'path', attrs: { d: 'M3 14v1' } },
    { tag: 'path', attrs: { d: 'M21 14v1' } },
  ],
  essay: [
    { tag: 'path', attrs: { d: 'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' } },
    { tag: 'path', attrs: { d: 'M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z' } },
  ],
  huasheng13: [
    { tag: 'path', attrs: { d: 'M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z' } },
    { tag: 'path', attrs: { d: 'M22 10v6' } },
    { tag: 'path', attrs: { d: 'M6 12.5V16a6 3 0 0 0 12 0v-3.5' } },
  ],
}

/**
 * 装饰图标 aria-hidden（伴随可见文字）；语义图标 role=img + aria-label。
 * 未知 key 降级 dashboard，绝不崩（与 viewMeta 同纪律）。
 */
export function KgIcon({ name, size = 15, decorative = true, label }: {
  name: KgIconName; size?: number; decorative?: boolean; label?: string
}) {
  const els = KG_ICON_PATHS[name] || KG_ICON_PATHS.dashboard
  return h('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round',
    strokeLinejoin: 'round', 'data-kg-icon': name,
    ...(decorative ? { 'aria-hidden': 'true', focusable: 'false' } : { role: 'img', 'aria-label': label || name }),
  }, els.map((el: SvgEl, i: number) => h(el.tag, { ...el.attrs, key: i })))
}
