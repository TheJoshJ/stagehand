import type { LinkPreviewData } from '@shared/types'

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

export function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:')
  ) {
    return true
  }
  const m172 = /^172\.(\d{1,3})\./.exec(host)
  if (m172) {
    const second = Number(m172[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
}

export function validatePublicHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (isPrivateOrLocalHost(parsed.hostname)) return null
    return parsed
  } catch {
    return null
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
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

function resolveMaybeUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined
  try {
    const resolved = new URL(raw, base)
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return undefined
    if (isPrivateOrLocalHost(resolved.hostname)) return undefined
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
    } catch {
      // ignore
    }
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
    const res = await fetch(normalizedUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; StagehandLinkPreview/1.0; +https://github.com/TheJoshJ)',
        Accept: 'text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.5'
      }
    })
    clearTimeout(timer)

    const finalParsed = validatePublicHttpUrl(res.url || normalizedUrl)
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
      } catch {
        // ignore
      }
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
      } catch {
        // ignore
      }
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
    const ogImage = resolveMaybeUrl(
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
