import { app, BrowserWindow, screen, shell, type WebContents } from 'electron'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { IPC } from '@shared/ipc'
import type {
  ActionResult,
  CrossDragFinishResult,
  CrossDragStartInput,
  MainWindowAction,
  PopoutPanelInput,
  PopoutSummary,
  WindowBootstrap,
  WindowState
} from '@shared/types'
import type { AppStore, PersistedPopoutWindow, WindowBoundsConfig } from '../store'

const POPOUT_MIN_WIDTH = 320
const POPOUT_MIN_HEIGHT = 260
const PREVIEW_SHADOW_PAD = 12
const PREVIEW_CARD_W = 248
const PREVIEW_CARD_H = 148
const PREVIEW_WIN_W = PREVIEW_CARD_W + PREVIEW_SHADOW_PAD * 2
const PREVIEW_WIN_H = PREVIEW_CARD_H + PREVIEW_SHADOW_PAD * 2

/**
 * Returns true iff `targetUrl` points to Stagehand's own renderer shell
 * (the dev server origin when unpackaged with `ELECTRON_RENDERER_URL`,
 * or the packaged `renderer/index.html` file URL).
 */
export function isAllowedRendererNavigation(
  targetUrl: string,
  rendererHtmlPath: string
): boolean {
  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return false
  }

  const devRendererUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
  if (devRendererUrl) {
    try {
      return parsed.origin === new URL(devRendererUrl).origin
    } catch {
      return false
    }
  }

  if (parsed.protocol !== 'file:') return false
  try {
    const clean = new URL(parsed.href)
    clean.search = ''
    clean.hash = ''
    const targetPath = resolve(fileURLToPath(clean))
    const expectedPath = resolve(rendererHtmlPath)
    return process.platform === 'win32'
      ? targetPath.toLowerCase() === expectedPath.toLowerCase()
      : targetPath === expectedPath
  } catch {
    return false
  }
}

interface PopoutEntry {
  windowId: string
  win: BrowserWindow
  bootstrap: WindowBootstrap
  panels: string[]
  tree: unknown
  lastBounds: WindowBoundsConfig
  persistTimer: ReturnType<typeof setTimeout> | null
}

interface ActiveCrossDrag {
  sourceWin: BrowserWindow
  panelId: string
  label: string
  width?: number
  height?: number
  hoveredTargetWin: BrowserWindow | null
}

function buildPreviewHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
  <style>
    * { box-sizing: border-box; user-select: none; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: transparent;
      overflow: hidden;
      font-family: 'Figtree', system-ui, -apple-system, 'Segoe UI', sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      width: 100%;
      height: 100%;
      padding: ${PREVIEW_SHADOW_PAD}px;
    }
    .card {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      border-radius: 6px;
      border: 1px solid rgba(200, 50, 50, 0.72);
      background: rgba(12, 12, 11, 0.9);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.7), 0 2px 6px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }
    .bar {
      height: 30px;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 10px;
      background: #131312;
      border-bottom: 1px solid #262624;
    }
    .mark {
      width: 6px;
      height: 6px;
      border-radius: 1px;
      background: #c83232;
      flex-shrink: 0;
    }
    .title {
      font-size: 12px;
      font-weight: 500;
      color: #faf9f5;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .body {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 12px;
      color: #9c9a90;
      font-size: 11.5px;
      letter-spacing: 0.01em;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="bar">
        <span class="mark"></span>
        <span class="title" id="title">Panel</span>
      </div>
      <div class="body" id="hint">Release to pop out</div>
    </div>
  </div>
</body>
</html>`
}

function extractPanelsFromTree(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out
  const v = node as Record<string, unknown>
  if (v.type === 'pane' && Array.isArray(v.tabs)) {
    for (const t of v.tabs) {
      if (typeof t === 'string' && t.length > 0 && !out.includes(t)) out.push(t)
    }
  } else if (v.type === 'split' && Array.isArray(v.children)) {
    for (const child of v.children) {
      extractPanelsFromTree(child, out)
    }
  }
  return out
}

function defaultSizeForPanel(panelId: string, requestedW?: number, requestedH?: number): {
  width: number
  height: number
} {
  if (
    typeof requestedW === 'number' &&
    typeof requestedH === 'number' &&
    Number.isFinite(requestedW) &&
    Number.isFinite(requestedH) &&
    requestedW >= POPOUT_MIN_WIDTH &&
    requestedH >= POPOUT_MIN_HEIGHT
  ) {
    return {
      width: Math.min(920, Math.max(POPOUT_MIN_WIDTH, Math.round(requestedW))),
      height: Math.min(840, Math.max(POPOUT_MIN_HEIGHT, Math.round(requestedH)))
    }
  }
  switch (panelId) {
    case 'chat':
      return { width: 420, height: 680 }
    case 'activity':
      return { width: 420, height: 620 }
    case 'controls':
      return { width: 440, height: 640 }
    case 'viewer':
      return { width: 420, height: 640 }
    default:
      return { width: 560, height: 660 }
  }
}

function clampPopoutBounds(input: {
  x?: number
  y?: number
  width: number
  height: number
  anchorWin?: BrowserWindow | null
}): { x: number; y: number; width: number; height: number } {
  const rawW = Math.max(POPOUT_MIN_WIDTH, Math.round(input.width || 440))
  const rawH = Math.max(POPOUT_MIN_HEIGHT, Math.round(input.height || 640))

  let display = screen.getPrimaryDisplay()
  if (
    typeof input.x === 'number' &&
    typeof input.y === 'number' &&
    Number.isFinite(input.x) &&
    Number.isFinite(input.y)
  ) {
    display = screen.getDisplayNearestPoint({ x: Math.round(input.x), y: Math.round(input.y) })
  } else if (input.anchorWin && !input.anchorWin.isDestroyed()) {
    display = screen.getDisplayMatching(input.anchorWin.getBounds())
  }

  const wa = display.workArea
  const width = Math.min(rawW, wa.width)
  const height = Math.min(rawH, wa.height)

  let x: number
  let y: number
  if (
    typeof input.x === 'number' &&
    typeof input.y === 'number' &&
    Number.isFinite(input.x) &&
    Number.isFinite(input.y)
  ) {
    x = Math.round(input.x)
    y = Math.round(input.y)
  } else {
    x = wa.x + Math.round((wa.width - width) / 2)
    y = wa.y + Math.round((wa.height - height) / 2)
  }

  // Keep the full window (especially the top title bar) cleanly inside the workArea
  const clampedX = Math.max(wa.x, Math.min(wa.x + wa.width - width, x))
  const clampedY = Math.max(wa.y, Math.min(wa.y + wa.height - height, y))
  return { x: clampedX, y: clampedY, width, height }
}

/**
 * Lightweight, click-through, non-focusable floating window outline shown
 * while dragging a tab outside any Stagehand window (works across all monitors).
 */
class TearOffPreviewOverlay {
  private win: BrowserWindow | null = null
  private ready = false
  private visible = false
  private pendingLabel: { title: string; hint: string } | null = null
  private lastLabelKey = ''

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    const win = new BrowserWindow({
      width: PREVIEW_WIN_W,
      height: PREVIEW_WIN_H,
      show: false,
      frame: false,
      transparent: true,
      thickFrame: false,
      roundedCorners: false,
      hasShadow: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    win.setIgnoreMouseEvents(true)
    this.win = win
    this.ready = false
    this.lastLabelKey = ''

    win.webContents.once('did-finish-load', () => {
      this.ready = true
      if (this.pendingLabel && !win.isDestroyed()) {
        this.applyLabel(this.pendingLabel.title, this.pendingLabel.hint)
      }
    })

    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(buildPreviewHtml())}`
    void win.loadURL(dataUrl)
    return win
  }

  private applyLabel(title: string, hint: string): void {
    const key = `${title}\0${hint}`
    if (key === this.lastLabelKey) return
    this.lastLabelKey = key
    if (!this.win || this.win.isDestroyed() || !this.ready) return
    const script = `(() => {
      const t = document.getElementById('title');
      const h = document.getElementById('hint');
      if (t) t.textContent = ${JSON.stringify(title)};
      if (h) h.textContent = ${JSON.stringify(hint)};
    })()`
    void this.win.webContents.executeJavaScript(script).catch(() => {})
  }

  showAt(screenX: number, screenY: number, title: string, hint: string): void {
    const win = this.ensureWindow()
    this.pendingLabel = { title, hint }
    if (this.ready) {
      this.applyLabel(title, hint)
    }
    const x = Math.round(screenX - PREVIEW_WIN_W / 2)
    const y = Math.round(screenY - PREVIEW_SHADOW_PAD - 15)
    win.setAlwaysOnTop(true, 'pop-up-menu')
    win.setBounds({ x, y, width: PREVIEW_WIN_W, height: PREVIEW_WIN_H })
    if (!this.visible || !win.isVisible()) {
      this.visible = true
      win.showInactive()
    }
  }

  hide(): void {
    this.visible = false
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide()
    }
  }

  dispose(): void {
    this.visible = false
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.destroy()
      } catch {
        // ignore
      }
    }
    this.win = null
  }
}

export class WindowManager {
  private mainWindow: BrowserWindow | null = null
  private store: AppStore
  private preloadPath: string
  private iconPath?: string
  private onPopoutCreated?: (win: BrowserWindow) => void
  private onPopoutClosed?: (windowId: number) => void
  private onPanelTransferring?: (panelId: string) => void

  private popouts = new Map<string, PopoutEntry>()
  private byWebContentsId = new Map<number, PopoutEntry>()
  private mainPanels: string[] = []
  private focusOrder: BrowserWindow[] = []
  private activeCrossDrag: ActiveCrossDrag | null = null
  private tearOffPreview = new TearOffPreviewOverlay()
  private shuttingDown = false
  private popoutSeq = 0

  constructor(options: {
    store: AppStore
    preloadPath: string
    iconPath?: string
    onPopoutCreated?: (win: BrowserWindow) => void
    onPopoutClosed?: (windowId: number) => void
    onPanelTransferring?: (panelId: string) => void
  }) {
    this.store = options.store
    this.preloadPath = options.preloadPath
    this.iconPath = options.iconPath
    this.onPopoutCreated = options.onPopoutCreated
    this.onPopoutClosed = options.onPopoutClosed
    this.onPanelTransferring = options.onPanelTransferring
  }

  registerMainWindow(win: BrowserWindow): void {
    this.mainWindow = win
    this.shuttingDown = false
    this.trackFocus(win)

    win.on('close', () => {
      // Snapshot open popouts before closing them so they restore on next launch.
      this.shuttingDown = true
      this.persistPopoutsNow()
      this.tearOffPreview.dispose()
      for (const entry of Array.from(this.popouts.values())) {
        if (!entry.win.isDestroyed()) {
          entry.win.close()
        }
      }
    })

    win.on('closed', () => {
      this.untrackFocus(win)
      if (this.mainWindow === win) {
        this.mainWindow = null
      }
    })
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null
  }

  /** Returns true iff `wc` belongs to the main Stagehand window or a tracked popout window. */
  isStagehandWindow(wc: WebContents): boolean {
    if (!wc || wc.isDestroyed()) return false
    if (
      this.mainWindow &&
      !this.mainWindow.isDestroyed() &&
      !this.mainWindow.webContents.isDestroyed() &&
      this.mainWindow.webContents.id === wc.id
    ) {
      return true
    }
    const entry = this.byWebContentsId.get(wc.id)
    return Boolean(
      entry &&
        !entry.win.isDestroyed() &&
        !entry.win.webContents.isDestroyed() &&
        entry.win.webContents.id === wc.id
    )
  }

  /** All live Stagehand renderer windows (main + every popout). */
  getAllWindows(): BrowserWindow[] {
    const list: BrowserWindow[] = []
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      list.push(this.mainWindow)
    }
    for (const entry of this.popouts.values()) {
      if (!entry.win.isDestroyed()) {
        list.push(entry.win)
      }
    }
    return list
  }

  /** Broadcasts an IPC event to the main window and every open popout window. */
  broadcast(channel: string, payload: unknown): void {
    for (const win of this.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload)
      }
    }
  }

  getWindowState(win: BrowserWindow | null): WindowState {
    const config = this.store.getConfig()
    const openAtLogin = app.isPackaged
      ? app.getLoginItemSettings().openAtLogin
      : Boolean(config.openAtLogin)
    if (!win || win.isDestroyed()) {
      return {
        isMaximized: false,
        alwaysOnTop: config.alwaysOnTop,
        openAtLogin
      }
    }
    return {
      isMaximized: win.isMaximized(),
      alwaysOnTop: win.isAlwaysOnTop(),
      openAtLogin
    }
  }

  sendWindowState(win: BrowserWindow): void {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC.WINDOW_STATE_CHANGED, this.getWindowState(win))
    }
  }

  broadcastWindowStates(): void {
    for (const win of this.getAllWindows()) {
      this.sendWindowState(win)
    }
  }

  setAlwaysOnTop(win: BrowserWindow | null, value: boolean): void {
    if (!win || win.isDestroyed()) return
    const next = Boolean(value)
    win.setAlwaysOnTop(next)
    if (win === this.mainWindow) {
      this.store.updateConfig({ alwaysOnTop: next })
    } else if (this.byWebContentsId.has(win.webContents.id)) {
      this.persistPopoutsNow()
    }
    this.sendWindowState(win)
  }

  getBootstrap(win: BrowserWindow | null): WindowBootstrap {
    if (!win || win === this.mainWindow) {
      return { windowId: 'main', isMain: true }
    }
    const entry = this.byWebContentsId.get(win.webContents.id)
    if (entry) {
      return entry.bootstrap
    }
    return { windowId: 'main', isMain: true }
  }

  getPopoutSummary(): PopoutSummary {
    const panels: Record<string, string> = {}
    for (const entry of this.popouts.values()) {
      if (entry.win.isDestroyed()) continue
      for (const panelId of entry.panels) {
        panels[panelId] = entry.windowId
      }
    }
    return { panels }
  }

  private broadcastPopoutSummary(): void {
    this.broadcast(IPC.WINDOW_POPOUTS_CHANGED, this.getPopoutSummary())
  }

  reportLayout(win: BrowserWindow | null, input: { panels: string[]; tree?: unknown }): void {
    if (!win || win.isDestroyed()) return
    const cleanPanels = Array.isArray(input.panels)
      ? input.panels.filter((p): p is string => typeof p === 'string' && p.length > 0)
      : []

    if (win === this.mainWindow) {
      this.mainPanels = cleanPanels
      return
    }

    const entry = this.byWebContentsId.get(win.webContents.id)
    if (!entry) return
    entry.panels = cleanPanels
    if (input.tree !== undefined) {
      entry.tree = input.tree
    }
    this.broadcastPopoutSummary()
    this.schedulePersistPopouts(entry)
  }

  /** Restores previously open popout windows saved on last shutdown. */
  restorePersistedPopouts(): void {
    const saved = this.store.getConfig().popoutWindows
    if (!Array.isArray(saved) || saved.length === 0) return

    for (const item of saved) {
      if (!item || !item.tree) continue
      this.spawnPopoutWindow({
        windowId: item.id,
        bootstrap: {
          windowId: item.id,
          isMain: false,
          initialTree: item.tree
        },
        bounds: item.bounds,
        alwaysOnTop: Boolean(item.alwaysOnTop),
        initialPanels: extractPanelsFromTree(item.tree),
        initialTree: item.tree,
        focus: false
      })
    }
    this.broadcastPopoutSummary()
  }

  /** Opens a panel in a brand-new standalone popout window (or focuses it if already popped out). */
  popoutPanel(sourceWin: BrowserWindow | null, input: PopoutPanelInput): ActionResult {
    const panelId = input.panelId?.trim()
    if (!panelId) {
      return { ok: false, error: 'Missing panel id.' }
    }
    this.onPanelTransferring?.(panelId)

    // If this panel is already the sole tab in an existing popout window, just focus/move it.
    for (const entry of this.popouts.values()) {
      if (entry.win.isDestroyed()) continue
      if (entry.panels.length === 1 && entry.panels[0] === panelId) {
        if (entry.win.isMinimized()) entry.win.restore()
        if (typeof input.screenX === 'number' && typeof input.screenY === 'number') {
          const cur = entry.win.getBounds()
          const next = clampPopoutBounds({
            x: input.screenX - Math.round(cur.width / 2),
            y: input.screenY - 18,
            width: cur.width,
            height: cur.height
          })
          entry.win.setBounds(next)
        }
        entry.win.focus()
        return { ok: true }
      }
    }

    // Remove panel from any other window that currently holds it (except the caller, which removes it itself if needed)
    for (const entry of this.popouts.values()) {
      if (entry.win.isDestroyed() || entry.win === sourceWin) continue
      if (entry.panels.includes(panelId)) {
        entry.win.webContents.send(IPC.WINDOW_REMOVE_PANEL, panelId)
      }
    }
    if (
      this.mainWindow &&
      !this.mainWindow.isDestroyed() &&
      this.mainWindow !== sourceWin &&
      this.mainPanels.includes(panelId)
    ) {
      this.mainWindow.webContents.send(IPC.WINDOW_REMOVE_PANEL, panelId)
    }

    const size = defaultSizeForPanel(panelId, input.width, input.height)
    const x =
      typeof input.screenX === 'number' && Number.isFinite(input.screenX)
        ? Math.round(input.screenX - size.width / 2)
        : undefined
    const y =
      typeof input.screenY === 'number' && Number.isFinite(input.screenY)
        ? Math.round(input.screenY - 18)
        : undefined

    const windowId = `popout-${Date.now().toString(36)}-${++this.popoutSeq}`
    const bounds = clampPopoutBounds({
      x,
      y,
      width: size.width,
      height: size.height,
      anchorWin: sourceWin ?? this.mainWindow
    })

    this.spawnPopoutWindow({
      windowId,
      bootstrap: {
        windowId,
        isMain: false,
        initialPanel: panelId
      },
      bounds,
      alwaysOnTop: false,
      initialPanels: [panelId],
      initialTree: null,
      focus: true
    })

    this.broadcastPopoutSummary()
    return { ok: true }
  }

  private spawnPopoutWindow(opts: {
    windowId: string
    bootstrap: WindowBootstrap
    bounds: WindowBoundsConfig
    alwaysOnTop: boolean
    initialPanels: string[]
    initialTree: unknown
    focus: boolean
  }): BrowserWindow {
    const clamped = clampPopoutBounds({
      x: opts.bounds.x,
      y: opts.bounds.y,
      width: opts.bounds.width,
      height: opts.bounds.height,
      anchorWin: this.mainWindow
    })

    const win = new BrowserWindow({
      width: clamped.width,
      height: clamped.height,
      x: clamped.x,
      y: clamped.y,
      minWidth: POPOUT_MIN_WIDTH,
      minHeight: POPOUT_MIN_HEIGHT,
      frame: false,
      backgroundColor: '#0b0b0b',
      alwaysOnTop: opts.alwaysOnTop,
      show: false,
      title: 'Stagehand',
      icon: this.iconPath,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    const entry: PopoutEntry = {
      windowId: opts.windowId,
      win,
      bootstrap: opts.bootstrap,
      panels: [...opts.initialPanels],
      tree: opts.initialTree,
      lastBounds: {
        x: clamped.x,
        y: clamped.y,
        width: clamped.width,
        height: clamped.height,
        isMaximized: Boolean(opts.bounds.isMaximized)
      },
      persistTimer: null
    }

    const wcId = win.webContents.id
    const browserWinId = win.id

    this.popouts.set(opts.windowId, entry)
    this.byWebContentsId.set(wcId, entry)
    this.trackFocus(win)
    this.onPopoutCreated?.(win)

    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return
      if (opts.bounds.isMaximized) {
        win.maximize()
      }
      if (opts.focus) {
        win.show()
      } else {
        win.showInactive()
      }
    })

    const rendererHtmlPath = join(__dirname, '../renderer/index.html')

    win.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedRendererNavigation(url, rendererHtmlPath)) {
        event.preventDefault()
      }
    })

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })

    const updateBounds = () => {
      if (win.isDestroyed()) return
      if (!win.isMaximized() && !win.isMinimized()) {
        const b = win.getBounds()
        entry.lastBounds = {
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          isMaximized: false
        }
      } else if (win.isMaximized()) {
        entry.lastBounds = { ...entry.lastBounds, isMaximized: true }
      }
      this.schedulePersistPopouts(entry)
    }

    win.on('maximize', () => {
      updateBounds()
      this.sendWindowState(win)
    })
    win.on('unmaximize', () => {
      updateBounds()
      this.sendWindowState(win)
    })
    win.on('resize', updateBounds)
    win.on('move', updateBounds)

    win.on('closed', () => {
      if (entry.persistTimer) {
        clearTimeout(entry.persistTimer)
        entry.persistTimer = null
      }
      this.untrackFocus(win)
      this.popouts.delete(opts.windowId)
      this.byWebContentsId.delete(wcId)
      if (this.activeCrossDrag?.sourceWin === win) {
        this.cancelCrossDrag(win)
      } else if (this.activeCrossDrag?.hoveredTargetWin === win) {
        this.activeCrossDrag.hoveredTargetWin = null
      }
      this.onPopoutClosed?.(browserWinId)
      if (!this.shuttingDown) {
        this.persistPopoutsNow()
        this.broadcastPopoutSummary()
      }
    })

    const query: Record<string, string> = { windowId: opts.windowId }
    if (opts.bootstrap.initialPanel) {
      query.initialPanel = opts.bootstrap.initialPanel
    }

    if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
      const url = new URL(process.env['ELECTRON_RENDERER_URL'])
      for (const [k, v] of Object.entries(query)) {
        url.searchParams.set(k, v)
      }
      void win.loadURL(url.toString())
    } else {
      void win.loadFile(rendererHtmlPath, { query })
    }

    return win
  }

  /** Focuses whichever window currently hosts `panelId` and activates its tab. */
  focusPanel(panelId: string): boolean {
    for (const entry of this.popouts.values()) {
      if (entry.win.isDestroyed()) continue
      if (entry.panels.includes(panelId)) {
        if (entry.win.isMinimized()) entry.win.restore()
        entry.win.focus()
        entry.win.webContents.send(IPC.WINDOW_ACTIVATE_PANEL, panelId)
        return true
      }
    }
    if (this.mainWindow && !this.mainWindow.isDestroyed() && this.mainPanels.includes(panelId)) {
      if (this.mainWindow.isMinimized()) this.mainWindow.restore()
      this.mainWindow.focus()
      this.mainWindow.webContents.send(IPC.WINDOW_ACTIVATE_PANEL, panelId)
      return true
    }
    return false
  }

  /** Removes `panelId` from any window other than `claimingWin` to guarantee uniqueness. */
  claimPanel(claimingWin: BrowserWindow | null, panelId: string): void {
    for (const entry of this.popouts.values()) {
      if (entry.win.isDestroyed() || entry.win === claimingWin) continue
      if (entry.panels.includes(panelId)) {
        entry.win.webContents.send(IPC.WINDOW_REMOVE_PANEL, panelId)
      }
    }
    if (
      this.mainWindow &&
      !this.mainWindow.isDestroyed() &&
      this.mainWindow !== claimingWin &&
      this.mainPanels.includes(panelId)
    ) {
      this.mainWindow.webContents.send(IPC.WINDOW_REMOVE_PANEL, panelId)
    }
  }

  /** Moves all panels from a popout window back into the main window and closes the popout. */
  dockBackToMain(popoutWin: BrowserWindow | null, panels: string[]): void {
    if (!popoutWin || popoutWin === this.mainWindow) return
    const clean = Array.isArray(panels)
      ? panels.filter((p): p is string => typeof p === 'string' && p.length > 0)
      : []

    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      if (this.mainWindow.isMinimized()) this.mainWindow.restore()
      if (clean.length > 0) {
        for (const p of clean) this.onPanelTransferring?.(p)
        this.mainWindow.webContents.send(IPC.WINDOW_RECEIVE_PANELS, clean)
      }
      this.mainWindow.focus()
    }
    setImmediate(() => {
      if (!popoutWin.isDestroyed()) {
        popoutWin.close()
      }
    })
  }

  /** Closes all popout windows (e.g. when resetting the workspace layout). */
  closeAllPopouts(): void {
    for (const entry of Array.from(this.popouts.values())) {
      if (!entry.win.isDestroyed()) {
        entry.win.close()
      }
    }
    this.store.updateConfig({ popoutWindows: [] })
    this.broadcastPopoutSummary()
  }

  /** Forwards a modal/view action from a popout window to the main window. */
  dispatchMainAction(action: MainWindowAction): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    if (this.mainWindow.isMinimized()) this.mainWindow.restore()
    this.mainWindow.focus()
    this.mainWindow.webContents.send(IPC.WINDOW_MAIN_ACTION, action)
  }

  /* ---------------------------------------------------------------- */
  /* Cross-window drag & tear-off coordinator                         */
  /* ---------------------------------------------------------------- */

  beginCrossDrag(sourceWin: BrowserWindow | null, input: CrossDragStartInput): void {
    if (!sourceWin || sourceWin.isDestroyed()) return
    this.clearCrossDragState()
    this.activeCrossDrag = {
      sourceWin,
      panelId: input.panelId,
      label: input.label || input.panelId,
      width: input.width,
      height: input.height,
      hoveredTargetWin: null
    }
  }

  updateCrossDrag(sourceWin: BrowserWindow | null, input: { insideSource: boolean }): void {
    const drag = this.activeCrossDrag
    if (!drag || !sourceWin || drag.sourceWin !== sourceWin) return

    if (input.insideSource) {
      this.tearOffPreview.hide()
      this.leaveHoveredTarget(drag)
      return
    }

    const pt = screen.getCursorScreenPoint()
    const targetWin = this.findTargetWindowAtPoint(pt, sourceWin)
    if (targetWin) {
      this.tearOffPreview.hide()
      if (drag.hoveredTargetWin && drag.hoveredTargetWin !== targetWin) {
        this.leaveHoveredTarget(drag)
      }
      drag.hoveredTargetWin = targetWin
      const content = targetWin.getContentBounds()
      targetWin.webContents.send(IPC.WINDOW_EXTERNAL_DRAG_HOVER, {
        panelId: drag.panelId,
        x: pt.x - content.x,
        y: pt.y - content.y
      })
      return
    }

    this.leaveHoveredTarget(drag)
    const isSoloPopout = this.isSoloPopoutPanel(sourceWin, drag.panelId)
    this.tearOffPreview.showAt(
      pt.x,
      pt.y,
      drag.label,
      isSoloPopout ? 'Release to move window' : 'Release to pop out'
    )
  }

  finishCrossDrag(sourceWin: BrowserWindow | null): CrossDragFinishResult {
    const drag = this.activeCrossDrag
    if (!drag || !sourceWin || drag.sourceWin !== sourceWin) {
      this.clearCrossDragState()
      return { outcome: 'cancelled' }
    }

    this.tearOffPreview.hide()
    const pt = screen.getCursorScreenPoint()
    const targetWin = this.findTargetWindowAtPoint(pt, sourceWin)
    const prevHovered = drag.hoveredTargetWin
    this.activeCrossDrag = null

    if (prevHovered && prevHovered !== targetWin && !prevHovered.isDestroyed()) {
      prevHovered.webContents.send(IPC.WINDOW_EXTERNAL_DRAG_LEAVE)
    }

    if (targetWin && !targetWin.isDestroyed()) {
      this.onPanelTransferring?.(drag.panelId)
      const content = targetWin.getContentBounds()
      targetWin.webContents.send(IPC.WINDOW_EXTERNAL_DRAG_DROP, {
        panelId: drag.panelId,
        x: pt.x - content.x,
        y: pt.y - content.y
      })
      if (targetWin.isMinimized()) targetWin.restore()
      targetWin.focus()
      return { outcome: 'docked' }
    }

    // Dragging the only tab of a popout window onto empty desktop simply moves that window.
    if (this.isSoloPopoutPanel(sourceWin, drag.panelId)) {
      const cur = sourceWin.getBounds()
      const next = clampPopoutBounds({
        x: pt.x - Math.round(cur.width / 2),
        y: pt.y - 18,
        width: cur.width,
        height: cur.height
      })
      if (sourceWin.isMaximized()) sourceWin.unmaximize()
      sourceWin.setBounds(next)
      sourceWin.focus()
      return { outcome: 'moved' }
    }

    const res = this.popoutPanel(sourceWin, {
      panelId: drag.panelId,
      label: drag.label,
      screenX: pt.x,
      screenY: pt.y,
      width: drag.width,
      height: drag.height
    })
    return { outcome: res.ok ? 'popped-out' : 'cancelled' }
  }

  cancelCrossDrag(sourceWin: BrowserWindow | null): void {
    if (!this.activeCrossDrag) return
    if (sourceWin && this.activeCrossDrag.sourceWin !== sourceWin) return
    this.clearCrossDragState()
  }

  private isSoloPopoutPanel(win: BrowserWindow, panelId: string): boolean {
    if (win === this.mainWindow) return false
    const entry = this.byWebContentsId.get(win.webContents.id)
    return Boolean(entry && entry.panels.length === 1 && entry.panels[0] === panelId)
  }

  private leaveHoveredTarget(drag: ActiveCrossDrag): void {
    const prev = drag.hoveredTargetWin
    drag.hoveredTargetWin = null
    if (prev && !prev.isDestroyed() && !prev.webContents.isDestroyed()) {
      prev.webContents.send(IPC.WINDOW_EXTERNAL_DRAG_LEAVE)
    }
  }

  private clearCrossDragState(): void {
    this.tearOffPreview.hide()
    if (this.activeCrossDrag) {
      this.leaveHoveredTarget(this.activeCrossDrag)
      this.activeCrossDrag = null
    }
  }

  private findTargetWindowAtPoint(
    pt: { x: number; y: number },
    excludeWin: BrowserWindow
  ): BrowserWindow | null {
    const candidates = this.getAllWindows().filter(
      (w) => w !== excludeWin && !w.isDestroyed() && w.isVisible() && !w.isMinimized()
    )
    if (candidates.length === 0) return null

    // Always-on-top windows sit above normal windows; within each tier, most-recently-focused wins.
    const rank = (w: BrowserWindow): number => {
      const idx = this.focusOrder.indexOf(w)
      return idx === -1 ? -1 : idx
    }
    candidates.sort((a, b) => {
      const topDiff = Number(b.isAlwaysOnTop()) - Number(a.isAlwaysOnTop())
      if (topDiff !== 0) return topDiff
      return rank(b) - rank(a)
    })

    for (const win of candidates) {
      const b = win.getBounds()
      if (pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height) {
        return win
      }
    }
    return null
  }

  /* ---------------------------------------------------------------- */
  /* Focus order & persistence helpers                                */
  /* ---------------------------------------------------------------- */

  private trackFocus(win: BrowserWindow): void {
    this.untrackFocus(win)
    this.focusOrder.push(win)
    win.on('focus', () => {
      this.untrackFocus(win)
      this.focusOrder.push(win)
    })
  }

  private untrackFocus(win: BrowserWindow): void {
    const idx = this.focusOrder.indexOf(win)
    if (idx !== -1) this.focusOrder.splice(idx, 1)
  }

  private schedulePersistPopouts(entry: PopoutEntry): void {
    if (this.shuttingDown) return
    if (entry.persistTimer) clearTimeout(entry.persistTimer)
    entry.persistTimer = setTimeout(() => {
      entry.persistTimer = null
      this.persistPopoutsNow()
    }, 300)
  }

  private persistPopoutsNow(): void {
    const serialized: PersistedPopoutWindow[] = []
    for (const entry of this.popouts.values()) {
      if (entry.win.isDestroyed()) continue
      if (entry.panels.length === 0 || !entry.tree) continue
      serialized.push({
        id: entry.windowId,
        bounds: { ...entry.lastBounds },
        alwaysOnTop: entry.win.isAlwaysOnTop(),
        tree: entry.tree
      })
    }
    this.store.updateConfig({ popoutWindows: serialized })
  }

  dispose(): void {
    this.clearCrossDragState()
    this.tearOffPreview.dispose()
  }
}
