/**
 * shared/types.ts —— 跨半共享的类型契约（T-022）
 *
 * 约定：本文件只放**类型**，无运行时导出。
 * - host/server/adapters 可用运行时 import（tsc 直接擦除）
 * - client 半必须用 `import type`（verbatimModuleSyntax 保证完全擦除，
 *   使 client.ts 编译产物仍是纯脚本 combo 格式，不产生任何 import 语句）
 *
 * 修改本文件 = 修改跨端契约，必须同步：server 实现 / client 消费 / smoke 断言。
 */

// ── 题目 ────────────────────────────────────────────────────────

/** 选择题选项：{ A: '选项文本', B: ... } */
export type QuestionOptions = Record<string, string>

/** 统一题目形态（题库 / 真题卷 / 深度题库 三方共用） */
export interface Question {
  id?: string | number
  number?: number | null
  no?: number
  module: string
  type?: string
  /** 考点定位（深度题库专有，100% 覆盖） */
  kadian?: string
  region?: string
  year?: string | number
  exam?: string
  stem: string
  options: QuestionOptions
  correctAnswer: string | null
  analysis?: string
  /** 以下为深度题库五维标注 */
  reasoning?: string
  fastest?: string
  pitfalls?: string
  mother?: string
  hasImage?: boolean
  imgRefs?: string
  /** 错题本回炉标记 */
  fromWrongBook?: boolean
  box?: number
  source?: string
  /** 申论专有 */
  score?: number | null
  requirement?: string
  relatedMaterials?: string
  reference?: string
}

// ── 试卷 ────────────────────────────────────────────────────────

export interface PaperMaterial {
  no: number
  text: string
}

export interface PaperMeta {
  id: string
  exam: string
  region: string
  year: number | null
  subject: string
  paperType: string
  questionCount: number
  imageCount: number
  verified: boolean
  source?: string
  relPath?: string
}

export interface PaperDetail extends Partial<PaperMeta> {
  nature?: string
  materials: PaperMaterial[]
  questions: Question[]
  error?: string
}

export interface SubjectAggregate {
  subject: string
  count: number
  questionTotal: number
  years: number[]
  exams: string[]
}

export interface PaperIndex {
  papers: PaperMeta[]
  subjects: SubjectAggregate[]
  total: number
  builtAt?: string
}

// ── 专题树 ──────────────────────────────────────────────────────

/** 统一练习路由：点击专题后跳到哪个视图、带什么参数 */
export interface PracticeEntry {
  view: string
  params?: Record<string, string>
}

export interface Topic {
  id: string
  channel?: string
  kind: 'module' | 'category' | 'essay-type' | 'subject'
  title: string
  desc?: string
  questionCount?: number | null
  papers?: number | null
  years?: number[]
  entry?: PracticeEntry
}

export interface Channel {
  id: string
  name: string
  icon: string
  desc: string
  topics: Topic[]
  entries: Array<{ label: string } & PracticeEntry>
}

export interface TopicTree {
  channels: Channel[]
  stats: {
    paperTotal: number
    essayPapers: number
    xingcePapers: number
    naokuTotal: number
    kadianCoverage?: number
  }
}

// ── 评分 ────────────────────────────────────────────────────────

export interface EssayGradeResult {
  score: number
  max: number
  chars: number
  limit: number | null
  dims: { coverage: number; structure: number; length: number; language: number }
  hitTerms: string[]
  missingTerms: string[]
  feedback: string[]
  referenceAvailable: boolean
  error?: string
}

export interface ArticleGradeResult {
  score: number
  max: number
  chars: number
  limit: number
  lengthBand: string
  lengthPenalty: number
  dims: { structure: number; argument: number; language: number }
  elements: {
    hasOpening: boolean
    subPoints: number
    hasEnding: boolean
    argMarkers: number
    longSentences: number
  }
  feedback: string[]
  error?: string
}

// ── 模考 ────────────────────────────────────────────────────────

export interface ExamSession {
  id: string
  exam: string
  year: number | null
  subject: string
  paperType: string
  questionCount: number
  totalScore: number
  durationSec: number
  /** 注意：题目不含答案（防作弊） */
  questions: Array<Pick<Question, 'no' | 'stem' | 'score' | 'options'>>
  startedAt: string
}

export interface ExamModuleStat {
  type: string
  total: number
  answered: number
  correct: number
  rate: number
  score: number
}

export interface ExamReport {
  id: string
  subject: string
  year: number | null
  answered: number
  correct: number
  rate: number
  scored: number
  totalScore: number
  elapsedSec: number
  durationSec: number
  modules: ExamModuleStat[]
  detail: Array<{
    no: number
    type: string
    mine: string | null
    right: string | null
    isCorrect: boolean
    score: number
  }>
}

// ── 进度 ────────────────────────────────────────────────────────

export interface WrongBookEntry {
  sig: string
  module: string
  stem: string
  box: number
  streak: number
  addedAt: number
  lastAt: number
}

export interface Progress {
  day: number
  answered: number
  correct: number
  wrong: number
  rate: number
  days: Array<{ date: string; count: number; correct: number }>
  mastery: Record<string, { answered: number; correct: number }>
  wrongBook: WrongBookEntry[]
  essayRecords?: Array<{
    ts: number
    paperId: string | null
    no: number | null
    chars: number
    score: number
    max: number
    ratio: number
    mode?: string
  }>
  examRecords?: Array<{
    ts: number
    paperId: string
    subject: string
    year: number | null
    answered: number
    correct: number
    rate: number
    scored: number
    totalScore: number
    elapsedSec: number
  }>
}

// ── 核心响应 ────────────────────────────────────────────────────

export interface StatusResponse {
  app: string
  version: string
  port: number
  pid: number
  uptimeSec: number
  repos: { ready: number; total: number }
  db?: boolean
  /** 库种类标记（cycle-35 R29：`db` 判据指向真实运行期数据源，避免陈旧探测假阴性） */
  dbKind?: string
  dbPath?: string | null
  /**
   * 用户态写队列运行态（cycle-74 BL-PERF-06）。
   *
   * 为什么进类型：此前 `writeQueueDepth()` 存在但零消费方，且单条写失败/队列溢出丢弃
   * 都没有计数——「错题写不进库」对用户与白盒都不可见。字段可选（旧宿主/测试桩
   * 可能不返回），消费方必须按可选处理，缺失即卡片级降级、绝不臆造 0 值。
   */
  writeQueue?: {
    /** 进程启动以来入队总数 */
    enqueued: number
    /** 成功执行数 */
    done: number
    /** 执行抛错数 */
    failed: number
    /** 队列溢出被丢弃的最旧任务数（>0 表示数据可能未落库） */
    dropped: number
    /** 当前积压深度 */
    depth: number
    /** 综合判定（false 时 degradedReason 非空） */
    healthy: boolean
    /** 降级原因（healthy=true 时为 null） */
    degradedReason: string | null
  }
  ws: string
  progress?: Partial<Progress>
}

export interface CheckResponse {
  isCorrect: boolean
  correctAnswer: string | null
  analysis?: string
  wrongEvent?: { type: 'collected' | 'promoted' | 'mastered'; box?: number } | null
  progress?: Partial<Progress>
}

export interface NaokuStatus {
  ready: boolean
  failed?: boolean
  path?: string | null
  hint?: string | null
  stats?: {
    total: number
    withKadian: number
    withFastest: number
    withPitfalls: number
    withImage: number
    kadianCoverage: number
    fastestCoverage: number
    modules: Array<{ m: string; c: number }>
    categories: Array<{ k: string; c: number }>
  } | null
}

// ── 端点/能力（manifest 消费） ─────────────────────────────────

export interface EndpointDecl {
  path: string
  label: string
  consumers: string[]
}

export interface ViewDecl {
  id: string
  label: string
}

export interface ToolDecl {
  name: string
  class: string
  depends?: string[]
}

/** 域 handler 统一签名：返回对象=响应，返回 undefined=不归我管 */
export type ApiHandler = (
  path: string,
  params: URLSearchParams,
  post: Record<string, unknown>,
  method: string,
  wsRaw?: string,
) => unknown

// ── 统一检索层契约（cycle-49 · 只统一信封/hit 外壳，不统一打分算法）──

/**
 * 归一化检索命中外壳。
 * 设计纪律（ARCH-CONVERGENCE-BASELINE §2）：五套检索的打分语义各异（FTS5 bm25 /
 * huasheng13 BM25 字段加权 / 无打分子串匹配 / SQL LIKE 聚合），强行合并算法会丢信息；
 * 故只约定「消费方稳定依赖的最小字段」，各源把专有字段放 meta。
 */
export interface SearchHit {
  /** 稳定标识（canonical_id / file / qid 等，各源自行定义） */
  id: string
  /** 来源标识（source id，如 naoku/gwy-zhenti/huasheng13） */
  source?: string
  /** 展示标题（文件名 / 题干摘要 / 考点名） */
  title?: string
  /** 命中片段（可含高亮标记，由消费方决定如何渲染） */
  snippet?: string
  /** 相关性分数（无打分的源省略）——不同源之间不可直接比较 */
  score?: number
  /** 各源专有字段（模块/年份/置信度/出处数组等） */
  meta?: Record<string, unknown>
}

/** 统一检索响应信封（五端点输出形状收敛目标） */
export interface SearchEnvelope {
  query: string
  results: SearchHit[]
  total: number
  /** 耗时（ms）——各源可缺省 */
  took?: number
  /** 相关性置信度（仅 BM25 类源有；低置信度不丢弃，见教训㉜） */
  confidence?: 'high' | 'medium' | 'low'
  /** 结构化错误/降级（AUDIT-09）：源暂不可用或内部失败不得伪装成「无命中」 */
  error?: string
  code?: string
  retryable?: boolean
  hint?: string
  degraded?: boolean | string
  aborted?: boolean
}

/**
 * 检索 provider 抽象（镜像 poolSources.ts 的 SourceSpec 注册表演进方向）。
 * 本轮只落类型契约，运行时注册表留待 cycle-51（避免大爆炸式改动）。
 */
export interface SearchProvider {
  id: string
  label: string
  search(query: string, opts?: Record<string, unknown>): SearchEnvelope | Promise<SearchEnvelope>
}

/* ══ 研究 28 P1-2：高频端点 Partial 信封（类型精度经济路径）══
 * 纪律：服务端字段全部可选降级是白盒面板的**有意设计**（AGENTS.md §2.4），
 * 故信封一律 Partial——只描出站字段形状，不臆造「必有」。字段逐一对齐真实实现：
 *   StatsEnvelope  ← srs.ts statsSnapshot
 *   StatusEnvelope ← http.ts /api/status（信标）
 * 消费方在明确边界用 `api<T>()` 标注，下游即得到类型；不标注处仍为 any（零破坏）。
 */

/** /api/stats 学习统计信封（srs.ts:170-198 逐字段对照） */
export type StatsEnvelope = Partial<{
  rate: number
  answered: number
  correct: number
  day: number
  streak: number
  importedTotal: number
  days: Array<{ date: string; answered: number; correct: number; rate: number }>
  mastery: Record<string, { rate: number; confidence: number; mastery: number; answered: number }>
  wrong: { open: number; mastered: number; total: number }
}>

/** /api/status 信标信封（http.ts /api/status，仅列 UI 实际消费字段） */
export type StatusEnvelope = Partial<{
  app: string
  port: number
  pid: number
  uptimeSec: number
  repos: { ready: number; total: number }
}>
