import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, EmoteCatalog } from '@shared/types'
import type { AnonChatCallbacks } from './anonChatClient'
import type { HelixBadgeSetLike } from './badgeManager'
import {
  ChannelChatManager,
  MAX_CHANNEL_MESSAGES,
  MAX_CONCURRENT_CHANNELS,
  normalizeChannelLogin,
  type ChannelChatApiClientLike,
  type ChannelChatCallbacks,
  type ChannelChatClientLike
} from './channelChatManager'
import type { EmoteManager } from './emoteManager'

interface FakeClientHandle {
  channel: string
  callbacks: AnonChatCallbacks
  start: ReturnType<typeof vi.fn<() => void>>
  stop: ReturnType<typeof vi.fn<() => void>>
}

function makeMessage(id: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    timestamp: 1_700_000_000_000,
    userId: 'user-1',
    userName: 'viewer1',
    userDisplayName: 'Viewer1',
    color: '#9c87f5',
    badges: [{ id: 'subscriber', label: 'SUB', color: '#9c87f5' }],
    text: `hello ${id}`,
    isBroadcaster: false,
    isMod: false,
    isVip: false,
    isSubscriber: true,
    ...overrides
  }
}

function makeHelixSet(
  id: string,
  versions: Array<{ id: string; title: string; url2x?: string; url1x?: string }>
): HelixBadgeSetLike {
  return {
    id,
    versions: versions.map((v) => ({
      id: v.id,
      title: v.title,
      getImageUrl: (scale: 1 | 2 | 4) => {
        if (scale === 2) return v.url2x ?? ''
        if (scale === 1) return v.url1x ?? ''
        return ''
      }
    }))
  }
}

function createFakeEmoteManager(onChanged: (catalog: EmoteCatalog) => void): EmoteManager {
  let channelId: string | null = null
  const getCatalog = (): EmoteCatalog => ({ channelId, emotes: {} })
  return {
    getCatalog,
    ensureGlobalLoaded: vi.fn(async () => {}),
    loadForChannel: vi.fn(async (id: string | null) => {
      channelId = id
      onChanged(getCatalog())
    })
  } as unknown as EmoteManager
}

function createHarness(options?: {
  authenticated?: boolean
  senderId?: string | null
  apiClient?: ChannelChatApiClientLike | null
}) {
  let authenticated = options?.authenticated ?? false
  let senderId = options?.senderId ?? null
  let apiClient = options?.apiClient ?? null

  const clients: FakeClientHandle[] = []
  const callbacks: ChannelChatCallbacks = {
    onChatReceived: vi.fn(),
    onChatDeleted: vi.fn(),
    onMessagesUpdated: vi.fn(),
    onStatusChanged: vi.fn(),
    onEmotesChanged: vi.fn()
  }

  const manager = new ChannelChatManager({
    getApiClient: () => apiClient,
    getSenderId: () => senderId,
    isAuthenticated: () => authenticated,
    callbacks,
    createChatClient: (channel, clientCallbacks): ChannelChatClientLike => {
      const handle: FakeClientHandle = {
        channel,
        callbacks: clientCallbacks,
        start: vi.fn(() => {
          clientCallbacks.onStatusChange('connecting')
        }),
        stop: vi.fn(() => {
          clientCallbacks.onStatusChange('disconnected')
        })
      }
      clients.push(handle)
      return {
        start: handle.start,
        stop: handle.stop
      }
    },
    createEmoteManager: (onChanged) => createFakeEmoteManager(onChanged)
  })

  return {
    manager,
    clients,
    callbacks,
    setAuth: (next: {
      authenticated: boolean
      senderId?: string | null
      apiClient?: ChannelChatApiClientLike | null
    }) => {
      authenticated = next.authenticated
      if ('senderId' in next) senderId = next.senderId ?? null
      if ('apiClient' in next) apiClient = next.apiClient ?? null
      manager.onAuthStateChanged()
    }
  }
}

describe('ChannelChatManager', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('normalizeChannelLogin', () => {
    it('normalizes leading @/#, whitespace, and casing', () => {
      expect(normalizeChannelLogin('  #TheRSGuy  ')).toBe('thersguy')
      expect(normalizeChannelLogin('@Josh_123')).toBe('josh_123')
      expect(normalizeChannelLogin('a')).toBe('a')
      expect(normalizeChannelLogin('a'.repeat(25))).toBe('a'.repeat(25))
    })

    it('rejects empty, overly long, or invalid channel names', () => {
      const invalid = [
        '',
        '   ',
        '#',
        '@',
        '##thersguy',
        'has space',
        'bad-dash',
        'bad.dot',
        'a'.repeat(26)
      ]
      for (const raw of invalid) {
        expect(normalizeChannelLogin(raw)).toBeNull()
      }
    })
  })

  it('rejects invalid logins on join and enforces the max 8 concurrent channel cap', () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const { manager, clients } = createHarness()

    expect(manager.join('bad-name!')).toEqual({
      ok: false,
      error: expect.stringMatching(/valid Twitch channel/i)
    })

    for (let i = 1; i <= MAX_CONCURRENT_CHANNELS; i++) {
      const res = manager.join(`#Channel_${i}`)
      expect(res.ok).toBe(true)
      expect(res.data?.channel).toBe(`channel_${i}`)
    }
    expect(clients).toHaveLength(MAX_CONCURRENT_CHANNELS)

    // Re-joining an existing channel still succeeds at capacity via refCount
    const existingJoin = manager.join('@CHANNEL_1')
    expect(existingJoin.ok).toBe(true)
    expect(clients).toHaveLength(MAX_CONCURRENT_CHANNELS)

    // 9th distinct channel is rejected
    const ninth = manager.join('channel_9')
    expect(ninth.ok).toBe(false)
    expect(ninth.error).toMatch(/8/)

    // Closing one channel frees a slot
    expect(manager.leave('channel_2')).toEqual({ ok: true })
    expect(manager.join('channel_9').ok).toBe(true)

    manager.dispose()
  })

  it('ref-counts join/leave lifecycle and only stops client when refCount reaches 0', () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const { manager, clients } = createHarness()

    const first = manager.join('#TheRSGuy')
    const second = manager.join('@thersguy')

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(clients).toHaveLength(1)
    expect(clients[0].start).toHaveBeenCalledTimes(1)

    clients[0].callbacks.onStatusChange('live-readonly')
    expect(manager.getSnapshot('thersguy').status).toBe('live-readonly')

    // First leave decrements refCount from 2 -> 1 without stopping
    expect(manager.leave('thersguy')).toEqual({ ok: true })
    expect(clients[0].stop).not.toHaveBeenCalled()
    expect(manager.getSnapshot('thersguy').status).toBe('live-readonly')

    // Second leave decrements refCount from 1 -> 0 and stops/removes session
    expect(manager.leave('#thersguy')).toEqual({ ok: true })
    expect(clients[0].stop).toHaveBeenCalledTimes(1)
    expect(manager.getSnapshot('thersguy')).toEqual({
      channel: 'thersguy',
      status: 'disconnected',
      messages: [],
      emotes: { channelId: null, emotes: {} }
    })
  })

  it('caps buffered messages at 300 and marks deleted / user-cleared messages', () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const { manager, clients, callbacks } = createHarness()

    manager.join('thersguy')
    const client = clients[0]

    for (let i = 1; i <= MAX_CHANNEL_MESSAGES + 25; i++) {
      client.callbacks.onChatMessage(
        makeMessage(`msg-${i}`, { userId: i % 2 === 0 ? 'even-user' : 'odd-user' }),
        { subscriber: '12' }
      )
    }

    const snap = manager.getSnapshot('thersguy')
    expect(snap.messages).toHaveLength(MAX_CHANNEL_MESSAGES)
    expect(snap.messages[0].id).toBe('msg-26')
    expect(snap.messages[snap.messages.length - 1].id).toBe(`msg-${MAX_CHANNEL_MESSAGES + 25}`)

    // Single message delete
    client.callbacks.onChatDeleted('msg-30')
    expect(callbacks.onChatDeleted).toHaveBeenCalledWith({
      channel: 'thersguy',
      messageId: 'msg-30'
    })
    expect(manager.getSnapshot('thersguy').messages.find((m) => m.id === 'msg-30')?.deleted).toBe(
      true
    )

    // User clear marks remaining messages from that user deleted
    client.callbacks.onUserCleared('odd-user')
    const afterClear = manager.getSnapshot('thersguy').messages
    const remainingOddUndeleted = afterClear.filter((m) => m.userId === 'odd-user' && !m.deleted)
    expect(remainingOddUndeleted).toHaveLength(0)
    expect(afterClear.find((m) => m.id === 'msg-28')?.deleted).toBeUndefined()

    manager.dispose()
  })

  it('maps IRC connection status to live-authenticated when signed in and refreshes on auth change', () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const { manager, clients, callbacks, setAuth } = createHarness({ authenticated: false })

    manager.join('thersguy')
    clients[0].callbacks.onStatusChange('live-readonly')

    expect(manager.getSnapshot('thersguy').status).toBe('live-readonly')
    expect(callbacks.onStatusChanged).toHaveBeenLastCalledWith({
      channel: 'thersguy',
      status: 'live-readonly'
    })

    // User signs into Twitch -> flips to live-authenticated
    setAuth({ authenticated: true, senderId: 'sender-1' })
    expect(manager.getSnapshot('thersguy').status).toBe('live-authenticated')
    expect(callbacks.onStatusChanged).toHaveBeenLastCalledWith({
      channel: 'thersguy',
      status: 'live-authenticated'
    })

    // User disconnects -> flips back to live-readonly
    setAuth({ authenticated: false, senderId: null, apiClient: null })
    expect(manager.getSnapshot('thersguy').status).toBe('live-readonly')
    expect(callbacks.onStatusChanged).toHaveBeenLastCalledWith({
      channel: 'thersguy',
      status: 'live-readonly'
    })

    manager.dispose()
  })

  it('backfills real Twitch badges on buffered messages and emits onMessagesUpdated', async () => {
    let resolveChannelBadges!: (sets: ReadonlyArray<HelixBadgeSetLike>) => void
    const channelBadgesPromise = new Promise<ReadonlyArray<HelixBadgeSetLike>>((resolve) => {
      resolveChannelBadges = resolve
    })

    const apiClient: ChannelChatApiClientLike = {
      users: {
        getUserByName: vi.fn().mockResolvedValue({ id: '998877' })
      },
      chat: {
        getGlobalBadges: vi.fn().mockResolvedValue([
          makeHelixSet('moderator', [
            {
              id: '1',
              title: 'Moderator',
              url2x: 'https://static-cdn.jtvnw.net/badges/v1/mod/2'
            }
          ])
        ]),
        getChannelBadges: vi.fn().mockReturnValue(channelBadgesPromise),
        sendChatMessage: vi.fn().mockResolvedValue({})
      }
    }

    const { manager, clients, callbacks } = createHarness({
      authenticated: true,
      senderId: 'sender-42',
      apiClient
    })

    manager.join('thersguy')
    const client = clients[0]

    // Buffered message arrives BEFORE channel badges finish resolving
    client.callbacks.onChatMessage(makeMessage('msg-1'), {
      moderator: '1',
      subscriber: '12'
    })

    expect(manager.getSnapshot('thersguy').messages[0].badges[0].imageUrl).toBeUndefined()

    // Finish loading custom channel badges
    resolveChannelBadges([
      makeHelixSet('subscriber', [
        {
          id: '12',
          title: 'TheRSGuy 1-Year Sub',
          url2x: 'https://static-cdn.jtvnw.net/badges/v1/thersguy-sub-12/2'
        }
      ])
    ])

    await vi.waitFor(() => {
      expect(callbacks.onMessagesUpdated).toHaveBeenCalled()
    })

    const updatedCall = vi.mocked(callbacks.onMessagesUpdated).mock.calls.at(-1)?.[0]
    expect(updatedCall?.channel).toBe('thersguy')
    expect(updatedCall?.messages[0].badges).toEqual([
      {
        id: 'moderator',
        version: '1',
        label: 'Moderator',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/mod/2',
        color: '#22c55e'
      },
      {
        id: 'subscriber',
        version: '12',
        label: 'TheRSGuy 1-Year Sub',
        imageUrl: 'https://static-cdn.jtvnw.net/badges/v1/thersguy-sub-12/2',
        color: '#9c87f5'
      }
    ])

    // Snapshot also reflects backfilled badges
    expect(manager.getSnapshot('thersguy').messages[0].badges[1].imageUrl).toBe(
      'https://static-cdn.jtvnw.net/badges/v1/thersguy-sub-12/2'
    )

    manager.dispose()
  })

  describe('sendMessage', () => {
    it('rejects unauthenticated sends with a clear error message', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
      const { manager } = createHarness({ authenticated: false })

      const res = await manager.sendMessage('#thersguy', 'hello chat!')
      expect(res).toEqual({
        ok: false,
        error: 'Connect your Twitch account in Settings to chat in other channels.'
      })
    })

    it('routes authenticated sends to cached roomId using sender user context and replyParentMessageId', async () => {
      const sendChatMessage = vi.fn().mockResolvedValue({})
      const asUserSpy = vi.fn()
      const asUser: NonNullable<ChannelChatApiClientLike['asUser']> = async (user, runner) => {
        asUserSpy(user)
        return runner({ chat: { sendChatMessage } })
      }
      const getUserByName = vi.fn().mockResolvedValue({ id: '77777' })

      const apiClient: ChannelChatApiClientLike = {
        users: { getUserByName },
        chat: {
          getGlobalBadges: vi.fn().mockResolvedValue([]),
          getChannelBadges: vi.fn().mockResolvedValue([]),
          sendChatMessage
        },
        asUser
      }

      const { manager, clients } = createHarness({
        authenticated: true,
        senderId: 'signed-in-user-99',
        apiClient
      })

      manager.join('#TheRSGuy')
      // Simulate ROOMSTATE providing roomId
      clients[0].callbacks.onRoomId?.('555123')

      const res = await manager.sendMessage('#TheRSGuy', '  GGs!  ', 'parent-msg-1')
      expect(res).toEqual({ ok: true })
      expect(asUserSpy).toHaveBeenCalledWith('signed-in-user-99')
      expect(sendChatMessage).toHaveBeenCalledWith('555123', 'GGs!', {
        replyParentMessageId: 'parent-msg-1'
      })

      manager.dispose()
    })

    it('resolves roomId via apiClient.users.getUserByName when not yet cached', async () => {
      const sendChatMessage = vi.fn().mockResolvedValue({})
      const getUserByName = vi.fn().mockResolvedValue({ id: '444999' })

      const apiClient: ChannelChatApiClientLike = {
        users: { getUserByName },
        chat: {
          getGlobalBadges: vi.fn().mockResolvedValue([]),
          getChannelBadges: vi.fn().mockResolvedValue([]),
          sendChatMessage
        }
      }

      const { manager } = createHarness({
        authenticated: true,
        senderId: 'signed-in-user-99',
        apiClient
      })

      const res = await manager.sendMessage('thersguy', 'hello!')
      expect(res).toEqual({ ok: true })
      expect(getUserByName).toHaveBeenCalledWith('thersguy')
      expect(sendChatMessage).toHaveBeenCalledWith('444999', 'hello!', undefined)

      // Empty message rejected cleanly
      const emptyRes = await manager.sendMessage('thersguy', '   ')
      expect(emptyRes.ok).toBe(false)
    })
  })
})
