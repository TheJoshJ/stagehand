import { describe, expect, it, vi } from 'vitest'
import {
  createDemoFollowedDirectory,
  FollowedChannelsManager,
  type FollowedChannelsApiLike
} from './followedChannels'

function makeApi(overrides?: Partial<FollowedChannelsApiLike>): FollowedChannelsApiLike {
  return {
    streams: {
      getFollowedStreams: vi.fn().mockResolvedValue({
        data: [
          {
            userId: '101',
            userName: 'alpha',
            userDisplayName: 'Alpha',
            title: 'Live stream A',
            gameName: 'RuneScape',
            viewers: 500,
            thumbnailUrl: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_alpha-{width}x{height}.jpg',
            startDate: new Date('2026-12-09T12:00:00Z')
          },
          {
            userId: '102',
            userName: 'beta',
            userDisplayName: 'Beta',
            title: 'Live stream B',
            gameName: 'Just Chatting',
            viewers: 1200,
            startDate: new Date('2026-12-09T11:00:00Z')
          }
        ]
      })
    },
    channels: {
      getFollowedChannels: vi.fn().mockResolvedValue({
        data: [
          { broadcasterId: '101', broadcasterName: 'alpha', broadcasterDisplayName: 'Alpha' },
          { broadcasterId: '102', broadcasterName: 'beta', broadcasterDisplayName: 'Beta' },
          { broadcasterId: '103', broadcasterName: 'gamma', broadcasterDisplayName: 'Gamma' }
        ]
      })
    },
    subscriptions: {
      checkUserSubscription: vi.fn(async (_uid, targetId) =>
        targetId === '101' ? { tier: '1000', isGift: false } : null
      )
    },
    users: {
      getUsersByIds: vi.fn(async () => [
        { id: '101', profilePictureUrl: 'https://static-cdn.jtvnw.net/jtv_user_pictures/alpha.png' },
        { id: '102', profilePictureUrl: 'https://evil.example/spoof.png' },
        { id: '103', profilePictureUrl: 'https://static-cdn.jtvnw.net/jtv_user_pictures/gamma.png' }
      ])
    },
    ...overrides
  }
}

describe('FollowedChannelsManager', () => {
  it('merges live streams, offline follows, and subscription status sorted cleanly', async () => {
    const mgr = new FollowedChannelsManager()
    const api = makeApi()
    const dir = await mgr.fetchDirectory({
      apiClient: api,
      userId: 'me',
      grantedScopes: ['user:read:follows', 'user:read:subscriptions']
    })

    expect(dir.missingFollowsScope).toBe(false)
    expect(dir.missingSubsScope).toBe(false)
    // Subscribed live ('alpha') comes before unsubscribed live ('beta'), then offline ('gamma')
    expect(dir.channels.map((c) => c.broadcasterLogin)).toEqual(['alpha', 'beta', 'gamma'])
    expect(dir.channels[0]).toMatchObject({
      isLive: true,
      isSubscribed: true,
      subTier: '1000',
      profileImageUrl: 'https://static-cdn.jtvnw.net/jtv_user_pictures/alpha.png',
      thumbnailUrl: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_alpha-320x180.jpg'
    })
    expect(dir.channels[1]).toMatchObject({ isLive: true, isSubscribed: false, viewerCount: 1200 })
    expect(dir.channels[1].profileImageUrl).toBeUndefined()
    expect(dir.channels[2]).toMatchObject({
      isLive: false,
      isSubscribed: false,
      profileImageUrl: 'https://static-cdn.jtvnw.net/jtv_user_pictures/gamma.png'
    })
  })

  it('detects missing user:read:follows scope cleanly without calling Twitch', async () => {
    const mgr = new FollowedChannelsManager()
    const api = makeApi()
    const dir = await mgr.fetchDirectory({
      apiClient: api,
      userId: 'me',
      grantedScopes: ['user:read:chat', 'user:write:chat']
    })

    expect(dir.missingFollowsScope).toBe(true)
    expect(dir.missingSubsScope).toBe(true)
    expect(dir.channels).toEqual([])
    expect(api.streams.getFollowedStreams).not.toHaveBeenCalled()
  })

  it('gracefully falls back when user:read:subscriptions returns 401/403', async () => {
    const mgr = new FollowedChannelsManager()
    const api = makeApi({
      subscriptions: {
        checkUserSubscription: vi.fn().mockRejectedValue(
          Object.assign(new Error('Forbidden'), { statusCode: 403 })
        )
      }
    })
    const dir = await mgr.fetchDirectory({
      apiClient: api,
      userId: 'me',
      grantedScopes: []
    })

    expect(dir.missingFollowsScope).toBe(false)
    expect(dir.missingSubsScope).toBe(true)
    expect(dir.channels.map((c) => c.broadcasterLogin)).toEqual(['beta', 'alpha', 'gamma'])
  })

  it('caches directory between calls and reuses subscription cache on forceRefresh', async () => {
    const mgr = new FollowedChannelsManager()
    const api = makeApi()

    await mgr.fetchDirectory({ apiClient: api, userId: 'me' })
    await mgr.fetchDirectory({ apiClient: api, userId: 'me' })
    expect(api.streams.getFollowedStreams).toHaveBeenCalledTimes(1)

    await mgr.fetchDirectory({ apiClient: api, userId: 'me', forceRefresh: true })
    expect(api.streams.getFollowedStreams).toHaveBeenCalledTimes(2)
    // Subscriptions were cached across forceRefresh
    expect(api.subscriptions.checkUserSubscription).toHaveBeenCalledTimes(3)
  })

  it('provides a populated demo directory with subscribed, followed, and offline channels', () => {
    const demo = createDemoFollowedDirectory()
    expect(demo.missingFollowsScope).toBe(false)
    expect(demo.channels.some((c) => c.isLive && c.isSubscribed)).toBe(true)
    expect(demo.channels.some((c) => c.isLive && !c.isSubscribed)).toBe(true)
    expect(demo.channels.some((c) => !c.isLive)).toBe(true)
  })
})
