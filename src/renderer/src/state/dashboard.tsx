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
import { EMPTY_STREAM_INFO } from '@shared/constants'
import type { PluginsState } from '@shared/plugin-types'
import { playActivityChime } from '@/lib/activity-sound'
import { isMainWindow } from '@/lib/window-context'
import { toast } from '@/lib/toast'

// Shell UI state lives in `./shell`; re-exported so existing imports keep working.
export {
  CHAT_FONT_SIZES,
  DEFAULT_CHAT_FONT_SIZE,
  DEFAULT_SHOW_CHAT_TIMESTAMPS,
  ShellProvider,
  useShell,
  type SelectedUser,
  type ShellUi
} from '@/state/shell'

const MAX_CHAT = 500
const MAX_EVENTS = 200
/** Live events older than this (e.g. IRC backlog hydration) never chime. */
const CHIME_MAX_AGE_MS = 20_000
/** Quiet window after mount / channel switches while backlogs hydrate. */
const CHIME_WARMUP_MS = 3_000

export const EMPTY_APPS_STATE: AppsState = {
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
  redirectUri: 'http://localhost:38472/auth/twitch/callback',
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

export const EMPTY_PLUGINS_STATE: PluginsState = {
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

export interface DashboardData {
  ready: boolean
  windowState: WindowState
  apps: AppsState
  auth: TwitchAuthState
  streamInfo: StreamInfo
  chatSettings: ChatSettings
  events: StreamEvent[]
  chat: ChatMessage[]
  /** 7TV global + channel emotes keyed by exact name. */
  emotes: EmoteCatalog
  update: UpdateState
  plugins: PluginsState
  /** Live OBS output / system stats from the OBS Studio plugin (`null` until it reports). */
  obsTelemetry: ObsTelemetry | null
  /** True when the real broadcast is live (never true in demo mode). */
  isBroadcastLive: boolean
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
  const [obsTelemetry, setObsTelemetry] = React.useState<ObsTelemetry | null>(null)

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
    const off = obs.onTelemetryChange((t) => {
      pushed = true
      setObsTelemetry(t)
    })
    void obs
      .getTelemetry()
      .then((t) => {
        // A push that already arrived is newer than this snapshot.
        if (!cancelled && !pushed) setObsTelemetry(t)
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
        setChat((prev) => (channelChanged ? c.slice(-MAX_CHAT) : mergeSnapshot(prev, c.slice(-MAX_CHAT))))
      })
      .catch(() => {})
    void api.twitch.getEmotes().then((c) => !cancelled && setEmotes(c)).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [api, twitchKey])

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

  const value = React.useMemo<DashboardData>(
    () => ({
      ready,
      windowState,
      apps,
      auth,
      streamInfo,
      chatSettings,
      events,
      chat,
      emotes,
      update,
      plugins,
      obsTelemetry,
      isBroadcastLive,
      setApps,
      setAuth,
      setStreamInfo,
      setChatSettings,
      setEvents,
      markChatDeleted,
      setUpdate,
      setPlugins
    }),
    [ready, windowState, apps, auth, streamInfo, chatSettings, events, chat, emotes, update, plugins, obsTelemetry, isBroadcastLive, markChatDeleted]
  )

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
}

export function useDashboard(): DashboardData {
  const ctx = React.useContext(DashboardContext)
  if (!ctx) throw new Error('useDashboard must be used inside <DashboardProvider>')
  return ctx
}
