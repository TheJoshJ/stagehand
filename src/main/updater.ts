import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { ActionResult, UpdateState } from '@shared/types'

export class UpdaterManager {
  private state: UpdateState
  private onStateChanged: (state: UpdateState) => void
  private isStreamLive: () => boolean
  private checkInterval: ReturnType<typeof setInterval> | null = null

  constructor(options: {
    onStateChanged: (state: UpdateState) => void
    isStreamLive: () => boolean
  }) {
    this.onStateChanged = options.onStateChanged
    this.isStreamLive = options.isStreamLive
    this.state = {
      status: 'idle',
      currentVersion: app.getVersion(),
      deferredWhileLive: false
    }

    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('checking-for-update', () => {
      this.updateState({ status: 'checking', error: undefined })
    })

    autoUpdater.on('update-available', (info) => {
      this.updateState({
        status: 'available',
        availableVersion: info.version,
        error: undefined
      })
    })

    autoUpdater.on('update-not-available', () => {
      this.updateState({
        status: 'not-available',
        availableVersion: undefined,
        progress: undefined,
        error: undefined
      })
    })

    autoUpdater.on('download-progress', (progress) => {
      this.updateState({
        status: 'downloading',
        progress: Math.round(progress.percent)
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      const live = this.isStreamLive()
      this.updateState({
        status: 'downloaded',
        availableVersion: info.version,
        progress: 100,
        deferredWhileLive: live
      })
      // Never auto-relaunch mid-stream; when offline, wait for user click or quit-and-install
    })

    autoUpdater.on('error', (err) => {
      this.updateState({
        status: 'error',
        error: err?.message ?? 'Update check failed'
      })
    })
  }

  start(): void {
    if (!app.isPackaged) return
    void this.checkForUpdates()
    this.checkInterval = setInterval(() => {
      void this.checkForUpdates()
    }, 30 * 60_000)
  }

  dispose(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval)
      this.checkInterval = null
    }
  }

  getState(): UpdateState {
    return this.state
  }

  private updateState(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    this.onStateChanged(this.state)
  }

  async checkForUpdates(): Promise<UpdateState> {
    if (!app.isPackaged) {
      this.updateState({
        status: 'not-available',
        error: undefined
      })
      return this.state
    }
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      this.updateState({
        status: 'error',
        error: err instanceof Error ? err.message : String(err)
      })
    }
    return this.state
  }

  async downloadUpdate(): Promise<ActionResult> {
    if (!app.isPackaged) {
      return { ok: false, error: 'Updates are only available in packaged builds.' }
    }
    try {
      await autoUpdater.downloadUpdate()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  quitAndInstall(): void {
    if (!app.isPackaged) return
    autoUpdater.quitAndInstall(false, true)
  }
}
