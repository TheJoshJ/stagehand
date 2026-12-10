import type { ApiClient } from '@twurple/api'
import { describe, expect, it, vi } from 'vitest'
import { TwitchClipService } from './twitchClipService'

vi.mock('../net/linkPreview', () => ({
  fetchLinkPreview: vi.fn()
}))

import { fetchLinkPreview } from '../net/linkPreview'

describe('TwitchClipService', () => {
  it('returns null for invalid slugs and returns demo preview in demo mode', async () => {
    const svc = new TwitchClipService({
      isDemoMode: () => true,
      getApiClient: () => null
    })

    expect(await svc.getClip('bad')).toBeNull()
    expect(await svc.getClip('bad/slug')).toBeNull()

    const demo = await svc.getClip('ValidSlug1234')
    expect(demo?.id).toBe('ValidSlug1234')
    expect(demo?.broadcasterName).toBe('Stagehand Demo')
  })

  it('fetches via Helix and caches subsequent lookups', async () => {
    const getClipByIdBatched = vi.fn().mockResolvedValue({
      id: 'HelixClip1234',
      url: 'https://clips.twitch.tv/HelixClip1234',
      title: 'Sick Play',
      creatorDisplayName: 'Viewer1',
      broadcasterDisplayName: 'Streamer',
      thumbnailUrl: 'https://clips-media-assets2.twitch.tv/thumb.jpg',
      duration: 24.6,
      views: 42
    })
    const apiClient = { clips: { getClipByIdBatched } } as unknown as ApiClient
    const svc = new TwitchClipService({
      isDemoMode: () => false,
      getApiClient: () => apiClient
    })

    const first = await svc.getClip('HelixClip1234')
    const second = await svc.getClip('HelixClip1234')

    expect(first?.title).toBe('Sick Play')
    expect(first?.durationSeconds).toBe(25)
    expect(second).toEqual(first)
    expect(getClipByIdBatched).toHaveBeenCalledTimes(1)
  })

  it('falls back to OG link preview in unauthenticated mode', async () => {
    vi.mocked(fetchLinkPreview).mockResolvedValueOnce({
      ok: true,
      url: 'https://clips.twitch.tv/AnonClip1234',
      title: 'Funny Moment - Twitch',
      description: 'Clipped by CoolUser',
      imageUrl: 'https://clips-media-assets2.twitch.tv/og.jpg'
    })
    const svc = new TwitchClipService({
      isDemoMode: () => false,
      getApiClient: () => null
    })

    const clip = await svc.getClip('AnonClip1234')
    expect(clip).toEqual({
      id: 'AnonClip1234',
      url: 'https://clips.twitch.tv/AnonClip1234',
      title: 'Funny Moment',
      creatorName: 'CoolUser',
      thumbnailUrl: 'https://clips-media-assets2.twitch.tv/og.jpg'
    })
  })
})
