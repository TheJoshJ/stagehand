import * as React from 'react'
import { IconPuzzle } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import type { InstalledPluginView, PluginFeedEntry } from '@shared/plugin-types'

import { PLUGIN_STATUS_STYLE } from './plugin-helpers'

export function SectionTitle({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[12px] font-medium text-foreground/90">{children}</h3>
      {aside}
    </div>
  )
}

export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'truncate rounded-[4px] border border-[#2a2a28] bg-[#1a1a18] px-2 py-0.5 text-[10.5px] leading-[1.35] text-muted-foreground',
        className
      )}
    >
      {children}
    </span>
  )
}

export function TagRow({ tags, max = 2, className }: { tags: string[]; max?: number; className?: string }) {
  const shown = tags.slice(0, max)
  const more = tags.length - shown.length
  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      {shown.map((t) => (
        <Tag key={t} className="max-w-[48%]">
          {t}
        </Tag>
      ))}
      {more > 0 && (
        <span className="shrink-0 px-0.5 text-[10.5px] text-muted-foreground/70" title={tags.slice(max).join(', ')}>
          +{more} more
        </span>
      )}
    </div>
  )
}

export function PluginIcon({ icon, className }: { icon: PluginFeedEntry['icon']; className?: string }) {
  return icon ? <AppIconView icon={icon} className={className} /> : <IconPuzzle className={className} />
}

export function StatusDot({ plugin }: { plugin: InstalledPluginView }) {
  const dot = plugin.enabled ? PLUGIN_STATUS_STYLE[plugin.status].dot : 'bg-muted-foreground/40'
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dot)} />
}

export function BuiltInTag() {
  return (
    <span className="shrink-0 rounded-[4px] border border-[#2f2f2d] px-1 py-px text-[9.5px] leading-[1.3] font-medium tracking-wide text-muted-foreground uppercase">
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
      onClick={onClick}
      className={cn(
        'relative -mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-0.5 text-[12.5px] font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:text-foreground',
        active ? 'border-primary text-[#faf9f5]' : 'border-transparent text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}
