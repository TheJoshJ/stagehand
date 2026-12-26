import { describe, expect, it } from 'vitest'

import { matchedAlias, matchParts } from './match-parts'

const marked = (text: string, query: string) =>
  matchParts(text, query)
    .map((p) => (p.hit ? `[${p.text}]` : p.text))
    .join('')

describe('matchParts', () => {
  it('marks the match and keeps the original letters', () => {
    expect(marked('Automations', 'au')).toBe('[Au]tomations')
    expect(marked('Open #thersguy chat', '#THERS')).toBe('Open [#thers]guy chat')
  })

  it('prefers the start of a word over an earlier match inside one', () => {
    expect(marked('Automations settings', 's')).toBe('Automations [s]ettings')
    expect(marked('Unmute sounds', 'ute')).toBe('Unm[ute] sounds')
  })

  it('marks each word when the query is not in the text as typed', () => {
    expect(marked('Pop out Chat', 'chat pop')).toBe('[Pop] out [Chat]')
  })

  it('leaves text alone when only a keyword matched, or nothing was typed', () => {
    expect(matchParts('Mixer', 'au')).toEqual([{ text: 'Mixer', hit: false }])
    expect(matchParts('Mixer', '  ')).toEqual([{ text: 'Mixer', hit: false }])
  })
})

describe('matchedAlias', () => {
  const mixer = 'obs audio mixer volume mute'

  it('names the hidden word that matched, whole', () => {
    expect(matchedAlias('Mixer Open panel', mixer, 'au')).toBe('audio')
    expect(matchedAlias('Mixer Open panel', mixer, 'audio mix')).toBe('audio')
    expect(matchedAlias('Sound', mixer, 'audio mix')).toBe('audio mixer')
    expect(matchedAlias('Mixer Open panel', mixer, 'mixer vol')).toBe('volume')
    expect(matchedAlias('Rules', 'Connects events, (hotkeys) and more.', 'hot')).toBe('hotkeys')
  })

  it('stays empty when the visible text already matches', () => {
    expect(matchedAlias('Mixer Open panel', mixer, 'mix')).toBe('')
    expect(matchedAlias('Mixer Open panel', mixer, '')).toBe('')
  })
})
