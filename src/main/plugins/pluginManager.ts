import { OBS_OVERLAYS, type ObsEvent } from '@shared/obs'
import type { ObsService } from '../obsService'
import { importObsRules } from '../obsMigration'
import { app, BrowserWindow, dialog, session, type FileFilter, type WebContents } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { resolveAppIconPath } from '../appIcon'
import { writeFileAtomicSync } from '../fsAtomic'
import type {
  ActionResult,
  ChatMessage,
  LeftAppItem,
  StreamEvent,
  StreamInfo
} from '@shared/types'
import type {
  InstalledPluginView,
  PluginBusEvent,
  PluginHotkeyBinding,
  PluginInstallPreview,
  PluginLogEntry,
  PluginRuntimeStatus,
  PluginsState,
  PluginToastPayload,
  RegisteredChatCommand,
  StagehandMediaAsset,
  StagehandMediaPickOptions
} from '@shared/plugin-types'
import type { AppStore } from '../store'
import type { TwitchService } from '../twitch/twitchService'
import { PluginCommandRegistry } from './commandRegistry'
import { PluginHotkeyManager, validateAccelerator } from './hotkeyManager'
import { MEDIA_EXTENSIONS_BY_KIND, PluginMediaManager } from './mediaManager'
import { PluginOverlayServer } from './overlayServer'
import {
  diffPermissions,
  hasPermission,
  isSafeRelativePath,
  validatePluginManifest
} from './permissions'
import { PluginBus } from './pluginBus'
import { PluginInstaller, type PersistedPluginRecord } from './pluginInstaller'
import {
  registerSandboxIpc,
  type SandboxIpcController,
  type SandboxPluginRecord
} from './pluginSandboxIpc'
import { PluginSocketManager } from './pluginSockets'
import { PluginUiBridge } from './pluginUiBridge'
import {
  DEFAULT_OFFICIAL_FEED,
  PluginUpdater,
  type PersistedFeedRecord
} from './pluginUpdater'
import {
  PLUGIN_SCHEME,
  registerPluginProtocolOnSession,
  type PluginProtocolResolver
} from './protocol'

interface PluginsMetaFile {
  version: 1
  autoUpdateEnabled: boolean
  feeds: PersistedFeedRecord[]
  plugins: PersistedPluginRecord[]
}

const MAX_LOGS_PER_PLUGIN = 80
const FORBIDDEN_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export class PluginManager {
  private store: AppStore
  private obs: ObsService
  private twitchService: TwitchService
  private pluginSandboxPreloadPath: string
  private getMainWindow: () => BrowserWindow | null
  private onStateChanged: (state: PluginsState) => void
  private onRailItemsChanged: (items: LeftAppItem[], reloadPluginId?: string) => void
  private onOpenSettings: (pluginId: string) => void

  private pluginsDir: string
  private pluginDataDir: string
  private metaPath: string
  private meta: PluginsMetaFile

  private runtimeStatus = new Map<string, { status: PluginRuntimeStatus; error?: string }>()
  private logs = new Map<string, PluginLogEntry[]>()

  private workerWindows = new Map<string, BrowserWindow>()
  private setupWindows = new Map<string, BrowserWindow>()
  private workerReady = new Map<
    string,
    { win: BrowserWindow; promise: Promise<void>; resolve: () => void }
  >()
  private panelWebContents = new Map<string, Set<WebContents>>()
  private senderToPlugin = new Map<number, { pluginId: string; role: 'worker' | 'panel' }>()
  private lockedPartitions = new Set<string>()
  private socketManager = new PluginSocketManager()
  private overlayServer: PluginOverlayServer
  private mediaManager: PluginMediaManager
  private commandRegistry: PluginCommandRegistry
  private hotkeyManager: PluginHotkeyManager
  private pluginBus = new PluginBus()
  private uiBridge: PluginUiBridge
  private installer: PluginInstaller
  private updater: PluginUpdater
  private sandboxIpc: SandboxIpcController | null = null

  constructor(options: {
    store: AppStore
    obs: ObsService
    twitchService: TwitchService
    pluginSandboxPreloadPath: string
    getMainWindow: () => BrowserWindow | null
    onStateChanged: (state: PluginsState) => void
    onRailItemsChanged: (items: LeftAppItem[], reloadPluginId?: string) => void
    onOpenSettings: (pluginId: string) => void
    onPluginToast?: (payload: PluginToastPayload) => void
  }) {
    this.store = options.store
    this.obs = options.obs
    this.twitchService = options.twitchService
    this.pluginSandboxPreloadPath = options.pluginSandboxPreloadPath
    this.getMainWindow = options.getMainWindow
    this.onStateChanged = options.onStateChanged
    this.onRailItemsChanged = options.onRailItemsChanged
    this.onOpenSettings = options.onOpenSettings

    const userData = app.getPath('userData')
    this.pluginsDir = join(userData, 'plugins')
    this.pluginDataDir = join(userData, 'plugin-data')
    this.metaPath = join(userData, 'plugins-meta.json')

    if (!existsSync(this.pluginsDir)) mkdirSync(this.pluginsDir, { recursive: true })
    if (!existsSync(this.pluginDataDir)) mkdirSync(this.pluginDataDir, { recursive: true })

    this.meta = this.loadMeta()
    this.meta.plugins = this.meta.plugins.filter(p => p.id !== 'obs-controls')
    this.mediaManager = new PluginMediaManager(join(userData, 'plugins-media'))
    this.overlayServer = new PluginOverlayServer({
      getOverlayPluginDir: (pluginId) => {
        const rec = this.meta.plugins.find((p) => p.id === pluginId)
        if (!rec || !rec.enabled || !hasPermission(rec.grantedPermissions, 'overlay')) {
          return null
        }
        return this.getPluginDirectory(rec.id)
      },
      getOverlayPluginMediaDir: (pluginId) => {
        const rec = this.meta.plugins.find((p) => p.id === pluginId)
        if (!rec || !rec.enabled || !hasPermission(rec.grantedPermissions, 'overlay')) {
          return null
        }
        return this.mediaManager.getMediaDir(rec.id)
      }
    })
    this.commandRegistry = new PluginCommandRegistry((commands) => {
      this.broadcastCommandsChanged(commands)
    })
    this.hotkeyManager = new PluginHotkeyManager((pluginId, hotkeyId) => {
      this.handleHotkeyTriggered(pluginId, hotkeyId)
    })
    this.uiBridge = new PluginUiBridge({
      onStateChanged: () => this.emitState(),
      onPluginToast: options.onPluginToast,
      pushExternalEvent: (event, pushOpts) =>
        this.twitchService.pushExternalEvent(event, pushOpts)
    })
    this.updater = new PluginUpdater({
      getPlugins: () => this.meta.plugins,
      getFeeds: () => this.meta.feeds,
      setFeeds: (feeds) => {
        this.meta.feeds = feeds
      },
      isAutoUpdateEnabled: () => this.meta.autoUpdateEnabled,
      setAutoUpdateEnabled: (enabled) => {
        this.meta.autoUpdateEnabled = enabled
      },
      saveMeta: () => this.saveMeta(),
      emitState: () => this.emitState(),
      getState: () => this.getState(),
      appendLog: (pluginId, level, message) => this.appendLog(pluginId, level, message),
      applyExtractedUpdate: (rec, nextManifest, zipBuffer, rootPrefix, downloadUrl, sha256) =>
        this.installer.applyExtractedUpdate(
          rec,
          nextManifest,
          zipBuffer,
          rootPrefix,
          downloadUrl,
          sha256
        )
    })
    this.installer = new PluginInstaller({
      pluginsDir: this.pluginsDir,
      getMainWindow: this.getMainWindow,
      getFeed: (feedUrl) => this.updater.getFeed(feedUrl),
      getPlugins: () => this.meta.plugins,
      clearPendingUpdate: (pluginId) => this.updater.clearPendingUpdate(pluginId),
      saveMeta: () => this.saveMeta(),
      ensurePartitionLocked: (pluginId) => this.ensurePartitionLocked(pluginId),
      stopPluginWorker: (pluginId) => this.stopPluginWorker(pluginId),
      startPluginWorker: (pluginId) => this.startPluginWorker(pluginId),
      syncPluginHotkeys: (rec) => {
        this.syncPluginHotkeys(rec)
      },
      syncRailItems: (reloadPluginId) => this.syncRailItems(reloadPluginId),
      refreshOpenSetupWindow: (pluginId) => this.refreshOpenSetupWindow(pluginId),
      closeSetupWindow: (pluginId) => this.closeSetupWindow(pluginId),
      emitState: () => this.emitState(),
      getState: () => this.getState()
    })
  }

  private getProtocolResolver(): PluginProtocolResolver {
    return {
      getPluginDir: (pluginId) => this.getPluginDirectory(pluginId),
      getPluginEntry: (pluginId) => {
        const rec = this.meta.plugins.find((p) => p.id === pluginId)
        return rec?.manifest.entry ?? null
      },
      getPluginMediaDir: (pluginId) => {
        const rec = this.meta.plugins.find((p) => p.id === pluginId)
        if (!rec) return null
        return this.mediaManager.getMediaDir(rec.id)
      }
    }
  }

  start(): void {
    if (!this.sandboxIpc) {
      this.sandboxIpc = registerSandboxIpc({
        requireCaller: (senderId) => this.requireCaller(senderId),
        getSenderIdentity: (senderId) => this.senderToPlugin.get(senderId),
        getEnabledPlugin: (pluginId) => {
          const rec = this.meta.plugins.find((p) => p.id === pluginId)
          return rec && rec.enabled ? rec : undefined
        },
        getPluginSecrets: (pluginId) => this.store.getPluginSecrets(pluginId),
        resolveEffectiveSettings: (rec) => this.resolveEffectiveSettings(rec),
        getPluginStoragePath: (pluginId) => join(this.pluginDataDir, `${pluginId}.json`),
        socketManager: this.socketManager,
        overlayServer: this.overlayServer,
        obs: this.obs,
        twitchService: this.twitchService,
        commandRegistry: this.commandRegistry,
        hotkeyManager: this.hotkeyManager,
        pluginBus: this.pluginBus,
        getWorkerWindow: (pluginId) => this.workerWindows.get(pluginId),
        getWorkerReadyPromise: (pluginId) => this.workerReady.get(pluginId)?.promise,
        getPanelWebContents: (pluginId) => this.panelWebContents.get(pluginId),
        findPluginWebContents: (pluginId, wcId) => this.findPluginWebContents(pluginId, wcId),
        broadcastBusEvent: (event) => this.broadcastBusEvent(event),
        emitPluginToast: (rec, opts) => this.uiBridge.emitPluginToast(rec, opts),
        pushPluginActivityEvent: (rec, input) => this.uiBridge.pushPluginActivityEvent(rec, input),
        setPluginBadge: (pluginId, badge) => this.uiBridge.setPluginBadge(pluginId, badge),
        registerPaletteCommand: (rec, ownerWcId, cmd) =>
          this.uiBridge.registerPaletteCommand(rec, ownerWcId, cmd),
        unregisterPaletteCommand: (pluginId, commandId) =>
          this.uiBridge.unregisterPaletteCommand(pluginId, commandId),
        appendLog: (pluginId, level, message) => this.appendLog(pluginId, level, message),
        openPluginSettings: (pluginId) => this.requestSettings(pluginId),
        pickPluginMedia: (pluginId, options, parentWindow) =>
          this.pickPluginMedia(pluginId, options, parentWindow),
        listPluginMedia: (pluginId) => this.listPluginMedia(pluginId),
        deletePluginMedia: (pluginId, assetId) => this.deletePluginMedia(pluginId, assetId)
      })
    }

    for (const rec of this.meta.plugins) {
      if (rec.enabled) {
        this.startPluginWorker(rec.id)
      }
    }

    for (const rec of this.meta.plugins) {
      this.syncPluginHotkeys(rec)
    }

    this.syncRailItems()
    void this.refreshFeeds()
    this.updater.startAutoUpdateTimer()
  }

  dispose(): void {
    this.updater.stopAutoUpdateTimer()
    for (const [id] of this.workerWindows) {
      this.stopPluginWorker(id)
    }
    for (const rec of this.meta.plugins) {
      this.commandRegistry.clearForPlugin(rec.id)
      this.pluginBus.clearForPlugin(rec.id)
    }
    this.hotkeyManager.dispose()
    this.uiBridge.dispose()
    for (const [id] of this.setupWindows) {
      this.closeSetupWindow(id)
    }
    this.sandboxIpc?.dispose()
    this.socketManager.dispose()
    this.overlayServer.dispose()
  }

  getPluginDirectory(pluginId: string): string | null {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return null
    if (rec.source.type === 'local') {
      return existsSync(rec.source.folderPath) ? rec.source.folderPath : null
    }
    const dir = join(this.pluginsDir, rec.id)
    return existsSync(dir) ? dir : null
  }

  getPluginSandboxPreloadPath(): string {
    return this.pluginSandboxPreloadPath
  }

  getRailPluginItems(): LeftAppItem[] {
    return this.meta.plugins
      .filter((p) => p.enabled && Boolean(p.manifest.ui))
      .map((p) => ({
        id: `plugin:${p.id}`,
        pluginId: p.id,
        kind: 'plugin' as const,
        name: p.manifest.name,
        description: p.manifest.description,
        icon: p.manifest.icon ?? { type: 'heroicon', name: 'PuzzlePieceIcon' },
        url: `${PLUGIN_SCHEME}://${p.id}/${p.manifest.ui!.replace(/^\/+/, '')}`,
        keepAlive: true,
        source: 'plugin' as const
      }))
  }

  ensurePartitionLocked(pluginId: string): string {
    const partition = `persist:stagehand-plugin-${pluginId}`
    if (this.lockedPartitions.has(partition)) return partition
    this.lockedPartitions.add(partition)

    const ses = session.fromPartition(partition)
    registerPluginProtocolOnSession(ses, this.getProtocolResolver())
    // Default-deny Chromium permission requests/checks for sandboxed plugin partitions
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write')
    })
    ses.setPermissionCheckHandler((_wc, permission) => {
      return permission === 'clipboard-sanitized-write'
    })
    const allowedPrefix = `${PLUGIN_SCHEME}://${pluginId.toLowerCase()}/`
    // Belt-and-suspenders: block all direct network egress from plugin Chromium session
    ses.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url
      if (url.startsWith(allowedPrefix) || url.startsWith('data:') || url.startsWith('blob:')) {
        callback({ cancel: false })
        return
      }
      callback({ cancel: true })
    })
    return partition
  }

  registerPanelWebContents(pluginId: string, wc: WebContents): void {
    this.senderToPlugin.set(wc.id, { pluginId, role: 'panel' })
    let set = this.panelWebContents.get(pluginId)
    if (!set) {
      set = new Set()
      this.panelWebContents.set(pluginId, set)
    }
    set.add(wc)

    wc.once('destroyed', () => {
      this.senderToPlugin.delete(wc.id)
      this.panelWebContents.get(pluginId)?.delete(wc)
      this.commandRegistry.clearForWebContents(wc.id)
      this.pluginBus.clearForWebContents(wc.id)
      this.uiBridge.clearPaletteCommandsForWebContents(wc.id)
    })
  }

  getState(): PluginsState {
    const plugins: InstalledPluginView[] = this.meta.plugins.map((rec) => {
      const rt = this.runtimeStatus.get(rec.id) ?? {
        status: rec.enabled && !rec.manifest.entry ? 'running' : 'stopped'
      }
      const secrets = this.store.getPluginSecrets(rec.id)
      return {
        id: rec.id,
        manifest: rec.manifest,
        source: rec.source,
        enabled: rec.enabled,
        grantedPermissions: rec.grantedPermissions,
        status: rec.enabled ? rt.status : 'stopped',
        error: rt.error,
        installedAt: rec.installedAt,
        updatedAt: rec.updatedAt,
        settingsValues: this.resolveEffectiveSettings(rec),
        configuredSecretKeys: Object.keys(secrets).filter((k) => Boolean(secrets[k])),
        logs: [...(this.logs.get(rec.id) ?? [])],
        pendingUpdate: this.updater.getPendingUpdate(rec.id),
        badge: this.uiBridge.getBadge(rec.id),
        hotkeyBindings: this.hotkeyManager.getBindings(rec.id),
        paletteCommands: this.uiBridge.listPaletteCommands(rec.id)
      }
    })

    return {
      plugins,
      feeds: this.updater.getFeedsView().map(f => ({...f, entries: f.entries.filter(e => e.id !== 'obs-controls')})),
      autoUpdateEnabled: this.meta.autoUpdateEnabled,
      lastUpdateCheckAt: this.updater.getLastUpdateCheckAt(),
      checkingUpdates: this.updater.isCheckingUpdates()
    }
  }

  private emitState(): void {
    this.onStateChanged(this.getState())
  }

  private syncRailItems(reloadPluginId?: string): void {
    this.onRailItemsChanged(this.getRailPluginItems(), reloadPluginId)
  }

  async replayAlert(event: StreamEvent): Promise<ActionResult<unknown>> {
    const alerts = this.meta.plugins.find((rec) => rec.id === 'stream-alerts')
    if (!this.sandboxIpc || !alerts?.enabled || !hasPermission(alerts.grantedPermissions, 'twitch:events:read')) {
      return { ok: false, error: 'Enable Stream Alerts & Goals to replay alerts.' }
    }
    return this.sandboxIpc.invokeWorker(alerts.id, 'replayEvent', event)
  }

  dispatchTwitchEvent(event: StreamEvent, excludePluginId?: string): void {
    for (const rec of this.meta.plugins) {
      if (excludePluginId && rec.id === excludePluginId) continue
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:events:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:twitch-event', event)
    }
  }

  dispatchTwitchChat(message: ChatMessage): void {
    for (const rec of this.meta.plugins) {
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:chat:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:twitch-chat', message)
    }

    this.commandRegistry.handleChatMessage(message, ({ pluginId, ownerWcId, invocation }) => {
      const rec = this.meta.plugins.find((p) => p.id === pluginId)
      if (!rec || !rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:chat:read')) {
        return
      }
      const targetWc = this.findPluginWebContents(pluginId, ownerWcId)
      if (targetWc && !targetWc.isDestroyed()) {
        targetWc.send('stagehand-plugin:command-invoked', invocation)
      }
    })
  }

  dispatchTwitchStreamInfo(info: StreamInfo): void {
    for (const rec of this.meta.plugins) {
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:stream:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:twitch-stream-info', info)
    }
  }

  dispatchTwitchChatDeleted(messageId: string): void {
    for (const rec of this.meta.plugins) {
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:chat:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:twitch-chat-deleted', messageId)
    }
  }

  setHotkeyBinding(
    pluginId: string,
    hotkeyId: string,
    accelerator: string | null
  ): ActionResult<PluginsState> {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }

    const declarations = rec.manifest.hotkeys ?? []
    const decl = declarations.find((h) => h.id === hotkeyId)
    if (!decl) return { ok: false, error: `Hotkey "${hotkeyId}" is not declared by this plugin.` }

    let nextValue: string | null = null
    if (accelerator !== null && accelerator !== undefined) {
      if (typeof accelerator !== 'string') {
        return { ok: false, error: 'Shortcut must be a string or null.' }
      }
      const trimmed = accelerator.trim()
      if (trimmed) {
        const validated = validateAccelerator(trimmed)
        if (!validated.ok) {
          return { ok: false, error: validated.reason }
        }
        nextValue = validated.normalized
      }
    }

    rec.hotkeyOverrides = {
      ...(rec.hotkeyOverrides ?? {}),
      [hotkeyId]: nextValue
    }
    this.saveMeta()
    this.syncPluginHotkeys(rec)
    this.emitState()
    return { ok: true, data: this.getState() }
  }

  invokePaletteCommand(pluginId: string, commandId: string): ActionResult {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled) {
      return { ok: false, error: 'Plugin is not enabled.' }
    }
    const entry = this.uiBridge.getPaletteCommandEntry(pluginId, commandId)
    if (!entry) {
      return { ok: false, error: 'Palette command not found.' }
    }
    const targetWc = this.findPluginWebContents(pluginId, entry.ownerWcId)
    if (!targetWc || targetWc.isDestroyed()) {
      return { ok: false, error: 'Palette command owner is no longer active.' }
    }
    targetWc.send('stagehand-plugin:palette-command-invoked', { commandId })
    return { ok: true }
  }

  private syncPluginHotkeys(rec: PersistedPluginRecord): PluginHotkeyBinding[] {
    const bindings = this.hotkeyManager.syncPlugin(
      rec.id,
      rec.enabled,
      hasPermission(rec.grantedPermissions, 'hotkeys'),
      rec.manifest.hotkeys ?? [],
      rec.hotkeyOverrides ?? {}
    )
    if (rec.enabled && hasPermission(rec.grantedPermissions, 'hotkeys')) {
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:hotkeys-changed', bindings)
    }
    return bindings
  }

  private handleHotkeyTriggered(pluginId: string, hotkeyId: string): void {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled || !hasPermission(rec.grantedPermissions, 'hotkeys')) return
    this.sendToPluginTargets(pluginId, 'stagehand-plugin:hotkey-triggered', { hotkeyId })
  }

  private broadcastCommandsChanged(commands: RegisteredChatCommand[]): void {
    for (const rec of this.meta.plugins) {
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:chat:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:commands-changed', commands)
    }
  }

  private broadcastBusEvent(event: PluginBusEvent): void {
    for (const rec of this.meta.plugins) {
      if (rec.id === event.fromPluginId) continue
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'plugins:bus')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:bus-event', event)
    }
  }

  private findPluginWebContents(pluginId: string, wcId: number): WebContents | null {
    const worker = this.workerWindows.get(pluginId)
    if (worker && !worker.isDestroyed() && worker.webContents.id === wcId) {
      return worker.webContents
    }
    const panels = this.panelWebContents.get(pluginId)
    if (panels) {
      for (const wc of panels) {
        if (!wc.isDestroyed() && wc.id === wcId) {
          return wc
        }
      }
    }
    return null
  }

  private sendToPluginTargets(pluginId: string, channel: string, payload: unknown): void {
    const worker = this.workerWindows.get(pluginId)
    if (worker && !worker.isDestroyed()) {
      worker.webContents.send(channel, payload)
    }
    const panels = this.panelWebContents.get(pluginId)
    if (panels) {
      for (const wc of panels) {
        if (!wc.isDestroyed()) {
          wc.send(channel, payload)
        }
      }
    }
  }

  private buildMediaDialogFilters(accept: StagehandMediaPickOptions['accept']): FileFilter[] {
    const stripDot = (exts: readonly string[]) => exts.map((ext) => ext.replace(/^\./, ''))
    const imageExts = stripDot(MEDIA_EXTENSIONS_BY_KIND.image)
    const audioExts = stripDot(MEDIA_EXTENSIONS_BY_KIND.audio)
    const videoExts = stripDot(MEDIA_EXTENSIONS_BY_KIND.video)

    if (accept === 'image') {
      return [{ name: 'Images', extensions: imageExts }]
    }
    if (accept === 'audio') {
      return [{ name: 'Audio', extensions: audioExts }]
    }
    if (accept === 'video') {
      return [{ name: 'Video', extensions: videoExts }]
    }
    return [
      { name: 'Supported Media', extensions: [...imageExts, ...audioExts, ...videoExts] },
      { name: 'Images', extensions: imageExts },
      { name: 'Audio', extensions: audioExts },
      { name: 'Video', extensions: videoExts }
    ]
  }

  sendObsEvent(event: ObsEvent) {
    for (const rec of this.meta.plugins) {
      if (rec.enabled && hasPermission(rec.grantedPermissions, 'obs:read')) {
        this.sendToPluginTargets(rec.id, 'stagehand-plugin:obs-event', event)
      }
    }
  }

  async addObsOverlay(id: string, page: string) {
    const rec = this.meta.plugins.find(p => p.id === id && p.enabled)
    const spec = Object.hasOwn(OBS_OVERLAYS, id) && OBS_OVERLAYS[id].find(p => p.page === page)
    const base = rec && await this.resolveOverlayBaseUrl(rec)
    if (!base || !spec) throw new Error('Overlay unavailable')
    return this.obs.addBrowserSource('Stagehand · ' + spec.label, base + '/' + page, spec.width, spec.height)
  }

  private async resolveOverlayBaseUrl(rec: PersistedPluginRecord): Promise<string | null> {
    if (!hasPermission(rec.grantedPermissions, 'overlay')) {
      return null
    }
    return this.overlayServer.getBaseUrl(rec.id)
  }

  async pickPluginMedia(
    pluginId: string,
    options?: StagehandMediaPickOptions,
    parentWindow?: BrowserWindow
  ): Promise<StagehandMediaAsset[]> {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled) {
      throw new Error('Plugin is disabled or uninstalled.')
    }

    const accept = options?.accept ?? 'all'
    const defaultTitle =
      accept === 'image'
        ? 'Select Image'
        : accept === 'audio'
          ? 'Select Audio'
          : accept === 'video'
            ? 'Select Video'
            : 'Select Media'
    const title = options?.title?.trim().slice(0, 80) || defaultTitle
    const filters = this.buildMediaDialogFilters(accept)
    const properties: Array<'openFile' | 'multiSelections'> = options?.multiple
      ? ['openFile', 'multiSelections']
      : ['openFile']

    const resolvedParent =
      parentWindow && !parentWindow.isDestroyed() && parentWindow.isVisible()
        ? parentWindow
        : (this.getMainWindow() ?? undefined)

    const picker = resolvedParent
      ? await dialog.showOpenDialog(resolvedParent, { title, filters, properties })
      : await dialog.showOpenDialog({ title, filters, properties })

    if (picker.canceled || picker.filePaths.length === 0) {
      return []
    }

    const overlayBaseUrl = await this.resolveOverlayBaseUrl(rec)
    return this.mediaManager.importFiles(rec.id, picker.filePaths, overlayBaseUrl)
  }

  async listPluginMedia(pluginId: string): Promise<StagehandMediaAsset[]> {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled) {
      throw new Error('Plugin is disabled or uninstalled.')
    }
    const overlayBaseUrl = await this.resolveOverlayBaseUrl(rec)
    return this.mediaManager.list(rec.id, overlayBaseUrl)
  }

  deletePluginMedia(pluginId: string, assetId: string): boolean {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled) {
      throw new Error('Plugin is disabled or uninstalled.')
    }
    return this.mediaManager.delete(rec.id, assetId)
  }

  private startPluginWorker(pluginId: string): void {
    this.stopPluginWorker(pluginId)

    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled) return

    if (!rec.manifest.entry) {
      this.runtimeStatus.set(pluginId, { status: 'running' })
      this.emitState()
      return
    }

    const dir = this.getPluginDirectory(pluginId)
    if (!dir) {
      this.runtimeStatus.set(pluginId, {
        status: 'error',
        error: 'Plugin directory not found on disk.'
      })
      this.appendLog(pluginId, 'error', 'Plugin directory missing on disk.')
      this.emitState()
      return
    }

    if (rec.id === 'automations' && rec.source.type === 'feed' && rec.source.feedUrl === DEFAULT_OFFICIAL_FEED.url &&
        hasPermission(rec.grantedPermissions, 'obs:audio') && hasPermission(rec.grantedPermissions, 'obs:scenes') &&
        hasPermission(rec.grantedPermissions, 'obs:outputs') && this.obs.snapshot().rules.length) {
      try {
        importObsRules(join(this.pluginDataDir, 'automations.json'), this.obs.snapshot().rules)
        this.obs.setRules([])
      } catch {
        this.appendLog(pluginId, 'warn', 'OBS reward rules remain in Settings. Could not import them.')
      }
    }
    const partition = this.ensurePartitionLocked(pluginId)
    this.runtimeStatus.set(pluginId, { status: 'starting' })
    this.emitState()

    const win = new BrowserWindow({
      show: false,
      width: 200,
      height: 200,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition,
        preload: this.pluginSandboxPreloadPath,
        backgroundThrottling: false
      }
    })

    const wcId = win.webContents.id
    this.senderToPlugin.set(wcId, { pluginId, role: 'worker' })
    this.workerWindows.set(pluginId, win)

    let resolveReady!: () => void
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    this.workerReady.set(pluginId, { win, promise: readyPromise, resolve: resolveReady })

    const expectedPluginId = rec.id.toLowerCase()
    win.webContents.on('will-navigate', (event, navUrl) => {
      try {
        const parsed = new URL(navUrl)
        if (
          parsed.protocol !== `${PLUGIN_SCHEME}:` ||
          parsed.hostname.toLowerCase() !== expectedPluginId
        ) {
          event.preventDefault()
        }
      } catch {
        event.preventDefault()
      }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    win.webContents.on('console-message', (details) => {
      const mapped =
        details.level === 'error' ? 'error' : details.level === 'warning' ? 'warn' : 'info'
      this.appendLog(pluginId, mapped, details.message)
    })

    win.webContents.on('did-finish-load', () => {
      resolveReady()
      if (this.workerWindows.get(pluginId) !== win) return
      this.runtimeStatus.set(pluginId, { status: 'running' })
      this.appendLog(pluginId, 'info', `Started v${rec.manifest.version}`)
      this.emitState()
    })

    win.webContents.on('did-fail-load', (_e, code, desc) => {
      resolveReady()
      if (this.workerWindows.get(pluginId) !== win) return
      this.runtimeStatus.set(pluginId, { status: 'error', error: `${desc} (${code})` })
      this.appendLog(pluginId, 'error', `Failed to load worker: ${desc} (${code})`)
      this.emitState()
    })

    win.webContents.on('render-process-gone', (_e, details) => {
      resolveReady()
      if (this.workerWindows.get(pluginId) !== win) return
      this.runtimeStatus.set(pluginId, {
        status: 'error',
        error: `Worker exited (${details.reason})`
      })
      this.appendLog(pluginId, 'error', `Worker crashed: ${details.reason}`)
      this.emitState()
    })

    win.on('closed', () => {
      resolveReady()
      this.senderToPlugin.delete(wcId)
      this.commandRegistry.clearForWebContents(wcId)
      this.pluginBus.clearForWebContents(wcId)
      this.uiBridge.clearPaletteCommandsForWebContents(wcId)
      if (this.workerWindows.get(pluginId) === win) {
        this.workerWindows.delete(pluginId)
      }
      if (this.workerReady.get(pluginId)?.win === win) {
        this.workerReady.delete(pluginId)
      }
    })

    void win.loadURL(`${PLUGIN_SCHEME}://${pluginId}/__worker__.html?v=${Date.now()}`)
  }

  private stopPluginWorker(pluginId: string): void {
    this.socketManager.closeForPlugin(pluginId)
    this.overlayServer.clearPlugin(pluginId)
    this.commandRegistry.clearForPlugin(pluginId)
    this.hotkeyManager.unregisterPlugin(pluginId)
    this.pluginBus.clearForPlugin(pluginId)
    this.uiBridge.clearForStoppedPlugin(pluginId)
    const pendingReady = this.workerReady.get(pluginId)
    if (pendingReady) {
      this.workerReady.delete(pluginId)
      pendingReady.resolve()
    }
    const win = this.workerWindows.get(pluginId)
    if (win) {
      this.workerWindows.delete(pluginId)
      if (!win.isDestroyed()) {
        this.senderToPlugin.delete(win.webContents.id)
        win.destroy()
      }
    }
    this.runtimeStatus.set(pluginId, { status: 'stopped' })
  }

  getPluginSetupUrl(pluginId: string): string | null {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec || !rec.enabled || !rec.manifest.setupUi) return null
    const trimmed = rec.manifest.setupUi.trim()
    if (!isSafeRelativePath(trimmed)) return null
    const safeEncodedPath = trimmed
      .replace(/\\/g, '/')
      .replace(/^(\.\/)+/, '')
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
    return `${PLUGIN_SCHEME}://${rec.id}/${safeEncodedPath}`
  }

  private closeSetupWindow(pluginId: string): void {
    const win = this.setupWindows.get(pluginId)
    if (!win) return
    this.setupWindows.delete(pluginId)
    if (!win.isDestroyed()) {
      win.close()
    }
  }

  private refreshOpenSetupWindow(pluginId: string): void {
    const setupWin = this.setupWindows.get(pluginId)
    if (!setupWin || setupWin.isDestroyed()) return
    const setupUrl = this.getPluginSetupUrl(pluginId)
    if (setupUrl) {
      void setupWin.loadURL(`${setupUrl}?v=${Date.now()}`)
    } else {
      this.closeSetupWindow(pluginId)
    }
  }

  /** `stagehandPlugin.openSetup()`: shows the plugin's settings inside Stagehand. */
  private requestSettings(pluginId: string): ActionResult {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }
    if (!rec.enabled) return { ok: false, error: 'Enable this plugin before opening its settings.' }
    const { setupUi, settings, hotkeys } = rec.manifest
    if (!setupUi && !settings?.length && !hotkeys?.length) {
      return { ok: false, error: 'This plugin has no settings.' }
    }
    this.onOpenSettings(pluginId)
    return { ok: true }
  }

  /** Opens the plugin's `setupUi` page in its own window (the settings pop-out button). */
  openSetupWindow(pluginId: string): ActionResult {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }
    if (!rec.enabled) return { ok: false, error: 'Enable this plugin before opening its settings.' }
    if (!rec.manifest.setupUi) {
      return { ok: false, error: 'This plugin does not provide a settings page.' }
    }

    const setupUrl = this.getPluginSetupUrl(pluginId)
    if (!setupUrl) {
      return { ok: false, error: 'This plugin does not provide a valid settings page.' }
    }

    const existing = this.setupWindows.get(pluginId)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.focus()
      return { ok: true }
    }

    const partition = this.ensurePartitionLocked(pluginId)
    const win = new BrowserWindow({
      width: 960,
      height: 680,
      minWidth: 700,
      minHeight: 480,
      title: `${rec.manifest.name} — Settings`,
      backgroundColor: '#0c0c0b',
      icon: resolveAppIconPath(),
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition,
        preload: this.pluginSandboxPreloadPath
      }
    })

    this.setupWindows.set(pluginId, win)
    this.registerPanelWebContents(pluginId, win.webContents)

    const expectedPluginId = rec.id.toLowerCase()
    win.webContents.on('will-navigate', (event, navUrl) => {
      try {
        const parsed = new URL(navUrl)
        if (
          parsed.protocol !== `${PLUGIN_SCHEME}:` ||
          parsed.hostname.toLowerCase() !== expectedPluginId
        ) {
          event.preventDefault()
        }
      } catch {
        event.preventDefault()
      }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('console-message', (details) => {
      const mapped =
        details.level === 'error' ? 'error' : details.level === 'warning' ? 'warn' : 'info'
      this.appendLog(pluginId, mapped, `[setup] ${details.message}`)
    })

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show()
    })

    win.on('closed', () => {
      if (this.setupWindows.get(pluginId) === win) {
        this.setupWindows.delete(pluginId)
      }
    })

    void win.loadURL(`${setupUrl}?v=${Date.now()}`)
    return { ok: true }
  }

  previewFromFeed(input: {
    feedUrl: string
    pluginId: string
  }): Promise<ActionResult<PluginInstallPreview>> {
    return this.installer.previewFromFeed(input)
  }

  previewFromGithub(rawRepo: string): Promise<ActionResult<PluginInstallPreview>> {
    return this.installer.previewFromGithub(rawRepo)
  }

  previewFromLocalFolder(): Promise<ActionResult<PluginInstallPreview>> {
    return this.installer.previewFromLocalFolder()
  }

  confirmInstall(previewId: string): Promise<ActionResult<PluginsState>> {
    return this.installer.confirmInstall(previewId)
  }

  cancelPreview(previewId: string): void {
    this.installer.cancelPreview(previewId)
  }

  uninstall(pluginId: string): ActionResult<PluginsState> {
    const idx = this.meta.plugins.findIndex((p) => p.id === pluginId)
    if (idx === -1) return { ok: false, error: 'Plugin not found.' }
    const rec = this.meta.plugins[idx]

    this.stopPluginWorker(pluginId)
    this.closeSetupWindow(pluginId)
    this.meta.plugins.splice(idx, 1)
    this.saveMeta()

    this.runtimeStatus.delete(pluginId)
    this.logs.delete(pluginId)
    this.updater.clearPendingUpdate(pluginId)
    this.uiBridge.clearRateLimitsForPlugin(pluginId)
    this.store.clearPluginSecrets(pluginId)

    // Remove extracted files (never delete user's local dev folder!)
    if (rec.source.type !== 'local') {
      const dir = join(this.pluginsDir, pluginId)
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    const dataFile = join(this.pluginDataDir, `${pluginId}.json`)
    if (existsSync(dataFile)) {
      rmSync(dataFile, { force: true })
    }

    this.mediaManager.clearPlugin(pluginId)

    this.syncRailItems()
    this.emitState()
    return { ok: true, data: this.getState() }
  }

  setEnabled(pluginId: string, enabled: boolean): ActionResult<PluginsState> {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }

    rec.enabled = enabled
    this.saveMeta()

    if (enabled) {
      this.startPluginWorker(pluginId)
    } else {
      this.stopPluginWorker(pluginId)
      this.closeSetupWindow(pluginId)
    }

    this.syncPluginHotkeys(rec)
    this.syncRailItems()
    this.emitState()
    return { ok: true, data: this.getState() }
  }

  reload(pluginId: string): ActionResult<PluginsState> {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }

    // For local dev folders, re-read plugin.json on reload!
    if (rec.source.type === 'local') {
      const manifestFile = join(rec.source.folderPath, 'plugin.json')
      if (existsSync(manifestFile)) {
        try {
          const raw = JSON.parse(readFileSync(manifestFile, 'utf-8')) as unknown
          const validated = validatePluginManifest(raw)
          if (!validated.ok) return validated
          const addedPerms = diffPermissions(rec.grantedPermissions, validated.manifest.permissions)
          if (addedPerms.length > 0) {
            return {
              ok: false,
              error: `Local plugin.json added new permissions (${addedPerms.join(', ')}). Re-install via Load Local Folder to approve them.`
            }
          }
          rec.manifest = validated.manifest
          rec.updatedAt = Date.now()
          this.saveMeta()
        } catch (err) {
          return {
            ok: false,
            error: `Invalid plugin.json: ${err instanceof Error ? err.message : String(err)}`
          }
        }
      }
    }

    if (rec.enabled) {
      void session.fromPartition(this.ensurePartitionLocked(pluginId)).clearCache()
      this.startPluginWorker(pluginId)
      this.syncRailItems(rec.manifest.ui || rec.manifest.setupUi ? pluginId : undefined)
      this.refreshOpenSetupWindow(pluginId)
    }
    this.syncPluginHotkeys(rec)
    this.emitState()
    return { ok: true, data: this.getState() }
  }

  saveSettings(input: {
    pluginId: string
    values: Record<string, string | number | boolean>
    secrets?: Record<string, string | null>
  }): ActionResult<PluginsState> {
    const rec = this.meta.plugins.find((p) => p.id === input.pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }

    const nextValues: Record<string, string | number | boolean> = {}
    for (const [k, v] of Object.entries(rec.settingsValues ?? {})) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) continue
      nextValues[k] = v
    }
    for (const [k, v] of Object.entries(input.values ?? {})) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) continue
      nextValues[k] = v
    }
    rec.settingsValues = nextValues
    this.saveMeta()

    if (input.secrets) {
      for (const [k, v] of Object.entries(input.secrets)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) continue
        if (v === null || v === '') {
          this.store.deletePluginSecret(input.pluginId, k)
        } else {
          this.store.setPluginSecret(input.pluginId, k, v)
        }
      }
    }

    this.sendToPluginTargets(
      input.pluginId,
      'stagehand-plugin:settings-changed',
      this.resolveEffectiveSettings(rec)
    )
    this.emitState()
    return { ok: true, data: this.getState() }
  }

  clearLogs(pluginId: string): void {
    this.logs.set(pluginId, [])
    this.emitState()
  }

  addFeed(rawInput: string): Promise<ActionResult<PluginsState>> {
    return this.updater.addFeed(rawInput)
  }

  removeFeed(url: string): PluginsState {
    return this.updater.removeFeed(url)
  }

  refreshFeeds(): Promise<ActionResult<PluginsState>> {
    return this.updater.refreshFeeds()
  }

  setAutoUpdate(enabled: boolean): PluginsState {
    return this.updater.setAutoUpdate(enabled)
  }

  checkUpdates(): Promise<ActionResult<PluginsState>> {
    return this.updater.checkUpdates()
  }

  approveUpdate(pluginId: string): Promise<ActionResult<PluginsState>> {
    return this.updater.approveUpdate(pluginId)
  }

  private requireCaller(senderId: number): PersistedPluginRecord {
    const identity = this.senderToPlugin.get(senderId)
    if (!identity) {
      throw new Error('Unauthorized caller: not a registered plugin sandbox.')
    }
    const rec = this.meta.plugins.find((p) => p.id === identity.pluginId)
    if (!rec || !rec.enabled) {
      throw new Error('Plugin is disabled or uninstalled.')
    }
    return rec
  }

  private resolveEffectiveSettings(
    rec: SandboxPluginRecord
  ): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {}
    for (const field of rec.manifest.settings ?? []) {
      if (field.type === 'secret') continue
      if (rec.settingsValues[field.key] !== undefined) {
        out[field.key] = rec.settingsValues[field.key]
      } else if (field.default !== undefined) {
        out[field.key] = field.default
      }
    }
    return out
  }

  private scrubPluginSecrets(pluginId: string, message: string): string {
    let scrubbed = message
    const secrets = this.store.getPluginSecrets(pluginId)
    const values = Object.values(secrets)
      .filter((val): val is string => typeof val === 'string' && val.length > 4)
      .sort((a, b) => b.length - a.length)
    for (const secret of values) {
      if (scrubbed.includes(secret)) {
        scrubbed = scrubbed.split(secret).join('[REDACTED]')
      }
    }
    return scrubbed
  }

  private appendLog(pluginId: string, level: 'info' | 'warn' | 'error', message: string): void {
    const list = this.logs.get(pluginId) ?? []
    const sanitized = this.scrubPluginSecrets(pluginId, String(message ?? '')).slice(0, 600)
    const entry: PluginLogEntry = {
      timestamp: Date.now(),
      level,
      message: sanitized
    }
    this.logs.set(pluginId, [...list, entry].slice(-MAX_LOGS_PER_PLUGIN))
    this.emitState()
  }

  private loadMeta(): PluginsMetaFile {
    try {
      if (!existsSync(this.metaPath)) {
        return {
          version: 1,
          autoUpdateEnabled: true,
          feeds: [{ ...DEFAULT_OFFICIAL_FEED }],
          plugins: []
        }
      }
      const parsed = JSON.parse(readFileSync(this.metaPath, 'utf-8')) as Partial<PluginsMetaFile>
      const rawFeeds = Array.isArray(parsed.feeds) ? parsed.feeds : []
      const hasOfficial = rawFeeds.some((f) => f.url === DEFAULT_OFFICIAL_FEED.url)
      const feeds = hasOfficial ? rawFeeds : [{ ...DEFAULT_OFFICIAL_FEED }, ...rawFeeds]
      return {
        version: 1,
        autoUpdateEnabled: parsed.autoUpdateEnabled ?? true,
        feeds,
        plugins: Array.isArray(parsed.plugins) ? parsed.plugins : []
      }
    } catch {
      return {
        version: 1,
        autoUpdateEnabled: true,
        feeds: [{ ...DEFAULT_OFFICIAL_FEED }],
        plugins: []
      }
    }
  }

  private saveMeta(): void {
    try {
      writeFileAtomicSync(this.metaPath, JSON.stringify(this.meta, null, 2), 'utf-8')
    } catch (err) {
      console.error('[PluginManager] Failed to save plugins-meta.json:', err)
    }
  }
}
