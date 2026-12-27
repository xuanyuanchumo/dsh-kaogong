/** Vitest 聚合入口：用原生 Node 执行 Cordis Loader 真实挂载/卸载，隔离于转换器模块图。 */
import { test, expect } from 'vitest'
import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const cwd = path.resolve(import.meta.dirname, '..', '..')
const cli = path.resolve(cwd, '..', '_dshcli')
function hasPeer(base) {
  if (!fs.existsSync(path.join(base, 'package.json'))) return false
  try {
    const req = createRequire(path.join(base, 'package.json'))
    req.resolve('@deepseek-ai/cordis')
    req.resolve('@deepseek-ai/cordis-plugin-loader')
    return true
  } catch { return false }
}
const peerAvailable = [cli, cwd].some(hasPeer)
// peer 缺失只能走 CI 显式允许的缺省缺口，不把空跑算绿；本地必须真实执行。
const peerOptional = process.env.KG_OPTIONAL_PEER_TESTS === '1' && process.env.CI === 'true' && !hasPeer(cwd)

test.skipIf(!peerAvailable && peerOptional)('BL-LIFE-03 真实 Loader 异步卸载、写队列不丢数据、旧端口释放、同模块实例重挂载', async () => {
  const out = await new Promise((resolve) => {
    const lines = []
    const child = spawn(process.execPath, [path.join(cwd, 'tests', 'e2e', 'lifecycle.test.mjs')], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', d => lines.push(String(d)))
    child.stderr.on('data', d => lines.push(String(d)))
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 15_000)
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, output: lines.join('') }) })
  })
  expect(out.output, '原生 e2e 输出:\n' + out.output).toMatch(/lifecycle-e2e: \d+ passed/)
  expect(out.code, '原生 e2e 输出:\n' + out.output).toBe(0)
  if (out.output.includes('不可验证')) throw new Error('Loader 不可验证：缺少实际 Cordis peer，不能当通过')
}, 20_000)
