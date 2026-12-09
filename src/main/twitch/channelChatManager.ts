import type {
  ActionResult,
  ChannelChatSnapshot,
  ChatConnectionStatus,
  ChatMessage,
  EmoteCatalog
} from '@shared/types'
import { AnonTwitchChatClient, type AnonChatCallbacks } from './anonChatClient'
import { TwitchBadgeManager, type BadgeApiClientLike } from './badgeManager'
import { normalizeChatBadges } from './chatNormalize'
import { EmoteManager } from './emoteManager'

export const MAX_CONCURRENT_CHANNELS = 8
export const MAX_CHANNEL_MESSAGES = 300
export const MAX_CHANNEL_RAW_BADGES = 600

const VALID_CHANNEL_LOGIN_RE = /^[a-z0-9_]{1,25}$/

export function normalizeChannelLogin(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase().replace(/^[@#]/, '')
  if (!VALID_CHANNEL_LOGIN_RE.test(normalized)) return null
  return normalized
}

export interface ChannelChatApiClientLike extends BadgeApiClientLike {
  users: {
    getUserByName(user: string): Promise<{ id: string } | null>
  }
  chat: BadgeApiClientLike['chat'] & {
    sendChatMessage(
      broadcaster: string,
      message: string,
      params?: { replyParentMessageId?: string }
    ): Promise<unknown>
  }
  asUser?: <T>(
    user: string,
    runner: (ctx: {
      chat: {
        sendChatMessage(
          broadcaster: string,
          message: string,
          params?: { replyParentMessageId?: string }
        ): Promise<unknown>
      }
    }) => Promise<T>
  ) => Promise<T>
}

export interface ChannelChatClientLike {
  start(): void
  stop(): void
}

export interface ChannelChatCallbacks {
  onChatReceived: (payload: { channel: string; message: ChatMessage }) => void
  onChatDeleted: (payload: { channel: string; messageId: string }) => void
  onMessagesUpdated: (payload: { channel: string; messages: ChatMessage[] }) => void
  onStatusChanged: (payload: { channel: string; status: ChatConnectionStatus }) => void
  onEmotesChanged: (payload: { channel: string; catalog: EmoteCatalog }) => void
}

export interface ChannelChatManagerDeps {
  getApiClient: () => ChannelChatApiClientLike | null
  getSenderId: () => string | null
  isAuthenticated: () => boolean
  callbacks: ChannelChatCallbacks
  createChatClient?: (channel: string, callbacks: AnonChatCallbacks) => ChannelChatClientLike
  createBadgeManager?: () => TwitchBadgeManager
  createEmoteManager?: (onChanged: (catalog: EmoteCatalog) => void) => EmoteManager
}

type RawClientStatus = 'connecting' | 'live-readonly' | 'disconnected'

interface ChannelChatSession {
  channel: string
  refCount: number
  client: ChannelChatClientLike
  badgeManager: TwitchBadgeManager
  emoteManager: EmoteManager
  roomId: string | null
  rawClientStatus: RawClientStatus
  status: ChatConnectionStatus
  messages: ChatMessage[]
  rawBadgesByMessageId: Map<string, Record<string, string>>
  disposed: boolean
}

export class ChannelChatManager {
  private deps: ChannelChatManagerDeps
  private sessions = new Map<string, ChannelChatSession>()

  constructor(deps: ChannelChatManagerDeps) {
    this.deps = deps
  }

  join(rawChannel: string): ActionResult<ChannelChatSnapshot> {
    const channel = normalizeChannelLogin(rawChannel)
    if (!channel) {
      return {
        ok: false,
        error: 'Enter a valid Twitch channel name (1–25 letters, numbers, or underscores).'
      }
    }

    const existing = this.sessions.get(channel)
    if (existing) {
      existing.refCount++
      return { ok: true, data: this.buildSnapshot(existing) }
    }

    if (this.sessions.size >= MAX_CONCURRENT_CHANNELS) {
      return {
        ok: false,
        error: `Maximum of ${MAX_CONCURRENT_CHANNELS} concurrent creator chat tabs reached. Close one to open another.`
      }
    }

    const badgeManager = this.deps.createBadgeManager
      ? this.deps.createBadgeManager()
      : new TwitchBadgeManager()

    let session!: ChannelChatSession

    const onEmotesChanged = (catalog: EmoteCatalog): void => {
      if (!session || session.disposed || this.sessions.get(channel) !== session) return
      this.deps.callbacks.onEmotesChanged({ channel, catalog })
    }

    const emoteManager = this.deps.createEmoteManager
      ? this.deps.createEmoteManager(onEmotesChanged)
      : new EmoteManager(onEmotesChanged)

    const clientCallbacks: AnonChatCallbacks = {
      badgeResolver: badgeManager,
      onStatusChange: (rawStatus) => {
        if (session.disposed || this.sessions.get(channel) !== session) return
        session.rawClientStatus = rawStatus
        const nextStatus = this.resolveStatus(rawStatus)
        if (nextStatus !== session.status) {
          session.status = nextStatus
          this.deps.callbacks.onStatusChanged({ channel, status: nextStatus })
        }
      },
      onRoomId: (roomId) => {
        if (session.disposed || this.sessions.get(channel) !== session) return
        this.handleRoomId(session, roomId)
      },
      onChatMessage: (msg, rawBadges) => {
        if (session.disposed || this.sessions.get(channel) !== session) return
        this.rememberRawBadges(session, msg.id, rawBadges)
        session.messages = [...session.messages, msg].slice(-MAX_CHANNEL_MESSAGES)
        this.deps.callbacks.onChatReceived({ channel, message: msg })
      },
      onChatDeleted: (messageId) => {
        if (session.disposed || this.sessions.get(channel) !== session) return
        const idx = session.messages.findIndex((m) => m.id === messageId)
        if (idx !== -1) {
          session.messages[idx] = { ...session.messages[idx], deleted: true }
        }
        this.deps.callbacks.onChatDeleted({ channel, messageId })
      },
      onUserCleared: (userId) => {
        if (session.disposed || this.sessions.get(channel) !== session) return
        for (let i = 0; i < session.messages.length; i++) {
          const msg = session.messages[i]
          if (msg.userId === userId && !msg.deleted) {
            session.messages[i] = { ...msg, deleted: true }
            this.deps.callbacks.onChatDeleted({ channel, messageId: msg.id })
          }
        }
      },
      onStreamEvent: () => {
        // Watched creator chat tabs focus on chat messages only.
      }
    }

    const client = this.deps.createChatClient
      ? this.deps.createChatClient(channel, clientCallbacks)
      : new AnonTwitchChatClient(channel, clientCallbacks)

    session = {
      channel,
      refCount: 1,
      client,
      badgeManager,
      emoteManager,
      roomId: null,
      rawClientStatus: 'connecting',
      status: 'connecting',
      messages: [],
      rawBadgesByMessageId: new Map(),
      disposed: false
    }

    this.sessions.set(channel, session)

    void session.emoteManager.ensureGlobalLoaded()
    this.bootstrapSessionMetadata(session)
    session.client.start()

    return { ok: true, data: this.buildSnapshot(session) }
  }

  leave(rawChannel: string): ActionResult {
    const channel = normalizeChannelLogin(rawChannel)
    if (!channel) {
      return { ok: false, error: 'Invalid Twitch channel name.' }
    }

    const session = this.sessions.get(channel)
    if (!session) {
      return { ok: true }
    }

    session.refCount = Math.max(0, session.refCount - 1)
    if (session.refCount === 0) {
      session.disposed = true
      this.sessions.delete(channel)
      try {
        session.client.stop()
      } catch {
        // ignore stop errors
      }
    }

    return { ok: true }
  }

  getSnapshot(rawChannel: string): ChannelChatSnapshot {
    const normalized =
      normalizeChannelLogin(rawChannel) ??
      (typeof rawChannel === 'string' ? rawChannel.trim().toLowerCase().replace(/^[@#]/, '') : '')

    const session = normalized ? this.sessions.get(normalized) : undefined
    if (!session) {
      return {
        channel: normalized,
        status: 'disconnected',
        messages: [],
        emotes: { channelId: null, emotes: {} }
      }
    }

    return this.buildSnapshot(session)
  }

  async sendMessage(
    rawChannel: string,
    message: string,
    replyParentMessageId?: string
  ): Promise<ActionResult> {
    const channel = normalizeChannelLogin(rawChannel)
    if (!channel) {
      return { ok: false, error: 'Invalid Twitch channel name.' }
    }

    const trimmed = typeof message === 'string' ? message.trim() : ''
    if (!trimmed) {
      return { ok: false, error: 'Message cannot be empty.' }
    }

    const apiClient = this.deps.getApiClient()
    const senderId = this.deps.getSenderId()
    if (!this.deps.isAuthenticated() || !apiClient || !senderId) {
      return {
        ok: false,
        error: 'Connect your Twitch account in Settings to chat in other channels.'
      }
    }

    const session = this.sessions.get(channel)
    let roomId = session?.roomId ?? null
    if (!roomId) {
      try {
        const user = await apiClient.users.getUserByName(channel)
        if (!user?.id) {
          return { ok: false, error: `Channel "${channel}" not found on Twitch.` }
        }
        roomId = user.id
        if (session && !session.disposed && this.sessions.get(channel) === session) {
          this.handleRoomId(session, roomId)
        }
      } catch (err) {
        return { ok: false, error: this.formatSendError(err) }
      }
    }

    const params = replyParentMessageId ? { replyParentMessageId } : undefined
    try {
      if (typeof apiClient.asUser === 'function') {
        await apiClient.asUser(senderId, (ctx) =>
          ctx.chat.sendChatMessage(roomId, trimmed, params)
        )
      } else {
        await apiClient.chat.sendChatMessage(roomId, trimmed, params)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatSendError(err) }
    }
  }

  onAuthStateChanged(): void {
    for (const session of this.sessions.values()) {
      if (session.disposed) continue

      const nextStatus = this.resolveStatus(session.rawClientStatus)
      if (nextStatus !== session.status) {
        session.status = nextStatus
        this.deps.callbacks.onStatusChanged({
          channel: session.channel,
          status: nextStatus
        })
      }

      if (this.deps.isAuthenticated() && this.deps.getApiClient()) {
        if (session.roomId) {
          this.loadSessionBadges(session)
        } else {
          this.bootstrapSessionMetadata(session)
        }
      }
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      session.disposed = true
      try {
        session.client.stop()
      } catch {
        // ignore stop errors
      }
    }
    this.sessions.clear()
  }

  private resolveStatus(rawStatus: RawClientStatus): ChatConnectionStatus {
    if (rawStatus === 'live-readonly') {
      return this.deps.isAuthenticated() ? 'live-authenticated' : 'live-readonly'
    }
    return rawStatus
  }

  private buildSnapshot(session: ChannelChatSession): ChannelChatSnapshot {
    return {
      channel: session.channel,
      status: session.status,
      messages: [...session.messages],
      emotes: session.emoteManager.getCatalog()
    }
  }

  private bootstrapSessionMetadata(session: ChannelChatSession): void {
    const apiClient = this.deps.getApiClient()
    if (this.deps.isAuthenticated() && apiClient) {
      void apiClient.users
        .getUserByName(session.channel)
        .then((user) => {
          if (session.disposed || this.sessions.get(session.channel) !== session) return
          if (user?.id) {
            this.handleRoomId(session, user.id)
          } else if (!session.roomId) {
            this.loadSessionBadges(session)
          }
        })
        .catch(() => {
          if (session.disposed || this.sessions.get(session.channel) !== session) return
          if (!session.roomId) {
            this.loadSessionBadges(session)
          }
        })
      return
    }

    this.loadSessionBadges(session)
  }

  private handleRoomId(session: ChannelChatSession, rawRoomId: string): void {
    const roomId = rawRoomId.trim()
    if (!roomId || session.disposed || this.sessions.get(session.channel) !== session) return

    const changed = session.roomId !== roomId
    session.roomId = roomId
    if (changed) {
      void session.emoteManager.loadForChannel(roomId)
    }
    this.loadSessionBadges(session)
  }

  private loadSessionBadges(session: ChannelChatSession): void {
    const apiClient = this.deps.getApiClient()
    const loadPromise =
      this.deps.isAuthenticated() && apiClient && session.roomId
        ? session.badgeManager.loadWithApiClient(apiClient, session.roomId)
        : session.badgeManager.loadAnonymous(session.channel, session.roomId)

    void loadPromise.then((updated) => {
      if (updated) {
        this.backfillSessionBadges(session)
      }
    })
  }

  private rememberRawBadges(
    session: ChannelChatSession,
    messageId: string,
    rawBadges?: Record<string, string>
  ): void {
    if (!rawBadges || Object.keys(rawBadges).length === 0) return
    if (session.rawBadgesByMessageId.has(messageId)) {
      session.rawBadgesByMessageId.delete(messageId)
    }
    session.rawBadgesByMessageId.set(messageId, { ...rawBadges })
    if (session.rawBadgesByMessageId.size > MAX_CHANNEL_RAW_BADGES) {
      const oldest = session.rawBadgesByMessageId.keys().next().value
      if (oldest) session.rawBadgesByMessageId.delete(oldest)
    }
  }

  private backfillSessionBadges(session: ChannelChatSession): void {
    if (session.disposed || this.sessions.get(session.channel) !== session) return

    let changed = false
    const nextMessages = session.messages.map((msg) => {
      const rawBadges = session.rawBadgesByMessageId.get(msg.id)
      if (!rawBadges) return msg
      const normalized = normalizeChatBadges(rawBadges, session.badgeManager)
      changed = true
      return {
        ...msg,
        badges: normalized.badges,
        isBroadcaster: msg.isBroadcaster || normalized.isBroadcaster,
        isMod: msg.isMod || normalized.isMod,
        isVip: msg.isVip || normalized.isVip,
        isSubscriber: msg.isSubscriber || normalized.isSubscriber
      }
    })

    if (!changed) return

    session.messages = nextMessages
    this.deps.callbacks.onMessagesUpdated({
      channel: session.channel,
      messages: [...session.messages]
    })
  }

  private formatSendError(err: unknown): string {
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err
        ? Number((err as { statusCode?: unknown }).statusCode)
        : undefined
    const msg = err instanceof Error ? err.message : String(err)
    if (
      statusCode === 401 ||
      statusCode === 403 ||
      /\b(401|403)\b/.test(msg) ||
      /missing scope|unauthorized|forbidden/i.test(msg)
    ) {
      return 'Missing Twitch permission — reconnect Twitch in Settings to grant chat access.'
    }
    return msg
  }
}
