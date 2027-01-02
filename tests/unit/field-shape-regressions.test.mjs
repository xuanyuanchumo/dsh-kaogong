/**
 * tests/unit/field-shape-regressions.test.mjs — 迭代 VI 字段形状回归
 *
 * 覆盖只读审计发现的真实字段错位（前端/服务端读一个对象上不存在的字段）：
 *   · graphReadPresetLayout 必须读到服务端 layeredLayout 的 { id: {nodeId:{x,y}}, width, height } 嵌套映射；
 *   · searchRegistry huasheng13 provider 的 snippets 兜底不得产出 "[object Object]"；
 *   · historyApi.batches() 库优先路径必须带 count（listImportBatches 返回 accepted）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let dir = null
let poolDbMod = null

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-field-shape-'))
  poolDbMod = await import('../../dist/adapters/poolDb.js')
  await poolDbMod.openPoolDb(dir)
})

afterAll(() => {
  try { poolDbMod?.resetPoolDb() } catch {}
  try { dir && fs.rmSync(dir, { recursive: true, force: true }) } catch {}
})

describe('字段形状回归（迭代 VI）', () => {
  it('graphReadPresetLayout 兼容服务端 {id:{nodeId:{x,y}}} 嵌套映射并按节点返回坐标', async () => {
    const mod = await import('../../dist/client/graph/graph-analytics.js')
    const raw = { layout: { id: { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } }, width: 800, height: 600 } }
    expect(mod.graphReadPresetLayout(raw)).toEqual({ a: { x: 1, y: 2 }, b: { x: 3, y: 4 } })
    // 既有形态（nodes 包装 / 平铺 {nodeId:{x,y}}）保持兼容
    expect(mod.graphReadPresetLayout({ layout: { nodes: { a: { x: 5, y: 6 } } } })).toEqual({ a: { x: 5, y: 6 } })
    expect(mod.graphReadPresetLayout({ layout: { a: { x: 7, y: 8 } } })).toEqual({ a: { x: 7, y: 8 } })
    expect(mod.graphReadPresetLayout(null)).toBeNull()
  })

  it('searchRegistry huasheng13 provider：snippets 为对象数组时不产出 [object Object]', async () => {
    const { createSearchRegistry } = await import('../../dist/server/searchRegistry.js')
    const decl = [
      { path: '/api/pool/search', label: '池检索' },
      { path: '/api/huasheng13/search', label: '方法论检索' },
      { path: '/api/search', label: '文档检索' },
      { path: '/api/pool/kadians', label: '考点' },
      { path: '/api/history/search', label: '补录检索' },
    ]
    const reg = createSearchRegistry(decl, {
      methodologyApi: {
        handle: async () => ({
          results: [{ file: 'ziliao-fenxi', title: 'ABRX', score: 1.2, highlight: '', snippets: [{ heading: '一、ABRX', text: '现期 A = 基期 B(1+R)' }], terms: [], kind: 'doc' }],
          rawTotal: 1, filtered: 0, confidence: 'high', coverage: 1, phraseHit: true,
        }),
      },
      dataApi: async () => ({ results: [] }),
      historyApi: { handle: async () => ({ list: [] }) },
      poolApi: { handle: async () => ({ results: [], count: 0 }) },
    })
    reg.registerBuiltins()
    // 仅注册 huasheng13 provider 时跳过内置 5 provider 缺失问题：registerBuiltins 也注册其他 provider，但 ctx 缺字段会抛错；
    // 直接用 search 走 huasheng13 —— 先确认 registry 能创建。
    const out = await reg.search('huasheng13', 'ABRX', { limit: 5 })
    expect(out.total).toBe(1)
    const hit = out.results[0]
    expect(String(hit.snippet)).not.toContain('[object Object]')
    expect(String(hit.snippet)).toContain('现期 A')
  })

  it('historyApi.batches() 库路径行含 count（无 undefined 题）', async () => {
    const { putImportBatch, poolDb } = poolDbMod
    const { readImportBatches } = await import('../../dist/server/reviewStore.js')
    const ws = 'unit-field-batches'
    putImportBatch(poolDb(), ws, {
      batchId: 'imp-shape-1', at: 100, source: '书', book: '', total: 3, accepted: 3,
      conflicts: 0, rejected: 0, importedTotal: 3, status: 'active',
    }, [])
    const read = readImportBatches(ws, {})
    expect(read.tier).toBe('db')
    expect(read.list.length).toBe(1)
    expect(read.list[0].count).toBe(3)
  })
})
