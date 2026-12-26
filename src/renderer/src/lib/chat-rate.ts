import type { ChatMessage } from '@shared/types'

const MINUTE = 60_000
export const MAX_RATE_MINUTES = 30

/**
 * Message times by id for the last half hour. Kept apart from the chat log,
 * which is trimmed by count: in a busy channel that covers only a few minutes.
 */
const seen = new Map<string, number>()

export function recordChat(messages: readonly ChatMessage[]): void {
  for (const m of messages) seen.set(m.id, m.timestamp)
  const cutoff = Date.now() - (MAX_RATE_MINUTES + 1) * MINUTE
  for (const [id, ts] of seen) if (ts < cutoff) seen.delete(id)
}

export function resetChatRate(): void {
  seen.clear()
}

export interface ChatMinute {
  start: number
  count: number
}

/** Messages in the last 60 seconds, plus a count per clock minute since the first known message. */
export function chatRate(now: number, times: Iterable<number> = seen.values()): { perMinute: number; minutes: ChatMinute[] } {
  const current = Math.floor(now / MINUTE)
  const oldest = current - MAX_RATE_MINUTES + 1
  const counts = new Map<number, number>()
  let perMinute = 0
  let first = current
  for (const ts of times) {
    if (now - ts < MINUTE) perMinute++
    const minute = Math.min(current, Math.floor(ts / MINUTE))
    if (minute < oldest) continue
    first = Math.min(first, minute)
    counts.set(minute, (counts.get(minute) ?? 0) + 1)
  }
  const minutes: ChatMinute[] = []
  for (let m = first; m <= current; m++) minutes.push({ start: m * MINUTE, count: counts.get(m) ?? 0 })
  return { perMinute, minutes }
}
