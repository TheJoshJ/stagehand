import { describe, expect, it, afterEach } from 'vitest'
import { request as httpRequest } from 'http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  MAX_OVERLAY_STATE_BYTES,
  MAX_SSE_PER_PLUGIN,
  PluginOverlayServer
} from './overlayServer'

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
    mkdirSync(join(tmpDir, 'media'), { recursive: true })
    writeFileSync(join(tmpDir, 'overlay', 'lives.html'), '<h1>Lives</h1>')
    writeFileSync(join(tmpDir, 'assets', 'test.txt'), 'ok-asset')
    writeFileSync(
      join(tmpDir, 'assets', 'icon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    )
    writeFileSync(join(tmpDir, 'media', 'm_aabbccddeeff.mp3'), '0123456789abcdefghij')
    writeFileSync(
      join(tmpDir, 'media', 'm_001122334455.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(2)</script></svg>'
    )
    writeFileSync(join(tmpDir, 'media', '_index.json'), '{"private":true}')
    writeFileSync(join(tmpDir, 'secret.txt'), 'nope')

    const dir = tmpDir
    const mediaDir = join(tmpDir, 'media')
    server = new PluginOverlayServer({
      getOverlayPluginDir: (id) => (id === 'rs3-tracker' ? dir : null),
      getOverlayPluginMediaDir: (id) => (id === 'rs3-tracker' ? mediaDir : null)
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
    expect(csp).toContain("media-src 'self' data: blob:")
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

  it('serves /media/<id> with byte-range streaming, HEAD support, 416 on invalid range, and blocks traversal/_index.json', async () => {
    const srv = setupServer()
    const baseUrl = await srv.getBaseUrl('rs3-tracker')

    // 200 full response
    const fullResp = await testFetch(`${baseUrl}/media/m_aabbccddeeff.mp3`)
    expect(fullResp.status).toBe(200)
    expect(fullResp.headers.get('content-type')).toBe('audio/mpeg')
    expect(fullResp.headers.get('accept-ranges')).toBe('bytes')
    expect(fullResp.headers.get('content-length')).toBe('20')
    expect(fullResp.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await fullResp.text()).toBe('0123456789abcdefghij')

    // HEAD response
    const headResp = await testFetch(`${baseUrl}/media/m_aabbccddeeff.mp3`, { method: 'HEAD' })
    expect(headResp.status).toBe(200)
    expect(headResp.headers.get('content-type')).toBe('audio/mpeg')
    expect(headResp.headers.get('accept-ranges')).toBe('bytes')
    expect(headResp.headers.get('content-length')).toBe('20')
    expect(await headResp.text()).toBe('')

    // 206 Partial Content with explicit byte range
    const rangeResp = await testFetch(`${baseUrl}/media/m_aabbccddeeff.mp3`, {
      headers: { Range: 'bytes=10-14' }
    })
    expect(rangeResp.status).toBe(206)
    expect(rangeResp.headers.get('content-range')).toBe('bytes 10-14/20')
    expect(rangeResp.headers.get('content-length')).toBe('5')
    expect(rangeResp.headers.get('accept-ranges')).toBe('bytes')
    expect(await rangeResp.text()).toBe('abcde')

    // 206 Partial Content with open-ended range
    const tailResp = await testFetch(`${baseUrl}/media/m_aabbccddeeff.mp3`, {
      headers: { Range: 'bytes=16-' }
    })
    expect(tailResp.status).toBe(206)
    expect(tailResp.headers.get('content-range')).toBe('bytes 16-19/20')
    expect(await tailResp.text()).toBe('ghij')

    // 416 Range Not Satisfiable on invalid range
    const invalidRange = await testFetch(`${baseUrl}/media/m_aabbccddeeff.mp3`, {
      headers: { Range: 'bytes=100-200' }
    })
    expect(invalidRange.status).toBe(416)
    expect(invalidRange.headers.get('content-range')).toBe('bytes */20')

    // Blocks _index.json and traversal
    const indexResp = await testFetch(`${baseUrl}/media/_index.json`)
    expect(indexResp.status).toBe(403)
    const traversalResp = await testFetch(`${baseUrl}/media/%2e%2e/secret.txt`)
    expect([403, 404]).toContain(traversalResp.status)
    expect(await traversalResp.text()).not.toContain('nope')

    // Missing valid media ID -> 404
    const missingResp = await testFetch(`${baseUrl}/media/m_112233445566.png`)
    expect(missingResp.status).toBe(404)
  })

  it('rejects DNS-rebinding Host headers with 403 and sets Cross-Origin-Resource-Policy: same-origin', async () => {
    const srv = setupServer()
    const baseUrl = await srv.getBaseUrl('rs3-tracker')
    const parsed = new URL(baseUrl)
    const port = Number(parsed.port)

    const rawGet = (hostHeader: string) =>
      new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>(
        (resolveReq, rejectReq) => {
          const req = httpRequest(
            {
              host: '127.0.0.1',
              port,
              path: '/p/rs3-tracker/state.json',
              method: 'GET',
              headers: { Host: hostHeader, Connection: 'close' }
            },
            (res) => {
              let body = ''
              res.setEncoding('utf8')
              res.on('data', (chunk) => {
                body += chunk
              })
              res.on('end', () => {
                resolveReq({ status: res.statusCode ?? 0, headers: res.headers, body })
              })
            }
          )
          req.on('error', rejectReq)
          req.end()
        }
      )

    const rebind = await rawGet(`evil.attacker.com:${port}`)
    expect(rebind.status).toBe(403)
    expect(rebind.headers['cross-origin-resource-policy']).toBe('same-origin')

    const wrongPort = await rawGet('127.0.0.1:9999')
    expect(wrongPort.status).toBe(403)

    const localhostOk = await rawGet(`localhost:${port}`)
    expect(localhostOk.status).toBe(200)
    expect(localhostOk.headers['cross-origin-resource-policy']).toBe('same-origin')

    const ipv6Ok = await rawGet(`[::1]:${port}`)
    expect(ipv6Ok.status).toBe(200)
  })

  it('adds sandbox CSP on SVG and non-HTML media responses', async () => {
    const srv = setupServer()
    const baseUrl = await srv.getBaseUrl('rs3-tracker')

    const assetSvg = await testFetch(`${baseUrl}/assets/icon.svg`)
    expect(assetSvg.status).toBe(200)
    expect(assetSvg.headers.get('content-security-policy')).toBe(
      "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    )

    const mediaSvg = await testFetch(`${baseUrl}/media/m_001122334455.svg`)
    expect(mediaSvg.status).toBe(200)
    expect(mediaSvg.headers.get('content-security-policy')).toBe(
      "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    )
  })

  it('caps SSE connections per plugin and returns 429 when exceeded', async () => {
    const srv = setupServer()
    const baseUrl = await srv.getBaseUrl('rs3-tracker')
    const parsed = new URL(baseUrl)
    const port = Number(parsed.port)

    const openSse = () =>
      new Promise<{ status: number; destroy: () => void }>((resolveReq, rejectReq) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: '/p/rs3-tracker/events',
            method: 'GET',
            headers: { Host: `127.0.0.1:${port}` }
          },
          (res) => {
            resolveReq({
              status: res.statusCode ?? 0,
              destroy: () => {
                res.destroy()
                req.destroy()
              }
            })
          }
        )
        req.on('error', rejectReq)
        req.end()
      })

    const handles: Array<{ status: number; destroy: () => void }> = []
    try {
      for (let i = 0; i < MAX_SSE_PER_PLUGIN; i++) {
        const h = await openSse()
        expect(h.status).toBe(200)
        handles.push(h)
      }

      const overflow = await openSse()
      expect(overflow.status).toBe(429)
      overflow.destroy()
    } finally {
      for (const h of handles) {
        h.destroy()
      }
    }
  })
})
