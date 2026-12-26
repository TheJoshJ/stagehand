import * as React from 'react'

import type {
  AppsState,
  EmoteCatalog,
  EmoteInfo,
  LeftAppItem,
  MainWindowAction,
  PluginPageSection,
  ThirdPartyEmoteProvider
} from '@shared/types'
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
import { readStorage, removeStorage, writeStorage } from '@/lib/storage'
import { viewerCardUrlFor } from '@/lib/viewer-card'
import { isMainWindow } from '@/lib/window-context'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'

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
  /** Tab that page should open on (null = pick the most useful one). */
  focusedPluginSection: PluginPageSection | null
  /** Switches the workspace to the Plugins browser (optionally straight to one plugin's page). */
  openPlugins: (pluginId?: string, section?: PluginPageSection) => void
  /** The one way into a plugin's settings: beside its panel, in whichever window shows it. */
  showPluginSettings: (pluginId: string) => void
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
  /** Which third-party emote providers render in chat / autocomplete / picker (persisted). */
  emoteProviders: EmoteProviderPrefs
  setEmoteProvider: (provider: keyof EmoteProviderPrefs, enabled: boolean) => void
}

export interface EmoteProviderPrefs {
  seventv: boolean
  bttv: boolean
  ffz: boolean
}

export const DEFAULT_EMOTE_PROVIDERS: EmoteProviderPrefs = { seventv: true, bttv: true, ffz: true }

/** Pref key for each catalog provider id. */
export const EMOTE_PROVIDER_PREF: Record<ThirdPartyEmoteProvider, keyof EmoteProviderPrefs> = {
  '7tv': 'seventv',
  bttv: 'bttv',
  ffz: 'ffz'
}

/** Lowest → highest precedence: a later provider wins a shared emote name. */
const PROVIDER_PRECEDENCE: readonly ThirdPartyEmoteProvider[] = ['ffz', 'bttv', '7tv']

/**
 * The emote map chat should use given the provider toggles. With per-provider
 * maps, merges only enabled providers (FFZ → BTTV → 7TV) so a name shared by a
 * disabled provider falls back to the next enabled one instead of vanishing.
 */
export function resolveEnabledEmotes(catalog: EmoteCatalog, prefs: EmoteProviderPrefs): Record<string, EmoteInfo> {
  const all = PROVIDER_PRECEDENCE.every((p) => prefs[EMOTE_PROVIDER_PREF[p]])
  if (all) return catalog.emotes
  const by = catalog.byProvider
  if (by) {
    const out: Record<string, EmoteInfo> = {}
    // Twitch emotes in the merged map (if any) are never toggled off.
    for (const [name, e] of Object.entries(catalog.emotes)) if (e.provider === 'twitch') out[name] = e
    for (const p of PROVIDER_PRECEDENCE) if (prefs[EMOTE_PROVIDER_PREF[p]]) Object.assign(out, by[p])
    return out
  }
  const out: Record<string, EmoteInfo> = {}
  for (const [name, e] of Object.entries(catalog.emotes)) {
    if (e.provider === 'twitch' || prefs[EMOTE_PROVIDER_PREF[e.provider]]) out[name] = e
  }
  return out
}

const parseEmoteProviders = (raw: string): EmoteProviderPrefs | null => {
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null
    if (!v || typeof v !== 'object') return null
    const pick = (k: keyof EmoteProviderPrefs) => (typeof v[k] === 'boolean' ? (v[k] as boolean) : DEFAULT_EMOTE_PROVIDERS[k])
    return { seventv: pick('seventv'), bttv: pick('bttv'), ffz: pick('ffz') }
  } catch {
    return null
  }
}

export interface SelectedUser {
  userId: string
  userName: string
  userDisplayName?: string
  color?: string
  isBroadcaster?: boolean
}

export const CHAT_FONT_SIZES = [12, 14, 16, 18, 20, 22] as const
export const DEFAULT_CHAT_FONT_SIZE = 14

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
    if (isMainWindow) {
      removeStorage(SELECTED_USER_KEY)
      return null
    }
    return parseSelectedUser(readStorage(SELECTED_USER_KEY))
  })
  const setSelectedUser = React.useCallback((user: SelectedUser | null) => {
    setState(user)
    if (user) writeStorage(SELECTED_USER_KEY, JSON.stringify(user))
    else removeStorage(SELECTED_USER_KEY)
  }, [])
  useStorageSync(SELECTED_USER_KEY, (raw) => setState(parseSelectedUser(raw)))
  return [selectedUser, setSelectedUser] as const
}

function usePersistentBoolean(key: string, initial: boolean) {
  const [value, setValue] = React.useState<boolean>(() => {
    const raw = readStorage(key)
    return raw === null ? initial : raw === '1'
  })
  React.useEffect(() => {
    writeStorage(key, value ? '1' : '0')
  }, [key, value])
  useStorageSync(key, (raw) => setValue(raw === null ? initial : raw === '1'))
  return [value, setValue] as const
}

function usePersistentValue<T>(key: string, initial: T, parse: (raw: string) => T | null) {
  const [value, setValue] = React.useState<T>(() => {
    const raw = readStorage(key)
    return raw === null ? initial : (parse(raw) ?? initial)
  })
  React.useEffect(() => {
    writeStorage(key, String(value))
  }, [key, value])
  useStorageSync(key, (raw) => setValue(raw === null ? initial : (parse(raw) ?? initial)))
  return [value, setValue] as const
}

function usePersistentJson<T>(key: string, initial: () => T, parse: (raw: string) => T | null) {
  const [value, setValue] = React.useState<T>(() => {
    const raw = readStorage(key)
    return raw === null ? initial() : (parse(raw) ?? initial())
  })
  React.useEffect(() => {
    writeStorage(key, JSON.stringify(value))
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
  if (!(n >= 11 && n <= 22)) return null
  // Older versions saved sizes in between, 13 being their default: use the closest one, the larger on a tie.
  return CHAT_FONT_SIZES.reduce<number>((best, size) => (Math.abs(size - n) <= Math.abs(best - n) ? size : best), CHAT_FONT_SIZES[0])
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
  const { surface, setSurface, panelsInTree, poppedOutPanels, openPanel, openViewerPanel, closePanelEverywhere } =
    useLayout()
  const pluginsOpen = surface === 'plugins'
  const [focusedPluginId, setFocusedPluginId] = React.useState<string | null>(null)
  const [focusedPluginSection, setFocusedPluginSection] = React.useState<PluginPageSection | null>(null)
  const [manifestSyncing, setManifestSyncing] = React.useState(false)
  const [chatFontSize, setChatFontSize] = usePersistentValue('stagehand.chatFontSize', DEFAULT_CHAT_FONT_SIZE, parseFontSize)
  const [showChatTimestamps, setShowChatTimestamps] = usePersistentBoolean(
    'stagehand.showChatTimestamps',
    DEFAULT_SHOW_CHAT_TIMESTAMPS
  )

  const [emoteProviders, setEmoteProviders] = usePersistentJson<EmoteProviderPrefs>(
    'stagehand.emoteProviders',
    () => ({ ...DEFAULT_EMOTE_PROVIDERS }),
    parseEmoteProviders
  )
  const setEmoteProvider = React.useCallback(
    (provider: keyof EmoteProviderPrefs, enabled: boolean) =>
      setEmoteProviders((prev) => (prev[provider] === enabled ? prev : { ...prev, [provider]: enabled })),
    [setEmoteProviders]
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
    (pluginId?: string, section?: PluginPageSection) => {
      if (!isMainWindow) return forwardToMainWindow({ type: 'open-plugins', pluginId, section })
      setFocusedPluginId(pluginId ?? null)
      setFocusedPluginSection(section ?? null)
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
  // Broadcast through main so a panel living in another window opens its settings there.
  const showPluginSettings = React.useCallback(
    (pluginId: string) => forwardToMainWindow({ type: 'open-plugin-settings', pluginId }),
    []
  )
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
  const handlePluginSettings = (pluginId: string) => {
    const app = appsRef.current.find((a) => a.source === 'plugin' && a.pluginId === pluginId)
    const panelId = app && appPanelId(app.id)
    const here = Boolean(panelId && panelsInTree.has(panelId))
    if (!here && !isMainWindow) return
    // Background-only plugins have no pane: their page in the browser hosts the same screen.
    if (!panelId) return openPlugins(pluginId, 'settings')
    openPanel(panelId) // focuses its window when popped out
    if (here || !poppedOutPanels[panelId]) setPluginSettingsOpen(pluginId, true)
  }
  const pluginSettingsRef = React.useRef(handlePluginSettings)
  pluginSettingsRef.current = handlePluginSettings
  React.useEffect(() => {
    return window.stagehand.window.onMainAction((action) => {
      if (action?.type === 'open-plugin-settings') return pluginSettingsRef.current(action.pluginId)
      if (!isMainWindow) return
      switch (action?.type) {
        case 'open-settings':
          return openSettings()
        case 'open-plugins':
          return openPlugins(action.pluginId, action.section)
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
      focusedPluginSection,
      openPlugins,
      showPluginSettings,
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
      resetTrustedPreviewHosts,
      emoteProviders,
      setEmoteProvider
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
      focusedPluginSection,
      openPlugins,
      showPluginSettings,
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
      resetTrustedPreviewHosts,
      emoteProviders,
      setEmoteProvider
    ]
  )

  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
}

export function useShell(): ShellUi {
  const ctx = React.useContext(ShellContext)
  if (!ctx) throw new Error('useShell must be used inside <ShellProvider>')
  return ctx
}
