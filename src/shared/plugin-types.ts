import type { AppIcon } from './types'

export type PluginStaticPermission =
  | 'twitch:events:read'
  | 'twitch:chat:read'
  | 'twitch:chat:send'
  | 'twitch:stream:read'
  | 'twitch:stream:write'
  | 'twitch:mod'
  | 'secrets'
  | 'overlay'

export type PluginPermission = PluginStaticPermission | `network:${string}`

export type PluginSettingFieldType = 'text' | 'secret' | 'number' | 'boolean' | 'select'

export interface PluginSettingField {
  key: string
  label: string
  type: PluginSettingFieldType
  description?: string
  placeholder?: string
  default?: string | number | boolean
  required?: boolean
  options?: Array<{ label: string; value: string }>
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  icon?: AppIcon
  /** Optional 16:9 cover image URL for marketplace cards */
  bannerUrl?: string
  /** Optional showcase screenshot URLs for the plugin detail page */
  screenshots?: string[]
  /** Optional short release notes / changelog text */
  changelog?: string
  /** Optional short category tags (e.g. ["Lighting", "Twitch"]) */
  tags?: string[]
  /** Relative path to the background sandboxed script (e.g. "plugin.js") */
  entry?: string
  /** Relative path to the optional live dashboard panel HTML (e.g. "panel.html") */
  ui?: string
  /** Relative path to an optional dedicated Setup / Customization window HTML (e.g. "setup.html") */
  setupUi?: string
  permissions: PluginPermission[]
  settings?: PluginSettingField[]
}

export type PluginSource =
  | {
      type: 'feed'
      feedUrl: string
      downloadUrl: string
      sha256?: string
    }
  | {
      type: 'github'
      repo: string
      tag?: string
      downloadUrl?: string
      sha256?: string
    }
  | {
      type: 'local'
      folderPath: string
    }

export interface PluginLogEntry {
  timestamp: number
  level: 'info' | 'warn' | 'error'
  message: string
}

export interface PendingPluginUpdate {
  version: string
  downloadUrl: string
  sha256?: string
  newPermissions: PluginPermission[]
  manifest: PluginManifest
  detectedAt: number
}

export type PluginRuntimeStatus = 'stopped' | 'starting' | 'running' | 'error'

export interface InstalledPluginView {
  id: string
  manifest: PluginManifest
  source: PluginSource
  enabled: boolean
  grantedPermissions: PluginPermission[]
  status: PluginRuntimeStatus
  error?: string
  installedAt: number
  updatedAt: number
  settingsValues: Record<string, string | number | boolean>
  /** Secret keys that currently have a saved value (raw values never leave main process) */
  configuredSecretKeys: string[]
  logs: PluginLogEntry[]
  pendingUpdate?: PendingPluginUpdate | null
}

export interface PluginFeedEntry {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  icon?: AppIcon
  bannerUrl?: string
  screenshots?: string[]
  changelog?: string
  tags?: string[]
  permissions?: PluginPermission[]
  downloadUrl: string
  sha256?: string
  feedUrl: string
}

export interface PluginFeed {
  url: string
  name?: string
  /** True for the automatic official Stagehand Plugins collection (cannot be removed). */
  builtIn?: boolean
  lastSyncedAt: number | null
  error?: string
  entries: PluginFeedEntry[]
}

export interface PluginInstallPreview {
  previewId: string
  manifest: PluginManifest
  source: PluginSource
  alreadyInstalledVersion?: string
  newPermissions: PluginPermission[]
  sha256?: string
}

export interface PluginsState {
  plugins: InstalledPluginView[]
  feeds: PluginFeed[]
  autoUpdateEnabled: boolean
  lastUpdateCheckAt: number | null
  checkingUpdates: boolean
}

export interface PluginHttpRequestInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

export interface PluginHttpResponse {
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  bodyText: string
}
