import * as React from 'react'
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronUp,
  IconDeviceTv,
  IconExternalLink,
  IconMessage,
  IconRefresh,
  IconVolume,
  IconVolumeOff
} from '@tabler/icons-react'

import { TWITCH_PLAYER_VIEW_ID } from '@shared/constants'
import { cn } from '@/lib/utils'
import { channelChatPanelId } from '@/lib/layout-tree'
import { forceNativeViewSync, registerNativeSlot, scheduleNativeViewSync } from '@/lib/native-views'
import { readStorage, removeStorage, writeStorage } from '@/lib/storage'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { ChannelShelf } from '@/components/player/channel-shelf'
import {
  loginOf,
  normalizeLogin,
  STALE_MS,
  useFollowedDirectory,
  type RailItem
} from '@/components/player/use-followed-channels'

const CHANNEL_KEY = 'stagehand.player.channel'
const SYNC_CHAT_KEY = 'stagehand.player.syncChat'
const MUTED_KEY = 'stagehand.player.muted'

function readBool(key: string, fallback: boolean): boolean {
  const v = readStorage(key)
  return v === null ? fallback : v === '1' || v === 'true'
}

function usePersistedBool(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const [value, setValue] = React.useState(() => readBool(key, fallback))
  const set = React.useCallback(
    (next: boolean) => {
      setValue(next)
      writeStorage(key, next ? '1' : '0')
    },
    [key]
  )
  return [value, set]
}

/**
 * Built-in Twitch Player dock panel: a header bar, an inline collapsible
 * channel shelf (search + avatar rail), and the host rect the native player
 * view is positioned over. The shelf sits in normal flex flow, so opening it
 * just shrinks the host — the stream keeps playing underneath.
 */
export function TwitchPlayerPanel({ active }: { active: boolean }) {
  const { ready, auth, apps, streamInfo } = useDashboard()
  const { openSettings } = useShell()
  const { openPanel } = useLayout()
  const { directory, loading: dirLoading, error: dirError, refresh } = useFollowedDirectory()

  const [channel, setChannelState] = React.useState<string | null>(() => normalizeLogin(readStorage(CHANNEL_KEY)))
  const [syncChat, setSyncChat] = usePersistedBool(SYNC_CHAT_KEY, true)
  const [muted, setMuted] = usePersistedBool(MUTED_KEY, false)
  const [shelfOpen, setShelfOpen] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const hostRef = React.useRef<HTMLDivElement>(null)
  const toggleRef = React.useRef<HTMLButtonElement>(null)
  const shelfId = React.useId()

  const channels = React.useMemo(() => directory?.channels ?? [], [directory])

  const ownLogin = auth.status === 'connected' ? (auth.broadcaster?.login?.toLowerCase() ?? null) : null
  const watchLogin = normalizeLogin(auth.watchChannel)
  // Primary Chat follows your own channel when signed in, else the watch channel.
  const primaryLogin = normalizeLogin(auth.broadcaster?.login) ?? watchLogin
  const primaryKind: 'own' | 'watch' | null = ownLogin ? 'own' : watchLogin ? 'watch' : null
  const primaryRailLogin = ownLogin ?? watchLogin
  const primaryEntry = primaryRailLogin ? channels.find((c) => loginOf(c) === primaryRailLogin) : undefined
  const primaryLive = streamInfo.isLive || Boolean(primaryEntry?.isLive)

  const primary: RailItem | null =
    primaryRailLogin && primaryKind
      ? {
          login: primaryRailLogin,
          name:
            primaryEntry?.broadcasterName ||
            (primaryKind === 'own' ? auth.broadcaster?.displayName : undefined) ||
            primaryRailLogin,
          avatar: (primaryKind === 'own' ? auth.broadcaster?.profileImageUrl : undefined) ?? primaryEntry?.profileImageUrl,
          live: primaryLive,
          subscribed: Boolean(primaryEntry?.isSubscribed),
          viewers: primaryLive
            ? primaryEntry?.isLive
              ? primaryEntry.viewerCount
              : streamInfo.viewerCount
            : undefined,
          category: primaryLive
            ? (primaryEntry?.isLive ? primaryEntry.categoryName : streamInfo.categoryName) || undefined
            : undefined,
          title: primaryLive ? (primaryEntry?.isLive ? primaryEntry.title : streamInfo.title) || undefined : undefined,
          primary: primaryKind
        }
      : null

  const setChannel = React.useCallback((login: string | null) => {
    setChannelState(login)
    if (login === null) removeStorage(CHANNEL_KEY)
    else writeStorage(CHANNEL_KEY, login)
  }, [])

  const openChatFor = React.useCallback(
    (login: string) => {
      if (primaryLogin && login === primaryLogin) openPanel('chat')
      else openPanel(channelChatPanelId(login))
    },
    [primaryLogin, openPanel]
  )

  /** Switches the stream; with Sync chat on, also opens / focuses that streamer's chat. */
  const selectChannel = React.useCallback(
    (raw: string) => {
      const login = normalizeLogin(raw)
      if (!login) {
        toast.error('Invalid channel', 'Enter a valid Twitch username.')
        return
      }
      setChannel(login)
      setShelfOpen(false)
      if (syncChat) openChatFor(login)
    },
    [setChannel, syncChat, openChatFor]
  )

  // First open with nothing saved: tune into your own (or the watched) channel.
  const autoPicked = React.useRef(channel !== null)
  React.useEffect(() => {
    if (autoPicked.current || !ready || auth.status === 'connecting') return
    autoPicked.current = true
    const pick = ownLogin ?? watchLogin
    if (pick) setChannel(pick)
  }, [ready, auth.status, ownLogin, watchLogin, setChannel])

  // Point the native player at the active channel (main dedupes an unchanged URL).
  React.useEffect(() => {
    if (!channel) return
    let cancelled = false
    setLoadError(null)
    void window.stagehand.apps
      .loadPlayer(channel)
      .then((res) => {
        if (!cancelled && !res.ok) setLoadError(res.error ?? 'Could not load the player')
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [channel])

  React.useEffect(() => {
    void window.stagehand.apps.setPlayerMuted(muted).catch(() => {})
  }, [muted])

  const showShelf = shelfOpen || !channel

  // The shelf lives in normal flow above the host, so toggling it only resizes
  // the host; the ResizeObserver behind registerNativeSlot moves the native view.
  React.useLayoutEffect(() => {
    const el = hostRef.current
    if (!active || !channel || !el) return
    return registerNativeSlot(TWITCH_PLAYER_VIEW_ID, el)
  }, [active, channel])
  React.useLayoutEffect(() => {
    if (active && channel) scheduleNativeViewSync()
  }, [active, channel, showShelf])

  const viewError = apps.appErrors[TWITCH_PLAYER_VIEW_ID]
  const viewLoading = apps.loadingAppId === TWITCH_PLAYER_VIEW_ID
  // Once an error clears (Retry), ask main to re-attach the view.
  const hadError = React.useRef(false)
  React.useEffect(() => {
    if (viewError) hadError.current = true
    else if (hadError.current) {
      hadError.current = false
      forceNativeViewSync()
    }
  }, [viewError])

  const reload = React.useCallback(() => {
    if (!channel) return
    setLoadError(null)
    void window.stagehand.apps
      .reloadPlayer()
      .then(() => window.stagehand.apps.loadPlayer(channel))
      .then(() => forceNativeViewSync())
      .catch((err: unknown) => toast.error('Reload failed', err instanceof Error ? err.message : String(err)))
  }, [channel])

  const openShelf = React.useCallback(() => {
    setShelfOpen(true)
    if (!directory || Date.now() - directory.fetchedAt > STALE_MS) void refresh(false)
  }, [directory, refresh])

  const closeShelf = React.useCallback(() => {
    setShelfOpen(false)
    toggleRef.current?.focus({ preventScroll: true })
  }, [])

  const activeInfo = channel ? channels.find((c) => loginOf(c) === channel) : undefined
  const isPrimaryActive = channel !== null && primary?.login === channel
  const activeLive = isPrimaryActive ? primaryLive : Boolean(activeInfo?.isLive)
  const activeLabel = activeInfo?.broadcasterName ?? (isPrimaryActive ? primary?.name : undefined) ?? channel

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0a0a0a]">
      <div className="flex h-[38px] shrink-0 items-center gap-1 border-b border-[#1f1f1e] bg-[#0c0c0b] pr-1.5 pl-1 select-none">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={showShelf}
          aria-controls={showShelf ? shelfId : undefined}
          aria-label={channel ? `Switch channel (playing #${channel})` : 'Choose a channel'}
          disabled={!channel}
          onClick={() => (shelfOpen ? setShelfOpen(false) : openShelf())}
          className={cn(
            'flex h-7 min-w-0 items-center gap-2 rounded-[5px] px-2 text-left transition-colors outline-none',
            'hover:bg-[#1a1a19] focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none',
            showShelf && channel && 'bg-[#1a1a19]'
          )}
        >
          {channel ? (
            <>
              <span
                aria-hidden
                className={cn('size-1.5 shrink-0 rounded-full', activeLive ? 'bg-[#ff4d4d]' : 'bg-muted-foreground/35')}
              />
              <span className="min-w-0 truncate font-display text-[13px] font-medium tracking-wide text-foreground">
                {activeLabel && activeLabel.toLowerCase() !== channel ? activeLabel : `#${channel}`}
              </span>
              {showShelf ? (
                <IconChevronUp className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <IconChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              )}
            </>
          ) : (
            <span className="font-display text-[13px] tracking-wide text-muted-foreground">Choose a channel</span>
          )}
        </button>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {channel && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Open #${channel} chat`}
              data-tooltip-title={`Open #${channel} chat`}
              onClick={() => openChatFor(channel)}
            >
              <IconMessage />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={muted ? 'Unmute' : 'Mute'}
            aria-pressed={muted}
            data-tooltip-title={muted ? 'Unmute' : 'Mute'}
            onClick={() => setMuted(!muted)}
            className={cn(muted && 'text-[#ff8a80] hover:text-[#ff8a80]')}
          >
            {muted ? <IconVolumeOff /> : <IconVolume />}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Reload player"
            data-tooltip-title="Reload player"
            disabled={!channel}
            onClick={reload}
          >
            <IconRefresh className={cn(viewLoading && 'animate-spin')} />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Open on Twitch"
            data-tooltip-title="Open on Twitch"
            disabled={!channel}
            onClick={() => channel && void window.stagehand.window.openExternal(`https://www.twitch.tv/${channel}`)}
          >
            <IconExternalLink />
          </Button>
        </div>
      </div>

      {showShelf && (
        <ChannelShelf
          id={shelfId}
          active={active}
          activeChannel={channel}
          primary={primary}
          directory={directory}
          loading={dirLoading}
          error={dirError}
          signedIn={auth.mode === 'demo' || (auth.status === 'connected' && Boolean(auth.broadcaster))}
          syncChat={syncChat}
          onSyncChatChange={setSyncChat}
          onRefresh={() => void refresh(true)}
          onSelect={selectChannel}
          onOpenChat={openChatFor}
          onOpenSettings={openSettings}
          onClose={channel ? closeShelf : undefined}
        />
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {channel ? (
          <div ref={hostRef} className="relative min-h-0 flex-1 bg-[#0a0a0a]">
            <PlayerPlaceholder
              channel={channel}
              loading={viewLoading}
              error={loadError ?? viewError ?? null}
              onRetry={reload}
              onSwitch={openShelf}
            />
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center select-none">
            <IconDeviceTv className="size-5 text-foreground/30" />
            <div className="space-y-1">
              <p className="text-[12.5px] font-medium text-foreground/85">Nothing playing</p>
              <p className="max-w-[260px] text-[11.5px] leading-[1.5] text-muted-foreground">
                Pick a channel above, or search any live channel on Twitch.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function PlayerPlaceholder({
  channel,
  loading,
  error,
  onRetry,
  onSwitch
}: {
  channel: string
  loading: boolean
  error: string | null
  onRetry: () => void
  onSwitch: () => void
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center select-none">
      {error ? (
        <>
          <IconAlertTriangle className="size-5 text-[#ff7a70]" />
          <div className="space-y-1">
            <p className="text-[12.5px] font-medium text-foreground">#{channel} failed to load</p>
            <p className="max-w-xs text-[11.5px] break-words text-muted-foreground">{error}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={onRetry}>
              <IconRefresh />
              Retry
            </Button>
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={onSwitch}>
              Switch channel
            </Button>
          </div>
        </>
      ) : (
        <>
          <IconDeviceTv className="size-5 text-foreground/40" />
          <span className="flex items-center gap-2 text-[12px] text-muted-foreground">
            {loading && <Spinner className="size-3.5" />}
            {loading ? `Loading #${channel}…` : `#${channel}`}
          </span>
        </>
      )}
    </div>
  )
}
