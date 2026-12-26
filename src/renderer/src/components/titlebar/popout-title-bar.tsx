import * as React from 'react'
import { IconPictureInPictureOff, IconCopy, IconMinus, IconPin, IconPinFilled, IconSquare, IconX } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { SignInButton } from '@/components/stream/twitch-connect'

const WINDOW_BUTTON =
  'app-no-drag flex w-9 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset'

function BarIconButton({
  label,
  description,
  active,
  onClick,
  children
}: {
  label: string
  description?: string
  active?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      data-tooltip-title={label}
      data-tooltip-desc={description}
      data-tooltip-side="bottom"
      onClick={onClick}
      className={cn(
        'app-no-drag flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 [&_svg]:size-3.5',
        active && 'bg-strong text-foreground hover:bg-strong'
      )}
    >
      {children}
    </button>
  )
}

/** Compact frameless title bar of a torn-off popout window. */
export function PopoutTitleBar() {
  const { windowState } = useDashboard()
  const { dockBackToMain } = useLayout()
  const api = window.stagehand

  return (
    <header className="app-drag relative flex h-8 shrink-0 items-center border-b border-border bg-panel pl-2.5 select-none">
      <span className="text-xs font-medium whitespace-nowrap text-muted-foreground/80">
        Stagehand
      </span>

      <div className="ml-auto flex h-full items-center gap-0.5">
        <SignInButton size="xs" />
        <BarIconButton
          label="Dock back to Stagehand"
          description="Return every tab to the main window"
          onClick={dockBackToMain}
        >
          <IconPictureInPictureOff />
        </BarIconButton>
        <BarIconButton
          label={windowState.alwaysOnTop ? 'Unpin from top' : 'Keep window on top'}
          active={windowState.alwaysOnTop}
          onClick={() => void api.window.setAlwaysOnTop(!windowState.alwaysOnTop)}
        >
          {windowState.alwaysOnTop ? <IconPinFilled /> : <IconPin />}
        </BarIconButton>

        <div className="ml-1 flex h-full items-stretch border-l border-border">
          <button type="button" aria-label="Minimize" onClick={() => void api.window.minimize()} className={WINDOW_BUTTON}>
            <IconMinus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={windowState.isMaximized ? 'Restore' : 'Maximize'}
            onClick={() => void api.window.toggleMaximize()}
            className={WINDOW_BUTTON}
          >
            {windowState.isMaximized ? <IconCopy className="size-3 -scale-x-100" /> : <IconSquare className="size-2.5" />}
          </button>
          <button
            type="button"
            aria-label="Close"
            onClick={() => void api.window.close()}
            className="app-no-drag flex w-9 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-[#c42b1c] hover:text-white focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset"
          >
            <IconX className="size-3.5" />
          </button>
        </div>
      </div>
    </header>
  )
}
