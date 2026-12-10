import { app, BrowserWindow, session, shell, WebContentsView, type WebContents } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type {
  ActionResult,
  AppIcon,
  AppsManifest,
  AppsState,
  LeftAppItem,
  RectBounds
} from '@shared/types'
import {
  PLUGIN_SETUP_SLOT_PREFIX,
  TWITCH_PLAYER_VIEW_ID,
  VIEWER_CARD_VIEW_ID
} from '@shared/constants'
import { PLUGIN_SCHEME } from '../plugins/protocol'
import { resolveAppIconPath } from '../appIcon'
import { normalizeAppIcon, type AppStore } from '../store'

export { PLUGIN_SETUP_SLOT_PREFIX, TWITCH_PLAYER_VIEW_ID, VIEWER_CARD_VIEW_ID }

const VALID_TWITCH_LOGIN_RE = /^[a-z0-9_]{1,25}$/

const APPS_PARTITION = 'persist:stagehand-apps'
const PLUGIN_PANEL_PREFIX = 'plugin:'
const MAX_FAVICON_HTML_BYTES = 64 * 1024
const MAX_FAVICON_REDIRECTS = 5

const VIEWER_CARD_THEME_CSS = `
:root,
.tw-root--theme-dark,
.tw-root--theme-light {
  --color-background-body: #0b0b0b !important;
  --color-background-base: #0b0b0b !important;
  --color-background-alt: #131312 !important;
  --color-background-alt-2: #1a1a19 !important;
  --color-background-float: #161615 !important;
  --color-background-interactable-hover: #242422 !important;
  --color-background-interactable-active: #2e2e2c !important;
  --color-background-input: #121212 !important;
  --color-background-input-focus: #141413 !important;
  --color-background-button-primary-default: #c83232 !important;
  --color-background-button-primary-hover: #dc3b3b !important;
  --color-background-button-primary-active: #b12a2a !important;
  --color-background-button-secondary-default: #1f1f1d !important;
  --color-background-button-secondary-hover: #2a2a28 !important;
  --color-background-button-secondary-active: #323230 !important;
  --color-border-base: #262624 !important;
  --color-border-subtle: #1f1f1d !important;
  --color-border-input: #2e2e2c !important;
  --color-border-input-focus: #4a4945 !important;
  --color-border-tab-active: #c83232 !important;
  --color-text-base: #faf9f5 !important;
  --color-text-alt: #d4d2c8 !important;
  --color-text-alt-2: #9c9a90 !important;
  --color-text-link: #7cc4fa !important;
  --color-text-link-hover: #a6d8ff !important;
  --color-text-tab-active: #faf9f5 !important;
}
html, body {
  background-color: #0b0b0b !important;
  color: #faf9f5 !important;
}
button[aria-label="Close"],
button[data-a-target="viewer-card-close-button"] {
  display: none !important;
}
::-webkit-scrollbar {
  width: 6px !important;
  height: 6px !important;
}
::-webkit-scrollbar-track {
  background: transparent !important;
}
::-webkit-scrollbar-thumb {
  background: #2e2e2c !important;
  border-radius: 999px !important;
}
::-webkit-scrollbar-thumb:hover {
  background: #42423e !important;
}
`

function isValidTwitchViewerCardUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    return (
      (host === 'www.twitch.tv' || host === 'twitch.tv') &&
      /^\/popout\/[^/]+\/viewercard\/[^/]+/i.test(u.pathname)
    )
  } catch {
    return false
  }
}

export interface PluginViewAdapter {
  getPluginSandboxPreloadPath: () => string
  ensurePartitionLocked: (pluginId: string) => string
  registerPanelWebContents: (pluginId: string, wc: WebContents) => void
  getPluginSetupUrl?: (pluginId: string) => string | null
}

interface WindowViewState {
  window: BrowserWindow
  visibleBounds: Map<string, RectBounds>
  occludedIds: Set<string>
  overlayActive: boolean
}

export class AppViewManager {
  private mainWindow: BrowserWindow
  private store: AppStore
  private pluginAdapter?: PluginViewAdapter
  private onStateChanged: (state: AppsState) => void

  private manifestApps: LeftAppItem[] = []
  private pluginApps: LeftAppItem[] = []
  private manifestVersion = '1.0.0'
  private lastManifestSync: number | null = null
  private activeAppId: string | null = null
  private windowStates = new Map<number, WindowViewState>()
  private viewerCardUrl: string | null = null
  private playerUrl: string | null = null
  private playerMuted = false
  private viewerCardSignedIn = false
  private twitchLoginWin: BrowserWindow | null = null
  private loadingAppId: string | null = null
  private appErrors: Record<string, string> = {}

  private views = new Map<string, WebContentsView>()
  private attachedOwner = new Map<string, BrowserWindow>()
  private preservedUntil = new Map<string, number>()
  private manifestPollTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: {
    mainWindow: BrowserWindow
    store: AppStore
    pluginAdapter?: PluginViewAdapter
    onStateChanged: (state: AppsState) => void
  }) {
    this.mainWindow = options.mainWindow
    this.store = options.store
    this.pluginAdapter = options.pluginAdapter
    this.onStateChanged = options.onStateChanged

    this.loadLocalManifest()
    const savedActive = this.store.getConfig().activeAppId
    const allApps = this.getMergedApps()
    this.activeAppId =
      savedActive && allApps.some((a) => a.id === savedActive)
        ? savedActive
        : allApps[0]?.id ?? null
  }

  start(): void {
    this.configureAppsSession()
    void this.refreshTwitchLoginState()
    void this.refreshManifest()
    // Periodically check remote manifest so new rail apps appear without shell restarts
    this.manifestPollTimer = setInterval(() => {
      void this.refreshManifest()
    }, 120_000)
  }

  private configureAppsSession(): void {
    const ses = session.fromPartition(APPS_PARTITION)
    // Strip Electron/Stagehand tokens so Twitch login & web embeds treat this as standard Chrome.
    const cleanUa = this.mainWindow.webContents
      .getUserAgent()
      .replace(/\s*Electron\/\S+/gi, '')
      .replace(/\s*stagehand\/\S+/gi, '')
      .trim()
    if (cleanUa) {
      ses.setUserAgent(cleanUa)
    }

    ses.cookies.on('changed', (_event, cookie) => {
      if (cookie.name === 'auth-token' && cookie.domain?.includes('twitch.tv')) {
        void this.refreshTwitchLoginState(true)
      }
    })
  }

  private async refreshTwitchLoginState(reloadViewerOnLogin = false): Promise<void> {
    try {
      const ses = session.fromPartition(APPS_PARTITION)
      const cookies = await ses.cookies.get({ domain: 'twitch.tv', name: 'auth-token' })
      const signedIn = cookies.some((c) => Boolean(c.value))
      if (signedIn === this.viewerCardSignedIn) return
      const justSignedIn = signedIn && !this.viewerCardSignedIn
      this.viewerCardSignedIn = signedIn
      if (justSignedIn) {
        if (this.twitchLoginWin && !this.twitchLoginWin.isDestroyed()) {
          this.twitchLoginWin.close()
          this.twitchLoginWin = null
        }
        if (reloadViewerOnLogin && this.viewerCardUrl) {
          const existing = this.views.get(VIEWER_CARD_VIEW_ID)
          if (existing && !existing.webContents.isDestroyed()) {
            this.loadingAppId = VIEWER_CARD_VIEW_ID
            void existing.webContents.loadURL(this.viewerCardUrl)
          }
        }
      }
      this.emitState()
    } catch {
      // ignore cookie read errors
    }
  }

  dispose(): void {
    if (this.manifestPollTimer) {
      clearInterval(this.manifestPollTimer)
      this.manifestPollTimer = null
    }
    if (this.twitchLoginWin && !this.twitchLoginWin.isDestroyed()) {
      this.twitchLoginWin.close()
      this.twitchLoginWin = null
    }
    for (const [id] of this.views) {
      this.destroyView(id)
    }
  }

  private loadLocalManifest(): void {
    const candidates = [
      join(process.cwd(), 'apps.manifest.json'),
      join(app.getAppPath(), 'apps.manifest.json')
    ]
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue
      try {
        const parsed = JSON.parse(readFileSync(candidate, 'utf-8')) as AppsManifest
        if (Array.isArray(parsed.apps)) {
          this.manifestVersion = parsed.version || '1.0.0'
          this.manifestApps = parsed.apps.map((item) => ({
            ...item,
            icon: normalizeAppIcon((item as { icon?: unknown }).icon),
            source: 'manifest' as const
          }))
          return
        }
      } catch (err) {
        console.error('[AppViewManager] Failed to read local manifest:', err)
      }
    }
  }

  setPluginItems(items: LeftAppItem[], reloadPluginId?: string): void {
    const nextIds = new Set(items.map((i) => i.id))
    // Tear down views for disabled/uninstalled plugins
    for (const prev of this.pluginApps) {
      if (!nextIds.has(prev.id)) {
        this.destroyView(prev.id)
        if (this.activeAppId === prev.id) {
          this.activeAppId = null
          this.store.updateConfig({ activeAppId: null })
        }
      }
    }

    // Tear down any plugin-setup:<pluginId> views whose plugin is disabled, uninstalled,
    // or no longer declares a valid setupUi (including setup-only plugins with no rail panel).
    for (const viewId of Array.from(this.views.keys())) {
      if (viewId.startsWith(PLUGIN_SETUP_SLOT_PREFIX)) {
        const pluginId = viewId.slice(PLUGIN_SETUP_SLOT_PREFIX.length)
        if (!pluginId || !this.pluginAdapter?.getPluginSetupUrl?.(pluginId)) {
          this.destroySingleView(viewId)
        }
      }
    }

    this.pluginApps = items

    // Restore persisted active plugin tab across restarts (plugins register after AppViewManager constructor)
    if (this.activeAppId === null) {
      const savedActive = this.store.getConfig().activeAppId
      if (savedActive && nextIds.has(savedActive)) {
        this.activeAppId = savedActive
      }
    }

    // If a plugin was just updated/reloaded, refresh its open panel & setup views ignoring HTTP cache
    if (reloadPluginId) {
      const targetId = `${PLUGIN_PANEL_PREFIX}${reloadPluginId}`
      const view = this.views.get(targetId)
      const item = items.find((i) => i.id === targetId)
      if (view && !view.webContents.isDestroyed() && item) {
        delete this.appErrors[targetId]
        this.loadingAppId = targetId
        const currentUrl = view.webContents.getURL()
        if (currentUrl && currentUrl.split('?')[0].split('#')[0] === item.url) {
          view.webContents.reloadIgnoringCache()
        } else {
          void view.webContents.loadURL(item.url)
        }
      }
      this.reloadPluginSetupView(reloadPluginId)
    }

    this.syncVisibility()
    this.emitState()
  }

  private getMergedApps(): LeftAppItem[] {
    const customApps = this.store.getConfig().customApps.map((a) => ({
      ...a,
      source: 'custom' as const
    }))
    const seen = new Set<string>()
    const merged: LeftAppItem[] = []
    for (const item of [...this.pluginApps, ...this.manifestApps, ...customApps]) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        merged.push(item)
      }
    }
    return merged
  }

  getState(): AppsState {
    return {
      apps: this.getMergedApps(),
      activeAppId: this.activeAppId,
      manifestUrl: this.store.getConfig().manifestUrl,
      manifestVersion: this.manifestVersion,
      lastManifestSync: this.lastManifestSync,
      loadedAppIds: Array.from(this.views.keys()).filter(
        (id) =>
          id !== VIEWER_CARD_VIEW_ID &&
          id !== TWITCH_PLAYER_VIEW_ID &&
          !id.startsWith(PLUGIN_SETUP_SLOT_PREFIX)
      ),
      loadingAppId: this.loadingAppId,
      appErrors: { ...this.appErrors },
      viewerCardSignedIn: this.viewerCardSignedIn
    }
  }

  private emitState(): void {
    this.onStateChanged(this.getState())
  }

  async refreshManifest(): Promise<ActionResult<AppsState>> {
    const url = this.store.getConfig().manifestUrl?.trim()
    if (!url) {
      return { ok: true, data: this.getState() }
    }

    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 8000)
      const res = await fetch(url, {
        cache: 'no-store',
        signal: controller.signal
      })
      clearTimeout(timeout)

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }

      const parsed = (await res.json()) as AppsManifest
      if (!Array.isArray(parsed.apps)) {
        throw new Error('Manifest missing apps array')
      }

      const prevVersion = this.manifestVersion
      const prevUrls = new Map(this.manifestApps.map((a) => [a.id, a.url]))

      this.manifestVersion = parsed.version || this.manifestVersion
      this.manifestApps = parsed.apps.map((item) => ({
        ...item,
        icon: normalizeAppIcon((item as { icon?: unknown }).icon),
        source: 'manifest' as const
      }))
      this.lastManifestSync = Date.now()

      // If an existing app's URL changed in the manifest, reload just that app
      for (const appItem of this.manifestApps) {
        const oldUrl = prevUrls.get(appItem.id)
        if (oldUrl && oldUrl !== appItem.url && this.views.has(appItem.id)) {
          void this.views.get(appItem.id)?.webContents.loadURL(appItem.url)
        }
      }

      // If manifest version changed and an app is active, reload active view only
      if (prevVersion !== this.manifestVersion && this.activeAppId) {
        const activeView = this.views.get(this.activeAppId)
        if (activeView) {
          activeView.webContents.reload()
        }
      }

      this.emitState()
      return { ok: true, data: this.getState() }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, error: message, data: this.getState() }
    }
  }

  async setManifestUrl(url: string): Promise<ActionResult<AppsState>> {
    this.store.updateConfig({ manifestUrl: url.trim() })
    this.emitState()
    if (!url.trim()) {
      return { ok: true, data: this.getState() }
    }
    return this.refreshManifest()
  }

  addCustomApp(input: {
    name: string
    url: string
    icon: AppIcon
    description?: string
    keepAlive?: boolean
  }): ActionResult<AppsState> {
    let normalizedUrl = input.url.trim()
    if (!/^https?:\/\//i.test(normalizedUrl)) {
      normalizedUrl = `https://${normalizedUrl}`
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(normalizedUrl)
    } catch {
      return { ok: false, error: 'Please enter a valid URL.' }
    }

    const icon: AppIcon = normalizeAppIcon(input.icon)
    if (icon.type === 'favicon' && !icon.url) {
      icon.url = this.buildDefaultFaviconUrl(parsedUrl)
    }

    const id = `custom-${Date.now().toString(36)}`
    const newApp: LeftAppItem = {
      id,
      name: input.name.trim() || parsedUrl.hostname.replace(/^www\./, ''),
      description: input.description?.trim() || undefined,
      kind: 'webview',
      icon,
      url: normalizedUrl,
      keepAlive: input.keepAlive ?? true,
      source: 'custom'
    }

    const existing = this.store.getConfig().customApps
    this.store.updateConfig({ customApps: [...existing, newApp] })
    this.selectApp(id)
    return { ok: true, data: this.getState() }
  }

  updateCustomApp(input: {
    id: string
    name?: string
    url?: string
    icon?: AppIcon
    description?: string
    keepAlive?: boolean
  }): ActionResult<AppsState> {
    const existing = this.store.getConfig().customApps
    const idx = existing.findIndex((a) => a.id === input.id)
    if (idx === -1) {
      return { ok: false, error: 'App not found.' }
    }

    const prev = existing[idx]
    let nextUrl = prev.url
    if (input.url !== undefined) {
      let normalized = input.url.trim()
      if (!/^https?:\/\//i.test(normalized)) normalized = `https://${normalized}`
      try {
        new URL(normalized)
        nextUrl = normalized
      } catch {
        return { ok: false, error: 'Please enter a valid URL.' }
      }
    }

    const nextIcon = input.icon ? normalizeAppIcon(input.icon) : prev.icon
    if (nextIcon.type === 'favicon' && !nextIcon.url) {
      try {
        nextIcon.url = this.buildDefaultFaviconUrl(new URL(nextUrl))
      } catch {
        // ignore
      }
    }

    const updated: LeftAppItem = {
      ...prev,
      name: input.name !== undefined ? input.name.trim() || prev.name : prev.name,
      description:
        input.description !== undefined ? input.description.trim() || undefined : prev.description,
      url: nextUrl,
      icon: nextIcon,
      keepAlive: input.keepAlive ?? prev.keepAlive
    }

    const nextList = [...existing]
    nextList[idx] = updated
    this.store.updateConfig({ customApps: nextList })

    if (prev.url !== nextUrl && this.views.has(updated.id)) {
      void this.views.get(updated.id)?.webContents.loadURL(nextUrl)
    }

    this.emitState()
    return { ok: true, data: this.getState() }
  }

  async fetchFavicon(rawUrl: string): Promise<string | null> {
    let normalized = rawUrl.trim()
    if (!normalized) return null
    if (!/^https?:\/\//i.test(normalized)) {
      normalized = `https://${normalized}`
    }
    let parsed: URL
    try {
      parsed = new URL(normalized)
    } catch {
      return null
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3500)
    try {
      let currentUrl = parsed
      let res: Response | null = null

      for (let redirects = 0; redirects <= MAX_FAVICON_REDIRECTS; redirects++) {
        res = await fetch(currentUrl.toString(), {
          signal: controller.signal,
          redirect: 'manual'
        })
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location')
          await res.body?.cancel().catch(() => {})
          if (!location || redirects === MAX_FAVICON_REDIRECTS) {
            res = null
            break
          }
          const nextUrl = new URL(location, currentUrl.toString())
          if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
            res = null
            break
          }
          currentUrl = nextUrl
          continue
        }
        break
      }

      if (res && res.ok) {
        let html = ''
        if (res.body) {
          const reader = res.body.getReader()
          const decoder = new TextDecoder('utf-8')
          let totalBytes = 0
          try {
            while (totalBytes < MAX_FAVICON_HTML_BYTES) {
              const { done, value } = await reader.read()
              if (done) break
              if (!value || value.byteLength === 0) continue
              const remaining = MAX_FAVICON_HTML_BYTES - totalBytes
              const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
              totalBytes += slice.byteLength
              html += decoder.decode(slice, { stream: totalBytes < MAX_FAVICON_HTML_BYTES })
              if (totalBytes >= MAX_FAVICON_HTML_BYTES) {
                await reader.cancel().catch(() => {})
                break
              }
            }
            html += decoder.decode()
          } finally {
            reader.releaseLock()
          }
        }

        const linkRegex = /<link\b[^>]*rel=["'][^"']*(?:apple-touch-icon|icon)[^"']*["'][^>]*>/gi
        const matches = html.match(linkRegex) ?? []
        for (const tag of matches) {
          const hrefMatch = tag.match(/href=["']([^"']+)["']/i)
          if (hrefMatch?.[1]) {
            try {
              const resolved = new URL(hrefMatch[1], currentUrl.toString())
              if (resolved.protocol === 'https:' || resolved.protocol === 'http:') {
                return resolved.toString()
              }
            } catch {
              // try next match
            }
          }
        }
      } else if (res) {
        await res.body?.cancel().catch(() => {})
      }
    } catch {
      // Fall back to default favicon URL
    } finally {
      clearTimeout(timer)
    }

    return this.buildDefaultFaviconUrl(parsed)
  }

  private buildDefaultFaviconUrl(parsed: URL): string {
    const host = parsed.hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) {
      return `${parsed.origin}/favicon.ico`
    }
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`
  }

  private captureLiveFavicon(appId: string, faviconUrl: string): void {
    if (!faviconUrl || !/^https?:\/\//i.test(faviconUrl)) return
    const customApps = this.store.getConfig().customApps
    const idx = customApps.findIndex((a) => a.id === appId)
    if (idx !== -1) {
      const current = customApps[idx]
      if (current.icon.type === 'favicon' && current.icon.url !== faviconUrl) {
        const nextList = [...customApps]
        nextList[idx] = { ...current, icon: { type: 'favicon', url: faviconUrl } }
        this.store.updateConfig({ customApps: nextList })
        this.emitState()
      }
      return
    }
    const mIdx = this.manifestApps.findIndex((a) => a.id === appId)
    if (mIdx !== -1) {
      const current = this.manifestApps[mIdx]
      if (current.icon.type === 'favicon' && current.icon.url !== faviconUrl) {
        this.manifestApps[mIdx] = { ...current, icon: { type: 'favicon', url: faviconUrl } }
        this.emitState()
      }
    }
  }

  removeCustomApp(appId: string): AppsState {
    const existing = this.store.getConfig().customApps
    const next = existing.filter((a) => a.id !== appId)
    this.store.updateConfig({ customApps: next })
    this.destroyView(appId)
    if (this.activeAppId === appId) {
      const merged = this.getMergedApps()
      this.activeAppId = merged[0]?.id ?? null
      this.store.updateConfig({ activeAppId: this.activeAppId })
      this.syncVisibility()
    }
    this.emitState()
    return this.getState()
  }

  selectApp(appId: string | null): AppsState {
    const prevId = this.activeAppId
    if (prevId && prevId !== appId) {
      const prevApp = this.getMergedApps().find((a) => a.id === prevId)
      if (prevApp && !prevApp.keepAlive) {
        this.destroyView(prevId)
      }
    }

    this.activeAppId = appId
    this.store.updateConfig({ activeAppId: appId })
    this.syncVisibility()
    this.emitState()
    return this.getState()
  }

  private reloadPluginSetupView(pluginId: string): boolean {
    if (!pluginId) return false
    const setupId = `${PLUGIN_SETUP_SLOT_PREFIX}${pluginId}`
    const setupView = this.views.get(setupId)
    if (!setupView) return false
    const setupUrl = this.pluginAdapter?.getPluginSetupUrl?.(pluginId)
    if (!setupUrl || setupView.webContents.isDestroyed()) {
      this.destroySingleView(setupId)
      return true
    }
    delete this.appErrors[setupId]
    const currentUrl = setupView.webContents.getURL()
    if (currentUrl && currentUrl.split('?')[0].split('#')[0] === setupUrl) {
      setupView.webContents.reloadIgnoringCache()
    } else {
      void setupView.webContents.loadURL(setupUrl)
    }
    return true
  }

  reloadApp(appId: string): void {
    if (appId.startsWith(PLUGIN_SETUP_SLOT_PREFIX)) {
      const pluginId = appId.slice(PLUGIN_SETUP_SLOT_PREFIX.length)
      if (this.reloadPluginSetupView(pluginId)) {
        if (this.views.has(appId)) {
          this.loadingAppId = appId
        }
        this.emitState()
        return
      }
      if (this.isAppReferencedInAnyWindow(appId)) {
        delete this.appErrors[appId]
        this.syncVisibility()
        this.emitState()
      }
      return
    }

    const view = this.views.get(appId)
    let stateChanged = false
    if (view && !view.webContents.isDestroyed()) {
      delete this.appErrors[appId]
      this.loadingAppId = appId
      stateChanged = true
      view.webContents.reloadIgnoringCache()
    } else if (this.activeAppId === appId || this.isAppReferencedInAnyWindow(appId)) {
      delete this.appErrors[appId]
      this.syncVisibility()
      stateChanged = true
    }

    if (appId.startsWith(PLUGIN_PANEL_PREFIX)) {
      const pluginId = appId.slice(PLUGIN_PANEL_PREFIX.length)
      if (this.reloadPluginSetupView(pluginId)) {
        stateChanged = true
      }
    }

    if (stateChanged) {
      this.emitState()
    }
  }

  destroyAppView(appId: string): void {
    this.destroyView(appId)
    this.emitState()
  }

  unloadApp(appId: string): AppsState {
    this.destroyView(appId)
    if (this.activeAppId === appId) {
      this.activeAppId = null
      this.store.updateConfig({ activeAppId: null })
    }
    this.emitState()
    return this.getState()
  }

  private getWindowState(win: BrowserWindow): WindowViewState {
    let state = this.windowStates.get(win.id)
    if (!state) {
      state = {
        window: win,
        visibleBounds: new Map(),
        occludedIds: new Set(),
        overlayActive: false
      }
      this.windowStates.set(win.id, state)
    } else {
      state.window = win
    }
    return state
  }

  /** Clean up tracked native-view slots when a secondary/popout window closes. */
  unregisterWindow(winId: number): void {
    const state = this.windowStates.get(winId)
    this.windowStates.delete(winId)
    for (const [appId, owner] of Array.from(this.attachedOwner.entries())) {
      if (owner.isDestroyed() || owner.id === winId) {
        this.detachView(appId)
      }
    }
    if (state) {
      const merged = this.getMergedApps()
      for (const appId of new Set([...state.visibleBounds.keys(), ...state.occludedIds])) {
        if (!this.isAppReferencedInAnyWindow(appId)) {
          const appItem = merged.find((a) => a.id === appId)
          if (appItem && !appItem.keepAlive) {
            this.destroyView(appId)
          }
        }
      }
    }
    this.syncVisibility()
  }

  /**
   * Temporarily prevents a live view from being destroyed while its tab is being
   * transferred between windows (popout creation or cross-window dock), so even
   * non-keepAlive webviews reparent seamlessly without reloading.
   */
  preserveDuringTransfer(appId: string, durationMs = 5000): void {
    this.preservedUntil.set(appId, Date.now() + durationMs)
  }

  private isAppReferencedInAnyWindow(appId: string): boolean {
    const keepUntil = this.preservedUntil.get(appId)
    if (keepUntil !== undefined) {
      if (keepUntil > Date.now()) return true
      this.preservedUntil.delete(appId)
    }
    for (const ws of this.windowStates.values()) {
      if (ws.window.isDestroyed()) continue
      if (ws.visibleBounds.has(appId) || ws.occludedIds.has(appId)) return true
    }
    return false
  }

  /**
   * Atomically syncs multiple simultaneously visible native plugin/website panels
   * for the modular tiling/docking layout across Main and any Popout windows.
   */
  syncVisibleBounds(
    boundsByAppId: Record<string, RectBounds>,
    occludedAppIds?: string[],
    targetWindow: BrowserWindow = this.mainWindow
  ): void {
    if (!targetWindow || targetWindow.isDestroyed()) return
    const winState = this.getWindowState(targetWindow)
    const prevIds = new Set([...winState.visibleBounds.keys(), ...winState.occludedIds])
    const occluded = new Set(occludedAppIds ?? [])
    winState.visibleBounds.clear()
    winState.occludedIds = occluded

    for (const [appId, rect] of Object.entries(boundsByAppId ?? {})) {
      if (!rect) continue
      const normalized: RectBounds = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height))
      }
      if (normalized.width > 40 && normalized.height > 40) {
        winState.visibleBounds.set(appId, normalized)
      }
    }

    // Destroy non-keepAlive views that are no longer docked in any window (skip views
    // that are merely hidden behind a temporary floating overlay like a popover).
    const merged = this.getMergedApps()
    for (const prevId of prevIds) {
      if (!this.isAppReferencedInAnyWindow(prevId)) {
        const appItem = merged.find((a) => a.id === prevId)
        if (appItem && !appItem.keepAlive) {
          this.destroyView(prevId)
        }
      }
    }

    this.syncVisibility()
  }

  setOverlayActive(active: boolean, targetWindow: BrowserWindow = this.mainWindow): void {
    if (!targetWindow || targetWindow.isDestroyed()) return
    const winState = this.getWindowState(targetWindow)
    winState.overlayActive = active
    this.syncVisibility()
  }

  /**
   * Navigates (or clears) the embedded native Twitch Viewer Card view.
   * Shares `persist:stagehand-apps` so it uses the user's existing Twitch login.
   */
  setViewerCardUrl(url: string | null): void {
    if (!url) {
      this.viewerCardUrl = null
      this.destroyView(VIEWER_CARD_VIEW_ID)
      this.emitState()
      return
    }
    if (!isValidTwitchViewerCardUrl(url)) return
    if (this.viewerCardUrl === url) {
      this.syncVisibility()
      return
    }
    this.viewerCardUrl = url
    delete this.appErrors[VIEWER_CARD_VIEW_ID]
    const existing = this.views.get(VIEWER_CARD_VIEW_ID)
    if (existing && !existing.webContents.isDestroyed()) {
      this.loadingAppId = VIEWER_CARD_VIEW_ID
      void existing.webContents.loadURL(url)
      this.emitState()
    }
    this.syncVisibility()
  }

  /**
   * Loads the embedded Twitch Player WebContentsView for a channel login.
   * Shares `persist:stagehand-apps` so Twitch login cookies (Turbo / Subs) carry over.
   */
  loadTwitchPlayer(channelLogin: string): ActionResult {
    const clean = channelLogin.trim().replace(/^[@#]/, '').toLowerCase()
    if (!VALID_TWITCH_LOGIN_RE.test(clean)) {
      return { ok: false, error: 'Enter a valid Twitch channel name.' }
    }
    const url = `https://player.twitch.tv/?channel=${encodeURIComponent(clean)}&parent=player.twitch.tv&muted=false`
    if (this.playerUrl === url) {
      this.syncVisibility()
      return { ok: true }
    }
    this.playerUrl = url
    delete this.appErrors[TWITCH_PLAYER_VIEW_ID]
    const existing = this.views.get(TWITCH_PLAYER_VIEW_ID)
    if (existing && !existing.webContents.isDestroyed()) {
      existing.webContents.setAudioMuted(this.playerMuted)
      this.loadingAppId = TWITCH_PLAYER_VIEW_ID
      void existing.webContents.loadURL(url)
      this.emitState()
    }
    this.syncVisibility()
    return { ok: true }
  }

  clearTwitchPlayer(): void {
    this.playerUrl = null
    this.destroyView(TWITCH_PLAYER_VIEW_ID)
    this.emitState()
  }

  setTwitchPlayerMuted(muted: boolean): void {
    this.playerMuted = Boolean(muted)
    const view = this.views.get(TWITCH_PLAYER_VIEW_ID)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.setAudioMuted(this.playerMuted)
    }
  }

  reloadTwitchPlayer(): void {
    const view = this.views.get(TWITCH_PLAYER_VIEW_ID)
    if (view && !view.webContents.isDestroyed()) {
      delete this.appErrors[TWITCH_PLAYER_VIEW_ID]
      this.loadingAppId = TWITCH_PLAYER_VIEW_ID
      view.webContents.reloadIgnoringCache()
      this.emitState()
      this.syncVisibility()
    }
  }

  /** Opens Twitch sign-in in the shared `persist:stagehand-apps` session for Viewer Card history. */
  openTwitchWebLogin(): void {
    if (this.twitchLoginWin && !this.twitchLoginWin.isDestroyed()) {
      this.twitchLoginWin.focus()
      return
    }
    const win = new BrowserWindow({
      width: 520,
      height: 720,
      minWidth: 420,
      minHeight: 540,
      backgroundColor: '#0e0e10',
      icon: resolveAppIconPath(),
      autoHideMenuBar: true,
      title: 'Sign in to Twitch — Stagehand',
      webPreferences: {
        partition: APPS_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.twitchLoginWin = win
    win.on('closed', () => {
      if (this.twitchLoginWin === win) this.twitchLoginWin = null
      void this.refreshTwitchLoginState(true)
    })
    void win.loadURL('https://www.twitch.tv/login')
  }

  /** Opens the native Twitch Viewer Card in a compact floating window. */
  popoutViewerCard(url: string, title?: string): void {
    if (!isValidTwitchViewerCardUrl(url)) return
    const popout = new BrowserWindow({
      width: 410,
      height: 640,
      minWidth: 340,
      minHeight: 460,
      backgroundColor: '#0b0b0b',
      icon: resolveAppIconPath(),
      autoHideMenuBar: true,
      title: title ? `${title} — Twitch Viewer Card` : 'Twitch Viewer Card',
      webPreferences: {
        partition: APPS_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    const applyTheme = () => {
      void popout.webContents.insertCSS(VIEWER_CARD_THEME_CSS).catch(() => {})
    }
    popout.webContents.on('dom-ready', applyTheme)
    popout.webContents.on('did-finish-load', applyTheme)
    popout.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
      if (/^https?:\/\//i.test(nextUrl)) {
        void shell.openExternal(nextUrl)
      }
      return { action: 'deny' }
    })
    void popout.loadURL(url)
  }

  private getOrCreateView(appItem: LeftAppItem): WebContentsView {
    const existing = this.views.get(appItem.id)
    if (existing && !existing.webContents.isDestroyed()) return existing
    if (existing) {
      this.detachView(appItem.id)
      this.views.delete(appItem.id)
    }

    const isPluginSetupView = appItem.id.startsWith(PLUGIN_SETUP_SLOT_PREFIX)
    const isSandboxedPlugin = appItem.kind === 'plugin' && Boolean(appItem.pluginId)
    let webPreferences: Electron.WebPreferences

    if (isSandboxedPlugin && appItem.pluginId && this.pluginAdapter) {
      const partition = this.pluginAdapter.ensurePartitionLocked(appItem.pluginId)
      webPreferences = {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition,
        preload: this.pluginAdapter.getPluginSandboxPreloadPath()
      }
    } else {
      webPreferences = {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: APPS_PARTITION
      }
    }

    const view = new WebContentsView({ webPreferences })

    if (isSandboxedPlugin && appItem.pluginId && this.pluginAdapter) {
      this.pluginAdapter.registerPanelWebContents(appItem.pluginId, view.webContents)
    }

    view.setBackgroundColor(isPluginSetupView ? '#0c0c0b' : '#0a0a0a')

    if (isSandboxedPlugin && appItem.pluginId) {
      const expectedPluginId = appItem.pluginId.toLowerCase()
      view.webContents.on('will-navigate', (event, navUrl) => {
        try {
          const parsed = new URL(navUrl)
          if (
            parsed.protocol !== `${PLUGIN_SCHEME}:` ||
            parsed.hostname.toLowerCase() !== expectedPluginId
          ) {
            event.preventDefault()
          }
        } catch {
          event.preventDefault()
        }
      })
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    } else {
      // External links open in system browser rather than spawning popup windows
      view.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) {
          void shell.openExternal(url)
        }
        return { action: 'deny' }
      })
    }

    view.webContents.on('did-start-loading', () => {
      this.loadingAppId = appItem.id
      delete this.appErrors[appItem.id]
      this.emitState()
    })

    view.webContents.on('did-stop-loading', () => {
      if (this.loadingAppId === appItem.id) {
        this.loadingAppId = null
      }
      this.emitState()
    })

    if (appItem.id === VIEWER_CARD_VIEW_ID) {
      const applyTheme = () => {
        void view.webContents.insertCSS(VIEWER_CARD_THEME_CSS).catch(() => {})
      }
      view.webContents.on('dom-ready', applyTheme)
      view.webContents.on('did-finish-load', applyTheme)
    } else if (appItem.id === TWITCH_PLAYER_VIEW_ID) {
      view.webContents.setAudioMuted(this.playerMuted)
      // Keep top-level player navigation confined to player.twitch.tv; external clicks
      // still open in the user's system browser via setWindowOpenHandler above.
      view.webContents.on('will-navigate', (event, navUrl) => {
        try {
          const parsed = new URL(navUrl)
          if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'player.twitch.tv') {
            event.preventDefault()
          }
        } catch {
          event.preventDefault()
        }
      })
    }

    if (appItem.id !== TWITCH_PLAYER_VIEW_ID && appItem.id !== VIEWER_CARD_VIEW_ID) {
      view.webContents.on('page-favicon-updated', (_event, favicons) => {
        const best = favicons?.[0]
        if (best) {
          this.captureLiveFavicon(appItem.id, best)
        }
      })
    }

    view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      // Ignore aborted navigations (-3)
      if (!isMainFrame || errorCode === -3) return
      if (this.loadingAppId === appItem.id) {
        this.loadingAppId = null
      }
      this.appErrors[appItem.id] = `${errorDescription} (${errorCode})`
      this.emitState()
    })

    this.views.set(appItem.id, view)
    this.loadingAppId = appItem.id
    void view.webContents.loadURL(appItem.url)
    this.emitState()
    return view
  }

  private detachView(appId: string): void {
    const owner = this.attachedOwner.get(appId)
    if (!owner) return
    const view = this.views.get(appId)
    if (view && !owner.isDestroyed()) {
      try {
        owner.contentView.removeChildView(view)
      } catch {
        // Ignore if already detached
      }
    }
    this.attachedOwner.delete(appId)
  }

  private destroySingleView(appId: string): void {
    const view = this.views.get(appId)
    if (!view) return
    this.detachView(appId)
    try {
      view.webContents.close()
    } catch {
      // Ignore close errors
    }
    this.views.delete(appId)
    for (const ws of this.windowStates.values()) {
      ws.visibleBounds.delete(appId)
      ws.occludedIds.delete(appId)
    }
    delete this.appErrors[appId]
    if (this.loadingAppId === appId) {
      this.loadingAppId = null
    }
  }

  private destroyView(appId: string): void {
    this.destroySingleView(appId)
    if (appId.startsWith(PLUGIN_PANEL_PREFIX)) {
      const pluginId = appId.slice(PLUGIN_PANEL_PREFIX.length)
      if (pluginId) {
        this.destroySingleView(`${PLUGIN_SETUP_SLOT_PREFIX}${pluginId}`)
      }
    }
  }

  private syncVisibility(): void {
    const desired = new Map<string, { window: BrowserWindow; rect: RectBounds }>()
    for (const [winId, ws] of Array.from(this.windowStates.entries())) {
      if (ws.window.isDestroyed()) {
        this.windowStates.delete(winId)
        continue
      }
      if (ws.overlayActive) continue
      for (const [appId, rect] of ws.visibleBounds) {
        if (rect.width > 40 && rect.height > 40 && !this.appErrors[appId]) {
          desired.set(appId, { window: ws.window, rect })
        }
      }
    }

    // Detach any view not in the desired visible set, or moving to another window
    for (const [attachedId, owner] of Array.from(this.attachedOwner.entries())) {
      const target = desired.get(attachedId)
      if (!target || target.window !== owner || owner.isDestroyed()) {
        this.detachView(attachedId)
      }
    }

    if (desired.size === 0) return

    const merged = this.getMergedApps()
    for (const [appId, { window: targetWin, rect }] of desired) {
      if (targetWin.isDestroyed()) continue
      let appItem = merged.find((a) => a.id === appId)
      if (!appItem && appId === VIEWER_CARD_VIEW_ID && this.viewerCardUrl) {
        appItem = {
          id: VIEWER_CARD_VIEW_ID,
          name: 'Viewer Card',
          url: this.viewerCardUrl,
          icon: { type: 'favicon' },
          keepAlive: true,
          source: 'custom'
        }
      } else if (!appItem && appId === TWITCH_PLAYER_VIEW_ID && this.playerUrl) {
        appItem = {
          id: TWITCH_PLAYER_VIEW_ID,
          name: 'Twitch Player',
          url: this.playerUrl,
          icon: { type: 'heroicon', name: 'TvIcon' },
          keepAlive: true,
          source: 'custom'
        }
      } else if (!appItem && appId.startsWith(PLUGIN_SETUP_SLOT_PREFIX)) {
        const pluginId = appId.slice(PLUGIN_SETUP_SLOT_PREFIX.length)
        const setupUrl = pluginId ? this.pluginAdapter?.getPluginSetupUrl?.(pluginId) : null
        if (!setupUrl || !this.pluginAdapter) {
          this.destroySingleView(appId)
          continue
        }
        appItem = {
          id: appId,
          pluginId,
          kind: 'plugin',
          name: `${pluginId} Setup`,
          url: setupUrl,
          icon: { type: 'heroicon', name: 'Cog6ToothIcon' },
          keepAlive: true,
          source: 'plugin'
        }
      }
      if (!appItem) {
        this.detachView(appId)
        continue
      }
      const view = this.getOrCreateView(appItem)
      if (this.attachedOwner.get(appId) !== targetWin) {
        targetWin.contentView.addChildView(view)
        this.attachedOwner.set(appId, targetWin)
      }
      view.setBounds(rect)
    }
  }
}
