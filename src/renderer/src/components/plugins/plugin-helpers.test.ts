import { expect, it } from 'vitest'
import type { InstalledPluginView } from '@shared/plugin-types'
import { defaultSection, permissionReviewRows } from './plugin-helpers'

it('shows new permissions first, including grants reported separately from the manifest', () => {
  expect(permissionReviewRows(['twitch:chat:read', 'hotkeys'], ['twitch:mod', 'hotkeys'])).toEqual([
    { permission: 'twitch:mod', isNew: true },
    { permission: 'hotkeys', isNew: true },
    { permission: 'twitch:chat:read', isNew: false }
  ])
})

it('opens required setup until a secret has been saved', () => {
  const plugin: InstalledPluginView = {
    id: 'lights',
    manifest: {
      id: 'lights', name: 'Lights', version: '1.0.0', permissions: ['secrets'],
      settings: [{ key: 'token', label: 'API key', type: 'secret', required: true }]
    },
    enabled: true, status: 'stopped', source: { type: 'local', folderPath: 'lights' },
    grantedPermissions: ['secrets'], installedAt: 0, updatedAt: 0, logs: [],
    settingsValues: {}, configuredSecretKeys: []
  }
  expect(defaultSection(plugin)).toBe('settings')
  expect(defaultSection({ ...plugin, configuredSecretKeys: ['token'] })).toBe('about')
  expect(defaultSection({ ...plugin, enabled: false })).toBe('about')
  expect(defaultSection(undefined)).toBe('about')
})
