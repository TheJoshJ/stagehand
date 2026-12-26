import * as React from 'react'

import { cn } from '@/lib/utils'

/**
 * The one empty pattern. A pane that only needs a connection says so in one
 * `title` sentence with an `InlineLink` in it; without a description the title
 * is a plain sentence. `inline` is for a section inside a pane.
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
      <p className={cn('text-sm', description ? 'font-semibold text-foreground' : 'max-w-[320px] text-balance text-muted-foreground')}>{title}</p>
      {description && (
        <p className="mt-1 max-w-[300px] text-xs leading-relaxed text-balance break-words text-muted-foreground">{description}</p>
      )}
      {actions && <div className="mt-3.5 flex empty:hidden flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  )
}

/** An action inside a sentence. Padding gives it a 24px target without moving the lines. */
export function InlineLink({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        '-my-1.5 rounded-[3px] py-1.5 font-medium text-foreground underline decoration-muted-foreground/70 underline-offset-[3px] outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring/80 disabled:opacity-60',
        className
      )}
      {...props}
    />
  )
}
