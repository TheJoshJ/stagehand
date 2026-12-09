import * as React from 'react'

import { cn } from '@/lib/utils'

/** A full-height dashboard column. */
export function Column({ className, ...props }: React.ComponentProps<'section'>) {
  return (
    <section
      className={cn('flex min-h-0 min-w-0 flex-col border-r border-border last:border-r-0', className)}
      {...props}
    />
  )
}

/** 36px column header bar. */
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
    <header className={cn('shrink-0 border-b border-border bg-[#0d0d0d]', className)}>
      <div className="flex h-9 items-center gap-2 px-3">
        {icon && <span className="flex text-muted-foreground [&_svg]:size-3.5">{icon}</span>}
        <h2 className="font-display text-[13px] font-medium tracking-wide text-foreground">{title}</h2>
        {meta && <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">{meta}</div>}
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {children}
    </header>
  )
}

/** Card used inside scrollable columns. */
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
      {icon && <span className="flex text-muted-foreground/70 [&_svg]:size-3.5">{icon}</span>}
      <h3 className="font-display text-[12.5px] font-medium tracking-wide">{title}</h3>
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
        className="text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase"
      >
        {children}
      </label>
      {hint && <span className="text-[10.5px] text-muted-foreground/80 tabular-nums">{hint}</span>}
    </div>
  )
}
