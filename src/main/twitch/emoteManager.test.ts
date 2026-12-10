import { describe, expect, it, vi } from 'vitest'
import { EmoteManager, parseBttvEmotes, parseFfzSets, parseSevenTvEmoteSet } from './emoteManager'

describe('EmoteManager (7TV + BTTV + FFZ)', () => {
  it('parses BTTV and FFZ payloads cleanly', () => {
    const bttv = parseBttvEmotes([
      { id: 'abc123', code: 'KEKW' },
      { id: 'def456', code: 'catJAM', animated: true }
    ])
    expect(bttv.KEKW).toEqual({
      id: 'abc123',
      name: 'KEKW',
      url: 'https://cdn.betterttv.net/emote/abc123/2x',
      provider: 'bttv'
    })

    const ffz = parseFfzSets(
      {
        '3': {
          emoticons: [
            { id: 42, name: 'LULW', urls: { '1': '//cdn.frankerfacez.com/emote/42/1', '2': '//cdn.frankerfacez.com/emote/42/2' } }
          ]
        },
        '99': {
          emoticons: [{ id: 77, name: 'Unused', urls: { '2': 'https://cdn.frankerfacez.com/emote/77/2' } }]
        }
      },
      [3]
    )
    expect(ffz.LULW).toEqual({
      id: '42',
      name: 'LULW',
      url: 'https://cdn.frankerfacez.com/emote/42/2',
      provider: 'ffz'
    })
    expect(ffz.Unused).toBeUndefined()

    const stv = parseSevenTvEmoteSet({
      emotes: [{ id: 's1', name: 'OverlayHat', flags: 1 }]
    })
    expect(stv.OverlayHat?.zeroWidth).toBe(true)
    expect(stv.OverlayHat?.provider).toBe('7tv')
  })

  it('loads global + channel emotes across 7TV, BTTV, and FFZ and preserves per-provider maps', async () => {
    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url)
      const okJson = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })

      if (s === 'https://7tv.io/v3/emote-sets/global') {
        return okJson({ emotes: [{ id: '7g1', name: 'SharedCode', flags: 0 }] })
      }
      if (s === 'https://api.betterttv.net/3/cached/emotes/global') {
        return okJson([{ id: 'bg1', code: 'SharedCode' }, { id: 'bg2', code: 'BttvGlobal' }])
      }
      if (s === 'https://api.frankerfacez.com/v1/set/global') {
        return okJson({
          default_sets: [3],
          sets: {
            '3': {
              emoticons: [{ id: 10, name: 'FfzGlobal', urls: { '2': '//cdn.frankerfacez.com/emote/10/2' } }]
            }
          }
        })
      }
      if (s === 'https://7tv.io/v3/users/twitch/999') {
        return okJson({ emote_set: { emotes: [{ id: '7c1', name: 'SevenChan', flags: 0 }] } })
      }
      if (s === 'https://api.betterttv.net/3/cached/users/twitch/999') {
        return okJson({
          channelEmotes: [{ id: 'bc1', code: 'BttvChan' }],
          sharedEmotes: [{ id: 'bs1', code: 'BttvShared' }]
        })
      }
      if (s === 'https://api.frankerfacez.com/v1/room/id/999') {
        return okJson({
          sets: {
            '55': {
              emoticons: [{ id: 55, name: 'FfzChan', urls: { '2': 'https://cdn.frankerfacez.com/emote/55/2' } }]
            }
          }
        })
      }
      return new Response('', { status: 404 })
    }) as unknown as typeof fetch

    const updates: ReturnType<EmoteManager['getCatalog']>[] = []
    const mgr = new EmoteManager((cat) => updates.push(cat), fakeFetch)
    await mgr.loadForChannel('999')

    const catalog = mgr.getCatalog()
    expect(catalog.channelId).toBe('999')
    expect(catalog.emotes.SevenChan?.provider).toBe('7tv')
    expect(catalog.emotes.BttvChan?.provider).toBe('bttv')
    expect(catalog.emotes.BttvShared?.provider).toBe('bttv')
    expect(catalog.emotes.BttvGlobal?.provider).toBe('bttv')
    expect(catalog.emotes.FfzChan?.provider).toBe('ffz')
    expect(catalog.emotes.FfzGlobal?.provider).toBe('ffz')
    // Overlapping code resolves to 7TV in merged map, while BTTV keeps its own copy in byProvider
    expect(catalog.emotes.SharedCode?.provider).toBe('7tv')
    expect(catalog.byProvider?.['7tv'].SharedCode?.id).toBe('7g1')
    expect(catalog.byProvider?.bttv.SharedCode?.id).toBe('bg1')
  })
})
