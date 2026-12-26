import * as React from 'react'

import { acquireOverlayLock } from '@/lib/overlay'
import { initialPanelParam, isMainWindow } from '@/lib/window-context'
import {
  activateTab as activateTabIn,
  appIdOf,
  appPanelId,
  BUILTIN_PANEL_LABELS,
  channelOfPanel,
  closePanel as closePanelIn,
  closePanelEverywhere as closePanelEverywhereIn,
  closePane as closePaneIn,
  createStarterLayout,
  type StarterLayout,
  createPane,
  detachPanelForTransfer,
  findPane,
  findPaneWithPanel,
  isAppPanel,
  isDockPanelId,
  LAYOUT_LOCKED_KEY,
  listPanels,
  listPanes,
  loadLayout,
  loadLayoutLocked,
  loadLayoutPresets,
  MAX_LAYOUT_PRESETS,
  MAX_PRESET_NAME,
  moveOrInsertAtRootEdge,
  moveOrInsertPanel,
  openPanelInWidth,
  pruneMissingApps,
  resizeSplit,
  saveLayout,
  saveLayoutLocked,
  saveLayoutPresets,
  parseLayout,
  stripViewerPanel,
  visiblePanels as visiblePanelsOf,
  type BuiltinPanelId,
  type DockPanelId,
  type DropZone,
  type LayoutNode,
  type LayoutPreset
} from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import {
  hitTest,
  measurePanelPane,
  pointInWindow,
  type DockDropTarget,
  type DockPaneDropTarget,
  type DockRect,
  type DockRootDropTarget
} from '@/lib/dock-hit-test'
import {
  dragJustEnded,
  getDragState,
  markDragEnded,
  setDragState,
  useDockDrag,
  useDraggingPanelId,
  type DockDragState
} from '@/lib/dock-drag-store'

// Drag store + hit-test geometry live in `@/lib`; re-exported so existing imports keep working.
export { dragJustEnded, useDockDrag, useDraggingPanelId }
export type { DockDragState, DockDropTarget, DockPaneDropTarget, DockRect, DockRootDropTarget }

const DRAG_THRESHOLD_PX = 6
/** Outside the window the main process tracks the cursor; nudge it at most once per frame. */
const CROSS_DRAG_UPDATE_MS = 16
/** How long a dragged-away native app panel lingers in its old window (see `beginPanelDrag`). */
const HANDOVER_DELAY_MS = 150

/**
 * Destroys the native Twitch Player view so its audio stops at once. Only for an
 * explicit close: transfers between windows go through `removePanelFromWindow`
 * and keep the (keepAlive) view playing while it is re-parented.
 */
function stopPlayer(): void {
  void window.stagehand.apps.clearPlayer?.().catch(() => {})
}

function sameRecord(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

/**
 * What fills the area beside the rail: the docking workspace, or the
 * full-workspace Plugins browser. The dock stays mounted underneath either way.
 */
export type WorkspaceSurface = 'dock' | 'plugins'

export interface LayoutApi {
  /** Anything that opens or rearranges panels switches back to `'dock'`. */
  surface: WorkspaceSurface
  setSurface: (surface: WorkspaceSurface) => void
  tree: LayoutNode
  locked: boolean
  setLocked: (locked: boolean) => void
  /** Every panel docked anywhere (active or not). */
  panelsInTree: ReadonlySet<DockPanelId>
  /** The active tab of every pane. */
  visiblePanels: ReadonlySet<DockPanelId>
  activateTab: (paneId: string, panelId: DockPanelId) => void
  openPanel: (panelId: DockPanelId) => void
  /** Opens / focuses the viewer card tab (keeps its current dock position if already open). */
  openViewerPanel: () => void
  closePanel: (paneId: string, panelId: DockPanelId) => void
  closePanelEverywhere: (panelId: DockPanelId) => void
  /** Removes a pane (an empty slot) and lets its siblings take the space. No-op for the last pane. */
  closePane: (paneId: string) => void
  /** Number of panes in the workspace (empty ones included). */
  paneCount: number
  movePanel: (panelId: DockPanelId, targetPaneId: string, zone: DropZone, index?: number) => void
  resize: (splitId: string, dividerIndex: number, sizes: number[]) => void
  layoutPicker: 'welcome' | 'choose' | 'empty' | null
  setLayoutPicker: (mode: 'choose' | 'empty' | null) => void
  startLayout: (layout: StarterLayout) => void
  /** Saved named layouts (viewer tab stripped). */
  presets: readonly LayoutPreset[]
  /** Saves the current layout under `name`, overwriting a same-named preset. False if the limit is reached. */
  savePreset: (name: string) => boolean
  applyPreset: (id: string) => void
  deletePreset: (id: string) => void
  /**
   * Call from `onPointerDown`: starts a dock drag once the pointer moves past the
   * threshold. Dragging outside the window tears the panel off into a popout
   * window, or docks it into whichever Stagehand window it is released over.
   */
  beginPanelDrag: (e: React.PointerEvent, panelId: DockPanelId, label?: string) => void
  /** False inside a torn-off popout window. */
  isMainWindow: boolean
  /** panelId -> windowId for every panel hosted in a popout window (this one included). */
  poppedOutPanels: Readonly<Record<string, string>>
  /** Moves a panel into its own popout window (or focuses it when it already lives in one). */
  popoutPanel: (panelId: DockPanelId) => void
  /** Popout windows: sends every panel back to the main window and closes this one. */
  dockBackToMain: () => void
}

const LayoutContext = React.createContext<LayoutApi | null>(null)

export function LayoutProvider({ children }: { children: React.ReactNode }) {
  const { ready, apps, plugins } = useDashboard()
  const [saved] = React.useState(() => isMainWindow ? loadLayout() : null)
  const [layoutPicker, setLayoutPicker] = React.useState<LayoutApi['layoutPicker']>(
    isMainWindow && !saved ? 'welcome' : null
  )
  const choosingFirstLayout = layoutPicker === 'welcome'
  const [tree, setTree] = React.useState<LayoutNode>(() => {
    // Popout windows never touch the main window's saved layout: they start from
    // the torn-off panel (or the tree the main process restores, see below).
    if (!isMainWindow) {
      return createPane(initialPanelParam ? [initialPanelParam] : [])
    }
    return saved ?? createPane([])
  })
  /** Popouts hold off reporting / self-closing until their restored tree (if any) has arrived. */
  const [bootstrapped, setBootstrapped] = React.useState(isMainWindow)
  const [surface, setSurface] = React.useState<WorkspaceSurface>('dock')
  const showDock = React.useCallback(() => setSurface('dock'), [])
  const [locked, setLockedState] = React.useState<boolean>(loadLayoutLocked)
  const treeRef = React.useRef(tree)
  treeRef.current = tree
  const lockedRef = React.useRef(locked)
  lockedRef.current = locked
  const appsRef = React.useRef(apps.apps)
  appsRef.current = apps.apps

  // The pane last clicked or focused: a panel with no room for a column opens there.
  const lastPaneRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    const note = (e: Event) => {
      const pane = e.target instanceof Element ? e.target.closest('[data-dock-pane]') : null
      if (pane) lastPaneRef.current = pane.getAttribute('data-dock-pane')
    }
    document.addEventListener('pointerdown', note, true)
    document.addEventListener('focusin', note, true)
    return () => {
      document.removeEventListener('pointerdown', note, true)
      document.removeEventListener('focusin', note, true)
    }
  }, [])
  const placePanels = React.useCallback((panelIds: readonly DockPanelId[]) => {
    const width = document.querySelector('[data-dock-workspace]')?.clientWidth || window.innerWidth
    const lastPaneId = lastPaneRef.current
    setTree((t) => panelIds.reduce<LayoutNode>((acc, id) => openPanelInWidth(acc, id, { width, lastPaneId }), t))
  }, [])

  const setLocked = React.useCallback((next: boolean) => {
    setLockedState(next)
    saveLayoutLocked(next)
  }, [])
  // The lock is one workspace-wide setting: follow it when another window flips it.
  React.useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LAYOUT_LOCKED_KEY || e.key === null) setLockedState(loadLayoutLocked())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Persist (debounced: splitter drags update the tree at pointer rate). Main window only.
  React.useEffect(() => {
    if (!isMainWindow || choosingFirstLayout) return
    const timer = setTimeout(() => saveLayout(tree), 250)
    return () => clearTimeout(timer)
  }, [tree, choosingFirstLayout])
  React.useEffect(() => {
    if (!isMainWindow || choosingFirstLayout) return
    const flush = () => saveLayout(treeRef.current)
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [choosingFirstLayout])

  // Popout windows restored from the last session get their whole tree from the main process.
  React.useEffect(() => {
    if (isMainWindow) return
    let cancelled = false
    void window.stagehand.window
      .getBootstrap()
      .then((bootstrap) => {
        if (cancelled) return
        if (bootstrap.initialTree) {
          const parsed = parseLayout(bootstrap.initialTree)
          if (parsed) setTree(stripViewerPanel(parsed))
        } else if (!initialPanelParam && isDockPanelId(bootstrap.initialPanel)) {
          setTree(createPane([bootstrap.initialPanel]))
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setBootstrapped(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Which panels live in popout windows (kept live by the main process).
  const [poppedOutPanels, setPoppedOutPanels] = React.useState<Readonly<Record<string, string>>>({})
  const poppedOutPanelsRef = React.useRef(poppedOutPanels)
  poppedOutPanelsRef.current = poppedOutPanels
  React.useEffect(() => {
    let cancelled = false
    let pushed = false
    let dedupedStartup = false
    const apply = (panels: Record<string, string> | undefined) => {
      const next = panels ?? {}
      poppedOutPanelsRef.current = sameRecord(poppedOutPanelsRef.current, next) ? poppedOutPanelsRef.current : next
      setPoppedOutPanels(poppedOutPanelsRef.current)
      // On startup, if a restored popout already owns a panel that was still in
      // main's saved layout (e.g. after an abrupt exit), detach it from main once.
      if (isMainWindow && !dedupedStartup && Object.keys(next).length > 0) {
        dedupedStartup = true
        setTree((t) => {
          let cur = t
          let changed = false
          for (const rawId of Object.keys(next)) {
            if (!isDockPanelId(rawId)) continue
            const detached = detachPanelForTransfer(cur, rawId)
            if (detached.removed) {
              cur = detached.tree ?? createPane([])
              changed = true
            }
          }
          return changed ? cur : t
        })
      }
    }
    const off = window.stagehand.window.onPopoutsChange((summary) => {
      pushed = true
      apply(summary?.panels)
    })
    void window.stagehand.window
      .getPopouts()
      .then((summary) => {
        if (!cancelled && !pushed) apply(summary?.panels)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      off()
    }
  }, [])

  // Tell the main process what this window hosts: at once when the set of panels
  // changes, and (popouts only, for session restore) debounced on any tree edit.
  const panelKey = React.useMemo(() => listPanels(tree).join('\n'), [tree])
  const reportLayout = React.useCallback(() => {
    const current = treeRef.current
    window.stagehand.window.reportLayout({
      panels: listPanels(current),
      tree: isMainWindow ? undefined : current
    })
  }, [])
  React.useEffect(() => {
    if (bootstrapped) reportLayout()
  }, [panelKey, bootstrapped, reportLayout])
  React.useEffect(() => {
    if (isMainWindow || !bootstrapped) return
    const timer = setTimeout(reportLayout, 250)
    return () => clearTimeout(timer)
  }, [tree, bootstrapped, reportLayout])

  // A popout window with nothing left in it has no reason to exist.
  const closingRef = React.useRef(false)
  const closeSelf = React.useCallback(() => {
    if (isMainWindow || closingRef.current) return
    closingRef.current = true
    void window.stagehand.window.close().catch(() => {
      closingRef.current = false
    })
  }, [])
  React.useEffect(() => {
    if (!isMainWindow && bootstrapped && panelKey === '') closeSelf()
  }, [panelKey, bootstrapped, closeSelf])

  /** True when `panelId` is docked in this window. */
  const hasPanel = React.useCallback((panelId: DockPanelId) => listPanels(treeRef.current).includes(panelId), [])

  /** Hands `panelId` over to another window: it leaves this one without a ghost pane. */
  const removePanelFromWindow = React.useCallback(
    (panelId: DockPanelId) => {
      const detached = detachPanelForTransfer(treeRef.current, panelId)
      if (!detached.removed) return
      const next = detached.tree ?? createPane([])
      treeRef.current = next
      setTree(next)
      // The main window keeps a single empty pane; an emptied popout closes.
      if (detached.tree === null && !isMainWindow) {
        window.stagehand.window.reportLayout({ panels: [] })
        closeSelf()
      }
    },
    [closeSelf]
  )

  /** A panel entering this window from elsewhere must leave whichever window held it. */
  const claimIfForeign = React.useCallback(
    (panelId: DockPanelId) => {
      if (!hasPanel(panelId)) void window.stagehand.window.claimPanel(panelId).catch(() => {})
    },
    [hasPanel]
  )

  const resolveLabel = React.useCallback((panelId: DockPanelId, label?: string): string => {
    const given = label?.trim()
    if (given) return given
    const appId = appIdOf(panelId)
    if (appId) return appsRef.current.find((a) => a.id === appId)?.name ?? 'App'
    const ch = channelOfPanel(panelId)
    if (ch) return `#${ch}`
    if (panelId === 'viewer') return 'Viewer Card'
    if (panelId === 'apps-empty') return 'Apps'
    return BUILTIN_PANEL_LABELS[panelId as BuiltinPanelId] ?? panelId
  }, [])

  // Drop panels for apps that were removed / uninstalled. Plugins register after
  // the initial app snapshot, so only prune apps we have actually seen disappear
  // (plus plugins that are no longer installed at all).
  const seenAppIds = React.useRef(new Set<string>())
  React.useEffect(() => {
    if (!ready) return
    const current = new Set(apps.apps.map((a) => a.id))
    for (const id of current) seenAppIds.current.add(id)
    const installedPlugins = new Set(plugins.plugins.map((p) => `plugin:${p.id}`))
    setTree((t) => {
      const valid = new Set<string>()
      for (const panel of listPanels(t)) {
        const id = appIdOf(panel)
        if (!id) continue
        const removed = seenAppIds.current.has(id) && !current.has(id)
        const uninstalled = id.startsWith('plugin:') && !installedPlugins.has(id)
        if (!removed && !uninstalled) valid.add(id)
      }
      return pruneMissingApps(t, valid)
    })
  }, [ready, apps.apps, plugins.plugins])

  const activateTab = React.useCallback(
    (paneId: string, panelId: DockPanelId) => setTree((t) => activateTabIn(t, paneId, panelId)),
    []
  )
  /**
   * Opens `panelId` here unless another window already hosts it, in which case
   * that window is focused instead (a panel never exists twice).
   */
  const openOrFocusAcrossWindows = React.useCallback(
    (panelId: DockPanelId) => {
      const openHere = () => {
        showDock()
        placePanels([panelId])
      }
      if (hasPanel(panelId)) return openHere()
      const win = window.stagehand.window
      if (isMainWindow) {
        if (poppedOutPanelsRef.current[panelId]) void win.focusPanel(panelId).catch(() => {})
        else openHere()
        return
      }
      // A popout cannot see the main window's panels: ask the main process first.
      void win
        .focusPanel(panelId)
        .then((found) => {
          if (!found) openHere()
        })
        .catch(openHere)
    },
    [showDock, hasPanel, placePanels]
  )
  const openPanel = openOrFocusAcrossWindows
  const openViewerPanel = React.useCallback(() => openOrFocusAcrossWindows('viewer'), [openOrFocusAcrossWindows])
  const closePanel = React.useCallback(
    (paneId: string, panelId: DockPanelId) => {
      if (panelId === 'player' && findPane(treeRef.current, paneId)?.tabs.includes('player')) stopPlayer()
      setTree((t) => closePanelIn(t, paneId, panelId))
    },
    []
  )
  const closePanelEverywhere = React.useCallback((panelId: DockPanelId) => {
    if (panelId === 'player' && hasPanel('player')) stopPlayer()
    setTree((t) => closePanelEverywhereIn(t, panelId))
  }, [hasPanel])
  const closePane = React.useCallback((paneId: string) => {
    const t = treeRef.current
    if (listPanes(t).length > 1 && findPane(t, paneId)?.tabs.includes('player')) stopPlayer()
    setTree((cur) => closePaneIn(cur, paneId))
  }, [])
  const movePanel = React.useCallback(
    (panelId: DockPanelId, targetPaneId: string, zone: DropZone, index?: number) => {
      claimIfForeign(panelId)
      setTree((t) => moveOrInsertPanel(t, panelId, targetPaneId, zone, index))
    },
    [claimIfForeign]
  )
  const resize = React.useCallback(
    (splitId: string, dividerIndex: number, sizes: number[]) =>
      setTree((t) => resizeSplit(t, splitId, dividerIndex, sizes)),
    []
  )
  const startLayout = React.useCallback((layout: StarterLayout) => {
    const next = createStarterLayout(layout)
    if (!listPanels(next).includes('player')) stopPlayer()
    if (isMainWindow) {
      if (!choosingFirstLayout) void window.stagehand.window.closeAllPopouts().catch(() => {})
      saveLayout(next)
    }
    setLocked(false)
    showDock()
    setTree(next)
    setLayoutPicker(null)
  }, [choosingFirstLayout, setLocked, showDock])

  const popoutPanel = React.useCallback(
    (panelId: DockPanelId) => {
      const win = window.stagehand.window
      const local = hasPanel(panelId)
      if (!local && poppedOutPanelsRef.current[panelId]) {
        void win.focusPanel(panelId).catch(() => {})
        return
      }
      // Already alone in this popout window: nothing to do.
      if (!isMainWindow && local && listPanels(treeRef.current).length === 1) return
      void win
        .popoutPanel({
          panelId,
          label: resolveLabel(panelId),
          ...measurePanelPane(treeRef.current, panelId)
        })
        .then((res) => {
          if (res.ok) removePanelFromWindow(panelId)
        })
        .catch(() => {})
    },
    [hasPanel, resolveLabel, removePanelFromWindow]
  )

  const dockBackToMain = React.useCallback(() => {
    if (isMainWindow) return
    const panels = listPanels(treeRef.current).filter((p) => p !== 'apps-empty')
    void window.stagehand.window.dockBackToMain(panels).catch(() => {})
  }, [])

  const [presets, setPresetsState] = React.useState<LayoutPreset[]>(loadLayoutPresets)
  const presetsRef = React.useRef(presets)
  presetsRef.current = presets
  const setPresets = React.useCallback((next: LayoutPreset[]) => {
    presetsRef.current = next
    setPresetsState(next)
    saveLayoutPresets(next)
  }, [])

  const savePreset = React.useCallback(
    (rawName: string): boolean => {
      const name = rawName.trim().slice(0, MAX_PRESET_NAME)
      if (!name) return false
      // Deep clone via JSON so later edits to the live tree never leak into the preset.
      const tree = stripViewerPanel(parseLayout(JSON.parse(JSON.stringify(treeRef.current))) ?? treeRef.current)
      const list = presetsRef.current
      const key = name.toLowerCase()
      const existing = list.find((p) => p.name.toLowerCase() === key)
      if (existing) {
        setPresets(list.map((p) => (p.id === existing.id ? { ...p, name, tree } : p)))
        return true
      }
      if (list.length >= MAX_LAYOUT_PRESETS) return false
      const id = `preset-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      setPresets([...list, { id, name, tree }])
      return true
    },
    [setPresets]
  )

  const applyPreset = React.useCallback(
    (id: string) => {
      const preset = presetsRef.current.find((p) => p.id === id)
      if (!preset) return
      const parsed = parseLayout(JSON.parse(JSON.stringify(preset.tree)))
      if (!parsed) return
      // Drop tabs for apps / plugins that are no longer installed.
      const valid = new Set<string>(apps.apps.map((a) => a.id))
      for (const p of plugins.plugins) valid.add(`plugin:${p.id}`)
      showDock()
      const next = pruneMissingApps(stripViewerPanel(parsed), valid)
      // The preset drops the player docked here (and it lives in no popout): silence it.
      if (hasPanel('player') && !listPanels(next).includes('player')) stopPlayer()
      // Panels the preset docks here leave whichever popout window holds them.
      for (const panel of listPanels(next)) {
        if (poppedOutPanelsRef.current[panel] && !hasPanel(panel)) {
          void window.stagehand.window.claimPanel(panel).catch(() => {})
        }
      }
      setTree(next)
    },
    [apps.apps, plugins.plugins, showDock, hasPanel]
  )

  const deletePreset = React.useCallback(
    (id: string) => setPresets(presetsRef.current.filter((p) => p.id !== id)),
    [setPresets]
  )

  const beginPanelDrag = React.useCallback(
    (e: React.PointerEvent, panelId: DockPanelId, label?: string) => {
      if (e.button !== 0 || lockedRef.current || getDragState()) return
      const win = window.stagehand.window
      const startX = e.clientX
      const startY = e.clientY
      const sourceEl = e.currentTarget as HTMLElement | null
      const captureHost = document.documentElement
      const pointerId = e.pointerId
      let started = false
      let outside = false
      let releaseLock: (() => void) | null = null
      let lastUpdateAt = 0
      let updateTimer: ReturnType<typeof setTimeout> | null = null

      const sendOutsideUpdate = () => {
        updateTimer = null
        lastUpdateAt = performance.now()
        win.updateCrossDrag({ insideSource: false })
      }
      // Timer based (not rAF) so it keeps ticking even if this window is covered.
      const scheduleOutsideUpdate = () => {
        if (updateTimer) return
        const wait = CROSS_DRAG_UPDATE_MS - (performance.now() - lastUpdateAt)
        if (wait <= 0) sendOutsideUpdate()
        else updateTimer = setTimeout(sendOutsideUpdate, wait)
      }

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKey, true)
        window.removeEventListener('blur', onCancel)
        if (updateTimer) clearTimeout(updateTimer)
        updateTimer = null
        try {
          captureHost.releasePointerCapture(pointerId)
        } catch {
          // not captured (drag never started)
        }
        document.documentElement.classList.remove('dock-dragging')
        releaseLock?.()
        releaseLock = null
        if (started) markDragEnded()
        setDragState(null)
      }

      const onMove = (ev: PointerEvent) => {
        if (!started) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return
          started = true
          // Capture on <html> so move / up keep arriving on every monitor even if the tab re-renders.
          try {
            captureHost.setPointerCapture(pointerId)
          } catch {
            // fallback: drag still works inside the window
          }
          // Detach every native view so the drag can travel over plugins freely.
          releaseLock = acquireOverlayLock()
          // A drag from the rail needs panes to drop onto: reveal the dock.
          showDock()
          document.documentElement.classList.add('dock-dragging')
          window.getSelection()?.removeAllRanges()
          win.beginCrossDrag({
            panelId,
            label: resolveLabel(panelId, label),
            ...measurePanelPane(treeRef.current, panelId, sourceEl)
          })
        }
        if (pointInWindow(ev.clientX, ev.clientY)) {
          if (outside) {
            outside = false
            if (updateTimer) clearTimeout(updateTimer)
            updateTimer = null
            win.updateCrossDrag({ insideSource: true })
          }
          setDragState({
            panelId,
            x: ev.clientX,
            y: ev.clientY,
            target: hitTest(ev.clientX, ev.clientY, panelId, treeRef.current)
          })
        } else {
          // The main process takes over: floating tear-off preview, or the drop
          // highlight of whichever other window is under the cursor.
          outside = true
          setDragState({ panelId, x: ev.clientX, y: ev.clientY, target: null, outside: true })
          scheduleOutsideUpdate()
        }
      }

      const onUp = (ev: PointerEvent) => {
        if (!started) {
          cleanup()
          return
        }
        if (!pointInWindow(ev.clientX, ev.clientY)) {
          cleanup()
          void win
            .finishCrossDrag()
            .then((res) => {
              // 'moved' (a lone popout tab just moved its window) and 'cancelled' keep the panel here.
              if (res.outcome === 'popped-out') removePanelFromWindow(panelId)
              else if (res.outcome === 'docked') {
                // Let the receiving window mount a native app view's slot first, so the
                // main process re-parents the live view instead of destroying and reloading it.
                if (isAppPanel(panelId) || panelId === 'viewer' || panelId === 'player') {
                  setTimeout(() => removePanelFromWindow(panelId), HANDOVER_DELAY_MS)
                } else removePanelFromWindow(panelId)
              }
            })
            .catch(() => {})
          return
        }
        const target = hitTest(ev.clientX, ev.clientY, panelId, treeRef.current)
        cleanup()
        win.cancelCrossDrag()
        if (!target) return
        // Dragged in from the rail while it lived in a popout window: take it over.
        claimIfForeign(panelId)
        if (target.kind === 'root') setTree((t) => moveOrInsertAtRootEdge(t, panelId, target.edge))
        else setTree((t) => moveOrInsertPanel(t, panelId, target.paneId, target.zone, target.index))
      }

      const onCancel = () => {
        const wasStarted = started
        cleanup()
        if (wasStarted) win.cancelCrossDrag()
      }

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !started) return
        ev.preventDefault()
        ev.stopPropagation()
        onCancel()
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('blur', onCancel)
    },
    [showDock, resolveLabel, removePanelFromWindow, claimIfForeign]
  )

  // Panels handed between windows by the main process, and drags arriving from another window.
  React.useEffect(() => {
    const win = window.stagehand.window
    let releaseExternal: (() => void) | null = null
    const endExternal = () => {
      releaseExternal?.()
      releaseExternal = null
      if (getDragState()?.external) setDragState(null)
    }

    const offs = [
      win.onReceivePanels((panels) => {
        const valid = (Array.isArray(panels) ? panels : []).filter(isDockPanelId)
        if (valid.length === 0) return
        showDock()
        placePanels(valid)
      }),
      win.onRemovePanel((panelId) => {
        if (isDockPanelId(panelId)) removePanelFromWindow(panelId)
      }),
      win.onActivatePanel((panelId) => {
        if (!isDockPanelId(panelId)) return
        showDock()
        setTree((t) => {
          const pane = findPaneWithPanel(t, panelId)
          return pane ? activateTabIn(t, pane.id, panelId) : t
        })
      }),
      win.onExternalDragHover(({ panelId, x, y }) => {
        if (!isDockPanelId(panelId)) return
        // A local drag owns the overlay; the two can never really overlap.
        const current = getDragState()
        if (current && !current.external) return
        // The Plugins view yields to the dock so there are panes to drop onto.
        showDock()
        // Native views paint above the DOM: detach them while the drop overlay shows.
        if (!releaseExternal) releaseExternal = acquireOverlayLock()
        setDragState({ panelId, x, y, target: hitTest(x, y, panelId, treeRef.current), external: true })
      }),
      win.onExternalDragLeave(endExternal),
      win.onExternalDragDrop(({ panelId, x, y }) => {
        if (!isDockPanelId(panelId)) {
          endExternal()
          return
        }
        const target = hitTest(x, y, panelId, treeRef.current)
        endExternal()
        showDock()
        // No claim here: the source window releases the panel itself once the drop is confirmed.
        if (target?.kind === 'root') setTree((t) => moveOrInsertAtRootEdge(t, panelId, target.edge))
        else if (target?.kind === 'pane') {
          setTree((t) => moveOrInsertPanel(t, panelId, target.paneId, target.zone, target.index))
        }
        // Released over the title bar / a gap: still land somewhere sensible, never vanish.
        else placePanels([panelId])
      })
    ]
    return () => {
      for (const off of offs) off()
      endExternal()
    }
  }, [showDock, removePanelFromWindow, placePanels])

  const panelsInTree = React.useMemo(() => new Set(listPanels(tree)), [tree])
  const visiblePanels = React.useMemo(() => new Set(visiblePanelsOf(tree)), [tree])
  const paneCount = React.useMemo(() => listPanes(tree).length, [tree])

  const value = React.useMemo<LayoutApi>(
    () => ({
      surface,
      setSurface,
      tree,
      locked,
      setLocked,
      panelsInTree,
      visiblePanels,
      activateTab,
      openPanel,
      openViewerPanel,
      closePanel,
      closePanelEverywhere,
      closePane,
      paneCount,
      movePanel,
      resize,
      layoutPicker,
      setLayoutPicker,
      startLayout,
      presets,
      savePreset,
      applyPreset,
      deletePreset,
      beginPanelDrag,
      isMainWindow,
      poppedOutPanels,
      popoutPanel,
      dockBackToMain
    }),
    [
      surface,
      tree,
      locked,
      setLocked,
      panelsInTree,
      visiblePanels,
      activateTab,
      openPanel,
      openViewerPanel,
      closePanel,
      closePanelEverywhere,
      closePane,
      paneCount,
      movePanel,
      resize,
      layoutPicker,
      setLayoutPicker,
      startLayout,
      presets,
      savePreset,
      applyPreset,
      deletePreset,
      beginPanelDrag,
      poppedOutPanels,
      popoutPanel,
      dockBackToMain
    ]
  )

  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>
}

export function useLayout(): LayoutApi {
  const ctx = React.useContext(LayoutContext)
  if (!ctx) throw new Error('useLayout must be used inside <LayoutProvider>')
  return ctx
}
