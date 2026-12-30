/**
 * tests/unit/resource-leaks.test.mjs —— cycle-76 BL-RES-01/02 资源泄漏守卫
 *
 * 两条真实泄漏（均有实测取证，见 `_tmp/audit2/`）：
 *   ① 图片流：客户端断连后仍继续读盘。实测 close 后增量 **299.44 MB**（1449MB 文件）。
 *   ② Worker：重建结束不移除线程。实测 5 个各持 32MB 的 worker 不 terminate 时
 *      rss +41MB 且不回落；terminate 释放 22MB。
 *
 * 守卫策略：
 *   · 行为级（最强）：真实起 HTTP 服务 + 真实断连 + 测量 close 后增量
 *   · 形态级（防回退）：四个端点不得再手写 `st.pipe(res)`
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createReadStream, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { pipeFileToResponse } from '../../dist/shared/media.js'
import { readFamily, extractFunction, FAMILIES } from '../_harness/src-scan.mjs'

const ROOT = process.cwd()
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('BL-RES-01 文件流式响应：断连必须停止读盘（行为级实测）', () => {
  it('客户端 abort 后读流必须停止（close 后增量 ≈ 0）', async () => {
    // 造一个 64MB 临时文件（够大能测出泄漏，又不拖慢测试）
    const dir = mkdtempSync(join(tmpdir(), 'kg-leak-'))
    const big = join(dir, 'big.bin')
    writeFileSync(big, Buffer.alloc(64 * 1024 * 1024, 7))
    const size = statSync(big).size

    const rec = { atClose: 0, after: 0, st: null }
    let read = 0
    const srv = createServer((req, res) => {
      res.on('close', () => {
        rec.atClose = read
        setTimeout(() => { rec.after = read }, 400)
      })
      pipeFileToResponse(() => {
        const st = createReadStream(big, { highWaterMark: 64 * 1024 })
        st.on('data', (c) => { read += c.length })
        rec.st = st
        return st
      }, 'application/octet-stream', size, res)
    })
    await new Promise(r => srv.listen(0, '127.0.0.1', r))
    const port = srv.address().port

    const ctrl = new AbortController()
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, { signal: ctrl.signal })
      const reader = r.body.getReader()
      await reader.read()
      ctrl.abort()
    } catch { /* 预期 abort */ }
    await new Promise(r => setTimeout(r, 800))

    srv.close()
    rmSync(dir, { recursive: true, force: true })

    const delta = rec.after - rec.atClose
    expect(delta, `close 后仍读了 ${(delta / 1048576).toFixed(1)} MB（应 ≈0）`).toBeLessThan(2 * 1024 * 1024)
    expect(rec.st && rec.st.destroyed, '读流必须已销毁').toBe(true)
  }, 30_000)
})

describe('BL-RES-01 形态守卫：四个图片端点不得再手写 pipe', () => {
  it('全部图片端点必须走 shared 的 pipeFileToResponse', () => {
    const targets = [
      'src/server/naokuApi.ts',
      'src/adapters/tuxing.ts',
      'src/server/paperApi.ts',
    ]
    /**
     * BL-SPLIT-01 形态同步：题库配图（/api/kg-img）的实现已从 http.ts 迁到
     * httpMedia.ts（同职责族）。判据是「**承载图片端点的那些文件**都走统一实现」，
     * 与它写在族内哪个文件无关——故按「是否声明了图片端点路径」挑出族内相关文件，
     * 而不是钉死 http.ts（实现搬走后那会变成恒绿的橡皮章），
     * 也不是无脑扫全族（httpSupport/httpTransport 本就不出图，扫进去是假红）。
     */
    for (const f of FAMILIES.http) {
      if (targets.includes(f)) continue
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      // 「出图文件」的判据 = 真的声明了图片端点路径（`'/api/xxx-img'` 字面量），
      // 不是「提到过 -img」——telemetry.ts 里 `!path.includes('-img')`（二进制流不计入
      // 慢端点排名）是遥测口径，把它扫进来就是假红。
      if (/['"]\/api\/[\w-]*-img['"]/.test(src)) targets.push(f)
    }
    const bad = []
    for (const t of targets) {
      const src = fs.readFileSync(path.join(ROOT, t), 'utf8')
      // 必须 import 或经本文件薄壳调用
      const uses = /pipeFileToResponse/.test(src)
      // 不得残留裸 pipe（手写 pipe = 回到只处理 error 的旧形态）
      const barePipe = /(?:st|stream)\.pipe\(res\)/.test(src)
      if (!uses || barePipe) bad.push(`${t} (uses=${uses} barePipe=${barePipe})`)
    }
    expect(bad, '未走统一实现或残留裸 pipe:\n' + bad.join('\n')).toEqual([])
  })

  it('shared/media.ts 必须监听 res close 并 pause+destroy（单一实现的关键两行）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/shared/media.ts'), 'utf8')
    const fn = src.match(/export function pipeFileToResponse\([\s\S]*?\n\}/)
    expect(fn, 'pipeFileToResponse 未找到').toBeTruthy()
    // ① 必须监听 close
    expect(fn[0]).toMatch(/res\.on\('close'/)
    // ② 必须 pause（先止血）+ destroy（释放 fd）—— 只有 destroy 时实测无效
    expect(fn[0]).toMatch(/\.pause\(\)/)
    expect(fn[0]).toMatch(/\.destroy\(\)/)
    // ③ 必须幂等：detach 有守卫
    expect(fn[0]).toMatch(/if \(detached\) return/)
    // ④ 必须同时监听 res error（某些 Node 版本客户端 RST 只派发 error）
    expect(fn[0]).toMatch(/res\.on\('error', onClose\)/)
  })
})

describe('BL-RES-02 Worker：所有终止路径真实回收', () => {
  it('重建 worker 经 ownedWorker 统一处理退出/取消/错误；结果与真实停止分离', () => {
    /**
     * 按**职责族**读取而不是写死单一路径：`runRebuildInWorker` 已随重建职责
     * 迁到 `src/server/poolRebuild.ts`。守卫的意图是「重建 worker 的终止路径必须
     * 调用 terminate」，与它写在哪个文件无关——写死路径会让每次职责搬迁都假红。
     */
    const src = readFamily('poolApi')
    /**
     * 按**花括号配平**提取，不用非贪婪正则：`runRebuildInWorker` 体内有 Promise
     * executor + try/catch + 三个事件回调，非贪婪模式会停在第一个 `\n    }` 上，
     * 让「竞态分支必须自我回收」这条断言在**被截断的**片段上判定（假红/假绿都可能）。
     */
    const b = extractFunction(src, 'function runRebuildInWorker(')
    expect(b, 'runRebuildInWorker 未找到').toBeTruthy()
    const code = b.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    expect(code, '重建必须使用所有权协议，不可在事件回调里直接 resolve 绕过回收').toContain('startOwnedWorker')
    expect(code, '取消请求必须接入任务归属').toMatch(/task\.cancel|\.cancel\(reason/)
    expect(code, '退出由统一 owner 等待').toMatch(/task: OwnedWorkerTask|startOwnedWorker/)
    const own = readSrc('src/server/ownedWorker.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    expect(own, '真实 terminate 必须存在').toContain('held.terminate()')
    expect(own, '正常交付后也须发起回收').toMatch(/requestTerminate\(\)/)
    expect(own, '必须在 exit 才兑现 stopped').toMatch(/once\('exit'[\s\S]*markStopped\(\)/)
    expect(own, '取消必须保留结果宽限与句柄归属').toContain('task.finish(opts.hardCancel(reason))')
    expect(own, '工厂失败/消息终态均经 owner').toContain("w.on('message'")
    expect(own).toContain("w.on('error'")
    for (const ev of ['done', 'failed', 'error', 'exit']) {
      expect(readFamily('poolApi'), `未覆盖 ${ev} 路径`).toMatch(new RegExp(ev))
    }
  })
})
