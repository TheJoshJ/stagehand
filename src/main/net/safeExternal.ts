import { shell } from 'electron'

export function parseSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 4096) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null
  }
  if (parsed.username || parsed.password) {
    return null
  }
  return parsed.toString()
}

export function openSafeExternal(rawUrl: unknown): boolean {
  const safeUrl = parseSafeExternalUrl(rawUrl)
  if (!safeUrl) return false
  void shell.openExternal(safeUrl)
  return true
}
