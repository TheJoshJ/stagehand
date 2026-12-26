import * as React from 'react'
import {
  IconCheck,
  IconCloudDownload,
  IconCopy,
  IconLayoutDashboard,
  IconLock,
  IconLockOpen,
  IconMinus,
  IconPin,
  IconPinFilled,
  IconPlus,
  IconRefresh,
  IconSquareDashed,
  IconSearch,
  IconSquare,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { MAX_LAYOUT_PRESETS, MAX_PRESET_NAME } from '@/lib/layout-tree'
import { connectionView } from '@/lib/connection'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TwitchConnectButton } from '@/components/stream/twitch-connect'
import { COMMAND_PALETTE_SHORTCUT, openCommandPalette } from '@/components/dialogs/command-palette'

function TitleIconButton({
  label,
  onClick,
  children,
  className,
  active
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
  className?: string
  active?: boolean
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={active}
      data-tooltip-title={label}
      data-tooltip-side="bottom"
      onClick={onClick}
      className={cn('app-no-drag', active && 'bg-strong text-foreground hover:bg-strong', className)}
    >
      {children}
    </Button>
  )
}

/** Quiet entry point to the command palette; the key cap doubles as the shortcut hint. */
function CommandTrigger() {
  return (
    <button
      type="button"
      aria-label="Command palette"
      data-tooltip-title="Command palette"
      data-tooltip-desc="Jump to panels, apps, layouts & actions"
      data-tooltip-side="bottom"
      onClick={openCommandPalette}
      className="app-no-drag group/cmd flex h-7 w-full min-w-0 items-center gap-2 rounded-md border border-border bg-field px-2.5 text-xs text-muted-foreground transition-colors outline-none hover:border-strong hover:bg-raised hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80"
    >
      <IconSearch className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">Search panels, apps and actions</span>
      <kbd className="font-sans text-xs whitespace-nowrap">
        {COMMAND_PALETTE_SHORTCUT}
      </kbd>
    </button>
  )
}

/** Signed out, this is the window's one primary action, whichever panels are open. */
function SignInButton() {
  const { ready, auth } = useDashboard()
  if (!ready || connectionView(auth).isDemo || auth.status === 'connected') return null
  return (
    <span className="app-no-drag mr-1.5">
      <TwitchConnectButton />
    </span>
  )
}

function UpdatePill() {
  const { update, isBroadcastLive } = useDashboard()
  const { openSettings } = useShell()

  if (update.status === 'downloading') {
    const pct = Math.round(update.progress ?? 0)
    return (
      <button
        type="button"
        onClick={() => openSettings()}
        className="app-no-drag mr-1 inline-flex h-6 items-center gap-1.5 rounded-[3px] px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80"
      >
        <IconCloudDownload className="size-3.5" />
        <span className="tabular-nums">Updating {pct}%</span>
      </button>
    )
  }

  if (update.status === 'downloaded') {
    if (isBroadcastLive) {
      return (
        <button
          type="button"
          onClick={() => openSettings()}
          data-tooltip-title="Update ready"
          data-tooltip-desc={`v${update.availableVersion} installs after the stream ends — nothing restarts mid-broadcast.`}
          data-tooltip-side="bottom"
          className="app-no-drag mr-1 inline-flex h-6 items-center gap-1.5 rounded-[3px] px-1 text-xs text-emerald-300/85 outline-none hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-ring/80"
        >
          <IconCloudDownload className="size-3.5" />
          Update ready
        </button>
      )
    }
    return (
      <button
        type="button"
        className="app-no-drag mr-1 inline-flex h-6 items-center gap-1.5 rounded-[3px] px-1 text-xs text-emerald-300/90 outline-none hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-ring/80"
        onClick={() => void window.stagehand.updater.quitAndInstall()}
      >
        <IconRefresh className="size-3.5" />
        Restart to update
      </button>
    )
  }

  return null
}

const MENU_ROW =
  'flex h-7 w-full items-center gap-2 rounded-[4px] px-2 text-left text-sm transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40'

const SECTION_LABEL = 'px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground'

/** Saved named layouts: apply, delete, save current. */
function LayoutPresets() {
  const { presets, savePreset, applyPreset, deletePreset } = useLayout()
  const [naming, setNaming] = React.useState(false)
  const [name, setName] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (naming) inputRef.current?.focus()
  }, [naming])

  const cancel = () => {
    setNaming(false)
    setName('')
  }

  const commit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    if (savePreset(trimmed)) {
      toast.success('Layout saved', trimmed)
      cancel()
    } else {
      toast.error('Layout limit reached', `Delete one to save more (max ${MAX_LAYOUT_PRESETS}).`)
    }
  }

  return (
    <>
      <div className={SECTION_LABEL}>Saved layouts</div>
      {presets.map((p) => (
        <div key={p.id} className="group/preset relative">
          <button
            type="button"
            onClick={() => applyPreset(p.id)}
            data-tooltip-title="Apply layout"
            data-tooltip-desc={p.name}
            data-tooltip-side="left"
            className={cn(MENU_ROW, 'pr-7 text-foreground/90 hover:bg-hover')}
          >
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
          </button>
          <button
            type="button"
            aria-label={`Delete ${p.name}`}
            data-tooltip-title="Delete layout"
            data-tooltip-side="right"
            onClick={() => deletePreset(p.id)}
            className="absolute top-1/2 right-0.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground opacity-0 transition-[opacity,color,background-color] outline-none group-hover/preset:opacity-100 hover:bg-[#3a3937] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring"
          >
            <IconX className="size-3" />
          </button>
        </div>
      ))}
      {naming ? (
        <form
          className="flex h-7 items-center gap-1 px-0.5"
          onSubmit={(e) => {
            e.preventDefault()
            commit()
          }}
        >
          <input
            ref={inputRef}
            value={name}
            maxLength={MAX_PRESET_NAME}
            placeholder="Layout name…"
            aria-label="Layout name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                cancel()
              }
            }}
            className="h-6 min-w-0 flex-1 rounded-[4px] border border-border bg-background px-1.5 text-xs text-foreground outline-none select-text placeholder:text-muted-foreground/80 focus-visible:border-strong"
          />
          <button
            type="submit"
            aria-label="Save layout"
            data-tooltip-title="Save layout"
            data-tooltip-side="right"
            disabled={!name.trim()}
            className="flex size-6 shrink-0 items-center justify-center rounded-[4px] text-foreground transition-colors outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            <IconCheck className="size-3.5" />
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setNaming(true)}
          className={cn(MENU_ROW, 'text-muted-foreground hover:bg-hover hover:text-foreground')}
        >
          <IconPlus className="size-3.5" />
          Save current layout
        </button>
      )}
    </>
  )
}

function LayoutMenu() {
  const { setLayoutPicker } = useLayout()
  const [open, setOpen] = React.useState(false)

  const choose = (mode: 'choose' | 'empty') => {
    setOpen(false)
    setLayoutPicker(mode)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Layouts"
        data-tooltip-title="Layouts"
        data-tooltip-side="bottom"
        className="app-no-drag inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 data-popup-open:bg-hover data-popup-open:text-foreground [&_svg]:size-4"
      >
        <IconLayoutDashboard />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 rounded-md p-1 select-none">
        <button type="button" className={cn(MENU_ROW, 'hover:bg-hover')} onClick={() => choose('choose')}>
          <IconLayoutDashboard className="size-3.5" />
          Starter layouts…
        </button>
        <button type="button" className={cn(MENU_ROW, 'hover:bg-hover')} onClick={() => choose('empty')}>
          <IconSquareDashed className="size-3.5" />
          Empty layout…
        </button>
        <div className="my-1 h-px bg-[#2e2e2c]" />
        <LayoutPresets />
      </PopoverContent>
    </Popover>
  )
}

export function TitleBar() {
  const { windowState } = useDashboard()
  const { locked, setLocked } = useLayout()
  const api = window.stagehand

  return (
    <header
      className="app-drag relative flex h-10 shrink-0 items-center gap-3 border-b border-border bg-panel pl-3 select-none"
    >
      <span className="w-[188px] shrink-0 text-sm font-semibold whitespace-nowrap text-foreground">
        Stagehand
      </span>

      {/* Centred on the window like VS Code and Slack, and squeezed before it can touch either side. */}
      <div className="flex min-w-0 flex-1 justify-center">
        <div className="w-full max-w-[380px] min-w-0">
          <CommandTrigger />
        </div>
      </div>

      <div className="flex h-full shrink-0 items-center gap-1">
        <SignInButton />
        <UpdatePill />
        <LayoutMenu />
        <TitleIconButton
          label={locked ? 'Unlock layout' : 'Lock layout'}
          active={locked}
          onClick={() => setLocked(!locked)}
        >
          {locked ? <IconLock /> : <IconLockOpen />}
        </TitleIconButton>
        <TitleIconButton
          label={windowState.alwaysOnTop ? 'Unpin from top' : 'Keep window on top'}
          active={windowState.alwaysOnTop}
          onClick={() => void api.window.setAlwaysOnTop(!windowState.alwaysOnTop)}
        >
          {windowState.alwaysOnTop ? <IconPinFilled /> : <IconPin />}
        </TitleIconButton>

        <div className="ml-1 flex h-full items-stretch border-l border-border">
          <button
            type="button"
            aria-label="Minimize"
            onClick={() => void api.window.minimize()}
            className="app-no-drag flex w-11 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset"
          >
            <IconMinus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={windowState.isMaximized ? 'Restore' : 'Maximize'}
            onClick={() => void api.window.toggleMaximize()}
            className="app-no-drag flex w-11 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset"
          >
            {windowState.isMaximized ? <IconCopy className="size-3.5 -scale-x-100" /> : <IconSquare className="size-3" />}
          </button>
          <button
            type="button"
            aria-label="Close"
            onClick={() => void api.window.close()}
            className="app-no-drag flex w-11 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-[#c42b1c] hover:text-white focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset"
          >
            <IconX className="size-4" />
          </button>
        </div>
      </div>
    </header>
  )
}
