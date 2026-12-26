import { IconAlertTriangle, IconCircleCheck, IconInfoCircle, IconX } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { dismissToast, useToasts, type ToastVariant } from '@/lib/toast'

const VARIANT: Record<ToastVariant, { icon: typeof IconCircleCheck; accent: string; iconClass: string }> = {
  success: { icon: IconCircleCheck, accent: 'bg-emerald-400', iconClass: 'text-emerald-400' },
  error: { icon: IconAlertTriangle, accent: 'bg-primary', iconClass: 'text-[#ff7a70]' },
  info: { icon: IconInfoCircle, accent: 'bg-sky-400/70', iconClass: 'text-sky-300' }
}

/**
 * Bottom-right, non-intrusive action feedback. Sits above the chat composer
 * (never over the left native app slot) so it never needs an overlay lock.
 * `top` moves it under the header, clear of a plugin settings page that fills
 * the lower part of the Plugins browser.
 */
export function Toaster({ top = false }: { top?: boolean }) {
  const toasts = useToasts()

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className={cn(
        'pointer-events-none fixed right-3 z-[70] flex w-[300px] max-w-[calc(100vw-1.5rem)] flex-col items-end gap-1.5',
        top ? 'top-[88px]' : 'bottom-[88px]'
      )}
    >
      {toasts.map((t) => {
        const v = VARIANT[t.variant]
        const Icon = v.icon
        return (
          <div
            key={t.id}
            role={t.variant === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto relative flex w-full items-start gap-2 overflow-hidden rounded-md border border-[#3a3a38] bg-[#1f1f1d] py-2 pr-1.5 pl-3 shadow-[0_10px_28px_rgba(0,0,0,0.6),0_0_0_1px_rgba(0,0,0,0.4)] animate-in fade-in-0 slide-in-from-bottom-2 duration-200"
          >
            <span aria-hidden className={cn('absolute inset-y-0 left-0 w-[3px]', v.accent)} />
            <Icon className={cn('mt-px size-4 shrink-0', v.iconClass)} />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">{t.title}</div>
              {t.description && (
                <div className="mt-0.5 text-[11px] leading-snug break-words text-muted-foreground">{t.description}</div>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(t.id)}
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 transition-colors outline-none hover:bg-[#2c2c2a] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              <IconX className="size-3" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
