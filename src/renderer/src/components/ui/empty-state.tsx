import * as React from 'react'

import { cn } from '@/lib/utils'

/**
 * The one empty / signed-out / disconnected pattern: what is missing, why it
 * matters, and the action that fixes it. `inline` is for a section inside a pane.
 */
export function EmptyState({
  icon,
  title,
  description,
  actions,
  inline = false,
  className
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  inline?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center select-none',
        inline ? 'px-3 py-4' : 'min-h-0 flex-1 px-6 py-8',
        className
      )}
    >
      {icon && (
        <span
          aria-hidden
          className="mb-3 flex size-10 items-center justify-center rounded-lg border border-border bg-raised text-muted-foreground [&_svg]:size-5"
        >
          {icon}
        </span>
      )}
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-[300px] text-xs leading-relaxed break-words text-muted-foreground">{description}</p>
      )}
      {actions && <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  )
}
