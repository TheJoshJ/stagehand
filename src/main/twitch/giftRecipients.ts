import type { GiftRecipient, StreamEvent } from '@shared/types'

const MAX_PENDING_GIFTS = 50

/** Feed event ID for a batch of gifted subs, so later recipient notices can find it. */
export function giftEventId(giftId: string): string {
  return `gift-${giftId}`
}

/**
 * Twitch announces a gift batch once, then sends one notice per recipient. This joins
 * them by gift ID, holding recipients whose notice arrives before the batch does.
 */
export class GiftRecipientTracker {
  private pending = new Map<string, GiftRecipient[]>()

  /** Attaches any recipients that arrived before their gift event. */
  attachPending(event: StreamEvent): StreamEvent {
    const early = this.pending.get(event.id)
    if (!early) return event
    this.pending.delete(event.id)
    return { ...event, meta: { ...event.meta, giftRecipients: early } }
  }

  /** Records a recipient and returns the updated event, or null when there is nothing to update. */
  add(events: StreamEvent[], giftId: string, recipient: GiftRecipient): StreamEvent | null {
    const id = giftEventId(giftId)
    const event = events.find((e) => e.id === id)
    const known = event ? (event.meta?.giftRecipients ?? []) : (this.pending.get(id) ?? [])
    if (known.some((r) => r.userId === recipient.userId)) return null
    const next = [...known, recipient]
    if (event) {
      event.meta = { ...event.meta, giftRecipients: next }
      return event
    }
    this.pending.set(id, next)
    if (this.pending.size > MAX_PENDING_GIFTS) {
      const oldest = this.pending.keys().next().value
      if (oldest) this.pending.delete(oldest)
    }
    return null
  }
}
