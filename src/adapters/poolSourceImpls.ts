/**
 * adapters/poolSourceImpls.ts — 各源的摄入实现（L2 适配层）
 *
 * cycle-34 阶段 1 · 可扩展性：源清单在 `poolSources.ts` 注册表，本文件只放**实现**。
 * 新增一个源 = 写一个 `ingestXxxSource(ctx)` + 注册表加一条，主流程零改动。
 *
 * ── 分层纪律 ──
 *   本文件是「知道上游具体格式」的合法位置（文件名/字段名/正则/编码都在这里）。
 *   存储层（poolDb）与内核层（srs/图谱算法）不认识任何具体上游。
 *
 * ── 归一铁律（设计 §9c.3）──
 *   ① 图片只引用不复制    ② HTML 剥除必须枚举字段（img 占位保留）   ③ 可空字段不臆造
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { deriveCanonicalId, putRelation, putQuestionSource, putSource, putAnalysis, contentFingerprint, setMeta, withTx } from './poolDb.js'
import { prepareQuestionUpsert, upsertQuestionBundle, materializeQuestionFlags, backfillMergedQuestion, applySameSourceRevision } from './poolUpsert.js'
import { parseQuestions, XINGCE_MODULES } from './repoData.js'
import { kgStripHtmlKeepImg, recomputeQuestionImageFlag } from './questionImageEvidence.js'
import { REPOS_META } from '../shared/manifest.js'

const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

/** HTML 归一：剥标签但**保留 img 为中立占位**（铁律②；cycle-22 教训⑩） */
export function stripHtmlKeepImg(s: any): string {
  // 统一纯函数在 questionImageEvidence；此导出保留为既有调用面/静态守卫的入口。
  return kgStripHtmlKeepImg(s)
}

/** 提取题面图片 src 列表（只引用不复制——存 {source, relPath}） */
export function extractImages(s: any): Array<{ source: string, relPath: string }> {
  const out: Array<{ source: string, relPath: string }> = []
  const IMG_RE = /<img[^>]*\ssrc=["']([^"']+)["'][^>]*\/?>/gi
  let m: RegExpExecArray | null
  const raw = String(s ?? '')
  while ((m = IMG_RE.exec(raw)) !== null) {
    const rel = String(m[1] || '').replace(/\\/g, '/')
    if (!rel || /^https?:/i.test(rel)) continue
    out.push({ source: 'naoku', relPath: rel.replace(/^(\.\.\/)+/, '') })
  }
  return out
}

/**
 * naoku 题面图片资产清单唯一入口：题干/选项/材料的 <img>、已转 kgimg 占位，加上上游
 * 为**题面**生成的 img_refs（以 `,` / `\,` 分隔，不从解析文本反推）。解析图只存
 * 原解析，不进题面清单也不抬高 has_image；去重按归一化相对路径稳定排序。
 */
function collectNaokuImages(r: any, normOpts: string, stem: string, matText: string): Array<{ source: string, relPath: string }> {
  const seen = new Set<string>()
  const out: Array<{ source: string, relPath: string }> = []
  const add = (raw: string) => {
    let rel = String(raw || '').trim().replace(/\\/g, '/').replace(/\\,/g, ',')
    rel = rel.replace(/^\/+/, '')
    if (!rel || /^(?:https?:|data:)/i.test(rel)) return
    rel = rel.replace(/^(?:\.\.\/)+/, '').replace(/^\/+/, '')
    // 统一前缀，同时保留原有相对路径（不越出素材根的不同写法在服务端再安全校验）。
    if (!rel || seen.has(rel)) return
    seen.add(rel)
    out.push({ source: 'naoku', relPath: rel })
  }
  for (const field of ['stem', 'options', 'material']) {
    const text = String(r[field] ?? '')
    for (const m of text.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) add(m[1])
    for (const m of text.matchAll(/【图:kgimg:\/\/([^】]+)】/g)) add(m[1])
  }
  // img_refs 同时包含解析图；只认确实出现在题面/选项/材料里的引用，
  // 避免仅解析图的行被判为 has_image=1（BL-DATA-14 口径）。
  const faceBlob = `${stem}\n${normOpts}\n${matText}`
  for (const part of String(r.img_refs ?? '').split(/\\,|,\s*/)) {
    const rel = String(part || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (rel && faceBlob.includes(rel)) add(part)
  }
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

/** options 归一：上游 JSON 数组 → 规范 JSON（保留 img 占位） */
function normalizeOptions(raw: any): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  try {
    const arr = JSON.parse(s)
    if (!Array.isArray(arr)) return s
    return JSON.stringify(arr.map((o: any) => ({
      key: String(o && o.key || ''),
      label: String(o && o.label || ''),
      html: stripHtmlKeepImg(o && o.html),
      is_answer: !!(o && o.is_answer),
    })))
  } catch { return s }
}

/**
 * 摄入 `.naoku.db` → `.kaogong.db`。
 * 只读打开上游（**绝不写上游库**——载体隔离守卫 SMOKE-KGDB-05）。
 */
export async function ingestNaokuSource(ctx: any): Promise<any> {
  const { db, repoRoot, dataDir } = ctx
  const fallback = join(dataDir, '.naoku.db')
  const upstreamDir = join(repoRoot, 'GongkaoNaoku')
  let hadInput = existsSync(fallback) || existsSync(join(upstreamDir, 'kaogong.db'))
  if (!hadInput) {
    try { hadInput = readdirSync(upstreamDir).some(n => /^kaogong\.db\.part-\d+$/.test(n)) } catch { /* 无上游目录 */ }
  }
  let src = fallback
  // 每次都校验投影来源与完整性：旧投影存在不等于它仍对应当前上游分片。
  // 合并在适配器内原子替换本地文件，绝不写上游仓（载体隔离 SMOKE-KGDB-05）。
  try {
    const naokuMod = await import('./naoku.js')
    const merged = naokuMod.ensureNaokuDb(repoRoot, dataDir)
    if (merged) src = String(merged)
    else if (hadInput) throw new Error('上游分片/单文件或本地旧投影缺失/损坏，合并校验失败')
    else return { source: 'naoku', skipped: true, reason: '上游投影库不存在（.naoku.db）' }
  } catch (e: any) {
    if (!hadInput) throw e
    throw new Error('naoku 投影准备失败: ' + String((e && e.message) || e))
  }
  if (!existsSync(src)) throw new Error('naoku 投影库不存在或不可读: ' + src)
  let upstream: any = null
  try {
    const mod = await import('node:sqlite')
    const DatabaseSync = mod.DatabaseSync || (mod.default && mod.default.DatabaseSync)
    if (!DatabaseSync) throw new Error('node:sqlite 不可用')
    upstream = new DatabaseSync(src, { readOnly: true })
  } catch (e: any) {
    throw new Error('上游库打开失败: ' + String((e && e.message) || e))
  }

  const stats: any = { questions: 0, relations: 0, materials: 0, appearances: 0, reviews: 0, skipped: false, lastError: '', errorCount: 0, dbgIns: 0, dbgMerge: 0 }
  try {
    // ① 源登记
    const upstreamUrl = String(REPOS_META.GongkaoNaoku?.upstream || '')
    setMeta(db, 'naoku_source_url', upstreamUrl)
    try {
      db.prepare(
        `INSERT INTO source(id,tier,upstream_url,local_root,head_sha,cloned_at,file_count,byte_size,content_hash)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET local_root=excluded.local_root, byte_size=excluded.byte_size`,
      ).run('naoku', 'required', upstreamUrl, join(repoRoot, 'GongkaoNaoku'), '', new Date().toISOString(), 0, 0, '')
    } catch { /* 源登记失败不阻塞 */ }

    // ② 题目主表（qid 是主身份；fp 从 appearances 反查）
    const fpByQid = new Map<string, string>()
    try {
      for (const r of upstream.prepare('SELECT qid, fp FROM appearances WHERE fp IS NOT NULL AND LENGTH(fp) > 0').all()) {
        if (!fpByQid.has(String(r.qid))) fpByQid.set(String(r.qid), String(r.fp))
      }
    } catch { /* fp 缺失不影响摄入 */ }

    // ②a 出处覆盖的卷名集合（孤儿题兜底的判据）：
    // 上游 appearances 覆盖了哪些卷 —— 若某题的 paper 不在此集合，
    // 说明该题在上游就没有 appearance 行 → 用题自身字段兜底登记出处。
    const appearancePapers = new Set<string>()
    try {
      for (const r of upstream.prepare('SELECT DISTINCT paper FROM appearances WHERE LENGTH(paper) > 0').all() as any[]) {
        appearancePapers.add(String(r.paper).trim())
      }
    } catch { /* 集合缺失 → 全部走兜底 */ }

    // cycle-40b：换共享 prepareQuestionUpsert（34 列含 content_fp——研究 21 去重合并键）。
    // 原 33 列私有版与新 schema（35 列含 content_fp）错位：updated_at 位收到 cfOwn → 全量 27506 行
    // 「column index out of range」被 catch 吞 → naoku 行 0（R45）。
    const insQ = prepareQuestionUpsert(db)

    const rows = upstream.prepare('SELECT * FROM questions').all()
    /** qid → 合并后生效 canonical。跨题引用与回读只认最终存在的题，不指向被归并掉的幽灵 qid。 */
    const qidCanon = new Map<string, string>()
    const pendingRelated: Array<{ canon: string, rid: string, ev: string }> = []
    // 单源一个事务（设计 §9c.5；性能关键：无事务时逐条 fsync → 421s，事务内 → 秒级）
    withTx(db, () => {
    for (const r of rows as any[]) {
      const qid = String(r.qid ?? '').trim()
      const fp = fpByQid.get(qid) || ''
      const stem = stripHtmlKeepImg(r.stem)
      const normOpts = normalizeOptions(r.options)
      // cycle-40b：naoku 也走 cf 合并（与 xingce-app/gwy 同题内容归一）——
      // naoku 排在注册表首位，是「主行持有者」；其后源命中 cf 挂到 naoku 行下。
      // naoku 自身内部姊妹题（上游同文双题）也归并——cf 指纹首见为准。
      const cfOwn = contentFingerprint(stem, normOpts)
      const canon0 = deriveCanonicalId(qid, fp, stem)
      qidCanon.set(qid, canon0)
      let mergeTarget: string | null = null
      if (cfOwn) {
        try {
          const ex = db.prepare('SELECT canonical_id FROM question WHERE content_fp = ? LIMIT 1').get(cfOwn)
          if (ex && ex.canonical_id && String(ex.canonical_id) !== canon0) mergeTarget = String(ex.canonical_id)
        } catch { /* 查重失败 → 正常 */ }
      }
      const canon = mergeTarget || canon0
      if (mergeTarget) qidCanon.set(qid, mergeTarget)
      const materialRef = String(r.material_ref ?? '').trim()
      // cycle-43（材料保真·用户报修「抽到题目没有对应的材料」）：
      // 上游 naoku 的 `material` 列是**材料正文**（99.6% 资料分析题带：3636/3649 实测），
      // `material_ref` 是**材料标题/身份键**（非正文）。旧实现 insQ 传 `''` → 主行材料全空；
      // 归并回填也不含材料列 → 3643 条资料分析题在统一池里恒无材料（不可作答的死题）。
      // 正解：正文占位化后进 group_material（与 xingce-app 摄入同语义）；ref 保持身份键。
      const matText = stripHtmlKeepImg(r.material ?? '')
      const imgs = collectNaokuImages(r, normOpts, stem, matText)
      // 材料号：上游 naoku 无材料序号（material_ref 头部数字是上游内部 ID，非序号——
      // 臆造会渲染出「材料 3680726」这类误导徽章）→ 恒 0，UI 徽章降级与 xingce-app 同形态
      const matNo = 0
      // 材料段内的统计图表也要可作答（cycle-22 教训同族：剥 HTML 必须保留 img 占位）
      try {
        if (mergeTarget) {
          stats.dbgMerge++
          // ── cycle-40b 修复：归并分支**绝不 insQ.run**——
          // 原实现 canonical=mergeTarget 仍走 INSERT → canonical_id UNIQUE 冲突 →
          // DO UPDATE「吸进」主行（source_id 保持主行值）→ naoku 行全部消失（实测 0 行）。
          // 正解 = 归并只做**贡献合并**：出处挂载 + 解析版本 + **富字段回填**——
          // naoku 是富源（五维标注/fp/n_paper），主行（xingce-app 先入库）缺的 dims
          // 正好由 naoku 补齐（跨源合并的第二重红利：富源后到也能 enrich 主行）。
          putQuestionSource(db, mergeTarget, 'naoku', qid, String(r.paper ?? ''), String(r.region ?? ''), String(r.year ?? ''), 0, String(r.path ?? ''))
          putAnalysis(db, mergeTarget, 'naoku', qid, stripHtmlKeepImg(r.analysis), String(r.answer ?? ''))
          // 归并统一只填空位回填（同一共享实现）：后到 naoku 的五维、材料、图片与回填字段不丢，不覆盖主行正文。
          backfillMergedQuestion(db, mergeTarget, {
            fp: fp, kadian: String(r.kadian ?? ''), reasoning: stripHtmlKeepImg(r.reasoning),
            fastest: stripHtmlKeepImg(r.fastest), pitfalls: stripHtmlKeepImg(r.pitfalls),
            mother: stripHtmlKeepImg(r.mother), doubt: stripHtmlKeepImg(r.doubt),
            groupMaterial: matText, groupMaterialNo: matNo, materialRef: materialRef, images: imgs,
            paper: String(r.paper ?? ''), region: String(r.region ?? ''), year: String(r.year ?? ''),
            nPaper: Number(r.n_paper || 0),
          })
          // 归并行也登记 HAS_MATERIAL 边（材料真实存在即登记；putRelation 唯一键幂等，重复登记无害）
          const evMerge = JSON.stringify({ src: 'naoku.db', rule: 'field' })
          if (matText) { putRelation(db, 'HAS_MATERIAL', 'question', mergeTarget, 'material', materialRef || mergeTarget, 1.0, evMerge); stats.relations++ }
          stats.questions++
          continue
        }
        insQ.run(
          qid, fp, canon, 'naoku', qid,
          String(r.module ?? ''), String(r.category ?? ''), String(r.kadian ?? ''), '', String(r.qtype ?? ''),
          String(r.ask_model ?? ''),
          stem, normOpts, String(r.answer ?? ''), stripHtmlKeepImg(r.analysis),
          stripHtmlKeepImg(r.reasoning), stripHtmlKeepImg(r.fastest), stripHtmlKeepImg(r.pitfalls), stripHtmlKeepImg(r.mother),
          stripHtmlKeepImg(r.doubt), String(r.related ?? ''),
          matText, matNo, materialRef,
          JSON.stringify(imgs), 0,
          Number(r.freq || 0), String(r.paper ?? ''), String(r.region ?? ''), String(r.year ?? ''),
          0, Number(r.n_paper || 0), new Date().toISOString(), cfOwn,
        )
        stats.dbgIns++
        stats.questions++
        // 同源既有 canonical（上游修订）：UPSERT 只填空位后，按同源规则用非空入站值更新可变字段。
        applySameSourceRevision(db, canon, 'naoku', {
          stem, options: normOpts, answer: String(r.answer ?? ''), analysis: stripHtmlKeepImg(r.analysis),
          reasoning: stripHtmlKeepImg(r.reasoning), fastest: stripHtmlKeepImg(r.fastest), pitfalls: stripHtmlKeepImg(r.pitfalls),
          mother: stripHtmlKeepImg(r.mother), doubt: stripHtmlKeepImg(r.doubt), category: String(r.category ?? ''),
          kadian: String(r.kadian ?? ''), qtype: String(r.qtype ?? ''), askModel: String(r.ask_model ?? ''),
          groupMaterial: matText, materialRef, images: JSON.stringify(imgs), paper: String(r.paper ?? ''),
          region: String(r.region ?? ''), year: String(r.year ?? ''), nPaper: Number(r.n_paper || 0), contentFp: cfOwn,
        })
        // 全新库抽题有效性物化列（naoku 直写 insQ.run 不写这两列 → 新库 is_single_choice 默认 0 被过滤）。
        materializeQuestionFlags(db, canon, { stem, options: normOpts, answer: String(r.answer ?? '') })
        recomputeQuestionImageFlag(db, canon)
        putAnalysis(db, canon, 'naoku', qid, stripHtmlKeepImg(r.analysis), String(r.answer ?? ''))
      } catch (e: any) {
        if (stats.errorCount === 0) console.error('[naoku-dbg] 首错行详情:', JSON.stringify({ qid, fp: (fp || '').slice(0, 8), cfOwn: (cfOwn || '').slice(0, 8), stemLen: stem.length, optsLen: String(normalizeOptions(r.options) || '').length, argsLen: 34 }))
        stats.errorCount++
        if (!stats.lastError) stats.lastError = '写入失败 qid=' + qid + ': ' + String((e && e.message) || e).slice(0, 160)
        if (stats.errorCount <= 3) console.error('[naoku-ingest] 首批插入失败详情:', e && e.message)
      }

      // ②b 出处兜底登记（孤儿题治理）：上游 `appearances` 表并非覆盖全部题——
      // 实测 48 题无 appearance 行（多为早年卷/联考卷），若只依赖 appearances
      // 登记出处，这些题就成了「孤儿题」（有题无出处）。
      // 兜底 = 用题自身的 paper/region/year 登记一条出处（数据真实存在，非臆造）。
      // 判据：先查 appearances 映射是否已有该卷；没有才兜底。
      {
        const paper = String(r.paper ?? '').trim()
        if (paper && !appearancePapers.has(paper)) {
          putQuestionSource(db, canon, 'naoku', paper + '#q', paper, String(r.region ?? ''), String(r.year ?? ''), 0, String(r.path ?? ''))
          stats.appearances++
        }
      }

      // ③ 关系边（每条边带 evidence——审计友好）
      const ev = JSON.stringify({ src: 'naoku.db', rule: 'field' })
      if (String(r.kadian ?? '').trim()) { putRelation(db, 'BELONGS_TO', 'question', canon, 'kadian', String(r.kadian).trim(), 1.0, ev); stats.relations++ }
      if (String(r.module ?? '').trim()) { putRelation(db, 'IN_MODULE', 'question', canon, 'module', String(r.module).trim(), 1.0, ev); stats.relations++ }
      if (String(r.category ?? '').trim()) { putRelation(db, 'IN_MODULE', 'question', canon, 'category', String(r.category).trim(), 1.0, ev); stats.relations++ }
      if (String(r.related ?? '').trim()) {
        for (const rid of String(r.related).split(/[,;]/).map(s => s.trim()).filter(Boolean)) {
          pendingRelated.push({ canon, rid, ev })
        }
      }
      // 上游 `mother` 是母题方法说明正文（非题目标识），只作为五维字段保存；
      // 未提供真实母题 ID 时不生成 DERIVED_FROM，避免产生 q:<整段文字> 幽灵目标。
      if (String(r.doubt ?? '').trim()) { putRelation(db, 'HAS_DOUBT', 'question', canon, 'doubt', canon, 1.0, ev); stats.relations++ }
      if (materialRef) { putRelation(db, 'HAS_MATERIAL', 'question', canon, 'material', materialRef, 1.0, ev); stats.relations++ }
      if (String(r.paper ?? '').trim()) { putRelation(db, 'APPEARS_IN', 'question', canon, 'paper', String(r.paper).trim(), 1.0, ev); stats.relations++ }
      if (String(r.region ?? '').trim()) { putRelation(db, 'SAME_REGION', 'question', canon, 'region', String(r.region).trim(), 1.0, ev); stats.relations++ }
    }
    // related 可能指向后出现的题；在 qid→最终 canonical 映射完整后再解析，防前向引用丢失。
    // 不把非 qid 文本臆造为题；被归并掉的姊妹 qid 改指向实际存在的合并目标。
    for (const rel of pendingRelated) {
      const rc = qidCanon.get(rel.rid)
      if (rc && rc !== rel.canon) { putRelation(db, 'RELATED_TO', 'question', rel.canon, 'question', rc, 1.0, rel.ev); stats.relations++ }
    }

    // ④ appearances：题 → 卷 出处（含 seq）+ 一题多出处登记
    try {
      const seen = new Set<string>()
      for (const r of upstream.prepare('SELECT qid,fp,paper,region,year,module,category,seq,path FROM appearances').all() as any[]) {
        const qid = String(r.qid ?? '').trim()
        if (!qid) continue
        const canon = qidCanon.get(qid)
        if (!canon) { stats.errorCount++; if (!stats.lastError) stats.lastError = 'appearances 引用了不存在的题目 qid=' + qid; continue }
        const paper = String(r.paper ?? '').trim()
        if (!paper) continue
        const key = canon + '|' + paper
        if (seen.has(key)) continue
        seen.add(key)
        putRelation(db, 'APPEARS_IN', 'question', canon, 'paper', paper, 1.0, JSON.stringify({ src: 'naoku.appearances', seq: Number(r.seq || 0) }))
        // 一题多出处（跨源聚合）：同一题在不同卷出现 → 多行出处
        putQuestionSource(db, canon, 'naoku', paper + '#' + Number(r.seq || 0), paper, String(r.region ?? ''), String(r.year ?? ''), Number(r.seq || 0), String(r.path ?? ''))
        stats.appearances++
      }
    } catch (e: any) {
      stats.errorCount++
      if (!stats.lastError) stats.lastError = 'appearances 处理失败: ' + String((e && e.message) || e).slice(0, 160)
    }

    // ⑤ materials：共享材料实体
    try {
      const insM = db.prepare('INSERT INTO material(mid,title,body,path) VALUES(?,?,?,?) ON CONFLICT(mid) DO UPDATE SET title=excluded.title, body=excluded.body')
      for (const r of upstream.prepare('SELECT mid,title,body,path FROM materials').all() as any[]) {
        const mid = String(r.mid ?? '').trim()
        if (!mid) continue
        try { insM.run(mid, String(r.title ?? ''), stripHtmlKeepImg(r.body), String(r.path ?? '')); stats.materials++ }
        catch (e: any) {
          stats.errorCount++
          if (!stats.lastError) stats.lastError = '材料写入失败 mid=' + mid + ': ' + String((e && e.message) || e).slice(0, 160)
        }
      }
    } catch { /* materials 缺失不影响 */ }

    // ⑥ review：人工校验
    try {
      const insR = db.prepare('INSERT INTO review(canonical_id,official_answer,verified_answer,status,at) VALUES(?,?,?,?,?) ON CONFLICT(canonical_id) DO UPDATE SET official_answer=excluded.official_answer, verified_answer=excluded.verified_answer, status=excluded.status')
      for (const r of upstream.prepare('SELECT qid,official_answer,verified_answer,status,verified_at FROM review_verified').all() as any[]) {
        const qid = String(r.qid ?? '').trim()
        if (!qid) continue
        const canon = qidCanon.get(qid) || deriveCanonicalId(qid, '', '')
        try {
          insR.run(canon, String(r.official_answer ?? ''), String(r.verified_answer ?? ''), String(r.status ?? ''), String(r.verified_at || new Date().toISOString()))
          stats.reviews++
          putRelation(db, 'REVIEWED', 'question', canon, 'review', canon, 1.0, JSON.stringify({ src: 'naoku.review_verified' }))
          stats.relations++
        } catch (e: any) {
          stats.errorCount++
          if (!stats.lastError) stats.lastError = '人工校验写入失败 qid=' + qid + ': ' + String((e && e.message) || e).slice(0, 160)
        }
      }
    } catch { /* review 缺失不影响 */ }
    })
    console.log('[naoku-dbg] insert=' + stats.dbgIns + ' merge=' + stats.dbgMerge + ' rows=' + rows.length)
    // ← 事务闭合（单源一个事务；失败回滚该源，不留半成品源）
  } finally {
    try { if (upstream && upstream.close) upstream.close() } catch { /* 已关闭 */ }
  }
  return { source: 'naoku', ...stats }
}

/* ══ 摄入：xingcezhenti（md 目录）══ */

/**
 * 摄入 xingcezhenti 题库 → `.kaogong.db`。
 * qid **直取上游**（`<sub>qid N · 类型</sub>`）——跨仓 100% 一致（实测 327/327），
 * 于是同一道题在两个源自然落到同一 canonical_id → SAME_AS 边自动成立。
 */
export function ingestXingceSource(ctx: any): any {
  const { repoRoot, db, opts = {} } = ctx
  const srcDir = join(repoRoot, 'xingcezhenti')
  if (!existsSync(srcDir)) return { source: 'xingcezhenti', skipped: true, reason: '源目录不存在' }
  const stats = { questions: 0, relations: 0, files: 0, skipped: false, errorCount: 0, lastError: '' }

  // cycle-40b：换共享 prepareQuestionUpsert（34 列含 content_fp；原 33 列私有版
  // 列序与新 schema 错位 → xingcezhenti 全量 1636 题 R45 复发（column index out of range）。
  const insQ = prepareQuestionUpsert(db)

  // 全量默认不限（maxFiles=0 表示不限）；smoke/测试用小值提速。
  // ⚠️ 教训（cycle-34 实测）：原先的 `break` 只跳出**内层**文件循环，
  // 外层模块循环继续 → maxFiles 被当成「每模块配额」而非「全局配额」，
  // 表现为「8 个文件只摄入 17 题」（政治理论模块每文件仅 ~2 题）。
  // 正解：全局配额用**标签 break**同时跳出两层循环。
  const maxFiles = opts.maxFiles && opts.maxFiles > 0 ? opts.maxFiles : Infinity
  const ev = JSON.stringify({ src: 'xingcezhenti', rule: 'parseQuestions' })

  // 白盒可观测（项目核心价值观）：吞掉的异常必须留痕，否则「静默少摄入」无法排查
  let lastError = ''

  outer:
  for (const [moduleName, dirName] of entries(XINGCE_MODULES)) {
    const modPath = join(srcDir, dirName)
    if (!existsSync(modPath)) continue
    let files: string[] = []
    try { files = readdirSync(modPath).filter(f => f.endsWith('.md') && !/README|说明|目录/i.test(f)) }
    catch (e: any) { stats.errorCount++; if (!stats.lastError) stats.lastError = '读取模块目录失败 ' + modPath + ': ' + String((e && e.message) || e); continue }
    for (const f of files) {
      if (stats.files >= maxFiles) break outer
      const full = join(modPath, f)
      let qs: any[] = []
      try { qs = parseQuestions(full, 200) } catch (e: any) { stats.errorCount++; lastError = 'parse: ' + (e && e.message); if (!stats.lastError) stats.lastError = lastError; continue }
      if (!qs.length) continue
      stats.files++
      for (const q of qs) {
        // qid：parseQuestions 已从 `<sub>qid N · 类型</sub>` 直取上游 qid（cycle-34 加字段）
        const qid = String((q as any).qid || '').trim()
        // cycle-40：内容指纹（粉笔系 qid 命中已合并 naoku；与 gwy/xingce-app 内容同题走 cf 合并）
        const cfp = contentFingerprint(q.stem, JSON.stringify(q.options || {}))
        const canon = deriveCanonicalId(qid, '', q.stem, { contentFp: cfp || undefined })
        const imgs = extractImages(q.stem)
        try {
          // cycle-40：跨源去重第二层——content_fp 命中已有 canonical（他源已入库同题）→ 归并
          let mergeTarget: string | null = null
          if (cfp) {
            try {
              const ex = db.prepare('SELECT canonical_id FROM question WHERE content_fp = ? LIMIT 1').get(cfp)
              if (ex && ex.canonical_id && String(ex.canonical_id) !== canon) mergeTarget = String(ex.canonical_id)
            } catch { /* 查重失败 → 正常插入 */ }
          }
          // cycle-40b：cf 命中跨源主行时**不 insQ.run**（同 naoku 修复——UPSERT 会吸进主行）
          if (mergeTarget) {
            putQuestionSource(db, mergeTarget, 'xingcezhenti', f + '#' + q.number, String(q.paperFile || f), String(q.region || ''), String(q.year || ''), Number(q.number || 0), full)
            putAnalysis(db, mergeTarget, 'xingcezhenti', f + '#' + q.number, String(q.analysis || ''), String(q.correctAnswer || ''))
            // 同一共享归并回填：先到主行缺材料/图片时由后到 xingcezhenti 行补齐，并重算 has_image。
            backfillMergedQuestion(db, mergeTarget, {
              groupMaterial: String(q.groupMaterial || ''), groupMaterialNo: Number(q.groupMaterialNo || 0),
              images: imgs, paper: String(q.paperFile || f), region: String(q.region || ''), year: String(q.year || ''),
              seq: Number(q.number || 0),
            })
            stats.questions++
            continue
          }
          const finalCanon = canon
          insQ.run(
            qid, '', finalCanon, 'xingcezhenti', f + '#' + q.number,
            String(q.module || moduleName), '', '', '', String(q.type || ''), '',
            String(q.stem || ''), JSON.stringify(q.options || {}), String(q.correctAnswer || ''),
            String(q.analysis || ''), '', '', '', '', '', '',
            String(q.groupMaterial || ''), Number(q.groupMaterialNo || 0), '',
            JSON.stringify(imgs), imgs.length ? 1 : 0,
            0, String(q.paperFile || ''), String(q.region || ''), String(q.year || ''),
            // cycle-55 修复：参数顺序须与 QUESTION_COLS 严格一致——
            // 末两列是 updated_at, content_fp（原写成 cfp, 时间戳 → xingcezhenti 全量
            // content_fp=时间戳、cf 去重失效、跨源归并/富字段回填打偏，实测 kadian
            // 图形推理 naoku.db 1895 → pool 925 的根因之一）。
            Number(q.number || 0), 0, new Date().toISOString(), cfp,
          )
          applySameSourceRevision(db, finalCanon, 'xingcezhenti', {
            stem: String(q.stem || ''), options: JSON.stringify(q.options || {}), answer: String(q.correctAnswer || ''),
            analysis: String(q.analysis || ''), qtype: String(q.type || ''), groupMaterial: String(q.groupMaterial || ''),
            images: imgs, paper: String(q.paperFile || ''), region: String(q.region || ''), year: String(q.year || ''),
            nPaper: 0, contentFp: cfp,
          })
          putAnalysis(db, finalCanon, 'xingcezhenti', f + '#' + q.number, String(q.analysis || ''), String(q.correctAnswer || ''))
          stats.questions++
          materializeQuestionFlags(db, finalCanon, { stem: String(q.stem || ''), options: JSON.stringify(q.options || {}), answer: String(q.correctAnswer || '') })
          recomputeQuestionImageFlag(db, finalCanon)
        } catch (e: any) { stats.errorCount++; lastError = 'insert: ' + (e && e.message); if (!stats.lastError) stats.lastError = lastError }
        // 一题多出处：登记本源出处（跨源聚合——同一 canonical_id 可有 N 行）
        putQuestionSource(db, canon, 'xingcezhenti', f + '#' + q.number, String(q.paperFile || f), String(q.region || ''), String(q.year || ''), Number(q.number || 0), full)
        // 跨源 SAME_AS：qid 命中 ⇒ 与 naoku 同一 canonical_id ⇒ 关系边自动成立
        if (qid) {
          putRelation(db, 'SAME_AS', 'question', canon, 'question', canon, 1.0, ev)
          stats.relations++
        }
        if (String(q.module || moduleName)) { putRelation(db, 'IN_MODULE', 'question', canon, 'module', String(q.module || moduleName), 1.0, ev); stats.relations++ }
        if (String(q.groupMaterial || '').trim()) { putRelation(db, 'HAS_MATERIAL', 'question', canon, 'material', String(q.paperFile || f), 1.0, ev); stats.relations++ }
      }
    }
  }
  return { source: 'xingcezhenti', ...stats, ...(lastError ? { lastError } : {}) }
}

/* ══ P6 · gwy-zhenti（真题卷 md 全量入池 · cycle-39）══ */

/**
 * 摄入 gwy-zhenti 真题卷 → `.kaogong.db`。
 *
 * ── 动机（研究 20 §1 端到端审计）──
 *   此前真题卷/专题视图走 paperApi **直读第三方目录**（loadPaper 逐卷 readFileSync）——
 *   题目未进存储层（研究 15 C6「两跳退化」最后一个未收敛源）。
 *   入池后：真题卷题与 naoku/xingce-app **同池可查**（SAME_AS 由 qid 命中自动成立——
 *   粉笔系同 qid 命名空间），统一检索覆盖全部 7 题源。
 *
 * ── 形状对齐 ──
 *   loadPaper 题目形状（no/stem/type/options{A:文本}/correctAnswer/analysis/groupMaterial）
 *   与练习链路同形——直接映射。无 qid → canonical_id = `q:gwy-zhenti:<paperId>#<no>`
 *   （源内唯一键：卷+题号；namespace 隔离防撞库）。
 *   题面保留 `<details>`/img 占位（stripHtmlKeepImg 同模板）。
 *   申论题（无 options）入池：options 空、answer=空、reference 保留——与练习链路降级一致。
 *
 * ── 性能 ──
 *   loadPaper 首查触发 paperIndex 构建（快照命中 ~ms/卷）；1683 卷全量摄入走单事务。
 */
export async function ingestGwyZhentiSource(ctx: any): Promise<any> {
  const { repoRoot, dataDir, db, opts = {} } = ctx
  // 动态 import（paperData 体量大；R33 教训：必须在事务外 await）
  let loadPaper: any = null, buildPaperIndex: any = null
  try {
    ;({ loadPaper, buildPaperIndex } = await import('./paperData.js'))
  } catch (e: any) {
    const reason = 'paperData 模块加载失败: ' + (e && e.message ? e.message : String(e))
    return { source: 'gwy-zhenti', skipped: true, lastError: reason, reason, questions: 0, relations: 0 }
  }
  let papers: any[] = []
  try {
        const idx = buildPaperIndex(repoRoot, false, dataDir)
    papers = idx.papers || []
  } catch (e: any) {
    const reason = '卷索引构建失败: ' + (e && e.message ? e.message : String(e))
    return { source: 'gwy-zhenti', skipped: true, lastError: reason, reason, questions: 0, relations: 0 }
  }
  if (!papers.length) {
    const reason = '卷索引为空（源已安装但无可解析真题卷）'
    return { source: 'gwy-zhenti', skipped: true, lastError: reason, reason, questions: 0, relations: 0 }
  }

  const maxPapers = opts.maxPapers && opts.maxPapers > 0 ? opts.maxPapers : papers.length
  const stats = { questions: 0, relations: 0, papers: 0, materials: 0, questionExtras: 0, skipped: false, files: 0, lastError: '', errorCount: 0 }
  const insQ = prepareQuestionUpsert(db)
  const ev = JSON.stringify({ src: 'gwy-zhenti', rule: 'loadPaper' })

  // cycle-60 R6：卷级元数据写入原语（transaction 外 prepare，单源一个事务纪律）
  // 新列用**独立 UPDATE** 写，绝不扩 QUESTION_COLS（那是 7 源共用的位置参数，扩列必错位——cycle-40b/55 事故）。
  const insPaper = db.prepare(
    `INSERT INTO paper(paper_id, exam, region, province, year, subject, paper_type,
       question_count, parsed_question_count, image_count, verified, source, nature, rel_path, material_count, built_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(paper_id) DO UPDATE SET
       exam=excluded.exam, region=excluded.region, province=excluded.province, year=excluded.year,
       subject=excluded.subject, paper_type=excluded.paper_type,
       question_count=excluded.question_count, parsed_question_count=excluded.parsed_question_count,
       image_count=excluded.image_count, verified=excluded.verified, source=excluded.source,
       nature=CASE WHEN LENGTH(paper.nature)>0 THEN paper.nature ELSE excluded.nature END,
       rel_path=excluded.rel_path, material_count=excluded.material_count, built_at=excluded.built_at`,
  )
  const insMaterial = db.prepare(
    `INSERT INTO paper_material(mid, paper_id, kind, no, title, body, path, at)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(mid) DO UPDATE SET body=excluded.body, title=excluded.title`,
  )
  // 只填空位：跨源命中同一 canonical 时不洗掉先到源的数据（STORAGE-LAYER §8 合并语义）
  const updQExtra = db.prepare(
    `UPDATE question SET
       score = CASE WHEN score IS NOT NULL THEN score ELSE ? END,
       requirement = CASE WHEN LENGTH(requirement)>0 THEN requirement ELSE ? END,
       reference = CASE WHEN LENGTH(reference)>0 THEN reference ELSE ? END,
       related_materials = CASE WHEN LENGTH(related_materials)>0 THEN related_materials ELSE ? END,
       paper_id = CASE WHEN LENGTH(paper_id)>0 THEN paper_id ELSE ? END,
       q_no = CASE WHEN q_no IS NOT NULL AND q_no>0 THEN q_no ELSE ? END,
       material_mid = CASE WHEN LENGTH(material_mid)>0 THEN material_mid ELSE ? END
     WHERE canonical_id = ?`,
  )

  withTx(db, () => {
    putSource(db, 'gwy-zhenti', 'recommended', 'gwy-zhenti（真题卷 md）', join(repoRoot, 'gwy-zhenti'))
    // 逐卷：loadPaper → 题目映射 → UPSERT（单源一个事务）
    for (const meta of papers.slice(0, maxPapers)) {
      try {
        // 唯一的整卷解析点（paper-audit D：严禁二次 loadPaper/parsePaperText）
        const paper = loadPaper(repoRoot, meta.id)
        if (!paper || paper.error || !Array.isArray(paper.questions)) {
          stats.errorCount++
          if (!stats.lastError) stats.lastError = '卷解析失败 ' + meta.id + ': ' + String((paper && paper.error) || '无题目数组')
          continue
        }
        stats.papers++
        const builtAt = new Date().toISOString()

        // ── 卷级标量：索引记录 meta 为准（含 province/relPath 与路径回退），nature 从详情补 ──
        let materialCount = 0
        const writeMaterial = (kind: string, no: number, title: string, body: string, path: string) => {
          if (!body || typeof body !== 'string') return
          const mid = 'pm:' + meta.id + ':' + kind + ':' + no
          try { insMaterial.run(mid, meta.id, kind, no, title, body.slice(0, 20000), path, builtAt); materialCount++ }
          catch (e: any) {
            stats.errorCount++
            if (!stats.lastError) stats.lastError = '材料写入失败 ' + meta.id + ': ' + String((e && e.message) || e)
          }
        }
        // 申论材料（paper.materials 来自 parseMaterials：{no,text}）
        for (const m of (Array.isArray(paper.materials) ? paper.materials : [])) {
          writeMaterial('s', Number(m.no || 0), '材料 ' + (m.no || ''), String(m.text || ''), meta.id)
        }
        // 行测组材料（题块 groupMaterial/groupMaterialNo：同组 4-6 题共享 → mid 去重由 UNIQUE 保证）
        const seenG = new Set<number>()
        for (const q of (paper.questions || [])) {
          const gno = Number(q.groupMaterialNo || 0)
          if (gno > 0 && q.groupMaterial && !seenG.has(gno)) {
            seenG.add(gno)
            writeMaterial('g', gno, '材料 ' + gno, String(q.groupMaterial), meta.id)
          }
        }
        insPaper.run(
          String(meta.id), String(meta.exam || ''), String(meta.region || ''), String(meta.province || ''),
          meta.year == null ? null : Number(meta.year), String(meta.subject || ''), String(meta.paperType || ''),
          meta.questionCount == null ? null : Number(meta.questionCount), Number(paper.questions.length),
          meta.imageCount == null ? null : Number(meta.imageCount), meta.verified ? 1 : 0,
          String(meta.source || ''), String(paper.nature || ''), String(meta.relPath || ''), materialCount, builtAt,
        )
        stats.materials += materialCount

        for (const q of paper.questions) {
          const no = Number(q.no || 0)
          const qid = 'gwy:' + meta.id + '#' + no   // 源内唯一键（卷+题号）
          // cycle-40：内容指纹——与 xingce-app/naoku 同题内容归一（出处保留，解析多版本）
          const stemNorm = stripHtmlKeepImg(q.stem)
          const cfp = contentFingerprint(stemNorm, q.options)
          const canon = deriveCanonicalId(qid, '', stemNorm || undefined, { namespace: 'gwy-zhenti', contentFp: cfp || undefined })
          // gwy 卷面无 qid 上游键——但与 xingcezhenti/naoku 的同题可能内容一致：
          // SAME_AS 不在此建（无强证据键），留给 fp 命中或人工校验（合并靠认亲）。
          const relations: Array<{ type: any, dstKind: string, dstId: string, weight?: number }> = []
          // cycle-75 BL-MOD-01：模块优先取题级细分（parsePaperText 由卷首「题型与作答说明」
          // 的题号区间注入六模块），无细分时才回落科目名——此前一律写 subject，
          // 导致 44,692 题（51.6%）module='行测' 而不是六模块之一，按模块抽题整体取不到真题卷。
          const qModule = String(q.module || paper.subject || '行测')
          relations.push({ type: 'IN_MODULE', dstKind: 'module', dstId: qModule })
          if (paper.exam) relations.push({ type: 'APPEARS_IN', dstKind: 'paper', dstId: meta.id })
          if (paper.region) relations.push({ type: 'SAME_REGION', dstKind: 'region', dstId: String(paper.region) })
          if (String(q.type || '').trim()) relations.push({ type: 'IN_MODULE', dstKind: 'category', dstId: String(q.type) })
          const optsMap = q.options && typeof q.options === 'object' && !Array.isArray(q.options) ? JSON.stringify(q.options) : ''
          const imgs = extractImages(q.stem)
          const r = upsertQuestionBundle(insQ, {
            qid, canonicalId: canon, sourceId: 'gwy-zhenti', localKey: meta.id + '#' + no,
            module: qModule, qtype: String(q.type || ''),
            stem: stripHtmlKeepImg(q.stem), options: optsMap,
            answer: String(q.correctAnswer || '').toUpperCase(),
            analysis: stripHtmlKeepImg(q.analysis), contentFp: cfp,
            groupMaterial: stripHtmlKeepImg(q.groupMaterial || ''),
            images: JSON.stringify(imgs), hasImage: imgs.length ? 1 : 0,
            paper: meta.id, region: String(paper.region || ''), year: String(paper.year || ''),
            seq: no,
          }, { evidence: ev, relations }, { db, localKey: meta.id + '#' + no, paper: meta.id, region: String(paper.region || ''), year: String(paper.year || ''), seq: no })
          if (!r.ok) {
            stats.errorCount++
            if (!stats.lastError) stats.lastError = '题写入失败 ' + meta.id + '#' + no
            continue
          }
          stats.questions++
          // cycle-60 R6：卷级题字段独立 UPDATE（merge 分支写 r.mergedInto，防写空行/洗先到源数据）
          const targetCanon = String(r.mergedInto || canon)
          const gno = Number(q.groupMaterialNo || 0)
          const matMid = gno > 0 ? 'pm:' + meta.id + ':g:' + gno : ''
          try {
            // gwy 真题卷题面有 Markdown 图片（转写截图）；标志含题面/选项/材料，不仅 stem HTML。
            recomputeQuestionImageFlag(db, targetCanon)
            updQExtra.run(
              q.score == null ? null : Number(q.score), String(q.requirement || ''), String(q.reference || ''),
              String(q.relatedMaterials || ''), String(meta.id), no, matMid, targetCanon,
            )
            stats.questionExtras++
          } catch (e: any) {
            stats.errorCount++
            if (!stats.lastError) stats.lastError = '题扩展字段写入失败 ' + meta.id + '#' + no + ': ' + String((e && e.message) || e)
          }
        putAnalysis(db, targetCanon, 'gwy-zhenti', meta.id + '#' + no, String(q.analysis || ''), String(q.correctAnswer || '').toUpperCase())
          stats.relations += relations.length
        }
      } catch (e: any) {
        stats.errorCount++
        stats.lastError = '卷 ' + meta.id + ': ' + (e && e.message ? e.message : String(e))
        /* 单卷失败不阻塞整轮（单源内继续） */
      }
    }
  })
  return { source: 'gwy-zhenti', ...stats }
}
