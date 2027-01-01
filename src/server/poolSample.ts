/**
 * server/poolSample.ts —— 统一池**供数给练习链路**的抽题器（sampleQuestions）（BL-SPLIT-03 拆分 · AUDIT-03）
 *
 * ── 为什么独立成文件 ──
 *   它占 269 raw / 136 有效行，是 poolApi.ts 里最大的一块单函数（四层确定性配额
 *   L0 材料组 / L1 带图 / L2 五维 / L3 兜底 + 占位题过滤 + 材料组索引快照）。
 *   HTTP 路由分发与「抽题算法」是两件事，混在一个 576 行文件里时每次改抽题策略
 *   都要在 900 行里翻找路由。拆出后：
 *     · poolApi.ts = 域工厂 + 路由分发 + 少量闭包胶水（< 300 有效行）；
 *     · poolSample.ts = 纯函数式抽题器（依赖全部经 ctx 注入，零模块级状态）。
 *
 * ── 依赖注入口径（与 poolQuestions.ts 同款）──
 *   ctx = { requireDb, getCachedStats, errFields, rowToQuestion }
 *     · requireDb      —— 池库就绪门（未就绪返回 null → 本函数回 POOL_NOT_READY）
 *     · getCachedStats —— 统计缓存门面（材料组索引 materialGroups 走它，依赖图自动失效）
 *     · errFields      —— 统一错误码/可重试字段（shared/errors）
 *     · rowToQuestion  —— poolRowToQuestion（池投影族，见 poolProjection.ts）
 *
 * ── 行为契约（零改动，逐字搬自 poolApi.ts）──
 *   返回 { file, count, questions, quota, requested, capped, available }；
 *   四层配额：L0 材料组(cap=half) / L1 带图(cap=half) / L2 五维(剩余全额) / L3 兜底(剩余全额)；
 *   L0/L1 的确定性下限语义（IMG-04「⌈n/2⌉ 必带图」）与 BL-ALGO-01「L2/L3 兜底补足」保持不变。
 */
import { quotaPlan } from '../shared/kernel.js'
import { applyEffectiveReview } from '../adapters/questionReview.js'
import { kgIsSingleChoiceAnswerable, kgTakingCount } from '../shared/kernel.js'

export function makePoolSampler(ctx: any): any {
  const { requireDb, getCachedStats, errFields, rowToQuestion } = ctx
  const poolRowToQuestion = rowToQuestion

  /**
   * 供数给既有练习链路（`/api/questions`）。
   *
   * ── 形状契约（兼容硬约束：既有端点字段零删改）──
   * 返回的题目对象必须与目录解析路径**同形**，否则客户端
   * （`q.correctAnswer` / `q.options` / `q.stem` 的 kgimg:// 占位）会崩。
   *   · options：目录路径是 `{A:'文本', B:'文本'}`；naoku 存的是 JSON 数组 → 归一为同形
   *   · correctAnswer：目录路径字段名；naoku 存 `answer` → 映射同名字段
   *   · stem：naoku 的 img 已占位化为 `kgimg://`（归一铁律②）
   *   · id/number/type/module/exam/region/year/source/paperFile：全部对齐
   */
  function sampleQuestions({ module, count }: { module?: string, count?: number }): any {
    const db = requireDb()
    if (!db) return { error: '统一池未就绪（先 POST /api/pool/rebuild）', ...errFields('POOL_NOT_READY', '在「统一题库」视图点「重建」') }
    const countPlan = kgTakingCount(count, 1)
    const n = countPlan.count
    const where: string[] = []
    const args: any[] = []
    if (module && module !== 'all') { where.push('module = ?'); args.push(module) }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const joinWhere = (extra: string): string => {
      // 条件拼接 SSOT：w 与 extra 统一处理（w 空时不能出现 'FROM question AND ...' 语法错）
      if (!extra) return w
      return where.length ? w + ' AND (' + extra + ')' : 'WHERE (' + extra + ')'
    }
    /**
     * cycle-75 BL-DATA-06：**占位题过滤**（唯一注入点）。
     *
     * ── 缺陷 ──
     *   上游有 250 道「题位保留」占位题（题干就是「粉笔暂未收录本题（来源缺题，题位保留）」，
     *   options/answer 全空）。它们被正常入库，而抽题 SQL 完全不看题干有效性
     *   → 用户抽到这种题：看到一行「暂未收录」，不能作答、不能判分、没有任何解释。
     *
     * ── 为什么不能「无选项即剔除」──
     *   另有 420 道申论**主观题**同样无选项，但 answer 非空、走文本评分——
     *   一刀切会把整个申论练掉。判据必须是三条**同时**成立：
     *   命中占位标记词 ∧ 无选项 ∧ 无答案（`shared/kernel.ts` 的 KG_PLACEHOLDER_POSITIVE_SQL，
     *   与 JS 侧 kgIsPlaceholderQuestion 同源，防漂移）。
     *
     * ── 为什么放在 joinWhere 而不是各层各写 ──
     *   四层（材料组/带图/五维/兜底）与「过滤条件」共用同一拼接 SSOT；
     *   若各层各写一遍，新增一层就会漏（教训：「新增消费方必须走同一事实源」）。
     *   且 L0 的 canonical_id 定向捞也要过滤——组里若有占位题，整组体验会被破坏。
     *
     * ── 为什么是 `is_placeholder = 0` 而不是 LIKE 判据（性能硬约束）──
     *   实测（真实库 86,668 题）：直接拼 LIKE 判据 → **439ms**（EXPLAIN: SCAN question）；
     *   物化列 + 部分索引 → **6.4ms**（快 68 倍，走 COVERING INDEX）。
     *   故请求路径**只允许**用物化列；LIKE 判据（`KG_PLACEHOLDER_SQL`）仅用于迁移回填。
     *   `COALESCE` 会破坏索引匹配，所以迁移必须先把 NULL 收敛（backfillPlaceholderFlags）。
     */
    const PH_WHERE = 'is_placeholder = 0 AND is_single_choice = 1'
    const joinWhereSafe = (extra: string): string => {
      const cond = extra ? '(' + extra + ')' : ''
      if (!cond) return joinWhere(PH_WHERE)
      return joinWhere(cond + ' AND ' + PH_WHERE)
    }
    let rows: any[] = []
    try {
      // cycle-38 阶段 2（研究 15 阶段 2）：SELECT 补五维列——练习卡片要贯通
      // 「解题思路/最快解法/易错陷阱/母题思维」（ROADMAP 阶段 2 缺口 ①）。
      // 先对 id 排序随机取少量候选，再回表读宽列：旧版对含大文本的表整行随机排序（副本 0.87s 级）。
      rows = db.prepare(
        `SELECT canonical_id, qid, source_id, local_key, module, category, kadian, qtype,
           stem, options, answer, analysis, reasoning, fastest, pitfalls, mother, doubt, ask_model,
           group_material, group_material_no,
           images, has_image, paper, region, year, freq
         FROM question WHERE id IN (SELECT id FROM question ${w} ORDER BY RANDOM() LIMIT ?)`,
      ).all(...args, n * 3)
    } catch { return { error: '统一池查询失败', ...errFields('POOL_QUERY_FAILED', '稍后重试；若持续失败可到「统一题库」查看健康度') } }
    if (!rows.length) return { error: '统一池内无匹配题（module=' + (module || 'all') + '）', ...errFields('QUESTION_MISSING', '换一个模块或先到「题库管理」确认题库已安装') }

    // ── cycle-42 根治（研究 22 §1）：两级**确定性**配额，替代概率性候选窗口 ──
    // 旧设计两层随机漏空：① 候选池 ORDER BY RANDOM() n*3 行——带图 15% 时 18 行候选
    // 可能 0 带图；② 补捞条件 richCount < n/2 又被「带五维但无图」题（5599 条，69%）
    // 占满 rich 名额而跳过——两层概率叠加 = IMG-04 假红 2/8 轮。
    // 正解 = **配额分层直接查**，不经随机窗口：
    //   L1 带图层：stem LIKE kgimg 定向捞 ⌈n/2⌉ 条（池内 1442 条判断推理带图，≥n/2 必有）
    //   L2 五维层：带五维定向捞补足 ⌈n/2⌉ 条
    //   L3 普通层：任意行补足到 n（题量充足）
    // 三层各自 ORDER BY RANDOM()（层内多样性），层间**确定性配额**——抽题结果分布
    // 可预期（带图必有），随机性保留在层内。
    const SELECT_COLS = `canonical_id, qid, source_id, local_key, module, category, kadian, qtype,
      stem, options, answer, analysis, reasoning, fastest, pitfalls, mother, doubt, ask_model,
      group_material, group_material_no, material_ref,
      images, has_image, paper, region, year, freq, seq`
    const picked: any[] = []
    const seen = new Set<string>()
    // ── cycle-43 性能优化：L0 材料组索引快照（架构优化·用户要求「时刻注意性能」）──
    // 裸 SQL 实测：种子 ORDER BY RANDOM() ~360ms/次 + 整组按文本等值捞 ~270ms/次
    // （无索引 TEXT 等值 = 全表扫描）→ 一次请求 ~630ms 不可接受。
    // 正解 = **一次建索引，请求路径内存选组**：
    //   索引 = Map<模块, Map<材料文本, canonical_id[]>>（单次全表扫描 ~百 ms 级，
    //   随池数据变更失效——复用既有 invalidateStatsCache 钩子：rebuild/review 写入自动失效，
    //   谁失效已有答案）；请求路径 = 内存按模块选组（O(组数)）→ canonical_id IN 定向查
    //   （走主键索引，毫秒级）。
    // ⚠️ 索引必须带模块维度（MAT-02 实证教训）：种子组若从全表选，module 过滤后
    // 整组捞齐返回空成员（gwy 行测组 6783 条淹没资料分析组的随机选取）。
    // MAT-02：材料组按请求的 module 懒建子索引。旧版冷抽题总建整个 18,722 组 Map
    // （副本 228–251ms）。仍共用静态 materialGroups 缓存 key：只随 question 失效，
    // 用户判分写 user 不会清空；按模块的子索引放在同一缓存条目里，不新增未登记的动态 key。
    const scope = module && module !== 'all' ? String(module) : 'all'
    const matRoot = getCachedStats('materialGroups', () => ({ scopes: new Map<string, Map<string, Map<string, string[]>>>() })).data
    let matIdx = matRoot.scopes.get(scope)
    if (!matIdx) {
      const byModule = new Map<string, Map<string, string[]>>()
      try {
        // cycle-45：过滤条件与部分索引 ix_q_mat 的 WHERE 对齐（group_material != ''）——
        // SQLite 部分索引只在查询条件蕴含索引条件时才生效。模块条件限定扫描范围。
        const mats = scope !== 'all'
          ? db.prepare("SELECT group_material, canonical_id, module, seq FROM question WHERE group_material != '' AND module = ?").all(scope) as any[]
          : db.prepare("SELECT group_material, canonical_id, module, seq FROM question WHERE group_material != ''").all() as any[]
        for (const r of mats) {
          const k = String(r.group_material || '')
          if (!k) continue
          const mod = String(r.module || '')
          let inner = byModule.get(mod)
          if (!inner) { inner = new Map(); byModule.set(mod, inner) }
          const arr = inner.get(k)
          if (arr) arr.push(String(r.canonical_id || ''))
          else inner.set(k, [String(r.canonical_id || '')])
        }
      } catch { /* 索引构建失败 → 请求路径 L0 静默跳过（材料组是增强不是依赖） */ }
      matIdx = byModule
      // 只缓存有材料的真实模块，并给作用域 Map 加上限：未知 module 请求不驻留空条目，
      // 即使题表出现新模块名也不会让该嵌套缓存无限增长（32 远大于六模块∪未分类∪申论）。
      if (matIdx.size) {
        matRoot.scopes.set(scope, matIdx)
        while (matRoot.scopes.size > 32) {
          const oldest = matRoot.scopes.keys().next().value
          if (oldest === undefined) break
          matRoot.scopes.delete(oldest)
        }
      }
    }
    // cycle-43：layerQuery 支持携带额外绑定参数（canonical_id 定向查复用同一条 SQL 通道）
    const layerQuery = (extraWhere: string, limitN: number, extraArgs: any[] = []): any[] => {
      if (limitN <= 0) return []
      try {
        // 多取少量候选：人工裁决修正为无效的题在最后过滤，不能占掉配额。
        // 宽表随机排序成本高（模块 + 五维筛选副本约 169–225ms）：先用引用列索引随机取有界 id 再回表，
        // 仍用同一 SELECT_COLS 与同一 joinWhereSafe 口径（字段/过滤语义零删改）。
        const take = Math.min(500, limitN + 8)
        const rows = db.prepare(
          `SELECT ${SELECT_COLS} FROM question WHERE id IN (SELECT id FROM question ${joinWhereSafe(extraWhere)} ORDER BY RANDOM() LIMIT ?)`,
        ).all(...args, ...extraArgs, take)
        return applyEffectiveReview(db, rows).filter((r: any) => !r.effectiveAnswer ||
          kgIsSingleChoiceAnswerable({ stem: 'not-placeholder', answer: r.effectiveAnswer })).slice(0, limitN)
      } catch (e: any) {
        console.error('[pool-layer] 层查询失败:', (e && e.message || '').slice(0, 80))
        return []
      }
    }
    const half = Math.ceil(n / 2)
    /**
     * v9：配额由内核统一计算（守恒 + 让渡）——此前四处 `Math.min(...)` 手写配额，
     * 改一层规则要同步改四处（曾出现 L0 占满全配额导致五维层零名额的 MAT-02 假红）。
     * 现在层规则只在这里声明一次，循环里按 plan[i] 消费。
     *
     * 层序（优先级从高到低）：
     *   ① L0 材料组：cap = half（让出后半给带图/五维层——组整体性 vs 维度覆盖的取舍）
     *   ② L1 带图：  cap = half（IMG-04 确定性下限：⌈n/2⌉ 必带图）
     *   ③ L2 五维：  cap = n（补足到 n）
     *   ④ L3 兜底：  cap = n（任意题补足到 n）
     */
    const plan = quotaPlan(n, [
      { name: 'material', cap: half },
      { name: 'image', cap: half },
      { name: 'dims', cap: n },
      { name: 'fallback', cap: n },
    ])
    /**
     * ── BL-ALGO-01（2026-12-20 算法审计实测）：**L2/L3 必须能兜底补足** ──
     *
     * 收敛前用 `needOf(i) = min(plan[i], n - picked.length)`，而 `plan` 是「上限式」配额：
     * 前两层 cap 各为 `ceil(n/2)`，两者之和 **≥ n** → `plan[2] = plan[3] = 0`。
     * 于是只要 L0/L1 库存不足（材料组少、带图题少），缺口**永远补不满**：
     *   实测 n=10 抽到 5~9 题、n=50 抽到 25~42 题；申论（无材料组无图）**直接报「无可用题」**。
     * 用户体感是「题目越抽越少」，而 `quotaPlan` 本身没错——错在**调用方把兜底层也当成了有上限的层**。
     *
     * 修法：前两层仍按 plan 的确定性配额（保「⌈n/2⌉ 必带图」的 IMG-04 语义），
     * **后两层改为「剩余全额」**（不受 plan 约束），即兜底层一定能填满缺口。
     * 这样既保住确定性下限，又让「库存不足 → 用其它层补」成立。
     */
    const needOf = (i: number): number => Math.max(0, Math.min(
      i >= 2 ? n : plan[i],          // L2/L3：剩余全额（兜底不留缺口）
      n - picked.length,
    ))
    // ── L0 材料组层（cycle-43 材料保真·用户报修「抽到题目没有对应的材料」）──
    // 一个材料对应多个题目（资料分析 1 材料带 4-5 题；naoku 上游同 ref 组实测 703 组）。
    // 旧三层配额只看「带图/五维」，材料题与无材料题混抽 → 三个衍生缺陷：
    //   a) 抽到引用材料的题但材料为空（数据根因由摄入修复，此处是兜底配额）；
    //   b) 同组题零散入列 → question-kit 按 groupMaterial 相等数组内成员，组不完整；
    //   c) 材料文本随每题重复下发，组员越多响应越肥（组整取后 UI 可去重共享）。
    // 落法：内存随机选材料种子组，canonical_id 定向整组捞齐——「整卷」练习体验
    // （C28 教训：同卷资料分析题组连续抽取）在统一池供数侧成立。
    // ⚠️ cycle-43 复跑修正：L0 名额上限 = **half 而非 n**——L0 若占满全配额，
    // 带图/五维层零名额（S2-02 实证：判断推理 6 题全落 gwy 篇章组 → dims 0）。
    // 材料组让出后半配额，组整体性判据（同组 ≥2）仍成立。
    const modIdx = (module && module !== 'all') ? (matIdx.get(String(module)) || new Map()) : (() => {
      // 全模块口径：合并各模块的组视图（组键带模块前缀防跨模块文本撞名）
      const merged = new Map<string, string[]>()
      for (const [mod, inner] of matIdx.entries()) {
        for (const [k, ids] of inner.entries()) merged.set(mod + '|' + k, ids)
      }
      return merged
    })()
    const groupKeys = [...modIdx.keys()].filter(k => {
      // 真组判据：组员 ≥2 才值得整组抽取（单题组走 L1-L3 自然覆盖，无需 L0）
      const ids = modIdx.get(k) || []
      return ids.length >= 2 && ids.length <= 8
    })
    // L0 材料组层（配额 = plan[0]）
    const l0Need = needOf(0)
    if (groupKeys.length && l0Need > 0) {
      // 随机洗牌选 seedMax 个组（层内多样性；组上限由 l0Need 兜住）
      const seedMax = Math.min(Math.max(1, Math.ceil(half / 3)), groupKeys.length)
      for (let gi = groupKeys.length - 1; gi > 0; gi--) {
        const gj = Math.floor(Math.random() * (gi + 1))
        ;[groupKeys[gi], groupKeys[gj]] = [groupKeys[gj], groupKeys[gi]]
      }
      for (const matKey of groupKeys.slice(0, seedMax)) {
        if (picked.length >= l0Need) break
        const ids = modIdx.get(matKey) || []
        if (!ids.length) continue
        // 整组捞齐：canonical_id IN (…) 定向查（主键索引，毫秒级）——成员按 seq 排序
        const placeholders = ids.map(() => '?').join(',')
        const members = layerQuery(`canonical_id IN (${placeholders})`, ids.length, ids)
          .sort((a: any, b: any) => Number(a.seq || 0) - Number(b.seq || 0) || String(a.canonical_id).localeCompare(String(b.canonical_id)))
        for (const r of members) {
          if (picked.length >= l0Need) break
          const cid = String(r.canonical_id || '')
          const q = poolRowToQuestion(r)
          if (q && cid && !seen.has(cid)) { picked.push(q); seen.add(cid) }
        }
      }
    }
    // L1 带图层（带图题必有配额——IMG-04 断言的确定性保证）
    // ⚠️ R48：去重判据必须用**原始行的 canonical_id**——poolRowToQuestion 返回对象
    // 的字段名是 `id`（练习链路契约），没有 canonicalId 字段；用 q.canonicalId 判重
    // 全是 undefined → seen 集合把不同题当同一题 → L1 只留 1 条（实测 12 轮恒 1）。
    for (const r of layerQuery("stem LIKE '%kgimg://%'", needOf(1))) {
      const cid = String(r.canonical_id || '')
      const q = poolRowToQuestion(r)
      if (q && cid && !seen.has(cid)) { picked.push(q); seen.add(cid) }
    }
    // L2 五维层（补足到 n；与 L1 去重）
    for (const r of layerQuery('LENGTH(reasoning) > 0', needOf(2))) {
      const cid = String(r.canonical_id || '')
      const q = poolRowToQuestion(r)
      if (q && cid && !seen.has(cid) && picked.length < n) { picked.push(q); seen.add(cid) }
    }
    // L3 普通层（兜底到 n；与 L1/L2 去重）
    for (const r of layerQuery('', needOf(3))) {
      const cid = String(r.canonical_id || '')
      const q = poolRowToQuestion(r)
      if (q && cid && !seen.has(cid) && picked.length < n) { picked.push(q); seen.add(cid) }
    }
    if (!picked.length) return { error: '统一池内无可用题', ...errFields('QUESTION_MISSING', '到「题库管理」安装题库后在「统一题库」重建') }
    const file = picked[0] && picked[0].paperFile ? String(picked[0].paperFile) : 'pool'
    /**
     * cycle-38（参数一致性·教训㊼ 同族）：**请求量 / 采纳量 / 实际上限 / 是否被截断**四者分开透出。
     *
     * ── 问题（实测）──
     * 客户端请求 `count=999` → 服务端 `Math.min(50, …)` 静默截到 50，
     * 而该模块只有 42 题可选 → 实返 42。响应里只有 `count: 42`，
     * **没有任何字段能区分「被上限截断」与「库内就只有这么多」**：
     *   · 判断推理 请求 50 → 返回 42（库里就 42 题）→ 用户以为丢了 8 题
     *   · 任意模块 请求 999 → 返回 50（被上限截断）→ 用户以为库很小
     * 两者在响应上完全同形，前端只能瞎猜（教训㊼：截断两侧各写一个数字）。
     *
     * ── 修法 ──
     * 透出 `requested`（原始请求量，未清洗）、`capped`（是否被 50 上限截断）、
     * `available`（本次实际可选总量 = 采纳数，即「库内有的」），
     * 三者的关系可被前端与测试机器校验：
     *   requested → [1..50] 上限截断 → n → 受库内库存约束 → picked.length
     * 保留 `count` 与 `quota` 原字段（向后兼容，零破坏）。
     */
    const requested = countPlan.requested
    const capped = countPlan.capped
    return {
      file,
      count: picked.length,
      questions: picked,
      quota: { total: n, plan, layers: ['material', 'image', 'dims', 'fallback'] },
      // —— 透明化三件套（新增，向后兼容）——
      requested,
      capped,
      available: picked.length,
    }
  }

  return sampleQuestions
}
