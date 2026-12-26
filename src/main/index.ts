import { ObsService } from './obsService'
import { migrateObs } from './obsMigration'
import { app, BrowserWindow, dialog, Menu, screen, session } from 'electron'
import { join } from 'path'
import { TWITCH_PLAYER_VIEW_ID, VIEWER_CARD_VIEW_ID } from '@shared/constants'
import { IPC } from '@shared/ipc'
import { resolveAppIconPath } from './appIcon'
import { openSafeExternal } from './net/safeExternal'
import { prepareReset, resetOnStartup } from './profileReset'
import { AppStore } from './store'
import { AppViewManager } from './views/appViewManager'
import { SafeLinkViewerManager } from './views/safeLinkViewer'
import { TooltipOverlayManager } from './views/tooltipOverlay'
import { isAllowedRendererNavigation, WindowManager } from './views/windowManager'
import { registerIpcHandlers } from './ipc/registerIpc'
import { TwitchAuthManager } from './twitch/authManager'
import { TwitchService } from './twitch/twitchService'
import { UpdaterManager } from './updater'
import { PluginManager } from './plugins/pluginManager'
import { registerPluginSchemePrivileges } from './plugins/protocol'

// Log unexpected main-process crashes/rejections early so they never vanish silently
process.on('uncaughtException', (err) => {
  console.error('[main] Uncaught exception:', err)
})

process.on('unhandledRejection', (reason) => {
  console.error('[main] Unhandled promise rejection:', reason)
})

// Must register custom stagehand-plugin:// scheme privileges before app.whenReady()
registerPluginSchemePrivileges()

const PROD_RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://api.fontshare.com; img-src 'self' https: data: blob:; font-src 'self' data: https://cdn.fontshare.com; media-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'self'"

const ALLOWED_DEFAULT_SESSION_PERMISSIONS = new Set(['clipboard-sanitized-write'])

let mainWindow: BrowserWindow | null = null
let store: AppStore
let windowManager: WindowManager
let appViewManager: AppViewManager | null = null
let tooltipOverlay: TooltipOverlayManager | null = null
let authManager: TwitchAuthManager
let twitchService: TwitchService
let updaterManager: UpdaterManager
let obs: ObsService
let pluginManager: PluginManager
let safeLinkViewer: SafeLinkViewerManager

function sendToRenderer(channel: string, payload: unknown): void {
  if (windowManager) {
    windowManager.broadcast(channel, payload)
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function installRendererCsp(): void {
  const devRendererUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
  let devOrigin: string | null = null
  let devWsOrigin: string | null = null
  if (devRendererUrl) {
    try {
      const parsed = new URL(devRendererUrl)
      devOrigin = parsed.origin
      devWsOrigin = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`
    } catch {
      devOrigin = null
      devWsOrigin = null
    }
  }

  const devCsp =
    devOrigin && devWsOrigin
      ? [
          "default-src 'self'",
          `script-src 'self' 'unsafe-inline' ${devOrigin}`,
          "style-src 'self' 'unsafe-inline' https://api.fontshare.com",
          "img-src 'self' https: data: blob:",
          "font-src 'self' data: https://cdn.fontshare.com",
          "media-src 'self' data: blob:",
          `connect-src 'self' ${devOrigin} ${devWsOrigin}`,
          "object-src 'none'",
          "frame-src 'none'",
          "frame-ancestors 'none'",
          "form-action 'none'",
          "base-uri 'self'"
        ].join('; ')
      : null

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const url = details.url
    if (url.startsWith('data:')) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }

    let csp: string | null = null
    if (devCsp && devOrigin && devRendererUrl && url.startsWith(devOrigin)) {
      try {
        if (new URL(url).origin === devOrigin) {
          csp = devCsp
        }
      } catch {
        // ignore malformed URL
      }
    }
    if (!csp && url.startsWith('file://')) {
      csp = PROD_RENDERER_CSP
    }

    if (!csp) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }

    const headers: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
      if (k.toLowerCase() !== 'content-security-policy') {
        headers[k] = v
      }
    }
    headers['Content-Security-Policy'] = [csp]
    callback({ responseHeaders: headers })
  })
}

function installDefaultSessionPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_DEFAULT_SESSION_PERMISSIONS.has(permission))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return ALLOWED_DEFAULT_SESSION_PERMISSIONS.has(permission)
  })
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

  if (
    typeof saved.x === 'number' &&
    typeof saved.y === 'number' &&
    Number.isFinite(saved.x) &&
    Number.isFinite(saved.y)
  ) {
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
      sandbox: true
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

  const rendererHtmlPath = join(__dirname, '../renderer/index.html')

  // Block navigation away from Stagehand's renderer (e.g. dragged files or external links)
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedRendererNavigation(url, rendererHtmlPath)) {
      event.preventDefault()
    }
  })

  // Open external links from renderer in system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternal(url)
    return { action: 'deny' }
  })

  let lastNormalBounds = {
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y
  }
  let boundsPersistTimer: ReturnType<typeof setTimeout> | null = null

  const captureNormalBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (!mainWindow.isMaximized() && !mainWindow.isMinimized()) {
      const b = mainWindow.getBounds()
      lastNormalBounds = { width: b.width, height: b.height, x: b.x, y: b.y }
    }
  }

  const persistBoundsNow = () => {
    if (boundsPersistTimer) {
      clearTimeout(boundsPersistTimer)
      boundsPersistTimer = null
    }
    if (!mainWindow || mainWindow.isDestroyed()) return
    captureNormalBounds()
    const isMaximized = mainWindow.isMaximized()
    store.updateConfig({
      windowBounds: {
        width: lastNormalBounds.width,
        height: lastNormalBounds.height,
        x: lastNormalBounds.x,
        y: lastNormalBounds.y,
        isMaximized
      }
    })
  }

  const schedulePersistBounds = () => {
    captureNormalBounds()
    if (boundsPersistTimer) {
      clearTimeout(boundsPersistTimer)
    }
    boundsPersistTimer = setTimeout(() => {
      boundsPersistTimer = null
      persistBoundsNow()
    }, 300)
  }

  mainWindow.on('maximize', () => {
    persistBoundsNow()
    if (mainWindow) windowManager.sendWindowState(mainWindow)
  })
  mainWindow.on('unmaximize', () => {
    persistBoundsNow()
    if (mainWindow) windowManager.sendWindowState(mainWindow)
  })
  mainWindow.on('resize', schedulePersistBounds)
  mainWindow.on('move', schedulePersistBounds)
  mainWindow.on('close', persistBoundsNow)

  appViewManager = new AppViewManager({
    mainWindow,
    store,
    pluginAdapter: {
      getPluginSandboxPreloadPath: () => pluginManager.getPluginSandboxPreloadPath(),
      ensurePartitionLocked: (pluginId) => pluginManager.ensurePartitionLocked(pluginId),
      registerPanelWebContents: (pluginId, wc) =>
        pluginManager.registerPanelWebContents(pluginId, wc),
      getPluginSetupUrl: (pluginId) => pluginManager.getPluginSetupUrl(pluginId)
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
    void mainWindow.loadFile(rendererHtmlPath)
  }

  mainWindow.on('closed', () => {
    if (boundsPersistTimer) {
      clearTimeout(boundsPersistTimer)
      boundsPersistTimer = null
    }
    tooltipOverlay?.dispose()
    tooltipOverlay = null
    appViewManager?.dispose()
    appViewManager = null
    mainWindow = null
    if (process.platform !== 'darwin') {
      shutdownAndQuit()
    }
  })
}

let isShuttingDown = false

function disposeRuntimeServices(): void {
  tooltipOverlay?.dispose()
  tooltipOverlay = null
  appViewManager?.dispose()
  appViewManager = null
  windowManager?.dispose()
  obs?.disconnect()
  pluginManager?.dispose()
  safeLinkViewer?.dispose()
  twitchService?.dispose()
  updaterManager?.dispose()

  // Destroy any lingering hidden/auxiliary BrowserWindows (plugin workers,
  // setup dialogs, auth popups, etc.) so Stagehand never lingers in the
  // background holding the single-instance lock after the main window closes.
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.destroy()
    }
  }
}

function shutdownAndQuit(): void {
  if (isShuttingDown) return
  isShuttingDown = true
  disposeRuntimeServices()
  void (store ? store.flush() : Promise.resolve()).finally(() => {
    app.quit()
  })
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (isShuttingDown) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      if (!mainWindow.isVisible()) mainWindow.show()
      mainWindow.focus()
    } else if (app.isReady() && store && windowManager && pluginManager) {
      createWindow()
    }
  })

  app.whenReady().then(async () => {
    try {
      const reset = await resetOnStartup(app.getPath('userData'), app.getPath('sessionData'), process.argv, async () => {
        await session.defaultSession.clearStorageData()
        await session.defaultSession.clearCache()
      })
      if (reset && app.isPackaged) app.setLoginItemSettings({ openAtLogin: false })
    } catch (err) {
      dialog.showErrorBox('Stagehand reset incomplete', String(err))
      app.exit(1)
      return
    }
    installDefaultSessionPermissions()
    installRendererCsp()

    if (process.platform === 'darwin') {
      // Standard macOS menu bar so Cmd+C/V/X/A/Z and Cmd+Q work inside frameless windows.
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          },
          { role: 'editMenu' },
          {
            label: 'View',
            submenu: [
              { role: 'reload' },
              { role: 'forceReload' },
              { type: 'separator' },
              { role: 'togglefullscreen' }
            ]
          },
          { role: 'windowMenu' }
        ])
      )
    }

    store = new AppStore()
    await store.init()
    await migrateObs(store, app.getPath('userData'))
    obs = new ObsService(store, state => {
      sendToRenderer(IPC.OBS_STATE, state)
      sendToRenderer(IPC.OBS_TELEMETRY_CHANGED, state.telemetry)
    }, levels => sendToRenderer(IPC.OBS_METERS, levels), event => pluginManager?.sendObsEvent(event))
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
        } else if (panelId === 'player') {
          appViewManager?.preserveDuringTransfer(TWITCH_PLAYER_VIEW_ID)
        }
      }
    })
    authManager = new TwitchAuthManager(store, (state) =>
      sendToRenderer(IPC.TWITCH_AUTH_CHANGED, state)
    )
    twitchService = new TwitchService(authManager, {
      onStreamInfoChanged: (info) => {
        sendToRenderer(IPC.TWITCH_STREAM_INFO_CHANGED, info)
        pluginManager?.dispatchTwitchStreamInfo(info)
      },
      onChatSettingsChanged: (settings) =>
        sendToRenderer(IPC.TWITCH_CHAT_SETTINGS_CHANGED, settings),
      onEventReceived: (evt, opts) => {
        sendToRenderer(IPC.TWITCH_EVENT_RECEIVED, evt)
        if (!opts?.silent) {
          if (!opts?.sourcePluginId) obs.redemption(evt)
          pluginManager?.dispatchTwitchEvent(evt, opts?.sourcePluginId)
        }
      },
      onEventUpdated: (evt) => sendToRenderer(IPC.TWITCH_EVENT_UPDATED, evt),
      onChatReceived: (msg) => {
        sendToRenderer(IPC.TWITCH_CHAT_RECEIVED, msg)
        pluginManager?.dispatchTwitchChat(msg)
      },
      onChatDeleted: (messageId) => {
        sendToRenderer(IPC.TWITCH_CHAT_DELETED, messageId)
        pluginManager?.dispatchTwitchChatDeleted(messageId)
      },
      onChatHistoryUpdated: (messages) =>
        sendToRenderer(IPC.TWITCH_CHAT_HISTORY_UPDATED, messages),
      onEmotesChanged: (catalog) => sendToRenderer(IPC.TWITCH_EMOTES_CHANGED, catalog),
      onChannelChatReceived: (payload) =>
        sendToRenderer(IPC.TWITCH_CHANNEL_CHAT_RECEIVED, payload),
      onChannelChatDeleted: (payload) =>
        sendToRenderer(IPC.TWITCH_CHANNEL_CHAT_DELETED, payload),
      onChannelMessagesUpdated: (payload) =>
        sendToRenderer(IPC.TWITCH_CHANNEL_MESSAGES_UPDATED, payload),
      onChannelStatusChanged: (payload) =>
        sendToRenderer(IPC.TWITCH_CHANNEL_STATUS_CHANGED, payload),
      onChannelEmotesChanged: (payload) =>
        sendToRenderer(IPC.TWITCH_CHANNEL_EMOTES_CHANGED, payload)
    })
    safeLinkViewer = new SafeLinkViewerManager(join(__dirname, '../preload/safeLinkToolbar.js'))
    updaterManager = new UpdaterManager({
      onStateChanged: (state) => sendToRenderer(IPC.UPDATER_STATE_CHANGED, state),
      isStreamLive: () => twitchService.isStreamLive() || Boolean(obs.snapshot().telemetry?.streaming || obs.snapshot().telemetry?.recording)
    })
    pluginManager = new PluginManager({
      obs,
      store,
      twitchService,
      pluginSandboxPreloadPath: join(__dirname, '../preload/pluginSandbox.js'),
      getMainWindow: () => mainWindow,
      onStateChanged: (state) => sendToRenderer(IPC.PLUGINS_STATE_CHANGED, state),
      onRailItemsChanged: (items, reloadPluginId) =>
        appViewManager?.setPluginItems(items, reloadPluginId),
      onOpenSettings: (pluginId) =>
        windowManager.dispatchMainAction({ type: 'open-plugin-settings', pluginId }),
      onPluginToast: (payload) => sendToRenderer(IPC.PLUGINS_TOAST, payload)
    })

    registerIpcHandlers({
      obs,
      store,
      resetProfile: async () => {
        if (isShuttingDown) return
        const args = await prepareReset(app.getPath('userData'), process.argv.slice(1))
        app.relaunch({ args })
        shutdownAndQuit()
      },
      windowManager,
      getMainWindow: () => mainWindow,
      getAppViewManager: () => appViewManager,
      getTooltipOverlay: () => tooltipOverlay,
      authManager,
      twitchService,
      safeLinkViewer,
      updaterManager,
      pluginManager
    })
    pluginManager.start()
    obs.start()
    createWindow()
    await twitchService.start()
    updaterManager.start()
  })

  app.on('activate', () => {
    if (isShuttingDown) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    } else if (app.isReady() && store && windowManager && pluginManager) {
      createWindow()
    }
  })

  app.on('before-quit', () => {
    // If quit was triggered externally (e.g. autoUpdater.quitAndInstall()),
    // close hidden plugin workers and auxiliary windows so mainWindow can close
    // and trigger clean exit without hanging.
    if (isShuttingDown) return
    obs?.disconnect()
    pluginManager?.dispose()
    safeLinkViewer?.dispose()
    twitchService?.dispose()
    updaterManager?.dispose()
    void store?.flush()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      shutdownAndQuit()
    }
  })
}
