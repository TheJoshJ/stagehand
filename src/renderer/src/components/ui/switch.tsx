import { Switch as SwitchPrimitive } from '@base-ui/react/switch'

import { cn } from '@/lib/utils'

function Switch({
  className,
  size = 'default',
  ...props
}: SwitchPrimitive.Root.Props & { size?: 'sm' | 'default' }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        // The box is 24px tall for pointer accuracy; the visible track is the `before` layer inside it.
        'peer group/switch relative inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full outline-none',
        'before:absolute before:inset-x-0 before:rounded-full before:transition-colors',
        'data-[size=default]:-my-[3px] data-[size=default]:w-8 data-[size=default]:before:inset-y-[3px]',
        'data-[size=sm]:-my-1 data-[size=sm]:w-7 data-[size=sm]:before:inset-y-1',
        // On is neutral (light track, dark thumb): crimson stays reserved for actions.
        'data-checked:before:bg-foreground data-unchecked:before:bg-[#4a4a46] data-unchecked:hover:before:bg-[#57564f]',
        'focus-visible:before:ring-2 focus-visible:before:ring-ring/80 focus-visible:before:ring-offset-2 focus-visible:before:ring-offset-background',
        'data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          'pointer-events-none relative block rounded-full shadow-sm ring-0 transition-transform',
          'group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-3',
          'translate-x-[2px] group-data-[size=default]/switch:data-checked:translate-x-4 group-data-[size=sm]/switch:data-checked:translate-x-3.5',
          'data-checked:bg-background data-unchecked:bg-[#d8d6cb]'
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
