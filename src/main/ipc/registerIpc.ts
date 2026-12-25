import type { ObsConnection, ObsCommand, ObsPrefs, ObsRule } from '@shared/obs'
import type { ObsService } from '../obsService'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AnnouncementColor,
  AppIcon,
  ChatSettings,
  CrossDragStartInput,
  DashboardMode,
  MainWindowAction,
  PopoutPanelInput,
  RectBounds,
  StreamEventType,
  TooltipPayload,
  TwitchAuthMethod,
  TwitchClientConfigInput,
  UpdateStreamInfoInput
} from '@shared/types'
import type { AppStore } from '../store'
import type { AppViewManager } from '../views/appViewManager'
import type { WindowManager } from '../views/windowManager'
import type { TooltipOverlayManager } from '../views/tooltipOverlay'
import type { SafeLinkViewerManager } from '../views/safeLinkViewer'
import type { TwitchAuthManager } from '../twitch/authManager'
import type { TwitchService } from '../twitch/twitchService'
import type { UpdaterManager } from '../updater'
import type { PluginManager } from '../plugins/pluginManager'
import { fetchLinkPreview } from '../net/linkPreview'

export interface RegisterIpcDeps {
  obs: ObsService
  resetProfile: () => Promise<void>
  store: AppStore
  windowManager: WindowManager
  getMainWindow: () => BrowserWindow | null
  getAppViewManager: () => AppViewManager | null
  getTooltipOverlay: () => TooltipOverlayManager | null
  authManager: TwitchAuthManager
  twitchService: TwitchService
  safeLinkViewer: SafeLinkViewerManager
  updaterManager: UpdaterManager
  pluginManager: PluginManager
}

function isAllowedExternalUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

export function registerIpcHandlers(deps: RegisterIpcDeps): void {
  const {
    store,
    windowManager,
    getMainWindow,
    getAppViewManager,
    getTooltipOverlay,
    authManager,
    twitchService,
    safeLinkViewer,
    updaterManager,
    pluginManager
  } = deps

  const windowFromSender = (sender: WebContents): BrowserWindow | null =>
    BrowserWindow.fromWebContents(sender) ?? getMainWindow()

  const handleShell = <TArgs extends unknown[], TResult>(
    channel: string,
    handler: (evt: IpcMainInvokeEvent, ...args: TArgs) => TResult
  ): void => {
    ipcMain.handle(channel, (evt, ...args) => {
      if (!windowManager.isStagehandWindow(evt.sender)) {
        throw new Error('Unauthorized IPC sender')
      }
      return handler(evt, ...(args as TArgs))
    })
  }

  const onShell = <TArgs extends unknown[]>(
    channel: string,
    handler: (evt: IpcMainEvent, ...args: TArgs) => void
  ): void => {
    ipcMain.on(channel, (evt, ...args) => {
      if (!windowManager.isStagehandWindow(evt.sender)) {
        return
      }
      handler(evt, ...(args as TArgs))
    })
  }

  // Window (scoped per sender BrowserWindow so popout windows have independent controls)
  let confirmingReset = false
  handleShell(IPC.WINDOW_RESET_PROFILE, async (evt) => {
    const win = getMainWindow()
    if (!win || evt.sender !== win.webContents || evt.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Only the main window can reset Stagehand.')
    }
    if (confirmingReset) return
    confirmingReset = true
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Reset Stagehand',
        message: 'Erase all local Stagehand data and restart?',
        detail: 'This signs you out and deletes settings, layouts, website sessions, viewer history, installed plugins, plugin data and imported media. External source folders are kept. This cannot be undone.',
        buttons: ['Cancel', 'Erase data and restart'],
        cancelId: 0,
        defaultId: 0,
        noLink: true
      })
      if (response === 1 && !win.isDestroyed()) await deps.resetProfile()
    } finally {
      confirmingReset = false
    }
  })
  handleShell(IPC.WINDOW_GET_STATE, (evt) =>
    windowManager.getWindowState(windowFromSender(evt.sender))
  )
  handleShell(IPC.WINDOW_MINIMIZE, (evt) => {
    windowFromSender(evt.sender)?.minimize()
  })
  handleShell(IPC.WINDOW_TOGGLE_MAXIMIZE, (evt) => {
    const win = windowFromSender(evt.sender)
    if (!win || win.isDestroyed()) return
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })
  handleShell(IPC.WINDOW_CLOSE, (evt) => {
    windowFromSender(evt.sender)?.close()
  })
  handleShell(IPC.WINDOW_SET_ALWAYS_ON_TOP, (evt, value: boolean) => {
    windowManager.setAlwaysOnTop(windowFromSender(evt.sender), Boolean(value))
  })
  handleShell(IPC.WINDOW_SET_OPEN_AT_LOGIN, (_evt, value: boolean) => {
    const enabled = Boolean(value)
    store.updateConfig({ openAtLogin: enabled })
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: enabled })
    }
    windowManager.broadcastWindowStates()
  })
  handleShell(IPC.SHELL_OPEN_EXTERNAL, (_evt, url: string) => {
    if (isAllowedExternalUrl(url)) {
      return shell.openExternal(url)
    }
    return undefined
  })

  handleShell(IPC.WINDOW_GET_BOOTSTRAP, (evt) =>
    windowManager.getBootstrap(windowFromSender(evt.sender))
  )
  handleShell(IPC.WINDOW_GET_POPOUTS, () => windowManager.getPopoutSummary())
  onShell(
    IPC.WINDOW_REPORT_LAYOUT,
    (evt, input: { panels: string[]; tree?: unknown }) => {
      windowManager.reportLayout(windowFromSender(evt.sender), input)
    }
  )
  handleShell(IPC.WINDOW_POPOUT_PANEL, (evt, input: PopoutPanelInput) =>
    windowManager.popoutPanel(windowFromSender(evt.sender), input)
  )
  handleShell(IPC.WINDOW_FOCUS_PANEL, (_evt, panelId: string) =>
    windowManager.focusPanel(panelId)
  )
  handleShell(IPC.WINDOW_CLAIM_PANEL, (evt, panelId: string) => {
    windowManager.claimPanel(windowFromSender(evt.sender), panelId)
  })
  handleShell(IPC.WINDOW_DOCK_BACK, (evt, panels: string[]) => {
    windowManager.dockBackToMain(windowFromSender(evt.sender), panels)
  })
  handleShell(IPC.WINDOW_CLOSE_ALL_POPOUTS, () => {
    windowManager.closeAllPopouts()
  })
  handleShell(IPC.WINDOW_DISPATCH_MAIN_ACTION, (_evt, action: MainWindowAction) => {
    windowManager.dispatchMainAction(action)
  })
  onShell(IPC.WINDOW_CROSS_DRAG_START, (evt, input: CrossDragStartInput) => {
    windowManager.beginCrossDrag(windowFromSender(evt.sender), input)
  })
  onShell(IPC.WINDOW_CROSS_DRAG_UPDATE, (evt, input: { insideSource: boolean }) => {
    windowManager.updateCrossDrag(windowFromSender(evt.sender), input)
  })
  handleShell(IPC.WINDOW_CROSS_DRAG_FINISH, (evt) =>
    windowManager.finishCrossDrag(windowFromSender(evt.sender))
  )
  onShell(IPC.WINDOW_CROSS_DRAG_CANCEL, (evt) => {
    windowManager.cancelCrossDrag(windowFromSender(evt.sender))
  })

  handleShell(IPC.APPS_GET_STATE, () => getAppViewManager()?.getState())
  handleShell(IPC.APPS_SELECT, (_evt, appId: string | null) =>
    getAppViewManager()?.selectApp(appId)
  )
  handleShell(IPC.APPS_RELOAD, (_evt, appId: string) => getAppViewManager()?.reloadApp(appId))
  handleShell(IPC.APPS_UNLOAD, (_evt, appId: string) => getAppViewManager()?.unloadApp(appId))
  handleShell(
    IPC.APPS_SYNC_VISIBLE_BOUNDS,
    (evt, boundsByAppId: Record<string, RectBounds>, occludedAppIds?: string[]) =>
      getAppViewManager()?.syncVisibleBounds(
        boundsByAppId,
        occludedAppIds,
        windowFromSender(evt.sender) ?? undefined
      )
  )
  handleShell(IPC.APPS_SET_OVERLAY_ACTIVE, (evt, active: boolean) =>
    getAppViewManager()?.setOverlayActive(active, windowFromSender(evt.sender) ?? undefined)
  )
  handleShell(IPC.APPS_SET_VIEWER_CARD_URL, (_evt, url: string | null) =>
    getAppViewManager()?.setViewerCardUrl(url)
  )
  handleShell(IPC.APPS_POPOUT_VIEWER_CARD, (_evt, url: string, title?: string) =>
    getAppViewManager()?.popoutViewerCard(url, title)
  )
  handleShell(IPC.APPS_LOAD_PLAYER, (_evt, channelLogin: string) =>
    getAppViewManager()?.loadTwitchPlayer(channelLogin) ?? { ok: false, error: 'Player unavailable.' }
  )
  handleShell(IPC.APPS_CLEAR_PLAYER, () => getAppViewManager()?.clearTwitchPlayer())
  handleShell(IPC.APPS_SET_PLAYER_MUTED, (_evt, muted: boolean) =>
    getAppViewManager()?.setTwitchPlayerMuted(muted)
  )
  handleShell(IPC.APPS_RELOAD_PLAYER, () => getAppViewManager()?.reloadTwitchPlayer())
  handleShell(IPC.APPS_OPEN_TWITCH_WEB_LOGIN, () => getAppViewManager()?.openTwitchWebLogin())
  handleShell(IPC.APPS_REFRESH_MANIFEST, () => getAppViewManager()?.refreshManifest())
  handleShell(IPC.APPS_SET_MANIFEST_URL, (_evt, url: string) =>
    getAppViewManager()?.setManifestUrl(url)
  )
  handleShell(
    IPC.APPS_ADD_CUSTOM,
    (
      _evt,
      input: {
        name: string
        url: string
        icon: AppIcon
        description?: string
        keepAlive?: boolean
      }
    ) => getAppViewManager()?.addCustomApp(input)
  )
  handleShell(
    IPC.APPS_UPDATE_CUSTOM,
    (
      _evt,
      input: {
        id: string
        name?: string
        url?: string
        icon?: AppIcon
        description?: string
        keepAlive?: boolean
      }
    ) => getAppViewManager()?.updateCustomApp(input)
  )
  handleShell(IPC.APPS_REMOVE_CUSTOM, (_evt, appId: string) =>
    getAppViewManager()?.removeCustomApp(appId)
  )
  handleShell(IPC.APPS_FETCH_FAVICON, (_evt, url: string) =>
    getAppViewManager()?.fetchFavicon(url)
  )
  handleShell(
    IPC.APPS_SHOW_CONTEXT_MENU,
    (_evt, appId: string): Promise<'edit' | 'remove' | 'reload' | 'open-external' | null> => {
      return new Promise((resolve) => {
        const mainWindow = getMainWindow()
        const appViewManager = getAppViewManager()
        if (!mainWindow || mainWindow.isDestroyed() || !appViewManager) {
          resolve(null)
          return
        }
        const appItem = appViewManager.getState().apps.find((a) => a.id === appId)
        if (!appItem) {
          resolve(null)
          return
        }

        let picked: 'edit' | 'remove' | 'reload' | 'open-external' | null = null
        const template: MenuItemConstructorOptions[] = [
          {
            label: 'Reload',
            click: () => {
              picked = 'reload'
              getAppViewManager()?.reloadApp(appId)
            }
          },
          {
            label: 'Open in Browser',
            click: () => {
              picked = 'open-external'
              if (isAllowedExternalUrl(appItem.url)) {
                void shell.openExternal(appItem.url)
              }
            }
          }
        ]

        if (appItem.source === 'plugin' && appItem.pluginId) {
          const pluginId = appItem.pluginId
          template.length = 0
          template.push(
            {
              label: 'Reload Plugin',
              click: () => {
                picked = 'reload'
                pluginManager.reload(pluginId)
              }
            },
            { type: 'separator' },
            {
              label: 'Plugin Settings…',
              click: () => {
                picked = 'edit'
              }
            },
            {
              label: 'Disable Plugin',
              click: () => {
                picked = 'remove'
                pluginManager.setEnabled(pluginId, false)
              }
            }
          )
        } else if (appItem.source === 'custom') {
          template.push(
            { type: 'separator' },
            {
              label: 'Edit Plugin…',
              click: () => {
                picked = 'edit'
              }
            },
            {
              label: 'Remove from Rail',
              click: () => {
                picked = 'remove'
                getAppViewManager()?.removeCustomApp(appId)
              }
            }
          )
        }

        const menu = Menu.buildFromTemplate(template)
        menu.popup({
          window: mainWindow,
          callback: () => resolve(picked)
        })
      })
    }
  )

  handleShell(IPC.TWITCH_AUTH_GET_STATE, () => authManager.getAuthState())
  handleShell(IPC.TWITCH_AUTH_SAVE_CONFIG, (_evt, config: TwitchClientConfigInput) =>
    authManager.saveClientConfig(config)
  )
  handleShell(IPC.TWITCH_AUTH_CONNECT, async (_evt, method?: TwitchAuthMethod) => {
    const result = await authManager.connect(method)
    if (result.ok) {
      await twitchService.syncWithAuthState()
    }
    return result
  })
  handleShell(IPC.TWITCH_AUTH_CANCEL, () => authManager.cancelConnect())
  handleShell(IPC.TWITCH_AUTH_FOCUS_WINDOW, () => authManager.focusAuthWindow())
  handleShell(IPC.TWITCH_AUTH_DISCONNECT, async () => {
    const state = authManager.disconnect()
    await twitchService.syncWithAuthState()
    return state
  })
  handleShell(IPC.TWITCH_AUTH_SET_MODE, async (_evt, mode: DashboardMode) => {
    const state = authManager.setMode(mode)
    await twitchService.syncWithAuthState()
    return state
  })
  handleShell(IPC.TWITCH_AUTH_SET_WATCH_CHANNEL, async (_evt, channel: string) => {
    const state = authManager.setWatchChannel(channel)
    await twitchService.syncWithAuthState()
    return state
  })
  handleShell(IPC.TWITCH_AUTH_REFRESH_TOKEN, async () => {
    const result = await authManager.refreshTokenManually()
    if (result.ok) {
      await twitchService.syncWithAuthState()
    }
    return result
  })

  handleShell(IPC.TWITCH_GET_STREAM_INFO, () => twitchService.getStreamInfo())
  handleShell(IPC.TWITCH_UPDATE_STREAM_INFO, (_evt, input: UpdateStreamInfoInput) =>
    twitchService.updateStreamInfo(input)
  )
  handleShell(IPC.TWITCH_SEARCH_CATEGORIES, (_evt, query: string) =>
    twitchService.searchCategories(query)
  )
  handleShell(IPC.TWITCH_GET_CHAT_SETTINGS, () => twitchService.getChatSettings())
  handleShell(IPC.TWITCH_UPDATE_CHAT_SETTINGS, (_evt, patch: Partial<ChatSettings>) =>
    twitchService.updateChatSettings(patch)
  )
  handleShell(IPC.TWITCH_CREATE_MARKER, (_evt, description?: string) =>
    twitchService.createStreamMarker(description)
  )
  handleShell(
    IPC.TWITCH_SEND_ANNOUNCEMENT,
    (_evt, message: string, color?: AnnouncementColor) =>
      twitchService.sendAnnouncement(message, color)
  )
  handleShell(IPC.TWITCH_RUN_COMMERCIAL, (_evt, length: 30 | 60 | 90 | 120 | 150 | 180) =>
    twitchService.runCommercial(length)
  )
  handleShell(IPC.TWITCH_SHOUTOUT, (_evt, targetLogin: string) =>
    twitchService.shoutout(targetLogin)
  )
  handleShell(
    IPC.TWITCH_BAN_USER,
    (
      _evt,
      input: {
        userId: string
        userName?: string
        durationSeconds?: number
        reason?: string
      }
    ) => twitchService.banUser(input)
  )
  handleShell(IPC.TWITCH_UNBAN_USER, (_evt, userId: string) =>
    twitchService.unbanUser(userId)
  )
  handleShell(IPC.TWITCH_DELETE_MESSAGE, (_evt, messageId: string) =>
    twitchService.deleteMessage(messageId)
  )
  handleShell(IPC.TWITCH_GET_USER_CARD, (_evt, userId: string, userName?: string) =>
    twitchService.getUserCard(userId, userName)
  )
  handleShell(IPC.TWITCH_GET_FOLLOWED_CHANNELS, (_evt, forceRefresh?: boolean) =>
    twitchService.getFollowedChannels(Boolean(forceRefresh))
  )
  handleShell(IPC.TWITCH_SEARCH_CHANNELS, (_evt, query: string, liveOnly?: boolean) =>
    twitchService.searchChannels(query, liveOnly ?? true)
  )
  handleShell(IPC.TWITCH_GET_CLIP, (_evt, slug: string) => twitchService.getClip(slug))

  handleShell(IPC.TWITCH_GET_EVENTS, () => twitchService.getEvents())
  handleShell(IPC.TWITCH_REPLAY_EVENT, (_evt, id: string) => {
    const event = twitchService.getEvents().find((entry) => entry.id === id)
    if (!event) return { ok: false, error: 'This event is no longer available.' }
    return pluginManager.replayAlert(event)
  })
  handleShell(IPC.TWITCH_ACK_EVENT, (_evt, id: string) => twitchService.acknowledgeEvent(id))
  handleShell(IPC.TWITCH_CLEAR_EVENTS, () => twitchService.clearEvents())
  handleShell(IPC.TWITCH_SIMULATE_EVENT, (_evt, type?: StreamEventType) =>
    twitchService.simulateDemoEvent(type)
  )

  handleShell(IPC.TWITCH_GET_CHAT_HISTORY, () => twitchService.getChatHistory())
  handleShell(IPC.TWITCH_SEND_CHAT, (_evt, message: string, replyParentMessageId?: string) =>
    twitchService.sendChatMessage(message, replyParentMessageId)
  )
  handleShell(IPC.TWITCH_GET_EMOTES, () => twitchService.getEmotes())

  handleShell(IPC.TWITCH_CHANNEL_JOIN, (_evt, channel: string) =>
    twitchService.joinChannelChat(channel)
  )
  handleShell(IPC.TWITCH_CHANNEL_LEAVE, (_evt, channel: string) =>
    twitchService.leaveChannelChat(channel)
  )
  handleShell(IPC.TWITCH_CHANNEL_GET_SNAPSHOT, (_evt, channel: string) =>
    twitchService.getChannelChatSnapshot(channel)
  )
  handleShell(
    IPC.TWITCH_CHANNEL_SEND_CHAT,
    (_evt, channel: string, message: string, replyParentMessageId?: string) =>
      twitchService.sendChannelChat(channel, message, replyParentMessageId)
  )

  handleShell(IPC.LINKS_OPEN_SAFE_VIEWER, (_evt, url: string) => safeLinkViewer.open(url))
  handleShell(IPC.LINKS_FETCH_PREVIEW, (_evt, url: string) => fetchLinkPreview(url))

  onShell(IPC.TOOLTIP_SHOW, (evt, payload: TooltipPayload) => {
    getTooltipOverlay()?.show(payload, windowFromSender(evt.sender) ?? undefined)
  })
  onShell(IPC.TOOLTIP_HIDE, () => {
    getTooltipOverlay()?.hide()
  })

  handleShell(IPC.UPDATER_GET_STATE, () => updaterManager.getState())
  handleShell(IPC.UPDATER_CHECK, () => updaterManager.checkForUpdates())
  handleShell(IPC.UPDATER_DOWNLOAD, () => updaterManager.downloadUpdate())
  handleShell(IPC.UPDATER_INSTALL, () => updaterManager.quitAndInstall())

  handleShell(IPC.PLUGINS_GET_STATE, () => pluginManager.getState())
  handleShell(
    IPC.PLUGINS_PREVIEW_FEED_ENTRY,
    (_evt, input: { feedUrl: string; pluginId: string }) => pluginManager.previewFromFeed(input)
  )
  handleShell(IPC.PLUGINS_PREVIEW_GITHUB, (_evt, repo: string) =>
    pluginManager.previewFromGithub(repo)
  )
  handleShell(IPC.PLUGINS_PREVIEW_LOCAL, () => pluginManager.previewFromLocalFolder())
  handleShell(IPC.PLUGINS_CONFIRM_INSTALL, (_evt, previewId: string) =>
    pluginManager.confirmInstall(previewId)
  )
  handleShell(IPC.PLUGINS_CANCEL_PREVIEW, (_evt, previewId: string) =>
    pluginManager.cancelPreview(previewId)
  )
  handleShell(IPC.PLUGINS_UNINSTALL, (_evt, pluginId: string) =>
    pluginManager.uninstall(pluginId)
  )
  handleShell(IPC.PLUGINS_SET_ENABLED, (_evt, pluginId: string, enabled: boolean) =>
    pluginManager.setEnabled(pluginId, enabled)
  )
  handleShell(IPC.PLUGINS_RELOAD, (_evt, pluginId: string) => pluginManager.reload(pluginId))
  handleShell(IPC.PLUGINS_OPEN_SETUP, (_evt, pluginId: string) =>
    pluginManager.openSetupWindow(pluginId)
  )
  handleShell(
    IPC.PLUGINS_SAVE_SETTINGS,
    (
      _evt,
      input: {
        pluginId: string
        values: Record<string, string | number | boolean>
        secrets?: Record<string, string | null>
      }
    ) => pluginManager.saveSettings(input)
  )
  handleShell(IPC.PLUGINS_CLEAR_LOGS, (_evt, pluginId: string) =>
    pluginManager.clearLogs(pluginId)
  )
  handleShell(IPC.PLUGINS_ADD_FEED, (_evt, url: string) => pluginManager.addFeed(url))
  handleShell(IPC.PLUGINS_REMOVE_FEED, (_evt, url: string) => pluginManager.removeFeed(url))
  handleShell(IPC.PLUGINS_REFRESH_FEEDS, () => pluginManager.refreshFeeds())
  handleShell(IPC.PLUGINS_CHECK_UPDATES, () => pluginManager.checkUpdates())
  handleShell(IPC.PLUGINS_APPROVE_UPDATE, (_evt, pluginId: string) =>
    pluginManager.approveUpdate(pluginId)
  )
  handleShell(IPC.PLUGINS_SET_AUTO_UPDATE, (_evt, enabled: boolean) =>
    pluginManager.setAutoUpdate(enabled)
  )
  handleShell(
    IPC.PLUGINS_SET_HOTKEY,
    (_evt, pluginId: string, hotkeyId: string, accelerator: string | null) =>
      pluginManager.setHotkeyBinding(pluginId, hotkeyId, accelerator)
  )
  handleShell(
    IPC.PLUGINS_INVOKE_PALETTE_COMMAND,
    (_evt, pluginId: string, commandId: string) =>
      pluginManager.invokePaletteCommand(pluginId, commandId)
  )

  const { obs } = deps
  handleShell(IPC.OBS_GET_TELEMETRY, () => obs.snapshot().telemetry)
  handleShell(IPC.OBS_STATE, () => obs.snapshot())
  handleShell(IPC.OBS_TEST, (_, config: ObsConnection) => obs.test(config))
  handleShell(IPC.OBS_DETECT, () => obs.detect())
  handleShell(IPC.OBS_CONNECT, (_, config?: ObsConnection) => obs.connect(config))
  handleShell(IPC.OBS_DISCONNECT, () => obs.disconnect())
  handleShell(IPC.OBS_FORGET, () => obs.forget())
  handleShell(IPC.OBS_COMMAND, (_, cmd: ObsCommand) => obs.command(cmd))
  handleShell(IPC.OBS_PREFS, (_, prefs: Partial<ObsPrefs>) => obs.preferences(prefs))
  handleShell(IPC.OBS_RULES, (_, rules: ObsRule[]) => obs.setRules(rules))
  handleShell(IPC.OBS_OVERLAY, (_, id: string, page: string) => pluginManager.addObsOverlay(id, page))
}
