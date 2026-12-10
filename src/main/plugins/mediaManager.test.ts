import { afterEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  MAX_MEDIA_FILE_BYTES,
  MAX_PLUGIN_MEDIA_BYTES,
  MAX_PLUGIN_MEDIA_FILES,
  MEDIA_ASSET_ID_RE,
  PluginMediaManager
} from './mediaManager'

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48])
const MP3_BYTES = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16, 0x01)])
const WEBM_BYTES = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20, 0x02)])
const AVIF_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18,
  0x66, 0x74, 0x79, 0x70, // ftyp
  0x61, 0x76, 0x69, 0x66  // avif
])
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary')
const OGG_BYTES = Buffer.from('OggS\x00\x02\x00\x00', 'binary')

function makeWavBuffer(totalBytes: number, fillByte: number): Buffer {
  const buf = Buffer.alloc(totalBytes, fillByte)
  buf.write('RIFF', 0, 'ascii')
  buf.write('WAVE', 8, 'ascii')
  return buf
}

describe('PluginMediaManager', () => {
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
    const root = mkdtempSync(join(tmpdir(), 'stagehand-media-test-'))
    tempDirs.push(root)
    const baseDir = join(root, 'plugins-media')
    const sourceDir = join(root, 'source')
    mkdirSync(sourceDir, { recursive: true })
    return { root, baseDir, sourceDir }
  }

  it('imports allowed image, audio, and video files, formats URLs, and writes atomic _index.json', () => {
    const { baseDir, sourceDir } = setupFixture()
    const manager = new PluginMediaManager(baseDir)

    const imgPath = join(sourceDir, 'sponsor-banner.png')
    const audioPath = join(sourceDir, 'airhorn.mp3')
    const videoPath = join(sourceDir, 'alert.webm')
    const avifPath = join(sourceDir, 'hero.avif')
    writeFileSync(imgPath, PNG_BYTES)
    writeFileSync(audioPath, MP3_BYTES)
    writeFileSync(videoPath, WEBM_BYTES)
    writeFileSync(avifPath, AVIF_BYTES)

    const imported = manager.importFiles(
      'Sponsor-Slideshow',
      [imgPath, audioPath, videoPath, avifPath],
      'http://127.0.0.1:47291/p/sponsor-slideshow'
    )

    expect(imported).toHaveLength(4)

    expect(imported[0]).toMatchObject({
      name: 'sponsor-banner.png',
      kind: 'image',
      mime: 'image/png',
      sizeBytes: 14
    })
    expect(imported[0].id).toMatch(MEDIA_ASSET_ID_RE)
    expect(imported[0].id.endsWith('.png')).toBe(true)
    expect(imported[0].panelUrl).toBe(
      `stagehand-plugin://sponsor-slideshow/__media__/${imported[0].id}`
    )
    expect(imported[0].overlayUrl).toBe(
      `http://127.0.0.1:47291/p/sponsor-slideshow/media/${imported[0].id}`
    )

    expect(imported[1]).toMatchObject({
      name: 'airhorn.mp3',
      kind: 'audio',
      mime: 'audio/mpeg',
      sizeBytes: 19
    })
    expect(imported[2]).toMatchObject({
      name: 'alert.webm',
      kind: 'video',
      mime: 'video/webm',
      sizeBytes: 24
    })
    expect(imported[3]).toMatchObject({
      name: 'hero.avif',
      kind: 'image',
      mime: 'image/avif',
      sizeBytes: AVIF_BYTES.length
    })

    const mediaDir = manager.getMediaDir('sponsor-slideshow')
    for (const asset of imported) {
      expect(existsSync(join(mediaDir, asset.id))).toBe(true)
    }
    expect(existsSync(join(mediaDir, '_index.json'))).toBe(true)
    expect(existsSync(join(mediaDir, '_index.json.tmp'))).toBe(false)

    // Listing without overlay permission returns null overlayUrl and preserves createdAt asc order
    const listedNoOverlay = manager.list('sponsor-slideshow', null)
    expect(listedNoOverlay.map((a) => a.id)).toEqual(imported.map((a) => a.id))
    expect(listedNoOverlay.every((a) => a.overlayUrl === null)).toBe(true)
  })

  it('rejects disallowed extensions, directories, and missing files without polluting media dir', () => {
    const { baseDir, sourceDir } = setupFixture()
    const manager = new PluginMediaManager(baseDir)

    const exePath = join(sourceDir, 'malware.exe')
    const htmlPath = join(sourceDir, 'xss.html')
    const jsPath = join(sourceDir, 'script.js')
    const validPath = join(sourceDir, 'ok.png')
    const subDir = join(sourceDir, 'folder.png')
    writeFileSync(exePath, 'nope')
    writeFileSync(htmlPath, '<script>alert(1)</script>')
    writeFileSync(jsPath, 'console.log(1)')
    writeFileSync(validPath, PNG_BYTES)
    mkdirSync(subDir)

    expect(() => manager.importFiles('demo-plugin', [exePath], null)).toThrow(/unsupported/i)
    expect(() => manager.importFiles('demo-plugin', [htmlPath], null)).toThrow(/unsupported/i)
    expect(() => manager.importFiles('demo-plugin', [jsPath], null)).toThrow(/unsupported/i)
    expect(() => manager.importFiles('demo-plugin', [subDir], null)).toThrow(/not a regular file/i)
    expect(() => manager.importFiles('demo-plugin', [join(sourceDir, 'missing.png')], null)).toThrow(
      /does not exist/i
    )

    // Atomic batch rejection: if one file in a multi-select is invalid, none are imported
    expect(() => manager.importFiles('demo-plugin', [validPath, exePath], null)).toThrow(
      /unsupported/i
    )
    expect(manager.list('demo-plugin', null)).toEqual([])
  })

  it('enforces the 25 MB per-file cap, total storage cap, and 100-file count cap', () => {
    const { baseDir, sourceDir } = setupFixture()
    expect(MAX_MEDIA_FILE_BYTES).toBe(25 * 1024 * 1024)
    expect(MAX_PLUGIN_MEDIA_BYTES).toBe(200 * 1024 * 1024)
    expect(MAX_PLUGIN_MEDIA_FILES).toBe(100)

    // 1. Default 25 MB per-file cap
    const defaultManager = new PluginMediaManager(baseDir)
    const hugeVideo = join(sourceDir, 'huge.mp4')
    writeFileSync(hugeVideo, '')
    truncateSync(hugeVideo, MAX_MEDIA_FILE_BYTES + 1)
    expect(() => defaultManager.importFiles('alerts', [hugeVideo], null)).toThrow(/25 MB/i)

    // 2. Total per-plugin byte cap (use small limit for fast test)
    const byteCappedManager = new PluginMediaManager(join(baseDir, 'capped'), {
      maxFileBytes: 1024,
      maxPluginBytes: 1500,
      maxPluginFiles: 100
    })
    const clipA = join(sourceDir, 'clipA.wav')
    const clipB = join(sourceDir, 'clipB.wav')
    writeFileSync(clipA, makeWavBuffer(900, 1))
    writeFileSync(clipB, makeWavBuffer(700, 2))
    expect(byteCappedManager.importFiles('soundboard', [clipA], null)).toHaveLength(1)
    expect(() => byteCappedManager.importFiles('soundboard', [clipB], null)).toThrow(
      /total storage limit/i
    )
    expect(byteCappedManager.list('soundboard', null)).toHaveLength(1)

    // 3. 100-file count cap
    const countManager = new PluginMediaManager(join(baseDir, 'count-cap'))
    const tinyFiles: string[] = []
    for (let i = 0; i < MAX_PLUGIN_MEDIA_FILES; i++) {
      const p = join(sourceDir, `slide-${i}.png`)
      writeFileSync(p, Buffer.concat([PNG_BYTES, Buffer.from(`-${i}`)]))
      tinyFiles.push(p)
    }
    const extraFile = join(sourceDir, 'slide-101.png')
    writeFileSync(extraFile, Buffer.concat([PNG_BYTES, Buffer.from('-101')]))

    const imported100 = countManager.importFiles('slides', tinyFiles, null)
    expect(imported100).toHaveLength(MAX_PLUGIN_MEDIA_FILES)
    expect(() => countManager.importFiles('slides', [extraFile], null)).toThrow(/100 files/i)
  })

  it('prunes missing files on list(), deletes assets cleanly, rejects traversal/invalid IDs, and clears plugin dir', () => {
    const { baseDir, sourceDir } = setupFixture()
    const manager = new PluginMediaManager(baseDir)

    const aPath = join(sourceDir, 'first.gif')
    const bPath = join(sourceDir, 'second.ogg')
    writeFileSync(aPath, GIF_BYTES)
    writeFileSync(bPath, OGG_BYTES)

    const [first, second] = manager.importFiles('alerts', [aPath, bPath], null)
    const [other] = manager.importFiles('other-plugin', [aPath], null)
    const alertsDir = manager.getMediaDir('alerts')

    // Simulate external deletion of the first file on disk -> list() prunes it from _index.json
    rmSync(join(alertsDir, first.id))
    const afterPrune = manager.list('alerts', null)
    expect(afterPrune.map((a) => a.id)).toEqual([second.id])
    const rawIndex = JSON.parse(readFileSync(join(alertsDir, '_index.json'), 'utf-8')) as Record<
      string,
      unknown
    >
    expect(Object.keys(rawIndex)).toEqual([second.id])

    // Delete valid existing asset
    expect(manager.delete('alerts', second.id)).toBe(true)
    expect(existsSync(join(alertsDir, second.id))).toBe(false)
    expect(manager.list('alerts', null)).toEqual([])

    // Deleting a non-existent valid ID returns false
    expect(manager.delete('alerts', 'm_abcdef012345.png')).toBe(false)

    // Reject path traversal & invalid IDs
    expect(() => manager.delete('alerts', '../other-plugin/' + other.id)).toThrow(/invalid media asset/i)
    expect(() => manager.delete('alerts', '_index.json')).toThrow(/invalid media asset/i)
    expect(() => manager.delete('alerts', 'm_short.png')).toThrow(/invalid media asset/i)
    expect(() => manager.delete('alerts', 'm_ABCDEF012345.png')).toThrow(/invalid media asset/i)
    expect(() => manager.getMediaDir('../escape')).toThrow(/invalid plugin id/i)

    // Other plugin remains intact when clearing alerts
    manager.clearPlugin('alerts')
    expect(existsSync(alertsDir)).toBe(false)
    expect(manager.list('other-plugin', null).map((a) => a.id)).toEqual([other.id])
  })

  it('validates magic bytes on import and rejects spoofed HTML/executables renamed to media extensions', () => {
    const { baseDir, sourceDir } = setupFixture()
    const manager = new PluginMediaManager(baseDir)

    const spoofedHtmlPng = join(sourceDir, 'fake.png')
    const spoofedExePng = join(sourceDir, 'payload.png')
    const spoofedMp3 = join(sourceDir, 'fake.mp3')
    const spoofedMp4 = join(sourceDir, 'fake.mp4')
    const spoofedSvg = join(sourceDir, 'fake.svg')
    const emptyPng = join(sourceDir, 'empty.png')

    writeFileSync(spoofedHtmlPng, '<html><body><script>alert(1)</script></body></html>')
    writeFileSync(spoofedExePng, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]))
    writeFileSync(spoofedMp3, 'not-actually-mp3')
    writeFileSync(spoofedMp4, 'not-actually-mp4-container')
    writeFileSync(spoofedSvg, '<html>not svg</html>')
    writeFileSync(emptyPng, '')

    for (const badPath of [spoofedHtmlPng, spoofedExePng, spoofedMp3, spoofedMp4, spoofedSvg, emptyPng]) {
      expect(() => manager.importFiles('demo-plugin', [badPath], null)).toThrow(/do not match/i)
    }
    expect(manager.list('demo-plugin', null)).toEqual([])

    // Valid headers for remaining formats succeed
    const jpgPath = join(sourceDir, 'photo.jpg')
    const webpPath = join(sourceDir, 'banner.webp')
    const svgPath = join(sourceDir, 'logo.svg')
    const xmlSvgPath = join(sourceDir, 'logo-xml.svg')
    const rawMp3Path = join(sourceDir, 'sync.mp3')
    const mp4Path = join(sourceDir, 'clip.mp4')
    const m4aPath = join(sourceDir, 'voice.m4a')

    writeFileSync(jpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))
    const webpBuf = Buffer.alloc(16, 0)
    webpBuf.write('RIFF', 0, 'ascii')
    webpBuf.write('WEBP', 8, 'ascii')
    writeFileSync(webpPath, webpBuf)
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>')
    writeFileSync(xmlSvgPath, '<?xml version="1.0" encoding="UTF-8"?><svg/>')
    writeFileSync(rawMp3Path, Buffer.from([0xff, 0xfb, 0x90, 0x00]))
    const ftypBuf = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    writeFileSync(mp4Path, ftypBuf)
    writeFileSync(m4aPath, ftypBuf)

    const imported = manager.importFiles(
      'demo-plugin',
      [jpgPath, webpPath, svgPath, xmlSvgPath, rawMp3Path, mp4Path, m4aPath],
      null
    )
    expect(imported).toHaveLength(7)
  })
})
