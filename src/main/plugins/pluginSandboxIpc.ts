import { randomUUID } from 'crypto'
import {
  BrowserWindow,
  ipcMain,
  shell,
  type IpcMainEvent,
  type WebContents
} from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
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
import { fetchWithSafeRedirects } from '../net/urlGuard'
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
  openSetupWindow: (pluginId: string) => ActionResult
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
}

async function readResponseTextCapped(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {
        // ignore
      }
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
        } catch {
          // ignore
        }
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
  const initialCheck = isUrlAllowedByPermissions(options.url, options.grantedPermissions)
  if (!initialCheck.allowed) {
    options.onBlocked?.(options.url, initialCheck.reason)
    throw new Error(initialCheck.reason ?? 'Network permission denied.')
  }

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
      validateUrl: (u) => {
        const hopCheck = isUrlAllowedByPermissions(u.toString(), options.grantedPermissions)
        if (!hopCheck.allowed) {
          options.onBlocked?.(u.toString(), hopCheck.reason)
          throw new Error(hopCheck.reason ?? 'Network permission denied.')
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
  writeFileSync(filePath, serialized, 'utf-8')
}

export interface SandboxIpcController {
  dispose: () => void
}

export function registerSandboxIpc(ctx: SandboxIpcContext): SandboxIpcController {
  const pendingRpcs = new Map<string, PendingRpc>()
  const pendingBusRpcs = new Map<string, PendingRpc>()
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const on = (channel: string, listener: (evt: IpcMainEvent, ...args: any[]) => void) => {
    registeredListeners.push({ channel, listener })
    ipcMain.on(channel, listener)
  }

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

  // Permission-gated WebSockets (for OBS Studio WebSocket v5, local bridges, etc.)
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

  // Guarded Twitch APIs
  handle('stagehand-plugin:twitch-get-stream-info', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:read')) {
      throw new Error('Missing permission: twitch:stream:read')
    }
    return ctx.twitchService.getStreamInfo()
  })

  handle('stagehand-plugin:twitch-get-chat-settings', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:read')) {
      throw new Error('Missing permission: twitch:stream:read')
    }
    return ctx.twitchService.getChatSettings()
  })

  handle('stagehand-plugin:twitch-update-chat-settings', (evt, patch: Partial<ChatSettings>) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.updateChatSettings(patch)
  })

  handle('stagehand-plugin:twitch-get-rewards', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:events:read')) {
      throw new Error('Missing permission: twitch:events:read')
    }
    return ctx.twitchService.getChannelPointRewards()
  })

  handle(
    'stagehand-plugin:twitch-send-chat',
    (evt, message: string, replyParentMessageId?: string) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:chat:send')) {
        throw new Error('Missing permission: twitch:chat:send')
      }
      return ctx.twitchService.sendChatMessage(message, replyParentMessageId)
    }
  )

  handle(
    'stagehand-plugin:twitch-send-announcement',
    (evt, message: string, color?: AnnouncementColor) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:chat:send')) {
        throw new Error('Missing permission: twitch:chat:send')
      }
      return ctx.twitchService.sendAnnouncement(message, color)
    }
  )

  handle('stagehand-plugin:twitch-create-marker', (evt, description?: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.createStreamMarker(description)
  })

  handle(
    'stagehand-plugin:twitch-update-stream-info',
    (evt, patch: { title?: string; categoryId?: string; tags?: string[] }) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
        throw new Error('Missing permission: twitch:stream:write')
      }
      return ctx.twitchService.updateStreamInfo(patch)
    }
  )

  handle(
    'stagehand-plugin:twitch-run-commercial',
    (evt, length: 30 | 60 | 90 | 120 | 150 | 180) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
        throw new Error('Missing permission: twitch:stream:write')
      }
      return ctx.twitchService.runCommercial(length)
    }
  )

  handle('stagehand-plugin:twitch-shoutout', (evt, targetLogin: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.shoutout(targetLogin)
  })

  handle(
    'stagehand-plugin:twitch-update-redemption',
    (evt, rewardId: string, redemptionId: string, status: 'FULFILLED' | 'CANCELED') => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
        throw new Error('Missing permission: twitch:stream:write')
      }
      return ctx.twitchService.updateRedemptionStatus(rewardId, redemptionId, status)
    }
  )

  handle('stagehand-plugin:twitch-update-reward', (evt, rewardId: string, patch: TwitchRewardPatch) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.updateReward(rewardId, patch)
  })

  handle('stagehand-plugin:twitch-create-clip', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.createClip()
  })

  handle('stagehand-plugin:twitch-create-poll', (evt, input: TwitchPollInput) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.createPoll(input)
  })

  handle('stagehand-plugin:twitch-create-prediction', (evt, input: TwitchPredictionInput) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.createPrediction(input)
  })

  handle(
    'stagehand-plugin:twitch-ban-user',
    (evt, input: { userId: string; durationSeconds?: number; reason?: string }) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
        throw new Error('Missing permission: twitch:mod')
      }
      return ctx.twitchService.banUser(input)
    }
  )

  handle('stagehand-plugin:twitch-unban-user', (evt, userId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
      throw new Error('Missing permission: twitch:mod')
    }
    return ctx.twitchService.unbanUser(userId)
  })

  handle('stagehand-plugin:twitch-delete-message', (evt, messageId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
      throw new Error('Missing permission: twitch:mod')
    }
    return ctx.twitchService.deleteMessage(messageId)
  })

  // Managed Chat Commands (requires `twitch:chat:read`)
  handle('stagehand-plugin:commands-register', (evt, def: ChatCommandDefinition) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:chat:read')) {
      throw new Error('Missing permission: twitch:chat:read')
    }
    return ctx.commandRegistry.register(rec.id, rec.manifest.name, evt.sender.id, def)
  })

  handle('stagehand-plugin:commands-unregister', (evt, trigger: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:chat:read')) {
      throw new Error('Missing permission: twitch:chat:read')
    }
    return ctx.commandRegistry.unregister(rec.id, trigger)
  })

  handle('stagehand-plugin:commands-list', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:chat:read')) {
      throw new Error('Missing permission: twitch:chat:read')
    }
    return ctx.commandRegistry.list()
  })

  // Global Hotkeys (requires `hotkeys`)
  handle('stagehand-plugin:hotkeys-list', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'hotkeys')) {
      throw new Error('Missing permission: hotkeys')
    }
    return ctx.hotkeyManager.getBindings(rec.id)
  })

  // Inter-plugin Event & Action Bus (requires `plugins:bus`)
  handle('stagehand-plugin:bus-expose', (evt, action: string, description?: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'plugins:bus')) {
      throw new Error('Missing permission: plugins:bus')
    }
    ctx.pluginBus.exposeAction(rec.id, rec.manifest.name, evt.sender.id, action, description)
  })

  handle('stagehand-plugin:bus-unexpose', (evt, action: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'plugins:bus')) {
      throw new Error('Missing permission: plugins:bus')
    }
    ctx.pluginBus.removeAction(rec.id, action)
  })

  handle('stagehand-plugin:bus-list-actions', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'plugins:bus')) {
      throw new Error('Missing permission: plugins:bus')
    }
    return ctx.pluginBus.listActions()
  })

  handle('stagehand-plugin:bus-emit', (evt, topic: string, payload?: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'plugins:bus')) {
      throw new Error('Missing permission: plugins:bus')
    }
    const busEvent = ctx.pluginBus.createEvent(rec.id, rec.manifest.name, topic, payload)
    ctx.broadcastBusEvent(busEvent)
  })

  handle(
    'stagehand-plugin:bus-invoke',
    async (evt, targetPluginId: string, action: string, payload?: unknown) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'plugins:bus')) {
        throw new Error('Missing permission: plugins:bus')
      }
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

  // Activity Feed Injection (requires `activity:write`)
  handle('stagehand-plugin:activity-push', (evt, input: StagehandActivityPushInput) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'activity:write')) {
      throw new Error('Missing permission: activity:write')
    }
    if (!ctx.pushPluginActivityEvent) {
      throw new Error('Activity feed publishing is not available.')
    }
    return ctx.pushPluginActivityEvent(rec, input)
  })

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

  // Plugin Settings
  handle('stagehand-plugin:settings-get-all', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.resolveEffectiveSettings(rec)
  })

  handle('stagehand-plugin:settings-get', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const settings = ctx.resolveEffectiveSettings(rec)
    return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined
  })

  // Plugin Secrets
  handle('stagehand-plugin:secrets-has', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const secrets = ctx.getPluginSecrets(rec.id)
    return Boolean(Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : undefined)
  })

  handle('stagehand-plugin:secrets-get', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'secrets')) {
      throw new Error('Missing permission: secrets')
    }
    const secrets = ctx.getPluginSecrets(rec.id)
    return (Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : null) ?? null
  })

  // Namespaced Plugin KV Storage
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

  // Local OBS Browser Source Overlay Server (requires `overlay` permission)
  handle('stagehand-plugin:overlay-get-base-url', async (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'overlay')) {
      throw new Error('Missing permission: overlay')
    }
    return ctx.overlayServer.getBaseUrl(rec.id)
  })

  handle('stagehand-plugin:overlay-set-state', async (evt, state: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'overlay')) {
      throw new Error('Missing permission: overlay')
    }
    return ctx.overlayServer.setState(rec.id, state)
  })

  // Intra-plugin RPC (panel.html -> same plugin's background worker)
  handle(
    'stagehand-plugin:rpc-invoke',
    async (evt, channel: string, payload?: unknown) => {
      const rec = ctx.requireCaller(evt.sender.id)
      const readyPromise = ctx.getWorkerReadyPromise(rec.id)
      if (readyPromise) {
        await Promise.race([
          readyPromise,
          new Promise<void>((resolve) => setTimeout(resolve, 5_000))
        ])
      }
      const worker = ctx.getWorkerWindow(rec.id)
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

  handle('stagehand-plugin:open-external', (evt, url: string) => {
    ctx.requireCaller(evt.sender.id)
    if (typeof url !== 'string') return undefined
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return shell.openExternal(parsed.toString())
      }
    } catch {
      // ignore invalid URL
    }
    return undefined
  })

  handle('stagehand-plugin:open-setup', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.openSetupWindow(rec.id)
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
    }
  }
}
