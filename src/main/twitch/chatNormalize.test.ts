import { describe, expect, it } from 'vitest'
import {
  BADGE_META,
  FALLBACK_COLORS,
  SEVEN_TV_FILLER_RE,
  normalizeChatBadges,
  parseEventSubMessageParts,
  pickFallbackColor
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
  })
})
