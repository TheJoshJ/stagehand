import * as React from 'react'
import { IconAlertTriangle, IconPuzzle } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import type { InstalledPluginView, PluginFeedEntry } from '@shared/plugin-types'

import { PLUGIN_STATUS_STYLE } from './plugin-helpers'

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

export function StatusDot({ plugin }: { plugin: InstalledPluginView }) {
  if (plugin.enabled && plugin.status === 'error') return <IconAlertTriangle aria-hidden className="size-4 text-danger" />
  const dot = plugin.enabled ? PLUGIN_STATUS_STYLE[plugin.status].dot : 'bg-muted-foreground/40'
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dot)} />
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
