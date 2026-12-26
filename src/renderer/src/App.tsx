import * as React from 'react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { installStagehandTooltips } from '@/lib/stagehand-tooltip'
import { isMainWindow } from '@/lib/window-context'
import { DashboardProvider, useDashboard } from '@/state/dashboard'
import { LayoutProvider } from '@/state/layout'
import { ShellProvider, useShell } from '@/state/shell'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TitleBar } from '@/components/titlebar/title-bar'
import { PopoutTitleBar } from '@/components/titlebar/popout-title-bar'
import { AppRail } from '@/components/rail/app-rail'
import { DockWorkspace } from '@/components/layout/dock-workspace'
import { StatusBar } from '@/components/layout/status-bar'
import { AppErrorBoundary } from '@/components/layout/pane-error-boundary'
import { PluginsView } from '@/components/plugins/plugins-view'
import { LayoutPicker } from '@/components/dialogs/layout-picker'
import { SettingsDialog } from '@/components/dialogs/settings-dialog'
import { AddAppDialog } from '@/components/dialogs/add-app-dialog'
import { CommandPalette } from '@/components/dialogs/command-palette'
import { Toaster } from '@/components/ui/toaster'

function Workspace() {
  const { pluginsOpen } = useShell()
  return (
    <main className="flex min-h-0 flex-1">
      <AppRail />
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {/* The dock stays mounted and laid out under the Plugins view: chat keeps
            its place and native panes keep valid bounds for when they return. */}
        <div inert={pluginsOpen} className={cn('flex min-h-0 min-w-0 flex-1', pluginsOpen && 'invisible')}>
          <DockWorkspace />
        </div>
        {pluginsOpen && <PluginsView />}
      </div>
    </main>
  )
}

function MainToaster() {
  return <Toaster top={useShell().pluginsOpen} />
}

function Shell() {
  const { setApps } = useDashboard()

  const onManifestSynced = React.useCallback(
    (ok: boolean, state?: Parameters<typeof setApps>[0], error?: string) => {
      if (ok) {
        if (state) setApps(state)
        toast.success('Manifest synced', state?.manifestVersion ? `Version ${state.manifestVersion}` : undefined)
      } else {
        toast.error('Manifest sync failed', error)
      }
    },
    [setApps]
  )

  return (
    <ShellProvider onManifestSynced={onManifestSynced}>
      <TooltipProvider>
        <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
          <TitleBar />
          <Workspace />
          <StatusBar />
        </div>
        <LayoutPicker />
        <SettingsDialog />
        <AddAppDialog />
        <CommandPalette />
        <MainToaster />
      </TooltipProvider>
    </ShellProvider>
  )
}

const noop = () => {}

/**
 * A torn-off popout window: a compact title bar over a full dock workspace.
 * No rail, Plugins view, dialogs or palette here; ShellProvider forwards those
 * requests to the main window.
 */
function PopoutShell() {
  return (
    <ShellProvider onManifestSynced={noop}>
      <TooltipProvider>
        <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
          <PopoutTitleBar />
          <main className="flex min-h-0 flex-1">
            <DockWorkspace />
          </main>
          <StatusBar />
        </div>
        <Toaster />
      </TooltipProvider>
    </ShellProvider>
  )
}

export function App() {
  // Stylized overlay tooltips everywhere (incl. portals/dialogs); also suppresses native `title` tooltips.
  React.useEffect(() => installStagehandTooltips(), [])

  if (!window.stagehand) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        Stagehand must be run inside the Electron shell (window.stagehand bridge not found).
      </div>
    )
  }
  return (
    <AppErrorBoundary>
      <DashboardProvider>
        <LayoutProvider>{isMainWindow ? <Shell /> : <PopoutShell />}</LayoutProvider>
      </DashboardProvider>
    </AppErrorBoundary>
  )
}
