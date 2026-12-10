import { ApiClient } from '@twurple/api'
import { RefreshingAuthProvider } from '@twurple/auth'
import { EventSubWsListener } from '@twurple/eventsub-ws'
import { EMPTY_STREAM_INFO } from '@shared/constants'
import { sanitizeTwitchClipThumbnailUrl } from '@shared/twitchClip'
import type {
  ActionResult,
  AnnouncementColor,
  ChannelChatSnapshot,
  ChatConnectionStatus,
  ChatMessage,
  ChatSettings,
  EmoteCatalog,
  StreamEvent,
  StreamEventType,
  StreamInfo,
  TwitchCategory,
  TwitchClipPreview,
  TwitchFollowedChannel,
  TwitchFollowedDirectory,
  UpdateStreamInfoInput,
  UserCardData
} from '@shared/types'
import type {
  TwitchClipResult,
  TwitchPollInput,
  TwitchPredictionInput,
  TwitchRewardPatch
} from '@shared/plugin-types'
import type { TwitchAuthManager } from './authManager'
import { AnonTwitchChatClient } from './anonChatClient'
import { TwitchBadgeManager } from './badgeManager'
import { ChannelChatManager } from './channelChatManager'
import {
  normalizeChatBadges,
  parseEventSubMessageParts,
  pickFallbackColor
} from './chatNormalize'
import { EmoteManager } from './emoteManager'
import { fetchLinkPreview } from '../linkPreview'
import {
  createDemoFollowedDirectory,
  FollowedChannelsManager,
  sanitizeTwitchAvatarUrl
} from './followedChannels'
import {
  formatHelixError,
  parseChatSlashCommand,
  type HelixErrorContext
} from './twitchHelpers'
import { UserStatsStore } from './userStatsStore'
import {
  createInitialDemoChat,
  createInitialDemoChatSettings,
  createInitialDemoEvents,
  createInitialDemoStreamInfo,
  createSimulatedDemoEvent,
  DEMO_CATEGORIES
} from './demoProvider'

interface TwitchServiceCallbacks {
  onStreamInfoChanged: (info: StreamInfo) => void
  onChatSettingsChanged: (settings: ChatSettings) => void
  onEventReceived: (
    event: StreamEvent,
    options?: { silent?: boolean; sourcePluginId?: string }
  ) => void
  onChatReceived: (message: ChatMessage) => void
  onChatDeleted: (messageId: string) => void
  onChatHistoryUpdated?: (messages: ChatMessage[]) => void
  onEmotesChanged: (catalog: EmoteCatalog) => void
  onChannelChatReceived?: (payload: { channel: string; message: ChatMessage }) => void
  onChannelChatDeleted?: (payload: { channel: string; messageId: string }) => void
  onChannelMessagesUpdated?: (payload: { channel: string; messages: ChatMessage[] }) => void
  onChannelStatusChanged?: (payload: { channel: string; status: ChatConnectionStatus }) => void
  onChannelEmotesChanged?: (payload: { channel: string; catalog: EmoteCatalog }) => void
}

const MAX_EVENTS = 150
const MAX_CHAT = 300
const MAX_USER_MESSAGES = 60
const MAX_TRACKED_USERS = 1000
const MAX_RAW_BADGES = 600

export class TwitchService {
  private authManager: TwitchAuthManager
  private callbacks: TwitchServiceCallbacks

  private apiClient: ApiClient | null = null
  private listener: EventSubWsListener | null = null
  private anonClient: AnonTwitchChatClient | null = null
  private anonChannel: string | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private activeBroadcasterId: string | null = null

  private streamInfo: StreamInfo = { ...EMPTY_STREAM_INFO, tags: [] }
  private chatSettings: ChatSettings = createInitialDemoChatSettings()
  private events: StreamEvent[] = []
  private chatHistory: ChatMessage[] = []
  private userMessages = new Map<string, ChatMessage[]>()
  private rawBadgesByMessageId = new Map<string, Record<string, string>>()
  private userStats = new UserStatsStore()
  private emoteManager: EmoteManager
  private badgeManager = new TwitchBadgeManager()
  private followedChannels = new FollowedChannelsManager()
  private clipCache = new Map<string, { data: TwitchClipPreview | null; expiresAt: number }>()
  private clipInFlight = new Map<string, Promise<TwitchClipPreview | null>>()
  private channelChats: ChannelChatManager

  constructor(authManager: TwitchAuthManager, callbacks: TwitchServiceCallbacks) {
    this.authManager = authManager
    this.callbacks = callbacks
    this.emoteManager = new EmoteManager((catalog) => this.callbacks.onEmotesChanged(catalog))
    this.channelChats = new ChannelChatManager({
      getApiClient: () => this.apiClient,
      getSenderId: () => this.activeBroadcasterId,
      isAuthenticated: () => {
        const auth = this.authManager.getAuthState()
        return (
          auth.mode === 'live' &&
          auth.status === 'connected' &&
          Boolean(this.apiClient && this.activeBroadcasterId)
        )
      },
      callbacks: {
        onChatReceived: (payload) => this.callbacks.onChannelChatReceived?.(payload),
        onChatDeleted: (payload) => this.callbacks.onChannelChatDeleted?.(payload),
        onMessagesUpdated: (payload) => this.callbacks.onChannelMessagesUpdated?.(payload),
        onStatusChanged: (payload) => this.callbacks.onChannelStatusChanged?.(payload),
        onEmotesChanged: (payload) => this.callbacks.onChannelEmotesChanged?.(payload)
      }
    })
  }

  async start(): Promise<void> {
    void this.emoteManager.ensureGlobalLoaded()
    await this.syncWithAuthState()
  }

  async syncWithAuthState(): Promise<void> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      this.disconnectLiveClient()
      this.disconnectAnonChat()
      this.badgeManager.clearActiveChannel()
      this.loadDemoData()
      void this.emoteManager.loadForChannel(null)
      this.authManager.setChatConnection('demo')
      this.channelChats.onAuthStateChanged()
      return
    }

    if (authState.status === 'connected') {
      this.disconnectAnonChat()
      await this.connectLiveClient()
    } else if (authState.watchChannel) {
      this.disconnectLiveClient()
      this.connectAnonChat(authState.watchChannel)
    } else {
      this.disconnectLiveClient()
      this.disconnectAnonChat()
      this.badgeManager.clearActiveChannel()
      this.chatHistory = []
      this.events = []
      this.userMessages.clear()
      this.rawBadgesByMessageId.clear()
      void this.emoteManager.loadForChannel(null)
      this.authManager.setChatConnection('disconnected')
    }

    this.channelChats.onAuthStateChanged()
  }

  dispose(): void {
    this.disconnectLiveClient()
    this.disconnectAnonChat()
    this.followedChannels.clear()
    this.channelChats.dispose()
    this.userStats.flush()
  }

  async getFollowedChannels(forceRefresh = false): Promise<ActionResult<TwitchFollowedDirectory>> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      return { ok: true, data: createDemoFollowedDirectory() }
    }
    if (!this.apiClient || !this.activeBroadcasterId) {
      return {
        ok: true,
        data: {
          channels: [],
          missingFollowsScope: false,
          missingSubsScope: false,
          fetchedAt: Date.now()
        }
      }
    }
    try {
      const directory = await this.followedChannels.fetchDirectory({
        apiClient: this.apiClient,
        userId: this.activeBroadcasterId,
        grantedScopes: authState.scopes,
        forceRefresh
      })
      return { ok: true, data: directory }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async searchChannels(query: string, liveOnly = true): Promise<TwitchFollowedChannel[]> {
    const trimmed = query.trim().replace(/^[@#]/, '')
    if (!trimmed) return []

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      const q = trimmed.toLowerCase()
      return createDemoFollowedDirectory().channels.filter(
        (c) =>
          (!liveOnly || c.isLive) &&
          (c.broadcasterLogin.includes(q) ||
            c.broadcasterName.toLowerCase().includes(q) ||
            (c.categoryName?.toLowerCase().includes(q) ?? false))
      )
    }

    if (!this.apiClient) return []
    try {
      const res = await this.apiClient.search.searchChannels(trimmed, {
        liveOnly,
        limit: 12
      })
      return res.data.map((ch) => ({
        broadcasterId: ch.id,
        broadcasterLogin: ch.name.toLowerCase(),
        broadcasterName: ch.displayName || ch.name,
        profileImageUrl: sanitizeTwitchAvatarUrl(ch.thumbnailUrl),
        isLive: ch.isLive,
        isSubscribed: false,
        categoryName: ch.gameName || undefined,
        startedAt: ch.startDate ? ch.startDate.toISOString() : undefined
      }))
    } catch {
      return []
    }
  }

  async getClip(rawSlug: string): Promise<TwitchClipPreview | null> {
    const slug = typeof rawSlug === 'string' ? rawSlug.trim() : ''
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(slug)) return null

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      return {
        id: slug,
        url: `https://clips.twitch.tv/${slug}`,
        title: 'Demo Twitch Clip Highlight!',
        creatorName: 'stagehand_viewer',
        broadcasterName: 'Stagehand Demo',
        durationSeconds: 30
      }
    }

    const now = Date.now()
    const cached = this.clipCache.get(slug)
    if (cached && cached.expiresAt > now) {
      return cached.data
    }

    const existing = this.clipInFlight.get(slug)
    if (existing) return existing

    const lookup = this.fetchClipMetadata(slug)
      .then((data) => {
        const ttl = data ? 30 * 60_000 : 2 * 60_000
        this.clipCache.set(slug, { data, expiresAt: Date.now() + ttl })
        if (this.clipCache.size > 200) {
          const oldest = this.clipCache.keys().next().value
          if (oldest) this.clipCache.delete(oldest)
        }
        return data
      })
      .finally(() => {
        this.clipInFlight.delete(slug)
      })

    this.clipInFlight.set(slug, lookup)
    return lookup
  }

  private async fetchClipMetadata(slug: string): Promise<TwitchClipPreview | null> {
    // 1. Primary path: Twitch Helix Get Clips (batched, no extra scope required).
    if (this.apiClient) {
      try {
        const clip = await this.apiClient.clips.getClipByIdBatched(slug)
        if (clip) {
          return {
            id: clip.id,
            url: clip.url || `https://clips.twitch.tv/${slug}`,
            title: clip.title || 'Twitch Clip',
            creatorName: clip.creatorDisplayName || 'Twitch viewer',
            broadcasterName: clip.broadcasterDisplayName || undefined,
            thumbnailUrl: sanitizeTwitchClipThumbnailUrl(clip.thumbnailUrl),
            durationSeconds: Number.isFinite(clip.duration) ? Math.round(clip.duration) : undefined,
            viewCount: Number.isFinite(clip.views) ? clip.views : undefined
          }
        }
      } catch {
        // Fall through to OG metadata fallback
      }
    }

    // 2. Fallback for Watch-Channel (unauthenticated) mode via safe OG link preview.
    try {
      const clipUrl = `https://clips.twitch.tv/${encodeURIComponent(slug)}`
      const preview = await fetchLinkPreview(clipUrl)
      if (!preview.ok || !preview.title) return null
      const cleanTitle = preview.title.replace(/\s*[-–|]\s*Twitch\s*$/i, '').trim()
      if (!cleanTitle || /^twitch$/i.test(cleanTitle)) return null

      const clippedByMatch = preview.description
        ? /clipped by\s+([^\s·.,!?]+)/i.exec(preview.description)
        : null
      const creatorName = clippedByMatch?.[1] || 'Twitch'

      return {
        id: slug,
        url: clipUrl,
        title: cleanTitle,
        creatorName,
        thumbnailUrl: sanitizeTwitchClipThumbnailUrl(preview.imageUrl)
      }
    } catch {
      return null
    }
  }

  isStreamLive(): boolean {
    const authState = this.authManager.getAuthState()
    if (authState.mode !== 'live' || authState.status !== 'connected') return false
    return this.streamInfo.isLive
  }

  getStreamInfo(): StreamInfo {
    return this.streamInfo
  }

  getChatSettings(): ChatSettings {
    return this.chatSettings
  }

  getEvents(): StreamEvent[] {
    return this.events
  }

  getChatHistory(): ChatMessage[] {
    return this.chatHistory
  }

  getEmotes(): EmoteCatalog {
    return this.emoteManager.getCatalog()
  }

  joinChannelChat(channel: string): ActionResult<ChannelChatSnapshot> {
    return this.channelChats.join(channel)
  }

  leaveChannelChat(channel: string): ActionResult {
    return this.channelChats.leave(channel)
  }

  getChannelChatSnapshot(channel: string): ChannelChatSnapshot {
    return this.channelChats.getSnapshot(channel)
  }

  sendChannelChat(
    channel: string,
    message: string,
    replyParentMessageId?: string
  ): Promise<ActionResult> {
    return this.channelChats.sendMessage(channel, message, replyParentMessageId)
  }

  acknowledgeEvent(id: string): void {
    const target = this.events.find((e) => e.id === id)
    if (target) {
      target.acknowledged = true
    }
  }

  clearEvents(): void {
    this.events = []
  }

  simulateDemoEvent(type?: StreamEventType): StreamEvent | null {
    const evt = createSimulatedDemoEvent(type)
    this.pushEvent(evt)
    return evt
  }

  private loadDemoData(): void {
    this.streamInfo = createInitialDemoStreamInfo()
    this.chatSettings = createInitialDemoChatSettings()
    this.events = createInitialDemoEvents()
    this.chatHistory = createInitialDemoChat()
    this.userMessages.clear()
    this.rawBadgesByMessageId.clear()
    for (const msg of this.chatHistory) {
      this.recordUserMessage(msg)
    }
    this.callbacks.onStreamInfoChanged(this.streamInfo)
    this.callbacks.onChatSettingsChanged(this.chatSettings)
  }

  private recordUserMessage(msg: ChatMessage): void {
    const key = msg.userId || msg.userName.toLowerCase()
    const list = this.userMessages.get(key) ?? []
    if (!list.some((m) => m.id === msg.id)) {
      const next = [...list, msg].slice(-MAX_USER_MESSAGES)
      this.userMessages.set(key, next)
      if (this.userMessages.size > MAX_TRACKED_USERS) {
        const oldestKey = this.userMessages.keys().next().value
        if (oldestKey) this.userMessages.delete(oldestKey)
      }
    }
  }

  private markMessageDeletedEverywhere(messageId: string): void {
    const target = this.chatHistory.find((m) => m.id === messageId)
    if (target) target.deleted = true
    for (const list of this.userMessages.values()) {
      const hit = list.find((m) => m.id === messageId)
      if (hit) hit.deleted = true
    }
  }

  private disconnectAnonChat(): void {
    if (this.anonClient) {
      this.anonClient.stop()
      this.anonClient = null
      this.anonChannel = null
    }
  }

  private connectAnonChat(channel: string): void {
    const normalized = channel.trim().toLowerCase().replace(/^[@#]/, '')
    if (!normalized) {
      this.disconnectAnonChat()
      this.authManager.setChatConnection('disconnected')
      return
    }
    if (this.anonClient && this.anonChannel === normalized) {
      return
    }
    this.disconnectAnonChat()
    this.anonChannel = normalized
    this.chatHistory = []
    this.events = []
    this.userMessages.clear()
    this.rawBadgesByMessageId.clear()

    void this.badgeManager.loadAnonymous(normalized).then((updated) => {
      if (updated && this.anonChannel === normalized) {
        this.backfillChatBadges()
      }
    })

    this.anonClient = new AnonTwitchChatClient(normalized, {
      badgeResolver: this.badgeManager,
      onStatusChange: (status) => {
        this.authManager.setChatConnection(status)
      },
      onRoomId: (roomId) => {
        void this.emoteManager.loadForChannel(roomId)
        void this.badgeManager.loadAnonymous(normalized, roomId).then((updated) => {
          if (updated && this.anonChannel === normalized) {
            this.backfillChatBadges()
          }
        })
      },
      onChatMessage: (msg, rawBadges) => {
        this.pushChatMessage(msg, rawBadges)
      },
      onChatDeleted: (messageId) => {
        this.markMessageDeletedEverywhere(messageId)
        this.callbacks.onChatDeleted(messageId)
      },
      onUserCleared: (userId) => {
        for (const msg of this.chatHistory) {
          if (msg.userId === userId && !msg.deleted) {
            this.markMessageDeletedEverywhere(msg.id)
            this.callbacks.onChatDeleted(msg.id)
          }
        }
      },
      onStreamEvent: (evt) => {
        this.pushEvent(evt)
      }
    })
    this.anonClient.start()
  }

  private pushEvent(event: StreamEvent): void {
    this.events = [event, ...this.events].slice(0, MAX_EVENTS)
    this.callbacks.onEventReceived(event)
  }

  /**
   * Injects an external event (e.g., from a plugin with `activity:write`) into the
   * native Activity Feed. Deduplicates by event ID and keeps events sorted newest-first.
   */
  pushExternalEvent(
    event: StreamEvent,
    options?: { silent?: boolean; sourcePluginId?: string }
  ): { event: StreamEvent; duplicate: boolean } {
    if (this.events.some((e) => e.id === event.id)) {
      return { event, duplicate: true }
    }
    this.events = [event, ...this.events]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, MAX_EVENTS)
    this.callbacks.onEventReceived(event, options)
    return { event, duplicate: false }
  }

  private getActiveChannelKey(): string {
    const auth = this.authManager.getAuthState()
    if (auth.mode === 'demo') return '__demo__'
    return (auth.broadcaster?.login || auth.watchChannel || '__default__').toLowerCase()
  }

  private rememberRawBadges(messageId: string, rawBadges?: Record<string, string>): void {
    if (!rawBadges || Object.keys(rawBadges).length === 0) return
    if (this.rawBadgesByMessageId.has(messageId)) {
      this.rawBadgesByMessageId.delete(messageId)
    }
    this.rawBadgesByMessageId.set(messageId, { ...rawBadges })
    if (this.rawBadgesByMessageId.size > MAX_RAW_BADGES) {
      const oldest = this.rawBadgesByMessageId.keys().next().value
      if (oldest) this.rawBadgesByMessageId.delete(oldest)
    }
  }

  private backfillChatBadges(): void {
    const upgradeMessage = (msg: ChatMessage): ChatMessage => {
      const rawBadges = this.rawBadgesByMessageId.get(msg.id)
      if (!rawBadges) return msg
      const normalized = normalizeChatBadges(rawBadges, this.badgeManager)
      return {
        ...msg,
        badges: normalized.badges,
        isBroadcaster: msg.isBroadcaster || normalized.isBroadcaster,
        isMod: msg.isMod || normalized.isMod,
        isVip: msg.isVip || normalized.isVip,
        isSubscriber: msg.isSubscriber || normalized.isSubscriber
      }
    }

    let changed = false
    this.chatHistory = this.chatHistory.map((msg) => {
      const next = upgradeMessage(msg)
      if (next !== msg) changed = true
      return next
    })

    if (!changed) return

    for (const [key, list] of this.userMessages.entries()) {
      this.userMessages.set(key, list.map(upgradeMessage))
    }

    this.callbacks.onChatHistoryUpdated?.([...this.chatHistory])
  }

  private pushChatMessage(msg: ChatMessage, rawBadges?: Record<string, string>): void {
    const auth = this.authManager.getAuthState()
    if (auth.mode !== 'demo') {
      this.rememberRawBadges(msg.id, rawBadges)
      const count = this.userStats.recordMessage(
        this.getActiveChannelKey(),
        msg.userId || msg.userName.toLowerCase(),
        msg.id,
        msg.timestamp
      )
      msg.userMessageCount = count
    } else if (msg.userMessageCount === undefined) {
      const existingCount = this.userMessages.get(msg.userId)?.length ?? 0
      msg.userMessageCount = existingCount + 1
    }
    this.recordUserMessage(msg)
    this.chatHistory = [...this.chatHistory, msg].slice(-MAX_CHAT)
    this.callbacks.onChatReceived(msg)
  }

  private disconnectLiveClient(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.listener) {
      try {
        this.listener.stop()
      } catch {
        // ignore stop errors
      }
      this.listener = null
    }
    this.followedChannels.clear()
    this.apiClient = null
    this.activeBroadcasterId = null
  }

  private async connectLiveClient(): Promise<void> {
    this.disconnectLiveClient()

    const creds = this.authManager.getCredentials()
    if (!creds) return

    try {
      const authProvider = new RefreshingAuthProvider({
        clientId: creds.clientId,
        ...(creds.clientSecret ? { clientSecret: creds.clientSecret } : {})
      })

      // Public clients (Device Code Flow) cannot mint app access tokens.
      // Route public Helix calls through the signed-in broadcaster's user token.
      if (!creds.clientSecret) {
        const origGetAny = authProvider.getAnyAccessToken.bind(authProvider)
        authProvider.getAnyAccessToken = () => origGetAny(creds.broadcaster.id)
      }

      authProvider.onRefresh((_userId, newTokenData) => {
        this.authManager.saveRotatedToken({
          accessToken: newTokenData.accessToken,
          refreshToken: newTokenData.refreshToken ?? creds.token.refreshToken,
          expiresIn: newTokenData.expiresIn ?? 14400,
          obtainmentTimestamp: newTokenData.obtainmentTimestamp ?? Date.now(),
          scope: newTokenData.scope ?? creds.token.scope,
          authMethod: creds.authMethod,
          clientId: creds.clientId
        })
      })

      authProvider.onRefreshFailure((_userId, err) => {
        console.error('[TwitchService] Token refresh failed:', err)
        this.authManager.markRefreshFailed(
          'Twitch session expired. Reconnect in Settings to resume.'
        )
        this.channelChats.onAuthStateChanged()
      })

      await authProvider.addUserForToken(
        {
          accessToken: creds.token.accessToken,
          refreshToken: creds.token.refreshToken,
          expiresIn: creds.token.expiresIn,
          obtainmentTimestamp: creds.token.obtainmentTimestamp,
          scope: creds.token.scope
        },
        ['chat']
      )

      const apiClient = new ApiClient({ authProvider })
      this.apiClient = apiClient
      this.activeBroadcasterId = creds.broadcaster.id
      void this.emoteManager.loadForChannel(creds.broadcaster.id)
      void this.badgeManager.loadWithApiClient(apiClient, creds.broadcaster.id).then((updated) => {
        if (updated && this.activeBroadcasterId === creds.broadcaster.id) {
          this.backfillChatBadges()
        }
      })

      // Reset demo entries when transitioning to live
      this.events = []
      this.chatHistory = []
      this.userMessages.clear()
      this.rawBadgesByMessageId.clear()

      await Promise.allSettled([this.refreshLiveStreamInfo(), this.refreshLiveChatSettings()])

      this.pollTimer = setInterval(() => {
        void this.refreshLiveStreamInfo()
      }, 45_000)

      const listener = new EventSubWsListener({ apiClient })
      this.listener = listener
      const broadcasterId = creds.broadcaster.id

      // Live Chat via EventSub
      listener.onChannelChatMessage(broadcasterId, broadcasterId, (evt) => {
        const rawBadges = evt.badges ?? {}
        const { badges, isBroadcaster, isMod, isVip, isSubscriber } = normalizeChatBadges(
          rawBadges,
          this.badgeManager
        )
        const { text, twitchEmotes } = parseEventSubMessageParts(
          evt.messageText,
          evt.messageParts
        )

        const msg: ChatMessage = {
          id: evt.messageId,
          timestamp: Date.now(),
          userId: evt.chatterId,
          userName: evt.chatterName,
          userDisplayName: evt.chatterDisplayName,
          color: evt.color || pickFallbackColor(evt.chatterId),
          badges,
          text,
          twitchEmotes,
          isBroadcaster,
          isMod,
          isVip,
          isSubscriber,
          replyTo: evt.parentMessageId
            ? {
                parentMessageId: evt.parentMessageId,
                parentUserDisplayName: evt.parentMessageUserDisplayName ?? '',
                parentMessageBody: evt.parentMessageText ?? ''
              }
            : undefined
        }
        this.pushChatMessage(msg, rawBadges)
      })

      listener.onChannelChatMessageDelete(broadcasterId, broadcasterId, (evt) => {
        this.markMessageDeletedEverywhere(evt.messageId)
        this.callbacks.onChatDeleted(evt.messageId)
      })

      // Live Activity Events via EventSub
      listener.onChannelSubscription(broadcasterId, (evt) => {
        if (evt.isGift) return // Handled by subscription gift event
        this.pushEvent({
          id: `sub-${Date.now()}-${evt.userId}`,
          type: 'sub',
          timestamp: Date.now(),
          userId: evt.userId,
          userName: evt.userName,
          userDisplayName: evt.userDisplayName,
          headline: `Subscribed at Tier ${Number(evt.tier) / 1000 || 1}!`,
          meta: { tier: evt.tier as '1000' | '2000' | '3000', months: 1 }
        })
      })

      listener.onChannelSubscriptionMessage(broadcasterId, (evt) => {
        this.pushEvent({
          id: `resub-${Date.now()}-${evt.userId}`,
          type: 'resub',
          timestamp: Date.now(),
          userId: evt.userId,
          userName: evt.userName,
          userDisplayName: evt.userDisplayName,
          headline: `Resubscribed for ${evt.cumulativeMonths} months (Tier ${Number(evt.tier) / 1000 || 1})`,
          message: evt.messageText || undefined,
          meta: {
            tier: evt.tier as '1000' | '2000' | '3000',
            months: evt.cumulativeMonths,
            streakMonths: evt.streakMonths ?? undefined
          }
        })
      })

      listener.onChannelSubscriptionGift(broadcasterId, (evt) => {
        const gifter = evt.isAnonymous ? 'Anonymous' : evt.gifterDisplayName ?? 'Someone'
        this.pushEvent({
          id: `gift-${Date.now()}-${evt.gifterId ?? 'anon'}`,
          type: 'gift_sub',
          timestamp: Date.now(),
          userId: evt.gifterId ?? 'anonymous',
          userName: evt.gifterName ?? 'anonymous',
          userDisplayName: gifter,
          headline: `Gifted ${evt.amount} Tier ${Number(evt.tier) / 1000 || 1} Sub${evt.amount > 1 ? 's' : ''}!`,
          meta: {
            tier: evt.tier as '1000' | '2000' | '3000',
            giftCount: evt.amount,
            isAnonymous: evt.isAnonymous
          }
        })
      })

      listener.onChannelRedemptionAdd(broadcasterId, (evt) => {
        this.pushEvent({
          id: evt.id,
          type: 'redemption',
          timestamp: evt.redemptionDate.getTime(),
          userId: evt.userId,
          userName: evt.userName,
          userDisplayName: evt.userDisplayName,
          headline: `Redeemed "${evt.rewardTitle}"`,
          message: evt.input || undefined,
          meta: {
            rewardTitle: evt.rewardTitle,
            rewardCost: evt.rewardCost
          }
        })
      })

      listener.onChannelCheer(broadcasterId, (evt) => {
        this.pushEvent({
          id: `cheer-${Date.now()}-${evt.userId ?? 'anon'}`,
          type: 'cheer',
          timestamp: Date.now(),
          userId: evt.userId ?? 'anonymous',
          userName: evt.userName ?? 'anonymous',
          userDisplayName: evt.isAnonymous ? 'Anonymous' : evt.userDisplayName ?? 'Someone',
          headline: `Cheered ${evt.bits.toLocaleString()} Bits`,
          message: evt.message || undefined,
          meta: { bits: evt.bits, isAnonymous: evt.isAnonymous }
        })
      })

      listener.onChannelFollow(broadcasterId, broadcasterId, (evt) => {
        this.pushEvent({
          id: `follow-${Date.now()}-${evt.userId}`,
          type: 'follow',
          timestamp: evt.followDate.getTime(),
          userId: evt.userId,
          userName: evt.userName,
          userDisplayName: evt.userDisplayName,
          headline: 'Followed the channel'
        })
      })

      listener.onChannelRaidTo(broadcasterId, (evt) => {
        this.pushEvent({
          id: `raid-${Date.now()}-${evt.raidingBroadcasterId}`,
          type: 'raid',
          timestamp: Date.now(),
          userId: evt.raidingBroadcasterId,
          userName: evt.raidingBroadcasterName,
          userDisplayName: evt.raidingBroadcasterDisplayName,
          headline: `Raided with ${evt.viewers.toLocaleString()} viewers!`,
          meta: { viewers: evt.viewers }
        })
      })

      listener.onChannelShoutoutCreate(broadcasterId, broadcasterId, (evt) => {
        this.pushChatMessage({
          id: `shoutout-${Date.now()}-${evt.shoutedOutBroadcasterId}`,
          timestamp: evt.startDate.getTime(),
          userId: evt.moderatorId,
          userName: evt.moderatorName,
          userDisplayName: evt.moderatorDisplayName,
          color: '#c83232',
          badges: [{ id: 'shoutout', label: 'SHOUTOUT', color: '#c83232' }],
          text: `Gave a shoutout to @${evt.shoutedOutBroadcasterDisplayName} (twitch.tv/${evt.shoutedOutBroadcasterName})`,
          isBroadcaster: evt.moderatorId === broadcasterId,
          isMod: true,
          isVip: false,
          isSubscriber: false
        })
      })

      listener.start()
      this.authManager.setChatConnection('live-authenticated')
    } catch (err) {
      console.error('[TwitchService] Failed to connect live client:', err)
      this.authManager.setChatConnection('disconnected')
    }
  }

  private async refreshLiveStreamInfo(): Promise<void> {
    if (!this.apiClient || !this.activeBroadcasterId) return
    const id = this.activeBroadcasterId

    try {
      const [channel, stream, followers, subs] = await Promise.allSettled([
        this.apiClient.channels.getChannelInfoById(id),
        this.apiClient.streams.getStreamByUserId(id),
        this.apiClient.channels.getChannelFollowerCount(id),
        this.apiClient.subscriptions.getSubscriptions(id, { limit: 1 })
      ])

      const ch = channel.status === 'fulfilled' ? channel.value : null
      const st = stream.status === 'fulfilled' ? stream.value : null

      const nextCategoryId = ch?.gameId ?? this.streamInfo.categoryId
      let categoryBoxArtUrl =
        nextCategoryId && nextCategoryId === this.streamInfo.categoryId
          ? this.streamInfo.categoryBoxArtUrl
          : undefined

      if (nextCategoryId && !categoryBoxArtUrl) {
        try {
          const game = await this.apiClient.games.getGameById(nextCategoryId)
          categoryBoxArtUrl = game?.boxArtUrl
        } catch {
          // Box art is optional
        }
      }

      this.streamInfo = {
        isLive: Boolean(st),
        title: ch?.title ?? this.streamInfo.title,
        categoryId: nextCategoryId,
        categoryName: ch?.gameName ?? this.streamInfo.categoryName,
        categoryBoxArtUrl,
        tags: ch?.tags ?? this.streamInfo.tags,
        viewerCount: st?.viewers ?? 0,
        startedAt: st?.startDate ? st.startDate.toISOString() : null,
        followerCount: followers.status === 'fulfilled' ? followers.value : this.streamInfo.followerCount,
        subscriberCount: subs.status === 'fulfilled' ? subs.value.total : this.streamInfo.subscriberCount
      }
      this.callbacks.onStreamInfoChanged(this.streamInfo)
    } catch (err) {
      console.error('[TwitchService] Failed to refresh stream info:', err)
    }
  }

  private async refreshLiveChatSettings(): Promise<void> {
    if (!this.apiClient || !this.activeBroadcasterId) return
    try {
      const settings = await this.apiClient.chat.getSettings(this.activeBroadcasterId)
      this.chatSettings = {
        slowMode: settings.slowModeEnabled,
        slowModeWaitTime: settings.slowModeDelay ?? 3,
        followerMode: settings.followerOnlyModeEnabled,
        followerModeDuration: settings.followerOnlyModeDelay ?? 0,
        subscriberMode: settings.subscriberOnlyModeEnabled,
        emoteMode: settings.emoteOnlyModeEnabled,
        uniqueChatMode: settings.uniqueChatModeEnabled
      }
      this.callbacks.onChatSettingsChanged(this.chatSettings)
    } catch (err) {
      console.error('[TwitchService] Failed to fetch chat settings:', err)
    }
  }

  private readonlyError<T = void>(): ActionResult<T> {
    return { ok: false, error: 'Connect Twitch in Settings to unlock live actions.' }
  }

  private formatHelixError(err: unknown, context: HelixErrorContext = 'general'): string {
    return formatHelixError(err, context)
  }

  async updateStreamInfo(input: UpdateStreamInfoInput): Promise<ActionResult<StreamInfo>> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      this.streamInfo = {
        ...this.streamInfo,
        title: input.title ?? this.streamInfo.title,
        categoryId: input.categoryId ?? this.streamInfo.categoryId,
        categoryName: input.categoryName ?? this.streamInfo.categoryName,
        tags: input.tags ?? this.streamInfo.tags
      }
      this.callbacks.onStreamInfoChanged(this.streamInfo)
      return { ok: true, data: this.streamInfo }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      await this.apiClient.channels.updateChannelInfo(this.activeBroadcasterId, {
        title: input.title,
        gameId: input.categoryId,
        tags: input.tags
      })
      await this.refreshLiveStreamInfo()
      return { ok: true, data: this.streamInfo }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async searchCategories(query: string): Promise<TwitchCategory[]> {
    const trimmed = query.trim()
    if (!trimmed) return DEMO_CATEGORIES

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo' || !this.apiClient) {
      const lower = trimmed.toLowerCase()
      return DEMO_CATEGORIES.filter((c) => c.name.toLowerCase().includes(lower))
    }

    try {
      const res = await this.apiClient.search.searchCategories(trimmed, { limit: 12 })
      return res.data.map((cat) => ({
        id: cat.id,
        name: cat.name,
        boxArtUrl: cat.boxArtUrl
      }))
    } catch {
      return []
    }
  }

  async updateChatSettings(patch: Partial<ChatSettings>): Promise<ActionResult<ChatSettings>> {
    const next: ChatSettings = { ...this.chatSettings, ...patch }
    const authState = this.authManager.getAuthState()

    if (authState.mode === 'demo') {
      this.chatSettings = next
      this.callbacks.onChatSettingsChanged(this.chatSettings)
      return { ok: true, data: this.chatSettings }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      await this.apiClient.chat.updateSettings(this.activeBroadcasterId, {
        slowModeEnabled: next.slowMode,
        slowModeDelay: next.slowMode ? next.slowModeWaitTime : undefined,
        followerOnlyModeEnabled: next.followerMode,
        followerOnlyModeDelay: next.followerMode ? next.followerModeDuration : undefined,
        subscriberOnlyModeEnabled: next.subscriberMode,
        emoteOnlyModeEnabled: next.emoteMode,
        uniqueChatModeEnabled: next.uniqueChatMode
      })
      await this.refreshLiveChatSettings()
      return { ok: true, data: this.chatSettings }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async sendChatMessage(message: string, replyParentMessageId?: string): Promise<ActionResult> {
    const trimmed = message.trim()
    if (!trimmed) return { ok: false, error: 'Message cannot be empty.' }

    // Route Twitch broadcaster slash commands that Helix POST /chat/messages
    // does not execute natively to their dedicated Helix endpoints.
    const slash = parseChatSlashCommand(trimmed)
    if (slash) {
      return this.executeSlashCommand(slash)
    }

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      const parent = replyParentMessageId
        ? this.chatHistory.find((m) => m.id === replyParentMessageId)
        : undefined
      this.pushChatMessage({
        id: `demo-send-${Date.now().toString(36)}`,
        timestamp: Date.now(),
        userId: 'broadcaster-demo',
        userName: 'stagehand_demo',
        userDisplayName: 'Broadcaster',
        color: '#c83232',
        badges: [{ id: 'broadcaster', label: 'LIVE', color: '#c83232' }],
        text: trimmed,
        isBroadcaster: true,
        isMod: true,
        isVip: false,
        isSubscriber: true,
        replyTo: parent
          ? {
              parentMessageId: parent.id,
              parentUserDisplayName: parent.userDisplayName,
              parentMessageBody: parent.text
            }
          : undefined
      })
      return { ok: true }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      await this.apiClient.chat.sendChatMessage(this.activeBroadcasterId, trimmed, {
        replyParentMessageId
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err, 'chat') }
    }
  }

  private async executeSlashCommand(
    slash: NonNullable<ReturnType<typeof parseChatSlashCommand>>
  ): Promise<ActionResult> {
    switch (slash.type) {
      case 'shoutout':
        return this.shoutout(slash.targetLogin)
      case 'announcement':
        return this.sendAnnouncement(slash.message, slash.color)
      case 'marker':
        return this.createStreamMarker(slash.description)
      case 'commercial':
        return this.runCommercial(slash.length)
      case 'slow': {
        const res = await this.updateChatSettings({
          slowMode: slash.enabled,
          ...(slash.waitTimeSeconds !== undefined ? { slowModeWaitTime: slash.waitTimeSeconds } : {})
        })
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      }
      case 'followers': {
        const res = await this.updateChatSettings({
          followerMode: slash.enabled,
          ...(slash.durationMinutes !== undefined
            ? { followerModeDuration: slash.durationMinutes }
            : {})
        })
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      }
      case 'emoteonly': {
        const res = await this.updateChatSettings({ emoteMode: slash.enabled })
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      }
      case 'subscribers': {
        const res = await this.updateChatSettings({ subscriberMode: slash.enabled })
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      }
      case 'uniquechat': {
        const res = await this.updateChatSettings({ uniqueChatMode: slash.enabled })
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      }
      case 'clear': {
        const authState = this.authManager.getAuthState()
        if (authState.mode === 'demo') {
          this.chatHistory = []
          this.callbacks.onChatHistoryUpdated?.([])
          return { ok: true }
        }
        if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
        try {
          await this.apiClient.moderation.deleteChatMessages(this.activeBroadcasterId)
          return { ok: true }
        } catch (err) {
          return { ok: false, error: this.formatHelixError(err) }
        }
      }
      case 'timeout':
      case 'ban':
      case 'unban': {
        if (!slash.targetLogin) {
          return { ok: false, error: `Enter a username for /${slash.type}.` }
        }
        const authState = this.authManager.getAuthState()
        if (authState.mode === 'demo') {
          const matching = this.chatHistory.find(
            (m) => m.userName.toLowerCase() === slash.targetLogin
          )
          if (slash.type === 'unban') return { ok: true }
          return this.banUser({
            userId: matching?.userId ?? `demo-${slash.targetLogin}`,
            userName: slash.targetLogin,
            durationSeconds: slash.type === 'timeout' ? slash.durationSeconds : undefined,
            reason: slash.reason
          })
        }
        if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
        try {
          const targetUser = await this.apiClient.users.getUserByName(slash.targetLogin)
          if (!targetUser) {
            return { ok: false, error: `User "${slash.targetLogin}" not found on Twitch.` }
          }
          if (slash.type === 'unban') {
            return this.unbanUser(targetUser.id)
          }
          return this.banUser({
            userId: targetUser.id,
            userName: targetUser.name,
            durationSeconds: slash.type === 'timeout' ? slash.durationSeconds : undefined,
            reason: slash.reason
          })
        } catch (err) {
          return { ok: false, error: this.formatHelixError(err) }
        }
      }
    }
  }

  async createStreamMarker(description?: string): Promise<ActionResult> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') return { ok: true }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
    try {
      await this.apiClient.streams.createStreamMarker(this.activeBroadcasterId, description)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err, 'marker') }
    }
  }

  async sendAnnouncement(message: string, color: AnnouncementColor = 'primary'): Promise<ActionResult> {
    const trimmed = message.trim()
    if (!trimmed) return { ok: false, error: 'Announcement cannot be empty.' }

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      this.pushChatMessage({
        id: `demo-ann-${Date.now().toString(36)}`,
        timestamp: Date.now(),
        userId: 'broadcaster-demo',
        userName: 'stagehand_demo',
        userDisplayName: 'Broadcaster',
        color: '#c83232',
        badges: [
          { id: 'broadcaster', label: 'ANNOUNCEMENT', color: '#c83232' }
        ],
        text: trimmed,
        isBroadcaster: true,
        isMod: true,
        isVip: false,
        isSubscriber: true
      })
      return { ok: true }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      await this.apiClient.chat.sendAnnouncement(this.activeBroadcasterId, {
        message: trimmed,
        color
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err, 'announcement') }
    }
  }

  async runCommercial(length: 30 | 60 | 90 | 120 | 150 | 180): Promise<ActionResult> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') return { ok: true }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
    try {
      await this.apiClient.channels.startChannelCommercial(this.activeBroadcasterId, length)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async shoutout(targetLogin: string): Promise<ActionResult> {
    const clean = targetLogin.trim().replace(/^@/, '').toLowerCase()
    if (!clean) return { ok: false, error: 'Enter a Twitch username to shout out.' }
    if (!/^\S+$/.test(clean)) {
      return { ok: false, error: 'Enter a valid Twitch username to shout out.' }
    }

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      this.pushChatMessage({
        id: `demo-so-${Date.now().toString(36)}`,
        timestamp: Date.now(),
        userId: 'broadcaster-demo',
        userName: 'stagehand_demo',
        userDisplayName: 'Broadcaster',
        color: '#c83232',
        badges: [{ id: 'shoutout', label: 'SHOUTOUT', color: '#c83232' }],
        text: `Gave a shoutout to @${clean} (twitch.tv/${clean})`,
        isBroadcaster: true,
        isMod: true,
        isVip: false,
        isSubscriber: true
      })
      return { ok: true }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
    try {
      const targetUser = await this.apiClient.users.getUserByName(clean)
      if (!targetUser) return { ok: false, error: `User "${clean}" not found on Twitch.` }
      if (targetUser.id === this.activeBroadcasterId) {
        return { ok: false, error: "You can't send a Twitch shoutout to your own channel." }
      }
      await this.apiClient.chat.shoutoutUser(this.activeBroadcasterId, targetUser.id)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err, 'shoutout') }
    }
  }

  async banUser(input: {
    userId: string
    userName?: string
    durationSeconds?: number
    reason?: string
  }): Promise<ActionResult> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      // Mark messages from user as deleted in demo
      for (const msg of this.chatHistory) {
        if (msg.userId === input.userId) {
          msg.deleted = true
          this.callbacks.onChatDeleted(msg.id)
        }
      }
      return { ok: true }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
    try {
      await this.apiClient.moderation.banUser(this.activeBroadcasterId, {
        user: input.userId,
        duration: input.durationSeconds,
        reason: input.reason ?? 'Moderated from Stagehand'
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async deleteMessage(messageId: string): Promise<ActionResult> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      this.markMessageDeletedEverywhere(messageId)
      this.callbacks.onChatDeleted(messageId)
      return { ok: true }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
    try {
      await this.apiClient.moderation.deleteChatMessages(this.activeBroadcasterId, messageId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async getChannelPointRewards(): Promise<
    Array<{
      id: string
      title: string
      cost: number
      prompt: string
      backgroundColor: string
      isEnabled: boolean
      userInputRequired: boolean
    }>
  > {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      return [
        {
          id: 'demo-red',
          title: 'Red Room',
          cost: 500,
          prompt: 'Switch room lights to crimson red',
          backgroundColor: '#c83232',
          isEnabled: true,
          userInputRequired: false
        },
        {
          id: 'demo-blue',
          title: 'Chill Blue',
          cost: 500,
          prompt: 'Switch room lights to blue',
          backgroundColor: '#3b82f6',
          isEnabled: true,
          userInputRequired: false
        },
        {
          id: 'demo-custom',
          title: 'Change Lights',
          cost: 1000,
          prompt: 'Type any color name or hex code',
          backgroundColor: '#a855f7',
          isEnabled: true,
          userInputRequired: true
        },
        {
          id: 'demo-blackout',
          title: 'Blackout (15s)',
          cost: 2500,
          prompt: 'Turn off stream lights for 15 seconds',
          backgroundColor: '#1f1f1d',
          isEnabled: true,
          userInputRequired: false
        }
      ]
    }
    if (!this.apiClient || !this.activeBroadcasterId) return []
    try {
      const rewards = await this.apiClient.channelPoints.getCustomRewards(this.activeBroadcasterId)
      return rewards.map((r) => ({
        id: r.id,
        title: r.title,
        cost: r.cost,
        prompt: r.prompt,
        backgroundColor: r.backgroundColor,
        isEnabled: r.isEnabled,
        userInputRequired: r.userInputRequired
      }))
    } catch {
      // Non-Affiliate/Partner channels return 403; degrade gracefully to empty list
      return []
    }
  }

  async updateRedemptionStatus(
    rewardId: string,
    redemptionId: string,
    status: 'FULFILLED' | 'CANCELED'
  ): Promise<ActionResult> {
    const cleanRewardId = rewardId.trim()
    const cleanRedemptionId = redemptionId.trim()
    if (!cleanRewardId || !cleanRedemptionId) {
      return { ok: false, error: 'Reward ID and redemption ID are required.' }
    }
    if (status !== 'FULFILLED' && status !== 'CANCELED') {
      return { ok: false, error: 'Redemption status must be FULFILLED or CANCELED.' }
    }

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') return { ok: true }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      await this.apiClient.channelPoints.updateRedemptionStatusByIds(
        this.activeBroadcasterId,
        cleanRewardId,
        [cleanRedemptionId],
        status
      )
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async updateReward(rewardId: string, patch: TwitchRewardPatch): Promise<ActionResult> {
    const cleanRewardId = rewardId.trim()
    if (!cleanRewardId) {
      return { ok: false, error: 'Reward ID is required.' }
    }

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') return { ok: true }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      await this.apiClient.channelPoints.updateCustomReward(
        this.activeBroadcasterId,
        cleanRewardId,
        {
          title: patch.title,
          prompt: patch.prompt,
          cost: patch.cost,
          isEnabled: patch.isEnabled,
          isPaused: patch.isPaused
        }
      )
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async createClip(): Promise<ActionResult<TwitchClipResult>> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      const id = `demo-clip-${Date.now().toString(36)}`
      return {
        ok: true,
        data: {
          id,
          url: `https://clips.twitch.tv/${id}`,
          editUrl: `https://clips.twitch.tv/${id}/edit`
        }
      }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      const clipId = await this.apiClient.clips.createClip({ channel: this.activeBroadcasterId })
      return {
        ok: true,
        data: {
          id: clipId,
          url: `https://clips.twitch.tv/${clipId}`,
          editUrl: `https://clips.twitch.tv/${clipId}/edit`
        }
      }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async createPoll(
    input: TwitchPollInput
  ): Promise<ActionResult<{ id: string; title: string }>> {
    const title = input.title.trim()
    if (!title) return { ok: false, error: 'Poll title cannot be empty.' }

    const choices = input.choices.map((c) => c.trim()).filter(Boolean)
    if (choices.length < 2 || choices.length > 5) {
      return { ok: false, error: 'Polls require between 2 and 5 choices.' }
    }

    if (!Number.isFinite(input.durationSeconds)) {
      return { ok: false, error: 'Poll duration must be a valid number of seconds.' }
    }
    const duration = Math.max(15, Math.min(1800, Math.round(input.durationSeconds)))

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      return {
        ok: true,
        data: { id: `demo-poll-${Date.now().toString(36)}`, title }
      }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      const poll = await this.apiClient.polls.createPoll(this.activeBroadcasterId, {
        title,
        choices,
        duration,
        ...(input.channelPointsPerVote && input.channelPointsPerVote > 0
          ? { channelPointsPerVote: Math.round(input.channelPointsPerVote) }
          : {})
      })
      return { ok: true, data: { id: poll.id, title: poll.title } }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async createPrediction(
    input: TwitchPredictionInput
  ): Promise<ActionResult<{ id: string; title: string }>> {
    const title = input.title.trim()
    if (!title) return { ok: false, error: 'Prediction title cannot be empty.' }

    const outcomes = input.outcomes.map((o) => o.trim()).filter(Boolean)
    if (outcomes.length < 2 || outcomes.length > 10) {
      return { ok: false, error: 'Predictions require between 2 and 10 outcomes.' }
    }

    if (!Number.isFinite(input.durationSeconds)) {
      return { ok: false, error: 'Prediction duration must be a valid number of seconds.' }
    }
    const autoLockAfter = Math.max(30, Math.min(1800, Math.round(input.durationSeconds)))

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      return {
        ok: true,
        data: { id: `demo-prediction-${Date.now().toString(36)}`, title }
      }
    }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()

    try {
      const prediction = await this.apiClient.predictions.createPrediction(
        this.activeBroadcasterId,
        {
          title,
          outcomes,
          autoLockAfter
        }
      )
      return { ok: true, data: { id: prediction.id, title: prediction.title } }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async unbanUser(userId: string): Promise<ActionResult> {
    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') return { ok: true }
    if (!this.apiClient || !this.activeBroadcasterId) return this.readonlyError()
    try {
      await this.apiClient.moderation.unbanUser(this.activeBroadcasterId, userId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatHelixError(err) }
    }
  }

  async getUserCard(userId: string, userName?: string): Promise<UserCardData> {
    const normalizedName = userName?.trim().toLowerCase()
    const cachedById = this.userMessages.get(userId) ?? []
    const cachedByName = normalizedName ? this.userMessages.get(normalizedName) ?? [] : []
    const combined = cachedById.length >= cachedByName.length ? cachedById : cachedByName
    const fallbackMatches =
      combined.length > 0
        ? combined
        : this.chatHistory.filter(
            (m) =>
              m.userId === userId ||
              (normalizedName ? m.userName.toLowerCase() === normalizedName : false)
          )

    const latestMsg = fallbackMatches[fallbackMatches.length - 1]
    const userEvents = this.events.filter(
      (e) =>
        e.userId === userId ||
        (normalizedName ? e.userName.toLowerCase() === normalizedName : false)
    )
    const persistedStat = this.userStats.getStats(
      this.getActiveChannelKey(),
      latestMsg?.userId ?? userId
    )

    const base: UserCardData = {
      userId: latestMsg?.userId ?? userId,
      userName: latestMsg?.userName ?? normalizedName ?? userId,
      userDisplayName: latestMsg?.userDisplayName ?? userName ?? userId,
      color: latestMsg?.color ?? pickFallbackColor(userId),
      totalMessagesSeen:
        persistedStat?.messageCount ?? latestMsg?.userMessageCount ?? fallbackMatches.length,
      firstSeenAt: persistedStat?.firstSeenAt ?? fallbackMatches[0]?.timestamp,
      badges: latestMsg?.badges ?? [],
      isBroadcaster: latestMsg?.isBroadcaster ?? false,
      isMod: latestMsg?.isMod ?? false,
      isVip: latestMsg?.isVip ?? false,
      isSubscriber: latestMsg?.isSubscriber ?? false,
      messages: fallbackMatches,
      events: userEvents
    }

    const authState = this.authManager.getAuthState()
    if (authState.mode === 'demo') {
      return {
        ...base,
        createdAt: new Date(Date.now() - 4 * 365 * 24 * 60 * 60 * 1000).toISOString(),
        followedAt: base.isBroadcaster
          ? null
          : new Date(Date.now() - 412 * 24 * 60 * 60 * 1000).toISOString()
      }
    }

    if (this.apiClient && this.activeBroadcasterId && /^\d+$/.test(base.userId)) {
      try {
        const [userRes, followRes] = await Promise.allSettled([
          this.apiClient.users.getUserById(base.userId),
          this.apiClient.channels.getChannelFollowers(this.activeBroadcasterId, base.userId)
        ])
        if (userRes.status === 'fulfilled' && userRes.value) {
          base.profileImageUrl = userRes.value.profilePictureUrl
          base.createdAt = userRes.value.creationDate.toISOString()
          base.userDisplayName = userRes.value.displayName
          base.userName = userRes.value.name
        }
        if (followRes.status === 'fulfilled') {
          const follow = followRes.value.data?.[0]
          base.followedAt = follow?.followDate ? follow.followDate.toISOString() : null
        }
      } catch {
        // Fall back gracefully to cached session data
      }
    }

    return base
  }
}
