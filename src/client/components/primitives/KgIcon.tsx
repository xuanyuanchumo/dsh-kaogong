/**
 * client/components/primitives/KgIcon.tsx — 统一 SVG 图标系统（零依赖、单作用域共享 h）
 * SVG 几何数据来自 Lucide 开源图标库（ISC License，https://github.com/lucide-icons/lucide）。
 * ISC 允许商用与修改；本声明即发行物中的来源保留。
 */
declare const h: any

export type SvgEl = { tag: string; attrs: Record<string, string> }
export type KgIconName = 'dashboard' | 'plan' | 'exam' | 'papers' | 'topics' | 'pool' | 'wrongbook' | 'graph' | 'observability' | 'search' | 'method' | 'repos' | 'practice' | 'tuxing' | 'essay' | 'huasheng13'
  /* cycle-75 BL-UI-23：补三个「emoji 清理后变空壳」的图标（flag/chevron/bookmark）。
     原类型只收导航图标，故新增图标必须同步扩类型，否则 TS 报 not assignable。 */
  | 'alert' | 'info' | 'flame' | 'save' | 'image' | 'hourglass' | 'rocket' | 'download' | 'refresh' | 'stop' | 'eye' | 'puzzle' | 'compass' | 'radio' | 'dices'
  | 'flag' | 'bookmark' | 'chevron'
  // 研究28 P0-1：视图内结构性 emoji 替换所需语义（Lucide 几何，24×24 / strokeWidth 1.75 同族）
  | 'alert' | 'check-circle' | 'circle-x' | 'info' | 'flame' | 'save' | 'image' | 'hourglass'
  | 'rocket' | 'download' | 'refresh' | 'stop' | 'eye' | 'puzzle' | 'graduation-cap' | 'chart-bar' | 'file-text' | 'compass' | 'radio' | 'dices'

/**
 * 数据层 icon key 守卫：服务端下发的 icon 是字符串，可能是旧 emoji 或未知值。
 * 渲染前经此校验，未知 key 降级为 null → 调用方给安全默认（dashboard 或纯文字），
 * 不让表现层字符（emoji）从数据层进入 DOM（与 KG_ICON_PATHS 降级同纪律，边界更前）。
 */
export function isKgIconName(x: unknown): x is KgIconName {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(KG_ICON_PATHS, x)
}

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
  // ── 研究28 P0-1：结构性 emoji 替换语义（Lucide ISC）──
  alert: [
    { tag: 'path', attrs: { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z' } },
    { tag: 'path', attrs: { d: 'M12 9v4' } },
    { tag: 'path', attrs: { d: 'M12 17h.01' } },
  ],
  'check-circle': [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'path', attrs: { d: 'm9 12 2 2 4-4' } },
  ],
  'circle-x': [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'path', attrs: { d: 'm15 9-6 6' } },
    { tag: 'path', attrs: { d: 'm9 9 6 6' } },
  ],
  info: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'path', attrs: { d: 'M12 16v-4' } },
    { tag: 'path', attrs: { d: 'M12 8h.01' } },
  ],
  flame: [
    { tag: 'path', attrs: { d: 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z' } },
  ],
  save: [
    { tag: 'path', attrs: { d: 'M15.173 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7.827a2 2 0 0 0-.586-1.414l-3.827-3.827A2 2 0 0 0 15.173 2z' } },
    { tag: 'path', attrs: { d: 'M17 22v-8H7v8' } },
    { tag: 'path', attrs: { d: 'M7 2v6h7' } },
  ],
  image: [
    { tag: 'rect', attrs: { x: '3', y: '3', width: '18', height: '18', rx: '2' } },
    { tag: 'circle', attrs: { cx: '9', cy: '9', r: '2' } },
    { tag: 'path', attrs: { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' } },
  ],
  hourglass: [
    { tag: 'path', attrs: { d: 'M5 22h14' } },
    { tag: 'path', attrs: { d: 'M5 2h14' } },
    { tag: 'path', attrs: { d: 'M17 22v-4a4 4 0 0 0-4-4 4 4 0 0 0 4-4V2' } },
    { tag: 'path', attrs: { d: 'M7 22v-4a4 4 0 0 1 4-4 4 4 0 0 1-4-4V2' } },
  ],
  rocket: [
    { tag: 'path', attrs: { d: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z' } },
    { tag: 'path', attrs: { d: 'm12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z' } },
    { tag: 'path', attrs: { d: 'M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0' } },
    { tag: 'path', attrs: { d: 'M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5' } },
  ],
  download: [
    { tag: 'path', attrs: { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' } },
    { tag: 'path', attrs: { d: 'm7 10 5 5 5-5' } },
    { tag: 'path', attrs: { d: 'M12 15V3' } },
  ],
  refresh: [
    { tag: 'path', attrs: { d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' } },
    { tag: 'path', attrs: { d: 'M21 3v5h-5' } },
    { tag: 'path', attrs: { d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' } },
    { tag: 'path', attrs: { d: 'M8 16H3v5' } },
  ],
  stop: [
    { tag: 'rect', attrs: { x: '3', y: '3', width: '18', height: '18', rx: '2' } },
  ],
  eye: [
    { tag: 'path', attrs: { d: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '3' } },
  ],
  puzzle: [
    { tag: 'path', attrs: { d: 'M19.439 7.85c-.049.322-.059.648-.029.975.1 1.077.717 2.04 1.61 2.645a1 1 0 0 1-.56 1.82h-1.46a1 1 0 0 0-1 1v1.46a1 1 0 0 1-1.82.56 3.4 3.4 0 0 0-2.645-1.61 3.5 3.5 0 0 0-.975.029 1 1 0 0 1-1-.97V14a2 2 0 0 0-2-2H5.36a1 1 0 0 1-.56-1.82 3.4 3.4 0 0 0 1.61-2.645 3.5 3.5 0 0 0-.029-.975A1 1 0 0 1 7.37 5.5H9a2 2 0 0 0 2-2V2.36a1 1 0 0 1 1.82-.56 3.4 3.4 0 0 0 2.645 1.61 3.5 3.5 0 0 0 .975-.029A1 1 0 0 1 18.5 3.46V5a2 2 0 0 0 2 2h1.54a1 1 0 0 1 .99 1.14z' } },
  ],
  'graduation-cap': [
    { tag: 'path', attrs: { d: 'M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z' } },
    { tag: 'path', attrs: { d: 'M22 10v6' } },
    { tag: 'path', attrs: { d: 'M6 12.5V16a6 3 0 0 0 12 0v-3.5' } },
  ],
  'chart-bar': [
    { tag: 'path', attrs: { d: 'M3 3v18h18' } },
    { tag: 'rect', attrs: { x: '7', y: '10', width: '4', height: '8', rx: '1' } },
    { tag: 'rect', attrs: { x: '13', y: '6', width: '4', height: '12', rx: '1' } },
  ],
  'file-text': [
    { tag: 'path', attrs: { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z' } },
    { tag: 'path', attrs: { d: 'M14 2v5h5' } },
    { tag: 'path', attrs: { d: 'M8 13h8' } },
    { tag: 'path', attrs: { d: 'M8 17h8' } },
  ],
  compass: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'path', attrs: { d: 'm16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z' } },
  ],
  radio: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '2' } },
    { tag: 'path', attrs: { d: 'M4.93 4.93a10 10 0 0 0 0 14.14' } },
    { tag: 'path', attrs: { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' } },
    { tag: 'path', attrs: { d: 'M7.76 7.76a6 6 0 0 0 0 8.48' } },
    { tag: 'path', attrs: { d: 'M16.24 7.76a6 6 0 0 1 0 8.48' } },
  ],
  dices: [
    { tag: 'rect', attrs: { x: '3', y: '3', width: '14', height: '14', rx: '2' } },
    { tag: 'path', attrs: { d: 'M7 7h.01' } },
    { tag: 'path', attrs: { d: 'M12 12h.01' } },
    { tag: 'path', attrs: { d: 'M17 12h.01' } },
    { tag: 'path', attrs: { d: 'M12 17h.01' } },
  ],
  /**
   * cycle-75 BL-UI-23：「标记本题」（答题卡黄点）专用。
   * 为什么必须补这个图标：emoji 清理提交把标记按钮的 `{flagged ? '⚑' : '⚐'}`
   * 两个分支**都清成空串** → span 无内容无尺寸 = 0×0，用户既看不见也点不到，
   * 而 flags 全链路（练习/模考/整卷标记、答题卡黄点、标记筛选）因此全部失效。
   * 铁律：清理 emoji 必须替换为**等价 SVG**，不能只删字符。
   */
  flag: [
    { tag: 'path', attrs: { d: 'M4 22V4a1 1 0 0 1 1-1h11l-1.5 4L16 11H5a1 1 0 0 0-1 1' } },
    { tag: 'path', attrs: { d: 'M4 15h12' } },
  ],
  bookmark: [
    { tag: 'path', attrs: { d: 'M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' } },
  ],
  /**
   * cycle-75 BL-UI-23：折叠箭头。同样是 emoji 清理留下的空壳
   * （原 `{'▼'}` / `{'▶'}` 被清成 `{''}`，折叠指示器变成 0 宽空 span）。
   * 用旋转的 chevron 表达同一语义，比三角更清晰且可随 transform 动画。
   */
  chevron: [
    { tag: 'path', attrs: { d: 'M9 6l6 6-6 6' } },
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
