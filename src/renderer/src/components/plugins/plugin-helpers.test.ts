import { expect, it } from 'vitest'
import type { InstalledPluginView } from '@shared/plugin-types'
import { changelogBlocks, defaultSection, installedStatus, permissionReviewRows } from './plugin-helpers'

it('shows new permissions first, including grants reported separately from the manifest', () => {
  expect(permissionReviewRows(['twitch:chat:read', 'hotkeys'], ['twitch:mod', 'hotkeys'])).toEqual([
    { permission: 'twitch:mod', isNew: true },
    { permission: 'hotkeys', isNew: true },
    { permission: 'twitch:chat:read', isNew: false }
  ])
})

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

it('opens required setup until a secret has been saved', () => {
  expect(defaultSection(plugin)).toBe('settings')
  expect(defaultSection({ ...plugin, configuredSecretKeys: ['token'] })).toBe('about')
  expect(defaultSection({ ...plugin, enabled: false })).toBe('about')
  expect(defaultSection(undefined)).toBe('about')
})

it('counts each installed plugin once, giving disabled and error states priority over setup', () => {
  expect(installedStatus({ ...plugin, enabled: false, status: 'error' })).toBe('disabled')
  expect(installedStatus({ ...plugin, status: 'error' })).toBe('error')
  expect(installedStatus({ ...plugin, status: 'running' })).toBe('setup')
  for (const status of ['running', 'stopped', 'starting'] as const) {
    expect(installedStatus({ ...plugin, configuredSecretKeys: ['token'], status })).toBe(status)
  }
})

it('groups release notes under version headings and keeps indented continuations with their bullet', () => {
  expect(changelogBlocks('v1.1.0-beta.2\r\n- First change\r\n  with detail\r\n- Second\r\n\r\nv1.0.0\r\n* Original')).toEqual([
    { kind: 'version', text: 'v1.1.0-beta.2' },
    { kind: 'list', items: ['First change with detail', 'Second'] },
    { kind: 'version', text: 'v1.0.0' },
    { kind: 'list', items: ['Original'] }
  ])
})

it('keeps free-form release notes as text', () => {
  expect(changelogBlocks('Works with v2.0.0\n-10 dB\n\nMore notes')).toEqual([
    { kind: 'paragraph', text: 'Works with v2.0.0\n-10 dB' },
    { kind: 'paragraph', text: 'More notes' }
  ])
})
