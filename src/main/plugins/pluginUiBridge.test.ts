import { describe, expect, it, vi } from 'vitest'
import type { PluginManifest } from '@shared/plugin-types'
import type { StreamEvent } from '@shared/types'
import type { SandboxPluginRecord } from './pluginSandboxIpc'
import { PluginUiBridge, sanitizeObsTelemetry } from './pluginUiBridge'

function makePlugin(id = 'test-plugin', name = 'Test Plugin'): SandboxPluginRecord {
  return {
    id,
    manifest: {
      id,
      name,
      version: '1.0.0',
      description: 'Test',
      author: 'Tester',
      permissions: ['activity:write']
    } as PluginManifest,
    enabled: true,
    grantedPermissions: ['activity:write'],
    settingsValues: {}
  }
}

describe('PluginUiBridge', () => {
  it('sanitizes OBS telemetry payloads and rejects non-objects', () => {
    expect(sanitizeObsTelemetry(null)).toBeNull()
    expect(sanitizeObsTelemetry('bad')).toBeNull()

    const out = sanitizeObsTelemetry({
      connected: 1,
      streaming: true,
      recording: false,
      streamTimecode: '01:23:45'.repeat(10),
      bitrateKbps: 6000,
      fps: Number.NaN,
      cpuUsage: Infinity,
      droppedFrames: 2
    })
    expect(out).not.toBeNull()
    expect(out?.connected).toBe(true)
    expect(out?.streaming).toBe(true)
    expect(out?.streamTimecode.length).toBe(32)
    expect(out?.bitrateKbps).toBe(6000)
    expect(out?.fps).toBeNull()
    expect(out?.cpuUsage).toBeNull()
    expect(out?.droppedFrames).toBe(2)
  })

  it('enforces toast validation and rate limits', () => {
    const onPluginToast = vi.fn()
    const bridge = new PluginUiBridge({
      onStateChanged: vi.fn(),
      onPluginToast,
      pushExternalEvent: vi.fn((event) => ({ event, duplicate: false }))
    })
    const rec = makePlugin()

    expect(() => bridge.emitPluginToast(rec, { title: '   ' })).toThrow(/title is required/i)

    for (let i = 0; i < 5; i++) {
      bridge.emitPluginToast(rec, { title: `Hello ${i}`, level: 'success' })
    }
    expect(onPluginToast).toHaveBeenCalledTimes(5)
    expect(() => bridge.emitPluginToast(rec, { title: 'Too many' })).toThrow(/rate limit/i)
  })

  it('sanitizes activity push events with manifest source and plugin userId prefix', () => {
    const pushed: Array<{ event: StreamEvent; options?: { silent?: boolean; sourcePluginId?: string } }> = []
    const bridge = new PluginUiBridge({
      onStateChanged: vi.fn(),
      pushExternalEvent: (event, options) => {
        pushed.push({ event, options })
        return { event, duplicate: false }
      }
    })
    const rec = makePlugin('kofi-sync', 'Ko-fi Sync')

    const res = bridge.pushPluginActivityEvent(rec, {
      type: 'tip',
      id: 'evt-1',
      user: 'Alice',
      userId: 'user-42',
      headline: 'Sent a tip!',
      message: 'Great stream',
      silent: true,
      meta: { amount: 5.556, currency: 'usd', provider: 'Ko-fi' }
    })

    expect(res.duplicate).toBe(false)
    expect(pushed).toHaveLength(1)
    expect(res.event.id).toBe('plugin:kofi-sync:evt-1')
    expect(res.event.userId).toBe('plugin:kofi-sync:user-42')
    expect(res.event.meta?.source).toBe('Ko-fi Sync')
    expect(res.event.meta?.sourcePluginId).toBe('kofi-sync')
    expect(res.event.meta?.amount).toBe(5.56)
    expect(res.event.meta?.currency).toBe('USD')
    expect(pushed[0].options).toEqual({ silent: true, sourcePluginId: 'kofi-sync' })
  })

  it('tracks badges and palette commands per plugin and webContents', () => {
    const onStateChanged = vi.fn()
    const bridge = new PluginUiBridge({
      onStateChanged,
      pushExternalEvent: vi.fn((event) => ({ event, duplicate: false }))
    })
    const rec = makePlugin()

    bridge.setPluginBadge(rec.id, '  LIVE  ')
    expect(bridge.getBadge(rec.id)).toBe('LIVE')
    bridge.setPluginBadge(rec.id, 'LIVE')
    expect(onStateChanged).toHaveBeenCalledTimes(1)

    bridge.registerPaletteCommand(rec, 10, { id: 'cmd-1', label: 'Run Thing' })
    bridge.registerPaletteCommand(rec, 20, { id: 'cmd-2', label: 'Other Thing' })
    expect(bridge.listPaletteCommands(rec.id).map((c) => c.id)).toEqual(['cmd-1', 'cmd-2'])

    bridge.clearPaletteCommandsForWebContents(10)
    expect(bridge.listPaletteCommands(rec.id).map((c) => c.id)).toEqual(['cmd-2'])

    bridge.unregisterPaletteCommand(rec.id, 'cmd-2')
    expect(bridge.listPaletteCommands(rec.id)).toEqual([])
  })
})
