import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  MAX_PLUGIN_HTTP_RESPONSE_BYTES,
  MAX_PLUGIN_STORAGE_BYTES,
  executePluginHttpFetch,
  readPluginStorageSafe,
  writePluginStorageSafe
} from './pluginSandboxIpc'

describe('executePluginHttpFetch security controls', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('blocks redirects to ungranted hosts and localhost', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:8080/internal-admin' }
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    const onBlocked = vi.fn()

    await expect(
      executePluginHttpFetch({
        url: 'https://api.example.com/start',
        grantedPermissions: ['network:https://api.example.com/*'],
        getSecret: () => undefined,
        onBlocked
      })
    ).rejects.toThrow(/not granted/i)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onBlocked).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/internal-admin',
      expect.stringMatching(/not granted/i)
    )
  })

  it('strips secret-resolved headers, Authorization, and Cookie on cross-origin redirects to another granted host', async () => {
    const capturedHeaders: Array<Record<string, string>> = []

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      capturedHeaders.push({ ...((init?.headers as Record<string, string>) ?? {}) })

      if (url === 'https://api.example.com/auth') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn.other.example/resource' }
        })
      }

      return new Response('ok-body', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const res = await executePluginHttpFetch({
      url: 'https://api.example.com/auth',
      init: {
        headers: {
          'X-Api-Key': '{{secret:apiKey}}',
          Authorization: 'Bearer raw-token',
          Cookie: 'session=abc',
          'X-Public-Header': 'keep-me'
        }
      },
      grantedPermissions: [
        'network:https://api.example.com/*',
        'network:https://cdn.other.example/*'
      ],
      getSecret: (key) => (key === 'apiKey' ? 'super-secret-value' : undefined)
    })

    expect(res.ok).toBe(true)
    expect(res.bodyText).toBe('ok-body')
    expect(capturedHeaders).toHaveLength(2)

    // Hop 0 (origin A) receives the resolved secret
    expect(capturedHeaders[0]['X-Api-Key']).toBe('super-secret-value')
    expect(capturedHeaders[0]['Authorization']).toBe('Bearer raw-token')
    expect(capturedHeaders[0]['Cookie']).toBe('session=abc')
    expect(capturedHeaders[0]['X-Public-Header']).toBe('keep-me')

    // Hop 1 (cross-origin B) has secret header, Authorization, and Cookie stripped
    expect(capturedHeaders[1]['X-Api-Key']).toBeUndefined()
    expect(capturedHeaders[1]['Authorization']).toBeUndefined()
    expect(capturedHeaders[1]['Cookie']).toBeUndefined()
    expect(capturedHeaders[1]['X-Public-Header']).toBe('keep-me')
  })

  it('rejects streamed responses exceeding the 5 MB safety cap', async () => {
    const chunkSize = 1024 * 1024 // 1 MB
    const chunk = new Uint8Array(chunkSize).fill(0x61) // 'a'
    let emitted = 0

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted < 6) {
          emitted += 1
          controller.enqueue(chunk)
        } else {
          controller.close()
        }
      }
    })

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    expect(6 * chunkSize).toBeGreaterThan(MAX_PLUGIN_HTTP_RESPONSE_BYTES)

    await expect(
      executePluginHttpFetch({
        url: 'https://api.example.com/huge',
        grantedPermissions: ['network:https://api.example.com/*'],
        getSecret: () => undefined
      })
    ).rejects.toThrow(/5 MB/i)
  })

  it('reads plugin storage into a null-prototype object and enforces the 2 MB write cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stagehand-storage-test-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'plugin.json')

    writeFileSync(
      filePath,
      '{"__proto__":{"polluted":true},"constructor":"bad","safeKey":"ok"}',
      'utf-8'
    )

    const loaded = readPluginStorageSafe(filePath)
    expect(Object.getPrototypeOf(loaded)).toBeNull()
    expect(loaded['safeKey']).toBe('ok')
    expect(loaded['__proto__']).toBeUndefined()
    expect(loaded['constructor']).toBeUndefined()
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()

    const huge = Object.create(null) as Record<string, unknown>
    huge['data'] = 'x'.repeat(MAX_PLUGIN_STORAGE_BYTES + 1024)
    expect(() => writePluginStorageSafe(filePath, huge)).toThrow(/2 MB/i)
  })
})
