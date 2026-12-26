/**
 * views/pool-search.tsx — 跨源检索结果行（从 pool-view 外提）
 *
 * 承接：PoolSearchRow——一条去重后的检索结果（题干摘要 + 模块标签 + N 处出处 + 知识点）。
 * 单独成文件而不是并进 pool-image 或主视图：它是**文本检索与图片检索共用**的结果行投影
 * （图片命中经聚合函数收敛后同样由本行渲染），放在任一侧都会让另一侧反向依赖。
 *
 * 纪律：零 hook 纯展示；只渲染服务端给的字段（不二次裁剪、不自报数字）；
 * 长列表性能靠 contentVisibility/containIntrinsicSize（不额外引虚拟滚动库）。
 */
import { React, KV_TAG } from '../ui-kit.js'

export function PoolSearchRow({ r, onPick }: any) {
  const sources = r.sources || []
  return (
    <div style={{ padding: '7px 0', borderBottom: '1px solid rgba(148,163,184,.16)', contentVisibility: 'auto', containIntrinsicSize: 'auto 50px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <span style={{ ...KV_TAG, background: 'rgba(99,102,241,.12)', color: '#4f46e5', flexShrink: 0 }}>{r.module || '未分类'}</span>
        <span style={{ fontSize: 11, lineHeight: 1.6, flex: 1, cursor: 'pointer' }} onClick={() => onPick && onPick(r.canonicalId)}>
          {String(r.stem || '').slice(0, 140)}
        </span>
        <span style={{ ...KV_TAG, background: 'rgba(16,185,129,.12)', color: '#059669', flexShrink: 0 }} title="同一道题在多个源/多套卷出现">
          {sources.length} 处出处
        </span>
      </div>
      {r.kadian ? <div style={{ fontSize: 9.5, color: 'var(--text-faint,#94a3b8)', marginTop: 2, marginLeft: 4 }}>知识点：{r.kadian}</div> : null}
      {sources.length ? (
        <div style={{ fontSize: 9, color: 'var(--text-faint,#94a3b8)', marginTop: 2, marginLeft: 4 }}>
          {sources.slice(0, 4).map((s: any, i: number) => (
            <span key={i} style={{ marginRight: 8 }}>{s.source}{s.paper ? ' · ' + String(s.paper).slice(0, 26) : ''}{s.year ? ' · ' + s.year : ''}</span>
          ))}
          {sources.length > 4 ? <span>…共 {sources.length} 处</span> : null}
        </div>
      ) : null}
    </div>
  )
}
