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
        'relative flex size-9 items-center justify-center rounded-lg text-sidebar-foreground/70 transition-colors outline-none',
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
    openPlugins,
    closePlugins,
    setPluginSettingsOpen,
    syncManifest,
    manifestSyncing
  } = useShell()
  const { visiblePanels, panelsInTree, openPanel, beginPanelDrag } = useLayout()
  const pluginUpdates = plugins.plugins.filter((p) => p.pendingUpdate).length
  const pluginsVisible = visiblePanels.has('plugins')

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
    if (dragJustEnded()) return
    if (pluginsVisible) closePlugins()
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
          const isActive = visiblePanels.has(panelId)
          const isDocked = isActive || panelsInTree.has(panelId)
          const isLoaded = apps.loadedAppIds.includes(app.id)
          const hasError = Boolean(apps.appErrors[app.id])
          return (
            <div key={app.id} className="relative flex w-full justify-center">
              {isDocked && (
                <span
                  aria-hidden
                  className={cn(
                    'absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full bg-primary transition-opacity',
                    !isActive && 'opacity-35'
                  )}
                />
              )}
              <RailButton
                label={app.name}
                description={app.description ?? hostFromUrl(app.url)}
                hint="Click to open · Drag to dock · Right-click for options"
                active={isActive}
                aria-pressed={isActive}
                onClick={() => onAppClick(app.id)}
                onPointerDown={(e) => beginPanelDrag(e, panelId)}
                onContextMenu={(e) => void onAppContextMenu(e, app)}
              >
                <AppIconView icon={app.icon} className="size-[18px]" />
                {isLoaded && !hasError && (
                  <span
                    aria-hidden
                    className="absolute right-1 bottom-1 size-1.5 rounded-full bg-emerald-400 ring-2 ring-sidebar"
                  />
                )}
                {hasError && (
                  <span
                    aria-hidden
                    className="absolute right-1 bottom-1 size-1.5 rounded-full bg-destructive ring-2 ring-sidebar"
                  />
                )}
              </RailButton>
            </div>
          )
        })}
        <RailButton
          label="Add Website"
          description="Pin any site to the rail"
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
            description={manifestSyncing ? 'Syncing…' : 'Pull the latest app manifest'}
            onClick={() => void syncManifest()}
            disabled={manifestSyncing}
          >
            <IconRefresh className={cn(manifestSyncing && 'animate-spin')} />
          </RailButton>
        )}
        <div className="relative flex w-full justify-center">
        {panelsInTree.has('plugins') && (
          <span
            aria-hidden
            className={cn(
              'absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full bg-primary',
              !pluginsVisible && 'opacity-35'
            )}
          />
        )}
        <RailButton
          label={pluginsVisible ? 'Close Plugins' : 'Plugins'}
          description={pluginUpdates ? `${pluginUpdates} update${pluginUpdates === 1 ? '' : 's'} ready` : 'Install and manage sandboxed plugins'}
          hint="Drag onto a pane to dock"
          active={pluginsVisible}
          aria-pressed={pluginsVisible}
          onClick={onPluginsClick}
          onPointerDown={(e) => beginPanelDrag(e, 'plugins')}
        >
          <IconPuzzle />
          {pluginUpdates > 0 && (
            <span
              aria-hidden
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary ring-2 ring-sidebar"
            />
          )}
        </RailButton>
        </div>
        <RailButton label="Settings" description="Twitch account, rail apps & updates" onClick={() => openSettings()}>
          <IconSettings />
        </RailButton>
      </div>
    </nav>
  )
}
