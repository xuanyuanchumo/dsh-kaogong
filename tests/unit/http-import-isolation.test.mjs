/**
 * 回归（研究 73）：导入 HTTP 装配模块不等于启动插件，不能在求值时迁移/建库/写日志。
 * 负向事故：未设 KG_DATA_DIR 的裸 import 曾触发真实库两项后台维护写入。
 * 本测试只操作 mkdtemp 自有根，并在自建子进程显式覆写 KG_DATA_DIR/DSH_HOME/KG_REPOS_DIR。
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'

const freePort = () => new Promise((resolvePort, reject) => {
  const s = createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close((err) => err ? reject(err) : resolvePort(port))
  })
})

describe('HTTP module import isolation and explicit activation', () => {
  it('bare import has zero filesystem/DB side effects; idle shutdown is inert; explicit start activates in scratch', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'kg-http-import-'))
    const canary = join(scratch, 'data-must-stay-absent')
    const port = await freePort()
    const child = [
      "import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "import { pathToFileURL } from 'node:url'",
      "const http = await import(process.env.KG_TEST_HTTP_URL)",
      "const root = process.env.KG_DATA_DIR",
      "await new Promise(r => setTimeout(r, 400))",
      "const pureInfo = http.rootInfo()",
      "const idle = await http.shutdown(300)",
      "const existsAfterIdle = existsSync(root)",
      "console.log('IMPORT_OBSERVED=' + JSON.stringify({ app: pureInfo.app, exists: existsSync(root), idle, existsAfterIdle }))",
      "if (existsSync(root)) process.exit(12)",
      // 显式启动时，仅在这个自有根创建已迁移标记，避免读取包内数据源。
      "mkdirSync(root, { recursive: true })",
      "writeFileSync(join(root, '.migrated'), JSON.stringify({ testFixture: true }))",
      "const started = await http.startServer(Number(process.env.KG_TEST_PORT), { publishRuntime: false, prewarm: false })",
      "const base = 'http://127.0.0.1:' + started.port",
      "const location = await (await fetch(base + '/api/data-location')).json()",
      "const status = await (await fetch(base + '/api/status')).json()",
      "const files = readdirSync(root).sort()",
      "const closed = await started.shutdown(1500)",
      "const again = await http.shutdown(1500)",
      "console.log('EXPLICIT_OBSERVED=' + JSON.stringify({ adopted: started.adopted, migration: location.migration?.status, version: status.version, dbPath: status.dbPath, files, closed, again }))",
    ].join('\n')
    try {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
        encoding: 'utf8', timeout: 30000, windowsHide: true,
        env: {
          ...process.env,
          KG_TEST_HTTP_URL: pathToFileURL(resolve('dist/server/http.js')).href,
          KG_TEST_PORT: String(port),
          KG_DATA_DIR: canary,
          KG_REPOS_DIR: join(scratch, 'synthetic-repos'),
          DSH_HOME: join(scratch, 'synthetic-dsh-home'),
        },
      })
      expect(r.error, 'probe subprocess should finish within deadline').toBeUndefined()
      expect(r.status, r.stderr || r.stdout).toBe(0)
      const line = (prefix) => {
        const raw = r.stdout.split(/\r?\n/).find(x => x.startsWith(prefix))
        expect(raw, 'missing subprocess evidence: ' + prefix).toBeTruthy()
        return JSON.parse(raw.slice(prefix.length))
      }
      const imported = line('IMPORT_OBSERVED=')
      expect(imported.app).toBe('dsh-kaogong')
      expect(imported.exists, 'import must not create or touch data root').toBe(false)
      expect(imported.idle).toMatchObject({ timedOut: false, alreadyDisposed: false, components: [] })
      // 仅导入+shutdown 仍不得触发初始化或创建日志目录；清理已有资源不等同于启动。
      expect(imported.existsAfterIdle).toBe(false)
      const explicit = line('EXPLICIT_OBSERVED=')
      expect(explicit.adopted).toBe(false)
      expect(['not-needed', 'migrated', 'already-migrated']).toContain(explicit.migration)
      expect(explicit.version).toBe(JSON.parse(readFileSync(resolve('package.json'), 'utf8')).version)
      // Windows/POSIX 都要核对真实落盘位置：不得在断言里硬编码反斜杠分隔符。
      expect(isAbsolute(explicit.dbPath)).toBe(true)
      expect(resolve(explicit.dbPath)).toBe(resolve(canary, '.kaogong.db'))
      expect(explicit.files).toContain('.kaogong.db')
      expect(explicit.closed).toMatchObject({ closed: true, timedOut: false })
      expect(explicit.again).toMatchObject({ timedOut: false })

      // 形态守卫：防止回退到模块求值期激活；与行为回归互证（错版本编译产物会被 dist 断言发现）。
      const src = readFileSync(resolve('src/server/http.ts'), 'utf8')
      expect(src).not.toMatch(/^getRepoRoot\(\)\s*\/\//m)
      expect(src).toMatch(/\r?\n\s*ensureRuntimeInitialized\(\)\s*\r?\n\s*generationMounted\s*=\s*true/)
      expect(src).toMatch(/\bget migration\(\)\s*\{\s*return\s+[A-Za-z_$][\w$]*\s*\}/)
      expect(src).toMatch(/import \{ configureHttpBootstrap, attachWebRoute as attachBootstrapWebRoute, startServer as startBootstrapServer \}/)
      expect(src).not.toMatch(/\bconst MIGRATION\s*=\s*migratePkgData\(\)/)
      const compiled = readFileSync(resolve('dist/server/http.js'), 'utf8')
      expect(compiled).toContain('export const startServer = async')
      expect(compiled).toMatch(/export const attachWebRoute = \(/)
    } finally {
      const expected = resolve(scratch)
      const insideTmp = relative(resolve(tmpdir()), expected)
      // 仅清本测试 mkdtemp 子目录；POSIX 同样能跑，且拒绝 ".." 或绝对路径越界。
      if (insideTmp && insideTmp !== '..' && !insideTmp.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && !isAbsolute(insideTmp)) rmSync(expected, { recursive: true, force: true })
    }
  })
})
