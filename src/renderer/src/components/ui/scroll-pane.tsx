import * as React from 'react'
import { IconChevronDown } from '@tabler/icons-react'

import { cn } from '@/lib/utils'

/** Whether content continues past the start or end of a scroll box. Change `key` when the box itself is swapped. */
export function useOverflow(ref: React.RefObject<HTMLElement | null>, axis: 'x' | 'y' = 'y', key?: unknown) {
  const [edges, setEdges] = React.useState({ start: false, end: false })
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const at = axis === 'y' ? el.scrollTop : el.scrollLeft
      const max = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
      const next = { start: at > 2, end: max - at > 2 }
      setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next))
    }
    const size = new ResizeObserver(measure)
    const watch = () => {
      size.disconnect()
      size.observe(el)
      for (const child of el.children) size.observe(child)
      measure()
    }
    const children = new MutationObserver(watch)
    watch()
    children.observe(el, { childList: true })
    el.addEventListener('scroll', measure, { passive: true })
    return () => {
      size.disconnect()
      children.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [ref, axis, key])
  return edges
}

/** Fades the edges of a sideways scroller that has more to show. */
export function edgeFade({ start, end }: { start: boolean; end: boolean }): React.CSSProperties | undefined {
  if (!start && !end) return undefined
  return { maskImage: `linear-gradient(to right, ${start ? 'transparent, #000 24px' : '#000'}, ${end ? '#000 calc(100% - 24px), transparent' : '#000'})` }
}

/**
 * The scrolling body of every pane. While content continues below, the bottom
 * edge fades and a chevron says so, even when the cut falls between two rows.
 */
export function ScrollPane({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const { end } = useOverflow(ref)
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={ref} className="@container min-h-0 flex-1 overflow-y-auto">
        <div className={cn('flex min-h-full flex-col', className)}>{children}</div>
      </div>
      {end && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-14 items-end justify-center bg-linear-to-t from-background from-35% to-transparent">
          {/* Pointer shortcut only: the keyboard already scrolls by moving focus. */}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Scroll down"
            data-tooltip-title="More below"
            onClick={() => ref.current?.scrollBy({ top: ref.current.clientHeight * 0.8, behavior: 'smooth' })}
            className="pointer-events-auto flex h-6 w-12 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <IconChevronDown className="size-4" />
          </button>
        </div>
      )}
    </div>
  )
}
