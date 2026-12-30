/** DATA-12：真实编译 NativeReposView 的 HTTPS 传输策略、错误提示与配置草稿保留。无网络或生产写。 */
import { test, expect, afterEach, afterAll } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const React = require('react'), TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.React = React; globalThis.h = React.createElement; globalThis.require = require
const { NativeReposView } = await import('../../dist/client/views/repos-view.js')
delete globalThis.require
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const plain = node => Array.isArray(node) ? node.map(plain).join('') : node == null || typeof node === 'boolean' ? ''
  : typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node.children) ? plain(node.children) : node.props ? plain(node.props.children) : ''
const buttons = view => view.root.findAllByType('button')
const btn = (v, txt) => buttons(v).find(b => plain(b.props.children).trim() === txt)
const input = v => v.root.findAllByType('input').find(i => i.props['aria-label'] === 'HTTPS 镜像前缀')
async function action(fn) { await act(async () => { await fn(); await flush() }) }
const repo = (key, tier, present, job = null) => ({ key, tier, size: '1MB', desc: key, upstream: '', present, isGit: present, files: 2, health: present ? 'ok' : 'absent', lastCommitAt: null, job })
const state = { mirror: '', calls: [] }
let view; let api
afterEach(async () => { if (view) { const v = view; view = null; await act(async () => v.unmount()) }; delete globalThis.IS_REACT_ACT_ENVIRONMENT })
afterAll(() => { delete globalThis.React; delete globalThis.h; return void (globalThis.IS_REACT_ACT_ENVIRONMENT = true) })
function make(status) {
  api = async (p, opts) => {
    state.calls.push(String(p))
    if (p === '/repos') return status()
    if (p === '/data-location') return { userDataRoot: 'D:/synthetic-d12-data', source: 'managed-default', migration: { status: 'migrated' } }
    if (p === '/repos/config') {
      const body = JSON.parse(opts.body)
      if (/^http:\/\//i.test(body.mirror)) return { error: '镜像前缀须使用 HTTPS；不使用明文 HTTP', code: 'MIRROR_INVALID', hint: '填写不含凭据/查询串的 HTTPS 前缀' }
      state.mirror = body.mirror.replace(/\/+$/, '') + '/'
      return { ok: true, config: { mirror: state.mirror } }
    }
    throw new Error('unexpected endpoint ' + p)
  }
}
test('D12R-01 工作台显示 HTTPS/证书策略与实际失败路径；错误和提示独立可见，日志可展开', async () => {
  const failed = { state: 'failed', action: 'clone', code: 'REPO_NETWORK_FAILED', error: 'Git HTTPS 连接或传输失败', hint: '检查 HTTPS_PROXY/NO_PROXY 与网络后重试', log: ['[https] mirror 失败', '[https] direct 失败'], attempts: [{ route: 'mirror', outcome: 'error', code: 'REPO_NETWORK_FAILED' }, { route: 'direct', outcome: 'error', code: 'REPO_NETWORK_FAILED' }] }
  make(() => ({ root: 'D:/synthetic-d12-repos', rootSource: 'config', mirror: '', transport: { protocol: 'https-git', httpVersion: 'HTTP/1.1', tlsVerify: true, mirrorConfigured: false, mirrorValid: true },
    previousRoot: null, previousRootRepos: 0, diskFreeMB: 12000, recentJobs: [], self: { version: '1.55.1' }, repos: [repo('sakib', 'optional', false, failed)], summary: { total: 1, present: 0, requiredMissing: [], running: 0, health: { ok: 0, absent: 1 } } }))
  await act(async () => { view = TestRenderer.create(React.createElement(NativeReposView, { api })); await flush() })
  const text = plain(view.toJSON())
  expect(text).toContain('当前传输: HTTPS (HTTP/1.1)'); expect(text).toContain('证书校验开启'); expect(text).toContain('未配置镜像'); expect(text).toContain('留空直连')
  expect(text).not.toContain('→')
  const alert = view.root.findAll(n => n.props?.role === 'alert').map(n => plain(n)).join(' ')
  expect(alert).toContain('Git HTTPS 连接或传输失败'); expect(alert).toContain('检查 HTTPS_PROXY/NO_PROXY'); expect(alert).toContain('GitHub HTTPS（error / REPO_NETWORK_FAILED）')
  await action(() => btn(view, '查看日志').props.onClick())
  expect(plain(view.toJSON())).toContain('[https] mirror 失败'); expect(plain(view.toJSON())).toContain('[https] direct 失败')
  // 清理未确认同样显式可见，不能把终态 cancelled/failed 当无序残留。
  state.calls.length = 0; let wrote = 0
  api = async (p) => { if (p === '/repos') return { root: 'D:/synthetic-d12-repos', rootSource: 'config', mirror: '', transport: { mirrorConfigured: false, mirrorValid: true }, previousRoot: null, previousRootRepos: 0, diskFreeMB: 12000, recentJobs: [], self: {}, repos: [repo('sakib', 'optional', false, { ...failed, cleanupPending: true, hint: '自有临时目录暂未清理' })], summary: { total: 1, present: 0, requiredMissing: [], running: 0, health: { absent: 1 } } }; wrote++; return { error: 'unexpected-write-to-repos' } }
  await action(async () => { view.unmount() }); view = null
  await act(async () => { view = TestRenderer.create(React.createElement(NativeReposView, { api })); await flush() })
  expect(view.root.findAll(n => n.props?.role === 'alert').map(n => plain(n)).join(' ')).toContain('自有临时目录暂未清理')
  expect(plain(view.toJSON())).toContain('查看日志')
  // 独立新 api 的 GET /repos 被调用；它不是写操作，旧 Api mock 的调用记录保持清零。
  expect(wrote).toBeGreaterThanOrEqual(1); expect(state.calls).toEqual([])
})
test('D12R-02 配置保存失败保留用户草稿且不 reload；修正为纯 HTTPS 后成功回显规范化值', async () => {
  state.mirror = ''; state.calls = []
  make(() => ({ root: 'D:/synthetic-d12-repos', rootSource: 'config', mirror: state.mirror, transport: { mirrorConfigured: !!state.mirror, mirrorValid: true }, previousRoot: null, previousRootRepos: 0, diskFreeMB: 16000, recentJobs: [], self: {}, repos: [repo('alpha', 'required', true)], summary: { total: 1, present: 1, requiredMissing: [], running: 0, health: { ok: 1 } } }))
  await act(async () => { view = TestRenderer.create(React.createElement(NativeReposView, { api })); await flush() })
  const setMirror = value => action(() => input(view).props.onChange({ target: { value } }))
  const save = () => action(() => btn(view, '保存镜像').props.onClick())
  const before = state.calls.length
  await setMirror('http://mirror.example.org/')
  await save()
  expect(input(view).props.value).toBe('http://mirror.example.org/')
  expect(plain(view.toJSON())).toContain('镜像前缀须使用 HTTPS'); expect(plain(view.toJSON())).toContain('填写不含凭据/查询串的 HTTPS 前缀')
  expect(state.calls.slice(before)).toEqual(['/repos/config']) // 失败未调用 GET /repos 覆写草稿
  await setMirror('https://gh-proxy.com')
  await save()
  expect(input(view).props.value).toBe('https://gh-proxy.com/')
  // 失败时正确的结果提示消失但保留草稿；成功后仅再取一次 /repos 规范化回显。
  expect(state.calls.slice(before)).toEqual(['/repos/config', '/repos/config', '/repos'])
  expect(plain(view.toJSON())).not.toContain('镜像前缀须使用 HTTPS')
  expect(plain(view.toJSON())).toContain('镜像失败可回落直连')
})
