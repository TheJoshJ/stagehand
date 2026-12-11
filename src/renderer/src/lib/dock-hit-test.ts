/**
 * Pure DOM hit-testing for dock drags: maps a viewport point to the pane /
 * zone / tab slot (or outer workspace edge) a dragged panel would drop onto.
 */
import {
  findPane,
  findPaneWithPanel,
  moveOrInsertAtRootEdge,
  type DockPanelId,
  type DropZone,
  type LayoutNode,
  type RootEdge
} from '@/lib/layout-tree'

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

/** Slack (px) around the window before a drag counts as torn out of it. */
const TEAR_OUT_MARGIN = 18

export function pointInWindow(x: number, y: number): boolean {
  return (
    x >= -TEAR_OUT_MARGIN &&
    x <= window.innerWidth + TEAR_OUT_MARGIN &&
    y >= -TEAR_OUT_MARGIN &&
    y <= window.innerHeight + TEAR_OUT_MARGIN
  )
}

/** Size of the pane hosting `panelId` in this window (so a popout opens at a familiar size). */
export function measurePanelPane(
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
export function hitTest(x: number, y: number, panelId: DockPanelId, tree: LayoutNode): DockDropTarget | null {
  // The first panel fills a blank workspace even if dropped against an edge.
  if (tree.type === 'pane' && !tree.tabs.length) return hitTestPane(x, y, panelId, tree)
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
    if (!inCenter && !(tree.type === 'pane' && !pane.tabs.length)) {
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
