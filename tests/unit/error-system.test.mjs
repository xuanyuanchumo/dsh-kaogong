/**
 * tests/unit/error-system.test.mjs —— cycle-76 BL-ERR-01 统一错误体系守卫
 *
 * 现状缺陷（实测）：全仓 96 处 `{error:'中文串'}`，前端只能字符串匹配判断错误种类；
 * 业务错误刻意返回 200 以免破坏既有断言，导致「池未就绪」这类真实体验问题
 * 对监控**永久不可见**（errors 恒 0，告警永不亮灯）。
 *
 * 守卫四件事：
 *   ① 错误码表是单一事实源，且码名可编程判定（不许 GENERIC 之类无信息码）
 *   ② 响应增量不破坏原契约（`error` 字段必须保留）
 *   ③ 遥测按码聚合，且正常请求不产生码
 *   ④ 状态码映射必须读码而非文案匹配
 */
import { describe, it, expect } from 'vitest'
import { readFamily, readFiles, FAMILIES } from '../_harness/src-scan.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {
  ERROR_CODES, allErrorCodes, errFields, readErrorCode, errSummary,
  isRetryable, errorLayer, isRouteCode,
} from '../../dist/shared/errors.js'

const ROOT = process.cwd()

describe('BL-ERR-01 错误码表', () => {
  it('码名必须可编程判定（禁无信息泛码）', () => {
    const codes = allErrorCodes()
    expect(codes.length).toBeGreaterThan(10)
    /**
     * 例外白名单：这些是**结构性**的兜底码，单词形态是刻意的。
     * `INTERNAL` = 「未归类的内部错误」，它本身就是「无法更具体」的语义，
     * 强行拆成 `INTERNAL_UNKNOWN` 之类只是噪音。
     * ⚠️ 白名单必须极短：任何新增的单词码都要在这里显式说明理由，
     *    否则「域_情形」规范会被逐个「这个也可以例外」侵蚀掉。
     */
    const STRUCTURAL = new Set(['INTERNAL'])
    for (const c of codes) {
      // 形如 DOMAIN_SITUATION，全大写下划线
      expect(c, `${c} 命名不合规`).toMatch(/^[A-Z][A-Z0-9_]*$/)
      if (!STRUCTURAL.has(c)) {
        expect(c.split('_').length, `${c} 过于笼统（应体现具体情形）`).toBeGreaterThanOrEqual(2)
      }
    }
    // 反向：明确禁止的无信息码
    for (const bad of ['ERROR', 'GENERIC', 'GENERIC_ERROR', 'FAIL', 'UNKNOWN']) {
      expect(codes.includes(bad), `不应存在无信息码 ${bad}`).toBe(false)
    }
    // 白名单不得膨胀（防止「逐个例外」侵蚀规范）
    expect(STRUCTURAL.size, '结构码白名单应保持极短').toBeLessThanOrEqual(2)
  })

  it('每个码都有 retryable 与 layer 元数据（否则不可分级）', () => {
    for (const c of allErrorCodes()) {
      const meta = ERROR_CODES[c]
      expect(typeof meta.retryable, `${c}.retryable`).toBe('boolean')
      expect(['route', 'data', 'repo', 'biz', 'internal']).toContain(meta.layer)
    }
  })

  it('可重试性语义必须正确（请求本身有问题的不该可重试）', () => {
    // 这些是「请求本身有问题」→ 重试无意义
    for (const c of ['METHOD_NOT_ALLOWED', 'UNKNOWN_API', 'BAD_REQUEST', 'QUESTION_MISSING']) {
      expect(isRetryable(c), `${c} 不应可重试`).toBe(false)
    }
    // 这些是「暂时性」→ 重试可能有意义
    for (const c of ['POOL_NOT_READY', 'DB_LOCKED', 'DATA_INGESTING', 'REPO_JOB_RUNNING']) {
      expect(isRetryable(c), `${c} 应可重试`).toBe(true)
    }
    // 未知码保守按可重试（宁可让用户重试，不误判永久失败）
    expect(isRetryable('NOT_REGISTERED_CODE')).toBe(true)
  })

  it('路由层判定用于状态码映射', () => {
    expect(isRouteCode('METHOD_NOT_ALLOWED')).toBe(true)
    expect(isRouteCode('UNKNOWN_API')).toBe(true)
    expect(isRouteCode('POOL_NOT_READY')).toBe(false)
    expect(errorLayer('POOL_NOT_READY')).toBe('data')
  })
})

describe('BL-ERR-01 响应增量不破坏契约', () => {
  it('errFields 只追加字段，不改动 error 文案', () => {
    const f = errFields('POOL_NOT_READY', '去题库重建')
    expect(f.code).toBe('POOL_NOT_READY')
    expect(f.retryable).toBe(true)
    expect(f.hint).toBe('去题库重建')
    // 合并后原字段仍在
    const merged = { error: '统一池未就绪', ...f }
    expect(merged.error).toBe('统一池未就绪')
    expect(merged.code).toBe('POOL_NOT_READY')
  })

  it('未登记的码被收敛为 INTERNAL 但保留原文（便于发现漏登记）', () => {
    const f = errFields('SOMETHING_NEW')
    expect(f.code).toBe('INTERNAL')
    expect(f.codeRaw).toBe('SOMETHING_NEW')
  })

  it('readErrorCode 兼容未迁移的旧响应（迁移期必须能跑）', () => {
    // 有 code → 直接用
    expect(readErrorCode({ error: 'x', code: 'POOL_NOT_READY' })).toBe('POOL_NOT_READY')
    // 无 code → 保守推断（只认语义明确的模式）
    expect(readErrorCode({ error: '方法不允许：/api/x 声明 GET，收到 POST' })).toBe('METHOD_NOT_ALLOWED')
    expect(readErrorCode({ error: 'Unknown API: /api/zzz' })).toBe('UNKNOWN_API')
    expect(readErrorCode({ error: '统一池未就绪' })).toBe('POOL_NOT_READY')
    // 认不出 → 空串（不瞎猜，避免污染聚合）
    expect(readErrorCode({ error: '某种没见过的错误' })).toBe('')
    // 畸形输入不抛
    expect(() => readErrorCode(null)).not.toThrow()
    expect(readErrorCode(null)).toBe('')
  })

  it('errSummary 截断长文案（日志不能打进整条响应）', () => {
    const s = errSummary({ error: 'x'.repeat(500), code: 'INTERNAL' })
    expect(s.message.length).toBeLessThanOrEqual(200)
    expect(s.code).toBe('INTERNAL')
    expect(typeof s.retryable).toBe('boolean')
  })
})

describe('BL-ERR-01 服务端接线', () => {
  it('方法守卫与未知 API 必须带错误码', () => {
    const src = readFamily('http')
    expect(src).toMatch(/errFields\('METHOD_NOT_ALLOWED'/)
    expect(src).toMatch(/errFields\('UNKNOWN_API'/)
  })

  it('状态码映射必须读机器码（不得只靠文案匹配）', () => {
    const src = readFamily('http')
    // cycle-76：映射已外提到 httpSupport.ts（纯函数，可单测）
    const support = fs.readFileSync(path.join(ROOT, 'src/server/httpSupport.ts'), 'utf8')
    const fn = support.match(/export function statusForPayload\(p: any\): number \{[\s\S]*?\n\}/)
    expect(fn, 'statusForPayload 未找到').toBeTruthy()
    expect(fn[0], '未读机器码').toMatch(/readErrorCode\(p\)/)
    // 码驱动的映射（文案兜底可以留，但不能是唯一路径）
    expect(fn[0]).toMatch(/code === 'METHOD_NOT_ALLOWED'/)
    expect(fn[0]).toMatch(/code === 'UNKNOWN_API'/)
  })

it('高频业务错误（池未就绪）必须带码', () => {
  // BL-SPLIT-03（AUDIT-03）：POOL_NOT_READY 分散在 poolApi 职责族（路由池 + poolSample 抽题器）
  const src = readFamily('poolApi')
  const hits = (src.match(/POOL_NOT_READY/g) || []).length
  expect(hits, '池未就绪未带错误码（至少 5 处）').toBeGreaterThanOrEqual(5)
})

  it('遥测必须按错误码聚合并能告警', () => {
    const tel = fs.readFileSync(path.join(ROOT, 'src/server/telemetry.ts'), 'utf8')
    expect(tel, 'errorCodes 维度缺失').toMatch(/errorCodes: Record<string, number>/)
    expect(tel, 'recordRequest 未接收错误码').toMatch(/errorCode\?: any/)
    // 快照必须透出（否则面板看不到）
    const snap = tel.match(/export function telemetrySnapshot[\s\S]*?\n\}/)
    expect(snap[0]).toMatch(/errorCodes:/)
    // 必须能把持续发生的可重试错误升级成告警（否则「对监控不可见」的洞没补上）
    expect(snap[0]).toMatch(/可重试但持续发生/)
  })

  it('http.ts 必须把错误码传给 recordRequest（否则聚合永远空）', () => {
    /**
     * ⚠️ BL-SPLIT-01 形态同步（第三次）：`readFamily('http')` 把 `telemetry.ts` 也纳入了
     * （它是本族成员——recordFinished/recordRequest 的定义处）。于是下面两条**负向**断言
     * 会撞上 `recordRequest` 的**定义本体与其唯一调用点**（那是合法实现，不是「手写第二份记账」）。
     *
     * 负向守卫要排除的从来不是「recordRequest 这个符号存在」，而是
     * **两条路由通道各自手写一份记账**。故扫描面剔除 telemetry.ts（定义处），只看路由层——
     * 这不是放宽，是让判据回到它本来要拦的形态（教训㊲：锚点对象搬家，判据要跟着走）。
     */
    /**
     * 扫描面剔除**解析点本身**的两个文件：
     *   · `telemetry.ts`  —— `recordRequest` / `readErrorCode` 的定义处
     *   · `httpSupport.ts` —— `statusForPayload` 里 `readErrorCode(p)` 的唯一合法消费点
     * 这两处「出现 readErrorCode」是设计，不是分叉；路由/引导层出现才是分叉。
     */
    const src = readFiles(FAMILIES.http.filter((f) => !/(telemetry|httpSupport)\.ts$/.test(f)))
    /**
     * ── BL-ERR-02（本守卫的第二形态）──
     *
     * 首版守卫锚定的是**独立端口那一条**记账语句（`recordRequest(..., code)`）。
     * 它确实把「独立端口会记码」固化了，却让**生产主通道**（attachWebRoute）
     * 的漏记长期无人发现——守卫只盯一处，就等于宣告另一处不重要。
     * 这正是「守卫与事实漂移」的同族：守卫锚的不是语义，是某一行文本。
     *
     * 现在判据改为**结构性**：两条通道都必须调同一个 `recordFinished`，
     * 且全文件不得再出现「手写 recordRequest + 自行解析错误码」的第二份实现。
     */
    /**
     * ⚠️ 首版这条断言只数调用次数（`recordFinished(telemetry,` ≥ 2）。
     * 变异验证当场揭穿它：把同源通道的参数从
     *   `recordFinished(telemetry, rel, status, body, t0, isDeclaredEndpoint(...))`
     * 删成 `recordFinished(telemetry, rel, status, body, t0)`（丢掉 declared 维度）
     * 后，调用次数仍是 2 → **测试仍然全绿**。
     * 这就是「守卫锚文本不锚语义」的又一次现场证据（教训㊲ 同族）。
     *
     * 现在按**通道**分别断言完整调用形态：每个通道必须同时给出
     * 「响应体」「t0」「declared 维度」三样，缺一即红。
     */
    /**
     * 锚**语义**（「declared 维度有传，且与被记的路径是同一个变量」），
     * 不锚**变量名**。
     *
     * 旧正则把第三个实参写死成 `DECLARED_ENDPOINT_SET`——那是 http.ts 里的模块级常量名。
     * 把引导逻辑拆到 `httpBootstrap.ts` 后，那里通过 `needDeps()` 解构拿到同名的
     * 局部变量 `declaredEndpointSet`（小驼峰）。**语义完全一致**（同一个 Set、
     * 同一条路径变量），但字面量变了 → 假红。
     * AGENTS.md 明确：「锚意图不锚文本形态。变量改名就假红」正是此例。
     */
    const callRe = /recordFinished\(telemetry,\s*(\w+),\s*status,\s*body,\s*t0,\s*isDeclaredEndpoint\(\1,\s*[A-Za-z_$][\w$]*\)\)/g
    const full = (src.match(callRe) || []).length
    expect(full, '两条通道都必须传完整 6 参（含 declared 维度）—— 同源 + 独立端口').toBeGreaterThanOrEqual(2)
    // 通道级判定：同源用 rel、独立端口用 path，两个变量名各出现一次
    expect(src, '同源通道未走 recordFinished').toMatch(/recordFinished\(telemetry,\s*rel,/)
    expect(src, '独立端口未走 recordFinished').toMatch(/recordFinished\(telemetry,\s*path,/)
    // 反向：不得再有裸 recordRequest 记账（否则又是第二份实现）
    expect(src, '出现裸 recordRequest 记账 = 第二份实现，会再次漂移').not.toMatch(/\brecordRequest\(telemetry/)
    expect(src, 'import 了 recordRequest 就说明有人想再手写一份').not.toMatch(/import[^\n]*\brecordRequest\b/)
    // 不得在路由层自己解析错误码（解析点唯一在 telemetry.errorCodeOf）
    // 同上：telemetry.ts 是定义处（已从扫描面剔除），这里判的是**路由层**有没有另写一份解析。
    expect(src, '路由层自行解析错误码 = 解析点分叉').not.toMatch(/readErrorCode\(/)
  })

  /**
   * ── BL-ERR-02 行为级断言（不是看代码，是看它真的记账）──
   *
   * 静态守卫能保证「调用了 recordFinished」，但保证不了「解析真的有效」。
   * 本组直接喂三种真实响应体，断言聚合结果符合预期——
   * 这就是「度量口径必须可计算，不能靠看起来对」的落实。
   */
  it('recordFinished 真的把业务错误码记进聚合（行为级）', async () => {
    const { createTelemetry, recordFinished, telemetrySnapshot } = await import('../../dist/server/telemetry.js')
    const t = createTelemetry()
    // ① 业务错误刻意返回 200 —— 状态码维度看不见，错误码维度必须看见
    recordFinished(t, '/api/pool/questions', 200, JSON.stringify({ error: '统一池未就绪', code: 'POOL_NOT_READY' }), 0, true)
    let snap = telemetrySnapshot(t, 1, Date.now())
    expect(snap.errorCodes.all.POOL_NOT_READY, '业务错误码未入聚合').toBe(1)
    expect(snap.endpoints['/api/pool/questions'].errors, '业务错误不应计入 HTTP 错误数（口径分离）').toBe(0)

    // ② 正常响应不该产生噪声码
    recordFinished(t, '/api/status', 200, JSON.stringify({ app: 'dsh-kaogong' }), 0, true)
    snap = telemetrySnapshot(t, 1, Date.now())
    expect(snap.errorCodes.total, '正常响应产生了错误码噪声').toBe(1)

    // ③ 传输层错（413）既计 errors 也应能被看见
    recordFinished(t, '/api/check', 413, JSON.stringify({ error: '请求体超过上限', code: 'PAYLOAD_TOO_LARGE' }), 0, true)
    snap = telemetrySnapshot(t, 1, Date.now())
    expect(snap.endpoints['/api/check'].errors, '4xx 未计入 HTTP 错误数').toBe(1)
    expect(snap.errorCodes.all.PAYLOAD_TOO_LARGE).toBe(1)

    // ④ 非 JSON 体（图片/纯文本）不得抛错、不得臆造码
    expect(() => recordFinished(t, '/api/kg-img', 404, 'not found', 0, true)).not.toThrow()
    snap = telemetrySnapshot(t, 1, Date.now())
    expect(snap.errorCodes.total, '非 JSON 体臆造了错误码').toBe(2)
  })

  it('可重试码高频出现必须升级成告警（否则「持续发生」无人知）', async () => {
    const { createTelemetry, recordFinished, telemetrySnapshot } = await import('../../dist/server/telemetry.js')
    const t = createTelemetry()
    for (let i = 0; i < 21; i++) {
      recordFinished(t, '/api/pool/questions', 200, JSON.stringify({ error: '未就绪', code: 'POOL_NOT_READY' }), 0, true)
    }
    const snap = telemetrySnapshot(t, 1, Date.now())
    const hit = (snap.alerts || []).find((a) => /POOL_NOT_READY/.test(a.msg))
    expect(hit, '可重试码 21 次仍未告警').toBeTruthy()
    expect(hit.level, '告警级别应为 warn').toBe('warn')
    expect(hit.msg, '告警文案未说明可重试').toMatch(/可重试/)
  })
})
