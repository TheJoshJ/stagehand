import * as React from 'react'

import { cn } from '@/lib/utils'

export function Column({ className, ...props }: React.ComponentProps<'section'>) {
  return (
    <section
      className={cn('flex min-h-0 min-w-0 flex-col border-r border-border last:border-r-0', className)}
      {...props}
    />
  )
}

export function ColumnHeader({
  icon,
  title,
  meta,
  actions,
  className,
  children
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  className?: string
  children?: React.ReactNode
}) {
  return (
    <header className={cn('shrink-0 border-b border-border bg-panel', className)}>
      <div className="flex h-9 items-center gap-2 px-3">
        {icon && <span className="flex text-muted-foreground [&_svg]:size-3.5">{icon}</span>}
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {meta && <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{meta}</div>}
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {children}
    </header>
  )
}

export function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn('rounded-md border border-border bg-card text-card-foreground', className)}
      {...props}
    />
  )
}

export function CardHeader({
  icon,
  title,
  actions,
  className
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex h-9 items-center gap-2 border-b border-border px-3', className)}>
      {icon && <span className="flex text-muted-foreground/80 [&_svg]:size-3.5">{icon}</span>}
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="ml-auto flex items-center gap-1">{actions}</div>
    </div>
  )
}

export function CardBody({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-3 p-3', className)} {...props} />
}

export function FieldLabel({
  children,
  hint,
  htmlFor,
  className
}: {
  children: React.ReactNode
  hint?: React.ReactNode
  htmlFor?: string
  className?: string
}) {
  return (
    <div className={cn('mb-1 flex items-center justify-between gap-2', className)}>
      <label
        htmlFor={htmlFor}
        className="text-xs font-medium text-muted-foreground"
      >
        {children}
      </label>
      {hint && <span className="text-xs text-muted-foreground/80 tabular-nums">{hint}</span>}
    </div>
  )
}

/** A titled block inside a pane: flat, separated from its siblings by one hairline. */
export function Section({
  title,
  meta,
  actions,
  className,
  children
}: {
  title: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <section className={cn('border-b border-border px-3 pt-2 pb-3 last:border-b-0 group-data-roomy/pane:pt-3 group-data-roomy/pane:pb-4 group-data-short/pane:pt-1.5 group-data-short/pane:pb-2', className)}>
      <div className="mb-1.5 flex min-h-7 items-center gap-2 group-data-short/pane:mb-1">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {meta && <span className="min-w-0 truncate text-xs text-muted-foreground">{meta}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>
      </div>
      {children}
    </section>
  )
}
