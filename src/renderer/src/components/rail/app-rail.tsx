import * as React from 'react'
import {
  IconAlertCircle,
  IconArrowUpCircle,
  IconBrandGithub,
  IconDots,
  IconExternalLink,
  IconInfoCircle,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconRocket,
  IconSettings
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { hostFromUrl } from '@/lib/format'
import { toast } from '@/lib/toast'
import { PanelIcon } from '@/components/layout/panel-info'
import { appPanelId, appIdOf, BUILTIN_PANEL_LABELS, type BuiltinPanelId, type DockPanelId } from '@/lib/layout-tree'
import { railShortcut, useRailPanels, useRailShortcuts } from '@/components/rail/rail-panels'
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

/** Icon over caption, at every window size; what does not fit moves into the More menu. */
const RAIL_ITEM =
  'relative flex min-h-10 w-full shrink-0 flex-col items-center justify-center gap-0.5 rounded-md py-1 text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset [&>svg]:size-[18px] [&>svg]:shrink-0'

function RailCaption({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden className="line-clamp-2 w-full px-1 text-center text-xs leading-[15px] font-medium tracking-[-0.01em] break-words">
      {children}
    </span>
  )
}

/**
 * Where a panel is: a solid bar while it is on screen, a dot while it sits
 * behind another tab or in a popout window.
 */
function RailMarker({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'absolute top-1/2 left-0 -translate-y-1/2 rounded-r-full',
        active ? 'h-6 w-[3px] bg-foreground' : 'h-1.5 w-[3px] bg-muted-foreground'
      )}
    />
  )
}

function RailButton({
  label,
  caption,
  description,
  hint,
  onClick,
  active,
  children,
  className,
  ...rest
}: {
  label: string
  /** Visible text under the icon. */
  caption?: string
  /** Plain-text secondary line in the overlay tooltip. */
  description?: string
  /** Muted interaction hint shown under the description. */
  hint?: string
  onClick: () => void
  active?: boolean
  children: React.ReactNode
  className?: string
} & Omit<React.ComponentProps<'button'>, 'onClick' | 'children' | 'title'>) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      data-tooltip-title={label}
      data-tooltip-desc={description || undefined}
      data-tooltip-hint={hint || undefined}
      data-tooltip-side="right"
      className={cn(RAIL_ITEM, active && 'bg-strong/70 text-foreground hover:bg-strong', className)}
      {...rest}
    >
      {children}
      {caption && <RailCaption>{caption}</RailCaption>}
    </button>
  )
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
          {busy === 'download' ? <Spinner className="text-current" /> : <IconArrowUpCircle />}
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
        data-tooltip-title={version ? `Update to v${version}` : 'App update'}
        data-tooltip-desc={tooltip}
        data-tooltip-side="right"
        className={cn(RAIL_ITEM, 'text-foreground data-popup-open:bg-hover')}
      >
        <IconArrowUpCircle />
        <RailCaption>Update</RailCaption>
        {indicator && (
          <span
            aria-hidden
            className={cn('absolute top-1 right-4 size-2 rounded-[3px] ring-2 ring-panel', indicator)}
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

const descriptions: Record<BuiltinPanelId, string> = {
  activity: 'Follows, subs, raids and rewards',
  controls: 'Stream information and controls',
  chat: 'Your Twitch chat',
  player: 'Watch your follows and subscriptions',
  obs: 'Scenes, audio and outputs together',
  'obs-scenes': 'Switch scenes and transitions',
  'obs-audio': 'Mix and mute OBS inputs',
  'obs-outputs': 'Stream, record, save replays and control the virtual camera',
  stats: 'Viewers, bitrate, FPS and dropped frames'
}
/** One thing the rail can open, drawn as a rail button or, when the window is too short, as a More menu row. */
interface RailEntry {
  key: string
  label: string
  caption: string
  description?: string
  hint?: string
  icon: React.ReactNode
  /** On screen now. */
  active?: boolean
  /** Open somewhere: on screen, behind a tab or in a popout. */
  open?: boolean
  badge?: string
  failed?: boolean
  /** Starts a new group: draws a divider above. */
  divider?: boolean
  onClick: () => void
  onPointerDown?: (e: React.PointerEvent) => void
  onContextMenu?: (e: React.MouseEvent) => void
}

/** Room the More button needs, including its gap. */
const MORE_PX = 46

/** How many entries fit above the More button, measured from the real buttons. */
function useFittingEntries(key: string) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const [fit, setFit] = React.useState({ count: Infinity, bottom: 0 })
  React.useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const items = [...list.querySelectorAll<HTMLElement>('[data-rail-entry]')]
    const measure = () => {
      const bottoms = items.map((el) => el.offsetTop + el.offsetHeight)
      const all = (bottoms.at(-1) ?? 0) <= list.clientHeight
      const count = all ? Infinity : bottoms.filter((b) => b <= list.clientHeight - MORE_PX).length
      const bottom = all || !count ? 0 : bottoms[count - 1]
      setFit((prev) => (prev.count === count && prev.bottom === bottom ? prev : { count, bottom }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(list)
    for (const el of items) ro.observe(el)
    return () => ro.disconnect()
  }, [key])
  return { listRef, ...fit }
}

function MoreMenu({ entries, top }: { entries: RailEntry[]; top: number }) {
  const [open, setOpen] = React.useState(false)
  const dragging = useDraggingPanelId()
  // Dragging a panel out of the menu needs the workspace underneath.
  React.useEffect(() => {
    if (dragging) setOpen(false)
  }, [dragging])
  const active = entries.some((e) => e.active)
  const present = entries.some((e) => e.open)
  return (
    <div className="absolute inset-x-0 px-1" style={{ top: top + 2 }}>
      {present && <RailMarker active={active} />}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={`More panels and apps (${entries.length})`}
          data-tooltip-title="More"
          data-tooltip-desc={entries.map((e) => e.label).join(', ')}
          data-tooltip-side="right"
          className={cn(RAIL_ITEM, 'data-popup-open:bg-hover data-popup-open:text-foreground')}
        >
          <IconDots />
          <RailCaption>More</RailCaption>
        </PopoverTrigger>
        <PopoverContent side="right" align="end" sideOffset={8} className="flex max-h-(--available-height) w-60 flex-col overflow-y-auto p-1 select-none">
          {entries.map((e, i) => (
            <React.Fragment key={e.key}>
              {e.divider && i > 0 && <Separator className="my-1" />}
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  e.onClick()
                }}
                onPointerDown={e.onPointerDown}
                onContextMenu={e.onContextMenu}
                className="flex h-8 w-full shrink-0 items-center gap-2.5 rounded-[5px] px-2 text-left text-sm text-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
              >
                {e.icon}
                <span className="min-w-0 flex-1 truncate">{e.label}</span>
                {(e.failed || e.badge || e.open) && (
                  <span className={cn('shrink-0 text-xs', e.failed ? 'text-danger' : 'text-muted-foreground')}>
                    {e.failed ? 'Failed to load' : e.badge || (e.active ? 'On screen' : 'Open')}
                  </span>
                )}
              </button>
            </React.Fragment>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  )
}

export function AppRail() {
  const { apps, plugins } = useDashboard()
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
  const presence = (panelId: DockPanelId) => {
    const active = !pluginsOpen && visiblePanels.has(panelId)
    const docked = active || panelsInTree.has(panelId)
    const poppedOut = !docked && Boolean(poppedOutPanels[panelId])
    return { active, open: docked || poppedOut, poppedOut }
  }

  const hintFor = (panelId: DockPanelId, hint: string) => [railShortcut(panels, panelId), hint].filter(Boolean).join(' · ')

  const builtin = (id: BuiltinPanelId): RailEntry => {
    const { active, open, poppedOut } = presence(id)
    return {
      key: id,
      label: id === 'player' ? 'Twitch Player' : id === 'stats' ? 'Stream Stats' : BUILTIN_PANEL_LABELS[id],
      caption: id === 'obs' ? 'OBS' : id === 'obs-audio' ? 'Mixer' : BUILTIN_PANEL_LABELS[id],
      description: descriptions[id],
      hint: hintFor(id, poppedOut ? 'Open in popout window · Click to focus' : 'Drag to dock or pop out'),
      icon: <PanelIcon panelId={id} />,
      active,
      open,
      divider: id === 'obs',
      onClick: () => !dragJustEnded() && openPanel(id),
      onPointerDown: (e) => beginPanelDrag(e, id, BUILTIN_PANEL_LABELS[id])
    }
  }

  const appEntry = (app: LeftAppItem): RailEntry => {
    const panelId = appPanelId(app.id)
    // A popped-out app lives in its own window: clicking focuses it (see `openPanel`).
    const { active, open, poppedOut } = presence(panelId)
    const failed = Boolean(apps.appErrors[app.id])
    const badge = app.pluginId ? pluginBadges.get(app.pluginId) : undefined
    const about = app.description ?? hostFromUrl(app.url)
    return {
      key: app.id,
      label: app.name,
      caption: app.name,
      description: failed ? 'Failed to load' : badge ? `${about} · ${badge}` : about,
      hint: hintFor(panelId, poppedOut ? 'Open in popout window · Click to focus' : 'Drag to dock or pop out · Right-click for options'),
      icon: <AppIconView icon={app.icon} className="size-[18px]" />,
      active,
      open,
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
      label: 'Add Website',
      caption: 'Add',
      description: 'Pin a site to the rail',
      icon: <IconPlus />,
      divider: apps.apps.length === 0,
      onClick: openAddApp
    }
  ]
  const { listRef, count, bottom } = useFittingEntries(entries.map((e) => e.key + e.caption).join('|'))

  const onPluginsClick = () => {
    if (pluginsOpen) closePlugins()
    else openPlugins()
  }

  return (
    <nav
      aria-label="Panels and apps"
      className="flex w-[92px] shrink-0 flex-col items-center border-r border-border bg-panel py-1.5"
    >
      <div ref={listRef} className="relative flex min-h-0 w-full flex-1 flex-col gap-0.5 overflow-hidden">
        {entries.map((e, i) => (
          // Entries past the fold keep their place, unseen, so the fit can be measured again.
          <div key={e.key} data-rail-entry className={cn('w-full shrink-0', i >= count && 'invisible')}>
            {e.divider && <Separator className="mx-auto my-1 w-8!" />}
            <div className="relative px-1">
              {e.open && <RailMarker active={Boolean(e.active)} />}
              <RailButton
                label={e.label}
                caption={e.caption}
                description={e.description}
                hint={e.hint}
                active={e.active}
                aria-pressed={e.onPointerDown ? Boolean(e.active) : undefined}
                onClick={e.onClick}
                onPointerDown={e.onPointerDown}
                onContextMenu={e.onContextMenu}
              >
                {e.icon}
                {/* Plugin-set counter/tag: neutral so it never reads as an error. */}
                {e.badge && (
                  <span
                    aria-hidden
                    className="absolute top-0 left-1/2 ml-1.5 flex h-4 max-w-[34px] min-w-4 items-center justify-center overflow-hidden rounded-[3px] border border-strong bg-hover px-[3px] text-xs leading-none font-semibold whitespace-nowrap text-foreground tabular-nums ring-2 ring-panel select-none"
                  >
                    {e.badge.slice(0, 4)}
                  </span>
                )}
                {/* Healthy apps stay quiet; only a failure earns a mark. */}
                {e.failed && (
                  <span aria-hidden className="absolute top-1 right-4 size-1.5 rounded-[1px] bg-destructive ring-2 ring-panel" />
                )}
              </RailButton>
            </div>
          </div>
        ))}
        {count < entries.length && <MoreMenu entries={entries.slice(count)} top={bottom} />}
      </div>

      <Separator className="my-1.5 w-8!" />

      <div className="flex w-full flex-col items-center gap-0.5 px-1">
        {apps.manifestUrl && (
          <RailButton
            label="Sync Manifest"
            caption="Sync"
            description={manifestSyncing ? 'Syncing…' : 'Pull the latest app list'}
            onClick={() => void syncManifest()}
            disabled={manifestSyncing}
          >
            <IconRefresh className={cn(manifestSyncing && 'animate-spin')} />
          </RailButton>
        )}
        <div className="relative w-full shrink-0">
          {pluginsOpen && <span className="absolute inset-y-0 -left-1"><RailMarker active /></span>}
          <RailButton
            label="Plugins"
            caption="Plugins"
            description={
              pluginUpdates
                ? `${pluginUpdates} update${pluginUpdates === 1 ? '' : 's'} ready`
                : 'Browse & manage'
            }
            hint={pluginsOpen ? 'Esc to return' : undefined}
            active={pluginsOpen}
            aria-pressed={pluginsOpen}
            onClick={onPluginsClick}
          >
            <IconPuzzle />
            {pluginUpdates > 0 && (
              <span
                aria-hidden
                className="absolute top-0 left-1/2 ml-1.5 flex h-4 min-w-4 items-center justify-center rounded-[4px] bg-foreground px-1 text-xs leading-none font-semibold text-background tabular-nums ring-2 ring-panel"
              >
                {pluginUpdates}
              </span>
            )}
          </RailButton>
        </div>
        <RailButton label="Settings" caption="Settings" description="Account, apps & updates" onClick={() => openSettings()}>
          <IconSettings />
        </RailButton>
        <UpdateRailButton />
      </div>
    </nav>
  )
}
