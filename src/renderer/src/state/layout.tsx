import * as React from 'react'

import { acquireOverlayLock } from '@/lib/overlay'
import { initialPanelParam, isMainWindow } from '@/lib/window-context'
import {
  activateTab as activateTabIn,
  appIdOf,
  appPanelId,
  closePanel as closePanelIn,
  closePanelEverywhere as closePanelEverywhereIn,
  closePane as closePaneIn,
  createDefaultLayout,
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
  openOrFocusPanel,
  openViewerPanel as openViewerPanelIn,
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
  type LayoutPreset,
  type RootEdge
} from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
// Labels only (read lazily inside callbacks, so the module cycle through dashboard is harmless).
import { BUILTIN_PANEL_LABELS } from '@/components/layout/panel-info'

/* ------------------------------------------------------------------ */
/* Drag store (kept outside React context so pointermove only          */
/* re-renders the drag overlay, never the whole workspace)             */
/* ------------------------------------------------------------------ */

export interface DockRect {
  left: number
  top: number
  width: number
  height: number
}

/** Drop into / next to a single pane. */
export interface DockPaneDropTarget {
  kind: 'pane'
  paneId: string
  zone: DropZone
  /** Tab insertion index when dropping onto a pane's tab bar. */
  index?: number
  /** Viewport rect of the drop preview. */
  rect: DockRect
  /** Insertion caret when dropping onto a tab bar. */
  caret?: DockRect
}

/** Drop against an outer edge of the whole workspace (full-height column / full-width row). */
export interface DockRootDropTarget {
  kind: 'root'
  edge: RootEdge
  /** Viewport rect of the drop preview. */
  rect: DockRect
}

export type DockDropTarget = DockPaneDropTarget | DockRootDropTarget

export interface DockDragState {
  panelId: DockPanelId
  x: number
  y: number
  target: DockDropTarget | null
  /**
   * The pointer left this window mid-drag: the local ghost hides while the main
   * process shows the tear-off preview (or another window shows its drop target).
   */
  outside?: boolean
  /** The drag started in another Stagehand window and is hovering this one. */
  external?: boolean
}

let dragState: DockDragState | null = null
const dragListeners = new Set<() => void>()

function setDragState(next: DockDragState | null): void {
  dragState = next
  for (const l of dragListeners) l()
}

function subscribeDrag(listener: () => void): () => void {
  dragListeners.add(listener)
  return () => dragListeners.delete(listener)
}

/** Current panel drag (null while idle). */
export function useDockDrag(): DockDragState | null {
  return React.useSyncExternalStore(subscribeDrag, () => dragState)
}

/** Id of the panel being dragged; only re-renders when the drag starts / ends. */
export function useDraggingPanelId(): DockPanelId | null {
  // A drag arriving from another window is not one of this window's tabs.
  return React.useSyncExternalStore(subscribeDrag, () => (dragState && !dragState.external ? dragState.panelId : null))
}

let lastDragEndAt = 0
/** True right after a drag ended, so the trailing click of the gesture can be ignored. */
export function dragJustEnded(): boolean {
  return performance.now() - lastDragEndAt < 120
}

const DRAG_THRESHOLD_PX = 6
/** Slack (px) around the window before a drag counts as torn out of it. */
const TEAR_OUT_MARGIN = 18
/** Outside the window the main process tracks the cursor; nudge it at most once per frame. */
const CROSS_DRAG_UPDATE_MS = 16
/** How long a dragged-away native app panel lingers in its old window (see `beginPanelDrag`). */
const HANDOVER_DELAY_MS = 150

function pointInWindow(x: number, y: number): boolean {
  return (
    x >= -TEAR_OUT_MARGIN &&
    x <= window.innerWidth + TEAR_OUT_MARGIN &&
    y >= -TEAR_OUT_MARGIN &&
    y <= window.innerHeight + TEAR_OUT_MARGIN
  )
}

/** Size of the pane hosting `panelId` in this window (so a popout opens at a familiar size). */
function measurePanelPane(
  tree: LayoutNode,
  panelId: DockPanelId,
  fromEl?: HTMLElement | null
): { width?: number; height?: number } {
  let el = fromEl?.closest<HTMLElement>('[data-dock-pane]') ?? null
  if (!el) {
    const pane = findPaneWithPanel(tree, panelId)
    if (pane) el = document.querySelector<HTMLElement>(`[data-dock-pane="${CSS.escape(pane.id)}"]`)
  }
  if (!el) return {}
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return {}
  return { width: Math.round(r.width), height: Math.round(r.height) }
}

function sameRecord(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}
const EDGE_FRACTION = 0.25

function rectOf(r: DOMRect): DockRect {
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** Outer workspace edge strips (px). Side strips also reach a little past the edge, onto the rail. */
const ROOT_SIDE_INSET = 28
const ROOT_SIDE_OUTSET = 18
const ROOT_BOTTOM_INSET = 20
const ROOT_BOTTOM_OUTSET = 12
/** Inside a pane's tab bar, the tab bar wins once the pointer is this far in from the workspace edge. */
const ROOT_HEADER_YIELD = 14

function inPaneHeader(x: number, y: number): boolean {
  for (const header of document.querySelectorAll<HTMLElement>('[data-dock-header]')) {
    const r = header.getBoundingClientRect()
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true
  }
  return false
}

/**
 * Outer workspace edges: left / right strips dock a full-height column, the
 * bottom strip a full-width row. There is deliberately no top strip so drops
 * onto tab bars along the top of the workspace are never intercepted.
 */
function hitTestRoot(x: number, y: number, panelId: DockPanelId, tree: LayoutNode): DockRootDropTarget | null {
  const wsEl = document.querySelector<HTMLElement>('[data-dock-workspace]')
  if (!wsEl) return null
  const ws = wsEl.getBoundingClientRect()
  if (ws.width <= 0 || ws.height <= 0) return null
  const colW = Math.round(ws.width * 0.25)
  const rowH = Math.round(ws.height * 0.25)
  const valid = (edge: RootEdge) => moveOrInsertAtRootEdge(tree, panelId, edge) !== tree

  if (y >= ws.top && y <= ws.bottom) {
    if (x >= ws.left - ROOT_SIDE_OUTSET && x <= ws.left + ROOT_SIDE_INSET) {
      if (x > ws.left + ROOT_HEADER_YIELD && inPaneHeader(x, y)) return null
      if (!valid('left')) return null
      return { kind: 'root', edge: 'left', rect: { left: ws.left, top: ws.top, width: colW, height: ws.height } }
    }
    if (x >= ws.right - ROOT_SIDE_INSET && x <= ws.right + ROOT_SIDE_OUTSET) {
      if (x < ws.right - ROOT_HEADER_YIELD && inPaneHeader(x, y)) return null
      if (!valid('right')) return null
      return { kind: 'root', edge: 'right', rect: { left: ws.right - colW, top: ws.top, width: colW, height: ws.height } }
    }
  }
  const inBottomStrip =
    y >= ws.bottom - ROOT_BOTTOM_INSET &&
    y <= ws.bottom + ROOT_BOTTOM_OUTSET &&
    x > ws.left + ROOT_SIDE_INSET &&
    x < ws.right - ROOT_SIDE_INSET
  if (inBottomStrip && valid('bottom')) {
    return { kind: 'root', edge: 'bottom', rect: { left: ws.left, top: ws.bottom - rowH, width: ws.width, height: rowH } }
  }
  return null
}

/** Finds the drop target under the pointer (outer workspace edge first, then pane / zone), or null for a no-op drop. */
function hitTest(x: number, y: number, panelId: DockPanelId, tree: LayoutNode): DockDropTarget | null {
  return hitTestRoot(x, y, panelId, tree) ?? hitTestPane(x, y, panelId, tree)
}

/** Finds the pane / zone under the pointer, or null for a no-op drop. */
function hitTestPane(x: number, y: number, panelId: DockPanelId, tree: LayoutNode): DockPaneDropTarget | null {
  const paneEls = document.querySelectorAll<HTMLElement>('[data-dock-pane]')
  for (const el of paneEls) {
    const r = el.getBoundingClientRect()
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue
    const paneId = el.dataset.dockPane ?? ''
    const pane = findPane(tree, paneId)
    if (!pane) return null
    const fromIndex = pane.tabs.indexOf(panelId)
    const isSource = fromIndex !== -1

    // Tab bar: dock as a tab at a precise position (or reorder within the pane).
    const header = el.querySelector<HTMLElement>('[data-dock-header]')
    const hr = header?.getBoundingClientRect()
    if (header && hr && y <= hr.bottom) {
      const tabEls = Array.from(header.querySelectorAll<HTMLElement>('[data-dock-tab]'))
      let index = tabEls.length
      let caretX = hr.left + 6
      for (let i = 0; i < tabEls.length; i++) {
        const tr = tabEls[i].getBoundingClientRect()
        if (x < tr.left + tr.width / 2) {
          index = i
          caretX = tr.left - 2
          break
        }
        caretX = tr.right + 2
      }
      if (isSource && (index === fromIndex || index === fromIndex + 1)) return null
      return {
        kind: 'pane',
        paneId,
        zone: 'center',
        index,
        rect: rectOf(r),
        caret: { left: caretX - 1, top: hr.top + 6, width: 2, height: hr.height - 10 }
      }
    }

    const fx = (x - r.left) / r.width
    const fy = (y - r.top) / r.height
    let zone: DropZone = 'center'
    const inCenter = fx >= EDGE_FRACTION && fx <= 1 - EDGE_FRACTION && fy >= EDGE_FRACTION && fy <= 1 - EDGE_FRACTION
    if (!inCenter) {
      const edges: Array<[DropZone, number]> = [
        ['left', fx],
        ['right', 1 - fx],
        ['top', fy],
        ['bottom', 1 - fy]
      ]
      edges.sort((a, b) => a[1] - b[1])
      zone = edges[0][0]
    }
    if (isSource && (zone === 'center' || pane.tabs.length === 1)) return null

    const half = { w: r.width / 2, h: r.height / 2 }
    const rect: DockRect =
      zone === 'left'
        ? { left: r.left, top: r.top, width: half.w, height: r.height }
        : zone === 'right'
          ? { left: r.left + half.w, top: r.top, width: half.w, height: r.height }
          : zone === 'top'
            ? { left: r.left, top: r.top, width: r.width, height: half.h }
            : zone === 'bottom'
              ? { left: r.left, top: r.top + half.h, width: r.width, height: half.h }
              : rectOf(r)
    return { kind: 'pane', paneId, zone, rect }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Layout context                                                      */
/* ------------------------------------------------------------------ */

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
  resetLayout: () => void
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
  const restoredRef = React.useRef(false)
  const [tree, setTree] = React.useState<LayoutNode>(() => {
    // Popout windows never touch the main window's saved layout: they start from
    // the torn-off panel (or the tree the main process restores, see below).
    if (!isMainWindow) {
      restoredRef.current = true
      return createPane(initialPanelParam ? [initialPanelParam] : [])
    }
    const saved = loadLayout()
    restoredRef.current = saved !== null
    return saved ?? createDefaultLayout(null)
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
    if (!isMainWindow) return
    const timer = setTimeout(() => saveLayout(tree), 250)
    return () => clearTimeout(timer)
  }, [tree])
  React.useEffect(() => {
    if (!isMainWindow) return
    const flush = () => saveLayout(treeRef.current)
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [])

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
    if (panelId === 'viewer') return 'Viewer Card'
    if (panelId === 'apps-empty') return 'Apps'
    return BUILTIN_PANEL_LABELS[panelId as BuiltinPanelId] ?? panelId
  }, [])

  // First run: seed the left pane with the app that was active last session.
  const seededRef = React.useRef(false)
  React.useEffect(() => {
    if (!ready || seededRef.current) return
    seededRef.current = true
    if (restoredRef.current) return
    const id = apps.activeAppId
    if (id && apps.apps.some((a) => a.id === id)) setTree((t) => openOrFocusPanel(t, appPanelId(id)))
  }, [ready, apps.activeAppId, apps.apps])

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
        setTree((t) => openOrFocusPanel(t, panelId))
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
    [showDock, hasPanel]
  )
  const openPanel = openOrFocusAcrossWindows
  const openViewerPanel = React.useCallback(() => openOrFocusAcrossWindows('viewer'), [openOrFocusAcrossWindows])
  const closePanel = React.useCallback(
    (paneId: string, panelId: DockPanelId) => setTree((t) => closePanelIn(t, paneId, panelId)),
    []
  )
  const closePanelEverywhere = React.useCallback(
    (panelId: DockPanelId) => setTree((t) => closePanelEverywhereIn(t, panelId)),
    []
  )
  const closePane = React.useCallback((paneId: string) => setTree((t) => closePaneIn(t, paneId)), [])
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
  const resetLayout = React.useCallback(() => {
    const appIds = new Set(apps.apps.map((a) => a.id))
    const current = apps.activeAppId && appIds.has(apps.activeAppId) ? apps.activeAppId : (apps.apps[0]?.id ?? null)
    showDock()
    setTree(createDefaultLayout(current))
    // A reset means one clean window: popped-out panels come home (or close).
    if (isMainWindow) void window.stagehand.window.closeAllPopouts().catch(() => {})
  }, [apps.apps, apps.activeAppId, showDock])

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
      if (e.button !== 0 || lockedRef.current || dragState) return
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
        if (started) lastDragEndAt = performance.now()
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
                if (isAppPanel(panelId) || panelId === 'viewer') {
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
      if (dragState?.external) setDragState(null)
    }

    const offs = [
      win.onReceivePanels((panels) => {
        const valid = (Array.isArray(panels) ? panels : []).filter(isDockPanelId)
        if (valid.length === 0) return
        showDock()
        setTree((t) => valid.reduce<LayoutNode>((acc, p) => openOrFocusPanel(acc, p), t))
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
        if (dragState && !dragState.external) return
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
        else setTree((t) => openOrFocusPanel(t, panelId))
      })
    ]
    return () => {
      for (const off of offs) off()
      endExternal()
    }
  }, [showDock, removePanelFromWindow])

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
      resetLayout,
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
      resetLayout,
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
