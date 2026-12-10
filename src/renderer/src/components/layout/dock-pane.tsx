import * as React from 'react'
import {
  IconAlertTriangle,
  IconBrandTwitch,
  IconExternalLink,
  IconLoader2,
  IconPictureInPictureTop,
  IconPlus,
  IconRefresh,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { appIdOf, channelOfPanel, isAppPanel, type DockPanelId, type PaneNode } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { forceNativeViewSync, registerNativeSlot } from '@/lib/native-views'
import { VIEWER_CARD_VIEW_ID, viewerCardUrlFor } from '@/lib/viewer-card'
import { useDashboard, useShell } from '@/state/dashboard'
import { dragJustEnded, useDraggingPanelId, useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { UserCard } from '@/components/chat/user-card'
import {
  ChannelChatHeaderActions,
  ChannelChatPanel,
  ChatHeaderActions,
  ChatPanel
} from '@/components/chat/chat-panel'
import { ActivityFeed, ActivityFeedActions } from '@/components/events/activity-feed'
import { ControlsStatus, StreamColumn } from '@/components/stream/stream-column'
import { AppPanelActions, AppPanelView, AppsLauncher } from '@/components/slot/app-slot'
import { PanelIcon, usePanelLabel } from '@/components/layout/panel-info'
import { TwitchPlayerPanel } from '@/components/player/twitch-player-panel'
import { StatsPanel } from '@/components/stream/stats-panel'
import { PaneErrorBoundary } from '@/components/layout/pane-error-boundary'
import { COMMAND_PALETTE_SHORTCUT, openCommandPalette } from '@/components/dialogs/command-palette'

/* ------------------------------------------------------------------ */
/* Header controls                                                     */
/* ------------------------------------------------------------------ */

function EmptyAppsHeaderActions() {
  const { openAddApp } = useShell()
  return (
    <Button variant="ghost" size="icon-xs" aria-label="Add website" title="Add website" onClick={openAddApp}>
      <IconPlus />
    </Button>
  )
}

/** Live Mode: Twitch's popout Viewer Card URL for the selected user; `null` in Demo Mode. */
function useViewerCardUrl(): string | null {
  const { auth } = useDashboard()
  const { selectedUser } = useShell()
  return viewerCardUrlFor(auth, selectedUser?.userName)
}

function reloadViewerCard() {
  void window.stagehand.apps
    .reload(VIEWER_CARD_VIEW_ID)
    .then(() => forceNativeViewSync())
    .catch((err) => toast.error('Reload failed', err instanceof Error ? err.message : String(err)))
}

function ViewerHeaderActions() {
  const { selectedUser } = useShell()
  const { apps } = useDashboard()
  const viewerCardUrl = useViewerCardUrl()
  if (!selectedUser) return null
  const login = selectedUser.userName
  if (viewerCardUrl && !apps.viewerCardSignedIn) {
    return (
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Open in default browser"
        title="Open in default browser"
        onClick={() => void window.stagehand.window.openExternal(viewerCardUrl)}
      >
        <IconExternalLink />
      </Button>
    )
  }
  if (viewerCardUrl) {
    const loading = apps.loadingAppId === VIEWER_CARD_VIEW_ID
    return (
      <>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Reload Viewer Card"
          title="Reload Viewer Card"
          onClick={reloadViewerCard}
        >
          <IconRefresh className={cn(loading && 'animate-spin')} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Pop out Viewer Card window"
          title="Pop out Viewer Card window"
          onClick={() => void window.stagehand.apps.popoutViewerCard(viewerCardUrl, `@${login}`)}
        >
          <IconPictureInPictureTop />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Open in default browser"
          title="Open in default browser"
          onClick={() => void window.stagehand.window.openExternal(viewerCardUrl)}
        >
          <IconExternalLink />
        </Button>
      </>
    )
  }
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label="Open Twitch profile"
      title={`twitch.tv/${login}`}
      onClick={() => void window.stagehand.window.openExternal(`https://twitch.tv/${login}`)}
    >
      <IconExternalLink />
    </Button>
  )
}

/** Context-aware right-side header controls for the active tab. */
function PanelActions({ panelId }: { panelId: DockPanelId }) {
  const appId = appIdOf(panelId)
  if (appId) return <AppPanelActions key={appId} appId={appId} />
  const channel = channelOfPanel(panelId)
  if (channel) return <ChannelChatHeaderActions channel={channel} />
  switch (panelId) {
    case 'activity':
      return <ActivityFeedActions />
    case 'controls':
      return <ControlsStatus />
    case 'chat':
      return <ChatHeaderActions />
    case 'viewer':
      return <ViewerHeaderActions />
    case 'player':
    case 'stats':
      // Player & Stats controls live in each panel's own top bar (channel / mute, viewers toggle / Customize).
      return null
    default:
      return <EmptyAppsHeaderActions />
  }
}

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

function ActivityBadge() {
  const { events } = useDashboard()
  const pending = React.useMemo(() => events.filter((e) => !e.acknowledged).length, [events])
  if (!pending) return null
  return <span className="text-[11px] font-normal text-[#ff8a80] tabular-nums">{pending}</span>
}

function DockTab({
  paneId,
  panelId,
  active,
  canClose,
  draggable,
  dragging
}: {
  paneId: string
  panelId: DockPanelId
  active: boolean
  canClose: boolean
  draggable: boolean
  dragging: boolean
}) {
  const { activateTab, closePanel, beginPanelDrag, isMainWindow } = useLayout()
  const { closeUserCard } = useShell()
  const { apps, plugins } = useDashboard()
  const label = usePanelLabel(panelId)
  const isApp = isAppPanel(panelId)
  const appId = appIdOf(panelId)
  const failed = appId != null && Boolean(apps.appErrors[appId])
  const pluginId = appId != null ? apps.apps.find((a) => a.id === appId)?.pluginId : undefined
  const pluginBadge = React.useMemo(() => {
    if (!pluginId) return ''
    const plugin = plugins.plugins.find((p) => p.id === pluginId)
    return plugin?.enabled ? (plugin.badge?.trim() ?? '') : ''
  }, [plugins.plugins, pluginId])

  const close = () => (panelId === 'viewer' ? closeUserCard() : closePanel(paneId, panelId))

  return (
    <div
      data-dock-tab
      // Middle-click anywhere on the tab closes it, browser-style. The mousedown
      // preventDefault suppresses Chromium's autoscroll cursor; the close itself
      // happens on auxclick (middle clicks never fire `click`, so the × button
      // can't double-close). Drag/activate stay primary-button only.
      onMouseDown={(e) => {
        if (e.button === 1 && canClose) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button !== 1 || !canClose) return
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      className={cn(
        'group relative flex h-full shrink-0 items-center gap-0.5 rounded-t-[6px] border-x border-t pr-1 pl-2.5 transition-colors select-none',
        active
          ? 'z-10 -mb-px border-border bg-background text-[#faf9f5]'
          : 'border-transparent text-muted-foreground hover:bg-[#1c1c1a] hover:text-foreground',
        dragging && 'opacity-40'
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        data-tooltip-title={label}
        data-tooltip-desc={failed ? 'Failed to load' : undefined}
        data-tooltip-hint={
          draggable ? (isMainWindow ? 'Drag to move or pop out' : 'Drag tab to snap into any window') : undefined
        }
        onPointerDown={(e) => draggable && beginPanelDrag(e, panelId, label)}
        onClick={() => !dragJustEnded() && activateTab(paneId, panelId)}
        className="relative inline-flex h-full min-w-0 items-center gap-1.5 font-display text-[13px] font-medium tracking-wide whitespace-nowrap outline-none focus-visible:text-foreground"
      >
        {isApp && <PanelIcon panelId={panelId} className={cn('shrink-0', !active && 'opacity-80')} />}
        <span className="max-w-[160px] truncate">{label}</span>
        {/* Healthy apps stay quiet; only a failure earns a mark. */}
        {failed && <span aria-hidden className="size-1.5 shrink-0 rounded-[1px] bg-destructive" />}
        {pluginBadge && (
          <span className="max-w-[12ch] truncate text-[11px] font-normal text-muted-foreground tabular-nums">
            {pluginBadge.length > 12 ? pluginBadge.slice(0, 12) : pluginBadge}
          </span>
        )}
        {panelId === 'activity' && (
          <span className={cn('contents', active && 'invisible')}>
            <ActivityBadge />
          </span>
        )}
      </button>
      {canClose ? (
        <button
          type="button"
          aria-label={`Close ${label}`}
          title={`Close ${label}`}
          onClick={close}
          className={cn(
            'ml-0.5 flex size-4 items-center justify-center rounded-[3px] text-muted-foreground/70 transition-[opacity,color,background] outline-none group-hover:opacity-100 hover:bg-[#262624] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring',
            active ? 'opacity-70' : 'opacity-0'
          )}
        >
          <IconX className="size-3" />
        </button>
      ) : (
        <span className="w-1.5" />
      )}
    </div>
  )
}

function ClosePaneButton({ paneId }: { paneId: string }) {
  const { closePane } = useLayout()
  return (
    <Button variant="ghost" size="icon-xs" aria-label="Close pane" title="Close pane" onClick={() => closePane(paneId)}>
      <IconX />
    </Button>
  )
}

function PaneHeader({ node }: { node: PaneNode }) {
  const { locked, paneCount } = useLayout()
  const draggingPanel = useDraggingPanelId()
  const canClose = !locked
  const empty = node.activeTab === null
  return (
    <header
      data-dock-header
      className="flex h-9 shrink-0 items-stretch gap-2 border-b border-border bg-[#131312] px-1.5 pt-1 select-none"
    >
      {node.tabs.length > 0 && (
        <div role="tablist" className="-mb-px flex min-w-0 items-stretch gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
          {node.tabs.map((tab) => (
            <DockTab
              key={tab}
              paneId={node.id}
              panelId={tab}
              active={tab === node.activeTab}
              canClose={canClose}
              draggable={!locked}
              dragging={draggingPanel === tab}
            />
          ))}
        </div>
      )}
      {empty && (
        // 11px inset lines the label up with a tab's label (border + left padding).
        <span className="flex items-center pb-1 pl-[11px] font-display text-[13px] tracking-wide text-muted-foreground/50">
          Empty
        </span>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 pb-1">
        {node.activeTab ? (
          <PanelActions panelId={node.activeTab} />
        ) : (
          !locked && paneCount > 1 && <ClosePaneButton paneId={node.id} />
        )}
      </div>
    </header>
  )
}

/* ------------------------------------------------------------------ */
/* Body                                                                */
/* ------------------------------------------------------------------ */

/**
 * Live Mode body of the viewer tab: the host rect the native Twitch popout
 * Viewer Card is positioned over. Its URL lifecycle is owned by ShellProvider;
 * this only attaches the view while the tab is visible, so switching tabs
 * merely detaches it and switching back is instant. The DOM underneath shows
 * through while loading, on error, or while a drag/dialog detaches native views.
 */
function ViewerCardView({
  userName,
  url,
  active,
  onClose
}: {
  userName: string
  url: string
  active: boolean
  onClose: () => void
}) {
  const { apps } = useDashboard()
  const { settingsOpen, addAppOpen, pluginsOpen } = useShell()
  const slotRef = React.useRef<HTMLDivElement>(null)
  const error = apps.appErrors[VIEWER_CARD_VIEW_ID]
  const loading = apps.loadingAppId === VIEWER_CARD_VIEW_ID
  // `undefined` (before first sync) counts as signed out.
  const signedIn = Boolean(apps.viewerCardSignedIn)
  const [signingIn, setSigningIn] = React.useState(false)

  // Only attach the native view once signed in, so a logged-out Twitch page
  // never paints over the sign-in prompt.
  React.useLayoutEffect(() => {
    const el = slotRef.current
    if (!active || !signedIn || !el) return
    return registerNativeSlot(VIEWER_CARD_VIEW_ID, el)
  }, [active, signedIn])

  const signIn = async () => {
    setSigningIn(true)
    try {
      await window.stagehand.apps.openTwitchWebLogin()
    } catch (err) {
      toast.error('Twitch sign-in failed', err instanceof Error ? err.message : String(err))
    } finally {
      setSigningIn(false)
    }
  }

  // Once an error clears (Reload), ask main to re-attach the view.
  const hadError = React.useRef(false)
  React.useEffect(() => {
    if (error) hadError.current = true
    else if (hadError.current) {
      hadError.current = false
      forceNativeViewSync()
    }
  }, [error])

  // Escape closes the tab while visible (same rules as <UserCard />). Keys typed
  // inside the native view itself never reach this window.
  React.useEffect(() => {
    if (!active || settingsOpen || addAppOpen || pluginsOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[data-slot="popover-content"]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, onClose, settingsOpen, addAppOpen, pluginsOpen])

  if (!active) return null
  if (!signedIn) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-background px-5 text-center">
        <IconBrandTwitch className="size-5 text-[#a970ff]" />
        <div className="space-y-1.5">
          <p className="text-[13px] font-medium text-foreground">Sign in to Twitch</p>
          <p className="max-w-[260px] text-[11.5px] leading-relaxed text-muted-foreground">
            Sign in once to view full chat history, mod actions, and mod comments for @{userName}.
          </p>
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <Button size="sm" disabled={signingIn} onClick={() => void signIn()}>
            {signingIn ? <IconLoader2 className="animate-spin" /> : <IconBrandTwitch />}
            Sign in to Twitch
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => void window.stagehand.window.openExternal(url)}
          >
            Open in browser
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div ref={slotRef} className="relative flex min-h-0 flex-1 flex-col bg-[#0b0b0b]">
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        {error ? (
          <>
            <IconAlertTriangle className="size-5 text-[#ff7a70]" />
            <div className="space-y-1">
              <p className="text-[12.5px] font-medium text-foreground">Viewer Card failed to load</p>
              <p className="max-w-xs text-[11.5px] break-words text-muted-foreground">{error}</p>
            </div>
            <Button size="sm" variant="outline" onClick={reloadViewerCard}>
              <IconRefresh />
              Retry
            </Button>
          </>
        ) : (
          <>
            <span className="text-[13px] font-medium text-muted-foreground">@{userName}</span>
            {loading && <IconLoader2 className="size-4 animate-spin text-muted-foreground/70" />}
          </>
        )}
      </div>
    </div>
  )
}

function ViewerContent({ active }: { active: boolean }) {
  const { selectedUser, closeUserCard } = useShell()
  const viewerCardUrl = useViewerCardUrl()
  if (!selectedUser) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 text-center text-[12px] text-muted-foreground">
        Click a name in Chat to inspect a viewer.
      </div>
    )
  }
  if (viewerCardUrl) {
    return (
      <ViewerCardView userName={selectedUser.userName} url={viewerCardUrl} active={active} onClose={closeUserCard} />
    )
  }
  return <UserCard key={selectedUser.userId} target={selectedUser} active={active} onClose={closeUserCard} />
}

function BuiltinContent({ panelId, active }: { panelId: DockPanelId; active: boolean }) {
  const channel = channelOfPanel(panelId)
  if (channel) return <ChannelChatPanel key={channel} channel={channel} />
  switch (panelId) {
    case 'viewer':
      return <ViewerContent active={active} />
    case 'activity':
      return <ActivityFeed embedded />
    case 'controls':
      return <StreamColumn embedded />
    case 'chat':
      return <ChatPanel />
    case 'player':
      return <TwitchPlayerPanel active={active} />
    case 'stats':
      return <StatsPanel />
    default:
      return <AppsLauncher />
  }
}

/**
 * Error boundary around one tab's body, so a render crash stays inside its pane.
 * Resets when the tab is re-activated. Context-driven label updates re-render
 * only this wrapper; `children` is a stable element so the body bails out.
 */
function PanelBoundary({
  panelId,
  active,
  children
}: {
  panelId: DockPanelId
  active: boolean
  children: React.ReactNode
}) {
  const label = usePanelLabel(panelId)
  return (
    <PaneErrorBoundary resetKey={`${panelId}:${active ? 'active' : 'idle'}`} label={label}>
      {children}
    </PaneErrorBoundary>
  )
}

/**
 * One tab's content. Memoized on stable props so splitter drags (which update
 * the layout tree every frame) never re-render chat, activity, etc.
 * Built-in panels stay mounted while inactive (keeps scroll / filters);
 * native app panels mount only while visible, so their view is detached.
 */
const PaneBody = React.memo(function PaneBody({
  paneId,
  panelId,
  active,
  closePanel
}: {
  paneId: string
  panelId: DockPanelId
  active: boolean
  closePanel: (paneId: string, panelId: DockPanelId) => void
}) {
  const appId = appIdOf(panelId)
  if (appId) {
    return active ? (
      <PanelBoundary panelId={panelId} active={active}>
        <AppPanelView appId={appId} onClose={() => closePanel(paneId, panelId)} />
      </PanelBoundary>
    ) : null
  }
  return (
    <div role="tabpanel" hidden={!active} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
      <PanelBoundary panelId={panelId} active={active}>
        <BuiltinContent panelId={panelId} active={active} />
      </PanelBoundary>
    </div>
  )
})

/* ------------------------------------------------------------------ */
/* Pane                                                                */
/* ------------------------------------------------------------------ */

function EmptyPaneBody() {
  const { isMainWindow } = useLayout()
  // Popout windows have no command palette: tabs arrive by drag only.
  if (!isMainWindow) {
    return (
      <div className="flex flex-1 items-center justify-center bg-background px-6 text-center text-[12px] text-muted-foreground/60 select-none">
        Drop a panel here
      </div>
    )
  }
  return (
    <div className="flex flex-1 flex-wrap items-center justify-center gap-x-1.5 gap-y-1 bg-background px-6 text-center text-[12px] text-muted-foreground/60 select-none">
      <span>Drop a panel here, or press</span>
      <button
        type="button"
        aria-label="Open command palette"
        onClick={openCommandPalette}
        className="rounded-[3px] border border-[#2a2a28] px-1 text-[10px] leading-[15px] whitespace-nowrap text-muted-foreground/80 transition-colors outline-none hover:border-[#3a3937] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        {COMMAND_PALETTE_SHORTCUT}
      </button>
    </div>
  )
}

/** Accessible name of a pane: its active tab's label, or "Empty pane". */
function usePaneLabel(node: PaneNode): string {
  const label = usePanelLabel(node.activeTab ?? 'apps-empty')
  return node.activeTab ? label : 'Empty pane'
}

export function DockPane({ node }: { node: PaneNode }) {
  const { closePanel } = useLayout()
  const paneLabel = usePaneLabel(node)

  return (
    <section
      data-dock-pane={node.id}
      aria-label={paneLabel}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background"
    >
      <PaneHeader node={node} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {node.tabs.length === 0 ? (
          <EmptyPaneBody />
        ) : (
          node.tabs.map((tab) => (
            <PaneBody key={tab} paneId={node.id} panelId={tab} active={tab === node.activeTab} closePanel={closePanel} />
          ))
        )}
      </div>
    </section>
  )
}
