import * as React from 'react'

import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type { InstalledPluginView, PluginSettingField, PluginsState } from '@shared/plugin-types'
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
    return <p className="text-[11.5px] text-muted-foreground">This plugin has no settings.</p>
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

  const set = (key: string, value: DraftValue) => setDraft((d) => ({ ...d, [key]: value }))

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {fields.map((field) => {
        const id = `plugin-${plugin.id}-${field.key}`
        const label = (
          <label htmlFor={id} className="text-[11px] font-medium text-foreground/85">
            {field.label}
            {field.required && <span className="ml-0.5 text-primary">*</span>}
          </label>
        )
        const hint = field.description && (
          <p className="text-[10.5px] leading-snug text-muted-foreground">{field.description}</p>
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
                size="sm"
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
                className="font-mono text-[11px]"
              />
              {saved && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={clearing === field.key}
                  onClick={() => void clearSecret(field)}
                  className="text-muted-foreground hover:text-[#ff7a70]"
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
        <Button type="submit" size="sm" disabled={saving}>
          {saving && <Spinner className="text-current" />}
          Save Settings
        </Button>
      </div>
    </form>
  )
}
