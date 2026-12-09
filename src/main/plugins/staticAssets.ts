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
  '.avif': 'image/avif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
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

export type ByteRangeResult =
  | { ok: true; start: number; end: number }
  | { ok: false }

/**
 * Parses a single HTTP `Range` header (`bytes=<start>-<end>`, `bytes=<start>-`, or `bytes=-<suffix>`)
 * against a resource of `totalSize` bytes.
 */
export function parseByteRange(rangeHeader: string, totalSize: number): ByteRangeResult {
  if (totalSize <= 0 || typeof rangeHeader !== 'string') {
    return { ok: false }
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) {
    return { ok: false }
  }
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) {
    return { ok: false }
  }

  let start: number
  let end: number
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { ok: false }
    }
    start = Math.max(0, totalSize - suffix)
    end = totalSize - 1
  } else if (!rawEnd) {
    start = Number(rawStart)
    if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
      return { ok: false }
    }
    end = totalSize - 1
  } else {
    start = Number(rawStart)
    end = Number(rawEnd)
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return { ok: false }
    }
    end = Math.min(end, totalSize - 1)
  }

  return { ok: true, start, end }
}
