import { obsPermissions, type ObsCommand } from '@shared/obs'
import type { ObsService } from '../obsService'
import { randomUUID } from 'crypto'
import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type WebContents
} from 'electron'
import { existsSync, readFileSync } from 'fs'
import type { ActionResult, AnnouncementColor, ChatSettings, StreamEvent } from '@shared/types'
import type {
  ChatCommandDefinition,
  PluginBusEvent,
  PluginHttpRequestInit,
  PluginHttpResponse,
  PluginManifest,
  PluginPermission,
  StagehandActivityPushInput,
  StagehandMediaAsset,
  StagehandMediaPickOptions,
  TwitchPollInput,
  TwitchPredictionInput,
  TwitchRewardPatch
} from '@shared/plugin-types'
import { writeFileAtomicSync } from '../fsAtomic'
import { openSafeExternal, parseSafeExternalUrl } from '../net/safeExternal'
import {
  assertPublicDnsResolution,
  fetchWithSafeRedirects,
  isPrivateOrLocalHost
} from '../net/urlGuard'
import type { TwitchService } from '../twitch/twitchService'
import type { PluginCommandRegistry } from './commandRegistry'
import type { PluginHotkeyManager } from './hotkeyManager'
import { isValidMediaAssetId } from './mediaManager'
import type { PluginOverlayServer } from './overlayServer'
import {
  hasPermission,
  isSafeStorageKey,
  isUrlAllowedByPermissions,
  resolveSecretPlaceholders
} from './permissions'
import { MAX_BUS_PAYLOAD_BYTES, type PluginBus } from './pluginBus'
import type { PluginSocketManager } from './pluginSockets'

export const MAX_PLUGIN_HTTP_RESPONSE_BYTES = 5 * 1024 * 1024
export const MAX_PLUGIN_STORAGE_BYTES = 2 * 1024 * 1024
const OPEN_EXTERNAL_RATE_LIMIT_MAX = 3
const OPEN_EXTERNAL_RATE_LIMIT_WINDOW_MS = 10_000

const SECRET_PLACEHOLDER_DETECT_RE = /\{\{secret:[a-zA-Z0-9_-]+\}\}/

export interface PendingRpc {
  resolve: (res: ActionResult<unknown>) => void
  timer: ReturnType<typeof setTimeout>
  expectedWorkerWcId: number
}

export interface SandboxPluginRecord {
  id: string
  manifest: PluginManifest
  enabled: boolean
  grantedPermissions: PluginPermission[]
  settingsValues: Record<string, string | number | boolean>
}

export interface SandboxIpcContext {
  requireCaller: (senderId: number) => SandboxPluginRecord
  getSenderIdentity: (senderId: number) => { pluginId: string; role: 'worker' | 'panel' } | undefined
  getEnabledPlugin: (pluginId: string) => SandboxPluginRecord | undefined
  getPluginSecrets: (pluginId: string) => Record<string, string>
  resolveEffectiveSettings: (rec: SandboxPluginRecord) => Record<string, string | number | boolean>
  getPluginStoragePath: (pluginId: string) => string
  socketManager: PluginSocketManager
  obs: ObsService
  overlayServer: PluginOverlayServer
  twitchService: TwitchService
  commandRegistry: PluginCommandRegistry
  hotkeyManager: PluginHotkeyManager
  pluginBus: PluginBus
  getWorkerWindow: (pluginId: string) => BrowserWindow | undefined
  getWorkerReadyPromise: (pluginId: string) => Promise<void> | undefined
  getPanelWebContents: (pluginId: string) => Set<WebContents> | undefined
  findPluginWebContents: (pluginId: string, wcId: number) => WebContents | null
  broadcastBusEvent: (event: PluginBusEvent) => void
  emitPluginToast: (
    rec: SandboxPluginRecord,
    opts: { level?: 'info' | 'success' | 'warn' | 'error'; title: string; description?: string }
  ) => void
  pushPluginActivityEvent?: (
    rec: SandboxPluginRecord,
    input: StagehandActivityPushInput
  ) => { event: StreamEvent; duplicate: boolean }
  setPluginBadge: (pluginId: string, badge: string | null) => void
  registerPaletteCommand: (
    rec: SandboxPluginRecord,
    ownerWcId: number,
    cmd: { id: string; label: string; description?: string; keywords?: string }
  ) => void
  unregisterPaletteCommand: (pluginId: string, commandId: string) => void
  appendLog: (pluginId: string, level: 'info' | 'warn' | 'error', message: string) => void
  openPluginSettings: (pluginId: string) => ActionResult
  pickPluginMedia: (
    pluginId: string,
    options?: StagehandMediaPickOptions,
    parentWindow?: BrowserWindow
  ) => Promise<StagehandMediaAsset[]>
  listPluginMedia: (pluginId: string) => Promise<StagehandMediaAsset[]>
  deletePluginMedia: (pluginId: string, assetId: string) => boolean
}

function sanitizeMediaPickOptions(raw: unknown): StagehandMediaPickOptions {
  if (raw === undefined || raw === null) {
    return {}
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Media pick options must be an object.')
  }
  const obj = raw as Record<string, unknown>
  const out: StagehandMediaPickOptions = {}

  if (obj.accept !== undefined) {
    if (
      obj.accept !== 'image' &&
      obj.accept !== 'audio' &&
      obj.accept !== 'video' &&
      obj.accept !== 'all'
    ) {
      throw new Error(
        'Invalid media accept filter. Expected "image", "audio", "video", or "all".'
      )
    }
    out.accept = obj.accept
  }

  if (obj.multiple !== undefined) {
    out.multiple = Boolean(obj.multiple)
  }

  if (typeof obj.title === 'string') {
    const trimmed = obj.title.trim().slice(0, 80)
    if (trimmed) {
      out.title = trimmed
    }
  }

  return out
}

export interface ExecutePluginHttpFetchOptions {
  url: string
  init?: PluginHttpRequestInit
  grantedPermissions: readonly PluginPermission[]
  getSecret: (key: string) => string | undefined
  onBlocked?: (blockedUrl: string, reason?: string) => void
  assertPublicDns?: (hostname: string) => Promise<void>
}

async function readResponseTextCapped(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {}
      throw new Error('HTTP response exceeds 5 MB safety limit.')
    }
  }

  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf-8') > maxBytes) {
      throw new Error('HTTP response exceeds 5 MB safety limit.')
    }
    return text
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel()
        } catch {}
        throw new Error('HTTP response exceeds 5 MB safety limit.')
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks, totalBytes).toString('utf-8')
}

export async function executePluginHttpFetch(
  options: ExecutePluginHttpFetchOptions
): Promise<PluginHttpResponse> {
  let initialUrl: URL
  try {
    initialUrl = new URL(options.url)
  } catch {
    options.onBlocked?.(options.url, 'Invalid URL')
    throw new Error('Invalid URL')
  }
  if (initialUrl.protocol !== 'http:' && initialUrl.protocol !== 'https:') {
    const reason = `Protocol "${initialUrl.protocol}" is not allowed for HTTP requests.`
    options.onBlocked?.(options.url, reason)
    throw new Error(reason)
  }

  const initialCheck = isUrlAllowedByPermissions(options.url, options.grantedPermissions)
  if (!initialCheck.allowed) {
    options.onBlocked?.(options.url, initialCheck.reason)
    throw new Error(initialCheck.reason ?? 'Network permission denied.')
  }

  const dnsCheck = options.assertPublicDns ?? assertPublicDnsResolution

  const secretHeaderNames = new Set<string>()
  if (options.init?.headers) {
    for (const [k, v] of Object.entries(options.init.headers)) {
      if (SECRET_PLACEHOLDER_DETECT_RE.test(String(v))) {
        secretHeaderNames.add(k.toLowerCase())
      }
    }
  }

  const resolvedHeaders = resolveSecretPlaceholders(options.init?.headers, options.getSecret)
  if (resolvedHeaders.missingKey) {
    throw new Error(
      `Plugin secret "${resolvedHeaders.missingKey}" is not configured in plugin settings.`
    )
  }

  const timeoutMs = Math.min(Math.max(options.init?.timeoutMs ?? 15_000, 1000), 30_000)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const { response: res } = await fetchWithSafeRedirects(options.url, {
      method: options.init?.method ?? 'GET',
      headers: resolvedHeaders.headers,
      body: options.init?.body,
      signal: controller.signal,
      validateUrl: async (u) => {
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          const reason = `Protocol "${u.protocol}" is not allowed for HTTP requests.`
          options.onBlocked?.(u.toString(), reason)
          throw new Error(reason)
        }
        const hopCheck = isUrlAllowedByPermissions(u.toString(), options.grantedPermissions)
        if (!hopCheck.allowed) {
          options.onBlocked?.(u.toString(), hopCheck.reason)
          throw new Error(hopCheck.reason ?? 'Network permission denied.')
        }
        if (!isPrivateOrLocalHost(u.hostname)) {
          try {
            await dnsCheck(u.hostname)
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err)
            options.onBlocked?.(u.toString(), reason)
            throw err
          }
        }
      },
      onCrossOriginRedirect: (headers) => {
        const next: Record<string, string> = {}
        for (const [k, v] of Object.entries(headers)) {
          const lower = k.toLowerCase()
          if (lower === 'authorization' || lower === 'cookie' || secretHeaderNames.has(lower)) {
            continue
          }
          next[k] = v
        }
        return next
      }
    })

    const bodyText = await readResponseTextCapped(res, MAX_PLUGIN_HTTP_RESPONSE_BYTES)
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

export function readPluginStorageSafe(filePath: string): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>
  try {
    if (!existsSync(filePath)) return out
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isSafeStorageKey(k)) {
        out[k] = v
      }
    }
    return out
  } catch {
    return out
  }
}

export function writePluginStorageSafe(filePath: string, data: Record<string, unknown>): void {
  const serialized = JSON.stringify(data, null, 2)
  if (Buffer.byteLength(serialized, 'utf-8') > MAX_PLUGIN_STORAGE_BYTES) {
    throw new Error('Plugin storage exceeds 2 MB safety limit.')
  }
  writeFileAtomicSync(filePath, serialized, 'utf-8')
}

export interface SandboxIpcController {
  invokeWorker: (pluginId: string, channel: string, payload: unknown) => Promise<ActionResult<unknown>>
  dispose: () => void
}

export function registerSandboxIpc(ctx: SandboxIpcContext): SandboxIpcController {
  const pendingRpcs = new Map<string, PendingRpc>()
  const pendingBusRpcs = new Map<string, PendingRpc>()
  const openExternalTimestamps = new Map<string, number[]>()
  const handledChannels: string[] = []
  const registeredListeners: Array<{
    channel: string
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (evt: IpcMainEvent, ...args: any[]) => void
  }> = []

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handle = (channel: string, listener: (evt: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) => {
    handledChannels.push(channel)
    ipcMain.handle(channel, listener)
  }

  const handlePermitted = (
    channel: string,
    perm: PluginPermission,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (rec: SandboxPluginRecord, evt: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown
  ) => {
    handle(channel, (evt, ...args) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, perm)) {
        throw new Error(`Missing permission: ${perm}`)
      }
      return listener(rec, evt, ...args)
    })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const on = (channel: string, listener: (evt: IpcMainEvent, ...args: any[]) => void) => {
    registeredListeners.push({ channel, listener })
    ipcMain.on(channel, listener)
  }

  handlePermitted('stagehand-plugin:obs-state', 'obs:read', () => ctx.obs.publicState())
  handle('stagehand-plugin:obs-command', (evt, cmd: ObsCommand) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!cmd || typeof cmd.action !== 'string' || !Object.hasOwn(obsPermissions, cmd.action)) throw new Error('Invalid OBS action')
    const perm = obsPermissions[cmd.action]
    if (!hasPermission(rec.grantedPermissions, perm)) throw new Error('Missing permission: ' + perm)
    return ctx.obs.command(cmd)
  })
  handlePermitted('stagehand-plugin:obs-overlay', 'obs:sources', async (rec, _, page = '', width = 800, height = 600) => {
    if (!hasPermission(rec.grantedPermissions, 'overlay')) throw new Error('Missing permission: overlay')
    if (typeof page !== 'string' || !/^[a-zA-Z0-9_-]{0,64}$/.test(page) ||
        ![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 4096)) throw new Error('Invalid overlay')
    const base = await ctx.overlayServer.getBaseUrl(rec.id)
    return ctx.obs.addBrowserSource('Stagehand · ' + rec.id + '/' + page, base + '/' + page, width, height)
  })

  handle('stagehand-plugin:get-info', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return {
      id: rec.id,
      name: rec.manifest.name,
      version: rec.manifest.version,
      permissions: rec.grantedPermissions
    }
  })

  handle(
    'stagehand-plugin:http-fetch',
    async (evt, url: string, init?: PluginHttpRequestInit): Promise<PluginHttpResponse> => {
      const rec = ctx.requireCaller(evt.sender.id)
      const pluginSecrets = ctx.getPluginSecrets(rec.id)
      return executePluginHttpFetch({
        url,
        init,
        grantedPermissions: rec.grantedPermissions,
        getSecret: (key) =>
          Object.prototype.hasOwnProperty.call(pluginSecrets, key) ? pluginSecrets[key] : undefined,
        onBlocked: (blockedUrl, reason) => {
          ctx.appendLog(rec.id, 'warn', `Blocked HTTP request to ${blockedUrl}: ${reason}`)
        }
      })
    }
  )

  handle('stagehand-plugin:ws-connect', (evt, url: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.socketManager.connect(rec.id, evt.sender, url, rec.grantedPermissions)
  })

  handle('stagehand-plugin:ws-send', (evt, socketId: string, data: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    ctx.socketManager.send(rec.id, socketId, data)
  })

  handle('stagehand-plugin:ws-close', (evt, socketId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    ctx.socketManager.close(rec.id, socketId)
  })

  // Keep plugin CSP local-only. Resolve only badge images already seen in Twitch chat.
  const badgeImages = new Map<string, Promise<string | null>>()
  handlePermitted('stagehand-plugin:twitch-badge', 'twitch:chat:read', async (_rec, _evt, url: string) => {
    if (typeof url !== 'string' || !/^https:\/\/static-cdn\.jtvnw\.net\/badges\/v1\/[\w-]+\/[123]$/.test(url)) return null
    const cached = badgeImages.get(url)
    if (cached) return cached
    if (!ctx.twitchService.getChatHistory().some((msg) => msg.badges.some((badge) => badge.imageUrl === url))) return null
    const pending = fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      .then(async (response) => {
        if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') return null
        const bytes = Buffer.from(await response.arrayBuffer())
        return bytes.length <= 16384 ? 'data:image/png;base64,' + bytes.toString('base64') : null
      })
      .catch(() => null)
    if (badgeImages.size >= 256) badgeImages.delete(badgeImages.keys().next().value!)
    badgeImages.set(url, pending)
    const image = await pending
    if (!image) badgeImages.delete(url)
    return image
  })

  handlePermitted('stagehand-plugin:twitch-get-stream-info', 'twitch:stream:read', () =>
    ctx.twitchService.getStreamInfo()
  )
  handlePermitted('stagehand-plugin:twitch-get-chat-settings', 'twitch:stream:read', () =>
    ctx.twitchService.getChatSettings()
  )
  handlePermitted(
    'stagehand-plugin:twitch-update-chat-settings',
    'twitch:stream:write',
    (_rec, _evt, patch: Partial<ChatSettings>) => ctx.twitchService.updateChatSettings(patch)
  )
  handlePermitted('stagehand-plugin:twitch-get-rewards', 'twitch:events:read', () =>
    ctx.twitchService.getChannelPointRewards()
  )
  handlePermitted(
    'stagehand-plugin:twitch-send-chat',
    'twitch:chat:send',
    (_rec, _evt, message: string, replyParentMessageId?: string) =>
      ctx.twitchService.sendChatMessage(message, replyParentMessageId)
  )
  handlePermitted(
    'stagehand-plugin:twitch-send-announcement',
    'twitch:chat:send',
    (_rec, _evt, message: string, color?: AnnouncementColor) =>
      ctx.twitchService.sendAnnouncement(message, color)
  )
  handlePermitted(
    'stagehand-plugin:twitch-create-marker',
    'twitch:stream:write',
    (_rec, _evt, description?: string) => ctx.twitchService.createStreamMarker(description)
  )
  handlePermitted(
    'stagehand-plugin:twitch-update-stream-info',
    'twitch:stream:write',
    (_rec, _evt, patch: { title?: string; categoryId?: string; tags?: string[] }) =>
      ctx.twitchService.updateStreamInfo(patch)
  )
  handlePermitted(
    'stagehand-plugin:twitch-run-commercial',
    'twitch:stream:write',
    (_rec, _evt, length: 30 | 60 | 90 | 120 | 150 | 180) =>
      ctx.twitchService.runCommercial(length)
  )
  handlePermitted(
    'stagehand-plugin:twitch-shoutout',
    'twitch:stream:write',
    (_rec, _evt, targetLogin: string) => ctx.twitchService.shoutout(targetLogin)
  )
  handlePermitted(
    'stagehand-plugin:twitch-update-redemption',
    'twitch:stream:write',
    (_rec, _evt, rewardId: string, redemptionId: string, status: 'FULFILLED' | 'CANCELED') =>
      ctx.twitchService.updateRedemptionStatus(rewardId, redemptionId, status)
  )
  handlePermitted(
    'stagehand-plugin:twitch-update-reward',
    'twitch:stream:write',
    (_rec, _evt, rewardId: string, patch: TwitchRewardPatch) =>
      ctx.twitchService.updateReward(rewardId, patch)
  )
  handlePermitted('stagehand-plugin:twitch-create-clip', 'twitch:stream:write', () =>
    ctx.twitchService.createClip()
  )
  handlePermitted(
    'stagehand-plugin:twitch-voting-results',
    'twitch:stream:write',
    (_rec, _evt, kind: 'poll' | 'prediction', id: string) => ctx.twitchService.getVotingResults(kind, id)
  )
  handlePermitted(
    'stagehand-plugin:twitch-create-poll',
    'twitch:stream:write',
    (_rec, _evt, input: TwitchPollInput) => ctx.twitchService.createPoll(input)
  )
  handlePermitted(
    'stagehand-plugin:twitch-create-prediction',
    'twitch:stream:write',
    (_rec, _evt, input: TwitchPredictionInput) => ctx.twitchService.createPrediction(input)
  )
  handlePermitted(
    'stagehand-plugin:twitch-ban-user',
    'twitch:mod',
    (_rec, _evt, input: { userId: string; durationSeconds?: number; reason?: string }) =>
      ctx.twitchService.banUser(input)
  )
  handlePermitted(
    'stagehand-plugin:twitch-unban-user',
    'twitch:mod',
    (_rec, _evt, userId: string) => ctx.twitchService.unbanUser(userId)
  )
  handlePermitted(
    'stagehand-plugin:twitch-delete-message',
    'twitch:mod',
    (_rec, _evt, messageId: string) => ctx.twitchService.deleteMessage(messageId)
  )

  handlePermitted(
    'stagehand-plugin:commands-register',
    'twitch:chat:read',
    (rec, evt, def: ChatCommandDefinition) =>
      ctx.commandRegistry.register(rec.id, rec.manifest.name, evt.sender.id, def)
  )
  handlePermitted(
    'stagehand-plugin:commands-unregister',
    'twitch:chat:read',
    (rec, _evt, trigger: string) => ctx.commandRegistry.unregister(rec.id, trigger)
  )
  handlePermitted('stagehand-plugin:commands-list', 'twitch:chat:read', () =>
    ctx.commandRegistry.list()
  )

  handlePermitted('stagehand-plugin:hotkeys-list', 'hotkeys', (rec) =>
    ctx.hotkeyManager.getBindings(rec.id)
  )

  handlePermitted(
    'stagehand-plugin:bus-expose',
    'plugins:bus',
    (rec, evt, action: string, description?: string) => {
      ctx.pluginBus.exposeAction(rec.id, rec.manifest.name, evt.sender.id, action, description)
    }
  )
  handlePermitted('stagehand-plugin:bus-unexpose', 'plugins:bus', (rec, _evt, action: string) => {
    ctx.pluginBus.removeAction(rec.id, action)
  })
  handlePermitted('stagehand-plugin:bus-list-actions', 'plugins:bus', () =>
    ctx.pluginBus.listActions()
  )
  handlePermitted(
    'stagehand-plugin:bus-emit',
    'plugins:bus',
    (rec, _evt, topic: string, payload?: unknown) => {
      const busEvent = ctx.pluginBus.createEvent(rec.id, rec.manifest.name, topic, payload)
      ctx.broadcastBusEvent(busEvent)
    }
  )

  handlePermitted(
    'stagehand-plugin:bus-invoke',
    'plugins:bus',
    async (rec, _evt, targetPluginId: string, action: string, payload?: unknown) => {
      if (typeof targetPluginId !== 'string' || !targetPluginId.trim()) {
        return { ok: false, error: 'Target plugin ID is required.' }
      }
      if (typeof action !== 'string' || !action.trim()) {
        return { ok: false, error: 'Bus action name is required.' }
      }
      if (payload !== undefined) {
        let serialized: string | undefined
        try {
          serialized = JSON.stringify(payload)
        } catch {
          return { ok: false, error: 'Bus payload must be JSON-serializable.' }
        }
        if (
          serialized !== undefined &&
          Buffer.byteLength(serialized, 'utf-8') > MAX_BUS_PAYLOAD_BYTES
        ) {
          return {
            ok: false,
            error: `Bus payload exceeds maximum size of ${MAX_BUS_PAYLOAD_BYTES} bytes (256 KB).`
          }
        }
      }

      const cleanTargetId = targetPluginId.trim()
      const cleanAction = action.trim()
      const targetRec = ctx.getEnabledPlugin(cleanTargetId)
      if (!targetRec || !hasPermission(targetRec.grantedPermissions, 'plugins:bus')) {
        return { ok: false, error: `Plugin "${cleanTargetId}" is not available on the plugin bus.` }
      }

      const owner = ctx.pluginBus.findActionOwner(cleanTargetId, cleanAction)
      if (!owner) {
        return {
          ok: false,
          error: `Action "${cleanAction}" is not exposed by plugin "${cleanTargetId}".`
        }
      }

      const targetWc = ctx.findPluginWebContents(cleanTargetId, owner.ownerWcId)
      if (!targetWc || targetWc.isDestroyed()) {
        return {
          ok: false,
          error: `Target plugin "${cleanTargetId}" handler is no longer running.`
        }
      }

      const requestId = randomUUID()
      const expectedOwnerWcId = owner.ownerWcId
      return new Promise<ActionResult<unknown>>((resolve) => {
        const timer = setTimeout(() => {
          pendingBusRpcs.delete(requestId)
          resolve({
            ok: false,
            error: `Plugin bus action "${cleanTargetId}:${cleanAction}" timed out.`
          })
        }, 15_000)
        pendingBusRpcs.set(requestId, { resolve, timer, expectedWorkerWcId: expectedOwnerWcId })
        targetWc.send('stagehand-plugin:bus-action-request', {
          requestId,
          action: cleanAction,
          payload,
          fromPluginId: rec.id,
          fromPluginName: rec.manifest.name
        })
      })
    }
  )

  on(
    'stagehand-plugin:bus-action-response',
    (evt, res: { requestId: string; ok: boolean; data?: unknown; error?: string }) => {
      if (!res || typeof res.requestId !== 'string') return
      const pending = pendingBusRpcs.get(res.requestId)
      if (!pending) return
      if (evt.sender.id !== pending.expectedWorkerWcId) return
      clearTimeout(pending.timer)
      pendingBusRpcs.delete(res.requestId)
      pending.resolve({ ok: Boolean(res.ok), data: res.data, error: res.error })
    }
  )

  handlePermitted(
    'stagehand-plugin:activity-push',
    'activity:write',
    (rec, _evt, input: StagehandActivityPushInput) => {
      if (!ctx.pushPluginActivityEvent) {
        throw new Error('Activity feed publishing is not available.')
      }
      return ctx.pushPluginActivityEvent(rec, input)
    }
  )

  // Plugin UI Helpers (bounded & rate-limited, no extra dangerous permission needed)
  handle(
    'stagehand-plugin:ui-toast',
    (
      evt,
      opts: { level?: 'info' | 'success' | 'warn' | 'error'; title: string; description?: string }
    ) => {
      const rec = ctx.requireCaller(evt.sender.id)
      ctx.emitPluginToast(rec, opts)
    }
  )

  handle('stagehand-plugin:ui-set-badge', (evt, badge: string | null) => {
    const rec = ctx.requireCaller(evt.sender.id)
    ctx.setPluginBadge(rec.id, badge)
  })

  handle(
    'stagehand-plugin:ui-register-palette-command',
    (evt, cmd: { id: string; label: string; description?: string; keywords?: string }) => {
      const rec = ctx.requireCaller(evt.sender.id)
      ctx.registerPaletteCommand(rec, evt.sender.id, cmd)
    }
  )

  handle('stagehand-plugin:ui-unregister-palette-command', (evt, commandId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    ctx.unregisterPaletteCommand(rec.id, commandId)
  })

  handle('stagehand-plugin:settings-get-all', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.resolveEffectiveSettings(rec)
  })

  handle('stagehand-plugin:settings-get', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const settings = ctx.resolveEffectiveSettings(rec)
    return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined
  })

  handle('stagehand-plugin:secrets-has', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const secrets = ctx.getPluginSecrets(rec.id)
    return Boolean(Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : undefined)
  })

  handlePermitted('stagehand-plugin:secrets-get', 'secrets', (rec, evt, key: string) => {
    const identity = ctx.getSenderIdentity(evt.sender.id)
    if (identity?.role !== 'worker') {
      throw new Error('Secrets can only be read by a plugin background worker.')
    }
    const secrets = ctx.getPluginSecrets(rec.id)
    return (Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : null) ?? null
  })

  handle('stagehand-plugin:storage-get-all', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return readPluginStorageSafe(ctx.getPluginStoragePath(rec.id))
  })

  handle('stagehand-plugin:storage-get', (evt, key: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!isSafeStorageKey(key)) {
      throw new Error('Invalid storage key.')
    }
    const data = readPluginStorageSafe(ctx.getPluginStoragePath(rec.id))
    return data[key]
  })

  handle('stagehand-plugin:storage-set', (evt, key: unknown, value: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!isSafeStorageKey(key)) {
      throw new Error('Invalid storage key.')
    }
    const filePath = ctx.getPluginStoragePath(rec.id)
    const data = readPluginStorageSafe(filePath)
    data[key] = value
    writePluginStorageSafe(filePath, data)
  })

  handle('stagehand-plugin:storage-delete', (evt, key: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!isSafeStorageKey(key)) {
      throw new Error('Invalid storage key.')
    }
    const filePath = ctx.getPluginStoragePath(rec.id)
    const data = readPluginStorageSafe(filePath)
    delete data[key]
    writePluginStorageSafe(filePath, data)
  })

  handlePermitted('stagehand-plugin:overlay-get-base-url', 'overlay', (rec) =>
    ctx.overlayServer.getBaseUrl(rec.id)
  )

  handlePermitted('stagehand-plugin:overlay-set-state', 'overlay', (rec, _evt, state: unknown) =>
    ctx.overlayServer.setState(rec.id, state)
  )

  async function invokeWorker(pluginId: string, channel: string, payload: unknown): Promise<ActionResult<unknown>> {
    const readyPromise = ctx.getWorkerReadyPromise(pluginId)
    if (readyPromise) {
      await Promise.race([
        readyPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 5_000))
      ])
    }
    const worker = ctx.getWorkerWindow(pluginId)
    if (!worker || worker.isDestroyed()) {
      return {
        ok: false,
        error: 'Plugin background worker is not running.'
      }
    }

    const requestId = randomUUID()
    const expectedWorkerWcId = worker.webContents.id
    return new Promise<ActionResult<unknown>>((resolve) => {
      const timer = setTimeout(() => {
        pendingRpcs.delete(requestId)
        resolve({ ok: false, error: `Plugin RPC "${channel}" timed out.` })
      }, 15_000)
      pendingRpcs.set(requestId, { resolve, timer, expectedWorkerWcId })
      worker.webContents.send('stagehand-plugin:rpc-request', { requestId, channel, payload })
    })
  }

  handle(
    'stagehand-plugin:rpc-invoke',
    (evt, channel: string, payload?: unknown) => {
      const rec = ctx.requireCaller(evt.sender.id)
      return invokeWorker(rec.id, channel, payload)
    }
  )

  on(
    'stagehand-plugin:rpc-response',
    (evt, res: { requestId: string; ok: boolean; data?: unknown; error?: string }) => {
      const pending = pendingRpcs.get(res.requestId)
      if (!pending) return
      if (evt.sender.id !== pending.expectedWorkerWcId) return
      clearTimeout(pending.timer)
      pendingRpcs.delete(res.requestId)
      pending.resolve({ ok: res.ok, data: res.data, error: res.error })
    }
  )

  on('stagehand-plugin:rpc-emit', (evt, channel: string, payload?: unknown) => {
    const identity = ctx.getSenderIdentity(evt.sender.id)
    if (!identity) return
    const panels = ctx.getPanelWebContents(identity.pluginId)
    if (!panels) return
    for (const wc of panels) {
      if (!wc.isDestroyed()) {
        wc.send('stagehand-plugin:rpc-event', { channel, payload })
      }
    }
  })

  on(
    'stagehand-plugin:log',
    (evt, level: 'info' | 'warn' | 'error', message: string) => {
      const identity = ctx.getSenderIdentity(evt.sender.id)
      if (!identity) return
      ctx.appendLog(identity.pluginId, level, String(message ?? ''))
    }
  )

  handle('stagehand-plugin:open-external', (evt, url: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const identity = ctx.getSenderIdentity(evt.sender.id)
    if (identity?.role !== 'panel') {
      throw new Error('External links can only be opened from a plugin UI panel.')
    }
    const safeUrl = parseSafeExternalUrl(url)
    if (!safeUrl) {
      return false
    }
    const now = Date.now()
    const windowStart = now - OPEN_EXTERNAL_RATE_LIMIT_WINDOW_MS
    const recent = (openExternalTimestamps.get(rec.id) ?? []).filter((t) => t > windowStart)
    if (recent.length >= OPEN_EXTERNAL_RATE_LIMIT_MAX) {
      openExternalTimestamps.set(rec.id, recent)
      throw new Error(
        `External link rate limit exceeded (max ${OPEN_EXTERNAL_RATE_LIMIT_MAX} links per ${OPEN_EXTERNAL_RATE_LIMIT_WINDOW_MS / 1000}s).`
      )
    }
    recent.push(now)
    openExternalTimestamps.set(rec.id, recent)
    return openSafeExternal(safeUrl)
  })

  handle('stagehand-plugin:open-setup', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.openPluginSettings(rec.id)
  })

  // Per-plugin Local Media Asset Library (user-confirmed picker, sandboxed per plugin)
  handle(
    'stagehand-plugin:media-pick',
    async (evt, rawOptions?: StagehandMediaPickOptions): Promise<StagehandMediaAsset[]> => {
      const rec = ctx.requireCaller(evt.sender.id)
      const options = sanitizeMediaPickOptions(rawOptions)
      const parentWindow = BrowserWindow.fromWebContents(evt.sender) ?? undefined
      return ctx.pickPluginMedia(rec.id, options, parentWindow)
    }
  )

  handle('stagehand-plugin:media-list', async (evt): Promise<StagehandMediaAsset[]> => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.listPluginMedia(rec.id)
  })

  handle('stagehand-plugin:media-delete', (evt, assetId: unknown): boolean => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!isValidMediaAssetId(assetId)) {
      throw new Error('Invalid media asset ID.')
    }
    return ctx.deletePluginMedia(rec.id, assetId)
  })

  return {
    invokeWorker,
    dispose: () => {
      for (const ch of handledChannels) {
        ipcMain.removeHandler(ch)
      }
      handledChannels.length = 0
      for (const { channel, listener } of registeredListeners) {
        ipcMain.removeListener(channel, listener)
      }
      registeredListeners.length = 0
      for (const [, pending] of pendingRpcs) {
        clearTimeout(pending.timer)
        pending.resolve({ ok: false, error: 'Application shutting down' })
      }
      pendingRpcs.clear()
      for (const [, pending] of pendingBusRpcs) {
        clearTimeout(pending.timer)
        pending.resolve({ ok: false, error: 'Application shutting down' })
      }
      pendingBusRpcs.clear()
      openExternalTimestamps.clear()
    }
  }
}
