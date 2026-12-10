import { describe, expect, it } from 'vitest'
import {
  extractTwitchClipLinks,
  extractTwitchClipSlug,
  sanitizeTwitchClipThumbnailUrl
} from './twitchClip'

describe('twitchClip helpers', () => {
  it('extracts slugs from channel clip URLs and clips.twitch.tv URLs', () => {
    expect(
      extractTwitchClipSlug(
        'https://www.twitch.tv/thersguy/clip/OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW'
      )
    ).toBe('OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW')

    expect(
      extractTwitchClipSlug(
        'https://twitch.tv/thersguy/clip/OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW?filter=clips&range=7d'
      )
    ).toBe('OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW')

    expect(
      extractTwitchClipSlug('https://clips.twitch.tv/OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW')
    ).toBe('OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW')

    expect(
      extractTwitchClipSlug(
        'https://clips.twitch.tv/embed?clip=OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW&parent=twitch.tv'
      )
    ).toBe('OpenCooperativeHamburgerTinyFace-24P3pI2t6hGCYTKW')
  })

  it('rejects non-clip Twitch URLs and non-Twitch hosts', () => {
    expect(extractTwitchClipSlug('https://www.twitch.tv/thersguy')).toBeNull()
    expect(extractTwitchClipSlug('https://www.twitch.tv/videos/123456')).toBeNull()
    expect(extractTwitchClipSlug('https://evil.example/thersguy/clip/FakeSlug1234')).toBeNull()
    expect(extractTwitchClipSlug('https://clips.twitch.tv/embed')).toBeNull()
  })

  it('extracts deduplicated clip links from chat text and strips trailing punctuation', () => {
    const text =
      'Look at this (https://www.twitch.tv/thersguy/clip/AlphaClip-1234), and again https://clips.twitch.tv/AlphaClip-1234! Also https://clips.twitch.tv/BetaClip_5678.'
    expect(extractTwitchClipLinks(text)).toEqual([
      {
        slug: 'AlphaClip-1234',
        url: 'https://www.twitch.tv/thersguy/clip/AlphaClip-1234'
      },
      {
        slug: 'BetaClip_5678',
        url: 'https://clips.twitch.tv/BetaClip_5678'
      }
    ])
  })

  it('only allows trusted HTTPS Twitch CDN clip thumbnails', () => {
    expect(
      sanitizeTwitchClipThumbnailUrl(
        'https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/foo-preview-480x272.jpg'
      )
    ).toBe('https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/foo-preview-480x272.jpg')
    expect(
      sanitizeTwitchClipThumbnailUrl('https://clips-media-assets2.twitch.tv/abc-preview.jpg')
    ).toBe('https://clips-media-assets2.twitch.tv/abc-preview.jpg')
    expect(sanitizeTwitchClipThumbnailUrl('http://static-cdn.jtvnw.net/foo.jpg')).toBeUndefined()
    expect(sanitizeTwitchClipThumbnailUrl('https://evil.example/foo.jpg')).toBeUndefined()
  })
})
