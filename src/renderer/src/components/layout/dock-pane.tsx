import { ObsPanel, ObsSettingsButton } from '@/components/stream/obs-panel'
import * as React from 'react'
import {
  IconAlertCircle,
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
import { useDashboard } from '@/state/dashboard'
import { dragJustEnded, useDraggingPanelId, useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { EmptyState } from '@/components/ui/empty-state'
import { ScrollThumb } from '@/components/ui/scroll-pane'
import { UserCard } from '@/components/chat/user-card'
import {
  ChannelChatHeaderActions,
  ChannelChatPanel,
  ChatHeaderActions,
  ChatPanel
} from '@/components/chat/chat-panel'
import { ChannelTabDot } from '@/components/chat/chat-header-controls'
import { ActivityFeed, ActivityFeedActions } from '@/components/events/activity-feed'
import { ControlsStatus, StreamColumn } from '@/components/stream/stream-column'
import { AppPanelActions, AppPanelView, AppsLauncher } from '@/components/slot/app-slot'
import { PanelIcon, useChatTabChannel, usePanelLabel } from '@/components/layout/panel-info'
import { TwitchPlayerPanel } from '@/components/player/twitch-player-panel'
import { StatsHeaderActions, StatsPanel } from '@/components/stream/stats-panel'
import { WorkspaceStart } from '@/components/layout/workspace-start'
import { PaneErrorBoundary } from '@/components/layout/pane-error-boundary'
import { COMMAND_PALETTE_SHORTCUT, openCommandPalette } from '@/components/dialogs/command-palette'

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
    case 'obs': case 'obs-scenes': case 'obs-audio': case 'obs-outputs':
      return <ObsSettingsButton />
    case 'stats':
      return <StatsHeaderActions />
    case 'player':
      // Channel, mute and reload live in the player's own bar, next to the channel they act on.
      return null
    default:
      return <EmptyAppsHeaderActions />
  }
}

function ActivityBadge() {
  const { events } = useDashboard()
  const pending = React.useMemo(() => events.filter((e) => !e.acknowledged).length, [events])
  if (!pending) return null
  return <span className="min-w-4 rounded-[4px] bg-strong px-1 text-center text-2xs leading-4 font-semibold text-foreground tabular-nums">{pending} new</span>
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
  const panelLabel = usePanelLabel(panelId)
  const chatChannel = useChatTabChannel()
  const label = panelId === 'chat' && chatChannel ? `#${chatChannel}` : panelLabel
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
  const tabRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    // Not scrollIntoView: that also moves where the next Tab press starts from.
    const tab = tabRef.current
    const strip = tab?.parentElement
    if (!active || !tab || !strip) return
    const t = tab.getBoundingClientRect()
    const s = strip.getBoundingClientRect()
    if (t.left < s.left) strip.scrollLeft -= s.left - t.left
    else if (t.right > s.right) strip.scrollLeft += t.right - s.right
  }, [active])

  return (
    <div
      ref={tabRef}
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
        'group relative flex h-full min-w-[64px] shrink items-center rounded-t-[6px] border-x border-t pr-0.5 pl-2.5 transition-colors select-none',
        active
          ? 'z-10 -mb-px shrink-0 border-border bg-background text-foreground'
          : 'border-transparent text-muted-foreground hover:bg-raised hover:text-foreground',
        dragging && 'opacity-40'
      )}
    >
      <button
        type="button"
        role="tab"
        id={`tab:${paneId}:${panelId}`}
        aria-selected={active}
        aria-keyshortcuts={canClose ? 'Delete Control+W' : undefined}
        tabIndex={active ? 0 : -1}
        data-tooltip-focus="off"
        data-tooltip-title={label}
        data-tooltip-desc={failed ? 'Failed to load' : undefined}
        data-tooltip-hint={
          draggable ? (isMainWindow ? 'Drag to move or pop out' : 'Drag tab to snap into any window') : undefined
        }
        onPointerDown={(e) => draggable && beginPanelDrag(e, panelId, label)}
        onClick={() => !dragJustEnded() && activateTab(paneId, panelId)}
        className="relative inline-flex h-full min-w-0 items-center gap-1.5 rounded-[4px] text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset"
      >
        {isApp && <PanelIcon panelId={panelId} className={cn('shrink-0', !active && 'opacity-80')} />}
        {active && label.startsWith('#') && <ChannelTabDot channel={channelOfPanel(panelId)} />}
        <span className="max-w-[160px] truncate">
          {/* A tight header needs the room for the names themselves. */}
          {label.startsWith('#') ? <><span className="sr-only @[380px]/pane:not-sr-only">#</span>{label.slice(1)}</> : label}
        </span>
        {/* Healthy apps stay quiet; only a failure earns a mark. */}
        {failed && <span aria-hidden className="size-1.5 shrink-0 rounded-[1px] bg-destructive" />}
        {pluginBadge && (
          <span className="max-w-[12ch] truncate text-xs font-normal text-muted-foreground tabular-nums">
            {pluginBadge.length > 12 ? pluginBadge.slice(0, 12) : pluginBadge}
          </span>
        )}
        {panelId === 'activity' && (
          <ActivityBadge />
        )}
      </button>
      {canClose ? (
        <button
          type="button"
          data-tab-close
          // One tab stop per strip: from the keyboard, Delete or Ctrl+W closes the focused tab.
          tabIndex={-1}
          aria-label={`Close ${label}`}
          title={`Close ${label} (Delete)`}
          onClick={close}
          className={cn(
            'flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-[opacity,color,background] outline-none group-hover:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/80',
            // A tight strip takes this room before it cuts a name.
            active ? 'shrink-0 opacity-100' : 'min-w-0 shrink-[999] overflow-hidden opacity-0'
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

/** Arrow keys, Home and End move between a strip's tabs; Delete or Ctrl+W closes the focused one. */
function onTabStripKeyDown(e: React.KeyboardEvent<HTMLElement>) {
  const strip = e.currentTarget
  const tab = (e.target as HTMLElement).closest<HTMLElement>('[role="tab"]')
  if (!tab) return
  if (e.key === 'Delete' || ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w')) {
    const close = tab.parentElement?.querySelector<HTMLElement>('[data-tab-close]')
    e.preventDefault()
    if (!close || e.repeat) return
    close.click()
    // Keep the keyboard in this strip, on the tab that took over.
    requestAnimationFrame(() => strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus())
    return
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
  const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')]
  const at = tabs.indexOf(tab)
  const next =
    e.key === 'ArrowRight' ? (at + 1) % tabs.length
    : e.key === 'ArrowLeft' ? (at + tabs.length - 1) % tabs.length
    : e.key === 'Home' ? 0
    : e.key === 'End' ? tabs.length - 1
    : -1
  if (next < 0) return
  e.preventDefault()
  tabs[next].focus()
  tabs[next].click()
}

function PaneHeader({ node }: { node: PaneNode }) {
  const stripRef = React.useRef<HTMLDivElement>(null)
  const label = usePaneLabel(node)
  const { locked, paneCount } = useLayout()
  const draggingPanel = useDraggingPanelId()
  const canClose = !locked
  const empty = node.activeTab === null
  return (
    <header
      data-dock-header
      className="@container/pane flex h-9 shrink-0 items-stretch border-b border-border bg-panel px-1.5 pt-1 select-none"
    >
      {node.tabs.length > 0 && (
        // Tabs give way first (shrink, then scroll); the actions never move over them.
        <div className="relative -mb-px flex min-w-0 flex-1">
          <div
            ref={stripRef}
            role="tablist"
            aria-label={`${label} pane tabs`}
            onKeyDown={onTabStripKeyDown}
            className="no-scrollbar flex min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto overflow-y-hidden"
          >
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
          <ScrollThumb box={stripRef} axis="x" className="-top-1 bottom-auto h-1.5" />
        </div>
      )}
      {empty && (
        // 11px inset lines the label up with a tab's label (border + left padding).
        <span className="flex items-center pb-1 pl-[11px] text-sm text-muted-foreground">
          Empty
        </span>
      )}
      {/* A tight header spends the gap on tab names. */}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 pb-1 @[380px]/pane:pl-3">
        {node.activeTab ? (
          <PanelActions panelId={node.activeTab} />
        ) : (
          !locked && paneCount > 1 && <ClosePaneButton paneId={node.id} />
        )}
      </div>
    </header>
  )
}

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
      <EmptyState
        icon={<IconBrandTwitch />}
        title="Sign in to twitch.tv"
        description={`Sign in once to view full chat history, mod actions and mod comments for @${userName}.`}
        actions={
          <>
            <Button size="sm" variant="outline" disabled={signingIn} onClick={() => void signIn()}>
              {signingIn ? <IconLoader2 className="animate-spin" /> : <IconBrandTwitch />}
              Sign in to twitch.tv
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void window.stagehand.window.openExternal(url)}>
              Open in browser
            </Button>
          </>
        }
      />
    )
  }
  return (
    <div ref={slotRef} className="relative flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        {error ? (
          <>
            <IconAlertCircle className="size-5 text-danger" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">Viewer Card failed to load</p>
              <p className="max-w-xs text-xs break-words text-muted-foreground">{error}</p>
            </div>
            <Button size="sm" variant="outline" onClick={reloadViewerCard}>
              <IconRefresh />
              Retry
            </Button>
          </>
        ) : (
          <>
            <span className="text-sm font-medium text-muted-foreground">@{userName}</span>
            {loading && <IconLoader2 className="size-4 animate-spin text-muted-foreground/80" />}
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
      <EmptyState
        icon={<PanelIcon panelId="viewer" />}
        title="No viewer selected"
        description="Click a name in chat to see their history and moderation options."
      />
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
    case 'obs': case 'obs-scenes': case 'obs-audio': case 'obs-outputs':
      return <ObsPanel panelId={panelId} />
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
    <div role="tabpanel" aria-labelledby={`tab:${paneId}:${panelId}`} hidden={!active} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
      <PanelBoundary panelId={panelId} active={active}>
        <BuiltinContent panelId={panelId} active={active} />
      </PanelBoundary>
    </div>
  )
})

function EmptyPaneBody() {
  const { isMainWindow } = useLayout()
  // Popout windows have no command palette: tabs arrive by drag only.
  if (!isMainWindow) {
    return <EmptyState title="Empty pane" description="Drag a tab here from any Stagehand window." />
  }
  return (
    <EmptyState
      title="Empty pane"
      description="Drag a panel here from the sidebar, or search for one."
      actions={
        <Button size="sm" variant="outline" aria-label="Open command palette" onClick={openCommandPalette}>
          Open a panel
          <Kbd keys={COMMAND_PALETTE_SHORTCUT} />
        </Button>
      }
    />
  )
}

function usePaneLabel(node: PaneNode): string {
  const label = usePanelLabel(node.activeTab ?? 'apps-empty')
  return node.activeTab ? label : 'Empty pane'
}

export function DockPane({ node }: { node: PaneNode }) {
  const { closePanel, paneCount, isMainWindow } = useLayout()
  const blank = isMainWindow && paneCount === 1 && !node.tabs.length
  const paneLabel = usePaneLabel(node)

  return (
    <section
      data-dock-pane={node.id}
      aria-label={paneLabel}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background"
    >
      {!blank && <PaneHeader node={node} />}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {node.tabs.length === 0 ? (
          blank ? (
            <WorkspaceStart />
          ) : <EmptyPaneBody />
        ) : (
          node.tabs.map((tab) => (
            <PaneBody key={tab} paneId={node.id} panelId={tab} active={tab === node.activeTab} closePanel={closePanel} />
          ))
        )}
      </div>
    </section>
  )
}
