/**
 * 学习计划智能排程（纯函数）的数学模型回归：守恒、确定性、健壮输入、脏键隔离。
 * 无 DB/真实 profile 依赖；只验证真实 dist 实现。
 */
import { describe, it, expect } from 'vitest'
import { schedulePlan } from '../../dist/server/planSchedule.js'

const plan = { days: Array.from({ length: 30 }, (_, i) => ({ day: i + 1, title: 'T' + (i + 1), phase: 'P', tasks: ['t'] })) }
const sum = (arr) => arr.reduce((s, n) => s + n, 0)

describe('planSchedule mathematical model', () => {
  it('empty plan is structured error and profile inputs never throw', () => {
    expect(schedulePlan({}, {}, []).error).toContain('计划为空')
    expect(schedulePlan({ days: [] }, null, null).error).toContain('计划为空')
    expect(schedulePlan(plan, null, null).schedule).toHaveLength(30)
    expect(schedulePlan(plan, {}, []).profile.hasProfile).toBe(false)
  })

  it('weakness × backlog model preserves Hamilton quota (sum=30), deterministic ordering, primary rotation over sorted basis', () => {
    const byModule = { '判断推理': { answered: 10, correct: 2 }, '资料分析': { answered: 10, correct: 9 } }
    const wb = [{ module: '判断推理', mastered: false }, { module: '判断推理', mastered: false }, { module: '资料分析', mastered: false }, { module: '资料分析', mastered: true }]
    const a = schedulePlan(plan, byModule, wb), b = schedulePlan(plan, byModule, wb)
    expect(a).toEqual(b)
    expect(a.schedule).toHaveLength(30)
    for (const d of a.schedule) {
      expect(sum(d.focus.map(x => x.suggested))).toBe(30)
      expect(d.focus.every(x => Number.isInteger(x.suggested) && x.suggested > 0)).toBe(true)
      expect(d.focus.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1, 3)
    }
    // W(判断)=1/(0.2+.15)*(1+2/3); W(资料)=1/(0.9+.15)*(1+1/3); 判断更强应分配更多。
    const f0 = a.schedule[0].focus
    expect(f0[0].module).toBe('判断推理'); expect(f0[0].suggested).toBeGreaterThan(f0[1].suggested)
    expect(a.schedule.map(d => d.primary).slice(0, 4)).toEqual(['判断推理', '资料分析', '判断推理', '资料分析'])
    expect(a.profile.openWrong).toBe(3)
    expect(a.profile.modules.find(m => m.module === '判断推理')).toMatchObject({ rate: '20%', backlog: 2 })
  })

  it('all six healthy modules allocate exactly budget on every day; tie breaks deterministic', () => {
    const r = schedulePlan(plan, { '判断推理': { answered: 20, correct: 20 } }, [])
    expect(r.schedule[0].focus).toEqual([{ module: '判断推理', weight: 1, suggested: 30, primary: true }])
    const eq = schedulePlan(plan, {}, [])
    expect(eq.profile.hasProfile).toBe(false)
    expect(eq.schedule[0].focus.map(x => x.suggested)).toEqual([5, 5, 5, 5, 5, 5])
    // 六模块按考纲顺序 + W 相同时中文 locale 排序可能不按原序；只要求确定且每天守恒，非排序命名的轮转集合稳定。
    expect(new Set(eq.schedule.slice(0, 6).map(d => d.primary)).size).toBe(6)
  })

  it('dirty/illegal profile keys, negative/malformed counters and unclassified wrong entries cannot hijack real modules', () => {
    const dirty = {
      '判断推理': { answered: 10, correct: 2 }, '资料分析': { answered: 10, correct: 9 },
      '综合': { answered: 100000, correct: 0 }, 'x': { answered: 500, correct: 0 },
      '数学运算': { answered: -5, correct: -3 }, '数量关系': { answered: 10, correct: 999 },
      '常识判断': { answered: 'abc', correct: 'NaN' }, '言语理解与表达': null,
    }
    const wb = [{ module: '综合', mastered: false }, { module: 'x', mastered: false }, { module: '资料分析', mastered: false }, { module: '判断推理', mastered: false }, { mastered: false }]
    // identical cleaned real inputs: 数量关系 became 10/10 due correct=999 truncated to answered=10;
    // malformed/negative/unknown buckets never add a real learning module, W/backlog distribution equal.
    const clean = schedulePlan(plan, { '判断推理': { answered: 10, correct: 2 }, '资料分析': { answered: 10, correct: 9 }, '数量关系': { answered: 10, correct: 10 } }, [{ module: '资料分析', mastered: false }, { module: '判断推理', mastered: false }])
    const r = schedulePlan(plan, dirty, wb)
    expect(r.error).toBeUndefined()
    expect(r.profile.hasProfile).toBe(true)
    expect(r.profile.modules.map(m => m.module)).not.toContain('综合')
    expect(r.profile.modules.map(m => m.module)).not.toContain('x')
    // 负值条目忽略；正但超过 answered 的 correct 夹到 answered，不产生 >100% 正确率。
    expect(r.profile.modules.find(m => m.module === '判断推理').rate).toBe('20%')
    expect(r.profile.modules.find(m => m.module === '资料分析').rate).toBe('90%')
    expect(r.profile.modules.some(m => m.module === '数学运算')).toBe(false)
    expect(r.profile.modules.find(m => m.module === '数量关系').rate).toBe('100%')
    expect(r.profile.malformedProfileEntries).toBeGreaterThanOrEqual(4)
    expect(r.profile.modules.find(m => m.module === '数量关系').rate).toBe('100%')
    expect(r.profile.openWrong).toBe(5)
    expect(r.profile.unclassifiedWrong).toBe(3)
    // 未分类错题不进分母：判断/资料各 1 条未掌握，合法但 correct 超过 answered 的数量关系被夹紧后与 clean 分布完全一致。
    expect(r.schedule[0].focus).toEqual(clean.schedule[0].focus)
    for (const d of r.schedule) expect(sum(d.focus.map(x => x.suggested))).toBe(30)
  })

  it('no answered record but open wrongs: uniform six modules, unclassified preserved; zero-answer valid module remains reachable when profile exists', () => {
    const generic = schedulePlan(plan, {}, [{ module: '判断推理', mastered: false }, { module: '资料分析', mastered: false }, { module: '综合', mastered: false }])
    expect(generic.profile.hasProfile).toBe(false)
    expect(generic.profile.openWrong).toBe(3); expect(generic.profile.unclassifiedWrong).toBe(1)
    expect(generic.schedule.every(d => d.focus.length === 6 && sum(d.focus.map(x => x.suggested)) === 30)).toBe(true)
    expect(generic.schedule.every(d => d.primary)).toBe(true)
    const withNew = schedulePlan(plan, { '判断推理': { answered: 20, correct: 19 }, '资料分析': { answered: 0, correct: 0 } }, [])
    expect(withNew.error).toBeUndefined()
    expect(withNew.schedule[0].focus[0].module).toBe('资料分析') // rate=null → weaknessOf(0) 最高，首次应优先新模块。
    expect(withNew.profile.modules.find(m => m.module === '资料分析').rate).toBeNull()
    for (const d of withNew.schedule) expect(sum(d.focus.map(x => x.suggested))).toBe(30)
  })
})
