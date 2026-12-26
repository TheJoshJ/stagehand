import * as React from 'react'
import {
  IconAlertCircle,
  IconDownload,
  IconBrandGithub,
  IconDots,
  IconExternalLink,
  IconInfoCircle,
  IconPuzzle,
  IconRefresh,
  IconRocket,
  IconSettings,
  IconWorldPlus
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { toast } from '@/lib/toast'
import { PanelIcon } from '@/components/layout/panel-info'
import { appPanelId, appIdOf, BUILTIN_PANEL_LABELS, type BuiltinPanelId, type DockPanelId } from '@/lib/layout-tree'
import { railShortcut, SETTINGS_SHORTCUT, useRailPanels, useRailShortcuts } from '@/components/rail/rail-panels'
import { useDashboard } from '@/state/dashboard'
import { dragJustEnded, useDraggingPanelId, useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { LATEST_RELEASE_URL } from '@shared/constants'
import type { LeftAppItem, UpdateState } from '@shared/types'

/** Icon only: the name pops out beside it on hover or keyboard focus. `data-compact` packs them a little closer. */
const RAIL_ITEM =
  'relative flex size-10 in-data-compact:h-9 shrink-0 items-center justify-center rounded-lg text-faint transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 [&>svg]:size-5 [&>svg]:shrink-0'

/** Names pop out almost at once: they are how you read an icon-only rail. */
const RAIL_TIP = { 'data-tooltip-side': 'right', 'data-tooltip-delay': 60 } as const

/** `on` = on screen now, `behind` = open behind another tab or in its own window. */
type Presence = 'on' | 'behind'

/** A bar on the window edge, long for what is on screen and short for what is open elsewhere. */
function RailMarker({ presence }: { presence: Presence }) {
  return (
    <span
      aria-hidden
      className={cn(
        'absolute top-1/2 -left-1.5 w-[3px] -translate-y-1/2 rounded-r-full',
        presence === 'on' ? 'h-5 bg-foreground' : 'h-2.5 bg-muted-foreground'
      )}
    />
  )
}

/** Three steps of icon brightness back up the bar: closed, open elsewhere, on screen. */
const presenceClass = (presence?: Presence) => presence && (presence === 'on' ? 'text-foreground' : 'text-muted-foreground')

function RailDivider({ className }: { className?: string }) {
  return <Separator className={cn('w-6! bg-strong', className)} />
}

/** A counter or short tag over an icon's corner, or "!" when something in there failed. */
function RailBadge({ failed, children }: { failed?: boolean; children?: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        'absolute -top-0.5 -right-1 flex h-4 max-w-[34px] min-w-4 items-center justify-center overflow-hidden rounded-[4px] px-1 text-2xs leading-none font-semibold whitespace-nowrap tabular-nums shadow-[-1px_1px_0_1px_var(--color-panel)] select-none',
        failed ? 'bg-danger font-bold text-background' : 'bg-strong text-foreground'
      )}
    >
      {failed ? '!' : children}
    </span>
  )
}

function RailButton({
  label,
  shortcut,
  note,
  count,
  onClick,
  presence,
  selected,
  children,
  className,
  ...rest
}: {
  label: string
  shortcut?: string
  /** State worth words: a failure, waiting updates, or where the panel is open. */
  note?: string
  /** What the badge shows, for screen readers. */
  count?: string
  onClick: () => void
  presence?: Presence
  /** The one page that covers the workspace. */
  selected?: boolean
  children: React.ReactNode
  className?: string
} & Omit<React.ComponentProps<'button'>, 'onClick' | 'children' | 'title'>) {
  return (
    <button
      type="button"
      data-rail-item
      aria-label={label}
      aria-description={[count, note].filter(Boolean).join(', ') || undefined}
      aria-keyshortcuts={shortcut?.replace('Ctrl ', 'Control+').replace('⌘ ', 'Meta+')}
      onClick={onClick}
      data-tooltip-title={label}
      data-tooltip-desc={note}
      data-tooltip-keys={shortcut}
      {...RAIL_TIP}
      className={cn(RAIL_ITEM, presenceClass(presence), selected && 'bg-strong/70 text-foreground hover:bg-strong', className)}
      {...rest}
    >
      {children}
      {(presence || selected) && <RailMarker presence={selected ? 'on' : presence!} />}
    </button>
  )
}

/** Arrow keys, Home and End move focus through a column of buttons, wrapping at its ends. */
function moveFocus(e: React.KeyboardEvent, all: HTMLElement[]) {
  const at = all.indexOf(document.activeElement as HTMLElement)
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key]
  if (at < 0 || to === undefined || e.ctrlKey || e.metaKey || e.altKey) return
  e.preventDefault()
  all[(to + all.length) % all.length].focus()
}

/** The same inside a menu, where typing a letter also jumps to the next name that starts with it. */
function moveMenuFocus(e: React.KeyboardEvent, all: HTMLElement[]) {
  moveFocus(e, all)
  if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return
  const at = all.indexOf(document.activeElement as HTMLElement)
  const next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((el) =>
    el.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase())
  )
  if (!next) return
  e.preventDefault()
  next.focus()
}

/**
 * One Tab stop for the whole rail, as in a toolbar: the arrow keys, Home and End
 * move between its buttons, and Tab goes on to the workspace.
 */
function useRovingFocus() {
  const ref = React.useRef<HTMLElement>(null)
  const items = () =>
    [...(ref.current?.querySelectorAll<HTMLElement>('[data-rail-item]:enabled') ?? [])].filter(
      (el) => getComputedStyle(el).visibility !== 'hidden'
    )
  const settle = (to?: HTMLElement) => {
    const all = items()
    const stop = to ?? all.find((el) => el.tabIndex === 0) ?? all[0]
    ref.current?.querySelectorAll<HTMLElement>('[data-rail-item]').forEach((el) => (el.tabIndex = el === stop ? 0 : -1))
  }
  /** The keyboard is in the rail, even while the button it was on is being replaced. */
  const held = React.useRef(false)
  // After every render: buttons come and go with plugins, updates and the window's height.
  React.useLayoutEffect(() => {
    settle()
    const at = document.activeElement as HTMLElement | null
    const lost = !at || at === document.body || (ref.current?.contains(at) && !items().includes(at))
    if (!held.current || !lost) return
    // A button that moved into More leaves the keyboard on More; otherwise back to the rail's own stop.
    const all = items()
    ;(all.find((el) => el.hasAttribute('data-rail-more')) ?? all.find((el) => el.tabIndex === 0))?.focus({ preventScroll: true })
  })
  return {
    ref,
    onFocus: (e: React.FocusEvent) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-rail-item]')
      if (!el || !ref.current?.contains(el)) return
      held.current = true
      settle(el)
    },
    onBlur: (e: React.FocusEvent) => {
      const el = e.target as HTMLElement
      // Focus that left on purpose, not because its button went away.
      requestAnimationFrame(() => {
        if (el.isConnected && getComputedStyle(el).visibility !== 'hidden' && !ref.current?.contains(document.activeElement)) held.current = false
      })
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      // Keys pressed in the More menu bubble here through React, but are not the rail's.
      if (ref.current?.contains(e.target as Node)) moveFocus(e, items())
    }
  }
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** True when an app update needs the user's attention (drives the rail button). */
function updateNeedsAttention(update: UpdateState): boolean {
  switch (update.status) {
    case 'available':
    case 'downloading':
    case 'downloaded':
      return true
    case 'error':
      return Boolean(update.availableVersion)
    default:
      return false
  }
}

/** Auto-install can't proceed: the user must grab the installer by hand. */
function needsManualDownload(update: UpdateState): boolean {
  return (
    update.status === 'error' ||
    (update.status === 'available' && (update.canAutoUpdate === false || Boolean(update.error)))
  )
}

function UpdateNote({ failed, children }: { failed?: boolean; children: React.ReactNode }) {
  const Icon = failed ? IconAlertCircle : IconInfoCircle
  return (
    <div role={failed ? 'alert' : undefined} className={cn('flex items-start gap-2 text-xs leading-[1.45]', failed ? 'text-danger' : 'text-muted-foreground')}>
      <Icon className="mt-px size-3.5 shrink-0" />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  )
}

function UpdateRailButton() {
  const { update, setUpdate, isBroadcastLive } = useDashboard()
  const [open, setOpen] = React.useState(false)
  const [busy, setBusy] = React.useState<null | 'download' | 'retry' | 'install'>(null)

  if (!updateNeedsAttention(update)) return null

  const version = update.availableVersion
  const live = isBroadcastLive || update.deferredWhileLive
  const manual = needsManualDownload(update)
  const progress = Math.max(0, Math.min(100, Math.round(update.progress ?? 0)))
  const releaseUrl = update.releaseUrl || LATEST_RELEASE_URL

  const run = async (key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const download = () =>
    run('download', async () => {
      try {
        const r = await window.stagehand.updater.downloadUpdate()
        if (!r.ok) toast.error('Download failed', r.error)
      } catch (err) {
        toast.error('Download failed', errMsg(err))
      }
    })

  const retry = () =>
    run('retry', async () => {
      try {
        setUpdate(await window.stagehand.updater.checkForUpdates())
      } catch (err) {
        toast.error('Update check failed', errMsg(err))
      }
    })

  const install = () =>
    run('install', async () => {
      try {
        await window.stagehand.updater.quitAndInstall()
      } catch (err) {
        toast.error('Could not restart to update', errMsg(err))
      }
    })

  const openRelease = (url: string) => {
    void window.stagehand.window.openExternal(url).catch((err: unknown) => {
      toast.error('Could not open link', errMsg(err))
    })
  }

  let tooltip: string
  let indicator: string | null = null
  if (update.status === 'downloaded') {
    tooltip = live ? 'Ready to install · deferred while live' : 'Ready to install · restart to update'
    indicator = 'bg-foreground'
  } else if (update.status === 'downloading') {
    tooltip = `Downloading… ${progress}%`
  } else if (manual) {
    tooltip = 'Auto-update unavailable · download from GitHub'
    indicator = 'bg-warn'
  } else {
    tooltip = 'New version ready to download'
    indicator = 'bg-foreground'
  }

  let body: React.ReactNode
  if (update.status === 'downloaded') {
    body = live ? (
      <>
        <UpdateNote>
          You're currently live — restarting now will close Stagehand briefly. You can restart now or wait until
          you go offline.
        </UpdateNote>
        <div className="flex gap-2">
          <Button size="sm" className="min-w-0 flex-1" disabled={busy !== null} onClick={() => void install()}>
            {busy === 'install' ? <Spinner className="text-current" /> : <IconRocket />}
            Restart &amp; Update Now
          </Button>
          <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
            Later
          </Button>
        </div>
      </>
    ) : (
      <>
        <p className="text-xs leading-[1.45] text-muted-foreground">Update downloaded and ready to install.</p>
        <Button size="sm" className="w-full" disabled={busy !== null} onClick={() => void install()}>
          {busy === 'install' ? <Spinner className="text-current" /> : <IconRocket />}
          Restart &amp; Install
        </Button>
      </>
    )
  } else if (update.status === 'downloading') {
    body = (
      <div className="flex flex-col gap-2">
        <Progress value={progress} aria-label="Update download progress" />
        <span className="text-xs text-muted-foreground tabular-nums">Downloading update… {progress}%</span>
      </div>
    )
  } else if (manual) {
    body = (
      <>
        <UpdateNote failed={Boolean(update.error)}>
          {update.error
            ? update.error
            : "Automatic update isn't available on this build — download the latest installer from GitHub."}
        </UpdateNote>
        <div className="flex gap-2">
          <Button size="sm" className="min-w-0 flex-1" onClick={() => openRelease(releaseUrl)}>
            <IconBrandGithub />
            Download from GitHub
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void retry()}>
            {busy === 'retry' ? <Spinner /> : <IconRefresh />}
            Retry
          </Button>
        </div>
      </>
    )
  } else {
    body = (
      <>
        <p className="text-xs leading-[1.45] text-muted-foreground">A new version of Stagehand is ready to download.</p>
        <Button size="sm" className="w-full" disabled={busy !== null} onClick={() => void download()}>
          {busy === 'download' ? <Spinner className="text-current" /> : <IconDownload />}
          Download Update
        </Button>
        {update.releaseUrl && (
          <button
            type="button"
            onClick={() => openRelease(update.releaseUrl!)}
            className="flex items-center justify-center gap-1 self-center rounded-[4px] px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            Release notes
            <IconExternalLink className="size-3" />
          </button>
        )}
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={version ? `Update Stagehand to v${version}` : 'Update Stagehand'}
        data-rail-item
        data-tooltip-title={version ? `Update to v${version}` : 'App update'}
        data-tooltip-desc={tooltip}
        {...RAIL_TIP}
        className={cn(RAIL_ITEM, 'text-foreground data-popup-open:bg-hover')}
      >
        <IconDownload />
        {indicator && (
          <span
            aria-hidden
            className={cn('absolute top-1 right-1 size-2 rounded-full ring-2 ring-panel', indicator)}
          />
        )}
        {update.status === 'downloading' && (
          <span aria-hidden className="absolute inset-x-1.5 bottom-0.5 h-[2px] overflow-hidden rounded-[1px] bg-[#3a3a38]">
            <span className="block h-full bg-foreground transition-[width] duration-300" style={{ width: `${progress}%` }} />
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent side="right" align="end" sideOffset={8} className="flex w-[300px] flex-col gap-3 p-3.5 select-none">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-semibold text-foreground">
            Stagehand {version ? `v${version}` : 'update'}
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            Current: v{update.currentVersion || '—'}
          </span>
        </div>
        {body}
      </PopoverContent>
    </Popover>
  )
}

/** One thing the rail can open, drawn as a rail button or, when the window is too short, as a More menu row. */
interface RailEntry {
  key: string
  label: string
  shortcut?: string
  note?: string
  icon: React.ReactNode
  presence?: Presence
  badge?: string
  failed?: boolean
  /** Starts a new group: draws a divider above. */
  divider?: boolean
  /** Does something rather than opening a panel: set apart in the More menu. */
  action?: boolean
  onClick: () => void
  onPointerDown?: (e: React.PointerEvent) => void
  onContextMenu?: (e: React.MouseEvent) => void
}

/** Room the More button needs, including its gap, and with a divider when it starts a group. More only shows once the rail is compact. */
const MORE_PX = 40
const MORE_DIVIDED_PX = 51

/**
 * How many entries fit above the More button, measured from the real buttons.
 * Buttons pack closer first (`compact`), so nothing moves into More while that is enough.
 */
function useFittingEntries(key: string, footerCount: number, dividers: number) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const [compact, setCompact] = React.useState(false)
  const [fit, setFit] = React.useState({ count: Infinity, bottom: 0 })
  React.useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const items = [...list.querySelectorAll<HTMLElement>('[data-rail-entry]')]
    const nav = list.parentElement!
    // 40px buttons 4px apart, a 13px divider per group, then the footer's own divider and the padding.
    const roomy = (items.length + footerCount) * 44 + dividers * 13 + 21
    const measure = () => {
      setCompact(nav.clientHeight < roomy)
      const bottoms = items.map((el) => el.offsetTop + el.offsetHeight)
      const all = (bottoms.at(-1) ?? 0) <= list.clientHeight
      const count = all ? Infinity : bottoms.filter((b, i) => {
            const starts = items[i + 1]?.querySelector('[data-slot="separator"]')
            return b <= list.clientHeight - (starts ? MORE_DIVIDED_PX : MORE_PX)
          }).length
      const bottom = all || !count ? 0 : bottoms[count - 1]
      setFit((prev) => (prev.count === count && prev.bottom === bottom ? prev : { count, bottom }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(nav)
    ro.observe(list)
    for (const el of items) ro.observe(el)
    return () => ro.disconnect()
    // `compact` changes the button sizes, so measure again before anything is painted.
  }, [key, footerCount, dividers, compact])
  return { listRef, compact, ...fit }
}

function MoreMenu({ entries, top }: { entries: RailEntry[]; top: number }) {
  const [open, setOpen] = React.useState(false)
  const dragging = useDraggingPanelId()
  // Dragging a panel out of the menu needs the workspace underneath.
  React.useEffect(() => {
    if (dragging) setOpen(false)
  }, [dragging])
  const presence = entries.some((e) => e.presence === 'on') ? 'on' : entries.some((e) => e.presence) ? 'behind' : undefined
  const failed = entries.filter((e) => e.failed)
  // One thing at a time on the button: a failure outranks a count.
  const count = failed.length ? undefined : entries.find((e) => e.badge)?.badge
  const names = entries.map((e) => e.label).join(', ')
  return (
    <div className="absolute inset-x-0 flex flex-col items-center" style={{ top: top + 2 }}>
      {entries[0]?.divider && <RailDivider className="mt-1 mb-2 in-data-compact:mb-1.5" />}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={`More panels and apps (${entries.length})`}
          aria-haspopup="menu"
          data-rail-item
          data-rail-more
          data-tooltip-title="More"
          aria-description={failed.length ? `${failed.map((e) => e.label).join(', ')} failed to load` : undefined}
          data-tooltip-desc={failed.length ? `${failed.map((e) => e.label).join(', ')} failed to load` : names}
          {...RAIL_TIP}
          className={cn(RAIL_ITEM, presenceClass(presence), 'data-popup-open:bg-hover data-popup-open:text-foreground')}
        >
          <IconDots />
          {failed.length > 0 && <RailBadge failed />}
          {count && <RailBadge>{count.slice(0, 4)}</RailBadge>}
          {presence && <RailMarker presence={presence} />}
        </PopoverTrigger>
        <PopoverContent
          role="menu"
          aria-label="More panels and apps"
          side="right"
          align="end"
          sideOffset={8}
          className="flex max-h-(--available-height) w-max max-w-80 min-w-60 flex-col overflow-y-auto p-1 select-none"
          onKeyDown={(e) => moveMenuFocus(e, [...e.currentTarget.querySelectorAll<HTMLElement>('button')])}
        >
          {entries.map((e, i) => {
            const where = e.presence && (e.presence === 'on' ? 'On screen' : 'Open')
            return (
              <React.Fragment key={e.key}>
                {(e.divider || e.action) && i > 0 && <Separator className="my-1" />}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false)
                    e.onClick()
                  }}
                  onPointerDown={e.onPointerDown}
                  onContextMenu={e.onContextMenu}
                  className={cn(
                    'relative flex h-8 w-full shrink-0 items-center gap-2.5 rounded-[5px] px-2 text-left text-sm text-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset [&>svg]:size-4 [&>svg]:shrink-0',
                    e.presence === 'on' ? 'font-medium' : '[&>svg]:text-muted-foreground'
                  )}
                >
                  {/* The rail's own edge bar, so a row reads like its button would. */}
                  {e.presence && (
                    <span
                      aria-hidden
                      className={cn('absolute top-1/2 -left-1 w-[3px] -translate-y-1/2 rounded-r-full', e.presence === 'on' ? 'h-4 bg-foreground' : 'h-2 bg-muted-foreground')}
                    />
                  )}
                  {e.icon}
                  <span className="min-w-0 flex-1 truncate">{e.label}</span>
                  {e.badge && !e.failed && (
                    <span className="shrink-0 rounded-[4px] bg-strong px-1 text-2xs leading-4 font-semibold tabular-nums">{e.badge}</span>
                  )}
                  {(e.failed || where) && (
                    <span className={cn('ml-2 shrink-0 text-xs font-normal', e.failed ? 'text-danger' : 'text-muted-foreground')}>
                      {e.failed ? 'Failed to load' : where}
                    </span>
                  )}
                </button>
              </React.Fragment>
            )
          })}
        </PopoverContent>
      </Popover>
    </div>
  )
}

export function AppRail() {
  const { apps, plugins, update } = useDashboard()
  const {
    openAddApp,
    openEditApp,
    openSettings,
    pluginsOpen,
    openPlugins,
    closePlugins,
    showPluginSettings,
    syncManifest,
    manifestSyncing
  } = useShell()
  const { visiblePanels, panelsInTree, poppedOutPanels, openPanel, beginPanelDrag } = useLayout()
  const panels = useRailPanels()
  useRailShortcuts(panels)
  const pluginUpdates = plugins.plugins.filter((p) => p.pendingUpdate).length
  const pluginBadges = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const p of plugins.plugins) {
      const badge = p.enabled ? p.badge?.trim() : ''
      if (badge) map.set(p.id, badge)
    }
    return map
  }, [plugins.plugins])

  const onAppClick = (appId: string) => {
    if (dragJustEnded()) return
    openPanel(appPanelId(appId))
  }

  const onAppContextMenu = async (e: React.MouseEvent, app: LeftAppItem) => {
    e.preventDefault()
    const showMenu = window.stagehand.apps.showContextMenu as
      | typeof window.stagehand.apps.showContextMenu
      | undefined
    const isPlugin = app.source === 'plugin'
    const openPluginSettings = () => (app.pluginId ? showPluginSettings(app.pluginId) : openPlugins())
    const fallback = () => {
      if (isPlugin) openPluginSettings()
      else if (app.source === 'custom') openEditApp(app)
    }
    if (typeof showMenu !== 'function') {
      fallback()
      return
    }
    try {
      const action = await showMenu(app.id)
      if (action === 'edit') {
        if (isPlugin) openPluginSettings()
        else openEditApp(app)
      } else if (action === 'remove') {
        toast.info(isPlugin ? `Disabled ${app.name}` : `Removed ${app.name}`)
      }
    } catch {
      // Stale main process without the handler: degrade to the edit dialog.
      fallback()
    }
  }

  /** The Plugins browser covers the dock, so nothing in it reads as "on screen". */
  const whereIs = (panelId: DockPanelId): Pick<RailEntry, 'presence' | 'note'> => {
    if (!pluginsOpen && visiblePanels.has(panelId)) return { presence: 'on' }
    if (panelsInTree.has(panelId)) return { presence: 'behind', note: pluginsOpen ? 'Open in the workspace' : 'Open behind another tab' }
    return poppedOutPanels[panelId] ? { presence: 'behind', note: 'Open in its own window' } : {}
  }

  const builtin = (id: BuiltinPanelId): RailEntry => {
    return {
      key: id,
      label: BUILTIN_PANEL_LABELS[id],
      shortcut: railShortcut(panels, id),
      ...whereIs(id),
      icon: <PanelIcon panelId={id} />,
      divider: id === 'obs',
      onClick: () => !dragJustEnded() && openPanel(id),
      onPointerDown: (e) => beginPanelDrag(e, id, BUILTIN_PANEL_LABELS[id])
    }
  }

  const appEntry = (app: LeftAppItem): RailEntry => {
    const panelId = appPanelId(app.id)
    // A popped-out app lives in its own window: clicking focuses it (see `openPanel`).
    const { presence, note } = whereIs(panelId)
    const failed = Boolean(apps.appErrors[app.id])
    const badge = app.pluginId ? pluginBadges.get(app.pluginId) : undefined
    return {
      key: app.id,
      label: app.name,
      shortcut: railShortcut(panels, panelId),
      // The badge shows four characters; the tooltip has room for all of it.
      note: failed ? 'Failed to load' : badge && badge.length > 4 ? badge : note,
      icon: <AppIconView icon={app.icon} className="size-5" />,
      presence,
      badge,
      failed,
      divider: app === apps.apps[0],
      onClick: () => onAppClick(app.id),
      onPointerDown: (e) => beginPanelDrag(e, panelId, app.name),
      onContextMenu: (e) => void onAppContextMenu(e, app)
    }
  }

  const entries: RailEntry[] = [
    ...panels.flatMap((panelId) => {
      const appId = appIdOf(panelId)
      if (!appId) return builtin(panelId as BuiltinPanelId)
      const app = apps.apps.find((a) => a.id === appId)
      return app ? appEntry(app) : []
    }),
    {
      key: 'add-website',
      label: 'Add website',
      icon: <IconWorldPlus />,
      divider: apps.apps.length === 0,
      action: true,
      onClick: openAddApp
    }
  ]
  const { listRef, compact, count, bottom } = useFittingEntries(
    entries.map((e) => e.key).join('|'),
    2 + Number(Boolean(apps.manifestUrl)) + Number(updateNeedsAttention(update)),
    entries.filter((e) => e.divider).length
  )

  const onPluginsClick = () => {
    if (pluginsOpen) closePlugins()
    else openPlugins()
  }

  const roving = useRovingFocus()

  return (
    <nav
      aria-label="Panels and apps"
      data-compact={compact || undefined}
      className="flex w-[52px] shrink-0 flex-col items-center border-r border-border bg-panel py-1.5"
      {...roving}
    >
      <div ref={listRef} className="relative flex min-h-0 w-full flex-1 flex-col gap-1 overflow-hidden in-data-compact:gap-0.5">
        {entries.map((e, i) => (
          // Entries past the fold keep their place, unseen, so the fit can be measured again.
          <div key={e.key} data-rail-entry className={cn('flex w-full shrink-0 flex-col items-center', i >= count && 'invisible')}>
            {e.divider && <RailDivider className="mt-1 mb-2 in-data-compact:mb-1.5" />}
            <RailButton
              label={e.label}
              shortcut={e.shortcut}
              note={e.note}
              count={e.badge}
              presence={e.presence}
              aria-pressed={e.onPointerDown ? e.presence === 'on' : undefined}
              onClick={e.onClick}
              onPointerDown={e.onPointerDown}
              onContextMenu={e.onContextMenu}
            >
              {e.icon}
              {/* Plugin-set counter/tag: neutral so it never reads as an error. */}
              {e.badge && !e.failed && <RailBadge>{e.badge.slice(0, 4)}</RailBadge>}
              {/* Healthy apps stay quiet; only a failure earns a mark. */}
              {e.failed && <RailBadge failed />}
            </RailButton>
          </div>
        ))}
        {count < entries.length && <MoreMenu entries={entries.slice(count)} top={bottom} />}
      </div>

      <RailDivider className="my-2" />

      <div className="flex w-full flex-col items-center gap-1 in-data-compact:gap-0.5">
        {apps.manifestUrl && (
          <RailButton
            label="Sync website list"
            note={manifestSyncing ? 'Syncing…' : undefined}
            onClick={() => void syncManifest()}
            disabled={manifestSyncing}
          >
            <IconRefresh className={cn(manifestSyncing && 'animate-spin')} />
          </RailButton>
        )}
        <UpdateRailButton />
        <RailButton
          label="Plugins"
          note={pluginUpdates ? `${pluginUpdates} update${pluginUpdates === 1 ? '' : 's'} ready` : undefined}
          selected={pluginsOpen}
          aria-current={pluginsOpen ? 'page' : undefined}
          onClick={onPluginsClick}
        >
          <IconPuzzle />
          {pluginUpdates > 0 && <RailBadge>{pluginUpdates}</RailBadge>}
        </RailButton>
        <RailButton label="Settings" shortcut={SETTINGS_SHORTCUT} onClick={() => openSettings()}>
          <IconSettings />
        </RailButton>
      </div>
    </nav>
  )
}
