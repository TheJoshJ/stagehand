import type { RectBounds } from '@shared/types'

/**
 * Shared bounds coordinator for every visible native app pane.
 *
 * Each docked `app:*` pane registers the DOM element its WebContentsView
 * should cover. Whenever any of them may have moved (resize observer, window
 * resize, layout change) we measure all of them in one animation frame and
 * send the full map to the main process with `apps.syncVisibleBounds`, which
 * mounts, positions and detaches every native view atomically.
 *
 * Floating DOM overlays (popovers) register too. Native views always paint
 * above the DOM, so any slot that intersects an open overlay is omitted from
 * the map, which detaches only that view; every other pane stays live.
 *
 * A single slot can also be occluded explicitly (`occludeNativeSlot`), e.g.
 * while a pane shows its own DOM surface (plugin settings) over the view.
 * That hides exactly that view with no geometry involved, so it can never
 * bleed into a neighbouring pane the way a padded overlay box could.
 *
 * A full-workspace surface (the Plugins browser) takes over with
 * `acquireNativeSurface`: every docked slot is occluded and only slots
 * registered on the `surface` layer are positioned.
 */

export type NativeSlotLayer = 'dock' | 'surface'

const slots = new Map<string, HTMLElement>()
/** Slots inside the full-workspace surface; used instead of `slots` while one is held. */
const surfaceSlots = new Map<string, HTMLElement>()
let surfaceHolders = 0
/** Ref-counted explicit occlusions, keyed by app id. */
const slotOcclusions = new Map<string, number>()
const overlays = new Set<HTMLElement>()
/** Extra margin around overlays so borders and shadows are not clipped by a native view. */
const OVERLAY_PAD = 2
let raf = 0
let lastKey: string | null = null
let resizeObserver: ResizeObserver | null = null
let windowListening = false

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

function measureOverlays(): Box[] {
  const boxes: Box[] = []
  for (const el of overlays) {
    if (!el.isConnected) continue
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    let { left, top, right, bottom } = r
    // The popup animates with a scale transform; its untransformed positioner
    // box covers the settled size, so union both to stay conservative.
    const parent = el.parentElement
    if (parent) {
      const p = parent.getBoundingClientRect()
      if (p.width > 0 && p.height > 0) {
        left = Math.min(left, p.left)
        top = Math.min(top, p.top)
        right = Math.max(right, p.right)
        bottom = Math.max(bottom, p.bottom)
      }
    }
    boxes.push({
      left: left - OVERLAY_PAD,
      top: top - OVERLAY_PAD,
      right: right + OVERLAY_PAD,
      bottom: bottom + OVERLAY_PAD
    })
  }
  return boxes
}

function measure(): { bounds: Record<string, RectBounds>; occluded: string[] } {
  const bounds: Record<string, RectBounds> = {}
  const occluded: string[] = []
  const overlayBoxes = measureOverlays()
  const onSurface = surfaceHolders > 0
  if (onSurface) {
    for (const [appId, el] of slots) if (el.isConnected && !surfaceSlots.has(appId)) occluded.push(appId)
  }
  for (const [appId, el] of onSurface ? surfaceSlots : slots) {
    if (!el.isConnected) continue
    // Explicitly occluded: hide (never destroy) just this view.
    if (!onSurface && (slotOcclusions.get(appId) ?? 0) > 0) {
      occluded.push(appId)
      continue
    }
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    // Omitting the id detaches just this view while an overlay covers it;
    // reporting it in `occluded` ensures non-keepAlive views are hidden, not destroyed.
    if (overlayBoxes.some((box) => intersects(r, box))) {
      occluded.push(appId)
      continue
    }
    bounds[appId] = {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height)
    }
  }
  occluded.sort()
  return { bounds, occluded }
}

function flush(): void {
  raf = 0
  const { bounds, occluded } = measure()
  const boundsKey = Object.keys(bounds)
    .sort()
    .map((id) => {
      const b = bounds[id]
      return `${id}=${b.x},${b.y},${b.width},${b.height}`
    })
    .join('|')
  const key = `${boundsKey}||${occluded.join(',')}`
  if (key === lastKey) return
  lastKey = key
  const api = window.stagehand?.apps
  if (!api) return
  void api.syncVisibleBounds(bounds, occluded).catch(() => {
    lastKey = null
  })
}

/** Re-measures every registered native slot on the next animation frame. */
export function scheduleNativeViewSync(): void {
  if (raf) return
  raf = requestAnimationFrame(flush)
}

/**
 * Re-sends bounds even if nothing moved. Main only re-attaches a view whose
 * load error was cleared (e.g. after Reload) on the next sync.
 */
export function forceNativeViewSync(): void {
  lastKey = null
  scheduleNativeViewSync()
}

function ensureListeners(): void {
  if (!resizeObserver) resizeObserver = new ResizeObserver(() => scheduleNativeViewSync())
  if (!windowListening) {
    windowListening = true
    window.addEventListener('resize', scheduleNativeViewSync)
  }
}

/** Registers the element a native app view should cover. Returns an unregister function. */
export function registerNativeSlot(appId: string, el: HTMLElement, layer: NativeSlotLayer = 'dock'): () => void {
  ensureListeners()
  const layerSlots = layer === 'surface' ? surfaceSlots : slots
  layerSlots.set(appId, el)
  resizeObserver?.observe(el)
  scheduleNativeViewSync()
  return () => {
    resizeObserver?.unobserve(el)
    if (layerSlots.get(appId) === el) layerSlots.delete(appId)
    scheduleNativeViewSync()
  }
}

/**
 * Hides every docked native view (kept alive, never reloaded) while a
 * full-workspace surface covers the dock. Returns an idempotent release function.
 */
export function acquireNativeSurface(): () => void {
  surfaceHolders += 1
  scheduleNativeViewSync()
  let released = false
  return () => {
    if (released) return
    released = true
    surfaceHolders -= 1
    scheduleNativeViewSync()
  }
}

/**
 * Temporarily hides exactly one native app view (reported as occluded, so it
 * is detached but kept alive, never reloaded). Ref-counted: the view comes
 * back once every holder has released. Returns an idempotent release function.
 */
export function occludeNativeSlot(appId: string): () => void {
  slotOcclusions.set(appId, (slotOcclusions.get(appId) ?? 0) + 1)
  scheduleNativeViewSync()
  let released = false
  return () => {
    if (released) return
    released = true
    const next = (slotOcclusions.get(appId) ?? 1) - 1
    if (next > 0) slotOcclusions.set(appId, next)
    else slotOcclusions.delete(appId)
    scheduleNativeViewSync()
  }
}

/**
 * Registers a floating DOM overlay (e.g. a popover popup). Any native view
 * whose slot intersects it is detached until it closes or moves away.
 * Returns an unregister function.
 */
export function registerFloatingOverlay(el: HTMLElement): () => void {
  ensureListeners()
  overlays.add(el)

  // Content changes (e.g. search results growing) resize the popup.
  const sizeObserver = new ResizeObserver(() => scheduleNativeViewSync())
  sizeObserver.observe(el)

  // Floating UI positions/flips the popup by writing styles on the positioner.
  const mutationObserver = new MutationObserver(() => scheduleNativeViewSync())
  const parent = el.parentElement
  if (parent) {
    mutationObserver.observe(parent, {
      attributes: true,
      attributeFilter: ['style', 'data-side', 'data-align']
    })
  }

  // Enter animation scales the popup; re-measure once it settles.
  el.addEventListener('transitionend', scheduleNativeViewSync)
  el.addEventListener('animationend', scheduleNativeViewSync)

  scheduleNativeViewSync()

  let released = false
  return () => {
    if (released) return
    released = true
    sizeObserver.disconnect()
    mutationObserver.disconnect()
    el.removeEventListener('transitionend', scheduleNativeViewSync)
    el.removeEventListener('animationend', scheduleNativeViewSync)
    overlays.delete(el)
    scheduleNativeViewSync()
  }
}
