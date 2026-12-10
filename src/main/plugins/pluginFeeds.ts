import type { PluginFeedEntry, PluginPermission } from '@shared/plugin-types'
import {
  assertPublicDnsResolution,
  fetchWithSafeRedirects,
  isPrivateOrLocalHost
} from '../net/urlGuard'
import { normalizeAppIcon } from '../store'

export const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024
export const MAX_FEED_JSON_BYTES = 5 * 1024 * 1024

export function validateRemoteHttpsUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Invalid URL.')
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Remote plugin URLs must use https:// (got "${parsed.protocol}").`)
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error(`Blocked private or local host: ${parsed.hostname}`)
  }
  return parsed
}

export async function assertSafeRemoteHttpsUrl(rawUrl: string): Promise<URL> {
  const parsed = validateRemoteHttpsUrl(rawUrl)
  await assertPublicDnsResolution(parsed.hostname)
  return parsed
}

async function validateHttpsHop(url: URL): Promise<void> {
  if (url.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTPS URL: ${url.protocol}`)
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    throw new Error(`Blocked private or local host: ${url.hostname}`)
  }
  await assertPublicDnsResolution(url.hostname)
}

function isSafeHttpsDisplayUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  try {
    validateRemoteHttpsUrl(raw.trim())
    return true
  } catch {
    return false
  }
}

async function readResponseBufferCapped(
  response: Response,
  maxBytes: number,
  limitErrorMessage: string
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {}
      throw new Error(limitErrorMessage)
    }
  }

  if (!response.body) {
    const arrayBuf = await response.arrayBuffer()
    if (arrayBuf.byteLength > maxBytes) {
      throw new Error(limitErrorMessage)
    }
    return Buffer.from(arrayBuf)
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel()
        } catch {}
        throw new Error(limitErrorMessage)
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks, totalBytes)
}

export function normalizeGithubRepo(raw: string): string | null {
  const trimmed = raw.trim().replace(/\.git$/i, '').replace(/\/+$/, '')
  const urlMatch = /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)$/i.exec(trimmed)
  if (urlMatch) return urlMatch[1]
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(trimmed)) return trimmed
  return null
}

export async function probeFeedUrl(url: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const { response } = await fetchWithSafeRedirects(url, {
      method: 'HEAD',
      signal: controller.signal,
      validateUrl: validateHttpsHop
    })
    try {
      await response.body?.cancel()
    } catch {}
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `raw.githubusercontent.com` is fronted by Fastly with a ~5-minute cache.
 * For GitHub raw URLs, prefer the GitHub Contents API (`application/vnd.github.raw+json`)
 * which reflects new commits immediately, falling back to the raw URL on rate-limit/error.
 */
export async function fetchFeedJsonText(url: string, signal: AbortSignal): Promise<string> {
  const parsedUrl = await assertSafeRemoteHttpsUrl(url)

  if (parsedUrl.hostname.toLowerCase() === 'raw.githubusercontent.com' && !parsedUrl.port) {
    const rawSegments = parsedUrl.pathname.split('/').filter((s) => s.length > 0)
    if (rawSegments.length >= 4) {
      let decodedSegments: string[] | null = null
      try {
        decodedSegments = rawSegments.map((seg) => decodeURIComponent(seg))
      } catch {
        decodedSegments = null
      }
      if (
        decodedSegments &&
        decodedSegments.every((seg) => seg !== '.' && seg !== '..')
      ) {
        const [owner, repo, ref, ...fileSegments] = decodedSegments
        const encodedPath = fileSegments.map((seg) => encodeURIComponent(seg)).join('/')
        try {
          const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`
          const { response: apiRes } = await fetchWithSafeRedirects(apiUrl, {
            signal,
            headers: {
              Accept: 'application/vnd.github.raw+json',
              'User-Agent': 'Stagehand-PluginHost'
            },
            validateUrl: validateHttpsHop
          })
          if (apiRes.ok) {
            const buf = await readResponseBufferCapped(
              apiRes,
              MAX_FEED_JSON_BYTES,
              'Plugin feed JSON exceeds 5 MB safety limit.'
            )
            return buf.toString('utf-8')
          }
          try {
            await apiRes.body?.cancel()
          } catch {}
        } catch {
          // Fall through to direct raw URL
        }
      }
    }
  }

  const bustUrl = new URL(parsedUrl.toString())
  bustUrl.searchParams.set('_t', String(Date.now()))
  const { response: res } = await fetchWithSafeRedirects(bustUrl.toString(), {
    signal,
    headers: { 'Cache-Control': 'no-cache' },
    validateUrl: validateHttpsHop
  })
  if (!res.ok) {
    try {
      await res.body?.cancel()
    } catch {}
    throw new Error(`HTTP ${res.status}`)
  }
  const buf = await readResponseBufferCapped(
    res,
    MAX_FEED_JSON_BYTES,
    'Plugin feed JSON exceeds 5 MB safety limit.'
  )
  return buf.toString('utf-8')
}

export type FetchSingleFeedResult =
  | { ok: true; name?: string; entries: PluginFeedEntry[] }
  | { ok: false; error: string }

export async function fetchSingleFeed(url: string): Promise<FetchSingleFeedResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const text = await fetchFeedJsonText(url, controller.signal)
    const json = JSON.parse(text) as {
      name?: string
      plugins?: Array<Record<string, unknown>>
    }
    if (!Array.isArray(json.plugins)) {
      throw new Error('Feed JSON must contain a "plugins" array.')
    }

    const entries: PluginFeedEntry[] = []
    for (const item of json.plugins) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : ''
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      const version = typeof item.version === 'string' ? item.version.trim() : ''
      const downloadUrl = typeof item.downloadUrl === 'string' ? item.downloadUrl.trim() : ''
      if (!id || !name || !version || !downloadUrl) continue

      // Enforce HTTPS-only + non-private hosts for all feed download URLs
      try {
        validateRemoteHttpsUrl(downloadUrl)
      } catch {
        continue
      }

      entries.push({
        id,
        name,
        version,
        description: typeof item.description === 'string' ? item.description : undefined,
        author: typeof item.author === 'string' ? item.author : undefined,
        icon: item.icon ? normalizeAppIcon(item.icon) : undefined,
        bannerUrl: isSafeHttpsDisplayUrl(item.bannerUrl) ? item.bannerUrl.trim() : undefined,
        screenshots: Array.isArray(item.screenshots)
          ? item.screenshots
              .filter(isSafeHttpsDisplayUrl)
              .map((s) => s.trim())
              .slice(0, 6)
          : undefined,
        changelog:
          typeof item.changelog === 'string' && item.changelog.trim()
            ? item.changelog.trim()
            : undefined,
        tags: Array.isArray(item.tags)
          ? item.tags
              .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
              .slice(0, 6)
          : undefined,
        permissions: Array.isArray(item.permissions)
          ? (item.permissions.filter(
              (p): p is PluginPermission => typeof p === 'string'
            ) as PluginPermission[])
          : undefined,
        downloadUrl,
        sha256: typeof item.sha256 === 'string' ? item.sha256 : undefined,
        feedUrl: url
      })
    }

    return {
      ok: true,
      name: typeof json.name === 'string' ? json.name : undefined,
      entries
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchLatestGithubRelease(
  repo: string
): Promise<{ tag: string; downloadUrl: string } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const { response: res } = await fetchWithSafeRedirects(
      `https://api.github.com/repos/${repo}/releases/latest`,
      {
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Stagehand-PluginHost'
        },
        validateUrl: validateHttpsHop
      }
    )
    if (!res.ok) {
      try {
        await res.body?.cancel()
      } catch {}
      throw new Error(`GitHub release lookup failed (${res.status})`)
    }
    const buf = await readResponseBufferCapped(
      res,
      MAX_FEED_JSON_BYTES,
      'GitHub release response exceeds 5 MB safety limit.'
    )
    const json = JSON.parse(buf.toString('utf-8')) as {
      tag_name?: string
      assets?: Array<{ name?: string; browser_download_url?: string }>
    }
    const zipAsset = json.assets?.find(
      (a) => a.name?.toLowerCase().endsWith('.zip') && a.browser_download_url
    )
    if (!zipAsset?.browser_download_url) return null
    validateRemoteHttpsUrl(zipAsset.browser_download_url)
    return {
      tag: json.tag_name ?? '',
      downloadUrl: zipAsset.browser_download_url
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function downloadBuffer(url: string): Promise<Buffer> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const { response: res } = await fetchWithSafeRedirects(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Stagehand-PluginHost' },
      validateUrl: validateHttpsHop
    })
    if (!res.ok) {
      try {
        await res.body?.cancel()
      } catch {}
      throw new Error(`Download failed (HTTP ${res.status})`)
    }
    return await readResponseBufferCapped(
      res,
      MAX_ARCHIVE_BYTES,
      'Plugin archive exceeds 25 MB safety limit.'
    )
  } finally {
    clearTimeout(timer)
  }
}
