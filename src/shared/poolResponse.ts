/**
 * shared/poolResponse.ts — 统一题库读取的响应状态解释（纯投影）。零 IO/React，供 client 视图消费。
 *
 * 服务端业务错误/降级仍是 HTTP 200（既有协议），不能把它们当成“空结果”藏掉：
 *   · 返回结构化可读错误/hint + 是否 retryable，留给视图显示恢复动作；
 *   · 正常检索/抽题同时保留原 data 对象，不重建业务数据。
 * 与 React 无关，便于响应语义和空结果/失败区分单测。
 */
/** 响应是否携带服务端可操作提示（供视图附加可重试/不可重试，不篡改 ok/data）。 */
export function poolReadNoticeSuffix(out: PoolReadOutcome): string {
  if (out.retryable === true) return '（可重试）'
  if (out.retryable === false) return '（不可重试）'
  return ''
}

export interface PoolReadOutcome {
  ok: boolean
  message: string
  retryable: boolean | null
  data: any
}

export function classifyPoolRead(d: any, emptyMessage = ''): PoolReadOutcome {
  if (d && typeof d === 'object' && d.error) {
    const retryable = d.retryable === true ? true : d.retryable === false ? false : null
    return {
      ok: false,
      retryable,
      message: String(d.hint || d.error),
      data: d,
    }
  }
  if (d && typeof d === 'object' && d.degraded === 'busy') {
    return {
      ok: false,
      retryable: true,
      message: String(d.hint || '题库正在重建，检索结果可能不完整；完成后可重试获取完整结果'),
      data: d,
    }
  }
  if (emptyMessage && (!d || (Array.isArray(d?.results) && d.results.length === 0) ||
      (Array.isArray(d?.questions) && d.questions.length === 0))) {
    // 业务空集可以带服务器自己的 hint（如“换一个模块/放宽条件”）；只有没有 hint 才用视图兜底文案。
    const retryable = d?.retryable === true ? true : d?.retryable === false ? false : null
    return { ok: true, retryable, message: String(d?.hint || emptyMessage), data: d }
  }
  return { ok: true, retryable: null, message: '', data: d }
}
