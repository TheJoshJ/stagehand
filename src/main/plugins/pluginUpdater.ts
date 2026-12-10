import type { ActionResult } from '@shared/types'
import type {
  PendingPluginUpdate,
  PluginFeed,
  PluginManifest,
  PluginsState
} from '@shared/plugin-types'
import { diffPermissions, inspectPluginZip, sha256Hex } from './permissions'
import {
  assertSafeRemoteHttpsUrl,
  downloadBuffer,
  fetchLatestGithubRelease,
  fetchSingleFeed,
  normalizeGithubRepo,
  probeFeedUrl
} from './pluginFeeds'
import type { PersistedPluginRecord } from './pluginInstaller'

export interface PersistedFeedRecord {
  url: string
  name?: string
}

export const DEFAULT_OFFICIAL_FEED: PersistedFeedRecord = {
  url: 'https://raw.githubusercontent.com/TheJoshJ/stagehand-plugins/main/plugins.json',
  name: 'Stagehand Plugins'
}

const AUTO_UPDATE_INTERVAL_MS = 15 * 60_000

export interface PluginUpdaterHost {
  getPlugins: () => PersistedPluginRecord[]
  getFeeds: () => PersistedFeedRecord[]
  setFeeds: (feeds: PersistedFeedRecord[]) => void
  isAutoUpdateEnabled: () => boolean
  setAutoUpdateEnabled: (enabled: boolean) => void
  saveMeta: () => void
  emitState: () => void
  getState: () => PluginsState
  appendLog: (pluginId: string, level: 'info' | 'warn' | 'error', message: string) => void
  applyExtractedUpdate: (
    rec: PersistedPluginRecord,
    nextManifest: PluginManifest,
    zipBuffer: Buffer,
    rootPrefix: string,
    downloadUrl: string,
    sha256?: string
  ) => void
}

export class PluginUpdater {
  private host: PluginUpdaterHost
  private feedCache = new Map<string, PluginFeed>()
  private pendingUpdates = new Map<string, PendingPluginUpdate>()
  private stagedUpdateZips = new Map<string, { zipBuffer: Buffer; rootPrefix: string }>()
  private lastUpdateCheckAt: number | null = null
  private checkingUpdates = false
  private updateTimer: ReturnType<typeof setInterval> | null = null

  constructor(host: PluginUpdaterHost) {
    this.host = host
    for (const f of this.host.getFeeds()) {
      this.feedCache.set(f.url, {
        url: f.url,
        name: f.name,
        lastSyncedAt: null,
        entries: []
      })
    }
  }

  getFeed(url: string): PluginFeed | undefined {
    return this.feedCache.get(url)
  }

  getFeedsView(): PluginFeed[] {
    return this.host.getFeeds().map((f) => {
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
  }

  getPendingUpdate(pluginId: string): PendingPluginUpdate | null {
    return this.pendingUpdates.get(pluginId) ?? null
  }

  getLastUpdateCheckAt(): number | null {
    return this.lastUpdateCheckAt
  }

  isCheckingUpdates(): boolean {
    return this.checkingUpdates
  }

  clearPendingUpdate(pluginId: string): void {
    this.pendingUpdates.delete(pluginId)
    this.stagedUpdateZips.delete(pluginId)
  }

  startAutoUpdateTimer(): void {
    if (this.host.isAutoUpdateEnabled()) {
      this.updateTimer = setInterval(() => {
        if (this.host.isAutoUpdateEnabled()) {
          void this.checkUpdates()
        }
      }, AUTO_UPDATE_INTERVAL_MS)
    }
  }

  stopAutoUpdateTimer(): void {
    if (this.updateTimer) {
      clearInterval(this.updateTimer)
      this.updateTimer = null
    }
  }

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

    const feeds = this.host.getFeeds()
    if (!feeds.some((f) => f.url === url)) {
      feeds.push({ url, name: defaultName })
      this.host.saveMeta()
    }
    const res = await this.syncSingleFeed(url)
    this.host.emitState()
    if (!res.ok) return { ok: false, error: res.error, data: this.host.getState() }
    return { ok: true, data: this.host.getState() }
  }

  removeFeed(url: string): PluginsState {
    if (url === DEFAULT_OFFICIAL_FEED.url) {
      return this.host.getState()
    }
    this.host.setFeeds(this.host.getFeeds().filter((f) => f.url !== url))
    this.feedCache.delete(url)
    this.host.saveMeta()
    this.host.emitState()
    return this.host.getState()
  }

  async refreshFeeds(): Promise<ActionResult<PluginsState>> {
    await Promise.allSettled(this.host.getFeeds().map((f) => this.syncSingleFeed(f.url)))
    this.host.emitState()
    return { ok: true, data: this.host.getState() }
  }

  setAutoUpdate(enabled: boolean): PluginsState {
    this.host.setAutoUpdateEnabled(enabled)
    this.host.saveMeta()
    this.stopAutoUpdateTimer()
    if (enabled) {
      this.updateTimer = setInterval(() => {
        if (this.host.isAutoUpdateEnabled()) void this.checkUpdates()
      }, AUTO_UPDATE_INTERVAL_MS)
    }
    this.host.emitState()
    return this.host.getState()
  }

  async checkUpdates(): Promise<ActionResult<PluginsState>> {
    if (this.checkingUpdates) return { ok: true, data: this.host.getState() }
    this.checkingUpdates = true
    this.host.emitState()

    try {
      await this.refreshFeeds()

      for (const rec of this.host.getPlugins()) {
        if (rec.source.type === 'local') continue
        await this.checkSinglePluginUpdate(rec)
      }

      this.lastUpdateCheckAt = Date.now()
      return { ok: true, data: this.host.getState() }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        data: this.host.getState()
      }
    } finally {
      this.checkingUpdates = false
      this.host.emitState()
    }
  }

  async approveUpdate(pluginId: string): Promise<ActionResult<PluginsState>> {
    const rec = this.host.getPlugins().find((p) => p.id === pluginId)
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

      this.host.applyExtractedUpdate(
        rec,
        pending.manifest,
        staged.zipBuffer,
        staged.rootPrefix,
        pending.downloadUrl,
        pending.sha256
      )
      return { ok: true, data: this.host.getState() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private async syncSingleFeed(url: string): Promise<{ ok: boolean; error?: string }> {
    const result = await fetchSingleFeed(url)
    if (result.ok) {
      const feedRec = this.host.getFeeds().find((f) => f.url === url)
      if (feedRec && result.name) {
        feedRec.name = result.name
        this.host.saveMeta()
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
        this.host.appendLog(
          rec.id,
          'error',
          `Skipped update v${candidateVersion}: SHA-256 mismatch.`
        )
        return
      }

      const inspected = inspectPluginZip(buf)
      if (!inspected.ok) {
        this.host.appendLog(rec.id, 'error', `Skipped update: ${inspected.error}`)
        return
      }
      if (inspected.manifest.id !== rec.id) {
        this.host.appendLog(rec.id, 'error', 'Skipped update: plugin ID mismatch.')
        return
      }
      if (inspected.manifest.version === rec.manifest.version) return

      const newPermissions = diffPermissions(rec.grantedPermissions, inspected.manifest.permissions)

      // Auto-update silently ONLY for SHA-256-pinned feed entries when no new permissions are requested.
      // GitHub releases and unpinned feed entries always require explicit user approval.
      const canAutoUpdate =
        this.host.isAutoUpdateEnabled() &&
        rec.source.type === 'feed' &&
        Boolean(expectedSha256) &&
        newPermissions.length === 0

      if (canAutoUpdate) {
        this.host.applyExtractedUpdate(
          rec,
          inspected.manifest,
          buf,
          inspected.rootPrefix,
          downloadUrl,
          inspected.sha256
        )
        this.host.appendLog(rec.id, 'info', `Auto-updated to v${inspected.manifest.version}`)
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
      this.host.appendLog(
        rec.id,
        'warn',
        `Update check failed: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
}
