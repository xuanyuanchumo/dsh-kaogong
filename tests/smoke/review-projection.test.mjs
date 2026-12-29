/** 本机答案校验的完整投影链：富选项归一、SRS 有效日期、校验后立即生效。纯临时 SQLite fixture。 */
import { test, expect, vi, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { normalizeOptions, poolQuestionDetail, poolRowToQuestion } from '../../dist/server/poolApi.js'
import { questionToLegacyRow } from '../../dist/server/poolProjection.js'
import { poolRowToNaoku } from '../../dist/server/poolNaoku.js'
import { poolRowToTuxing } from '../../dist/server/poolTuxing.js'
import { makeSrsApi } from '../../dist/server/srs.js'
import { kgDayKey, kgPreviousDayKey, quotaPlan } from '../../dist/shared/kernel.js'

const TEST_SCHEMA = `
CREATE TABLE question(canonical_id TEXT PRIMARY KEY, qid TEXT, fp TEXT, source_id TEXT, local_key TEXT,
  module TEXT, category TEXT, kadian TEXT, qtype TEXT, ask_model TEXT, stem TEXT, options TEXT, answer TEXT,
  analysis TEXT, reasoning TEXT, fastest TEXT, pitfalls TEXT, mother TEXT, doubt TEXT, related TEXT,
  group_material TEXT, group_material_no INTEGER, material_ref TEXT, images TEXT, has_image INTEGER, freq REAL,
  paper TEXT, region TEXT, year TEXT, seq INTEGER, is_placeholder INTEGER NOT NULL DEFAULT 0, is_single_choice INTEGER NOT NULL DEFAULT 0, source_extras TEXT);
CREATE TABLE question_source(canonical_id TEXT, source_id TEXT, local_key TEXT, paper TEXT, region TEXT, year TEXT, seq INTEGER);
CREATE TABLE relation(src_id TEXT, dst_id TEXT, rel_type TEXT, src_kind TEXT, dst_kind TEXT, weight REAL);
CREATE TABLE question_analysis(canonical_id TEXT, source_id TEXT, local_key TEXT, analysis TEXT, answer TEXT, at TEXT);
CREATE TABLE question_review(canonical_id TEXT PRIMARY KEY, official_answer TEXT, verified_answer TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'confirmed', at TEXT NOT NULL);
`

test('REVIEW-PROJ-01 富数组选项归一（对象、JSON、naoku 投影同一组 A/B 文本）', () => {
  const rich = [{ key: 'A', label: 'A', html: '【图:kgimg://x.png】' }, { key: 'B', label: 'B', html: '乙' }]
  expect(normalizeOptions(rich)).toEqual({ A: '【图:kgimg://x.png】', B: '乙' })
  expect(normalizeOptions(JSON.stringify(rich))).toEqual({ A: '【图:kgimg://x.png】', B: '乙' })
  expect(normalizeOptions({ A: { key: 'A', label: 'A', html: '甲' }, B: '乙' })).toEqual({ A: '甲', B: '乙' })
  const row = { canonical_id: 'q:rich', options: JSON.stringify(rich), answer: 'B', seq: 7 }
  expect(poolRowToQuestion(row).options).toEqual({ A: '【图:kgimg://x.png】', B: '乙' })
  expect(poolRowToNaoku({ ...row, id: 1 }).options).toEqual({ A: '【图:kgimg://x.png】', B: '乙' })
})

test('REVIEW-PROJ-02 详情与池投影真实 SQLite：合法裁决覆盖所有别名/图推并保持单选资格', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(TEST_SCHEMA)
  db.exec(`INSERT INTO question(canonical_id,qid,source_id,module,stem,options,answer,analysis,has_image)
    VALUES('q:1','101','naoku','判断推理','正确选哪个',
      '[{"key":"A","label":"A","html":"甲"},{"key":"B","label":"B","html":"乙"}]','A','原解析',1);
    INSERT INTO question_source VALUES('q:1','naoku','101','卷','全国','2025',1);
    INSERT INTO question_review VALUES('q:1','A','B','confirmed','2026-12-29T00:00:00Z');`)
  const detail = poolQuestionDetail(db, 'q:1')
  expect(detail.answer).toBe('B')
  expect(detail.options.A).toBe('甲')
  const legacy = questionToLegacyRow(detail)
  expect(legacy.correctAnswer).toBe('B')
  expect(legacy.answer).toBe('B')
  expect(legacy.options).toEqual({ A: '甲', B: '乙' })
  expect(legacy.answerable).toBe(true)
  const row = db.prepare('SELECT * FROM question WHERE canonical_id=?').get('q:1')
  // 所有运行期 poolRowToQuestion 调用都先经 applyEffectiveReview（poolQuestionDetail/poolNaoku/history）；
  // 此夹具验证“已投影的行”到出站形状的答案/选项不回退。
  const q = poolRowToQuestion({ ...row, effectiveAnswer: 'B' })
  expect(q.correctAnswer).toBe('B')
  expect(q.options).toEqual({ A: '甲', B: '乙' })
  expect(poolRowToNaoku({ ...row, effectiveAnswer: 'B' }).correctAnswer).toBe('B')
  // 图推原字段与兜底列同样透出人工答案。
  expect(poolRowToTuxing({ source_extras: JSON.stringify({ ans: 'A' }), effectiveAnswer: 'B' }).ans).toBe('B')
  // 把题修正为多选后，不进入单选池。详情仍如实保留文本，抽题投影暴露 answerable=false。
  db.prepare("UPDATE question_review SET verified_answer='AB' WHERE canonical_id='q:1'").run()
  expect(poolQuestionDetail(db, 'q:1').answerable).toBe(false)
  expect(questionToLegacyRow(poolQuestionDetail(db, 'q:1')).answerable).toBe(false)
  db.close()
})

test('REVIEW-PROJ-03 本地日键在 UTC+8 凌晨不倒退，闰年/跨月一致', () => {
  // 上一版把东八区 01:00 的时刻转回运行器本地日历取日期：GitHub runner 为 UTC，
  // 该时刻在 UTC 仍是 12-29，测到的是运行器时区而不是东八区的凌晨口径。
  // 用真实 Asia/Shanghai 子进程运行构建内核，在 Windows/Linux 上都能独立复验。
  const kernelUrl = new URL('../../dist/shared/kernel.js', import.meta.url).href
  const dayScript = [
    `import { kgDayKey, kgPreviousDayKey } from ${JSON.stringify(kernelUrl)};`,
    "const d = new Date('2026-12-30T01:00:00+08:00');",
    "console.log(JSON.stringify([kgDayKey(d), kgPreviousDayKey(d), d.getHours()]));",
  ].join(' ')
  const clockChild = spawnSync(process.execPath, ['--input-type=module', '-e', dayScript], {
    env: { ...process.env, TZ: 'Asia/Shanghai' }, encoding: 'utf8',
  })
  expect(clockChild.status, '隔离时区的子进程应正常执行：' + String(clockChild.stderr || '')).toBe(0)
  expect(JSON.parse(String(clockChild.stdout).trim().split(/\r?\n/).pop())).toEqual(['2026-12-30', '2026-12-29', 1])
  // 运行器无关的本地日历断言：在任意 TZ 下，本地凌晨的 Date 仍属于本地当天。
  expect(kgDayKey(new Date(2026, 11, 30, 1, 0, 0))).toBe('2026-12-30')
  expect(kgPreviousDayKey(new Date(2026, 11, 30, 1, 0, 0))).toBe('2026-12-29')
  expect(kgPreviousDayKey(new Date(2028, 3 - 1, 1, 12))).toBe('2028-02-29')
  expect(kgPreviousDayKey(new Date(2027, 1 - 1, 1, 12))).toBe('2026-12-31')
})

test('REVIEW-PROJ-04 SRS 统计用同一本地自然日计算连击（Asia/Shanghai 凌晨作答不归零）', () => {
  try {
    // 用本地日历构造的时钟，不依赖运行器所在时区；2026-12-31 上午打开。
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 31, 10, 0, 0))
    const hist = ['2026-12-29', '2026-12-30', '2026-12-31'].map(date => ({ date, isCorrect: true, source: 'practice' }))
    const store = { wsKey: k => k, loadProgress: () => ({ history: hist, byModule: {}, wrongBook: [] }), saveProgress() {} }
    const api = makeSrsApi({ repoRoot: '', store, pool: {}, dataCtx: { repoRoot: '', dataDir: '' } })
    const got = api('/api/stats', new URLSearchParams(), {}, 'GET', 'localday-test')
    expect(got.streak, '连续三个本地自然日应得 3').toBe(3)
    // 若本地凌晨 01:00 写入且以 kgDayKey 为日键，UTC 前一天不会导致本地当天丢连击。
    const localDay = kgDayKey
    const date = localDay(new Date(2026, 11, 30, 1, 0, 0))
    expect(date).toBe('2026-12-30')
    // 第四天未学习（仅昨天及以前连续）→ 仍保留昨天为止 streak，避免用户早晨打开归零。
    vi.setSystemTime(new Date(2027, 0, 1, 10, 0, 0))
    const gotYesterday = api('/api/stats', new URLSearchParams(), {}, 'GET', 'localday-test')
    expect(gotYesterday.streak, '新一天未学时应从昨天往回续算').toBe(3)
    vi.setSystemTime(new Date(2027, 0, 2, 10, 0, 0))
    const gotBroken = api('/api/stats', new URLSearchParams(), {}, 'GET', 'localday-test')
    expect(gotBroken.streak, '中断两天后应归零').toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
