/**
 * tests/_harness/src-scan.mjs —— 源码扫描的**族级读取**（BL-SPLIT-01）
 *
 * ── 为什么需要它（拆分暴露的测试基建缺陷）──
 *   v1.53.0 按职责拆分大文件后，**14 个 smoke/unit 守卫同时假红**。
 *   原因不是守卫的逻辑错了，而是它们都写死了文件路径：
 *
 *     const src = readSrc('src/adapters/poolDb.ts')
 *     expect(src.includes('CREATE INDEX ... ix_rel_src_id')).toBe(true)
 *
 *   而这条索引定义已经搬到 `poolSchema.ts`。守卫的**意图**是
 *   「schema 里有这条索引」，与「它写在哪个文件」完全无关。
 *
 *   这类假红最伤的地方是：它们看起来像「重构搞坏了功能」，
 *   于是人会去怀疑真正没问题的代码；修完一处，下一次再拆分又红一片。
 *   根治 = **让守卫声明「扫哪个职责族」而不是「读哪个文件」**。
 *
 * ── 用法 ──
 *   ```js
 *   import { readFamily, readFamilyOf } from '../_harness/src-scan.mjs'
 *   // 该职责族当前的全部实现文件合并后的源码（顺序稳定，便于断言）
 *   const src = readFamily('poolDb')
 *   // 或显式列族成员（新增文件时改这里一处）
 *   const src = readFiles(['src/adapters/poolDb.ts', 'src/adapters/poolSchema.ts'])
 *   ```
 *
 * ── 纪律 ──
 *   · 族成员以**职责**为准，不是「所有含某关键词的文件」——
 *     后者会把无关文件拉进来，让守卫变成「哪儿有都算过」的橡皮图章；
 *   · 族定义集中在本文件（单一事实源）：拆分/合并时只改这里的 FAMILIES；
 *   · 读取顺序固定（按路径排序），保证断言可复现。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

/**
 * 职责族定义 —— **新增拆分文件时改这里，改一处全局生效**。
 *
 * 命名用「业务职责」而不是「目录」：`poolDb` 族包含 schema/连接/队列/CRUD 等
 * 多个文件，它们共同实现「统一库存储层」这一个职责。
 */
export const FAMILIES = {
  /** 统一库存储层（原 poolDb.ts 单一文件，现已按职责拆分） */
  poolDb: [
    'src/adapters/poolDb.ts',
    'src/adapters/poolSchema.ts',
    'src/adapters/poolStatsCache.ts',
    'src/adapters/poolProgressMirror.ts',
    'src/adapters/poolMaintenance.ts',
    'src/adapters/poolUserWrites.ts',
    'src/adapters/poolConnection.ts',
    'src/adapters/poolWriteQueue.ts',
  ],
  /** 能力声明与图语义（原 manifest.ts 单一文件） */
  manifest: [
    'src/shared/manifest.ts',
    'src/shared/graph-manifest.ts',
    'src/shared/graph-algorithms.ts',
    'src/shared/consumer-vocab.ts',
  ],
  /**
   * 统一题库 HTTP 域（原 poolApi.ts 单一文件，已按端点职责拆分）。
   *
   * 拆出的三个模块与本文件是**同一职责族**：取题、检索、重建三条主链路。
   * 守卫的意图是「这条链路做了 X」，与「它写在哪个文件」无关——把新文件
   * 登记在这里，拆分才不会再制造一批假红。
   */
  poolApi: [
    'src/server/poolApi.ts',
    'src/server/poolProjection.ts',
    'src/server/poolSample.ts',
    'src/server/poolQuestions.ts',
    'src/server/poolMigration.ts',
    'src/server/poolReadJobs.ts',
    'src/server/poolReadWorker.ts',
    'src/server/poolSearch.ts',
    'src/server/poolRebuild.ts',
    'src/adapters/poolRebuildWorker.ts',
    'src/server/poolObservability.ts',
  ],
  /**
   * HTTP 装配与路由域（原 http.ts 单一文件，已按职责拆分）。
   *
   * 拆出的模块与本文件是**同一职责族**：装配、路由、媒体、生命周期日志、图谱快照。
   * 守卫问的是「HTTP 层有没有做 X」，与「它写在哪个文件」无关——把新文件登记在这里，
   * 拆分才不会再制造一批假红（假红会训练人忽略门禁，比没有门禁更糟）。
   */
  http: [
    'src/server/http.ts',
    'src/server/httpSupport.ts',
    'src/server/httpBootstrap.ts',
    'src/server/httpScope.ts',
    'src/server/ownedWorker.ts',
    'src/server/poolSnapshot.ts',
    'src/server/poolSnapshotWorker.ts',
    'src/server/poolImageBackfill.ts',
    'src/adapters/poolImageBackfillWorker.ts',
    'src/server/topicsReadJobs.ts',
    'src/server/poolTopicsWorker.ts',
    'src/server/safeProcessTree.ts',
    'src/server/dataRetirement.ts',
    'src/server/httpTransport.ts',
    'src/server/httpMedia.ts',
    'src/server/httpCoreApi.ts',
    'src/server/lifecycleLog.ts',
    'src/server/graphSnapshot.ts',
    'src/server/graphQuery.ts',
    'src/server/telemetry.ts',
  ],
  /** 题库下载边界：HTTPS 策略、Git 子进程驱动、管理器与其本地作业视图同族。 */
  repoTransport: [
    'src/server/repoManager.ts',
    'src/server/githubTransport.ts',
    'src/server/gitHttpsRunner.ts',
    'src/shared/errors.ts',
  ],
  /**
   * 花生十三体系方法论 HTTP 域（原 methodologyApi.ts 单一文件，已按端点职责拆分）。
   *
   * 拆出的 8 个模块与本文件是**同一职责族**，按「输入→输出」的边界划界：
   *   endpoints（路径常量）/ support（入参归一 + 语料登记表）/ counters（白盒计数）
   *   / catalog（目录+全文）/ search（BM25）/ coverage（覆盖矩阵）/ practice（练习）
   *   / trace（链路追踪）。
   *
   * 守卫的意图是「这件事由方法论域负责」（如 percentile 走 kernel、ringPush 收口），
   * 与「它写在这个族的哪个文件」完全无关。登记后，拆分不再制造假红——
   * 而假红会训练人忽略门禁，比没有门禁更糟。
   */
  methodology: [
    'src/server/methodologyApi.ts',
    'src/server/methodologyEndpoints.ts',
    'src/server/methodologySupport.ts',
    'src/server/methodologyCounters.ts',
    'src/server/methodologyCatalog.ts',
    'src/server/methodologySearch.ts',
    'src/server/methodologyCoverage.ts',
    'src/server/methodologyPractice.ts',
    'src/server/methodologyTrace.ts',
  ],
  /**
   * 知识图谱族视图（原 graph-view.tsx 单一文件，已按子域拆分）。
   */
  graphView: [
    'src/client/views/graph-view.tsx',
    'src/client/views/graph-panel.tsx',
    'src/client/views/graph-drawer.tsx',
    'src/client/views/graph-stats.tsx',
    'src/client/views/graph-overlays.tsx',
  ],
  /**
   * 花生十三族视图（原 huasheng13-view.tsx 单一文件，已按 tab 职责拆分）。
   */
  huasheng13View: [
    'src/client/views/huasheng13-view.tsx',
    'src/client/views/huasheng13-catalog.tsx',
    'src/client/views/huasheng13-practice.tsx',
    'src/client/views/huasheng13-shared.tsx',
    'src/client/views/huasheng13-md.tsx',
  ],
  /**
   * 统一题库族视图（原 pool-view.tsx 单一文件，已按子域拆分）。
   *
   * 拆出的 detail（单题详情）/ search（跨源检索）/ image（图片搜题）
   * / practice（抽样练习）/ status（库状态卡）/ shared（纯辅助）与主视图同族。
   * 守卫问的是「统一题库链路有没有做 X」，与「它写在哪个文件」无关。
   */
  poolView: [
    'src/client/views/pool-view.tsx',
    'src/client/views/pool-detail.tsx',
    'src/client/views/pool-search.tsx',
    'src/client/views/pool-image.tsx',
    'src/client/views/pool-practice.tsx',
    'src/client/views/pool-status.tsx',
    'src/client/views/pool-shared.tsx',
  ],
  /**
   * 真题卷族视图（原 papers-view.tsx 单一文件，已按子域拆分）。
   *
   * 拆出的 exam（整卷模考）/ topics（专题枢纽）/ essay（申论评改）与主视图
   * 是**同一职责族**：都是「真题卷」这一业务领域的可见面。
   * 守卫问的是「真题卷链路有没有做 X」，与「它写在哪个文件」无关。
   */
  papersView: [
    'src/client/views/papers-view.tsx',
    'src/client/views/papers-exam.tsx',
    'src/client/views/papers-topics.tsx',
    'src/client/views/papers-essay.tsx',
  ],
  /**
   * 练习与记忆族视图（原 study-view.tsx 单一文件，已按子域拆分）。
   *
   * 拆出的 tuxing（图形推理）/ wrongbook（错题本）/ memory（记忆横幅）与主视图
   * 是同一职责族。守卫问的是「练习链路有没有做 X」，与文件边界无关。
   */
  studyView: [
    'src/client/views/study-view.tsx',
    'src/client/views/study-dashboard.tsx',
    'src/client/views/study-tuxing.tsx',
    'src/client/views/study-wrongbook.tsx',
    'src/client/views/study-memory.tsx',
  ],
  /**
   * 白盒观测族视图（原 obs-view.tsx 单一文件，已按展示块拆分）。
   *
   * charts（图表）/ hs13（方法论卡）/ analysis（四象限散点）/ shared（纯格式化）
   * / parts（卡壳）与主视图同族。
   */
  obsView: [
    'src/client/views/obs-view.tsx',
    'src/client/views/obs-parts.tsx',
    'src/client/views/obs-charts.tsx',
    'src/client/views/obs-hs13.tsx',
    'src/client/views/obs-analysis.tsx',
    'src/client/views/obs-shared.tsx',
  ],
  /**
   * 花生十三方法论语料适配层（原 huasheng13.ts 单一文件，已按职责拆分）。
   *
   * 拆出的 5 个模块 + barrel 是**同一职责族**，切点按「解析 → 索引 → 检索 → 投影」的
   * 数据流向划界：
   *   model（检索参数与版本号）/ parse（语料定位 + Markdown 解析）
   *   / index（快照 + fixtureHash + 进程内缓存）/ search（BM25 打分）
   *   / practice（覆盖矩阵 + 练习解析 + 便捷查询）。
   *
   * 加上 `huasheng13-text.ts`（cycle-18 就外提走的纯文本工具）：spec 里写的
   * 「BM25_K1=1.2」「tokenize 双粒度」这类事实，**现在可能落在任一成员文件里**，
   * 守卫问的是「这个检索模型有没有这条实现」，不是「它写在哪个文件」。
   *
   * 注意：本族成员之间存在**模块级可变状态纪律**（index 的 memCache、search 的
   * invertedCache 必须与读写它的函数同文件）——那是实现约束，不是族边界。
   */
  huasheng13: [
    'src/adapters/huasheng13.ts',
    'src/adapters/huasheng13Model.ts',
    'src/adapters/huasheng13Parse.ts',
    'src/adapters/huasheng13Index.ts',
    'src/adapters/huasheng13Search.ts',
    'src/adapters/huasheng13Practice.ts',
    'src/adapters/huasheng13-text.ts',
  ],
}

/** 读取单个文件（相对仓库根） */
export function readSrc(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

/**
 * 读取「职责族」内全部文件的源码并合并。
 *
 * @param {keyof typeof FAMILIES} name
 * @returns {string} 合并后的源码（文件间以换行分隔，顺序按路径排序保证稳定）
 */
export function readFamily(name) {
  const files = FAMILIES[name]
  if (!files) throw new Error('未知职责族：' + name + '（可用：' + Object.keys(FAMILIES).join(', ') + '）')
  return readFiles(files)
}

/**
 * 按**前缀**动态读取视图族：扫描 `src/client/views/` 下所有匹配 `prefix*` 的文件并合并。
 *
 * ── 为什么需要它（2026-12-25 实证）──
 *   硬编码的族成员清单有一个必然失败模式：**拆分出新文件时忘登记**。
 *   本轮 `papersView` 就漏登记了 `papers-detail.tsx` / `papers-library.tsx`，
 *   于是「NativePapersView 的换卷取数」等断言在族里找不到代码 → 7 条假红。
 *   而假红会被读成「重构搞坏了功能」。
 *
 *   前缀扫描把「登记」这件事从人工改成结构：文件名以 `papers-` 开头就在族里。
 *   代价是要求命名纪律（视图拆分文件必须 `<family>-<role>.tsx`），
 *   而这条纪律本身也是可读性收益（一眼看出属于哪个视图族）。
 *
 * @param {string} prefix 文件名前缀，如 `papers`
 * @returns {string} 该前缀下全部 .tsx 合并后的源码（按路径排序，顺序稳定）
 */
export function readViewFamily(prefix) {
  const dir = path.join(REPO_ROOT, 'src', 'client', 'views')
  const files = fs.readdirSync(dir)
    .filter(f => f.endsWith('.tsx') && (f === prefix + '-view.tsx' || f.startsWith(prefix + '-')))
    .map(f => 'src/client/views/' + f)
  if (!files.length) throw new Error('未找到视图族：' + prefix + '（检查命名是否为 ' + prefix + '-*.tsx）')
  return readFiles(files)
}

/** 读取一组文件并合并（显式列成员时用） */
export function readFiles(list) {
  return [...list].sort().map(f => readSrc(f)).join('\n')
}

/**
 * 读取职责族但**排除某些成员**——用于「外提」这类需要区分「出发地」与「落点」的守卫。
 *
 * ── 为什么需要它 ──
 *   「符号 X 已从主视图外提」这个语义包含两件事：
 *     ① 落点文件里**有** X 的定义；
 *     ② 出发地（主视图及其同族兄弟）**不再**有 X 的定义。
 *   若两条都对着同一个「族全量」断言，②必然失败——因为族里就含落点。
 *   这不是守卫写错了方向，而是「外提」天然需要两个作用域的对比。
 *
 * @param {keyof typeof FAMILIES} name 族名
 * @param {...string} exclude 要排除的成员路径（相对仓库根）
 * @returns {string} 剩余成员合并后的源码
 */
export function readFamilyOfViewExcept(name, ...exclude) {
  const skip = new Set(exclude)
  const files = FAMILIES[name]
  if (!files) throw new Error('未知职责族：' + name)
  return readFiles(files.filter(f => !skip.has(f)))
}

/**
 * 去掉注释后的族源码（静态守卫绝大多数应基于此判断——注释里出现的关键词不算实现）。
 *
 * 为什么统一提供：本项目注释密度极高（大量「为什么这么改」的事故说明），
 * 不剥注释的守卫会把「注释里提到某函数」误判成「该函数存在」——
 * 本仓已因此踩过坑（教训㊲：断言与源码漂移同罪）。
 */
export function readFamilyCode(name) {
  return stripComments(readFamily(name))
}

/** 剥离 // 与 /* *\/ 注释（保留行号：块注释整体抹成空白） */
export function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, '')
}

/**
 * 断言辅助：在族源码里找某个符号**真的被实现**（不是仅在注释/字符串里出现）。
 *
 * 用法：`expect(hasImpl('poolDb', 'export function poolStats'), '说明').toBe(true)`
 */
export function hasImpl(familyOrFiles, needle) {
  const src = Array.isArray(familyOrFiles) ? stripComments(readFiles(familyOrFiles)) : readFamilyCode(familyOrFiles)
  return src.includes(needle)
}

/**
 * 按**花括号配平**提取一个函数/方法的函数体源码。
 *
 * ── 为什么不能用正则 `function foo\([\s\S]*?\n\s*\}\)` ──
 *   AGENTS.md 已写明纪律：**切点用顶层声明 + 花括号配平，禁括号/引号平衡推断**。
 *   非贪婪正则会停在**函数体内第一个**形如 `\n    }` 的行——只要函数里有嵌套块
 *   （Promise executor、try/finally、回调），提取就会截断，断言随之在**被截断的**
 *   片段上做判断：要么假红（找不到后面的实现），要么假绿（前面的注释/半截代码蒙对）。
 *   本仓已多次踩到（BL-RES-02 守卫因拆分后缩进变化而截断即一例）。
 *
 * @param {string} src 源码
 * @param {string|RegExp} signature 函数签名锚点（如 `function runRebuildInWorker(`）
 * @returns {string|null} 从签名起、到配平的右花括号为止的源码；找不到返回 null
 */
export function extractFunction(src, signature) {
  const needle = signature instanceof RegExp ? null : String(signature)
  const start = needle ? src.indexOf(needle) : src.search(signature)
  if (start < 0) return null
  /**
   * 必须先**配平参数列表**再找函数体起点。
   * 反例（本仓真实踩到）：`function f(env: { repoRoot: string })` 的形参里有对象
   * 类型字面量 `{ ... }`，直接找第一个 `{` 会把这半个类型当成函数体，
   * 于是配平立刻在类型字面量的 `}` 处归零 → 提取出**签名 + 一半形参**，
   * 后续断言全部在残片上进行。
   */
  /**
   * 起点用 `needle.length - 1`：签名通常已含开括号（`function f(`），
   * 从签名末字符开始找 `(` 才会命中**签名自己的**参数列表。若从签名之后找，
   * 会跳过参数列表、命中函数体里的第一个 `(`（反例：`handlePoolQuestions` 体内
   * 的 `ctx` 解构后紧跟 `if (!db) return ...`，提取器会停在第一个 return 上）。
   */
  const bodyStart = findBodyBrace(src, start + Math.max(0, (needle ? needle.length : 1) - 1))
  if (bodyStart < 0) return null
  return sliceBalanced(src, bodyStart, start)
}

/**
 * 从签名末尾出发，跳过参数列表（配平圆括号），返回函数体 `{` 的下标；失败返回 -1。
 * 返回类型注解里也可能出现 `{...}`，故取**参数列表之后**的第一个 `{`。
 */
function findBodyBrace(src, from) {
  const open = src.indexOf('(', from)
  if (open < 0) return -1
  let depth = 0
  let i = open
  while (i < src.length) {
    i = skipLiteralOrComment(src, i)
    if (i < 0) return -1
    const ch = src[i]
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) {
        const brace = src.indexOf('{', i + 1)
        return brace
      }
    }
    i++
  }
  return -1
}

/**
 * 跳过字符串/模板串/注释。返回**下一个需要判定的**下标；
 * 当前字符不是这几类时原样返回 `i`。
 */
function skipLiteralOrComment(src, i) {
  const ch = src[i]
  const next = src[i + 1]
  if (ch === '/' && next === '/') { const nl = src.indexOf('\n', i); return nl < 0 ? -1 : nl + 1 }
  if (ch === '/' && next === '*') { const end = src.indexOf('*/', i + 2); return end < 0 ? -1 : end + 2 }
  if (ch === '"' || ch === "'" || ch === '`') {
    const quote = ch
    let j = i + 1
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue }
      if (src[j] === quote) return j + 1
      j++
    }
    return -1
  }
  return i
}

/** 从 `{` 起配平花括号，返回 [signatureStart, 匹配右括号] 的切片 */
function sliceBalanced(src, bodyStart, sigStart) {
  let depth = 0
  let i = bodyStart
  while (i < src.length) {
    const skipped = skipLiteralOrComment(src, i)
    if (skipped < 0) return null
    if (skipped !== i) { i = skipped; continue }
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(sigStart, i + 1)
    }
    i++
  }
  return null
}
