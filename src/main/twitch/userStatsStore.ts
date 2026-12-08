import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

export interface PersistedUserStat {
  messageCount: number
  firstSeenAt: number
  lastSeenAt: number
}

interface ChannelStatsBucket {
  users: Record<string, PersistedUserStat>
  recentIds: string[]
}

interface StatsFileShape {
  version: 1
  channels: Record<string, ChannelStatsBucket>
}

const MAX_RECENT_IDS_PER_CHANNEL = 600
const SAVE_DEBOUNCE_MS = 4000

/**
 * Lightweight persistent store tracking per-channel chatter message counts
 * across sessions so chat highlight rules like "< 10 messages ever sent"
 * remain accurate across app restarts without double-counting replayed history.
 */
export class UserStatsStore {
  private filePath: string
  private data: StatsFileShape
  private recentSets = new Map<string, Set<string>>()
  private dirty = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.filePath = join(app.getPath('userData'), 'user-stats.json')
    this.data = this.load()
    for (const [channel, bucket] of Object.entries(this.data.channels)) {
      this.recentSets.set(channel, new Set(bucket.recentIds ?? []))
    }
  }

  private load(): StatsFileShape {
    try {
      if (!existsSync(this.filePath)) {
        return { version: 1, channels: {} }
      }
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as Partial<StatsFileShape>
      if (parsed && parsed.channels && typeof parsed.channels === 'object') {
        return { version: 1, channels: parsed.channels }
      }
      return { version: 1, channels: {} }
    } catch {
      return { version: 1, channels: {} }
    }
  }

  private scheduleSave(): void {
    this.dirty = true
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.flush()
    }, SAVE_DEBOUNCE_MS)
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (!this.dirty) return
    this.dirty = false
    try {
      const dir = dirname(this.filePath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      writeFileSync(this.filePath, JSON.stringify(this.data), 'utf-8')
    } catch (err) {
      console.error('[UserStatsStore] Failed to save user stats:', err)
    }
  }

  private getBucket(channel: string): { bucket: ChannelStatsBucket; seen: Set<string> } {
    const key = channel.trim().toLowerCase() || '__default__'
    let bucket = this.data.channels[key]
    if (!bucket) {
      bucket = { users: {}, recentIds: [] }
      this.data.channels[key] = bucket
    }
    let seen = this.recentSets.get(key)
    if (!seen) {
      seen = new Set(bucket.recentIds)
      this.recentSets.set(key, seen)
    }
    return { bucket, seen }
  }

  recordMessage(channel: string, userId: string, messageId: string, timestamp: number): number {
    if (!userId) return 1
    const { bucket, seen } = this.getBucket(channel)
    const existing = bucket.users[userId]

    // Avoid double-counting messages replayed from recent-messages archive on restart
    if (messageId && seen.has(messageId)) {
      return existing?.messageCount ?? 1
    }

    if (messageId) {
      seen.add(messageId)
      bucket.recentIds.push(messageId)
      if (bucket.recentIds.length > MAX_RECENT_IDS_PER_CHANNEL) {
        const dropped = bucket.recentIds.shift()
        if (dropped) seen.delete(dropped)
      }
    }

    const next: PersistedUserStat = existing
      ? {
          messageCount: existing.messageCount + 1,
          firstSeenAt: Math.min(existing.firstSeenAt, timestamp),
          lastSeenAt: Math.max(existing.lastSeenAt, timestamp)
        }
      : {
          messageCount: 1,
          firstSeenAt: timestamp,
          lastSeenAt: timestamp
        }

    bucket.users[userId] = next
    this.scheduleSave()
    return next.messageCount
  }

  getStats(channel: string, userId: string): PersistedUserStat | null {
    const key = channel.trim().toLowerCase() || '__default__'
    return this.data.channels[key]?.users[userId] ?? null
  }
}
