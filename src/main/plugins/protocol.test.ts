import { afterEach, describe, expect, it } from 'vitest'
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
})
