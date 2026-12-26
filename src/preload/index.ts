import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type StagehandApi, type Unsubscribe } from '@shared/ipc'

function subscribe<T>(channel: string, cb: (payload: T) => void): Unsubscribe {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: StagehandApi = {
  window: {
    resetProfile: () => ipcRenderer.invoke(IPC.WINDOW_RESET_PROFILE),
    getState: () => ipcRenderer.invoke(IPC.WINDOW_GET_STATE),
    minimize: () => ipcRenderer.invoke(IPC.WINDOW_MINIMIZE),
    toggleMaximize: () => ipcRenderer.invoke(IPC.WINDOW_TOGGLE_MAXIMIZE),
    close: () => ipcRenderer.invoke(IPC.WINDOW_CLOSE),
    setAlwaysOnTop: (value) => ipcRenderer.invoke(IPC.WINDOW_SET_ALWAYS_ON_TOP, value),
    setOpenAtLogin: (value) => ipcRenderer.invoke(IPC.WINDOW_SET_OPEN_AT_LOGIN, value),
    openExternal: (url) => ipcRenderer.invoke(IPC.SHELL_OPEN_EXTERNAL, url),
    onStateChange: (cb) => subscribe(IPC.WINDOW_STATE_CHANGED, cb),

    getBootstrap: () => ipcRenderer.invoke(IPC.WINDOW_GET_BOOTSTRAP),
    getPopouts: () => ipcRenderer.invoke(IPC.WINDOW_GET_POPOUTS),
    onPopoutsChange: (cb) => subscribe(IPC.WINDOW_POPOUTS_CHANGED, cb),
    reportLayout: (input) => ipcRenderer.send(IPC.WINDOW_REPORT_LAYOUT, input),
    popoutPanel: (input) => ipcRenderer.invoke(IPC.WINDOW_POPOUT_PANEL, input),
    focusPanel: (panelId) => ipcRenderer.invoke(IPC.WINDOW_FOCUS_PANEL, panelId),
    claimPanel: (panelId) => ipcRenderer.invoke(IPC.WINDOW_CLAIM_PANEL, panelId),
    dockBackToMain: (panels) => ipcRenderer.invoke(IPC.WINDOW_DOCK_BACK, panels),
    closeAllPopouts: () => ipcRenderer.invoke(IPC.WINDOW_CLOSE_ALL_POPOUTS),
    dispatchMainAction: (action) => ipcRenderer.invoke(IPC.WINDOW_DISPATCH_MAIN_ACTION, action),
    onMainAction: (cb) => subscribe(IPC.WINDOW_MAIN_ACTION, cb),
    onReceivePanels: (cb) => subscribe(IPC.WINDOW_RECEIVE_PANELS, cb),
    onRemovePanel: (cb) => subscribe(IPC.WINDOW_REMOVE_PANEL, cb),
    onActivatePanel: (cb) => subscribe(IPC.WINDOW_ACTIVATE_PANEL, cb),
    beginCrossDrag: (input) => ipcRenderer.send(IPC.WINDOW_CROSS_DRAG_START, input),
    updateCrossDrag: (input) => ipcRenderer.send(IPC.WINDOW_CROSS_DRAG_UPDATE, input),
    finishCrossDrag: () => ipcRenderer.invoke(IPC.WINDOW_CROSS_DRAG_FINISH),
    cancelCrossDrag: () => ipcRenderer.send(IPC.WINDOW_CROSS_DRAG_CANCEL),
    onExternalDragHover: (cb) => subscribe(IPC.WINDOW_EXTERNAL_DRAG_HOVER, cb),
    onExternalDragLeave: (cb) => {
      const listener = () => cb()
      ipcRenderer.on(IPC.WINDOW_EXTERNAL_DRAG_LEAVE, listener)
      return () => ipcRenderer.removeListener(IPC.WINDOW_EXTERNAL_DRAG_LEAVE, listener)
    },
    onExternalDragDrop: (cb) => subscribe(IPC.WINDOW_EXTERNAL_DRAG_DROP, cb)
  },
  apps: {
    getState: () => ipcRenderer.invoke(IPC.APPS_GET_STATE),
    select: (appId) => ipcRenderer.invoke(IPC.APPS_SELECT, appId),
    reload: (appId) => ipcRenderer.invoke(IPC.APPS_RELOAD, appId),
    unload: (appId) => ipcRenderer.invoke(IPC.APPS_UNLOAD, appId),
    syncVisibleBounds: (boundsByAppId, occludedAppIds) =>
      ipcRenderer.invoke(IPC.APPS_SYNC_VISIBLE_BOUNDS, boundsByAppId, occludedAppIds),
    setOverlayActive: (active) => ipcRenderer.invoke(IPC.APPS_SET_OVERLAY_ACTIVE, active),
    setViewerCardUrl: (url) => ipcRenderer.invoke(IPC.APPS_SET_VIEWER_CARD_URL, url),
    popoutViewerCard: (url, title) => ipcRenderer.invoke(IPC.APPS_POPOUT_VIEWER_CARD, url, title),
    loadPlayer: (channelLogin) => ipcRenderer.invoke(IPC.APPS_LOAD_PLAYER, channelLogin),
    clearPlayer: () => ipcRenderer.invoke(IPC.APPS_CLEAR_PLAYER),
    setPlayerMuted: (muted) => ipcRenderer.invoke(IPC.APPS_SET_PLAYER_MUTED, muted),
    reloadPlayer: () => ipcRenderer.invoke(IPC.APPS_RELOAD_PLAYER),
    openTwitchWebLogin: () => ipcRenderer.invoke(IPC.APPS_OPEN_TWITCH_WEB_LOGIN),
    refreshManifest: () => ipcRenderer.invoke(IPC.APPS_REFRESH_MANIFEST),
    setManifestUrl: (url) => ipcRenderer.invoke(IPC.APPS_SET_MANIFEST_URL, url),
    addCustomApp: (input) => ipcRenderer.invoke(IPC.APPS_ADD_CUSTOM, input),
    updateCustomApp: (input) => ipcRenderer.invoke(IPC.APPS_UPDATE_CUSTOM, input),
    removeCustomApp: (appId) => ipcRenderer.invoke(IPC.APPS_REMOVE_CUSTOM, appId),
    fetchFavicon: (url) => ipcRenderer.invoke(IPC.APPS_FETCH_FAVICON, url),
    showContextMenu: (appId) => ipcRenderer.invoke(IPC.APPS_SHOW_CONTEXT_MENU, appId),
    onStateChange: (cb) => subscribe(IPC.APPS_STATE_CHANGED, cb)
  },
  twitch: {
    getAuthState: () => ipcRenderer.invoke(IPC.TWITCH_AUTH_GET_STATE),
    saveClientConfig: (config) => ipcRenderer.invoke(IPC.TWITCH_AUTH_SAVE_CONFIG, config),
    connect: (method) => ipcRenderer.invoke(IPC.TWITCH_AUTH_CONNECT, method),
    cancelConnect: () => ipcRenderer.invoke(IPC.TWITCH_AUTH_CANCEL),
    focusAuthWindow: () => ipcRenderer.invoke(IPC.TWITCH_AUTH_FOCUS_WINDOW),
    disconnect: () => ipcRenderer.invoke(IPC.TWITCH_AUTH_DISCONNECT),
    setMode: (mode) => ipcRenderer.invoke(IPC.TWITCH_AUTH_SET_MODE, mode),
    setWatchChannel: (channel) => ipcRenderer.invoke(IPC.TWITCH_AUTH_SET_WATCH_CHANNEL, channel),
    refreshToken: () => ipcRenderer.invoke(IPC.TWITCH_AUTH_REFRESH_TOKEN),
    onAuthChange: (cb) => subscribe(IPC.TWITCH_AUTH_CHANGED, cb),

    getStreamInfo: () => ipcRenderer.invoke(IPC.TWITCH_GET_STREAM_INFO),
    updateStreamInfo: (input) => ipcRenderer.invoke(IPC.TWITCH_UPDATE_STREAM_INFO, input),
    searchCategories: (query) => ipcRenderer.invoke(IPC.TWITCH_SEARCH_CATEGORIES, query),
    getChatSettings: () => ipcRenderer.invoke(IPC.TWITCH_GET_CHAT_SETTINGS),
    updateChatSettings: (patch) => ipcRenderer.invoke(IPC.TWITCH_UPDATE_CHAT_SETTINGS, patch),
    createMarker: (description) => ipcRenderer.invoke(IPC.TWITCH_CREATE_MARKER, description),
    sendAnnouncement: (message, color) =>
      ipcRenderer.invoke(IPC.TWITCH_SEND_ANNOUNCEMENT, message, color),
    runCommercial: (length) => ipcRenderer.invoke(IPC.TWITCH_RUN_COMMERCIAL, length),
    shoutout: (targetLogin) => ipcRenderer.invoke(IPC.TWITCH_SHOUTOUT, targetLogin),
    banUser: (input) => ipcRenderer.invoke(IPC.TWITCH_BAN_USER, input),
    unbanUser: (userId) => ipcRenderer.invoke(IPC.TWITCH_UNBAN_USER, userId),
    deleteMessage: (messageId) => ipcRenderer.invoke(IPC.TWITCH_DELETE_MESSAGE, messageId),
    getUserCard: (userId, userName) =>
      ipcRenderer.invoke(IPC.TWITCH_GET_USER_CARD, userId, userName),
    getFollowedChannels: (forceRefresh) =>
      ipcRenderer.invoke(IPC.TWITCH_GET_FOLLOWED_CHANNELS, forceRefresh),
    searchChannels: (query, liveOnly) =>
      ipcRenderer.invoke(IPC.TWITCH_SEARCH_CHANNELS, query, liveOnly),
    getClip: (slug) => ipcRenderer.invoke(IPC.TWITCH_GET_CLIP, slug),
    onStreamInfoChange: (cb) => subscribe(IPC.TWITCH_STREAM_INFO_CHANGED, cb),
    onChatSettingsChange: (cb) => subscribe(IPC.TWITCH_CHAT_SETTINGS_CHANGED, cb),

    getEvents: () => ipcRenderer.invoke(IPC.TWITCH_GET_EVENTS),
    replayEvent: (id) => ipcRenderer.invoke(IPC.TWITCH_REPLAY_EVENT, id),
    acknowledgeEvent: (id) => ipcRenderer.invoke(IPC.TWITCH_ACK_EVENT, id),
    clearEvents: () => ipcRenderer.invoke(IPC.TWITCH_CLEAR_EVENTS),
    simulateDemoEvent: (type) => ipcRenderer.invoke(IPC.TWITCH_SIMULATE_EVENT, type),
    onEvent: (cb) => subscribe(IPC.TWITCH_EVENT_RECEIVED, cb),
    onEventUpdated: (cb) => subscribe(IPC.TWITCH_EVENT_UPDATED, cb),

    getChatHistory: () => ipcRenderer.invoke(IPC.TWITCH_GET_CHAT_HISTORY),
    sendChatMessage: (message, replyParentMessageId) =>
      ipcRenderer.invoke(IPC.TWITCH_SEND_CHAT, message, replyParentMessageId),
    onChatMessage: (cb) => subscribe(IPC.TWITCH_CHAT_RECEIVED, cb),
    onChatMessageDeleted: (cb) => subscribe(IPC.TWITCH_CHAT_DELETED, cb),
    onChatHistoryUpdated: (cb) => subscribe(IPC.TWITCH_CHAT_HISTORY_UPDATED, cb),
    getEmotes: () => ipcRenderer.invoke(IPC.TWITCH_GET_EMOTES),
    onEmotesChange: (cb) => subscribe(IPC.TWITCH_EMOTES_CHANGED, cb),

    joinChannelChat: (channel) => ipcRenderer.invoke(IPC.TWITCH_CHANNEL_JOIN, channel),
    leaveChannelChat: (channel) => ipcRenderer.invoke(IPC.TWITCH_CHANNEL_LEAVE, channel),
    getChannelChatSnapshot: (channel) =>
      ipcRenderer.invoke(IPC.TWITCH_CHANNEL_GET_SNAPSHOT, channel),
    sendChannelChat: (channel, message, replyParentMessageId) =>
      ipcRenderer.invoke(IPC.TWITCH_CHANNEL_SEND_CHAT, channel, message, replyParentMessageId),
    onChannelChatMessage: (cb) => subscribe(IPC.TWITCH_CHANNEL_CHAT_RECEIVED, cb),
    onChannelChatDeleted: (cb) => subscribe(IPC.TWITCH_CHANNEL_CHAT_DELETED, cb),
    onChannelMessagesUpdated: (cb) => subscribe(IPC.TWITCH_CHANNEL_MESSAGES_UPDATED, cb),
    onChannelStatusChanged: (cb) => subscribe(IPC.TWITCH_CHANNEL_STATUS_CHANGED, cb),
    onChannelEmotesChanged: (cb) => subscribe(IPC.TWITCH_CHANNEL_EMOTES_CHANGED, cb)
  },
  links: {
    openSafeViewer: (url) => ipcRenderer.invoke(IPC.LINKS_OPEN_SAFE_VIEWER, url),
    fetchPreview: (url) => ipcRenderer.invoke(IPC.LINKS_FETCH_PREVIEW, url)
  },
  tooltip: {
    show: (payload) => ipcRenderer.send(IPC.TOOLTIP_SHOW, payload),
    hide: () => ipcRenderer.send(IPC.TOOLTIP_HIDE)
  },
  updater: {
    getState: () => ipcRenderer.invoke(IPC.UPDATER_GET_STATE),
    checkForUpdates: () => ipcRenderer.invoke(IPC.UPDATER_CHECK),
    downloadUpdate: () => ipcRenderer.invoke(IPC.UPDATER_DOWNLOAD),
    quitAndInstall: () => ipcRenderer.invoke(IPC.UPDATER_INSTALL),
    onStateChange: (cb) => subscribe(IPC.UPDATER_STATE_CHANGED, cb)
  },
  plugins: {
    getState: () => ipcRenderer.invoke(IPC.PLUGINS_GET_STATE),
    previewFromFeed: (input) => ipcRenderer.invoke(IPC.PLUGINS_PREVIEW_FEED_ENTRY, input),
    previewFromGithub: (repo) => ipcRenderer.invoke(IPC.PLUGINS_PREVIEW_GITHUB, repo),
    previewFromLocalFolder: () => ipcRenderer.invoke(IPC.PLUGINS_PREVIEW_LOCAL),
    confirmInstall: (previewId) => ipcRenderer.invoke(IPC.PLUGINS_CONFIRM_INSTALL, previewId),
    cancelPreview: (previewId) => ipcRenderer.invoke(IPC.PLUGINS_CANCEL_PREVIEW, previewId),
    uninstall: (pluginId) => ipcRenderer.invoke(IPC.PLUGINS_UNINSTALL, pluginId),
    setEnabled: (pluginId, enabled) =>
      ipcRenderer.invoke(IPC.PLUGINS_SET_ENABLED, pluginId, enabled),
    reload: (pluginId) => ipcRenderer.invoke(IPC.PLUGINS_RELOAD, pluginId),
    openSetup: (pluginId) => ipcRenderer.invoke(IPC.PLUGINS_OPEN_SETUP, pluginId),
    saveSettings: (input) => ipcRenderer.invoke(IPC.PLUGINS_SAVE_SETTINGS, input),
    clearLogs: (pluginId) => ipcRenderer.invoke(IPC.PLUGINS_CLEAR_LOGS, pluginId),
    addFeed: (url) => ipcRenderer.invoke(IPC.PLUGINS_ADD_FEED, url),
    removeFeed: (url) => ipcRenderer.invoke(IPC.PLUGINS_REMOVE_FEED, url),
    refreshFeeds: () => ipcRenderer.invoke(IPC.PLUGINS_REFRESH_FEEDS),
    checkUpdates: () => ipcRenderer.invoke(IPC.PLUGINS_CHECK_UPDATES),
    approveUpdate: (pluginId) => ipcRenderer.invoke(IPC.PLUGINS_APPROVE_UPDATE, pluginId),
    setAutoUpdate: (enabled) => ipcRenderer.invoke(IPC.PLUGINS_SET_AUTO_UPDATE, enabled),
    setHotkey: (pluginId, hotkeyId, accelerator) =>
      ipcRenderer.invoke(IPC.PLUGINS_SET_HOTKEY, pluginId, hotkeyId, accelerator),
    invokePaletteCommand: (pluginId, commandId) =>
      ipcRenderer.invoke(IPC.PLUGINS_INVOKE_PALETTE_COMMAND, pluginId, commandId),
    onToast: (cb) => subscribe(IPC.PLUGINS_TOAST, cb),
    onStateChange: (cb) => subscribe(IPC.PLUGINS_STATE_CHANGED, cb)
  },
  obs: {
    test: config => ipcRenderer.invoke(IPC.OBS_TEST, config),
    detect: () => ipcRenderer.invoke(IPC.OBS_DETECT),
    getState: () => ipcRenderer.invoke(IPC.OBS_STATE),
    onState: cb => subscribe(IPC.OBS_STATE, cb),
    onMeters: cb => subscribe(IPC.OBS_METERS, cb),
    connect: config => ipcRenderer.invoke(IPC.OBS_CONNECT, config),
    disconnect: () => ipcRenderer.invoke(IPC.OBS_DISCONNECT),
    forget: () => ipcRenderer.invoke(IPC.OBS_FORGET),
    command: cmd => ipcRenderer.invoke(IPC.OBS_COMMAND, cmd),
    preferences: prefs => ipcRenderer.invoke(IPC.OBS_PREFS, prefs),
    setRules: rules => ipcRenderer.invoke(IPC.OBS_RULES, rules),
    addOverlay: (id, page) => ipcRenderer.invoke(IPC.OBS_OVERLAY, id, page),
    getTelemetry: () => ipcRenderer.invoke(IPC.OBS_GET_TELEMETRY),
    onTelemetryChange: (cb) => subscribe(IPC.OBS_TELEMETRY_CHANGED, cb)
  }
}

contextBridge.exposeInMainWorld('stagehand', api)
