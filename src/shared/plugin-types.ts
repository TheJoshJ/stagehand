import type { AppIcon, ChatMessage } from './types'

export type PluginStaticPermission =
  | 'twitch:events:read'
  | 'twitch:chat:read'
  | 'twitch:chat:send'
  | 'twitch:stream:read'
  | 'twitch:stream:write'
  | 'twitch:mod'
  | 'activity:write'
  | 'secrets'
  | 'overlay'
  | 'hotkeys'
  | 'obs:read'
  | 'obs:scenes'
  | 'obs:audio'
  | 'obs:outputs'
  | 'obs:sources'
  | 'plugins:bus'

export type PluginPermission = PluginStaticPermission | `network:${string}`

export interface PluginHotkeyDeclaration {
  id: string
  label: string
  description?: string
  defaultAccelerator?: string
}

export interface PluginHotkeyBinding {
  id: string
  label: string
  description?: string
  defaultAccelerator?: string
  accelerator: string | null
  active: boolean
  conflict?: string
}

export interface PluginPaletteCommand {
  id: string
  pluginId: string
  pluginName: string
  label: string
  description?: string
  keywords?: string
}

export interface PluginToastPayload {
  pluginId: string
  pluginName: string
  level: 'info' | 'success' | 'warn' | 'error'
  title: string
  description?: string
}

export type ChatCommandRole = 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster'

export interface ChatCommandDefinition {
  trigger: string
  aliases?: string[]
  description?: string
  usage?: string
  minRole?: ChatCommandRole
  cooldownSec?: number
  userCooldownSec?: number
  broadcasterBypassCooldown?: boolean
  enabled?: boolean
}

export interface RegisteredChatCommand {
  trigger: string
  aliases: string[]
  description: string
  usage?: string
  minRole: ChatCommandRole
  cooldownSec: number
  userCooldownSec: number
  broadcasterBypassCooldown: boolean
  enabled: boolean
  pluginId: string
  pluginName: string
  usageCount: number
  lastUsedAt: number | null
}

export interface ChatCommandInvocation {
  trigger: string
  matchedAlias: string
  args: string[]
  rawArgs: string
  target?: string
  message: ChatMessage
}

export interface PluginBusActionInfo {
  pluginId: string
  pluginName: string
  action: string
  description?: string
}

export interface PluginBusEvent {
  fromPluginId: string
  fromPluginName: string
  topic: string
  payload: unknown
  timestamp: number
}

export interface TwitchRewardPatch {
  title?: string
  prompt?: string
  cost?: number
  isEnabled?: boolean
  isPaused?: boolean
}

export interface TwitchPollInput {
  title: string
  choices: string[]
  durationSeconds: number
  channelPointsPerVote?: number
}

export interface TwitchPredictionInput {
  title: string
  outcomes: string[]
  durationSeconds: number
}

export interface TwitchClipResult {
  id: string
  editUrl: string
  url: string
}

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
  hotkeys?: PluginHotkeyDeclaration[]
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
  badge?: string | null
  hotkeyBindings?: PluginHotkeyBinding[]
  paletteCommands?: PluginPaletteCommand[]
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

export type StagehandMediaKind = 'image' | 'audio' | 'video'

export interface StagehandMediaAsset {
  id: string
  name: string
  kind: StagehandMediaKind
  mime: string
  sizeBytes: number
  createdAt: number
  panelUrl: string
  overlayUrl: string | null
}

export interface StagehandMediaPickOptions {
  accept?: StagehandMediaKind | 'all'
  multiple?: boolean
  title?: string
}

export interface StagehandActivityPushInput {
  /** Optional stable ID for deduplication (automatically namespaced per plugin). */
  id?: string
  /** Event category. Defaults to 'custom'. */
  type?: 'tip' | 'custom'
  /** Display name of the viewer or donor. */
  user: string
  /** Optional login/handle (defaults to lowercased user). */
  userName?: string
  /** Optional external user ID. */
  userId?: string
  /** Summary headline shown in the Activity Feed (e.g. "tipped $10.00"). */
  headline: string
  /** Optional donor or viewer message. */
  message?: string
  /** Optional Unix timestamp in ms (defaults to Date.now()). */
  timestamp?: number
  /** Mark as already acknowledged (ideal for startup backfill). */
  acknowledged?: boolean
  /** Suppress activity chimes and downstream event fanout (ideal for startup backfill). */
  silent?: boolean
  /** Optional structured metadata (amount, currency, provider, source label). */
  meta?: {
    amount?: number
    currency?: string
    provider?: string
    source?: string
    isAnonymous?: boolean
    isTest?: boolean
  }
}
