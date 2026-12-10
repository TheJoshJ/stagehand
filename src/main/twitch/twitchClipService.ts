import type { ApiClient } from '@twurple/api'
import { sanitizeTwitchClipThumbnailUrl } from '@shared/twitchClip'
import type { TwitchClipPreview } from '@shared/types'
import { fetchLinkPreview } from '../net/linkPreview'

export const MAX_CLIP_CACHE = 200
export const CLIP_CACHE_TTL_MS = 30 * 60_000
export const CLIP_MISS_TTL_MS = 2 * 60_000

export interface TwitchClipServiceDeps {
  isDemoMode: () => boolean
  getApiClient: () => ApiClient | null
}

export class TwitchClipService {
  private deps: TwitchClipServiceDeps
  private clipCache = new Map<string, { data: TwitchClipPreview | null; expiresAt: number }>()
  private clipInFlight = new Map<string, Promise<TwitchClipPreview | null>>()

  constructor(deps: TwitchClipServiceDeps) {
    this.deps = deps
  }

  async getClip(rawSlug: string): Promise<TwitchClipPreview | null> {
    const slug = typeof rawSlug === 'string' ? rawSlug.trim() : ''
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(slug)) return null

    if (this.deps.isDemoMode()) {
      return {
        id: slug,
        url: `https://clips.twitch.tv/${slug}`,
        title: 'Demo Twitch Clip Highlight!',
        creatorName: 'stagehand_viewer',
        broadcasterName: 'Stagehand Demo',
        durationSeconds: 30
      }
    }

    const now = Date.now()
    const cached = this.clipCache.get(slug)
    if (cached && cached.expiresAt > now) {
      return cached.data
    }

    const existing = this.clipInFlight.get(slug)
    if (existing) return existing

    const lookup = this.fetchClipMetadata(slug)
      .then((data) => {
        const ttl = data ? CLIP_CACHE_TTL_MS : CLIP_MISS_TTL_MS
        this.clipCache.set(slug, { data, expiresAt: Date.now() + ttl })
        if (this.clipCache.size > MAX_CLIP_CACHE) {
          const oldest = this.clipCache.keys().next().value
          if (oldest) this.clipCache.delete(oldest)
        }
        return data
      })
      .finally(() => {
        this.clipInFlight.delete(slug)
      })

    this.clipInFlight.set(slug, lookup)
    return lookup
  }

  private async fetchClipMetadata(slug: string): Promise<TwitchClipPreview | null> {
    // 1. Primary path: Twitch Helix Get Clips (batched, no extra scope required).
    const apiClient = this.deps.getApiClient()
    if (apiClient) {
      try {
        const clip = await apiClient.clips.getClipByIdBatched(slug)
        if (clip) {
          return {
            id: clip.id,
            url: clip.url || `https://clips.twitch.tv/${slug}`,
            title: clip.title || 'Twitch Clip',
            creatorName: clip.creatorDisplayName || 'Twitch viewer',
            broadcasterName: clip.broadcasterDisplayName || undefined,
            thumbnailUrl: sanitizeTwitchClipThumbnailUrl(clip.thumbnailUrl),
            durationSeconds: Number.isFinite(clip.duration) ? Math.round(clip.duration) : undefined,
            viewCount: Number.isFinite(clip.views) ? clip.views : undefined
          }
        }
      } catch {
        // Fall through to OG metadata fallback
      }
    }

    // 2. Fallback for Watch-Channel (unauthenticated) mode via safe OG link preview.
    try {
      const clipUrl = `https://clips.twitch.tv/${encodeURIComponent(slug)}`
      const preview = await fetchLinkPreview(clipUrl)
      if (!preview.ok || !preview.title) return null
      const cleanTitle = preview.title.replace(/\s*[-–|]\s*Twitch\s*$/i, '').trim()
      if (!cleanTitle || /^twitch$/i.test(cleanTitle)) return null

      const clippedByMatch = preview.description
        ? /clipped by\s+([^\s·.,!?]+)/i.exec(preview.description)
        : null
      const creatorName = clippedByMatch?.[1] || 'Twitch'

      return {
        id: slug,
        url: clipUrl,
        title: cleanTitle,
        creatorName,
        thumbnailUrl: sanitizeTwitchClipThumbnailUrl(preview.imageUrl)
      }
    } catch {
      return null
    }
  }
}
