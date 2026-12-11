import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
  protocol: {
    handle: vi.fn()
  }
}))

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createPluginProtocolHandler } from './protocol'
import { resolveSafeFilePath } from './staticAssets'

describe('plugin protocol handler & staticAssets containment', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  function setupFixture() {
    const base = mkdtempSync(join(tmpdir(), 'stagehand-protocol-test-'))
    tempDirs.push(base)
    const pluginDir = join(base, 'plugin')
    const outsideDir = join(base, 'outside')
    mkdirSync(pluginDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(pluginDir, 'panel.html'), '<h1>Panel</h1>')
    writeFileSync(join(pluginDir, 'worker.js'), 'console.log("ok")')
    writeFileSync(join(outsideDir, 'secret.txt'), 'top-secret-outside')
    writeFileSync(join(base, 'secret.txt'), 'top-secret-parent')
    return { base, pluginDir, outsideDir }
  }

  it('serves only the public UI kit to installed plugins', async () => {
    const { pluginDir } = setupFixture()
    const handler = createPluginProtocolHandler({
      getPluginDir: id => id === 'demo-plugin' ? pluginDir : null,
      getPluginEntry: () => null
    })
    const get = (file: string, id = 'demo-plugin') =>
      handler({ url: `stagehand-plugin://${id}/__ui__/v1/${file}` })
    for (const file of ['stagehand.css', 'plugins.css', 'icons.js', 'stagehand.js', 'figtree.woff2']) {
      const response = await get(file)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe(
        file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'font/woff2'
      )
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0)
    }
    expect((await get('stagehand.css', 'absent')).status).toBe(404)
    expect((await get('..%2fdemo%2findex.html')).status).toBe(404)
    expect((await get('panel.html')).status).toBe(404)
  })

  it('blocks path traversal with 403 and sets X-Content-Type-Options: nosniff', async () => {
    const { pluginDir } = setupFixture()
    const handler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'worker.js'
    })

    const traversal = handler({ url: 'stagehand-plugin://demo-plugin/%2e%2e%2fsecret.txt' })
    expect(traversal.status).toBe(403)
    expect(traversal.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await traversal.text()).not.toContain('top-secret')

    const backslashTraversal = handler({ url: 'stagehand-plugin://demo-plugin/..%5csecret.txt' })
    expect(backslashTraversal.status).toBe(403)
    expect(backslashTraversal.headers.get('X-Content-Type-Options')).toBe('nosniff')

    expect(resolveSafeFilePath(pluginDir, '../secret.txt')).toEqual({ ok: false, status: 403 })
    expect(resolveSafeFilePath(pluginDir, 'missing.txt')).toEqual({ ok: false, status: 404 })
    const okResolved = resolveSafeFilePath(pluginDir, 'worker.js')
    expect(okResolved.ok).toBe(true)
    if (okResolved.ok) {
      expect(okResolved.mime).toBe('application/javascript; charset=utf-8')
    }
  })

  it('blocks symlink / junction escapes outside plugin root with 403', async () => {
    const { pluginDir, outsideDir } = setupFixture()
    const handler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'worker.js'
    })

    let relEscapePath: string | null = null
    try {
      symlinkSync(join(outsideDir, 'secret.txt'), join(pluginDir, 'escape-file.txt'), 'file')
      relEscapePath = 'escape-file.txt'
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') {
        try {
          symlinkSync(outsideDir, join(pluginDir, 'escape-dir'), 'junction')
          relEscapePath = 'escape-dir/secret.txt'
        } catch (junctionErr) {
          const jCode = (junctionErr as NodeJS.ErrnoException).code
          if (jCode !== 'EPERM' && jCode !== 'EACCES') {
            throw junctionErr
          }
        }
      } else {
        throw err
      }
    }

    if (!relEscapePath) {
      // OS lacks symlink/junction privilege in this environment — still verify normal containment works
      expect(resolveSafeFilePath(pluginDir, '../outside/secret.txt')).toEqual({ ok: false, status: 403 })
      return
    }

    expect(resolveSafeFilePath(pluginDir, relEscapePath)).toEqual({ ok: false, status: 403 })

    const res = handler({ url: `stagehand-plugin://demo-plugin/${relEscapePath}` })
    expect(res.status).toBe(403)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await res.text()).not.toContain('top-secret-outside')
  })

  it('serves plugin HTML with strict CSP (no https: in img-src, connect-src none) and nosniff', async () => {
    const { pluginDir } = setupFixture()
    const handler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'worker.js'
    })

    const htmlRes = handler({ url: 'stagehand-plugin://demo-plugin/panel.html' })
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const csp = htmlRes.headers.get('Content-Security-Policy') ?? ''
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("frame-src 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("img-src 'self' data: blob:")
    expect(csp).toContain("media-src 'self' data: blob:")
    expect(csp).not.toMatch(/img-src[^;]*https:/i)

    const jsRes = handler({ url: 'stagehand-plugin://demo-plugin/worker.js' })
    expect(jsRes.status).toBe(200)
    expect(jsRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(jsRes.headers.get('Content-Type')).toBe('application/javascript; charset=utf-8')
  })

  it('validates and escapes entry path in __worker__.html', async () => {
    const { pluginDir } = setupFixture()

    const unsafeHandler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'worker.js"><script>alert(1)</script>'
    })
    const blocked = unsafeHandler({ url: 'stagehand-plugin://demo-plugin/__worker__.html' })
    expect(blocked.status).toBe(403)
    expect(blocked.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const safeHandler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'dist/my worker.js'
    })
    const ok = safeHandler({ url: 'stagehand-plugin://demo-plugin/__worker__.html' })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const html = await ok.text()
    expect(html).toContain('src="stagehand-plugin://demo-plugin/dist/my%20worker.js"')
  })

  it('serves __media__ assets with HTTP Range support and blocks _index.json & traversal', async () => {
    const { base, pluginDir } = setupFixture()
    const mediaDir = join(base, 'media')
    mkdirSync(mediaDir, { recursive: true })
    const payload = Buffer.from('0123456789abcdefghij')
    writeFileSync(join(mediaDir, 'm_0123456789ab.mp4'), payload)
    writeFileSync(join(mediaDir, '_index.json'), '{"secret":"metadata"}')

    const handler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'worker.js',
      getPluginMediaDir: (id) => (id === 'demo-plugin' ? mediaDir : null)
    })

    // Full 200 response includes Accept-Ranges: bytes and video/mp4 MIME
    const fullRes = handler({ url: 'stagehand-plugin://demo-plugin/__media__/m_0123456789ab.mp4' })
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('Content-Type')).toBe('video/mp4')
    expect(fullRes.headers.get('Accept-Ranges')).toBe('bytes')
    expect(fullRes.headers.get('Content-Length')).toBe(String(payload.length))
    expect(fullRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await fullRes.text()).toBe('0123456789abcdefghij')

    // 206 Partial Content with byte range
    const rangeRes = handler({
      url: 'stagehand-plugin://demo-plugin/__media__/m_0123456789ab.mp4',
      headers: new Headers({ Range: 'bytes=5-9' })
    })
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('Content-Range')).toBe(`bytes 5-9/${payload.length}`)
    expect(rangeRes.headers.get('Content-Length')).toBe('5')
    expect(rangeRes.headers.get('Accept-Ranges')).toBe('bytes')
    expect(await rangeRes.text()).toBe('56789')

    // Invalid range -> 416
    const badRange = handler({
      url: 'stagehand-plugin://demo-plugin/__media__/m_0123456789ab.mp4',
      headers: new Headers({ Range: 'bytes=999-1000' })
    })
    expect(badRange.status).toBe(416)
    expect(badRange.headers.get('Content-Range')).toBe(`bytes */${payload.length}`)

    // HEAD returns headers without body
    const headRes = handler({
      url: 'stagehand-plugin://demo-plugin/__media__/m_0123456789ab.mp4',
      method: 'HEAD'
    })
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Content-Length')).toBe(String(payload.length))
    expect(await headRes.text()).toBe('')

    // Blocks _index.json and traversal with 403
    const indexRes = handler({ url: 'stagehand-plugin://demo-plugin/__media__/_index.json' })
    expect(indexRes.status).toBe(403)
    const traversalRes = handler({
      url: 'stagehand-plugin://demo-plugin/__media__/%2e%2e%2fsecret.txt'
    })
    expect(traversalRes.status).toBe(403)
    const backslashTraversalRes = handler({
      url: 'stagehand-plugin://demo-plugin/__media__/..%5csecret.txt'
    })
    expect(backslashTraversalRes.status).toBe(403)

    // Missing valid media ID returns 404
    const missingRes = handler({
      url: 'stagehand-plugin://demo-plugin/__media__/m_ffffffffffff.png'
    })
    expect(missingRes.status).toBe(404)
  })

  it('adds sandbox CSP on SVG and non-HTML media responses to block SVG script execution', async () => {
    const { base, pluginDir } = setupFixture()
    const mediaDir = join(base, 'media')
    mkdirSync(mediaDir, { recursive: true })
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    writeFileSync(join(pluginDir, 'icon.svg'), svgContent)
    writeFileSync(join(mediaDir, 'm_0123456789ab.svg'), svgContent)

    const handler = createPluginProtocolHandler({
      getPluginDir: (id) => (id === 'demo-plugin' ? pluginDir : null),
      getPluginEntry: () => 'worker.js',
      getPluginMediaDir: (id) => (id === 'demo-plugin' ? mediaDir : null)
    })

    const pluginSvg = handler({ url: 'stagehand-plugin://demo-plugin/icon.svg' })
    expect(pluginSvg.status).toBe(200)
    expect(pluginSvg.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(pluginSvg.headers.get('Content-Security-Policy')).toBe(
      "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    )

    const mediaSvg = handler({ url: 'stagehand-plugin://demo-plugin/__media__/m_0123456789ab.svg' })
    expect(mediaSvg.status).toBe(200)
    expect(mediaSvg.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(mediaSvg.headers.get('Content-Security-Policy')).toBe(
      "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    )
    expect(await mediaSvg.text()).toBe(svgContent)
  })
})
