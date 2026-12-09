import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TwitchBadgeManager,
  parseIvrBadgeSets,
  sanitizeBadgeImageUrl,
  type BadgeApiClientLike,
  type HelixBadgeSetLike
} from './badgeManager'
import { BADGE_META } from './chatNormalize'

function makeHelixSet(
  id: string,
  versions: Array<{ id: string; title: string; url2x?: string; url1x?: string }>
): HelixBadgeSetLike {
  return {
    id,
    versions: versions.map((v) => ({
      id: v.id,
      title: v.title,
      getImageUrl: (scale: 1 | 2 | 4) => {
        if (scale === 2) return v.url2x ?? ''
        if (scale === 1) return v.url1x ?? ''
        return ''
      }
    }))
  }
}

function mockFetchResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body
  } as Response
}

describe('badgeManager', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('sanitizeBadgeImageUrl', () => {
    it('accepts valid https://static-cdn.jtvnw.net/ URLs', () => {
      const url = 'https://static-cdn.jtvnw.net/badges/v1/5d9f2208-5dd8-11e7-8513-2ff4adfae661/2'
      expect(sanitizeBadgeImageUrl(url)).toBe(url)
    })

    it('rejects non-https, untrusted hosts, ports, credentials, and malformed URLs', () => {
      const badUrls = [
        'http://static-cdn.jtvnw.net/badges/v1/abc/2',
        'https://static-cdn.jtvnw.net.evil.com/badges/v1/abc/2',
        'https://evil.com/https://static-cdn.jtvnw.net/badges/v1/abc/2',
        'https://user:pass@static-cdn.jtvnw.net/badges/v1/abc/2',
        'https://static-cdn.jtvnw.net:8443/badges/v1/abc/2',
        'javascript:alert(1)',
        'data:image/png;base64,AAAA',
        '',
        '   ',
        null,
        undefined,
        123
      ]

      for (const bad of badUrls) {
        expect(sanitizeBadgeImageUrl(bad)).toBeNull()
      }
    })
  })

  describe('parseIvrBadgeSets', () => {
    it('parses IVR JSON using 2x with 1x fallback and skips invalid URLs', () => {
      const map = parseIvrBadgeSets([
        {
          set_id: 'subscriber',
          versions: [
            {
              id: '12',
              title: '1-Year Subscriber',
              image_url_2x: 'https://static-cdn.jtvnw.net/badges/v1/sub-12/2',
              image_url_1x: 'https://static-cdn.jtvnw.net/badges/v1/sub-12/1'
            },
            {
              id: '3006',
              title: '6-Month Tier 3 Subscriber',
              image_url_2x: 'https://evil.example/fake/2',
              image_url_1x: 'https://static-cdn.jtvnw.net/badges/v1/sub-3006/1'
            },
            {
              id: '999',
              title: 'Untrusted Only',
              image_url_2x: 'http://static-cdn.jtvnw.net/insecure/2',
              image_url_1x: 'https://evil.example/fake/1'
            }
          ]
        }
      ])

      expect(map).not.toBeNull()
      expect(map?.get('subscriber')?.get('12')).toEqual({
        title: '1-Year Subscriber',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/sub-12/2'
      })
      expect(map?.get('subscriber')?.get('3006')).toEqual({
        title: '6-Month Tier 3 Subscriber',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/sub-3006/1'
      })
      expect(map?.get('subscriber')?.has('999')).toBe(false)
    })

    it('returns null for non-array payloads', () => {
      expect(parseIvrBadgeSets(null)).toBeNull()
      expect(parseIvrBadgeSets({ error: 'not found' })).toBeNull()
    })
  })

  describe('TwitchBadgeManager.loadWithApiClient', () => {
    it('overrides global subscriber & bits badges with custom channel badges and matches exact versions', async () => {
      const getGlobalBadges = vi.fn().mockResolvedValue([
        makeHelixSet('broadcaster', [
          {
            id: '1',
            title: 'Broadcaster',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/broadcaster/2'
          }
        ]),
        makeHelixSet('subscriber', [
          {
            id: '0',
            title: 'Global Sub',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/global-sub-0/2'
          },
          {
            id: '12',
            title: 'Global 1-Year Sub',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/global-sub-12/2'
          },
          {
            id: '3006',
            title: 'Global 6-Month Tier 3',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/global-sub-3006/2'
          }
        ]),
        makeHelixSet('bits', [
          {
            id: '1000',
            title: 'cheer 1000',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/global-bits-1000/2'
          }
        ])
      ])

      const getChannelBadges = vi.fn().mockResolvedValue([
        makeHelixSet('subscriber', [
          {
            id: '12',
            title: 'Custom 1-Year Sub',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/custom-sub-12/2'
          },
          {
            id: '3006',
            title: 'Custom 6-Month Tier 3',
            url2x: '',
            url1x: 'https://static-cdn.jtvnw.net/badges/v1/custom-sub-3006/1'
          }
        ]),
        makeHelixSet('bits', [
          {
            id: '1000',
            title: 'Custom 1K Bits',
            url2x: 'https://static-cdn.jtvnw.net/badges/v1/custom-bits-1000/2'
          }
        ])
      ])

      const apiClient: BadgeApiClientLike = {
        chat: { getGlobalBadges, getChannelBadges }
      }

      const manager = new TwitchBadgeManager()
      const updated = await manager.loadWithApiClient(apiClient, '12345')

      expect(updated).toBe(true)
      // Channel overrides global for subscriber/12, subscriber/3006 (with 1x fallback), and bits/1000
      expect(manager.resolve('subscriber', '12')).toEqual({
        title: 'Custom 1-Year Sub',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/custom-sub-12/2'
      })
      expect(manager.resolve('subscriber', '3006')).toEqual({
        title: 'Custom 6-Month Tier 3',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/custom-sub-3006/1'
      })
      expect(manager.resolve('bits', '1000')).toEqual({
        title: 'Custom 1K Bits',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/custom-bits-1000/2'
      })
      // Uncustomized subscriber version & global-only badges fall back to global
      expect(manager.resolve('subscriber', '0')).toEqual({
        title: 'Global Sub',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/global-sub-0/2'
      })
      expect(manager.resolve('broadcaster', '1')).toEqual({
        title: 'Broadcaster',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/broadcaster/2'
      })
    })

    it('caches global badges once per session and reloads channel badges when broadcasterId changes', async () => {
      const getGlobalBadges = vi.fn().mockResolvedValue([
        makeHelixSet('vip', [
          { id: '1', title: 'VIP', url2x: 'https://static-cdn.jtvnw.net/badges/v1/vip/2' }
        ])
      ])
      const getChannelBadges = vi.fn(async (broadcasterId: string) => [
        makeHelixSet('subscriber', [
          {
            id: '12',
            title: `Channel ${broadcasterId} Sub`,
            url2x: `https://static-cdn.jtvnw.net/badges/v1/ch-${broadcasterId}/2`
          }
        ])
      ])

      const apiClient: BadgeApiClientLike = {
        chat: { getGlobalBadges, getChannelBadges }
      }

      const manager = new TwitchBadgeManager()
      await manager.loadWithApiClient(apiClient, '100')
      await manager.loadWithApiClient(apiClient, '100') // same channel: no refetch
      expect(getGlobalBadges).toHaveBeenCalledTimes(1)
      expect(getChannelBadges).toHaveBeenCalledTimes(1)
      expect(manager.resolve('subscriber', '12')?.title).toBe('Channel 100 Sub')

      await manager.loadWithApiClient(apiClient, '200') // broadcaster changed
      expect(getGlobalBadges).toHaveBeenCalledTimes(1)
      expect(getChannelBadges).toHaveBeenCalledTimes(2)
      expect(getChannelBadges).toHaveBeenLastCalledWith('200')
      expect(manager.resolve('subscriber', '12')?.title).toBe('Channel 200 Sub')
    })

    it('rejects non-static-cdn.jtvnw.net URLs returned from Helix and fails gracefully on errors', async () => {
      const apiClient: BadgeApiClientLike = {
        chat: {
          getGlobalBadges: vi.fn().mockResolvedValue([
            makeHelixSet('turbo', [
              {
                id: '1',
                title: 'Turbo',
                url2x: 'https://attacker.example/turbo.png',
                url1x: 'http://static-cdn.jtvnw.net/insecure.png'
              }
            ])
          ]),
          getChannelBadges: vi.fn().mockRejectedValue(new Error('Helix unavailable'))
        }
      }

      const manager = new TwitchBadgeManager()
      await expect(manager.loadWithApiClient(apiClient, '999')).resolves.toBe(true)
      expect(manager.resolve('turbo', '1')).toBeNull()
    })
  })

  describe('TwitchBadgeManager.loadAnonymous', () => {
    it('loads global + channel badges via IVR (login then roomId) with Stagehand-Badges header', async () => {
      const fetchMock = vi.fn(async (url: string) => {
        if (url === 'https://api.ivr.fi/v2/twitch/badges/global') {
          return mockFetchResponse([
            {
              set_id: 'moderator',
              versions: [
                {
                  id: '1',
                  title: 'Moderator',
                  image_url_2x: 'https://static-cdn.jtvnw.net/badges/v1/mod/2'
                }
              ]
            },
            {
              set_id: 'subscriber',
              versions: [
                {
                  id: '12',
                  title: 'Global 12-Month',
                  image_url_2x: 'https://static-cdn.jtvnw.net/badges/v1/global-sub-12/2'
                }
              ]
            }
          ])
        }
        if (url === 'https://api.ivr.fi/v2/twitch/badges/channel?login=somechannel') {
          return mockFetchResponse([
            {
              set_id: 'subscriber',
              versions: [
                {
                  id: '12',
                  title: 'SomeChannel 1-Year',
                  image_url_2x: 'https://static-cdn.jtvnw.net/badges/v1/somechannel-sub-12/2'
                }
              ]
            }
          ])
        }
        if (url === 'https://api.ivr.fi/v2/twitch/badges/channel?id=55555') {
          return mockFetchResponse([
            {
              set_id: 'subscriber',
              versions: [
                {
                  id: '12',
                  title: 'SomeChannel Room 1-Year',
                  image_url_2x: 'https://static-cdn.jtvnw.net/badges/v1/room-sub-12/2'
                }
              ]
            }
          ])
        }
        return mockFetchResponse([], false, 404)
      })
      vi.stubGlobal('fetch', fetchMock)

      const manager = new TwitchBadgeManager()
      await manager.loadAnonymous('SomeChannel')

      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.ivr.fi/v2/twitch/badges/global',
        expect.objectContaining({
          headers: { 'User-Agent': 'Stagehand-Badges' }
        })
      )
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.ivr.fi/v2/twitch/badges/channel?login=somechannel',
        expect.objectContaining({
          headers: { 'User-Agent': 'Stagehand-Badges' }
        })
      )
      expect(manager.resolve('subscriber', '12')).toEqual({
        title: 'SomeChannel 1-Year',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/somechannel-sub-12/2'
      })
      expect(manager.resolve('moderator', '1')).toEqual({
        title: 'Moderator',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/mod/2'
      })

      // Upgrading with roomId fetches ?id=55555 without refetching global badges
      await manager.loadAnonymous('SomeChannel', '55555')
      const globalCalls = fetchMock.mock.calls.filter(
        ([u]) => u === 'https://api.ivr.fi/v2/twitch/badges/global'
      )
      expect(globalCalls).toHaveLength(1)
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.ivr.fi/v2/twitch/badges/channel?id=55555',
        expect.objectContaining({
          headers: { 'User-Agent': 'Stagehand-Badges' }
        })
      )
      expect(manager.resolve('subscriber', '12')).toEqual({
        title: 'SomeChannel Room 1-Year',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/room-sub-12/2'
      })
    })

    it('fails gracefully when offline or rate-limited and falls back to BADGE_META', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockRejectedValue(new Error('Network offline'))
      )

      const manager = new TwitchBadgeManager()
      await expect(manager.loadAnonymous('offline_channel', '777')).resolves.toBe(false)
      expect(manager.resolve('subscriber', '12')).toBeNull()
      expect(manager.resolveBadgeEntries({ moderator: '1', subscriber: '12', bits: '100' })).toEqual([
        { id: 'moderator', ...BADGE_META.moderator },
        { id: 'subscriber', ...BADGE_META.subscriber }
      ])
    })
  })
})
