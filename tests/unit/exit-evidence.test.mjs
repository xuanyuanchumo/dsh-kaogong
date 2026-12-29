/** 取证与配置不变量：只读检查，不执行任何外部更新或重启真实宿主。 */
import { describe, test, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
const root = resolve(import.meta.dirname, '..', '..')
const read = p => readFileSync(resolve(root, p), 'utf8')
describe('退出证据：协议与运行时约束', () => {
  test('插件预算小于宿主内部硬退线，且不从插件调用 process.exit', () => {
    const host = read('src/host/index.ts'); const http = read('src/server/http.ts'); const owned = read('src/server/ownedWorker.ts')
    expect(http).toMatch(/export async function shutdown\(graceMs\s*=\s*(\d+)/)
    const budget = Number(http.match(/export async function shutdown\(graceMs\s*=\s*(\d+)/)[1])
    expect(budget).toBeGreaterThanOrEqual(1000); expect(budget).toBeLessThan(5000)
    expect(host).not.toMatch(/\bprocess\.exit\s*\(/)
    expect(owned).not.toMatch(/timer\s*=[\s\S]{0,220}resolveStopped/) // 结果宽限不能直接兑现 stopped
    expect(http).not.toMatch(/^import[\s\S]*httpRuntimeState\.js/m)
  })
  test('旧运行时退役后只保留统一代次收尾；清理入口唯一', () => {
    expect(() => read('src/server/httpRuntimeState.ts')).toThrow()
    const host = read('src/host/index.ts')
    expect(host).not.toContain('cleanupHostRuntime')
    expect(host).toContain('ctx.effect(() => stopInstance')
    expect(host).toMatch(/ctx\.inject\(\['webServer'\]/)
  })
  test('测试不把真实生产默认数据根作为对账外样本', () => {
    const tests = readdirSync(resolve(root, 'tests/unit')).filter(n => n.endsWith('.mjs'))
    expect(tests.length).toBeGreaterThan(10)
    const e2e = read('tests/e2e/lifecycle.test.mjs')
    expect(e2e).toContain('mkdtempSync')
    expect(e2e).toContain('KG_DATA_DIR: dataDir')
    expect(e2e).toContain('entry.fiber.dispose()')
    expect(read('package.json')).toContain('tests/e2e/loader.test.mjs')
  })
})
