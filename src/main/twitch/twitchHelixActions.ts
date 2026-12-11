import type { ApiClient } from '@twurple/api'
import { isValidTwitchLogin, normalizeTwitchLogin } from '@shared/twitch'
import type {
  ActionResult,
  AnnouncementColor,
  ChatMessage,
  ChatSettings,
  StreamEvent,
  StreamInfo,
  TwitchCategory,
  UpdateStreamInfoInput,
  UserCardData
} from '@shared/types'
import type {
  TwitchClipResult,
  TwitchPollInput,
  TwitchPredictionInput,
  TwitchRewardPatch
} from '@shared/plugin-types'
import { pickFallbackColor } from './chatNormalize'
import { DEMO_CATEGORIES } from './demoProvider'
import { formatHelixError, type HelixErrorContext } from './twitchHelpers'
import type { PersistedUserStat } from './userStatsStore'

export interface TwitchHelixActionsHost {
  isDemoMode: () => boolean
  getApiClient: () => ApiClient | null
  getActiveBroadcasterId: () => string | null
  getActiveChannelKey: () => string
  getStreamInfo: () => StreamInfo
  setStreamInfo: (info: StreamInfo) => void
  refreshLiveStreamInfo: () => Promise<void>
  getChatSettings: () => ChatSettings
  setChatSettings: (settings: ChatSettings) => void
  refreshLiveChatSettings: () => Promise<void>
  getChatHistory: () => ChatMessage[]
  clearDemoChatHistory: () => void
  getUserMessages: (key: string) => ChatMessage[] | undefined
  getEvents: () => StreamEvent[]
  getUserStats: (channelKey: string, userKey: string) => PersistedUserStat | null
  pushChatMessage: (msg: ChatMessage, rawBadges?: Record<string, string>) => void
  markMessageDeletedEverywhere: (messageId: string) => void
  onChatDeleted: (messageId: string) => void
}

export class TwitchHelixActions {
  private host: TwitchHelixActionsHost

  constructor(host: TwitchHelixActionsHost) {
    this.host = host
  }

  private readonlyError<T = void>(): ActionResult<T> {
    return { ok: false, error: 'Connect Twitch in Settings to unlock live actions.' }
  }

  private formatError(err: unknown, context: HelixErrorContext = 'general'): string {
    return formatHelixError(err, context)
  }

  async updateStreamInfo(input: UpdateStreamInfoInput): Promise<ActionResult<StreamInfo>> {
    if (this.host.isDemoMode()) {
      const current = this.host.getStreamInfo()
      const next: StreamInfo = {
        ...current,
        title: input.title ?? current.title,
        categoryId: input.categoryId ?? current.categoryId,
        categoryName: input.categoryName ?? current.categoryName,
        tags: input.tags ?? current.tags
      }
      this.host.setStreamInfo(next)
      return { ok: true, data: this.host.getStreamInfo() }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      await apiClient.channels.updateChannelInfo(broadcasterId, {
        title: input.title,
        gameId: input.categoryId,
        tags: input.tags
      })
      await this.host.refreshLiveStreamInfo()
      return { ok: true, data: this.host.getStreamInfo() }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async searchCategories(query: string): Promise<TwitchCategory[]> {
    const trimmed = query.trim()
    if (!trimmed) return DEMO_CATEGORIES

    const apiClient = this.host.getApiClient()
    if (this.host.isDemoMode() || !apiClient) {
      const lower = trimmed.toLowerCase()
      return DEMO_CATEGORIES.filter((c) => c.name.toLowerCase().includes(lower))
    }

    try {
      const res = await apiClient.search.searchCategories(trimmed, { limit: 12 })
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
    const next: ChatSettings = { ...this.host.getChatSettings(), ...patch }

    if (this.host.isDemoMode()) {
      this.host.setChatSettings(next)
      return { ok: true, data: this.host.getChatSettings() }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      await apiClient.chat.updateSettings(broadcasterId, {
        slowModeEnabled: next.slowMode,
        slowModeDelay: next.slowMode ? next.slowModeWaitTime : undefined,
        followerOnlyModeEnabled: next.followerMode,
        followerOnlyModeDelay: next.followerMode ? next.followerModeDuration : undefined,
        subscriberOnlyModeEnabled: next.subscriberMode,
        emoteOnlyModeEnabled: next.emoteMode,
        uniqueChatModeEnabled: next.uniqueChatMode
      })
      await this.host.refreshLiveChatSettings()
      return { ok: true, data: this.host.getChatSettings() }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async clearChat(): Promise<ActionResult> {
    if (this.host.isDemoMode()) {
      this.host.clearDemoChatHistory()
      return { ok: true }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      await apiClient.moderation.deleteChatMessages(broadcasterId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async resolveLiveUserByLogin(
    login: string
  ): Promise<ActionResult<{ id: string; name: string }>> {
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      const targetUser = await apiClient.users.getUserByName(login)
      if (!targetUser) {
        return { ok: false, error: `User "${login}" not found on Twitch.` }
      }
      return { ok: true, data: { id: targetUser.id, name: targetUser.name } }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async createStreamMarker(description?: string): Promise<ActionResult> {
    if (this.host.isDemoMode()) return { ok: true }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      await apiClient.streams.createStreamMarker(broadcasterId, description)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err, 'marker') }
    }
  }

  async sendAnnouncement(
    message: string,
    color: AnnouncementColor = 'primary'
  ): Promise<ActionResult> {
    const trimmed = message.trim()
    if (!trimmed) return { ok: false, error: 'Announcement cannot be empty.' }

    if (this.host.isDemoMode()) {
      this.host.pushChatMessage({
        id: `demo-ann-${Date.now().toString(36)}`,
        timestamp: Date.now(),
        userId: 'broadcaster-demo',
        userName: 'stagehand_demo',
        userDisplayName: 'Broadcaster',
        color: '#c83232',
        badges: [{ id: 'broadcaster', label: 'ANNOUNCEMENT', color: '#c83232' }],
        text: trimmed,
        isBroadcaster: true,
        isMod: true,
        isVip: false,
        isSubscriber: true
      })
      return { ok: true }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      await apiClient.chat.sendAnnouncement(broadcasterId, {
        message: trimmed,
        color
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err, 'announcement') }
    }
  }

  async runCommercial(length: 30 | 60 | 90 | 120 | 150 | 180): Promise<ActionResult> {
    if (this.host.isDemoMode()) return { ok: true }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      await apiClient.channels.startChannelCommercial(broadcasterId, length)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async shoutout(targetLogin: string): Promise<ActionResult> {
    const clean = normalizeTwitchLogin(targetLogin)
    if (!clean) return { ok: false, error: 'Enter a Twitch username to shout out.' }
    if (!isValidTwitchLogin(clean)) {
      return { ok: false, error: 'Enter a valid Twitch username to shout out.' }
    }

    if (this.host.isDemoMode()) {
      this.host.pushChatMessage({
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
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      const targetUser = await apiClient.users.getUserByName(clean)
      if (!targetUser) return { ok: false, error: `User "${clean}" not found on Twitch.` }
      if (targetUser.id === broadcasterId) {
        return { ok: false, error: "You can't send a Twitch shoutout to your own channel." }
      }
      await apiClient.chat.shoutoutUser(broadcasterId, targetUser.id)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err, 'shoutout') }
    }
  }

  async banUser(input: {
    userId: string
    userName?: string
    durationSeconds?: number
    reason?: string
  }): Promise<ActionResult> {
    if (this.host.isDemoMode()) {
      // Mark messages from user as deleted in demo
      for (const msg of this.host.getChatHistory()) {
        if (msg.userId === input.userId) {
          msg.deleted = true
          this.host.onChatDeleted(msg.id)
        }
      }
      return { ok: true }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      await apiClient.moderation.banUser(broadcasterId, {
        user: input.userId,
        duration: input.durationSeconds,
        reason: input.reason ?? 'Moderated from Stagehand'
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async unbanUser(userId: string): Promise<ActionResult> {
    if (this.host.isDemoMode()) return { ok: true }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      await apiClient.moderation.unbanUser(broadcasterId, userId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async deleteMessage(messageId: string): Promise<ActionResult> {
    if (this.host.isDemoMode()) {
      this.host.markMessageDeletedEverywhere(messageId)
      this.host.onChatDeleted(messageId)
      return { ok: true }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()
    try {
      await apiClient.moderation.deleteChatMessages(broadcasterId, messageId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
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
    if (this.host.isDemoMode()) {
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
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return []
    try {
      const rewards = await apiClient.channelPoints.getCustomRewards(broadcasterId)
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

    if (this.host.isDemoMode()) return { ok: true }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      await apiClient.channelPoints.updateRedemptionStatusByIds(
        broadcasterId,
        cleanRewardId,
        [cleanRedemptionId],
        status
      )
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async updateReward(rewardId: string, patch: TwitchRewardPatch): Promise<ActionResult> {
    const cleanRewardId = rewardId.trim()
    if (!cleanRewardId) {
      return { ok: false, error: 'Reward ID is required.' }
    }

    if (this.host.isDemoMode()) return { ok: true }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      await apiClient.channelPoints.updateCustomReward(broadcasterId, cleanRewardId, {
        title: patch.title,
        prompt: patch.prompt,
        cost: patch.cost,
        isEnabled: patch.isEnabled,
        isPaused: patch.isPaused
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async createClip(): Promise<ActionResult<TwitchClipResult>> {
    if (this.host.isDemoMode()) {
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
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      const clipId = await apiClient.clips.createClip({ channel: broadcasterId })
      return {
        ok: true,
        data: {
          id: clipId,
          url: `https://clips.twitch.tv/${clipId}`,
          editUrl: `https://clips.twitch.tv/${clipId}/edit`
        }
      }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async getVotingResults(kind: 'poll' | 'prediction', id: string): Promise<ActionResult<{
    status: string
    options: { title: string; count: number }[]
  }>> {
    if ((kind !== 'poll' && kind !== 'prediction') || typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) {
      return { ok: false, error: 'Invalid vote reference.' }
    }
    const client = this.host.getApiClient()
    const channel = this.host.getActiveBroadcasterId()
    if (!client || !channel || this.host.isDemoMode()) return this.readonlyError()
    try {
      if (kind === 'poll') {
        const poll = await client.polls.getPollById(channel, id)
        if (poll) return { ok: true, data: { status: poll.status, options: poll.choices.map(c => ({ title: c.title, count: c.totalVotes })) } }
      } else {
        const prediction = await client.predictions.getPredictionById(channel, id)
        if (prediction) return { ok: true, data: { status: prediction.status, options: prediction.outcomes.map(o => ({ title: o.title, count: o.users })) } }
      }
      return { ok: false, error: 'Vote unavailable.' }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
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

    if (this.host.isDemoMode()) {
      return {
        ok: true,
        data: { id: `demo-poll-${Date.now().toString(36)}`, title }
      }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      const poll = await apiClient.polls.createPoll(broadcasterId, {
        title,
        choices,
        duration,
        ...(input.channelPointsPerVote && input.channelPointsPerVote > 0
          ? { channelPointsPerVote: Math.round(input.channelPointsPerVote) }
          : {})
      })
      return { ok: true, data: { id: poll.id, title: poll.title } }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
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

    if (this.host.isDemoMode()) {
      return {
        ok: true,
        data: { id: `demo-prediction-${Date.now().toString(36)}`, title }
      }
    }
    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (!apiClient || !broadcasterId) return this.readonlyError()

    try {
      const prediction = await apiClient.predictions.createPrediction(broadcasterId, {
        title,
        outcomes,
        autoLockAfter
      })
      return { ok: true, data: { id: prediction.id, title: prediction.title } }
    } catch (err) {
      return { ok: false, error: this.formatError(err) }
    }
  }

  async getUserCard(userId: string, userName?: string): Promise<UserCardData> {
    const normalizedName = userName?.trim().toLowerCase()
    const cachedById = this.host.getUserMessages(userId) ?? []
    const cachedByName = normalizedName ? (this.host.getUserMessages(normalizedName) ?? []) : []
    const combined = cachedById.length >= cachedByName.length ? cachedById : cachedByName
    const fallbackMatches =
      combined.length > 0
        ? combined
        : this.host
            .getChatHistory()
            .filter(
              (m) =>
                m.userId === userId ||
                (normalizedName ? m.userName.toLowerCase() === normalizedName : false)
            )

    const latestMsg = fallbackMatches[fallbackMatches.length - 1]
    const userEvents = this.host
      .getEvents()
      .filter(
        (e) =>
          e.userId === userId ||
          (normalizedName ? e.userName.toLowerCase() === normalizedName : false)
      )
    const persistedStat = this.host.getUserStats(
      this.host.getActiveChannelKey(),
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

    if (this.host.isDemoMode()) {
      return {
        ...base,
        createdAt: new Date(Date.now() - 4 * 365 * 24 * 60 * 60 * 1000).toISOString(),
        followedAt: base.isBroadcaster
          ? null
          : new Date(Date.now() - 412 * 24 * 60 * 60 * 1000).toISOString()
      }
    }

    const apiClient = this.host.getApiClient()
    const broadcasterId = this.host.getActiveBroadcasterId()
    if (apiClient && broadcasterId && /^\d+$/.test(base.userId)) {
      try {
        const [userRes, followRes] = await Promise.allSettled([
          apiClient.users.getUserById(base.userId),
          apiClient.channels.getChannelFollowers(broadcasterId, base.userId)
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
