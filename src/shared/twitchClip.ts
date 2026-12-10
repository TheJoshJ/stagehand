const VALID_CLIP_SLUG_RE = /^[A-Za-z0-9_-]{4,128}$/
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"'`]+/gi
const TRAILING_PUNCT_RE = /[),.!?:;]+$/

/**
 * Extracts a Twitch clip slug from any standard Twitch clip URL:
 * - https://www.twitch.tv/<channel>/clip/<slug>
 * - https://m.twitch.tv/<channel>/clip/<slug>
 * - https://clips.twitch.tv/<slug>
 * - https://clips.twitch.tv/embed?clip=<slug>
 */
export function extractTwitchClipSlug(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    const host = parsed.hostname.toLowerCase()
    const segments = parsed.pathname.split('/').filter(Boolean)

    let slug: string | null = null
    if (host === 'clips.twitch.tv') {
      if (segments.length === 1 && segments[0].toLowerCase() !== 'embed') {
        slug = segments[0]
      } else if (segments[0]?.toLowerCase() === 'embed') {
        slug = parsed.searchParams.get('clip')
      }
    } else if (host === 'twitch.tv' || host === 'www.twitch.tv' || host === 'm.twitch.tv') {
      if (segments.length >= 3 && segments[1].toLowerCase() === 'clip') {
        slug = segments[2]
      }
    }

    if (!slug || !VALID_CLIP_SLUG_RE.test(slug)) return null
    return slug
  } catch {
    return null
  }
}

/**
 * Finds unique Twitch clip links inside a chat message (capped to keep chat rows compact).
 */
export function extractTwitchClipLinks(
  text: string,
  maxClips = 2
): Array<{ slug: string; url: string }> {
  if (!text || maxClips <= 0) return []
  const seen = new Set<string>()
  const out: Array<{ slug: string; url: string }> = []

  URL_IN_TEXT_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_IN_TEXT_RE.exec(text)) !== null) {
    const cleanedUrl = match[0].replace(TRAILING_PUNCT_RE, '')
    const slug = extractTwitchClipSlug(cleanedUrl)
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    out.push({ slug, url: cleanedUrl })
    if (out.length >= maxClips) break
  }

  return out
}

export function sanitizeTwitchClipThumbnailUrl(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined
    const host = parsed.hostname.toLowerCase()
    if (
      host === 'static-cdn.jtvnw.net' ||
      host.endsWith('.jtvnw.net') ||
      host === 'clips-media-assets2.twitch.tv' ||
      host.endsWith('.twitch.tv')
    ) {
      return parsed.toString()
    }
  } catch {
    // ignore invalid URL
  }
  return undefined
}
