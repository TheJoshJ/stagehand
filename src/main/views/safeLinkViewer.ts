import { randomUUID } from 'crypto'
import { BrowserWindow, ipcMain, session, WebContentsView } from 'electron'
import type { ActionResult } from '@shared/types'
import { resolveAppIconPath } from '../appIcon'
import { openSafeExternal } from '../net/safeExternal'
import {
  assertPublicDnsResolution,
  isPrivateOrLocalHost,
  validatePublicHttpUrl
} from '../net/urlGuard'

const TOOLBAR_HEIGHT = 44
const DNS_CACHE_TTL_MS = 60_000
const MAX_DNS_CACHE_ENTRIES = 500

const SHORTENER_HOSTS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rb.gy',
  'cutt.ly',
  'shorturl.at',
  'grabify.link',
  'iplogger.org'
])

interface SafeViewerInstance {
  win: BrowserWindow
  view: WebContentsView
  session: Electron.Session
  initialUrl: string
  currentUrl: string
  title: string
  muted: boolean
  loading: boolean
  canGoBack: boolean
  blockedDownloads: number
  isShortenerOrPunycode: boolean
}

function buildToolbarHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
  <title>Stagehand Safe Viewer</title>
  <style>
    * { box-sizing: border-box; user-select: none; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: #0a0a0a;
      color: #faf9f5;
      font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
      overflow: hidden;
    }
    .bar {
      height: ${TOOLBAR_HEIGHT}px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 10px;
      background: #141413;
      border-bottom: 1px solid #2a2a2a;
      -webkit-app-region: drag;
    }
    .no-drag { -webkit-app-region: no-drag; }
    .shield {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 5px;
      background: rgba(52, 211, 153, 0.12);
      border: 1px solid rgba(52, 211, 153, 0.28);
      color: #6ee7b7;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .url-box {
      flex: 1;
      min-width: 0;
      height: 28px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 9px;
      border-radius: 6px;
      background: #0a0a0a;
      border: 1px solid #2a2a2a;
      font-size: 12px;
      color: #d6d4cc;
    }
    .url-box.warn {
      border-color: rgba(245, 158, 11, 0.55);
    }
    .url-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 11.5px;
      user-select: text;
    }
    .warn-tag {
      font-size: 10px;
      color: #fbbf24;
      font-weight: 600;
      flex-shrink: 0;
    }
    button {
      height: 28px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: #b7b5a9;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
    }
    button:hover:not(:disabled) {
      background: #242422;
      color: #faf9f5;
    }
    button:disabled { opacity: 0.35; cursor: default; }
    button.muted {
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.1);
      border-color: rgba(245, 158, 11, 0.28);
    }
    button.open-btn {
      border-color: #2a2a2a;
      background: #1a1a1a;
      color: #faf9f5;
    }
    button.close-btn:hover {
      background: #c83232;
      color: #fff;
    }
  </style>
</head>
<body>
  <div class="bar">
    <span class="shield" title="Ephemeral memory-only session: no cookies, no logins, no downloads, wiped on close">
      ● Isolated
    </span>
    <button class="no-drag" id="backBtn" title="Back" disabled>←</button>
    <button class="no-drag" id="reloadBtn" title="Reload">↻</button>
    <div class="url-box no-drag" id="urlBox">
      <span class="url-text" id="urlText">Loading…</span>
      <span class="warn-tag" id="warnTag" hidden>Redirect / Shortener</span>
    </div>
    <button class="no-drag muted" id="muteBtn" title="Audio muted by default">Muted</button>
    <button class="no-drag" id="copyBtn" title="Copy current URL">Copy</button>
    <button class="no-drag open-btn" id="extBtn" title="Open in your default browser">Open in Browser ↗</button>
    <button class="no-drag close-btn" id="closeBtn" title="Close and wipe session">✕</button>
  </div>
  <script>
    const api = window.safeLinkBar
    const backBtn = document.getElementById('backBtn')
    const reloadBtn = document.getElementById('reloadBtn')
    const urlBox = document.getElementById('urlBox')
    const urlText = document.getElementById('urlText')
    const warnTag = document.getElementById('warnTag')
    const muteBtn = document.getElementById('muteBtn')
    const copyBtn = document.getElementById('copyBtn')
    const extBtn = document.getElementById('extBtn')
    const closeBtn = document.getElementById('closeBtn')
    let currentUrl = ''

    function render(state) {
      if (!state) return
      currentUrl = state.currentUrl || ''
      urlText.textContent = currentUrl || 'Loading…'
      urlText.title = currentUrl
      backBtn.disabled = !state.canGoBack
      reloadBtn.textContent = state.loading ? '·' : '↻'
      muteBtn.textContent = state.muted ? 'Muted' : 'Audio On'
      muteBtn.classList.toggle('muted', Boolean(state.muted))
      const showWarn = Boolean(state.isShortenerOrPunycode || state.blockedDownloads > 0)
      urlBox.classList.toggle('warn', showWarn)
      warnTag.hidden = !showWarn
      if (state.blockedDownloads > 0) {
        warnTag.textContent = 'Download blocked'
      } else if (state.isShortenerOrPunycode) {
        warnTag.textContent = 'Check URL'
      }
    }

    backBtn.onclick = () => api.goBack()
    reloadBtn.onclick = () => api.reload()
    muteBtn.onclick = () => api.toggleMute()
    extBtn.onclick = () => api.openExternal()
    closeBtn.onclick = () => api.close()
    copyBtn.onclick = () => {
      if (!currentUrl) return
      navigator.clipboard?.writeText(currentUrl).then(() => {
        copyBtn.textContent = 'Copied'
        setTimeout(() => { copyBtn.textContent = 'Copy' }, 1200)
      }).catch(() => {})
    }

    api.onStateChange(render)
    api.getState().then(render)
  </script>
</body>
</html>`
}

export class SafeLinkViewerManager {
  private toolbarPreloadPath: string
  private instancesByToolbarWcId = new Map<number, SafeViewerInstance>()
  private verifiedDnsHosts = new Map<string, number>()
  private inFlightDnsChecks = new Map<string, Promise<boolean>>()
  private ipcRegistered = false

  constructor(toolbarPreloadPath: string) {
    this.toolbarPreloadPath = toolbarPreloadPath
    this.registerIpc()
  }

  private registerIpc(): void {
    if (this.ipcRegistered) return
    this.ipcRegistered = true

    ipcMain.handle('safelink:get-state', (evt) => {
      const inst = this.instancesByToolbarWcId.get(evt.sender.id)
      return inst ? this.serialize(inst) : null
    })

    ipcMain.handle('safelink:toggle-mute', (evt) => {
      const inst = this.instancesByToolbarWcId.get(evt.sender.id)
      if (!inst) return
      inst.muted = !inst.muted
      inst.view.webContents.setAudioMuted(inst.muted)
      this.emitState(inst)
    })

    ipcMain.handle('safelink:go-back', (evt) => {
      const inst = this.instancesByToolbarWcId.get(evt.sender.id)
      if (inst && inst.view.webContents.navigationHistory.canGoBack()) {
        inst.view.webContents.navigationHistory.goBack()
      }
    })

    ipcMain.handle('safelink:reload', (evt) => {
      const inst = this.instancesByToolbarWcId.get(evt.sender.id)
      if (inst) inst.view.webContents.reload()
    })

    ipcMain.handle('safelink:open-external', (evt) => {
      const inst = this.instancesByToolbarWcId.get(evt.sender.id)
      if (inst) {
        openSafeExternal(inst.currentUrl)
      }
    })

    ipcMain.handle('safelink:close', (evt) => {
      const inst = this.instancesByToolbarWcId.get(evt.sender.id)
      if (inst && !inst.win.isDestroyed()) {
        inst.win.close()
      }
    })
  }

  private serialize(inst: SafeViewerInstance) {
    return {
      currentUrl: inst.currentUrl,
      title: inst.title,
      muted: inst.muted,
      loading: inst.loading,
      canGoBack: inst.canGoBack,
      blockedDownloads: inst.blockedDownloads,
      isShortenerOrPunycode: inst.isShortenerOrPunycode
    }
  }

  private emitState(inst: SafeViewerInstance): void {
    if (!inst.win.isDestroyed()) {
      inst.win.webContents.send('safelink:state-changed', this.serialize(inst))
    }
  }

  private checkUrlFlag(rawUrl: string): boolean {
    try {
      const u = new URL(rawUrl)
      const host = u.hostname.toLowerCase().replace(/^www\./, '')
      return SHORTENER_HOSTS.has(host) || host.includes('xn--')
    } catch {
      return false
    }
  }

  private checkPublicDnsCached(hostKey: string): Promise<boolean> {
    const cachedUntil = this.verifiedDnsHosts.get(hostKey)
    if (cachedUntil !== undefined && cachedUntil > Date.now()) {
      return Promise.resolve(true)
    }
    const existing = this.inFlightDnsChecks.get(hostKey)
    if (existing) return existing

    const run = assertPublicDnsResolution(hostKey)
      .then(() => {
        this.verifiedDnsHosts.set(hostKey, Date.now() + DNS_CACHE_TTL_MS)
        if (this.verifiedDnsHosts.size > MAX_DNS_CACHE_ENTRIES) {
          const oldest = this.verifiedDnsHosts.keys().next().value
          if (oldest) this.verifiedDnsHosts.delete(oldest)
        }
        return true
      })
      .catch(() => false)
      .finally(() => {
        if (this.inFlightDnsChecks.get(hostKey) === run) {
          this.inFlightDnsChecks.delete(hostKey)
        }
      })

    this.inFlightDnsChecks.set(hostKey, run)
    return run
  }

  open(rawUrl: string): ActionResult {
    const parsed = validatePublicHttpUrl(rawUrl)
    if (!parsed) {
      return { ok: false, error: 'Blocked unsafe or private URL.' }
    }

    const url = parsed.toString()
    // Ephemeral IN-MEMORY partition (no "persist:" prefix) — wiped completely when closed
    const partitionName = `ephemeral-safelink-${randomUUID()}`
    const ses = session.fromPartition(partitionName, { cache: false })

    // Deny every browser permission (camera, mic, geolocation, notifications, clipboard, etc.)
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)

    // Block all downloads
    ses.on('will-download', (event) => {
      event.preventDefault()
      for (const inst of this.instancesByToolbarWcId.values()) {
        if (inst.session === ses) {
          inst.blockedDownloads++
          this.emitState(inst)
        }
      }
    })

    // Block private/LAN/file/non-HTTP(S) navigation & subresource SSRF (including DNS rebinding)
    ses.webRequest.onBeforeRequest((details, callback) => {
      let u: URL
      try {
        u = new URL(details.url)
      } catch {
        callback({ cancel: true })
        return
      }
      if (u.protocol === 'data:' || u.protocol === 'blob:') {
        callback({ cancel: false })
        return
      }
      if (
        (u.protocol !== 'https:' && u.protocol !== 'http:') ||
        isPrivateOrLocalHost(u.hostname)
      ) {
        callback({ cancel: true })
        return
      }

      const hostKey = u.hostname.toLowerCase()
      const cachedUntil = this.verifiedDnsHosts.get(hostKey)
      if (cachedUntil !== undefined && cachedUntil > Date.now()) {
        callback({ cancel: false })
        return
      }

      void this.checkPublicDnsCached(hostKey).then((allowed) => {
        callback({ cancel: !allowed })
      })
    })

    // Strip Referer header for extra privacy
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders }
      delete headers['Referer']
      delete headers['referer']
      callback({ requestHeaders: headers })
    })

    const win = new BrowserWindow({
      width: 1060,
      height: 760,
      minWidth: 560,
      minHeight: 400,
      frame: false,
      backgroundColor: '#0a0a0a',
      icon: resolveAppIconPath(),
      title: 'Stagehand Safe Viewer',
      webPreferences: {
        preload: this.toolbarPreloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    // Lock down the toolbar window so it can never navigate or spawn popups
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => {
      event.preventDefault()
    })

    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    view.setBackgroundColor('#0a0a0a')
    // Start muted by default to prevent loud audio / screamers on stream
    view.webContents.setAudioMuted(true)

    const inst: SafeViewerInstance = {
      win,
      view,
      session: ses,
      initialUrl: url,
      currentUrl: url,
      title: 'Safe Viewer',
      muted: true,
      loading: true,
      canGoBack: false,
      blockedDownloads: 0,
      isShortenerOrPunycode: this.checkUrlFlag(url)
    }

    const toolbarWcId = win.webContents.id
    this.instancesByToolbarWcId.set(toolbarWcId, inst)

    const syncViewBounds = () => {
      if (win.isDestroyed()) return
      const [w, h] = win.getContentSize()
      view.setBounds({
        x: 0,
        y: TOOLBAR_HEIGHT,
        width: Math.max(0, w),
        height: Math.max(0, h - TOOLBAR_HEIGHT)
      })
    }

    win.contentView.addChildView(view)
    syncViewBounds()
    win.on('resize', syncViewBounds)

    // Keep popup links inside the same sandboxed view (never spawn unsandboxed popups)
    view.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
      const safeNext = validatePublicHttpUrl(nextUrl)
      if (safeNext) {
        void view.webContents.loadURL(safeNext.toString())
      }
      return { action: 'deny' }
    })

    // Block top-level navigations to non-HTTP(S) schemes or private/local hosts
    view.webContents.on('will-navigate', (event, nextUrl) => {
      if (!validatePublicHttpUrl(nextUrl)) {
        event.preventDefault()
      }
    })

    const updateNav = (nextUrl?: string) => {
      if (nextUrl) {
        inst.currentUrl = nextUrl
        inst.isShortenerOrPunycode = this.checkUrlFlag(nextUrl)
      }
      inst.canGoBack = view.webContents.navigationHistory.canGoBack()
      this.emitState(inst)
    }

    view.webContents.on('did-start-loading', () => {
      inst.loading = true
      this.emitState(inst)
    })
    view.webContents.on('did-stop-loading', () => {
      inst.loading = false
      updateNav(view.webContents.getURL())
    })
    view.webContents.on('did-navigate', (_e, nextUrl) => updateNav(nextUrl))
    view.webContents.on('did-navigate-in-page', (_e, nextUrl) => updateNav(nextUrl))
    view.webContents.on('page-title-updated', (_e, title) => {
      inst.title = title || 'Safe Viewer'
      if (!win.isDestroyed()) win.setTitle(`${inst.title} — Stagehand Safe Viewer`)
    })

    win.on('closed', () => {
      this.instancesByToolbarWcId.delete(toolbarWcId)
      try {
        view.webContents.close()
      } catch {
        // ignore
      }
      void ses.clearStorageData()
      void ses.clearCache()
    })

    const toolbarDataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(buildToolbarHtml())}`
    void win.loadURL(toolbarDataUrl)
    void view.webContents.loadURL(url)
    return { ok: true }
  }

  dispose(): void {
    for (const inst of Array.from(this.instancesByToolbarWcId.values())) {
      if (!inst.win.isDestroyed()) {
        inst.win.destroy()
      }
    }
    this.instancesByToolbarWcId.clear()
  }
}
