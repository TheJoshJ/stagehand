import type { LinkPreviewData } from '@shared/types'
import {
  assertPublicDnsResolution,
  fetchWithSafeRedirects,
  isPrivateOrLocalHost,
  validatePublicHttpUrl
} from './urlGuard'

export { isPrivateOrLocalHost, validatePublicHttpUrl }

const CACHE_TTL_MS = 10 * 60_000
const MAX_CACHE_ENTRIES = 150
const MAX_HTML_BYTES = 65_536

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)(?:$|\?)/i
const IMAGE_HOST_PREFER_IMAGE = new Set([
  'imgur.com',
  'i.imgur.com',
  'gyazo.com',
  'i.gyazo.com',
  'tenor.com',
  'giphy.com',
  'i.redd.it',
  'preview.redd.it',
  'pbs.twimg.com',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'prnt.sc',
  'steamuserimages-a.akamaihd.net'
])

interface CacheEntry {
  expiresAt: number
  data: LinkPreviewData
}

const previewCache = new Map<string, CacheEntry>()

function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return fallback
  }
  return String.fromCodePoint(cp)
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => safeFromCodePoint(Number(n), m))
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => safeFromCodePoint(parseInt(h, 16), m))
    .replace(/\s+/g, ' ')
    .trim()
}

function extractMeta(html: string, names: string[]): string | undefined {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? []
  const wanted = new Set(names.map((n) => n.toLowerCase()))

  for (const tag of metaTags) {
    const propMatch = /\b(?:property|name)=["']([^"']+)["']/i.exec(tag)
    if (!propMatch || !wanted.has(propMatch[1].toLowerCase())) continue
    const contentMatch = /\bcontent=["']([^"']*)["']/i.exec(tag)
    if (contentMatch && contentMatch[1].trim()) {
      return decodeHtmlEntities(contentMatch[1])
    }
  }
  return undefined
}

function extractTitle(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!m?.[1]) return undefined
  const cleaned = decodeHtmlEntities(m[1])
  return cleaned || undefined
}

async function resolvePublicHttpsImageUrl(
  raw: string | undefined,
  base: string
): Promise<string | undefined> {
  if (!raw) return undefined
  let resolved: URL
  try {
    resolved = new URL(raw, base)
  } catch {
    return undefined
  }
  if (resolved.protocol !== 'https:') return undefined
  if (resolved.username || resolved.password) return undefined
  if (isPrivateOrLocalHost(resolved.hostname)) return undefined
  try {
    await assertPublicDnsResolution(resolved.hostname)
    return resolved.toString()
  } catch {
    return undefined
  }
}

async function readPartialText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value) break
      const slice = total + value.byteLength > maxBytes ? value.subarray(0, maxBytes - total) : value
      chunks.push(slice)
      total += slice.byteLength
    }
  } finally {
    try {
      await reader.cancel()
    } catch {}
  }
  return Buffer.concat(chunks).toString('utf-8')
}

function setCached(key: string, data: LinkPreviewData): LinkPreviewData {
  previewCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data })
  if (previewCache.size > MAX_CACHE_ENTRIES) {
    const oldest = previewCache.keys().next().value
    if (oldest) previewCache.delete(oldest)
  }
  return data
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreviewData> {
  const parsed = validatePublicHttpUrl(rawUrl)
  if (!parsed) {
    return { ok: false, url: rawUrl, error: 'Unsupported or private URL' }
  }

  const normalizedUrl = parsed.toString()
  const cached = previewCache.get(normalizedUrl)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data
  }

  // Fast path for obvious direct image URLs
  if (IMAGE_EXT_RE.test(parsed.pathname)) {
    return setCached(normalizedUrl, {
      ok: true,
      kind: 'image',
      url: normalizedUrl,
      finalUrl: normalizedUrl,
      domain: parsed.hostname.replace(/^www\./i, ''),
      imageUrl: normalizedUrl
    })
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6500)

  try {
    const {
      response: res,
      finalUrl: resolvedFinalUrl,
      redirected: hopRedirected
    } = await fetchWithSafeRedirects(normalizedUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; StagehandLinkPreview/1.0; +https://github.com/TheJoshJ)',
        Accept: 'text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.5'
      },
      validateUrl: async (u) => {
        if (!validatePublicHttpUrl(u.toString())) {
          throw new Error('Blocked redirect to private address')
        }
        await assertPublicDnsResolution(u.hostname)
      }
    })
    clearTimeout(timer)

    const finalParsed = validatePublicHttpUrl(resolvedFinalUrl || normalizedUrl)
    if (!finalParsed) {
      return setCached(normalizedUrl, {
        ok: false,
        url: normalizedUrl,
        error: 'Blocked redirect to private address'
      })
    }

    const finalUrl = finalParsed.toString()
    const domain = finalParsed.hostname.replace(/^www\./i, '')
    const redirected =
      hopRedirected ||
      finalParsed.hostname.toLowerCase() !== parsed.hostname.toLowerCase() ||
      finalUrl !== normalizedUrl

    if (!res.ok) {
      return setCached(normalizedUrl, {
        ok: false,
        url: normalizedUrl,
        finalUrl,
        domain,
        redirected,
        error: `HTTP ${res.status}`
      })
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    if (contentType.startsWith('image/')) {
      try {
        await res.body?.cancel()
      } catch {}
      return setCached(normalizedUrl, {
        ok: true,
        kind: 'image',
        url: normalizedUrl,
        finalUrl,
        domain,
        redirected,
        imageUrl: finalUrl
      })
    }

    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      try {
        await res.body?.cancel()
      } catch {}
      return setCached(normalizedUrl, {
        ok: true,
        kind: 'card',
        url: normalizedUrl,
        finalUrl,
        domain,
        redirected,
        title: finalParsed.pathname.split('/').filter(Boolean).pop() || domain,
        description: contentType || 'External link'
      })
    }

    const html = await readPartialText(res, MAX_HTML_BYTES)
    const ogTitle = extractMeta(html, ['og:title', 'twitter:title']) ?? extractTitle(html)
    const ogDesc = extractMeta(html, ['og:description', 'twitter:description', 'description'])
    const ogSite = extractMeta(html, ['og:site_name'])
    const ogImage = await resolvePublicHttpsImageUrl(
      extractMeta(html, ['og:image:secure_url', 'og:image', 'twitter:image:src', 'twitter:image']),
      finalUrl
    )

    const isImageHost = IMAGE_HOST_PREFER_IMAGE.has(domain.toLowerCase())
    if (isImageHost && ogImage) {
      return setCached(normalizedUrl, {
        ok: true,
        kind: 'image',
        url: normalizedUrl,
        finalUrl,
        domain,
        redirected,
        title: ogTitle,
        siteName: ogSite,
        imageUrl: ogImage
      })
    }

    return setCached(normalizedUrl, {
      ok: true,
      kind: 'card',
      url: normalizedUrl,
      finalUrl,
      domain,
      redirected,
      title: ogTitle || domain,
      description: ogDesc,
      siteName: ogSite,
      imageUrl: ogImage
    })
  } catch (err) {
    clearTimeout(timer)
    return {
      ok: false,
      url: normalizedUrl,
      error: err instanceof Error ? err.message : 'Preview unavailable'
    }
  }
}
