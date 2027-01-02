/**
 * adapters/naoku.ts —— GongkaoNaoku 深度标注题库的**摄入前置**适配（BL-SPLIT-03 收敛后）。
 *
 * 职责：
 *   ① `ensureNaokuDb(repoRoot, dataDir)`：把上游 `GongkaoNaoku/kaogong.db.part-*`
 *      分片（或已合并单文件 `kaogong.db`）合并到本地 `data/.naoku.db`，返回可读路径。
 *      统一池摄入（`poolSourceImpls.ingestNaokuSource`）需要这个投影库存在——投影库
 *      **只由本函数产生**，并且需要能识别上游分片更新与半写损坏。
 *   ② `naokuSourceFingerprint(repoRoot, dataDir)`：与投影内容对应的增量指纹单一来源。
 *   ③ `resetNaoku()`：幂等重置（保留导出兼容宿主 cleanup 契约；本模块不持连接）。
 *
 * 载体隔离：只写本地 `dataDir/.naoku.db` 与同目录 sidecar，**绝不写上游仓库**。
 * 原子写：先写独立临时文件、fsync 后 rename，禁止把半截分片留在正式投影路径。
 * 旧投影兼容：sidecar 缺失时若目标仍是合法 SQLite 且上游分片未变化，首次重建一次
 * 建立 sidecar；目标损坏或上游变化时不得复用旧文件。
 */
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync, writeSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'

const PROJECTION_NAME = '.naoku.db'
const PROJECTION_META = '.naoku.db.source.json'
const SQLITE_HEADER = 'SQLite format 3\0'

interface ProjectionMeta {
  version: number
  sourceFingerprint: string
  byteSize: number
}

function listParts(srcDir: string): string[] {
  try {
    return readdirSync(srcDir)
      .filter(f => /^kaogong\.db\.part-\d+$/.test(f))
      .sort((a, b) => {
        const an = Number(a.slice(a.lastIndexOf('-') + 1))
        const bn = Number(b.slice(b.lastIndexOf('-') + 1))
        return an - bn || a.localeCompare(b)
      })
  } catch { return [] }
}

/** 流式同步内容哈希（分块，避免把 150MB 一次性读入）；只在 worker 的指纹路径调用。 */
function fileSignature(path: string): string {
  const h = createHash('sha256')
  let fd = -1
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.allocUnsafe(1024 * 1024)
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      h.update(n === buf.length ? buf : buf.subarray(0, n))
    }
    return h.digest('hex')
  } finally { try { if (fd >= 0) closeSync(fd) } catch { /* 已关闭 */ } }
}

function partsSignature(srcDir: string, parts: string[]): string {
  const h = createHash('sha256')
  for (const name of parts) {
    const st = statSync(join(srcDir, name))
    h.update(name); h.update('\0'); h.update(String(st.size)); h.update('\0'); h.update(String(st.mtimeMs)); h.update('\n')
  }
  return h.digest('hex')
}

function sqliteHeaderValid(path: string): boolean {
  let fd = -1
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.alloc(16)
    const n = readSync(fd, buf, 0, 16, 0)
    return n === 16 && buf.toString('utf8') === SQLITE_HEADER
  } catch { return false }
  finally { try { if (fd >= 0) closeSync(fd) } catch { /* 已关闭 */ } }
}

function readProjectionMeta(dataDir: string): ProjectionMeta | null {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, PROJECTION_META), 'utf8'))
    if (!raw || raw.version !== 1 || typeof raw.sourceFingerprint !== 'string' || !raw.sourceFingerprint) return null
    return { version: 1, sourceFingerprint: raw.sourceFingerprint, byteSize: Number(raw.byteSize || 0) }
  } catch { return null }
}

/**
 * 当前上游内容的稳定指纹（只读、不触发投影写入）。
 * 上游由 parts/单文件组成时按真实输入计算；用户只有旧 `.naoku.db` 时退回到它的
 * 大小与 mtime（非空，可驱动首次迁移）。空串只表示“没有可识别输入”，调用方不得跳过重建。
 */
export function naokuSourceFingerprint(repoRoot: any, dataDir: any): string {
  const srcDir = join(String(repoRoot || ''), 'GongkaoNaoku')
  const parts = listParts(srcDir)
  if (parts.length) {
    try { return 'parts:' + partsSignature(srcDir, parts) } catch { return '' }
  }
  const single = join(srcDir, 'kaogong.db')
  if (existsSync(single)) {
    try { return 'single:' + fileSignature(single) } catch { return '' }
  }
  const local = join(String(dataDir || ''), PROJECTION_NAME)
  if (existsSync(local)) {
    try { return 'local:' + fileSignature(local) } catch { return '' }
  }
  return ''
}

function atomicWriteProjection(target: string, parts: string[], srcDir: string): boolean {
  const dataDir = dirname(target)
  const tmp = join(dataDir, `.naoku.db.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  let fd = -1
  try {
    fd = openSync(tmp, 'wx')
    for (const name of parts) {
      const chunk = readFileSync(join(srcDir, name))
      let offset = 0
      while (offset < chunk.length) offset += writeSync(fd, chunk, offset, chunk.length - offset)
    }
    fsyncSync(fd)
    closeSync(fd); fd = -1
    if (!sqliteHeaderValid(tmp)) throw new Error('合并结果不是合法 SQLite 数据库')
    renameSync(tmp, target)
    return true
  } catch {
    try { if (fd >= 0) closeSync(fd) } catch { /* 已关闭 */ }
    try { rmSync(tmp, { force: true }) } catch { /* 清理失败不掩盖原错误 */ }
    return false
  }
}

/**
 * 合并分片到本地投影；命中 sidecar 且输入未变时复用，输入变化/损坏则原子重建。
 * @returns 可读的 SQLite 路径；上游或无有效旧投影时返回 null（调用方如实报失败）。
 */
export function ensureNaokuDb(repoRoot: any, dataDir: any): any {
  const dir = String(dataDir || '')
  const srcDir = join(String(repoRoot || ''), 'GongkaoNaoku')
  const target = join(dir, PROJECTION_NAME)
  const parts = listParts(srcDir)

  if (!parts.length) {
    const single = join(srcDir, 'kaogong.db')
    if (existsSync(single)) return sqliteHeaderValid(single) ? single : null
    // 旧安装可能只留下本地投影（tag/上游已移除）；合法才复用，损坏如实失败。
    return existsSync(target) && sqliteHeaderValid(target) ? target : null
  }

  let signature = ''
  try { signature = partsSignature(srcDir, parts) } catch { return null }
  const meta = readProjectionMeta(dir)
  if (existsSync(target) && sqliteHeaderValid(target) && meta) {
    try {
      if (meta.sourceFingerprint === signature && Number(meta.byteSize) === statSync(target).size) return target
    } catch { /* 目标消失则继续重建 */ }
  }

  try { mkdirSync(dir, { recursive: true }) } catch { return null }
  if (!atomicWriteProjection(target, parts, srcDir)) return null
  try {
    const size = statSync(target).size
    const metaTmp = join(dir, `.naoku.db.source.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    writeFileSync(metaTmp, JSON.stringify({ version: 1, sourceFingerprint: signature, byteSize: size } satisfies ProjectionMeta))
    renameSync(metaTmp, join(dir, PROJECTION_META))
  } catch { /* sidecar 写失败只导致下次重建，投影本身已校验并可用 */ }
  return target
}

/** 幂等重置（保留宿主 cleanup 契约；本模块不持有连接）。 */
export function resetNaoku() { /* 无连接可关；幂等空操作 */ }
