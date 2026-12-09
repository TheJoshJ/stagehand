import * as React from 'react'

import { acquireOverlayLock } from '@/lib/overlay'
import {
  activateTab as activateTabIn,
  appIdOf,
  appPanelId,
  closePanel as closePanelIn,
  closePanelEverywhere as closePanelEverywhereIn,
  closePane as closePaneIn,
  createDefaultLayout,
  findPane,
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
  type DockPanelId,
  type DropZone,
  type LayoutNode,
  type LayoutPreset,
  type RootEdge
} from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'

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
  return React.useSyncExternalStore(subscribeDrag, () => dragState?.panelId ?? null)
}

let lastDragEndAt = 0
/** True right after a drag ended, so the trailing click of the gesture can be ignored. */
export function dragJustEnded(): boolean {
  return performance.now() - lastDragEndAt < 120
}

const DRAG_THRESHOLD_PX = 6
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
  /** Call from `onPointerDown`: starts a dock drag once the pointer moves past the threshold. */
  beginPanelDrag: (e: React.PointerEvent, panelId: DockPanelId) => void
}

const LayoutContext = React.createContext<LayoutApi | null>(null)

export function LayoutProvider({ children }: { children: React.ReactNode }) {
  const { ready, apps, plugins } = useDashboard()
  const restoredRef = React.useRef(false)
  const [tree, setTree] = React.useState<LayoutNode>(() => {
    const saved = loadLayout()
    restoredRef.current = saved !== null
    return saved ?? createDefaultLayout(null)
  })
  const [surface, setSurface] = React.useState<WorkspaceSurface>('dock')
  const showDock = React.useCallback(() => setSurface('dock'), [])
  const [locked, setLockedState] = React.useState<boolean>(loadLayoutLocked)
  const treeRef = React.useRef(tree)
  treeRef.current = tree
  const lockedRef = React.useRef(locked)
  lockedRef.current = locked

  const setLocked = React.useCallback((next: boolean) => {
    setLockedState(next)
    saveLayoutLocked(next)
  }, [])

  // Persist (debounced: splitter drags update the tree at pointer rate).
  React.useEffect(() => {
    const timer = setTimeout(() => saveLayout(tree), 250)
    return () => clearTimeout(timer)
  }, [tree])
  React.useEffect(() => {
    const flush = () => saveLayout(treeRef.current)
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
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
  const openPanel = React.useCallback(
    (panelId: DockPanelId) => {
      showDock()
      setTree((t) => openOrFocusPanel(t, panelId))
    },
    [showDock]
  )
  const openViewerPanel = React.useCallback(() => {
    showDock()
    setTree((t) => openViewerPanelIn(t))
  }, [showDock])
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
    (panelId: DockPanelId, targetPaneId: string, zone: DropZone, index?: number) =>
      setTree((t) => moveOrInsertPanel(t, panelId, targetPaneId, zone, index)),
    []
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
  }, [apps.apps, apps.activeAppId, showDock])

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
      setTree(pruneMissingApps(stripViewerPanel(parsed), valid))
    },
    [apps.apps, plugins.plugins, showDock]
  )

  const deletePreset = React.useCallback(
    (id: string) => setPresets(presetsRef.current.filter((p) => p.id !== id)),
    [setPresets]
  )

  const beginPanelDrag = React.useCallback((e: React.PointerEvent, panelId: DockPanelId) => {
    if (e.button !== 0 || lockedRef.current || dragState) return
    const startX = e.clientX
    const startY = e.clientY
    let started = false
    let releaseLock: (() => void) | null = null

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onCancel)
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
        // Detach every native view so the drag can travel over plugins freely.
        releaseLock = acquireOverlayLock()
        // A drag from the rail needs panes to drop onto: reveal the dock.
        showDock()
        document.documentElement.classList.add('dock-dragging')
        window.getSelection()?.removeAllRanges()
      }
      setDragState({
        panelId,
        x: ev.clientX,
        y: ev.clientY,
        target: hitTest(ev.clientX, ev.clientY, panelId, treeRef.current)
      })
    }

    const onUp = (ev: PointerEvent) => {
      const target = started ? hitTest(ev.clientX, ev.clientY, panelId, treeRef.current) : null
      cleanup()
      if (!target) return
      if (target.kind === 'root') setTree((t) => moveOrInsertAtRootEdge(t, panelId, target.edge))
      else setTree((t) => moveOrInsertPanel(t, panelId, target.paneId, target.zone, target.index))
    }

    const onCancel = () => cleanup()

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !started) return
      ev.preventDefault()
      ev.stopPropagation()
      cleanup()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onCancel)
  }, [showDock])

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
      beginPanelDrag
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
      beginPanelDrag
    ]
  )

  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>
}

export function useLayout(): LayoutApi {
  const ctx = React.useContext(LayoutContext)
  if (!ctx) throw new Error('useLayout must be used inside <LayoutProvider>')
  return ctx
}
