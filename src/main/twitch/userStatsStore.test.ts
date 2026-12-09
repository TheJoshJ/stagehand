import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

let mockedUserDataDir = ''

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mockedUserDataDir
      return tmpdir()
    }
  }
}))

import { MAX_USERS_PER_CHANNEL, UserStatsStore } from './userStatsStore'

describe('UserStatsStore', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'stagehand-user-stats-test-'))
    tempDirs.push(dir)
    mockedUserDataDir = dir
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('exports MAX_USERS_PER_CHANNEL = 20_000', () => {
    expect(MAX_USERS_PER_CHANNEL).toBe(20_000)
  })

  it('deduplicates replayed message IDs in memory and across restarts', () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'user-stats.json')

    const store1 = new UserStatsStore({ filePath })
    expect(store1.recordMessage('TheRsGuy', 'user-1', 'msg-1', 1000)).toBe(1)
    expect(store1.recordMessage('thersguy', 'user-1', 'msg-1', 1000)).toBe(1)
    expect(store1.recordMessage('thersguy', 'user-1', 'msg-2', 2000)).toBe(2)
    store1.flush()

    const store2 = new UserStatsStore({ filePath })
    // Replaying msg-1 / msg-2 after restart must not double-count
    expect(store2.recordMessage('thersguy', 'user-1', 'msg-1', 1000)).toBe(2)
    expect(store2.recordMessage('thersguy', 'user-1', 'msg-2', 2000)).toBe(2)
    // New message increments cleanly
    expect(store2.recordMessage('thersguy', 'user-1', 'msg-3', 3000)).toBe(3)
    expect(store2.getStats('thersguy', 'user-1')).toEqual({
      messageCount: 3,
      firstSeenAt: 1000,
      lastSeenAt: 3000
    })
    store2.flush()
  })

  it('evicts the oldest users by lastSeenAt when exceeding maxUsersPerChannel', () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'user-stats.json')

    const store = new UserStatsStore({ filePath, maxUsersPerChannel: 3 })

    store.recordMessage('chan', 'u1', 'm1', 100)
    store.recordMessage('chan', 'u2', 'm2', 200)
    store.recordMessage('chan', 'u3', 'm3', 300)
    // Refresh u1 so u2 becomes the least-recently-seen user
    store.recordMessage('chan', 'u1', 'm4', 400)
    // Adding u4 exceeds cap of 3 -> u2 (lastSeenAt=200) must be evicted
    store.recordMessage('chan', 'u4', 'm5', 500)

    expect(store.getStats('chan', 'u2')).toBeNull()
    expect(store.getStats('chan', 'u1')).toEqual({
      messageCount: 2,
      firstSeenAt: 100,
      lastSeenAt: 400
    })
    expect(store.getStats('chan', 'u3')).toEqual({
      messageCount: 1,
      firstSeenAt: 300,
      lastSeenAt: 300
    })
    expect(store.getStats('chan', 'u4')).toEqual({
      messageCount: 1,
      firstSeenAt: 500,
      lastSeenAt: 500
    })

    // Adding u5 -> u3 (lastSeenAt=300) must be evicted next
    store.recordMessage('chan', 'u5', 'm6', 600)
    expect(store.getStats('chan', 'u3')).toBeNull()
    expect(store.getStats('chan', 'u5')?.messageCount).toBe(1)

    store.flush()
  })

  it('persists asynchronously via debounced atomic writes and round-trips cleanly', async () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'user-stats.json')

    // Uses mocked app.getPath('userData') when filePath is omitted
    const store1 = new UserStatsStore({ saveDebounceMs: 25 })
    store1.recordMessage('mychannel', 'alice', 'a1', 1000)
    store1.recordMessage('mychannel', 'bob', 'b1', 1500)

    // Wait for debounced async save and serialize queue
    await new Promise((resolve) => setTimeout(resolve, 60))
    await store1.flushAsync()

    expect(existsSync(filePath)).toBe(true)
    expect(existsSync(`${filePath}.tmp`)).toBe(false)

    // Trigger overlapping async writes to verify write-queue serialization
    store1.recordMessage('mychannel', 'alice', 'a2', 2000)
    const p1 = store1.flushAsync()
    store1.recordMessage('mychannel', 'alice', 'a3', 3000)
    const p2 = store1.flushAsync()
    await Promise.all([p1, p2])

    const store2 = new UserStatsStore({ filePath })
    expect(store2.getStats('mychannel', 'alice')).toEqual({
      messageCount: 3,
      firstSeenAt: 1000,
      lastSeenAt: 3000
    })
    expect(store2.getStats('mychannel', 'bob')).toEqual({
      messageCount: 1,
      firstSeenAt: 1500,
      lastSeenAt: 1500
    })
  })
})
