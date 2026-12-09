/**
 * Dock drag store, kept outside React context so pointermove only re-renders
 * the drag overlay, never the whole workspace.
 */
import * as React from 'react'

import type { DockDropTarget } from '@/lib/dock-hit-test'
import type { DockPanelId } from '@/lib/layout-tree'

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

/** Current panel drag, read outside React (null while idle). */
export function getDragState(): DockDragState | null {
  return dragState
}

export function setDragState(next: DockDragState | null): void {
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

/** Records that a started drag just ended (see `dragJustEnded`). */
export function markDragEnded(): void {
  lastDragEndAt = performance.now()
}

/** True right after a drag ended, so the trailing click of the gesture can be ignored. */
export function dragJustEnded(): boolean {
  return performance.now() - lastDragEndAt < 120
}
