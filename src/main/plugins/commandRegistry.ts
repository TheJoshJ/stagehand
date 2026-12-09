import type { ChatMessage } from '@shared/types'
import type {
  ChatCommandDefinition,
  ChatCommandInvocation,
  ChatCommandRole,
  RegisteredChatCommand
} from '@shared/plugin-types'

const TRIGGER_RE = /^![a-z0-9_-]{1,32}$/

export const MAX_COMMANDS_PER_PLUGIN = 100
export const MAX_ALIASES_PER_COMMAND = 8
export const MAX_USER_COOLDOWN_ENTRIES = 500

const ROLE_RANK: Record<ChatCommandRole, number> = {
  everyone: 0,
  subscriber: 1,
  vip: 2,
  moderator: 3,
  broadcaster: 4
}

interface CommandEntry {
  trigger: string
  aliases: string[]
  description: string
  usage?: string
  minRole: ChatCommandRole
  cooldownSec: number
  userCooldownSec: number
  broadcasterBypassCooldown: boolean
  enabled: boolean
  pluginId: string
  pluginName: string
  ownerWcId: number
  usageCount: number
  lastUsedAt: number | null
  lastGlobalTriggerAt: number | null
  userCooldowns: Map<string, number>
}

export function normalizeCommandTrigger(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Command trigger must be a string.')
  }
  const trimmed = raw.trim().toLowerCase()
  const normalized = trimmed.startsWith('!') ? trimmed : `!${trimmed}`
  if (!TRIGGER_RE.test(normalized)) {
    throw new Error(
      `Invalid command trigger "${raw}". Must match !name (1–32 letters, numbers, hyphens, or underscores).`
    )
  }
  return normalized
}

function getUserRoleRank(msg: ChatMessage): number {
  if (msg.isBroadcaster) return ROLE_RANK.broadcaster
  if (msg.isMod) return ROLE_RANK.moderator
  if (msg.isVip) return ROLE_RANK.vip
  if (msg.isSubscriber) return ROLE_RANK.subscriber
  return ROLE_RANK.everyone
}

function isValidRole(role: unknown): role is ChatCommandRole {
  return typeof role === 'string' && Object.prototype.hasOwnProperty.call(ROLE_RANK, role)
}

function normalizeCooldownSec(value: unknown): number {
  if (value === undefined || value === null) return 0
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0
  return n
}

function toRegisteredCommand(entry: CommandEntry): RegisteredChatCommand {
  return {
    trigger: entry.trigger,
    aliases: [...entry.aliases],
    description: entry.description,
    ...(entry.usage ? { usage: entry.usage } : {}),
    minRole: entry.minRole,
    cooldownSec: entry.cooldownSec,
    userCooldownSec: entry.userCooldownSec,
    broadcasterBypassCooldown: entry.broadcasterBypassCooldown,
    enabled: entry.enabled,
    pluginId: entry.pluginId,
    pluginName: entry.pluginName,
    usageCount: entry.usageCount,
    lastUsedAt: entry.lastUsedAt
  }
}

export class PluginCommandRegistry {
  private commands = new Map<string, CommandEntry>()
  private aliasToTrigger = new Map<string, string>()

  constructor(private readonly onChange?: (commands: RegisteredChatCommand[]) => void) {}

  register(
    pluginId: string,
    pluginName: string,
    ownerWcId: number,
    def: ChatCommandDefinition
  ): RegisteredChatCommand {
    const trigger = normalizeCommandTrigger(def.trigger)

    const aliases: string[] = []
    if (def.aliases !== undefined) {
      if (!Array.isArray(def.aliases)) {
        throw new Error(`Command "${trigger}" aliases must be an array.`)
      }
      const seen = new Set<string>([trigger])
      for (const rawAlias of def.aliases) {
        const normalizedAlias = normalizeCommandTrigger(rawAlias)
        if (seen.has(normalizedAlias)) continue
        seen.add(normalizedAlias)
        aliases.push(normalizedAlias)
      }
      if (aliases.length > MAX_ALIASES_PER_COMMAND) {
        throw new Error(
          `Command "${trigger}" exceeds the maximum of ${MAX_ALIASES_PER_COMMAND} aliases.`
        )
      }
    }

    const minRole: ChatCommandRole = def.minRole ?? 'everyone'
    if (!isValidRole(minRole)) {
      throw new Error(`Invalid minRole "${String(def.minRole)}" for command "${trigger}".`)
    }

    // Check primary trigger collisions
    const existingPrimaryOwner = this.aliasToTrigger.get(trigger)
    if (existingPrimaryOwner) {
      const ownerEntry = this.commands.get(existingPrimaryOwner)!
      if (ownerEntry.pluginId !== pluginId) {
        throw new Error(`Command "${trigger}" is already registered by ${ownerEntry.pluginName}`)
      }
      if (existingPrimaryOwner !== trigger) {
        throw new Error(
          `Command "${trigger}" is already registered as an alias of "${existingPrimaryOwner}" by ${ownerEntry.pluginName}`
        )
      }
    }

    // Check alias collisions
    for (const alias of aliases) {
      const aliasOwnerTrigger = this.aliasToTrigger.get(alias)
      if (!aliasOwnerTrigger) continue
      const ownerEntry = this.commands.get(aliasOwnerTrigger)!
      if (ownerEntry.pluginId !== pluginId) {
        throw new Error(`Command "${alias}" is already registered by ${ownerEntry.pluginName}`)
      }
      if (aliasOwnerTrigger !== trigger) {
        throw new Error(
          `Command "${alias}" is already registered on "${aliasOwnerTrigger}" by ${ownerEntry.pluginName}`
        )
      }
    }

    const existingSame = this.commands.get(trigger)
    if (!existingSame) {
      let pluginCommandCount = 0
      for (const entry of this.commands.values()) {
        if (entry.pluginId === pluginId) pluginCommandCount += 1
      }
      if (pluginCommandCount >= MAX_COMMANDS_PER_PLUGIN) {
        throw new Error(
          `Plugin "${pluginName}" cannot register more than ${MAX_COMMANDS_PER_PLUGIN} commands.`
        )
      }
    } else {
      // Remove stale aliases before updating
      for (const oldAlias of existingSame.aliases) {
        this.aliasToTrigger.delete(oldAlias)
      }
    }

    const usage =
      typeof def.usage === 'string' && def.usage.trim() ? def.usage.trim() : undefined

    const entry: CommandEntry = {
      trigger,
      aliases,
      description: typeof def.description === 'string' ? def.description.trim() : '',
      usage,
      minRole,
      cooldownSec: normalizeCooldownSec(def.cooldownSec),
      userCooldownSec: normalizeCooldownSec(def.userCooldownSec),
      broadcasterBypassCooldown: def.broadcasterBypassCooldown !== false,
      enabled: def.enabled !== false,
      pluginId,
      pluginName,
      ownerWcId,
      usageCount: existingSame?.usageCount ?? 0,
      lastUsedAt: existingSame?.lastUsedAt ?? null,
      lastGlobalTriggerAt: existingSame?.lastGlobalTriggerAt ?? null,
      userCooldowns: existingSame?.userCooldowns ?? new Map<string, number>()
    }

    this.commands.set(trigger, entry)
    this.aliasToTrigger.set(trigger, trigger)
    for (const alias of aliases) {
      this.aliasToTrigger.set(alias, trigger)
    }

    this.emitChange()
    return toRegisteredCommand(entry)
  }

  unregister(pluginId: string, trigger: string): boolean {
    let normalized: string
    try {
      normalized = normalizeCommandTrigger(trigger)
    } catch {
      return false
    }

    const entry = this.commands.get(normalized)
    if (!entry || entry.pluginId !== pluginId) return false

    this.deleteEntry(entry)
    this.emitChange()
    return true
  }

  clearForPlugin(pluginId: string): void {
    let removed = false
    for (const entry of Array.from(this.commands.values())) {
      if (entry.pluginId === pluginId) {
        this.deleteEntry(entry)
        removed = true
      }
    }
    if (removed) this.emitChange()
  }

  clearForWebContents(wcId: number): void {
    let removed = false
    for (const entry of Array.from(this.commands.values())) {
      if (entry.ownerWcId === wcId) {
        this.deleteEntry(entry)
        removed = true
      }
    }
    if (removed) this.emitChange()
  }

  list(): RegisteredChatCommand[] {
    return Array.from(this.commands.values())
      .map(toRegisteredCommand)
      .sort((a, b) => a.trigger.localeCompare(b.trigger))
  }

  handleChatMessage(
    msg: ChatMessage,
    onInvoke: (target: {
      pluginId: string
      ownerWcId: number
      invocation: ChatCommandInvocation
    }) => void
  ): boolean {
    if (msg.deleted) return false
    const trimmed = msg.text.trim()
    if (!trimmed.startsWith('!')) return false

    const spaceIdx = trimmed.search(/\s/)
    const matchedAlias = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
    const rawArgs = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx).trim()
    const args = rawArgs ? rawArgs.split(/\s+/) : []
    const cleanedTarget = args[0]?.replace(/^@/, '')
    const target = cleanedTarget ? cleanedTarget : undefined

    const primaryTrigger = this.aliasToTrigger.get(matchedAlias)
    if (!primaryTrigger) return false

    const entry = this.commands.get(primaryTrigger)
    if (!entry || !entry.enabled) return false

    if (getUserRoleRank(msg) < ROLE_RANK[entry.minRole]) {
      return false
    }

    const now = Date.now()
    const bypassCooldown = msg.isBroadcaster && entry.broadcasterBypassCooldown !== false
    const userKey = (msg.userId || msg.userName).toLowerCase()

    if (!bypassCooldown) {
      if (
        entry.cooldownSec > 0 &&
        entry.lastGlobalTriggerAt !== null &&
        now - entry.lastGlobalTriggerAt < entry.cooldownSec * 1000
      ) {
        return false
      }
      if (entry.userCooldownSec > 0) {
        const lastUserAt = entry.userCooldowns.get(userKey)
        if (lastUserAt !== undefined && now - lastUserAt < entry.userCooldownSec * 1000) {
          return false
        }
      }
    }

    entry.usageCount += 1
    entry.lastUsedAt = now
    entry.lastGlobalTriggerAt = now

    if (entry.userCooldownSec > 0) {
      entry.userCooldowns.delete(userKey)
      entry.userCooldowns.set(userKey, now)
      while (entry.userCooldowns.size > MAX_USER_COOLDOWN_ENTRIES) {
        const oldestKey = entry.userCooldowns.keys().next().value
        if (oldestKey === undefined) break
        entry.userCooldowns.delete(oldestKey)
      }
    }

    const invocation: ChatCommandInvocation = {
      trigger: entry.trigger,
      matchedAlias,
      args,
      rawArgs,
      ...(target ? { target } : {}),
      message: msg
    }

    onInvoke({
      pluginId: entry.pluginId,
      ownerWcId: entry.ownerWcId,
      invocation
    })
    this.emitChange()
    return true
  }

  private deleteEntry(entry: CommandEntry): void {
    this.commands.delete(entry.trigger)
    this.aliasToTrigger.delete(entry.trigger)
    for (const alias of entry.aliases) {
      this.aliasToTrigger.delete(alias)
    }
  }

  private emitChange(): void {
    this.onChange?.(this.list())
  }
}
