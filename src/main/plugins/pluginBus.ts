import type { PluginBusActionInfo, PluginBusEvent } from '@shared/plugin-types'

const BUS_IDENTIFIER_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/i

export const MAX_BUS_ACTIONS_PER_PLUGIN = 64
export const MAX_BUS_PAYLOAD_BYTES = 256 * 1024 // 256 KB

interface BusActionEntry {
  pluginId: string
  pluginName: string
  ownerWcId: number
  action: string
  description?: string
}

function validateBusIdentifier(value: unknown, kind: 'action' | 'topic'): string {
  if (typeof value !== 'string') {
    throw new Error(`Bus ${kind} name must be a string.`)
  }
  const trimmed = value.trim()
  if (!BUS_IDENTIFIER_RE.test(trimmed)) {
    throw new Error(
      `Invalid bus ${kind} name "${value}". Must be 1–64 characters matching /^[a-z0-9][a-z0-9_.:-]{0,63}$/i.`
    )
  }
  return trimmed
}

function actionKey(pluginId: string, action: string): string {
  return `${pluginId}\0${action}`
}

export class PluginBus {
  private actions = new Map<string, BusActionEntry>()

  exposeAction(
    pluginId: string,
    pluginName: string,
    ownerWcId: number,
    action: string,
    description?: string
  ): void {
    const validAction = validateBusIdentifier(action, 'action')
    const key = actionKey(pluginId, validAction)

    if (!this.actions.has(key)) {
      let count = 0
      for (const entry of this.actions.values()) {
        if (entry.pluginId === pluginId) count += 1
      }
      if (count >= MAX_BUS_ACTIONS_PER_PLUGIN) {
        throw new Error(
          `Plugin "${pluginName}" cannot expose more than ${MAX_BUS_ACTIONS_PER_PLUGIN} bus actions.`
        )
      }
    }

    const cleanDesc =
      typeof description === 'string' && description.trim() ? description.trim() : undefined

    this.actions.set(key, {
      pluginId,
      pluginName,
      ownerWcId,
      action: validAction,
      ...(cleanDesc ? { description: cleanDesc } : {})
    })
  }

  removeAction(pluginId: string, action: string): void {
    if (typeof action !== 'string') return
    this.actions.delete(actionKey(pluginId, action.trim()))
  }

  listActions(): PluginBusActionInfo[] {
    return Array.from(this.actions.values())
      .map((entry) => ({
        pluginId: entry.pluginId,
        pluginName: entry.pluginName,
        action: entry.action,
        ...(entry.description ? { description: entry.description } : {})
      }))
      .sort((a, b) => a.pluginId.localeCompare(b.pluginId) || a.action.localeCompare(b.action))
  }

  findActionOwner(pluginId: string, action: string): { ownerWcId: number } | null {
    if (typeof action !== 'string') return null
    const entry = this.actions.get(actionKey(pluginId, action.trim()))
    return entry ? { ownerWcId: entry.ownerWcId } : null
  }

  clearForPlugin(pluginId: string): void {
    for (const [key, entry] of this.actions.entries()) {
      if (entry.pluginId === pluginId) {
        this.actions.delete(key)
      }
    }
  }

  clearForWebContents(wcId: number): void {
    for (const [key, entry] of this.actions.entries()) {
      if (entry.ownerWcId === wcId) {
        this.actions.delete(key)
      }
    }
  }

  createEvent(
    fromPluginId: string,
    fromPluginName: string,
    topic: string,
    payload: unknown
  ): PluginBusEvent {
    const validTopic = validateBusIdentifier(topic, 'topic')

    if (payload !== undefined) {
      let serialized: string | undefined
      try {
        serialized = JSON.stringify(payload)
      } catch {
        throw new Error('Bus event payload must be JSON-serializable.')
      }
      if (serialized !== undefined && Buffer.byteLength(serialized, 'utf-8') > MAX_BUS_PAYLOAD_BYTES) {
        throw new Error(
          `Bus event payload exceeds maximum size of ${MAX_BUS_PAYLOAD_BYTES} bytes (256 KB).`
        )
      }
    }

    return {
      fromPluginId,
      fromPluginName,
      topic: validTopic,
      payload,
      timestamp: Date.now()
    }
  }
}
