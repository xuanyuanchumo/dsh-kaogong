// 从 ui-kit 原样迁移；QwZoomCtx 为 combo 共享的 React context
// 图片 src 协议白名单（跨端唯一事实源，shared/media 在 client bundle 白名单内）
import { kgIsSafeImageSrc } from '../../../shared/media.js'
declare const React: any
declare const h: any
declare const QwZoomCtx: any
declare const KgZoomCtx: any
declare const MOUNT_PATH: string

    /**
     * RichText props：text 必传；maxHeight 可选（传入即开启纵向滚动）。
     * 富文本渲染：把 markdown 图片引用 ![](url) 转为 <img>，其余按段落保留换行。
     * T-018：行测图形推理题必须看图才能作答（gwy-zhenti 内 11 万张本地图，走 /api/paper-img 服务）。
     */
    interface RichTextProps { text: any; fontSize?: number; maxHeight?: number }
    export function RichText({ text: rawText, fontSize, maxHeight }: RichTextProps) {
      const src = String(rawText || '')
      // cycle-21（issue #1）：xingcezhenti 题图占位 `【图:kgimg://90-图片/题目图/x.png】`
      // 先改写为 markdown 形式（与既有 ![]() 渲染共用一条链路）——URL 指向 /api/kg-img?p=。
      // 占位在落盘数据（进度/错题本）中保持中立形态：不含端口/挂载点，换挂载/换端口不失效。
      const withImgs = src.replace(/【图:kgimg:\/\/([^\]】]+)】/g, (_f, rel) =>
        `![](kgimg://${rel})`)
      const parts: any[] = []
      const re = /!\[([^\]]*)\]\(([^)]+)\)/g
      let last = 0, m, n = 0
      while ((m = re.exec(withImgs)) !== null) {
        if (m.index > last) parts.push({ t: 'text', k: 't' + (n++), v: withImgs.slice(last, m.index) })
        // BL-SEC-07：非白名单协议（javascript:/data:text/html/协议相对外链…）不生成 <img>，
        // 原样当文本保留——不静默丢弃也不放行外部资源加载。
        if (!kgIsSafeImageSrc(m[2])) {
          parts.push({ t: 'text', k: 't' + (n++), v: m[0] })
          last = m.index + m[0].length
          continue
        }
        parts.push({ t: 'img', k: 'i' + (n++), alt: m[1], src: m[2] })
        last = m.index + m[0].length
      }
      if (last < withImgs.length) parts.push({ t: 'text', k: 't' + (n++), v: withImgs.slice(last) })
      const mh = maxHeight

      return (

        <div style={{ fontSize: fontSize || 12.5, lineHeight: 1.85, maxHeight: mh || 'none', overflowY: mh ? 'auto' : 'visible' }}>

          {parts.map(pt => pt.t === 'img'

            ? <img

                key={pt.k}

                src={/^kgimg:\/\//.test(pt.src) ? MOUNT_PATH + '/api/kg-img?p=' + encodeURIComponent(pt.src.replace(/^kgimg:\/\//, '')) : pt.src}

                alt={pt.alt || '题目配图'} loading="lazy"

                /* cycle-25：QwZoomHost 内时点击弹全屏 Lightbox（React legacy context 稳定字段 _currentValue）。
                   双源读取：QwZoomCtx（question-kit Provider 实际写入源）优先，KgZoomCtx 兜底（未来切换消费面）；
                   都未挂 Provider 时为 null → 纯静态，零破坏。其余样式/逻辑不变。 */
                onClick={(e: any) => {
                  e.stopPropagation()
                  const openZoom = (typeof QwZoomCtx !== 'undefined' && QwZoomCtx && (QwZoomCtx as any)._currentValue)
                    || (KgZoomCtx as any)._currentValue
                  if (typeof openZoom === 'function') openZoom(pt.src, pt.alt)
                }}

                style={{ maxWidth: '100%', maxHeight: 320, display: 'block', margin: '10px 0', borderRadius: 8, border: '1px solid rgba(148,163,184,.25)', cursor: typeof (KgZoomCtx as any)._currentValue === 'function' || (typeof QwZoomCtx !== 'undefined' && typeof (QwZoomCtx as any)?._currentValue === 'function') ? 'zoom-in' : undefined }}

                onError={(e: any) => { if (e && e.target) { e.target.style.display = 'none' } }}

              />

            : <span key={pt.k} style={{ whiteSpace: 'pre-wrap' }}>{pt.v}</span>)}

        </div>

      )
    }
