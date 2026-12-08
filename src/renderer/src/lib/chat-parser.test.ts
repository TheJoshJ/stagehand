import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TRUSTED_PREVIEW_HOSTS,
  isTrustedPreviewUrl,
  normalizeHostInput,
  parseChatMessage
} from './chat-parser'
import type { EmoteInfo } from '@shared/types'

const EMOTES: Record<string, EmoteInfo> = {
  catJAM: { id: 'e1', name: 'catJAM', url: 'https://cdn.7tv.app/emote/e1/2x.webp', provider: '7tv' },
  cvHazmat: {
    id: 'e2',
    name: 'cvHazmat',
    url: 'https://cdn.7tv.app/emote/e2/2x.webp',
    zeroWidth: true,
    provider: '7tv'
  }
}

describe('chat-parser', () => {
  it('links URLs and strips trailing sentence punctuation cleanly', () => {
    const tokens = parseChatMessage('check (imgur.com/abc) and https://youtu.be/xyz!', undefined, {})
    const links = tokens.filter((t) => t.type === 'link')
    expect(links).toEqual([
      { type: 'link', display: 'imgur.com/abc', href: 'https://imgur.com/abc' },
      { type: 'link', display: 'https://youtu.be/xyz', href: 'https://youtu.be/xyz' }
    ])
  })

  it('avoids false-positive links on version numbers and filenames', () => {
    const tokens = parseChatMessage('running v1.2.3 on script.py and readme.md at 1.50', undefined, {})
    expect(tokens.some((t) => t.type === 'link')).toBe(false)
  })

  it('stacks zero-width 7TV emotes onto preceding Twitch or 7TV emotes', () => {
    const tokens = parseChatMessage('Kappa cvHazmat catJAM cvHazmat', [
      { id: '25', start: 0, end: 4, url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0' }
    ], EMOTES)

    const emoteTokens = tokens.filter((t) => t.type === 'emote')
    expect(emoteTokens).toHaveLength(2)
    expect(emoteTokens[0].emote.name).toBe('Kappa')
    expect(emoteTokens[0].overlays.map((o) => o.name)).toEqual(['cvHazmat'])
    expect(emoteTokens[1].emote.name).toBe('catJAM')
    expect(emoteTokens[1].overlays.map((o) => o.name)).toEqual(['cvHazmat'])
  })

  it('normalizes trusted preview hosts and matches subdomains safely', () => {
    expect(normalizeHostInput('https://www.imgur.com/a/123')).toBe('imgur.com')
    expect(normalizeHostInput('not a host')).toBeNull()
    expect(isTrustedPreviewUrl('https://i.imgur.com/abc.png', DEFAULT_TRUSTED_PREVIEW_HOSTS)).toBe(true)
    expect(isTrustedPreviewUrl('https://evil-imgur.com/x.png', DEFAULT_TRUSTED_PREVIEW_HOSTS)).toBe(false)
    expect(isTrustedPreviewUrl('javascript:alert(1)', DEFAULT_TRUSTED_PREVIEW_HOSTS)).toBe(false)
  })
})
