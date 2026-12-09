import * as React from 'react'
import { createPortal } from 'react-dom'

import { cn } from '@/lib/utils'
import { acquireOverlayLock } from '@/lib/overlay'
import { scheduleNativeViewSync } from '@/lib/native-views'
import { shiftDivider, type LayoutNode, type SplitNode } from '@/lib/layout-tree'
import { useDockDrag, useLayout } from '@/state/layout'
import { DockPane } from '@/components/layout/dock-pane'
import { PanelIcon, usePanelLabel } from '@/components/layout/panel-info'

/* ------------------------------------------------------------------ */
/* Splitter                                                            */
/* ------------------------------------------------------------------ */

function Splitter({
  split,
  index,
  containerRef
}: {
  split: SplitNode
  index: number
  containerRef: React.RefObject<HTMLDivElement | null>
}) {
  const { resize, locked } = useLayout()
  const [dragging, setDragging] = React.useState(false)
  const isRow = split.direction === 'row'
  const sizesRef = React.useRef(split.sizes)
  sizesRef.current = split.sizes

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || locked) return
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const total = isRow ? rect.width : rect.height
    if (total <= 0) return
    e.preventDefault()

    const start = isRow ? e.clientX : e.clientY
    const startSizes = [...sizesRef.current]
    let pos = start
    let raf = 0
    // Detach native views so the pointer is never swallowed while crossing a plugin.
    const release = acquireOverlayLock()
    const cursorClass = isRow ? 'dock-resizing-row' : 'dock-resizing-col'
    document.documentElement.classList.add(cursorClass)
    setDragging(true)

    const apply = () => {
      raf = 0
      resize(split.id, index, shiftDivider(startSizes, index, ((pos - start) / total) * 100))
    }
    const onMove = (ev: PointerEvent) => {
      pos = isRow ? ev.clientX : ev.clientY
      if (!raf) raf = requestAnimationFrame(apply)
    }
    const finish = (commit: boolean) => {
      cancelAnimationFrame(raf)
      if (commit) apply()
      else resize(split.id, index, startSizes)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKey, true)
      document.documentElement.classList.remove(cursorClass)
      setDragging(false)
      release()
    }
    const onUp = () => finish(true)
    const onCancel = () => finish(true)
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      finish(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    window.addEventListener('keydown', onKey, true)
  }

  // Double-click evens out the two neighbours.
  const onDoubleClick = () => {
    if (locked) return
    const sizes = sizesRef.current
    const avg = (sizes[index] + sizes[index + 1]) / 2
    const next = [...sizes]
    next[index] = avg
    next[index + 1] = avg
    resize(split.id, index, next)
  }

  return (
    <div
      role="separator"
      aria-orientation={isRow ? 'vertical' : 'horizontal'}
      className={cn('relative z-20 shrink-0 bg-border', isRow ? 'w-px' : 'h-px')}
    >
      {!locked && (
        <div
          onPointerDown={onPointerDown}
          onDoubleClick={onDoubleClick}
          title="Drag to resize · double-click to even out"
          className={cn(
            'group absolute',
            isRow ? 'inset-y-0 -left-[3px] w-[7px] cursor-col-resize' : 'inset-x-0 -top-[3px] h-[7px] cursor-row-resize'
          )}
        >
          <div
            className={cn(
              'absolute transition-colors duration-150',
              isRow ? 'inset-y-0 left-[2px] w-[3px]' : 'inset-x-0 top-[2px] h-[3px]',
              dragging ? 'bg-primary/60' : 'bg-transparent group-hover:bg-primary/60'
            )}
          />
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Tree rendering                                                      */
/* ------------------------------------------------------------------ */

function SplitView({ node }: { node: SplitNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const isRow = node.direction === 'row'
  return (
    <div ref={ref} className={cn('flex min-h-0 min-w-0 flex-1', isRow ? 'flex-row' : 'flex-col')}>
      {node.children.map((child, i) => (
        <React.Fragment key={child.id}>
          {i > 0 && <Splitter split={node} index={i - 1} containerRef={ref} />}
          <div className="relative flex min-h-0 min-w-0 overflow-hidden" style={{ flex: `${node.sizes[i]} 1 0%` }}>
            <NodeView node={child} />
          </div>
        </React.Fragment>
      ))}
    </div>
  )
}

function NodeView({ node }: { node: LayoutNode }) {
  if (node.type === 'pane') return <DockPane node={node} />
  return <SplitView node={node} />
}

/* ------------------------------------------------------------------ */
/* Drag overlay                                                        */
/* ------------------------------------------------------------------ */

function DragGhost({ panelId, x, y }: { panelId: Parameters<typeof PanelIcon>[0]['panelId']; x: number; y: number }) {
  const label = usePanelLabel(panelId)
  return (
    <div
      className="absolute flex max-w-[220px] items-center gap-1.5 rounded-md border border-[#3a3a38] bg-[#1f1f1d]/95 px-2 py-1 text-[12px] font-medium text-foreground shadow-2xl"
      style={{ left: x + 14, top: y + 12 }}
    >
      <PanelIcon panelId={panelId} className="shrink-0 text-primary" />
      <span className="truncate">{label}</span>
    </div>
  )
}

function DragOverlay() {
  const drag = useDockDrag()
  // Outside this window the main process owns the visual (floating tear-off
  // preview, or the drop highlight of the window under the cursor). A drag
  // arriving from another window (`drag.external`) renders exactly like a local one.
  if (!drag || drag.outside) return null
  const t = drag.target
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[70]">
      {t && (
        <div
          className="absolute rounded-[3px] border border-primary/60 bg-primary/15 transition-[left,top,width,height] duration-75"
          style={{ left: t.rect.left, top: t.rect.top, width: t.rect.width, height: t.rect.height }}
        />
      )}
      {t?.kind === 'pane' && t.caret && (
        <div
          className="absolute rounded-[1px] bg-primary"
          style={{ left: t.caret.left, top: t.caret.top, width: t.caret.width, height: t.caret.height }}
        />
      )}
      <DragGhost panelId={drag.panelId} x={drag.x} y={drag.y} />
    </div>,
    document.body
  )
}

/* ------------------------------------------------------------------ */
/* Workspace                                                           */
/* ------------------------------------------------------------------ */

/** Recursive split-tree workspace with draggable tabs, resizable edges and live native app panes. */
export function DockWorkspace() {
  const { tree } = useLayout()

  // Any layout change can move native panes without resizing them: re-sync bounds.
  React.useLayoutEffect(() => {
    scheduleNativeViewSync()
  }, [tree])

  return (
    <div data-dock-workspace className="relative flex min-h-0 min-w-0 flex-1">
      <NodeView node={tree} />
      <DragOverlay />
    </div>
  )
}
