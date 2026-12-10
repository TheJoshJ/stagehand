import { normalizeTwitchLogin } from '@shared/twitch'
import type { ChatBadge } from '@shared/types'
import { normalizeChatBadges, type ResolvedBadge } from './chatNormalize'

const ALLOWED_BADGE_HOST = 'static-cdn.jtvnw.net'
const IVR_BADGES_BASE = 'https://api.ivr.fi/v2/twitch/badges'
const FETCH_TIMEOUT_MS = 8_000
const USER_AGENT = 'Stagehand-Badges'
const MAX_CACHED_CHANNELS = 20

export type BadgeSetMap = Map<string, Map<string, ResolvedBadge>>

export interface HelixBadgeVersionLike {
  id: string
  title: string
  getImageUrl(scale: 1 | 2 | 4): string
}

export interface HelixBadgeSetLike {
  id: string
  versions: ReadonlyArray<HelixBadgeVersionLike>
}

export interface BadgeApiClientLike {
  chat: {
    getGlobalBadges(): Promise<ReadonlyArray<HelixBadgeSetLike>>
    getChannelBadges(broadcaster: string): Promise<ReadonlyArray<HelixBadgeSetLike>>
  }
}

interface IvrBadgeVersion {
  id?: string | number
  title?: string
  image_url_1x?: string
  image_url_2x?: string
}

interface IvrBadgeSet {
  set_id?: string
  versions?: IvrBadgeVersion[]
}

/**
 * Strictly validates that a badge image URL is an HTTPS URL hosted on
 * Twitch's static CDN (`https://static-cdn.jtvnw.net/`).
 */
export function sanitizeBadgeImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return null
    if (parsed.hostname.toLowerCase() !== ALLOWED_BADGE_HOST) return null
    if (parsed.port !== '') return null
    if (parsed.username !== '' || parsed.password !== '') return null
    return parsed.toString()
  } catch {
    return null
  }
}

function resolveHelixVersionImageUrl(version: HelixBadgeVersionLike): string | null {
  for (const scale of [2, 1] as const) {
    try {
      const safe = sanitizeBadgeImageUrl(version.getImageUrl(scale))
      if (safe) return safe
    } catch {
      // Fall through to lower scale
    }
  }
  return null
}

export function parseHelixBadgeSets(sets: ReadonlyArray<HelixBadgeSetLike>): BadgeSetMap {
  const out: BadgeSetMap = new Map()
  if (!Array.isArray(sets)) return out

  for (const set of sets) {
    const setId = typeof set?.id === 'string' ? set.id.trim() : ''
    if (!setId || !Array.isArray(set.versions)) continue

    let versionMap = out.get(setId)
    for (const ver of set.versions) {
      const verId = ver?.id != null ? String(ver.id).trim() : ''
      if (!verId) continue
      const imageUrl = resolveHelixVersionImageUrl(ver)
      if (!imageUrl) continue
      const title = (typeof ver.title === 'string' ? ver.title.trim() : '') || setId
      if (!versionMap) {
        versionMap = new Map()
        out.set(setId, versionMap)
      }
      versionMap.set(verId, { title, imageUrl })
    }
  }

  return out
}

export function parseIvrBadgeSets(payload: unknown): BadgeSetMap | null {
  if (!Array.isArray(payload)) return null
  const out: BadgeSetMap = new Map()

  for (const rawSet of payload as IvrBadgeSet[]) {
    const setId = typeof rawSet?.set_id === 'string' ? rawSet.set_id.trim() : ''
    if (!setId || !Array.isArray(rawSet.versions)) continue

    let versionMap = out.get(setId)
    for (const ver of rawSet.versions) {
      const verId = ver?.id != null ? String(ver.id).trim() : ''
      if (!verId) continue
      const imageUrl =
        sanitizeBadgeImageUrl(ver.image_url_2x) ?? sanitizeBadgeImageUrl(ver.image_url_1x)
      if (!imageUrl) continue
      const title = (typeof ver.title === 'string' ? ver.title.trim() : '') || setId
      if (!versionMap) {
        versionMap = new Map()
        out.set(setId, versionMap)
      }
      versionMap.set(verId, { title, imageUrl })
    }
  }

  return out
}

async function fetchIvrBadges(url: string): Promise<BadgeSetMap | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT }
    })
    if (!res.ok) return null
    const json: unknown = await res.json()
    return parseIvrBadgeSets(json)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export class TwitchBadgeManager {
  private globalBadges: BadgeSetMap = new Map()
  private channelBadges = new Map<string, BadgeSetMap>()
  private activeChannelKey: string | null = null
  private activeChannelLogin: string | null = null
  private globalLoaded = false
  private globalLoadPromise: Promise<boolean> | null = null
  private inflightChannelLoads = new Map<string, Promise<BadgeSetMap | null>>()
  private channelGeneration = 0

  clearActiveChannel(): void {
    this.activeChannelKey = null
    this.activeChannelLogin = null
    this.channelGeneration++
  }

  private setCachedChannelBadges(channelKey: string, map: BadgeSetMap): void {
    if (this.channelBadges.has(channelKey)) {
      this.channelBadges.delete(channelKey)
    }
    this.channelBadges.set(channelKey, map)
    if (this.channelBadges.size > MAX_CACHED_CHANNELS) {
      const oldest = this.channelBadges.keys().next().value
      if (oldest && oldest !== this.activeChannelKey) {
        this.channelBadges.delete(oldest)
      }
    }
  }

  private loadGlobalViaApiClient(apiClient: BadgeApiClientLike): Promise<boolean> {
    if (this.globalLoaded) return Promise.resolve(false)
    if (this.globalLoadPromise) return this.globalLoadPromise

    const promise = (async () => {
      try {
        const sets = await apiClient.chat.getGlobalBadges()
        if (!Array.isArray(sets)) return false
        this.globalBadges = parseHelixBadgeSets(sets)
        this.globalLoaded = true
        return true
      } catch {
        return false
      }
    })().finally(() => {
      if (this.globalLoadPromise === promise) {
        this.globalLoadPromise = null
      }
    })

    this.globalLoadPromise = promise
    return promise
  }

  private loadGlobalViaIvr(): Promise<boolean> {
    if (this.globalLoaded) return Promise.resolve(false)
    if (this.globalLoadPromise) return this.globalLoadPromise

    const promise = fetchIvrBadges(`${IVR_BADGES_BASE}/global`)
      .then((parsed) => {
        if (!parsed) return false
        this.globalBadges = parsed
        this.globalLoaded = true
        return true
      })
      .finally(() => {
        if (this.globalLoadPromise === promise) {
          this.globalLoadPromise = null
        }
      })

    this.globalLoadPromise = promise
    return promise
  }

  private loadChannelDeduped(
    channelKey: string,
    loader: () => Promise<BadgeSetMap | null>
  ): Promise<BadgeSetMap | null> {
    const existing = this.inflightChannelLoads.get(channelKey)
    if (existing) return existing

    const promise = loader().finally(() => {
      if (this.inflightChannelLoads.get(channelKey) === promise) {
        this.inflightChannelLoads.delete(channelKey)
      }
    })
    this.inflightChannelLoads.set(channelKey, promise)
    return promise
  }

  async loadWithApiClient(apiClient: BadgeApiClientLike, broadcasterId: string): Promise<boolean> {
    const cleanId = broadcasterId.trim()
    if (!cleanId) return false

    const channelKey = `id:${cleanId}`
    const channelChanged = this.activeChannelKey !== channelKey
    if (channelChanged) {
      this.activeChannelKey = channelKey
      this.activeChannelLogin = null
      this.channelGeneration++
    }
    const generation = this.channelGeneration

    const needsChannel = channelChanged || !this.channelBadges.has(channelKey)
    const tasks: Array<Promise<boolean>> = []

    if (!this.globalLoaded) {
      tasks.push(this.loadGlobalViaApiClient(apiClient))
    }

    if (needsChannel) {
      tasks.push(
        this.loadChannelDeduped(channelKey, async () => {
          try {
            const sets = await apiClient.chat.getChannelBadges(cleanId)
            return Array.isArray(sets) ? parseHelixBadgeSets(sets) : null
          } catch {
            return null
          }
        }).then((parsed) => {
          if (!parsed) return false
          this.setCachedChannelBadges(channelKey, parsed)
          return this.channelGeneration === generation && this.activeChannelKey === channelKey
        })
      )
    }

    if (tasks.length === 0) return false
    const results = await Promise.all(tasks)
    return results.some(Boolean)
  }

  async loadAnonymous(channelLogin: string, roomId?: string | null): Promise<boolean> {
    const cleanLogin = normalizeTwitchLogin(channelLogin)
    const cleanRoomId = roomId?.trim() || ''
    if (!cleanLogin && !cleanRoomId) return false

    const targetKey = cleanRoomId ? `id:${cleanRoomId}` : `login:${cleanLogin}`
    const sameChannelUpgrade =
      Boolean(cleanRoomId) &&
      Boolean(cleanLogin) &&
      this.activeChannelLogin === cleanLogin &&
      this.activeChannelKey === `login:${cleanLogin}`

    let switchedChannel = false
    if (!sameChannelUpgrade && this.activeChannelKey !== targetKey) {
      this.activeChannelKey = targetKey
      this.activeChannelLogin = cleanLogin || null
      this.channelGeneration++
      switchedChannel = true
    } else if (sameChannelUpgrade && this.channelBadges.has(targetKey)) {
      this.activeChannelKey = targetKey
      return true
    } else if (cleanLogin && !this.activeChannelLogin) {
      this.activeChannelLogin = cleanLogin
    }

    const generation = this.channelGeneration
    const needsChannel = switchedChannel || sameChannelUpgrade || !this.channelBadges.has(targetKey)
    const tasks: Array<Promise<boolean>> = []

    if (!this.globalLoaded) {
      tasks.push(this.loadGlobalViaIvr())
    }

    if (needsChannel) {
      const url = cleanRoomId
        ? `${IVR_BADGES_BASE}/channel?id=${encodeURIComponent(cleanRoomId)}`
        : `${IVR_BADGES_BASE}/channel?login=${encodeURIComponent(cleanLogin)}`
      tasks.push(
        this.loadChannelDeduped(targetKey, () => fetchIvrBadges(url)).then((parsed) => {
          if (!parsed) return false
          this.setCachedChannelBadges(targetKey, parsed)
          if (this.channelGeneration !== generation) return false
          if (sameChannelUpgrade) {
            this.activeChannelKey = targetKey
          }
          return this.activeChannelKey === targetKey
        })
      )
    }

    if (tasks.length === 0) return false
    const results = await Promise.all(tasks)
    return results.some(Boolean)
  }

  resolve(setId: string, version?: string | null): ResolvedBadge | null {
    const cleanSetId = setId.trim()
    const cleanVersion = version != null ? String(version).trim() : ''
    if (!cleanSetId || !cleanVersion) return null

    if (this.activeChannelKey) {
      const channelMatch = this.channelBadges.get(this.activeChannelKey)?.get(cleanSetId)?.get(cleanVersion)
      if (channelMatch) return channelMatch
    }

    return this.globalBadges.get(cleanSetId)?.get(cleanVersion) ?? null
  }

  resolveBadgeEntries(rawBadges?: Record<string, unknown> | null): ChatBadge[] {
    return normalizeChatBadges(rawBadges, this).badges
  }
}
