/**
 * 文档门禁的「受检文件清单」——单一事实源（BL-DOC-01）
 *
 * check-facts.mjs 定义「校验哪些文件的哪些事实」，pre-commit 决定「哪些文件变更要触发」。
 * 两者 import 同一常量，杜绝「check-facts 声明校验、pre-commit 却跳过」的假门禁。
 *
 * ★ 2026-11-20 反模式清理：断言数（smoke/render 通过数）已从受检事实中移除。
 *   它是自我声明、可被随手改数字绕过，且不等于测试质量。测试质量只由 test:all 退出码保证。
 *
 * ★ 2026-12-20 BL-DOC-06：补 views / repos 两类。此前它们只存在于 facts.json 而无规则消费，
 *   导致 `README.md` / `docs/agents/README.md` 的「17 个视图」（真值 16）长期绿。
 *   教训：**数字在受检文件里 ≠ 数字在受检规则里**——两类都必须覆盖。
 */
export const DOC_FILES = {
  /**
   * 只收「声明**当前**规模」的文档。
   *
   * ⚠️ TESTING.md / ARCHITECTURE.md / CONVENTIONS.md 刻意**不在**此列：它们含大量
   * **历史叙述**（「当时只点 3 个视图」「1.7.2 版 14 视图」「与其它 15 仓库同一链路」）——
   * 这些数字在各自语境里是**正确**的（15 是「除自己以外的仓库数」）。
   * 把它们纳入会制造假阳性，而假阳性会训练人忽略门禁（比没有门禁更糟）。
   * 口径与 check-facts 原有注释一致：只匹配「当前事实声明」，不误伤历史写法。
   */
  endpoints: ['README.md', 'docs/agents/README.md', 'docs/agents/ROADMAP.md'],
  tools: ['README.md', 'docs/agents/README.md'],
  views: ['README.md', 'docs/agents/README.md'],
  repos: ['README.md', 'docs/agents/README.md'],
  /**
   * ── BL-DOC-09：语料规模（题量 / 卷数 / 关系边）──
   *
   * 只收 **README.md**——它是唯一对外声明「当前规模」的面向用户文档。
   *
   * ⚠️ 刻意不含 `docs/agents/README.md`：那份是**开发者索引**，
   * 里面若提到题量通常是历史叙述（「v1.34 时 86,454 题」）。
   * 也不含 `docs/research/**`：研究文档记录的是**写作时刻**的实测值，
   * 那是史料而非当前声明，纳入必然制造假阳性。
   *
   * 数值本身由 `sync-readme-facts.mjs` 从 facts.json 渲染进受管区，
   * 本清单的作用是让 `check-facts` 也能**独立复核**手写处（受管区之外）没写错。
   */
  corpus: ['README.md'],
}

/** 所有受检文档的扁平集合（pre-commit 用） */
export const WATCHED_DOCS = new Set(Object.values(DOC_FILES).flat())
