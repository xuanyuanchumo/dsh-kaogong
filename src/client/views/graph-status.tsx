/**
 * views/graph-status.tsx — 画布叠加提示与路径状态行（从 graph-view 外提）
 *
 * 承接两族「告诉用户现在怎么了」的可见文本：
 *  ① 画布叠加层：空态（加载中 / 仓库未就绪成因 / 数据层降级成因 + 自动重试可见化 + 立即重取）·
 *     「全部节点类型被过滤」· Canvas 2D 不可用降级；
 *  ② 路径分析状态行：命中路径 / 分析中 / 失败提示 / 起点提示。
 *
 * 为什么能外提而画布本体不能：这两族不持有任何 ref（canvasRef/wrapRef/miniRef 由引擎
 * effect 直接消费，必须留在拥有 effect 的组件里），只读入参 + 回调。它们的共同职责是
 * 「如实告知状态并给恢复入口」——独立于引擎装配，更与 graph/ 的算法层无关。
 *
 * 纪律：零 hook；条件在内部判断（不做早退）；失败一律灰字，绝不 role="alert"。
 */
import { h, G_BTN } from '../ui-kit.js'
import { C_AMBER } from '../components/primitives/ui-tokens.js'

/** 画布叠加提示层（空态 / 过滤态 / 降级态） */
export function GraphCanvasOverlays(props: any) {
  const { hasNodes, loading, banksNotReady, allTypesHidden, canvasOk, graphAuto } = props
  return (
            !hasNodes
              ? h('div', { style: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, color: 'var(--text-muted)', fontSize: 12.5, textAlign: 'center', padding: 16, pointerEvents: 'none' } },
                  h('div', { style: { fontSize: 26 } }, loading ? '⏳' : ''),
                  h('div', { style: { fontWeight: 700 } }, loading ? '图谱数据加载中…' : '图谱数据为空'),
                  h('div', { style: { fontSize: 11, color: 'var(--text-faint)', lineHeight: 1.7 } },
                    loading
                      ? '正在从 /api/graph 拉取图谱快照（骨架条仅过渡展示）'
                    : banksNotReady
                      ? '成因提示：仓库未就绪（banks.ready=false），数据层就绪后自动恢复'
                      : '成因提示：/api/graph 未返回 nodes（数据层降级，非渲染错误，其他视图不受影响）'),
                  // cycle-36：让自动恢复可见（重试次数 + 倒计时 + 立即重取），不做无法验证的承诺
                  loading ? null : h('div', { 'data-kg-graph-retry': '1', style: { fontSize: 10.5, color: 'var(--text-faint)', marginTop: 2 } },
                    '已自动重试 ' + graphAuto.retries + ' 次' + (graphAuto.nextInSec > 0 ? '，约 ' + graphAuto.nextInSec + ' 秒后再试' : '')),
                  loading ? null : h('button', { style: Object.assign({}, G_BTN, { pointerEvents: 'auto', marginTop: 2 }), onClick: graphAuto.retryNow }, '立即重取'))
              : allTypesHidden
                ? h('div', { style: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', zIndex: 5 } },
                    h('div', { style: { fontSize: 11.5, color: 'var(--text-muted)', background: 'rgba(248,250,252,.9)', border: '1px solid rgba(148,163,184,.35)', borderRadius: 10, padding: '8px 14px' } },
                      '当前所有节点类型都被过滤 —— 点击图例中的节点类型可恢复显示'))
                : null,
            !canvasOk && hasNodes
              ? h('div', { style: { position: 'absolute', left: 10, top: 10, fontSize: 10.5, color: C_AMBER, background: 'rgba(255,255,255,.92)', padding: '3px 8px', borderRadius: 8, zIndex: 6 } },
                  'Canvas 2D 不可用 · 已降级为只读统计')
              : null
  )
}

/** 路径分析状态行（命中 / 分析中 / 失败 / 起点提示） */
export function GraphPathStatus(props: any) {
  const { pathState, setPathState, shortId } = props
  return (
        pathState.path
          ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8, fontSize: 11, color: C_AMBER } },
              h('span', null, '路径 ' + shortId(pathState.from) + ' ' + shortId(pathState.to) + ' · ' + Math.max(0, pathState.path.length - 1) + ' 跳：' + pathState.path.map((x: any) => shortId(x)).join(' ')),
              h('button', { style: G_BTN, onClick: () => setPathState({ from: null, to: null, path: null, loading: false, error: null }) }, '清除路径'))
          : pathState.loading
            ? h('div', { style: { marginTop: 8, fontSize: 11, color: 'var(--text-muted)' } }, '路径分析中…')
            : pathState.error
              ? h('div', { style: { marginTop: 8, fontSize: 10.5, color: 'var(--text-faint)' } }, '' + pathState.error)
              : pathState.from
                ? h('div', { style: { marginTop: 8, fontSize: 10.5, color: 'var(--text-faint)' } }, '路径起点：' + shortId(pathState.from) + ' —— 按住 Shift 点击终点节点，或到详情抽屉点「设为终点并分析」')
                : null
  )
}
