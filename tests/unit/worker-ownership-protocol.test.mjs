/** 所有权协议直测：真实句柄不因时钟过期被判为已释放；结果、退出、取消各自守恒。 */
import { describe, test, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startOwnedWorker } from '../../dist/server/ownedWorker.js'

class FakeWorker extends EventEmitter {
  terminated = false
  threadId = 101
  finishTerminate = null
  postMessage(msg) { this.lastMessage = msg }
  terminate() { this.terminated = true; return new Promise(resolve => { this.finishTerminate = resolve }) }
}
const delay = ms => new Promise(r => setTimeout(r, ms))
function run(spawn) {
  return startOwnedWorker({
    spawn, onFailure: reason => ({ ok: false, error: reason }), cancelMessage: reason => ({ type: 'cancel', reason }),
    hardCancel: reason => ({ ok: false, canceled: true, error: reason }),
    onMessage(m, owner) { if (m?.type === 'done') owner.finish(m) },
  })
}

describe('单任务所有权：不伪装线程退出', () => {
  test('结果可先交付；真实 exit 前 stopped 不兑现，晚 terminate 不改写成功', async () => {
    const w = new FakeWorker()
    const task = run(async () => w)
    while (!w.listenerCount('message')) await delay(1)
    w.emit('message', { type: 'done', value: 22 })
    expect(await task.promise).toEqual({ type: 'done', value: 22 })
    let stopped = false; void task.stopped.then(() => { stopped = true })
    await delay(20)
    expect(w.terminated).toBe(true); expect(stopped).toBe(false); expect(task.active).toBe(true)
    w.emit('error', new Error('exit race'))
    expect(await task.promise).toEqual({ type: 'done', value: 22 })
    w.emit('exit', 1, null)
    expect(task.active).toBe(false); await task.stopped; expect(stopped).toBe(true); expect(task.delivered).toBe(true)
  })
  test('取消先于工厂交付：不建线程；迟到工厂不误声称回收', async () => {
    let release
    const gate = new Promise(r => { release = r })
    let made = 0
    const late = new FakeWorker(); late.finishTerminate = () => {}
    const task = run(async () => { await gate; if (task.active) made++; return late })
    await delay(2); task.cancel('卸载')
    expect(await task.promise).toMatchObject({ ok: false, canceled: true })
    await task.stopped
    expect(made).toBe(0); expect(late.terminated).toBe(false)
    release(); await delay(5); expect(made).toBe(0)
  })
  test('取消只发一次；宽限结果不阻断真实 exit 关闭', async () => {
    const w = new FakeWorker()
    const task = run(async () => w)
    while (!w.listenerCount('message')) await delay(1)
    task.cancel('卸载', 22); task.cancel('重复', 22)
    expect(w.lastMessage).toEqual({ type: 'cancel', reason: '卸载' })
    expect(await task.promise).toMatchObject({ ok: false, canceled: true })
    let stopped = false; void task.stopped.then(() => { stopped = true })
    await delay(12); expect(stopped).toBe(false)
    w.emit('exit', 1, 'SIGTERM')
    expect(task.active).toBe(false); await task.stopped; expect(stopped).toBe(true)
    w.finishTerminate(1); w.emit('exit', 1, 'SIGTERM'); await task.stopped
    expect(await task.promise).toMatchObject({ ok: false, canceled: true })
  })
  test('工厂启动异常交付失败，但无句柄时仍收敛', async () => {
    const task = run(async () => { throw new Error('注入工厂失败') })
    expect(await task.promise).toMatchObject({ ok: false, error: expect.stringContaining('注入工厂失败') })
    await task.stopped; expect(task.active).toBe(false)
  })
})
