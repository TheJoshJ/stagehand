import * as React from 'react'
import {
  IconAlertTriangle,
  IconArrowUpCircle,
  IconBrandGithub,
  IconExternalLink,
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
import { appPanelId, BUILTIN_PANEL_LABELS, BUILTIN_PANELS, type BuiltinPanelId } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { dragJustEnded, useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { LATEST_RELEASE_URL } from '@shared/constants'
import type { LeftAppItem, UpdateState } from '@shared/types'

function RailButton({
  label,
  description,
  hint,
  onClick,
  active,
  children,
  className,
  ...rest
}: {
  label: string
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
      className={cn(
        'relative flex size-9 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/70 transition-colors outline-none',
        'hover:bg-[#2a2927] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
        active && 'bg-[#2c2b29] text-foreground',
        '[&_svg]:size-[18px]',
        className
      )}
      {...rest}
    >
      {children}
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

function UpdateWarning({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-[5px] border border-amber-500/30 bg-amber-500/[0.07] px-2.5 py-2 text-[11.5px] leading-[1.45] text-amber-100/90"
    >
      <IconAlertTriangle className="mt-px size-3.5 shrink-0 text-amber-400" />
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
    indicator = 'bg-primary'
  } else if (update.status === 'downloading') {
    tooltip = `Downloading… ${progress}%`
  } else if (manual) {
    tooltip = 'Auto-update unavailable · download from GitHub'
    indicator = 'bg-amber-500'
  } else {
    tooltip = 'New version ready to download'
    indicator = 'bg-primary'
  }

  let body: React.ReactNode
  if (update.status === 'downloaded') {
    body = live ? (
      <>
        <UpdateWarning>
          You're currently live — restarting now will close Stagehand briefly. You can restart now or wait until
          you go offline.
        </UpdateWarning>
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
        <p className="text-[12px] leading-[1.45] text-muted-foreground">Update downloaded and ready to install.</p>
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
        <span className="text-[11.5px] text-muted-foreground tabular-nums">Downloading update… {progress}%</span>
      </div>
    )
  } else if (manual) {
    body = (
      <>
        <UpdateWarning>
          {update.error
            ? update.error
            : "Automatic update isn't available on this build — download the latest installer from GitHub."}
        </UpdateWarning>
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
        <p className="text-[12px] leading-[1.45] text-muted-foreground">A new version of Stagehand is ready to download.</p>
        <Button size="sm" className="w-full" disabled={busy !== null} onClick={() => void download()}>
          {busy === 'download' ? <Spinner className="text-current" /> : <IconArrowUpCircle />}
          Download Update
        </Button>
        {update.releaseUrl && (
          <button
            type="button"
            onClick={() => openRelease(update.releaseUrl!)}
            className="flex items-center justify-center gap-1 self-center rounded-[4px] px-1 text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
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
        className={cn(
          'relative flex size-9 items-center justify-center overflow-hidden rounded-md text-foreground transition-colors outline-none',
          'hover:bg-[#2a2927] focus-visible:ring-2 focus-visible:ring-ring/60 data-popup-open:bg-[#2c2b29]',
          '[&_svg]:size-[18px]'
        )}
      >
        <IconArrowUpCircle />
        {indicator && (
          <span
            aria-hidden
            className={cn('absolute top-1 right-1 size-2 rounded-[3px] ring-2 ring-sidebar', indicator)}
          />
        )}
        {update.status === 'downloading' && (
          <span aria-hidden className="absolute inset-x-1.5 bottom-1 h-[2px] overflow-hidden rounded-[1px] bg-[#3a3a38]">
            <span className="block h-full bg-primary transition-[width] duration-300" style={{ width: `${progress}%` }} />
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent side="right" align="end" sideOffset={8} className="flex w-[300px] flex-col gap-3 p-3.5 select-none">
        <div className="flex flex-col gap-0.5">
          <span className="font-display text-[13.5px] font-semibold text-[#faf9f5]">
            Stagehand {version ? `v${version}` : 'update'}
          </span>
          <span className="font-mono text-[10.5px] text-muted-foreground">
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
function BuiltinPanelRailButton({
  panelId,
  label,
  dragLabel,
  description,
  children
}: {
  panelId: BuiltinPanelId
  label: string
  /** Label shown on the drag ghost / tab. */
  dragLabel: string
  description: string
  children: React.ReactNode
}) {
  const { pluginsOpen } = useShell()
  const { visiblePanels, panelsInTree, poppedOutPanels, openPanel, beginPanelDrag } = useLayout()
  const isActive = !pluginsOpen && visiblePanels.has(panelId)
  const isDocked = isActive || panelsInTree.has(panelId)
  const isPoppedOut = !isDocked && Boolean(poppedOutPanels[panelId])
  return (
    <div className="relative flex w-full shrink-0 justify-center">
      {(isDocked || isPoppedOut) && (
        <span
          aria-hidden
          className={cn('absolute top-2 bottom-2 left-0 w-[2px] bg-primary transition-opacity', !isActive && 'opacity-35')}
        />
      )}
      <RailButton
        label={label}
        description={description}
        hint={isPoppedOut ? 'Open in popout window · Click to focus' : 'Drag to dock or pop out'}
        active={isActive}
        aria-pressed={isActive}
        onClick={() => !dragJustEnded() && openPanel(panelId)}
        onPointerDown={(e) => beginPanelDrag(e, panelId, dragLabel)}
      >
        {children}
      </RailButton>
    </div>
  )
}

export function AppRail() {
  const { apps, plugins, obs } = useDashboard()
  const {
    openAddApp,
    openEditApp,
    openSettings,
    pluginsOpen,
    openPlugins,
    closePlugins,
    setPluginSettingsOpen,
    syncManifest,
    manifestSyncing
  } = useShell()
  const { visiblePanels, panelsInTree, poppedOutPanels, openPanel, beginPanelDrag } = useLayout()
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
    // "Plugin Settings…": dock/focus the plugin and show its in-pane settings.
    const openPluginSettings = () => {
      if (!app.pluginId) return openPlugins()
      openPanel(appPanelId(app.id))
      setPluginSettingsOpen(app.pluginId, true)
    }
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

  const onPluginsClick = () => {
    if (pluginsOpen) closePlugins()
    else openPlugins()
  }

  return (
    <nav
      aria-label="Panels and apps"
      className="flex w-[52px] shrink-0 flex-col items-center border-r border-border bg-sidebar py-2"
    >
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
        {BUILTIN_PANELS.filter(id => !id.startsWith('obs') || obs?.configured).map(id => (
          <BuiltinPanelRailButton
            key={id}
            panelId={id}
            label={id === 'player' ? 'Twitch Player' : id === 'stats' ? 'Stream Stats' : BUILTIN_PANEL_LABELS[id]}
            dragLabel={BUILTIN_PANEL_LABELS[id]}
            description={descriptions[id]}
          >
            <PanelIcon panelId={id} />
          </BuiltinPanelRailButton>
        ))}
        <Separator className="my-1 w-7 shrink-0" />
        {apps.apps.map((app) => {
          const panelId = appPanelId(app.id)
          // The Plugins browser covers the dock, so nothing in it reads as "on screen".
          const isActive = !pluginsOpen && visiblePanels.has(panelId)
          const isDocked = isActive || panelsInTree.has(panelId)
          // Lives in a popout window: clicking focuses that window (see `openPanel`).
          const isPoppedOut = !isDocked && Boolean(poppedOutPanels[panelId])
          const hasError = Boolean(apps.appErrors[app.id])
          const badge = app.pluginId ? pluginBadges.get(app.pluginId) : undefined
          return (
            <div key={app.id} className="relative flex w-full shrink-0 justify-center">
              {(isDocked || isPoppedOut) && (
                <span
                  aria-hidden
                  className={cn(
                    'absolute top-2 bottom-2 left-0 w-[2px] bg-primary transition-opacity',
                    !isActive && 'opacity-35'
                  )}
                />
              )}
              <RailButton
                label={app.name}
                description={
                  hasError
                    ? 'Failed to load'
                    : badge
                      ? `${app.description ?? hostFromUrl(app.url)} · ${badge}`
                      : (app.description ?? hostFromUrl(app.url))
                }
                hint={
                  isPoppedOut
                    ? 'Open in popout window · Click to focus'
                    : 'Drag to dock or pop out · Right-click for options'
                }
                active={isActive}
                aria-pressed={isActive}
                onClick={() => onAppClick(app.id)}
                onPointerDown={(e) => beginPanelDrag(e, panelId, app.name)}
                onContextMenu={(e) => void onAppContextMenu(e, app)}
              >
                <AppIconView icon={app.icon} className="size-[18px]" />
                {/* Plugin-set counter/tag: neutral so it never reads as an error. */}
                {badge && (
                  <span
                    aria-hidden
                    className="absolute top-0.5 right-0.5 flex h-3.5 max-w-[26px] min-w-3.5 items-center justify-center overflow-hidden rounded-[3px] border border-[#3a3937] bg-[#2a2927] px-[3px] text-[9px] leading-none font-semibold whitespace-nowrap text-foreground tabular-nums ring-2 ring-sidebar select-none"
                  >
                    {badge.length > 4 ? badge.slice(0, 4) : badge}
                  </span>
                )}
                {/* Healthy apps stay quiet; only a failure earns a mark. */}
                {hasError && (
                  <span
                    aria-hidden
                    className="absolute right-1 bottom-1 size-1.5 rounded-[1px] bg-destructive ring-2 ring-sidebar"
                  />
                )}
              </RailButton>
            </div>
          )
        })}
        <RailButton
          label="Add Website"
          description="Pin a site to the rail"
          onClick={openAddApp}
          className="text-muted-foreground/75 hover:text-foreground"
        >
          <IconPlus />
        </RailButton>
      </div>

      <Separator className="my-2 w-7" />

      <div className="flex flex-col items-center gap-1">
        {apps.manifestUrl && (
          <RailButton
            label="Sync Manifest"
            description={manifestSyncing ? 'Syncing…' : 'Pull the latest app list'}
            onClick={() => void syncManifest()}
            disabled={manifestSyncing}
          >
            <IconRefresh className={cn(manifestSyncing && 'animate-spin')} />
          </RailButton>
        )}
        <div className="relative flex w-full shrink-0 justify-center">
          {pluginsOpen && (
            <span aria-hidden className="absolute top-2 bottom-2 left-0 w-[2px] bg-primary" />
          )}
          <RailButton
            label="Plugins"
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
                className="absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-[3px] bg-primary px-[3px] text-[9px] leading-none font-semibold text-primary-foreground tabular-nums ring-2 ring-sidebar"
              >
                {pluginUpdates}
              </span>
            )}
          </RailButton>
        </div>
        <RailButton label="Settings" description="Account, apps & updates" onClick={() => openSettings()}>
          <IconSettings />
        </RailButton>
        <UpdateRailButton />
      </div>
    </nav>
  )
}
