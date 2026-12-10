import { randomUUID } from 'crypto'
import { app, BrowserWindow, dialog, session, type FileFilter, type WebContents } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { resolveAppIconPath } from '../appIcon'
import type {
  ActionResult,
  ChatMessage,
  LeftAppItem,
  ObsTelemetry,
  StreamEvent,
  StreamInfo
} from '@shared/types'
import type {
  InstalledPluginView,
  PendingPluginUpdate,
  PluginBusEvent,
  PluginFeed,
  PluginHotkeyBinding,
  PluginInstallPreview,
  PluginLogEntry,
  PluginManifest,
  PluginPaletteCommand,
  PluginPermission,
  PluginRuntimeStatus,
  PluginSource,
  PluginsState,
  PluginToastPayload,
  RegisteredChatCommand,
  StagehandActivityPushInput,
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
  extractPluginZipSafe,
  hasPermission,
  inspectPluginZip,
  isSafeRelativePath,
  sha256Hex,
  validatePluginManifest
} from './permissions'
import { PluginBus } from './pluginBus'
import {
  assertSafeRemoteHttpsUrl,
  downloadBuffer,
  fetchLatestGithubRelease,
  fetchSingleFeed,
  normalizeGithubRepo,
  probeFeedUrl
} from './pluginFeeds'
import {
  registerSandboxIpc,
  type SandboxIpcController,
  type SandboxPluginRecord
} from './pluginSandboxIpc'
import { PluginSocketManager } from './pluginSockets'
import {
  PLUGIN_SCHEME,
  registerPluginProtocolOnSession,
  type PluginProtocolResolver
} from './protocol'

interface PersistedPluginRecord extends SandboxPluginRecord {
  source: PluginSource
  installedAt: number
  updatedAt: number
  hotkeyOverrides?: Record<string, string | null>
}

interface PersistedFeedRecord {
  url: string
  name?: string
}

interface PluginsMetaFile {
  version: 1
  autoUpdateEnabled: boolean
  feeds: PersistedFeedRecord[]
  plugins: PersistedPluginRecord[]
}

interface StagedPreview {
  preview: PluginInstallPreview
  zipBuffer?: Buffer
  rootPrefix?: string
}

const MAX_LOGS_PER_PLUGIN = 80
const MAX_BADGE_LENGTH = 12
const MAX_PALETTE_COMMANDS_PER_PLUGIN = 16
const MAX_PALETTE_ID_LENGTH = 64
const MAX_PALETTE_LABEL_LENGTH = 64
const MAX_PALETTE_DESCRIPTION_LENGTH = 160
const MAX_PALETTE_KEYWORDS_LENGTH = 120
const MAX_TOAST_TITLE_LENGTH = 120
const MAX_TOAST_DESCRIPTION_LENGTH = 240
const TOAST_RATE_LIMIT_MAX = 5
const TOAST_RATE_LIMIT_WINDOW_MS = 10_000
const ACTIVITY_PUSH_RATE_LIMIT_MAX = 30
const ACTIVITY_PUSH_RATE_LIMIT_WINDOW_MS = 10_000
const AUTO_UPDATE_INTERVAL_MS = 15 * 60_000
const DEFAULT_OFFICIAL_FEED: PersistedFeedRecord = {
  url: 'https://raw.githubusercontent.com/TheJoshJ/stagehand-plugins/main/plugins.json',
  name: 'Stagehand Plugins'
}

export class PluginManager {
  private store: AppStore
  private twitchService: TwitchService
  private pluginSandboxPreloadPath: string
  private getMainWindow: () => BrowserWindow | null
  private onStateChanged: (state: PluginsState) => void
  private onRailItemsChanged: (items: LeftAppItem[], reloadPluginId?: string) => void
  private onPluginToast?: (payload: PluginToastPayload) => void
  private onObsTelemetryChanged?: (telemetry: ObsTelemetry | null) => void
  private obsTelemetry: ObsTelemetry | null = null
  private obsTelemetryPluginId: string | null = null

  private pluginsDir: string
  private pluginDataDir: string
  private metaPath: string
  private meta: PluginsMetaFile

  private feedCache = new Map<string, PluginFeed>()
  private runtimeStatus = new Map<string, { status: PluginRuntimeStatus; error?: string }>()
  private logs = new Map<string, PluginLogEntry[]>()
  private pendingUpdates = new Map<string, PendingPluginUpdate>()
  private stagedPreviews = new Map<string, StagedPreview>()
  private stagedUpdateZips = new Map<string, { zipBuffer: Buffer; rootPrefix: string }>()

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

  private pluginBadges = new Map<string, string | null>()
  private pluginPaletteCommands = new Map<
    string,
    Map<string, { command: PluginPaletteCommand; ownerWcId: number }>
  >()
  private pluginToastTimestamps = new Map<string, number[]>()
  private pluginActivityTimestamps = new Map<string, number[]>()

  private lastUpdateCheckAt: number | null = null
  private checkingUpdates = false
  private updateTimer: ReturnType<typeof setInterval> | null = null
  private sandboxIpc: SandboxIpcController | null = null

  constructor(options: {
    store: AppStore
    twitchService: TwitchService
    pluginSandboxPreloadPath: string
    getMainWindow: () => BrowserWindow | null
    onStateChanged: (state: PluginsState) => void
    onRailItemsChanged: (items: LeftAppItem[], reloadPluginId?: string) => void
    onPluginToast?: (payload: PluginToastPayload) => void
    onObsTelemetryChanged?: (telemetry: ObsTelemetry | null) => void
  }) {
    this.store = options.store
    this.twitchService = options.twitchService
    this.pluginSandboxPreloadPath = options.pluginSandboxPreloadPath
    this.getMainWindow = options.getMainWindow
    this.onStateChanged = options.onStateChanged
    this.onRailItemsChanged = options.onRailItemsChanged
    this.onPluginToast = options.onPluginToast
    this.onObsTelemetryChanged = options.onObsTelemetryChanged

    const userData = app.getPath('userData')
    this.pluginsDir = join(userData, 'plugins')
    this.pluginDataDir = join(userData, 'plugin-data')
    this.metaPath = join(userData, 'plugins-meta.json')

    if (!existsSync(this.pluginsDir)) mkdirSync(this.pluginsDir, { recursive: true })
    if (!existsSync(this.pluginDataDir)) mkdirSync(this.pluginDataDir, { recursive: true })

    this.meta = this.loadMeta()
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
    for (const f of this.meta.feeds) {
      this.feedCache.set(f.url, {
        url: f.url,
        name: f.name,
        lastSyncedAt: null,
        entries: []
      })
    }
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
        twitchService: this.twitchService,
        commandRegistry: this.commandRegistry,
        hotkeyManager: this.hotkeyManager,
        pluginBus: this.pluginBus,
        getWorkerWindow: (pluginId) => this.workerWindows.get(pluginId),
        getWorkerReadyPromise: (pluginId) => this.workerReady.get(pluginId)?.promise,
        getPanelWebContents: (pluginId) => this.panelWebContents.get(pluginId),
        findPluginWebContents: (pluginId, wcId) => this.findPluginWebContents(pluginId, wcId),
        broadcastBusEvent: (event) => this.broadcastBusEvent(event),
        emitPluginToast: (rec, opts) => this.emitPluginToast(rec, opts),
        pushPluginActivityEvent: (rec, input) => this.pushPluginActivityEvent(rec, input),
        setPluginBadge: (pluginId, badge) => this.setPluginBadge(pluginId, badge),
        registerPaletteCommand: (rec, ownerWcId, cmd) =>
          this.registerPaletteCommand(rec, ownerWcId, cmd),
        unregisterPaletteCommand: (pluginId, commandId) =>
          this.unregisterPaletteCommand(pluginId, commandId),
        appendLog: (pluginId, level, message) => this.appendLog(pluginId, level, message),
        openSetupWindow: (pluginId) => this.openSetupWindow(pluginId),
        pickPluginMedia: (pluginId, options, parentWindow) =>
          this.pickPluginMedia(pluginId, options, parentWindow),
        listPluginMedia: (pluginId) => this.listPluginMedia(pluginId),
        deletePluginMedia: (pluginId, assetId) => this.deletePluginMedia(pluginId, assetId)
      })
    }

    // Start all enabled plugins with background entry scripts
    for (const rec of this.meta.plugins) {
      if (rec.enabled) {
        this.startPluginWorker(rec.id)
      }
    }

    // Sync global hotkey bindings for all installed plugins
    for (const rec of this.meta.plugins) {
      this.syncPluginHotkeys(rec)
    }

    this.syncRailItems()
    void this.refreshFeeds()

    if (this.meta.autoUpdateEnabled) {
      this.updateTimer = setInterval(() => {
        if (this.meta.autoUpdateEnabled) {
          void this.checkUpdates()
        }
      }, AUTO_UPDATE_INTERVAL_MS)
    }
  }

  dispose(): void {
    if (this.updateTimer) {
      clearInterval(this.updateTimer)
      this.updateTimer = null
    }
    for (const [id] of this.workerWindows) {
      this.stopPluginWorker(id)
    }
    for (const rec of this.meta.plugins) {
      this.commandRegistry.clearForPlugin(rec.id)
      this.pluginBus.clearForPlugin(rec.id)
    }
    this.hotkeyManager.dispose()
    this.pluginBadges.clear()
    this.pluginPaletteCommands.clear()
    this.pluginToastTimestamps.clear()
    this.pluginActivityTimestamps.clear()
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
      this.clearPaletteCommandsForWebContents(wc.id)
    })
  }

  getState(): PluginsState {
    const plugins: InstalledPluginView[] = this.meta.plugins.map((rec) => {
      const rt = this.runtimeStatus.get(rec.id) ?? {
        status: rec.enabled && !rec.manifest.entry ? 'running' : 'stopped'
      }
      const secrets = this.store.getPluginSecrets(rec.id)
      const paletteMap = this.pluginPaletteCommands.get(rec.id)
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
        pendingUpdate: this.pendingUpdates.get(rec.id) ?? null,
        badge: this.pluginBadges.get(rec.id) ?? null,
        hotkeyBindings: this.hotkeyManager.getBindings(rec.id),
        paletteCommands: paletteMap
          ? Array.from(paletteMap.values()).map((entry) => entry.command)
          : []
      }
    })

    const feeds: PluginFeed[] = this.meta.feeds.map((f) => {
      const cached = this.feedCache.get(f.url) ?? {
        url: f.url,
        name: f.name,
        lastSyncedAt: null,
        entries: []
      }
      return {
        ...cached,
        builtIn: f.url === DEFAULT_OFFICIAL_FEED.url
      }
    })

    return {
      plugins,
      feeds,
      autoUpdateEnabled: this.meta.autoUpdateEnabled,
      lastUpdateCheckAt: this.lastUpdateCheckAt,
      checkingUpdates: this.checkingUpdates
    }
  }

  private emitState(): void {
    this.onStateChanged(this.getState())
  }

  private syncRailItems(reloadPluginId?: string): void {
    this.onRailItemsChanged(this.getRailPluginItems(), reloadPluginId)
  }

  // --- Twitch Fan-Out & Tier 1 Plugin APIs ---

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
    const entry = this.pluginPaletteCommands.get(pluginId)?.get(commandId)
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

  getObsTelemetry(): ObsTelemetry | null {
    return this.obsTelemetry
  }

  private sanitizeObsTelemetry(raw: unknown): ObsTelemetry | null {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as Record<string, unknown>
    const finiteOrNull = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null
    return {
      connected: Boolean(obj.connected),
      streaming: Boolean(obj.streaming),
      recording: Boolean(obj.recording),
      recordingPaused: Boolean(obj.recordingPaused),
      streamTimecode: typeof obj.streamTimecode === 'string' ? obj.streamTimecode.slice(0, 32) : '',
      recordTimecode: typeof obj.recordTimecode === 'string' ? obj.recordTimecode.slice(0, 32) : '',
      bitrateKbps: finiteOrNull(obj.bitrateKbps),
      fps: finiteOrNull(obj.fps),
      cpuUsage: finiteOrNull(obj.cpuUsage),
      memoryMb: finiteOrNull(obj.memoryMb),
      droppedFrames: finiteOrNull(obj.droppedFrames),
      totalFrames: finiteOrNull(obj.totalFrames),
      renderMissedFrames: finiteOrNull(obj.renderMissedFrames),
      outputSkippedFrames: finiteOrNull(obj.outputSkippedFrames),
      updatedAt: Date.now()
    }
  }

  private broadcastBusEvent(event: PluginBusEvent): void {
    if (event.topic === 'obs:telemetry') {
      const sanitized = this.sanitizeObsTelemetry(event.payload)
      if (sanitized) {
        this.obsTelemetry = sanitized
        this.obsTelemetryPluginId = event.fromPluginId
        this.onObsTelemetryChanged?.(sanitized)
      }
    }
    for (const rec of this.meta.plugins) {
      if (rec.id === event.fromPluginId) continue
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'plugins:bus')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:bus-event', event)
    }
  }

  private emitPluginToast(
    rec: SandboxPluginRecord,
    opts: { level?: 'info' | 'success' | 'warn' | 'error'; title: string; description?: string }
  ): void {
    if (!opts || typeof opts !== 'object') {
      throw new Error('Toast options must be an object.')
    }
    const rawTitle = typeof opts.title === 'string' ? opts.title.trim() : ''
    if (!rawTitle) {
      throw new Error('Toast title is required.')
    }
    const title = rawTitle.slice(0, MAX_TOAST_TITLE_LENGTH)
    const rawDesc = typeof opts.description === 'string' ? opts.description.trim() : ''
    const description = rawDesc ? rawDesc.slice(0, MAX_TOAST_DESCRIPTION_LENGTH) : undefined
    const level: PluginToastPayload['level'] =
      opts.level === 'success' || opts.level === 'warn' || opts.level === 'error'
        ? opts.level
        : 'info'

    const now = Date.now()
    const windowStart = now - TOAST_RATE_LIMIT_WINDOW_MS
    const recent = (this.pluginToastTimestamps.get(rec.id) ?? []).filter((t) => t > windowStart)
    if (recent.length >= TOAST_RATE_LIMIT_MAX) {
      this.pluginToastTimestamps.set(rec.id, recent)
      throw new Error(
        `Toast rate limit exceeded (max ${TOAST_RATE_LIMIT_MAX} toasts per ${TOAST_RATE_LIMIT_WINDOW_MS / 1000}s).`
      )
    }
    recent.push(now)
    this.pluginToastTimestamps.set(rec.id, recent)

    this.onPluginToast?.({
      pluginId: rec.id,
      pluginName: rec.manifest.name,
      level,
      title,
      ...(description ? { description } : {})
    })
  }

  private pushPluginActivityEvent(
    rec: SandboxPluginRecord,
    input: StagehandActivityPushInput
  ): { event: StreamEvent; duplicate: boolean } {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Activity event input must be an object.')
    }
    const rawUser = typeof input.user === 'string' ? input.user.trim() : ''
    if (!rawUser) {
      throw new Error('Activity event user is required.')
    }
    const rawHeadline = typeof input.headline === 'string' ? input.headline.trim() : ''
    if (!rawHeadline) {
      throw new Error('Activity event headline is required.')
    }

    const now = Date.now()
    const windowStart = now - ACTIVITY_PUSH_RATE_LIMIT_WINDOW_MS
    const recent = (this.pluginActivityTimestamps.get(rec.id) ?? []).filter((t) => t > windowStart)
    if (recent.length >= ACTIVITY_PUSH_RATE_LIMIT_MAX) {
      this.pluginActivityTimestamps.set(rec.id, recent)
      throw new Error(
        `Activity push rate limit exceeded (max ${ACTIVITY_PUSH_RATE_LIMIT_MAX} events per ${ACTIVITY_PUSH_RATE_LIMIT_WINDOW_MS / 1000}s).`
      )
    }
    recent.push(now)
    this.pluginActivityTimestamps.set(rec.id, recent)

    const type: 'tip' | 'custom' = input.type === 'tip' ? 'tip' : 'custom'
    const userDisplayName = rawUser.slice(0, 80)
    const userName =
      typeof input.userName === 'string' && input.userName.trim()
        ? input.userName.trim().toLowerCase().slice(0, 80)
        : userDisplayName.toLowerCase()
    const userId =
      typeof input.userId === 'string' && input.userId.trim()
        ? input.userId.trim().slice(0, 80)
        : `plugin:${rec.id}:${userName}`
    const headline = rawHeadline.slice(0, 200)
    const rawMessage = typeof input.message === 'string' ? input.message.trim() : ''
    const message = rawMessage ? rawMessage.slice(0, 500) : undefined
    const rawId = typeof input.id === 'string' ? input.id.trim().slice(0, 128) : ''
    const id = rawId ? `plugin:${rec.id}:${rawId}` : `plugin:${rec.id}:${randomUUID()}`

    const rawTimestamp = typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)
      ? Math.round(input.timestamp)
      : now
    // Clamp timestamp to a sensible range (not absurdly in the future or negative)
    const timestamp = Math.max(0, Math.min(now + 60_000, rawTimestamp))
    const silent = Boolean(input.silent)
    const acknowledged = Boolean(input.acknowledged)

    const rawMeta = input.meta && typeof input.meta === 'object' ? input.meta : {}
    const amount =
      typeof rawMeta.amount === 'number' && Number.isFinite(rawMeta.amount) && rawMeta.amount >= 0
        ? Math.round(rawMeta.amount * 100) / 100
        : undefined
    const currency =
      typeof rawMeta.currency === 'string' && rawMeta.currency.trim()
        ? rawMeta.currency.trim().toUpperCase().slice(0, 12)
        : undefined
    const provider =
      typeof rawMeta.provider === 'string' && rawMeta.provider.trim()
        ? rawMeta.provider.trim().slice(0, 40)
        : undefined
    const source =
      typeof rawMeta.source === 'string' && rawMeta.source.trim()
        ? rawMeta.source.trim().slice(0, 40)
        : rec.manifest.name.slice(0, 40)

    const event: StreamEvent = {
      id,
      type,
      timestamp,
      userId,
      userName,
      userDisplayName,
      headline,
      ...(message ? { message } : {}),
      ...(acknowledged ? { acknowledged: true } : {}),
      meta: {
        ...(amount !== undefined ? { amount } : {}),
        ...(currency ? { currency } : {}),
        ...(provider ? { provider } : {}),
        source,
        sourcePluginId: rec.id,
        ...(rawMeta.isAnonymous === true ? { isAnonymous: true } : {}),
        ...(rawMeta.isTest === true ? { isTest: true } : {}),
        ...(silent ? { silent: true } : {})
      }
    }

    return this.twitchService.pushExternalEvent(event, {
      silent,
      sourcePluginId: rec.id
    })
  }

  private setPluginBadge(pluginId: string, badge: string | null): void {
    let normalized: string | null = null
    if (badge !== null && badge !== undefined) {
      if (typeof badge !== 'string') {
        throw new Error('Badge must be a string or null.')
      }
      const trimmed = badge.trim().slice(0, MAX_BADGE_LENGTH)
      normalized = trimmed || null
    }
    const prev = this.pluginBadges.get(pluginId) ?? null
    if (prev === normalized) return
    if (normalized === null) {
      this.pluginBadges.delete(pluginId)
    } else {
      this.pluginBadges.set(pluginId, normalized)
    }
    this.emitState()
  }

  private registerPaletteCommand(
    rec: SandboxPluginRecord,
    ownerWcId: number,
    cmd: { id: string; label: string; description?: string; keywords?: string }
  ): void {
    if (!cmd || typeof cmd !== 'object') {
      throw new Error('Palette command definition must be an object.')
    }
    const id = typeof cmd.id === 'string' ? cmd.id.trim() : ''
    if (!id || id.length > MAX_PALETTE_ID_LENGTH) {
      throw new Error(`Palette command ID must be 1–${MAX_PALETTE_ID_LENGTH} characters.`)
    }
    const rawLabel = typeof cmd.label === 'string' ? cmd.label.trim() : ''
    if (!rawLabel) {
      throw new Error('Palette command label is required.')
    }
    const label = rawLabel.slice(0, MAX_PALETTE_LABEL_LENGTH)
    const rawDesc = typeof cmd.description === 'string' ? cmd.description.trim() : ''
    const description = rawDesc ? rawDesc.slice(0, MAX_PALETTE_DESCRIPTION_LENGTH) : undefined
    const rawKeywords = typeof cmd.keywords === 'string' ? cmd.keywords.trim() : ''
    const keywords = rawKeywords ? rawKeywords.slice(0, MAX_PALETTE_KEYWORDS_LENGTH) : undefined

    let map = this.pluginPaletteCommands.get(rec.id)
    if (!map) {
      map = new Map()
      this.pluginPaletteCommands.set(rec.id, map)
    }
    if (!map.has(id) && map.size >= MAX_PALETTE_COMMANDS_PER_PLUGIN) {
      throw new Error(
        `Plugin "${rec.manifest.name}" cannot register more than ${MAX_PALETTE_COMMANDS_PER_PLUGIN} palette commands.`
      )
    }

    map.set(id, {
      command: {
        id,
        pluginId: rec.id,
        pluginName: rec.manifest.name,
        label,
        ...(description ? { description } : {}),
        ...(keywords ? { keywords } : {})
      },
      ownerWcId
    })
    this.emitState()
  }

  private unregisterPaletteCommand(pluginId: string, commandId: string): void {
    if (typeof commandId !== 'string') return
    const map = this.pluginPaletteCommands.get(pluginId)
    if (!map) return
    const deleted = map.delete(commandId.trim())
    if (map.size === 0) {
      this.pluginPaletteCommands.delete(pluginId)
    }
    if (deleted) {
      this.emitState()
    }
  }

  private clearPaletteCommandsForWebContents(wcId: number): void {
    let changed = false
    for (const [pluginId, map] of this.pluginPaletteCommands.entries()) {
      for (const [cmdId, entry] of map.entries()) {
        if (entry.ownerWcId === wcId) {
          map.delete(cmdId)
          changed = true
        }
      }
      if (map.size === 0) {
        this.pluginPaletteCommands.delete(pluginId)
      }
    }
    if (changed) {
      this.emitState()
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

  // --- Per-Plugin Media Asset Library ---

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

  // --- Worker Lifecycle ---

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
      this.clearPaletteCommandsForWebContents(wcId)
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
    if (this.obsTelemetryPluginId === pluginId) {
      this.obsTelemetry = null
      this.obsTelemetryPluginId = null
      this.onObsTelemetryChanged?.(null)
    }
    this.pluginBadges.delete(pluginId)
    this.pluginPaletteCommands.delete(pluginId)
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

  openSetupWindow(pluginId: string): ActionResult {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }
    if (!rec.enabled) return { ok: false, error: 'Enable this plugin before opening Setup.' }
    if (!rec.manifest.setupUi) {
      return { ok: false, error: 'This plugin does not provide a dedicated Setup window.' }
    }

    const setupUrl = this.getPluginSetupUrl(pluginId)
    if (!setupUrl) {
      return { ok: false, error: 'This plugin does not provide a valid Setup window.' }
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
      title: `${rec.manifest.name} — Setup`,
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

  // --- Install Previews & Confirmation ---

  async previewFromFeed(input: {
    feedUrl: string
    pluginId: string
  }): Promise<ActionResult<PluginInstallPreview>> {
    const feed = this.feedCache.get(input.feedUrl)
    const entry = feed?.entries.find((e) => e.id === input.pluginId)
    if (!entry) {
      return { ok: false, error: 'Plugin entry not found in feed. Try refreshing feeds.' }
    }

    return this.stageZipPreview(entry.downloadUrl, {
      type: 'feed',
      feedUrl: entry.feedUrl,
      downloadUrl: entry.downloadUrl,
      sha256: entry.sha256
    })
  }

  async previewFromGithub(rawRepo: string): Promise<ActionResult<PluginInstallPreview>> {
    const repo = normalizeGithubRepo(rawRepo)
    if (!repo) {
      return { ok: false, error: 'Enter a GitHub repository like "owner/repo".' }
    }

    try {
      const release = await fetchLatestGithubRelease(repo)
      if (!release) {
        return {
          ok: false,
          error: `No release with a .zip plugin archive found in ${repo}.`
        }
      }
      return this.stageZipPreview(release.downloadUrl, {
        type: 'github',
        repo,
        tag: release.tag,
        downloadUrl: release.downloadUrl
      })
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async previewFromLocalFolder(): Promise<ActionResult<PluginInstallPreview>> {
    const parent = this.getMainWindow()
    const picker = parent
      ? await dialog.showOpenDialog(parent, {
          title: 'Select Plugin Folder (containing plugin.json)',
          properties: ['openDirectory']
        })
      : await dialog.showOpenDialog({
          title: 'Select Plugin Folder (containing plugin.json)',
          properties: ['openDirectory']
        })

    if (picker.canceled || picker.filePaths.length === 0) {
      return { ok: false, error: 'cancelled' }
    }

    const folderPath = picker.filePaths[0]
    const manifestFile = join(folderPath, 'plugin.json')
    if (!existsSync(manifestFile)) {
      return { ok: false, error: 'Selected folder does not contain a plugin.json file.' }
    }

    try {
      const raw = JSON.parse(readFileSync(manifestFile, 'utf-8')) as unknown
      const validated = validatePluginManifest(raw)
      if (!validated.ok) return validated

      const existing = this.meta.plugins.find((p) => p.id === validated.manifest.id)
      const previewId = randomUUID()
      const preview: PluginInstallPreview = {
        previewId,
        manifest: validated.manifest,
        source: { type: 'local', folderPath },
        alreadyInstalledVersion: existing?.manifest.version,
        newPermissions: existing
          ? diffPermissions(existing.grantedPermissions, validated.manifest.permissions)
          : validated.manifest.permissions
      }
      this.stagedPreviews.set(previewId, { preview })
      return { ok: true, data: preview }
    } catch (err) {
      return {
        ok: false,
        error: `Could not read plugin.json: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  private async stageZipPreview(
    downloadUrl: string,
    source: PluginSource
  ): Promise<ActionResult<PluginInstallPreview>> {
    try {
      const buf = await downloadBuffer(downloadUrl)
      if (source.type === 'feed' && source.sha256) {
        const actual = sha256Hex(buf)
        if (actual.toLowerCase() !== source.sha256.toLowerCase()) {
          return {
            ok: false,
            error: `SHA-256 checksum mismatch for ${downloadUrl}.`
          }
        }
      }

      const inspected = inspectPluginZip(buf)
      if (!inspected.ok) return inspected

      const existing = this.meta.plugins.find((p) => p.id === inspected.manifest.id)
      const previewId = randomUUID()
      const preview: PluginInstallPreview = {
        previewId,
        manifest: inspected.manifest,
        source,
        alreadyInstalledVersion: existing?.manifest.version,
        newPermissions: existing
          ? diffPermissions(existing.grantedPermissions, inspected.manifest.permissions)
          : inspected.manifest.permissions,
        sha256: inspected.sha256
      }

      this.stagedPreviews.set(previewId, {
        preview,
        zipBuffer: buf,
        rootPrefix: inspected.rootPrefix
      })
      return { ok: true, data: preview }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async confirmInstall(previewId: string): Promise<ActionResult<PluginsState>> {
    const staged = this.stagedPreviews.get(previewId)
    if (!staged) {
      return { ok: false, error: 'Install preview expired. Please try again.' }
    }
    this.stagedPreviews.delete(previewId)

    const { manifest, source } = staged.preview
    try {
      if (source.type !== 'local') {
        if (!staged.zipBuffer) {
          return { ok: false, error: 'Missing downloaded plugin archive.' }
        }
        const destDir = join(this.pluginsDir, manifest.id)
        this.stopPluginWorker(manifest.id)
        extractPluginZipSafe(staged.zipBuffer, staged.rootPrefix ?? '', destDir)
      }

      const now = Date.now()
      const existingIdx = this.meta.plugins.findIndex((p) => p.id === manifest.id)
      const prevSettings =
        existingIdx !== -1 ? this.meta.plugins[existingIdx].settingsValues : {}
      const prevHotkeyOverrides =
        existingIdx !== -1 ? this.meta.plugins[existingIdx].hotkeyOverrides : undefined

      const record: PersistedPluginRecord = {
        id: manifest.id,
        manifest,
        source,
        enabled: true,
        grantedPermissions: [...manifest.permissions],
        installedAt: existingIdx !== -1 ? this.meta.plugins[existingIdx].installedAt : now,
        updatedAt: now,
        settingsValues: prevSettings,
        ...(prevHotkeyOverrides ? { hotkeyOverrides: prevHotkeyOverrides } : {})
      }

      if (existingIdx !== -1) {
        this.meta.plugins[existingIdx] = record
      } else {
        this.meta.plugins.push(record)
      }

      this.pendingUpdates.delete(manifest.id)
      this.stagedUpdateZips.delete(manifest.id)
      this.saveMeta()

      this.startPluginWorker(manifest.id)
      this.syncPluginHotkeys(record)
      this.syncRailItems(manifest.ui || manifest.setupUi ? manifest.id : undefined)
      this.refreshOpenSetupWindow(manifest.id)
      this.emitState()
      return { ok: true, data: this.getState() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  cancelPreview(previewId: string): void {
    this.stagedPreviews.delete(previewId)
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
    this.pendingUpdates.delete(pluginId)
    this.stagedUpdateZips.delete(pluginId)
    this.pluginToastTimestamps.delete(pluginId)
    this.pluginActivityTimestamps.delete(pluginId)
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

    rec.settingsValues = { ...rec.settingsValues, ...input.values }
    this.saveMeta()

    if (input.secrets) {
      for (const [k, v] of Object.entries(input.secrets)) {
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

  // --- Feeds & Auto-Updater ---

  async addFeed(rawInput: string): Promise<ActionResult<PluginsState>> {
    const trimmed = rawInput.trim()
    if (!trimmed) {
      return { ok: false, error: 'Enter a GitHub repo (owner/repo) or an https:// plugins.json URL.' }
    }

    let url = trimmed
    let defaultName: string | undefined

    // Allow adding a public GitHub repo directly ("owner/repo" or "https://github.com/owner/repo")
    const ghRepo = normalizeGithubRepo(trimmed)
    if (ghRepo && !trimmed.toLowerCase().endsWith('.json')) {
      defaultName = ghRepo
      const mainUrl = `https://raw.githubusercontent.com/${ghRepo}/main/plugins.json`
      const masterUrl = `https://raw.githubusercontent.com/${ghRepo}/master/plugins.json`
      const probeMain = await probeFeedUrl(mainUrl)
      if (probeMain) {
        url = mainUrl
      } else {
        const probeMaster = await probeFeedUrl(masterUrl)
        url = probeMaster ? masterUrl : mainUrl
      }
    } else {
      try {
        await assertSafeRemoteHttpsUrl(url)
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Enter a GitHub repo like "owner/stagehand-plugins" or an https:// plugins.json URL.'
        }
      }
    }

    if (!this.meta.feeds.some((f) => f.url === url)) {
      this.meta.feeds.push({ url, name: defaultName })
      this.saveMeta()
    }
    const res = await this.syncSingleFeed(url)
    this.emitState()
    if (!res.ok) return { ok: false, error: res.error, data: this.getState() }
    return { ok: true, data: this.getState() }
  }

  removeFeed(url: string): PluginsState {
    if (url === DEFAULT_OFFICIAL_FEED.url) {
      return this.getState()
    }
    this.meta.feeds = this.meta.feeds.filter((f) => f.url !== url)
    this.feedCache.delete(url)
    this.saveMeta()
    this.emitState()
    return this.getState()
  }

  async refreshFeeds(): Promise<ActionResult<PluginsState>> {
    await Promise.allSettled(this.meta.feeds.map((f) => this.syncSingleFeed(f.url)))
    this.emitState()
    return { ok: true, data: this.getState() }
  }

  setAutoUpdate(enabled: boolean): PluginsState {
    this.meta.autoUpdateEnabled = enabled
    this.saveMeta()
    if (this.updateTimer) {
      clearInterval(this.updateTimer)
      this.updateTimer = null
    }
    if (enabled) {
      this.updateTimer = setInterval(() => {
        if (this.meta.autoUpdateEnabled) void this.checkUpdates()
      }, AUTO_UPDATE_INTERVAL_MS)
    }
    this.emitState()
    return this.getState()
  }

  async checkUpdates(): Promise<ActionResult<PluginsState>> {
    if (this.checkingUpdates) return { ok: true, data: this.getState() }
    this.checkingUpdates = true
    this.emitState()

    try {
      await this.refreshFeeds()

      for (const rec of this.meta.plugins) {
        if (rec.source.type === 'local') continue
        await this.checkSinglePluginUpdate(rec)
      }

      this.lastUpdateCheckAt = Date.now()
      return { ok: true, data: this.getState() }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        data: this.getState()
      }
    } finally {
      this.checkingUpdates = false
      this.emitState()
    }
  }

  async approveUpdate(pluginId: string): Promise<ActionResult<PluginsState>> {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    const pending = this.pendingUpdates.get(pluginId)
    if (!rec || !pending) {
      return { ok: false, error: 'No pending update for this plugin.' }
    }

    try {
      let staged = this.stagedUpdateZips.get(pluginId)
      if (!staged) {
        const buf = await downloadBuffer(pending.downloadUrl)
        if (pending.sha256 && sha256Hex(buf).toLowerCase() !== pending.sha256.toLowerCase()) {
          return { ok: false, error: 'SHA-256 verification failed for update archive.' }
        }
        const inspected = inspectPluginZip(buf)
        if (!inspected.ok) return inspected
        staged = { zipBuffer: buf, rootPrefix: inspected.rootPrefix }
      }

      this.applyExtractedUpdate(
        rec,
        pending.manifest,
        staged.zipBuffer,
        staged.rootPrefix,
        pending.downloadUrl,
        pending.sha256
      )
      return { ok: true, data: this.getState() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private async syncSingleFeed(url: string): Promise<{ ok: boolean; error?: string }> {
    const result = await fetchSingleFeed(url)
    if (result.ok) {
      const feedRec = this.meta.feeds.find((f) => f.url === url)
      if (feedRec && result.name) {
        feedRec.name = result.name
        this.saveMeta()
      }
      this.feedCache.set(url, {
        url,
        name: result.name ?? feedRec?.name,
        lastSyncedAt: Date.now(),
        entries: result.entries
      })
      return { ok: true }
    }

    const prev = this.feedCache.get(url)
    this.feedCache.set(url, {
      url,
      name: prev?.name,
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      error: result.error,
      entries: prev?.entries ?? []
    })
    return { ok: false, error: result.error }
  }

  private async checkSinglePluginUpdate(rec: PersistedPluginRecord): Promise<void> {
    try {
      let candidateVersion: string | null = null
      let downloadUrl: string | null = null
      let expectedSha256: string | undefined

      if (rec.source.type === 'feed') {
        const feed = this.feedCache.get(rec.source.feedUrl)
        const entry = feed?.entries.find((e) => e.id === rec.id)
        if (entry && entry.version !== rec.manifest.version) {
          candidateVersion = entry.version
          downloadUrl = entry.downloadUrl
          expectedSha256 = entry.sha256
        }
      } else if (rec.source.type === 'github') {
        const latest = await fetchLatestGithubRelease(rec.source.repo)
        if (latest && latest.tag && latest.tag !== rec.source.tag) {
          candidateVersion = latest.tag.replace(/^v/, '')
          downloadUrl = latest.downloadUrl
        }
      }

      if (!candidateVersion || !downloadUrl) return

      const buf = await downloadBuffer(downloadUrl)
      if (expectedSha256 && sha256Hex(buf).toLowerCase() !== expectedSha256.toLowerCase()) {
        this.appendLog(rec.id, 'error', `Skipped update v${candidateVersion}: SHA-256 mismatch.`)
        return
      }

      const inspected = inspectPluginZip(buf)
      if (!inspected.ok) {
        this.appendLog(rec.id, 'error', `Skipped update: ${inspected.error}`)
        return
      }
      if (inspected.manifest.id !== rec.id) {
        this.appendLog(rec.id, 'error', 'Skipped update: plugin ID mismatch.')
        return
      }
      if (inspected.manifest.version === rec.manifest.version) return

      const newPermissions = diffPermissions(rec.grantedPermissions, inspected.manifest.permissions)

      // Auto-update silently ONLY for SHA-256-pinned feed entries when no new permissions are requested.
      // GitHub releases and unpinned feed entries always require explicit user approval.
      const canAutoUpdate =
        this.meta.autoUpdateEnabled &&
        rec.source.type === 'feed' &&
        Boolean(expectedSha256) &&
        newPermissions.length === 0

      if (canAutoUpdate) {
        this.applyExtractedUpdate(
          rec,
          inspected.manifest,
          buf,
          inspected.rootPrefix,
          downloadUrl,
          inspected.sha256
        )
        this.appendLog(rec.id, 'info', `Auto-updated to v${inspected.manifest.version}`)
      } else {
        this.stagedUpdateZips.set(rec.id, { zipBuffer: buf, rootPrefix: inspected.rootPrefix })
        this.pendingUpdates.set(rec.id, {
          version: inspected.manifest.version,
          downloadUrl,
          sha256: inspected.sha256,
          newPermissions,
          manifest: inspected.manifest,
          detectedAt: Date.now()
        })
      }
    } catch (err) {
      this.appendLog(
        rec.id,
        'warn',
        `Update check failed: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private applyExtractedUpdate(
    rec: PersistedPluginRecord,
    nextManifest: PluginManifest,
    zipBuffer: Buffer,
    rootPrefix: string,
    downloadUrl: string,
    sha256?: string
  ): void {
    const destDir = join(this.pluginsDir, rec.id)
    this.stopPluginWorker(rec.id)
    extractPluginZipSafe(zipBuffer, rootPrefix, destDir)

    rec.manifest = nextManifest
    rec.grantedPermissions = [...nextManifest.permissions]
    rec.updatedAt = Date.now()
    if (rec.source.type === 'feed') {
      rec.source = { ...rec.source, downloadUrl, sha256 }
    } else if (rec.source.type === 'github') {
      rec.source = { ...rec.source, tag: `v${nextManifest.version}`, downloadUrl, sha256 }
    }

    this.pendingUpdates.delete(rec.id)
    this.stagedUpdateZips.delete(rec.id)
    this.saveMeta()

    if (rec.enabled) {
      void session.fromPartition(this.ensurePartitionLocked(rec.id)).clearCache()
      this.startPluginWorker(rec.id)
      this.syncRailItems(nextManifest.ui || nextManifest.setupUi ? rec.id : undefined)
      this.refreshOpenSetupWindow(rec.id)
    } else {
      this.closeSetupWindow(rec.id)
      this.syncRailItems()
    }
    this.syncPluginHotkeys(rec)
    this.emitState()
  }

  // --- Caller & Persistence Helpers ---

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

  private appendLog(pluginId: string, level: 'info' | 'warn' | 'error', message: string): void {
    const list = this.logs.get(pluginId) ?? []
    const entry: PluginLogEntry = {
      timestamp: Date.now(),
      level,
      message: message.slice(0, 600)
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
      writeFileSync(this.metaPath, JSON.stringify(this.meta, null, 2), 'utf-8')
    } catch (err) {
      console.error('[PluginManager] Failed to save plugins-meta.json:', err)
    }
  }
}
