/**
 * server/paperApi.ts — 真题卷 / 专题 / 申论评改 域（v1.6 · v9 统一数据层）
 *
 * 端点：
 *   GET  /api/papers?subject=&exam=&year=&province=&q=  试卷列表（含聚合维度；
 *              cycle-13 新增 province 过滤：省考卷=省级目录名、国考卷=「全国」；
 *              响应含 provinces facet：[{ name, total, minYear, maxYear, subjects }]）
 *   GET  /api/paper?id=<paperId>               单卷详情（材料+题目+参考答案）
 *   GET  /api/topics                           专题（科目级 + 申论题型）
 *   POST /api/essay/grade  {questionId|question, answer}  申论离线评分
 *   GET  /api/essay/list?type=                 申论题目列表（跨卷聚合，供专题练习）
 *
 * ── v9 改造（消除外源直读）──
 *   旧实现：`isPoolFresh() ∧ paper 表有数据` 才读池，否则**回落 md 逐卷扫盘**。
 *   v9：唯一读路径 = 统一池（paper / paper_material / question 卷级列）；
 *   域未就绪时经 dataGate 按需摄入 gwy-zhenti 后重读，仍不可用则返回结构化未就绪。
 *   md 只在适配层（ingestGwyZhentiSource）被读取——运行期零 md IO（I-DB-1）。
 *
 *   ⚠️ 图片端点 `/api/paper-img` 仍按 rel_path 从素材目录取流：
 *   「媒体按内容寻址引用、不复制进库」是既定架构决策（L3 不做 BLOB），
 *   它是媒体取流而非题目事实直读，与 I-DB-1 不冲突。
 */
import { gradeEssay, gradeEssayArticle } from '../adapters/paperData.js'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { resolve, extname, dirname, sep } from 'node:path'
import { poolListPapers, poolLoadPaper } from './poolPaper.js'
import { poolBuildTopicTreeCached, poolEssayList, buildTopicsFromPool } from './poolTopics.js'
import { makeTopicsReadJobs } from './topicsReadJobs.js'
import { ensureDomain, domainReady } from './dataGate.js'
import { pipeFileToResponse, imageMime } from '../shared/media.js'
/**
 * cycle-78 BL-API-16：模考错题入本**复用练习链路的同一实现**。
 * 禁止在 paperApi 里另写一套箱位迁移/去重/容量逻辑——那会让
 * 「同一道题从刷题页答错」与「从模考答错」产生两份不同的 SRS 状态。
 */
import { srsHooks } from './srs.js'
import { kgSrsDueAt, kgTrimWrongBook } from '../shared/kernel.js'
import { upsertWrongEntry, removeWrongEntry } from './reviewStore.js'
import { enqueueUserWrite, poolDb } from '../adapters/poolDb.js'
// BL-ERR-03：统一错误码（响应追加 code/retryable/hint；既有 error 文案零改动）
import { errFields } from '../shared/errors.js'

/** T-022：Object.entries 在动态对象上会退化为 unknown，统一走此辅助保持 any 语义 */
const entries = (o: any): Array<[string, any]> => Object.entries(o || {})

const PAPER_REPO = 'gwy-zhenti'

/**
 * 图片服务：把试卷内相对引用 assets-xxx/hash.png 映射到磁盘真实文件。
 * 关键：paperId 形如「国考/2008/行测-统考」= 目录路径 + 文件名（无 .md），
 * 图片与 md 同级，故基准目录是 dirname(paperId)，不是 paperId 自身。
 * 安全：resolve 后必须仍在 gwy-zhenti 内（防路径穿越）；只服务白名单扩展名。
 */
function servePaperImage(repoRoot: any, paperId: any, relPath: any, res: any) {
  const root = resolve(repoRoot, PAPER_REPO)
  const paperDir = resolve(root, dirname(paperId))
  const rootPrefix = root + sep
  // 第七轮：上游 2026 卷把素材从「与 md 同级」改为「图片/ 子目录」——
  // 旧布局 paperDir/assets-xxx/hash.png；新布局 paperDir/图片/assets-xxx/hash.png。
  // 按候选顺序回退（先旧后新），两者都在 gwy-zhenti 安全边界内才取流。
  // 这与 v1.16 kg-img 的扩展名探测回退同族：渲染层 rel_path 保持稳定，服务端兼容多布局。
  const candidates = [resolve(paperDir, relPath), resolve(paperDir, '图片', relPath)]
  let target: any = null
  let stat: any = null
  for (const cand of candidates) {
    if (!(cand === root || cand.startsWith(rootPrefix))) { res.writeHead(403); res.end('forbidden'); return }
    try {
      const s = existsSync(cand) ? statSync(cand) : null
      if (s && s.isFile()) { target = cand; stat = s; break }
    } catch { /* 候选不可达 → 试下一个 */ }
  }
  const ext = extname(target || candidates[0]).toLowerCase()
  const mime = imageMime(ext)
  if (!mime) { res.writeHead(415); res.end('unsupported'); return }
  if (!stat || !target) { res.writeHead(404); res.end('not found'); return }
  /**
   * cycle-76 BL-RES-01：改用 shared 的 `pipeFileToResponse`（断连即停止读盘）。
   * 原实现只处理读流出错；客户端中途 abort 时读流会继续读完整个文件（实测 648MB）。
   */
  pipeFileToResponse(() => createReadStream(target), mime, stat.size, res)
}

/**
 * 把题目/材料里的 markdown 图片引用改写成可访问 URL。
 * `![](assets-229/x.png)` → `![](<mount>/api/paper-img?id=<paperId>&p=assets-229/x.png)`
 */
function rewriteImages(text: any, paperId: any, mountPath: any) {
  if (!text) return text
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (full: any, alt: any, src: any) => {
    if (/^https?:\/\//i.test(src)) return full
    const encoded = encodeURIComponent(src)
    return `![${alt}](${mountPath}/api/paper-img?id=${encodeURIComponent(paperId)}&p=${encoded})`
  })
}

/**
 * v9：唯一读路径 = 统一池。
 * @param dataCtx { repoRoot, dataDir } —— 供 dataGate 按需摄入（不再用于读 md）
 *
 * 兼容性硬约束（STORAGE-LAYER §8）：响应字段零删改。`sourceTier` 恒为 'pool'，
 * 未就绪时额外给 `ready:false / fallback:true / hint`（旧客户端读 fallback 走降级渲染）。
 */
export function makePaperApi({ repoRoot, store, mountPath = '/kaogong', dataCtx, cache, getDb, getDbPath }: any) {
  const { loadProgress, saveProgress } = store
  /**
   * cycle-38：专题树缓存入口。`cache` 与 `repoRoot` 都由 server 层注入（依赖反转，
   * 测试可不传 cache → 自动退化为无缓存纯函数，行为等价旧实现）。
   */
  const topicTree = () => poolBuildTopicTreeCached(cache, String(repoRoot || '-'))
  const topicsEmptyShell = () => ({ channels: [], topics: [], subjects: [], stats: {} })
  /** HTTP 装配时注入受管 jobs（复用当前连接的路径）；直接构造/旧单测未传时保留同步语义。 */
  let topicsJobs: ReturnType<typeof makeTopicsReadJobs> | null = null
  const jobsOf = () => (cache && typeof cache.get === 'function' && typeof getDb === 'function' && typeof getDbPath === 'function'
    ? (topicsJobs ??= makeTopicsReadJobs({ cache, getDb, getDbPath })) : null)
  /** 单卷读取（唯一路径：池） */
  const loadPaperSafe = (id: any): any => poolLoadPaper(id)

  /** 确保 paper 域就绪（按需摄入 gwy-zhenti）；返回未就绪信息（undefined = 就绪） */
  async function ensurePaper(): Promise<{ hint?: string, ingesting?: boolean } | undefined> {
    const ctx = dataCtx || { repoRoot, dataDir: '' }
    const r = await ensureDomain('paper', ctx)
    if (r.ready) return undefined
    return {
      ingesting: !!r.ingesting,
      hint: r.hint || '真题卷数据尚未入库——请到「📦 题库管理」安装 gwy-zhenti 后在「🗄️ 统一题库」重建',
    }
  }
  /** 未就绪响应（统一形状：ready/fallback/ingesting/hint） */
  const notReady = (g: { hint?: string, ingesting?: boolean } | undefined, extra: any = {}) => ({
    ...extra, ready: false, fallback: true,
    ingesting: !!(g && g.ingesting),
    hint: (g && g.hint) || '真题卷数据尚未入库——请到「📦 题库管理」安装 gwy-zhenti 后在「🗄️ 统一题库」重建',
  })
  /** 已就绪域的业务空集/不存在的卷，不得伪装成「题库未安装」；只有域确实未就绪才触发按需摄入。 */
  const paperDomainReady = () => domainReady('paper').ready
  const notFoundPaper = (id: any) => ({ error: '试卷不存在: ' + String(id || ''), code: 'BAD_REQUEST', retryable: false, hint: '从真题卷列表点开现有试卷，或到题库管理检查该题库是否已更新' })

  /** 图片端点（二进制，由 HTTP 层在 JSON 链路之前分流调用） */
  function serveImage(params: any, res: any) {
    // URLSearchParams 对已编码的 %2F 不二次解码，这里显式解码一次（try 保护幂等）
    const dec = (v: any) => { try { return decodeURIComponent(v || '') } catch { return v || '' } }
    const id = dec(params.get('id'))
    const p = dec(params.get('p'))
    if (!id || !p) { try { res.writeHead(400); res.end('bad request') } catch {} ; return }
    servePaperImage(repoRoot, id, p, res)
  }

  async function handlePaperApi(path: any, params: any, post: any, method: any, wsRaw: any) {
    // 试卷列表（cycle-13：新增 province 省份过滤；响应透出 provinces facet 与 subjects 并列）
    if (path === '/api/papers' && method === 'GET') {
      const filters = {
        subject: params.get('subject') || undefined,
        exam: params.get('exam') || undefined,
        year: params.get('year') || undefined,
        province: params.get('province') || undefined,
        q: params.get('q') || undefined,
      }
      let out = poolListPapers(filters)
      if (!out.total) {
        if (paperDomainReady()) {
          // 域已就绪但筛选无结果 = 正常空集，返回 ready:true 与 no-store 友好的普通载荷，
          // 不误导「题库未安装」，不触发重复 ensurePaper。
          return { ...out, ready: true }
        }
        const g = await ensurePaper()
        out = poolListPapers(filters)
        if (!out.total && !paperDomainReady()) return notReady(g, out)
        if (!out.total) return { ...out, ready: true }
      }
      return out
    }

    // 单卷详情
    if (path === '/api/paper' && method === 'GET') {
      const id = params.get('id') || ''
      if (!id) return { error: '缺少 id 参数', ...errFields('BAD_REQUEST', '从真题卷列表点开一卷即可') }
      let paper = loadPaperSafe(id)
      if (paper.error) {
        if (paperDomainReady()) return notFoundPaper(id)
        const g = await ensurePaper()
        paper = loadPaperSafe(id)
        if (paper.error) return notReady(g, paper)
      }
      // 图片引用改写为可直接访问的 URL（T-018）
      for (const m of paper.materials || []) m.text = rewriteImages(m.text, id, mountPath)
      for (const q of paper.questions || []) {
        q.stem = rewriteImages(q.stem, id, mountPath)
        q.reference = rewriteImages(q.reference, id, mountPath)
        // cycle-26 D-1：行测题组共享材料（资料分析 `## 材料 N` 形态）同样改写图片引用
        if (q.groupMaterial) q.groupMaterial = rewriteImages(q.groupMaterial, id, mountPath)
      }
      return paper
    }

    // 专题（v1.7.1：行测/申论分频道 + 每专题带练习入口）
    if (path === '/api/topics' && method === 'GET') {
      // HTTP 首次聚合由受管只读任务完成；仅当未注入 jobs（直调 makePaperApi 的旧单测）
      // 时退回同步路径。旧代缓存失效/数据根变更后的重取仍经同一 jobs；若并发写入后缓存键已被有效新值填好直接采用。
      const topicJobs = jobsOf()
      if (topicJobs) {
        let res = await topicJobs.getPayload(String(repoRoot || '-'))
        if (!res.ok && res.stale) res = await topicJobs.getPayload(String(repoRoot || '-'))
        if (res.ok && res.payload) {
          if ((res.payload.channels || []).length) return res.payload
          const g = await ensurePaper()
          res = await topicJobs.getPayload(String(repoRoot || '-'))
          if (res.ok && res.payload && (res.payload.channels || []).length) return res.payload
          return notReady(g, res.payload || { channels: [], topics: [], stats: {} })
        }
        return { error: '专题只读快照暂不可用：' + (res.error || '读取线程未返回结果'), retryable: true, ready: false, ...topicsEmptyShell() }
      }
      let tree = topicTree()
      if (!(tree.channels || []).length) {
        const g = await ensurePaper()
        tree = topicTree()
        if (!(tree.channels || []).length) return notReady(g, tree)
      }
      return { ...tree, subjects: buildTopicsFromPool() }  // 兼容旧字段 topics/subjects
    }

    // 申论题目聚合列表（按题型筛选，供专题练习）
    if (path === '/api/essay/list' && method === 'GET') {
      const wantType = params.get('type') || ''
      const limit = Math.min(60, parseInt(params.get('limit') || '20'))
      let out = poolEssayList(wantType, limit)
      if (!out.total) {
        if (paperDomainReady()) return { ...out, ready: true }
        const g = await ensurePaper()
        out = poolEssayList(wantType, limit)
        if (!out.total && !paperDomainReady()) return notReady(g, out)
        if (!out.total) return { ...out, ready: true }
      }
      return out
    }

    // 申论离线评分
    if (path === '/api/essay/grade' && method === 'POST') {
      let question = post.question
      // 也支持只传 paperId + no 由服务端取题（防客户端伪造参考答案）
      if (!question && post.paperId) {
        const paper = loadPaperSafe(post.paperId)
        if (paper.error) return paperDomainReady() ? notFoundPaper(post.paperId) : notReady(await ensurePaper(), paper)
        question = (paper.questions || []).find((q: any) => q.no === +post.no)
      }
      if (!question) return { error: '缺少题目（question 或 paperId+no）', ...errFields('BAD_REQUEST', '从卷面题目进入评分即可') }
      const answer = String(post.answer || '')
      if (!answer.trim()) return { error: '作答内容为空', ...errFields('BAD_REQUEST', '先输入作答内容再提交评分') }
      const result = gradeEssay(question, answer)

      // 落进度：essayRecords（供趋势与历史）
      const progress = loadProgress(wsRaw)
      progress.essayRecords = progress.essayRecords || []
      progress.essayRecords.push({
        ts: Date.now(),
        paperId: post.paperId || null,
        no: post.no || null,
        chars: result.chars,
        score: result.score,
        max: result.max,
        ratio: result.max ? +(result.score / result.max).toFixed(3) : 0,
      })
      if (progress.essayRecords.length > 200) progress.essayRecords = progress.essayRecords.slice(-200)
      saveProgress(wsRaw, progress)
      return { ...result, progress: { essays: progress.essayRecords.length } }
    }

    // 申论历史
    if (path === '/api/essay/history' && method === 'GET') {
      const p = loadProgress(wsRaw)
      const recs = (p.essayRecords || []).slice(-50).reverse()
      const avg = recs.length ? +(recs.reduce((s: any, r: any) => s + (r.ratio || 0), 0) / recs.length * 100).toFixed(1) : 0
      return { total: (p.essayRecords || []).length, recent: recs, avgRatio: avg }
    }

    // T-017 大作文专项评估（字数分档 + 结构 + 论证）
    if (path === '/api/essay/article' && method === 'POST') {
      let question = post.question
      if (!question && post.paperId) {
        const paper = loadPaperSafe(post.paperId)
        if (paper.error) return paperDomainReady() ? notFoundPaper(post.paperId) : notReady(await ensurePaper(), paper)
        question = (paper.questions || []).find((q: any) => q.no === +post.no)
      }
      const answer = String(post.answer || '')
      if (!answer.trim()) return { error: '作答内容为空', ...errFields('BAD_REQUEST', '先输入作答内容再提交评分') }
      const result = gradeEssayArticle(answer, (question && question.requirement) || post.requirement || '')
      const progress = loadProgress(wsRaw)
      progress.essayRecords = progress.essayRecords || []
      progress.essayRecords.push({
        ts: Date.now(), paperId: post.paperId || null, no: post.no || null,
        chars: result.chars, score: result.score, max: result.max,
        ratio: result.max ? +(result.score / result.max).toFixed(3) : 0, mode: 'article',
      })
      if (progress.essayRecords.length > 200) progress.essayRecords = progress.essayRecords.slice(-200)
      saveProgress(wsRaw, progress)
      return { ...result, progress: { essays: progress.essayRecords.length } }
    }

    // ── T-016 整卷模考 ──
    // 开始模考：返回整卷题目（剥离参考答案，防作弊）+ 计时预算
    if (path === '/api/paper/exam/start' && method === 'GET') {
      const id = params.get('id') || ''
      let paper = loadPaperSafe(id)
      if (paper.error) {
        if (paperDomainReady()) return notFoundPaper(id)
        const g = await ensurePaper()
        paper = loadPaperSafe(id)
        if (paper.error) return notReady(g, paper)
      }
      const qs = (paper.questions || []).map((q: any) => ({
        no: q.no, stem: rewriteImages(q.stem, id, mountPath), score: q.score,
        options: q.options || {},
        // cycle-27：题型 + 题组材料随题下发——组材料不是答案（资料分析多题共享），
        // 剥离它会让材料区消失（实测 130 题 0 题带材料）；answer/analysis 仍绝不下发
        type: q.type || '',
        groupMaterial: q.groupMaterial ? rewriteImages(q.groupMaterial, id, mountPath) : '',
        groupMaterialNo: q.groupMaterialNo || 0,
        // 答案与解析绝不下发（防作弊）：交卷时服务端自行比对后回传
      }))
      const totalScore = qs.reduce((s: any, q: any) => s + (q.score || 0), 0) || qs.length
      return {
        id, exam: paper.exam, year: paper.year, subject: paper.subject, paperType: paper.paperType,
        questionCount: qs.length, totalScore,
        // 行测默认 120 分钟；申论 150 分钟（真实考场时长）
        durationSec: paper.subject === '申论' ? 9000 : 7200,
        questions: qs,
        startedAt: new Date().toISOString(),
      }
    }

    // 交卷：按模块统计得分（行测按题型，申论按题目）
    if (path === '/api/paper/exam/submit' && method === 'POST') {
      const id = post.id || ''
      const answers = post.answers || {}    // { no: 'A' }
      const elapsedSec = Math.max(0, parseInt(post.elapsedSec || '0'))
      let paper = loadPaperSafe(id)
      if (paper.error) {
        if (paperDomainReady()) return notFoundPaper(id)
        const g = await ensurePaper()
        paper = loadPaperSafe(id)
        if (paper.error) return notReady(g, paper)
      }

      const byType: any = {}
      let correct = 0, answered = 0, scored = 0, totalScore = 0
      const detail: any[] = []
      for (const q of paper.questions || []) {
        const mine = String(answers[q.no] || '').toUpperCase().trim()
        const right = String(q.correctAnswer || '').toUpperCase().trim()
        const isCorrect = !!right && mine === right
        const type = q.type || (paper.subject === '申论' ? '申论' : '未分类')
        totalScore += q.score || 0
        if (mine) answered++
        if (isCorrect) { correct++; scored += q.score || 0 }
        const bt = (byType[type] = byType[type] || { total: 0, correct: 0, answered: 0, score: 0 })
        bt.total++
        // 未答题只进 total，不得计入分模块 answered（否则“已答 1 题”却显示分模块已答 2 题）。
        if (mine) bt.answered++
        if (isCorrect) { bt.correct++; bt.score += q.score || 0 }
        detail.push({ no: q.no, type, mine: mine || null, right: right || null, isCorrect, score: q.score || 0 })
      }
      const acc = answered ? Math.round(correct / answered * 100) : 0
      const modules = entries(byType).map(([t, v]) => ({
        type: t, total: v.total, answered: v.answered, correct: v.correct,
        rate: v.answered ? Math.round(v.correct / v.answered * 100) : 0, score: v.score,
      })).sort((a, b) => a.rate - b.rate)

      // 落进度：模考记录（供趋势）
      const progress = loadProgress(wsRaw)
      progress.examRecords = progress.examRecords || []
      progress.examRecords.push({
        ts: Date.now(), paperId: id, subject: paper.subject, year: paper.year,
        answered, correct, rate: acc, scored, totalScore, elapsedSec,
      })
      if (progress.examRecords.length > 100) progress.examRecords = progress.examRecords.slice(-100)

      /**
       * cycle-78 BL-API-16：**模考错题入错题本**（此前只写 examRecords，链路断在这里）。
       *
       * ── 缺陷 ──
       *   用户交卷后看到「错题清单」（detail 里 isCorrect=false 的条目），
       *   但**回错题本是空的**——因为交卷只把汇总写进 `progress.examRecords`，
       *   对错题没有任何入本动作。而练习链路（`/api/check`）答错是自动入本的
       *   （`srsHooks.upsertWrong`），两条链路的错题处理**语义不一致**：
       *   同样答错一道判断推理，在刷题页进本、在模考里消失。
       *   这正是 C30「换容器时交互语义静默丢失」的第二次复发形态
       *   （第一次是 browse 只读态吞掉自答对照），只是这次丢的是数据。
       *
       * ── 落法（复用，不另造）──
       *   · 复用 `srsHooks.upsertWrong`——箱位迁移/去重签名/容量环形/出处快照
       *     全部沿用练习链路的同一实现（单一事实源，禁止第二套入本逻辑）；
       *   · 只对**真的答错且未答对**的题入本：空答案（未作答）**不入本**——
       *     没作答不等于不会，把空白题塞进错题本会污染「弱点」画像；
       *   · 申论等主观题无字母答案（`right` 为空）不入本——无法判定对错；
       *   · 入本失败静默（不影响交卷结果返回），但计数透出供白盒观测。
       */
      let collected = 0
      try {
        for (const q of (paper.questions || [])) {
          const mine = String(answers[q.no] || '').toUpperCase().trim()
          const right = String(q.correctAnswer || '').toUpperCase().trim()
          // 只有「有正确答案 + 用户真的作答了 + 答错」三条同时成立才入本
          if (!right || !mine || mine === right) continue
          srsHooks.upsertWrong(progress, {
            /**
             * cycle-75 BL-MOD-03：模块名**只认 module 字段**，不再回落 `q.type`。
             *
             * 原写法 `q.module || q.type || '未分类'` 在 poolPaper 漏取 module 时
             * 静默写入题型值（`综合`/`新思想`/`数学运算`…）→ 实测真实错题本 141/188 行
             * 的 module 是题型而非模块 → 按模块筛选命中率仅 25%。
             *
             * 现在的口径：module 为空 → 归 `未分类`（诚实缺省），不拿题型冒充模块。
             * 题型仍写进独立的 `type` 字段（它本来就有自己的位置，不该占用模块语义）。
             */
            module: String(q.module || '').trim() || '未分类',
            type: q.type || '',
            stem: q.stem,
            options: q.options,
            correctAnswer: q.correctAnswer,
            analysis: q.analysis,
            // 出处标注：模考来源可溯源（回炉时 UI 显示「哪个卷子」）
            source: '模考',
            exam: paper.subject || '',
            year: paper.year || '',
            paperFile: id,
            // 卷内序号/材料：回炉时复现作答语境（cycle-43 材料保真的推论）
            no: q.no,
            seq: q.no,
            materialRef: q.materialRef || '',
            groupMaterial: q.groupMaterial || '',
            groupMaterialNo: q.groupMaterialNo || 0,
            canonicalId: q.canonicalId || q.id || '',
            kadian: (q.dims && q.dims.kadian) || q.kadian || '',
            userAnswer: mine,
          })
          progress.wrongBook = kgTrimWrongBook(progress.wrongBook, 300)
          collected++
        }
      } catch { collected = 0 /* 入本失败不影响交卷；计数归零如实反映 */ }
      // 单次落盘：examRecords + 错题入本在同一个 progress 对象上，无需分两次写
      saveProgress(wsRaw, progress)
      // 模考多题一次性入本也可能触发容量淘汰；显式清掉被 JSON 权威裁剪的库行，
      // 排在本轮 saveProgress 镜像之后（库优先读才不会再看到已淘汰的旧错题）。
      try {
        const dropped = srsHooks.droppedSigsOf ? srsHooks.droppedSigsOf(progress) : []
        if (dropped.length) {
          const wsKeyD = typeof store.wsKey === 'function' ? store.wsKey(wsRaw) : String(wsRaw || 'default')
          const enqueue = typeof store.enqueueWrite === 'function' ? store.enqueueWrite : enqueueUserWrite
          const kept = srsHooks.keptSigsOf ? srsHooks.keptSigsOf(progress) : []
          enqueue(() => {
            for (const s of dropped) removeWrongEntry(wsKeyD, s)
            if (kept.length) {
              try {
                const db = poolDb()
                if (db) {
                  const rows = db.prepare('SELECT sig FROM wrong_book WHERE ws=?').all(wsKeyD)
                  for (const row of rows) if (!kept.includes(String(row.sig))) removeWrongEntry(wsKeyD, String(row.sig))
                }
              } catch { /* 尽力而为 */ }
            }
          })
        }
      } catch { /* 库侧清理尽力而为 */ }
      /** 模考错题同步库侧（复用统一错题记录语义，随后镜像与 saveProgress 同队列顺序一致）。 */
      if (collected > 0) {
        try {
          const wsKey = typeof store.wsKey === 'function' ? store.wsKey(wsRaw) : String(wsRaw || 'default')
          for (const q of (paper.questions || [])) {
            const mine = String(answers[q.no] || '').toUpperCase().trim()
            const right = String(q.correctAnswer || '').toUpperCase().trim()
            if (!right || !mine || mine === right) continue
            const entry = (progress.wrongBook || []).find((w: any) => w.canonicalId && String(w.canonicalId) === String(q.canonicalId || q.id || ''))
            if (!entry) continue
            upsertWrongEntry(wsKey, {
              ...entry,
              canonicalId: String(entry.canonicalId || q.canonicalId || q.id || ''),
              kadian: (q.dims && q.dims.kadian) || entry.kadian || '',
              lastResult: 'wrong',
              lastUserAnswer: mine,
              srsDueAt: kgSrsDueAt(Number(entry.lastAt || Date.now()), entry.box),
            })
          }
        } catch { /* 库镜像失败不阻断交卷；JSON 仍权威可重放 */ }
      }

      return {
        id, subject: paper.subject, year: paper.year,
        answered, correct, rate: acc, scored, totalScore,
        elapsedSec, durationSec: paper.subject === '申论' ? 9000 : 7200,
        modules, detail,
        /** 本次模考自动收入错题本的题数（可观测：用户能对上「错题清单 N 条」） */
        collected,
      }
    }

    // 模考历史
    if (path === '/api/paper/exam/history' && method === 'GET') {
      const p = loadProgress(wsRaw)
      const recs = (p.examRecords || []).slice(-20).reverse()
      const avg = recs.length ? Math.round(recs.reduce((s: any, r: any) => s + (r.rate || 0), 0) / recs.length) : 0
      return { total: (p.examRecords || []).length, recent: recs, avgRate: avg }
    }

    return undefined
  }

  return {
    handle: handlePaperApi, serveImage,
    /** 受管只读专题任务的停止归属（调用方代次退场时等待真实退出并如实报超时）。 */
    async closeTopics(ms = 250) {
      const r = topicsJobs ? await topicsJobs.close(ms) : { timedOut: false, active: 0 }
      return !r.timedOut
    },
    topicsPending: () => topicsJobs ? topicsJobs.pending() : 0,
  }
}
