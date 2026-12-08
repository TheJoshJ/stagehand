import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import type { PluginPermission } from '@shared/plugin-types'
import { isUrlAllowedByPermissions } from './permissions'

interface ManagedSocket {
  id: string
  pluginId: string
  ownerWc: WebContents
  ws: WebSocket
}

const MAX_SOCKETS_PER_PLUGIN = 8

/**
 * Permission-gated WebSocket broker for sandboxed plugins.
 * Allows plugins with explicit `network:ws://...` or `network:wss://...` grants
 * (e.g. OBS WebSocket v5 at ws://127.0.0.1:4455/*) to connect without relaxing
 * the sandbox's `connect-src 'none'` CSP.
 */
export class PluginSocketManager {
  private sockets = new Map<string, ManagedSocket>()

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

  connect(
    pluginId: string,
    ownerWc: WebContents,
    rawUrl: string,
    grantedPermissions: readonly PluginPermission[]
  ): { socketId: string } {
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

    let pluginCount = 0
    for (const s of this.sockets.values()) {
      if (s.pluginId === pluginId) pluginCount++
    }
    if (pluginCount >= MAX_SOCKETS_PER_PLUGIN) {
      throw new Error(`Too many open WebSocket connections (max ${MAX_SOCKETS_PER_PLUGIN}).`)
    }

    const socketId = randomUUID()
    const ws = new WebSocket(parsed.toString())
    const entry: ManagedSocket = { id: socketId, pluginId, ownerWc, ws }
    this.sockets.set(socketId, entry)

    ws.addEventListener('open', () => {
      this.emit(entry, { socketId, type: 'open' })
    })

    ws.addEventListener('message', (event) => {
      const data = typeof event.data === 'string' ? event.data : String(event.data ?? '')
      this.emit(entry, { socketId, type: 'message', data })
    })

    ws.addEventListener('error', () => {
      this.emit(entry, { socketId, type: 'error', error: 'WebSocket connection error' })
    })

    ws.addEventListener('close', (event) => {
      this.sockets.delete(socketId)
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
    entry.ws.send(String(data))
  }

  close(pluginId: string, socketId: string): void {
    const entry = this.sockets.get(socketId)
    if (!entry || entry.pluginId !== pluginId) return
    this.sockets.delete(socketId)
    try {
      entry.ws.close()
    } catch {
      // ignore
    }
  }

  closeForPlugin(pluginId: string): void {
    for (const [id, entry] of Array.from(this.sockets.entries())) {
      if (entry.pluginId !== pluginId) continue
      this.sockets.delete(id)
      try {
        entry.ws.close()
      } catch {
        // ignore
      }
    }
  }

  dispose(): void {
    for (const entry of this.sockets.values()) {
      try {
        entry.ws.close()
      } catch {
        // ignore
      }
    }
    this.sockets.clear()
  }
}
