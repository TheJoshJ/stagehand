import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@shared/types'
import {
  MAX_ALIASES_PER_COMMAND,
  MAX_COMMANDS_PER_PLUGIN,
  PluginCommandRegistry
} from './commandRegistry'

function makeChatMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    timestamp: Date.now(),
    userId: 'user-1',
    userName: 'viewer1',
    userDisplayName: 'Viewer1',
    color: '#ffffff',
    badges: [],
    text: '!hello',
    isBroadcaster: false,
    isMod: false,
    isVip: false,
    isSubscriber: false,
    ...overrides
  }
}

describe('PluginCommandRegistry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('normalizes triggers and aliases, rejects invalid names and >8 aliases', () => {
    const onChange = vi.fn()
    const registry = new PluginCommandRegistry(onChange)

    const registered = registry.register('p1', 'Plugin One', 10, {
      trigger: '  So  ',
      aliases: ['shoutout', '!SHOUT', 'so'],
      description: 'Shout out a creator',
      usage: '!so @username'
    })

    expect(registered.trigger).toBe('!so')
    expect(registered.aliases).toEqual(['!shoutout', '!shout'])
    expect(registered.description).toBe('Shout out a creator')
    expect(registered.usage).toBe('!so @username')
    expect(registered.minRole).toBe('everyone')
    expect(registered.enabled).toBe(true)
    expect(registered.broadcasterBypassCooldown).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)

    expect(() =>
      registry.register('p1', 'Plugin One', 10, { trigger: 'bad trigger!' })
    ).toThrow(/invalid command trigger/i)
    expect(() =>
      registry.register('p1', 'Plugin One', 10, { trigger: '!' })
    ).toThrow(/invalid command trigger/i)
    expect(() =>
      registry.register('p1', 'Plugin One', 10, { trigger: 'a'.repeat(33) })
    ).toThrow(/invalid command trigger/i)

    const tooManyAliases = Array.from({ length: MAX_ALIASES_PER_COMMAND + 1 }, (_, i) => `a${i}`)
    expect(() =>
      registry.register('p1', 'Plugin One', 10, { trigger: '!many', aliases: tooManyAliases })
    ).toThrow(/maximum of 8 aliases/i)
  })

  it('matches primary triggers and aliases and parses args/rawArgs/target', () => {
    const registry = new PluginCommandRegistry()
    registry.register('p1', 'Plugin One', 10, {
      trigger: '!so',
      aliases: ['!shoutout']
    })

    const onInvoke = vi.fn()
    const handled = registry.handleChatMessage(
      makeChatMessage({ text: '  !SHOUTOUT   @SomeStreamer   go follow them!  ' }),
      onInvoke
    )

    expect(handled).toBe(true)
    expect(onInvoke).toHaveBeenCalledTimes(1)
    const call = onInvoke.mock.calls[0][0]
    expect(call.pluginId).toBe('p1')
    expect(call.ownerWcId).toBe(10)
    expect(call.invocation.trigger).toBe('!so')
    expect(call.invocation.matchedAlias).toBe('!shoutout')
    expect(call.invocation.args).toEqual(['@SomeStreamer', 'go', 'follow', 'them!'])
    expect(call.invocation.rawArgs).toBe('@SomeStreamer   go follow them!')
    expect(call.invocation.target).toBe('SomeStreamer')

    // Ignores deleted and non-! messages
    expect(registry.handleChatMessage(makeChatMessage({ text: '!so @x', deleted: true }), onInvoke)).toBe(false)
    expect(registry.handleChatMessage(makeChatMessage({ text: 'hello !so' }), onInvoke)).toBe(false)
    expect(onInvoke).toHaveBeenCalledTimes(1)
  })

  it('enforces role hierarchy (everyone < subscriber < vip < moderator < broadcaster)', () => {
    const registry = new PluginCommandRegistry()
    registry.register('p1', 'Plugin One', 10, { trigger: '!subonly', minRole: 'subscriber' })
    registry.register('p1', 'Plugin One', 10, { trigger: '!viponly', minRole: 'vip' })
    registry.register('p1', 'Plugin One', 10, { trigger: '!modonly', minRole: 'moderator' })
    registry.register('p1', 'Plugin One', 10, { trigger: '!hostonly', minRole: 'broadcaster' })

    const onInvoke = vi.fn()
    const viewer = makeChatMessage({ text: '!subonly' })
    const sub = makeChatMessage({ text: '!subonly', isSubscriber: true })
    const vip = makeChatMessage({ text: '!viponly', isVip: true })
    const mod = makeChatMessage({ text: '!modonly', isMod: true })
    const broadcaster = makeChatMessage({ text: '!hostonly', isBroadcaster: true })

    expect(registry.handleChatMessage(viewer, onInvoke)).toBe(false)
    expect(registry.handleChatMessage(sub, onInvoke)).toBe(true)
    expect(registry.handleChatMessage({ ...sub, text: '!viponly' }, onInvoke)).toBe(false)
    expect(registry.handleChatMessage(vip, onInvoke)).toBe(true)
    expect(registry.handleChatMessage({ ...vip, text: '!modonly' }, onInvoke)).toBe(false)
    expect(registry.handleChatMessage(mod, onInvoke)).toBe(true)
    expect(registry.handleChatMessage({ ...mod, text: '!hostonly' }, onInvoke)).toBe(false)
    expect(registry.handleChatMessage(broadcaster, onInvoke)).toBe(true)
    expect(onInvoke).toHaveBeenCalledTimes(4)
  })

  it('enforces global cooldown, per-user cooldown, and broadcaster bypass', () => {
    const registry = new PluginCommandRegistry()
    registry.register('p1', 'Plugin One', 10, {
      trigger: '!dice',
      cooldownSec: 5,
      userCooldownSec: 20
    })

    const onInvoke = vi.fn()
    const u1 = makeChatMessage({ userId: 'u1', userName: 'alice', text: '!dice' })
    const u2 = makeChatMessage({ userId: 'u2', userName: 'bob', text: '!dice' })
    const host = makeChatMessage({
      userId: 'host',
      userName: 'streamer',
      text: '!dice',
      isBroadcaster: true
    })

    // First call succeeds
    expect(registry.handleChatMessage(u1, onInvoke)).toBe(true)
    // Within 5s global cooldown, even u2 is blocked
    vi.advanceTimersByTime(3000)
    expect(registry.handleChatMessage(u2, onInvoke)).toBe(false)
    // Broadcaster bypasses cooldown by default
    expect(registry.handleChatMessage(host, onInvoke)).toBe(true)

    // Advance 6s: global cooldown passed, u2 allowed, u1 still on 20s user cooldown
    vi.advanceTimersByTime(6000)
    expect(registry.handleChatMessage(u1, onInvoke)).toBe(false)
    expect(registry.handleChatMessage(u2, onInvoke)).toBe(true)

    // Advance 15s (total 24s since u1's call, 15s since u2's call): u1 allowed again
    vi.advanceTimersByTime(15_000)
    expect(registry.handleChatMessage(u1, onInvoke)).toBe(true)

    // Command with broadcasterBypassCooldown: false enforces cooldown on broadcaster too
    registry.register('p1', 'Plugin One', 10, {
      trigger: '!strict',
      cooldownSec: 10,
      broadcasterBypassCooldown: false
    })
    expect(registry.handleChatMessage({ ...host, text: '!strict' }, onInvoke)).toBe(true)
    expect(registry.handleChatMessage({ ...host, text: '!strict' }, onInvoke)).toBe(false)
  })

  it('rejects cross-plugin collisions and allows same-plugin updates preserving usage stats', () => {
    const registry = new PluginCommandRegistry()
    registry.register('p1', 'Lights Plugin', 10, {
      trigger: '!lights',
      aliases: ['!color'],
      description: 'v1'
    })

    const onInvoke = vi.fn()
    registry.handleChatMessage(makeChatMessage({ text: '!lights red' }), onInvoke)
    registry.handleChatMessage(makeChatMessage({ text: '!color blue' }), onInvoke)

    // Cross-plugin collision on primary trigger or alias
    expect(() =>
      registry.register('p2', 'Other Plugin', 20, { trigger: '!lights' })
    ).toThrow('Command "!lights" is already registered by Lights Plugin')
    expect(() =>
      registry.register('p2', 'Other Plugin', 20, { trigger: '!glow', aliases: ['!color'] })
    ).toThrow('Command "!color" is already registered by Lights Plugin')

    // Same-plugin re-register updates metadata and aliases while preserving usageCount & lastUsedAt
    const updated = registry.register('p1', 'Lights Plugin', 11, {
      trigger: '!lights',
      aliases: ['!rgb'],
      description: 'v2'
    })
    expect(updated.description).toBe('v2')
    expect(updated.aliases).toEqual(['!rgb'])
    expect(updated.usageCount).toBe(2)
    expect(updated.lastUsedAt).not.toBeNull()

    // Old alias '!color' should no longer match (and is now free for another plugin)
    expect(registry.handleChatMessage(makeChatMessage({ text: '!color' }), onInvoke)).toBe(false)
    expect(() =>
      registry.register('p2', 'Other Plugin', 20, { trigger: '!color' })
    ).not.toThrow()
  })

  it('enforces max 100 commands per plugin and cleans up by plugin or webContents', () => {
    const registry = new PluginCommandRegistry()
    for (let i = 0; i < MAX_COMMANDS_PER_PLUGIN; i++) {
      registry.register('p1', 'Plugin One', 100, { trigger: `!cmd${i}` })
    }
    expect(() =>
      registry.register('p1', 'Plugin One', 100, { trigger: '!overflow' })
    ).toThrow(/more than 100 commands/i)

    // Updating existing command still allowed at limit
    expect(() =>
      registry.register('p1', 'Plugin One', 100, { trigger: '!cmd0', description: 'updated' })
    ).not.toThrow()

    registry.register('p2', 'Plugin Two', 200, { trigger: '!alpha' })
    registry.register('p2', 'Plugin Two', 201, { trigger: '!beta' })

    // Sorted alphabetically
    const triggers = registry.list().map((c) => c.trigger)
    expect(triggers[0]).toBe('!alpha')
    expect(triggers[1]).toBe('!beta')

    // Unregister single command (wrong plugin fails, owner succeeds)
    expect(registry.unregister('p1', '!alpha')).toBe(false)
    expect(registry.unregister('p2', '!alpha')).toBe(true)

    // Clear by webContents
    registry.clearForWebContents(201)
    expect(registry.list().some((c) => c.pluginId === 'p2')).toBe(false)

    // Clear by plugin
    registry.clearForPlugin('p1')
    expect(registry.list()).toEqual([])
  })

  it('ignores disabled commands', () => {
    const registry = new PluginCommandRegistry()
    registry.register('p1', 'Plugin One', 10, { trigger: '!muted', enabled: false })
    const onInvoke = vi.fn()
    expect(registry.handleChatMessage(makeChatMessage({ text: '!muted' }), onInvoke)).toBe(false)
    expect(onInvoke).not.toHaveBeenCalled()
  })
})
