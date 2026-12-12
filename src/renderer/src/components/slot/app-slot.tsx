import { ObsOverlayButtons } from '@/components/stream/obs-panel'
import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconArrowLeft,
  IconExternalLink,
  IconGripVertical,
  IconPencil,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { hostFromUrl } from '@/lib/format'
import { appPanelId } from '@/lib/layout-tree'
import { forceNativeViewSync, occludeNativeSlot, registerNativeSlot } from '@/lib/native-views'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { dragJustEnded, useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { PLUGIN_STATUS_STYLE } from '@/components/plugins/plugin-helpers'
import { PluginLogsView } from '@/components/plugins/plugin-logs'
import { FlatTab } from '@/components/plugins/plugin-primitives'
import { PluginHotkeysSection, PluginSettingsForm } from '@/components/plugins/plugin-settings-form'
import { PLUGIN_SETUP_SLOT_PREFIX } from '@shared/constants'
import type { InstalledPluginView } from '@shared/plugin-types'
import type { LeftAppItem } from '@shared/types'

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Reloads a website view, or hot-reloads a plugin's worker + panel together. */
function reloadApp(app: LeftAppItem): void {
  const api = window.stagehand
  if (app.source === 'plugin' && app.pluginId) {
    void api.plugins
      .reload(app.pluginId)
      .then((r) => {
        if (!r.ok) toast.error(`Could not reload ${app.name}`, r.error)
      })
      .catch((err: unknown) => toast.error(`Could not reload ${app.name}`, errText(err)))
    return
  }
  void api.apps.reload(app.id)
}

/** Pops a plugin's Setup UI (`manifest.setupUi`) out into its own window. */
function openPluginSetup(pluginId: string, name: string): void {
  void window.stagehand.plugins
    .openSetup(pluginId)
    .then((r) => {
      if (!r.ok) toast.error(`Could not open ${name} setup`, r.error)
    })
    .catch((err: unknown) => toast.error(`Could not open ${name} setup`, errText(err)))
}

/**
 * Header icon button for app panes. The `title` is picked up by the overlay
 * tooltip, which renders above neighbouring native views.
 */
function PaneIconButton({
  label,
  onClick,
  children,
  disabled,
  pressed,
  className
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
  disabled?: boolean
  /** Renders as a toggle (`aria-pressed`) when defined. */
  pressed?: boolean
  className?: string
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
      className={className}
    >
      {children}
    </Button>
  )
}

/** Right-side dock header controls for an `app:*` pane. */
export function AppPanelActions({ appId }: { appId: string }) {
  const { apps, setApps } = useDashboard()
  const { openEditApp, openPluginSettingsIds, togglePluginSettings } = useShell()
  const app = apps.apps.find((a) => a.id === appId) ?? null
  const loading = apps.loadingAppId === appId

  // Two-click remove: first click arms, second click (within 3s) removes.
  const [removeArmed, setRemoveArmed] = React.useState(false)
  const [removing, setRemoving] = React.useState(false)
  React.useEffect(() => {
    if (!removeArmed) return
    const timer = setTimeout(() => setRemoveArmed(false), 3000)
    return () => clearTimeout(timer)
  }, [removeArmed])

  if (!app) return null
  const pluginId = app.source === 'plugin' ? app.pluginId : undefined
  const isWeb = /^https?:\/\//i.test(app.url)
  const isSettingsOpen = pluginId !== undefined && openPluginSettingsIds.has(pluginId)

  const remove = async () => {
    if (app.source !== 'custom' || removing) return
    if (!removeArmed) {
      setRemoveArmed(true)
      return
    }
    setRemoveArmed(false)
    setRemoving(true)
    try {
      setApps(await window.stagehand.apps.removeCustomApp(app.id))
      toast.info(`Removed ${app.name}`)
    } catch (err) {
      toast.error(`Could not remove ${app.name}`, errText(err))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <>
      {pluginId && <ObsOverlayButtons id={pluginId} />}
              {/* The spinning icon is the only loading indicator in the header. */}
      <PaneIconButton
        label={loading ? `Loading ${app.name}…` : `Reload ${app.name}`}
        onClick={() => reloadApp(app)}
        className={cn(loading && 'text-foreground')}
      >
        <IconRefresh className={cn(loading && 'animate-spin')} />
      </PaneIconButton>
      {/* Plugins get exactly Reload + Settings; Settings also hosts the Setup UI. */}
      {pluginId && (
        <PaneIconButton
          label={isSettingsOpen ? `Close ${app.name} settings` : `${app.name} settings`}
          onClick={() => togglePluginSettings(pluginId)}
          pressed={isSettingsOpen}
          className={cn(isSettingsOpen && 'bg-[#242422] text-foreground hover:bg-[#2a2927]')}
        >
          <IconAdjustmentsHorizontal />
        </PaneIconButton>
      )}
      {app.source === 'custom' && (
        <PaneIconButton label={`Edit ${app.name}`} onClick={() => openEditApp(app)}>
          <IconPencil />
        </PaneIconButton>
      )}
      {isWeb && (
        <PaneIconButton label="Open in browser" onClick={() => void window.stagehand.window.openExternal(app.url)}>
          <IconExternalLink />
        </PaneIconButton>
      )}
      {app.source === 'custom' && (
        <PaneIconButton
          label={removeArmed ? `Click again to remove ${app.name}` : `Remove ${app.name}`}
          onClick={() => void remove()}
          disabled={removing}
          className={cn(removeArmed && 'bg-destructive/15 text-[#ff7a70] hover:bg-destructive/25 hover:text-[#ff7a70]')}
        >
          <IconTrash />
        </PaneIconButton>
      )}
    </>
  )
}

function AppErrorState({
  appName,
  error,
  onReload,
  onClose
}: {
  appName: string
  error: string
  onReload: () => void
  onClose: () => void
}) {
  // Errored apps are never attached natively, so this DOM state is visible as-is.
  return (
    <div
      role="alert"
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0a0a0a] px-6 text-center"
    >
      <IconAlertTriangle className="size-5 text-[#ff7a70]" />
      <div className="space-y-1">
        <p className="text-[12.5px] font-medium text-foreground">{appName} failed to load</p>
        <p className="max-w-xs text-[11.5px] break-words text-muted-foreground select-text">{error}</p>
      </div>
      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={onReload}>
          <IconRefresh />
          Retry
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close panel
        </Button>
      </div>
    </div>
  )
}

type PluginPaneTab = 'setup' | 'settings' | 'logs'

/**
 * Hosts a plugin's Setup UI (`manifest.setupUi`) inside the pane. The setup
 * page is its own native view (slot `plugin-setup:<id>`), distinct from the
 * occluded `plugin:<id>` panel view, so it attaches over this box. Unmounting
 * (tab switch, Back, Escape) unregisters the slot, which detaches the view.
 */
function PluginSetupView({ plugin }: { plugin: InstalledPluginView }) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const slotId = `${PLUGIN_SETUP_SLOT_PREFIX}${plugin.id}`

  React.useEffect(() => {
    const el = hostRef.current
    if (!el) return
    return registerNativeSlot(slotId, el)
  }, [slotId])

  return (
    <div ref={hostRef} className="relative min-h-0 flex-1 overflow-hidden bg-[#0c0c0b]">
      {/* Placeholder until the native setup view paints over this box. */}
      <div className="absolute inset-0 flex items-center justify-center text-muted-foreground select-none">
        <Spinner className="size-3.5" />
      </div>
    </div>
  )
}

/**
 * In-pane settings surface for a docked plugin. Rendered over the pane body
 * while the plugin's own native view is occluded (detached, not reloaded).
 * Plugins with a `setupUi` open straight onto their Setup tab.
 */
function PluginSettingsSurface({
  plugin,
  appName,
  onBack
}: {
  plugin: InstalledPluginView | null
  appName: string
  onBack: () => void
}) {
  const { openPlugins } = useShell()
  const hasSetup = Boolean(plugin?.enabled && plugin.manifest.setupUi)
  const hasConfig = Boolean((plugin?.manifest.settings?.length ?? 0) > 0 || (plugin?.manifest.hotkeys?.length ?? 0) > 0)
  // A setup-only plugin skips the Settings tab rather than showing an empty one.
  const showSettings = !hasSetup || hasConfig
  const [selectedTab, setTab] = React.useState<PluginPaneTab>(() => (hasSetup ? 'setup' : 'settings'))
  const tab: PluginPaneTab =
    selectedTab === 'setup' && !hasSetup
      ? 'settings'
      : selectedTab === 'settings' && !showSettings
        ? 'setup'
        : selectedTab
  const surfaceRef = React.useRef<HTMLDivElement>(null)

  // Move focus in so Escape works right away (without stealing it from an input).
  React.useEffect(() => {
    const el = surfaceRef.current
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [])

  const status = plugin ? PLUGIN_STATUS_STYLE[plugin.status] : null
  const name = plugin?.manifest.name ?? appName

  return (
    <div
      ref={surfaceRef}
      tabIndex={-1}
      role="region"
      aria-label={`${name} settings`}
      onKeyDown={(e) => {
        // Ignore keys from portaled popups (e.g. an open Select): they bubble
        // through the React tree but are not inside this surface's DOM.
        if (e.key !== 'Escape' || e.defaultPrevented) return
        if (!e.currentTarget.contains(e.target as Node)) return
        e.stopPropagation()
        onBack()
      }}
      className="absolute inset-0 z-10 flex flex-col overflow-hidden bg-background outline-none"
    >
      <div className="@container flex h-9 shrink-0 items-stretch border-b border-[#282826] bg-[#0d0d0c] pr-1.5 select-none">
        <button
          type="button"
          onClick={onBack}
          title={`Back to ${name} (Esc)`}
          className="group/exit flex min-w-0 items-center gap-1.5 border-r border-[#282826] pr-3 pl-2.5 text-[12px] font-medium text-muted-foreground transition-colors outline-none hover:bg-[#161615] hover:text-foreground focus-visible:bg-[#161615] focus-visible:text-foreground"
        >
          <IconArrowLeft className="size-3.5 shrink-0 transition-transform duration-150 group-hover/exit:-translate-x-0.5" />
          <span className="max-w-[140px] truncate">{name}</span>
        </button>
        {plugin && (
          <div role="tablist" aria-label={`${name} views`} className="flex shrink-0 items-stretch gap-4 pl-3.5">
            {hasSetup && (
              <FlatTab active={tab === 'setup'} onClick={() => setTab('setup')}>
                Setup
              </FlatTab>
            )}
            {showSettings && (
              <FlatTab active={tab === 'settings'} onClick={() => setTab('settings')}>
                Settings
              </FlatTab>
            )}
            <FlatTab active={tab === 'logs'} onClick={() => setTab('logs')}>
              Logs
              {plugin.logs.length > 0 && (
                <span className="font-normal text-muted-foreground tabular-nums">{plugin.logs.length}</span>
              )}
            </FlatTab>
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-3">
          {plugin && status && (
            <span
              className="mr-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground"
              title={plugin.status === 'error' && plugin.error ? plugin.error : status.label}
            >
              <span aria-hidden className={cn('size-1.5 rounded-full', status.dot)} />
              <span className="hidden @md:inline">{status.label}</span>
              <span className="hidden font-mono text-[10.5px] text-muted-foreground/70 @lg:inline">
                v{plugin.manifest.version}
              </span>
            </span>
          )}
          {plugin && hasSetup && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Pop out Setup window"
              title="Open Setup in a separate window"
              onClick={() => openPluginSetup(plugin.id, name)}
            >
              <IconExternalLink />
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => openPlugins(plugin?.id)}
            title="Permissions, updates & uninstall"
          >
            Manage
          </Button>
        </div>
      </div>
      {plugin && tab === 'setup' ? (
        <PluginSetupView key={plugin.id} plugin={plugin} />
      ) : (
        <div className={cn('min-h-0 flex-1 px-4 py-3', tab === 'logs' && plugin ? 'flex flex-col' : 'overflow-y-auto')}>
          {!plugin ? (
            <p className="text-[11.5px] text-muted-foreground">This plugin is no longer installed.</p>
          ) : tab === 'logs' ? (
            <PluginLogsView plugin={plugin} />
          ) : (
            <div className="flex max-w-2xl flex-col gap-3">
              {plugin.status === 'error' && plugin.error && (
                <div className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/[0.07] px-3 py-2 text-[11.5px] text-[#ff9b93]">
                  <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 break-words select-text">{plugin.error}</span>
                </div>
              )}
              <PluginSettingsForm plugin={plugin} />
              <PluginHotkeysSection plugin={plugin} className="mt-2" />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Body of an `app:*` pane: the host rect that the native WebContentsView is
 * positioned over. The DOM underneath acts as a placeholder whenever the
 * native view is detached (while loading, dragging, resizing or under a modal).
 */
export function AppPanelView({ appId, onClose }: { appId: string; onClose: () => void }) {
  const { apps, plugins } = useDashboard()
  const { openPluginSettingsIds, setPluginSettingsOpen } = useShell()
  const hostRef = React.useRef<HTMLDivElement>(null)
  const app = apps.apps.find((a) => a.id === appId) ?? null
  const error = apps.appErrors[appId]
  const loading = apps.loadingAppId === appId
  const hasApp = app !== null
  const pluginId = app?.source === 'plugin' ? app.pluginId : undefined
  const settingsOpen = pluginId !== undefined && openPluginSettingsIds.has(pluginId)
  const pluginRecord = pluginId ? (plugins.plugins.find((p) => p.id === pluginId) ?? null) : null

  // While the in-pane settings view is up, hide only this pane's native view
  // (kept alive, never reloaded) so the DOM surface underneath shows through.
  React.useLayoutEffect(() => {
    if (!settingsOpen) return
    return occludeNativeSlot(appId)
  }, [appId, settingsOpen])

  // Stay registered even while errored: main keeps errored views detached but
  // alive, and dropping the slot would destroy the view (and its error state).
  React.useLayoutEffect(() => {
    const el = hostRef.current
    if (!hasApp || !el) return
    return registerNativeSlot(appId, el)
  }, [appId, hasApp])

  // Once an error clears (Reload), ask main to re-attach the view.
  const hadError = React.useRef(false)
  React.useEffect(() => {
    if (error) hadError.current = true
    else if (hadError.current) {
      hadError.current = false
      forceNativeViewSync()
    }
  }, [error])

  if (!app) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center select-none">
        <span className="text-[12px] text-muted-foreground">This app is no longer available</span>
        <Button size="sm" variant="outline" onClick={onClose}>
          Close panel
        </Button>
      </div>
    )
  }

  return (
    <div ref={hostRef} className="relative min-h-0 flex-1 bg-[#0a0a0a]">
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-muted-foreground select-none">
        <AppIconView icon={app.icon} className="size-5 text-foreground/55" />
        <span className="font-display text-[13px] tracking-wide text-foreground/70">{app.name}</span>
        <span className="flex h-4 items-center">{loading && <Spinner className="size-3.5" />}</span>
      </div>
      {error && <AppErrorState appName={app.name} error={error} onReload={() => reloadApp(app)} onClose={onClose} />}
      {settingsOpen && pluginId && (
        <PluginSettingsSurface
          plugin={pluginRecord}
          appName={app.name}
          onBack={() => setPluginSettingsOpen(pluginId, false)}
        />
      )}
    </div>
  )
}

/** Search only earns its place once the list is long enough to scan. */
const LAUNCHER_SEARCH_MIN = 5

type LauncherStatus = 'error' | 'open' | 'popout' | null

const LAUNCHER_STATUS: Record<Exclude<LauncherStatus, null>, { dot: string; label: string; text: string }> = {
  error: { dot: 'bg-primary', label: 'Error', text: 'text-[#ff7a70]' },
  open: { dot: 'bg-emerald-400/80', label: 'Open', text: 'text-muted-foreground' },
  popout: { dot: 'bg-muted-foreground/50', label: 'Popout', text: 'text-muted-foreground' }
}

function matchesQuery(app: LeftAppItem, q: string): boolean {
  if (!q) return true
  return [app.name, app.description ?? '', hostFromUrl(app.url)].some((s) => s.toLowerCase().includes(q))
}

/** One launcher tile: click to open (or focus), drag to split / pop out. */
function LauncherTile({ app, status }: { app: LeftAppItem; status: LauncherStatus }) {
  const { openPanel, beginPanelDrag } = useLayout()
  const panelId = appPanelId(app.id)
  const meta = status ? LAUNCHER_STATUS[status] : null
  const secondary = app.description ?? hostFromUrl(app.url)

  return (
    <button
      type="button"
      onPointerDown={(e) => beginPanelDrag(e, panelId, app.name)}
      onClick={() => !dragJustEnded() && openPanel(panelId)}
      title={status === 'popout' ? 'Click to focus its window' : 'Click to open · Drag to split'}
      className="group relative flex min-w-0 items-start gap-3 rounded-md border border-[#222220] bg-[#111110] py-3 pr-3 pl-4 text-left transition-colors outline-none hover:border-[#32322f] hover:bg-[#161615] focus-visible:border-[#4a4945] focus-visible:bg-[#161615] focus-visible:ring-2 focus-visible:ring-ring/40 active:bg-[#1a1a19]"
    >
      <IconGripVertical
        aria-hidden
        className="absolute top-1/2 left-[3px] size-3 -translate-y-1/2 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/55"
      />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[5px] border border-[#262624] bg-[#161615] transition-colors group-hover:border-[#32322f] group-hover:bg-[#1b1b1a]">
        <AppIconView
          icon={app.icon}
          className="size-4 text-foreground/70 transition-colors group-hover:text-foreground"
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 pt-px">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] leading-[18px] font-medium text-foreground/90 group-hover:text-foreground">
            {app.name}
          </span>
          {meta && (
            <span
              className={cn('flex shrink-0 items-center gap-1.5 text-[10.5px] leading-none', meta.text)}
              title={status === 'error' ? 'Failed to load' : undefined}
            >
              <span aria-hidden className={cn('size-1.5 rounded-full', meta.dot)} />
              {meta.label}
            </span>
          )}
        </span>
        <span className="line-clamp-2 text-[11.5px] leading-[16px] break-words text-muted-foreground">
          {secondary}
        </span>
      </span>
    </button>
  )
}

function LauncherSection({ label, count, children }: { label?: string; count: number; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      {label && (
        <h3 className="flex items-center gap-2 px-0.5 text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {label}
          <span className="font-normal tracking-normal text-muted-foreground/55 tabular-nums">{count}</span>
        </h3>
      )}
      <div className="grid grid-cols-1 gap-2 @[520px]:grid-cols-2 @[860px]:grid-cols-3">{children}</div>
    </section>
  )
}

/** The `apps-empty` placeholder: a launcher listing every rail app (click or drag one into the workspace). */
export function AppsLauncher() {
  const { apps } = useDashboard()
  const { openAddApp, openPlugins } = useShell()
  const { panelsInTree, poppedOutPanels } = useLayout()
  const [query, setQuery] = React.useState('')

  if (apps.apps.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center select-none">
        <span className="text-[12px] text-muted-foreground">No apps yet</span>
        <div className="flex gap-1.5">
          <Button size="sm" variant="outline" onClick={openAddApp}>
            <IconPlus />
            Add Website
          </Button>
          <Button size="sm" variant="outline" onClick={() => openPlugins()}>
            <IconPuzzle />
            Browse Plugins
          </Button>
        </div>
      </div>
    )
  }

  const searchable = apps.apps.length >= LAUNCHER_SEARCH_MIN
  const q = searchable ? query.trim().toLowerCase() : ''
  const visible = apps.apps.filter((app) => matchesQuery(app, q))
  const plugins = visible.filter((app) => app.source === 'plugin')
  const websites = visible.filter((app) => app.source !== 'plugin')
  // Section headers only when both kinds are installed, so a single kind never repeats its label.
  const mixed = apps.apps.some((a) => a.source === 'plugin') && apps.apps.some((a) => a.source !== 'plugin')

  const statusOf = (app: LeftAppItem): LauncherStatus => {
    const panelId = appPanelId(app.id)
    if (apps.appErrors[app.id]) return 'error'
    if (panelsInTree.has(panelId)) return 'open'
    if (poppedOutPanels[panelId]) return 'popout'
    return null
  }
  const tiles = (list: LeftAppItem[]) =>
    list.map((app) => <LauncherTile key={app.id} app={app} status={statusOf(app)} />)

  return (
    <div className="@container flex min-h-0 flex-1 flex-col bg-[#0a0a0a] select-none">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[#1f1f1e] bg-[#0c0c0b] pr-2 pl-3.5">
        <h2 className="flex shrink-0 items-baseline gap-1.5 font-display text-[12.5px] font-medium tracking-wide text-[#faf9f5]">
          Apps
          <span className="font-sans text-[11px] font-normal tracking-normal text-muted-foreground/60 tabular-nums">
            {apps.apps.length}
          </span>
        </h2>
        {searchable && (
          <div className="relative ml-1.5 w-full max-w-[260px] min-w-[80px] flex-1">
            <IconSearch className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
            <Input
              aria-label="Filter apps"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault()
                  e.stopPropagation()
                  setQuery('')
                }
              }}
              placeholder="Filter apps…"
              className="h-6 rounded-[5px] pr-6 pl-7 text-[11.5px]"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-1 flex size-4 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <IconX className="size-3" />
              </button>
            )}
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <span className="mr-1.5 hidden text-[11px] text-muted-foreground/55 @[720px]:inline">
            Drag any app to split
          </span>
          <Button size="xs" variant="ghost" onClick={openAddApp} aria-label="Add Website" title="Add Website">
            <IconPlus />
            <span className="hidden @[460px]:inline">Add Website</span>
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => openPlugins()}
            aria-label="Browse Plugins"
            title="Browse Plugins"
          >
            <IconPuzzle />
            <span className="hidden @[460px]:inline">Browse Plugins</span>
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-3 pt-3 pb-5 @[520px]:px-4 @[520px]:pt-4">
          {visible.length === 0 ? (
            <div className="flex flex-col items-center gap-2.5 py-12 text-center">
              <IconSearch aria-hidden className="size-4 text-muted-foreground/50" />
              <p className="max-w-full truncate px-4 text-[12px] text-muted-foreground">
                No apps match “{query.trim()}”
              </p>
              <Button size="xs" variant="outline" onClick={() => setQuery('')}>
                Clear search
              </Button>
            </div>
          ) : mixed ? (
            <>
              {plugins.length > 0 && (
                <LauncherSection label="Plugins" count={plugins.length}>
                  {tiles(plugins)}
                </LauncherSection>
              )}
              {websites.length > 0 && (
                <LauncherSection label="Websites" count={websites.length}>
                  {tiles(websites)}
                </LauncherSection>
              )}
            </>
          ) : (
            <LauncherSection count={visible.length}>{tiles(visible)}</LauncherSection>
          )}
        </div>
      </div>
    </div>
  )
}
