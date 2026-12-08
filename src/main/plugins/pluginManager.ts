import { randomUUID } from 'crypto'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  type WebContents
} from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type {
  ActionResult,
  AnnouncementColor,
  ChatMessage,
  LeftAppItem,
  StreamEvent
} from '@shared/types'
import type {
  InstalledPluginView,
  PendingPluginUpdate,
  PluginFeed,
  PluginFeedEntry,
  PluginHttpRequestInit,
  PluginHttpResponse,
  PluginInstallPreview,
  PluginLogEntry,
  PluginManifest,
  PluginPermission,
  PluginRuntimeStatus,
  PluginSource,
  PluginsState
} from '@shared/plugin-types'
import { normalizeAppIcon, type AppStore } from '../store'
import { PluginOverlayServer } from './overlayServer'
import { PluginSocketManager } from './pluginSockets'
import type { TwitchService } from '../twitch/twitchService'
import {
  diffPermissions,
  extractPluginZipSafe,
  hasPermission,
  inspectPluginZip,
  isUrlAllowedByPermissions,
  resolveSecretPlaceholders,
  sha256Hex,
  validatePluginManifest
} from './permissions'
import {
  PLUGIN_SCHEME,
  registerPluginProtocolHandler,
  registerPluginProtocolOnSession,
  type PluginProtocolResolver
} from './protocol'

interface PersistedPluginRecord {
  id: string
  manifest: PluginManifest
  source: PluginSource
  enabled: boolean
  grantedPermissions: PluginPermission[]
  installedAt: number
  updatedAt: number
  settingsValues: Record<string, string | number | boolean>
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

interface PendingRpc {
  resolve: (res: ActionResult<unknown>) => void
  timer: ReturnType<typeof setTimeout>
}

const MAX_LOGS_PER_PLUGIN = 80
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
  private pendingRpcs = new Map<string, PendingRpc>()
  private socketManager = new PluginSocketManager()
  private overlayServer: PluginOverlayServer

  private lastUpdateCheckAt: number | null = null
  private checkingUpdates = false
  private updateTimer: ReturnType<typeof setInterval> | null = null
  private ipcRegistered = false

  constructor(options: {
    store: AppStore
    twitchService: TwitchService
    pluginSandboxPreloadPath: string
    getMainWindow: () => BrowserWindow | null
    onStateChanged: (state: PluginsState) => void
    onRailItemsChanged: (items: LeftAppItem[], reloadPluginId?: string) => void
  }) {
    this.store = options.store
    this.twitchService = options.twitchService
    this.pluginSandboxPreloadPath = options.pluginSandboxPreloadPath
    this.getMainWindow = options.getMainWindow
    this.onStateChanged = options.onStateChanged
    this.onRailItemsChanged = options.onRailItemsChanged

    const userData = app.getPath('userData')
    this.pluginsDir = join(userData, 'plugins')
    this.pluginDataDir = join(userData, 'plugin-data')
    this.metaPath = join(userData, 'plugins-meta.json')

    if (!existsSync(this.pluginsDir)) mkdirSync(this.pluginsDir, { recursive: true })
    if (!existsSync(this.pluginDataDir)) mkdirSync(this.pluginDataDir, { recursive: true })

    this.meta = this.loadMeta()
    this.overlayServer = new PluginOverlayServer({
      getOverlayPluginDir: (pluginId) => {
        const rec = this.meta.plugins.find((p) => p.id === pluginId)
        if (!rec || !rec.enabled || !hasPermission(rec.grantedPermissions, 'overlay')) {
          return null
        }
        return this.getPluginDirectory(rec.id)
      }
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
      }
    }
  }

  start(): void {
    registerPluginProtocolHandler(this.getProtocolResolver())

    this.registerSandboxIpc()

    // Start all enabled plugins with background entry scripts
    for (const rec of this.meta.plugins) {
      if (rec.enabled) {
        this.startPluginWorker(rec.id)
      }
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
    for (const [id] of this.setupWindows) {
      this.closeSetupWindow(id)
    }
    for (const [, pending] of this.pendingRpcs) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: 'Application shutting down' })
    }
    this.pendingRpcs.clear()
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
      if (
        url.startsWith(allowedPrefix) ||
        url.startsWith('data:') ||
        url.startsWith('blob:')
      ) {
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
        pendingUpdate: this.pendingUpdates.get(rec.id) ?? null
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

  // --- Twitch Fan-Out to Sandboxed Plugins ---

  dispatchTwitchEvent(event: StreamEvent): void {
    for (const rec of this.meta.plugins) {
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:events:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:twitch-event', event)
    }
  }

  dispatchTwitchChat(message: ChatMessage): void {
    for (const rec of this.meta.plugins) {
      if (!rec.enabled || !hasPermission(rec.grantedPermissions, 'twitch:chat:read')) continue
      this.sendToPluginTargets(rec.id, 'stagehand-plugin:twitch-chat', message)
    }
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

  private closeSetupWindow(pluginId: string): void {
    const win = this.setupWindows.get(pluginId)
    if (!win) return
    this.setupWindows.delete(pluginId)
    if (!win.isDestroyed()) {
      win.close()
    }
  }

  openSetupWindow(pluginId: string): ActionResult {
    const rec = this.meta.plugins.find((p) => p.id === pluginId)
    if (!rec) return { ok: false, error: 'Plugin not found.' }
    if (!rec.enabled) return { ok: false, error: 'Enable this plugin before opening Setup.' }
    if (!rec.manifest.setupUi) {
      return { ok: false, error: 'This plugin does not provide a dedicated Setup window.' }
    }

    const existing = this.setupWindows.get(pluginId)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.focus()
      return { ok: true }
    }

    const partition = this.ensurePartitionLocked(pluginId)
    const setupPath = rec.manifest.setupUi.replace(/^\/+/, '')
    const win = new BrowserWindow({
      width: 960,
      height: 680,
      minWidth: 700,
      minHeight: 480,
      title: `${rec.manifest.name} — Setup`,
      backgroundColor: '#0c0c0b',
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

    void win.loadURL(`${PLUGIN_SCHEME}://${pluginId}/${setupPath}?v=${Date.now()}`)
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
    const repo = this.normalizeGithubRepo(rawRepo)
    if (!repo) {
      return { ok: false, error: 'Enter a GitHub repository like "owner/repo".' }
    }

    try {
      const release = await this.fetchLatestGithubRelease(repo)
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
      const buf = await this.downloadBuffer(downloadUrl)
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

      const record: PersistedPluginRecord = {
        id: manifest.id,
        manifest,
        source,
        enabled: true,
        grantedPermissions: [...manifest.permissions],
        installedAt: existingIdx !== -1 ? this.meta.plugins[existingIdx].installedAt : now,
        updatedAt: now,
        settingsValues: prevSettings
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
      this.syncRailItems(manifest.ui ? manifest.id : undefined)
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
      this.syncRailItems(rec.manifest.ui ? pluginId : undefined)
      const setupWin = this.setupWindows.get(pluginId)
      if (setupWin && !setupWin.isDestroyed()) {
        if (rec.manifest.setupUi) {
          const setupPath = rec.manifest.setupUi.replace(/^\/+/, '')
          void setupWin.loadURL(`${PLUGIN_SCHEME}://${pluginId}/${setupPath}?v=${Date.now()}`)
        } else {
          this.closeSetupWindow(pluginId)
        }
      }
    }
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
      return { ok: false, error: 'Enter a GitHub repo (owner/repo) or a plugins.json URL.' }
    }

    let url = trimmed
    let defaultName: string | undefined

    // Allow adding a public GitHub repo directly ("owner/repo" or "https://github.com/owner/repo")
    const ghRepo = this.normalizeGithubRepo(trimmed)
    if (ghRepo && !trimmed.toLowerCase().endsWith('.json')) {
      defaultName = ghRepo
      const mainUrl = `https://raw.githubusercontent.com/${ghRepo}/main/plugins.json`
      const masterUrl = `https://raw.githubusercontent.com/${ghRepo}/master/plugins.json`
      const probeMain = await this.probeFeedUrl(mainUrl)
      if (probeMain) {
        url = mainUrl
      } else {
        const probeMaster = await this.probeFeedUrl(masterUrl)
        url = probeMaster ? masterUrl : mainUrl
      }
    } else {
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return { ok: false, error: 'Feed URL must use https:// or http://' }
        }
      } catch {
        return {
          ok: false,
          error: 'Enter a GitHub repo like "owner/stagehand-plugins" or a plugins.json URL.'
        }
      }
    }

    if (!this.meta.feeds.some((f) => f.url === url)) {
      this.meta.feeds.push({ url, name: defaultName })
      this.saveMeta()
    }
    const res = await this.fetchSingleFeed(url)
    this.emitState()
    if (!res.ok) return { ok: false, error: res.error, data: this.getState() }
    return { ok: true, data: this.getState() }
  }

  private async probeFeedUrl(url: string): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      const res = await fetch(url, { method: 'HEAD', signal: controller.signal })
      clearTimeout(timer)
      return res.ok
    } catch {
      return false
    }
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
    await Promise.allSettled(this.meta.feeds.map((f) => this.fetchSingleFeed(f.url)))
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
      return { ok: false, error: err instanceof Error ? err.message : String(err), data: this.getState() }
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
        const buf = await this.downloadBuffer(pending.downloadUrl)
        if (pending.sha256 && sha256Hex(buf).toLowerCase() !== pending.sha256.toLowerCase()) {
          return { ok: false, error: 'SHA-256 verification failed for update archive.' }
        }
        const inspected = inspectPluginZip(buf)
        if (!inspected.ok) return inspected
        staged = { zipBuffer: buf, rootPrefix: inspected.rootPrefix }
      }

      this.applyExtractedUpdate(rec, pending.manifest, staged.zipBuffer, staged.rootPrefix, pending.downloadUrl, pending.sha256)
      return { ok: true, data: this.getState() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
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
        const latest = await this.fetchLatestGithubRelease(rec.source.repo)
        if (latest && latest.tag && latest.tag !== rec.source.tag) {
          candidateVersion = latest.tag.replace(/^v/, '')
          downloadUrl = latest.downloadUrl
        }
      }

      if (!candidateVersion || !downloadUrl) return

      const buf = await this.downloadBuffer(downloadUrl)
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

      // Auto-update silently ONLY when autoUpdateEnabled AND no new permissions are requested!
      if (this.meta.autoUpdateEnabled && newPermissions.length === 0) {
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
      this.syncRailItems(nextManifest.ui ? rec.id : undefined)
    }
    this.emitState()
  }

  /**
   * `raw.githubusercontent.com` is fronted by Fastly with a ~5-minute cache.
   * For GitHub raw URLs, prefer the GitHub Contents API (`application/vnd.github.raw+json`)
   * which reflects new commits immediately, falling back to the raw URL on rate-limit/error.
   */
  private async fetchFeedJsonText(url: string, signal: AbortSignal): Promise<string> {
    const rawMatch =
      /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i.exec(url)
    if (rawMatch) {
      const [, owner, repo, ref, filePath] = rawMatch
      try {
        const apiRes = await fetch(
          `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}?ref=${encodeURIComponent(ref)}`,
          {
            cache: 'no-store',
            signal,
            headers: {
              Accept: 'application/vnd.github.raw+json',
              'User-Agent': 'Stagehand-PluginHost'
            }
          }
        )
        if (apiRes.ok) {
          return await apiRes.text()
        }
      } catch {
        // Fall through to direct raw URL
      }
    }

    const bustUrl = `${url}${url.includes('?') ? '&' : '?'}_t=${Date.now()}`
    const res = await fetch(bustUrl, {
      cache: 'no-store',
      signal,
      headers: { 'Cache-Control': 'no-cache' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  }

  private async fetchSingleFeed(url: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 10_000)
      const text = await this.fetchFeedJsonText(url, controller.signal)
      clearTimeout(timer)

      const json = JSON.parse(text) as {
        name?: string
        plugins?: Array<Record<string, unknown>>
      }
      if (!Array.isArray(json.plugins)) {
        throw new Error('Feed JSON must contain a "plugins" array.')
      }

      const entries: PluginFeedEntry[] = []
      for (const item of json.plugins) {
        if (!item || typeof item !== 'object') continue
        const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : ''
        const name = typeof item.name === 'string' ? item.name.trim() : ''
        const version = typeof item.version === 'string' ? item.version.trim() : ''
        const downloadUrl = typeof item.downloadUrl === 'string' ? item.downloadUrl.trim() : ''
        if (!id || !name || !version || !downloadUrl) continue
        entries.push({
          id,
          name,
          version,
          description: typeof item.description === 'string' ? item.description : undefined,
          author: typeof item.author === 'string' ? item.author : undefined,
          icon: item.icon ? normalizeAppIcon(item.icon) : undefined,
          bannerUrl:
            typeof item.bannerUrl === 'string' && /^https:\/\//i.test(item.bannerUrl.trim())
              ? item.bannerUrl.trim()
              : undefined,
          screenshots: Array.isArray(item.screenshots)
            ? item.screenshots
                .filter((s): s is string => typeof s === 'string' && /^https:\/\//i.test(s.trim()))
                .map((s) => s.trim())
                .slice(0, 6)
            : undefined,
          changelog:
            typeof item.changelog === 'string' && item.changelog.trim()
              ? item.changelog.trim()
              : undefined,
          tags: Array.isArray(item.tags)
            ? item.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 6)
            : undefined,
          permissions: Array.isArray(item.permissions)
            ? (item.permissions.filter((p): p is PluginPermission => typeof p === 'string') as PluginPermission[])
            : undefined,
          downloadUrl,
          sha256: typeof item.sha256 === 'string' ? item.sha256 : undefined,
          feedUrl: url
        })
      }

      const feedRec = this.meta.feeds.find((f) => f.url === url)
      if (feedRec && typeof json.name === 'string') {
        feedRec.name = json.name
        this.saveMeta()
      }

      this.feedCache.set(url, {
        url,
        name: typeof json.name === 'string' ? json.name : feedRec?.name,
        lastSyncedAt: Date.now(),
        entries
      })
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const prev = this.feedCache.get(url)
      this.feedCache.set(url, {
        url,
        name: prev?.name,
        lastSyncedAt: prev?.lastSyncedAt ?? null,
        error: msg,
        entries: prev?.entries ?? []
      })
      return { ok: false, error: msg }
    }
  }

  private normalizeGithubRepo(raw: string): string | null {
    const trimmed = raw.trim().replace(/\.git$/i, '').replace(/\/+$/, '')
    const urlMatch = /^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/i.exec(trimmed)
    if (urlMatch) return urlMatch[1]
    if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(trimmed)) return trimmed
    return null
  }

  private async fetchLatestGithubRelease(
    repo: string
  ): Promise<{ tag: string; downloadUrl: string } | null> {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Stagehand-PluginHost'
      }
    })
    if (!res.ok) {
      throw new Error(`GitHub release lookup failed (${res.status})`)
    }
    const json = (await res.json()) as {
      tag_name?: string
      assets?: Array<{ name?: string; browser_download_url?: string }>
    }
    const zipAsset = json.assets?.find(
      (a) => a.name?.toLowerCase().endsWith('.zip') && a.browser_download_url
    )
    if (!zipAsset?.browser_download_url) return null
    return {
      tag: json.tag_name ?? '',
      downloadUrl: zipAsset.browser_download_url
    }
  }

  private async downloadBuffer(url: string): Promise<Buffer> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Stagehand-PluginHost' }
    })
    clearTimeout(timer)
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`)
    const arrayBuf = await res.arrayBuffer()
    if (arrayBuf.byteLength > 25 * 1024 * 1024) {
      throw new Error('Plugin archive exceeds 25 MB safety limit.')
    }
    return Buffer.from(arrayBuf)
  }

  // --- Sandboxed Plugin IPC Gatekeeper (Enforced by sender WebContents ID!) ---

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

  private registerSandboxIpc(): void {
    if (this.ipcRegistered) return
    this.ipcRegistered = true

    ipcMain.handle('stagehand-plugin:get-info', (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      return {
        id: rec.id,
        name: rec.manifest.name,
        version: rec.manifest.version,
        permissions: rec.grantedPermissions
      }
    })

    ipcMain.handle(
      'stagehand-plugin:http-fetch',
      async (evt, url: string, init?: PluginHttpRequestInit): Promise<PluginHttpResponse> => {
        const rec = this.requireCaller(evt.sender.id)
        const check = isUrlAllowedByPermissions(url, rec.grantedPermissions)
        if (!check.allowed) {
          this.appendLog(rec.id, 'warn', `Blocked HTTP request to ${url}: ${check.reason}`)
          throw new Error(check.reason ?? 'Network permission denied.')
        }

        const pluginSecrets = this.store.getPluginSecrets(rec.id)
        const resolvedHeaders = resolveSecretPlaceholders(
          init?.headers,
          (key) => pluginSecrets[key]
        )
        if (resolvedHeaders.missingKey) {
          throw new Error(
            `Plugin secret "${resolvedHeaders.missingKey}" is not configured in plugin settings.`
          )
        }

        const timeoutMs = Math.min(Math.max(init?.timeoutMs ?? 15_000, 1000), 30_000)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const res = await fetch(url, {
            method: init?.method ?? 'GET',
            headers: resolvedHeaders.headers,
            body: init?.body,
            signal: controller.signal
          })
          const bodyText = await res.text()
          const outHeaders: Record<string, string> = {}
          res.headers.forEach((v, k) => {
            outHeaders[k] = v
          })
          return {
            ok: res.ok,
            status: res.status,
            statusText: res.statusText,
            headers: outHeaders,
            bodyText
          }
        } finally {
          clearTimeout(timer)
        }
      }
    )

    // Permission-gated WebSockets (for OBS Studio WebSocket v5, local bridges, etc.)
    ipcMain.handle('stagehand-plugin:ws-connect', (evt, url: string) => {
      const rec = this.requireCaller(evt.sender.id)
      return this.socketManager.connect(rec.id, evt.sender, url, rec.grantedPermissions)
    })

    ipcMain.handle('stagehand-plugin:ws-send', (evt, socketId: string, data: string) => {
      const rec = this.requireCaller(evt.sender.id)
      this.socketManager.send(rec.id, socketId, data)
    })

    ipcMain.handle('stagehand-plugin:ws-close', (evt, socketId: string) => {
      const rec = this.requireCaller(evt.sender.id)
      this.socketManager.close(rec.id, socketId)
    })

    // Guarded Twitch APIs
    ipcMain.handle('stagehand-plugin:twitch-get-stream-info', (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:stream:read')) {
        throw new Error('Missing permission: twitch:stream:read')
      }
      return this.twitchService.getStreamInfo()
    })

    ipcMain.handle('stagehand-plugin:twitch-get-rewards', (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:events:read')) {
        throw new Error('Missing permission: twitch:events:read')
      }
      return this.twitchService.getChannelPointRewards()
    })

    ipcMain.handle(
      'stagehand-plugin:twitch-send-chat',
      (evt, message: string, replyParentMessageId?: string) => {
        const rec = this.requireCaller(evt.sender.id)
        if (!hasPermission(rec.grantedPermissions, 'twitch:chat:send')) {
          throw new Error('Missing permission: twitch:chat:send')
        }
        return this.twitchService.sendChatMessage(message, replyParentMessageId)
      }
    )

    ipcMain.handle(
      'stagehand-plugin:twitch-send-announcement',
      (evt, message: string, color?: AnnouncementColor) => {
        const rec = this.requireCaller(evt.sender.id)
        if (!hasPermission(rec.grantedPermissions, 'twitch:chat:send')) {
          throw new Error('Missing permission: twitch:chat:send')
        }
        return this.twitchService.sendAnnouncement(message, color)
      }
    )

    ipcMain.handle('stagehand-plugin:twitch-create-marker', (evt, description?: string) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
        throw new Error('Missing permission: twitch:stream:write')
      }
      return this.twitchService.createStreamMarker(description)
    })

    ipcMain.handle(
      'stagehand-plugin:twitch-update-stream-info',
      (evt, patch: { title?: string; categoryId?: string; tags?: string[] }) => {
        const rec = this.requireCaller(evt.sender.id)
        if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
          throw new Error('Missing permission: twitch:stream:write')
        }
        return this.twitchService.updateStreamInfo(patch)
      }
    )

    ipcMain.handle(
      'stagehand-plugin:twitch-ban-user',
      (evt, input: { userId: string; durationSeconds?: number; reason?: string }) => {
        const rec = this.requireCaller(evt.sender.id)
        if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
          throw new Error('Missing permission: twitch:mod')
        }
        return this.twitchService.banUser(input)
      }
    )

    ipcMain.handle('stagehand-plugin:twitch-unban-user', (evt, userId: string) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
        throw new Error('Missing permission: twitch:mod')
      }
      return this.twitchService.unbanUser(userId)
    })

    ipcMain.handle('stagehand-plugin:twitch-delete-message', (evt, messageId: string) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
        throw new Error('Missing permission: twitch:mod')
      }
      return this.twitchService.deleteMessage(messageId)
    })

    // Plugin Settings
    ipcMain.handle('stagehand-plugin:settings-get-all', (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      return this.resolveEffectiveSettings(rec)
    })

    ipcMain.handle('stagehand-plugin:settings-get', (evt, key: string) => {
      const rec = this.requireCaller(evt.sender.id)
      return this.resolveEffectiveSettings(rec)[key]
    })

    // Plugin Secrets
    ipcMain.handle('stagehand-plugin:secrets-has', (evt, key: string) => {
      const rec = this.requireCaller(evt.sender.id)
      return Boolean(this.store.getPluginSecrets(rec.id)[key])
    })

    ipcMain.handle('stagehand-plugin:secrets-get', (evt, key: string) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'secrets')) {
        throw new Error('Missing permission: secrets')
      }
      return this.store.getPluginSecrets(rec.id)[key] ?? null
    })

    // Namespaced Plugin KV Storage
    ipcMain.handle('stagehand-plugin:storage-get-all', (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      return this.readPluginStorage(rec.id)
    })

    ipcMain.handle('stagehand-plugin:storage-get', (evt, key: string) => {
      const rec = this.requireCaller(evt.sender.id)
      return this.readPluginStorage(rec.id)[key]
    })

    ipcMain.handle('stagehand-plugin:storage-set', (evt, key: string, value: unknown) => {
      const rec = this.requireCaller(evt.sender.id)
      const data = this.readPluginStorage(rec.id)
      data[key] = value
      this.writePluginStorage(rec.id, data)
    })

    ipcMain.handle('stagehand-plugin:storage-delete', (evt, key: string) => {
      const rec = this.requireCaller(evt.sender.id)
      const data = this.readPluginStorage(rec.id)
      delete data[key]
      this.writePluginStorage(rec.id, data)
    })

    // Local OBS Browser Source Overlay Server (requires `overlay` permission)
    ipcMain.handle('stagehand-plugin:overlay-get-base-url', async (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'overlay')) {
        throw new Error('Missing permission: overlay')
      }
      return this.overlayServer.getBaseUrl(rec.id)
    })

    ipcMain.handle('stagehand-plugin:overlay-set-state', async (evt, state: unknown) => {
      const rec = this.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'overlay')) {
        throw new Error('Missing permission: overlay')
      }
      return this.overlayServer.setState(rec.id, state)
    })

    // Intra-plugin RPC (panel.html -> same plugin's background worker)
    ipcMain.handle(
      'stagehand-plugin:rpc-invoke',
      async (evt, channel: string, payload?: unknown) => {
        const rec = this.requireCaller(evt.sender.id)
        const ready = this.workerReady.get(rec.id)
        if (ready) {
          await Promise.race([
            ready.promise,
            new Promise<void>((resolve) => setTimeout(resolve, 5_000))
          ])
        }
        const worker = this.workerWindows.get(rec.id)
        if (!worker || worker.isDestroyed()) {
          return {
            ok: false,
            error: 'Plugin background worker is not running.'
          }
        }

        const requestId = randomUUID()
        return new Promise<ActionResult<unknown>>((resolve) => {
          const timer = setTimeout(() => {
            this.pendingRpcs.delete(requestId)
            resolve({ ok: false, error: `Plugin RPC "${channel}" timed out.` })
          }, 15_000)
          this.pendingRpcs.set(requestId, { resolve, timer })
          worker.webContents.send('stagehand-plugin:rpc-request', { requestId, channel, payload })
        })
      }
    )

    ipcMain.on(
      'stagehand-plugin:rpc-response',
      (_evt, res: { requestId: string; ok: boolean; data?: unknown; error?: string }) => {
        const pending = this.pendingRpcs.get(res.requestId)
        if (!pending) return
        clearTimeout(pending.timer)
        this.pendingRpcs.delete(res.requestId)
        pending.resolve({ ok: res.ok, data: res.data, error: res.error })
      }
    )

    ipcMain.on('stagehand-plugin:rpc-emit', (evt, channel: string, payload?: unknown) => {
      const identity = this.senderToPlugin.get(evt.sender.id)
      if (!identity) return
      const panels = this.panelWebContents.get(identity.pluginId)
      if (!panels) return
      for (const wc of panels) {
        if (!wc.isDestroyed()) {
          wc.send('stagehand-plugin:rpc-event', { channel, payload })
        }
      }
    })

    ipcMain.on(
      'stagehand-plugin:log',
      (evt, level: 'info' | 'warn' | 'error', message: string) => {
        const identity = this.senderToPlugin.get(evt.sender.id)
        if (!identity) return
        this.appendLog(identity.pluginId, level, String(message ?? ''))
      }
    )

    ipcMain.handle('stagehand-plugin:open-external', (evt, url: string) => {
      this.requireCaller(evt.sender.id)
      if (/^https?:\/\//i.test(url)) {
        return shell.openExternal(url)
      }
      return undefined
    })

    ipcMain.handle('stagehand-plugin:open-setup', (evt) => {
      const rec = this.requireCaller(evt.sender.id)
      return this.openSetupWindow(rec.id)
    })
  }

  // --- Persistence Helpers ---

  private resolveEffectiveSettings(
    rec: PersistedPluginRecord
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

  private readPluginStorage(pluginId: string): Record<string, unknown> {
    const filePath = join(this.pluginDataDir, `${pluginId}.json`)
    try {
      if (!existsSync(filePath)) return {}
      return JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>
    } catch {
      return {}
    }
  }

  private writePluginStorage(pluginId: string, data: Record<string, unknown>): void {
    const filePath = join(this.pluginDataDir, `${pluginId}.json`)
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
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
      const feeds = hasOfficial
        ? rawFeeds
        : [{ ...DEFAULT_OFFICIAL_FEED }, ...rawFeeds]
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
