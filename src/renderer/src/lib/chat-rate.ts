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

/**
 * Messages in the last 60 seconds, plus a count for each whole 60 second window
 * back to the first known message. The windows roll with `now`, so the last one
 * is always the last 60 seconds and none is still filling up.
 */
export function chatRate(now: number, times: Iterable<number> = seen.values()): { perMinute: number; minutes: ChatMinute[] } {
  const counts = new Array<number>(MAX_RATE_MINUTES).fill(0)
  let first = now
  for (const ts of times) {
    first = Math.min(first, ts)
    const age = Math.max(0, Math.floor((now - ts) / MINUTE))
    if (age < MAX_RATE_MINUTES) counts[age]++
  }
  const windows = Math.min(MAX_RATE_MINUTES, Math.max(1, Math.floor((now - first) / MINUTE)))
  const minutes = counts
    .slice(0, windows)
    .map((count, age) => ({ start: now - (age + 1) * MINUTE, count }))
    .reverse()
  return { perMinute: counts[0], minutes }
}
