import * as React from 'react'
import { IconChevronDown } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { navigateChoices } from '@/components/ui/tab-navigation'

export interface ActivityFilter<K extends string> {
  key: K
  label: string
  /** Unread events of this kind; 0 shows no number. */
  count: number
}

const ITEM =
  'relative inline-flex h-8 min-w-6 shrink-0 items-center justify-center gap-1 rounded-[4px] px-1.5 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset'

const Underline = () => <span aria-hidden className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-foreground" />

function Name({ label, count }: { label: string; count: number }) {
  return (
    <span className="flex items-baseline gap-1">
      {label}
      {count > 0 && <span className="font-normal text-muted-foreground tabular-nums">{count}</span>}
    </span>
  )
}

/** Up, Down, Home and End move through the menu. */
function onMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
  const items = [...e.currentTarget.querySelectorAll('button')]
  const at = items.indexOf(document.activeElement as HTMLButtonElement)
  const to =
    e.key === 'ArrowDown' ? (at + 1) % items.length
    : e.key === 'ArrowUp' ? (at + items.length - 1) % items.length
    : e.key === 'Home' ? 0
    : e.key === 'End' ? items.length - 1
    : -1
  if (to < 0) return
  e.preventDefault()
  items[to].focus()
}

/**
 * One line of filters at every width. Those that do not fit move, in order, into
 * a More menu, which takes the name of the filter in use when it holds it.
 */
export function ActivityFilters<K extends string>({
  filters,
  active,
  onSelect
}: {
  filters: ReadonlyArray<ActivityFilter<K>>
  active: K
  onSelect: (key: K) => void
}) {
  const barRef = React.useRef<HTMLDivElement>(null)
  const rulerRef = React.useRef<HTMLDivElement>(null)
  const [fit, setFit] = React.useState(filters.length)
  const [open, setOpen] = React.useState(false)
  const activeAt = filters.findIndex((f) => f.key === active)

  React.useLayoutEffect(() => {
    const bar = barRef.current
    const ruler = rulerRef.current
    if (!bar || !ruler) return
    const measure = () => {
      const widths = [...ruler.children].map((el) => el.getBoundingClientRect().width)
      const more = widths.pop() ?? 0
      const style = getComputedStyle(bar)
      const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const upTo = (n: number) => widths.slice(0, n).reduce((sum, w) => sum + w, 0)
      let n = widths.length
      if (upTo(n) > room) {
        // The chevron adds 18px to the name the menu takes over.
        do n -= 1
        while (n > 1 && upTo(n) + (activeAt >= n ? widths[activeAt] + 18 : more) > room)
      }
      setFit(n)
    }
    measure()
    const size = new ResizeObserver(measure)
    size.observe(bar)
    size.observe(ruler)
    return () => size.disconnect()
  }, [filters, activeAt])

  const shown = filters.slice(0, fit)
  const rest = filters.slice(fit)
  const inMenu = rest.find((f) => f.key === active)

  return (
    <div ref={barRef} className="relative flex h-8 items-stretch overflow-hidden px-1.5">
      <div role="tablist" aria-label="Event filter" onKeyDown={navigateChoices} className="flex">
        {shown.map((f, i) => {
          const selected = f.key === active
          return (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected || (inMenu && i === 0) ? 0 : -1}
              onClick={() => onSelect(f.key)}
              className={cn(ITEM, selected ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              <Name {...f} />
              {selected && <Underline />}
            </button>
          )
        })}
      </div>
      {rest.length > 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            aria-label={inMenu ? `More filters, showing ${inMenu.label}` : 'More filters'}
            className={cn(ITEM, inMenu ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground data-popup-open:text-foreground')}
          >
            {inMenu ? <Name {...inMenu} /> : 'More'}
            <IconChevronDown aria-hidden className="size-3.5" />
            {inMenu && <Underline />}
          </PopoverTrigger>
          <PopoverContent align="end" className="w-40 p-1 select-none" onKeyDown={onMenuKeyDown}>
            {rest.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={f.key === active}
                onClick={() => {
                  onSelect(f.key)
                  setOpen(false)
                }}
                className={cn(
                  'flex h-8 w-full items-center justify-between rounded-[5px] px-2 text-sm text-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset',
                  f.key === active && 'bg-strong/70 font-semibold'
                )}
              >
                {f.label}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">{f.count}</span>
              </button>
            ))}
          </PopoverContent>
        </Popover>
      )}
      {/* Every name at its widest, unseen, to measure what fits. */}
      <div ref={rulerRef} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 flex">
        {filters.map((f) => (
          <span key={f.key} className={cn(ITEM, 'font-semibold')}>
            <Name {...f} />
          </span>
        ))}
        <span className={ITEM}>
          More
          <IconChevronDown className="size-3.5" />
        </span>
      </div>
    </div>
  )
}
