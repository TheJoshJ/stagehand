import * as React from 'react'

import { appPanelId, BUILTIN_PANELS, type DockPanelId } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'

/** Every panel the rail offers, top to bottom. OBS panels wait for OBS to be set up, unless one is already open. */
export function useRailPanels(): DockPanelId[] {
  const { apps, obs } = useDashboard()
  const { panelsInTree, poppedOutPanels } = useLayout()
  const obsReady = Boolean(obs?.configured)
  return React.useMemo(
    () => [
      ...BUILTIN_PANELS.filter((id) => obsReady || !id.startsWith('obs') || panelsInTree.has(id) || poppedOutPanels[id]),
      ...apps.apps.map((a) => appPanelId(a.id))
    ],
    [apps.apps, obsReady, panelsInTree, poppedOutPanels]
  )
}

const MOD = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'

/** `Ctrl 1` to `Ctrl 9` for the first nine rail panels, nothing for the rest. */
export function railShortcut(panels: readonly DockPanelId[], panelId: DockPanelId): string | undefined {
  const at = panels.indexOf(panelId)
  return at >= 0 && at < 9 ? `${MOD} ${at + 1}` : undefined
}

/** Where the keyboard goes when a panel opens: Chat's message box, any other panel's tab. Null while it is not in this window. */
export function panelFocusTarget(panelId: DockPanelId): HTMLElement | null {
  const tab = document.querySelector<HTMLElement>(`[role="tab"][aria-selected="true"][id$="${CSS.escape(`:${panelId}`)}"]`)
  return tab && (document.querySelector<HTMLElement>(`[aria-labelledby="${CSS.escape(tab.id)}"] [data-panel-focus]:enabled`) ?? tab)
}

export const SETTINGS_SHORTCUT = `${MOD} ,`

/** Ctrl/Cmd+1 to 9 open or focus the first nine rail panels, and Ctrl/Cmd+comma opens Settings. */
export function useRailShortcuts(panels: readonly DockPanelId[]) {
  const { openPanel } = useLayout()
  const { openSettings } = useShell()
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat) return
      // The physical digit row, so it also works where digits need Shift.
      const panelId = /^Digit[1-9]$/.test(e.code) ? panels[Number(e.code.slice(5)) - 1] : undefined
      const settings = e.key === ','
      if (!panelId && !settings) return
      // Dialogs keep their keys, and so does a plugin hotkey recorder while it listens.
      if (document.querySelector('[data-slot="dialog-content"]') || document.activeElement?.closest('[data-hotkey-recording]')) return
      e.preventDefault()
      if (!panelId) return openSettings()
      openPanel(panelId)
      // Bring the keyboard along, unless the panel lives in another window.
      requestAnimationFrame(() => panelFocusTarget(panelId)?.focus({ preventScroll: true }))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [panels, openPanel, openSettings])
}
