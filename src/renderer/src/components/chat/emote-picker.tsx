import * as React from 'react'
import { IconMoodSmile, IconSearch } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { navigateChoices } from '@/components/ui/tab-navigation'
import type { EmoteInfo, ThirdPartyEmoteProvider } from '@shared/types'

const PROVIDER_ORDER: Record<EmoteInfo['provider'], number> = { '7tv': 0, bttv: 1, ffz: 2, twitch: 3 }

const PROVIDER_TABS: ReadonlyArray<{ id: ThirdPartyEmoteProvider; label: string }> = [
  { id: '7tv', label: '7TV' },
  { id: 'bttv', label: 'BTTV' },
  { id: 'ffz', label: 'FFZ' }
]

type PickerFilter = 'all' | ThirdPartyEmoteProvider

/** Emotes ordered for browsing: 7TV, BTTV, FFZ, then by case-insensitive name. */
export function pickerEmotes(map: Record<string, EmoteInfo>): EmoteInfo[] {
  return Object.values(map).sort(
    (a, b) =>
      PROVIDER_ORDER[a.provider] - PROVIDER_ORDER[b.provider] ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  )
}

function filterEmotes(emotes: readonly EmoteInfo[], query: string): EmoteInfo[] {
  const q = query.trim().toLowerCase()
  if (!q) return emotes as EmoteInfo[]
  const prefix: EmoteInfo[] = []
  const contains: EmoteInfo[] = []
  for (const e of emotes) {
    const n = e.name.toLowerCase()
    if (n.startsWith(q)) prefix.push(e)
    else if (n.includes(q)) contains.push(e)
  }
  return [...prefix, ...contains]
}

/** Composer toggle for the emote picker. */
export function EmotePickerButton({
  open,
  disabled,
  onToggle,
  buttonRef
}: {
  open: boolean
  disabled?: boolean
  onToggle: () => void
  buttonRef: React.RefObject<HTMLButtonElement | null>
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      onClick={onToggle}
      aria-label="Emotes"
      aria-expanded={open}
      aria-haspopup="dialog"
      data-tooltip-title="Emotes"
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none select-none hover:bg-raised hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40',
        open && 'bg-raised text-foreground'
      )}
    >
      <IconMoodSmile className="size-4" />
    </button>
  )
}

/**
 * Compact emote grid anchored directly above the composer. It is rendered
 * inside the chat panel (never in a portal), so it can't spill over the
 * native WebContentsView panes next to it.
 */
export function EmotePicker({
  emotes,
  enabledProviders,
  maxHeight,
  onPick,
  onClose,
  toggleRef
}: {
  emotes: readonly EmoteInfo[]
  /** Third-party providers switched on in Chat settings (drives the filter pills). */
  enabledProviders: readonly ThirdPartyEmoteProvider[]
  /** Space available above the composer inside the chat panel (px). */
  maxHeight: number
  /** `keepOpen` is true while Shift is held. */
  onPick: (emote: EmoteInfo, keepOpen: boolean) => void
  onClose: (restoreFocus: boolean) => void
  toggleRef: React.RefObject<HTMLButtonElement | null>
}) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const [query, setQuery] = React.useState('')
  const [filter, setFilter] = React.useState<PickerFilter>('all')
  const counts = React.useMemo(() => {
    const c: Record<ThirdPartyEmoteProvider, number> = { '7tv': 0, bttv: 0, ffz: 0 }
    for (const e of emotes) if (e.provider !== 'twitch') c[e.provider]++
    return c
  }, [emotes])
  const tabs = PROVIDER_TABS.filter((t) => enabledProviders.includes(t.id))
  // A provider switched off (or emptied) while selected falls back to All.
  const activeFilter: PickerFilter = filter !== 'all' && !enabledProviders.includes(filter) ? 'all' : filter
  const scoped = React.useMemo(
    () => (activeFilter === 'all' ? emotes : emotes.filter((e) => e.provider === activeFilter)),
    [emotes, activeFilter]
  )
  const results = React.useMemo(() => filterEmotes(scoped, query), [scoped, query])
  const allDisabled = enabledProviders.length === 0
  const searchId = React.useId()

  React.useEffect(() => {
    searchRef.current?.focus()
  }, [])

  // Escape closes (and swallows the key so nothing behind reacts);
  // a pointer press anywhere outside the picker / its toggle closes too.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose(true)
    }
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (!t || rootRef.current?.contains(t) || toggleRef.current?.contains(t)) return
      onClose(false)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [onClose, toggleRef])

  const height = Math.max(140, Math.min(300, maxHeight))

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Emote picker"
      style={{ height }}
      className="absolute right-2 bottom-full left-2 z-20 mb-1.5 ml-auto flex max-w-[340px] flex-col overflow-hidden rounded-md border border-border bg-panel shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)] select-none animate-in fade-in-0 slide-in-from-bottom-1 duration-150"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-2.5">
        <IconSearch className="size-3.5 shrink-0 text-muted-foreground/80" />
        <input
          id={searchId}
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && results[0]) {
              e.preventDefault()
              onPick(results[0], e.shiftKey)
            }
          }}
          placeholder="Search emotes"
          aria-label="Search emotes"
          autoComplete="off"
          spellCheck={false}
          className="h-8 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/80"
        />
        <span className="shrink-0 text-xs text-muted-foreground/80 tabular-nums">{results.length}</span>
      </div>
      {tabs.length > 1 && (
        <div role="tablist" aria-label="Emote provider" onKeyDown={navigateChoices} className="flex shrink-0 items-center gap-1 border-b border-border px-1.5 py-1">
          {([{ id: 'all', label: 'All' }, ...tabs] as ReadonlyArray<{ id: PickerFilter; label: string }>).map(({ id, label }) => {
            const active = activeFilter === id
            const count = id === 'all' ? emotes.length : counts[id]
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  setFilter(id)
                  // Arrow keys click too (detail 0): those keep focus on the tabs.
                  if (e.detail) searchRef.current?.focus()
                }}
                className={cn(
                  'flex h-6 items-center gap-1 rounded-[4px] px-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring/60',
                  active ? 'bg-hover text-foreground' : 'text-muted-foreground hover:bg-raised hover:text-foreground'
                )}
              >
                {label}
                <span className={cn('tabular-nums', active ? 'text-muted-foreground' : 'text-muted-foreground/80')}>{count}</span>
              </button>
            )
          })}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5 [scrollbar-width:thin]">
        {allDisabled && emotes.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            Third-party emotes disabled in Chat settings
          </p>
        ) : scoped.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            No {activeFilter === 'all' ? '7TV / BTTV / FFZ' : PROVIDER_TABS.find((t) => t.id === activeFilter)?.label}{' '}
            emotes loaded yet.
          </p>
        ) : results.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">No emotes match “{query.trim()}”.</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(36px,1fr))] gap-0.5">
            {results.map((emote) => (
              <button
                key={`${emote.provider}:${emote.id}:${emote.name}`}
                type="button"
                data-tooltip-title={emote.name}
                aria-label={emote.name}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => onPick(emote, e.shiftKey)}
                className="flex aspect-square items-center justify-center rounded-[4px] p-1 transition-colors outline-none hover:bg-raised focus-visible:bg-raised focus-visible:ring-1 focus-visible:ring-ring/60"
              >
                <img
                  src={emote.url}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  className="size-full max-h-7 max-w-7 object-contain"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
