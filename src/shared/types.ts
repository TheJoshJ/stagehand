export type AppIcon =
  | { type: 'favicon'; url?: string }
  | { type: 'heroicon'; name: string }
  | { type: 'image'; dataUrl: string }

export type PluginKind = 'webview' | 'plugin' | 'builtin'

export interface LeftAppItem {
  id: string
  name: string
  description?: string
  kind?: PluginKind
  /** When kind === 'plugin', the installed plugin's ID */
  pluginId?: string
  icon: AppIcon
  url: string
  keepAlive?: boolean
  preferredWidth?: number
  source: 'manifest' | 'custom' | 'plugin'
}

export interface AppsManifest {
  version: string
  apps: Array<Omit<LeftAppItem, 'source'>>
}

export interface RectBounds {
  x: number
  y: number
  width: number
  height: number
}

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right'

export interface TooltipPayload {
  title: string
  description?: string
  hint?: string
  /** A shortcut such as `Ctrl 1`, drawn as a key cap beside the title. */
  keys?: string
  anchor: RectBounds
  side?: TooltipSide
}

export interface AppsState {
  apps: LeftAppItem[]
  activeAppId: string | null
  manifestUrl: string
  manifestVersion: string
  lastManifestSync: number | null
  loadedAppIds: string[]
  loadingAppId: string | null
  appErrors: Record<string, string>
  /** True when the embedded `persist:stagehand-apps` session has a Twitch login cookie. */
  viewerCardSignedIn?: boolean
}

export interface TwitchBroadcasterInfo {
  id: string
  login: string
  displayName: string
  profileImageUrl?: string
}

export type TwitchAuthStatus = 'disconnected' | 'connecting' | 'connected' | 'error'
export type TwitchAuthMethod = 'stagehand' | 'custom'
export type DashboardMode = 'live' | 'demo'
export type ChatConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'live-readonly'
  | 'live-authenticated'
  | 'demo'

export interface TwitchDeviceAuthState {
  userCode: string
  verificationUri: string
  expiresAt: number
}

export interface TwitchAuthState {
  status: TwitchAuthStatus
  mode: DashboardMode
  watchChannel: string
  chatConnection: ChatConnectionStatus
  authMethod: TwitchAuthMethod | null
  deviceAuth: TwitchDeviceAuthState | null
  hasClientConfig: boolean
  clientId: string
  hasClientSecret: boolean
  redirectUri: string
  broadcaster: TwitchBroadcasterInfo | null
  tokenExpiresAt: number | null
  hasRefreshToken: boolean
  lastRefreshedAt: number | null
  scopes: string[]
  error?: string
}

export interface TwitchClientConfigInput {
  clientId: string
  clientSecret?: string
}

export interface StreamInfo {
  isLive: boolean
  title: string
  categoryId: string
  categoryName: string
  categoryBoxArtUrl?: string
  tags: string[]
  viewerCount: number
  startedAt: string | null
  followerCount: number
  subscriberCount: number
}

export interface UpdateStreamInfoInput {
  title?: string
  categoryId?: string
  categoryName?: string
  tags?: string[]
}

export interface TwitchCategory {
  id: string
  name: string
  boxArtUrl?: string
}

export interface ChatSettings {
  slowMode: boolean
  slowModeWaitTime: number
  followerMode: boolean
  followerModeDuration: number
  subscriberMode: boolean
  emoteMode: boolean
  uniqueChatMode: boolean
}

export type StreamEventType =
  | 'sub'
  | 'resub'
  | 'gift_sub'
  | 'redemption'
  | 'cheer'
  | 'follow'
  | 'raid'
  | 'tip'
  | 'custom'

export interface GiftRecipient {
  userId: string
  userDisplayName: string
}

export interface StreamEvent {
  id: string
  type: StreamEventType
  timestamp: number
  userId: string
  userName: string
  userDisplayName: string
  headline: string
  message?: string
  acknowledged?: boolean
  meta?: {
    tier?: '1000' | '2000' | '3000' | 'Prime'
    months?: number
    streakMonths?: number
    giftCount?: number
    /** Fills in after the event, as Twitch names each recipient of a gift batch. */
    giftRecipients?: GiftRecipient[]
    bits?: number
    rewardTitle?: string
    rewardCost?: number
    viewers?: number
    isAnonymous?: boolean
    amount?: number
    currency?: string
    provider?: string
    source?: string
    sourcePluginId?: string
    isTest?: boolean
    silent?: boolean
  }
}

export interface ChatBadge {
  id: string
  version?: string
  label: string
  imageUrl?: string
  color?: string
}

export interface ChatEmoteOccurrence {
  id: string
  start: number
  end: number
  url: string
}

export type ThirdPartyEmoteProvider = '7tv' | 'bttv' | 'ffz'

export interface EmoteInfo {
  id: string
  name: string
  url: string
  zeroWidth?: boolean
  provider: ThirdPartyEmoteProvider | 'twitch'
}

export interface EmoteCatalog {
  channelId: string | null
  emotes: Record<string, EmoteInfo>
  byProvider?: {
    '7tv': Record<string, EmoteInfo>
    bttv: Record<string, EmoteInfo>
    ffz: Record<string, EmoteInfo>
  }
}

export interface ObsTelemetry {
  connected: boolean
  streaming: boolean
  recording: boolean
  recordingPaused: boolean
  streamTimecode: string
  recordTimecode: string
  bitrateKbps: number | null
  fps: number | null
  cpuUsage: number | null
  memoryMb: number | null
  droppedFrames: number | null
  totalFrames: number | null
  renderMissedFrames: number | null
  outputSkippedFrames: number | null
  updatedAt: number
}

export interface ChannelChatSnapshot {
  channel: string
  status: ChatConnectionStatus
  messages: ChatMessage[]
  emotes: EmoteCatalog
}

export interface TwitchFollowedChannel {
  broadcasterId: string
  broadcasterLogin: string
  broadcasterName: string
  profileImageUrl?: string
  isLive: boolean
  isSubscribed: boolean
  subTier?: string
  isGiftSub?: boolean
  title?: string
  categoryName?: string
  viewerCount?: number
  thumbnailUrl?: string
  startedAt?: string
  followedAt?: string
}

export interface TwitchFollowedDirectory {
  channels: TwitchFollowedChannel[]
  missingFollowsScope: boolean
  missingSubsScope: boolean
  fetchedAt: number
}

export interface TwitchClipPreview {
  id: string
  url: string
  title: string
  creatorName: string
  broadcasterName?: string
  thumbnailUrl?: string
  durationSeconds?: number
  viewCount?: number
}

export interface LinkPreviewData {
  ok: boolean
  kind?: 'image' | 'card'
  url: string
  finalUrl?: string
  domain?: string
  redirected?: boolean
  title?: string
  description?: string
  siteName?: string
  imageUrl?: string
  error?: string
}

export interface ChatMessage {
  id: string
  timestamp: number
  userId: string
  userName: string
  userDisplayName: string
  color: string
  badges: ChatBadge[]
  text: string
  twitchEmotes?: ChatEmoteOccurrence[]
  isBroadcaster: boolean
  isMod: boolean
  isVip: boolean
  isSubscriber: boolean
  isFirstMessage?: boolean
  isReturningChatter?: boolean
  userMessageCount?: number
  replyTo?: {
    parentMessageId: string
    parentUserDisplayName: string
    parentMessageBody: string
  }
  deleted?: boolean
}

export interface UserCardData {
  userId: string
  userName: string
  userDisplayName: string
  color: string
  profileImageUrl?: string
  createdAt?: string
  followedAt?: string | null
  totalMessagesSeen?: number
  firstSeenAt?: number
  badges: ChatBadge[]
  isBroadcaster: boolean
  isMod: boolean
  isVip: boolean
  isSubscriber: boolean
  messages: ChatMessage[]
  events: StreamEvent[]
}

export type AnnouncementColor = 'primary' | 'blue' | 'green' | 'orange' | 'purple'

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  availableVersion?: string
  releaseUrl?: string
  canAutoUpdate?: boolean
  lastCheckedAt?: number
  progress?: number
  deferredWhileLive: boolean
  error?: string
}

export interface WindowState {
  isMaximized: boolean
  alwaysOnTop: boolean
  openAtLogin: boolean
}

export interface WindowBootstrap {
  windowId: string
  isMain: boolean
  initialPanel?: string
  initialTree?: unknown
}

export interface PopoutSummary {
  /** Map of panelId -> windowId for every panel currently hosted in a popout window. */
  panels: Record<string, string>
}

export interface PopoutPanelInput {
  panelId: string
  label?: string
  width?: number
  height?: number
  screenX?: number
  screenY?: number
}

export interface CrossDragStartInput {
  panelId: string
  label: string
  width?: number
  height?: number
}

export interface CrossDragHoverEvent {
  panelId: string
  x: number
  y: number
}

export interface CrossDragDropEvent {
  panelId: string
  x: number
  y: number
}

export interface CrossDragFinishResult {
  outcome: 'docked' | 'popped-out' | 'moved' | 'cancelled'
}

/** Tabs of a plugin's page in the Plugins browser. */
export type PluginPageSection = 'settings' | 'about' | 'logs'

export type MainWindowAction =
  | { type: 'open-settings'; section?: string }
  | { type: 'open-plugins'; pluginId?: string; section?: PluginPageSection }
  /** Sent to every window: the one showing the plugin opens its settings. */
  | { type: 'open-plugin-settings'; pluginId: string }
  | { type: 'open-add-app' }
  | { type: 'open-edit-app'; appId: string }

export interface ActionResult<T = void> {
  ok: boolean
  data?: T
  error?: string
}
