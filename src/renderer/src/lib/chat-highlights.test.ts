import { expect, it } from 'vitest'
import type { ChatMessage } from '@shared/types'
import { DEFAULT_CHAT_HIGHLIGHT_RULES, matchChatHighlight } from './chat-highlights'

const rules = DEFAULT_CHAT_HIGHLIGHT_RULES.filter(r => r.condition === 'mentions_broadcaster')
const check = (text: string, viewer?: string, userName = 'guest') =>
  matchChatHighlight({ text, userName, isBroadcaster: userName === 'thersguy' } as ChatMessage, rules, 'thersguy', viewer)

it('highlights the signed-in viewer in other rooms, including replies from the host', () => {
  expect(check('@thersguy mining', 'alice')).toBeNull()
  expect(check('hi @ALICE!', 'alice', 'thersguy')).toBe(rules[0])
  expect(check('alice_2', 'alice')).toBeNull()
  expect(check('alice', 'alice', 'alice')).toBeNull()
})

it('preserves room mentions when signed out', () => {
  expect(check('hey thersguy')).toBe(rules[0])
  expect(check('@thersguy', undefined, 'thersguy')).toBeNull()
})
