import type { ObsConfig } from '@shared/obs'
import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import type {
  AppIcon,
  DashboardMode,
  LeftAppItem,
  TwitchAuthMethod,
  TwitchBroadcasterInfo
} from '@shared/types'
import { writeFileAtomicSync } from './fsAtomic'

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
  obsPassword?: string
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
  obs?: ObsConfig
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
const SECRETS_ENC_PREFIX = Buffer.from('STAGEHAND_ENC_V1:', 'utf-8')
const SECRETS_PLAIN_PREFIX = Buffer.from('STAGEHAND_PLAIN_V1:', 'utf-8')

function hasBufferPrefix(buf: Buffer, prefix: Buffer): boolean {
  return buf.length >= prefix.length && buf.subarray(0, prefix.length).equals(prefix)
}

function tryParseSecretsJson(raw: string): PersistedSecrets | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as PersistedSecrets
    }
    return null
  } catch {
    return null
  }
}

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
  private secretsLoadedEncrypted = false
  private secretsLocked = false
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
      writeFileAtomicSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8')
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
      let parsed: PersistedSecrets | null = null
      let shouldReEncrypt = false

      if (hasBufferPrefix(rawBuf, SECRETS_ENC_PREFIX)) {
        if (!this.encryptionAvailable) {
          this.secretsLocked = true
          console.warn(
            '[store] secrets.enc is encrypted, but OS keychain encryption is unavailable; locking secrets to prevent overwriting encrypted data with plaintext.'
          )
          return process.env.TWITCH_CLIENT_SECRET
            ? { twitchClientSecret: process.env.TWITCH_CLIENT_SECRET }
            : {}
        }
        const payload = rawBuf.subarray(SECRETS_ENC_PREFIX.length)
        const decrypted = await safeStorage.decryptStringAsync(payload)
        parsed = tryParseSecretsJson(decrypted.result)
        if (!parsed) throw new Error('Decrypted secrets payload is not a valid JSON object')
        this.secretsLoadedEncrypted = true
        shouldReEncrypt = decrypted.shouldReEncrypt
      } else if (hasBufferPrefix(rawBuf, SECRETS_PLAIN_PREFIX)) {
        const plainStr = rawBuf.subarray(SECRETS_PLAIN_PREFIX.length).toString('utf-8')
        parsed = tryParseSecretsJson(plainStr)
        if (!parsed) throw new Error('Plaintext secrets payload is not a valid JSON object')
        shouldReEncrypt = this.encryptionAvailable
      } else {
        // Legacy format (pre-envelope): either raw JSON plaintext or raw safeStorage.encryptString Buffer
        const legacyPlain = tryParseSecretsJson(rawBuf.toString('utf-8'))
        if (legacyPlain) {
          parsed = legacyPlain
          shouldReEncrypt = this.encryptionAvailable
        } else if (!this.encryptionAvailable) {
          this.secretsLocked = true
          console.warn(
            '[store] secrets.enc exists as non-JSON (encrypted) data, but OS keychain encryption is unavailable; locking secrets to prevent overwriting encrypted data with plaintext.'
          )
          return process.env.TWITCH_CLIENT_SECRET
            ? { twitchClientSecret: process.env.TWITCH_CLIENT_SECRET }
            : {}
        } else {
          const decrypted = await safeStorage.decryptStringAsync(rawBuf)
          parsed = tryParseSecretsJson(decrypted.result)
          if (!parsed) throw new Error('Decrypted legacy secrets payload is not a valid JSON object')
          this.secretsLoadedEncrypted = true
          shouldReEncrypt = decrypted.shouldReEncrypt
        }
      }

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
    if (this.secretsLocked) {
      console.warn(
        '[store] Refusing to overwrite encrypted secrets.enc while OS keychain encryption is unavailable.'
      )
      return
    }
    // The native OBS password is session-only without an OS keychain.
    const jsonStr = JSON.stringify(this.encryptionAvailable ? this.secrets : { ...this.secrets, obsPassword: undefined })
    this.secretsWriteQueue = this.secretsWriteQueue
      .then(async () => {
        if (this.secretsLocked) return
        this.ensureDir(this.secretsPath)
        if (this.encryptionAvailable) {
          const encrypted = await safeStorage.encryptStringAsync(jsonStr)
          writeFileAtomicSync(
            this.secretsPath,
            Buffer.concat([SECRETS_ENC_PREFIX, encrypted]),
            { mode: 0o600 }
          )
          this.secretsLoadedEncrypted = true
        } else {
          if (this.secretsLoadedEncrypted) {
            this.secretsLocked = true
            console.warn(
              '[store] Refusing to downgrade previously encrypted secrets.enc to plaintext.'
            )
            return
          }
          if (!this.warnedPlaintextSecrets) {
            this.warnedPlaintextSecrets = true
            console.warn(
              '[store] OS keychain encryption is unavailable; persisting secrets in plaintext with mode 0600.'
            )
          }
          writeFileAtomicSync(
            this.secretsPath,
            Buffer.concat([SECRETS_PLAIN_PREFIX, Buffer.from(jsonStr, 'utf-8')]),
            { mode: 0o600 }
          )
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

  canSaveObsPassword(): boolean {
    return this.encryptionAvailable && !this.secretsLocked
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
