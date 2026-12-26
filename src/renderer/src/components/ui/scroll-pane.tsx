import * as React from 'react'

import { cn } from '@/lib/utils'

const MIN_THUMB_PX = 28

/**
 * A thin scrollbar thumb, drawn at rest whenever its box overflows. Place it
 * beside the scrolling element inside a `relative` parent, and hide the box's
 * own scrollbar with `no-scrollbar`. Change `watch` when the box is swapped.
 */
export function ScrollThumb({
  box,
  axis = 'y',
  watch,
  className
}: {
  box: React.RefObject<HTMLElement | null>
  axis?: 'x' | 'y'
  watch?: unknown
  className?: string
}) {
  const trackRef = React.useRef<HTMLDivElement>(null)
  const thumbRef = React.useRef<HTMLDivElement>(null)
  const drag = React.useRef<{ pointer: number; scroll: number } | null>(null)
  const y = axis === 'y'

  const measure = React.useCallback(() => {
    const el = box.current
    const track = trackRef.current
    if (!el || !track) return null
    const view = y ? el.clientHeight : el.clientWidth
    const total = y ? el.scrollHeight : el.scrollWidth
    const room = y ? track.clientHeight : track.clientWidth
    const size = Math.max(MIN_THUMB_PX, (room * view) / total)
    return { el, travel: total - view, room, size }
  }, [box, y])

  // Written straight to the DOM: chat scrolls far too often to render for it.
  React.useLayoutEffect(() => {
    const el = box.current
    const track = trackRef.current
    const thumb = thumbRef.current
    if (!el || !track || !thumb) return
    const place = () => {
      const travel = y ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
      track.style.visibility = travel > 2 ? 'visible' : 'hidden'
      const m = measure()
      if (!m || travel <= 2) return
      const at = ((y ? el.scrollTop : el.scrollLeft) / m.travel) * (m.room - m.size)
      thumb.style[y ? 'height' : 'width'] = `${m.size}px`
      thumb.style.transform = y ? `translateY(${at}px)` : `translateX(${at}px)`
    }
    const size = new ResizeObserver(place)
    const observe = () => {
      size.disconnect()
      size.observe(el)
      for (const child of el.children) size.observe(child)
      place()
    }
    const children = new MutationObserver(observe)
    observe()
    children.observe(el, { childList: true })
    el.addEventListener('scroll', place, { passive: true })
    return () => {
      size.disconnect()
      children.disconnect()
      el.removeEventListener('scroll', place)
    }
  }, [box, y, watch, measure])

  return (
    <div
      ref={trackRef}
      aria-hidden
      className={cn('pointer-events-none invisible absolute z-10', y ? 'inset-y-0.5 right-0 w-2' : 'inset-x-0.5 bottom-0 h-2', className)}
    >
      <div
        ref={thumbRef}
        data-scroll-thumb
        className={cn('group/thumb pointer-events-auto flex touch-none', y ? 'w-full justify-center' : 'h-full items-center')}
        onPointerDown={(e) => {
          const el = box.current
          if (e.button !== 0 || !el) return
          e.preventDefault()
          e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { pointer: y ? e.clientY : e.clientX, scroll: y ? el.scrollTop : el.scrollLeft }
        }}
        onPointerMove={(e) => {
          const m = measure()
          if (!drag.current || !m) return
          const moved = (y ? e.clientY : e.clientX) - drag.current.pointer
          const next = drag.current.scroll + (moved / Math.max(1, m.room - m.size)) * m.travel
          if (y) m.el.scrollTop = next
          else m.el.scrollLeft = next
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onWheel={(e) => box.current?.scrollBy(e.deltaX, e.deltaY)}
      >
        <span
          className={cn(
            'rounded-full bg-[#6b6a63] transition-colors group-hover/thumb:bg-[#93918a] group-active/thumb:bg-[#93918a]',
            y ? 'h-full w-1' : 'h-1 w-full'
          )}
        />
      </div>
    </div>
  )
}

/** The scrolling body of every pane. */
export function ScrollPane({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={ref} className="no-scrollbar @container min-h-0 flex-1 overflow-y-auto">
        <div className={cn('flex min-h-full flex-col', className)}>{children}</div>
      </div>
      <ScrollThumb box={ref} />
    </div>
  )
}
