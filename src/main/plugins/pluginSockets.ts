import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import type { PluginPermission } from '@shared/plugin-types'
import { assertPublicDnsResolution, isPrivateOrLocalHost } from '../net/urlGuard'
import { isUrlAllowedByPermissions } from './permissions'

interface ManagedSocket {
  id: string
  pluginId: string
  ownerWc: WebContents
  ws: WebSocket
  closeEmitted: boolean
}

interface OwnerWatcher {
  socketIds: Set<string>
  onDestroyed: () => void
}

const MAX_SOCKETS_PER_PLUGIN = 8
export const MAX_WS_MESSAGE_BYTES = 2 * 1024 * 1024 // 2 MB
export const MAX_WS_OUTBOUND_BYTES = 1 * 1024 * 1024 // 1 MB

export interface PluginSocketManagerOptions {
  assertPublicDns?: (hostname: string) => Promise<void>
}

/**
 * Permission-gated WebSocket broker for sandboxed plugins.
 * Allows plugins with explicit `network:ws://...` or `network:wss://...` grants
 * (e.g. OBS WebSocket v5 at ws://127.0.0.1:4455/*) to connect without relaxing
 * the sandbox's `connect-src 'none'` CSP.
 */
export class PluginSocketManager {
  private sockets = new Map<string, ManagedSocket>()
  private ownerWatchers = new Map<WebContents, OwnerWatcher>()
  private readonly assertPublicDns: (hostname: string) => Promise<void>

  constructor(options?: PluginSocketManagerOptions) {
    this.assertPublicDns = options?.assertPublicDns ?? assertPublicDnsResolution
  }

  private emit(
    entry: ManagedSocket,
    payload: {
      socketId: string
      type: 'open' | 'message' | 'close' | 'error'
      data?: string
      code?: number
      reason?: string
      error?: string
    }
  ): void {
    if (!entry.ownerWc.isDestroyed()) {
      entry.ownerWc.send('stagehand-plugin:ws-event', payload)
    }
  }

  private watchOwner(ownerWc: WebContents, socketId: string): void {
    let watcher = this.ownerWatchers.get(ownerWc)
    if (!watcher) {
      const onDestroyed = () => {
        this.closeForOwner(ownerWc)
      }
      watcher = { socketIds: new Set(), onDestroyed }
      this.ownerWatchers.set(ownerWc, watcher)
      ownerWc.once('destroyed', onDestroyed)
    }
    watcher.socketIds.add(socketId)
  }

  private unwatchOwner(ownerWc: WebContents, socketId: string): void {
    const watcher = this.ownerWatchers.get(ownerWc)
    if (!watcher) return
    watcher.socketIds.delete(socketId)
    if (watcher.socketIds.size === 0) {
      this.ownerWatchers.delete(ownerWc)
      try {
        ownerWc.removeListener('destroyed', watcher.onDestroyed)
      } catch {}
    }
  }

  private closeForOwner(ownerWc: WebContents): void {
    const watcher = this.ownerWatchers.get(ownerWc)
    if (!watcher) return
    const ids = Array.from(watcher.socketIds)
    this.ownerWatchers.delete(ownerWc)
    try {
      ownerWc.removeListener('destroyed', watcher.onDestroyed)
    } catch {}
    for (const id of ids) {
      const entry = this.sockets.get(id)
      if (!entry) continue
      this.sockets.delete(id)
      try {
        entry.ws.close(1001, 'Owner window closed')
      } catch {}
    }
  }

  async connect(
    pluginId: string,
    ownerWc: WebContents,
    rawUrl: string,
    grantedPermissions: readonly PluginPermission[]
  ): Promise<{ socketId: string }> {
    if (ownerWc.isDestroyed()) {
      throw new Error('Cannot open WebSocket for a destroyed window.')
    }

    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new Error('Invalid WebSocket URL.')
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      throw new Error(`WebSocket URL must use ws:// or wss:// (got "${parsed.protocol}").`)
    }

    const check = isUrlAllowedByPermissions(rawUrl, grantedPermissions)
    if (!check.allowed) {
      throw new Error(check.reason ?? 'WebSocket network permission denied.')
    }

    if (!isPrivateOrLocalHost(parsed.hostname)) {
      await this.assertPublicDns(parsed.hostname)
    }

    if (ownerWc.isDestroyed()) {
      throw new Error('Cannot open WebSocket for a destroyed window.')
    }

    let pluginCount = 0
    for (const s of this.sockets.values()) {
      if (s.pluginId === pluginId) pluginCount++
    }
    if (pluginCount >= MAX_SOCKETS_PER_PLUGIN) {
      throw new Error(`Too many open WebSocket connections (max ${MAX_SOCKETS_PER_PLUGIN}).`)
    }

    const socketId = randomUUID()
    const ws = new WebSocket(parsed.toString())
    const entry: ManagedSocket = { id: socketId, pluginId, ownerWc, ws, closeEmitted: false }
    this.sockets.set(socketId, entry)
    this.watchOwner(ownerWc, socketId)

    ws.addEventListener('open', () => {
      if (!this.sockets.has(socketId)) return
      this.emit(entry, { socketId, type: 'open' })
    })

    ws.addEventListener('message', (event) => {
      if (!this.sockets.has(socketId)) return

      let byteLength: number
      let data: string
      if (typeof event.data === 'string') {
        byteLength = Buffer.byteLength(event.data, 'utf8')
        data = event.data
      } else if (Buffer.isBuffer(event.data) || ArrayBuffer.isView(event.data)) {
        byteLength = event.data.byteLength
        data =
          byteLength <= MAX_WS_MESSAGE_BYTES
            ? Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength).toString(
                'utf8'
              )
            : ''
      } else if (event.data instanceof ArrayBuffer) {
        byteLength = event.data.byteLength
        data = byteLength <= MAX_WS_MESSAGE_BYTES ? Buffer.from(event.data).toString('utf8') : ''
      } else {
        data = String(event.data ?? '')
        byteLength = Buffer.byteLength(data, 'utf8')
      }

      if (byteLength > MAX_WS_MESSAGE_BYTES) {
        this.emit(entry, {
          socketId,
          type: 'error',
          error: `WebSocket message exceeded maximum size of ${MAX_WS_MESSAGE_BYTES} bytes.`
        })
        this.sockets.delete(socketId)
        this.unwatchOwner(entry.ownerWc, socketId)
        try {
          ws.close(1009, 'Message too big')
        } catch {}
        return
      }

      this.emit(entry, { socketId, type: 'message', data })
    })

    ws.addEventListener('error', () => {
      if (!this.sockets.has(socketId)) return
      this.emit(entry, { socketId, type: 'error', error: 'WebSocket connection error' })
    })

    ws.addEventListener('close', (event) => {
      this.sockets.delete(socketId)
      this.unwatchOwner(entry.ownerWc, socketId)
      if (entry.closeEmitted) return
      entry.closeEmitted = true
      this.emit(entry, {
        socketId,
        type: 'close',
        code: event.code,
        reason: event.reason || undefined
      })
    })

    return { socketId }
  }

  send(pluginId: string, socketId: string, data: string): void {
    const entry = this.sockets.get(socketId)
    if (!entry || entry.pluginId !== pluginId) {
      throw new Error('WebSocket not found or not owned by this plugin.')
    }
    if (entry.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not open.')
    }
    const payload = String(data)
    if (Buffer.byteLength(payload, 'utf8') > MAX_WS_OUTBOUND_BYTES) {
      throw new Error(
        `Outbound WebSocket message exceeds maximum size of ${MAX_WS_OUTBOUND_BYTES} bytes.`
      )
    }
    entry.ws.send(payload)
  }

  close(pluginId: string, socketId: string): void {
    const entry = this.sockets.get(socketId)
    if (!entry || entry.pluginId !== pluginId) return
    this.sockets.delete(socketId)
    this.unwatchOwner(entry.ownerWc, socketId)
    try {
      entry.ws.close()
    } catch {}
  }

  closeForPlugin(pluginId: string): void {
    for (const [id, entry] of Array.from(this.sockets.entries())) {
      if (entry.pluginId !== pluginId) continue
      this.sockets.delete(id)
      this.unwatchOwner(entry.ownerWc, id)
      try {
        entry.ws.close()
      } catch {}
    }
  }

  dispose(): void {
    for (const [id, entry] of Array.from(this.sockets.entries())) {
      this.sockets.delete(id)
      this.unwatchOwner(entry.ownerWc, id)
      try {
        entry.ws.close()
      } catch {}
    }
    this.ownerWatchers.clear()
  }
}
