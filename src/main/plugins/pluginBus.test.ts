import { describe, expect, it } from 'vitest'
import {
  MAX_BUS_ACTIONS_PER_PLUGIN,
  MAX_BUS_PAYLOAD_BYTES,
  PluginBus
} from './pluginBus'

describe('PluginBus', () => {
  it('exposes, lists, finds, and removes actions across plugins', () => {
    const bus = new PluginBus()

    bus.exposeAction('obs-controller', 'OBS Controller', 10, 'scene.switch', 'Switch OBS scene')
    bus.exposeAction('govee-lights', 'Govee Lights', 20, 'lights:flash', 'Flash room lights')

    expect(bus.listActions()).toEqual([
      {
        pluginId: 'govee-lights',
        pluginName: 'Govee Lights',
        action: 'lights:flash',
        description: 'Flash room lights'
      },
      {
        pluginId: 'obs-controller',
        pluginName: 'OBS Controller',
        action: 'scene.switch',
        description: 'Switch OBS scene'
      }
    ])

    expect(bus.findActionOwner('obs-controller', 'scene.switch')).toEqual({ ownerWcId: 10 })
    expect(bus.findActionOwner('obs-controller', 'unknown')).toBeNull()

    // Re-exposing updates ownerWcId and description without duplicating
    bus.exposeAction('obs-controller', 'OBS Controller', 15, 'scene.switch', 'Updated')
    expect(bus.findActionOwner('obs-controller', 'scene.switch')).toEqual({ ownerWcId: 15 })
    expect(bus.listActions()).toHaveLength(2)

    bus.removeAction('obs-controller', 'scene.switch')
    expect(bus.findActionOwner('obs-controller', 'scene.switch')).toBeNull()
    expect(bus.listActions()).toHaveLength(1)
  })

  it('cleans up actions by pluginId and by webContents id', () => {
    const bus = new PluginBus()
    bus.exposeAction('p1', 'Plugin One', 100, 'act.one')
    bus.exposeAction('p1', 'Plugin One', 101, 'act.two')
    bus.exposeAction('p2', 'Plugin Two', 200, 'act.three')

    bus.clearForWebContents(100)
    expect(bus.findActionOwner('p1', 'act.one')).toBeNull()
    expect(bus.findActionOwner('p1', 'act.two')).toEqual({ ownerWcId: 101 })

    bus.clearForPlugin('p1')
    expect(bus.listActions()).toEqual([
      { pluginId: 'p2', pluginName: 'Plugin Two', action: 'act.three' }
    ])
  })

  it('validates action/topic names and enforces max 64 actions per plugin', () => {
    const bus = new PluginBus()

    const invalidNames = ['', '   ', '-starts-with-dash', '.dot', 'has space', 'bad/slash', 'a'.repeat(65)]
    for (const bad of invalidNames) {
      expect(() => bus.exposeAction('p1', 'Plugin One', 1, bad)).toThrow(/invalid bus action/i)
      expect(() => bus.createEvent('p1', 'Plugin One', bad, {})).toThrow(/invalid bus topic/i)
    }

    for (let i = 0; i < MAX_BUS_ACTIONS_PER_PLUGIN; i++) {
      bus.exposeAction('p1', 'Plugin One', 1, `action_${i}`)
    }
    expect(() => bus.exposeAction('p1', 'Plugin One', 1, 'overflow')).toThrow(/more than 64/i)
    // Updating existing action still allowed at cap
    expect(() => bus.exposeAction('p1', 'Plugin One', 1, 'action_0', 'updated')).not.toThrow()
  })

  it('creates validated events and enforces 256 KB payload size cap', () => {
    const bus = new PluginBus()

    const evt = bus.createEvent('p1', 'Plugin One', 'lights:color.changed', { color: '#ff0000' })
    expect(evt.fromPluginId).toBe('p1')
    expect(evt.fromPluginName).toBe('Plugin One')
    expect(evt.topic).toBe('lights:color.changed')
    expect(evt.payload).toEqual({ color: '#ff0000' })
    expect(typeof evt.timestamp).toBe('number')

    // Undefined payload is allowed
    const emptyEvt = bus.createEvent('p1', 'Plugin One', 'ping', undefined)
    expect(emptyEvt.payload).toBeUndefined()

    // Circular payload rejected
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => bus.createEvent('p1', 'Plugin One', 'bad', circular)).toThrow(/json-serializable/i)

    // Payload exceeding 256 KB rejected
    const oversized = 'x'.repeat(MAX_BUS_PAYLOAD_BYTES + 1)
    expect(() => bus.createEvent('p1', 'Plugin One', 'huge', { data: oversized })).toThrow(/256 KB/i)
  })
})
