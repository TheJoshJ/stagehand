import { describe, expect, it } from 'vitest'
import {
  BADGE_META,
  FALLBACK_COLORS,
  SEVEN_TV_FILLER_RE,
  normalizeChatBadges,
  parseEventSubMessageParts,
  parseIrcBadgesTag,
  pickFallbackColor,
  type ResolvedBadge
} from './chatNormalize'

describe('chatNormalize', () => {
  describe('pickFallbackColor', () => {
    it('returns a deterministic color from FALLBACK_COLORS for a given userId', () => {
      const a = pickFallbackColor('123456')
      const b = pickFallbackColor('123456')
      expect(a).toBe(b)
      expect(FALLBACK_COLORS).toContain(a)
    })

    it('handles empty and varied user ids cleanly', () => {
      expect(FALLBACK_COLORS).toContain(pickFallbackColor(''))
      const seen = new Set(
        ['1', '2', '3', '4', '5', '6', '100', '999', 'broadcaster-demo', 'chatter-42'].map(
          pickFallbackColor
        )
      )
      expect(seen.size).toBeGreaterThan(1)
    })
  })

  describe('SEVEN_TV_FILLER_RE and parseEventSubMessageParts', () => {
    it('strips 7TV invisible filler codepoints from fallback text when parts are empty', () => {
      const raw = `hello\u{E0000} world\u034f   `
      const result = parseEventSubMessageParts(raw, [])
      expect(result).toEqual({ text: 'hello world' })
      expect(SEVEN_TV_FILLER_RE.test(result.text)).toBe(false)
    })

    it('parses text and emote parts with accurate offsets and encoded URLs', () => {
      const result = parseEventSubMessageParts('ignored fallback', [
        { type: 'text', text: 'gg ' },
        { type: 'emote', text: 'Kappa', emote: { id: '25' } },
        { type: 'text', text: ' nice ' },
        { type: 'emote', text: 'emotesv2_abc', emote: { id: 'emotesv2_a/b' } }
      ])

      expect(result.text).toBe('gg Kappa nice emotesv2_abc')
      expect(result.twitchEmotes).toEqual([
        {
          id: '25',
          start: 3,
          end: 7,
          url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0'
        },
        {
          id: 'emotesv2_a/b',
          start: 14,
          end: 25,
          url: 'https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_a%2Fb/default/dark/2.0'
        }
      ])
    })

    it('adjusts emote offsets when 7TV filler characters are stripped from preceding text parts', () => {
      const result = parseEventSubMessageParts('ignored', [
        { type: 'text', text: `hi \u{E0000}\u034f` },
        { type: 'emote', text: 'LUL', emote: { id: '425618' } },
        { type: 'text', text: ` \u{E0000} ` }
      ])

      expect(result.text).toBe('hi LUL')
      expect(result.twitchEmotes).toEqual([
        {
          id: '425618',
          start: 3,
          end: 5,
          url: 'https://static-cdn.jtvnw.net/emoticons/v2/425618/default/dark/2.0'
        }
      ])
    })

    it('omits twitchEmotes when there are no emote parts', () => {
      const result = parseEventSubMessageParts('fallback', [
        { type: 'text', text: 'just text' }
      ])
      expect(result).toEqual({ text: 'just text', twitchEmotes: undefined })
    })
  })

  describe('normalizeChatBadges', () => {
    it('maps known badges to BADGE_META and ignores unknown badge ids', () => {
      const res = normalizeChatBadges({
        moderator: '1',
        vip: '1',
        subscriber: '12',
        'bits-leader': '1'
      })

      expect(res.badges).toEqual([
        { id: 'moderator', ...BADGE_META.moderator },
        { id: 'vip', ...BADGE_META.vip },
        { id: 'subscriber', ...BADGE_META.subscriber }
      ])
      expect(res.isBroadcaster).toBe(false)
      expect(res.isMod).toBe(true)
      expect(res.isVip).toBe(true)
      expect(res.isSubscriber).toBe(true)
    })

    it('marks broadcaster as both broadcaster and mod', () => {
      const res = normalizeChatBadges({ broadcaster: '1' })
      expect(res.badges).toEqual([{ id: 'broadcaster', ...BADGE_META.broadcaster }])
      expect(res.isBroadcaster).toBe(true)
      expect(res.isMod).toBe(true)
      expect(res.isVip).toBe(false)
      expect(res.isSubscriber).toBe(false)
    })

    it('treats founder badge as subscriber', () => {
      const res = normalizeChatBadges({ founder: '0', partner: '1' })
      expect(res.badges).toEqual([
        { id: 'founder', ...BADGE_META.founder },
        { id: 'partner', ...BADGE_META.partner }
      ])
      expect(res.isSubscriber).toBe(true)
      expect(res.isMod).toBe(false)
    })

    it('handles null or undefined badges safely', () => {
      expect(normalizeChatBadges(null)).toEqual({
        badges: [],
        isBroadcaster: false,
        isMod: false,
        isVip: false,
        isSubscriber: false
      })
      expect(normalizeChatBadges(undefined).badges).toEqual([])
    })

    it('includes every resolved Twitch badge in exact order with imageUrl, version, label, and optional color', () => {
      const catalog: Record<string, ResolvedBadge> = {
        'broadcaster/1': {
          title: 'Broadcaster',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/broadcaster/2'
        },
        'subscriber/3006': {
          title: '6-Month Tier 3 Subscriber',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/sub-3006/2'
        },
        'bits/1000': {
          title: 'cheer 1000',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/bits-1000/2'
        },
        'sub-gifter/50': {
          title: '50 Gift Subs',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/sub-gifter-50/2'
        },
        'hype-train/1': {
          title: 'Current Hype Train Conductor',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/hype-train-1/2'
        },
        'artist-badge/1': {
          title: 'Artist',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/artist/2'
        }
      }

      const resolver = {
        resolve: (setId: string, version: string) => catalog[`${setId}/${version}`] ?? null
      }

      const res = normalizeChatBadges(
        {
          broadcaster: '1',
          subscriber: '3006',
          bits: '1000',
          'sub-gifter': '50',
          'hype-train': '1',
          'artist-badge': '1'
        },
        resolver
      )

      expect(res.badges).toEqual([
        {
          id: 'broadcaster',
          version: '1',
          label: 'Broadcaster',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/broadcaster/2',
          color: BADGE_META.broadcaster.color
        },
        {
          id: 'subscriber',
          version: '3006',
          label: '6-Month Tier 3 Subscriber',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/sub-3006/2',
          color: BADGE_META.subscriber.color
        },
        {
          id: 'bits',
          version: '1000',
          label: 'cheer 1000',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/bits-1000/2'
        },
        {
          id: 'sub-gifter',
          version: '50',
          label: '50 Gift Subs',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/sub-gifter-50/2'
        },
        {
          id: 'hype-train',
          version: '1',
          label: 'Current Hype Train Conductor',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/hype-train-1/2'
        },
        {
          id: 'artist-badge',
          version: '1',
          label: 'Artist',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/artist/2'
        }
      ])
      expect(res.isBroadcaster).toBe(true)
      expect(res.isMod).toBe(true)
      expect(res.isVip).toBe(false)
      expect(res.isSubscriber).toBe(true)
    })

    it('falls back to BADGE_META per badge when resolver returns null and preserves role flags', () => {
      const res = normalizeChatBadges(
        {
          moderator: '1',
          vip: '1',
          subscriber: '12',
          predictions: 'blue-1'
        },
        (setId, version) =>
          setId === 'predictions' && version === 'blue-1'
            ? {
                title: 'Predicted Blue',
                imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/pred-blue/2'
              }
            : null
      )

      expect(res.badges).toEqual([
        { id: 'moderator', ...BADGE_META.moderator },
        { id: 'vip', ...BADGE_META.vip },
        { id: 'subscriber', ...BADGE_META.subscriber },
        {
          id: 'predictions',
          version: 'blue-1',
          label: 'Predicted Blue',
          imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/pred-blue/2'
        }
      ])
      expect(res.isBroadcaster).toBe(false)
      expect(res.isMod).toBe(true)
      expect(res.isVip).toBe(true)
      expect(res.isSubscriber).toBe(true)
    })
  })

  describe('parseIrcBadgesTag', () => {
    it('preserves badge set ids, versions, and Twitch order from IRC badges tag', () => {
      const parsed = parseIrcBadgesTag('broadcaster/1,subscriber/12,bits/1000,predictions/pink-2')
      expect(Object.entries(parsed)).toEqual([
        ['broadcaster', '1'],
        ['subscriber', '12'],
        ['bits', '1000'],
        ['predictions', 'pink-2']
      ])
      expect(parseIrcBadgesTag('')).toEqual({})
    })
  })
})
