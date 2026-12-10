import * as React from 'react'
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronUp,
  IconDeviceTv,
  IconExternalLink,
  IconMessage,
  IconMessageOff,
  IconPlayerPlayFilled,
  IconRefresh,
  IconSearch,
  IconVolume,
  IconVolumeOff,
  IconX
} from '@tabler/icons-react'

import { TWITCH_PLAYER_VIEW_ID } from '@shared/constants'
import type { TwitchFollowedChannel, TwitchFollowedDirectory } from '@shared/types'
import { cn } from '@/lib/utils'
import { channelChatPanelId } from '@/lib/layout-tree'
import { forceNativeViewSync, registerNativeSlot, scheduleNativeViewSync } from '@/lib/native-views'
import { toast } from '@/lib/toast'
import { useDashboard, useShell } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

const CHANNEL_KEY = 'stagehand.player.channel'
const SYNC_CHAT_KEY = 'stagehand.player.syncChat'
const MUTED_KEY = 'stagehand.player.muted'

/** Re-fetch the directory on shelf open when the last fetch is older than this. */
const STALE_MS = 60_000
/** Quiet background refresh while the panel is mounted. */
const POLL_MS = 90_000
/** Debounce for the Twitch-wide live channel search. */
const SEARCH_DEBOUNCE_MS = 250

const LOGIN_RE = /^[a-z0-9_]{1,25}$/
const EXPLICIT_LOGIN_RE = /^(?:[@#]|(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/)/i

/** `#TheRsGuy`, `@thersguy`, `twitch.tv/thersguy` → `thersguy`; `null` when not a valid login. */
function normalizeLogin(raw: string | null | undefined): string | null {
  if (!raw) return null
  let v = raw.trim().toLowerCase()
  const url = /^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/([^/?#\s]+)/.exec(v)
  if (url) v = url[1]
  v = v.replace(/^[@#]/, '')
  return LOGIN_RE.test(v) ? v : null
}

function readString(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeString(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // ignore storage failures
  }
}

function readBool(key: string, fallback: boolean): boolean {
  const v = readString(key)
  return v === null ? fallback : v === '1' || v === 'true'
}

function usePersistedBool(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const [value, setValue] = React.useState(() => readBool(key, fallback))
  const set = React.useCallback(
    (next: boolean) => {
      setValue(next)
      writeString(key, next ? '1' : '0')
    },
    [key]
  )
  return [value, set]
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

const viewerFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

function formatViewers(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return ''
  return viewerFormatter.format(n).toLowerCase()
}

function byViewers(a: TwitchFollowedChannel, b: TwitchFollowedChannel): number {
  return (b.viewerCount ?? 0) - (a.viewerCount ?? 0)
}

function byName(a: TwitchFollowedChannel, b: TwitchFollowedChannel): number {
  return a.broadcasterName.localeCompare(b.broadcasterName, undefined, { sensitivity: 'base' })
}

/** Subs first, then by viewers (live) / name (offline). */
function bySubThen(tiebreak: (a: TwitchFollowedChannel, b: TwitchFollowedChannel) => number) {
  return (a: TwitchFollowedChannel, b: TwitchFollowedChannel) =>
    Number(b.isSubscribed) - Number(a.isSubscribed) || tiebreak(a, b)
}

function matches(c: TwitchFollowedChannel, q: string): boolean {
  if (!q) return true
  return [c.broadcasterLogin, c.broadcasterName, c.categoryName ?? '', c.title ?? ''].some((s) =>
    s.toLowerCase().includes(q)
  )
}

const loginOf = (c: TwitchFollowedChannel): string => c.broadcasterLogin.toLowerCase()

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

function useFollowedDirectory() {
  const { auth } = useDashboard()
  const [directory, setDirectory] = React.useState<TwitchFollowedDirectory | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const seq = React.useRef(0)

  const refresh = React.useCallback(async (force = false) => {
    const api = window.stagehand.twitch
    if (typeof api.getFollowedChannels !== 'function') return
    const id = ++seq.current
    setLoading(true)
    try {
      const res = await api.getFollowedChannels(force)
      if (id !== seq.current) return
      if (res.ok && res.data) {
        setDirectory(res.data)
        setError(null)
      } else {
        setError(res.error ?? 'Could not load followed channels')
      }
    } catch (err) {
      if (id === seq.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, [])

  // On mount, and whenever the signed-in account / mode changes.
  React.useEffect(() => {
    void refresh(false)
  }, [refresh, auth.status, auth.mode, auth.broadcaster?.id])

  React.useEffect(() => {
    const timer = setInterval(() => void refresh(false), POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  return { directory, loading, error, refresh }
}

/**
 * Debounced Twitch-wide live channel search. While a new query is in flight the
 * previous results stay visible when they still literally match, so the rail
 * doesn't flicker on every keystroke.
 */
function useLiveSearch(term: string) {
  const supported = typeof window.stagehand.twitch.searchChannels === 'function'
  const enabled = supported && term.length >= 2
  const [state, setState] = React.useState<{ term: string; results: TwitchFollowedChannel[] } | null>(null)

  React.useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const timer = setTimeout(() => {
      window.stagehand.twitch
        .searchChannels(term, true)
        .then((res) => {
          if (!cancelled) setState({ term, results: Array.isArray(res) ? res : [] })
        })
        .catch(() => {
          if (!cancelled) setState({ term, results: [] })
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [term, enabled])

  if (!enabled || !state) return { results: [] as TwitchFollowedChannel[], searching: enabled }
  if (state.term === term) return { results: state.results, searching: false }
  const stale = state.results.filter(
    (c) => c.broadcasterLogin.toLowerCase().includes(term) || c.broadcasterName.toLowerCase().includes(term)
  )
  return { results: stale, searching: true }
}

/* ------------------------------------------------------------------ */
/* Rail model                                                          */
/* ------------------------------------------------------------------ */

interface RailItem {
  login: string
  name: string
  avatar?: string
  live: boolean
  subscribed: boolean
  giftSub?: boolean
  viewers?: number
  category?: string
  title?: string
  /** Your own (or the configured watch) channel. */
  primary?: 'own' | 'watch'
  /** Came from the Twitch-wide search (no viewer count / title). */
  discovered?: boolean
  /** Synthetic "Watch #login" chip for a typed login not in any result. */
  tuneIn?: boolean
}

function toItem(c: TwitchFollowedChannel, discovered = false): RailItem {
  return {
    login: loginOf(c),
    name: c.broadcasterName || c.broadcasterLogin,
    avatar: c.profileImageUrl,
    live: c.isLive,
    subscribed: c.isSubscribed,
    giftSub: c.isGiftSub,
    viewers: c.isLive ? c.viewerCount : undefined,
    category: c.isLive ? c.categoryName || undefined : undefined,
    title: c.isLive ? c.title || undefined : undefined,
    discovered
  }
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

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

  const [channel, setChannelState] = React.useState<string | null>(() => normalizeLogin(readString(CHANNEL_KEY)))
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
    writeString(CHANNEL_KEY, login)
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

  const liveCount = channels.filter((c) => c.isLive).length
  const activeInfo = channel ? channels.find((c) => loginOf(c) === channel) : undefined
  const isPrimaryActive = channel !== null && primary?.login === channel
  const activeLive = isPrimaryActive ? primaryLive : Boolean(activeInfo?.isLive)
  const activeCategory = activeInfo?.isLive
    ? activeInfo.categoryName
    : isPrimaryActive && streamInfo.isLive
      ? streamInfo.categoryName
      : undefined
  const activeViewers = activeInfo?.isLive
    ? activeInfo.viewerCount
    : isPrimaryActive && streamInfo.isLive
      ? streamInfo.viewerCount
      : undefined
  const activeLabel = activeInfo?.broadcasterName ?? (isPrimaryActive ? primary?.name : undefined) ?? channel

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0a0a0a]">
      <div className="@container flex h-[38px] shrink-0 items-center gap-1 border-b border-[#1f1f1e] bg-[#0c0c0b] pr-1.5 pl-1 select-none">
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
              {activeLive && (activeCategory || activeViewers !== undefined) && (
                <span className="hidden min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground @[440px]:flex">
                  {activeCategory && <span className="max-w-[18ch] truncate">{activeCategory}</span>}
                  {activeCategory && activeViewers !== undefined && <span aria-hidden>·</span>}
                  {activeViewers !== undefined && <span className="tabular-nums">{formatViewers(activeViewers)}</span>}
                </span>
              )}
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
        {!showShelf && liveCount > 0 && (
          <button
            type="button"
            onClick={openShelf}
            data-tooltip-title={`${liveCount} followed channel${liveCount === 1 ? '' : 's'} live`}
            data-tooltip-hint="Click to browse"
            className="hidden h-5 shrink-0 items-center gap-1.5 rounded-[4px] px-1.5 text-[11px] text-muted-foreground tabular-nums transition-colors outline-none hover:bg-[#1a1a19] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring @[340px]:flex"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-[#ff4d4d]/80" />
            {liveCount} live
          </button>
        )}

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

/* ------------------------------------------------------------------ */
/* Placeholder under the native view                                   */
/* ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ */
/* Channel shelf                                                       */
/* ------------------------------------------------------------------ */

interface ShelfNotice {
  label: string
  desc: string
  action: () => void
  tone: 'warn' | 'quiet'
}

function ChannelShelf({
  id,
  active,
  activeChannel,
  primary,
  directory,
  loading,
  error,
  signedIn,
  syncChat,
  onSyncChatChange,
  onRefresh,
  onSelect,
  onOpenChat,
  onOpenSettings,
  onClose
}: {
  id: string
  active: boolean
  activeChannel: string | null
  primary: RailItem | null
  directory: TwitchFollowedDirectory | null
  loading: boolean
  error: string | null
  signedIn: boolean
  syncChat: boolean
  onSyncChatChange: (v: boolean) => void
  onRefresh: () => void
  onSelect: (login: string) => void
  onOpenChat: (login: string) => void
  onOpenSettings: () => void
  onClose?: () => void
}) {
  const [query, setQuery] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  const railRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (active) inputRef.current?.focus({ preventScroll: true })
  }, [active])

  // A pasted URL / @login / #login searches by that login; plain text searches as typed.
  const raw = query.trim()
  const typedLogin = normalizeLogin(raw)
  const explicit = typedLogin !== null && EXPLICIT_LOGIN_RE.test(raw)
  const term = explicit && typedLogin ? typedLogin : raw.toLowerCase()
  const loginTerm = LOGIN_RE.test(term) ? term : null
  const { results: remote, searching } = useLiveSearch(term)

  const channels = React.useMemo(() => directory?.channels ?? [], [directory])

  const groups = React.useMemo<RailItem[][]>(() => {
    const follows = channels.filter((c) => loginOf(c) !== primary?.login)

    if (!term) {
      return [
        primary ? [primary] : [],
        follows.filter((c) => c.isLive && c.isSubscribed).sort(byViewers).map((c) => toItem(c)),
        follows.filter((c) => c.isLive && !c.isSubscribed).sort(byViewers).map((c) => toItem(c)),
        follows.filter((c) => !c.isLive).sort(bySubThen(byName)).map((c) => toItem(c))
      ]
    }

    const followByLogin = new Map(channels.map((c) => [loginOf(c), c]))
    const primaryMatch =
      primary !== null && (primary.login.includes(term) || primary.name.toLowerCase().includes(term))
    const matched = follows.filter((c) => matches(c, term))
    const matchedLogins = new Set(matched.map(loginOf))
    // Twitch's search is fuzzy: a follow it surfaces that the local filter missed still counts as a follow.
    for (const r of remote) {
      const f = followByLogin.get(loginOf(r))
      if (f && !matchedLogins.has(loginOf(f)) && loginOf(f) !== primary?.login) {
        matched.push(f)
        matchedLogins.add(loginOf(f))
      }
    }
    const seen = new Set<string>([...followByLogin.keys(), ...(primary ? [primary.login] : [])])
    const discovered: RailItem[] = []
    for (const r of remote) {
      const login = loginOf(r)
      if (seen.has(login)) continue
      seen.add(login)
      discovered.push(toItem(r, true))
    }

    const live = [
      ...(primaryMatch && primary?.live ? [primary] : []),
      ...matched.filter((c) => c.isLive).sort(bySubThen(byViewers)).map((c) => toItem(c))
    ]
    const offline = [
      ...(primaryMatch && primary && !primary.live ? [primary] : []),
      ...matched.filter((c) => !c.isLive).sort(bySubThen(byName)).map((c) => toItem(c))
    ]
    let result = [live, discovered.sort((a, b) => Number(b.live) - Number(a.live)), offline]

    // An exact login match always leads (and is what Enter tunes into).
    if (loginTerm) {
      const exact = result.flat().find((i) => i.login === loginTerm)
      if (exact) result = [[exact], ...result.map((g) => g.filter((i) => i !== exact))]
    }
    return result
  }, [channels, primary, term, remote, loginTerm])

  const flat = groups.flat()
  const exactHit = loginTerm !== null && flat.some((i) => i.login === loginTerm)
  const enterLogin = !term
    ? null
    : exactHit
      ? loginTerm
      : explicit
        ? loginTerm
        : (flat[0]?.login ?? loginTerm)
  const tuneIn: RailItem | null =
    loginTerm && !exactHit
      ? { login: loginTerm, name: `#${loginTerm}`, live: false, subscribed: false, tuneIn: true }
      : null
  // The "Watch #login" chip leads when it's the Enter target, otherwise trails the results.
  const rendered: RailItem[][] = tuneIn
    ? enterLogin === tuneIn.login
      ? [[tuneIn], ...groups]
      : [...groups, [tuneIn]]
    : groups
  const nonEmpty = rendered.filter((g) => g.length > 0)

  const submit = () => {
    if (enterLogin) onSelect(enterLogin)
    else if (term) toast.error('Invalid channel', 'Enter a valid Twitch username.')
  }

  // Vertical wheel scrolls the rail sideways (non-passive so the page doesn't scroll too).
  React.useEffect(() => {
    const el = railRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // New query → back to the start; no query → bring the playing channel into view.
  const hasDirectory = directory !== null
  React.useLayoutEffect(() => {
    const rail = railRef.current
    if (!rail) return
    if (term) {
      rail.scrollLeft = 0
      return
    }
    const current = rail.querySelector<HTMLElement>('[aria-current="true"]')
    if (current) rail.scrollLeft = current.offsetLeft - rail.clientWidth / 2 + current.offsetWidth / 2
  }, [term, hasDirectory])

  const railButtons = () =>
    Array.from(railRef.current?.querySelectorAll<HTMLButtonElement>('button[data-rail-item]') ?? [])

  const onRailKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      inputRef.current?.focus()
      return
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    const items = railButtons()
    if (items.length === 0) return
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : Math.max(0, Math.min(items.length - 1, idx + (e.key === 'ArrowRight' ? 1 : -1)))
    e.preventDefault()
    items[next]?.focus()
  }

  const notice: ShelfNotice | null = !signedIn
    ? {
        label: 'Sign in to load follows',
        desc: 'Connect Twitch in Settings to see your live follows & subs here. You can still search any live channel.',
        action: onOpenSettings,
        tone: 'warn'
      }
    : directory?.missingFollowsScope
      ? {
          label: 'Reconnect Twitch to load follows',
          desc: 'Stagehand needs the follows permission to list your followed channels.',
          action: onOpenSettings,
          tone: 'warn'
        }
      : error && !directory
        ? { label: 'Couldn’t load follows', desc: error, action: onRefresh, tone: 'warn' }
        : directory?.missingSubsScope
          ? {
              label: 'Reconnect for subs',
              desc: 'Reconnect Twitch in Settings to highlight the channels you’re subscribed to.',
              action: onOpenSettings,
              tone: 'quiet'
            }
          : null

  return (
    <div
      id={id}
      className="@container shrink-0 border-b border-[#1f1f1e] bg-[#0c0c0b] select-none"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        if (query) {
          e.preventDefault()
          e.stopPropagation()
          setQuery('')
          inputRef.current?.focus()
        } else if (onClose) {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      {/* Search + controls */}
      <div className="flex h-9 items-center gap-1.5 pt-1 pr-1.5 pl-2">
        <div className="relative min-w-0 flex-1">
          {searching ? (
            <Spinner className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
          ) : (
            <IconSearch className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
          )}
          <input
            ref={inputRef}
            value={query}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              } else if (e.key === 'ArrowDown') {
                const items = railButtons()
                const target = items.find((b) => b.dataset.railItem === enterLogin) ?? items[0]
                if (target) {
                  e.preventDefault()
                  target.focus()
                }
              }
            }}
            aria-label="Search live channels or enter a Twitch username"
            placeholder="Search live channels or enter username…"
            className={cn(
              'h-7 w-full min-w-0 rounded-[5px] border border-[#222220] bg-[#111110] pl-7 text-[12px] text-foreground select-text',
              'transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground/50',
              'hover:border-[#2e2e2c] focus-visible:border-[#4a4945] focus-visible:ring-2 focus-visible:ring-ring/25',
              query ? 'pr-7' : 'pr-2.5'
            )}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              data-tooltip-title="Clear"
              data-tooltip-hint="Esc"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground/70 transition-colors outline-none hover:bg-[#232321] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              <IconX className="size-3" />
            </button>
          )}
        </div>

        {notice && (
          <button
            type="button"
            onClick={notice.action}
            aria-label={notice.label}
            data-tooltip-title={notice.label}
            data-tooltip-desc={notice.desc}
            className={cn(
              'h-6 shrink-0 items-center gap-1 rounded-[4px] px-1.5 text-[11px] transition-colors outline-none',
              'hover:bg-[#1a1a19] focus-visible:ring-1 focus-visible:ring-ring',
              notice.tone === 'warn'
                ? 'flex text-[#d9a75f] hover:text-[#ecc07a]'
                : 'hidden text-muted-foreground/60 hover:text-foreground @[560px]:flex'
            )}
          >
            {notice.tone === 'warn' && <IconAlertTriangle className="size-3 shrink-0" />}
            <span className="hidden underline decoration-dotted underline-offset-2 @[480px]:inline">
              {notice.label}
            </span>
          </button>
        )}

        <button
          type="button"
          aria-pressed={syncChat}
          aria-label="Sync chat"
          onClick={() => onSyncChatChange(!syncChat)}
          data-tooltip-title={syncChat ? 'Sync chat · On' : 'Sync chat · Off'}
          data-tooltip-desc="Open the streamer’s chat tab whenever you switch channels"
          data-tooltip-hint="Click to toggle"
          className={cn(
            'flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] transition-colors outline-none',
            'focus-visible:ring-2 focus-visible:ring-ring/40',
            syncChat
              ? 'border-[#34332f] bg-[#1a1a19] text-foreground/90 hover:border-[#45443f]'
              : 'border-[#222220] text-muted-foreground/65 hover:border-[#2e2e2c] hover:text-foreground'
          )}
        >
          {syncChat ? <IconMessage className="size-3" /> : <IconMessageOff className="size-3" />}
          <span className="hidden @[400px]:inline">Sync chat</span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Refresh channels"
          data-tooltip-title="Refresh channels"
          data-tooltip-desc="Reload your follows and who’s live"
          disabled={loading}
          onClick={onRefresh}
        >
          <IconRefresh className={cn(loading && 'animate-spin')} />
        </Button>
      </div>

      {/* Avatar rail */}
      <div
        ref={railRef}
        role="group"
        aria-label={term ? 'Search results' : 'Channels'}
        onKeyDown={onRailKeyDown}
        className={cn(
          'relative flex h-[68px] items-start overflow-x-auto overflow-y-hidden overscroll-x-contain px-1.5 pt-[3px]',
          '[&::-webkit-scrollbar]:h-1 [&::-webkit-scrollbar-thumb]:bg-[#242422] hover:[&::-webkit-scrollbar-thumb]:bg-[#33332f]'
        )}
      >
        {nonEmpty.length === 0 ? (
          <div className="flex h-[59px] w-full items-center justify-center gap-2 px-3 text-center text-[11.5px] text-muted-foreground/80">
            {term && searching ? (
              <>
                <Spinner className="size-3" />
                <span className="truncate">Searching Twitch for “{raw}”…</span>
              </>
            ) : term ? (
              <span className="truncate">No live channels match “{raw}”.</span>
            ) : loading && !directory ? (
              <>
                <Spinner className="size-3" />
                <span>Loading your follows…</span>
              </>
            ) : !signedIn || directory?.missingFollowsScope ? (
              <span>Search above to watch any live channel on Twitch.</span>
            ) : (
              <span>No followed channels yet — search above to find someone live.</span>
            )}
          </div>
        ) : (
          nonEmpty.map((group, gi) => (
            <React.Fragment key={`${gi}:${group[0]?.login}`}>
              {gi > 0 && <span aria-hidden className="mx-1 mt-[7px] h-7 w-px shrink-0 bg-[#262624]" />}
              {group.map((item) => (
                <RailAvatar
                  key={item.tuneIn ? `tune:${item.login}` : item.login}
                  item={item}
                  playing={!item.tuneIn && activeChannel === item.login}
                  enterTarget={enterLogin === item.login}
                  onSelect={onSelect}
                  onOpenChat={onOpenChat}
                />
              ))}
            </React.Fragment>
          ))
        )}
        {term && searching && nonEmpty.length > 0 && (
          <span className="flex h-[59px] w-10 shrink-0 items-center justify-center" aria-label="Searching Twitch">
            <Spinner className="size-3 text-muted-foreground/50" />
          </span>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Rail avatar                                                         */
/* ------------------------------------------------------------------ */

function hueOf(login: string): number {
  let h = 0
  for (let i = 0; i < login.length; i++) h = (h * 31 + login.charCodeAt(i)) >>> 0
  return h % 360
}

function ChannelAvatar({ src, name, login }: { src?: string; name: string; login: string }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [src])

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-9 rounded-full bg-[#1a1a19] object-cover"
      />
    )
  }
  const hue = hueOf(login)
  const initial = (name.replace(/^#/, '').match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
  return (
    <span
      aria-hidden
      className="flex size-9 items-center justify-center rounded-full font-display text-[13px] font-medium"
      style={{ backgroundColor: `hsl(${hue} 16% 16%)`, color: `hsl(${hue} 30% 74%)` }}
    >
      {initial}
    </span>
  )
}

function RailAvatar({
  item,
  playing,
  enterTarget,
  onSelect,
  onOpenChat
}: {
  item: RailItem
  playing: boolean
  enterTarget: boolean
  onSelect: (login: string) => void
  onOpenChat: (login: string) => void
}) {
  const dimmed = !item.live && !item.tuneIn && !playing

  const tooltipTitle = item.tuneIn
    ? `Watch #${item.login}`
    : `${item.name}${item.subscribed ? ' ★' : ''}${item.primary === 'own' ? ' · You' : ''}`
  const tooltipDesc = item.tuneIn
    ? 'Tune into this channel directly'
    : item.live
      ? item.viewers !== undefined
        ? `${item.category ? `${item.category} · ` : ''}${formatViewers(item.viewers)} viewers${item.title ? ` — ${item.title}` : ''}`
        : `${item.category ? `${item.category} · ` : ''}Live on Twitch${item.title ? ` — ${item.title}` : ''}`
      : item.primary === 'own'
        ? 'Your channel · Offline'
        : 'Offline'
  const label = item.tuneIn ? `Watch #${item.login}` : `${item.name}${item.live ? ', live' : ', offline'}`

  return (
    <button
      type="button"
      data-rail-item={item.login}
      aria-label={label}
      aria-current={playing ? 'true' : undefined}
      data-tooltip-title={tooltipTitle}
      data-tooltip-desc={tooltipDesc}
      data-tooltip-hint={
        item.tuneIn
          ? enterTarget
            ? 'Click or press Enter · Middle-click to open chat'
            : 'Click to watch · Middle-click to open chat'
          : playing
            ? 'Now playing · Middle-click to open chat'
            : 'Click to watch · Middle-click to open chat'
      }
      data-tooltip-side="bottom"
      onClick={() => onSelect(item.login)}
      onMouseDown={(e) => {
        // Suppress Chromium's middle-click autoscroll.
        if (e.button === 1) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return
        e.preventDefault()
        onOpenChat(item.login)
      }}
      className={cn(
        'group flex w-[60px] shrink-0 flex-col items-center gap-[3px] rounded-[6px] py-[3px] transition-[background-color,opacity] outline-none',
        'hover:bg-[#151514] focus-visible:bg-[#151514] focus-visible:ring-1 focus-visible:ring-[#4a4945]',
        enterTarget && 'bg-[#141413]',
        dimmed && 'opacity-45 hover:opacity-85 focus-visible:opacity-100'
      )}
    >
      <span
        className={cn(
          'relative flex size-9 shrink-0 rounded-full transition-shadow',
          playing
            ? 'ring-2 ring-[#faf9f5] ring-offset-1 ring-offset-[#0c0c0b]'
            : item.subscribed
              ? 'ring-1 ring-amber-400/55 ring-offset-1 ring-offset-[#0c0c0b]'
              : !item.tuneIn && 'group-hover:ring-1 group-hover:ring-[#3a3937] group-hover:ring-offset-1 group-hover:ring-offset-[#0c0c0b]'
        )}
      >
        {item.tuneIn ? (
          <span className="flex size-9 items-center justify-center rounded-full border border-dashed border-[#3a3937] text-muted-foreground transition-colors group-hover:border-[#5a5953] group-hover:text-foreground">
            <IconPlayerPlayFilled className="size-3.5" />
          </span>
        ) : (
          <span className={cn('flex size-9 overflow-hidden rounded-full', dimmed && 'grayscale')}>
            <ChannelAvatar src={item.avatar} name={item.name} login={item.login} />
          </span>
        )}
        {item.live && (
          <span
            aria-hidden
            className="absolute right-[-1px] bottom-[-1px] size-2.5 rounded-full bg-primary ring-2 ring-[#0c0c0b]"
          />
        )}
      </span>
      <span
        className={cn(
          'block h-[14px] max-w-[56px] truncate text-[10.5px] leading-[14px]',
          playing ? 'font-medium text-foreground' : 'text-muted-foreground group-hover:text-foreground/90'
        )}
      >
        {item.name}
      </span>
    </button>
  )
}
