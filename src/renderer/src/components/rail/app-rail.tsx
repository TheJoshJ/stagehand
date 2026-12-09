import * as React from 'react'
import {
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconSettings
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { hostFromUrl } from '@/lib/format'
import { toast } from '@/lib/toast'
import { appPanelId } from '@/lib/layout-tree'
import { useDashboard, useShell } from '@/state/dashboard'
import { dragJustEnded, useLayout } from '@/state/layout'
import { Separator } from '@/components/ui/separator'
import type { LeftAppItem } from '@shared/types'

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
        'relative flex size-9 items-center justify-center rounded-md text-sidebar-foreground/70 transition-colors outline-none',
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

export function AppRail() {
  const { apps, plugins } = useDashboard()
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
      aria-label="Apps"
      className="flex w-[52px] shrink-0 flex-col items-center border-r border-border bg-sidebar py-2"
    >
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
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
            <div key={app.id} className="relative flex w-full justify-center">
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
        <div className="relative flex w-full justify-center">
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
      </div>
    </nav>
  )
}
