import type { ChatEmoteOccurrence, EmoteInfo } from '@shared/types'

/* ------------------------------------------------------------------ */
/* Link preview settings helpers                                       */
/* ------------------------------------------------------------------ */

export type LinkPreviewMode = 'off' | 'trusted' | 'all'

export const LINK_PREVIEW_MODES: readonly LinkPreviewMode[] = ['off', 'trusted', 'all']
export const DEFAULT_LINK_PREVIEW_MODE: LinkPreviewMode = 'trusted'

export const DEFAULT_TRUSTED_PREVIEW_HOSTS: readonly string[] = [
  'imgur.com',
  'i.imgur.com',
  'youtube.com',
  'youtu.be',
  'twitch.tv',
  'clips.twitch.tv',
  'gyazo.com',
  'tenor.com',
  'giphy.com',
  'reddit.com',
  'i.redd.it',
  'preview.redd.it',
  'github.com',
  'wikipedia.org',
  'runescape.wiki',
  'oldschool.runescape.wiki',
  'x.com',
  'twitter.com',
  'pbs.twimg.com',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'steamcommunity.com',
  'steamuserimages-a.akamaihd.net'
]

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

function stripWww(host: string): string {
  return host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')
}

/**
 * Normalize user input for the trusted-sites list. Accepts a pasted URL
 * (`https://www.imgur.com/a/123`) or a bare host (`imgur.com`). Returns the
 * lower-cased host without `www.`, or null when it isn't a plausible hostname.
 */
export function normalizeHostInput(raw: string): string | null {
  const input = raw.trim()
  if (!input || /\s/.test(input)) return null
  let host: string
  try {
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input)
    const url = new URL(hasScheme ? input : `https://${input}`)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    host = url.hostname
  } catch {
    return null
  }
  host = stripWww(host)
  return HOSTNAME_RE.test(host) ? host : null
}

/** True when `url` is http(s) and its host equals (or is a subdomain of) a trusted host. */
export function isTrustedPreviewUrl(url: string, trustedHosts: readonly string[]): boolean {
  let host: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    host = stripWww(parsed.hostname)
  } catch {
    return false
  }
  for (const raw of trustedHosts) {
    const trusted = stripWww(raw)
    if (!trusted) continue
    if (host === trusted || host.endsWith(`.${trusted}`)) return true
  }
  return false
}

export function isHttpUrl(url: string): boolean {
  try {
    const p = new URL(url)
    return p.protocol === 'http:' || p.protocol === 'https:'
  } catch {
    return false
  }
}

/** Host without `www.` for display; falls back to the raw input. */
export function displayHost(url: string): string {
  try {
    return stripWww(new URL(url).hostname)
  } catch {
    return url
  }
}

/* ------------------------------------------------------------------ */
/* Message tokenizer                                                   */
/* ------------------------------------------------------------------ */

export type ChatToken =
  | { type: 'text'; text: string }
  | { type: 'link'; display: string; href: string }
  | { type: 'emote'; emote: EmoteInfo; overlays: EmoteInfo[] }

/**
 * TLDs accepted for bare (scheme-less) domains. Deliberately curated so
 * `foo.bar`, `script.py`, `readme.md` etc. stay plain text.
 */
const BARE_TLDS = new Set([
  'com', 'net', 'org', 'edu', 'gov', 'io', 'gg', 'tv', 'co', 'me', 'app', 'dev', 'wiki', 'ly', 'be',
  'gl', 'to', 'fm', 'live', 'xyz', 'info', 'us', 'uk', 'ca', 'au', 'nz', 'de', 'fr', 'nl', 'es',
  'it', 'pl', 'se', 'no', 'fi', 'dk', 'ch', 'at', 'eu', 'jp', 'kr', 'cn', 'ru', 'br', 'mx', 'ar',
  'in', 'ai', 'is', 'cc', 'link', 'site', 'online', 'store', 'shop', 'tech', 'page', 'art', 'news',
  'blog', 'so', 'gd', 'game', 'games', 'stream', 'club', 'social', 'media', 'gay'
])

/** TLDs that are also common English words: bare domains need `www.` or a path. */
const AMBIGUOUS_TLDS = new Set([
  'it', 'is', 'in', 'at', 'no', 'to', 'be', 'so', 'me', 'us', 'gay', 'game', 'games', 'media', 'news',
  'art', 'live', 'stream', 'link', 'page', 'site', 'club', 'shop', 'store'
])

const EXPLICIT_URL_RE = /https?:\/\/[^\s<>"]+/i
const BARE_DOMAIN_RE =
  /^(www\.)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24}))(:\d{2,5})?([/?#][^\s<>"]*)?$/i
const LEADING_OPENERS = /^[([{<"'`]+/
const TRAILING_PUNCT = new Set(['.', ',', ';', ':', '!', '?', "'", '"', '`', '…'])
const CLOSE_TO_OPEN: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' }

function countChar(s: string, ch: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) if (s[i] === ch) n++
  return n
}

/** Length of `s` once trailing sentence punctuation / unbalanced closers are removed. */
function trimTrailingLength(s: string): number {
  let end = s.length
  while (end > 0) {
    const ch = s[end - 1]
    if (TRAILING_PUNCT.has(ch)) {
      end--
      continue
    }
    const open = CLOSE_TO_OPEN[ch]
    if (open) {
      const sub = s.slice(0, end)
      if (countChar(sub, ch) > countChar(sub, open)) {
        end--
        continue
      }
    }
    break
  }
  return end
}

function validHttpUrl(href: string): boolean {
  try {
    const u = new URL(href)
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname
  } catch {
    return false
  }
}

interface LinkMatch {
  start: number
  end: number
  display: string
  href: string
}

/** Find a single link inside a whitespace-free word. */
function findLinkInWord(word: string): LinkMatch | null {
  // 1) Explicit http(s) URL anywhere in the word.
  const explicit = EXPLICIT_URL_RE.exec(word)
  if (explicit) {
    const raw = explicit[0]
    const len = trimTrailingLength(raw)
    const display = raw.slice(0, len)
    if (validHttpUrl(display) && /^https?:\/\/[^/?#]+/i.test(display)) {
      return { start: explicit.index, end: explicit.index + len, display, href: display }
    }
    return null
  }

  // 2) Bare domain at the start of the word (after opening punctuation).
  if (!word.includes('.')) return null
  const lead = LEADING_OPENERS.exec(word)?.[0].length ?? 0
  const core = word.slice(lead)
  const len = trimTrailingLength(core)
  const candidate = core.slice(0, len)
  const m = BARE_DOMAIN_RE.exec(candidate)
  if (!m) return null
  const [, www, , tldRaw, , path] = m
  const tld = tldRaw.toLowerCase()
  if (!BARE_TLDS.has(tld)) return null
  if (AMBIGUOUS_TLDS.has(tld) && !www && !(path && path.length > 1)) return null
  const href = `https://${candidate}`
  if (!validHttpUrl(href)) return null
  return { start: lead, end: lead + len, display: candidate, href }
}

class TokenBuilder {
  readonly tokens: ChatToken[] = []

  text(s: string): void {
    if (!s) return
    const last = this.tokens[this.tokens.length - 1]
    if (last?.type === 'text') last.text += s
    else this.tokens.push({ type: 'text', text: s })
  }

  link(display: string, href: string): void {
    this.tokens.push({ type: 'link', display, href })
  }

  emote(emote: EmoteInfo): void {
    if (emote.zeroWidth) {
      const n = this.tokens.length
      const last = this.tokens[n - 1]
      if (last?.type === 'emote') {
        last.overlays.push(emote)
        return
      }
      const prev = this.tokens[n - 2]
      if (last?.type === 'text' && /^ +$/.test(last.text) && prev?.type === 'emote') {
        this.tokens.pop() // swallow the separating space
        prev.overlays.push(emote)
        return
      }
    }
    this.tokens.push({ type: 'emote', emote, overlays: [] })
  }
}

function parsePlain(text: string, emoteMap: Record<string, EmoteInfo>, out: TokenBuilder): void {
  const parts = text.split(/(\s+)/)
  for (const part of parts) {
    if (!part) continue
    if (/^\s/.test(part)) {
      out.text(part)
      continue
    }
    const emote = Object.prototype.hasOwnProperty.call(emoteMap, part) ? emoteMap[part] : undefined
    if (emote) {
      out.emote(emote)
      continue
    }
    const link = findLinkInWord(part)
    if (link) {
      out.text(part.slice(0, link.start))
      out.link(link.display, link.href)
      out.text(part.slice(link.end))
      continue
    }
    out.text(part)
  }
}

/**
 * Split a chat message into text / link / emote tokens.
 *
 * Native Twitch emote ranges (inclusive UTF-16 indices) take priority; the
 * text between them is scanned for links and 7TV emotes (exact word match).
 * Zero-width 7TV emotes stack onto the preceding emote when only spaces sit
 * between them.
 */
export function parseChatMessage(
  text: string,
  twitchEmotes: ChatEmoteOccurrence[] | undefined,
  emoteMap: Record<string, EmoteInfo>
): ChatToken[] {
  const out = new TokenBuilder()
  if (!text) return out.tokens

  const ranges = (twitchEmotes ?? [])
    .filter((e) => Number.isInteger(e.start) && Number.isInteger(e.end) && e.start >= 0 && e.end >= e.start && e.end < text.length)
    .slice()
    .sort((a, b) => a.start - b.start)

  let cursor = 0
  for (const occ of ranges) {
    if (occ.start < cursor) continue // overlapping / malformed range
    if (occ.start > cursor) parsePlain(text.slice(cursor, occ.start), emoteMap, out)
    const name = text.slice(occ.start, occ.end + 1)
    out.emote({ id: occ.id, name, url: occ.url, provider: 'twitch' })
    cursor = occ.end + 1
  }
  if (cursor < text.length) parsePlain(text.slice(cursor), emoteMap, out)
  return out.tokens
}
