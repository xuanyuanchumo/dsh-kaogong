/**
 * tests/smoke/cross-layer-emoji.test.mjs — 跨层 emoji 零泄漏守卫（BL-UI-10 盲区补全）
 *
 * 背景：ICON-08 只守 src/client 的界面可见文本（剔除注释），但历史上真实用户可见的
 * 表情图标还从三条「数据/呈现分离」盲区漏进 DOM：
 *   ① 服务端 /api/topics 下发 icon:'📐'/'✍️'，专题枢纽 papers-view 直接 `c.icon + c.name` 进 DOM；
 *   ② src/shared/manifest.ts 的 NODE_META / HUASHENG13_META 携带 emoji，图谱/方法论视图渲染；
 *   ③ ui/index.html 旧 SPA 兜底通道 + src/host/index.ts 工具输出卡片大面积 emoji。
 * 本守卫把「界面可见 emoji 归零」口径从 client 单目录扩展到全前端面，防止回退。
 *
 * 口径：pictograph + 几何/箭头符号字形；剔除注释（注释不进 DOM，按 BL-UI-10 保留）。
 * 纯静态段（零 server）。负向验证：注入任意 emoji 应使对应断言失败。
 */
import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFamily } from '../_harness/src-scan.mjs'

const REPO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const readSrc = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u

/** 只保留「会进入 DOM / 用户可见」的源码段：剔除 // 与 /* *\/ 注释 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
}

test('CLE-01 服务端专题频道下发的 icon 为语义 key（无渲染字形）', () => {
  const src = stripComments(readSrc('src/server/poolTopics.ts'))
  const icons = [...src.matchAll(/icon:\s*'([^']+)'/g)].map(m => m[1])
  expect(icons.length).toBeGreaterThan(0)
  expect(icons.some(i => EMOJI.test(i)), '服务端频道 icon 回退为 emoji: ' + icons.filter(i => EMOJI.test(i))).toBe(false)
  expect(icons.every(i => /^[a-z0-9-]*$/.test(i)), 'icon 必须是语义 key: ' + icons.join(',')).toBe(true)
})

test('CLE-02 manifest 图/方法论元数据 icon 无 emoji（声明层不含表现层字形）', () => {
  const src = stripComments(readSrc('src/shared/manifest.ts'))
  const lines = src.split(/\r?\n/).filter(l => /icon:\s*'/.test(l))
  const bad = lines.filter(l => EMOJI.test(l))
  expect(bad, 'manifest icon emoji 回退:\n' + bad.slice(0, 5).join('\n')).toEqual([])
})

test('CLE-03 旧 SPA 已移除，不得复活（BL-UI-20）', () => {
  /**
   * 原断言扫 `src/ui/index.html` 的 emoji —— 那套独立 SPA 已于 v1.45.0 移除
   * （与宿主原生面板功能不对等，16 视图 vs 8 视图，双线维护成本 > 降级价值）。
   * 断言改为**反向守卫**：目录不得复活，且服务端不得再读它。
   * 教训㊲：守卫的锚点对象被删除时必须同步改判据，否则会变成恒真的假绿。
   */
  expect(fs.existsSync(path.join(REPO, 'src', 'ui')), '旧 SPA 目录被重新引入（与原生面板双线维护）').toBe(false)
  // BL-SPLIT-01 形态同步：负向守卫的意图是「HTTP 层不读旧 SPA、不残留 renderUI」，
  // 与写在哪个文件无关 → 读职责族（否则拆分后守卫变成恒绿的橡皮章）。
  const http = stripComments(readFamily('http'))
  expect(/join\(PKG_ROOT, 'src', 'ui'/.test(http), '服务端仍在读旧 SPA 路径').toBe(false)
  expect(/renderUI\(/.test(http), 'renderUI 残留（旧 SPA 渲染函数）').toBe(false)
})

test('CLE-04 工具输出卡片/描述无 emoji（面向模型与用户呈现层）', () => {
  const src = stripComments(readSrc('src/host/index.ts'))
  const bad = src.split(/\r?\n/).filter(l => EMOJI.test(l))
  expect(bad, 'host 工具输出 emoji 回退:\n' + bad.slice(0, 5).join('\n')).toEqual([])
})

test('CLE-05 专题频道 icon 走 KgIcon 语义渲染（不直接拼 icon 字符串进 DOM）', () => {
  const pv = readFamily('papersView')
  expect(pv.includes('isKgIconName(c.icon)'), '频道 icon 未做语义 key 守卫').toBe(true)
  expect(pv.includes('<KgIcon name={c.icon}'), '频道 icon 未走 KgIcon 渲染').toBe(true)
  expect(/c\.icon\s*\+\s*' '/.test(pv), '仍直接拼接 c.icon 进 DOM').toBe(false)
})

test('CLE-06 KgIcon 导出 isKgIconName 边界守卫（未知 key 降级）', () => {
  const src = readSrc('src/client/components/primitives/KgIcon.tsx')
  expect(/export function isKgIconName/.test(src), '缺 isKgIconName 守卫').toBe(true)
  expect(src.includes('hasOwnProperty.call(KG_ICON_PATHS, x)'), '守卫未查表').toBe(true)
})
