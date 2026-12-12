import { randomUUID } from 'crypto'
import { BrowserWindow, dialog, session } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { ActionResult } from '@shared/types'
import type {
  PluginFeed,
  PluginInstallPreview,
  PluginManifest,
  PluginSource,
  PluginsState
} from '@shared/plugin-types'
import {
  diffPermissions,
  extractPluginZipSafe,
  inspectPluginZip,
  sha256Hex,
  validatePluginManifest
} from './permissions'
import { downloadBuffer, fetchLatestGithubRelease, normalizeGithubRepo } from './pluginFeeds'
import type { SandboxPluginRecord } from './pluginSandboxIpc'

export interface PersistedPluginRecord extends SandboxPluginRecord {
  source: PluginSource
  installedAt: number
  updatedAt: number
  hotkeyOverrides?: Record<string, string | null>
}

interface StagedPreview {
  preview: PluginInstallPreview
  createdAt: number
  zipBuffer?: Buffer
  rootPrefix?: string
}

export interface PluginInstallerHost {
  pluginsDir: string
  getMainWindow: () => BrowserWindow | null
  getFeed: (feedUrl: string) => PluginFeed | undefined
  getPlugins: () => PersistedPluginRecord[]
  clearPendingUpdate: (pluginId: string) => void
  saveMeta: () => void
  ensurePartitionLocked: (pluginId: string) => string
  stopPluginWorker: (pluginId: string) => void
  startPluginWorker: (pluginId: string) => void
  syncPluginHotkeys: (rec: PersistedPluginRecord) => void
  syncRailItems: (reloadPluginId?: string) => void
  refreshOpenSetupWindow: (pluginId: string) => void
  closeSetupWindow: (pluginId: string) => void
  emitState: () => void
  getState: () => PluginsState
}

const MAX_STAGED_PREVIEWS = 10
const STAGED_PREVIEW_TTL_MS = 15 * 60_000

export class PluginInstaller {
  private host: PluginInstallerHost
  private stagedPreviews = new Map<string, StagedPreview>()

  constructor(host: PluginInstallerHost) {
    this.host = host
  }

  async previewFromFeed(input: {
    feedUrl: string
    pluginId: string
  }): Promise<ActionResult<PluginInstallPreview>> {
    const feed = this.host.getFeed(input.feedUrl)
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
    const parent = this.host.getMainWindow()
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

      const existing = this.host.getPlugins().find((p) => p.id === validated.manifest.id)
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
      this.storeStagedPreview(previewId, { preview })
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

      const existing = this.host.getPlugins().find((p) => p.id === inspected.manifest.id)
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

      this.storeStagedPreview(previewId, {
        preview,
        zipBuffer: buf,
        rootPrefix: inspected.rootPrefix
      })
      return { ok: true, data: preview }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private pruneStagedPreviews(now = Date.now()): void {
    for (const [id, staged] of this.stagedPreviews.entries()) {
      if (now - staged.createdAt > STAGED_PREVIEW_TTL_MS) {
        this.stagedPreviews.delete(id)
      }
    }
  }

  private storeStagedPreview(previewId: string, entry: Omit<StagedPreview, 'createdAt'>): void {
    const now = Date.now()
    this.pruneStagedPreviews(now)
    while (this.stagedPreviews.size >= MAX_STAGED_PREVIEWS) {
      const oldestKey = this.stagedPreviews.keys().next().value
      if (oldestKey === undefined) break
      this.stagedPreviews.delete(oldestKey)
    }
    this.stagedPreviews.set(previewId, { ...entry, createdAt: now })
  }

  async confirmInstall(previewId: string): Promise<ActionResult<PluginsState>> {
    this.pruneStagedPreviews()
    const staged = this.stagedPreviews.get(previewId)
    if (!staged) {
      return { ok: false, error: 'Install preview expired. Please try again.' }
    }
    this.stagedPreviews.delete(previewId)

    const { manifest, source } = staged.preview
    if (manifest.id === 'obs-controls') return { ok: false, error: 'OBS is now built into Stagehand. Open Settings to connect.' }
    try {
      if (source.type !== 'local') {
        if (!staged.zipBuffer) {
          return { ok: false, error: 'Missing downloaded plugin archive.' }
        }
        const destDir = join(this.host.pluginsDir, manifest.id)
        this.host.stopPluginWorker(manifest.id)
        extractPluginZipSafe(staged.zipBuffer, staged.rootPrefix ?? '', destDir)
      }

      const plugins = this.host.getPlugins()
      const now = Date.now()
      const existingIdx = plugins.findIndex((p) => p.id === manifest.id)
      const prevSettings = existingIdx !== -1 ? plugins[existingIdx].settingsValues : {}
      const prevHotkeyOverrides =
        existingIdx !== -1 ? plugins[existingIdx].hotkeyOverrides : undefined

      const record: PersistedPluginRecord = {
        id: manifest.id,
        manifest,
        source,
        enabled: true,
        grantedPermissions: [...manifest.permissions],
        installedAt: existingIdx !== -1 ? plugins[existingIdx].installedAt : now,
        updatedAt: now,
        settingsValues: prevSettings,
        ...(prevHotkeyOverrides ? { hotkeyOverrides: prevHotkeyOverrides } : {})
      }

      if (existingIdx !== -1) {
        plugins[existingIdx] = record
      } else {
        plugins.push(record)
      }

      this.host.clearPendingUpdate(manifest.id)
      this.host.saveMeta()

      this.host.startPluginWorker(manifest.id)
      this.host.syncPluginHotkeys(record)
      this.host.syncRailItems(manifest.ui || manifest.setupUi ? manifest.id : undefined)
      this.host.refreshOpenSetupWindow(manifest.id)
      this.host.emitState()
      return { ok: true, data: this.host.getState() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  cancelPreview(previewId: string): void {
    this.stagedPreviews.delete(previewId)
  }

  applyExtractedUpdate(
    rec: PersistedPluginRecord,
    nextManifest: PluginManifest,
    zipBuffer: Buffer,
    rootPrefix: string,
    downloadUrl: string,
    sha256?: string
  ): void {
    const destDir = join(this.host.pluginsDir, rec.id)
    this.host.stopPluginWorker(rec.id)
    extractPluginZipSafe(zipBuffer, rootPrefix, destDir)

    rec.manifest = nextManifest
    rec.grantedPermissions = [...nextManifest.permissions]
    rec.updatedAt = Date.now()
    if (rec.source.type === 'feed') {
      rec.source = { ...rec.source, downloadUrl, sha256 }
    } else if (rec.source.type === 'github') {
      rec.source = { ...rec.source, tag: `v${nextManifest.version}`, downloadUrl, sha256 }
    }

    this.host.clearPendingUpdate(rec.id)
    this.host.saveMeta()

    if (rec.enabled) {
      void session.fromPartition(this.host.ensurePartitionLocked(rec.id)).clearCache()
      this.host.startPluginWorker(rec.id)
      this.host.syncRailItems(nextManifest.ui || nextManifest.setupUi ? rec.id : undefined)
      this.host.refreshOpenSetupWindow(rec.id)
    } else {
      this.host.closeSetupWindow(rec.id)
      this.host.syncRailItems()
    }
    this.host.syncPluginHotkeys(rec)
    this.host.emitState()
  }
}
