import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import AdmZip from 'adm-zip'
import { isPrivateOrLocalHost } from '../net/urlGuard'
import {
  MAX_MANIFEST_BYTES,
  MAX_ZIP_FILES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  diffPermissions,
  extractPluginZipSafe,
  inspectPluginZip,
  isSafeRelativePath,
  isSafeStorageKey,
  isUrlAllowedByPermissions,
  isValidPermission,
  resolveSecretPlaceholders,
  validatePluginManifest
} from './permissions'

describe('plugin permissions & manifest validation', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('enforces explicit network grants for http(s) and ws(s)', () => {
    const perms = [
      'network:https://openapi.api.govee.com/*',
      'network:ws://127.0.0.1:4455/*'
    ] as const

    expect(isValidPermission('network:https://openapi.api.govee.com/*')).toBe(true)
    expect(isValidPermission('network:ws://127.0.0.1:4455/*')).toBe(true)
    expect(isValidPermission('network:file:///etc/passwd')).toBe(false)

    expect(isUrlAllowedByPermissions('https://openapi.api.govee.com/router/api/v1/user/devices', perms).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('https://evil.example.com/steal', perms).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('ws://127.0.0.1:4455/', perms).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('ws://127.0.0.1:9999/', perms).allowed).toBe(false)
  })

  it('blocks IPv6-mapped private/loopback hosts', () => {
    expect(isPrivateOrLocalHost('[::ffff:127.0.0.1]')).toBe(true)
    expect(isPrivateOrLocalHost('[::ffff:7f00:1]')).toBe(true)
    expect(isPrivateOrLocalHost('[::ffff:169.254.169.254]')).toBe(true)
    expect(isPrivateOrLocalHost('[::ffff:10.0.0.1]')).toBe(true)

    const perms = ['network:http://127.0.0.1:4455/*', 'network:https://api.example.com/*'] as const
    expect(isUrlAllowedByPermissions('http://[::ffff:127.0.0.1]:4455/secret', perms).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('http://[::ffff:169.254.169.254]/latest/meta-data/', perms).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('https://[::ffff:10.0.0.1]/internal', perms).allowed).toBe(false)
  })

  it('substitutes secret placeholders and reports missing secrets', () => {
    const ok = resolveSecretPlaceholders(
      { 'Govee-API-Key': '{{secret:apiKey}}' },
      (k) => (k === 'apiKey' ? 'top-secret' : undefined)
    )
    expect(ok.missingKey).toBeUndefined()
    expect(ok.headers['Govee-API-Key']).toBe('top-secret')

    const missing = resolveSecretPlaceholders({ Authorization: 'Bearer {{secret:token}}' }, () => undefined)
    expect(missing.missingKey).toBe('token')
  })

  it('detects newly requested permissions on update', () => {
    expect(diffPermissions(['twitch:events:read'], ['twitch:events:read', 'twitch:mod'])).toEqual(['twitch:mod'])
  })

  it('rejects unsafe manifest entry paths (traversal, quotes, angle brackets, backticks, control chars)', () => {
    const unsafeEntries = [
      '../escape.js',
      'sub/../../escape.js',
      '/etc/passwd',
      '\\windows\\system32\\cmd.exe',
      'plugin"><script>alert(1)</script>.js',
      "plugin'.js",
      'plugin<evil>.js',
      'plugin`cmd`.js',
      'plugin\0.js',
      'plugin\n.js'
    ]

    for (const entry of unsafeEntries) {
      const res = validatePluginManifest({
        id: 'bad-plugin',
        name: 'Bad',
        version: '1.0.0',
        entry,
        permissions: []
      })
      expect(res.ok, `expected "${entry}" to be rejected`).toBe(false)
    }

    const ok = validatePluginManifest({
      id: 'good-plugin',
      name: 'Good',
      version: '1.0.0',
      entry: 'dist/worker.js',
      ui: 'panel.html',
      permissions: []
    })
    expect(ok.ok).toBe(true)
  })

  it('validates storage keys and rejects prototype-pollution keys', () => {
    expect(isSafeStorageKey('__proto__')).toBe(false)
    expect(isSafeStorageKey('constructor')).toBe(false)
    expect(isSafeStorageKey('prototype')).toBe(false)
    expect(isSafeStorageKey('')).toBe(false)
    expect(isSafeStorageKey('a'.repeat(129))).toBe(false)
    expect(isSafeStorageKey(123)).toBe(false)
    expect(isSafeStorageKey(null)).toBe(false)
    expect(isSafeStorageKey(undefined)).toBe(false)

    expect(isSafeStorageKey('user_prefs')).toBe(true)
    expect(isSafeStorageKey('a'.repeat(128))).toBe(true)
  })

  it('enforces file-count cap and cleans up destination on failure in extractPluginZipSafe', () => {
    const parent = mkdtempSync(join(tmpdir(), 'stagehand-zip-count-'))
    tempDirs.push(parent)
    const destDir = join(parent, 'extracted')

    const zip = new AdmZip()
    for (let i = 0; i <= MAX_ZIP_FILES; i++) {
      zip.addFile(`f${i}.txt`, Buffer.from('x'))
    }

    expect(() => extractPluginZipSafe(zip.toBuffer(), '', destDir)).toThrow(/maximum file count/i)
    expect(existsSync(destDir)).toBe(false)
  })

  it('enforces uncompressed-size cap and cleans up destination on failure in extractPluginZipSafe', () => {
    const parent = mkdtempSync(join(tmpdir(), 'stagehand-zip-size-'))
    tempDirs.push(parent)
    const destDir = join(parent, 'extracted')

    const zip = new AdmZip()
    // Highly compressible zero buffers exceed 50 MB uncompressed while staying tiny in memory
    const chunk = Buffer.alloc(11 * 1024 * 1024, 0)
    for (let i = 0; i < 5; i++) {
      zip.addFile(`big-${i}.bin`, chunk)
    }
    expect(5 * chunk.byteLength).toBeGreaterThan(MAX_ZIP_UNCOMPRESSED_BYTES)

    expect(() => extractPluginZipSafe(zip.toBuffer(), '', destDir)).toThrow(/maximum uncompressed size/i)
    expect(existsSync(destDir)).toBe(false)
  })

  it('rejects symlink entries inside plugin zips and cleans up destination', () => {
    const parent = mkdtempSync(join(tmpdir(), 'stagehand-zip-symlink-'))
    tempDirs.push(parent)
    const destDir = join(parent, 'extracted')

    const zip = new AdmZip()
    zip.addFile('ok.txt', Buffer.from('hello'))
    zip.addFile('evil-link', Buffer.from('/etc/passwd'), '', 0o120777)
    const linkEntry = zip.getEntry('evil-link')
    expect(linkEntry).toBeTruthy()
    linkEntry!.header.attr = (0o120777 << 16) >>> 0

    expect(() => extractPluginZipSafe(zip.toBuffer(), '', destDir)).toThrow(/symlink/i)
    expect(existsSync(destDir)).toBe(false)
  })

  it('accepts hotkeys, plugins:bus, and activity:write static permissions', () => {
    expect(isValidPermission('hotkeys')).toBe(true)
    expect(isValidPermission('plugins:bus')).toBe(true)
    expect(isValidPermission('activity:write')).toBe(true)
    expect(isValidPermission('plugins:unknown')).toBe(false)

    const res = validatePluginManifest({
      id: 'tier1-plugin',
      name: 'Tier 1 Plugin',
      version: '1.0.0',
      entry: 'plugin.js',
      permissions: ['hotkeys', 'plugins:bus', 'activity:write']
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.manifest.permissions).toEqual(['hotkeys', 'plugins:bus', 'activity:write'])
    }
  })

  it('parses, validates, deduplicates, and caps manifest.hotkeys', () => {
    const res = validatePluginManifest({
      id: 'hotkey-plugin',
      name: 'Hotkey Plugin',
      version: '1.0.0',
      entry: 'plugin.js',
      permissions: ['hotkeys'],
      hotkeys: [
        {
          id: 'toggle-lights',
          label: 'Toggle Lights',
          description: 'Turn studio lights on or off',
          defaultAccelerator: 'CommandOrControl+Shift+L'
        },
        // Duplicate ID (different casing) should be dropped
        {
          id: 'TOGGLE-LIGHTS',
          label: 'Duplicate Toggle'
        },
        // Invalid IDs / missing label should be skipped
        { id: '-bad-start', label: 'Bad Start' },
        { id: 'bad id!', label: 'Bad Chars' },
        { id: 'a'.repeat(49), label: 'Too Long' },
        { id: 'empty-label', label: '   ' },
        null,
        'not-an-object',
        // Valid minimal hotkey
        { id: 'clip_now', label: 'Create Clip' }
      ]
    })

    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.manifest.hotkeys).toEqual([
        {
          id: 'toggle-lights',
          label: 'Toggle Lights',
          description: 'Turn studio lights on or off',
          defaultAccelerator: 'CommandOrControl+Shift+L'
        },
        {
          id: 'clip_now',
          label: 'Create Clip'
        }
      ])
    }

    // Cap at 16 hotkeys per plugin
    const manyHotkeys = Array.from({ length: 20 }, (_, i) => ({
      id: `hk-${i}`,
      label: `Hotkey ${i}`
    }))
    const capped = validatePluginManifest({
      id: 'many-hotkeys',
      name: 'Many Hotkeys',
      version: '1.0.0',
      entry: 'plugin.js',
      permissions: ['hotkeys'],
      hotkeys: manyHotkeys
    })
    expect(capped.ok).toBe(true)
    if (capped.ok) {
      expect(capped.manifest.hotkeys).toHaveLength(16)
      expect(capped.manifest.hotkeys?.[0].id).toBe('hk-0')
      expect(capped.manifest.hotkeys?.[15].id).toBe('hk-15')
    }
  })

  it('rejects URL userinfo (credentials) in both isValidPermission and isUrlAllowedByPermissions', () => {
    expect(isValidPermission('network:https://user:pass@api.example.com/*')).toBe(false)
    expect(isValidPermission('network:https://user@api.example.com/*')).toBe(false)
    expect(isValidPermission('network:wss://:secret@ws.example.com/*')).toBe(false)

    const perms = ['network:https://api.example.com/*'] as const
    expect(isUrlAllowedByPermissions('https://user:pass@api.example.com/v1', perms)).toEqual({
      allowed: false,
      reason: expect.stringMatching(/userinfo|credentials/i)
    })
    expect(isUrlAllowedByPermissions('https://user@api.example.com/v1', perms).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('https://:pass@api.example.com/v1', perms).allowed).toBe(false)

    // Defense in depth: even if a persisted permission somehow contained userinfo, it must not grant access
    const poisonedPerms = ['network:https://user:pass@api.example.com/*'] as unknown as readonly (
      `network:${string}`
    )[]
    expect(isUrlAllowedByPermissions('https://api.example.com/v1', poisonedPerms).allowed).toBe(false)
  })

  it('enforces segment-boundary matching for network wildcards', () => {
    const noTrailingSlash = ['network:https://api.example.com/v1*'] as const
    expect(isUrlAllowedByPermissions('https://api.example.com/v1', noTrailingSlash).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('https://api.example.com/v1/', noTrailingSlash).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('https://api.example.com/v1/users', noTrailingSlash).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('https://api.example.com/v10', noTrailingSlash).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('https://api.example.com/v1-admin', noTrailingSlash).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('https://api.example.com/v10/users', noTrailingSlash).allowed).toBe(false)

    const withTrailingSlash = ['network:https://api.example.com/v1/*'] as const
    expect(isUrlAllowedByPermissions('https://api.example.com/v1/', withTrailingSlash).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('https://api.example.com/v1/users', withTrailingSlash).allowed).toBe(true)
    expect(isUrlAllowedByPermissions('https://api.example.com/v1', withTrailingSlash).allowed).toBe(false)
    expect(isUrlAllowedByPermissions('https://api.example.com/v10', withTrailingSlash).allowed).toBe(false)
  })

  it('rejects oversized plugin.json in inspectPluginZip before parsing', () => {
    const zip = new AdmZip()
    const oversized = JSON.stringify({
      id: 'big-manifest',
      name: 'Big',
      version: '1.0.0',
      entry: 'worker.js',
      description: 'x'.repeat(MAX_MANIFEST_BYTES + 1024)
    })
    zip.addFile('plugin.json', Buffer.from(oversized, 'utf-8'))

    const res = inspectPluginZip(zip.toBuffer())
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toMatch(/maximum allowed size/i)
    }
  })

  it('rejects Windows reserved names and drive letters in isSafeRelativePath and extractPluginZipSafe', () => {
    const unsafePaths = [
      'CON',
      'con.txt',
      'sub/NUL.js',
      'assets/PRN.png',
      'AUX',
      'COM1.json',
      'nested/lpt9.html',
      'C:evil.js',
      'C:/evil.js',
      'sub/file.txt:ads'
    ]
    for (const p of unsafePaths) {
      expect(isSafeRelativePath(p), `expected "${p}" to be unsafe`).toBe(false)
    }
    expect(isSafeRelativePath('dist/console.js')).toBe(true)
    expect(isSafeRelativePath('assets/my icon.png')).toBe(true)

    const parent = mkdtempSync(join(tmpdir(), 'stagehand-zip-winname-'))
    tempDirs.push(parent)
    const destDir = join(parent, 'extracted')

    const zip = new AdmZip()
    zip.addFile('sub/CON.txt', Buffer.from('nope'))

    expect(() => extractPluginZipSafe(zip.toBuffer(), '', destDir)).toThrow(/unsafe path/i)
    expect(existsSync(destDir)).toBe(false)
  })
})
