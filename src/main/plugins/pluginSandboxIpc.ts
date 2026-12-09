import { randomUUID } from 'crypto'
import { ipcMain, shell, type BrowserWindow, type WebContents } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import type { ActionResult, AnnouncementColor } from '@shared/types'
import type {
  PluginHttpRequestInit,
  PluginHttpResponse,
  PluginManifest,
  PluginPermission
} from '@shared/plugin-types'
import { fetchWithSafeRedirects } from '../net/urlGuard'
import type { TwitchService } from '../twitch/twitchService'
import type { PluginOverlayServer } from './overlayServer'
import {
  hasPermission,
  isSafeStorageKey,
  isUrlAllowedByPermissions,
  resolveSecretPlaceholders
} from './permissions'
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
  getPluginSecrets: (pluginId: string) => Record<string, string>
  resolveEffectiveSettings: (rec: SandboxPluginRecord) => Record<string, string | number | boolean>
  getPluginStoragePath: (pluginId: string) => string
  socketManager: PluginSocketManager
  overlayServer: PluginOverlayServer
  twitchService: TwitchService
  getWorkerWindow: (pluginId: string) => BrowserWindow | undefined
  getWorkerReadyPromise: (pluginId: string) => Promise<void> | undefined
  getPanelWebContents: (pluginId: string) => Set<WebContents> | undefined
  appendLog: (pluginId: string, level: 'info' | 'warn' | 'error', message: string) => void
  openSetupWindow: (pluginId: string) => ActionResult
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

  ipcMain.handle('stagehand-plugin:get-info', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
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
  ipcMain.handle('stagehand-plugin:ws-connect', (evt, url: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.socketManager.connect(rec.id, evt.sender, url, rec.grantedPermissions)
  })

  ipcMain.handle('stagehand-plugin:ws-send', (evt, socketId: string, data: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    ctx.socketManager.send(rec.id, socketId, data)
  })

  ipcMain.handle('stagehand-plugin:ws-close', (evt, socketId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    ctx.socketManager.close(rec.id, socketId)
  })

  // Guarded Twitch APIs
  ipcMain.handle('stagehand-plugin:twitch-get-stream-info', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:read')) {
      throw new Error('Missing permission: twitch:stream:read')
    }
    return ctx.twitchService.getStreamInfo()
  })

  ipcMain.handle('stagehand-plugin:twitch-get-rewards', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:events:read')) {
      throw new Error('Missing permission: twitch:events:read')
    }
    return ctx.twitchService.getChannelPointRewards()
  })

  ipcMain.handle(
    'stagehand-plugin:twitch-send-chat',
    (evt, message: string, replyParentMessageId?: string) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:chat:send')) {
        throw new Error('Missing permission: twitch:chat:send')
      }
      return ctx.twitchService.sendChatMessage(message, replyParentMessageId)
    }
  )

  ipcMain.handle(
    'stagehand-plugin:twitch-send-announcement',
    (evt, message: string, color?: AnnouncementColor) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:chat:send')) {
        throw new Error('Missing permission: twitch:chat:send')
      }
      return ctx.twitchService.sendAnnouncement(message, color)
    }
  )

  ipcMain.handle('stagehand-plugin:twitch-create-marker', (evt, description?: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
      throw new Error('Missing permission: twitch:stream:write')
    }
    return ctx.twitchService.createStreamMarker(description)
  })

  ipcMain.handle(
    'stagehand-plugin:twitch-update-stream-info',
    (evt, patch: { title?: string; categoryId?: string; tags?: string[] }) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:stream:write')) {
        throw new Error('Missing permission: twitch:stream:write')
      }
      return ctx.twitchService.updateStreamInfo(patch)
    }
  )

  ipcMain.handle(
    'stagehand-plugin:twitch-ban-user',
    (evt, input: { userId: string; durationSeconds?: number; reason?: string }) => {
      const rec = ctx.requireCaller(evt.sender.id)
      if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
        throw new Error('Missing permission: twitch:mod')
      }
      return ctx.twitchService.banUser(input)
    }
  )

  ipcMain.handle('stagehand-plugin:twitch-unban-user', (evt, userId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
      throw new Error('Missing permission: twitch:mod')
    }
    return ctx.twitchService.unbanUser(userId)
  })

  ipcMain.handle('stagehand-plugin:twitch-delete-message', (evt, messageId: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'twitch:mod')) {
      throw new Error('Missing permission: twitch:mod')
    }
    return ctx.twitchService.deleteMessage(messageId)
  })

  // Plugin Settings
  ipcMain.handle('stagehand-plugin:settings-get-all', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.resolveEffectiveSettings(rec)
  })

  ipcMain.handle('stagehand-plugin:settings-get', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const settings = ctx.resolveEffectiveSettings(rec)
    return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined
  })

  // Plugin Secrets
  ipcMain.handle('stagehand-plugin:secrets-has', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    const secrets = ctx.getPluginSecrets(rec.id)
    return Boolean(Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : undefined)
  })

  ipcMain.handle('stagehand-plugin:secrets-get', (evt, key: string) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'secrets')) {
      throw new Error('Missing permission: secrets')
    }
    const secrets = ctx.getPluginSecrets(rec.id)
    return (Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : null) ?? null
  })

  // Namespaced Plugin KV Storage
  ipcMain.handle('stagehand-plugin:storage-get-all', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return readPluginStorageSafe(ctx.getPluginStoragePath(rec.id))
  })

  ipcMain.handle('stagehand-plugin:storage-get', (evt, key: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!isSafeStorageKey(key)) {
      throw new Error('Invalid storage key.')
    }
    const data = readPluginStorageSafe(ctx.getPluginStoragePath(rec.id))
    return data[key]
  })

  ipcMain.handle('stagehand-plugin:storage-set', (evt, key: unknown, value: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!isSafeStorageKey(key)) {
      throw new Error('Invalid storage key.')
    }
    const filePath = ctx.getPluginStoragePath(rec.id)
    const data = readPluginStorageSafe(filePath)
    data[key] = value
    writePluginStorageSafe(filePath, data)
  })

  ipcMain.handle('stagehand-plugin:storage-delete', (evt, key: unknown) => {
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
  ipcMain.handle('stagehand-plugin:overlay-get-base-url', async (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'overlay')) {
      throw new Error('Missing permission: overlay')
    }
    return ctx.overlayServer.getBaseUrl(rec.id)
  })

  ipcMain.handle('stagehand-plugin:overlay-set-state', async (evt, state: unknown) => {
    const rec = ctx.requireCaller(evt.sender.id)
    if (!hasPermission(rec.grantedPermissions, 'overlay')) {
      throw new Error('Missing permission: overlay')
    }
    return ctx.overlayServer.setState(rec.id, state)
  })

  // Intra-plugin RPC (panel.html -> same plugin's background worker)
  ipcMain.handle(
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

  ipcMain.on(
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

  ipcMain.on('stagehand-plugin:rpc-emit', (evt, channel: string, payload?: unknown) => {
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

  ipcMain.on(
    'stagehand-plugin:log',
    (evt, level: 'info' | 'warn' | 'error', message: string) => {
      const identity = ctx.getSenderIdentity(evt.sender.id)
      if (!identity) return
      ctx.appendLog(identity.pluginId, level, String(message ?? ''))
    }
  )

  ipcMain.handle('stagehand-plugin:open-external', (evt, url: string) => {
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

  ipcMain.handle('stagehand-plugin:open-setup', (evt) => {
    const rec = ctx.requireCaller(evt.sender.id)
    return ctx.openSetupWindow(rec.id)
  })

  return {
    dispose: () => {
      for (const [, pending] of pendingRpcs) {
        clearTimeout(pending.timer)
        pending.resolve({ ok: false, error: 'Application shutting down' })
      }
      pendingRpcs.clear()
    }
  }
}
