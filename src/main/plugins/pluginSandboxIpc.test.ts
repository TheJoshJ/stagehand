import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { WebContents } from 'electron'
import type { PluginPermission } from '@shared/plugin-types'
import type { TwitchService } from '../twitch/twitchService'
import { PluginCommandRegistry } from './commandRegistry'
import { PluginHotkeyManager } from './hotkeyManager'
import type { PluginOverlayServer } from './overlayServer'
import { MAX_BUS_PAYLOAD_BYTES, PluginBus } from './pluginBus'
import type { PluginSocketManager } from './pluginSockets'

const ipcHarness = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers = new Map<string, (evt: any, ...args: any[]) => unknown>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const listeners = new Map<string, Set<(evt: any, ...args: any[]) => void>>()
  return {
    handlers,
    listeners,
    ipcMain: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      handle: (ch: string, fn: (evt: any, ...args: any[]) => unknown) => {
        handlers.set(ch, fn)
      },
      removeHandler: (ch: string) => {
        handlers.delete(ch)
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      on: (ch: string, fn: (evt: any, ...args: any[]) => void) => {
        let set = listeners.get(ch)
        if (!set) {
          set = new Set()
          listeners.set(ch, set)
        }
        set.add(fn)
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      removeListener: (ch: string, fn: (evt: any, ...args: any[]) => void) => {
        listeners.get(ch)?.delete(fn)
      }
    }
  }
})

const browserWindowMock = vi.hoisted(() => ({
  fromWebContents: vi.fn(() => null as unknown)
}))

const shellMock = vi.hoisted(() => ({
  openExternal: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: browserWindowMock,
  ipcMain: ipcHarness.ipcMain,
  shell: shellMock,
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn(), isRegistered: vi.fn(() => false) }
}))

import {
  MAX_PLUGIN_HTTP_RESPONSE_BYTES,
  MAX_PLUGIN_STORAGE_BYTES,
  executePluginHttpFetch,
  readPluginStorageSafe,
  registerSandboxIpc,
  writePluginStorageSafe,
  type SandboxIpcContext,
  type SandboxPluginRecord
} from './pluginSandboxIpc'

describe('executePluginHttpFetch security controls', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('blocks redirects to ungranted hosts and localhost', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:8080/internal-admin' }
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    const onBlocked = vi.fn()

    await expect(
      executePluginHttpFetch({
        url: 'https://api.example.com/start',
        grantedPermissions: ['network:https://api.example.com/*'],
        getSecret: () => undefined,
        onBlocked,
        assertPublicDns: async () => {}
      })
    ).rejects.toThrow(/not granted/i)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onBlocked).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/internal-admin',
      expect.stringMatching(/not granted/i)
    )
  })

  it('strips secret-resolved headers, Authorization, and Cookie on cross-origin redirects to another granted host', async () => {
    const capturedHeaders: Array<Record<string, string>> = []

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      capturedHeaders.push({ ...((init?.headers as Record<string, string>) ?? {}) })

      if (url === 'https://api.example.com/auth') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn.other.example/resource' }
        })
      }

      return new Response('ok-body', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const res = await executePluginHttpFetch({
      url: 'https://api.example.com/auth',
      init: {
        headers: {
          'X-Api-Key': '{{secret:apiKey}}',
          Authorization: 'Bearer raw-token',
          Cookie: 'session=abc',
          'X-Public-Header': 'keep-me'
        }
      },
      grantedPermissions: [
        'network:https://api.example.com/*',
        'network:https://cdn.other.example/*'
      ],
      getSecret: (key) => (key === 'apiKey' ? 'super-secret-value' : undefined),
      assertPublicDns: async () => {}
    })

    expect(res.ok).toBe(true)
    expect(res.bodyText).toBe('ok-body')
    expect(capturedHeaders).toHaveLength(2)

    // Hop 0 (origin A) receives the resolved secret
    expect(capturedHeaders[0]['X-Api-Key']).toBe('super-secret-value')
    expect(capturedHeaders[0]['Authorization']).toBe('Bearer raw-token')
    expect(capturedHeaders[0]['Cookie']).toBe('session=abc')
    expect(capturedHeaders[0]['X-Public-Header']).toBe('keep-me')

    // Hop 1 (cross-origin B) has secret header, Authorization, and Cookie stripped
    expect(capturedHeaders[1]['X-Api-Key']).toBeUndefined()
    expect(capturedHeaders[1]['Authorization']).toBeUndefined()
    expect(capturedHeaders[1]['Cookie']).toBeUndefined()
    expect(capturedHeaders[1]['X-Public-Header']).toBe('keep-me')
  })

  it('rejects streamed responses exceeding the 5 MB safety cap', async () => {
    const chunkSize = 1024 * 1024 // 1 MB
    const chunk = new Uint8Array(chunkSize).fill(0x61) // 'a'
    let emitted = 0

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted < 6) {
          emitted += 1
          controller.enqueue(chunk)
        } else {
          controller.close()
        }
      }
    })

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    expect(6 * chunkSize).toBeGreaterThan(MAX_PLUGIN_HTTP_RESPONSE_BYTES)

    await expect(
      executePluginHttpFetch({
        url: 'https://api.example.com/huge',
        grantedPermissions: ['network:https://api.example.com/*'],
        getSecret: () => undefined,
        assertPublicDns: async () => {}
      })
    ).rejects.toThrow(/5 MB/i)
  })

  it('rejects non-http(s) protocols in executePluginHttpFetch even when ws permission is granted', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      executePluginHttpFetch({
        url: 'ws://127.0.0.1:4455/socket',
        grantedPermissions: ['network:ws://127.0.0.1:4455/*'],
        getSecret: () => undefined
      })
    ).rejects.toThrow(/not allowed for http/i)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('enforces public DNS check on initial and redirect hops while permitting explicit localhost grants', async () => {
    // 1. Initial hop DNS-to-localhost SSRF blocked before fetch
    const fetchMock1 = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock1)
    const dnsFailInitial = vi.fn(async (host: string) => {
      throw new Error(`Blocked hostname resolving to private address: ${host}`)
    })

    await expect(
      executePluginHttpFetch({
        url: 'https://rebind.example.com/data',
        grantedPermissions: ['network:https://rebind.example.com/*'],
        getSecret: () => undefined,
        assertPublicDns: dnsFailInitial
      })
    ).rejects.toThrow(/private address/i)
    expect(dnsFailInitial).toHaveBeenCalledWith('rebind.example.com')
    expect(fetchMock1).not.toHaveBeenCalled()

    // 2. Redirect hop DNS-to-localhost SSRF blocked before following redirect
    const fetchMock2 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'https://evil-rebind.example.com/admin' }
      })
    )
    vi.stubGlobal('fetch', fetchMock2)
    const dnsCheckHop = vi.fn(async (host: string) => {
      if (host === 'evil-rebind.example.com') {
        throw new Error(`Blocked hostname resolving to private address: ${host}`)
      }
    })

    await expect(
      executePluginHttpFetch({
        url: 'https://api.example.com/start',
        grantedPermissions: [
          'network:https://api.example.com/*',
          'network:https://evil-rebind.example.com/*'
        ],
        getSecret: () => undefined,
        assertPublicDns: dnsCheckHop
      })
    ).rejects.toThrow(/private address/i)
    expect(dnsCheckHop).toHaveBeenCalledWith('api.example.com')
    expect(dnsCheckHop).toHaveBeenCalledWith('evil-rebind.example.com')
    expect(fetchMock2).toHaveBeenCalledTimes(1)

    // 3. Explicit localhost grant skips public DNS check so local plugins like OBS keep working
    const fetchMock3 = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('local-ok'))
    vi.stubGlobal('fetch', fetchMock3)
    const dnsMustNotRun = vi.fn(async () => {
      throw new Error('Should not run DNS guard on explicit localhost')
    })

    const localRes = await executePluginHttpFetch({
      url: 'http://127.0.0.1:4455/status',
      grantedPermissions: ['network:http://127.0.0.1:4455/*'],
      getSecret: () => undefined,
      assertPublicDns: dnsMustNotRun
    })
    expect(localRes.ok).toBe(true)
    expect(localRes.bodyText).toBe('local-ok')
    expect(dnsMustNotRun).not.toHaveBeenCalled()
  })

  it('reads plugin storage into a null-prototype object and enforces the 2 MB write cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stagehand-storage-test-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'plugin.json')

    writeFileSync(
      filePath,
      '{"__proto__":{"polluted":true},"constructor":"bad","safeKey":"ok"}',
      'utf-8'
    )

    const loaded = readPluginStorageSafe(filePath)
    expect(Object.getPrototypeOf(loaded)).toBeNull()
    expect(loaded['safeKey']).toBe('ok')
    expect(loaded['__proto__']).toBeUndefined()
    expect(loaded['constructor']).toBeUndefined()
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()

    const huge = Object.create(null) as Record<string, unknown>
    huge['data'] = 'x'.repeat(MAX_PLUGIN_STORAGE_BYTES + 1024)
    expect(() => writePluginStorageSafe(filePath, huge)).toThrow(/2 MB/i)
  })
})

function makePluginRecord(
  id: string,
  grantedPermissions: PluginPermission[]
): SandboxPluginRecord {
  return {
    id,
    manifest: {
      id,
      name: `Plugin ${id}`,
      version: '1.0.0',
      entry: 'plugin.js',
      permissions: grantedPermissions
    },
    enabled: true,
    grantedPermissions,
    settingsValues: {}
  }
}

describe('registerSandboxIpc Tier 1 Plugin APIs', () => {
  afterEach(() => {
    ipcHarness.handlers.clear()
    ipcHarness.listeners.clear()
    vi.restoreAllMocks()
  })

  function setupIpc(
    pluginsBySender: Map<number, SandboxPluginRecord>,
    options?: {
      rolesBySender?: Map<number, 'worker' | 'panel'>
      secretsByPlugin?: Map<string, Record<string, string>>
    }
  ) {
    const commandRegistry = new PluginCommandRegistry()
    const hotkeyManager = new PluginHotkeyManager(vi.fn(), {
      register: vi.fn(() => true),
      unregister: vi.fn(),
      isRegistered: vi.fn(() => false)
    })
    const pluginBus = new PluginBus()
    const webContentsByKey = new Map<string, WebContents>()
    const broadcastBusEvent = vi.fn()
    const emitPluginToast = vi.fn()
    const pushPluginActivityEvent = vi.fn((rec, input) => ({
      event: {
        id: `plugin:${rec.id}:${input.id ?? 'auto'}`,
        type: input.type ?? 'custom',
        timestamp: input.timestamp ?? 1700000000000,
        userId: `plugin:${rec.id}:user`,
        userName: String(input.user).toLowerCase(),
        userDisplayName: String(input.user),
        headline: String(input.headline),
        meta: { ...(input.meta ?? {}), sourcePluginId: rec.id }
      },
      duplicate: false
    }))
    const setPluginBadge = vi.fn()
    const registerPaletteCommand = vi.fn()
    const unregisterPaletteCommand = vi.fn()
    const pickPluginMedia = vi.fn(async () => [])
    const listPluginMedia = vi.fn(async () => [])
    const deletePluginMedia = vi.fn(() => true)

    const twitchService = {
      getChatSettings: vi.fn(() => ({
        slowMode: true,
        slowModeWaitTime: 5,
        followerMode: false,
        followerModeDuration: 0,
        subscriberMode: false,
        emoteMode: false,
        uniqueChatMode: false
      })),
      updateChatSettings: vi.fn(async () => ({ ok: true })),
      runCommercial: vi.fn(async () => ({ ok: true })),
      shoutout: vi.fn(async () => ({ ok: true })),
      updateRedemptionStatus: vi.fn(async () => ({ ok: true })),
      updateReward: vi.fn(async () => ({ ok: true })),
      createClip: vi.fn(async () => ({
        ok: true,
        data: { id: 'c1', url: 'https://clips.twitch.tv/c1', editUrl: 'https://clips.twitch.tv/c1/edit' }
      })),
      getVotingResults: vi.fn(async () => ({ ok: true, data: { status: 'ACTIVE', options: [] } })),
      createPoll: vi.fn(async () => ({ ok: true, data: { id: 'p1', title: 'Test Poll' } })),
      createPrediction: vi.fn(async () => ({ ok: true, data: { id: 'pr1', title: 'Test Pred' } }))
    } as unknown as TwitchService

    const pluginsById = new Map<string, SandboxPluginRecord>()
    for (const rec of pluginsBySender.values()) {
      pluginsById.set(rec.id, rec)
    }

    const obsCommand = vi.fn()
    const ctx: SandboxIpcContext = {
      obs: { command: obsCommand, publicState: () => ({scene: 'Game'}) } as unknown as import('../obsService').ObsService,
      requireCaller: (senderId) => {
        const rec = pluginsBySender.get(senderId)
        if (!rec) throw new Error('Unauthorized caller')
        return rec
      },
      getSenderIdentity: (senderId) => {
        const rec = pluginsBySender.get(senderId)
        if (!rec) return undefined
        const role = options?.rolesBySender?.get(senderId) ?? 'worker'
        return { pluginId: rec.id, role }
      },
      getEnabledPlugin: (pluginId) => pluginsById.get(pluginId),
      getPluginSecrets: (pluginId) => options?.secretsByPlugin?.get(pluginId) ?? {},
      resolveEffectiveSettings: () => ({}),
      getPluginStoragePath: () => '',
      socketManager: {} as PluginSocketManager,
      overlayServer: {} as PluginOverlayServer,
      twitchService,
      commandRegistry,
      hotkeyManager,
      pluginBus,
      getWorkerWindow: () => undefined,
      getWorkerReadyPromise: () => undefined,
      getPanelWebContents: () => undefined,
      findPluginWebContents: (pluginId, wcId) =>
        webContentsByKey.get(`${pluginId}:${wcId}`) ?? null,
      broadcastBusEvent,
      emitPluginToast,
      pushPluginActivityEvent,
      setPluginBadge,
      registerPaletteCommand,
      unregisterPaletteCommand,
      appendLog: vi.fn(),
      openPluginSettings: vi.fn(() => ({ ok: true })),
      pickPluginMedia,
      listPluginMedia,
      deletePluginMedia
    }

    const controller = registerSandboxIpc(ctx)
    const invoke = (channel: string, senderId: number, ...args: unknown[]) => {
      const fn = ipcHarness.handlers.get(channel)
      if (!fn) throw new Error(`Missing handler for ${channel}`)
      return fn({ sender: { id: senderId } }, ...args)
    }
    const emit = (channel: string, senderId: number, ...args: unknown[]) => {
      const fns = ipcHarness.listeners.get(channel)
      if (!fns) return
      for (const fn of fns) {
        fn({ sender: { id: senderId } }, ...args)
      }
    }

    return {
      controller,
      obsCommand,
      invoke,
      emit,
      commandRegistry,
      hotkeyManager,
      pluginBus,
      webContentsByKey,
      twitchService,
      broadcastBusEvent,
      emitPluginToast,
      pushPluginActivityEvent,
      setPluginBadge,
      registerPaletteCommand,
      unregisterPaletteCommand,
      pickPluginMedia,
      listPluginMedia,
      deletePluginMedia
    }
  }

  it('limits OBS actions by caller and rejects unknown commands and arbitrary overlay paths', async () => {
    const { controller, invoke, obsCommand } = setupIpc(new Map([
      [10, makePluginRecord('read', ['obs:read'])],
      [20, makePluginRecord('mix', ['obs:audio'])],
      [30, makePluginRecord('pages', ['obs:sources', 'overlay'])]
    ]))
    expect(invoke('stagehand-plugin:obs-state', 10)).toEqual({ scene: 'Game' })
    expect(() => invoke('stagehand-plugin:obs-state', 20)).toThrow(/obs:read/)
    expect(() => invoke('stagehand-plugin:obs-command', 10, { action: 'startStream' })).toThrow(/obs:outputs/)
    expect(() => invoke('stagehand-plugin:obs-command', 20, { action: 'constructor' })).toThrow(/Invalid/)
    expect(() => invoke('stagehand-plugin:obs-command', 20, { action: 'scene' })).toThrow(/obs:scenes/)
    await expect(invoke('stagehand-plugin:obs-overlay', 30, '../other')).rejects.toThrow(/Invalid/)
    const cmd = { action: 'mute', name: 'Mic', value: true }
    invoke('stagehand-plugin:obs-command', 20, cmd)
    expect(obsCommand).toHaveBeenCalledExactlyOnceWith(cmd)
    controller.dispose()
  })

  it('enforces twitch:chat:read on commands handlers and registers/unregisters commands', () => {
    const allowed = makePluginRecord('alpha', ['twitch:chat:read'])
    const denied = makePluginRecord('beta', [])
    const { controller, invoke } = setupIpc(
      new Map([
        [10, allowed],
        [20, denied]
      ])
    )

    expect(() => invoke('stagehand-plugin:commands-register', 20, { trigger: '!hello' })).toThrow(
      /twitch:chat:read/
    )
    expect(() => invoke('stagehand-plugin:commands-list', 20)).toThrow(/twitch:chat:read/)

    const reg = invoke('stagehand-plugin:commands-register', 10, {
      trigger: 'hello',
      description: 'Say hi'
    }) as { trigger: string; pluginId: string }
    expect(reg.trigger).toBe('!hello')
    expect(reg.pluginId).toBe('alpha')

    const list = invoke('stagehand-plugin:commands-list', 10) as Array<{ trigger: string }>
    expect(list).toHaveLength(1)
    expect(list[0].trigger).toBe('!hello')

    expect(invoke('stagehand-plugin:commands-unregister', 10, '!hello')).toBe(true)
    expect(invoke('stagehand-plugin:commands-list', 10)).toEqual([])
    controller.dispose()
  })

  it('enforces hotkeys permission on hotkeys-list', () => {
    const allowed = makePluginRecord('hk-ok', ['hotkeys'])
    const denied = makePluginRecord('hk-no', [])
    const { controller, invoke, hotkeyManager } = setupIpc(
      new Map([
        [10, allowed],
        [20, denied]
      ])
    )

    hotkeyManager.syncPlugin('hk-ok', true, true, [
      { id: 'clip', label: 'Create Clip', defaultAccelerator: 'CommandOrControl+Shift+C' }
    ])

    expect(() => invoke('stagehand-plugin:hotkeys-list', 20)).toThrow(/hotkeys/)
    const bindings = invoke('stagehand-plugin:hotkeys-list', 10) as Array<{
      id: string
      active: boolean
    }>
    expect(bindings).toHaveLength(1)
    expect(bindings[0].id).toBe('clip')
    expect(bindings[0].active).toBe(true)
    controller.dispose()
  })

  it('routes bus-invoke with sender verification and rejects unauthorized or oversized calls', async () => {
    const provider = makePluginRecord('provider', ['plugins:bus'])
    const caller = makePluginRecord('caller', ['plugins:bus'])
    const noBus = makePluginRecord('nobus', [])
    const { controller, invoke, emit, webContentsByKey, broadcastBusEvent } = setupIpc(
      new Map([
        [100, provider],
        [200, caller],
        [300, noBus]
      ])
    )

    expect(() => invoke('stagehand-plugin:bus-expose', 300, 'ping')).toThrow(/plugins:bus/)
    expect(() => invoke('stagehand-plugin:bus-emit', 300, 'status')).toThrow(/plugins:bus/)

    const sentRequests: Array<{ channel: string; payload: { requestId: string; action: string } }> = []
    webContentsByKey.set('provider:100', {
      id: 100,
      isDestroyed: () => false,
      send: (channel: string, payload: { requestId: string; action: string }) => {
        sentRequests.push({ channel, payload })
      }
    } as unknown as WebContents)

    invoke('stagehand-plugin:bus-expose', 100, 'get-count', 'Returns count')
    expect(invoke('stagehand-plugin:bus-list-actions', 200)).toEqual([
      { pluginId: 'provider', pluginName: 'Plugin provider', action: 'get-count', description: 'Returns count' }
    ])

    invoke('stagehand-plugin:bus-emit', 200, 'alert.fired', { ok: true })
    expect(broadcastBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({ fromPluginId: 'caller', topic: 'alert.fired', payload: { ok: true } })
    )

    // Oversized payload is rejected before dispatch
    const oversized = await invoke(
      'stagehand-plugin:bus-invoke',
      200,
      'provider',
      'get-count',
      'x'.repeat(MAX_BUS_PAYLOAD_BYTES + 10)
    )
    expect(oversized).toEqual({ ok: false, error: expect.stringMatching(/256 KB/i) })

    const pendingPromise = invoke('stagehand-plugin:bus-invoke', 200, 'provider', 'get-count', {
      inc: 1
    })
    expect(sentRequests).toHaveLength(1)
    expect(sentRequests[0].channel).toBe('stagehand-plugin:bus-action-request')
    const { requestId } = sentRequests[0].payload

    // Spoofed response from another sender ID must be ignored
    emit('stagehand-plugin:bus-action-response', 300, {
      requestId,
      ok: true,
      data: 'spoofed'
    })

    // Legitimate response from expected owner WebContents resolves the promise
    emit('stagehand-plugin:bus-action-response', 100, {
      requestId,
      ok: true,
      data: { count: 42 }
    })

    await expect(pendingPromise).resolves.toEqual({ ok: true, data: { count: 42 }, error: undefined })
    controller.dispose()
  })

  it('allows ui helpers without extra dangerous permissions and forwards to manager callbacks', () => {
    const basic = makePluginRecord('basic', [])
    const {
      controller,
      invoke,
      emitPluginToast,
      setPluginBadge,
      registerPaletteCommand,
      unregisterPaletteCommand
    } = setupIpc(new Map([[42, basic]]))

    invoke('stagehand-plugin:ui-toast', 42, { title: 'Saved', level: 'success' })
    expect(emitPluginToast).toHaveBeenCalledWith(basic, { title: 'Saved', level: 'success' })

    invoke('stagehand-plugin:ui-set-badge', 42, 'LIVE')
    expect(setPluginBadge).toHaveBeenCalledWith('basic', 'LIVE')

    invoke('stagehand-plugin:ui-register-palette-command', 42, { id: 'run', label: 'Run Task' })
    expect(registerPaletteCommand).toHaveBeenCalledWith(basic, 42, { id: 'run', label: 'Run Task' })

    invoke('stagehand-plugin:ui-unregister-palette-command', 42, 'run')
    expect(unregisterPaletteCommand).toHaveBeenCalledWith('basic', 'run')
    controller.dispose()
  })

  it('enforces twitch:stream:read and twitch:stream:write on expanded Twitch handlers', async () => {
    const readOnly = makePluginRecord('reader', ['twitch:stream:read'])
    const writer = makePluginRecord('writer', ['twitch:stream:read', 'twitch:stream:write'])
    const { controller, invoke, twitchService } = setupIpc(
      new Map([
        [1, readOnly],
        [2, writer]
      ])
    )

    expect(invoke('stagehand-plugin:twitch-get-chat-settings', 1)).toEqual(
      expect.objectContaining({ slowMode: true })
    )
    expect(() => invoke('stagehand-plugin:twitch-update-chat-settings', 1, { emoteMode: true })).toThrow(
      /twitch:stream:write/
    )
    expect(() => invoke('stagehand-plugin:twitch-run-commercial', 1, 30)).toThrow(
      /twitch:stream:write/
    )
    expect(() => invoke('stagehand-plugin:twitch-shoutout', 1, 'someone')).toThrow(
      /twitch:stream:write/
    )
    expect(() =>
      invoke('stagehand-plugin:twitch-update-redemption', 1, 'r1', 'red1', 'FULFILLED')
    ).toThrow(/twitch:stream:write/)
    expect(() => invoke('stagehand-plugin:twitch-update-reward', 1, 'r1', { cost: 100 })).toThrow(
      /twitch:stream:write/
    )
    expect(() => invoke('stagehand-plugin:twitch-voting-results', 1, 'poll', 'p1')).toThrow(/twitch:stream:write/)
    expect(() => invoke('stagehand-plugin:twitch-create-clip', 1)).toThrow(/twitch:stream:write/)
    expect(() =>
      invoke('stagehand-plugin:twitch-create-poll', 1, {
        title: 'Q',
        choices: ['A', 'B'],
        durationSeconds: 60
      })
    ).toThrow(/twitch:stream:write/)
    expect(() =>
      invoke('stagehand-plugin:twitch-create-prediction', 1, {
        title: 'P',
        outcomes: ['Y', 'N'],
        durationSeconds: 60
      })
    ).toThrow(/twitch:stream:write/)

    await invoke('stagehand-plugin:twitch-update-chat-settings', 2, { emoteMode: true })
    await invoke('stagehand-plugin:twitch-run-commercial', 2, 60)
    await invoke('stagehand-plugin:twitch-shoutout', 2, 'friend')
    await invoke('stagehand-plugin:twitch-update-redemption', 2, 'r1', 'red1', 'FULFILLED')
    await invoke('stagehand-plugin:twitch-update-reward', 2, 'r1', { isPaused: true })
    await invoke('stagehand-plugin:twitch-create-clip', 2)
    await invoke('stagehand-plugin:twitch-voting-results', 2, 'poll', 'p1')
    expect(twitchService.getVotingResults).toHaveBeenCalledWith('poll', 'p1')
    await invoke('stagehand-plugin:twitch-create-poll', 2, {
      title: 'Q',
      choices: ['A', 'B'],
      durationSeconds: 60
    })
    await invoke('stagehand-plugin:twitch-create-prediction', 2, {
      title: 'P',
      outcomes: ['Y', 'N'],
      durationSeconds: 60
    })

    expect(twitchService.updateChatSettings).toHaveBeenCalledWith({ emoteMode: true })
    expect(twitchService.runCommercial).toHaveBeenCalledWith(60)
    expect(twitchService.shoutout).toHaveBeenCalledWith('friend')
    expect(twitchService.updateRedemptionStatus).toHaveBeenCalledWith('r1', 'red1', 'FULFILLED')
    expect(twitchService.updateReward).toHaveBeenCalledWith('r1', { isPaused: true })
    expect(twitchService.createClip).toHaveBeenCalled()
    expect(twitchService.createPoll).toHaveBeenCalled()
    expect(twitchService.createPrediction).toHaveBeenCalled()
    controller.dispose()
  })

  it('routes media IPC handlers without extra permissions, forwards parent window, and validates options & asset IDs', async () => {
    const basic = makePluginRecord('slides', [])
    const fakeWin = { id: 777 }
    browserWindowMock.fromWebContents.mockReturnValue(fakeWin)

    const { controller, invoke, pickPluginMedia, listPluginMedia, deletePluginMedia } = setupIpc(
      new Map([[55, basic]])
    )

    // Pick with valid options passes sanitized options and parent BrowserWindow
    await invoke('stagehand-plugin:media-pick', 55, {
      accept: 'image',
      multiple: true,
      title: '  Choose Slides  '
    })
    expect(pickPluginMedia).toHaveBeenCalledWith(
      'slides',
      { accept: 'image', multiple: true, title: 'Choose Slides' },
      fakeWin
    )

    // Invalid accept filter rejected
    await expect(
      invoke('stagehand-plugin:media-pick', 55, { accept: 'executable' })
    ).rejects.toThrow(/invalid media accept filter/i)

    // Non-object options rejected
    await expect(invoke('stagehand-plugin:media-pick', 55, ['bad'])).rejects.toThrow(
      /must be an object/i
    )

    // List forwards plugin ID
    await invoke('stagehand-plugin:media-list', 55)
    expect(listPluginMedia).toHaveBeenCalledWith('slides')

    // Delete validates strict asset ID format before calling manager
    expect(() => invoke('stagehand-plugin:media-delete', 55, '../other/m_0123456789ab.png')).toThrow(
      /invalid media asset id/i
    )
    expect(() => invoke('stagehand-plugin:media-delete', 55, '_index.json')).toThrow(
      /invalid media asset id/i
    )
    expect(deletePluginMedia).not.toHaveBeenCalled()

    expect(invoke('stagehand-plugin:media-delete', 55, 'm_0123456789ab.png')).toBe(true)
    expect(deletePluginMedia).toHaveBeenCalledWith('slides', 'm_0123456789ab.png')

    // Unauthorized sender rejected
    await expect(invoke('stagehand-plugin:media-list', 999)).rejects.toThrow(/unauthorized/i)

    browserWindowMock.fromWebContents.mockReturnValue(null)
    controller.dispose()
  })

  it('enforces activity:write permission on stagehand-plugin:activity-push', () => {
    const allowed = makePluginRecord('se', ['activity:write'])
    const denied = makePluginRecord('basic', [])
    const { controller, invoke, pushPluginActivityEvent } = setupIpc(
      new Map([
        [10, allowed],
        [20, denied]
      ])
    )

    expect(() =>
      invoke('stagehand-plugin:activity-push', 20, {
        type: 'tip',
        user: 'Donor',
        headline: 'tipped $5.00'
      })
    ).toThrow(/activity:write/)
    expect(pushPluginActivityEvent).not.toHaveBeenCalled()

    const result = invoke('stagehand-plugin:activity-push', 10, {
      id: 'tip-1',
      type: 'tip',
      user: 'Donor',
      headline: 'tipped $5.00',
      meta: { amount: 5, currency: 'USD', source: 'StreamElements' }
    })
    expect(pushPluginActivityEvent).toHaveBeenCalledWith(
      allowed,
      expect.objectContaining({ id: 'tip-1', type: 'tip', user: 'Donor' })
    )
    expect(result).toEqual(
      expect.objectContaining({
        duplicate: false,
        event: expect.objectContaining({ id: 'plugin:se:tip-1', type: 'tip' })
      })
    )

    controller.dispose()
  })

  it('restricts stagehand-plugin:secrets-get strictly to worker role (rejects panel role)', () => {
    const plugin = makePluginRecord('vault', ['secrets'])
    const { controller, invoke } = setupIpc(
      new Map([
        [10, plugin],
        [11, plugin]
      ]),
      {
        rolesBySender: new Map([
          [10, 'worker'],
          [11, 'panel']
        ]),
        secretsByPlugin: new Map([['vault', { apiKey: 'super-secret-token' }]])
      }
    )

    // Panel role must NEVER read raw secrets directly
    expect(() => invoke('stagehand-plugin:secrets-get', 11, 'apiKey')).toThrow(/worker/i)
    // Worker role with 'secrets' permission succeeds
    expect(invoke('stagehand-plugin:secrets-get', 10, 'apiKey')).toBe('super-secret-token')
    expect(invoke('stagehand-plugin:secrets-get', 10, 'missing')).toBeNull()

    controller.dispose()
  })

  it('restricts stagehand-plugin:open-external to panel role, validates URLs, and enforces rate limit', () => {
    shellMock.openExternal.mockClear()
    const plugin = makePluginRecord('links', [])
    const { controller, invoke } = setupIpc(
      new Map([
        [10, plugin],
        [11, plugin]
      ]),
      {
        rolesBySender: new Map([
          [10, 'worker'],
          [11, 'panel']
        ])
      }
    )

    // Hidden worker cannot pop external URLs
    expect(() => invoke('stagehand-plugin:open-external', 10, 'https://example.com')).toThrow(
      /panel/i
    )
    expect(shellMock.openExternal).not.toHaveBeenCalled()

    // Unsafe URLs from panel are rejected without opening or consuming rate limit
    expect(invoke('stagehand-plugin:open-external', 11, 'javascript:alert(1)')).toBe(false)
    expect(invoke('stagehand-plugin:open-external', 11, 'file:///etc/passwd')).toBe(false)
    expect(invoke('stagehand-plugin:open-external', 11, 'https://user:pass@example.com')).toBe(false)
    expect(shellMock.openExternal).not.toHaveBeenCalled()

    // Valid URLs succeed up to rate limit (3 per 10s), 4th is blocked
    expect(invoke('stagehand-plugin:open-external', 11, 'https://example.com/1')).toBe(true)
    expect(invoke('stagehand-plugin:open-external', 11, 'https://example.com/2')).toBe(true)
    expect(invoke('stagehand-plugin:open-external', 11, 'https://example.com/3')).toBe(true)
    expect(() => invoke('stagehand-plugin:open-external', 11, 'https://example.com/4')).toThrow(
      /rate limit/i
    )
    expect(shellMock.openExternal).toHaveBeenCalledTimes(3)

    controller.dispose()
  })
})
