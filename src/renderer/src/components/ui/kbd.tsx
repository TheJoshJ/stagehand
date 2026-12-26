import * as React from 'react'

/** The one key cap style. `keys` is a shortcut such as "Ctrl K" or "Ctrl+Shift+P". */
export function Kbd({ keys }: { keys: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1" aria-label={keys}>
      {keys.split(/[+ ]/).map((key, i) => (
        <kbd key={i} className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-strong bg-hover px-1 font-sans text-2xs font-medium text-foreground">
          {key}
        </kbd>
      ))}
    </span>
  )
}
