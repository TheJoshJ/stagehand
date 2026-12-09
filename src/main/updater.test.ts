import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '@shared/types'

const mockApp = vi.hoisted(() => ({
  isPackaged: false,
  getVersion: vi.fn(() => '0.1.0')
}))

const mockAutoUpdater = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  const listeners = new Map<string, Set<Listener>>()
  return {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: vi.fn<() => Promise<unknown>>(async () => null),
    downloadUpdate: vi.fn<() => Promise<string[]>>(async () => []),
    quitAndInstall: vi.fn<(isSilent?: boolean, isForceRunAfter?: boolean) => void>(),
    on(event: string, listener: Listener) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(listener)
      return this
    },
    off(event: string, listener: Listener) {
      listeners.get(event)?.delete(listener)
      return this
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) {
        listener(...args)
      }
      return true
    },
    removeAllListeners() {
      listeners.clear()
      return this
    }
  }
})

vi.mock('electron', () => ({
  app: mockApp
}))

vi.mock('electron-updater', () => ({
  autoUpdater: mockAutoUpdater
}))

import {
  GITHUB_LATEST_RELEASE_API_URL,
  GITHUB_RELEASES_BASE_URL,
  UpdaterManager,
  checkGitHubLatestRelease,
  compareSemver
} from './updater'

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('compareSemver', () => {
  it('compares standard major.minor.patch versions accurately', () => {
    expect(compareSemver('0.2.0', '0.1.0')).toBe(1)
    expect(compareSemver('0.1.0', '0.2.0')).toBe(-1)
    expect(compareSemver('1.0.0', '0.99.99')).toBe(1)
    expect(compareSemver('0.2.1', '0.2.0')).toBe(1)
  })

  it('strips leading v and compares multi-digit version segments numerically', () => {
    expect(compareSemver('v0.10.0', 'v0.2.0')).toBe(1)
    expect(compareSemver('v0.2.0', 'v0.10.0')).toBe(-1)
    expect(compareSemver('V1.12.3', '1.2.9')).toBe(1)
  })

  it('treats equal versions and build metadata as equal', () => {
    expect(compareSemver('0.2.0', '0.2.0')).toBe(0)
    expect(compareSemver('v0.2.0', '0.2.0')).toBe(0)
    expect(compareSemver('1.2.3+build.1', '1.2.3+build.2')).toBe(0)
  })

  it('handles prerelease tags according to semver precedence', () => {
    expect(compareSemver('1.0.0', '1.0.0-beta.1')).toBe(1)
    expect(compareSemver('1.0.0-beta.1', '1.0.0')).toBe(-1)
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.2')).toBe(-1)
    expect(compareSemver('1.0.0-alpha.10', '1.0.0-alpha.2')).toBe(1)
    expect(compareSemver('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
    expect(compareSemver('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1)
    expect(compareSemver('1.0.0-1', '1.0.0-alpha')).toBe(-1)
    expect(compareSemver('1.0.0-rc.1', '1.0.0-rc.1')).toBe(0)
  })
})

describe('checkGitHubLatestRelease', () => {
  it('detects a newer release, sends required headers/timeout, and validates releaseUrl', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0',
        draft: false,
        prerelease: false
      })
    )

    const result = await checkGitHubLatestRelease('0.1.0', fetchMock)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(GITHUB_LATEST_RELEASE_API_URL)
    expect(init?.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Stagehand'
    })
    expect(init?.signal).toBeInstanceOf(AbortSignal)

    expect(result).toEqual({
      ok: true,
      updateAvailable: true,
      latestVersion: '0.2.0',
      releaseUrl: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0'
    })
  })

  it('replaces an untrusted html_url with the canonical GitHub release tag URL', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.3.0',
        html_url: 'https://evil.example/stagehand/download',
        draft: false,
        prerelease: false
      })
    )

    const result = await checkGitHubLatestRelease('0.1.0', fetchMock)

    expect(result).toEqual({
      ok: true,
      updateAvailable: true,
      latestVersion: '0.3.0',
      releaseUrl: `${GITHUB_RELEASES_BASE_URL}tag/v0.3.0`
    })
  })

  it('reports up-to-date when latest release matches or is older than currentVersion', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0',
        draft: false,
        prerelease: false
      })
    )

    const equalResult = await checkGitHubLatestRelease('0.2.0', fetchMock)
    expect(equalResult).toEqual({
      ok: true,
      updateAvailable: false,
      latestVersion: '0.2.0',
      releaseUrl: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0'
    })

    const olderResult = await checkGitHubLatestRelease('0.3.0', fetchMock)
    expect(olderResult.ok).toBe(true)
    if (olderResult.ok) {
      expect(olderResult.updateAvailable).toBe(false)
    }
  })

  it('ignores draft and prerelease GitHub releases', async () => {
    const draftFetch = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.9.0',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.9.0',
        draft: true,
        prerelease: false
      })
    )
    expect(await checkGitHubLatestRelease('0.1.0', draftFetch)).toEqual({
      ok: true,
      updateAvailable: false
    })

    const prereleaseFetch = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.9.0-beta.1',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.9.0-beta.1',
        draft: false,
        prerelease: true
      })
    )
    expect(await checkGitHubLatestRelease('0.1.0', prereleaseFetch)).toEqual({
      ok: true,
      updateAvailable: false
    })
  })

  it('returns an error result on non-200 HTTP responses and network failures', async () => {
    const rateLimitFetch = vi.fn<typeof fetch>(async () => makeJsonResponse({ message: 'rate limit' }, 403))
    const httpResult = await checkGitHubLatestRelease('0.1.0', rateLimitFetch)
    expect(httpResult).toEqual({
      ok: false,
      error: 'GitHub release check failed (HTTP 403)'
    })

    const networkFetch = vi.fn<typeof fetch>(async () => {
      throw new Error('Network unreachable')
    })
    const networkResult = await checkGitHubLatestRelease('0.1.0', networkFetch)
    expect(networkResult).toEqual({
      ok: false,
      error: 'Network unreachable'
    })
  })
})

describe('UpdaterManager', () => {
  let manager: UpdaterManager | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    mockApp.isPackaged = false
    mockApp.getVersion.mockReturnValue('0.1.0')
    mockAutoUpdater.removeAllListeners()
    mockAutoUpdater.checkForUpdates.mockReset()
    mockAutoUpdater.downloadUpdate.mockReset()
    mockAutoUpdater.quitAndInstall.mockReset()
  })

  afterEach(() => {
    manager?.dispose()
    manager = null
    vi.useRealTimers()
  })

  it('polls GitHub Releases after 5s startup delay and every 30m in unpackaged builds', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0',
        draft: false,
        prerelease: false
      })
    )
    const states: UpdateState[] = []
    manager = new UpdaterManager({
      onStateChanged: (s) => states.push({ ...s }),
      isStreamLive: () => false,
      fetchImpl: fetchMock
    })

    manager.start()
    expect(fetchMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mockAutoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(manager.getState()).toMatchObject({
      status: 'available',
      currentVersion: '0.1.0',
      availableVersion: '0.2.0',
      releaseUrl: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0',
      canAutoUpdate: false,
      error: undefined
    })
    expect(typeof manager.getState().lastCheckedAt).toBe('number')

    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent checkForUpdates calls with an in-flight guard', async () => {
    let resolveFetch!: (res: Response) => void
    const fetchMock = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        })
    )
    manager = new UpdaterManager({
      onStateChanged: () => {},
      isStreamLive: () => false,
      fetchImpl: fetchMock
    })

    const p1 = manager.checkForUpdates()
    const p2 = manager.checkForUpdates()
    expect(p1).toBe(p2)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resolveFetch(
      makeJsonResponse({
        tag_name: 'v0.1.0',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.1.0',
        draft: false,
        prerelease: false
      })
    )

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.status).toBe('not-available')
    expect(r2.status).toBe('not-available')
    expect(r1.canAutoUpdate).toBe(false)
  })

  it('falls back to GitHub Releases when autoUpdater throws or emits error in packaged builds', async () => {
    mockApp.isPackaged = true
    mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      throw new Error('Cannot find latest.yml')
    })

    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        tag_name: 'v0.2.5',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.5',
        draft: false,
        prerelease: false
      })
    )

    manager = new UpdaterManager({
      onStateChanged: () => {},
      isStreamLive: () => false,
      fetchImpl: fetchMock
    })

    const state = await manager.checkForUpdates()
    expect(state).toMatchObject({
      status: 'available',
      availableVersion: '0.2.5',
      releaseUrl: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.5',
      canAutoUpdate: false,
      error: 'Automatic update unavailable — download the latest release manually.'
    })
    expect(typeof state.lastCheckedAt).toBe('number')

    // downloadUpdate must refuse when canAutoUpdate is false
    const downloadResult = await manager.downloadUpdate()
    expect(downloadResult).toEqual({
      ok: false,
      error: 'Automatic update is not available for this build. Use the release link to download manually.'
    })
    expect(mockAutoUpdater.downloadUpdate).not.toHaveBeenCalled()

    // When autoUpdater emits error and GitHub says up-to-date, clears error and keeps canAutoUpdate: true
    mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      mockAutoUpdater.emit('error', new Error('Signature check error'))
      return null
    })
    fetchMock.mockImplementationOnce(async () =>
      makeJsonResponse({
        tag_name: 'v0.1.0',
        html_url: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.1.0',
        draft: false,
        prerelease: false
      })
    )

    const upToDateState = await manager.checkForUpdates()
    expect(upToDateState).toMatchObject({
      status: 'not-available',
      canAutoUpdate: true,
      error: undefined
    })
  })

  it('preserves downloaded state across background polls and refreshes deferredWhileLive', async () => {
    mockApp.isPackaged = true
    let live = true
    const states: UpdateState[] = []

    manager = new UpdaterManager({
      onStateChanged: (s) => states.push({ ...s }),
      isStreamLive: () => live
    })

    mockAutoUpdater.emit('update-downloaded', { version: '0.2.0' })
    expect(manager.getState()).toMatchObject({
      status: 'downloaded',
      availableVersion: '0.2.0',
      releaseUrl: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.2.0',
      canAutoUpdate: true,
      progress: 100,
      deferredWhileLive: true
    })

    // Background poll where stream goes offline and autoUpdater reports same/no newer update
    live = false
    mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      mockAutoUpdater.emit('checking-for-update')
      mockAutoUpdater.emit('update-not-available')
      return { updateInfo: { version: '0.2.0' } }
    })

    states.length = 0
    const afterPoll = await manager.checkForUpdates()
    expect(afterPoll).toMatchObject({
      status: 'downloaded',
      availableVersion: '0.2.0',
      deferredWhileLive: false
    })
    expect(states.some((s) => s.status === 'checking' || s.status === 'not-available')).toBe(false)

    // When a strictly newer version is found, transitions to available
    mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      mockAutoUpdater.emit('checking-for-update')
      mockAutoUpdater.emit('update-available', { version: '0.3.0' })
      return { updateInfo: { version: '0.3.0' } }
    })

    const newerState = await manager.checkForUpdates()
    expect(newerState).toMatchObject({
      status: 'available',
      availableVersion: '0.3.0',
      releaseUrl: 'https://github.com/TheJoshJ/stagehand/releases/tag/v0.3.0',
      canAutoUpdate: true
    })

    manager.quitAndInstall()
    expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
  })
})
