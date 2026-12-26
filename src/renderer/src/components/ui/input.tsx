import * as React from 'react'

import { cn } from '@/lib/utils'

function Input({ className, type = 'text', ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      spellCheck={false}
      className={cn(
        'h-8 w-full min-w-0 rounded-md border border-input bg-field px-2.5 text-xs text-foreground transition-[color,border-color,box-shadow] outline-none placeholder:text-muted-foreground/80 selection:bg-foreground/25',
        'hover:border-muted-foreground/70 focus-visible:border-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/35',
        'disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive/70 aria-invalid:ring-destructive/20',
        'file:border-0 file:bg-transparent file:text-xs file:font-medium',
        className
      )}
      {...props}
    />
  )
}

export { Input }
