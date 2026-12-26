import * as React from 'react'
import { IconCheck, IconDeviceGamepad2, IconSearch, IconSelector } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import type { TwitchCategory } from '@shared/types'

function boxArt(url: string | undefined, w: number, h: number): string | undefined {
  return url?.replace('{width}', String(w)).replace('{height}', String(h))
}

function BoxArt({ url, className }: { url?: string; className?: string }) {
  const src = boxArt(url, 52, 72)
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-[3px] border border-border bg-raised text-muted-foreground',
        className
      )}
    >
      {src ? <img src={src} alt="" className="size-full object-cover" draggable={false} /> : <IconDeviceGamepad2 className="size-3" />}
    </span>
  )
}

export function CategoryPicker({
  value,
  onChange,
  id
}: {
  value: { id: string; name: string; boxArtUrl?: string }
  onChange: (category: TwitchCategory) => void
  id?: string
}) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [results, setResults] = React.useState<TwitchCategory[]>([])
  const [loading, setLoading] = React.useState(false)
  const [highlight, setHighlight] = React.useState(0)
  const inputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (!open) return
    const q = query.trim()
    if (!q) {
      setResults([])
      setLoading(false)
      return
    }
    setLoading(true)
    let cancelled = false
    const timer = setTimeout(() => {
      window.stagehand.twitch
        .searchCategories(q)
        .then((r) => {
          if (cancelled) return
          setResults(r.slice(0, 12))
          setHighlight(0)
        })
        .catch(() => !cancelled && setResults([]))
        .finally(() => !cancelled && setLoading(false))
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, open])

  const choose = (cat: TwitchCategory) => {
    onChange(cat)
    setOpen(false)
    setQuery('')
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverTrigger
        id={id}
        aria-label={value.name ? `Category: ${value.name}` : 'Category'}
        className="flex h-9 w-full items-center gap-2 rounded-md border group-data-roomy/pane:h-10 border-input bg-field pr-1.5 pl-1.5 text-left text-xs transition-colors outline-none hover:border-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring/35 data-popup-open:border-muted-foreground"
      >
        <BoxArt url={value.boxArtUrl} className="h-[26px] w-[19px]" />
        <span className={cn('min-w-0 flex-1 truncate', !value.name && 'text-muted-foreground/80')}>
          {value.name || 'Category'}
        </span>
        <IconSelector className="size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent className="w-(--anchor-width) min-w-64 p-0" initialFocus={inputRef}>
        <div className="flex items-center gap-2 border-b border-border px-2.5">
          <IconSearch className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search categories"
            aria-label="Search categories"
            spellCheck={false}
            className="h-9 w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground/80"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setHighlight((h) => Math.min(results.length - 1, h + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setHighlight((h) => Math.max(0, h - 1))
              } else if (e.key === 'Enter' && results[highlight]) {
                e.preventDefault()
                choose(results[highlight])
              }
            }}
          />
          {loading && <Spinner />}
        </div>
        <div role="listbox" aria-label="Categories" className="max-h-64 overflow-y-auto p-1">
          {!query.trim() && (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">Type to search</p>
          )}
          {query.trim() && !loading && results.length === 0 && (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">No categories found.</p>
          )}
          {results.map((cat, i) => (
            <button
              key={cat.id}
              type="button"
              role="option"
              aria-selected={cat.id === value.id}
              onMouseEnter={() => setHighlight(i)}
              onClick={() => choose(cat)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs outline-none',
                i === highlight && 'bg-hover'
              )}
            >
              <BoxArt url={cat.boxArtUrl} className="h-[26px] w-[19px]" />
              <span className="min-w-0 flex-1 truncate">{cat.name}</span>
              {cat.id === value.id && <IconCheck className="size-3.5 text-foreground" />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
