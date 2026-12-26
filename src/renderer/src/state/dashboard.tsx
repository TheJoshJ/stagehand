import type { ObsState } from '@shared/obs'
import * as React from 'react'

import type {
  AppsState,
  ChatMessage,
  ChatSettings,
  EmoteCatalog,
  ObsTelemetry,
  StreamEvent,
  StreamInfo,
  TwitchAuthState,
  UpdateState,
  WindowState
} from '@shared/types'
import { EMPTY_STREAM_INFO, TWITCH_REDIRECT_URI } from '@shared/constants'
import type { PluginsState } from '@shared/plugin-types'
import { playActivityChime } from '@/lib/activity-sound'
import { recordChat, resetChatRate } from '@/lib/chat-rate'
import { isMainWindow } from '@/lib/window-context'
import { toast } from '@/lib/toast'

const MAX_CHAT = 500
const MAX_EVENTS = 200
/** Live events older than this (e.g. IRC backlog hydration) never chime. */
const CHIME_MAX_AGE_MS = 20_000
/** Quiet window after mount / channel switches while backlogs hydrate. */
const CHIME_WARMUP_MS = 3_000

const EMPTY_APPS_STATE: AppsState = {
  apps: [],
  activeAppId: null,
  manifestUrl: '',
  manifestVersion: '',
  lastManifestSync: null,
  loadedAppIds: [],
  loadingAppId: null,
  appErrors: {}
}

const EMPTY_AUTH: TwitchAuthState = {
  status: 'disconnected',
  mode: 'live',
  watchChannel: '',
  chatConnection: 'connecting',
  authMethod: null,
  deviceAuth: null,
  hasClientConfig: false,
  clientId: '',
  hasClientSecret: false,
  redirectUri: TWITCH_REDIRECT_URI,
  broadcaster: null,
  tokenExpiresAt: null,
  hasRefreshToken: false,
  lastRefreshedAt: null,
  scopes: []
}

const EMPTY_CHAT_SETTINGS: ChatSettings = {
  slowMode: false,
  slowModeWaitTime: 30,
  followerMode: false,
  followerModeDuration: 0,
  subscriberMode: false,
  emoteMode: false,
  uniqueChatMode: false
}

const EMPTY_PLUGINS_STATE: PluginsState = {
  plugins: [],
  feeds: [],
  autoUpdateEnabled: true,
  lastUpdateCheckAt: null,
  checkingUpdates: false
}

export const EMPTY_EMOTE_CATALOG: EmoteCatalog = { channelId: null, emotes: {} }

const EMPTY_UPDATE: UpdateState = {
  status: 'idle',
  currentVersion: '',
  deferredWhileLive: false
}

interface DashboardData {
  ready: boolean
  windowState: WindowState
  apps: AppsState
  auth: TwitchAuthState
  streamInfo: StreamInfo
  chatSettings: ChatSettings
  dismissEvent: (id: string) => void
  events: StreamEvent[]
  chat: ChatMessage[]
  /** 7TV global + channel emotes keyed by exact name. */
  emotes: EmoteCatalog
  update: UpdateState
  plugins: PluginsState
  /** Live OBS output / system stats from OBS (`null` until it reports). */
  obs: ObsState | null
  obsTelemetry: ObsTelemetry | null
  /** True when the real broadcast is live (never true in demo mode). */
  isBroadcastLive: boolean
  /** When the stream / recording started (epoch ms), `null` while stopped. Shown through `useStreamTimes`. */
  liveSince: number | null
  recordSince: number | null
  setApps: (state: AppsState) => void
  setAuth: (state: TwitchAuthState) => void
  setStreamInfo: (info: StreamInfo) => void
  setChatSettings: (settings: ChatSettings) => void
  setEvents: React.Dispatch<React.SetStateAction<StreamEvent[]>>
  markChatDeleted: (messageId: string) => void
  setUpdate: (state: UpdateState) => void
  setPlugins: (state: PluginsState) => void
}

const DashboardContext = React.createContext<DashboardData | null>(null)

/** OBS polls land a few ms early or late; only a real jump (a restart or pause) moves the start time. */
const START_DRIFT_MS = 1_000

/** Start time behind an OBS `01:02:03.456` timecode, held steady between polls. */
function useTimecodeStart(timecode: string | null, at: number): number | null {
  const ref = React.useRef<number | null>(null)
  const parts = timecode?.split(':').map(Number)
  if (!parts || parts.length !== 3 || parts.some(Number.isNaN)) ref.current = null
  else {
    const start = at - ((parts[0] * 60 + parts[1]) * 60 + parts[2]) * 1000
    if (ref.current === null || Math.abs(start - ref.current) > START_DRIFT_MS) ref.current = start
  }
  return ref.current
}

function appendUnique(list: ChatMessage[], msg: ChatMessage): ChatMessage[] {
  if (list.some((m) => m.id === msg.id)) return list
  const next = [...list, msg]
  return next.length > MAX_CHAT ? next.slice(next.length - MAX_CHAT) : next
}

/**
 * Replace local chat with a fresh backend snapshot, but keep any pushed
 * messages that arrived after the snapshot was taken (avoids a flicker/drop
 * while recent messages are still hydrating).
 */
function mergeSnapshot(prev: ChatMessage[], snapshot: ChatMessage[]): ChatMessage[] {
  const ids = new Set(snapshot.map((m) => m.id))
  const lastTs = snapshot[snapshot.length - 1]?.timestamp ?? 0
  const tail = prev.filter((m) => !ids.has(m.id) && m.timestamp >= lastTs)
  const next = tail.length ? [...snapshot, ...tail] : snapshot
  return next.length > MAX_CHAT ? next.slice(next.length - MAX_CHAT) : next
}

export function DashboardProvider({ children }: { children: React.ReactNode }) {
  const api = window.stagehand

  const [ready, setReady] = React.useState(false)
  const [windowState, setWindowState] = React.useState<WindowState>({
    isMaximized: false,
    alwaysOnTop: false,
    openAtLogin: false
  })
  const [apps, setApps] = React.useState<AppsState>(EMPTY_APPS_STATE)
  const [auth, setAuth] = React.useState<TwitchAuthState>(EMPTY_AUTH)
  const [streamInfo, setStreamInfo] = React.useState<StreamInfo>(EMPTY_STREAM_INFO)
  const [chatSettings, setChatSettings] = React.useState<ChatSettings>(EMPTY_CHAT_SETTINGS)
  const [events, setEvents] = React.useState<StreamEvent[]>([])
  const [chat, setChat] = React.useState<ChatMessage[]>([])
  const [emotes, setEmotes] = React.useState<EmoteCatalog>(EMPTY_EMOTE_CATALOG)
  const [update, setUpdate] = React.useState<UpdateState>(EMPTY_UPDATE)
  const [plugins, setPlugins] = React.useState<PluginsState>(EMPTY_PLUGINS_STATE)
  const [obsState, setObsState] = React.useState<ObsState | null>(null)

  // Activity chimes: only for genuinely new live events — never for snapshot
  // loads, backlog replays, or events we already hold.
  const knownEventIdsRef = React.useRef(new Set<string>())
  const chimeQuietUntilRef = React.useRef(Date.now() + CHIME_WARMUP_MS)
  React.useEffect(() => {
    const known = knownEventIdsRef.current
    for (const e of events) known.add(e.id)
    if (known.size > MAX_EVENTS * 4) {
      knownEventIdsRef.current = new Set(events.map((e) => e.id))
    }
  }, [events])
  const onLiveEvent = React.useCallback((evt: StreamEvent) => {
    const known = knownEventIdsRef.current
    if (known.has(evt.id)) return
    known.add(evt.id)
    const now = Date.now()
    if (now < chimeQuietUntilRef.current || evt.acknowledged || evt.meta?.silent) return
    if (typeof evt.timestamp === 'number' && now - evt.timestamp > CHIME_MAX_AGE_MS) return
    // Every window receives every event; only the main window makes a sound.
    if (isMainWindow) playActivityChime(evt.type)
  }, [])
  const onLiveEventRef = React.useRef(onLiveEvent)
  onLiveEventRef.current = onLiveEvent

  // Initial load + push subscriptions
  React.useEffect(() => {
    if (!api) return
    let cancelled = false

    void Promise.allSettled([
      api.window.getState().then((s) => !cancelled && setWindowState(s)),
      api.apps.getState().then((s) => !cancelled && setApps(s)),
      api.twitch.getAuthState().then((s) => !cancelled && setAuth(s)),
      api.updater.getState().then((s) => !cancelled && setUpdate(s)),
      api.plugins.getState().then((s) => !cancelled && setPlugins(s)),
      api.twitch.getEmotes().then((c) => !cancelled && setEmotes(c))
    ]).then(() => !cancelled && setReady(true))

    const unsubs = [
      api.window.onStateChange(setWindowState),
      api.apps.onStateChange(setApps),
      api.twitch.onAuthChange(setAuth),
      api.twitch.onStreamInfoChange(setStreamInfo),
      api.twitch.onChatSettingsChange(setChatSettings),
      api.twitch.onEvent((evt) => {
        onLiveEventRef.current(evt)
        setEvents((prev) =>
          prev.some((e) => e.id === evt.id)
            ? prev
            : [evt, ...prev].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_EVENTS)
        )
      }),
      // Keep local state such as acknowledged, only the event details change.
      api.twitch.onEventUpdated((evt) =>
        setEvents((prev) => prev.map((e) => (e.id === evt.id ? { ...e, meta: evt.meta } : e)))
      ),
      api.twitch.onChatMessage((msg) => setChat((prev) => appendUnique(prev, msg))),
      api.twitch.onChatMessageDeleted((id) =>
        setChat((prev) => prev.map((m) => (m.id === id ? { ...m, deleted: true } : m)))
      ),
      // Badge backfill (and other in-place history rewrites) restyle rendered rows live.
      api.twitch.onChatHistoryUpdated?.((messages) => setChat(messages.slice(-MAX_CHAT))),
      api.updater.onStateChange(setUpdate),
      api.plugins.onStateChange(setPlugins),
      api.twitch.onEmotesChange(setEmotes)
    ]

    return () => {
      cancelled = true
      for (const off of unsubs) off?.()
    }
  }, [api])

  // OBS telemetry (bitrate / FPS / dropped frames / CPU): initial snapshot + live pushes.
  React.useEffect(() => {
    const obs = api?.obs
    if (!obs) return
    let cancelled = false
    let pushed = false
    const off = obs.onState((t) => {
      pushed = true
      setObsState(t)
    })
    void obs
      .getState()
      .then((t) => {
        // A push that already arrived is newer than this snapshot.
        if (!cancelled && !pushed) setObsState(t)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      off?.()
    }
  }, [api])

  // Plugin toasts: every window receives the push, but only the main window
  // surfaces it so pop-outs don't stack duplicates.
  React.useEffect(() => {
    if (!api || !isMainWindow) return
    return api.plugins.onToast((payload) => {
      const title = payload.description ? `[${payload.pluginName}] ${payload.title}` : payload.title
      const description = payload.description ?? payload.pluginName
      switch (payload.level) {
        case 'success':
          toast.success(title, description)
          break
        case 'error':
        case 'warn':
          toast.error(title, description)
          break
        default:
          toast.info(title, description)
      }
    })
  }, [api])

  // Twitch data depends on mode / connection / broadcaster / watched channel:
  // refetch whenever any of those change. Recent live messages hydrate
  // asynchronously after connect and arrive through onChatMessage.
  const twitchKey = [
    auth.mode,
    auth.status,
    auth.broadcaster?.id ?? '',
    auth.watchChannel,
    auth.chatConnection
  ].join(':')
  const channelKey = `${auth.mode}:${auth.status}:${auth.watchChannel}`
  const lastChannelKey = React.useRef(channelKey)
  React.useEffect(() => {
    if (!api) return
    let cancelled = false
    const channelChanged = lastChannelKey.current !== channelKey
    lastChannelKey.current = channelKey
    // Connection / channel changed: backlogs may replay through onEvent.
    chimeQuietUntilRef.current = Date.now() + CHIME_WARMUP_MS
    void api.twitch.getStreamInfo().then((s) => !cancelled && setStreamInfo(s)).catch(() => {})
    void api.twitch.getChatSettings().then((s) => !cancelled && setChatSettings(s)).catch(() => {})
    void api.twitch
      .getEvents()
      .then((e) => !cancelled && setEvents(e.slice(0, MAX_EVENTS)))
      .catch(() => {})
    void api.twitch
      .getChatHistory()
      .then((c) => {
        if (cancelled) return
        if (channelChanged) resetChatRate()
        setChat((prev) => (channelChanged ? c.slice(-MAX_CHAT) : mergeSnapshot(prev, c.slice(-MAX_CHAT))))
      })
      .catch(() => {})
    void api.twitch.getEmotes().then((c) => !cancelled && setEmotes(c)).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [api, twitchKey])

  React.useEffect(() => recordChat(chat), [chat])

  // Twitch's start time is what viewers see and the same in every window; OBS
  // covers the moments before Twitch reports the stream.
  const telemetry = obsState?.telemetry
  const obsLiveSince = useTimecodeStart(telemetry?.streaming ? telemetry.streamTimecode : null, telemetry?.updatedAt ?? 0)
  const recordSince = useTimecodeStart(telemetry?.recording ? telemetry.recordTimecode : null, telemetry?.updatedAt ?? 0)
  const twitchLiveSince = streamInfo.isLive && streamInfo.startedAt ? Date.parse(streamInfo.startedAt) : NaN
  const liveSince = Number.isFinite(twitchLiveSince) ? twitchLiveSince : obsLiveSince

  const isBroadcastLive = auth.mode === 'live' && auth.status === 'connected' && streamInfo.isLive

  // App update notices: main window only, and at most once per version per
  // state, so the background re-checks (every 30 min) never repeat a toast.
  const updateToastsRef = React.useRef(new Set<string>())
  React.useEffect(() => {
    if (!isMainWindow) return
    const v = update.availableVersion
    if (!v) return
    const shown = updateToastsRef.current
    const once = (kind: string, fire: () => void) => {
      const key = `${v}:${kind}`
      if (shown.has(key)) return
      shown.add(key)
      fire()
    }
    if (update.status === 'available') {
      if (update.canAutoUpdate === false) {
        once('manual', () =>
          toast.error(
            `Stagehand v${v} available`,
            'Auto-update unavailable on this build — click the Update button below Settings to download.'
          )
        )
      } else {
        once('available', () =>
          toast.info(`Stagehand v${v} available`, 'Click the Update button below Settings to download.')
        )
      }
    } else if (update.status === 'downloaded') {
      const live = isBroadcastLive || update.deferredWhileLive
      once('downloaded', () =>
        toast.success(
          `Stagehand v${v} ready to install`,
          live
            ? 'Deferred while live — click Update below Settings when ready.'
            : 'Click the Update button below Settings to restart and install.'
        )
      )
    }
  }, [update.status, update.availableVersion, update.canAutoUpdate, update.deferredWhileLive, isBroadcastLive])

  const markChatDeleted = React.useCallback((messageId: string) => {
    setChat((prev) => prev.map((m) => (m.id === messageId ? { ...m, deleted: true } : m)))
  }, [])

  const [dismissed, setDismissed] = React.useState<string[]>([])
  const dismissEvent = React.useCallback((id: string) => {
    setDismissed((ids) => ids.includes(id) ? ids : [...ids, id])
  }, [])
  React.useEffect(() => {
    const current = new Set(events.map((event) => event.id))
    setDismissed((ids) => ids.every((id) => current.has(id)) ? ids : ids.filter((id) => current.has(id)))
  }, [events])
  React.useEffect(() => {
    if (!dismissed.length) return
    function undo(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'z') return
      if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea, select, [role="textbox"]'))) return
      e.preventDefault()
      setDismissed((ids) => ids.slice(0, -1))
    }
    window.addEventListener('keydown', undo)
    return () => window.removeEventListener('keydown', undo)
  }, [dismissed.length])
  const visibleEvents = React.useMemo(() => {
    const hidden = new Set(dismissed)
    return events.filter((event) => !hidden.has(event.id))
  }, [events, dismissed])

  const value = React.useMemo<DashboardData>(
    () => ({
      ready,
      windowState,
      apps,
      auth,
      streamInfo,
      chatSettings,
      events: visibleEvents,
      dismissEvent,
      chat,
      emotes,
      update,
      plugins,
      obs: obsState,
      obsTelemetry: obsState?.telemetry ?? null,
      isBroadcastLive,
      liveSince,
      recordSince,
      setApps,
      setAuth,
      setStreamInfo,
      setChatSettings,
      setEvents,
      markChatDeleted,
      setUpdate,
      setPlugins
    }),
    [ready, windowState, apps, auth, streamInfo, chatSettings, visibleEvents, dismissEvent, chat, emotes, update, plugins, obsState, isBroadcastLive, liveSince, recordSince, markChatDeleted]
  )

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
}

export function useDashboard(): DashboardData {
  const ctx = React.useContext(DashboardContext)
  if (!ctx) throw new Error('useDashboard must be used inside <DashboardProvider>')
  return ctx
}

/** Twitch refuses markers, shoutouts and ads while the channel is offline. */
export function useIsLive(): boolean {
  const { liveSince, streamInfo } = useDashboard()
  return liveSince !== null || streamInfo.isLive
}
