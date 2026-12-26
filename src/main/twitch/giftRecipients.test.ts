import { describe, expect, it, vi } from 'vitest'
import type { StreamEvent } from '@shared/types'
import { AnonTwitchChatClient } from './anonChatClient'
import { giftEventId, GiftRecipientTracker } from './giftRecipients'

const person = (n: number) => ({ userId: String(n), userDisplayName: `Viewer${n}` })
const gift = (id: string): StreamEvent => ({
  id: giftEventId(id),
  type: 'gift_sub',
  timestamp: 1,
  userId: '9',
  userName: 'gifter',
  userDisplayName: 'Gifter',
  headline: 'Gifted 3 Tier 1 Subs!',
  meta: { giftCount: 3 }
})

describe('GiftRecipientTracker', () => {
  it('joins recipients to their own gift whether they arrive before or after it', () => {
    const tracker = new GiftRecipientTracker()
    expect(tracker.add([], 'a', person(1))).toBeNull()
    const events = [tracker.attachPending(gift('a')), tracker.attachPending(gift('b'))]
    expect(tracker.add(events, 'a', person(2))?.id).toBe('gift-a')
    expect(tracker.add(events, 'a', person(2))).toBeNull()
    expect(events[0].meta).toEqual({ giftCount: 3, giftRecipients: [person(1), person(2)] })
    expect(events[1].meta?.giftRecipients).toBeUndefined()
  })
})

describe('anonymous chat gift notices', () => {
  it('reports one event per batch and each recipient by gift ID', () => {
    const onStreamEvent = vi.fn()
    const onGiftRecipient = vi.fn()
    const client = new AnonTwitchChatClient('zuk', {
      onStatusChange: vi.fn(),
      onChatMessage: vi.fn(),
      onChatDeleted: vi.fn(),
      onUserCleared: vi.fn(),
      onStreamEvent,
      onGiftRecipient
    })
    const notice = (tags: string) =>
      (client as unknown as { handleRawLine(line: string, old: boolean): void }).handleRawLine(
        `@user-id=9;login=gifter;display-name=Gifter;msg-param-sub-plan=1000;${tags} :tmi.twitch.tv USERNOTICE #zuk`,
        false
      )
    const to = (n: number) =>
      `msg-param-recipient-id=${n};msg-param-recipient-user-name=viewer${n};msg-param-recipient-display-name=Viewer${n}`

    notice('id=1;msg-id=submysterygift;msg-param-mass-gift-count=2;msg-param-community-gift-id=77')
    notice(`id=2;msg-id=subgift;msg-param-community-gift-id=77;${to(1)}`)
    notice(`id=3;msg-id=subgift;msg-param-community-gift-id=77;${to(2)}`)
    notice(`id=4;msg-id=subgift;${to(3)}`)

    expect(onStreamEvent.mock.calls.map(([e]) => [e.id, e.headline])).toEqual([
      ['gift-77', 'Gifted 2 Tier 1 Subs!'],
      ['4', 'Gifted a Tier 1 Sub to Viewer3!']
    ])
    expect(onGiftRecipient.mock.calls).toEqual([
      ['77', person(1)],
      ['77', person(2)]
    ])
  })
})
