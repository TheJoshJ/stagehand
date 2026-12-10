import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

import type { WebContents } from 'electron'
import {
  MAX_WS_MESSAGE_BYTES,
  MAX_WS_OUTBOUND_BYTES,
  PluginSocketManager
} from './pluginSockets'

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  static instances: FakeWebSocket[] = []

  url: string
  readyState = FakeWebSocket.OPEN
  closeCalls: Array<{ code?: number; reason?: string }> = []
  sent: string[] = []
  private listeners = new Map<string, Array<(event: unknown) => void>>()

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason })
    this.readyState = FakeWebSocket.CLOSED
  }

  emitEvent(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

class FakeWebContents extends EventEmitter {
  destroyed = false
  sentEvents: Array<{ channel: string; payload: Record<string, unknown> }> = []

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, payload: Record<string, unknown>): void {
    this.sentEvents.push({ channel, payload })
  }

  destroy(): void {
    this.destroyed = true
    this.emit('destroyed')
  }
}

describe('PluginSocketManager hardening', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('auto-closes and removes sockets when ownerWc emits destroyed', async () => {
    const manager = new PluginSocketManager()
    const panelWc = new FakeWebContents()
    const workerWc = new FakeWebContents()

    const perms = ['network:ws://127.0.0.1:4455/*'] as const
    const { socketId: panelSocket1 } = await manager.connect(
      'obs-plugin',
      panelWc as unknown as WebContents,
      'ws://127.0.0.1:4455/',
      perms
    )
    const { socketId: panelSocket2 } = await manager.connect(
      'obs-plugin',
      panelWc as unknown as WebContents,
      'ws://127.0.0.1:4455/events',
      perms
    )
    const { socketId: workerSocket } = await manager.connect(
      'obs-plugin',
      workerWc as unknown as WebContents,
      'ws://127.0.0.1:4455/worker',
      perms
    )

    expect(FakeWebSocket.instances).toHaveLength(3)
    const [ws1, ws2, ws3] = FakeWebSocket.instances

    panelWc.destroy()

    expect(ws1.closeCalls).toHaveLength(1)
    expect(ws2.closeCalls).toHaveLength(1)
    expect(ws3.closeCalls).toHaveLength(0)

    // Destroyed owner's sockets are removed from internal map (send throws)
    expect(() => manager.send('obs-plugin', panelSocket1, 'ping')).toThrow(/not found/i)
    expect(() => manager.send('obs-plugin', panelSocket2, 'ping')).toThrow(/not found/i)

    // Other owner's socket remains healthy
    manager.send('obs-plugin', workerSocket, 'still-alive')
    expect(ws3.sent).toEqual(['still-alive'])

    manager.dispose()
    expect(workerWc.listenerCount('destroyed')).toBe(0)
  })

  it('rejects oversized incoming frames > 2 MB with error + close(1009) and drops payload', async () => {
    const manager = new PluginSocketManager()
    const ownerWc = new FakeWebContents()
    const perms = ['network:ws://127.0.0.1:4455/*'] as const

    const { socketId } = await manager.connect(
      'obs-plugin',
      ownerWc as unknown as WebContents,
      'ws://127.0.0.1:4455/',
      perms
    )
    const ws = FakeWebSocket.instances[0]

    // Normal frame is forwarded
    ws.emitEvent('message', { data: 'hello' })
    expect(ownerWc.sentEvents).toHaveLength(1)
    expect(ownerWc.sentEvents[0].payload).toEqual({
      socketId,
      type: 'message',
      data: 'hello'
    })

    // Oversized frame (> 2 MB) triggers error + close(1009) and is NOT forwarded
    const oversized = 'x'.repeat(MAX_WS_MESSAGE_BYTES + 1)
    ws.emitEvent('message', { data: oversized })

    expect(ws.closeCalls).toEqual([{ code: 1009, reason: 'Message too big' }])
    expect(ownerWc.sentEvents).toHaveLength(2)
    expect(ownerWc.sentEvents[1].payload).toMatchObject({
      socketId,
      type: 'error'
    })
    expect(ownerWc.sentEvents.some((e) => e.payload.data === oversized)).toBe(false)
    expect(ownerWc.listenerCount('destroyed')).toBe(0)
    expect(() => manager.send('obs-plugin', socketId, 'after-oversized')).toThrow(/not found/i)
  })

  it('cleans up destroyed listeners on normal close without leaking across reconnect cycles', async () => {
    const manager = new PluginSocketManager()
    const ownerWc = new FakeWebContents()
    const perms = ['network:ws://127.0.0.1:4455/*'] as const

    for (let i = 0; i < 20; i++) {
      const { socketId } = await manager.connect(
        'obs-plugin',
        ownerWc as unknown as WebContents,
        'ws://127.0.0.1:4455/',
        perms
      )
      expect(ownerWc.listenerCount('destroyed')).toBe(1)

      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]
      if (i % 2 === 0) {
        // Remote close event
        ws.emitEvent('close', { code: 1000, reason: 'normal' })
      } else {
        // Explicit plugin close
        manager.close('obs-plugin', socketId)
      }
      expect(ownerWc.listenerCount('destroyed')).toBe(0)
    }
  })

  it('enforces the 1 MB outbound message size cap in send()', async () => {
    const manager = new PluginSocketManager()
    const ownerWc = new FakeWebContents()
    const perms = ['network:ws://127.0.0.1:4455/*'] as const

    const { socketId } = await manager.connect(
      'obs-plugin',
      ownerWc as unknown as WebContents,
      'ws://127.0.0.1:4455/',
      perms
    )
    const ws = FakeWebSocket.instances[0]

    const maxOk = 'a'.repeat(MAX_WS_OUTBOUND_BYTES)
    manager.send('obs-plugin', socketId, maxOk)
    expect(ws.sent).toHaveLength(1)

    const tooBig = 'a'.repeat(MAX_WS_OUTBOUND_BYTES + 1)
    expect(() => manager.send('obs-plugin', socketId, tooBig)).toThrow(/maximum size/i)
    expect(ws.sent).toHaveLength(1)

    manager.dispose()
  })

  it('enforces public DNS check for non-local hosts and skips it for explicit localhost grants', async () => {
    const dnsChecker = vi.fn(async (hostname: string) => {
      if (hostname === 'rebind.example.com') {
        throw new Error(`Blocked hostname resolving to private address: ${hostname}`)
      }
    })
    const manager = new PluginSocketManager({ assertPublicDns: dnsChecker })
    const ownerWc = new FakeWebContents()
    const perms = [
      'network:wss://rebind.example.com/*',
      'network:wss://stream.example.com/*',
      'network:ws://127.0.0.1:4455/*'
    ] as const

    // DNS-to-localhost SSRF rejected before constructing WebSocket
    await expect(
      manager.connect(
        'test-plugin',
        ownerWc as unknown as WebContents,
        'wss://rebind.example.com/ws',
        perms
      )
    ).rejects.toThrow(/private address/i)
    expect(dnsChecker).toHaveBeenCalledWith('rebind.example.com')
    expect(FakeWebSocket.instances).toHaveLength(0)

    // Public host that passes DNS guard connects normally
    const { socketId: pubId } = await manager.connect(
      'test-plugin',
      ownerWc as unknown as WebContents,
      'wss://stream.example.com/ws',
      perms
    )
    expect(dnsChecker).toHaveBeenCalledWith('stream.example.com')
    expect(FakeWebSocket.instances).toHaveLength(1)

    // Explicit localhost skips DNS guard
    dnsChecker.mockClear()
    const { socketId: localId } = await manager.connect(
      'test-plugin',
      ownerWc as unknown as WebContents,
      'ws://127.0.0.1:4455/',
      perms
    )
    expect(dnsChecker).not.toHaveBeenCalled()
    expect(FakeWebSocket.instances).toHaveLength(2)

    manager.close('test-plugin', pubId)
    manager.close('test-plugin', localId)
    manager.dispose()
  })
})
