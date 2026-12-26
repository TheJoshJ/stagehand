import { BrowserWindow, ipcMain, screen } from 'electron'
import type { TooltipPayload, TooltipSide } from '@shared/types'

const SHADOW_PAD = 12
const GAP_PX = 8
const VIEWPORT_MARGIN = 6

function buildTooltipHtml(): string {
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
      display: inline-block;
      padding: ${SHADOW_PAD}px;
    }
    .card {
      max-width: 272px;
      padding: 6px 10px;
      border-radius: 7px;
      background: #1b1b19;
      border: 1px solid #3a3a37;
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.65), 0 2px 6px rgba(0, 0, 0, 0.45);
      color: #faf9f5;
      font-size: 13px;
      line-height: 1.38;
      word-wrap: break-word;
    }
    .title {
      font-weight: 500;
      color: #faf9f5;
      white-space: pre-wrap;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .keys {
      flex: none;
      padding: 0 5px;
      border: 1px solid #4a4a46;
      border-radius: 4px;
      font-size: 12px;
      line-height: 17px;
      color: #c9c7bc;
    }
    .desc {
      margin-top: 2px;
      font-size: 12px;
      color: #aba9a0;
      white-space: pre-wrap;
    }
    .hint {
      margin-top: 4px;
      font-size: 12px;
      color: #98968c;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <div class="wrap" id="wrap">
    <div class="card" id="card">
      <div class="head"><div class="title" id="title"></div><div class="keys" id="keys" hidden></div></div>
      <div class="desc" id="desc" hidden></div>
      <div class="hint" id="hint" hidden></div>
    </div>
  </div>
  <script>
    const api = window.stagehandTooltip
    const titleEl = document.getElementById('title')
    const keysEl = document.getElementById('keys')
    const descEl = document.getElementById('desc')
    const hintEl = document.getElementById('hint')
    const wrapEl = document.getElementById('wrap')

    api.onUpdate((data) => {
      titleEl.textContent = data.title || ''
      keysEl.textContent = data.keys || ''
      keysEl.hidden = !data.keys
      if (data.description) {
        descEl.textContent = data.description
        descEl.hidden = false
      } else {
        descEl.textContent = ''
        descEl.hidden = true
      }
      if (data.hint) {
        hintEl.textContent = data.hint
        hintEl.hidden = false
      } else {
        hintEl.textContent = ''
        hintEl.hidden = true
      }
      requestAnimationFrame(() => {
        const rect = wrapEl.getBoundingClientRect()
        api.reportMeasured(data.seq, Math.ceil(rect.width), Math.ceil(rect.height))
      })
    })
  </script>
</body>
</html>`
}

/**
 * Manages a single reusable, transparent, click-through, non-focusable overlay
 * BrowserWindow that renders stylized Stagehand tooltips above ALL native
 * WebContentsViews without ever clipping or hiding plugins.
 */
export class TooltipOverlayManager {
  private mainWindow: BrowserWindow
  private preloadPath: string
  private win: BrowserWindow | null = null
  private ready = false
  private seq = 0
  private pending: { seq: number; payload: TooltipPayload; anchorWindow: BrowserWindow } | null =
    null
  private measuredHandler: (
    evt: Electron.IpcMainEvent,
    data: { seq: number; width: number; height: number }
  ) => void

  constructor(mainWindow: BrowserWindow, preloadPath: string) {
    this.mainWindow = mainWindow
    this.preloadPath = preloadPath

    this.measuredHandler = (evt, data) => {
      if (!this.win || this.win.isDestroyed() || evt.sender.id !== this.win.webContents.id) return
      if (!this.pending || data.seq !== this.pending.seq) return
      this.positionAndShow(
        this.pending.payload,
        this.pending.anchorWindow,
        data.width,
        data.height
      )
    }
    ipcMain.on('tooltip:measured', this.measuredHandler)

    this.attachWindow(mainWindow)
    this.createWindow()
  }

  /** Hide the tooltip whenever a registered Stagehand window moves, resizes, or blurs. */
  attachWindow(targetWindow: BrowserWindow): void {
    const hide = () => this.hide()
    targetWindow.on('blur', hide)
    targetWindow.on('move', hide)
    targetWindow.on('resize', hide)
    targetWindow.on('minimize', hide)
    targetWindow.on('hide', hide)
  }

  private createWindow(): void {
    if (this.mainWindow.isDestroyed()) return
    const win = new BrowserWindow({
      width: 320,
      height: 160,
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
        preload: this.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    win.setIgnoreMouseEvents(true)
    this.win = win

    win.webContents.once('did-finish-load', () => {
      this.ready = true
      if (this.pending && !win.isDestroyed()) {
        this.sendToOverlay(this.pending.seq, this.pending.payload)
      }
    })

    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(buildTooltipHtml())}`
    void win.loadURL(dataUrl)
  }

  private sendToOverlay(seq: number, payload: TooltipPayload): void {
    if (!this.win || this.win.isDestroyed() || !this.ready) return
    this.win.webContents.send('tooltip:render', {
      seq,
      title: payload.title,
      description: payload.description,
      hint: payload.hint,
      keys: payload.keys
    })
  }

  show(payload: TooltipPayload, anchorWindow: BrowserWindow = this.mainWindow): void {
    if (!anchorWindow || anchorWindow.isDestroyed() || !anchorWindow.isVisible()) return
    const title = payload.title?.trim()
    if (!title) {
      this.hide()
      return
    }
    if (!this.win || this.win.isDestroyed()) {
      this.ready = false
      this.createWindow()
    }
    const seq = ++this.seq
    this.pending = { seq, payload: { ...payload, title }, anchorWindow }
    if (this.ready) {
      this.sendToOverlay(seq, this.pending.payload)
    }
  }

  hide(): void {
    this.seq++
    this.pending = null
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide()
    }
  }

  dispose(): void {
    ipcMain.removeListener('tooltip:measured', this.measuredHandler)
    this.pending = null
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.destroy()
      } catch {
        // ignore
      }
    }
    this.win = null
  }

  private positionAndShow(
    payload: TooltipPayload,
    anchorWindow: BrowserWindow,
    winW: number,
    winH: number
  ): void {
    if (!this.win || this.win.isDestroyed() || anchorWindow.isDestroyed()) return
    if (!anchorWindow.isVisible() || anchorWindow.isMinimized()) return

    const content = anchorWindow.getContentBounds()
    const anchor = {
      left: content.x + payload.anchor.x,
      top: content.y + payload.anchor.y,
      width: payload.anchor.width,
      height: payload.anchor.height
    }
    const cardW = Math.max(20, winW - SHADOW_PAD * 2)
    const cardH = Math.max(20, winH - SHADOW_PAD * 2)

    const display = screen.getDisplayMatching({
      x: Math.round(anchor.left),
      y: Math.round(anchor.top),
      width: Math.max(1, Math.round(anchor.width)),
      height: Math.max(1, Math.round(anchor.height))
    })
    const work = display.workArea

    const preferred: TooltipSide = payload.side ?? 'top'
    const computeCardOrigin = (side: TooltipSide): { cx: number; cy: number } => {
      switch (side) {
        case 'right':
          return {
            cx: anchor.left + anchor.width + GAP_PX,
            cy: anchor.top + (anchor.height - cardH) / 2
          }
        case 'left':
          return {
            cx: anchor.left - cardW - GAP_PX,
            cy: anchor.top + (anchor.height - cardH) / 2
          }
        case 'bottom':
          return {
            cx: anchor.left + (anchor.width - cardW) / 2,
            cy: anchor.top + anchor.height + GAP_PX
          }
        case 'top':
        default:
          return {
            cx: anchor.left + (anchor.width - cardW) / 2,
            cy: anchor.top - cardH - GAP_PX
          }
      }
    }

    const fits = (cx: number, cy: number): boolean =>
      cx >= work.x + VIEWPORT_MARGIN &&
      cx + cardW <= work.x + work.width - VIEWPORT_MARGIN &&
      cy >= work.y + VIEWPORT_MARGIN &&
      cy + cardH <= work.y + work.height - VIEWPORT_MARGIN

    const opposite: Record<TooltipSide, TooltipSide> = {
      top: 'bottom',
      bottom: 'top',
      left: 'right',
      right: 'left'
    }

    let chosen = computeCardOrigin(preferred)
    if (!fits(chosen.cx, chosen.cy)) {
      const flipped = computeCardOrigin(opposite[preferred])
      if (fits(flipped.cx, flipped.cy)) {
        chosen = flipped
      }
    }

    // Clamp cleanly inside display workArea
    const clampedCx = Math.max(
      work.x + VIEWPORT_MARGIN,
      Math.min(work.x + work.width - cardW - VIEWPORT_MARGIN, chosen.cx)
    )
    const clampedCy = Math.max(
      work.y + VIEWPORT_MARGIN,
      Math.min(work.y + work.height - cardH - VIEWPORT_MARGIN, chosen.cy)
    )

    const bounds = {
      x: Math.round(clampedCx - SHADOW_PAD),
      y: Math.round(clampedCy - SHADOW_PAD),
      width: Math.max(40, Math.round(winW)),
      height: Math.max(32, Math.round(winH))
    }

    this.win.setAlwaysOnTop(true, 'pop-up-menu')
    this.win.setBounds(bounds)
    if (!this.win.isVisible()) {
      this.win.showInactive()
    }
  }
}
