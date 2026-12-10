import { randomUUID } from 'crypto'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { mkdir, rename, unlink, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { writeFileAtomicSync } from '../fsAtomic'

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

export interface UserStatsStoreOptions {
  filePath?: string
  maxUsersPerChannel?: number
  saveDebounceMs?: number
}

export const MAX_USERS_PER_CHANNEL = 20_000
const MAX_RECENT_IDS_PER_CHANNEL = 600
const SAVE_DEBOUNCE_MS = 4000

/**
 * Lightweight persistent store tracking per-channel chatter message counts
 * across sessions so chat highlight rules like "< 10 messages ever sent"
 * remain accurate across app restarts without double-counting replayed history.
 */
export class UserStatsStore {
  private filePath: string
  private maxUsersPerChannel: number
  private saveDebounceMs: number
  private data: StatsFileShape
  private recentSets = new Map<string, Set<string>>()
  private userCounts = new Map<string, number>()
  private dirty = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private writeQueue: Promise<void> = Promise.resolve()
  private writeGeneration = 0
  private pendingAsyncWrites = 0

  constructor(options: UserStatsStoreOptions = {}) {
    this.filePath = options.filePath ?? join(app.getPath('userData'), 'user-stats.json')
    this.maxUsersPerChannel = Math.max(1, options.maxUsersPerChannel ?? MAX_USERS_PER_CHANNEL)
    this.saveDebounceMs = options.saveDebounceMs ?? SAVE_DEBOUNCE_MS
    this.data = this.load()
    for (const [channel, bucket] of Object.entries(this.data.channels)) {
      this.recentSets.set(channel, new Set(bucket.recentIds ?? []))
      this.evictExcessUsers(bucket)
      this.userCounts.set(channel, Object.keys(bucket.users).length)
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
      void this.flushAsync()
    }, this.saveDebounceMs)
  }

  flushAsync(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (!this.dirty) return this.writeQueue
    this.dirty = false
    const snapshot = JSON.stringify(this.data)
    const generation = ++this.writeGeneration
    this.pendingAsyncWrites++

    this.writeQueue = this.writeQueue
      .then(async () => {
        if (generation < this.writeGeneration) return
        const dir = dirname(this.filePath)
        await mkdir(dir, { recursive: true })
        const tmpPath = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
        try {
          await writeFile(tmpPath, snapshot, 'utf-8')
          if (generation < this.writeGeneration) {
            await unlink(tmpPath).catch(() => {})
            return
          }
          await rename(tmpPath, this.filePath)
        } catch (err) {
          await unlink(tmpPath).catch(() => {})
          throw err
        }
      })
      .catch((err) => {
        console.error('[UserStatsStore] Failed to save user stats:', err)
      })
      .finally(() => {
        this.pendingAsyncWrites--
      })

    return this.writeQueue
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (!this.dirty && this.pendingAsyncWrites === 0) return
    this.dirty = false
    this.writeGeneration++
    try {
      const dir = dirname(this.filePath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      writeFileAtomicSync(this.filePath, JSON.stringify(this.data), 'utf-8')
    } catch (err) {
      console.error('[UserStatsStore] Failed to save user stats:', err)
    }
  }

  private evictExcessUsers(bucket: ChannelStatsBucket): void {
    const keys = Object.keys(bucket.users)
    const excess = keys.length - this.maxUsersPerChannel
    if (excess <= 0) return

    if (excess === 1) {
      let oldestKey = keys[0]
      let oldestTime = bucket.users[oldestKey].lastSeenAt
      for (let i = 1; i < keys.length; i++) {
        const k = keys[i]
        const t = bucket.users[k].lastSeenAt
        if (t < oldestTime) {
          oldestTime = t
          oldestKey = k
        }
      }
      delete bucket.users[oldestKey]
      return
    }

    keys.sort((a, b) => bucket.users[a].lastSeenAt - bucket.users[b].lastSeenAt)
    for (let i = 0; i < excess; i++) {
      delete bucket.users[keys[i]]
    }
  }

  private getBucket(channel: string): { key: string; bucket: ChannelStatsBucket; seen: Set<string> } {
    const key = channel.trim().toLowerCase() || '__default__'
    let bucket = this.data.channels[key]
    if (!bucket) {
      bucket = { users: {}, recentIds: [] }
      this.data.channels[key] = bucket
      this.userCounts.set(key, 0)
    }
    let seen = this.recentSets.get(key)
    if (!seen) {
      seen = new Set(bucket.recentIds)
      this.recentSets.set(key, seen)
    }
    return { key, bucket, seen }
  }

  recordMessage(channel: string, userId: string, messageId: string, timestamp: number): number {
    if (!userId) return 1
    const { key, bucket, seen } = this.getBucket(channel)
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

    if (!existing) {
      const nextCount = (this.userCounts.get(key) ?? Object.keys(bucket.users).length - 1) + 1
      if (nextCount > this.maxUsersPerChannel) {
        this.evictExcessUsers(bucket)
        this.userCounts.set(key, Object.keys(bucket.users).length)
      } else {
        this.userCounts.set(key, nextCount)
      }
    }

    this.scheduleSave()
    return next.messageCount
  }

  getStats(channel: string, userId: string): PersistedUserStat | null {
    const key = channel.trim().toLowerCase() || '__default__'
    return this.data.channels[key]?.users[userId] ?? null
  }
}
