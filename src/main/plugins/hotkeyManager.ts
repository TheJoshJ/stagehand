import { globalShortcut } from 'electron'
import type { PluginHotkeyBinding, PluginHotkeyDeclaration } from '@shared/plugin-types'

export interface ShortcutBackend {
  register: (accelerator: string, callback: () => void) => boolean
  unregister: (accelerator: string) => void
  isRegistered?: (accelerator: string) => boolean
}

const MODIFIER_CANONICAL: Record<string, string> = {
  command: 'command',
  cmd: 'command',
  control: 'control',
  ctrl: 'control',
  commandorcontrol: 'commandorcontrol',
  cmdorctrl: 'commandorcontrol',
  alt: 'alt',
  option: 'alt',
  altgr: 'altgr',
  shift: 'shift',
  super: 'super',
  meta: 'super'
}

const FUNCTION_KEY_RE = /^f([1-9]|1\d|2[0-4])$/i
const SAFE_TOKEN_RE = /^[A-Za-z0-9_.\-/,;'[\]\\`=~]+$/

export function validateAccelerator(
  raw: string
): { ok: true; normalized: string; canonical: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Shortcut must be a string.' }
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) {
    return { ok: false, reason: 'Shortcut is empty or too long.' }
  }
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, reason: 'Shortcut contains invalid whitespace or control characters.' }
  }

  const parts = trimmed.split('+')
  if (parts.some((p) => !p || !SAFE_TOKEN_RE.test(p))) {
    return { ok: false, reason: 'Shortcut contains invalid key tokens.' }
  }

  const keyToken = parts[parts.length - 1]
  const keyLower = keyToken.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(MODIFIER_CANONICAL, keyLower)) {
    return { ok: false, reason: 'Shortcut must end with a non-modifier key.' }
  }

  const modifierTokens = parts.slice(0, -1)
  const seenModifiers = new Set<string>()
  for (const mod of modifierTokens) {
    const canon = MODIFIER_CANONICAL[mod.toLowerCase()]
    if (!canon) {
      return { ok: false, reason: `Unknown modifier "${mod}" in shortcut.` }
    }
    if (seenModifiers.has(canon)) {
      return { ok: false, reason: `Duplicate modifier "${mod}" in shortcut.` }
    }
    seenModifiers.add(canon)
  }

  if (modifierTokens.length === 0 && !FUNCTION_KEY_RE.test(keyToken)) {
    return {
      ok: false,
      reason:
        'Global shortcuts must include a modifier (e.g. CommandOrControl, Ctrl, Alt, Shift, Super) or use a function key (F1–F24).'
    }
  }

  const canonicalMods = Array.from(seenModifiers).sort()
  const canonical = [...canonicalMods, keyLower].join('+')
  return { ok: true, normalized: trimmed, canonical }
}

function createElectronShortcutBackend(): ShortcutBackend {
  return {
    register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    isRegistered: (accelerator) => globalShortcut.isRegistered(accelerator)
  }
}

interface AcceleratorOwner {
  pluginId: string
  hotkeyId: string
  rawAccelerator: string
}

export class PluginHotkeyManager {
  private readonly backend: ShortcutBackend
  private readonly pluginBindings = new Map<string, PluginHotkeyBinding[]>()
  private readonly pluginOwnedCanonical = new Map<string, Set<string>>()
  private readonly acceleratorOwners = new Map<string, AcceleratorOwner>()

  constructor(
    private readonly onTrigger: (pluginId: string, hotkeyId: string) => void,
    backend?: ShortcutBackend
  ) {
    this.backend = backend ?? createElectronShortcutBackend()
  }

  syncPlugin(
    pluginId: string,
    enabled: boolean,
    hasHotkeyPerm: boolean,
    declarations: PluginHotkeyDeclaration[],
    userOverrides: Record<string, string | null> = {}
  ): PluginHotkeyBinding[] {
    this.unregisterOwnedShortcuts(pluginId)

    const bindings: PluginHotkeyBinding[] = []

    if (!enabled || !hasHotkeyPerm) {
      for (const decl of declarations) {
        const effective = Object.prototype.hasOwnProperty.call(userOverrides, decl.id)
          ? userOverrides[decl.id]
          : (decl.defaultAccelerator ?? null)
        bindings.push({
          id: decl.id,
          label: decl.label,
          ...(decl.description ? { description: decl.description } : {}),
          ...(decl.defaultAccelerator ? { defaultAccelerator: decl.defaultAccelerator } : {}),
          accelerator: typeof effective === 'string' && effective.trim() ? effective.trim() : null,
          active: false
        })
      }
      this.pluginBindings.set(pluginId, bindings)
      return bindings.map((b) => ({ ...b }))
    }

    const ownedCanonicals = new Set<string>()
    this.pluginOwnedCanonical.set(pluginId, ownedCanonicals)

    for (const decl of declarations) {
      const rawAcc = Object.prototype.hasOwnProperty.call(userOverrides, decl.id)
        ? userOverrides[decl.id]
        : (decl.defaultAccelerator ?? null)
      const effectiveAcc =
        typeof rawAcc === 'string' && rawAcc.trim() ? rawAcc.trim() : null

      const baseBinding = {
        id: decl.id,
        label: decl.label,
        ...(decl.description ? { description: decl.description } : {}),
        ...(decl.defaultAccelerator ? { defaultAccelerator: decl.defaultAccelerator } : {})
      }

      if (!effectiveAcc) {
        bindings.push({
          ...baseBinding,
          accelerator: null,
          active: false
        })
        continue
      }

      const validated = validateAccelerator(effectiveAcc)
      if (!validated.ok) {
        bindings.push({
          ...baseBinding,
          accelerator: effectiveAcc,
          active: false,
          conflict: validated.reason
        })
        continue
      }

      const existingOwner = this.acceleratorOwners.get(validated.canonical)
      if (existingOwner) {
        const conflictMsg =
          existingOwner.pluginId === pluginId
            ? `Already bound to "${existingOwner.hotkeyId}" in this plugin.`
            : `Conflicts with plugin "${existingOwner.pluginId}" (${existingOwner.hotkeyId}).`
        bindings.push({
          ...baseBinding,
          accelerator: validated.normalized,
          active: false,
          conflict: conflictMsg
        })
        continue
      }

      let registered = false
      let registerError: string | undefined
      try {
        registered = this.backend.register(validated.normalized, () => {
          this.onTrigger(pluginId, decl.id)
        })
      } catch (err) {
        registerError = err instanceof Error ? err.message : String(err)
      }

      if (registered) {
        this.acceleratorOwners.set(validated.canonical, {
          pluginId,
          hotkeyId: decl.id,
          rawAccelerator: validated.normalized
        })
        ownedCanonicals.add(validated.canonical)
        bindings.push({
          ...baseBinding,
          accelerator: validated.normalized,
          active: true
        })
      } else {
        bindings.push({
          ...baseBinding,
          accelerator: validated.normalized,
          active: false,
          conflict:
            registerError ??
            'Shortcut is already in use by another application or system hotkey.'
        })
      }
    }

    if (ownedCanonicals.size === 0) {
      this.pluginOwnedCanonical.delete(pluginId)
    }
    this.pluginBindings.set(pluginId, bindings)
    return bindings.map((b) => ({ ...b }))
  }

  unregisterPlugin(pluginId: string): void {
    this.unregisterOwnedShortcuts(pluginId)
    this.pluginBindings.delete(pluginId)
  }

  getBindings(pluginId: string): PluginHotkeyBinding[] {
    const bindings = this.pluginBindings.get(pluginId)
    return bindings ? bindings.map((b) => ({ ...b })) : []
  }

  dispose(): void {
    for (const pluginId of Array.from(this.pluginOwnedCanonical.keys())) {
      this.unregisterOwnedShortcuts(pluginId)
    }
    this.pluginOwnedCanonical.clear()
    this.acceleratorOwners.clear()
    this.pluginBindings.clear()
  }

  private unregisterOwnedShortcuts(pluginId: string): void {
    const owned = this.pluginOwnedCanonical.get(pluginId)
    if (!owned) return
    for (const canonical of owned) {
      const owner = this.acceleratorOwners.get(canonical)
      if (owner && owner.pluginId === pluginId) {
        this.acceleratorOwners.delete(canonical)
        try {
          this.backend.unregister(owner.rawAccelerator)
        } catch {
          // best-effort cleanup
        }
      }
    }
    this.pluginOwnedCanonical.delete(pluginId)
  }
}
