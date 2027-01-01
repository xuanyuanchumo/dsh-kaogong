/**
 * tests/_harness/server.mjs — 分域测试共享设施（cycle-47 测试体系重构 · 阶段 1）
 *
 * 背景：smoke.test.mjs 单文件 2581 行 / 478 断言 / 86 域组——「大单文件测试」反模式。
 * 本目录把跨域共享的设施（server 启动 / fetch 客户端 / 断言收集）抽为可导入单元，
 * 各域测试文件只 import 自己需要的设施，物理上不再互相耦合。
 *
 * 纪律（迁移期间双轨）：
 *   · 新域测试文件用本 harness（vitest 形态）；
 *   · 旧 smoke.test.mjs 保持原样直到对应域迁移完成，两者并行期间 npm run test:all 全量兜底。
 *
 * 三层隔离纪律（继承 loader.test BL-SEC-01）：
 *   · 端口段隔离：KG_TEST_PORT_BASE（默认 8495，避开宿主 8400-8404）
 *   · publishRuntime: false（不写真相信标）
 *   · prewarm: false（不与断言争抢缓存热身——cycle-14 教训⑦）
 *
 * cycle-75 BL-TEST-06 补第**四**层：**数据根隔离**。
 *   此前 harness 直接连真实用户根 `~/.dsh/kaogong/`，靠「每个测试用不同 ws 前缀」
 *   做逻辑隔离——它只防止测试之间互污，**完全不防止写进用户库**。
 *   实测后果：用户库 wrong_book 188 行里 155 行是测试残留、
 *   user_kv 135 个 ws 里 128 个是残留 → 用户错题本统计与白盒命名空间面板被污染。
 *   现默认走 `tests/_harness/sandbox.mjs` 解析出的**隔离数据根**
 *   （`~/.dsh/kaogong-test/`，用户根的兄弟目录），并保留 `KG_DATA_DIR` 覆盖通道。
 */
import { startServer } from '../../dist/server/http.js'
import { resolveTestDataRoot } from './sandbox.mjs'

/**
 * **在任何 dist 模块按数据根解析路径之前**把 KG_DATA_DIR 指向隔离根。
 *
 * 为什么必须在模块顶层跑（而不是 beforeAll）：`server/dataRoot.js` 在
 * **模块加载期**就算出 USER_DATA_ROOT/PROGRESS_DIR 常量。若等到测试体里再设 env，
 * 那些常量早已固化为真实用户根——「设了 env 但还是写用户库」的静默失败。
 * `resolveTestDataRoot()` 自身尊重已存在的 KG_DATA_DIR（CI 可覆盖）。
 */
if (!process.env.KG_DATA_DIR) process.env.KG_DATA_DIR = resolveTestDataRoot()

/** 共享 server 单例（跨域文件复用同一实例——vitest 每文件 fork，单例即文件内单例） */
let _server = null
let _base = null

/**
 * 启动（或复用）测试 server。返回 { base, port, server }。
 * @param {number} portBase 端口段起点（默认 8495）
 */
export async function getTestServer(portBase = +(process.env.KG_PORT || 8495)) {
  if (_server && _base) return { base: _base, port: new URL(_base).port, server: _server }
  const { server, port } = await startServer(portBase, { publishRuntime: false, prewarm: false })
  _server = server
  _base = `http://127.0.0.1:${port}`
  return { base: _base, port, server }
}

/** 关闭共享 server（测试文件 afterEach/afterAll 调用；幂等） */
export async function closeTestServer() {
  const http = await import('../../dist/server/http.js')
  if (_server) {
    try {
      const r = await http.shutdown(1500)
      if (r.timedOut) throw new Error('测试服务收尾超过预算: ' + JSON.stringify(r))
    } catch (e) { console.warn('[harness] close: ' + String(e)) }
  }
  _server = null
  _base = null
}

/** GET JSON（带竞态重试——git spawn/端口回收窗口，继承 smoke J 的容错语义） */
export async function J(base, u, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(base + u); return r.json() }
    catch (e) {
      if (i === tries - 1) throw e
      await new Promise(r => setTimeout(r, 300 + i * 300))
    }
  }
}

/** POST JSON */
export async function P(base, u, body) {
  const r = await fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json()
}

/**
 * 池就绪自检（cycle-41 纪律：不假设上游时序）。
 *
 * ⚠️ v9 事故修复（cycle-61）：旧实现「只要 `ready` 为 false 就 POST 全量重建」，
 * 而重建是**破坏性**的（`rebuild:true` 会清空全部 POOL_TABLES），且携带
 * `maxFiles:30 / maxPapers:30` 的**截断**参数——它会把真实的用户数据根（测试与主
 * profile 共用 `~/.dsh/kaogong`）重建成一个只含几十题、丢掉 gk-tuxing/kadian/
 * xingce-app 的残缺库。本次实测：基线测试跑完后生产库 question 从 86,534 掉到
 * 84,284、`gk-tuxing`=0、`knowledge.kind='kadian'`=0 —— 真实功能被测试破坏。
 *
 * 正解（三条，缺一不可）：
 *   ① **只要库里有题就不再重建**（不管 ready 与否——ready 是「数据质量达基线」，
 *      不是「数据在不在」；质量不足由白盒提示用户择时重建，测试无权替用户清库）；
 *   ② 只有**完全空库**（questions===0）才做小样本重建（那是首次 CI/干净环境的引导路径）；
 *   ③ 重建仍保留截断参数（空库场景下快速可用即可），但绝不在非空库上执行。
 */
export async function ensurePoolReady(base) {
  try {
    const st = await (await fetch(`${base}/api/pool/status`)).json()
    const q = st && st.stats ? Number(st.stats.questions || 0) : 0
    // ① 非空库：直接视为就绪（绝不重建——保护真实数据）
    if (q > 0) {
      if (!st.ready) console.log('[harness] 池非空但质量门未过（q=' + q + '）——测试不重建，交给白盒提示用户')
      return true
    }
    // ② 空库：小样本重建（首次引导；截断只为让测试快速可用）
    const rb = await (await fetch(`${base}/api/pool/rebuild`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'full', async: false, maxFiles: 30, maxPapers: 30 }),
    })).json()
    console.log('[harness] 空库引导重建:', rb.ok ? 'ok q=' + (rb.stats ? rb.stats.questions : '?') : 'FAIL ' + (rb.error || '').slice(0, 80))
    return !!rb.ok
  } catch (e) { console.log('[harness] 池自检跳过:', String(e).slice(0, 60)); return false }
}

/**
 * 清理测试命名空间的 progress 文件（cycle-47 阶段 2：分域文件测前自清理）。
 *
 * 背景（HIST-02 假红实证）：progress json 持久化在用户数据根，分域测试重跑时
 * 上一轮的 importedSigs 台账残留 → 补录幂等闸误判「此前已补录」→ accepted=0。
 * 旧 smoke 有全量清理段（PROJ_ 前缀），分域文件各自负责自己的 ws。
 *
 * ── cycle-78 补漏：**必须同时清库侧**（否则 v9 库优先读路径下清理是假的）──
 *   实测事故：`EXAMWB-01` 反复假红，报「交卷后错题本没有新增（135 不大于 135）」。
 *   根因不是业务代码，而是本函数**只删 JSON 不删库**：
 *   `/api/wrong` 是「库优先 + JSON 降级」（`reviewStore.readWrongBook`），
 *   上一轮写进 `wrong_book` 表的 135 行仍在 → 新一轮读到的还是旧 135 行，
 *   新交卷的错题要么被签名去重命中（不新增）、要么淹没在旧数据里。
 *   这与 cycle-21 的「progress 外置后 smoke 清理段还指包内目录」是同一类教训：
 *   **改数据位置必须同波次改所有写/读/清理路径**，库侧是 v9 新增的第二个落点。
 *
 * @param {string} ws 测试命名空间（如 PROJ_VTEST_HIST）
 */
export async function clearProgressNamespace(ws) {
  try {
    /**
     * ⚠️ 两个目录**不能混用**（本轮实证事故）：
     *   · `USER_DATA_ROOT`  = 用户数据根（库 `.kaogong.db` 在这里）
     *   · `PROGRESS_DIR_USER` = `<数据根>/progress`（只有 progress JSON，**没有库**）
     * 首次实现误把 `PROGRESS_DIR_USER` 传给 `initPoolDb`，结果在
     * `<数据根>/progress/.kaogong.db` 建出一个**空库**并把它设为「就绪」，
     * 于是同一 vitest 进程内后续所有测试读到 `questions=0`
     * （`SMOKE-PERF-05b` 检索恒空、`/api/pool/status.stats` 全零）。
     * 这类错误的形态是「传了一个长得很像的路径」——两个常量名都以 DIR 结尾、
     * 都以用户数据根为前缀，肉眼几乎不可分辨。
     * 纪律：涉及库路径时只认 `USER_DATA_ROOT`；`PROGRESS_DIR_USER` 只用于 JSON 文件。
     */
    const { USER_DATA_ROOT, PROGRESS_DIR_USER } = await import('../../dist/server/dataRoot.js')
    const fs = await import('node:fs')
    /* ── ① 库侧：按 ws 前缀删用户态表行（v9 库优先读路径的第二落点）── */
    try {
      const { initPoolDb, poolDb } = await import('../../dist/adapters/poolDb.js')
      // 必须是数据根，不是 progress 子目录；且 initPoolDb 是异步打开，未 await 时首次
      // 重跑会读到 null 并静默跳过 DELETE，导致 EXAMWB-01 等旧错题残留（已复现）。
      const opened = await initPoolDb(USER_DATA_ROOT)
      const db = poolDb()
      if (opened && db) {
        /**
         * 用 `ws LIKE ?` 前缀匹配而非等值：测试命名空间常带 `_SUFFIX` 变体
         * （EXAMWB / EXAMWB_UNANS / EXAMWB_RIGHT / EXAMWB_DEDUP），
         * 清理主 ws 时应连带清掉它的所有变体，否则各测试互相污染。
         */
        const like = ws + '%'
        for (const tb of ['wrong_book', 'user_kv', 'study_event', 'import_batch', 'import_item', 'practice_session']) {
          try { db.prepare(`DELETE FROM ${tb} WHERE ws LIKE ?`).run(like) } catch { /* 表不存在跳过 */ }
        }
      }
    } catch { /* 库不可用：JSON 清理仍有意义，继续 */ }
    /* ── ② JSON 侧：删同名/同前缀 progress 文件 ── */
    const dir = PROGRESS_DIR_USER
    if (!fs.existsSync(dir)) return 0
    let removed = 0
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(ws)) { fs.rmSync(dir + '/' + f); removed++ }
    }
    return removed
  } catch (e) { console.log('[harness] 清理跳过:', String(e).slice(0, 60)); return 0 }
}

/**
 * 便捷聚合：一次拿到「server + base + J/P 域内包装 + ws 清理」全套。
 * 分域文件的最短启动样板：
 *   const h = await setupDomain({ ws: 'PROJ_X' })
 *   // h.base / h.J('/api/...') / h.JW('/api/...') / h.PW('/api/...', body)
 *   // 测试结束：await h.close()
 */
export async function setupDomain({ ws, portBase } = {}) {
  if (ws) await clearProgressNamespace(ws)
  const { base, server } = await getTestServer(portBase)
  const withWs = (u) => u + (u.includes('?') ? '&' : '?') + 'ws=' + encodeURIComponent(ws)
  return {
    base,
    server,
    ws,
    /** GET JSON（相对路径，自动拼 base；不含 ws——由调用方按需拼） */
    J: (u) => J(base, u),
    /** POST JSON（相对路径） */
    P: (u, body) => P(base, u, body),
    /** 带 ws 的 GET（u 内可含 '?a=b'，自动接 &ws=） */
    JW: (u) => J(base, withWs(u)),
    /** 带 ws 的 POST */
    PW: (u, body) => P(base, withWs(u), body),
    close: async () => {
      await closeTestServer()
    },
  }
}
