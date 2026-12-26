import { Switch as SwitchPrimitive } from '@base-ui/react/switch'

import { cn } from '@/lib/utils'

/** One size everywhere. `size` does nothing: drop it here once obs-panel.tsx stops passing it. */
function Switch({ className, size: _size, ...props }: SwitchPrimitive.Root.Props & { size?: 'sm' }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        // The box is 24px tall for pointer accuracy; the visible track is the `before` layer inside it.
        'peer group/switch relative -my-1 inline-flex h-6 w-7 shrink-0 cursor-pointer items-center rounded-full outline-none',
        'before:absolute before:inset-x-0 before:inset-y-1 before:rounded-full before:transition-colors',
        'data-checked:before:bg-switch-on data-unchecked:before:bg-[#4a4a46] data-unchecked:hover:before:bg-[#57564f]',
        'focus-visible:before:ring-2 focus-visible:before:ring-ring/80 focus-visible:before:ring-offset-2 focus-visible:before:ring-offset-background',
        'data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none relative block size-3 translate-x-[2px] rounded-full bg-white shadow-sm ring-0 transition-transform data-checked:translate-x-3.5"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
