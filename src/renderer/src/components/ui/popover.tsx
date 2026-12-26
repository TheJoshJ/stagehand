import * as React from 'react'
import { Popover as PopoverPrimitive } from '@base-ui/react/popover'

import { cn } from '@/lib/utils'
import { registerFloatingOverlay, scheduleNativeViewSync } from '@/lib/native-views'

function Popover(props: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger(props: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  anchor,
  sideOffset = 4,
  initialFocus,
  ref,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<PopoverPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'anchor' | 'side' | 'sideOffset'> & {
    ref?: React.Ref<HTMLDivElement>
  }) {
  const [popupEl, setPopupEl] = React.useState<HTMLDivElement | null>(null)
  const composedRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      setPopupEl(el)
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
    },
    [ref]
  )

  // Native app views paint above the DOM: detach only the ones this popup
  // overlaps, for as long as it is mounted (including its exit animation).
  React.useLayoutEffect(() => {
    if (!popupEl) return
    const unregister = registerFloatingOverlay(popupEl)
    // Positioner styles can settle a frame after mount; measure again then.
    const frame = requestAnimationFrame(() => scheduleNativeViewSync())
    return () => {
      cancelAnimationFrame(frame)
      unregister()
    }
  }, [popupEl])

  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        anchor={anchor}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PopoverPrimitive.Popup
          ref={composedRef}
          data-slot="popover-content"
          initialFocus={initialFocus}
          className={cn(
            'z-50 w-72 origin-(--transform-origin) rounded-md border border-strong bg-overlay p-2 text-popover-foreground shadow-2xl outline-none',
            'transition-[opacity,transform] duration-100 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0',
            className
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverContent, PopoverTrigger }
