/**
 * tests/unit/err-meta-hook.test.mjs —— BL-ERR-03 取数层错误元数据透出守卫
 *
 * ── 缺陷（本轮修复前）──
 *   `useApiData` / `useApiMany` 拿到服务端响应后只做 `setErr(String(d.error))`——
 *   **同一个响应里的 `code` / `retryable` / `hint` 三个可编程字段被静默丢弃**。
 *   视图层于是只能渲染一条红字，无法区分「可重试（稍后再点）」与
 *   「不可重试（再点也没用）」。
 *
 *   这是「生产端加了字段、中间层吃掉」的又一例（BL-UI-16 家族）：
 *   服务端从 cycle-76 起就透出三字段、视图层也愿意消费，但中间的 hook 把它们扔了。
 *
 * ── 为什么单测这一层 ──
 *   hook 是「服务端字段 → 视图可用状态」的唯一通道。它丢字段时，
 *   界面表现出来的只是「所有错误长得一样」——render 测试很难把这种
 *   **信息缺失**判成缺陷（界面没坏，只是不够聪明）。故在此直接验证契约。
 *
 * ── 加载方式 ──
 *   hooks 同样依赖 combo 单作用域的 `React`（裸标识符），需先注入 globalThis。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { React, TestRenderer, act } from '../_harness/render.mjs'

let useApiData = null
let useApiMany = null

beforeAll(async () => {
  globalThis.React = React
  globalThis.h = React.createElement
  ;({ useApiData } = await import('../../dist/client/hooks/useApiData.js'))
  ;({ useApiMany } = await import('../../dist/client/hooks/useApiMany.js'))
}, 30_000)

afterAll(() => {
  delete globalThis.React
  delete globalThis.h
})

/**
 * 挂一个使用指定 hook 的探针组件，跑完一次取数后返回 hook 的返回值。
 *
 * 用 `let captured` 而不是 state 回传：本测试只关心**最后一次渲染**的返回值，
 * 不需要触发重渲染链（那会让时序变复杂，掩盖「取数完成」这个观察点）。
 */
async function runHook(useHook, fetcher, arg2, arg3) {
  let captured = null
  function Probe() {
    const r = useHook(fetcher, arg2, arg3)
    captured = r
    return React.createElement('div', null, String(r.loading))
  }
  const host = TestRenderer.create(React.createElement(Probe))
  // 等取数 Promise 落地 + finally 里的 setLoading(false) 触发
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  const out = captured
  host.unmount()
  return out
}

const okResp = (v) => async () => v

describe('BL-ERR-03 useApiData 透出错误元数据', () => {
  it('服务端给了 code/retryable/hint → errMeta 原样透出', async () => {
    const r = await runHook(
      useApiData,
      okResp({ error: '统一池未就绪', code: 'POOL_NOT_READY', retryable: true, hint: '在「统一题库」重建' }),
      '/x', [],
    )
    expect(r.err, '既有 err 字符串语义不得改变').toBe('统一池未就绪')
    expect(r.errMeta, 'errMeta 未透出').toBeTruthy()
    expect(r.errMeta.code).toBe('POOL_NOT_READY')
    expect(r.errMeta.retryable).toBe(true)
    expect(r.errMeta.hint).toBe('在「统一题库」重建')
  })

  it('不可重试码的 retryable=false 必须原样保留（不能被 `||` 吞成 true）', async () => {
    const r = await runHook(
      useApiData,
      okResp({ error: '镜像非法', code: 'MIRROR_INVALID', retryable: false }),
      '/x', [],
    )
    /**
     * `retryable: false` 是**合法值**，写成 `d.retryable || true` 会把它变成 true，
     * 界面于是又给出注定失败的重试。断言严格相等而非 truthy。
     */
    expect(r.errMeta.retryable, 'retryable=false 被吞成 true').toBe(false)
  })

  it('未迁移端点（只有 error 串）→ errMeta 为 null（不臆造 retryable）', async () => {
    const r = await runHook(useApiData, okResp({ error: '旧端点错误' }), '/x', [])
    expect(r.err, 'err 仍要透出').toBe('旧端点错误')
    /**
     * 关键：**不臆造** `{retryable: true}`。「不知道能不能重试」与
     * 「知道不能重试」是两件事，前者应由界面回落旧行为（有 onRetry 就给重试），
     * 后者必须不给。这与 `kgSrsDueAtOf` 对非法 lastAt 返回 null 是同一条纪律。
     */
    expect(r.errMeta, '未迁移端点被臆造了元数据').toBeNull()
  })

  it('成功响应 → err 与 errMeta 都必须清空（不留上一轮残影）', async () => {
    let call = 0
    const fetcher = async () => {
      call++
      return call === 1
        ? { error: '池未就绪', code: 'POOL_NOT_READY', retryable: true }
        : { data: 'ok' }
    }
    // 第一轮失败 → 拿到 errMeta
    const r1 = await runHook(useApiData, fetcher, '/x', [])
    expect(r1.errMeta, '前置：第一轮应带元数据').toBeTruthy()
    // 第二轮成功（同 fetcher，call 递增）
    const r2 = await runHook(useApiData, fetcher, '/x', [])
    expect(r2.err, '成功时 err 未清空').toBe('')
    expect(r2.errMeta, '成功时 errMeta 残留（界面会挂着无关错误码）').toBeNull()
  })

  it('抛异常 → errMeta 为 null（网络错误没有服务端错误码）', async () => {
    const r = await runHook(useApiData, async () => { throw new Error('fetch failed') }, '/x', [])
    expect(r.err).toContain('fetch failed')
    expect(r.errMeta, '网络异常臆造了服务端错误码').toBeNull()
  })
})

describe('BL-ERR-03 useApiMany 同语义（首错元数据）', () => {
  const paths = [{ key: 'a', path: '/a' }, { key: 'b', path: '/b' }]

  it('多个端点都失败时取**第一条**的元数据（与 firstErr 同一口径）', async () => {
    const fetcher = async (p) => p === '/a'
      ? { error: 'A 失败', code: 'POOL_NOT_READY', retryable: true, hint: '重建' }
      : { error: 'B 失败', code: 'MIRROR_INVALID', retryable: false }
    const r = await runHook(useApiMany, fetcher, paths, [])
    expect(r.err, 'firstErr 语义不得改变').toBe('A 失败')
    expect(r.errMeta.code, '未取第一条的元数据').toBe('POOL_NOT_READY')
    expect(r.errMeta.retryable).toBe(true)
  })

  it('全部成功 → errMeta 为 null', async () => {
    const r = await runHook(useApiMany, async () => ({ ok: 1 }), paths, [])
    expect(r.err).toBe('')
    expect(r.errMeta).toBeNull()
  })

  it('未迁移端点的首错 → errMeta 为 null', async () => {
    const r = await runHook(useApiMany, async () => ({ error: '旧风格错误' }), paths, [])
    expect(r.err).toBe('旧风格错误')
    expect(r.errMeta).toBeNull()
  })
})
