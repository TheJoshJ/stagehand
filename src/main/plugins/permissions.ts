import { createHash } from 'crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, normalize, relative, resolve } from 'path'
import AdmZip from 'adm-zip'
import type {
  PluginHotkeyDeclaration,
  PluginManifest,
  PluginPermission,
  PluginSettingField,
  PluginStaticPermission
} from '@shared/plugin-types'
import { normalizeAppIcon } from '../store'

const STATIC_PERMISSIONS = new Set<PluginStaticPermission>([
  'twitch:events:read',
  'twitch:chat:read',
  'twitch:chat:send',
  'twitch:stream:read',
  'twitch:stream:write',
  'twitch:mod',
  'activity:write',
  'secrets',
  'overlay',
  'hotkeys',
  'obs:read', 'obs:scenes', 'obs:audio', 'obs:outputs', 'obs:sources',
  'plugins:bus'
])

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const HOTKEY_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i
const MAX_HOTKEYS_PER_PLUGIN = 16
const FORBIDDEN_STORAGE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

export const MAX_ZIP_FILES = 1000
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
export const MAX_MANIFEST_BYTES = 512 * 1024

export function isSafeStorageKey(key: unknown): key is string {
  if (typeof key !== 'string') return false
  if (key.length === 0 || key.length > 128) return false
  if (FORBIDDEN_STORAGE_KEYS.has(key)) return false
  return true
}

export function isValidPermission(perm: unknown): perm is PluginPermission {
  if (typeof perm !== 'string') return false
  if (STATIC_PERMISSIONS.has(perm as PluginStaticPermission)) return true
  if (perm.startsWith('network:')) {
    const rawPattern = perm.slice('network:'.length)
    // Allow trailing /* wildcard on valid http(s) or ws(s) origin/prefix
    const withoutWildcard = rawPattern.endsWith('*') ? rawPattern.slice(0, -1) : rawPattern
    try {
      const parsed = new URL(withoutWildcard.endsWith('/') ? withoutWildcard : `${withoutWildcard}/`)
      if (parsed.username || parsed.password) return false
      return (
        parsed.protocol === 'https:' ||
        parsed.protocol === 'http:' ||
        parsed.protocol === 'wss:' ||
        parsed.protocol === 'ws:'
      )
    } catch {
      return false
    }
  }
  return false
}

export function hasPermission(
  granted: readonly PluginPermission[],
  required: PluginPermission
): boolean {
  return granted.includes(required)
}

/**
 * Checks whether an outbound HTTP(S) URL is permitted by the plugin's granted `network:` rules.
 * Private / loopback hosts are blocked unless a granted rule explicitly specifies that exact hostname.
 */
export function isUrlAllowedByPermissions(
  rawUrl: string,
  granted: readonly PluginPermission[]
): { allowed: boolean; reason?: string } {
  let target: URL
  try {
    target = new URL(rawUrl)
  } catch {
    return { allowed: false, reason: 'Invalid URL' }
  }

  if (
    target.protocol !== 'https:' &&
    target.protocol !== 'http:' &&
    target.protocol !== 'wss:' &&
    target.protocol !== 'ws:'
  ) {
    return { allowed: false, reason: `Protocol "${target.protocol}" is not allowed` }
  }

  if (target.username || target.password) {
    return { allowed: false, reason: 'URL credentials (userinfo) are not allowed' }
  }

  const networkPerms = granted.filter((p): p is `network:${string}` => p.startsWith('network:'))

  for (const perm of networkPerms) {
    const pattern = perm.slice('network:'.length)
    const wildcard = pattern.endsWith('*')
    const baseStr = wildcard ? pattern.slice(0, -1) : pattern

    let patternUrl: URL
    try {
      patternUrl = new URL(baseStr)
    } catch {
      continue
    }

    if (patternUrl.username || patternUrl.password) continue
    if (patternUrl.protocol !== target.protocol) continue
    if (patternUrl.hostname.toLowerCase() !== target.hostname.toLowerCase()) continue
    if ((patternUrl.port || '') !== (target.port || '')) continue

    if (wildcard) {
      const basePath = patternUrl.pathname
      if (basePath.endsWith('/')) {
        if (target.pathname.startsWith(basePath)) {
          return { allowed: true }
        }
      } else if (
        target.pathname === basePath ||
        target.pathname.startsWith(`${basePath}/`)
      ) {
        return { allowed: true }
      }
    } else {
      if (target.pathname === patternUrl.pathname && target.search === patternUrl.search) {
        return { allowed: true }
      }
    }
  }

  return {
    allowed: false,
    reason: `Network access to "${target.origin}${target.pathname}" is not granted in plugin permissions.`
  }
}

/**
 * Returns permissions present in `next` that were NOT already granted in `current`.
 * Used to pause auto-updates whenever a plugin requests new privileges.
 */
export function diffPermissions(
  current: readonly PluginPermission[],
  next: readonly PluginPermission[]
): PluginPermission[] {
  const existing = new Set(current)
  return next.filter((p) => !existing.has(p))
}

const SECRET_TOKEN_RE = /\{\{secret:([a-zA-Z0-9_-]+)\}\}/g

/**
 * Replaces `{{secret:keyName}}` placeholders inside outbound request headers
 * in the main process so secrets can be injected directly without exposing raw values to plugin JS.
 */
export function resolveSecretPlaceholders(
  headers: Record<string, string> | undefined,
  getSecret: (key: string) => string | undefined
): { headers: Record<string, string>; missingKey?: string } {
  const resolved: Record<string, string> = {}
  if (!headers) return { headers: resolved }

  for (const [k, v] of Object.entries(headers)) {
    let missingKey: string | undefined
    const replaced = String(v).replace(SECRET_TOKEN_RE, (_match, keyName: string) => {
      const secretVal = getSecret(keyName)
      if (!secretVal) {
        missingKey = keyName
        return ''
      }
      return secretVal
    })
    if (missingKey) {
      return { headers: resolved, missingKey }
    }
    resolved[k] = replaced
  }

  return { headers: resolved }
}

export function isSafeRelativePath(rel: string): boolean {
  if (typeof rel !== 'string' || !rel) return false
  if (rel.startsWith('/') || rel.startsWith('\\') || isAbsolute(rel)) return false
  if (/^[a-zA-Z]:/.test(rel) || rel.includes(':')) return false
  // Reject control chars (including null byte), quotes, angle brackets, and backticks
  if (/[\x00-\x1f\x7f"'<>`]/.test(rel)) return false
  const rawParts = rel.replace(/\\/g, '/').split('/')
  if (
    rawParts.some(
      (part) => part === '..' || WINDOWS_RESERVED_NAME_RE.test(part.trim())
    )
  ) {
    return false
  }
  const norm = normalize(rel).replace(/\\/g, '/')
  if (!norm || norm === '.' || norm.startsWith('/')) return false
  const normParts = norm.split('/')
  if (
    normParts.some(
      (part) => part === '..' || WINDOWS_RESERVED_NAME_RE.test(part.trim())
    )
  ) {
    return false
  }
  return true
}

export function validatePluginManifest(raw: unknown): {
  ok: true
  manifest: PluginManifest
} | {
  ok: false
  error: string
} {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'plugin.json must be a JSON object.' }
  }
  const obj = raw as Record<string, unknown>

  const id = typeof obj.id === 'string' ? obj.id.trim().toLowerCase() : ''
  if (!PLUGIN_ID_RE.test(id)) {
    return {
      ok: false,
      error: 'plugin.json "id" must be 2–48 lowercase letters, numbers, hyphens, or underscores.'
    }
  }

  const name = typeof obj.name === 'string' ? obj.name.trim() : ''
  if (!name) {
    return { ok: false, error: 'plugin.json is missing a "name".' }
  }

  const version = typeof obj.version === 'string' ? obj.version.trim() : ''
  if (!version) {
    return { ok: false, error: 'plugin.json is missing a "version".' }
  }

  const entry = typeof obj.entry === 'string' && obj.entry.trim() ? obj.entry.trim() : undefined
  const ui = typeof obj.ui === 'string' && obj.ui.trim() ? obj.ui.trim() : undefined
  const setupUi =
    typeof obj.setupUi === 'string' && obj.setupUi.trim() ? obj.setupUi.trim() : undefined

  if (!entry && !ui) {
    return {
      ok: false,
      error: 'plugin.json must declare at least an "entry" script or a "ui" HTML file.'
    }
  }
  if (entry && !isSafeRelativePath(entry)) {
    return { ok: false, error: 'plugin.json "entry" must be a safe relative path.' }
  }
  if (ui && !isSafeRelativePath(ui)) {
    return { ok: false, error: 'plugin.json "ui" must be a safe relative path.' }
  }
  if (setupUi && !isSafeRelativePath(setupUi)) {
    return { ok: false, error: 'plugin.json "setupUi" must be a safe relative path.' }
  }

  const rawPerms = Array.isArray(obj.permissions) ? obj.permissions : []
  const permissions: PluginPermission[] = []
  for (const p of rawPerms) {
    if (!isValidPermission(p)) {
      return { ok: false, error: `Unsupported or invalid permission in plugin.json: "${String(p)}"` }
    }
    if (!permissions.includes(p)) permissions.push(p)
  }

  const settings: PluginSettingField[] = []
  if (Array.isArray(obj.settings)) {
    for (const s of obj.settings) {
      if (!s || typeof s !== 'object') continue
      const field = s as Record<string, unknown>
      const key = typeof field.key === 'string' ? field.key.trim() : ''
      const label = typeof field.label === 'string' ? field.label.trim() : ''
      const type = field.type
      if (
        !key ||
        !label ||
        (type !== 'text' &&
          type !== 'secret' &&
          type !== 'number' &&
          type !== 'boolean' &&
          type !== 'select')
      ) {
        continue
      }
      settings.push({
        key,
        label,
        type,
        description: typeof field.description === 'string' ? field.description : undefined,
        placeholder: typeof field.placeholder === 'string' ? field.placeholder : undefined,
        default:
          typeof field.default === 'string' ||
          typeof field.default === 'number' ||
          typeof field.default === 'boolean'
            ? field.default
            : undefined,
        required: Boolean(field.required),
        options: Array.isArray(field.options)
          ? field.options
              .filter(
                (o): o is { label: string; value: string } =>
                  Boolean(o) &&
                  typeof o === 'object' &&
                  typeof (o as { label?: unknown }).label === 'string' &&
                  typeof (o as { value?: unknown }).value === 'string'
              )
              .map((o) => ({ label: o.label, value: o.value }))
          : undefined
      })
    }
  }

  const hotkeys: PluginHotkeyDeclaration[] = []
  if (Array.isArray(obj.hotkeys)) {
    const seenHotkeyIds = new Set<string>()
    for (const rawHotkey of obj.hotkeys) {
      if (hotkeys.length >= MAX_HOTKEYS_PER_PLUGIN) break
      if (!rawHotkey || typeof rawHotkey !== 'object') continue
      const hk = rawHotkey as Record<string, unknown>
      const hkId = typeof hk.id === 'string' ? hk.id.trim() : ''
      const hkLabel = typeof hk.label === 'string' ? hk.label.trim() : ''
      if (!HOTKEY_ID_RE.test(hkId) || !hkLabel) continue
      const dedupeKey = hkId.toLowerCase()
      if (seenHotkeyIds.has(dedupeKey)) continue
      seenHotkeyIds.add(dedupeKey)
      const description =
        typeof hk.description === 'string' && hk.description.trim()
          ? hk.description.trim()
          : undefined
      const defaultAccelerator =
        typeof hk.defaultAccelerator === 'string' && hk.defaultAccelerator.trim()
          ? hk.defaultAccelerator.trim()
          : undefined
      hotkeys.push({
        id: hkId,
        label: hkLabel,
        ...(description ? { description } : {}),
        ...(defaultAccelerator ? { defaultAccelerator } : {})
      })
    }
  }

  const manifest: PluginManifest = {
    id,
    name,
    version,
    description: typeof obj.description === 'string' ? obj.description.trim() : undefined,
    author: typeof obj.author === 'string' ? obj.author.trim() : undefined,
    homepage: typeof obj.homepage === 'string' ? obj.homepage.trim() : undefined,
    icon: obj.icon ? normalizeAppIcon(obj.icon) : { type: 'heroicon', name: 'PuzzlePieceIcon' },
    bannerUrl:
      typeof obj.bannerUrl === 'string' && /^https:\/\//i.test(obj.bannerUrl.trim())
        ? obj.bannerUrl.trim()
        : undefined,
    screenshots: Array.isArray(obj.screenshots)
      ? obj.screenshots
          .filter((s): s is string => typeof s === 'string' && /^https:\/\//i.test(s.trim()))
          .map((s) => s.trim())
          .slice(0, 6)
      : undefined,
    changelog: typeof obj.changelog === 'string' && obj.changelog.trim() ? obj.changelog.trim() : undefined,
    tags: Array.isArray(obj.tags)
      ? obj.tags
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .map((t) => t.trim())
          .slice(0, 6)
      : undefined,
    entry,
    ui,
    setupUi,
    permissions,
    settings: settings.length > 0 ? settings : undefined,
    hotkeys: hotkeys.length > 0 ? hotkeys : undefined
  }

  return { ok: true, manifest }
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export function inspectPluginZip(zipBuffer: Buffer): {
  ok: true
  manifest: PluginManifest
  rootPrefix: string
  sha256: string
} | {
  ok: false
  error: string
} {
  try {
    const zip = new AdmZip(zipBuffer)
    const entries = zip.getEntries()
    // Support plugin.json either at archive root or nested inside a single top-level folder
    let manifestEntry = entries.find(
      (e) => !e.isDirectory && e.entryName.replace(/\\/g, '/') === 'plugin.json'
    )
    let rootPrefix = ''
    if (!manifestEntry) {
      const nested = entries.find((e) => {
        if (e.isDirectory) return false
        const parts = e.entryName.replace(/\\/g, '/').split('/')
        return parts.length === 2 && parts[1] === 'plugin.json'
      })
      if (nested) {
        manifestEntry = nested
        rootPrefix = `${nested.entryName.replace(/\\/g, '/').split('/')[0]}/`
      }
    }

    if (!manifestEntry) {
      return { ok: false, error: 'Archive does not contain a plugin.json file.' }
    }

    const declaredSize = Number(manifestEntry.header.size ?? 0)
    if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > MAX_MANIFEST_BYTES) {
      return {
        ok: false,
        error: `plugin.json exceeds maximum allowed size (${MAX_MANIFEST_BYTES} bytes).`
      }
    }

    const manifestBuf = manifestEntry.getData()
    if (manifestBuf.length > MAX_MANIFEST_BYTES) {
      return {
        ok: false,
        error: `plugin.json exceeds maximum allowed size (${MAX_MANIFEST_BYTES} bytes).`
      }
    }

    const rawJson = JSON.parse(manifestBuf.toString('utf-8')) as unknown
    const validated = validatePluginManifest(rawJson)
    if (!validated.ok) return validated

    return {
      ok: true,
      manifest: validated.manifest,
      rootPrefix,
      sha256: sha256Hex(zipBuffer)
    }
  } catch (err) {
    return {
      ok: false,
      error: `Invalid plugin archive: ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

function isZipSymlinkEntry(entry: AdmZip.IZipEntry): boolean {
  const unixMode = (entry.header.attr >>> 16) & 0o170000
  return unixMode === 0o120000
}

/**
 * Extracts a validated plugin zip into `destDir` with strict zip-slip,
 * symlink, file-count, and uncompressed-size protections.
 */
export function extractPluginZipSafe(
  zipBuffer: Buffer,
  rootPrefix: string,
  destDir: string
): void {
  const zip = new AdmZip(zipBuffer)
  const resolvedDest = resolve(destDir)
  if (existsSync(resolvedDest)) {
    rmSync(resolvedDest, { recursive: true, force: true })
  }
  mkdirSync(resolvedDest, { recursive: true })

  try {
    let fileCount = 0
    let declaredTotalBytes = 0
    let actualTotalBytes = 0

    for (const entry of zip.getEntries()) {
      if (isZipSymlinkEntry(entry)) {
        throw new Error(`Blocked symlink entry in plugin zip: ${entry.entryName}`)
      }
      if (entry.isDirectory) continue

      let entryPath = entry.entryName.replace(/\\/g, '/')
      if (rootPrefix) {
        if (!entryPath.startsWith(rootPrefix)) continue
        entryPath = entryPath.slice(rootPrefix.length)
      }
      if (!entryPath) continue
      if (!isSafeRelativePath(entryPath)) {
        throw new Error(`Blocked unsafe path in plugin zip: ${entry.entryName}`)
      }

      fileCount += 1
      if (fileCount > MAX_ZIP_FILES) {
        throw new Error(`Plugin zip exceeds maximum file count (${MAX_ZIP_FILES}).`)
      }

      const declaredSize = Number(entry.header.size ?? 0)
      if (!Number.isFinite(declaredSize) || declaredSize < 0) {
        throw new Error(`Invalid entry size in plugin zip: ${entry.entryName}`)
      }
      declaredTotalBytes += declaredSize
      if (declaredTotalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Plugin zip exceeds maximum uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes).`
        )
      }

      const targetPath = resolve(resolvedDest, entryPath)
      const rel = relative(resolvedDest, targetPath)
      if (
        !rel ||
        rel === '..' ||
        rel.startsWith('../') ||
        rel.startsWith('..\\') ||
        isAbsolute(rel) ||
        !isSafeRelativePath(rel)
      ) {
        throw new Error(`Blocked unsafe path in plugin zip: ${entry.entryName}`)
      }

      const data = entry.getData()
      actualTotalBytes += data.byteLength
      if (actualTotalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Plugin zip exceeds maximum uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes).`
        )
      }

      const parentDir = dirname(targetPath)
      if (!existsSync(parentDir)) mkdirSync(parentDir, { recursive: true })
      writeFileSync(targetPath, data)
    }
  } catch (err) {
    try {
      if (existsSync(resolvedDest)) {
        rmSync(resolvedDest, { recursive: true, force: true })
      }
    } catch {
      // best-effort cleanup of partial extraction
    }
    throw err
  }
}
