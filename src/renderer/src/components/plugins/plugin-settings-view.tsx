import * as React from 'react'
import { IconAlertCircle, IconAlertTriangle, IconChevronDown } from '@tabler/icons-react'

import { registerNativeSlot, type NativeSlotLayer } from '@/lib/native-views'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/ui/spinner'
import { PLUGIN_SETUP_SLOT_PREFIX } from '@shared/constants'
import type { InstalledPluginView } from '@shared/plugin-types'

import { hasSettings, missingSettings, needsSetup } from './plugin-helpers'
import { PluginHotkeysSection, PluginSettingsForm } from './plugin-settings-form'

/**
 * Hosts a plugin's own settings page (`manifest.setupUi`). It is a separate
 * native view (slot `plugin-setup:<id>`) positioned over this box; unmounting
 * unregisters the slot, which detaches the view.
 */
function PluginPageHost({ plugin, layer }: { plugin: InstalledPluginView; layer: NativeSlotLayer }) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const slotId = `${PLUGIN_SETUP_SLOT_PREFIX}${plugin.id}`

  React.useEffect(() => {
    const el = hostRef.current
    if (!el) return
    return registerNativeSlot(slotId, el, layer)
  }, [slotId, layer])

  return (
    <div ref={hostRef} className="absolute inset-0 overflow-hidden bg-[#0c0c0b]">
      {/* Placeholder until the native view paints over this box. */}
      <div className="absolute inset-0 flex items-center justify-center text-muted-foreground select-none">
        <Spinner className="size-3.5" />
      </div>
    </div>
  )
}

function Notice({ tone, children }: { tone: 'error' | 'setup'; children: React.ReactNode }) {
  const Icon = tone === 'error' ? IconAlertCircle : IconAlertTriangle
  return (
    <div
      role="status"
      className={cn(
        'flex items-start gap-2 rounded-md border px-3 py-2 text-xs',
        tone === 'error'
          ? 'border-danger/30 bg-danger/[0.07] text-danger'
          : 'border-warn/25 bg-warn/[0.06] text-warn'
      )}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words select-text">{children}</span>
    </div>
  )
}

/** What the built-in form holds, named after its contents. */
function formLabel(plugin: InstalledPluginView): string {
  const fields = plugin.manifest.settings ?? []
  const parts: string[] = []
  if (fields.length) parts.push(fields.some((f) => f.required || f.type === 'secret') ? 'Connection' : 'Options')
  if (plugin.manifest.hotkeys?.length) parts.push('Hotkeys')
  return parts.join(' & ')
}

/**
 * A plugin's one Settings screen, shown identically beside its panel and on its
 * page in the Plugins browser. Settings Stagehand stores (keys, options, hotkeys)
 * come first; the plugin's own settings page, if it has one, fills the rest.
 */
export function PluginSettingsView({ plugin, layer }: { plugin: InstalledPluginView; layer: NativeSlotLayer }) {
  const inPane = layer === 'dock'
  const name = plugin.manifest.name
  const hasPage = Boolean(plugin.enabled && plugin.manifest.setupUi)
  const label = formLabel(plugin)
  const missing = missingSettings(plugin)
  const unfinished = needsSetup(plugin)

  // The full page already shows the required form first. Its explicit shortcut opens the native view.
  const [formOpen, setFormOpen] = React.useState(inPane && unfinished)
  React.useEffect(() => setFormOpen(inPane && unfinished), [inPane, unfinished])

  const form = (
    <div className={cn('flex flex-col gap-3', hasPage && 'max-w-2xl')}>
      {plugin.status === 'error' && plugin.error && <Notice tone="error">{plugin.error}</Notice>}
      {/* With a page below, the section header already says what is missing. */}
      {unfinished && !hasPage && (
        <Notice tone="setup">To finish setting up {name}, add: {missing.join(', ')}.</Notice>
      )}
      {!plugin.enabled && plugin.manifest.setupUi && (
        <Notice tone="setup">{name} is off. Turn it on to see all of its settings.</Notice>
      )}
      {hasSettings(plugin) ? (
        <>
          {Boolean(plugin.manifest.settings?.length) && <PluginSettingsForm plugin={plugin} />}
          <PluginHotkeysSection plugin={plugin} className={cn(plugin.manifest.settings?.length && 'mt-2')} />
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Nothing to set up here. {plugin.manifest.ui ? 'Everything is in its panel.' : 'It works on its own.'}
        </p>
      )}
    </div>
  )

  if (!hasPage) return inPane ? <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{form}</div> : form

  return (
    <div
      className={cn(
        // In a short pane there is no room for both, so an open form takes over.
        'flex min-h-0 flex-1 flex-col [container-type:size]',
        !inPane && 'overflow-hidden border border-border'
      )}
    >
      {label ? (
        <>
          <button
            type="button"
            aria-expanded={formOpen}
            onClick={() => setFormOpen((o) => !o)}
            className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-panel px-4 text-left text-xs font-medium text-foreground/90 outline-none select-none hover:bg-hover focus-visible:bg-hover"
          >
            <IconChevronDown
              className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', !formOpen && '-rotate-90')}
            />
            {label}
            {unfinished && <span className="font-normal text-warn">Needs {missing.join(', ')}</span>}
          </button>
          {formOpen && (
            <div className="max-h-[50%] shrink-0 overflow-y-auto border-b border-border px-4 py-3 [@container(max-height:460px)]:max-h-none [@container(max-height:460px)]:flex-1 [@container(max-height:460px)]:shrink">
              {form}
            </div>
          )}
        </>
      ) : (
        plugin.status === 'error' && plugin.error && (
          <div className="shrink-0 border-b border-border px-4 py-3">
            <Notice tone="error">{plugin.error}</Notice>
          </div>
        )
      )}
      <div className={cn('relative min-h-0 flex-1', formOpen && label && '[@container(max-height:460px)]:hidden')}>
        <PluginPageHost key={plugin.id} plugin={plugin} layer={layer} />
      </div>
    </div>
  )
}
