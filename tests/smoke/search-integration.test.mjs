/**
 * search-integration.test.mjs — 图片搜题并入统一检索区 + 检索结果完整渲染守卫
 *
 * 用户 2026-11-28 反馈三缺陷的回归守卫：
 *  1. 图片搜题应并入「统一题库 → 跨源统一检索」，不设独立视图
 *  2. 统一检索结果渲染不全（缺选项/答案/题号/材料/图片）
 *  3. 无「加入错题本」能力
 *  补充：使用模型开关 + provider/model 切换入口
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'

const readSrc = (p) => fs.readFileSync(new URL('../../' + p.replace(/^\.\//, ''), import.meta.url), 'utf8')

test('SEARCHINT-01 图片搜题并入 pool-view，无独立视图入口', () => {
  const pool = readSrc('src/client/views/pool-view.tsx')
  expect(pool.includes('PoolImageSearch'), 'pool-view 未集成 PoolImageSearch').toBe(true)
  expect(pool.includes('图片搜题'), '检索区无图片搜题展开入口').toBe(true)
  expect(!fs.existsSync(new URL('../../src/client/views/imgsearch-view.tsx', import.meta.url)), '独立 imgsearch 视图未删除').toBe(true)
  const client = readSrc('src/client/client.tsx')
  expect(client.includes('NativeImgSearchView') || client.includes("imgsearch:"), 'client 仍残留 imgsearch 路由').toBe(false)
  const reg = readSrc('src/client/view-registry.ts')
  expect(reg.includes("id: 'imgsearch'"), 'view-registry 仍残留 imgsearch').toBe(false)
})

test('SEARCHINT-02 使用模型开关 + provider/model 切换入口（一等控件）', () => {
  const pool = readSrc('src/client/views/pool-view.tsx')
  expect(pool.includes('使用模型'), '缺「使用模型」开关文案').toBe(true)
  expect(/type=\"checkbox\"/.test(pool), '缺 checkbox 开关').toBe(true)
  expect(pool.includes('选择 provider'), '缺 provider 切换入口').toBe(true)
  expect(pool.includes('选择模型'), '缺 model 切换入口').toBe(true)
  expect(pool.includes("/img-search/models"), '未拉模型清单').toBe(true)
})

test('SEARCHINT-03 检索结果七段渲染（题干/选项/答案/题号/材料/解析/图片）', () => {
  const pool = readSrc('src/client/views/pool-view.tsx')
  // 题干题干用 RichText（支持 kgimg:// 题图与选项图）
  expect(pool.includes('<RichText'), '未用 RichText 渲染（图片/富文本丢失）').toBe(true)
  // 选项渲染（Object.entries(options) 防御式归一）
  expect(pool.includes('poolOptionsOf') && pool.includes('optEntries'), '缺选项渲染').toBe(true)
  // 答案
  expect(pool.includes('正确答案'), '缺答案渲染').toBe(true)
  // 题号
  expect(pool.includes('第 '), '缺题号渲染').toBe(true)
  // 材料
  expect(pool.includes('给定材料'), '缺材料渲染').toBe(true)
  // 解析（放宽到 3000）
  expect(pool.includes('官方解析') && pool.includes('3000'), '解析未完整渲染').toBe(true)
})

test('SEARCHINT-04 加入错题本走真实写入（非假按钮）', () => {
  /**
   * cycle-79 BL-API-17 形态更新（教训④「形态守卫必须跟架构变更同步」）：
   * 原断言锁定「走 `/api/history/entries` 补录通道」，而本轮正是**把那个通道换掉**——
   * 补录语义（`source:'import'` + `historical:true`）会把「今天主动标记」记成
   * 「历史补录」：不计入今日统计、错题本显示「纸质补录」。原通道语义没错，错的是复用它。
   *
   * 守卫**意图**是「按钮是真的会写库，不是假按钮」——保持不变；
   * 但判据改为「走 `POST /api/wrong` 主动标记通道」。
   * 反向断言（不得回退补录通道）由 `wrong-manual-mark.test.mjs` MARK-06 承担。
   */
  const pool = readSrc('src/client/views/pool-view.tsx')
  expect(pool.includes('PoolAddWrongBtn'), '缺加入错题本组件').toBe(true)
  expect(pool.includes("api('/wrong'"), '未走 /api/wrong 主动标记通道（真实写入）').toBe(true)
  expect(pool.includes("method: 'POST'"), '加入错题本未发 POST').toBe(true)
  // 成功判定必须看服务端 ok（不是乐观本地态）
  expect(pool.includes('out.ok'), '未以服务端 out.ok 判定成功（可能乐观假成功）').toBe(true)
  expect(pool.includes('加入错题本'), '缺按钮文案').toBe(true)
})

test('SEARCHINT-05 match 命中补 canonicalId（复用 PoolDetail 完整详情）', () => {
  const api = readSrc('src/server/imageSearchApi.ts')
  expect(api.includes('canonicalId: h.canonicalId'), 'match 未补 canonicalId').toBe(true)
  const pool = readSrc('src/client/views/pool-view.tsx')
  expect(pool.includes('poolAggregateImageHits'), '图片命中未走 canonicalId 聚合').toBe(true)
})

test('SEARCHINT-06 图片搜题关联所有高相关：放开单组 limit 硬截断 + 出处提升 + 聚合去重排序', () => {
  const api = readSrc('src/server/imageSearchApi.ts')
  // 不再 slice(0, limit) 按单组上限硬截（跨源高相关全保留），改为 maxHits 兜底
  expect(api.includes('rows.slice(0, maxHits)'), 'match 仍按单组 limit 硬截断（高相关丢失）').toBe(true)
  expect(!api.includes('rows.slice(0, limit)'), 'match 仍残留 slice(0, limit)').toBe(true)
  // meta.sources 提升为顶层 sources（出处不再丢失）
  expect(api.includes('h.sources || (h.meta && h.meta.sources)'), 'meta.sources 未提升为顶层 sources').toBe(true)
  const pool = readSrc('src/client/views/pool-view.tsx')
  // 前端 limit 提到服务端上限 30
  expect(pool.includes('extraction: a.extraction, limit: 30'), '图片搜题 limit 未提到 30').toBe(true)
  // 聚合：canonicalId 去重 + sources 合并 + 可比 score 排序
  expect(pool.includes('const byKey = new Map<string, any>()'), '缺 canonicalId 去重聚合').toBe(true)
  expect(pool.includes('out.every(r => typeof r.score === \'number\')'), '缺可比 score 才排序的守卫').toBe(true)
})

test('SEARCHINT-07 模型选择本地记忆：kgStorage 单键持久化 provider/model，开关默认关且不持久化', () => {
  const pool = readSrc('src/client/views/pool-view.tsx')
  expect(pool.includes('kgStorage'), '未走 kgStorage 门面（直读 localStorage 违反 cycle-52）').toBe(true)
  expect(pool.includes('POOL_IMG_MODEL_MEM = \'kg-imgsearch-model\''), '缺模型记忆键').toBe(true)
  expect(pool.includes('useState(false)'), '使用模型开关未默认关闭').toBe(true)
  // 记忆写入点：切换 provider / 改选 model 都落键
  expect(pool.includes('poolWriteModelMem(p, picked)'), 'provider 切换未记忆').toBe(true)
  expect(pool.includes('poolWriteModelMem(provider, m)'), 'model 改选未记忆').toBe(true)
  // 记忆恢复点：provider 清单到达后回选
  expect(pool.includes('pickProvider(saved.provider, saved.model)'), '挂载未恢复记忆').toBe(true)
  // 零直读 localStorage（门面以外）
  expect(!/localStorage\.(getItem|setItem)/.test(pool), '存在 localStorage 直读直写').toBe(true)
})

test('SEARCHINT-08 分层抽题融合为单一练习卡（非「列表 + 练习区」两块重复）', () => {
  const pool = readSrc('src/client/views/pool-view.tsx')
  expect(pool.includes('QwPaperMode'), '抽题结果未复用练习容器').toBe(true)
  expect(pool.includes('mode="practice"'), '练习容器非 practice 判分态').toBe(true)
  expect(pool.includes("api('/check'"), '缺真实判分端点').toBe(true)
  expect(pool.includes('<PoolSamplePractice'), '抽题卡片未挂载练习组件').toBe(true)
  // v1.38b 融合判据：抽题 Card 里不再有 sampled.questions.map 的重复题干列表
  const cardBlock = pool.slice(pool.indexOf('<Card title="🎲 分层抽题">'))
  expect(!cardBlock.slice(0, 900).includes('sampled.questions.map'), '抽题卡仍保留重复题干列表（未融合）').toBe(true)
  // 单题详情入口移到卡头（替代原列表点题干的入口）
  expect(pool.includes('onPickDetail={pick}'), '卡头未挂单题详情入口').toBe(true)
  // 答案字段取 correctAnswer 优先，非恒空的 answer（QwPaperMode 映射内）
  expect(pool.includes('correctAnswer: qq.correctAnswer || qq.answer'), '答案仍读恒空字段').toBe(true)
  // 主观题降级必须给跳过出口（C32 教训：降级≠死路）
  expect(pool.includes('跳过此题'), '主观题降级无跳过出口').toBe(true)
})
