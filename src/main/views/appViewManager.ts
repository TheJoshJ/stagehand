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
import { normalizeAppIcon, type AppStore } from '../store'

const TRUSTED_BRIDGE_HOSTS = ['localhost', '127.0.0.1']
export const VIEWER_CARD_VIEW_ID = '__twitch-viewer-card__'
const APPS_PARTITION = 'persist:stagehand-apps'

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

function isTrustedOrigin(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return TRUSTED_BRIDGE_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    )
  } catch {
    return false
  }
}

export interface PluginViewAdapter {
  getPluginSandboxPreloadPath: () => string
  ensurePartitionLocked: (pluginId: string) => string
  registerPanelWebContents: (pluginId: string, wc: WebContents) => void
}

export class AppViewManager {
  private mainWindow: BrowserWindow
  private store: AppStore
  private appBridgePreloadPath: string
  private pluginAdapter?: PluginViewAdapter
  private onStateChanged: (state: AppsState) => void

  private manifestApps: LeftAppItem[] = []
  private pluginApps: LeftAppItem[] = []
  private manifestVersion = '1.0.0'
  private lastManifestSync: number | null = null
  private activeAppId: string | null = null
  private currentBounds: RectBounds | null = null
  private visibleBounds = new Map<string, RectBounds>()
  private occludedIds = new Set<string>()
  private viewerCardUrl: string | null = null
  private viewerCardSignedIn = false
  private twitchLoginWin: BrowserWindow | null = null
  private multiViewMode = false
  private overlayActive = false
  private loadingAppId: string | null = null
  private appErrors: Record<string, string> = {}

  private views = new Map<string, WebContentsView>()
  private attachedViewIds = new Set<string>()
  private manifestPollTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: {
    mainWindow: BrowserWindow
    store: AppStore
    appBridgePreloadPath: string
    pluginAdapter?: PluginViewAdapter
    onStateChanged: (state: AppsState) => void
  }) {
    this.mainWindow = options.mainWindow
    this.store = options.store
    this.appBridgePreloadPath = options.appBridgePreloadPath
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

    this.pluginApps = items

    // Restore persisted active plugin tab across restarts (plugins register after AppViewManager constructor)
    if (this.activeAppId === null) {
      const savedActive = this.store.getConfig().activeAppId
      if (savedActive && nextIds.has(savedActive)) {
        this.activeAppId = savedActive
      }
    }

    // If a plugin was just updated/reloaded, refresh its open panel view ignoring HTTP cache
    if (reloadPluginId) {
      const targetId = `plugin:${reloadPluginId}`
      const view = this.views.get(targetId)
      const item = items.find((i) => i.id === targetId)
      if (view && item) {
        delete this.appErrors[targetId]
        this.loadingAppId = targetId
        view.webContents.reloadIgnoringCache()
      }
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
      loadedAppIds: Array.from(this.views.keys()).filter((id) => id !== VIEWER_CARD_VIEW_ID),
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

    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3500)
      const res = await fetch(parsed.toString(), {
        signal: controller.signal,
        redirect: 'follow'
      })
      clearTimeout(timer)
      if (res.ok) {
        const html = (await res.text()).slice(0, 40_000)
        const linkRegex = /<link\b[^>]*rel=["'][^"']*(?:apple-touch-icon|icon)[^"']*["'][^>]*>/gi
        const matches = html.match(linkRegex) ?? []
        for (const tag of matches) {
          const hrefMatch = tag.match(/href=["']([^"']+)["']/i)
          if (hrefMatch?.[1]) {
            try {
              return new URL(hrefMatch[1], parsed.toString()).toString()
            } catch {
              // try next match
            }
          }
        }
      }
    } catch {
      // Fall back to default favicon URL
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
    if (!faviconUrl) return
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

  reloadApp(appId: string): void {
    const view = this.views.get(appId)
    if (view) {
      delete this.appErrors[appId]
      this.loadingAppId = appId
      this.emitState()
      view.webContents.reloadIgnoringCache()
    } else if (this.activeAppId === appId) {
      this.syncVisibility()
    }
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

  setBounds(bounds: RectBounds | null): void {
    this.multiViewMode = false
    if (bounds) {
      this.currentBounds = {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.max(0, Math.round(bounds.width)),
        height: Math.max(0, Math.round(bounds.height))
      }
    } else {
      this.currentBounds = null
    }
    this.syncVisibility()
  }

  /**
   * Atomically syncs multiple simultaneously visible native plugin/website panels
   * for the modular tiling/docking layout (e.g., two plugins stacked vertically).
   */
  syncVisibleBounds(boundsByAppId: Record<string, RectBounds>, occludedAppIds?: string[]): void {
    this.multiViewMode = true
    const prevIds = new Set([...this.visibleBounds.keys(), ...this.occludedIds])
    const occluded = new Set(occludedAppIds ?? [])
    this.visibleBounds.clear()
    this.occludedIds = occluded

    for (const [appId, rect] of Object.entries(boundsByAppId ?? {})) {
      if (!rect) continue
      const normalized: RectBounds = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height))
      }
      if (normalized.width > 40 && normalized.height > 40) {
        this.visibleBounds.set(appId, normalized)
      }
    }

    // Destroy non-keepAlive views that are no longer docked in any pane (skip views
    // that are merely hidden behind a temporary floating overlay like a popover).
    const merged = this.getMergedApps()
    for (const prevId of prevIds) {
      if (!this.visibleBounds.has(prevId) && !occluded.has(prevId)) {
        const appItem = merged.find((a) => a.id === prevId)
        if (appItem && !appItem.keepAlive) {
          this.destroyView(prevId)
        }
      }
    }

    this.syncVisibility()
  }

  setOverlayActive(active: boolean): void {
    this.overlayActive = active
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
      const useBridge = isTrustedOrigin(appItem.url)
      webPreferences = {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: 'persist:stagehand-apps',
        ...(useBridge ? { preload: this.appBridgePreloadPath } : {})
      }
    }

    const view = new WebContentsView({ webPreferences })

    if (isSandboxedPlugin && appItem.pluginId && this.pluginAdapter) {
      this.pluginAdapter.registerPanelWebContents(appItem.pluginId, view.webContents)
    }

    view.setBackgroundColor('#0a0a0a')

    // External links open in system browser rather than spawning popup windows
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })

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
    }

    view.webContents.on('page-favicon-updated', (_event, favicons) => {
      const best = favicons?.[0]
      if (best) {
        this.captureLiveFavicon(appItem.id, best)
      }
    })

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
    if (!this.attachedViewIds.has(appId)) return
    const view = this.views.get(appId)
    if (view && !this.mainWindow.isDestroyed()) {
      try {
        this.mainWindow.contentView.removeChildView(view)
      } catch {
        // Ignore if already detached
      }
    }
    this.attachedViewIds.delete(appId)
  }

  private detachAllViews(): void {
    for (const appId of Array.from(this.attachedViewIds)) {
      this.detachView(appId)
    }
  }

  private destroyView(appId: string): void {
    const view = this.views.get(appId)
    if (!view) return
    this.detachView(appId)
    try {
      view.webContents.close()
    } catch {
      // Ignore close errors
    }
    this.views.delete(appId)
    this.visibleBounds.delete(appId)
    delete this.appErrors[appId]
    if (this.loadingAppId === appId) {
      this.loadingAppId = null
    }
  }

  private syncVisibility(): void {
    if (this.mainWindow.isDestroyed()) return

    if (this.overlayActive) {
      this.detachAllViews()
      return
    }

    const desired = new Map<string, RectBounds>()
    if (this.multiViewMode) {
      for (const [appId, rect] of this.visibleBounds) {
        if (rect.width > 40 && rect.height > 40 && !this.appErrors[appId]) {
          desired.set(appId, rect)
        }
      }
    } else if (
      this.activeAppId &&
      this.currentBounds &&
      this.currentBounds.width > 40 &&
      this.currentBounds.height > 40 &&
      !this.appErrors[this.activeAppId]
    ) {
      desired.set(this.activeAppId, this.currentBounds)
    }

    // Detach any view not in the desired visible set
    for (const attachedId of Array.from(this.attachedViewIds)) {
      if (!desired.has(attachedId)) {
        this.detachView(attachedId)
      }
    }

    if (desired.size === 0) return

    const merged = this.getMergedApps()
    for (const [appId, rect] of desired) {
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
      }
      if (!appItem) {
        this.detachView(appId)
        continue
      }
      const view = this.getOrCreateView(appItem)
      if (!this.attachedViewIds.has(appId)) {
        this.mainWindow.contentView.addChildView(view)
        this.attachedViewIds.add(appId)
      }
      view.setBounds(rect)
    }
  }
}
