import { describe, expect, it } from 'vitest'

import { chatRate, MAX_RATE_MINUTES } from './chat-rate'

const M = 60_000
const now = 1000 * M + 30_000

describe('chatRate', () => {
  it('counts rolling 60 second windows that end now, including quiet ones', () => {
    const { perMinute, minutes } = chatRate(now, [now - 5_000, now - 40_000, now - 2.5 * M, now - 4 * M])
    expect(perMinute).toBe(2)
    expect(minutes.map((m) => m.count)).toEqual([0, 1, 0, 2])
    expect(minutes[3].start).toBe(now - M)
  })

  it('ends on the summary figure wherever the clock minute falls', () => {
    const times = [5, 31, 59, 61, 100, 400].map((s) => now - s * 1000)
    for (const later of [0, 7_000, 29_000, 31_000, 55_000]) {
      const { perMinute, minutes } = chatRate(now + later, times)
      expect(minutes[minutes.length - 1].count).toBe(perMinute)
    }
  })

  it('leaves out the window the first message only partly covers', () => {
    expect(chatRate(now, [now - 90_000]).minutes).toEqual([{ start: now - M, count: 0 }])
  })

  it('never reaches back past half an hour or before the first message', () => {
    expect(chatRate(now, []).minutes).toEqual([{ start: now - M, count: 0 }])
    expect(chatRate(now, [now - 500 * M]).minutes).toHaveLength(MAX_RATE_MINUTES)
    expect(chatRate(now, [now - (MAX_RATE_MINUTES - 1) * M]).minutes).toHaveLength(MAX_RATE_MINUTES - 1)
  })
})
