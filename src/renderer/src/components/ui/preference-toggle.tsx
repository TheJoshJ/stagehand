import { IconCheck } from '@tabler/icons-react'
import { cn } from '@/lib/utils'

/** Controlled preference with a full-height keyboard and pointer target. */
export function PreferenceToggle({
  checked, onCheckedChange, checkbox, className, ...props
}: Omit<React.ComponentProps<'button'>, 'onClick'> & {
  checked: boolean
  onCheckedChange: (next: boolean) => void
  checkbox?: boolean
}) {
  return (
    <button
      type="button"
      role={checkbox ? 'checkbox' : 'switch'}
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
        checkbox ? 'w-6' : 'w-8', className
      )}
      {...props}
    >
      {checkbox ? (
        <span className={cn('grid size-4 place-items-center rounded-[4px] border',
          checked ? 'border-emerald-500 bg-emerald-700 text-white' : 'border-[#797975] bg-background')}>
          {checked && <IconCheck className="size-3.5" stroke={3} />}
        </span>
      ) : (
        <span className={cn('flex h-[18px] w-8 items-center rounded-full p-0.5 transition-colors',
          checked ? 'bg-emerald-600' : 'bg-[#535350]')}>
          <span className={cn('size-3.5 rounded-full bg-white transition-transform', checked && 'translate-x-3.5')} />
        </span>
      )}
    </button>
  )
}
