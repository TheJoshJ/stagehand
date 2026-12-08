import { IconLoader2 } from '@tabler/icons-react'

import { cn } from '@/lib/utils'

function Spinner({ className }: { className?: string }) {
  return (
    <IconLoader2
      role="status"
      aria-label="Loading"
      className={cn('size-3.5 shrink-0 animate-spin text-muted-foreground', className)}
    />
  )
}

export { Spinner }
