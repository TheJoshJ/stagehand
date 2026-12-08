import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PluginOverlayServer } from './overlayServer'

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

  it('serves overlay HTML, assets, state.json, and blocks path traversal', async () => {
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

    const resState = await server.setState('rs3-tracker', { lives: 3, selectedBossId: 'rasial' })
    expect(resState.ok).toBe(true)
    expect(resState.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/rs3-tracker$/)

    const stateResp = await fetch(`${resState.url}/state.json`)
    expect(stateResp.status).toBe(200)
    expect(await stateResp.json()).toEqual({ lives: 3, selectedBossId: 'rasial' })

    const htmlResp = await fetch(`${resState.url}/lives`)
    expect(htmlResp.status).toBe(200)
    expect(await htmlResp.text()).toBe('<h1>Lives</h1>')

    const assetResp = await fetch(`${resState.url}/assets/test.txt`)
    expect(assetResp.status).toBe(200)
    expect(await assetResp.text()).toBe('ok-asset')

    const traversalResp = await fetch(`${resState.url}/assets/%2e%2e/secret.txt`)
    expect([403, 404]).toContain(traversalResp.status)
    expect(await traversalResp.text()).not.toContain('nope')

    const unknownPlugin = await fetch(resState.url.replace('rs3-tracker', 'other-plugin') + '/state.json')
    expect(unknownPlugin.status).toBe(404)
  })
})
