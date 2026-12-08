import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconArrowLeft,
  IconExternalLink,
  IconLayoutGrid,
  IconPencil,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconTrash,
  IconWand
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { hostFromUrl } from '@/lib/format'
import { appPanelId } from '@/lib/layout-tree'
import { forceNativeViewSync, occludeNativeSlot, registerNativeSlot } from '@/lib/native-views'
import { toast } from '@/lib/toast'
import { useDashboard, useShell } from '@/state/dashboard'
import { dragJustEnded, useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { PLUGIN_STATUS_STYLE, PluginLogsView, PluginSettingsForm } from '@/components/slot/plugins-panel'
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

/** Opens a plugin's dedicated setup window (`manifest.setupUi`). */
function openPluginSetup(pluginId: string, name: string): void {
  void window.stagehand.plugins
    .openSetup(pluginId)
    .then((r) => {
      if (!r.ok) toast.error(`Could not open ${name} setup`, r.error)
    })
    .catch((err: unknown) => toast.error(`Could not open ${name} setup`, errText(err)))
}

/**
 * Header icon button for app panes. Uses a native `title` tooltip: a DOM
 * tooltip could open underneath a neighbouring native view.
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
  const { apps, setApps, plugins } = useDashboard()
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
  const pluginRecord = pluginId ? plugins.plugins.find((p) => p.id === pluginId) : undefined
  const hasSetup = Boolean(pluginRecord?.enabled && pluginRecord.manifest.setupUi)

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
      {loading && <Spinner className="mr-1" />}
      <PaneIconButton
        label={pluginId ? `Reload ${app.name} (worker + panel)` : `Reload ${app.name}`}
        onClick={() => reloadApp(app)}
      >
        <IconRefresh className={cn(loading && 'animate-spin')} />
      </PaneIconButton>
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
      {pluginId && hasSetup && (
        <PaneIconButton label="Open Setup" onClick={() => openPluginSetup(pluginId, app.name)}>
          <IconWand />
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

function AppErrorCard({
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
  // Errored apps are never attached natively, so this DOM card is visible as-is.
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-center">
        <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full border border-destructive/30 bg-destructive/10 text-[#ff7a70]">
          <IconAlertTriangle className="size-5" />
        </div>
        <h3 className="font-display text-base font-medium">{appName} failed to load</h3>
        <p className="mt-1.5 text-xs break-words text-muted-foreground">{error}</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button size="sm" onClick={onReload}>
            <IconRefresh />
            Reload
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Close panel
          </Button>
        </div>
      </div>
    </div>
  )
}

type PluginPaneTab = 'settings' | 'logs'

/**
 * In-pane settings surface for a docked plugin. Rendered over the pane body
 * while the plugin's own native view is occluded (detached, not reloaded).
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
  const [tab, setTab] = React.useState<PluginPaneTab>('settings')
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
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-[#131312] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="xs" onClick={onBack} title="Back to plugin (Esc)" className="-ml-1.5 shrink-0">
            <IconArrowLeft />
            Back
          </Button>
          <span className="truncate text-[12.5px] font-medium">{name}</span>
          {plugin && (
            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">v{plugin.manifest.version}</span>
          )}
          {plugin && status && (
            <span
              className="flex shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground"
              title={plugin.status === 'error' && plugin.error ? plugin.error : undefined}
            >
              <span className={cn('size-1.5 rounded-full', status.dot)} />
              {status.label}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {plugin?.enabled && plugin.manifest.setupUi && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => openPluginSetup(plugin.id, name)}
              title="Open this plugin's setup window"
            >
              <IconWand />
              Open Setup
            </Button>
          )}
          {plugin && (
            <div role="tablist" aria-label="Plugin view" className="flex rounded-md border border-border bg-[#0d0d0c] p-0.5">
              {(['settings', 'logs'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={cn(
                    'rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
                    tab === key && 'bg-[#242422] text-foreground'
                  )}
                >
                  {key === 'settings' ? 'Settings' : 'Logs'}
                  {key === 'logs' && plugin.logs.length > 0 && (
                    <span className="ml-1 font-normal text-muted-foreground">{plugin.logs.length}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => openPlugins(plugin?.id)}
            title="Permissions, updates & uninstall"
            className="text-[11px] text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            All Plugins
          </button>
        </div>
      </div>
      <div className={cn('min-h-0 flex-1 p-3', tab === 'logs' && plugin ? 'flex flex-col' : 'overflow-y-auto')}>
        {!plugin ? (
          <p className="text-[11.5px] text-muted-foreground">This plugin is no longer installed.</p>
        ) : tab === 'logs' ? (
          <PluginLogsView plugin={plugin} />
        ) : (
          <div className="flex flex-col gap-3">
            {plugin.status === 'error' && plugin.error && (
              <p className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] break-words text-[#ff9b93]">
                {plugin.error}
              </p>
            )}
            <PluginSettingsForm plugin={plugin} />
          </div>
        )}
      </div>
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
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="text-xs text-muted-foreground">This app is no longer available.</span>
        <Button size="sm" variant="outline" onClick={onClose}>
          Close panel
        </Button>
      </div>
    )
  }

  return (
    <div ref={hostRef} className="relative min-h-0 flex-1 bg-[#0a0a0a]">
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-muted-foreground select-none">
        <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-[#121212] text-foreground/70">
          <AppIconView icon={app.icon} className="size-5" />
        </span>
        <span className="font-display text-[13px] tracking-wide text-foreground/70">{app.name}</span>
        <span className="flex h-4 items-center">{loading && <Spinner className="size-3.5" />}</span>
      </div>
      {error && <AppErrorCard appName={app.name} error={error} onReload={() => reloadApp(app)} onClose={onClose} />}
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

/** The `apps-empty` placeholder: a launcher listing every rail app (click or drag one into the workspace). */
export function AppsLauncher() {
  const { apps } = useDashboard()
  const { openAddApp, openPlugins } = useShell()
  const { openPanel, beginPanelDrag } = useLayout()

  if (apps.apps.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6">
        <span className="text-xs text-muted-foreground">Nothing in the rail yet</span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={openAddApp}>
            <IconPlus />
            Add Website
          </Button>
          <Button size="sm" variant="outline" onClick={() => openPlugins()}>
            <IconPuzzle />
            Plugins
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="px-4 pt-6 pb-3">
        <div className="mb-1 flex items-center gap-2 text-primary">
          <IconLayoutGrid className="size-4" />
          <span className="text-[10.5px] font-semibold tracking-[0.14em] uppercase">Apps</span>
        </div>
        <h2 className="font-display text-xl font-medium tracking-wide">Open a plugin</h2>
        <p className="mt-1 text-[11.5px] text-muted-foreground">Click to open here, or drag onto any pane edge to split.</p>
      </div>
      <div className="flex flex-col gap-1.5 px-3 pb-4">
        {apps.apps.map((app) => {
          const loaded = apps.loadedAppIds.includes(app.id)
          return (
            <button
              key={app.id}
              type="button"
              onPointerDown={(e) => beginPanelDrag(e, appPanelId(app.id))}
              onClick={() => !dragJustEnded() && openPanel(appPanelId(app.id))}
              className="group flex items-center gap-3 rounded-lg border border-border bg-card/70 px-3 py-2.5 text-left transition-colors outline-none hover:border-[#3a3a38] hover:bg-[#1f1f1d] focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-[#121212] text-muted-foreground transition-colors group-hover:border-primary/40 group-hover:text-primary">
                <AppIconView icon={app.icon} className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium">{app.name}</span>
                  {app.source !== 'manifest' && (
                    <span className="text-[11px] text-muted-foreground/70">{app.source === 'plugin' ? 'plugin' : 'custom'}</span>
                  )}
                  {loaded && <span className="size-1.5 rounded-full bg-emerald-400" title="Loaded in memory" />}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {app.description ?? hostFromUrl(app.url)}
                </span>
              </span>
            </button>
          )
        })}
        <button
          type="button"
          onClick={openAddApp}
          className="flex items-center gap-3 rounded-lg border border-dashed border-[#363634] px-3 py-2.5 text-left text-muted-foreground transition-colors outline-none hover:border-primary/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <span className="flex size-8 items-center justify-center rounded-md border border-dashed border-[#363634]">
            <IconPlus className="size-4" />
          </span>
          <span className="text-[13px] font-medium">Add Website</span>
        </button>
      </div>
    </div>
  )
}
