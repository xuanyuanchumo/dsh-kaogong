// schema 版本号来自 shared/storage（与 POOL_TABLES/POOL_DB_NAME 同一处定义，勿在此另写常量）
import { POOL_SCHEMA_VERSION } from '../shared/storage.js'
import { migrateManualReviewAuthority } from './poolManualReview.js'

/**
 * adapters/poolSchema.ts — 统一库的 schema 契约：关系类型词表 + DDL + 版本迁移（BL-SPLIT-01）
 *
 * ── 为什么从 poolDb.ts 拆出来（拆分前 poolDb 1417 有效行 / 原始 2187 行）──
 *   poolDb.ts 原本同时住着六件事，其中这一件性质最特殊：
 *     · 它是 494 行**声明式 SQL**（CREATE TABLE / 索引 / ALTER 迁移表），
 *       几乎没有控制流（只有 applyPoolMigrations 的一个循环）；
 *     · 它变化的原因与其它五件完全不同 —— 改表结构才动它，
 *       而「连接管理/写队列/事务/实体写入/进度镜像/统计缓存」改的是**运行时行为**；
 *     · 它的读者也不同：看 schema 的人要一张完整的表清单，
 *       而这张表被 900 行运行时逻辑夹在中间时，版本历史的 diff 永远混杂。
 *
 *   拆开后：**表结构变 → 只看本文件**；行为变 → 只看 poolDb.ts。两边互不打扰。
 *
 * ── 契约（勿破坏）──
 *   · 本文件**零本仓 import**（纯 DDL 与常量，不依赖任何运行时状态）；
 *   · REL_TYPES 是关系类型的**单一事实源** —— server 的图语义、摄入校验、
 *     白盒面板的关系分布都从它派生。新增关系类型只改这里，其它处自动跟随。
 *   · 迁移表（QUESTION_COL_MIGRATIONS / V9_COL_MIGRATIONS）**只追加不修改**：
 *     已发布版本的列变更记录是历史事实，改它等于让老库走上另一条升级路径。
 *
 * ── schema 版本口径 ──
 *   迁移是**幂等**的（IF NOT EXISTS + 逐列探测后 ALTER），因此重复执行安全，
 *   不需要「版本号严格递增」的编排。
 */

export const REL_TYPES = [
  'SAME_AS',       // 同一道题的跨源等价（qid 命中 / fp 命中）
  'APPEARS_IN',    // 题 → 试卷出处
  'BELONGS_TO',    // 题 → 知识点(kadian)
  'IN_MODULE',     // 题 → 模块/题型
  'HAS_MATERIAL',  // 题 → 共享材料
  'RELATED_TO',    // 题 → 题（同类/衍生）
  'HAS_DOUBT',     // 题 → 疑点
  'DERIVED_FROM',  // 题 → 母题
  'SAME_REGION',   // 题 → 地区/年份
  'REVIEWED',      // 题 → 人工校验
  'USES_METHOD',   // 题 → 方法论知识节点（cycle-35：huasheng13 文档 ↔ 题；统一边表零 DDL 增补）
  'REFERENCES_DOC', // 知识节点 → 文档/资产（cycle-35：考点 MOC ↔ 原文）
] as const
export type RelType = typeof REL_TYPES[number]

/* ══ Schema ══
 * 逐条对齐设计契约 §9c.2。SQL 里**不用双引号空串**（SQLite 视为标识符），
 * 用 `''` 或参数绑定——本项目既有纪律（AGENTS.md §2.3）。
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);

CREATE TABLE IF NOT EXISTS source (
  id TEXT PRIMARY KEY, tier TEXT, upstream_url TEXT, local_root TEXT,
  head_sha TEXT, cloned_at TEXT, file_count INTEGER, byte_size INTEGER,
  content_hash TEXT,
  -- cycle-61 v9：题库管理域（源健康/驻留信息）——「装了但不可用」必须可判定（教训㊻：布尔表达不了状态机）
  health TEXT, last_ingest_at TEXT, last_ingest_ms INTEGER, question_count INTEGER, note TEXT
);

CREATE TABLE IF NOT EXISTS asset (
  id INTEGER PRIMARY KEY, source_id TEXT, rel_path TEXT, kind TEXT,
  byte_size INTEGER, content_hash TEXT, mtime_ms INTEGER,
  UNIQUE(source_id, rel_path)
);
CREATE INDEX IF NOT EXISTS ix_asset_hash ON asset(content_hash);
CREATE INDEX IF NOT EXISTS ix_asset_kind ON asset(source_id, kind);

CREATE TABLE IF NOT EXISTS question (
  id INTEGER PRIMARY KEY,
  qid TEXT,
  fp TEXT,
  canonical_id TEXT UNIQUE,
  source_id TEXT, local_key TEXT,
  module TEXT, category TEXT, kadian TEXT, rule_type TEXT,
  qtype TEXT, ask_model TEXT,
  stem TEXT, options TEXT, answer TEXT, analysis TEXT,
  reasoning TEXT, fastest TEXT, pitfalls TEXT, mother TEXT,
  doubt TEXT, related TEXT,
  group_material TEXT, group_material_no INTEGER, material_ref TEXT,
  images TEXT,
  has_image INTEGER,
  freq REAL, paper TEXT, region TEXT, year TEXT, seq INTEGER, n_paper INTEGER,
  updated_at TEXT,
  content_fp TEXT,
  -- cycle-60 R6 真题卷卷级字段（追加在末列，既有 UPSERT 位置参数零影响；
  -- 摄入侧用独立 UPDATE 定向写，勿扩 QUESTION_COLS——cycle-40b/55 错位事故）
  score REAL, requirement TEXT, reference TEXT, related_materials TEXT,
  paper_id TEXT, q_no INTEGER, material_mid TEXT,
  -- cycle-60 T-038：通用上游原始对象列（JSON）——gk-tuxing 的 acc/trap/fmt/g/cat 代码等
  -- 派生列装不下的源特有字段全存此；追加在末列，既有 UPSERT 位置参数零影响。
  -- 不建索引（读者按 canonical_id/source_id 定位，无需按 extras 检索）。
  source_extras TEXT,
  -- cycle-75 BL-DATA-06：占位题物化标记（0/1；迁移与写侧都保证无 NULL 残留）。
  -- 抽题请求路径只认这一列（is_placeholder = 0），不认 LIKE 判据：
  -- 实测 LIKE 判据 414~439ms（SCAN question），物化列 + 索引 9.2ms。
  -- 新库此列由本 SCHEMA 建好；旧库由 QUESTION_COL_MIGRATIONS 补列 + 回填收敛 NULL。
  is_placeholder INTEGER DEFAULT 0,
  -- cycle-75 BL-DATA-07：单选题可作答标记（1=可进单选题池）。
  -- 过滤 405 道多选题（answer='ABCD'）+ 995 道行测空答案题：
  -- 前者用户只能点一个选项（恒判错、污染 SRS），后者 /api/check 直接返 error（死路）。
  is_single_choice INTEGER DEFAULT 0
);
-- 新列索引由迁移函数统一创建（紧随 SCHEMA 之后）——
-- 若在此处建索引，旧库尚无新列时建表脚本会抛 "no such column"（实测）。
CREATE INDEX IF NOT EXISTS ix_q_qid ON question(qid);
CREATE INDEX IF NOT EXISTS ix_q_fp ON question(fp);
CREATE INDEX IF NOT EXISTS ix_q_canon ON question(canonical_id);
CREATE INDEX IF NOT EXISTS ix_q_mod ON question(module, category);
CREATE INDEX IF NOT EXISTS ix_q_kadian ON question(kadian);
CREATE INDEX IF NOT EXISTS ix_q_source ON question(source_id, local_key);
CREATE INDEX IF NOT EXISTS ix_q_cfp ON question(content_fp);
-- cycle-45（性能·研究 23 实测）：材料组索引（L0 层 sampleQuestions 首建用）。
-- 全表行拆包扫 86,534 行宽表 = 735ms/次；**部分索引**（仅 18,419 有材料行入索引页）
-- 扫描 281ms（2.6 倍）且随索引成长不随全表成长。WHERE 与查询条件一致（部分索引
-- 匹配规则：查询 WHERE 须蕴含索引 WHERE）；排序不放 SQL（索引键序是 group_material
-- 前缀，ORDER BY seq 无法利用 → 内存排序 20ms 内），首建成本由快照缓存 amortize。
CREATE INDEX IF NOT EXISTS ix_q_mat ON question(group_material, canonical_id, module, seq) WHERE group_material != '';

-- 4a-2 白盒质量指标的两个全表扫描热点（BL-PERF-09，2026-12-21 实测）
--
-- /api/pool/health 的 quality 段有两条 COUNT(*)，在 86,668 行的生产库副本上实测：
--   COUNT(*) WHERE has_image = 1              → 394-444ms（SCAN question）
--   COUNT(*) WHERE LENGTH(reasoning) > 0      → 474-536ms（SCAN question）
-- 两者合计占 health 冷启 1.5s 的三分之二（其余段 219ms）。
--
-- 用部分索引而不是普通索引：
--   has_image = 1 只覆盖 5,960 行（6.9%），部分索引体积与维护成本都远小于全列索引；
--   LENGTH(reasoning) > 0 是表达式，SQLite 支持表达式索引，且同样只覆盖 11,274 行。
-- 索引创建是 IF NOT EXISTS + 启动时幂等执行 —— 不需要重建库（审计曾判断需要，
-- 那是对「加索引」与「改表结构」的混淆；这里只增索引，不动任何列定义）。
-- 实测（副本上）：4712ms → 0ms 与 1101ms → 1ms，EXPLAIN 均变为 COVERING INDEX。
CREATE INDEX IF NOT EXISTS ix_q_img ON question(has_image) WHERE has_image = 1;
CREATE INDEX IF NOT EXISTS ix_q_reason ON question(LENGTH(reasoning)) WHERE LENGTH(reasoning) > 0;

-- ④b 一题多出处（跨源聚合——设计 §9b.4 pool_sources）
-- 同一 canonical_id 在多个源/多套卷出现时，题目本体只存一份，出处存这张表。
-- 验收标准 §11.2：同一道题多源出现 → 统一结果去重为 1 条 + 列出 N 处出处。
CREATE TABLE IF NOT EXISTS question_source (
  id INTEGER PRIMARY KEY,
  canonical_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  local_key TEXT,
  paper TEXT, region TEXT, year TEXT, seq INTEGER, path TEXT,
  UNIQUE(canonical_id, source_id, local_key)
);
CREATE INDEX IF NOT EXISTS ix_qs_canon ON question_source(canonical_id);
CREATE INDEX IF NOT EXISTS ix_qs_src ON question_source(source_id);
CREATE INDEX IF NOT EXISTS ix_qs_paper ON question_source(paper);

CREATE TABLE IF NOT EXISTS relation (
  id INTEGER PRIMARY KEY,
  rel_type TEXT NOT NULL,
  src_kind TEXT, src_id TEXT, dst_kind TEXT, dst_id TEXT,
  weight REAL DEFAULT 1.0,
  evidence TEXT,
  UNIQUE(rel_type, src_kind, src_id, dst_kind, dst_id)
);
CREATE INDEX IF NOT EXISTS ix_rel_src ON relation(src_kind, src_id);
CREATE INDEX IF NOT EXISTS ix_rel_dst ON relation(dst_kind, dst_id);
-- cycle-36 研究 17 O3b：单列索引——关系邻域查询（WHERE src_id=? OR dst_id=?）此前
-- 只能用复合索引前缀失效 → 全表扫 80-90ms/次 × 每题 detail 2 次 = questions 端点 936ms 的元凶。
-- 加独立单列索引后走 index seek（<1ms）。
CREATE INDEX IF NOT EXISTS ix_rel_src_id ON relation(src_id);
CREATE INDEX IF NOT EXISTS ix_rel_dst_id ON relation(dst_id);
CREATE INDEX IF NOT EXISTS ix_rel_type ON relation(rel_type);

-- ⑦c 解析多版本（cycle-40 · 研究 21 §2 纪律③：解析差异必须保留）
-- 跨源合并后，同一 canonical_id 的解析可能有 N 个版本（不同来源的解析质量/角度不同）。
-- question.analysis 保留「首个入库」的解析（主版本）；所有版本（含主版本）在此全量留痕，
-- 每条带 source_id 溯源——「这道题的解析有哪些版本、来自哪个题库」可查。
CREATE TABLE IF NOT EXISTS question_analysis (
  id INTEGER PRIMARY KEY,
  canonical_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  local_key TEXT,
  analysis TEXT,
  answer TEXT,
  at TEXT,
  UNIQUE(canonical_id, source_id, local_key)
);
CREATE INDEX IF NOT EXISTS ix_qa_canon ON question_analysis(canonical_id);
CREATE INDEX IF NOT EXISTS ix_qa_src ON question_analysis(source_id);

CREATE TABLE IF NOT EXISTS material (id INTEGER PRIMARY KEY, mid TEXT UNIQUE, title TEXT, body TEXT, path TEXT);

-- ══ cycle-60 R6 真题卷卷级元数据（换源前置；派生数据，进 POOL_TABLES）══
-- 口径纪律（paper-audit A）：卷级标量以 buildPaperIndex 索引记录为准（含 province/relPath
-- 与路径回退），nature 从 loadPaper 详情补；questionCount（overview 声明）与
-- parsed_question_count（实际解析题数）分列，禁止合并——两者口径不同。
CREATE TABLE IF NOT EXISTS paper (
  paper_id TEXT PRIMARY KEY,
  exam TEXT, region TEXT, province TEXT, year INTEGER,
  subject TEXT, paper_type TEXT,
  question_count INTEGER, parsed_question_count INTEGER, image_count INTEGER,
  verified INTEGER, source TEXT, nature TEXT, rel_path TEXT,
  material_count INTEGER, built_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_paper_subject ON paper(subject, year);
CREATE INDEX IF NOT EXISTS ix_paper_province ON paper(province, year);
CREATE INDEX IF NOT EXISTS ix_paper_exam ON paper(exam);
CREATE INDEX IF NOT EXISTS ix_paper_type ON paper(paper_type);

-- 材料实体（申论 kind='s' / 行测 kind='g' 统一入表；独立命名空间，不与 naoku 的 material.mid 冲突）
-- body 保留原始 markdown 图片语法（paperApi.rewriteImages 依赖），截断 20000 字（上游既定上限）。
CREATE TABLE IF NOT EXISTS paper_material (
  id INTEGER PRIMARY KEY,
  mid TEXT NOT NULL UNIQUE,
  paper_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  no INTEGER NOT NULL,
  title TEXT, body TEXT, path TEXT, at TEXT,
  UNIQUE(paper_id, kind, no)
);
CREATE INDEX IF NOT EXISTS ix_pm_paper ON paper_material(paper_id, kind, no);

-- ⑦b 知识节点（cycle-35 schema v2）：方法论文档 / 考点 / 技能文档作为**图节点**入库。
-- 题与知识的关联走既有 relation 统一边表（零 DDL 新增关系类型）——
-- 「这道题用哪个方法」「这个考点有哪些题」成为可 JOIN 查询。
-- kn_id 是源内稳定键（方法论 = 文档 id 如 ziliao-fenxi；考点 = kadian 全文；技能 = 文件名）。
CREATE TABLE IF NOT EXISTS knowledge (
  id INTEGER PRIMARY KEY,
  kn_id TEXT UNIQUE,
  kind TEXT,
  module TEXT,
  title TEXT,
  body TEXT,
  path TEXT,
  source_id TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS ix_kn_kind ON knowledge(kind, module);
CREATE INDEX IF NOT EXISTS ix_kn_src ON knowledge(source_id);

CREATE VIRTUAL TABLE IF NOT EXISTS question_fts USING fts5(
  stem, options, analysis, reasoning, fastest, pitfalls, kadian, rule_type,
  content='question', content_rowid='id', tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS study_event (
  id INTEGER PRIMARY KEY, at TEXT, ws TEXT,
  qid TEXT, canonical_id TEXT, module TEXT, kadian TEXT,
  action TEXT,
  user_answer TEXT, correct_answer TEXT, is_correct INTEGER,
  box INTEGER, consecutive INTEGER, duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS ix_study_qid ON study_event(qid);
CREATE INDEX IF NOT EXISTS ix_study_canon ON study_event(canonical_id);
CREATE INDEX IF NOT EXISTS ix_study_kd ON study_event(kadian);
CREATE INDEX IF NOT EXISTS ix_study_at ON study_event(at);

CREATE TABLE IF NOT EXISTS review (
  canonical_id TEXT PRIMARY KEY, official_answer TEXT,
  verified_answer TEXT, status TEXT, at TEXT
);

  -- v10 人工答案权威（控制面）：不随重建清空，不接受上游摄入写。
  -- status=confirmed 与 authority=local 必须同时成立才可作为判分依据；
  -- 仅有证据不足的旧结论时，隔离保留原文，不自动冒充用户确认。
  CREATE TABLE IF NOT EXISTS manual_review (
    canonical_id TEXT PRIMARY KEY,
    official_answer TEXT NOT NULL DEFAULT '', verified_answer TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('confirmed','unattributed')),
    authority TEXT NOT NULL CHECK(authority IN ('local','legacy_unattributed')),
    decided_at TEXT, revision INTEGER NOT NULL DEFAULT 1,
    reviewed_options TEXT NOT NULL DEFAULT '',
    CHECK ((status='confirmed' AND authority='local') OR (status='unattributed' AND authority='legacy_unattributed'))
  );

  -- ══ cycle-60 管理数据表（题库管理 / 刷题管理 / 错题管理）══
-- 设计纪律（ARCH-CONVERGENCE-BASELINE §1 / STORAGE-LAYER §8）：
--   · 只读整合的上游题库放 question/relation/asset（可由 rebuild 重建）；
--   · **用户态管理数据放本组表，第一列一律 ws（租户级维度）——禁止跨项目污染（R20）；**
--   · 两表**故意不进 POOL_TABLES**：rebuild 的「原地清库」只清 POOL_TABLES，用户错题/进度永不丢失。
--   · 双写期：progress.json 仍是读侧权威，本组表由 saveProgress 边界镜像写入（研究 15 C7 阶段 2）；
--     切读是独立决策（带迁移），本轮不偷偷改读路径。
CREATE TABLE IF NOT EXISTS wrong_book (
  ws TEXT NOT NULL, sig TEXT NOT NULL,
  module TEXT, type TEXT, stem TEXT, options TEXT, correct_answer TEXT, analysis TEXT,
  wrong_count INTEGER, box INTEGER, consecutive INTEGER, mastered INTEGER, last_at INTEGER,
  source TEXT, exam TEXT, year TEXT, paper_file TEXT, group_material TEXT, group_material_no INTEGER,
  updated_at TEXT,
  -- cycle-61 v9：错题管理域增强（从「快照」升级为「可 SQL 诊断的实体」）——
  -- canonical_id 让错题与统一池对得上（回炉时可按需重取最新解析/五维）；
  -- kadian/dims 支撑「按考点分桶的弱点诊断」；srs_due_at 是 SRS 调度的可查询物化结果；
  -- first_at/lapses/last_result 是遗忘曲线的必需统计量（漏一次 ≠ 只错一次）。
  canonical_id TEXT, kadian TEXT, dims TEXT,
  first_at INTEGER, lapses INTEGER, srs_due_at INTEGER, last_result TEXT, historical INTEGER,
  -- cycle-61 v9：来源批次（补录产生的错题记 batch_id；在线答错为 NULL）。
  -- 「这条错题是纸质补录进来的还是在线做错的」是可筛选事实（统计隔离与撤销都要它）。
  origin_batch TEXT,
  PRIMARY KEY(ws, sig)
);
CREATE INDEX IF NOT EXISTS ix_wb_ws ON wrong_book(ws);
CREATE INDEX IF NOT EXISTS ix_wb_due ON wrong_book(ws, mastered, last_at);
-- ⚠️ v9 新列（canonical_id/kadian/srs_due_at）的索引**必须**在 applyPoolMigrations 里建：
-- 旧库此刻还没有这些列，在此建索引会让整个 SCHEMA_SQL exec 抛 "no such column"
-- → openPoolDb 整库降级失败（实测：poolDbStatus.ready=false，所有域读不到数据）。
-- 这与 cycle-60 R6 的教训是同一条：**新列索引不得写进建表脚本**。

-- 通用 KV：进度快照 / 专项记忆 / 模考记录 / 申论记录 / 补录台账等"域对象"以 (domain,key) 入表，
-- 值 JSON 原样存；既能承载现有 progress 的全部域，又为新增管理域零 DDL 扩展。
CREATE TABLE IF NOT EXISTS user_kv (
  ws TEXT NOT NULL, domain TEXT NOT NULL, k TEXT NOT NULL, v TEXT, updated_at TEXT,
  PRIMARY KEY(ws, domain, k)
);
CREATE INDEX IF NOT EXISTS ix_ukv_ws ON user_kv(ws, domain);

-- ══ cycle-61 v9 统一数据层：管理域实体表（题库管理 / 刷题管理 / 错题管理 / 补录管理）══
-- 设计纪律（研究 26 §3）：**本系统只维护 .kaogong.db**——凡「本系统产生的管理数据」
-- 都必须是有主键、可 SQL 诊断、可幂等 upsert 的实体表；user_kv 仅保留给「无固定形状的
-- 域对象」（模考记录数组/申论记录数组等），不得再用 JSON 桶承载有明确维度的管理数据。
-- 全部第一列/主键以 ws 开头（R20 跨租户污染防线），且**不进 POOL_TABLES**（rebuild 不碰）。

-- ① 刷题会话（刷题管理）：一次练习/模考/回炉的会话头 + 逐题作答摘要
--    「今天刷了多少、各模块对错、哪个会话还没做完」成为可 SQL 聚合的事实，
--    不再依赖 progress.history 数组的隐式形状（历史数组仍保留为统计口径权威）。
CREATE TABLE IF NOT EXISTS practice_session (
  ws TEXT NOT NULL, session_id TEXT NOT NULL,
  mode TEXT,                    -- practice | exam | srs | paper | tuxing | deepbank
  origin TEXT,                  -- 抽题来源标记（pool / srs / paper:<id> / tuxing）
  module TEXT, kadian TEXT, paper_id TEXT,
  started_at INTEGER, ended_at INTEGER, elapsed_ms INTEGER,
  total INTEGER, answered INTEGER, correct INTEGER, wrong INTEGER,
  status TEXT,                  -- active | submitted | abandoned
  meta TEXT,                    -- 源特有信息（JSON：卷名/规律类别/难度等）
  PRIMARY KEY(ws, session_id)
);
CREATE INDEX IF NOT EXISTS ix_ps_ws ON practice_session(ws, started_at);
CREATE INDEX IF NOT EXISTS ix_ps_status ON practice_session(ws, status);

-- ② 补录管理（纸质记录补录）：批次与条目**实体化**
--    旧实现把批次/幂等台账塞在 progress.importBatches / importedSigs JSON 桶，
--    「某本书补了多少、能不能撤销、这条为何被判重复」只能靠翻 JSON。实体化后可 SQL 审计。
CREATE TABLE IF NOT EXISTS import_batch (
  ws TEXT NOT NULL, batch_id TEXT NOT NULL,
  at INTEGER, source TEXT, book TEXT,
  total INTEGER, accepted INTEGER, conflicts INTEGER, rejected INTEGER,
  imported_total INTEGER,       -- 该批次带来的历史作答条数
  status TEXT,                  -- active | undone
  undone_at INTEGER,
  PRIMARY KEY(ws, batch_id)
);
CREATE INDEX IF NOT EXISTS ix_ib_ws ON import_batch(ws, at);

CREATE TABLE IF NOT EXISTS import_item (
  ws TEXT NOT NULL, batch_id TEXT NOT NULL, sig TEXT NOT NULL,
  module TEXT, stem TEXT, result TEXT,          -- right | wrong | unknown
  user_answer TEXT, correct_answer TEXT, is_correct INTEGER,
  happened_at TEXT,                              -- 原始作答日期（未知为 NULL，不臆造）
  source TEXT, canonical_id TEXT,
  at INTEGER,
  PRIMARY KEY(ws, batch_id, sig)
);
CREATE INDEX IF NOT EXISTS ix_ii_ws_sig ON import_item(ws, sig);
CREATE INDEX IF NOT EXISTS ix_ii_batch ON import_item(ws, batch_id);

-- ③ 题库管理作业归档（持久）：旧实现作业表只在内存 Map，完成即被覆盖，
--    宿主重启后「上次为什么失败」永久丢失（教训㊸）。归档落库后跨进程可查。
CREATE TABLE IF NOT EXISTS ingest_job (
  job_id TEXT PRIMARY KEY,
  action TEXT,                   -- clone | pull | probe | remove | rebuild | batch
  key TEXT,                      -- 仓库 key 或 pool
  url TEXT,
  state TEXT,                    -- queued | running | done | failed | canceled
  started_at INTEGER, ended_at INTEGER, elapsed_ms INTEGER,
  error TEXT, log_tail TEXT, retried_from TEXT,
  created_dir INTEGER,           -- 本次是否新建目录（半成品清理判据，教训㊶）
  ws TEXT,
  at TEXT
);
CREATE INDEX IF NOT EXISTS ix_ij_state ON ingest_job(state, started_at);
CREATE INDEX IF NOT EXISTS ix_ij_key ON ingest_job(key, started_at);

-- ④ 应用设置（引导/镜像/主题/模型偏好等非引导配置）——单一事实源，
--    取代散落在 repos-config.json 之外的隐式默认值。值 JSON 原样存，键词表由代码校验。
CREATE TABLE IF NOT EXISTS app_setting (
  k TEXT PRIMARY KEY, v TEXT, updated_at TEXT
);

-- ⑤ 迁移台账（schema/数据迁移的可审计历史）：每次 bump/迁移写一行，
--    「这个库经过哪些迁移、何时、结果如何」可查——杜绝静默迁移（教训㊿）。
CREATE TABLE IF NOT EXISTS migration (
  id TEXT PRIMARY KEY,           -- schema-vN / data-<name>
  applied_at TEXT, ok INTEGER, detail TEXT
);

-- ⑥ 实体扩展属性（零 DDL 扩展）：任意实体（question/paper/knowledge/source…）的
--    源特有/未来字段以 (kind, ref, k) 三元组存放。与 source_extras 的分工：
--    source_extras = 上游原始对象（原样保真）；entity_attr = **本系统**新增的标注
--    （人工校验结论、标签、收藏、笔记等），可被 SQL 过滤。
CREATE TABLE IF NOT EXISTS entity_attr (
  kind TEXT NOT NULL, ref TEXT NOT NULL, k TEXT NOT NULL,
  v TEXT, updated_at TEXT,
  PRIMARY KEY(kind, ref, k)
);
CREATE INDEX IF NOT EXISTS ix_ea_kind_k ON entity_attr(kind, k);

-- ⑦ 派生快照（卷索引等）：旧实现把 .paper-index.json / .huasheng13-index.json
--    旁挂在 data/ 目录（跨进程逃逸、无法事务化、无版本）。入库后：
--    ① 统一在 .kaogong.db 内（「只维护一个库」纪律）；② 写路径走事务；
--    ③ 带 fixture_hash 做失效判定（与既有快照语义一致）。
CREATE TABLE IF NOT EXISTS snapshot (
  key TEXT PRIMARY KEY,          -- paper-index | hs13-index | ...
  v TEXT,                        -- JSON 快照体
  fixture_hash TEXT, built_at TEXT, bytes INTEGER
);

-- ⑧ 检索流水（白盒）：统一检索层每次调用的 provider/耗时/命中数——
--    「哪个 provider 常空、哪个慢」是可观测事实，不是日志文本。
CREATE TABLE IF NOT EXISTS search_event (
  id INTEGER PRIMARY KEY, at TEXT, ws TEXT,
  provider TEXT, query TEXT, total INTEGER, took_ms INTEGER, tier TEXT
);
CREATE INDEX IF NOT EXISTS ix_se_at ON search_event(at);
CREATE INDEX IF NOT EXISTS ix_se_provider ON search_event(provider, at);

-- ⑨ 知识全文索引（FTS5 trigram）：方法论/技能文档入库后可**零外源直读**检索。
--    外部内容表模式（content='knowledge'），与 question_fts 同构。
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
  title, body, kn_id UNINDEXED, kind UNINDEXED,
  content='knowledge', content_rowid='id', tokenize='trigram'
);
`

/**
 * cycle-60 R6 幂等列迁移（旧库补齐 question 卷级列）。
 * SQLite 旧版无 ADD COLUMN IF NOT EXISTS，用 PRAGMA table_info 探测后补——
 * 全部 ADDITIVE，不改既有列、不打偏 UPSERT 位置参数（新列追加在末列之后）。
 * 新库由 SCHEMA_SQL 直接建全，本函数对其零操作（探测到列已存在）。
 */
const QUESTION_COL_MIGRATIONS: Array<[string, string]> = [
  ['score', 'REAL'], ['requirement', 'TEXT'], ['reference', 'TEXT'],
  ['related_materials', 'TEXT'], ['paper_id', 'TEXT'], ['q_no', 'INTEGER'], ['material_mid', 'TEXT'],
  // cycle-60 T-038：图推无损换源——上游原始对象 JSON（无索引，纯末列追加）
  ['source_extras', 'TEXT'],
  /**
   * cycle-75 BL-DATA-06：占位题**物化标记**（0/1）。
   *
   * 为什么必须物化而不是每次现算：实测把 LIKE 判据直接拼进 `ORDER BY RANDOM()`
   * 会让抽题从 10.8ms 涨到 **439ms**（EXPLAIN：`SCAN question`——LIKE '%x%'
   * 非左锚定无法走索引）。物化 + 部分索引后 **6.4ms**（快 68 倍）。
   * 新库由 SCHEMA_SQL 建全；旧库由本迁移补列，再由 backfillPlaceholderFlags 回填。
   */
  ['is_placeholder', 'INTEGER'],
  /**
   * cycle-75 BL-DATA-07：单选题可作答标记（多选/空答案题不进单选题池）。
   * 实测 405 道多选题（answer='ABCD'）+ 995 道行测空答案题被抽出来，
   * 前者用户只能点一个选项（恒判错、污染 SRS），后者 /api/check 直接返 error（死路）。
   */
  ['is_single_choice', 'INTEGER'],
]

/**
 * cycle-61 v9 幂等列迁移（旧库补齐 v9 新增列）。
 * 与 question 迁移同一纪律：PRAGMA 探测 + ADDITIVE ADD COLUMN，不改既有列。
 * 新库由 SCHEMA_SQL 直接建全，本函数对其零操作。
 */
const V9_COL_MIGRATIONS: Array<[string, Array<[string, string]>]> = [
  ['source', [
    ['health', 'TEXT'], ['last_ingest_at', 'TEXT'], ['last_ingest_ms', 'INTEGER'],
    ['question_count', 'INTEGER'], ['note', 'TEXT'],
  ]],
  ['wrong_book', [
    ['canonical_id', 'TEXT'], ['kadian', 'TEXT'], ['dims', 'TEXT'],
    ['first_at', 'INTEGER'], ['lapses', 'INTEGER'], ['srs_due_at', 'INTEGER'],
    ['last_result', 'TEXT'], ['historical', 'INTEGER'],
    // v9：来源批次（补录错题可追溯、可撤销；在线答错为 NULL）
    ['origin_batch', 'TEXT'],
  ]],
]

export function applyPoolMigrations(db: any): void {
  if (!db) return
  try {
    const cols = (db.prepare('PRAGMA table_info(question)').all() as any[]).map(r => String(r.name))
    for (const [name, def] of QUESTION_COL_MIGRATIONS) {
      if (!cols.includes(name)) db.exec(`ALTER TABLE question ADD COLUMN ${name} ${def}`)
    }
    // 新列索引（IF NOT EXISTS 幂等；新库 SCHEMA 已含，此处兜旧库）
    db.exec('CREATE INDEX IF NOT EXISTS ix_q_paper ON question(paper_id, q_no)')
    db.exec('CREATE INDEX IF NOT EXISTS ix_q_matmid ON question(material_mid)')
    /**
     * cycle-75 BL-DATA-06：占位题**部分索引** + 复合索引。
     *
     * ── 为什么需要两个索引（实测 2026-12-22，真实库 86,668 题）──
     *   · `ix_q_notph(id) WHERE is_placeholder = 0`：服务「无模块过滤」的抽题
     *     （`SCAN question USING INDEX ix_q_notph`）——实测 **9.2ms**（LIKE 判据是 414ms）。
     *   · `ix_q_mod_ph(module, is_placeholder)`：服务「按模块抽题」（**主链路**，
     *     练习页永远带 module）。只有 `ix_q_notph` 时 module 过滤走旧的
     *     `ix_q_mod(module,category)`，`is_placeholder` 要**逐行回表判断** →
     *     **52.4ms**（比无过滤慢 5 倍，用户可感知「切模块转圈」）。
     *     复合索引把两个条件都纳入索引键 → **2.4ms（快 22 倍）**。
     *
     * 为什么 `is_placeholder = 0` 必须裸写、不能用 COALESCE：
     *   函数包裹列会让索引匹配失效（SQLite 部分索引只认同条件形态），
     *   故迁移必须先把 NULL 收敛（backfillPlaceholderFlags），请求路径才安全。
     */
    db.exec('CREATE INDEX IF NOT EXISTS ix_q_notph ON question(id) WHERE is_placeholder = 0')
    db.exec('CREATE INDEX IF NOT EXISTS ix_q_mod_ph ON question(module, is_placeholder)')
    /**
     * cycle-75 BL-DATA-07：单选池两个索引（对应抽题的**两条分支**，缺一不可）。
     *
     * 实测（真实库 86,668 题，p50）：
     *   · 按模块抽题（主链路，练习页永远带 module）
     *       → ix_q_pool_mod(module, is_placeholder, is_single_choice)：**2.0ms**
     *         （EXPLAIN: SEARCH USING INDEX … (module=? AND is_placeholder=? AND is_single_choice=?)）
     *   · 不带模块抽题（module=all / 回炉加权 / 检索）
     *       → ix_q_pool_all(is_placeholder, is_single_choice, id)：**9.6ms**
     *       若只有部分索引 ix_q_notph(id) WHERE is_placeholder = 0，
     *       则要对 81,826 行**逐行回表**判断 is_single_choice → **281.7ms（慢 29 倍）**。
     *
     * 为什么要「列在索引里」而不是靠 WHERE 过滤：SQLite 只有在索引键**包含**该列时
     * 才能免回表；两列都进键才能把「双列过滤」压成一次索引范围扫。
     */
    db.exec('CREATE INDEX IF NOT EXISTS ix_q_pool_mod ON question(module, is_placeholder, is_single_choice)')
    db.exec('CREATE INDEX IF NOT EXISTS ix_q_pool_all ON question(is_placeholder, is_single_choice, id)')
    // v9：管理域列迁移（source 健康字段 / wrong_book 错题实体化字段）
    for (const [table, migs] of V9_COL_MIGRATIONS) {
      let have: string[] = []
      try { have = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map(r => String(r.name)) } catch { continue }
      for (const [name, def] of migs) {
        if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`)
      }
    }
    // v10 在未发布的同版迭代中增加了取证选项；已打开过的测试库也需幂等补列。
    const reviewCols = (db.prepare('PRAGMA table_info(manual_review)').all() as any[]).map(r => String(r.name))
    if (!reviewCols.includes('reviewed_options')) db.exec("ALTER TABLE manual_review ADD COLUMN reviewed_options TEXT NOT NULL DEFAULT ''")
    // v9 新列索引（同样只能在此建——旧库列刚补上）
    db.exec('CREATE INDEX IF NOT EXISTS ix_wb_canon ON wrong_book(canonical_id)')
    db.exec('CREATE INDEX IF NOT EXISTS ix_wb_kadian ON wrong_book(ws, kadian)')
    db.exec('CREATE INDEX IF NOT EXISTS ix_wb_srs ON wrong_book(ws, mastered, srs_due_at)')
    // 迁移台账（v9 起每次 schema 迁移留痕；幂等）
    // v10 先完成结构性 DDL 和逐列迁移，再迁移旧 review 行；失败须可观测，不能写 ok。
    migrateManualReviewAuthority(db)
    try {
      db.prepare('INSERT INTO migration(id,applied_at,ok,detail) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .run('schema-v' + POOL_SCHEMA_VERSION, new Date().toISOString(), 1, 'applyPoolMigrations')
    } catch { /* 台账写不进不阻塞业务（白盒会对账） */ }
  } catch (e: any) {
    // v10 起：迁移失败上抛，不留下半升级库却报 schemaOk。
    throw e
  }
}
