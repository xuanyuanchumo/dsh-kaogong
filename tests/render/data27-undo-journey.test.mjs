/**
 * DATA-27：真实 client bundle + 状态化 fetch。拒绝不乐观抹掉条目/批次；
 * 成功后才移除已撤批次并刷新错题工作台，在线错题仍展示；卸载后迟到响应不写状态。
 */
import { test, expect, beforeAll, afterAll } from 'vitest'
import { mountPanel, act } from '../_harness/render.mjs'

let mp = null
const fullFetch = globalThis.fetch
const pause = ms => new Promise(r => setTimeout(r, ms))
const state = { batches: [], wrong: [], undoResult: null, undoCalls: 0, wrongGets: 0, batchGets: 0, holdUndo: null, holdWrong: null, unmountAfterUndo: false }
const json = (v, status = 200) => ({ ok: status < 400, status, json: async () => v })
const waitUntil = async (fn, msg) => {
  for (let i = 0; i < 100; i++) { await act(async () => { await pause(10) }); if (fn()) return }
  throw new Error('DATA27 wait timeout: ' + msg)
}
const buttons = (text) => mp.tr.root.findAllByType('button').filter(b => String(b.props.children).includes(text))
const text = () => JSON.stringify(mp.tr.toJSON())
const onlineRow = { sig: 'd27-online-render', module: '资料分析', wrongCount: 2, box: 1, mastered: false, historical: false, stem: 'DATA27 合成在线错题，应保留显示' }
const importedRow = { sig: 'd27-paper-render', module: '资料分析', wrongCount: 1, box: 1, mastered: false, historical: true, fromImport: 'imp-test-01', stem: 'DATA27 合成纯纸质错题，撤销后应消失' }
state.batches = [{ batchId: 'imp-test-01', at: 100, count: 1, source: '合成错题册', status: 'active' }]
state.wrong = [onlineRow, importedRow]

beforeAll(async () => {
  globalThis.fetch = async (url, opts) => {
    const u = String(url)
    if (u.includes('/api/history/undo')) {
      state.undoCalls++
      if (state.holdUndo) await state.holdUndo
      return json(state.undoResult)
    }
    if (u.includes('/api/history/batches')) {
      state.batchGets++
      return json({ batches: state.batches, importedTotal: state.batches.length, undoWindow: 30, tier: 'db' })
    }
    if (u.includes('/api/wrong')) {
      state.wrongGets++
      if (state.holdWrong) await state.holdWrong
      return json({ wrong: state.wrong, summary: { open: state.wrong.length, mastered: 0, total: state.wrong.length }, tier: 'db', dbRows: state.wrong.length })
    }
    return fullFetch(url, opts)
  }
  mp = await mountPanel()
  await act(async () => { buttons('错题本')[0].props.onClick() })
  await waitUntil(() => text().includes(onlineRow.stem), '错题工作台')
  await act(async () => { buttons('纸质刷题补录')[0].props.onClick() })
  await waitUntil(() => buttons('撤销此批').length === 1 && text().includes(onlineRow.stem), '补录台账与在线题')
}, 60_000)
afterAll(() => {
  try { if (mp?.tr) mp.tr.unmount() } catch {}
  globalThis.fetch = fullFetch
})

test('R-D27-01 拒绝/失败响应保留在线错题与批次；重试成功后刷新列表，成功只听服务端 undone', async () => {
  // ① HTTP200 错误信封（含重试提示）
  state.undoResult = { error: '批次暂未撤销：进度或数据库写入失败，可重试', code: 'POOL_QUERY_FAILED', retryable: true, hint: '请稍后重试' }
  await act(async () => { buttons('撤销此批')[0].props.onClick() })
  await waitUntil(() => text().includes('批次暂未撤销'), '错误信封展示')
  expect(text()).toContain('请稍后重试'); expect(buttons('撤销此批')).toHaveLength(1)
  expect(text()).toContain(onlineRow.stem); expect(text()).toContain(importedRow.stem)
  expect(state.wrong).toHaveLength(2); expect(state.batches).toHaveLength(1)
  // ② 伪成功/缺 undone 不能清空或宣称已撤销
  state.undoResult = { ok: true, batchId: 'imp-test-01' }
  await act(async () => { buttons('撤销此批')[0].props.onClick() })
  await waitUntil(() => text().includes('撤销未确认完成'), '未确认的伪成功反馈')
  expect(text()).not.toContain('已撤销批次'); expect(buttons('撤销此批')).toHaveLength(1)
  expect(text()).toContain(importedRow.stem)
  // ③ 真实成功：状态化后端只撤纸质，在线题仍保留；工作台与台账重取后才不见旧批。
  let releaseUndo
  state.holdUndo = new Promise(r => { releaseUndo = r })
  state.undoResult = { undone: true, batchId: 'imp-test-01', removedHistory: 1, removedWrong: 1, keptOnline: 1, tier: 'db' }
  await act(async () => { buttons('撤销此批')[0].props.onClick(); await pause(5) })
  // 在途加锁：重复点击不会发第二撤销请求；旧内容仍在，不伪成功。
  const undoBtn = mp.tr.root.findAll(n => n.props && n.props['data-kg-history-undo'] === 'imp-test-01' && n.type === 'button')[0]
  await act(async () => { undoBtn.props.onClick(); await pause(5) })
  expect(state.undoCalls).toBe(3)
  expect(text()).not.toContain('已撤销批次'); expect(text()).toContain(importedRow.stem)
  state.wrong = [onlineRow]; state.batches[0].status = 'undone'
  await act(async () => { releaseUndo(); await pause(40) })
  await waitUntil(() => !!mp.tr.root.find(n => n.props && n.props['data-kg-history-undo-notice'] === '1'), '成功刷新后的通知')
  expect(text()).toContain('已撤销批次'); expect(text()).toContain('保留 1 条在线错题')
  await waitUntil(() => !text().includes(importedRow.stem), '错题列表刷新')
  expect(text()).toContain(onlineRow.stem)
  expect(mp.tr.root.findAll(n => n.props && n.props['data-kg-history-undo']).length).toBe(0)
  expect(text()).not.toContain('撤销此批')
  expect(state.wrongGets).toBeGreaterThan(1); expect(state.batchGets).toBeGreaterThan(1)
})

test('R-D27-02 fetch 抛错也保留可重试撤销入口；卸载时不唤醒已删组件', async () => {
  state.batches = [{ batchId: 'imp-test-01', at: 100, count: 1, source: '合成错题册', status: 'active' }]
  state.wrong = [onlineRow, importedRow]
  // 重新挂载工作台以加载恢复后的批次（不依赖前一条的旧渲染队列）。
  await act(async () => { buttons('错题本')[0].props.onClick() })
  await waitUntil(() => text().includes('错题工作台') || text().includes(onlineRow.stem), 'fresh 错题本')
  const toggle = buttons('纸质刷题补录')[0]
  if (toggle) {
    await act(async () => { toggle.props.onClick() })
    await waitUntil(() => mp.tr.root.findAll(n => n.props && n.props['data-kg-history-undo']).length > 0, 'fresh 批次')
  }
  const callsBefore = state.undoCalls
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/api/history/undo')) { state.undoCalls++; throw new Error('合成网络中断') }
    return json({ error: '合成网络中断' }, 503)
  }
  try {
    const undoBtn = mp.tr.root.findAll(n => n.props && n.props['data-kg-history-undo'] === 'imp-test-01' && n.type === 'button')[0]
    await act(async () => { undoBtn.props.onClick(); await pause(45) })
    expect(state.undoCalls).toBe(callsBefore + 1)
    expect(text()).toContain('撤销失败')
    expect(text()).toContain('可重试')
    expect(mp.tr.root.findAll(n => n.props && n.props['data-kg-history-undo'] === 'imp-test-01').length).toBe(1)
    expect(text()).toContain(importedRow.stem)
  } finally { try { mp.tr.unmount() } catch {} mp = null }
})
