import { contextBridge, ipcRenderer } from 'electron'

/**
 * Self-contained preload for sandboxed plugins (both hidden background workers
 * and optional left-rail UI panels).
 *
 * SECURITY:
 * - Zero local imports so this builds as a single self-contained file compatible
 *   with Electron `sandbox: true`.
 * - The main process identifies the calling plugin strictly from `event.sender.id`
 *   and enforces every granted permission on every IPC call.
 */

type Unsub = () => void
type RpcHandler = (payload: unknown) => unknown | Promise<unknown>

const rpcHandlers = new Map<string, RpcHandler>()
const rpcWaiters = new Map<string, Array<(handler: RpcHandler) => void>>()

function waitForRpcHandler(channel: string, timeoutMs: number): Promise<RpcHandler | null> {
  const existing = rpcHandlers.get(channel)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve) => {
    let settled = false
    const onRegistered = (handler: RpcHandler) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(handler)
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const list = rpcWaiters.get(channel)
      if (list) {
        const idx = list.indexOf(onRegistered)
        if (idx >= 0) list.splice(idx, 1)
        if (list.length === 0) rpcWaiters.delete(channel)
      }
      resolve(rpcHandlers.get(channel) ?? null)
    }, timeoutMs)
    let list = rpcWaiters.get(channel)
    if (!list) {
      list = []
      rpcWaiters.set(channel, list)
    }
    list.push(onRegistered)
  })
}

// Incoming RPC call routed from this plugin's UI panel -> this plugin's background worker
ipcRenderer.on(
  'stagehand-plugin:rpc-request',
  async (
    _event,
    req: { requestId: string; channel: string; payload: unknown }
  ) => {
    const handler = rpcHandlers.get(req.channel) ?? (await waitForRpcHandler(req.channel, 2000))
    if (!handler) {
      ipcRenderer.send('stagehand-plugin:rpc-response', {
        requestId: req.requestId,
        ok: false,
        error: `No handler registered for "${req.channel}"`
      })
      return
    }
    try {
      const data = await handler(req.payload)
      ipcRenderer.send('stagehand-plugin:rpc-response', {
        requestId: req.requestId,
        ok: true,
        data
      })
    } catch (err) {
      ipcRenderer.send('stagehand-plugin:rpc-response', {
        requestId: req.requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
)

function subscribe<T>(channel: string, cb: (payload: T) => void): Unsub {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const pluginApi = {
  getInfo: () => ipcRenderer.invoke('stagehand-plugin:get-info'),

  http: {
    /**
     * Permission-gated outbound HTTP(S) fetch executed by the trusted main process.
     * Supports `{{secret:keyName}}` placeholders inside header values.
     */
    fetch: (
      url: string,
      init?: {
        method?: string
        headers?: Record<string, string>
        body?: string
        timeoutMs?: number
      }
    ) => ipcRenderer.invoke('stagehand-plugin:http-fetch', url, init)
  },

  ws: {
    /** Permission-gated outbound WebSocket (requires `network:ws://...` or `network:wss://...`). */
    connect: (url: string) => ipcRenderer.invoke('stagehand-plugin:ws-connect', url),
    send: (socketId: string, data: string) =>
      ipcRenderer.invoke('stagehand-plugin:ws-send', socketId, data),
    close: (socketId: string) => ipcRenderer.invoke('stagehand-plugin:ws-close', socketId),
    onEvent: (
      cb: (event: {
        socketId: string
        type: 'open' | 'message' | 'close' | 'error'
        data?: string
        code?: number
        reason?: string
        error?: string
      }) => void
    ): Unsub => subscribe('stagehand-plugin:ws-event', cb)
  },

  twitch: {
    onEvent: (cb: (event: unknown) => void): Unsub => subscribe('stagehand-plugin:twitch-event', cb),
    onChat: (cb: (msg: unknown) => void): Unsub => subscribe('stagehand-plugin:twitch-chat', cb),
    getRewards: () => ipcRenderer.invoke('stagehand-plugin:twitch-get-rewards'),
    getStreamInfo: () => ipcRenderer.invoke('stagehand-plugin:twitch-get-stream-info'),
    sendChat: (message: string, replyParentMessageId?: string) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-send-chat', message, replyParentMessageId),
    sendAnnouncement: (message: string, color?: string) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-send-announcement', message, color),
    createMarker: (description?: string) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-create-marker', description),
    updateStreamInfo: (patch: { title?: string; categoryId?: string; tags?: string[] }) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-update-stream-info', patch),
    banUser: (input: { userId: string; durationSeconds?: number; reason?: string }) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-ban-user', input),
    unbanUser: (userId: string) => ipcRenderer.invoke('stagehand-plugin:twitch-unban-user', userId),
    deleteMessage: (messageId: string) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-delete-message', messageId)
  },

  settings: {
    getAll: () => ipcRenderer.invoke('stagehand-plugin:settings-get-all'),
    get: (key: string) => ipcRenderer.invoke('stagehand-plugin:settings-get', key),
    onChange: (cb: (values: Record<string, string | number | boolean>) => void): Unsub =>
      subscribe('stagehand-plugin:settings-changed', cb)
  },

  secrets: {
    has: (key: string) => ipcRenderer.invoke('stagehand-plugin:secrets-has', key),
    get: (key: string) => ipcRenderer.invoke('stagehand-plugin:secrets-get', key)
  },

  storage: {
    getAll: () => ipcRenderer.invoke('stagehand-plugin:storage-get-all'),
    get: (key: string) => ipcRenderer.invoke('stagehand-plugin:storage-get', key),
    set: (key: string, value: unknown) => ipcRenderer.invoke('stagehand-plugin:storage-set', key, value),
    delete: (key: string) => ipcRenderer.invoke('stagehand-plugin:storage-delete', key)
  },

  overlay: {
    /** Returns the plugin's localhost OBS Browser Source base URL (requires `overlay` permission). */
    getBaseUrl: () => ipcRenderer.invoke('stagehand-plugin:overlay-get-base-url'),
    /** Publishes JSON state to `/state.json` and pushes an instant SSE event to connected OBS overlays. */
    setState: (state: unknown) => ipcRenderer.invoke('stagehand-plugin:overlay-set-state', state)
  },

  ipc: {
    /** Register a handler inside the background worker callable from this plugin's panel UI. */
    handle: (channel: string, handler: RpcHandler): Unsub => {
      rpcHandlers.set(channel, handler)
      const waiters = rpcWaiters.get(channel)
      if (waiters) {
        rpcWaiters.delete(channel)
        for (const fn of waiters) fn(handler)
      }
      return () => {
        if (rpcHandlers.get(channel) === handler) {
          rpcHandlers.delete(channel)
        }
      }
    },
    /** Invoke a handler on this plugin's background worker from its panel UI. */
    invoke: (channel: string, payload?: unknown) =>
      ipcRenderer.invoke('stagehand-plugin:rpc-invoke', channel, payload),
    /** Emit an event from the background worker to this plugin's open panel UI(s). */
    emit: (channel: string, payload?: unknown) =>
      ipcRenderer.send('stagehand-plugin:rpc-emit', channel, payload),
    /** Listen for events emitted by this plugin's background worker. */
    on: (channel: string, cb: (payload: unknown) => void): Unsub => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        msg: { channel: string; payload: unknown }
      ) => {
        if (msg && msg.channel === channel) cb(msg.payload)
      }
      ipcRenderer.on('stagehand-plugin:rpc-event', listener)
      return () => {
        ipcRenderer.removeListener('stagehand-plugin:rpc-event', listener)
      }
    }
  },

  log: {
    info: (...args: unknown[]) =>
      ipcRenderer.send('stagehand-plugin:log', 'info', args.map((a) => formatArg(a)).join(' ')),
    warn: (...args: unknown[]) =>
      ipcRenderer.send('stagehand-plugin:log', 'warn', args.map((a) => formatArg(a)).join(' ')),
    error: (...args: unknown[]) =>
      ipcRenderer.send('stagehand-plugin:log', 'error', args.map((a) => formatArg(a)).join(' '))
  },

  openExternal: (url: string) => ipcRenderer.invoke('stagehand-plugin:open-external', url),
  openSetup: () => ipcRenderer.invoke('stagehand-plugin:open-setup')
}

function formatArg(val: unknown): string {
  if (typeof val === 'string') return val
  try {
    return JSON.stringify(val)
  } catch {
    return String(val)
  }
}

contextBridge.exposeInMainWorld('stagehandPlugin', pluginApi)
