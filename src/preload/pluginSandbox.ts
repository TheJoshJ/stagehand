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
type CommandHandler = (invocation: unknown) => void | Promise<void>
type BusActionHandler = (
  payload: unknown,
  meta: { fromPluginId: string; fromPluginName: string }
) => unknown | Promise<unknown>
type PaletteCommandHandler = () => void | Promise<void>

const rpcHandlers = new Map<string, RpcHandler>()
const rpcWaiters = new Map<string, Array<(handler: RpcHandler) => void>>()
const commandHandlers = new Map<string, CommandHandler>()
const busActionHandlers = new Map<string, BusActionHandler>()
const paletteCommandHandlers = new Map<string, PaletteCommandHandler>()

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

// Incoming managed chat command trigger routed from main process
ipcRenderer.on(
  'stagehand-plugin:command-invoked',
  (_event, invocation: { trigger?: string } | undefined) => {
    if (!invocation || typeof invocation.trigger !== 'string') return
    const handler = commandHandlers.get(invocation.trigger)
    if (!handler) return
    try {
      const result = handler(invocation)
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        ;(result as Promise<unknown>).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          ipcRenderer.send(
            'stagehand-plugin:log',
            'error',
            `Command "${invocation.trigger}" failed: ${msg}`
          )
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      ipcRenderer.send(
        'stagehand-plugin:log',
        'error',
        `Command "${invocation.trigger}" failed: ${msg}`
      )
    }
  }
)

// Incoming cross-plugin bus action request routed from main process
ipcRenderer.on(
  'stagehand-plugin:bus-action-request',
  async (
    _event,
    req: {
      requestId: string
      action: string
      payload: unknown
      fromPluginId: string
      fromPluginName: string
    }
  ) => {
    const handler = busActionHandlers.get(req.action)
    if (!handler) {
      ipcRenderer.send('stagehand-plugin:bus-action-response', {
        requestId: req.requestId,
        ok: false,
        error: `No bus handler registered for "${req.action}"`
      })
      return
    }
    try {
      const data = await handler(req.payload, {
        fromPluginId: req.fromPluginId,
        fromPluginName: req.fromPluginName
      })
      ipcRenderer.send('stagehand-plugin:bus-action-response', {
        requestId: req.requestId,
        ok: true,
        data
      })
    } catch (err) {
      ipcRenderer.send('stagehand-plugin:bus-action-response', {
        requestId: req.requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
)

// Incoming Command Palette invocation routed from main process
ipcRenderer.on(
  'stagehand-plugin:palette-command-invoked',
  (_event, payload: { commandId?: string } | undefined) => {
    if (!payload || typeof payload.commandId !== 'string') return
    const handler = paletteCommandHandlers.get(payload.commandId)
    if (!handler) return
    try {
      const result = handler()
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        ;(result as Promise<unknown>).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          ipcRenderer.send(
            'stagehand-plugin:log',
            'error',
            `Palette command "${payload.commandId}" failed: ${msg}`
          )
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      ipcRenderer.send(
        'stagehand-plugin:log',
        'error',
        `Palette command "${payload.commandId}" failed: ${msg}`
      )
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
    getBadgeImage: (url: string) => ipcRenderer.invoke('stagehand-plugin:twitch-badge', url),
    onEvent: (cb: (event: unknown) => void): Unsub => subscribe('stagehand-plugin:twitch-event', cb),
    onChat: (cb: (msg: unknown) => void): Unsub => subscribe('stagehand-plugin:twitch-chat', cb),
    onStreamInfoChange: (cb: (info: unknown) => void): Unsub =>
      subscribe('stagehand-plugin:twitch-stream-info', cb),
    onChatDelete: (cb: (messageId: string) => void): Unsub =>
      subscribe('stagehand-plugin:twitch-chat-deleted', cb),
    getRewards: () => ipcRenderer.invoke('stagehand-plugin:twitch-get-rewards'),
    getStreamInfo: () => ipcRenderer.invoke('stagehand-plugin:twitch-get-stream-info'),
    getChatSettings: () => ipcRenderer.invoke('stagehand-plugin:twitch-get-chat-settings'),
    updateChatSettings: (patch: Record<string, unknown>) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-update-chat-settings', patch),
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
      ipcRenderer.invoke('stagehand-plugin:twitch-delete-message', messageId),
    runCommercial: (length: 30 | 60 | 90 | 120 | 150 | 180) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-run-commercial', length),
    shoutout: (targetLogin: string) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-shoutout', targetLogin),
    updateRedemptionStatus: (
      rewardId: string,
      redemptionId: string,
      status: 'FULFILLED' | 'CANCELED'
    ) =>
      ipcRenderer.invoke(
        'stagehand-plugin:twitch-update-redemption',
        rewardId,
        redemptionId,
        status
      ),
    updateReward: (
      rewardId: string,
      patch: {
        title?: string
        prompt?: string
        cost?: number
        isEnabled?: boolean
        isPaused?: boolean
      }
    ) => ipcRenderer.invoke('stagehand-plugin:twitch-update-reward', rewardId, patch),
    createClip: () => ipcRenderer.invoke('stagehand-plugin:twitch-create-clip'),
    getVotingResults: (kind: 'poll' | 'prediction', id: string) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-voting-results', kind, id),
    createPoll: (input: {
      title: string
      choices: string[]
      durationSeconds: number
      channelPointsPerVote?: number
    }) => ipcRenderer.invoke('stagehand-plugin:twitch-create-poll', input),
    createPrediction: (input: { title: string; outcomes: string[]; durationSeconds: number }) =>
      ipcRenderer.invoke('stagehand-plugin:twitch-create-prediction', input)
  },

  commands: {
    register: async (def: Record<string, unknown>, handler: CommandHandler): Promise<Unsub> => {
      if (typeof handler !== 'function') {
        throw new Error('Command handler must be a function.')
      }
      const registered = (await ipcRenderer.invoke(
        'stagehand-plugin:commands-register',
        def
      )) as { trigger: string }
      const trigger = registered.trigger
      commandHandlers.set(trigger, handler)
      return () => {
        if (commandHandlers.get(trigger) === handler) {
          commandHandlers.delete(trigger)
          void ipcRenderer.invoke('stagehand-plugin:commands-unregister', trigger).catch(() => {})
        }
      }
    },
    unregister: (trigger: string) => {
      if (typeof trigger === 'string') {
        const trimmed = trigger.trim().toLowerCase()
        if (trimmed) {
          const normalized = trimmed.startsWith('!') ? trimmed : `!${trimmed}`
          commandHandlers.delete(normalized)
        }
      }
      return ipcRenderer.invoke('stagehand-plugin:commands-unregister', trigger)
    },
    list: () => ipcRenderer.invoke('stagehand-plugin:commands-list'),
    onChange: (cb: (commands: unknown[]) => void): Unsub =>
      subscribe('stagehand-plugin:commands-changed', cb)
  },

  hotkeys: {
    list: () => ipcRenderer.invoke('stagehand-plugin:hotkeys-list'),
    onTrigger: (hotkeyId: string, cb: () => void): Unsub => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { hotkeyId?: string } | undefined
      ) => {
        if (payload && payload.hotkeyId === hotkeyId) {
          cb()
        }
      }
      ipcRenderer.on('stagehand-plugin:hotkey-triggered', listener)
      return () => {
        ipcRenderer.removeListener('stagehand-plugin:hotkey-triggered', listener)
      }
    },
    onChange: (cb: (bindings: unknown[]) => void): Unsub =>
      subscribe('stagehand-plugin:hotkeys-changed', cb)
  },

  obs: {
    getState: () => ipcRenderer.invoke('stagehand-plugin:obs-state'),
    command: (cmd: unknown) => ipcRenderer.invoke('stagehand-plugin:obs-command', cmd),
    addOverlay: (page = '', width = 800, height = 600) => ipcRenderer.invoke('stagehand-plugin:obs-overlay', page, width, height),
    onEvent: (cb: (event: unknown) => void): Unsub => subscribe('stagehand-plugin:obs-event', cb)
  },
  bus: {
    expose: async (
      action: string,
      handler: BusActionHandler,
      description?: string
    ): Promise<Unsub> => {
      if (typeof handler !== 'function') {
        throw new Error('Bus action handler must be a function.')
      }
      await ipcRenderer.invoke('stagehand-plugin:bus-expose', action, description)
      const key = typeof action === 'string' ? action.trim() : ''
      busActionHandlers.set(key, handler)
      return () => {
        if (busActionHandlers.get(key) === handler) {
          busActionHandlers.delete(key)
          void ipcRenderer.invoke('stagehand-plugin:bus-unexpose', key).catch(() => {})
        }
      }
    },
    invoke: (targetPluginId: string, action: string, payload?: unknown) =>
      ipcRenderer.invoke('stagehand-plugin:bus-invoke', targetPluginId, action, payload),
    listActions: () => ipcRenderer.invoke('stagehand-plugin:bus-list-actions'),
    emit: (topic: string, payload?: unknown) =>
      ipcRenderer.invoke('stagehand-plugin:bus-emit', topic, payload),
    on: (topic: string, cb: (event: unknown) => void): Unsub => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        evt: { topic?: string } | undefined
      ) => {
        if (evt && (topic === '*' || evt.topic === topic)) {
          cb(evt)
        }
      }
      ipcRenderer.on('stagehand-plugin:bus-event', listener)
      return () => {
        ipcRenderer.removeListener('stagehand-plugin:bus-event', listener)
      }
    }
  },

  activity: {
    /**
     * Pushes an external event (e.g. a tip/donation or custom milestone) into Stagehand's
     * native Activity Feed. Requires `activity:write` permission.
     */
    push: (input: {
      id?: string
      type?: 'tip' | 'custom'
      user: string
      userName?: string
      userId?: string
      headline: string
      message?: string
      timestamp?: number
      acknowledged?: boolean
      silent?: boolean
      meta?: {
        amount?: number
        currency?: string
        provider?: string
        source?: string
        isAnonymous?: boolean
        isTest?: boolean
      }
    }) => ipcRenderer.invoke('stagehand-plugin:activity-push', input)
  },

  ui: {
    toast: (options: {
      level?: 'info' | 'success' | 'warn' | 'error'
      title: string
      description?: string
    }) => ipcRenderer.invoke('stagehand-plugin:ui-toast', options),
    setBadge: (badge: string | null) =>
      ipcRenderer.invoke('stagehand-plugin:ui-set-badge', badge),
    registerPaletteCommand: async (
      cmd: { id: string; label: string; description?: string; keywords?: string },
      handler: PaletteCommandHandler
    ): Promise<Unsub> => {
      if (typeof handler !== 'function') {
        throw new Error('Palette command handler must be a function.')
      }
      await ipcRenderer.invoke('stagehand-plugin:ui-register-palette-command', cmd)
      const commandId = typeof cmd?.id === 'string' ? cmd.id.trim() : ''
      paletteCommandHandlers.set(commandId, handler)
      return () => {
        if (paletteCommandHandlers.get(commandId) === handler) {
          paletteCommandHandlers.delete(commandId)
          void ipcRenderer
            .invoke('stagehand-plugin:ui-unregister-palette-command', commandId)
            .catch(() => {})
        }
      }
    }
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

  media: {
    /** Opens a native file picker to import local images, audio, or video into this plugin's private media library. */
    pick: (options?: {
      accept?: 'image' | 'audio' | 'video' | 'all'
      multiple?: boolean
      title?: string
    }) => ipcRenderer.invoke('stagehand-plugin:media-pick', options),
    /** Lists all media assets currently stored in this plugin's private media library. */
    list: () => ipcRenderer.invoke('stagehand-plugin:media-list'),
    /** Deletes a previously imported media asset by ID from this plugin's private media library. */
    delete: (assetId: string) => ipcRenderer.invoke('stagehand-plugin:media-delete', assetId)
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
