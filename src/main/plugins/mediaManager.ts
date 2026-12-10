import { randomBytes } from 'crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync
} from 'fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'path'
import type { StagehandMediaAsset, StagehandMediaKind } from '@shared/plugin-types'
import { writeFileAtomicSync } from '../fsAtomic'
import { MIME_TYPES } from './staticAssets'

export const MAX_MEDIA_FILE_BYTES = 25 * 1024 * 1024
export const MAX_PLUGIN_MEDIA_BYTES = 200 * 1024 * 1024
export const MAX_PLUGIN_MEDIA_FILES = 100

export const MEDIA_ASSET_ID_RE = /^m_[a-f0-9]{12}\.[a-z0-9]{2,5}$/
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const INDEX_FILENAME = '_index.json'
const MAX_DISPLAY_NAME_LENGTH = 200

export const MEDIA_EXTENSIONS_BY_KIND: Record<StagehandMediaKind, readonly string[]> = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif'],
  audio: ['.mp3', '.wav', '.ogg', '.m4a'],
  video: ['.webm', '.mp4']
}

const EXT_TO_KIND = new Map<string, StagehandMediaKind>()
for (const [kind, exts] of Object.entries(MEDIA_EXTENSIONS_BY_KIND) as Array<
  [StagehandMediaKind, readonly string[]]
>) {
  for (const ext of exts) {
    EXT_TO_KIND.set(ext, kind)
  }
}

export interface MediaIndexEntry {
  id: string
  name: string
  kind: StagehandMediaKind
  mime: string
  sizeBytes: number
  createdAt: number
}

export interface PluginMediaLimits {
  maxFileBytes?: number
  maxPluginBytes?: number
  maxPluginFiles?: number
}

export function isValidMediaAssetId(id: unknown): id is string {
  return typeof id === 'string' && MEDIA_ASSET_ID_RE.test(id)
}

export function getMediaKindForExtension(ext: string): StagehandMediaKind | null {
  return EXT_TO_KIND.get(ext.toLowerCase()) ?? null
}

const HEADER_PROBE_BYTES = 1024
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])

function readFileHeaderBytes(filePath: string, maxBytes = HEADER_PROBE_BYTES): Buffer {
  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    closeSync(fd)
  }
}

export function matchesMediaMagicBytes(ext: string, header: Buffer): boolean {
  const lower = ext.toLowerCase()
  if (header.length === 0) return false

  switch (lower) {
    case '.png':
      return header.length >= 8 && header.subarray(0, 8).equals(PNG_MAGIC)
    case '.jpg':
    case '.jpeg':
      return header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
    case '.gif': {
      if (header.length < 6) return false
      const sig = header.subarray(0, 6).toString('ascii')
      return sig === 'GIF87a' || sig === 'GIF89a'
    }
    case '.webp':
      return (
        header.length >= 12 &&
        header.subarray(0, 4).toString('ascii') === 'RIFF' &&
        header.subarray(8, 12).toString('ascii') === 'WEBP'
      )
    case '.avif': {
      if (header.length < 12 || header.subarray(4, 8).toString('ascii') !== 'ftyp') {
        return false
      }
      const brandRegion = header.subarray(8, Math.min(header.length, 64)).toString('ascii')
      return /avif|avis|mif1|msf1/.test(brandRegion)
    }
    case '.svg': {
      if (header.includes(0x00)) return false
      let text = header.toString('utf-8')
      if (text.startsWith('\uFEFF')) text = text.slice(1)
      text = text.trimStart()
      // Strip leading XML comments
      while (text.startsWith('<!--')) {
        const endIdx = text.indexOf('-->')
        if (endIdx === -1) return false
        text = text.slice(endIdx + 3).trimStart()
      }
      return /^(?:<svg(?=[\s>/])|<\?xml(?=[\s?]))/i.test(text)
    }
    case '.mp3': {
      if (header.length >= 3 && header.subarray(0, 3).toString('ascii') === 'ID3') {
        return true
      }
      // MPEG audio frame sync (e.g. 0xFF 0xFB, 0xFF 0xF3, 0xFF 0xF2, 0xFF 0xFA)
      return header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0
    }
    case '.wav':
      return (
        header.length >= 12 &&
        header.subarray(0, 4).toString('ascii') === 'RIFF' &&
        header.subarray(8, 12).toString('ascii') === 'WAVE'
      )
    case '.ogg':
      return header.length >= 4 && header.subarray(0, 4).toString('ascii') === 'OggS'
    case '.m4a':
    case '.mp4':
      return header.length >= 12 && header.subarray(4, 8).toString('ascii') === 'ftyp'
    case '.webm':
      return header.length >= 4 && header.subarray(0, 4).equals(WEBM_MAGIC)
    default:
      return false
  }
}

function normalizePluginId(pluginId: string): string {
  if (typeof pluginId !== 'string') {
    throw new Error('Invalid plugin ID.')
  }
  const normalized = pluginId.trim().toLowerCase()
  if (!PLUGIN_ID_RE.test(normalized)) {
    throw new Error(`Invalid plugin ID: "${pluginId}".`)
  }
  return normalized
}

function formatAsset(
  pluginId: string,
  entry: MediaIndexEntry,
  overlayBaseUrl: string | null
): StagehandMediaAsset {
  const cleanOverlayBase = overlayBaseUrl ? overlayBaseUrl.replace(/\/+$/, '') : null
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    mime: entry.mime,
    sizeBytes: entry.sizeBytes,
    createdAt: entry.createdAt,
    panelUrl: `stagehand-plugin://${pluginId}/__media__/${entry.id}`,
    overlayUrl: cleanOverlayBase ? `${cleanOverlayBase}/media/${entry.id}` : null
  }
}

function isValidIndexEntry(id: string, raw: unknown): raw is MediaIndexEntry {
  if (!isValidMediaAssetId(id)) return false
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  if (obj.id !== id) return false
  if (typeof obj.name !== 'string' || !obj.name) return false
  if (obj.kind !== 'image' && obj.kind !== 'audio' && obj.kind !== 'video') return false
  if (typeof obj.mime !== 'string' || !obj.mime) return false
  if (typeof obj.sizeBytes !== 'number' || !Number.isFinite(obj.sizeBytes) || obj.sizeBytes < 0) {
    return false
  }
  if (typeof obj.createdAt !== 'number' || !Number.isFinite(obj.createdAt)) {
    return false
  }
  return true
}

export class PluginMediaManager {
  private readonly resolvedBaseDir: string
  private readonly maxFileBytes: number
  private readonly maxPluginBytes: number
  private readonly maxPluginFiles: number

  constructor(baseDir: string, limits?: PluginMediaLimits) {
    this.resolvedBaseDir = resolve(baseDir)
    this.maxFileBytes = limits?.maxFileBytes ?? MAX_MEDIA_FILE_BYTES
    this.maxPluginBytes = limits?.maxPluginBytes ?? MAX_PLUGIN_MEDIA_BYTES
    this.maxPluginFiles = limits?.maxPluginFiles ?? MAX_PLUGIN_MEDIA_FILES
  }

  getMediaDir(pluginId: string): string {
    const normalized = normalizePluginId(pluginId)
    const dir = resolve(this.resolvedBaseDir, normalized)
    const rel = relative(this.resolvedBaseDir, dir)
    if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
      throw new Error(`Invalid plugin media directory for "${pluginId}".`)
    }
    return dir
  }

  importFiles(
    pluginId: string,
    filePaths: string[],
    overlayBaseUrl: string | null
  ): StagehandMediaAsset[] {
    const normalized = normalizePluginId(pluginId)
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return []
    }

    const dir = this.getMediaDir(normalized)
    const { index, pruned } = this.loadIndex(dir)

    const existingEntries = Object.values(index)
    let currentCount = existingEntries.length
    let currentTotalBytes = existingEntries.reduce((sum, entry) => sum + entry.sizeBytes, 0)
    let nextCreatedAt = existingEntries.reduce(
      (maxTs, entry) => Math.max(maxTs, entry.createdAt),
      0
    )

    interface ValidatedSource {
      realPath: string
      name: string
      ext: string
      kind: StagehandMediaKind
      mime: string
      sizeBytes: number
    }

    const validated: ValidatedSource[] = []

    for (const rawPath of filePaths) {
      if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
        throw new Error('Invalid media file path.')
      }

      let realPath: string
      let stat: ReturnType<typeof statSync>
      try {
        realPath = realpathSync(rawPath)
        stat = statSync(realPath)
      } catch {
        throw new Error(`Media file does not exist or cannot be read: "${basename(rawPath)}".`)
      }

      if (!stat.isFile()) {
        throw new Error(`Selected path is not a regular file: "${basename(rawPath)}".`)
      }

      const ext = extname(realPath).toLowerCase()
      const kind = getMediaKindForExtension(ext)
      const mime = MIME_TYPES[ext]
      if (!kind || !mime) {
        throw new Error(
          `Unsupported media file type "${ext || '(none)'}" for "${basename(rawPath)}".`
        )
      }

      const sizeBytes = stat.size
      if (sizeBytes > this.maxFileBytes) {
        const limitMb = Math.round((this.maxFileBytes / (1024 * 1024)) * 10) / 10
        throw new Error(
          `Media file "${basename(rawPath)}" exceeds the ${limitMb} MB per-file limit.`
        )
      }

      let header: Buffer
      try {
        header = readFileHeaderBytes(realPath)
      } catch {
        throw new Error(`Media file cannot be read: "${basename(rawPath)}".`)
      }
      if (!matchesMediaMagicBytes(ext, header)) {
        throw new Error(
          `Media file "${basename(rawPath)}" contents do not match expected ${ext} format.`
        )
      }

      if (currentCount + 1 > this.maxPluginFiles) {
        throw new Error(
          `Plugin media library cannot exceed ${this.maxPluginFiles} files.`
        )
      }

      if (currentTotalBytes + sizeBytes > this.maxPluginBytes) {
        const limitMb = Math.round((this.maxPluginBytes / (1024 * 1024)) * 10) / 10
        throw new Error(
          `Plugin media library exceeds the ${limitMb} MB total storage limit.`
        )
      }

      currentCount += 1
      currentTotalBytes += sizeBytes

      const displayName = basename(rawPath).trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || `media${ext}`
      validated.push({
        realPath,
        name: displayName,
        ext,
        kind,
        mime,
        sizeBytes
      })
    }

    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }

    const copiedFiles: string[] = []
    const addedEntries: MediaIndexEntry[] = []

    try {
      const now = Date.now()
      nextCreatedAt = Math.max(now, nextCreatedAt + 1)

      for (const item of validated) {
        let id = this.generateAssetId(item.ext)
        while (index[id] || existsSync(join(dir, id))) {
          id = this.generateAssetId(item.ext)
        }
        const destPath = join(dir, id)
        copyFileSync(item.realPath, destPath)
        copiedFiles.push(destPath)

        const entry: MediaIndexEntry = {
          id,
          name: item.name,
          kind: item.kind,
          mime: item.mime,
          sizeBytes: item.sizeBytes,
          createdAt: nextCreatedAt
        }
        nextCreatedAt += 1
        index[id] = entry
        addedEntries.push(entry)
      }

      this.writeIndexAtomic(dir, index)
    } catch (err) {
      for (const copiedPath of copiedFiles) {
        try {
          if (existsSync(copiedPath)) {
            rmSync(copiedPath, { force: true })
          }
        } catch {
          // best-effort rollback
        }
      }
      if (pruned && existsSync(dir)) {
        try {
          // Restore pruned clean index if any existed
          for (const added of addedEntries) {
            delete index[added.id]
          }
          this.writeIndexAtomic(dir, index)
        } catch {
          // ignore
        }
      }
      throw err
    }

    return addedEntries.map((entry) => formatAsset(normalized, entry, overlayBaseUrl))
  }

  list(pluginId: string, overlayBaseUrl: string | null): StagehandMediaAsset[] {
    const normalized = normalizePluginId(pluginId)
    const dir = this.getMediaDir(normalized)
    if (!existsSync(dir)) {
      return []
    }

    const { index, pruned } = this.loadIndex(dir)
    if (pruned) {
      this.writeIndexAtomic(dir, index)
    }

    return Object.values(index)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((entry) => formatAsset(normalized, entry, overlayBaseUrl))
  }

  delete(pluginId: string, assetId: string): boolean {
    const normalized = normalizePluginId(pluginId)
    if (!isValidMediaAssetId(assetId)) {
      throw new Error('Invalid media asset ID.')
    }

    const dir = this.getMediaDir(normalized)
    if (!existsSync(dir)) {
      return false
    }

    const { index, pruned } = this.loadIndex(dir)
    const existedInIndex = Boolean(index[assetId])
    if (existedInIndex) {
      delete index[assetId]
    }

    const filePath = join(dir, assetId)
    let existedOnDisk = false
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true })
      existedOnDisk = true
    }

    if (existedInIndex || pruned) {
      this.writeIndexAtomic(dir, index)
    }

    return existedInIndex || existedOnDisk
  }

  clearPlugin(pluginId: string): void {
    const normalized = normalizePluginId(pluginId)
    const dir = this.getMediaDir(normalized)
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  private generateAssetId(ext: string): string {
    return `m_${randomBytes(6).toString('hex')}${ext}`
  }

  private loadIndex(dir: string): { index: Record<string, MediaIndexEntry>; pruned: boolean } {
    const out = Object.create(null) as Record<string, MediaIndexEntry>
    const indexPath = join(dir, INDEX_FILENAME)
    if (!existsSync(indexPath)) {
      return { index: out, pruned: false }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(indexPath, 'utf-8')) as unknown
    } catch {
      return { index: out, pruned: true }
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { index: out, pruned: true }
    }

    let pruned = false
    for (const [id, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isValidIndexEntry(id, rawEntry)) {
        pruned = true
        continue
      }
      const assetPath = join(dir, id)
      let isFile = false
      try {
        isFile = existsSync(assetPath) && statSync(assetPath).isFile()
      } catch {
        isFile = false
      }
      if (!isFile) {
        pruned = true
        continue
      }
      out[id] = rawEntry
    }

    return { index: out, pruned }
  }

  private writeIndexAtomic(dir: string, index: Record<string, MediaIndexEntry>): void {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    const indexPath = join(dir, INDEX_FILENAME)
    writeFileAtomicSync(indexPath, JSON.stringify(index, null, 2), 'utf-8')
  }
}
