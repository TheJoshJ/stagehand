import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type {
  AppIcon,
  DashboardMode,
  LeftAppItem,
  TwitchAuthMethod,
  TwitchBroadcasterInfo
} from '@shared/types'

export interface PersistedTokenData {
  accessToken: string
  refreshToken: string | null
  expiresIn: number | null
  obtainmentTimestamp: number
  scope: string[]
  authMethod?: TwitchAuthMethod
  clientId?: string
}

export interface PersistedSecrets {
  twitchClientSecret?: string
  twitchToken?: PersistedTokenData
  twitchBroadcaster?: TwitchBroadcasterInfo
  pluginSecrets?: Record<string, Record<string, string>>
}

export interface WindowBoundsConfig {
  width: number
  height: number
  x?: number
  y?: number
  isMaximized?: boolean
}

export interface PersistedPopoutWindow {
  id: string
  bounds: WindowBoundsConfig
  alwaysOnTop: boolean
  tree: unknown
}

export interface AppConfig {
  windowBounds: WindowBoundsConfig
  alwaysOnTop: boolean
  openAtLogin: boolean
  manifestUrl: string
  customApps: LeftAppItem[]
  activeAppId: string | null
  twitchClientId: string
  watchChannel: string
  dashboardMode: DashboardMode
  popoutWindows: PersistedPopoutWindow[]
}

const LEGACY_ICON_MAP: Record<string, string> = {
  swords: 'BoltIcon',
  world: 'GlobeAltIcon',
  trophy: 'TrophyIcon',
  sliders: 'AdjustmentsHorizontalIcon',
  sparkles: 'SparklesIcon',
  bolt: 'BoltIcon',
  chart: 'ChartBarIcon',
  terminal: 'CommandLineIcon',
  gamepad: 'PuzzlePieceIcon',
  music: 'MusicalNoteIcon',
  browser: 'WindowIcon'
}

const SAFE_FAVICON_URL_RE = /^https?:\/\//i
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i

export function normalizeAppIcon(raw: unknown): AppIcon {
  if (raw && typeof raw === 'object' && 'type' in raw) {
    const obj = raw as Record<string, unknown>
    if (obj.type === 'favicon') {
      const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : undefined
      return {
        type: 'favicon',
        url: rawUrl && SAFE_FAVICON_URL_RE.test(rawUrl) ? rawUrl : undefined
      }
    }
    if (obj.type === 'heroicon' && typeof obj.name === 'string' && obj.name) {
      return { type: 'heroicon', name: obj.name }
    }
    if (obj.type === 'image' && typeof obj.dataUrl === 'string') {
      const trimmed = obj.dataUrl.trim()
      if (SAFE_IMAGE_DATA_URL_RE.test(trimmed)) {
        return { type: 'image', dataUrl: trimmed }
      }
    }
  }
  if (typeof raw === 'string' && LEGACY_ICON_MAP[raw]) {
    return { type: 'heroicon', name: LEGACY_ICON_MAP[raw] }
  }
  return { type: 'favicon' }
}

const DEFAULT_CONFIG: AppConfig = {
  windowBounds: {
    width: 1680,
    height: 980,
    isMaximized: false
  },
  alwaysOnTop: false,
  openAtLogin: false,
  manifestUrl: '',
  customApps: [],
  activeAppId: null,
  twitchClientId: process.env.TWITCH_CLIENT_ID ?? '',
  watchChannel: '',
  dashboardMode: 'live',
  popoutWindows: []
}

export class AppStore {
  private configPath: string
  private secretsPath: string
  private config: AppConfig
  private secrets: PersistedSecrets = {}
  private encryptionAvailable = false
  private warnedPlaintextSecrets = false
  private secretsWriteQueue: Promise<void> = Promise.resolve()

  constructor() {
    const userData = app.getPath('userData')
    this.configPath = join(userData, 'config.json')
    this.secretsPath = join(userData, 'secrets.enc')
    this.config = this.loadConfig()
  }

  async init(): Promise<void> {
    this.encryptionAvailable = await safeStorage.isAsyncEncryptionAvailable()
    this.secrets = await this.loadSecretsAsync()
  }

  async flush(): Promise<void> {
    await this.secretsWriteQueue
  }

  private ensureDir(filePath: string): void {
    const dir = dirname(filePath)
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
  }

  private loadConfig(): AppConfig {
    try {
      if (!existsSync(this.configPath)) {
        return { ...DEFAULT_CONFIG }
      }
      const raw = JSON.parse(readFileSync(this.configPath, 'utf-8')) as Partial<AppConfig>
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        windowBounds: {
          ...DEFAULT_CONFIG.windowBounds,
          ...(raw.windowBounds ?? {})
        },
        customApps: Array.isArray(raw.customApps)
          ? raw.customApps.map((item) => ({
              ...item,
              icon: normalizeAppIcon((item as { icon?: unknown }).icon),
              source: 'custom' as const
            }))
          : [],
        popoutWindows: Array.isArray(raw.popoutWindows)
          ? raw.popoutWindows.filter(
              (item): item is PersistedPopoutWindow =>
                Boolean(item) &&
                typeof item === 'object' &&
                typeof item.id === 'string' &&
                Boolean(item.bounds) &&
                typeof item.bounds.width === 'number' &&
                typeof item.bounds.height === 'number'
            )
          : []
      }
    } catch {
      return { ...DEFAULT_CONFIG }
    }
  }

  private saveConfig(): void {
    try {
      this.ensureDir(this.configPath)
      const tmpPath = `${this.configPath}.tmp`
      writeFileSync(tmpPath, JSON.stringify(this.config, null, 2), 'utf-8')
      renameSync(tmpPath, this.configPath)
    } catch (err) {
      console.error('[store] Failed to save config:', err)
    }
  }

  private async loadSecretsAsync(): Promise<PersistedSecrets> {
    try {
      if (!existsSync(this.secretsPath)) {
        return process.env.TWITCH_CLIENT_SECRET
          ? { twitchClientSecret: process.env.TWITCH_CLIENT_SECRET }
          : {}
      }
      const rawBuf = readFileSync(this.secretsPath)
      let jsonStr: string
      let shouldReEncrypt = false
      if (this.encryptionAvailable) {
        const decrypted = await safeStorage.decryptStringAsync(rawBuf)
        jsonStr = decrypted.result
        shouldReEncrypt = decrypted.shouldReEncrypt
      } else {
        jsonStr = rawBuf.toString('utf-8')
      }
      const parsed = JSON.parse(jsonStr) as PersistedSecrets
      if (!parsed.twitchClientSecret && process.env.TWITCH_CLIENT_SECRET) {
        parsed.twitchClientSecret = process.env.TWITCH_CLIENT_SECRET
      }
      if (shouldReEncrypt) {
        this.secrets = parsed
        this.saveSecrets()
      }
      return parsed
    } catch (err) {
      console.error('[store] Failed to load secrets (resetting):', err)
      return {}
    }
  }

  private saveSecrets(): void {
    const jsonStr = JSON.stringify(this.secrets)
    this.secretsWriteQueue = this.secretsWriteQueue
      .then(async () => {
        this.ensureDir(this.secretsPath)
        const tmpPath = `${this.secretsPath}.tmp`
        if (this.encryptionAvailable) {
          const encrypted = await safeStorage.encryptStringAsync(jsonStr)
          writeFileSync(tmpPath, encrypted)
          renameSync(tmpPath, this.secretsPath)
        } else {
          if (!this.warnedPlaintextSecrets) {
            this.warnedPlaintextSecrets = true
            console.warn(
              '[store] OS keychain encryption is unavailable; persisting secrets in plaintext with mode 0600.'
            )
          }
          writeFileSync(tmpPath, jsonStr, { encoding: 'utf-8', mode: 0o600 })
          renameSync(tmpPath, this.secretsPath)
        }
      })
      .catch((err) => {
        console.error('[store] Failed to save secrets:', err)
      })
  }

  getConfig(): AppConfig {
    return this.config
  }

  updateConfig(patch: Partial<AppConfig>): AppConfig {
    this.config = { ...this.config, ...patch }
    this.saveConfig()
    return this.config
  }

  getSecrets(): PersistedSecrets {
    return this.secrets
  }

  updateSecrets(patch: Partial<PersistedSecrets>): PersistedSecrets {
    this.secrets = { ...this.secrets, ...patch }
    this.saveSecrets()
    return this.secrets
  }

  clearTwitchTokens(): void {
    delete this.secrets.twitchToken
    delete this.secrets.twitchBroadcaster
    this.saveSecrets()
  }

  getPluginSecrets(pluginId: string): Record<string, string> {
    return { ...(this.secrets.pluginSecrets?.[pluginId] ?? {}) }
  }

  setPluginSecret(pluginId: string, key: string, value: string): void {
    const all = { ...(this.secrets.pluginSecrets ?? {}) }
    const bucket = { ...(all[pluginId] ?? {}) }
    bucket[key] = value
    all[pluginId] = bucket
    this.secrets = { ...this.secrets, pluginSecrets: all }
    this.saveSecrets()
  }

  deletePluginSecret(pluginId: string, key: string): void {
    const all = { ...(this.secrets.pluginSecrets ?? {}) }
    if (!all[pluginId]) return
    const bucket = { ...all[pluginId] }
    delete bucket[key]
    all[pluginId] = bucket
    this.secrets = { ...this.secrets, pluginSecrets: all }
    this.saveSecrets()
  }

  clearPluginSecrets(pluginId: string): void {
    if (!this.secrets.pluginSecrets?.[pluginId]) return
    const all = { ...this.secrets.pluginSecrets }
    delete all[pluginId]
    this.secrets = { ...this.secrets, pluginSecrets: all }
    this.saveSecrets()
  }
}
