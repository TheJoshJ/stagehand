import { existsSync, realpathSync, statSync } from 'fs'
import { extname, isAbsolute, relative, resolve } from 'path'

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon'
}

function escapesRoot(rel: string): boolean {
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)
}

export type SafeFilePathResult =
  | { ok: true; filePath: string; mime: string }
  | { ok: false; status: 403 | 404 }

/**
 * Resolves `relPath` under `rootDir` with both lexical path-traversal protection
 * and `realpathSync` symlink containment.
 */
export function resolveSafeFilePath(rootDir: string, relPath: string): SafeFilePathResult {
  if (typeof relPath !== 'string' || relPath.includes('\0')) {
    return { ok: false, status: 403 }
  }

  const resolvedRoot = resolve(rootDir)
  const targetFile = resolve(resolvedRoot, relPath)
  const lexicalRel = relative(resolvedRoot, targetFile)
  if (escapesRoot(lexicalRel)) {
    return { ok: false, status: 403 }
  }

  if (!existsSync(resolvedRoot) || !existsSync(targetFile)) {
    return { ok: false, status: 404 }
  }

  let isFile = false
  try {
    isFile = statSync(targetFile).isFile()
  } catch {
    return { ok: false, status: 404 }
  }
  if (!isFile) {
    return { ok: false, status: 404 }
  }

  let realRoot: string
  let realTarget: string
  try {
    realRoot = realpathSync(resolvedRoot)
    realTarget = realpathSync(targetFile)
  } catch {
    return { ok: false, status: 404 }
  }

  const realRel = relative(realRoot, realTarget)
  if (!realRel || escapesRoot(realRel)) {
    return { ok: false, status: 403 }
  }

  const ext = extname(realTarget).toLowerCase()
  const mime = MIME_TYPES[ext] ?? 'application/octet-stream'
  return { ok: true, filePath: realTarget, mime }
}
