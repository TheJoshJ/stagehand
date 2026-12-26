import * as React from 'react'
import { IconRestore, IconX } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type {
  InstalledPluginView,
  PluginHotkeyBinding,
  PluginSettingField,
  PluginsState
} from '@shared/plugin-types'
import type { ActionResult } from '@shared/types'

import { errMsg } from './plugin-helpers'

type DraftValue = string | boolean

function initialDraft(plugin: InstalledPluginView): Record<string, DraftValue> {
  const draft: Record<string, DraftValue> = {}
  for (const field of plugin.manifest.settings ?? []) {
    if (field.type === 'secret') continue
    const v = plugin.settingsValues[field.key] ?? field.default
    if (field.type === 'boolean') draft[field.key] = Boolean(v)
    else draft[field.key] = v === undefined || v === null ? '' : String(v)
  }
  return draft
}

/**
 * Settings form for one installed plugin. Shared by the Plugins browser and the
 * in-pane settings view so validation, secret handling and state updates live
 * in exactly one place.
 */
export function PluginSettingsForm({ plugin }: { plugin: InstalledPluginView }) {
  const { setPlugins } = useDashboard()
  const fields = plugin.manifest.settings ?? []
  const valuesKey = JSON.stringify(plugin.settingsValues)
  const [draft, setDraft] = React.useState(() => initialDraft(plugin))
  const [secrets, setSecrets] = React.useState<Record<string, string>>({})
  const [saving, setSaving] = React.useState(false)
  const [clearing, setClearing] = React.useState<string | null>(null)

  // Resync only when the persisted values change (log pushes must not wipe edits).
  React.useEffect(() => setDraft(initialDraft(plugin)), [plugin.id, valuesKey])

  if (fields.length === 0) {
    // The hotkeys section stands in for settings when that's all a plugin declares.
    if (plugin.hotkeyBindings?.length) return null
    return <p className="text-xs text-muted-foreground">This plugin has no settings.</p>
  }

  const apply = (r: ActionResult<PluginsState>) => {
    if (r.ok && r.data) setPlugins(r.data)
    return r.ok
  }

  const save = async () => {
    const values: Record<string, string | number | boolean> = {}
    for (const field of fields) {
      if (field.type === 'secret') continue
      const v = draft[field.key]
      if (field.type === 'boolean') {
        values[field.key] = Boolean(v)
      } else if (field.type === 'number') {
        const raw = String(v ?? '').trim()
        if (raw === '') {
          if (field.required) return toast.error(`${field.label} is required`)
          continue
        }
        const n = Number(raw)
        if (!Number.isFinite(n)) return toast.error(`${field.label} must be a number`)
        values[field.key] = n
      } else {
        const s = String(v ?? '')
        if (field.required && !s.trim()) return toast.error(`${field.label} is required`)
        values[field.key] = s
      }
    }
    const secretPatch: Record<string, string> = {}
    for (const field of fields) {
      if (field.type !== 'secret') continue
      const typed = secrets[field.key]?.trim()
      if (typed) secretPatch[field.key] = typed
      else if (field.required && !plugin.configuredSecretKeys.includes(field.key))
        return toast.error(`${field.label} is required`)
    }

    setSaving(true)
    try {
      const r = await window.stagehand.plugins.saveSettings({
        pluginId: plugin.id,
        values,
        ...(Object.keys(secretPatch).length ? { secrets: secretPatch } : {})
      })
      if (apply(r)) {
        setSecrets({})
        toast.success('Settings saved', plugin.manifest.name)
      } else toast.error('Could not save settings', r.error)
    } catch (err) {
      toast.error('Could not save settings', errMsg(err))
    } finally {
      setSaving(false)
    }
  }

  const clearSecret = async (field: PluginSettingField) => {
    setClearing(field.key)
    try {
      const r = await window.stagehand.plugins.saveSettings({
        pluginId: plugin.id,
        values: plugin.settingsValues,
        secrets: { [field.key]: null }
      })
      if (apply(r)) {
        setSecrets((s) => ({ ...s, [field.key]: '' }))
        toast.info(`Cleared ${field.label}`)
      } else toast.error('Could not clear secret', r.error)
    } catch (err) {
      toast.error('Could not clear secret', errMsg(err))
    } finally {
      setClearing(null)
    }
  }

  // Nothing to save until something differs from what is stored.
  const stored = initialDraft(plugin)
  const changed =
    Object.values(secrets).some((v) => v.trim()) || Object.keys(stored).some((key) => draft[key] !== stored[key])

  const set = (key: string, value: DraftValue) => setDraft((d) => ({ ...d, [key]: value }))

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {[...fields].sort((a, b) => Number(!!b.required) - Number(!!a.required)).map((field) => {
        const id = `plugin-${plugin.id}-${field.key}`
        const label = (
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {field.label}
            {field.required && <span className="ml-2 text-xs text-warn">Required</span>}
          </label>
        )
        const hint = field.description && (
          <p className="text-xs leading-snug text-muted-foreground">{field.description}</p>
        )

        if (field.type === 'boolean') {
          return (
            <div key={field.key} className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                {label}
                {hint}
              </div>
              <Switch
                id={id}
                aria-label={field.label}
                checked={Boolean(draft[field.key])}
                onCheckedChange={(v) => set(field.key, v)}
              />
            </div>
          )
        }

        let control: React.ReactNode
        if (field.type === 'select') {
          const items = field.options ?? []
          const current = String(draft[field.key] ?? '')
          control = (
            <Select<string>
              value={current || null}
              onValueChange={(v) => v !== null && set(field.key, v)}
              items={items}
            >
              <SelectTrigger id={id} className="w-full" aria-label={field.label}>
                <SelectValue placeholder={field.placeholder ?? 'Select…'} />
              </SelectTrigger>
              <SelectContent>
                {items.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        } else if (field.type === 'secret') {
          const saved = plugin.configuredSecretKeys.includes(field.key)
          control = (
            <div className="flex gap-1.5">
              <Input
                id={id}
                type="password"
                autoComplete="off"
                value={secrets[field.key] ?? ''}
                onChange={(e) => setSecrets((s) => ({ ...s, [field.key]: e.target.value }))}
                placeholder={saved ? 'Saved (leave blank to keep)' : (field.placeholder ?? '')}
                className="font-mono text-xs placeholder:font-sans"
              />
              {saved && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={clearing === field.key}
                  onClick={() => void clearSecret(field)}
                  className="text-muted-foreground hover:text-danger"
                >
                  {clearing === field.key && <Spinner />}
                  Clear
                </Button>
              )}
            </div>
          )
        } else {
          control = (
            <Input
              id={id}
              type={field.type === 'number' ? 'number' : 'text'}
              value={String(draft[field.key] ?? '')}
              onChange={(e) => set(field.key, e.target.value)}
              placeholder={field.placeholder}
            />
          )
        }

        return (
          <div key={field.key} className="flex flex-col gap-1.5">
            {label}
            {control}
            {hint}
          </div>
        )
      })}
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="default" disabled={saving || !changed}>
          {saving && <Spinner className="text-current" />}
          Save settings
        </Button>
      </div>
    </form>
  )
}

const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)

const CODE_KEYS: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
  PrintScreen: 'PrintScreen',
  MediaPlayPause: 'MediaPlayPause',
  MediaTrackNext: 'MediaNextTrack',
  MediaTrackPrevious: 'MediaPreviousTrack',
  MediaStop: 'MediaStop'
}

/** Electron key name for a physical key, or null for modifiers / unsupported keys. */
function acceleratorKey(e: KeyboardEvent): string | null {
  const { code } = e
  let m = /^Key([A-Z])$/.exec(code)
  if (m) return m[1]
  m = /^Digit(\d)$/.exec(code)
  if (m) return m[1]
  m = /^Numpad(\d)$/.exec(code)
  if (m) return `num${m[1]}`
  m = /^F(\d{1,2})$/.exec(code)
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 24) return code
  return CODE_KEYS[code] ?? null
}

type RecordResult = { kind: 'cancel' } | { kind: 'wait'; hint?: string } | { kind: 'done'; accelerator: string }

/** Turns a keydown into an Electron accelerator (e.g. `CommandOrControl+Shift+D`, `Alt+F9`). */
function keyEventToAccelerator(e: KeyboardEvent): RecordResult {
  const hasModifier = e.ctrlKey || e.altKey || e.shiftKey || e.metaKey
  if (e.key === 'Escape' && !hasModifier) return { kind: 'cancel' }
  const key = acceleratorKey(e)
  if (!key) return { kind: 'wait' }
  const isFn = /^F\d{1,2}$/.test(key)
  // Shift alone isn't enough to keep a global shortcut from eating normal typing.
  const strongModifier = e.ctrlKey || e.altKey || e.metaKey
  if (!isFn && !strongModifier) {
    return { kind: 'wait', hint: 'Add Ctrl, Alt or a function key' }
  }
  const parts: string[] = []
  if (IS_MAC) {
    if (e.metaKey) parts.push('CommandOrControl')
    if (e.ctrlKey) parts.push('Control')
  } else {
    if (e.ctrlKey) parts.push('CommandOrControl')
    if (e.metaKey) parts.push('Super')
  }
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(key)
  return { kind: 'done', accelerator: parts.join('+') }
}

/** Short display form: `CommandOrControl+Shift+D` → `Ctrl+Shift+D` (`⌘+Shift+D` on macOS). */
export function formatAccelerator(accelerator: string): string {
  return accelerator
    .split('+')
    .map((part) => {
      const p = part.trim()
      if (/^(CommandOrControl|CmdOrCtrl)$/i.test(p)) return IS_MAC ? '⌘' : 'Ctrl'
      if (/^(Command|Cmd)$/i.test(p)) return '⌘'
      if (/^(Control|Ctrl)$/i.test(p)) return 'Ctrl'
      if (/^(Option|Alt)$/i.test(p)) return IS_MAC ? '⌥' : 'Alt'
      if (/^(Super|Meta)$/i.test(p)) return IS_MAC ? '⌘' : 'Win'
      if (/^num(\d)$/i.test(p)) return `Num ${p.slice(3)}`
      return p.length === 1 ? p.toUpperCase() : p
    })
    .join('+')
}

function HotkeyRow({ plugin, binding }: { plugin: InstalledPluginView; binding: PluginHotkeyBinding }) {
  const { setPlugins } = useDashboard()
  const [recording, setRecording] = React.useState(false)
  const [hint, setHint] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const buttonRef = React.useRef<HTMLButtonElement>(null)

  const commit = React.useCallback(
    async (accelerator: string | null) => {
      setBusy(true)
      try {
        const r = await window.stagehand.plugins.setHotkey(plugin.id, binding.id, accelerator)
        if (!r.ok) {
          toast.error(`Could not set ${binding.label}`, r.error)
          return
        }
        if (r.data) setPlugins(r.data)
        const next = r.data?.plugins
          .find((p) => p.id === plugin.id)
          ?.hotkeyBindings?.find((b) => b.id === binding.id)
        if (accelerator && next?.conflict) {
          toast.error(`${formatAccelerator(accelerator)} is in use`, next.conflict)
        } else if (accelerator) {
          toast.success(`${binding.label} bound`, formatAccelerator(accelerator))
        } else {
          toast.info(`${binding.label} unbound`)
        }
      } catch (err) {
        toast.error(`Could not set ${binding.label}`, errMsg(err))
      } finally {
        setBusy(false)
      }
    },
    [plugin.id, binding.id, binding.label, setPlugins]
  )

  React.useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      const res = keyEventToAccelerator(e)
      if (res.kind === 'cancel') {
        setRecording(false)
      } else if (res.kind === 'wait') {
        if (res.hint) setHint(res.hint)
      } else {
        setRecording(false)
        if (res.accelerator !== binding.accelerator) void commit(res.accelerator)
      }
    }
    // Capture so the pane's Escape-to-close and other shortcuts never see these keys.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, binding.accelerator, commit])

  React.useEffect(() => {
    if (!recording) setHint(null)
  }, [recording])

  const bound = Boolean(binding.accelerator)
  const canReset =
    Boolean(binding.defaultAccelerator) && binding.accelerator !== binding.defaultAccelerator && !recording
  const inactive = bound && !binding.active && !binding.conflict

  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-xs font-medium text-foreground/90">{binding.label}</span>
        {binding.description && (
          <span className="text-xs leading-snug text-muted-foreground">{binding.description}</span>
        )}
        {binding.conflict && (
          <span className="text-xs leading-snug text-warn">{binding.conflict}</span>
        )}
        {inactive && (
          <span className="text-xs leading-snug text-muted-foreground">
            {plugin.enabled ? 'Not active' : 'Inactive while plugin is disabled'}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {canReset && (
          <button
            type="button"
            aria-label={`Reset ${binding.label} to default`}
            title={`Reset to ${formatAccelerator(binding.defaultAccelerator!)}`}
            disabled={busy}
            onClick={() => void commit(binding.defaultAccelerator!)}
            className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-colors outline-none hover:bg-[#262624] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          >
            <IconRestore className="size-3.5" />
          </button>
        )}
        <button
          ref={buttonRef}
          type="button"
          aria-label={
            recording
              ? `Recording shortcut for ${binding.label}`
              : `Change shortcut for ${binding.label}${bound ? ` (currently ${binding.accelerator})` : ''}`
          }
          aria-pressed={recording}
          data-hotkey-recording={recording ? '' : undefined}
          disabled={busy}
          onClick={() => setRecording((r) => !r)}
          onBlur={() => setRecording(false)}
          className={cn(
            'flex h-7 min-w-[84px] items-center justify-center rounded-[4px] border px-2 font-mono text-xs whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50',
            recording
              ? 'border-ring/70 bg-raised text-foreground'
              : bound
                ? 'border-[#2e2e2c] bg-[#0e0e0d] text-foreground hover:border-[#3a3937]'
                : 'border-[#2e2e2c] bg-[#0e0e0d] text-muted-foreground hover:border-[#3a3937] hover:text-foreground',
            binding.conflict && !recording && 'border-warn/40'
          )}
        >
          {recording
            ? (hint ?? 'Press shortcut… · Esc cancels')
            : bound
              ? formatAccelerator(binding.accelerator!)
              : 'Unbound'}
        </button>
        {bound && !recording && (
          <button
            type="button"
            aria-label={`Clear ${binding.label} shortcut`}
            title="Clear shortcut"
            disabled={busy}
            onClick={() => void commit(null)}
            className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-colors outline-none hover:bg-[#262624] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          >
            <IconX className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Global hotkeys a plugin declares (`manifest.hotkeys`), with a keycap recorder
 * per binding. Renders nothing when the plugin declares none.
 */
export function PluginHotkeysSection({ plugin, className }: { plugin: InstalledPluginView; className?: string }) {
  const bindings = plugin.hotkeyBindings ?? []
  if (bindings.length === 0) return null
  return (
    <section aria-label="Hotkeys" className={cn('flex flex-col gap-2 select-none', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium text-foreground">Hotkeys</h3>
        <span className="text-xs text-muted-foreground">Work even when Stagehand is in the background</span>
      </div>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-[6px] border border-border bg-field">
        {bindings.map((b) => (
          <HotkeyRow key={b.id} plugin={plugin} binding={b} />
        ))}
      </div>
    </section>
  )
}
