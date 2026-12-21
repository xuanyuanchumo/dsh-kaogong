/**
 * tests/unit/cache-lru.test.mjs —— LRU 淘汰语义守卫（BL-CACHE-02）
 *
 * ── 为什么需要这个文件 ──
 * `cache.ts` 的 `set()` 在超容量时按 `(hits asc, ts asc)` 排序后删除队首。
 * 而**新写入的条目 `hits` 恒为 0**、`ts` 最大 —— 升序排序后它恰好排最前，
 * 于是 `slice(0, len-cap)` 把**刚写进去的那条**删掉了。
 *
 * 实测（修复前）：`graph.maxEntries=24`，填满 24 个 ws 各 `get` 一次（hits=1）后
 * `set(ws25)` → `get(ws25) === undefined`。
 * 用户后果：第 25 个工作区起 `/api/graph` **每次都全量重算**
 * （PageRank 40 轮 + 4 个分析算法），图谱打开变慢；命中率面板停在 24/25 的假象。
 *
 * ── 本文件锁什么 ──
 *   A. 新写入的条目**不得被自己淘汰**（本次修复的核心）
 *   B. 淘汰必须是**真 LRU**（最久未访问者先走，而不是 hits 最少者）
 *   C. 静态守卫：排序键不得退回 `hits` 优先
 *
 * 运行：npx vitest run tests/unit/cache-lru.test.mjs
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCache } from '../../dist/server/cache.js'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\*.*$/gm, '')

const K = (ws) => ({ domain: 'graph', ws, root: 'R' })

test('LRU-01 新写入的条目不得被自己淘汰（超容量时仍可读）', () => {
  const c = createCache()
  const CAP = 24   // CACHE_DOMAINS.graph.maxEntries
  // 填满并让每条都有 hits ≥ 1（这是触发原缺陷的关键前置：新条目 hits=0 会排最前）
  for (let i = 0; i < CAP; i++) { c.set(K('w' + i), { v: i }); c.get(K('w' + i)) }
  c.set(K('w25'), { v: 25 })
  expect(c.get(K('w25')), '刚写入的条目被自己淘汰了（第 25 个工作区永不命中）').toBeTruthy()
  expect(c.get(K('w25')).v).toBe(25)
})

test('LRU-02 淘汰是真 LRU：最久未访问者先走', () => {
  const c = createCache()
  const CAP = 24
  for (let i = 0; i < CAP; i++) { c.set(K('w' + i), { v: i }) }
  // 访问除 w0 外的所有条目（w0 成为最久未访问）
  for (let i = 1; i < CAP; i++) c.get(K('w' + i))
  c.set(K('w25'), { v: 25 })
  expect(c.get(K('w0')), 'w0 是最久未访问，应被淘汰').toBeUndefined()
  expect(c.get(K('w1')), 'w1 刚访问过，不该被淘汰').toBeTruthy()
  expect(c.get(K('w25')), '新条目不该被淘汰').toBeTruthy()
})

test('LRU-03 频繁命中不得成为「免死金牌」（hits 不是淘汰依据）', () => {
  const c = createCache()
  const CAP = 24
  for (let i = 0; i < CAP; i++) c.set(K('hot' + i), { v: i })
  // hot0 疯狂命中（hits 很高），但之后不再访问
  for (let n = 0; n < 50; n++) c.get(K('hot0'))
  // 之后再访问其余所有条目，使 hot0 成为最久未访问
  for (let i = 1; i < CAP; i++) c.get(K('hot' + i))
  c.set(K('new'), { v: 99 })
  expect(c.get(K('hot0')), 'hits 高但最久未访问 → 应按 LRU 淘汰').toBeUndefined()
})

test('LRU-04 未超容量时不淘汰任何条目', () => {
  const c = createCache()
  for (let i = 0; i < 5; i++) c.set(K('s' + i), { v: i })
  for (let i = 0; i < 5; i++) expect(c.get(K('s' + i)), 's' + i + ' 被误删').toBeTruthy()
})

test('LRU-05 静态守卫：排序键必须以最后访问时刻为主，不得以 hits 优先', () => {
  const code = stripComments(readSrc('src/server/cache.ts'))
  const idx = code.indexOf('function set<T>')
  expect(idx, '未找到 set 实现').toBeGreaterThan(-1)
  const body = code.slice(idx, idx + 1400)
  // 必须按 last（最后访问时刻）为主键排序
  expect(/a\[1\]\.last - b\[1\]\.last/.test(body), '排序未以最后访问时刻为主键（LRU 语义缺失）').toBe(true)
  // 负向：不得退回 hits 优先
  expect(/a\[1\]\.hits - b\[1\]\.hits/.test(body), '排序退回 hits 优先（新条目 hits=0 会被自己淘汰）').toBe(false)
  // 必须保护刚写入的键
  expect(/key !== k/.test(body), '未保护本次刚写入的键').toBe(true)
  // 命中必须刷新 last
  const getIdx = code.indexOf('function get<T>')
  const getBody = code.slice(getIdx, getIdx + 800)
  expect(/hit\.last = Date\.now\(\)/.test(getBody), '命中未刷新最后访问时刻（LRU 会退化成 FIFO）').toBe(true)
})

test('LRU-06 条目结构必须带 last 字段（纯类型契约）', () => {
  const src = readSrc('src/server/cache.ts')
  const m = src.match(/interface CacheEntry<T> \{([^}]*)\}/)
  expect(m, '未找到 CacheEntry 定义').toBeTruthy()
  expect(/last:\s*number/.test(m[1]), 'CacheEntry 缺 last 字段').toBe(true)
})
