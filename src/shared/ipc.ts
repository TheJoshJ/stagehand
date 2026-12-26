import type { ObsCommand, ObsState, ObsConnection, ObsPrefs, ObsRule } from './obs'
import type {
  ActionResult,
  AnnouncementColor,
  AppIcon,
  AppsState,
  ChannelChatSnapshot,
  ChatConnectionStatus,
  ChatMessage,
  ChatSettings,
  CrossDragDropEvent,
  CrossDragFinishResult,
  CrossDragHoverEvent,
  CrossDragStartInput,
  DashboardMode,
  EmoteCatalog,
  LinkPreviewData,
  MainWindowAction,
  ObsTelemetry,
  PopoutPanelInput,
  PopoutSummary,
  RectBounds,
  StreamEvent,
  StreamEventType,
  StreamInfo,
  TooltipPayload,
  TwitchAuthMethod,
  TwitchAuthState,
  TwitchCategory,
  TwitchClientConfigInput,
  TwitchClipPreview,
  TwitchFollowedChannel,
  TwitchFollowedDirectory,
  UpdateState,
  UpdateStreamInfoInput,
  UserCardData,
  WindowBootstrap,
  WindowState
} from './types'
import type {
  PluginInstallPreview,
  PluginsState,
  PluginToastPayload
} from './plugin-types'

export const IPC = {
  // Window
  WINDOW_RESET_PROFILE: 'window:reset-profile',
  WINDOW_GET_STATE: 'window:get-state',
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_SET_ALWAYS_ON_TOP: 'window:set-always-on-top',
  WINDOW_SET_OPEN_AT_LOGIN: 'window:set-open-at-login',
  WINDOW_STATE_CHANGED: 'window:state-changed',
  SHELL_OPEN_EXTERNAL: 'shell:open-external',

  // Multi-window / Tear-off docking
  WINDOW_GET_BOOTSTRAP: 'window:get-bootstrap',
  WINDOW_GET_POPOUTS: 'window:get-popouts',
  WINDOW_POPOUTS_CHANGED: 'window:popouts-changed',
  WINDOW_REPORT_LAYOUT: 'window:report-layout',
  WINDOW_POPOUT_PANEL: 'window:popout-panel',
  WINDOW_FOCUS_PANEL: 'window:focus-panel',
  WINDOW_CLAIM_PANEL: 'window:claim-panel',
  WINDOW_DOCK_BACK: 'window:dock-back',
  WINDOW_CLOSE_ALL_POPOUTS: 'window:close-all-popouts',
  WINDOW_DISPATCH_MAIN_ACTION: 'window:dispatch-main-action',
  WINDOW_MAIN_ACTION: 'window:main-action',
  WINDOW_RECEIVE_PANELS: 'window:receive-panels',
  WINDOW_REMOVE_PANEL: 'window:remove-panel',
  WINDOW_ACTIVATE_PANEL: 'window:activate-panel',
  WINDOW_CROSS_DRAG_START: 'window:cross-drag-start',
  WINDOW_CROSS_DRAG_UPDATE: 'window:cross-drag-update',
  WINDOW_CROSS_DRAG_FINISH: 'window:cross-drag-finish',
  WINDOW_CROSS_DRAG_CANCEL: 'window:cross-drag-cancel',
  WINDOW_EXTERNAL_DRAG_HOVER: 'window:external-drag-hover',
  WINDOW_EXTERNAL_DRAG_LEAVE: 'window:external-drag-leave',
  WINDOW_EXTERNAL_DRAG_DROP: 'window:external-drag-drop',

  // Left-rail apps (WebContentsView manager)
  APPS_GET_STATE: 'apps:get-state',
  APPS_SELECT: 'apps:select',
  APPS_RELOAD: 'apps:reload',
  APPS_UNLOAD: 'apps:unload',
  APPS_SYNC_VISIBLE_BOUNDS: 'apps:sync-visible-bounds',
  APPS_SET_OVERLAY_ACTIVE: 'apps:set-overlay-active',
  APPS_SET_VIEWER_CARD_URL: 'apps:set-viewer-card-url',
  APPS_POPOUT_VIEWER_CARD: 'apps:popout-viewer-card',
  APPS_LOAD_PLAYER: 'apps:load-player',
  APPS_CLEAR_PLAYER: 'apps:clear-player',
  APPS_SET_PLAYER_MUTED: 'apps:set-player-muted',
  APPS_RELOAD_PLAYER: 'apps:reload-player',
  APPS_OPEN_TWITCH_WEB_LOGIN: 'apps:open-twitch-web-login',
  APPS_REFRESH_MANIFEST: 'apps:refresh-manifest',
  APPS_SET_MANIFEST_URL: 'apps:set-manifest-url',
  APPS_ADD_CUSTOM: 'apps:add-custom',
  APPS_UPDATE_CUSTOM: 'apps:update-custom',
  APPS_REMOVE_CUSTOM: 'apps:remove-custom',
  APPS_FETCH_FAVICON: 'apps:fetch-favicon',
  APPS_SHOW_CONTEXT_MENU: 'apps:show-context-menu',
  APPS_STATE_CHANGED: 'apps:state-changed',

  // Twitch Auth
  TWITCH_AUTH_GET_STATE: 'twitch:auth-get-state',
  TWITCH_AUTH_SAVE_CONFIG: 'twitch:auth-save-config',
  TWITCH_AUTH_CONNECT: 'twitch:auth-connect',
  TWITCH_AUTH_CANCEL: 'twitch:auth-cancel',
  TWITCH_AUTH_FOCUS_WINDOW: 'twitch:auth-focus-window',
  TWITCH_AUTH_DISCONNECT: 'twitch:auth-disconnect',
  TWITCH_AUTH_SET_MODE: 'twitch:auth-set-mode',
  TWITCH_AUTH_SET_WATCH_CHANNEL: 'twitch:auth-set-watch-channel',
  TWITCH_AUTH_REFRESH_TOKEN: 'twitch:auth-refresh-token',
  TWITCH_AUTH_CHANGED: 'twitch:auth-changed',

  // Twitch Stream Info & Mod
  TWITCH_GET_STREAM_INFO: 'twitch:get-stream-info',
  TWITCH_UPDATE_STREAM_INFO: 'twitch:update-stream-info',
  TWITCH_SEARCH_CATEGORIES: 'twitch:search-categories',
  TWITCH_GET_CHAT_SETTINGS: 'twitch:get-chat-settings',
  TWITCH_UPDATE_CHAT_SETTINGS: 'twitch:update-chat-settings',
  TWITCH_CREATE_MARKER: 'twitch:create-marker',
  TWITCH_SEND_ANNOUNCEMENT: 'twitch:send-announcement',
  TWITCH_RUN_COMMERCIAL: 'twitch:run-commercial',
  TWITCH_SHOUTOUT: 'twitch:shoutout',
  TWITCH_BAN_USER: 'twitch:ban-user',
  TWITCH_UNBAN_USER: 'twitch:unban-user',
  TWITCH_DELETE_MESSAGE: 'twitch:delete-message',
  TWITCH_GET_USER_CARD: 'twitch:get-user-card',
  TWITCH_GET_FOLLOWED_CHANNELS: 'twitch:get-followed-channels',
  TWITCH_SEARCH_CHANNELS: 'twitch:search-channels',
  TWITCH_GET_CLIP: 'twitch:get-clip',
  TWITCH_STREAM_INFO_CHANGED: 'twitch:stream-info-changed',
  TWITCH_CHAT_SETTINGS_CHANGED: 'twitch:chat-settings-changed',

  // Twitch Events
  TWITCH_GET_EVENTS: 'twitch:get-events',
  TWITCH_REPLAY_EVENT: 'twitch:replay-event',
  TWITCH_ACK_EVENT: 'twitch:ack-event',
  TWITCH_CLEAR_EVENTS: 'twitch:clear-events',
  TWITCH_SIMULATE_EVENT: 'twitch:simulate-event',
  TWITCH_EVENT_RECEIVED: 'twitch:event-received',
  TWITCH_EVENT_UPDATED: 'twitch:event-updated',

  // Twitch Chat
  TWITCH_GET_CHAT_HISTORY: 'twitch:get-chat-history',
  TWITCH_SEND_CHAT: 'twitch:send-chat',
  TWITCH_CHAT_RECEIVED: 'twitch:chat-received',
  TWITCH_CHAT_DELETED: 'twitch:chat-deleted',
  TWITCH_CHAT_HISTORY_UPDATED: 'twitch:chat-history-updated',
  TWITCH_GET_EMOTES: 'twitch:get-emotes',
  TWITCH_EMOTES_CHANGED: 'twitch:emotes-changed',

  // Multi-channel creator chat tabs (e.g. `chat:thersguy`)
  TWITCH_CHANNEL_JOIN: 'twitch:channel-join',
  TWITCH_CHANNEL_LEAVE: 'twitch:channel-leave',
  TWITCH_CHANNEL_GET_SNAPSHOT: 'twitch:channel-get-snapshot',
  TWITCH_CHANNEL_SEND_CHAT: 'twitch:channel-send-chat',
  TWITCH_CHANNEL_CHAT_RECEIVED: 'twitch:channel-chat-received',
  TWITCH_CHANNEL_CHAT_DELETED: 'twitch:channel-chat-deleted',
  TWITCH_CHANNEL_MESSAGES_UPDATED: 'twitch:channel-messages-updated',
  TWITCH_CHANNEL_STATUS_CHANGED: 'twitch:channel-status-changed',
  TWITCH_CHANNEL_EMOTES_CHANGED: 'twitch:channel-emotes-changed',

  // Links (Safe Viewer & Hover Previews)
  LINKS_OPEN_SAFE_VIEWER: 'links:open-safe-viewer',
  LINKS_FETCH_PREVIEW: 'links:fetch-preview',

  // Stylized Native-Safe Floating Tooltip Overlay
  TOOLTIP_SHOW: 'tooltip:show',
  TOOLTIP_HIDE: 'tooltip:hide',

  // Updater
  UPDATER_GET_STATE: 'updater:get-state',
  UPDATER_CHECK: 'updater:check',
  UPDATER_DOWNLOAD: 'updater:download',
  UPDATER_INSTALL: 'updater:install',
  UPDATER_STATE_CHANGED: 'updater:state-changed',

  // Sandboxed Plugin System
  PLUGINS_GET_STATE: 'plugins:get-state',
  PLUGINS_PREVIEW_FEED_ENTRY: 'plugins:preview-feed-entry',
  PLUGINS_PREVIEW_GITHUB: 'plugins:preview-github',
  PLUGINS_PREVIEW_LOCAL: 'plugins:preview-local',
  PLUGINS_CONFIRM_INSTALL: 'plugins:confirm-install',
  PLUGINS_CANCEL_PREVIEW: 'plugins:cancel-preview',
  PLUGINS_UNINSTALL: 'plugins:uninstall',
  PLUGINS_SET_ENABLED: 'plugins:set-enabled',
  PLUGINS_RELOAD: 'plugins:reload',
  PLUGINS_OPEN_SETUP: 'plugins:open-setup',
  PLUGINS_SAVE_SETTINGS: 'plugins:save-settings',
  PLUGINS_CLEAR_LOGS: 'plugins:clear-logs',
  PLUGINS_ADD_FEED: 'plugins:add-feed',
  PLUGINS_REMOVE_FEED: 'plugins:remove-feed',
  PLUGINS_REFRESH_FEEDS: 'plugins:refresh-feeds',
  PLUGINS_CHECK_UPDATES: 'plugins:check-updates',
  PLUGINS_APPROVE_UPDATE: 'plugins:approve-update',
  PLUGINS_SET_AUTO_UPDATE: 'plugins:set-auto-update',
  PLUGINS_SET_HOTKEY: 'plugins:set-hotkey',
  PLUGINS_INVOKE_PALETTE_COMMAND: 'plugins:invoke-palette-command',
  PLUGINS_TOAST: 'plugins:toast',
  PLUGINS_STATE_CHANGED: 'plugins:state-changed',

  OBS_STATE: 'obs:state',
  OBS_METERS: 'obs:meters',
  OBS_TEST: 'obs:test',
  OBS_DETECT: 'obs:detect',
  OBS_CONNECT: 'obs:connect',
  OBS_DISCONNECT: 'obs:disconnect',
  OBS_FORGET: 'obs:forget',
  OBS_COMMAND: 'obs:command',
  OBS_PREFS: 'obs:prefs',
  OBS_RULES: 'obs:rules',
  OBS_OVERLAY: 'obs:overlay',
  OBS_GET_TELEMETRY: 'obs:get-telemetry',
  OBS_TELEMETRY_CHANGED: 'obs:telemetry-changed'
} as const

export type Unsubscribe = () => void

export interface StagehandApi {
  window: {
    resetProfile: () => Promise<void>
    getState: () => Promise<WindowState>
    minimize: () => Promise<void>
    toggleMaximize: () => Promise<void>
    close: () => Promise<void>
    setAlwaysOnTop: (value: boolean) => Promise<void>
    setOpenAtLogin: (value: boolean) => Promise<void>
    openExternal: (url: string) => Promise<void>
    onStateChange: (cb: (state: WindowState) => void) => Unsubscribe

    // Multi-window / Tear-off docking
    getBootstrap: () => Promise<WindowBootstrap>
    getPopouts: () => Promise<PopoutSummary>
    onPopoutsChange: (cb: (summary: PopoutSummary) => void) => Unsubscribe
    reportLayout: (input: { panels: string[]; tree?: unknown }) => void
    popoutPanel: (input: PopoutPanelInput) => Promise<ActionResult>
    focusPanel: (panelId: string) => Promise<boolean>
    claimPanel: (panelId: string) => Promise<void>
    dockBackToMain: (panels: string[]) => Promise<void>
    closeAllPopouts: () => Promise<void>
    dispatchMainAction: (action: MainWindowAction) => Promise<void>
    onMainAction: (cb: (action: MainWindowAction) => void) => Unsubscribe
    onReceivePanels: (cb: (panels: string[]) => void) => Unsubscribe
    onRemovePanel: (cb: (panelId: string) => void) => Unsubscribe
    onActivatePanel: (cb: (panelId: string) => void) => Unsubscribe
    beginCrossDrag: (input: CrossDragStartInput) => void
    updateCrossDrag: (input: { insideSource: boolean }) => void
    finishCrossDrag: () => Promise<CrossDragFinishResult>
    cancelCrossDrag: () => void
    onExternalDragHover: (cb: (evt: CrossDragHoverEvent) => void) => Unsubscribe
    onExternalDragLeave: (cb: () => void) => Unsubscribe
    onExternalDragDrop: (cb: (evt: CrossDragDropEvent) => void) => Unsubscribe
  }
  apps: {
    getState: () => Promise<AppsState>
    select: (appId: string | null) => Promise<AppsState>
    reload: (appId: string) => Promise<void>
    unload: (appId: string) => Promise<AppsState>
    syncVisibleBounds: (
      boundsByAppId: Record<string, RectBounds>,
      occludedAppIds?: string[]
    ) => Promise<void>
    setOverlayActive: (active: boolean) => Promise<void>
    setViewerCardUrl: (url: string | null) => Promise<void>
    popoutViewerCard: (url: string, title?: string) => Promise<void>
    loadPlayer: (channelLogin: string) => Promise<ActionResult>
    clearPlayer: () => Promise<void>
    setPlayerMuted: (muted: boolean) => Promise<void>
    reloadPlayer: () => Promise<void>
    openTwitchWebLogin: () => Promise<void>
    refreshManifest: () => Promise<ActionResult<AppsState>>
    setManifestUrl: (url: string) => Promise<ActionResult<AppsState>>
    addCustomApp: (input: {
      name: string
      url: string
      icon: AppIcon
      description?: string
      keepAlive?: boolean
    }) => Promise<ActionResult<AppsState>>
    updateCustomApp: (input: {
      id: string
      name?: string
      url?: string
      icon?: AppIcon
      description?: string
      keepAlive?: boolean
    }) => Promise<ActionResult<AppsState>>
    removeCustomApp: (appId: string) => Promise<AppsState>
    fetchFavicon: (url: string) => Promise<string | null>
    showContextMenu: (appId: string) => Promise<'edit' | 'remove' | 'reload' | 'open-external' | null>
    onStateChange: (cb: (state: AppsState) => void) => Unsubscribe
  }
  twitch: {
    getAuthState: () => Promise<TwitchAuthState>
    saveClientConfig: (config: TwitchClientConfigInput) => Promise<ActionResult<TwitchAuthState>>
    connect: (method?: TwitchAuthMethod) => Promise<ActionResult<TwitchAuthState>>
    cancelConnect: () => Promise<TwitchAuthState>
    focusAuthWindow: () => Promise<void>
    disconnect: () => Promise<TwitchAuthState>
    setMode: (mode: DashboardMode) => Promise<TwitchAuthState>
    setWatchChannel: (channel: string) => Promise<TwitchAuthState>
    refreshToken: () => Promise<ActionResult<TwitchAuthState>>
    onAuthChange: (cb: (state: TwitchAuthState) => void) => Unsubscribe

    getStreamInfo: () => Promise<StreamInfo>
    updateStreamInfo: (input: UpdateStreamInfoInput) => Promise<ActionResult<StreamInfo>>
    searchCategories: (query: string) => Promise<TwitchCategory[]>
    getChatSettings: () => Promise<ChatSettings>
    updateChatSettings: (patch: Partial<ChatSettings>) => Promise<ActionResult<ChatSettings>>
    createMarker: (description?: string) => Promise<ActionResult>
    sendAnnouncement: (message: string, color?: AnnouncementColor) => Promise<ActionResult>
    runCommercial: (length: 30 | 60 | 90 | 120 | 150 | 180) => Promise<ActionResult>
    shoutout: (targetLogin: string) => Promise<ActionResult>
    banUser: (input: {
      userId: string
      userName?: string
      durationSeconds?: number
      reason?: string
    }) => Promise<ActionResult>
    unbanUser: (userId: string) => Promise<ActionResult>
    deleteMessage: (messageId: string) => Promise<ActionResult>
    getUserCard: (userId: string, userName?: string) => Promise<UserCardData>
    getFollowedChannels: (forceRefresh?: boolean) => Promise<ActionResult<TwitchFollowedDirectory>>
    searchChannels: (query: string, liveOnly?: boolean) => Promise<TwitchFollowedChannel[]>
    getClip: (slug: string) => Promise<TwitchClipPreview | null>
    onStreamInfoChange: (cb: (info: StreamInfo) => void) => Unsubscribe
    onChatSettingsChange: (cb: (settings: ChatSettings) => void) => Unsubscribe

    getEvents: () => Promise<StreamEvent[]>
    replayEvent: (id: string) => Promise<ActionResult<unknown>>
    acknowledgeEvent: (id: string) => Promise<void>
    clearEvents: () => Promise<void>
    simulateDemoEvent: (type?: StreamEventType) => Promise<StreamEvent | null>
    onEvent: (cb: (event: StreamEvent) => void) => Unsubscribe
    onEventUpdated: (cb: (event: StreamEvent) => void) => Unsubscribe

    getChatHistory: () => Promise<ChatMessage[]>
    sendChatMessage: (message: string, replyParentMessageId?: string) => Promise<ActionResult>
    onChatMessage: (cb: (msg: ChatMessage) => void) => Unsubscribe
    onChatMessageDeleted: (cb: (messageId: string) => void) => Unsubscribe
    onChatHistoryUpdated: (cb: (messages: ChatMessage[]) => void) => Unsubscribe
    getEmotes: () => Promise<EmoteCatalog>
    onEmotesChange: (cb: (catalog: EmoteCatalog) => void) => Unsubscribe

    joinChannelChat: (channel: string) => Promise<ActionResult<ChannelChatSnapshot>>
    leaveChannelChat: (channel: string) => Promise<ActionResult>
    getChannelChatSnapshot: (channel: string) => Promise<ChannelChatSnapshot>
    sendChannelChat: (
      channel: string,
      message: string,
      replyParentMessageId?: string
    ) => Promise<ActionResult>
    onChannelChatMessage: (
      cb: (payload: { channel: string; message: ChatMessage }) => void
    ) => Unsubscribe
    onChannelChatDeleted: (
      cb: (payload: { channel: string; messageId: string }) => void
    ) => Unsubscribe
    onChannelMessagesUpdated: (
      cb: (payload: { channel: string; messages: ChatMessage[] }) => void
    ) => Unsubscribe
    onChannelStatusChanged: (
      cb: (payload: { channel: string; status: ChatConnectionStatus }) => void
    ) => Unsubscribe
    onChannelEmotesChanged: (
      cb: (payload: { channel: string; catalog: EmoteCatalog }) => void
    ) => Unsubscribe
  }
  links: {
    openSafeViewer: (url: string) => Promise<ActionResult>
    fetchPreview: (url: string) => Promise<LinkPreviewData>
  }
  tooltip: {
    show: (payload: TooltipPayload) => void
    hide: () => void
  }
  updater: {
    getState: () => Promise<UpdateState>
    checkForUpdates: () => Promise<UpdateState>
    downloadUpdate: () => Promise<ActionResult>
    quitAndInstall: () => Promise<void>
    onStateChange: (cb: (state: UpdateState) => void) => Unsubscribe
  }
  plugins: {
    getState: () => Promise<PluginsState>
    previewFromFeed: (input: {
      feedUrl: string
      pluginId: string
    }) => Promise<ActionResult<PluginInstallPreview>>
    previewFromGithub: (repo: string) => Promise<ActionResult<PluginInstallPreview>>
    previewFromLocalFolder: () => Promise<ActionResult<PluginInstallPreview>>
    confirmInstall: (previewId: string) => Promise<ActionResult<PluginsState>>
    cancelPreview: (previewId: string) => Promise<void>
    uninstall: (pluginId: string) => Promise<ActionResult<PluginsState>>
    setEnabled: (pluginId: string, enabled: boolean) => Promise<ActionResult<PluginsState>>
    reload: (pluginId: string) => Promise<ActionResult<PluginsState>>
    openSetup: (pluginId: string) => Promise<ActionResult>
    saveSettings: (input: {
      pluginId: string
      values: Record<string, string | number | boolean>
      secrets?: Record<string, string | null>
    }) => Promise<ActionResult<PluginsState>>
    clearLogs: (pluginId: string) => Promise<void>
    addFeed: (url: string) => Promise<ActionResult<PluginsState>>
    removeFeed: (url: string) => Promise<PluginsState>
    refreshFeeds: () => Promise<ActionResult<PluginsState>>
    checkUpdates: () => Promise<ActionResult<PluginsState>>
    approveUpdate: (pluginId: string) => Promise<ActionResult<PluginsState>>
    setAutoUpdate: (enabled: boolean) => Promise<PluginsState>
    setHotkey: (
      pluginId: string,
      hotkeyId: string,
      accelerator: string | null
    ) => Promise<ActionResult<PluginsState>>
    invokePaletteCommand: (pluginId: string, commandId: string) => Promise<ActionResult>
    onToast: (cb: (payload: PluginToastPayload) => void) => Unsubscribe
    onStateChange: (cb: (state: PluginsState) => void) => Unsubscribe
  }
  obs: {
    getState: () => Promise<ObsState>
    onState: (cb: (state: ObsState) => void) => Unsubscribe
    onMeters: (cb: (levels: Record<string, number>) => void) => Unsubscribe
    test: (config: ObsConnection) => Promise<void>
    detect: () => Promise<boolean>
    connect: (config?: ObsConnection) => Promise<void>
    disconnect: () => Promise<void>
    forget: () => Promise<void>
    command: (cmd: ObsCommand) => Promise<void>
    preferences: (prefs: Partial<ObsPrefs>) => Promise<void>
    setRules: (rules: ObsRule[]) => Promise<void>
    addOverlay: (id: string, page: string) => Promise<string>
    getTelemetry: () => Promise<ObsTelemetry | null>
    onTelemetryChange: (cb: (telemetry: ObsTelemetry | null) => void) => Unsubscribe
  }
}
