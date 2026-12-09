import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  screen,
  shell,
  type MenuItemConstructorOptions
} from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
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
import { AppStore } from './store'
import { AppViewManager, VIEWER_CARD_VIEW_ID } from './views/appViewManager'
import { TwitchAuthManager } from './twitch/authManager'
import { TwitchService } from './twitch/twitchService'
import { UpdaterManager } from './updater'
import { PluginManager } from './plugins/pluginManager'
import { registerPluginSchemePrivileges } from './plugins/protocol'
import { SafeLinkViewerManager } from './safeLinkViewer'
import { fetchLinkPreview } from './linkPreview'
import { TooltipOverlayManager } from './tooltipOverlay'
import { WindowManager } from './windowManager'

// Must register custom stagehand-plugin:// scheme privileges before app.whenReady()
registerPluginSchemePrivileges()

let mainWindow: BrowserWindow | null = null
let store: AppStore
let windowManager: WindowManager
let appViewManager: AppViewManager | null = null
let tooltipOverlay: TooltipOverlayManager | null = null
let authManager: TwitchAuthManager
let twitchService: TwitchService
let updaterManager: UpdaterManager
let pluginManager: PluginManager
let safeLinkViewer: SafeLinkViewerManager

function sendToRenderer(channel: string, payload: unknown): void {
  if (windowManager) {
    windowManager.broadcast(channel, payload)
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function windowFromSender(sender: Electron.WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(sender) ?? mainWindow
}

function resolveAppIconPath(): string | undefined {
  const candidates = [
    join(__dirname, '../../assets/icon.ico'),
    join(app.getAppPath(), 'assets/icon.ico'),
    join(process.cwd(), 'assets/icon.ico')
  ]
  return candidates.find((p) => existsSync(p))
}

function clampBoundsToVisibleDisplay(saved: {
  width: number
  height: number
  x?: number
  y?: number
  isMaximized?: boolean
}): { width: number; height: number; x?: number; y?: number; isMaximized?: boolean } {
  const displays = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay().workArea
  const minW = 1180
  const minH = 680

  const baseWidth = Math.max(minW, Math.round(saved.width || 1680))
  const baseHeight = Math.max(minH, Math.round(saved.height || 980))

  if (typeof saved.x === 'number' && typeof saved.y === 'number' && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    // Check if the saved window meaningfully intersects any currently connected display
    const matching = displays.find((d) => {
      const wa = d.workArea
      const overlapX = Math.min(saved.x! + baseWidth, wa.x + wa.width) - Math.max(saved.x!, wa.x)
      const overlapY = Math.min(saved.y! + baseHeight, wa.y + wa.height) - Math.max(saved.y!, wa.y)
      return overlapX >= 140 && overlapY >= 80
    })

    if (matching) {
      const wa = matching.workArea
      const width = Math.min(baseWidth, wa.width)
      const height = Math.min(baseHeight, wa.height)
      const x = Math.max(wa.x, Math.min(wa.x + wa.width - width, Math.round(saved.x)))
      const y = Math.max(wa.y, Math.min(wa.y + wa.height - 80, Math.round(saved.y)))
      return { width, height, x, y, isMaximized: saved.isMaximized }
    }
  }

  // Saved monitor was disconnected or first launch: fit cleanly on primary display
  const width = Math.min(baseWidth, primary.width)
  const height = Math.min(baseHeight, primary.height)
  const x = Math.round(primary.x + (primary.width - width) / 2)
  const y = Math.round(primary.y + (primary.height - height) / 2)
  return { width, height, x, y, isMaximized: saved.isMaximized }
}

function createWindow(): void {
  const saved = store.getConfig()
  const bounds = clampBoundsToVisibleDisplay(saved.windowBounds)
  const iconPath = resolveAppIconPath()

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 1180,
    minHeight: 680,
    frame: false,
    backgroundColor: '#0a0a0a',
    icon: iconPath,
    alwaysOnTop: saved.alwaysOnTop,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  windowManager.registerMainWindow(mainWindow)

  if (bounds.isMaximized) {
    mainWindow.maximize()
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    windowManager.restorePersistedPopouts()
  })

  // Open external links from renderer in system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const isMaximized = mainWindow.isMaximized()
    const current = isMaximized ? store.getConfig().windowBounds : mainWindow.getBounds()
    store.updateConfig({
      windowBounds: {
        width: current.width,
        height: current.height,
        x: current.x,
        y: current.y,
        isMaximized
      }
    })
  }

  mainWindow.on('maximize', () => {
    persistBounds()
    if (mainWindow) windowManager.sendWindowState(mainWindow)
  })
  mainWindow.on('unmaximize', () => {
    persistBounds()
    if (mainWindow) windowManager.sendWindowState(mainWindow)
  })
  mainWindow.on('resize', persistBounds)
  mainWindow.on('move', persistBounds)

  appViewManager = new AppViewManager({
    mainWindow,
    store,
    appBridgePreloadPath: join(__dirname, '../preload/appBridge.js'),
    pluginAdapter: {
      getPluginSandboxPreloadPath: () => pluginManager.getPluginSandboxPreloadPath(),
      ensurePartitionLocked: (pluginId) => pluginManager.ensurePartitionLocked(pluginId),
      registerPanelWebContents: (pluginId, wc) =>
        pluginManager.registerPanelWebContents(pluginId, wc)
    },
    onStateChanged: (state) => sendToRenderer(IPC.APPS_STATE_CHANGED, state)
  })
  appViewManager.start()
  appViewManager.setPluginItems(pluginManager.getRailPluginItems())

  tooltipOverlay = new TooltipOverlayManager(
    mainWindow,
    join(__dirname, '../preload/tooltipOverlay.js')
  )

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    tooltipOverlay?.dispose()
    tooltipOverlay = null
    appViewManager?.dispose()
    appViewManager = null
    mainWindow = null
  })
}

function registerIpcHandlers(): void {
  // Window (scoped per sender BrowserWindow so popout windows have independent controls)
  ipcMain.handle(IPC.WINDOW_GET_STATE, (evt) =>
    windowManager.getWindowState(windowFromSender(evt.sender))
  )
  ipcMain.handle(IPC.WINDOW_MINIMIZE, (evt) => {
    windowFromSender(evt.sender)?.minimize()
  })
  ipcMain.handle(IPC.WINDOW_TOGGLE_MAXIMIZE, (evt) => {
    const win = windowFromSender(evt.sender)
    if (!win || win.isDestroyed()) return
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })
  ipcMain.handle(IPC.WINDOW_CLOSE, (evt) => {
    windowFromSender(evt.sender)?.close()
  })
  ipcMain.handle(IPC.WINDOW_SET_ALWAYS_ON_TOP, (evt, value: boolean) => {
    windowManager.setAlwaysOnTop(windowFromSender(evt.sender), Boolean(value))
  })
  ipcMain.handle(IPC.WINDOW_SET_OPEN_AT_LOGIN, (_evt, value: boolean) => {
    const enabled = Boolean(value)
    store.updateConfig({ openAtLogin: enabled })
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: enabled })
    }
    windowManager.broadcastWindowStates()
  })
  ipcMain.handle(IPC.SHELL_OPEN_EXTERNAL, (_evt, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      return shell.openExternal(url)
    }
    return undefined
  })

  // Multi-window / Tear-off docking
  ipcMain.handle(IPC.WINDOW_GET_BOOTSTRAP, (evt) =>
    windowManager.getBootstrap(windowFromSender(evt.sender))
  )
  ipcMain.handle(IPC.WINDOW_GET_POPOUTS, () => windowManager.getPopoutSummary())
  ipcMain.on(
    IPC.WINDOW_REPORT_LAYOUT,
    (evt, input: { panels: string[]; tree?: unknown }) => {
      windowManager.reportLayout(windowFromSender(evt.sender), input)
    }
  )
  ipcMain.handle(IPC.WINDOW_POPOUT_PANEL, (evt, input: PopoutPanelInput) =>
    windowManager.popoutPanel(windowFromSender(evt.sender), input)
  )
  ipcMain.handle(IPC.WINDOW_FOCUS_PANEL, (_evt, panelId: string) =>
    windowManager.focusPanel(panelId)
  )
  ipcMain.handle(IPC.WINDOW_CLAIM_PANEL, (evt, panelId: string) => {
    windowManager.claimPanel(windowFromSender(evt.sender), panelId)
  })
  ipcMain.handle(IPC.WINDOW_DOCK_BACK, (evt, panels: string[]) => {
    windowManager.dockBackToMain(windowFromSender(evt.sender), panels)
  })
  ipcMain.handle(IPC.WINDOW_CLOSE_ALL_POPOUTS, () => {
    windowManager.closeAllPopouts()
  })
  ipcMain.handle(IPC.WINDOW_DISPATCH_MAIN_ACTION, (_evt, action: MainWindowAction) => {
    windowManager.dispatchMainAction(action)
  })
  ipcMain.on(IPC.WINDOW_CROSS_DRAG_START, (evt, input: CrossDragStartInput) => {
    windowManager.beginCrossDrag(windowFromSender(evt.sender), input)
  })
  ipcMain.on(IPC.WINDOW_CROSS_DRAG_UPDATE, (evt, input: { insideSource: boolean }) => {
    windowManager.updateCrossDrag(windowFromSender(evt.sender), input)
  })
  ipcMain.handle(IPC.WINDOW_CROSS_DRAG_FINISH, (evt) =>
    windowManager.finishCrossDrag(windowFromSender(evt.sender))
  )
  ipcMain.on(IPC.WINDOW_CROSS_DRAG_CANCEL, (evt) => {
    windowManager.cancelCrossDrag(windowFromSender(evt.sender))
  })

  // Left-rail apps
  ipcMain.handle(IPC.APPS_GET_STATE, () => appViewManager?.getState())
  ipcMain.handle(IPC.APPS_SELECT, (_evt, appId: string | null) =>
    appViewManager?.selectApp(appId)
  )
  ipcMain.handle(IPC.APPS_RELOAD, (_evt, appId: string) => appViewManager?.reloadApp(appId))
  ipcMain.handle(IPC.APPS_UNLOAD, (_evt, appId: string) => appViewManager?.unloadApp(appId))
  ipcMain.handle(IPC.APPS_SET_BOUNDS, (_evt, bounds: RectBounds | null) =>
    appViewManager?.setBounds(bounds)
  )
  ipcMain.handle(
    IPC.APPS_SYNC_VISIBLE_BOUNDS,
    (evt, boundsByAppId: Record<string, RectBounds>, occludedAppIds?: string[]) =>
      appViewManager?.syncVisibleBounds(
        boundsByAppId,
        occludedAppIds,
        windowFromSender(evt.sender) ?? undefined
      )
  )
  ipcMain.handle(IPC.APPS_SET_OVERLAY_ACTIVE, (evt, active: boolean) =>
    appViewManager?.setOverlayActive(active, windowFromSender(evt.sender) ?? undefined)
  )
  ipcMain.handle(IPC.APPS_SET_VIEWER_CARD_URL, (_evt, url: string | null) =>
    appViewManager?.setViewerCardUrl(url)
  )
  ipcMain.handle(IPC.APPS_POPOUT_VIEWER_CARD, (_evt, url: string, title?: string) =>
    appViewManager?.popoutViewerCard(url, title)
  )
  ipcMain.handle(IPC.APPS_OPEN_TWITCH_WEB_LOGIN, () => appViewManager?.openTwitchWebLogin())
  ipcMain.handle(IPC.APPS_REFRESH_MANIFEST, () => appViewManager?.refreshManifest())
  ipcMain.handle(IPC.APPS_SET_MANIFEST_URL, (_evt, url: string) =>
    appViewManager?.setManifestUrl(url)
  )
  ipcMain.handle(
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
    ) => appViewManager?.addCustomApp(input)
  )
  ipcMain.handle(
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
    ) => appViewManager?.updateCustomApp(input)
  )
  ipcMain.handle(IPC.APPS_REMOVE_CUSTOM, (_evt, appId: string) =>
    appViewManager?.removeCustomApp(appId)
  )
  ipcMain.handle(IPC.APPS_FETCH_FAVICON, (_evt, url: string) =>
    appViewManager?.fetchFavicon(url)
  )
  ipcMain.handle(
    IPC.APPS_SHOW_CONTEXT_MENU,
    (_evt, appId: string): Promise<'edit' | 'remove' | 'reload' | 'open-external' | null> => {
      return new Promise((resolve) => {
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
              appViewManager?.reloadApp(appId)
            }
          },
          {
            label: 'Open in Browser',
            click: () => {
              picked = 'open-external'
              if (/^https?:\/\//i.test(appItem.url)) {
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
                pluginManager?.reload(pluginId)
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
                pluginManager?.setEnabled(pluginId, false)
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
                appViewManager?.removeCustomApp(appId)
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

  // Twitch Auth
  ipcMain.handle(IPC.TWITCH_AUTH_GET_STATE, () => authManager.getAuthState())
  ipcMain.handle(IPC.TWITCH_AUTH_SAVE_CONFIG, (_evt, config: TwitchClientConfigInput) =>
    authManager.saveClientConfig(config)
  )
  ipcMain.handle(IPC.TWITCH_AUTH_CONNECT, async (_evt, method?: TwitchAuthMethod) => {
    const result = await authManager.connect(method)
    if (result.ok) {
      await twitchService.syncWithAuthState()
    }
    return result
  })
  ipcMain.handle(IPC.TWITCH_AUTH_CANCEL, () => authManager.cancelConnect())
  ipcMain.handle(IPC.TWITCH_AUTH_FOCUS_WINDOW, () => authManager.focusAuthWindow())
  ipcMain.handle(IPC.TWITCH_AUTH_DISCONNECT, async () => {
    const state = authManager.disconnect()
    await twitchService.syncWithAuthState()
    return state
  })
  ipcMain.handle(IPC.TWITCH_AUTH_SET_MODE, async (_evt, mode: DashboardMode) => {
    const state = authManager.setMode(mode)
    await twitchService.syncWithAuthState()
    return state
  })
  ipcMain.handle(IPC.TWITCH_AUTH_SET_WATCH_CHANNEL, async (_evt, channel: string) => {
    const state = authManager.setWatchChannel(channel)
    await twitchService.syncWithAuthState()
    return state
  })
  ipcMain.handle(IPC.TWITCH_AUTH_REFRESH_TOKEN, async () => {
    const result = await authManager.refreshTokenManually()
    if (result.ok) {
      await twitchService.syncWithAuthState()
    }
    return result
  })

  // Twitch Stream Info & Moderation
  ipcMain.handle(IPC.TWITCH_GET_STREAM_INFO, () => twitchService.getStreamInfo())
  ipcMain.handle(IPC.TWITCH_UPDATE_STREAM_INFO, (_evt, input: UpdateStreamInfoInput) =>
    twitchService.updateStreamInfo(input)
  )
  ipcMain.handle(IPC.TWITCH_SEARCH_CATEGORIES, (_evt, query: string) =>
    twitchService.searchCategories(query)
  )
  ipcMain.handle(IPC.TWITCH_GET_CHAT_SETTINGS, () => twitchService.getChatSettings())
  ipcMain.handle(IPC.TWITCH_UPDATE_CHAT_SETTINGS, (_evt, patch: Partial<ChatSettings>) =>
    twitchService.updateChatSettings(patch)
  )
  ipcMain.handle(IPC.TWITCH_CREATE_MARKER, (_evt, description?: string) =>
    twitchService.createStreamMarker(description)
  )
  ipcMain.handle(
    IPC.TWITCH_SEND_ANNOUNCEMENT,
    (_evt, message: string, color?: AnnouncementColor) =>
      twitchService.sendAnnouncement(message, color)
  )
  ipcMain.handle(IPC.TWITCH_RUN_COMMERCIAL, (_evt, length: 30 | 60 | 90 | 120 | 150 | 180) =>
    twitchService.runCommercial(length)
  )
  ipcMain.handle(IPC.TWITCH_SHOUTOUT, (_evt, targetLogin: string) =>
    twitchService.shoutout(targetLogin)
  )
  ipcMain.handle(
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
  ipcMain.handle(IPC.TWITCH_UNBAN_USER, (_evt, userId: string) =>
    twitchService.unbanUser(userId)
  )
  ipcMain.handle(IPC.TWITCH_DELETE_MESSAGE, (_evt, messageId: string) =>
    twitchService.deleteMessage(messageId)
  )
  ipcMain.handle(IPC.TWITCH_GET_USER_CARD, (_evt, userId: string, userName?: string) =>
    twitchService.getUserCard(userId, userName)
  )

  // Twitch Events
  ipcMain.handle(IPC.TWITCH_GET_EVENTS, () => twitchService.getEvents())
  ipcMain.handle(IPC.TWITCH_ACK_EVENT, (_evt, id: string) => twitchService.acknowledgeEvent(id))
  ipcMain.handle(IPC.TWITCH_CLEAR_EVENTS, () => twitchService.clearEvents())
  ipcMain.handle(IPC.TWITCH_SIMULATE_EVENT, (_evt, type?: StreamEventType) =>
    twitchService.simulateDemoEvent(type)
  )

  // Twitch Chat
  ipcMain.handle(IPC.TWITCH_GET_CHAT_HISTORY, () => twitchService.getChatHistory())
  ipcMain.handle(IPC.TWITCH_SEND_CHAT, (_evt, message: string, replyParentMessageId?: string) =>
    twitchService.sendChatMessage(message, replyParentMessageId)
  )
  ipcMain.handle(IPC.TWITCH_GET_EMOTES, () => twitchService.getEmotes())

  // Safe Link Viewer & Hover Previews
  ipcMain.handle(IPC.LINKS_OPEN_SAFE_VIEWER, (_evt, url: string) => safeLinkViewer.open(url))
  ipcMain.handle(IPC.LINKS_FETCH_PREVIEW, (_evt, url: string) => fetchLinkPreview(url))

  // Stylized Floating Tooltip Overlay (floats above native WebContentsViews in any Stagehand window)
  ipcMain.on(IPC.TOOLTIP_SHOW, (evt, payload: TooltipPayload) => {
    tooltipOverlay?.show(payload, windowFromSender(evt.sender) ?? undefined)
  })
  ipcMain.on(IPC.TOOLTIP_HIDE, () => {
    tooltipOverlay?.hide()
  })

  // Updater
  ipcMain.handle(IPC.UPDATER_GET_STATE, () => updaterManager.getState())
  ipcMain.handle(IPC.UPDATER_CHECK, () => updaterManager.checkForUpdates())
  ipcMain.handle(IPC.UPDATER_DOWNLOAD, () => updaterManager.downloadUpdate())
  ipcMain.handle(IPC.UPDATER_INSTALL, () => updaterManager.quitAndInstall())

  // Sandboxed Plugin System
  ipcMain.handle(IPC.PLUGINS_GET_STATE, () => pluginManager.getState())
  ipcMain.handle(
    IPC.PLUGINS_PREVIEW_FEED_ENTRY,
    (_evt, input: { feedUrl: string; pluginId: string }) => pluginManager.previewFromFeed(input)
  )
  ipcMain.handle(IPC.PLUGINS_PREVIEW_GITHUB, (_evt, repo: string) =>
    pluginManager.previewFromGithub(repo)
  )
  ipcMain.handle(IPC.PLUGINS_PREVIEW_LOCAL, () => pluginManager.previewFromLocalFolder())
  ipcMain.handle(IPC.PLUGINS_CONFIRM_INSTALL, (_evt, previewId: string) =>
    pluginManager.confirmInstall(previewId)
  )
  ipcMain.handle(IPC.PLUGINS_CANCEL_PREVIEW, (_evt, previewId: string) =>
    pluginManager.cancelPreview(previewId)
  )
  ipcMain.handle(IPC.PLUGINS_UNINSTALL, (_evt, pluginId: string) =>
    pluginManager.uninstall(pluginId)
  )
  ipcMain.handle(IPC.PLUGINS_SET_ENABLED, (_evt, pluginId: string, enabled: boolean) =>
    pluginManager.setEnabled(pluginId, enabled)
  )
  ipcMain.handle(IPC.PLUGINS_RELOAD, (_evt, pluginId: string) => pluginManager.reload(pluginId))
  ipcMain.handle(IPC.PLUGINS_OPEN_SETUP, (_evt, pluginId: string) =>
    pluginManager.openSetupWindow(pluginId)
  )
  ipcMain.handle(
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
  ipcMain.handle(IPC.PLUGINS_CLEAR_LOGS, (_evt, pluginId: string) =>
    pluginManager.clearLogs(pluginId)
  )
  ipcMain.handle(IPC.PLUGINS_ADD_FEED, (_evt, url: string) => pluginManager.addFeed(url))
  ipcMain.handle(IPC.PLUGINS_REMOVE_FEED, (_evt, url: string) => pluginManager.removeFeed(url))
  ipcMain.handle(IPC.PLUGINS_REFRESH_FEEDS, () => pluginManager.refreshFeeds())
  ipcMain.handle(IPC.PLUGINS_CHECK_UPDATES, () => pluginManager.checkUpdates())
  ipcMain.handle(IPC.PLUGINS_APPROVE_UPDATE, (_evt, pluginId: string) =>
    pluginManager.approveUpdate(pluginId)
  )
  ipcMain.handle(IPC.PLUGINS_SET_AUTO_UPDATE, (_evt, enabled: boolean) =>
    pluginManager.setAutoUpdate(enabled)
  )
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    store = new AppStore()
    await store.init()
    windowManager = new WindowManager({
      store,
      preloadPath: join(__dirname, '../preload/index.js'),
      iconPath: resolveAppIconPath(),
      onPopoutCreated: (win) => {
        tooltipOverlay?.attachWindow(win)
      },
      onPopoutClosed: (winId) => {
        appViewManager?.unregisterWindow(winId)
      },
      onPanelTransferring: (panelId) => {
        if (panelId.startsWith('app:')) {
          appViewManager?.preserveDuringTransfer(panelId.slice(4))
        } else if (panelId === 'viewer') {
          appViewManager?.preserveDuringTransfer(VIEWER_CARD_VIEW_ID)
        }
      }
    })
    authManager = new TwitchAuthManager(store, (state) =>
      sendToRenderer(IPC.TWITCH_AUTH_CHANGED, state)
    )
    twitchService = new TwitchService(authManager, {
      onStreamInfoChanged: (info) => sendToRenderer(IPC.TWITCH_STREAM_INFO_CHANGED, info),
      onChatSettingsChanged: (settings) =>
        sendToRenderer(IPC.TWITCH_CHAT_SETTINGS_CHANGED, settings),
      onEventReceived: (evt) => {
        sendToRenderer(IPC.TWITCH_EVENT_RECEIVED, evt)
        pluginManager?.dispatchTwitchEvent(evt)
      },
      onChatReceived: (msg) => {
        sendToRenderer(IPC.TWITCH_CHAT_RECEIVED, msg)
        pluginManager?.dispatchTwitchChat(msg)
      },
      onChatDeleted: (messageId) => sendToRenderer(IPC.TWITCH_CHAT_DELETED, messageId),
      onEmotesChanged: (catalog) => sendToRenderer(IPC.TWITCH_EMOTES_CHANGED, catalog)
    })
    safeLinkViewer = new SafeLinkViewerManager(join(__dirname, '../preload/safeLinkToolbar.js'))
    updaterManager = new UpdaterManager({
      onStateChanged: (state) => sendToRenderer(IPC.UPDATER_STATE_CHANGED, state),
      isStreamLive: () => twitchService.isStreamLive()
    })
    pluginManager = new PluginManager({
      store,
      twitchService,
      pluginSandboxPreloadPath: join(__dirname, '../preload/pluginSandbox.js'),
      getMainWindow: () => mainWindow,
      onStateChanged: (state) => sendToRenderer(IPC.PLUGINS_STATE_CHANGED, state),
      onRailItemsChanged: (items, reloadPluginId) =>
        appViewManager?.setPluginItems(items, reloadPluginId)
    })

    registerIpcHandlers()
    pluginManager.start()
    createWindow()
    await twitchService.start()
    updaterManager.start()
  })

  app.on('window-all-closed', () => {
    windowManager?.dispose()
    pluginManager?.dispose()
    twitchService?.dispose()
    updaterManager?.dispose()
    void (store ? store.flush() : Promise.resolve()).finally(() => {
      if (process.platform !== 'darwin') {
        app.quit()
      }
    })
  })
}
