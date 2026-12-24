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
    const src = fs.readFileSync(path.join(ROOT, 'src/server/http.ts'), 'utf8')
    expect(src).toMatch(/errFields\('METHOD_NOT_ALLOWED'/)
    expect(src).toMatch(/errFields\('UNKNOWN_API'/)
  })

  it('状态码映射必须读机器码（不得只靠文案匹配）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/server/http.ts'), 'utf8')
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
    const src = fs.readFileSync(path.join(ROOT, 'src/server/poolApi.ts'), 'utf8')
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
    const src = fs.readFileSync(path.join(ROOT, 'src/server/http.ts'), 'utf8')
    expect(src).toMatch(/recordRequest\(telemetry, path, Date\.now\(\) - t0, status >= 400, isDeclaredEndpoint\(path, DECLARED_ENDPOINT_SET\), code\)/)
  })
})
