import * as React from 'react'

import type {
  AppsState,
  LeftAppItem,
  MainWindowAction,
  ChatMessage,
  ChatSettings,
  EmoteCatalog,
  StreamEvent,
  StreamInfo,
  TwitchAuthState,
  UpdateState,
  WindowState
} from '@shared/types'
import type { PluginsState } from '@shared/plugin-types'
import {
  DEFAULT_CHAT_HIGHLIGHT_RULES,
  parseHighlightRules,
  type ChatHighlightRule
} from '@/lib/chat-highlights'
import {
  DEFAULT_LINK_PREVIEW_MODE,
  DEFAULT_TRUSTED_PREVIEW_HOSTS,
  LINK_PREVIEW_MODES,
  normalizeHostInput,
  type LinkPreviewMode
} from '@/lib/chat-parser'
import { appPanelId } from '@/lib/layout-tree'
import { playActivityChime } from '@/lib/activity-sound'
import { viewerCardUrlFor } from '@/lib/viewer-card'
import { isMainWindow } from '@/lib/window-context'
import { useLayout } from '@/state/layout'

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

const EMPTY_STREAM_INFO: StreamInfo = {
  isLive: false,
  title: '',
  categoryId: '',
  categoryName: '',
  tags: [],
  viewerCount: 0,
  startedAt: null,
  followerCount: 0,
  subscriberCount: 0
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
    if (now < chimeQuietUntilRef.current || evt.acknowledged) return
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
          prev.some((e) => e.id === evt.id) ? prev : [evt, ...prev].slice(0, MAX_EVENTS)
        )
      }),
      api.twitch.onChatMessage((msg) => setChat((prev) => appendUnique(prev, msg))),
      api.twitch.onChatMessageDeleted((id) =>
        setChat((prev) => prev.map((m) => (m.id === id ? { ...m, deleted: true } : m)))
      ),
      api.updater.onStateChange(setUpdate),
      api.plugins.onStateChange(setPlugins),
      api.twitch.onEmotesChange(setEmotes)
    ]

    return () => {
      cancelled = true
      for (const off of unsubs) off()
    }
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
    [ready, windowState, apps, auth, streamInfo, chatSettings, events, chat, emotes, update, plugins, isBroadcastLive, markChatDeleted]
  )

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
}

export function useDashboard(): DashboardData {
  const ctx = React.useContext(DashboardContext)
  if (!ctx) throw new Error('useDashboard must be used inside <DashboardProvider>')
  return ctx
}

/* ------------------------------------------------------------------ */
/* UI-level state shared across the shell (dialogs, slot layout)       */
/* ------------------------------------------------------------------ */

export interface ShellUi {
  settingsOpen: boolean
  openSettings: () => void
  setSettingsOpen: (open: boolean) => void
  addAppOpen: boolean
  setAddAppOpen: (open: boolean) => void
  /** Plugin being edited in the add/edit dialog (null = adding a new one). */
  editingApp: LeftAppItem | null
  openAddApp: () => void
  openEditApp: (app: LeftAppItem) => void
  /** True while the full-workspace Plugins browser covers the dock. */
  pluginsOpen: boolean
  /** Plugin whose page the Plugins browser should open on. */
  focusedPluginId: string | null
  /** Switches the workspace to the Plugins browser (optionally straight to one plugin's page). */
  openPlugins: (pluginId?: string) => void
  /** Returns from the Plugins browser to the dock workspace. */
  closePlugins: () => void
  /** Plugin ids whose docked pane currently shows the in-pane settings view. */
  openPluginSettingsIds: ReadonlySet<string>
  togglePluginSettings: (pluginId: string) => void
  setPluginSettingsOpen: (pluginId: string, open: boolean) => void
  manifestSyncing: boolean
  syncManifest: () => Promise<void>
  /** Chat message text size in px (persisted). */
  chatFontSize: number
  setChatFontSize: (px: number) => void
  /** Show HH:MM timestamps on chat rows (persisted, default off). */
  showChatTimestamps: boolean
  setShowChatTimestamps: (show: boolean) => void
  /** Chatter inspected in the viewer card (the dockable `'viewer'` tab). */
  selectedUser: SelectedUser | null
  openUserCard: (user: SelectedUser) => void
  closeUserCard: () => void
  /** Chat row highlight rules, priority top-to-bottom (persisted). */
  chatHighlightRules: ChatHighlightRule[]
  setChatHighlightRules: React.Dispatch<React.SetStateAction<ChatHighlightRule[]>>
  resetChatHighlightRules: () => void
  /** Left-click opens links in the sandboxed Safe Link Viewer (persisted, default off). */
  safeLinkViewer: boolean
  setSafeLinkViewer: (v: boolean) => void
  /** Which chat links get hover previews (persisted, default `'trusted'`). */
  linkPreviewMode: LinkPreviewMode
  setLinkPreviewMode: (mode: LinkPreviewMode) => void
  /** Hosts previewed in `'trusted'` mode; subdomains match too (persisted). */
  trustedPreviewHosts: string[]
  setTrustedPreviewHosts: React.Dispatch<React.SetStateAction<string[]>>
  addTrustedPreviewHost: (host: string) => void
  removeTrustedPreviewHost: (host: string) => void
  resetTrustedPreviewHosts: () => void
}

export interface SelectedUser {
  userId: string
  userName: string
  userDisplayName?: string
  color?: string
  isBroadcaster?: boolean
}

export const CHAT_FONT_SIZES = [11, 12, 12.5, 13.5, 15, 17, 19, 22] as const
export const DEFAULT_CHAT_FONT_SIZE = 12.5

export const DEFAULT_SHOW_CHAT_TIMESTAMPS = false

const ShellContext = React.createContext<ShellUi | null>(null)

/**
 * Keeps a `localStorage`-backed preference in step with the other Stagehand
 * windows (main + popouts share one origin). `storage` only fires in the
 * windows that did NOT write, and never for a same-value write, so applying it
 * straight to state cannot loop.
 */
function useStorageSync(key: string, apply: (raw: string | null) => void): void {
  const applyRef = React.useRef(apply)
  applyRef.current = apply
  React.useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== localStorage) return
      if (e.key === key) applyRef.current(e.newValue)
      // `key === null`: the whole store was cleared.
      else if (e.key === null) applyRef.current(null)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [key])
}

/** Chatter shown in the viewer card: shared so the card follows clicks made in any window. */
const SELECTED_USER_KEY = 'stagehand.selectedUser'

function parseSelectedUser(raw: string | null): SelectedUser | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null
    if (!v || typeof v.userId !== 'string' || typeof v.userName !== 'string' || !v.userName) return null
    return {
      userId: v.userId,
      userName: v.userName,
      userDisplayName: typeof v.userDisplayName === 'string' ? v.userDisplayName : undefined,
      color: typeof v.color === 'string' ? v.color : undefined,
      isBroadcaster: typeof v.isBroadcaster === 'boolean' ? v.isBroadcaster : undefined
    }
  } catch {
    return null
  }
}

/**
 * The inspected chatter, mirrored across windows through `localStorage`. It is
 * session state: the main window starts every launch with no selection.
 */
function useSharedSelectedUser() {
  const [selectedUser, setState] = React.useState<SelectedUser | null>(() => {
    try {
      if (isMainWindow) {
        localStorage.removeItem(SELECTED_USER_KEY)
        return null
      }
      return parseSelectedUser(localStorage.getItem(SELECTED_USER_KEY))
    } catch {
      return null
    }
  })
  const setSelectedUser = React.useCallback((user: SelectedUser | null) => {
    setState(user)
    try {
      if (user) localStorage.setItem(SELECTED_USER_KEY, JSON.stringify(user))
      else localStorage.removeItem(SELECTED_USER_KEY)
    } catch {
      // ignore storage failures
    }
  }, [])
  useStorageSync(SELECTED_USER_KEY, (raw) => setState(parseSelectedUser(raw)))
  return [selectedUser, setSelectedUser] as const
}

function usePersistentBoolean(key: string, initial: boolean) {
  const [value, setValue] = React.useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : raw === '1'
    } catch {
      return initial
    }
  })
  React.useEffect(() => {
    try {
      localStorage.setItem(key, value ? '1' : '0')
    } catch {
      // ignore storage failures
    }
  }, [key, value])
  useStorageSync(key, (raw) => setValue(raw === null ? initial : raw === '1'))
  return [value, setValue] as const
}

function usePersistentValue<T>(key: string, initial: T, parse: (raw: string) => T | null) {
  const [value, setValue] = React.useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : (parse(raw) ?? initial)
    } catch {
      return initial
    }
  })
  React.useEffect(() => {
    try {
      localStorage.setItem(key, String(value))
    } catch {
      // ignore storage failures
    }
  }, [key, value])
  useStorageSync(key, (raw) => setValue(raw === null ? initial : (parse(raw) ?? initial)))
  return [value, setValue] as const
}

function usePersistentJson<T>(key: string, initial: () => T, parse: (raw: string) => T | null) {
  const [value, setValue] = React.useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial() : (parse(raw) ?? initial())
    } catch {
      return initial()
    }
  })
  React.useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // ignore storage failures
    }
  }, [key, value])
  // Skip echoes of what this window already holds so the array identity stays stable.
  const valueRef = React.useRef(value)
  valueRef.current = value
  useStorageSync(key, (raw) => {
    if (raw !== null && raw === JSON.stringify(valueRef.current)) return
    setValue(raw === null ? initial() : (parse(raw) ?? initial()))
  })
  return [value, setValue] as const
}

const defaultTrustedHosts = () => [...DEFAULT_TRUSTED_PREVIEW_HOSTS]

const parseTrustedHosts = (raw: string): string[] | null => {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    const out: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const host = normalizeHostInput(item)
      if (host && !out.includes(host)) out.push(host)
    }
    return out
  } catch {
    return null
  }
}

const parseLinkPreviewMode = (raw: string): LinkPreviewMode | null =>
  (LINK_PREVIEW_MODES as readonly string[]).includes(raw) ? (raw as LinkPreviewMode) : null

const defaultHighlightRules = () => DEFAULT_CHAT_HIGHLIGHT_RULES.map((r) => ({ ...r }))

const parseFontSize = (raw: string): number | null => {
  const n = Number(raw)
  return (CHAT_FONT_SIZES as readonly number[]).includes(n) ? n : null
}

function forwardToMainWindow(action: MainWindowAction): void {
  void window.stagehand.window.dispatchMainAction(action).catch(() => {})
}

export function ShellProvider({
  children,
  onManifestSynced
}: {
  children: React.ReactNode
  onManifestSynced: (ok: boolean, state?: AppsState, error?: string) => void
}) {
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [addAppOpen, setAddAppOpen] = React.useState(false)
  const [editingApp, setEditingApp] = React.useState<LeftAppItem | null>(null)
  const { surface, setSurface, panelsInTree, poppedOutPanels, openViewerPanel, closePanelEverywhere } = useLayout()
  const pluginsOpen = surface === 'plugins'
  const [focusedPluginId, setFocusedPluginId] = React.useState<string | null>(null)
  const [manifestSyncing, setManifestSyncing] = React.useState(false)
  const [chatFontSize, setChatFontSize] = usePersistentValue('stagehand.chatFontSize', DEFAULT_CHAT_FONT_SIZE, parseFontSize)
  const [showChatTimestamps, setShowChatTimestamps] = usePersistentBoolean(
    'stagehand.showChatTimestamps',
    DEFAULT_SHOW_CHAT_TIMESTAMPS
  )

  const [selectedUser, setSelectedUser] = useSharedSelectedUser()
  const [chatHighlightRules, setChatHighlightRules] = usePersistentJson<ChatHighlightRule[]>(
    'stagehand.chatHighlightRules',
    defaultHighlightRules,
    parseHighlightRules
  )

  const [safeLinkViewer, setSafeLinkViewer] = usePersistentBoolean('stagehand.safeLinkViewer', false)
  const [linkPreviewMode, setLinkPreviewMode] = usePersistentValue<LinkPreviewMode>(
    'stagehand.linkPreviewMode',
    DEFAULT_LINK_PREVIEW_MODE,
    parseLinkPreviewMode
  )
  const [trustedPreviewHosts, setTrustedPreviewHosts] = usePersistentJson<string[]>(
    'stagehand.trustedPreviewHosts',
    defaultTrustedHosts,
    parseTrustedHosts
  )
  const addTrustedPreviewHost = React.useCallback(
    (raw: string) => {
      const host = normalizeHostInput(raw)
      if (!host) return
      setTrustedPreviewHosts((prev) => (prev.includes(host) ? prev : [...prev, host]))
    },
    [setTrustedPreviewHosts]
  )
  const removeTrustedPreviewHost = React.useCallback(
    (host: string) => setTrustedPreviewHosts((prev) => prev.filter((h) => h !== host)),
    [setTrustedPreviewHosts]
  )
  const resetTrustedPreviewHosts = React.useCallback(
    () => setTrustedPreviewHosts(defaultTrustedHosts()),
    [setTrustedPreviewHosts]
  )

  // Settings, Plugins and the add / edit dialogs are main-window surfaces: a
  // compact popout forwards the request there instead of opening them itself.
  const openSettings = React.useCallback(() => {
    if (!isMainWindow) return forwardToMainWindow({ type: 'open-settings' })
    setSettingsOpen(true)
  }, [])
  const openAddApp = React.useCallback(() => {
    if (!isMainWindow) return forwardToMainWindow({ type: 'open-add-app' })
    setEditingApp(null)
    setAddAppOpen(true)
  }, [])
  const openEditApp = React.useCallback((app: LeftAppItem) => {
    if (!isMainWindow) return forwardToMainWindow({ type: 'open-edit-app', appId: app.id })
    setEditingApp(app)
    setAddAppOpen(true)
  }, [])
  const openPlugins = React.useCallback(
    (pluginId?: string) => {
      if (!isMainWindow) return forwardToMainWindow({ type: 'open-plugins', pluginId })
      setFocusedPluginId(pluginId ?? null)
      setSurface('plugins')
    },
    [setSurface]
  )
  const closePlugins = React.useCallback(() => setSurface('dock'), [setSurface])
  // The browser can also be left by opening a panel; forget the target either way.
  React.useEffect(() => {
    if (!pluginsOpen) setFocusedPluginId(null)
  }, [pluginsOpen])

  const [openPluginSettingsIds, setOpenPluginSettingsIds] = React.useState<ReadonlySet<string>>(() => new Set())
  const setPluginSettingsOpen = React.useCallback((pluginId: string, open: boolean) => {
    setOpenPluginSettingsIds((prev) => {
      if (prev.has(pluginId) === open) return prev
      const next = new Set(prev)
      if (open) next.add(pluginId)
      else next.delete(pluginId)
      return next
    })
  }, [])
  const togglePluginSettings = React.useCallback((pluginId: string) => {
    setOpenPluginSettingsIds((prev) => {
      const next = new Set(prev)
      if (!next.delete(pluginId)) next.add(pluginId)
      return next
    })
  }, [])
  const openUserCard = React.useCallback(
    (user: SelectedUser) => {
      setSelectedUser(user)
      openViewerPanel()
    },
    [openViewerPanel, setSelectedUser]
  )
  const closeUserCard = React.useCallback(() => {
    setSelectedUser(null)
    closePanelEverywhere('viewer')
  }, [closePanelEverywhere, setSelectedUser])
  // The viewer tab can disappear without going through closeUserCard (layout
  // reset, its popout window closing): drop the selection with it so state never
  // goes stale. The main window is the authority, and waits a beat because a tab
  // moving between windows is briefly docked in neither.
  const viewerDocked = panelsInTree.has('viewer') || Boolean(poppedOutPanels.viewer)
  React.useEffect(() => {
    if (!isMainWindow || viewerDocked) return
    const timer = setTimeout(() => setSelectedUser(null), 600)
    return () => clearTimeout(timer)
  }, [viewerDocked, setSelectedUser])

  // Sole owner of the embedded native Twitch Viewer Card. Lives here (not in the
  // viewer pane) so the view is destroyed whenever the selection clears or Demo
  // Mode starts, even if the pane unmounted in the same commit. Switching tabs
  // only detaches the view (the pane drops its native slot), keeping it warm.
  // Until the embedded browser session is signed in to Twitch, keep no view at
  // all (the pane shows a sign-in prompt instead of a logged-out badges page).
  const { auth, apps, plugins } = useDashboard()

  // Drop in-pane settings for plugins that were uninstalled/disabled or whose
  // pane left the workspace, so reopening a plugin later starts on its panel.
  const settingsKeepKey = React.useMemo(() => {
    const enabled = new Set(plugins.plugins.filter((p) => p.enabled).map((p) => p.id))
    const keep: string[] = []
    for (const app of apps.apps) {
      if (app.source !== 'plugin' || !app.pluginId || !enabled.has(app.pluginId)) continue
      if (panelsInTree.has(appPanelId(app.id))) keep.push(app.pluginId)
    }
    return JSON.stringify(keep.sort())
  }, [plugins.plugins, apps.apps, panelsInTree])
  React.useEffect(() => {
    const keep = new Set(JSON.parse(settingsKeepKey) as string[])
    setOpenPluginSettingsIds((prev) => {
      if ([...prev].every((id) => keep.has(id))) return prev
      return new Set([...prev].filter((id) => keep.has(id)))
    })
  }, [settingsKeepKey])
  const viewerCardSignedIn = Boolean(apps.viewerCardSignedIn)
  const viewerCardUrl = viewerCardSignedIn ? viewerCardUrlFor(auth, selectedUser?.userName) : null
  // There is one Viewer Card view for the whole app, so only the main window
  // drives its URL (a popout mounting or closing must never clear it).
  React.useEffect(() => {
    if (!isMainWindow) return
    void window.stagehand.apps.setViewerCardUrl(viewerCardUrl).catch(() => {})
  }, [viewerCardUrl])
  React.useEffect(() => {
    if (!isMainWindow) return
    return () => void window.stagehand.apps.setViewerCardUrl(null).catch(() => {})
  }, [])

  // Requests forwarded from popout windows (see `forwardToMainWindow`).
  const appsRef = React.useRef(apps.apps)
  appsRef.current = apps.apps
  React.useEffect(() => {
    if (!isMainWindow) return
    return window.stagehand.window.onMainAction((action) => {
      switch (action?.type) {
        case 'open-settings':
          return openSettings()
        case 'open-plugins':
          return openPlugins(action.pluginId)
        case 'open-add-app':
          return openAddApp()
        case 'open-edit-app': {
          const app = appsRef.current.find((a) => a.id === action.appId)
          if (app) openEditApp(app)
          return
        }
      }
    })
  }, [openSettings, openPlugins, openAddApp, openEditApp])
  const resetChatHighlightRules = React.useCallback(
    () => setChatHighlightRules(defaultHighlightRules()),
    [setChatHighlightRules]
  )

  const syncRef = React.useRef(onManifestSynced)
  syncRef.current = onManifestSynced

  const syncManifest = React.useCallback(async () => {
    setManifestSyncing(true)
    try {
      const result = await window.stagehand.apps.refreshManifest()
      syncRef.current(result.ok, result.data, result.error)
    } catch (err) {
      syncRef.current(false, undefined, err instanceof Error ? err.message : String(err))
    } finally {
      setManifestSyncing(false)
    }
  }, [])

  const value = React.useMemo<ShellUi>(
    () => ({
      settingsOpen,
      openSettings,
      setSettingsOpen,
      addAppOpen,
      setAddAppOpen,
      editingApp,
      openAddApp,
      openEditApp,
      pluginsOpen,
      focusedPluginId,
      openPlugins,
      closePlugins,
      openPluginSettingsIds,
      togglePluginSettings,
      setPluginSettingsOpen,
      manifestSyncing,
      syncManifest,
      chatFontSize,
      setChatFontSize,
      showChatTimestamps,
      setShowChatTimestamps,
      selectedUser,
      openUserCard,
      closeUserCard,
      chatHighlightRules,
      setChatHighlightRules,
      resetChatHighlightRules,
      safeLinkViewer,
      setSafeLinkViewer,
      linkPreviewMode,
      setLinkPreviewMode,
      trustedPreviewHosts,
      setTrustedPreviewHosts,
      addTrustedPreviewHost,
      removeTrustedPreviewHost,
      resetTrustedPreviewHosts
    }),
    [
      settingsOpen,
      openSettings,
      addAppOpen,
      editingApp,
      openAddApp,
      openEditApp,
      pluginsOpen,
      focusedPluginId,
      openPlugins,
      closePlugins,
      openPluginSettingsIds,
      togglePluginSettings,
      setPluginSettingsOpen,
      manifestSyncing,
      syncManifest,
      chatFontSize,
      showChatTimestamps,
      setShowChatTimestamps,
      selectedUser,
      openUserCard,
      closeUserCard,
      chatHighlightRules,
      setChatHighlightRules,
      resetChatHighlightRules,
      safeLinkViewer,
      setSafeLinkViewer,
      linkPreviewMode,
      setLinkPreviewMode,
      trustedPreviewHosts,
      setTrustedPreviewHosts,
      addTrustedPreviewHost,
      removeTrustedPreviewHost,
      resetTrustedPreviewHosts
    ]
  )

  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
}

export function useShell(): ShellUi {
  const ctx = React.useContext(ShellContext)
  if (!ctx) throw new Error('useShell must be used inside <ShellProvider>')
  return ctx
}
