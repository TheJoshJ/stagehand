import * as React from 'react'
import {
  IconCheck,
  IconCloudDownload,
  IconCopy,
  IconExternalLink,
  IconLayoutGridAdd,
  IconLock,
  IconLockOpen,
  IconMinus,
  IconPin,
  IconPinFilled,
  IconPlus,
  IconRefresh,
  IconRestore,
  IconSearch,
  IconSquare,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { BUILTIN_PANEL_LABELS, BUILTIN_PANELS, MAX_LAYOUT_PRESETS, MAX_PRESET_NAME } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PanelIcon } from '@/components/layout/panel-info'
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
      className={cn('app-no-drag', active && 'bg-primary/12 text-[#ff8a80] hover:bg-primary/18 hover:text-[#ffa59d]', className)}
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
      className="app-no-drag group/cmd inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground transition-colors outline-none hover:bg-[#1e1e1c] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <IconSearch className="size-4" />
      <kbd className="rounded-[3px] border border-[#2a2a28] px-1 font-sans text-[10px] leading-[15px] whitespace-nowrap text-muted-foreground/75 transition-colors group-hover/cmd:border-[#3a3937] group-hover/cmd:text-foreground/85">
        {COMMAND_PALETTE_SHORTCUT}
      </kbd>
    </button>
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
        className="app-no-drag mr-1 inline-flex h-6 items-center gap-1.5 rounded-[3px] px-1 text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/60"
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
          className="app-no-drag mr-1 inline-flex h-6 items-center gap-1.5 rounded-[3px] px-1 text-[12px] text-emerald-300/85 outline-none hover:text-emerald-200 focus-visible:ring-1 focus-visible:ring-ring/60"
        >
          <IconCloudDownload className="size-3.5" />
          Update ready
        </button>
      )
    }
    return (
      <button
        type="button"
        className="app-no-drag mr-1 inline-flex h-6 items-center gap-1.5 rounded-[3px] px-1 text-[12px] text-emerald-300/90 outline-none hover:text-emerald-200 focus-visible:ring-1 focus-visible:ring-ring/60"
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
  'flex h-7 w-full items-center gap-2 rounded-[4px] px-2 text-left text-[12.5px] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40'

const SECTION_LABEL = 'px-2 pt-1 pb-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase'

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
      <div className={SECTION_LABEL}>Layouts</div>
      {presets.map((p) => (
        <div key={p.id} className="group/preset relative">
          <button
            type="button"
            onClick={() => applyPreset(p.id)}
            data-tooltip-title="Apply layout"
            data-tooltip-desc={p.name}
            data-tooltip-side="left"
            className={cn(MENU_ROW, 'pr-7 text-foreground/90 hover:bg-[#2a2927]')}
          >
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
          </button>
          <button
            type="button"
            aria-label={`Delete ${p.name}`}
            data-tooltip-title="Delete layout"
            data-tooltip-side="right"
            onClick={() => deletePreset(p.id)}
            className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground opacity-0 transition-[opacity,color,background-color] outline-none group-hover/preset:opacity-100 hover:bg-[#3a3937] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring"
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
            className="h-6 min-w-0 flex-1 rounded-[4px] border border-[#2e2e2c] bg-[#0a0a0a] px-1.5 text-[12px] text-foreground outline-none select-text placeholder:text-muted-foreground/55 focus-visible:border-[#4a4945]"
          />
          <button
            type="submit"
            aria-label="Save layout"
            data-tooltip-title="Save layout"
            data-tooltip-side="right"
            disabled={!name.trim()}
            className="flex size-6 shrink-0 items-center justify-center rounded-[4px] text-primary transition-colors outline-none hover:bg-[#2a2927] focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            <IconCheck className="size-3.5" />
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setNaming(true)}
          className={cn(MENU_ROW, 'text-muted-foreground hover:bg-[#2a2927] hover:text-foreground')}
        >
          <IconPlus className="size-3.5" />
          Save current layout
        </button>
      )}
    </>
  )
}

/** Re-open / hide built-in panels, saved layouts, and reset the workspace layout. */
function PanelsMenu() {
  const { panelsInTree, poppedOutPanels, openPanel, closePanelEverywhere, resetLayout } = useLayout()
  const [resetArmed, setResetArmed] = React.useState(false)
  const [menuKey, setMenuKey] = React.useState(0)

  React.useEffect(() => {
    if (!resetArmed) return
    const timer = setTimeout(() => setResetArmed(false), 3000)
    return () => clearTimeout(timer)
  }, [resetArmed])

  return (
    <Popover
      onOpenChange={(open) => {
        if (open) return
        setResetArmed(false)
        // Remount the presets section so a half-typed name never lingers.
        setMenuKey((k) => k + 1)
      }}
    >
      <PopoverTrigger
        aria-label="Panels"
        data-tooltip-title="Panels & layout"
        data-tooltip-side="bottom"
        className="app-no-drag inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-[#1e1e1c] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:bg-[#1e1e1c] data-popup-open:text-foreground [&_svg]:size-4"
      >
        <IconLayoutGridAdd />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 rounded-md p-1 select-none">
        <div className={SECTION_LABEL}>Panels</div>
        {BUILTIN_PANELS.map((id) => {
          const docked = panelsInTree.has(id)
          // Open in a popout window: the row focuses that window (`openPanel` routes there).
          const poppedOut = !docked && Boolean(poppedOutPanels[id])
          return (
            <button
              key={id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={docked || poppedOut}
              data-tooltip-title={poppedOut ? 'Open in popout window' : undefined}
              data-tooltip-hint={poppedOut ? 'Click to focus' : undefined}
              data-tooltip-side="left"
              onClick={() => (docked ? closePanelEverywhere(id) : openPanel(id))}
              className={cn(MENU_ROW, 'text-foreground/90 hover:bg-[#2a2927]')}
            >
              <PanelIcon panelId={id} className="text-muted-foreground" />
              <span className="flex-1">{BUILTIN_PANEL_LABELS[id]}</span>
              {docked && <IconCheck className="size-3.5 text-primary" />}
              {poppedOut && <IconExternalLink aria-label="Popped out" className="size-3.5 text-muted-foreground" />}
            </button>
          )
        })}
        <div className="my-1 h-px bg-[#2e2e2c]" />
        <LayoutPresets key={menuKey} />
        <div className="my-1 h-px bg-[#2e2e2c]" />
        <button
          type="button"
          onClick={() => {
            if (!resetArmed) {
              setResetArmed(true)
              return
            }
            setResetArmed(false)
            resetLayout()
          }}
          className={cn(
            MENU_ROW,
            resetArmed
              ? 'bg-destructive/15 text-[#ff7a70] hover:bg-destructive/25'
              : 'text-muted-foreground hover:bg-[#2a2927] hover:text-foreground'
          )}
        >
          <IconRestore className="size-3.5" />
          {resetArmed ? 'Click again to reset' : 'Reset layout'}
        </button>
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
      className="app-drag relative flex h-10 shrink-0 items-center gap-3 border-b border-border bg-[#0d0d0d] pl-3 select-none"
    >
      <span className="pr-2 font-display text-[13px] font-medium tracking-wide whitespace-nowrap text-foreground/85">
        Stagehand
      </span>

      <div className="ml-auto flex h-full items-center gap-1">
        <UpdatePill />
        <CommandTrigger />
        <PanelsMenu />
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
            className="app-no-drag flex w-11 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-[#1e1e1c] hover:text-foreground focus-visible:bg-[#1e1e1c]"
          >
            <IconMinus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={windowState.isMaximized ? 'Restore' : 'Maximize'}
            onClick={() => void api.window.toggleMaximize()}
            className="app-no-drag flex w-11 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-[#1e1e1c] hover:text-foreground focus-visible:bg-[#1e1e1c]"
          >
            {windowState.isMaximized ? <IconCopy className="size-3.5 -scale-x-100" /> : <IconSquare className="size-3" />}
          </button>
          <button
            type="button"
            aria-label="Close"
            onClick={() => void api.window.close()}
            className="app-no-drag flex w-11 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-[#c42b1c] hover:text-white focus-visible:bg-[#c42b1c] focus-visible:text-white"
          >
            <IconX className="size-4" />
          </button>
        </div>
      </div>
    </header>
  )
}
