import type { ChatBadge, ChatEmoteOccurrence } from '@shared/types'

export const BADGE_META: Record<string, { label: string; color: string }> = {
  broadcaster: { label: 'LIVE', color: '#c83232' },
  moderator: { label: 'MOD', color: '#22c55e' },
  vip: { label: 'VIP', color: '#ec4899' },
  subscriber: { label: 'SUB', color: '#9c87f5' },
  founder: { label: 'FND', color: '#f59e0b' },
  partner: { label: '✓', color: '#9146ff' }
}

export const FALLBACK_COLORS = [
  '#c83232',
  '#9c87f5',
  '#f59e0b',
  '#38bdf8',
  '#34d399',
  '#f472b6'
] as const

export function pickFallbackColor(userId: string): string {
  let hash = 0
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]
}

export const SEVEN_TV_FILLER_RE = /[\u{E0000}\u034f]/gu

export interface EventSubMessagePart {
  type: string
  text: string
  emote?: { id: string }
}

export function parseEventSubMessageParts(
  fallbackText: string,
  parts: ReadonlyArray<EventSubMessagePart>
): { text: string; twitchEmotes?: ChatEmoteOccurrence[] } {
  if (!Array.isArray(parts) || parts.length === 0) {
    return { text: fallbackText.replace(SEVEN_TV_FILLER_RE, '').trimEnd() }
  }

  let out = ''
  const occurrences: ChatEmoteOccurrence[] = []
  for (const part of parts) {
    if (part.type === 'emote' && part.emote?.id && part.text) {
      const start = out.length
      out += part.text
      occurrences.push({
        id: part.emote.id,
        start,
        end: out.length - 1,
        url: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(part.emote.id)}/default/dark/2.0`
      })
    } else if (part.text) {
      out += part.text.replace(SEVEN_TV_FILLER_RE, '')
    }
  }

  const trimmed = out.trimEnd()
  const validOccurrences = occurrences.filter((o) => o.end < trimmed.length)
  return {
    text: trimmed,
    twitchEmotes: validOccurrences.length > 0 ? validOccurrences : undefined
  }
}

export interface ResolvedBadge {
  title: string
  imageUrl: string
}

export type BadgeResolverFn = (setId: string, version: string) => ResolvedBadge | null
export type BadgeResolver = BadgeResolverFn | { resolve: BadgeResolverFn }

export interface NormalizedChatBadges {
  badges: ChatBadge[]
  isBroadcaster: boolean
  isMod: boolean
  isVip: boolean
  isSubscriber: boolean
}

export function parseIrcBadgesTag(rawBadgesTag: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!rawBadgesTag) return out

  for (const entry of rawBadgesTag.split(',')) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const slash = trimmed.indexOf('/')
    const id = (slash === -1 ? trimmed : trimmed.slice(0, slash)).trim()
    const version = (slash === -1 ? '' : trimmed.slice(slash + 1)).trim()
    if (!id) continue
    out[id] = version
  }
  return out
}

export function normalizeChatBadges(
  rawBadges?: Record<string, unknown> | null,
  badgeResolver?: BadgeResolver | null
): NormalizedChatBadges {
  const entries = Object.entries(rawBadges ?? {})
  const resolveFn: BadgeResolverFn | null =
    typeof badgeResolver === 'function'
      ? badgeResolver
      : badgeResolver && typeof badgeResolver.resolve === 'function'
        ? (setId, version) => badgeResolver.resolve(setId, version)
        : null

  const badgeIds: string[] = []
  const badges: ChatBadge[] = []

  for (const [id, rawVersion] of entries) {
    if (!id) continue
    badgeIds.push(id)
    const version = rawVersion == null ? '' : String(rawVersion)
    const meta = BADGE_META[id]

    if (resolveFn) {
      const resolved = resolveFn(id, version)
      if (resolved) {
        const badge: ChatBadge = {
          id,
          version,
          label: resolved.title || meta?.label || id,
          imageUrl: resolved.imageUrl
        }
        if (meta?.color) {
          badge.color = meta.color
        }
        badges.push(badge)
        continue
      }
    }

    if (meta) {
      badges.push({
        id,
        label: meta.label,
        color: meta.color
      })
    }
  }

  const isBroadcaster = badgeIds.includes('broadcaster')
  return {
    badges,
    isBroadcaster,
    isMod: badgeIds.includes('moderator') || isBroadcaster,
    isVip: badgeIds.includes('vip'),
    isSubscriber: badgeIds.includes('subscriber') || badgeIds.includes('founder')
  }
}
