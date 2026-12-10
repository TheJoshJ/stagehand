import type { TwitchFollowedChannel, TwitchFollowedDirectory } from '@shared/types'
import { extractTwitchError } from './twitchHelpers'

export interface FollowedStreamLike {
  userId: string
  userName: string
  userDisplayName: string
  title?: string
  gameName?: string
  viewers?: number
  thumbnailUrl?: string
  startDate?: Date
}

export interface FollowedChannelLike {
  broadcasterId: string
  broadcasterName: string
  broadcasterDisplayName: string
  followDate?: Date
}

export interface UserSubscriptionLike {
  tier?: string
  isGift?: boolean
}

export interface FollowedUserLike {
  id: string
  profilePictureUrl?: string
}

export interface FollowedChannelsApiLike {
  streams: {
    getFollowedStreams(
      userId: string,
      pagination?: { limit?: number }
    ): Promise<{ data: FollowedStreamLike[] }>
  }
  channels: {
    getFollowedChannels(
      userId: string,
      broadcaster?: string,
      pagination?: { limit?: number }
    ): Promise<{ data: FollowedChannelLike[] }>
  }
  subscriptions: {
    checkUserSubscription(
      userId: string,
      broadcasterId: string
    ): Promise<UserSubscriptionLike | null>
  }
  users?: {
    getUsersByIds(userIds: string[]): Promise<FollowedUserLike[]>
  }
}

const DIRECTORY_CACHE_TTL_MS = 45_000
const SUB_CACHE_TTL_MS = 15 * 60_000
const AVATAR_CACHE_TTL_MS = 30 * 60_000
const MAX_SUB_CHECKS = 40
const SUB_CHECK_CONCURRENCY = 6

interface SubCacheEntry {
  isSubscribed: boolean
  subTier?: string
  isGiftSub?: boolean
  checkedAt: number
}

interface AvatarCacheEntry {
  url?: string
  checkedAt: number
}

export function sanitizeTwitchAvatarUrl(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'static-cdn.jtvnw.net' &&
      !parsed.username &&
      !parsed.password
    ) {
      return parsed.toString()
    }
  } catch {
    // ignore invalid URL
  }
  return undefined
}

function isScopeDeniedError(err: unknown): boolean {
  const { statusCode, message } = extractTwitchError(err)
  return (
    statusCode === 401 ||
    statusCode === 403 ||
    /missing scope|unauthorized|forbidden/i.test(message)
  )
}

function formatThumbnailUrl(raw?: string): string | undefined {
  if (!raw) return undefined
  return raw.replace('{width}', '320').replace('{height}', '180')
}

export function sortFollowedChannels(channels: TwitchFollowedChannel[]): TwitchFollowedChannel[] {
  return [...channels].sort((a, b) => {
    if (a.isLive !== b.isLive) return a.isLive ? -1 : 1
    if (a.isSubscribed !== b.isSubscribed) return a.isSubscribed ? -1 : 1
    if (a.isLive && b.isLive) {
      const diff = (b.viewerCount ?? 0) - (a.viewerCount ?? 0)
      if (diff !== 0) return diff
    }
    return a.broadcasterName.localeCompare(b.broadcasterName, undefined, { sensitivity: 'base' })
  })
}

export function createDemoFollowedDirectory(): TwitchFollowedDirectory {
  const now = Date.now()
  return {
    channels: sortFollowedChannels([
      {
        broadcasterId: 'demo-1',
        broadcasterLogin: 'thersguy',
        broadcasterName: 'TheRSGuy',
        isLive: true,
        isSubscribed: true,
        subTier: '1000',
        title: 'HCIM Endgame Bossing & PvM Coaching',
        categoryName: 'RuneScape',
        viewerCount: 1842,
        startedAt: new Date(now - 2 * 3600_000).toISOString()
      },
      {
        broadcasterId: 'demo-2',
        broadcasterLogin: 'piratesoftware',
        broadcasterName: 'PirateSoftware',
        isLive: true,
        isSubscribed: true,
        subTier: '1000',
        isGiftSub: true,
        title: 'Game Dev & Live Q&A',
        categoryName: 'Software and Game Development',
        viewerCount: 6210,
        startedAt: new Date(now - 3 * 3600_000).toISOString()
      },
      {
        broadcasterId: 'demo-3',
        broadcasterLogin: 'cohhcarnage',
        broadcasterName: 'CohhCarnage',
        isLive: true,
        isSubscribed: false,
        title: 'Morning Chill Run — RPG Playthrough',
        categoryName: 'Just Chatting',
        viewerCount: 9430,
        startedAt: new Date(now - 4 * 3600_000).toISOString()
      },
      {
        broadcasterId: 'demo-4',
        broadcasterLogin: 'b0aty',
        broadcasterName: 'B0aty',
        isLive: true,
        isSubscribed: false,
        title: 'HCIM Raids Grind',
        categoryName: 'Old School RuneScape',
        viewerCount: 4120,
        startedAt: new Date(now - 90 * 60_000).toISOString()
      },
      {
        broadcasterId: 'demo-5',
        broadcasterLogin: 'wooxsolo',
        broadcasterName: 'WooxSolo',
        isLive: false,
        isSubscribed: true,
        subTier: '1000'
      },
      {
        broadcasterId: 'demo-6',
        broadcasterLogin: 'settled',
        broadcasterName: 'Settled',
        isLive: false,
        isSubscribed: false
      }
    ]),
    missingFollowsScope: false,
    missingSubsScope: false,
    fetchedAt: now
  }
}

export class FollowedChannelsManager {
  private cachedUserId: string | null = null
  private cachedDirectory: TwitchFollowedDirectory | null = null
  private subCache = new Map<string, SubCacheEntry>()
  private avatarCache = new Map<string, AvatarCacheEntry>()
  private inFlight: Promise<TwitchFollowedDirectory> | null = null

  clear(): void {
    this.cachedUserId = null
    this.cachedDirectory = null
    this.subCache.clear()
    this.avatarCache.clear()
    this.inFlight = null
  }

  async fetchDirectory(options: {
    apiClient: FollowedChannelsApiLike
    userId: string
    grantedScopes?: string[]
    forceRefresh?: boolean
  }): Promise<TwitchFollowedDirectory> {
    const { apiClient, userId, grantedScopes = [], forceRefresh = false } = options

    if (this.cachedUserId !== userId) {
      this.clear()
      this.cachedUserId = userId
    }

    const now = Date.now()
    if (
      !forceRefresh &&
      this.cachedDirectory &&
      now - this.cachedDirectory.fetchedAt < DIRECTORY_CACHE_TTL_MS
    ) {
      return this.cachedDirectory
    }

    if (this.inFlight) {
      return this.inFlight
    }

    const run = this.loadInternal(apiClient, userId, grantedScopes)
    this.inFlight = run
    try {
      const result = await run
      if (this.cachedUserId === userId) {
        this.cachedDirectory = result
      }
      return result
    } finally {
      if (this.inFlight === run) {
        this.inFlight = null
      }
    }
  }

  private async loadInternal(
    apiClient: FollowedChannelsApiLike,
    userId: string,
    grantedScopes: string[]
  ): Promise<TwitchFollowedDirectory> {
    const hasScopeList = grantedScopes.length > 0
    const missingFollowsByToken = hasScopeList && !grantedScopes.includes('user:read:follows')
    let missingSubsScope = hasScopeList && !grantedScopes.includes('user:read:subscriptions')

    if (missingFollowsByToken) {
      return {
        channels: [],
        missingFollowsScope: true,
        missingSubsScope,
        fetchedAt: Date.now()
      }
    }

    let liveStreams: FollowedStreamLike[] = []
    let followedChannels: FollowedChannelLike[] = []

    try {
      const [liveRes, allRes] = await Promise.all([
        apiClient.streams.getFollowedStreams(userId, { limit: 100 }),
        apiClient.channels.getFollowedChannels(userId, undefined, { limit: 100 }).catch(() => ({ data: [] }))
      ])
      liveStreams = liveRes.data ?? []
      followedChannels = allRes.data ?? []
    } catch (err) {
      if (isScopeDeniedError(err)) {
        return {
          channels: [],
          missingFollowsScope: true,
          missingSubsScope,
          fetchedAt: Date.now()
        }
      }
      throw err
    }

    const byId = new Map<string, TwitchFollowedChannel>()

    for (const ch of followedChannels) {
      if (!ch.broadcasterId || !ch.broadcasterName) continue
      byId.set(ch.broadcasterId, {
        broadcasterId: ch.broadcasterId,
        broadcasterLogin: ch.broadcasterName.toLowerCase(),
        broadcasterName: ch.broadcasterDisplayName || ch.broadcasterName,
        isLive: false,
        isSubscribed: false,
        followedAt: ch.followDate ? ch.followDate.toISOString() : undefined
      })
    }

    for (const s of liveStreams) {
      if (!s.userId || !s.userName) continue
      const prev = byId.get(s.userId)
      byId.set(s.userId, {
        broadcasterId: s.userId,
        broadcasterLogin: s.userName.toLowerCase(),
        broadcasterName: s.userDisplayName || s.userName,
        isLive: true,
        isSubscribed: prev?.isSubscribed ?? false,
        title: s.title || undefined,
        categoryName: s.gameName || undefined,
        viewerCount: typeof s.viewers === 'number' ? s.viewers : undefined,
        thumbnailUrl: formatThumbnailUrl(s.thumbnailUrl),
        startedAt: s.startDate ? s.startDate.toISOString() : undefined,
        followedAt: prev?.followedAt
      })
    }

    // Check subscriptions for live channels first, then a bounded number of offline follows.
    if (!missingSubsScope && byId.size > 0) {
      const orderedIds = [
        ...Array.from(byId.values())
          .filter((c) => c.isLive)
          .sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0))
          .map((c) => c.broadcasterId),
        ...Array.from(byId.values())
          .filter((c) => !c.isLive)
          .map((c) => c.broadcasterId)
      ].slice(0, MAX_SUB_CHECKS)

      const now = Date.now()
      const toQuery: string[] = []
      for (const id of orderedIds) {
        const cached = this.subCache.get(id)
        if (cached && now - cached.checkedAt < SUB_CACHE_TTL_MS) {
          const entry = byId.get(id)
          if (entry) {
            entry.isSubscribed = cached.isSubscribed
            entry.subTier = cached.subTier
            entry.isGiftSub = cached.isGiftSub
          }
        } else {
          toQuery.push(id)
        }
      }

      if (toQuery.length > 0) {
        let cursor = 0
        let abortedByScope = false
        const worker = async () => {
          while (!abortedByScope && cursor < toQuery.length) {
            const targetId = toQuery[cursor++]
            try {
              const sub = await apiClient.subscriptions.checkUserSubscription(userId, targetId)
              const cacheEntry: SubCacheEntry = {
                isSubscribed: Boolean(sub),
                subTier: sub?.tier,
                isGiftSub: sub?.isGift,
                checkedAt: Date.now()
              }
              this.subCache.set(targetId, cacheEntry)
              const entry = byId.get(targetId)
              if (entry) {
                entry.isSubscribed = cacheEntry.isSubscribed
                entry.subTier = cacheEntry.subTier
                entry.isGiftSub = cacheEntry.isGiftSub
              }
            } catch (err) {
              if (isScopeDeniedError(err)) {
                abortedByScope = true
                missingSubsScope = true
                return
              }
              // 404 or transient per-channel error: leave as unsubscribed without failing the directory.
            }
          }
        }

        const workers = Array.from(
          { length: Math.min(SUB_CHECK_CONCURRENCY, toQuery.length) },
          () => worker()
        )
        await Promise.all(workers)
      }
    }

    // Batch-fetch channel avatars via /helix/users (max 100 per call, cached 30m).
    if (apiClient.users && byId.size > 0) {
      const now = Date.now()
      const missingAvatarIds: string[] = []
      for (const [id, entry] of byId) {
        const cached = this.avatarCache.get(id)
        if (cached && now - cached.checkedAt < AVATAR_CACHE_TTL_MS) {
          if (cached.url) entry.profileImageUrl = cached.url
        } else {
          missingAvatarIds.push(id)
        }
      }

      for (let i = 0; i < missingAvatarIds.length; i += 100) {
        const batch = missingAvatarIds.slice(i, i + 100)
        try {
          const users = await apiClient.users.getUsersByIds(batch)
          const fetchedAt = Date.now()
          const found = new Set<string>()
          for (const u of users) {
            const safeUrl = sanitizeTwitchAvatarUrl(u.profilePictureUrl)
            this.avatarCache.set(u.id, { url: safeUrl, checkedAt: fetchedAt })
            found.add(u.id)
            const entry = byId.get(u.id)
            if (entry && safeUrl) {
              entry.profileImageUrl = safeUrl
            }
          }
          for (const id of batch) {
            if (!found.has(id)) {
              this.avatarCache.set(id, { url: undefined, checkedAt: fetchedAt })
            }
          }
        } catch {
          // Non-fatal: UI falls back to crisp initials if avatars can't be fetched.
        }
      }
    }

    return {
      channels: sortFollowedChannels(Array.from(byId.values())),
      missingFollowsScope: false,
      missingSubsScope,
      fetchedAt: Date.now()
    }
  }
}
