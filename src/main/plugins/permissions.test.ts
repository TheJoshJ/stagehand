import { describe, expect, it } from 'vitest'
import {
  diffPermissions,
  isUrlAllowedByPermissions,
  isValidPermission,
  resolveSecretPlaceholders,
  validatePluginManifest
} from './permissions'

describe('plugin permissions & manifest validation', () => {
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

  it('rejects path-traversal entry scripts in plugin.json', () => {
    const res = validatePluginManifest({
      id: 'bad-plugin',
      name: 'Bad',
      version: '1.0.0',
      entry: '../escape.js',
      permissions: []
    })
    expect(res.ok).toBe(false)
  })
})
