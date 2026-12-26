import { describe, expect, it } from 'vitest'

import { chatRate, MAX_RATE_MINUTES } from './chat-rate'

const M = 60_000
const now = 1000 * M + 30_000

describe('chatRate', () => {
  it('counts the last 60 seconds and each clock minute, including quiet ones', () => {
    const { perMinute, minutes } = chatRate(now, [now - 5_000, now - 40_000, now - 3 * M])
    expect(perMinute).toBe(2)
    expect(minutes.map((m) => m.count)).toEqual([1, 0, 1, 1])
    expect(minutes[3].start).toBe(1000 * M)
  })

  it('never reaches back past the window or before the first message', () => {
    expect(chatRate(now, []).minutes).toEqual([{ start: 1000 * M, count: 0 }])
    expect(chatRate(now, [now - 500 * M]).minutes).toHaveLength(1)
    expect(chatRate(now, [now - (MAX_RATE_MINUTES - 1) * M]).minutes).toHaveLength(MAX_RATE_MINUTES)
  })
})
