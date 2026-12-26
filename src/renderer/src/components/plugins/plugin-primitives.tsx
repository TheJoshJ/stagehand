import * as React from 'react'
import { IconAlertCircle, IconAlertTriangle, IconDownload, IconPuzzle } from '@tabler/icons-react'

import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import type { InstalledPluginView, PluginFeedEntry } from '@shared/plugin-types'

import { installedStatus, PLUGIN_STATUS_STYLE } from './plugin-helpers'

export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'truncate rounded-[4px] border border-border bg-raised px-2 py-0.5 text-xs leading-[1.35] text-muted-foreground',
        className
      )}
    >
      {children}
    </span>
  )
}

export function PluginIcon({ icon, className }: { icon: PluginFeedEntry['icon']; className?: string }) {
  return icon ? <AppIconView icon={icon} className={className} /> : <IconPuzzle className={className} />
}

export function PluginEnabledSwitch({ plugin, disabled, bare, onChange }: {
  plugin: InstalledPluginView
  disabled: boolean
  /** In a table the column heading already says what the switch is. */
  bare?: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <label className="relative inline-flex min-h-7 cursor-pointer items-center justify-center gap-2 text-xs text-foreground/85">
      <Switch
        checked={plugin.enabled}
        disabled={disabled}
        aria-label={`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.manifest.name}`}
        onCheckedChange={onChange}
      />
      {!bare && (plugin.enabled ? 'Enabled' : 'Disabled')}
    </label>
  )
}

/** Keep runtime and setup states identical in lists, the page header and the About card. */
export function PluginStatus({ plugin, showUpdate = false, compact = false }: {
  plugin: InstalledPluginView
  showUpdate?: boolean
  compact?: boolean
}) {
  const status = installedStatus(plugin)
  const error = status === 'error'
  const setup = status === 'setup'
  const update = showUpdate && !error && !setup ? plugin.pendingUpdate : null
  const Icon = error ? IconAlertCircle : setup ? IconAlertTriangle : update ? IconDownload : null
  const { dot, label } = PLUGIN_STATUS_STYLE[status]

  return (
    <span className={cn('inline-flex items-center gap-1.5 align-middle', update && 'tabular-nums', error ? 'text-danger' : setup ? 'text-warn' : 'text-foreground')}>
      <span aria-hidden className={cn('grid shrink-0 place-items-center', !compact && 'size-4')}>
        {Icon ? <Icon className="size-4" /> : <span className={cn('size-1.5 rounded-full', dot)} />}
      </span>
      {update ? `v${update.version} available` : label}
    </span>
  )
}

export function BuiltInTag() {
  return (
    <span className="shrink-0 rounded-[4px] border border-strong px-1 py-px text-xs leading-[1.3] font-medium tracking-wide text-muted-foreground uppercase">
      Built-in
    </span>
  )
}

/** Flat underline tab; sits in an `items-stretch` row that carries the hairline. */
export function FlatTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={cn(
        'relative -mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-0.5 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:text-foreground',
        active ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}
