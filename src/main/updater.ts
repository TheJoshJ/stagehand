import { app } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import { GITHUB_REPO_NAME, GITHUB_REPO_OWNER } from '@shared/constants'
import type { ActionResult, UpdateState } from '@shared/types'

export const GITHUB_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`
export const GITHUB_RELEASES_BASE_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/`

const STARTUP_CHECK_DELAY_MS = 5_000
const POLL_INTERVAL_MS = 30 * 60_000
const GITHUB_FETCH_TIMEOUT_MS = 10_000

const MANUAL_DOWNLOAD_ERROR = 'Automatic update unavailable — download the latest release manually.'
const CANNOT_AUTO_UPDATE_ERROR =
  'Automatic update is not available for this build. Use the release link to download manually.'

export type GitHubReleaseCheckResult =
  | {
      ok: true
      updateAvailable: true
      latestVersion: string
      releaseUrl: string
    }
  | {
      ok: true
      updateAvailable: false
      latestVersion?: string
      releaseUrl?: string
    }
  | {
      ok: false
      error: string
    }

interface ParsedSemver {
  core: number[]
  prerelease: string[]
}

function parseSemver(raw: string): ParsedSemver {
  const normalized = raw.trim().replace(/^v/i, '')
  const plusIdx = normalized.indexOf('+')
  const withoutBuild = plusIdx === -1 ? normalized : normalized.slice(0, plusIdx)
  const dashIdx = withoutBuild.indexOf('-')
  const corePart = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx)
  const prePart = dashIdx === -1 ? '' : withoutBuild.slice(dashIdx + 1)

  const core = corePart.split('.').map((segment) => {
    const parsed = Number.parseInt(segment, 10)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  })
  while (core.length < 3) {
    core.push(0)
  }

  const prerelease = prePart.length > 0 ? prePart.split('.') : []
  return { core, prerelease }
}

/**
 * Compares two semver strings (with optional leading "v" and prerelease tags).
 * Returns 1 if a > b, -1 if a < b, and 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)

  const coreLen = Math.max(pa.core.length, pb.core.length)
  for (let i = 0; i < coreLen; i++) {
    const av = pa.core[i] ?? 0
    const bv = pb.core[i] ?? 0
    if (av !== bv) return av > bv ? 1 : -1
  }

  const aHasPre = pa.prerelease.length > 0
  const bHasPre = pb.prerelease.length > 0
  if (!aHasPre && !bHasPre) return 0
  if (!aHasPre && bHasPre) return 1
  if (aHasPre && !bHasPre) return -1

  const preLen = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < preLen; i++) {
    const ai = pa.prerelease[i]
    const bi = pb.prerelease[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue

    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) {
      const av = Number(ai)
      const bv = Number(bi)
      if (av !== bv) return av > bv ? 1 : -1
    } else if (aNum && !bNum) {
      return -1
    } else if (!aNum && bNum) {
      return 1
    } else {
      return ai < bi ? -1 : 1
    }
  }

  return 0
}

function buildReleaseTagUrl(version: string): string {
  const clean = version.trim().replace(/^v/i, '')
  return `${GITHUB_RELEASES_BASE_URL}tag/v${encodeURIComponent(clean)}`
}

function isValidReleaseUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.startsWith(GITHUB_RELEASES_BASE_URL)) {
    return false
  }
  try {
    const parsed = new URL(raw)
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith(`/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/`)
    )
  } catch {
    return false
  }
}

export async function checkGitHubLatestRelease(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubReleaseCheckResult> {
  try {
    const response = await fetchImpl(GITHUB_LATEST_RELEASE_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Stagehand'
      },
      signal: AbortSignal.timeout(GITHUB_FETCH_TIMEOUT_MS)
    })

    if (!response.ok) {
      return {
        ok: false,
        error: `GitHub release check failed (HTTP ${response.status})`
      }
    }

    const data = (await response.json()) as {
      tag_name?: unknown
      html_url?: unknown
      draft?: unknown
      prerelease?: unknown
    }

    if (data.draft === true || data.prerelease === true) {
      return { ok: true, updateAvailable: false }
    }

    const rawTag = typeof data.tag_name === 'string' ? data.tag_name.trim() : ''
    const latestVersion = rawTag.replace(/^v/i, '')
    if (!latestVersion || !/^\d+/.test(latestVersion)) {
      return {
        ok: false,
        error: 'GitHub release response missing valid tag_name'
      }
    }

    const releaseUrl = isValidReleaseUrl(data.html_url)
      ? data.html_url
      : buildReleaseTagUrl(latestVersion)

    if (compareSemver(latestVersion, currentVersion) > 0) {
      return {
        ok: true,
        updateAvailable: true,
        latestVersion,
        releaseUrl
      }
    }

    return {
      ok: true,
      updateAvailable: false,
      latestVersion,
      releaseUrl
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export class UpdaterManager {
  private state: UpdateState
  private onStateChanged: (state: UpdateState) => void
  private isStreamLive: () => boolean
  private fetchImpl: typeof fetch
  private startupTimeout: ReturnType<typeof setTimeout> | null = null
  private checkInterval: ReturnType<typeof setInterval> | null = null
  private checkingPromise: Promise<UpdateState> | null = null
  private isRunningAutoUpdaterCheck = false
  private autoUpdaterErrorDuringCheck: string | null = null
  private autoUpdaterHandledEventDuringCheck = false
  private disposed = false

  private readonly handleCheckingForUpdate: () => void
  private readonly handleUpdateAvailable: (info: UpdateInfo) => void
  private readonly handleUpdateNotAvailable: () => void
  private readonly handleDownloadProgress: (progress: ProgressInfo) => void
  private readonly handleUpdateDownloaded: (info: UpdateInfo) => void
  private readonly handleError: (err: Error) => void

  constructor(options: {
    onStateChanged: (state: UpdateState) => void
    isStreamLive: () => boolean
    fetchImpl?: typeof fetch
  }) {
    this.onStateChanged = options.onStateChanged
    this.isStreamLive = options.isStreamLive
    this.fetchImpl = options.fetchImpl ?? fetch
    this.state = {
      status: 'idle',
      currentVersion: app.getVersion(),
      canAutoUpdate: app.isPackaged,
      deferredWhileLive: false
    }

    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false

    this.handleCheckingForUpdate = () => {
      if (this.state.status === 'downloaded') {
        this.updateState({ deferredWhileLive: this.isStreamLive() })
        return
      }
      if (this.state.status !== 'checking') {
        this.updateState({ status: 'checking', error: undefined })
      }
    }

    this.handleUpdateAvailable = (info) => {
      this.autoUpdaterHandledEventDuringCheck = true
      const releaseUrl = buildReleaseTagUrl(info.version)
      if (this.state.status === 'downloaded') {
        const downloadedVersion = this.state.availableVersion ?? this.state.currentVersion
        if (compareSemver(info.version, downloadedVersion) <= 0) {
          this.updateState({
            deferredWhileLive: this.isStreamLive(),
            lastCheckedAt: Date.now(),
            error: undefined
          })
          return
        }
      }
      this.updateState({
        status: 'available',
        availableVersion: info.version,
        releaseUrl,
        canAutoUpdate: true,
        progress: undefined,
        lastCheckedAt: Date.now(),
        error: undefined
      })
    }

    this.handleUpdateNotAvailable = () => {
      this.autoUpdaterHandledEventDuringCheck = true
      if (this.state.status === 'downloaded') {
        this.updateState({
          deferredWhileLive: this.isStreamLive(),
          lastCheckedAt: Date.now(),
          error: undefined
        })
        return
      }
      this.updateState({
        status: 'not-available',
        availableVersion: undefined,
        releaseUrl: undefined,
        canAutoUpdate: true,
        progress: undefined,
        lastCheckedAt: Date.now(),
        error: undefined
      })
    }

    this.handleDownloadProgress = (progress) => {
      this.updateState({
        status: 'downloading',
        canAutoUpdate: true,
        progress: Math.round(progress.percent),
        error: undefined
      })
    }

    this.handleUpdateDownloaded = (info) => {
      this.autoUpdaterHandledEventDuringCheck = true
      const live = this.isStreamLive()
      this.updateState({
        status: 'downloaded',
        availableVersion: info.version,
        releaseUrl: buildReleaseTagUrl(info.version),
        canAutoUpdate: true,
        progress: 100,
        deferredWhileLive: live,
        lastCheckedAt: Date.now(),
        error: undefined
      })
      // Never auto-relaunch mid-stream; when offline, wait for user click or quit-and-install
    }

    this.handleError = (err) => {
      const message = err?.message ?? 'Update check failed'
      if (this.isRunningAutoUpdaterCheck) {
        this.autoUpdaterErrorDuringCheck = message
        return
      }
      if (this.state.status === 'downloaded') {
        this.updateState({
          deferredWhileLive: this.isStreamLive()
        })
        return
      }
      this.updateState({
        status: 'error',
        error: message
      })
    }

    autoUpdater.on('checking-for-update', this.handleCheckingForUpdate)
    autoUpdater.on('update-available', this.handleUpdateAvailable)
    autoUpdater.on('update-not-available', this.handleUpdateNotAvailable)
    autoUpdater.on('download-progress', this.handleDownloadProgress)
    autoUpdater.on('update-downloaded', this.handleUpdateDownloaded)
    autoUpdater.on('error', this.handleError)
  }

  start(): void {
    if (this.disposed) return
    this.clearTimers()
    this.startupTimeout = setTimeout(() => {
      this.startupTimeout = null
      void this.checkForUpdates()
    }, STARTUP_CHECK_DELAY_MS)
    this.checkInterval = setInterval(() => {
      void this.checkForUpdates()
    }, POLL_INTERVAL_MS)
  }

  dispose(): void {
    this.disposed = true
    this.clearTimers()
    autoUpdater.off('checking-for-update', this.handleCheckingForUpdate)
    autoUpdater.off('update-available', this.handleUpdateAvailable)
    autoUpdater.off('update-not-available', this.handleUpdateNotAvailable)
    autoUpdater.off('download-progress', this.handleDownloadProgress)
    autoUpdater.off('update-downloaded', this.handleUpdateDownloaded)
    autoUpdater.off('error', this.handleError)
  }

  getState(): UpdateState {
    return this.state
  }

  private clearTimers(): void {
    if (this.startupTimeout) {
      clearTimeout(this.startupTimeout)
      this.startupTimeout = null
    }
    if (this.checkInterval) {
      clearInterval(this.checkInterval)
      this.checkInterval = null
    }
  }

  private updateState(patch: Partial<UpdateState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    this.onStateChanged(this.state)
  }

  checkForUpdates(): Promise<UpdateState> {
    if (this.checkingPromise) {
      return this.checkingPromise
    }
    if (this.state.status === 'downloading') {
      return Promise.resolve(this.state)
    }

    const run = this.performCheckForUpdates().finally(() => {
      if (this.checkingPromise === run) {
        this.checkingPromise = null
      }
    })
    this.checkingPromise = run
    return run
  }

  private async performCheckForUpdates(): Promise<UpdateState> {
    const isDownloaded = this.state.status === 'downloaded'
    if (isDownloaded) {
      this.updateState({ deferredWhileLive: this.isStreamLive() })
    }

    if (!app.isPackaged) {
      if (!isDownloaded) {
        this.updateState({ status: 'checking', error: undefined })
      }
      const gh = await checkGitHubLatestRelease(this.state.currentVersion, this.fetchImpl)
      const checkedAt = Date.now()

      if (this.state.status === 'downloaded') {
        const live = this.isStreamLive()
        const downloadedVersion = this.state.availableVersion ?? this.state.currentVersion
        if (gh.ok && gh.updateAvailable && compareSemver(gh.latestVersion, downloadedVersion) > 0) {
          this.updateState({
            status: 'available',
            availableVersion: gh.latestVersion,
            releaseUrl: gh.releaseUrl,
            canAutoUpdate: false,
            progress: undefined,
            deferredWhileLive: live,
            lastCheckedAt: checkedAt,
            error: undefined
          })
        } else {
          this.updateState({
            deferredWhileLive: live,
            lastCheckedAt: checkedAt
          })
        }
        return this.state
      }

      if (gh.ok && gh.updateAvailable) {
        this.updateState({
          status: 'available',
          availableVersion: gh.latestVersion,
          releaseUrl: gh.releaseUrl,
          canAutoUpdate: false,
          progress: undefined,
          lastCheckedAt: checkedAt,
          error: undefined
        })
      } else if (gh.ok) {
        this.updateState({
          status: 'not-available',
          availableVersion: undefined,
          releaseUrl: undefined,
          canAutoUpdate: false,
          progress: undefined,
          lastCheckedAt: checkedAt,
          error: undefined
        })
      } else {
        this.updateState({
          status: 'error',
          canAutoUpdate: false,
          lastCheckedAt: checkedAt,
          error: gh.error
        })
      }
      return this.state
    }

    // Packaged build: try electron-updater first, then fall back to GitHub Releases if it fails
    let autoUpdaterError: string | null = null
    let autoUpdaterResult: Awaited<ReturnType<typeof autoUpdater.checkForUpdates>> = null
    let autoUpdaterHandledEvent = false

    this.isRunningAutoUpdaterCheck = true
    this.autoUpdaterErrorDuringCheck = null
    this.autoUpdaterHandledEventDuringCheck = false
    try {
      autoUpdaterResult = await autoUpdater.checkForUpdates()
    } catch (err) {
      autoUpdaterError = err instanceof Error ? err.message : String(err)
    } finally {
      this.isRunningAutoUpdaterCheck = false
      autoUpdaterHandledEvent = this.autoUpdaterHandledEventDuringCheck
      if (!autoUpdaterError && this.autoUpdaterErrorDuringCheck) {
        autoUpdaterError = this.autoUpdaterErrorDuringCheck
      }
      this.autoUpdaterErrorDuringCheck = null
    }

    const shouldFallbackToGitHub =
      autoUpdaterError !== null || (autoUpdaterResult === null && !autoUpdaterHandledEvent)

    if (!shouldFallbackToGitHub) {
      const checkedAt = Date.now()
      if (this.state.status === 'downloaded') {
        this.updateState({
          deferredWhileLive: this.isStreamLive(),
          lastCheckedAt: checkedAt
        })
      } else {
        this.updateState({
          lastCheckedAt: checkedAt
        })
      }
      return this.state
    }

    const gh = await checkGitHubLatestRelease(this.state.currentVersion, this.fetchImpl)
    const checkedAt = Date.now()

    if (this.state.status === 'downloaded') {
      const live = this.isStreamLive()
      const downloadedVersion = this.state.availableVersion ?? this.state.currentVersion
      if (gh.ok && gh.updateAvailable && compareSemver(gh.latestVersion, downloadedVersion) > 0) {
        this.updateState({
          status: 'available',
          availableVersion: gh.latestVersion,
          releaseUrl: gh.releaseUrl,
          canAutoUpdate: false,
          progress: undefined,
          deferredWhileLive: live,
          lastCheckedAt: checkedAt,
          error: MANUAL_DOWNLOAD_ERROR
        })
      } else {
        this.updateState({
          deferredWhileLive: live,
          lastCheckedAt: checkedAt
        })
      }
      return this.state
    }

    if (gh.ok && gh.updateAvailable) {
      this.updateState({
        status: 'available',
        availableVersion: gh.latestVersion,
        releaseUrl: gh.releaseUrl,
        canAutoUpdate: false,
        progress: undefined,
        lastCheckedAt: checkedAt,
        error: MANUAL_DOWNLOAD_ERROR
      })
    } else if (gh.ok) {
      this.updateState({
        status: 'not-available',
        availableVersion: undefined,
        releaseUrl: undefined,
        canAutoUpdate: true,
        progress: undefined,
        lastCheckedAt: checkedAt,
        error: undefined
      })
    } else {
      this.updateState({
        status: 'error',
        lastCheckedAt: checkedAt,
        error: autoUpdaterError ?? gh.error
      })
    }

    return this.state
  }

  async downloadUpdate(): Promise<ActionResult> {
    if (!app.isPackaged || this.state.canAutoUpdate === false) {
      return {
        ok: false,
        error: CANNOT_AUTO_UPDATE_ERROR
      }
    }
    try {
      await autoUpdater.downloadUpdate()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  quitAndInstall(): void {
    if (!app.isPackaged || this.state.canAutoUpdate === false) return
    autoUpdater.quitAndInstall(false, true)
  }
}
