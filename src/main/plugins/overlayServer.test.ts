import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { MAX_OVERLAY_STATE_BYTES, PluginOverlayServer } from './overlayServer'

describe('PluginOverlayServer', () => {
  let server: PluginOverlayServer | null = null
  let tmpDir: string | null = null

  afterEach(() => {
    server?.dispose()
    server = null
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = null
    }
  })

  function setupServer() {
    tmpDir = mkdtempSync(join(tmpdir(), 'stagehand-overlay-test-'))
    mkdirSync(join(tmpDir, 'overlay'), { recursive: true })
    mkdirSync(join(tmpDir, 'assets'), { recursive: true })
    writeFileSync(join(tmpDir, 'overlay', 'lives.html'), '<h1>Lives</h1>')
    writeFileSync(join(tmpDir, 'assets', 'test.txt'), 'ok-asset')
    writeFileSync(join(tmpDir, 'secret.txt'), 'nope')

    const dir = tmpDir
    server = new PluginOverlayServer({
      getOverlayPluginDir: (id) => (id === 'rs3-tracker' ? dir : null)
    })
    return server
  }

  function testFetch(url: string, init?: RequestInit): Promise<Response> {
    return fetch(url, {
      ...init,
      headers: {
        Connection: 'close',
        ...(init?.headers ?? {})
      }
    })
  }

  it('serves overlay HTML, assets, state.json, and blocks path traversal', async () => {
    const srv = setupServer()

    const resState = await srv.setState('rs3-tracker', { lives: 3, selectedBossId: 'rasial' })
    expect(resState.ok).toBe(true)
    expect(resState.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/rs3-tracker$/)

    const stateResp = await testFetch(`${resState.url}/state.json`)
    expect(stateResp.status).toBe(200)
    expect(stateResp.headers.get('x-content-type-options')).toBe('nosniff')
    expect(stateResp.headers.get('access-control-allow-origin')).toBeNull()
    expect(await stateResp.json()).toEqual({ lives: 3, selectedBossId: 'rasial' })

    const htmlResp = await testFetch(`${resState.url}/lives`)
    expect(htmlResp.status).toBe(200)
    expect(htmlResp.headers.get('x-content-type-options')).toBe('nosniff')
    const csp = htmlResp.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("connect-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(await htmlResp.text()).toBe('<h1>Lives</h1>')

    const assetResp = await testFetch(`${resState.url}/assets/test.txt`)
    expect(assetResp.status).toBe(200)
    expect(assetResp.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await assetResp.text()).toBe('ok-asset')

    const traversalResp = await testFetch(`${resState.url}/assets/%2e%2e/secret.txt`)
    expect([403, 404]).toContain(traversalResp.status)
    expect(await traversalResp.text()).not.toContain('nope')

    const unknownPlugin = await testFetch(
      resState.url.replace('rs3-tracker', 'other-plugin') + '/state.json'
    )
    expect(unknownPlugin.status).toBe(404)
  })

  it('returns HTTP 400 on malformed percent-encoding without crashing', async () => {
    const srv = setupServer()
    const baseUrl = await srv.getBaseUrl('rs3-tracker')

    const badResp = await testFetch(`${baseUrl}/%E0%A4%A`)
    expect(badResp.status).toBe(400)
    expect(badResp.headers.get('x-content-type-options')).toBe('nosniff')

    // Server remains healthy afterwards
    const okResp = await testFetch(`${baseUrl}/state.json`)
    expect(okResp.status).toBe(200)
  })

  it('omits wildcard CORS headers on /state.json and /events and rejects OPTIONS', async () => {
    const srv = setupServer()
    const { url } = await srv.setState('rs3-tracker', { hp: 100 })

    const stateResp = await testFetch(`${url}/state.json`)
    expect(stateResp.headers.get('access-control-allow-origin')).toBeNull()

    const optResp = await testFetch(`${url}/state.json`, { method: 'OPTIONS' })
    expect(optResp.status).toBe(405)
    expect(optResp.headers.get('access-control-allow-origin')).toBeNull()

    const controller = new AbortController()
    const sseResp = await testFetch(`${url}/events`, { signal: controller.signal })
    expect(sseResp.status).toBe(200)
    expect(sseResp.headers.get('access-control-allow-origin')).toBeNull()
    expect(sseResp.headers.get('x-content-type-options')).toBe('nosniff')
    controller.abort()
    try {
      await sseResp.body?.cancel()
    } catch {
      // aborted stream
    }
  })

  it('rejects oversized setState payloads exceeding 1 MB cleanly', async () => {
    const srv = setupServer()
    const oversized = { blob: 'x'.repeat(MAX_OVERLAY_STATE_BYTES + 1024) }
    await expect(srv.setState('rs3-tracker', oversized)).rejects.toThrow(/1 MB/i)
  })
})
