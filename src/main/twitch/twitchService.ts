import { ApiClient } from '@twurple/api'
import { RefreshingAuthProvider } from '@twurple/auth'
import { EventSubWsListener } from '@twurple/eventsub-ws'
import { EMPTY_STREAM_INFO } from '@shared/constants'
import { normalizeTwitchLogin } from '@shared/twitch'
import type {
  ActionResult,
  AnnouncementColor,
  ChannelChatSnapshot,
  ChatConnectionStatus,
  ChatMessage,
  ChatSettings,
  EmoteCatalog,
  GiftRecipient,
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
import {
  createInitialDemoChat,
  createInitialDemoChatSettings,
  createInitialDemoEvents,
  createInitialDemoStreamInfo,
  createSimulatedDemoEvent
} from './demoProvider'
import { EmoteManager } from './emoteManager'
import {
  createDemoFollowedDirectory,
  FollowedChannelsManager,
  sanitizeTwitchAvatarUrl
} from './followedChannels'
import { giftEventId, GiftRecipientTracker } from './giftRecipients'
import { TwitchClipService } from './twitchClipService'
import { TwitchHelixActions } from './twitchHelixActions'
import {
  formatHelixError,
  parseChatSlashCommand,
  type HelixErrorContext
} from './twitchHelpers'
import { executeSlashCommand } from './twitchSlashExecutor'
import { UserStatsStore } from './userStatsStore'

interface TwitchServiceCallbacks {
  onStreamInfoChanged: (info: StreamInfo) => void
  onChatSettingsChanged: (settings: ChatSettings) => void
  onEventReceived: (
    event: StreamEvent,
    options?: { silent?: boolean; sourcePluginId?: string }
  ) => void
  onEventUpdated: (event: StreamEvent) => void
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
  private giftRecipients = new GiftRecipientTracker()
  private chatHistory: ChatMessage[] = []
  private userMessages = new Map<string, ChatMessage[]>()
  private rawBadgesByMessageId = new Map<string, Record<string, string>>()
  private userStats = new UserStatsStore()
  private emoteManager: EmoteManager
  private badgeManager = new TwitchBadgeManager()
  private followedChannels = new FollowedChannelsManager()
  private clipService: TwitchClipService
  private helixActions: TwitchHelixActions
  private channelChats: ChannelChatManager

  constructor(authManager: TwitchAuthManager, callbacks: TwitchServiceCallbacks) {
    this.authManager = authManager
    this.callbacks = callbacks
    this.emoteManager = new EmoteManager((catalog) => this.callbacks.onEmotesChanged(catalog))
    this.clipService = new TwitchClipService({
      isDemoMode: () => this.authManager.getAuthState().mode === 'demo',
      getApiClient: () => this.apiClient
    })
    this.helixActions = new TwitchHelixActions({
      isDemoMode: () => this.authManager.getAuthState().mode === 'demo',
      getApiClient: () => this.apiClient,
      getActiveBroadcasterId: () => this.activeBroadcasterId,
      getActiveChannelKey: () => this.getActiveChannelKey(),
      getStreamInfo: () => this.streamInfo,
      setStreamInfo: (info) => {
        this.streamInfo = info
        this.callbacks.onStreamInfoChanged(this.streamInfo)
      },
      refreshLiveStreamInfo: () => this.refreshLiveStreamInfo(),
      getChatSettings: () => this.chatSettings,
      setChatSettings: (settings) => {
        this.chatSettings = settings
        this.callbacks.onChatSettingsChanged(this.chatSettings)
      },
      refreshLiveChatSettings: () => this.refreshLiveChatSettings(),
      getChatHistory: () => this.chatHistory,
      clearDemoChatHistory: () => {
        this.chatHistory = []
        this.callbacks.onChatHistoryUpdated?.([])
      },
      getUserMessages: (key) => this.userMessages.get(key),
      getEvents: () => this.events,
      getUserStats: (channelKey, userKey) => this.userStats.getStats(channelKey, userKey),
      pushChatMessage: (msg, rawBadges) => this.pushChatMessage(msg, rawBadges),
      markMessageDeletedEverywhere: (messageId) => this.markMessageDeletedEverywhere(messageId),
      onChatDeleted: (messageId) => this.callbacks.onChatDeleted(messageId)
    })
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

  getClip(rawSlug: string): Promise<TwitchClipPreview | null> {
    return this.clipService.getClip(rawSlug)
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
    const normalized = normalizeTwitchLogin(channel)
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
      },
      onGiftRecipient: (giftId, recipient) => this.addGiftRecipient(giftId, recipient)
    })
    this.anonClient.start()
  }

  private pushEvent(incoming: StreamEvent): void {
    const event = this.giftRecipients.attachPending(incoming)
    this.events = [event, ...this.events].slice(0, MAX_EVENTS)
    this.callbacks.onEventReceived(event)
  }

  private addGiftRecipient(giftId: string, recipient: GiftRecipient): void {
    const updated = this.giftRecipients.add(this.events, giftId, recipient)
    if (updated) this.callbacks.onEventUpdated(updated)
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
      } catch {}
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
        if (evt.isGift) return // Handled by the chat notification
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

      // Gifts come from chat notices because only those name the recipients.
      listener.onChannelChatNotification(broadcasterId, broadcasterId, (evt) => {
        if (evt.type !== 'community_sub_gift' && evt.type !== 'sub_gift') return
        const isBatch = evt.type === 'community_sub_gift'
        if (!isBatch && evt.communityGiftId) {
          this.addGiftRecipient(evt.communityGiftId, {
            userId: evt.recipientId,
            userDisplayName: evt.recipientDisplayName
          })
          return
        }
        const count = isBatch ? evt.amount : 1
        const tierLabel = `Tier ${Number(evt.tier) / 1000 || 1}`
        this.pushEvent({
          id: giftEventId(isBatch ? evt.id : evt.messageId),
          type: 'gift_sub',
          timestamp: Date.now(),
          userId: evt.chatterIsAnonymous ? 'anonymous' : evt.chatterId,
          userName: evt.chatterIsAnonymous ? 'anonymous' : evt.chatterName,
          userDisplayName: evt.chatterIsAnonymous ? 'Anonymous' : evt.chatterDisplayName,
          headline: isBatch
            ? `Gifted ${count} ${tierLabel} Sub${count > 1 ? 's' : ''}!`
            : `Gifted a ${tierLabel} Sub to ${evt.recipientDisplayName}!`,
          meta: { tier: evt.tier, giftCount: count, isAnonymous: evt.chatterIsAnonymous }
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
          userDisplayName: evt.isAnonymous ? 'Anonymous' : (evt.userDisplayName ?? 'Someone'),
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

  updateStreamInfo(input: UpdateStreamInfoInput): Promise<ActionResult<StreamInfo>> {
    return this.helixActions.updateStreamInfo(input)
  }

  searchCategories(query: string): Promise<TwitchCategory[]> {
    return this.helixActions.searchCategories(query)
  }

  updateChatSettings(patch: Partial<ChatSettings>): Promise<ActionResult<ChatSettings>> {
    return this.helixActions.updateChatSettings(patch)
  }

  async sendChatMessage(message: string, replyParentMessageId?: string): Promise<ActionResult> {
    const trimmed = message.trim()
    if (!trimmed) return { ok: false, error: 'Message cannot be empty.' }

    // Route Twitch broadcaster slash commands that Helix POST /chat/messages
    // does not execute natively to their dedicated Helix endpoints.
    const slash = parseChatSlashCommand(trimmed)
    if (slash) {
      return executeSlashCommand(slash, {
        isDemoMode: () => this.authManager.getAuthState().mode === 'demo',
        findDemoChatUserId: (loginLower) =>
          this.chatHistory.find((m) => m.userName.toLowerCase() === loginLower)?.userId,
        shoutout: (targetLogin) => this.shoutout(targetLogin),
        sendAnnouncement: (msg, color) => this.sendAnnouncement(msg, color),
        createStreamMarker: (description) => this.createStreamMarker(description),
        runCommercial: (length) => this.runCommercial(length),
        updateChatSettings: (patch) => this.updateChatSettings(patch),
        banUser: (input) => this.banUser(input),
        unbanUser: (userId) => this.unbanUser(userId),
        clearChat: () => this.helixActions.clearChat(),
        resolveLiveUserByLogin: (login) => this.helixActions.resolveLiveUserByLogin(login)
      })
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

  createStreamMarker(description?: string): Promise<ActionResult> {
    return this.helixActions.createStreamMarker(description)
  }

  sendAnnouncement(message: string, color: AnnouncementColor = 'primary'): Promise<ActionResult> {
    return this.helixActions.sendAnnouncement(message, color)
  }

  runCommercial(length: 30 | 60 | 90 | 120 | 150 | 180): Promise<ActionResult> {
    return this.helixActions.runCommercial(length)
  }

  shoutout(targetLogin: string): Promise<ActionResult> {
    return this.helixActions.shoutout(targetLogin)
  }

  banUser(input: {
    userId: string
    userName?: string
    durationSeconds?: number
    reason?: string
  }): Promise<ActionResult> {
    return this.helixActions.banUser(input)
  }

  deleteMessage(messageId: string): Promise<ActionResult> {
    return this.helixActions.deleteMessage(messageId)
  }

  getChannelPointRewards(): Promise<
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
    return this.helixActions.getChannelPointRewards()
  }

  updateRedemptionStatus(
    rewardId: string,
    redemptionId: string,
    status: 'FULFILLED' | 'CANCELED'
  ): Promise<ActionResult> {
    return this.helixActions.updateRedemptionStatus(rewardId, redemptionId, status)
  }

  updateReward(rewardId: string, patch: TwitchRewardPatch): Promise<ActionResult> {
    return this.helixActions.updateReward(rewardId, patch)
  }

  createClip(): Promise<ActionResult<TwitchClipResult>> {
    return this.helixActions.createClip()
  }

  getVotingResults(kind: 'poll' | 'prediction', id: string) {
    return this.helixActions.getVotingResults(kind, id)
  }

  createPoll(input: TwitchPollInput): Promise<ActionResult<{ id: string; title: string }>> {
    return this.helixActions.createPoll(input)
  }

  createPrediction(
    input: TwitchPredictionInput
  ): Promise<ActionResult<{ id: string; title: string }>> {
    return this.helixActions.createPrediction(input)
  }

  unbanUser(userId: string): Promise<ActionResult> {
    return this.helixActions.unbanUser(userId)
  }

  getUserCard(userId: string, userName?: string): Promise<UserCardData> {
    return this.helixActions.getUserCard(userId, userName)
  }
}
