/** Vitest 聚合入口：用原生 Node 执行 Cordis Loader 真实挂载/卸载，隔离于转换器模块图。 */
import { test, expect } from 'vitest'
import { spawn } from 'node:child_process'
import path from 'node:path'

test('BL-LIFE-03 真实 Loader 异步卸载、写队列不丢数据、旧端口释放、同模块实例重挂载', async () => {
  const cwd = path.resolve(import.meta.dirname, '..', '..')
  const out = await new Promise((resolve) => {
    const lines = []
    const child = spawn(process.execPath, [path.join(cwd, 'tests', 'e2e', 'lifecycle.test.mjs')], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', d => lines.push(String(d)))
    child.stderr.on('data', d => lines.push(String(d)))
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 15_000)
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, output: lines.join('') }) })
  })
  expect(out.output, '原生 e2e 输出:\n' + out.output).toContain('lifecycle-e2e: ')
  expect(out.code, '原生 e2e 输出:\n' + out.output).toBe(0)
}, 20_000)
