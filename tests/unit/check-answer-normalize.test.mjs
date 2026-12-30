/**
 * BL-AUDIT-04：判分答案归一化单一事实源。
 * 标准答案可能是小写或带空白（'a' / ' a '），用户输入大小写/空白也不一致；
 * /api/check 两侧必须经 kgNormalizeAnswer 后再比较，且空答案不得判对。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { kgNormalizeAnswer, kgIsSingleChoiceAnswerable } from '../../dist/shared/kernel.js'

describe('判分答案归一化（kgNormalizeAnswer + /api/check）', () => {
  it('归一化：去首尾/内部空白、统一大写；空值归空串', () => {
    expect(kgNormalizeAnswer('a')).toBe('A')
    expect(kgNormalizeAnswer(' a ')).toBe('A')
    expect(kgNormalizeAnswer(' A\tB ')).toBe('AB')
    expect(kgNormalizeAnswer(null)).toBe('')
    expect(kgNormalizeAnswer(undefined)).toBe('')
  })
  it('kgIsSingleChoiceAnswerable 与归一化口径一致', () => {
    expect(kgIsSingleChoiceAnswerable({ stem: '题干', answer: ' a ' })).toBe(true)
    expect(kgIsSingleChoiceAnswerable({ stem: '题干', answer: 'AB' })).toBe(false)
    expect(kgIsSingleChoiceAnswerable({ stem: '题干', answer: '' })).toBe(false)
  })
  it('/api/check 两侧调用同一归一化函数，且空答案不得判对', () => {
    const src = readFileSync(new URL('../../dist/server/httpCoreApi.js', import.meta.url), 'utf8')
    expect(src.includes('kgNormalizeAnswer(post.answer)')).toBe(true)
    expect(src.includes('kgNormalizeAnswer(q.correctAnswer)')).toBe(true)
    expect(src.includes('answer !== \'\' && answer === kgNormalizeAnswer(q.correctAnswer)')).toBe(true)
    // 真值表（与 /api/check 的实现语义逐项一致）
    const cases = [
      ['a', 'A', true],
      [' a ', 'A', true],
      ['A', ' a ', true],
      ['B', ' a ', false],
      ['', 'a', false],
      ['  ', '', false],
    ]
    for (const [input, right, expected] of cases) {
      const norm = kgNormalizeAnswer(input)
      const got = norm !== '' && norm === kgNormalizeAnswer(right)
      expect(got, JSON.stringify({ input, right })).toBe(expected)
    }
  })
})
