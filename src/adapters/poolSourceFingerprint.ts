/**
 * adapters/poolSourceFingerprint.ts —— 默认源目录树指纹（只读，供增量重建判定）
 *
 * ── 为什么不是「根目录 mtime」 ──
 *   Windows/NTFS 与部分文件系统上，原地覆写已有子文件（git pull/同步盘/编辑器保存）
 *   不会刷新父目录 mtime；若指纹只看源根目录 mtime，增量重建会跳过已变化的数据源。
 *   这里递归遍历目录树：数据/文本文件记录相对路径+大小+mtime，媒体文件仅记录路径集合
 *   （媒体按路径由服务端直读，不做重灌；保留路径用于发现增删改名）。
 *   跳过 .git 与符号链接，避免仓库元数据/链接目标漂移把内容指纹搅动。
 *
 * ── 性能边界 ──
 *   只 stat 非媒体文件（在 4 万文件/12 万文件含大量图片的真实源上实测约 0.4–0.9s，
 *   且只在受管摄入 worker 内调用，不占主线程；源可覆盖此默认实现，如 naoku 走内容哈希）。
 *   读目录失败返回空串 → 上层保守重跑源，绝不把「不可判定」当「未变化」。
 */
import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

const MEDIA_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.jfif',
  '.pdf', '.zip', '.7z', '.rar', '.gz', '.tar', '.mp3', '.mp4', '.wav', '.woff', '.woff2',
])

/**
 * 计算源目录 `repoRoot/sourceId` 的稳定树指纹。
 * 返回 `tree-v1:<sha256 前 24 位>`；目录不存在或读取失败时抛出，由 `fingerprintOf` 收敛为空串。
 */
export function defaultSourceFingerprint(repoRoot: string, sourceId: string): string {
  const root = join(String(repoRoot || ''), String(sourceId || ''))
  const h = createHash('sha256')
  let files = 0, dirs = 0
  const visit = (dir: string, rel: string): void => {
    const ents = readdirSync(dir, { withFileTypes: true })
      .filter((e: any) => e.name !== '.git' && !e.isSymbolicLink())
      .sort((a: any, b: any) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    dirs++
    h.update('D|' + rel + '|' + ents.length + '\n')
    for (const e of ents as any[]) {
      const childRel = rel ? rel + '/' + e.name : e.name
      const full = join(dir, e.name)
      if (e.isDirectory()) { visit(full, childRel); continue }
      if (!e.isFile()) continue
      files++
      if (MEDIA_EXT.has(extname(e.name).toLowerCase())) { h.update('M|' + childRel + '\n'); continue }
      const st = statSync(full)
      h.update('F|' + childRel + '|' + st.size + '|' + st.mtimeMs + '\n')
    }
  }
  visit(root, '')
  return 'tree-v1:' + h.digest('hex').slice(0, 24) + ':' + files + ':' + dirs
}
