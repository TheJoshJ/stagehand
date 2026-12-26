import * as React from 'react'

import { cn } from '@/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-14 w-full resize-none rounded-md border border-border bg-field px-2.5 py-2 text-xs leading-relaxed text-foreground transition-[color,border-color,box-shadow] outline-none placeholder:text-muted-foreground/80 selection:bg-foreground/25',
        'hover:border-strong focus-visible:border-strong focus-visible:ring-2 focus-visible:ring-ring/35',
        'disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive/70',
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
