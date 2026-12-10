import { randomUUID } from 'crypto'
import type { ObsTelemetry, StreamEvent } from '@shared/types'
import type {
  PluginPaletteCommand,
  PluginToastPayload,
  StagehandActivityPushInput
} from '@shared/plugin-types'
import type { SandboxPluginRecord } from './pluginSandboxIpc'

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

export interface PluginUiBridgeDeps {
  onStateChanged: () => void
  onPluginToast?: (payload: PluginToastPayload) => void
  onObsTelemetryChanged?: (telemetry: ObsTelemetry | null) => void
  pushExternalEvent: (
    event: StreamEvent,
    options?: { silent?: boolean; sourcePluginId?: string }
  ) => { event: StreamEvent; duplicate: boolean }
}

export interface RegisteredPaletteEntry {
  command: PluginPaletteCommand
  ownerWcId: number
}

export function sanitizeObsTelemetry(raw: unknown): ObsTelemetry | null {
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

export class PluginUiBridge {
  private deps: PluginUiBridgeDeps
  private obsTelemetry: ObsTelemetry | null = null
  private obsTelemetryPluginId: string | null = null
  private pluginBadges = new Map<string, string | null>()
  private pluginPaletteCommands = new Map<string, Map<string, RegisteredPaletteEntry>>()
  private pluginToastTimestamps = new Map<string, number[]>()
  private pluginActivityTimestamps = new Map<string, number[]>()

  constructor(deps: PluginUiBridgeDeps) {
    this.deps = deps
  }

  getObsTelemetry(): ObsTelemetry | null {
    return this.obsTelemetry
  }

  handleObsTelemetry(fromPluginId: string, payload: unknown): void {
    const sanitized = sanitizeObsTelemetry(payload)
    if (sanitized) {
      this.obsTelemetry = sanitized
      this.obsTelemetryPluginId = fromPluginId
      this.deps.onObsTelemetryChanged?.(sanitized)
    }
  }

  getBadge(pluginId: string): string | null {
    return this.pluginBadges.get(pluginId) ?? null
  }

  listPaletteCommands(pluginId: string): PluginPaletteCommand[] {
    const paletteMap = this.pluginPaletteCommands.get(pluginId)
    return paletteMap ? Array.from(paletteMap.values()).map((entry) => entry.command) : []
  }

  getPaletteCommandEntry(pluginId: string, commandId: string): RegisteredPaletteEntry | undefined {
    return this.pluginPaletteCommands.get(pluginId)?.get(commandId)
  }

  emitPluginToast(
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

    this.deps.onPluginToast?.({
      pluginId: rec.id,
      pluginName: rec.manifest.name,
      level,
      title,
      ...(description ? { description } : {})
    })
  }

  pushPluginActivityEvent(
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
    const rawUserId =
      typeof input.userId === 'string' && input.userId.trim()
        ? input.userId.trim().slice(0, 80)
        : userName
    const userIdPrefix = `plugin:${rec.id}:`
    const userId = rawUserId.startsWith(userIdPrefix) ? rawUserId : `${userIdPrefix}${rawUserId}`
    const headline = rawHeadline.slice(0, 200)
    const rawMessage = typeof input.message === 'string' ? input.message.trim() : ''
    const message = rawMessage ? rawMessage.slice(0, 500) : undefined
    const rawId = typeof input.id === 'string' ? input.id.trim().slice(0, 128) : ''
    const id = rawId ? `plugin:${rec.id}:${rawId}` : `plugin:${rec.id}:${randomUUID()}`

    const rawTimestamp =
      typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)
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
    const source = rec.manifest.name.slice(0, 40)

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

    return this.deps.pushExternalEvent(event, {
      silent,
      sourcePluginId: rec.id
    })
  }

  setPluginBadge(pluginId: string, badge: string | null): void {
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
    this.deps.onStateChanged()
  }

  registerPaletteCommand(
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
    this.deps.onStateChanged()
  }

  unregisterPaletteCommand(pluginId: string, commandId: string): void {
    if (typeof commandId !== 'string') return
    const map = this.pluginPaletteCommands.get(pluginId)
    if (!map) return
    const deleted = map.delete(commandId.trim())
    if (map.size === 0) {
      this.pluginPaletteCommands.delete(pluginId)
    }
    if (deleted) {
      this.deps.onStateChanged()
    }
  }

  clearPaletteCommandsForWebContents(wcId: number): void {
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
      this.deps.onStateChanged()
    }
  }

  clearForStoppedPlugin(pluginId: string): void {
    if (this.obsTelemetryPluginId === pluginId) {
      this.obsTelemetry = null
      this.obsTelemetryPluginId = null
      this.deps.onObsTelemetryChanged?.(null)
    }
    this.pluginBadges.delete(pluginId)
    this.pluginPaletteCommands.delete(pluginId)
  }

  clearRateLimitsForPlugin(pluginId: string): void {
    this.pluginToastTimestamps.delete(pluginId)
    this.pluginActivityTimestamps.delete(pluginId)
  }

  dispose(): void {
    this.pluginBadges.clear()
    this.pluginPaletteCommands.clear()
    this.pluginToastTimestamps.clear()
    this.pluginActivityTimestamps.clear()
  }
}
