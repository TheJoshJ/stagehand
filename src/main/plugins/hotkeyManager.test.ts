import { describe, expect, it, vi } from 'vitest'
import type { PluginHotkeyDeclaration } from '@shared/plugin-types'

vi.mock('electron', () => ({
  globalShortcut: {
    register: vi.fn(),
    unregister: vi.fn(),
    isRegistered: vi.fn(() => false)
  }
}))

import {
  PluginHotkeyManager,
  validateAccelerator,
  type ShortcutBackend
} from './hotkeyManager'

function createMockBackend(preOccupied: string[] = []) {
  const callbacks = new Map<string, () => void>()
  const occupied = new Set(preOccupied)
  const registerCalls: string[] = []
  const unregisterCalls: string[] = []

  const backend: ShortcutBackend = {
    register: (acc, cb) => {
      registerCalls.push(acc)
      if (occupied.has(acc) || callbacks.has(acc)) return false
      callbacks.set(acc, cb)
      return true
    },
    unregister: (acc) => {
      unregisterCalls.push(acc)
      callbacks.delete(acc)
    },
    isRegistered: (acc) => callbacks.has(acc) || occupied.has(acc)
  }

  return {
    backend,
    callbacks,
    registerCalls,
    unregisterCalls,
    trigger: (acc: string) => callbacks.get(acc)?.()
  }
}

describe('PluginHotkeyManager', () => {
  it('registers valid hotkeys and fires trigger callback', () => {
    const mock = createMockBackend()
    const onTrigger = vi.fn()
    const manager = new PluginHotkeyManager(onTrigger, mock.backend)

    const decls: PluginHotkeyDeclaration[] = [
      {
        id: 'toggle-lights',
        label: 'Toggle Lights',
        defaultAccelerator: 'CommandOrControl+Shift+L'
      },
      {
        id: 'quick-clip',
        label: 'Quick Clip',
        defaultAccelerator: 'F13'
      }
    ]

    const bindings = manager.syncPlugin('lights', true, true, decls, {})
    expect(bindings).toEqual([
      {
        id: 'toggle-lights',
        label: 'Toggle Lights',
        defaultAccelerator: 'CommandOrControl+Shift+L',
        accelerator: 'CommandOrControl+Shift+L',
        active: true
      },
      {
        id: 'quick-clip',
        label: 'Quick Clip',
        defaultAccelerator: 'F13',
        accelerator: 'F13',
        active: true
      }
    ])

    mock.trigger('CommandOrControl+Shift+L')
    mock.trigger('F13')
    expect(onTrigger).toHaveBeenNthCalledWith(1, 'lights', 'toggle-lights')
    expect(onTrigger).toHaveBeenNthCalledWith(2, 'lights', 'quick-clip')
    expect(manager.getBindings('lights')).toEqual(bindings)
  })

  it('supports user overrides and clearing a default shortcut with null', () => {
    const mock = createMockBackend()
    const onTrigger = vi.fn()
    const manager = new PluginHotkeyManager(onTrigger, mock.backend)

    const decls: PluginHotkeyDeclaration[] = [
      { id: 'a', label: 'Action A', defaultAccelerator: 'Ctrl+Alt+A' },
      { id: 'b', label: 'Action B', defaultAccelerator: 'Ctrl+Alt+B' }
    ]

    const bindings = manager.syncPlugin('p1', true, true, decls, {
      a: 'Ctrl+Shift+Z',
      b: null
    })

    expect(bindings[0]).toMatchObject({ id: 'a', accelerator: 'Ctrl+Shift+Z', active: true })
    expect(bindings[1]).toMatchObject({ id: 'b', accelerator: null, active: false })
    expect(mock.callbacks.has('Ctrl+Shift+Z')).toBe(true)
    expect(mock.callbacks.has('Ctrl+Alt+B')).toBe(false)

    // Re-syncing unregisters previous shortcut before binding new one
    manager.syncPlugin('p1', true, true, decls, { a: 'Alt+F9', b: null })
    expect(mock.callbacks.has('Ctrl+Shift+Z')).toBe(false)
    expect(mock.callbacks.has('Alt+F9')).toBe(true)
  })

  it('detects conflicts across plugins and with external OS shortcuts', () => {
    const mock = createMockBackend(['Ctrl+Shift+X'])
    const onTrigger = vi.fn()
    const manager = new PluginHotkeyManager(onTrigger, mock.backend)

    const b1 = manager.syncPlugin(
      'plugin-a',
      true,
      true,
      [{ id: 'go', label: 'Go', defaultAccelerator: 'CommandOrControl+Shift+G' }],
      {}
    )
    expect(b1[0].active).toBe(true)

    // Case/alias-normalized conflict against plugin-a, plus OS conflict
    const b2 = manager.syncPlugin(
      'plugin-b',
      true,
      true,
      [
        { id: 'other', label: 'Other', defaultAccelerator: 'Shift+CmdOrCtrl+g' },
        { id: 'taken', label: 'Taken', defaultAccelerator: 'Ctrl+Shift+X' }
      ],
      {}
    )
    expect(b2[0].active).toBe(false)
    expect(b2[0].conflict).toMatch(/plugin-a/i)
    expect(b2[1].active).toBe(false)
    expect(b2[1].conflict).toMatch(/already in use/i)
  })

  it('rejects bare non-modifier keys and malformed accelerators', () => {
    expect(validateAccelerator('a').ok).toBe(false)
    expect(validateAccelerator('Space').ok).toBe(false)
    expect(validateAccelerator('Enter').ok).toBe(false)
    expect(validateAccelerator('Ctrl+Shift').ok).toBe(false)
    expect(validateAccelerator('Ctrl++A').ok).toBe(false)
    expect(validateAccelerator('BadMod+A').ok).toBe(false)
    expect(validateAccelerator('F25').ok).toBe(false)

    expect(validateAccelerator('F1').ok).toBe(true)
    expect(validateAccelerator('F24').ok).toBe(true)
    expect(validateAccelerator('Ctrl+Alt+Space').ok).toBe(true)

    const mock = createMockBackend()
    const manager = new PluginHotkeyManager(vi.fn(), mock.backend)
    const bindings = manager.syncPlugin(
      'p1',
      true,
      true,
      [
        { id: 'bad1', label: 'Bad 1', defaultAccelerator: 'a' },
        { id: 'bad2', label: 'Bad 2', defaultAccelerator: 'Space' }
      ],
      {}
    )
    expect(bindings[0].active).toBe(false)
    expect(bindings[0].conflict).toMatch(/modifier/i)
    expect(bindings[1].active).toBe(false)
    expect(bindings[1].conflict).toMatch(/modifier/i)
    expect(mock.registerCalls).toHaveLength(0)
  })

  it('cleans up shortcuts when disabled, lacking permission, unregistered, or disposed', () => {
    const mock = createMockBackend()
    const manager = new PluginHotkeyManager(vi.fn(), mock.backend)
    const decls: PluginHotkeyDeclaration[] = [
      { id: 'h1', label: 'H1', defaultAccelerator: 'Ctrl+Shift+1' }
    ]

    // Missing permission -> inactive and never registered
    const noPerm = manager.syncPlugin('p1', true, false, decls, {})
    expect(noPerm[0].active).toBe(false)
    expect(mock.callbacks.size).toBe(0)

    // Enable with permission -> active
    const enabled = manager.syncPlugin('p1', true, true, decls, {})
    expect(enabled[0].active).toBe(true)
    expect(mock.callbacks.size).toBe(1)

    // Disable -> unregistered & inactive
    const disabled = manager.syncPlugin('p1', false, true, decls, {})
    expect(disabled[0].active).toBe(false)
    expect(mock.callbacks.size).toBe(0)

    // Re-enable two plugins, unregister one, then dispose all
    manager.syncPlugin('p1', true, true, decls, {})
    manager.syncPlugin(
      'p2',
      true,
      true,
      [{ id: 'h2', label: 'H2', defaultAccelerator: 'Ctrl+Shift+2' }],
      {}
    )
    expect(mock.callbacks.size).toBe(2)

    manager.unregisterPlugin('p1')
    expect(mock.callbacks.has('Ctrl+Shift+1')).toBe(false)
    expect(mock.callbacks.has('Ctrl+Shift+2')).toBe(true)
    expect(manager.getBindings('p1')).toEqual([])

    manager.dispose()
    expect(mock.callbacks.size).toBe(0)
    expect(manager.getBindings('p2')).toEqual([])
  })
})
